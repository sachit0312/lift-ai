import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, TextInput, StyleSheet, ScrollView,
  Keyboard, Modal, Alert, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import type { TemplatesStackParamList } from '../navigation/TabNavigator';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout, chipStyles } from '../theme';
import { filterExercises } from '../utils/exerciseSearch';
import { MUSCLE_GROUPS } from '../constants/exercise';
import ExerciseEquipmentOptions from '../components/ExerciseEquipmentOptions';
import { descriptionWithEquipment, exerciseEquipmentLabel, exerciseTypeForEquipment, getExerciseEquipment, type EquipmentType } from '../utils/exerciseEquipment';
import { getAllExercises, createExercise, addExerciseToTemplate, getTemplateExercises, upsertExerciseNote } from '../services/database';
import { syncTemplateExerciseChanges, fireAndForgetSync } from '../services/sync';
import type { Exercise } from '../types/database';
import * as Sentry from '@sentry/react-native';

type RouteProp = NativeStackScreenProps<TemplatesStackParamList, 'ExercisePicker'>['route'];
type Nav = NativeStackNavigationProp<TemplatesStackParamList, 'ExercisePicker'>;

export default function ExercisePickerScreen() {
  const route = useRoute<RouteProp>();
  const navigation = useNavigation<Nav>();
  const { templateId } = route.params;

  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [search, setSearch] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const hasLoadedOnce = useRef(false);

  // New exercise form state
  const [newName, setNewName] = useState('');
  const [newEquipment, setNewEquipment] = useState<EquipmentType>('free_weights');
  const [newMuscles, setNewMuscles] = useState<string[]>([]);
  const [newExNotes, setNewExNotes] = useState('');
  const [validationError, setValidationError] = useState('');
  /** The ref prevents a second tap before `saving` has re-rendered. */
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const equipmentTouchedRef = useRef(false);
  // A note or membership write can fail after the definition is created. Retry
  // the remaining steps against that ID instead of creating a duplicate.
  const createdExerciseRef = useRef<Exercise | null>(null);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  const loadExercises = useCallback(() => {
    if (!hasLoadedOnce.current) setLoading(true);
    setLoadError(false);
    getAllExercises().then(setExercises)
      .catch((e: unknown) => { if (__DEV__) console.error('Failed to load exercises', e); Sentry.captureException(e); setLoadError(true); })
      .finally(() => { setLoading(false); hasLoadedOnce.current = true; });
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadExercises();
    }, [loadExercises]),
  );

  const filtered = useMemo(() => filterExercises(exercises, search), [exercises, search]);

  const handlePick = useCallback(async (exercise: Exercise) => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      setSaving(true);
      await addExerciseToTemplate(templateId, exercise.id);
      syncTemplateExerciseChanges().catch(e => Sentry.captureException(e));
      if (isMountedRef.current) navigation.goBack();
    } catch (e: unknown) {
      if (__DEV__) console.error('Failed to add exercise to template', e);
      Sentry.captureException(e);
      Alert.alert('Error', 'Failed to add exercise. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [templateId, navigation]);

  const resetForm = () => {
    setNewName('');
    setNewEquipment('free_weights');
    equipmentTouchedRef.current = false;
    setNewMuscles([]);
    setNewExNotes('');
    setValidationError('');
    createdExerciseRef.current = null;
  };

  const closeCreate = () => {
    if (savingRef.current) return;
    if (createdExerciseRef.current) {
      Alert.alert('Exercise already created', 'It will remain in your library even if you leave without adding it to this routine.', [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Leave in library', onPress: () => { resetForm(); setShowCreateModal(false); loadExercises(); } },
      ]);
      return;
    }
    resetForm();
    setShowCreateModal(false);
  };

  const handleCreate = async () => {
    if (!newName.trim()) {
      setValidationError('Exercise name is required');
      return;
    }
    if (newMuscles.length === 0) {
      setValidationError('Choose at least one muscle group');
      return;
    }
    setValidationError('');
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const exercise = createdExerciseRef.current ?? await createExercise({
        name: newName.trim(),
        type: exerciseTypeForEquipment(newEquipment),
        muscle_groups: newMuscles,
        training_goal: 'hypertrophy',
        description: descriptionWithEquipment('', newEquipment),
      });
      if (!createdExerciseRef.current) {
        createdExerciseRef.current = exercise;
        fireAndForgetSync();
      }
      if (newExNotes.trim()) {
        await upsertExerciseNote(exercise.id, 'form_notes', newExNotes.trim());
      }
      const membership = await getTemplateExercises(templateId);
      if (!membership.some(row => row.exercise_id === exercise.id)) {
        await addExerciseToTemplate(templateId, exercise.id);
      }
      fireAndForgetSync();
      syncTemplateExerciseChanges().catch(e => Sentry.captureException(e));
      resetForm();
      setShowCreateModal(false);
      if (isMountedRef.current) navigation.goBack();
    } catch (e: unknown) {
      if (__DEV__) console.error('Failed to create exercise', e);
      Sentry.captureException(e);
      Alert.alert(
        createdExerciseRef.current ? 'Exercise created' : 'Couldn’t create exercise',
        createdExerciseRef.current
          ? 'It was saved to your library but not fully added to this routine. Try again to finish adding it.'
          : 'Your exercise was not saved. Try again.',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const renderItem = useCallback(({ item }: { item: Exercise }) => (
    <TouchableOpacity style={styles.card} onPress={() => handlePick(item)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={`Add ${item.name} to routine`}>
      <View style={styles.cardContent}>
        <Text style={styles.exerciseName}>{item.name}</Text>
        <Text style={styles.muscles}>{exerciseEquipmentLabel(item)}{item.muscle_groups.length > 0 ? ` · ${item.muscle_groups.join(', ')}` : ''}</Text>
      </View>
      <Ionicons name="add" size={22} color={colors.primary} style={styles.rowIcon} />
    </TouchableOpacity>
  ), [handlePick]);

  const renderCreateModal = () => (
    <Modal
      visible={showCreateModal}
      animationType="slide"
      testID="create-exercise-modal"
      // Ignore hardware/back dismissal mid-save for the same reason the buttons are disabled.
      onRequestClose={closeCreate}
    >
      <SafeAreaView style={styles.createModalContainer}>
        <View style={styles.createModalHeader}>
          <TouchableOpacity
            onPress={closeCreate}
            disabled={saving}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel="Close create exercise"
          >
            <Ionicons name="close" size={24} color={saving ? colors.textMuted : colors.text} />
          </TouchableOpacity>
          <Text style={styles.createModalTitle}>Create Exercise</Text>
          <View style={{ width: 24 }} />
        </View>
        <ScrollView style={styles.createModalBody} automaticallyAdjustKeyboardInsets keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled">
          <Text style={styles.label}>Name</Text>
          <TextInput
            style={[styles.input, validationError ? styles.inputError : null]}
            value={newName}
            onChangeText={(v) => {
              setNewName(v);
              if (!equipmentTouchedRef.current) setNewEquipment(getExerciseEquipment({ name: v, type: 'weighted', description: '' }));
              setValidationError('');
            }}
            editable={!createdExerciseRef.current}
            maxLength={60}
            autoCorrect={false}
            placeholder='e.g. "Incline Dumbbell Press"'
            placeholderTextColor={colors.textMuted}
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
            testID="exercise-name-input"
          />
          {validationError === 'Exercise name is required' ? <Text style={styles.errorText}>{validationError}</Text> : null}

          <Text style={styles.label}>Equipment</Text>
          <ExerciseEquipmentOptions value={newEquipment} onChange={value => { equipmentTouchedRef.current = true; setNewEquipment(value); }} disabled={!!createdExerciseRef.current} />

          <Text style={styles.label}>Muscle Groups</Text>
          <View style={[chipStyles.muscleGrid, { marginTop: spacing.xs }]}>
            {MUSCLE_GROUPS.map((mg) => {
              const selected = newMuscles.includes(mg);
              return (
                <TouchableOpacity
                  key={mg}
                  testID={`muscle-${mg}`}
                  style={[
                    chipStyles.muscleChip,
                    selected && chipStyles.muscleChipSelected,
                    createdExerciseRef.current && styles.lockedOption,
                  ]}
                  onPress={() => {
                    setValidationError('');
                    setNewMuscles((prev) =>
                      selected ? prev.filter((m) => m !== mg) : [...prev, mg],
                    );
                  }}
                  disabled={!!createdExerciseRef.current}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected, disabled: !!createdExerciseRef.current }}
                >
                  <Text style={[chipStyles.chipText, selected && styles.selectedOptionText]}>
                    {mg}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {validationError === 'Choose at least one muscle group' ? <Text style={styles.errorText}>{validationError}</Text> : null}

          <Text style={styles.label}>Form Notes (optional)</Text>
          <TextInput
            style={[styles.input, styles.textArea]}
            value={newExNotes}
            onChangeText={setNewExNotes}
            placeholder="Form cues, setup notes..."
            placeholderTextColor={colors.textMuted}
            multiline
            numberOfLines={2}
            testID="exercise-notes-input"
          />

          {/* Disabled while saving. React Native presents Modal in its own native layer, so
              the screen-level saving overlay renders BEHIND this modal and cannot block it —
              without these guards the user could tap Cancel mid-push, believe they had
              backed out, and still end up with the exercise added and the screen popped. */}
          <TouchableOpacity
            style={[styles.saveBtn, saving && styles.btnDisabled]}
            onPress={handleCreate}
            activeOpacity={0.8}
            disabled={saving}
            testID="save-exercise-btn"
          >
            {saving ? (
              <ActivityIndicator color={colors.background} style={{ marginRight: spacing.sm }} />
            ) : (
              <Ionicons name="checkmark-circle" size={18} color={colors.background} style={{ marginRight: spacing.sm }} />
            )}
            <Text style={styles.saveBtnText}>{saving ? 'Saving…' : 'Save and add to routine'}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.cancelBtn, saving && styles.btnDisabled]}
            onPress={closeCreate}
            activeOpacity={0.8}
            disabled={saving}
          >
            <Text style={styles.cancelBtnText}>Cancel</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.searchContainer}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} style={styles.searchIcon} />
        <TextInput
          style={styles.searchBar}
          value={search}
          onChangeText={setSearch}
          placeholder="Search by name or muscle group..."
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="Search exercises to add"
          testID="picker-exercise-search"
        />
        {search.length > 0 && (
          <TouchableOpacity onPress={() => setSearch('')} style={styles.clearSearch} accessibilityRole="button" accessibilityLabel="Clear exercise search">
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      <TouchableOpacity
        style={styles.createToggle}
        onPress={() => {
          const name = filtered.length === 0 ? search.trim() : '';
          equipmentTouchedRef.current = false;
          setNewName(name);
          setNewEquipment(getExerciseEquipment({ name, type: 'weighted', description: '' }));
          setShowCreateModal(true);
        }}
        activeOpacity={0.7}
        testID="create-exercise-toggle"
        accessibilityRole="button"
      >
        <Ionicons name="add" size={19} color={colors.primary} style={{ marginRight: spacing.sm }} />
        <Text style={styles.createToggleText}>Create exercise</Text>
      </TouchableOpacity>

      {loadError && exercises.length > 0 ? (
        <View style={styles.loadErrorRow}>
          <Text style={styles.emptyHint}>Couldn’t refresh exercises.</Text>
          <TouchableOpacity style={styles.retryButton} onPress={loadExercises} accessibilityRole="button" testID="retry-exercise-picker"><Text style={styles.retryText}>Retry</Text></TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={filtered}
        keyExtractor={(e) => e.id}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.empty}>
              {loadError ? 'Couldn’t load exercises' : search ? 'No matching exercises' : 'No exercises yet'}
            </Text>
            <Text style={styles.emptyHint}>{loadError ? 'Try again to see your library.' : search ? 'Create a new exercise with this name or try another search.' : 'Create the first exercise for this routine.'}</Text>
            {loadError ? <TouchableOpacity style={styles.retryButton} onPress={loadExercises} accessibilityRole="button" testID="retry-exercise-picker"><Text style={styles.retryText}>Retry</Text></TouchableOpacity> : null}
          </View>
        }
      />

      {renderCreateModal()}

      {/* Blocks input and shows progress while the row is written and pushed. Without this
          the screen looked frozen for the duration of the network round trip. */}
      {saving && (
        <View style={styles.savingOverlay} pointerEvents="auto" testID="picker-saving-overlay">
          <ActivityIndicator color={colors.primary} size="large" />
          <Text style={styles.savingText}>Adding exercise…</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  selectedOptionText: { color: colors.background },
  lockedOption: { opacity: 0.7 },
  closeButton: { width: layout.touchMin, height: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  clearSearch: { width: layout.touchMin, height: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  btnDisabled: {
    opacity: 0.5,
  },
  savingOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.overlay,
  },
  savingText: {
    marginTop: spacing.md,
    color: colors.text,
    fontSize: fontSize.md,
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.border,
    marginHorizontal: layout.screenPaddingH,
    marginTop: spacing.lg,
    marginBottom: 0,
    paddingHorizontal: spacing.md,
  },
  searchIcon: {
    marginRight: spacing.sm,
  },
  searchBar: {
    flex: 1,
    paddingVertical: spacing.md,
    color: colors.text,
    fontSize: fontSize.md,
  },
  createToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    marginHorizontal: layout.screenPaddingH,
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
    minHeight: layout.touchMin,
  },
  createToggleText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  createModalContainer: {
    flex: 1,
    backgroundColor: colors.background,
  },
  createModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  createModalTitle: {
    color: colors.text,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  createModalBody: {
    flex: 1,
    padding: spacing.md,
  },
  label: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    marginBottom: spacing.xs,
    marginTop: spacing.sm,
  },
  input: {
    backgroundColor: colors.background,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    color: colors.text,
    fontSize: fontSize.md,
  },
  inputError: {
    borderColor: colors.error,
  },
  textArea: {
    minHeight: 60,
    textAlignVertical: 'top',
  },
  errorText: {
    color: colors.error,
    fontSize: fontSize.xs,
    marginTop: spacing.xs,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    minHeight: layout.buttonHeight,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: spacing.lg,
  },
  saveBtnText: {
    color: colors.background,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  cancelBtn: {
    padding: spacing.sm,
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  cancelBtnText: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
  },
  list: {
    paddingHorizontal: layout.screenPaddingH,
    paddingBottom: 100,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 64,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  cardContent: {
    flex: 1,
    paddingVertical: spacing.md,
  },
  rowIcon: { marginLeft: spacing.sm },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  exerciseName: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    flex: 1,
  },
  badge: {
    borderRadius: borderRadius.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    marginLeft: spacing.sm,
  },
  badgeText: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
  },
  muscles: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    marginTop: spacing.xs,
  },
  emptyState: {
    alignItems: 'center',
    marginTop: spacing.xxl,
  },
  empty: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginTop: spacing.md,
  },
  emptyHint: { color: colors.textSecondary, fontSize: fontSize.sm, lineHeight: 20, textAlign: 'center', marginTop: spacing.xs },
  retryButton: { minHeight: layout.touchMin, paddingHorizontal: spacing.md, justifyContent: 'center', marginTop: spacing.sm },
  retryText: { color: colors.primary, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  loadErrorRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: layout.screenPaddingH },
});
