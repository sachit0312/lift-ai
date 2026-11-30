import React, { useState, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, TouchableOpacity, Alert, StyleSheet,
  Modal, TextInput, KeyboardAvoidingView, ActivityIndicator, Pressable,
} from 'react-native';
import DraggableFlatList, { ScaleDecorator, RenderItemParams } from 'react-native-draggable-flatlist';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import type { NavigationProp } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import type { TemplatesStackParamList } from '../navigation/TabNavigator';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout, modalStyles } from '../theme';
import {
  getTemplateExercises,
  removeExerciseFromTemplate,
  updateTemplateExerciseDefaults,
  type TemplateExerciseDefaultsField,
  updateTemplateExerciseOrder,
  updateTemplate,
} from '../services/database';
import { syncTemplateExerciseChanges, fireAndForgetSync, pushTemplateOrderToSupabase } from '../services/sync';
import type { TemplateExercise } from '../types/database';
import * as Sentry from '@sentry/react-native';

/** Maps an update field to the TemplateExercise property it writes, for optimistic updates.
 *  Module scope — it closes over nothing, so there is no reason to rebuild it each render. */
const STEPPER_FIELD_TO_PROP = {
  sets: 'default_sets',
  warmup_sets: 'warmup_sets',
  rest_seconds: 'rest_seconds',
} as const satisfies Record<TemplateExerciseDefaultsField, keyof TemplateExercise>;

const formatRestTime = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}:00`;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

type RouteProp = NativeStackScreenProps<TemplatesStackParamList, 'TemplateDetail'>['route'];
type Nav = NativeStackNavigationProp<TemplatesStackParamList, 'TemplateDetail'>;
type RootTabNav = NavigationProp<{ Workout: { startTemplate: { id: string; requestId: string } } }>;

export default function TemplateDetailScreen() {
  const route = useRoute<RouteProp>();
  const navigation = useNavigation<Nav>();
  const { templateId } = route.params;

  const [exercises, setExercises] = useState<TemplateExercise[]>([]);
  // Mirror of exercises for refs-based snapshots that must see the LIVE value,
  // not a closure-captured snapshot from a previous render.
  const exercisesRef = useRef<TemplateExercise[]>([]);
  exercisesRef.current = exercises;
  // Tracks template_exercise IDs currently writing to SQLite. A rapid double-tap
  // on +/- buttons would otherwise issue two writes that race against each
  // other's loadExercises; the second can resolve before the first commits
  // and clobber the UI with stale row data.
  const stepperInFlightRef = useRef<Set<string>>(new Set());
  const [templateName, setTemplateName] = useState(route.params.templateName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const hasLoadedOnce = useRef(false);
  const startRequestRef = useRef(0);

  // Modal state for rename
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const renameInFlightRef = useRef(false);

  const loadExercises = useCallback(() => {
    if (!hasLoadedOnce.current) setLoading(true);
    setLoadError(false);
    getTemplateExercises(templateId).then(setExercises)
      .catch((e: unknown) => { if (__DEV__) console.error('Failed to load exercises', e); Sentry.captureException(e); setLoadError(true); })
      .finally(() => { setLoading(false); hasLoadedOnce.current = true; });
  }, [templateId]);

  useFocusEffect(
    useCallback(() => {
      loadExercises();
    }, [loadExercises]),
  );

  function performRename(name: string) {
    if (renameInFlightRef.current) return;
    renameInFlightRef.current = true;
    setRenaming(true);
    updateTemplate(templateId, name).then(() => {
      setTemplateName(name);
      navigation.setOptions({ title: name });
      fireAndForgetSync();
      setShowRenameModal(false);
    }).catch((e) => {
      if (__DEV__) console.error('Failed to rename template', e);
      Sentry.captureException(e);
      Alert.alert('Couldn’t rename routine', 'Your previous name is still saved. Try again.');
    }).finally(() => { renameInFlightRef.current = false; setRenaming(false); });
  }

  const handleEditName = () => {
    setRenameValue(templateName);
    setShowRenameModal(true);
  };

  const handleRenameConfirm = () => {
    const name = renameValue.trim();
    if (name) {
      performRename(name);
    }
  };

  const handleStartRoutine = () => {
    if (exercises.length === 0 || loadError) return;
    if (stepperInFlightRef.current.size > 0) {
      Alert.alert('Saving routine', 'Try Start again in a moment.');
      return;
    }
    startRequestRef.current += 1;
    navigation.getParent<RootTabNav>()?.navigate('Workout', {
      startTemplate: { id: templateId, requestId: `${templateId}-${Date.now()}-${startRequestRef.current}` },
    });
  };

  const makeStepperHandler = useCallback(
    // Typed as TemplateExerciseDefaultsField rather than string: a bare string produced an
    // index-signature object that satisfied the update type without excess-property checking,
    // so a typo compiled, matched no column, returned successfully, and silently did nothing.
    (field: TemplateExerciseDefaultsField, getCurrent: (item: TemplateExercise) => number, computeNew: (current: number) => number) =>
      (item: TemplateExercise) => {
        const current = getCurrent(item);
        const newValue = computeNew(current);
        if (newValue === current) return;
        if (stepperInFlightRef.current.has(item.id)) return; // drop concurrent tap for same row
        stepperInFlightRef.current.add(item.id);

        // Optimistic local update. Steppers are a rapid-repeat control (users bump sets 3-4
        // times in a row); previously each tap awaited a DB write, then triggered a full
        // syncToSupabase push AND a full getTemplateExercises re-fetch that replaced the whole
        // list and re-rendered the entire DraggableFlatList before the number moved.
        const prop = STEPPER_FIELD_TO_PROP[field];
        setExercises(prev => prev.map(e => (e.id === item.id ? { ...e, [prop]: newValue } : e)));

        updateTemplateExerciseDefaults(item.id, { [field]: newValue })
          .then(() => { fireAndForgetSync(); })
          .catch((e) => {
            if (__DEV__) console.error(`Failed to update ${field}`, e);
            Sentry.captureException(e);
            loadExercises(); // roll back to persisted truth
          })
          .finally(() => { stepperInFlightRef.current.delete(item.id); });
      },
    [loadExercises],
  );

  const handleIncreaseSets = useMemo(() => makeStepperHandler('sets', i => i.default_sets, v => v + 1), [makeStepperHandler]);
  const handleDecreaseSets = useMemo(() => makeStepperHandler('sets', i => i.default_sets, v => Math.max(1, v - 1)), [makeStepperHandler]);
  const handleIncreaseWarmupSets = useMemo(() => makeStepperHandler('warmup_sets', i => i.warmup_sets, v => v + 1), [makeStepperHandler]);
  const handleDecreaseWarmupSets = useMemo(() => makeStepperHandler('warmup_sets', i => i.warmup_sets, v => Math.max(0, v - 1)), [makeStepperHandler]);
  const handleIncreaseRest = useMemo(() => makeStepperHandler('rest_seconds', i => i.rest_seconds, v => v + 15), [makeStepperHandler]);
  const handleDecreaseRest = useMemo(() => makeStepperHandler('rest_seconds', i => i.rest_seconds, v => Math.max(15, v - 15)), [makeStepperHandler]);

  const handleRemove = useCallback((item: TemplateExercise) => {
    Alert.alert('Remove Exercise', `Remove "${item.exercise?.name}" from this routine?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          removeExerciseFromTemplate(item.id)
            .then(() => {
              syncTemplateExerciseChanges().catch(e => Sentry.captureException(e));
              return loadExercises();
            })
            .catch((e) => {
              if (__DEV__) console.error('Failed to remove exercise', e);
              Sentry.captureException(e);
              Alert.alert('Error', 'Failed to remove exercise. Please try again.');
            });
        },
      },
    ]);
  }, [loadExercises]);

  const handleDragEnd = useCallback(({ data }: { data: TemplateExercise[] }) => {
    // Snapshot ONLY the previous order, not the full row data. If a stepper
    // write completes between the drag start and a failed reorder, we want to
    // preserve that data update — only the order needs rolling back.
    const previousOrder = exercisesRef.current.map((e) => e.id);
    setExercises(data);
    const orderedIds = data.map((e) => e.id);
    updateTemplateExerciseOrder(templateId, orderedIds)
      .then(() => { fireAndForgetSync(); return pushTemplateOrderToSupabase(templateId); })
      .catch((e) => {
        if (__DEV__) console.error('Failed to update exercise order', e);
        Sentry.captureException(e);
        // Rebuild from current data, restoring only the order.
        const byId = new Map(exercisesRef.current.map((row) => [row.id, row]));
        const rolledBack = previousOrder
          .map((id) => byId.get(id))
          .filter((row): row is TemplateExercise => row !== undefined);
        setExercises(rolledBack);
      });
  }, [templateId]);

  const renderItem = useCallback(({ item, getIndex, drag, isActive }: RenderItemParams<TemplateExercise>) => {
    const index = getIndex() ?? 0;
    return (
      <ScaleDecorator>
        <View style={[styles.card, isActive && styles.cardDragging]}>
          {/* Top row: drag handle + name + delete */}
          <View style={styles.cardTopRow}>
            <TouchableOpacity
              onLongPress={drag}
              delayLongPress={150}
              style={styles.dragHandle}
              testID={`drag-handle-${index}`}
              accessibilityRole="button"
              accessibilityLabel={`Reorder ${item.exercise?.name ?? 'exercise'}`}
            >
              <Ionicons name="reorder-three" size={22} color={colors.textMuted} />
            </TouchableOpacity>
            <Text style={styles.exerciseName}>{item.exercise?.name ?? 'Unknown'}</Text>
            <TouchableOpacity testID={`remove-btn-${index}`} style={styles.removeBtn} onPress={() => handleRemove(item)} accessibilityRole="button" accessibilityLabel={`Remove ${item.exercise?.name ?? 'exercise'} from routine`}>
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          {/* Muscle groups */}
          {item.exercise?.muscle_groups && item.exercise.muscle_groups.length > 0 && (
            <Text style={styles.muscles}>{item.exercise.muscle_groups.join(', ')}</Text>
          )}

          {/* Controls row */}
          <View style={styles.controlsRow}>
            {/* Warmup stepper */}
            <View style={styles.stepperGroup}>
              <Text testID={`warmup-value-${index}`} style={styles.stepperLabel} numberOfLines={1}>{item.warmup_sets} warmup</Text>
              <View style={styles.stepperBtnRow}>
                <TouchableOpacity
                  testID={`warmup-decrease-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Decrease warmup sets for ${item.exercise?.name ?? 'exercise'}`}
                  style={styles.stepperBtn}
                  onPress={() => handleDecreaseWarmupSets(item)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="remove" size={22} color={colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  testID={`warmup-increase-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Increase warmup sets for ${item.exercise?.name ?? 'exercise'}`}
                  style={styles.stepperBtn}
                  onPress={() => handleIncreaseWarmupSets(item)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="add" size={22} color={colors.text} />
                </TouchableOpacity>
              </View>
            </View>

            {/* Working sets stepper */}
            <View style={styles.stepperGroup}>
              <Text testID={`sets-value-${index}`} style={styles.stepperLabel} numberOfLines={1}>{item.default_sets} working</Text>
              <View style={styles.stepperBtnRow}>
                <TouchableOpacity
                  testID={`sets-decrease-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Decrease working sets for ${item.exercise?.name ?? 'exercise'}`}
                  style={styles.stepperBtn}
                  onPress={() => handleDecreaseSets(item)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="remove" size={22} color={colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  testID={`sets-increase-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Increase working sets for ${item.exercise?.name ?? 'exercise'}`}
                  style={styles.stepperBtn}
                  onPress={() => handleIncreaseSets(item)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="add" size={22} color={colors.text} />
                </TouchableOpacity>
              </View>
            </View>

            {/* Rest stepper */}
            <View style={styles.stepperGroup}>
              <Text testID={`rest-value-${index}`} style={styles.stepperLabel} numberOfLines={1}>{formatRestTime(item.rest_seconds)} rest</Text>
              <View style={styles.stepperBtnRow}>
                <TouchableOpacity
                  testID={`rest-decrease-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Decrease rest for ${item.exercise?.name ?? 'exercise'}`}
                  style={styles.stepperBtn}
                  onPress={() => handleDecreaseRest(item)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="remove" size={22} color={colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  testID={`rest-increase-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Increase rest for ${item.exercise?.name ?? 'exercise'}`}
                  style={styles.stepperBtn}
                  onPress={() => handleIncreaseRest(item)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="add" size={22} color={colors.text} />
                </TouchableOpacity>
              </View>
            </View>
          </View>
          {item.exercise_default_rest_seconds != null && (
            <Text style={styles.restOverride}>Uses your {formatRestTime(item.exercise_default_rest_seconds)} exercise default on this device.</Text>
          )}
        </View>
      </ScaleDecorator>
    );
  }, [makeStepperHandler, handleRemove]);

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.nameRow}>
        <Text accessibilityRole="header" style={styles.nameValue}>{templateName}</Text>
        <TouchableOpacity style={styles.renameButton} onPress={handleEditName} accessibilityRole="button" accessibilityLabel="Rename routine" testID="rename-routine-btn">
          <Ionicons name="pencil-outline" size={16} color={colors.primary} />
          <Text style={styles.renameText}>Rename</Text>
        </TouchableOpacity>
        <Text style={styles.description}>{loadError ? 'Couldn’t load exercises.' : `${exercises.length} ${exercises.length === 1 ? 'exercise' : 'exercises'}`}</Text>
        {loadError ? <TouchableOpacity style={styles.retryButton} onPress={loadExercises} accessibilityRole="button" testID="retry-routine-btn"><Text style={styles.retryText}>Retry</Text></TouchableOpacity> : null}
      </View>

      <DraggableFlatList
        data={exercises}
        keyExtractor={(e) => e.id}
        renderItem={renderItem}
        onDragEnd={handleDragEnd}
        containerStyle={{ flex: 1 }}
        contentContainerStyle={exercises.length === 0 ? styles.emptyContainer : styles.list}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.empty}>{loadError ? 'Couldn’t load routine' : 'No exercises yet'}</Text>
            <Text style={styles.emptySub}>{loadError ? 'Try again to see your saved exercise order and settings.' : 'Add an exercise to build this routine.'}</Text>
          </View>
        }
      />

      <View style={styles.actions}>
        <TouchableOpacity
          style={styles.addBtn}
          onPress={() => navigation.navigate('ExercisePicker', { templateId })}
          activeOpacity={0.8}
          accessibilityRole="button"
          testID="template-add-exercise-btn"
        >
          <Ionicons name="add" size={19} color={colors.primary} />
          <Text style={styles.addBtnText}>Add exercise</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.startBtn, (exercises.length === 0 || loadError) && styles.startBtnDisabled]}
          onPress={handleStartRoutine}
          disabled={exercises.length === 0 || loadError}
          accessibilityRole="button"
          accessibilityState={{ disabled: exercises.length === 0 || loadError }}
          testID="start-routine-btn"
        >
          <Text style={styles.startBtnText}>Start routine</Text>
          <Ionicons name="arrow-forward" size={18} color={colors.background} />
        </TouchableOpacity>
      </View>

      {/* Rename Modal */}
      <Modal visible={showRenameModal} transparent animationType="fade" onRequestClose={() => { if (!renaming) setShowRenameModal(false); }}>
        <KeyboardAvoidingView behavior="padding" style={modalStyles.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => { if (!renaming) setShowRenameModal(false); }}
            accessible={false}
            importantForAccessibility="no"
            testID="rename-routine-backdrop"
          />
          <View style={modalStyles.card}>
            <Text style={modalStyles.title}>Rename routine</Text>
            <TextInput
              style={modalStyles.input}
              value={renameValue}
              onChangeText={setRenameValue}
              placeholder="Routine name"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="Routine name"
              autoFocus
              onSubmitEditing={handleRenameConfirm}
              testID="rename-routine-name-input"
            />
            <View style={modalStyles.actions}>
              <TouchableOpacity onPress={() => setShowRenameModal(false)} disabled={renaming} style={modalStyles.cancelBtn}>
                <Text style={modalStyles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleRenameConfirm} disabled={!renameValue.trim() || renaming} style={[modalStyles.confirmBtn, { backgroundColor: colors.primary, opacity: renameValue.trim() && !renaming ? 1 : 0.5 }]}>
                <Text style={modalStyles.confirmText}>{renaming ? 'Saving…' : 'Save'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  nameRow: {
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: layout.screenPaddingH,
    paddingVertical: spacing.lg,
  },
  nameValue: {
    color: colors.text,
    fontSize: fontSize.title,
    fontWeight: fontWeight.medium,
  },
  renameButton: { alignSelf: 'flex-start', minHeight: layout.touchMin, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  renameText: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  description: { color: colors.textSecondary, fontSize: fontSize.sm, lineHeight: 19 },
  restOverride: { color: colors.textSecondary, fontSize: fontSize.sm, marginTop: spacing.sm },
  list: {
    paddingHorizontal: layout.screenPaddingH,
    paddingVertical: spacing.md,
    paddingBottom: spacing.lg,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyState: {
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
  },
  empty: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginTop: spacing.md,
  },
  emptySub: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  retryButton: { minHeight: layout.touchMin, justifyContent: 'center', paddingHorizontal: spacing.md, marginTop: spacing.sm },
  retryText: { color: colors.primary, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  card: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingVertical: spacing.lg,
  },
  cardDragging: {
    opacity: 0.9,
    shadowColor: colors.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  dragHandle: {
    minWidth: layout.touchMin,
    minHeight: layout.touchMin,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -spacing.sm,
    marginRight: spacing.xs,
  },
  exerciseName: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    flex: 1,
  },
  muscles: {
    color: colors.textSecondary,
    fontSize: fontSize.xs,
    marginTop: spacing.xs,
  },
  controlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: spacing.md,
    gap: spacing.sm,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  stepperGroup: {
    minWidth: 96,
    flexGrow: 1,
    alignItems: 'flex-start',
  },
  stepperLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  stepperBtnRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  stepperBtn: {
    width: layout.touchMin,
    height: layout.touchMin,
    borderRadius: borderRadius.md,
    backgroundColor: colors.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  removeBtn: {
    minWidth: layout.touchMin,
    minHeight: layout.touchMin,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actions: { paddingHorizontal: layout.screenPaddingH, paddingTop: spacing.sm, paddingBottom: spacing.lg, gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: layout.touchMin,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addBtnText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  startBtn: { minHeight: layout.buttonHeight, borderRadius: borderRadius.md, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  startBtnDisabled: { opacity: 0.5 },
  startBtnText: { color: colors.background, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
});
