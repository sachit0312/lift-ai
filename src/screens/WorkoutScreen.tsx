// WorkoutScreen - handles both idle and active workout states
import React, { useCallback, useEffect, useLayoutEffect, useRef, useMemo, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  FlatList,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  TextInput,
  ActivityIndicator,
  Modal,
  LayoutAnimation,
  UIManager,
  Platform,
  AppState,
  Alert,
} from 'react-native';
import * as Sentry from '@sentry/react-native';
import { getAllTemplates, stampExerciseOrder, saveExerciseRestDefault } from '../services/database';
import { isSampleProfile } from '../services/sampleProfile';
import { moveExercise, normalizeExerciseOrder, setOrderEntries } from '../utils/workoutOrder';
import { useRestTimer } from '../hooks/useRestTimer';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNotesDebounce } from '../hooks/useNotesDebounce';
import { useWidgetBridge } from '../hooks/useWidgetBridge';
import { useExerciseBlocks } from '../hooks/useExerciseBlocks';
import { useSetCompletion } from '../hooks/useSetCompletion';
import { useWorkoutLifecycle } from '../hooks/useWorkoutLifecycle';
import type { ExerciseBlock } from '../types/workout';
import type { Exercise, Workout, ExerciseWithNotes } from '../types/database';
import { colors, spacing, fontSize, modalStyles } from '../theme';
import { MUSCLE_GROUPS } from '../constants/exercise';
import ExerciseEquipmentOptions from '../components/ExerciseEquipmentOptions';
import { exerciseEquipmentLabel } from '../utils/exerciseEquipment';
import { filterExercises } from '../utils/exerciseSearch';
import { startWorkoutActivity } from '../services/liveActivity';
import { RestTimerBar, ElapsedTimer } from '../components/WorkoutTimers';
import ExerciseDetailModal from '../components/ExerciseDetailModal';
import ExerciseBlockItem from '../components/ExerciseBlockItem';
import WorkoutSummary from '../components/WorkoutSummary';
import NoActiveWorkout from '../components/WorkoutIdleScreen';
import ConfettiCannon from 'react-native-confetti-cannon';
import DraggableFlatList, { RenderItemParams, ScaleDecorator } from 'react-native-draggable-flatlist';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { styles } from './WorkoutScreen.styles';

// Enable LayoutAnimation on Android
if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// Pre-allocated style/hitSlop objects to avoid re-creation in render loops
const HIT_SLOP_10 = { top: 10, bottom: 10, left: 10, right: 10 };

// ─── Main Component ───

export interface WorkoutScreenProps {
  startTemplateRequest?: { id: string; requestId: string };
  onStartTemplateHandled?: () => void;
  onOpenRoutines?: () => void;
  onOpenAccount?: () => void;
}

export default function WorkoutScreen({
  startTemplateRequest, onStartTemplateHandled, onOpenRoutines, onOpenAccount,
}: WorkoutScreenProps) {
  // Shared refs (created at component level to avoid circular hook deps)
  const [confettiKey, setConfettiKey] = useState(0);
  const onConfetti = useCallback(() => setConfettiKey(k => k + 1), []);
  const blocksRef = useRef<ExerciseBlock[]>([]);
  const workoutRef = useRef<Workout | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const blockPositionsRef = useRef<Record<string, number>>({});
  const pendingScrollIdRef = useRef<string | null>(null);
  const previousExerciseIdsRef = useRef<Set<string>>(new Set());
  const [openExerciseId, setOpenExerciseId] = useState<string | null>(null);
  const [showWorkoutOrder, setShowWorkoutOrder] = useState(false);

  // Notes debouncing (extracted to hook)
  const { debouncedSaveNotes, flushPendingNotes, clearPendingNotes } = useNotesDebounce();

  // Rest timer (extracted to hook)
  const syncWidgetStateRef = useRef<(blocks?: ExerciseBlock[], isResting?: boolean, restEnd?: number, restingExerciseId?: string, restTotalSeconds?: number) => void>(() => {});
  const onRestEnd = useCallback(() => {
    syncWidgetStateRef.current(undefined, false, 0);
  }, []);
  const onRestUpdate = useCallback((resting: boolean, endTime: number, restingExerciseId?: string, totalSeconds?: number) => {
    syncWidgetStateRef.current(undefined, resting, endTime, restingExerciseId, totalSeconds);
  }, []);
  const {
    restTotal, restExerciseName, restExerciseId,
    isResting, currentEndTime,
    startRestTimer, adjustRestTimer, dismissRest, hasActiveRest, restoreRestTimer,
  } = useRestTimer({ onRestEnd, onRestUpdate, workoutRef });

  // Widget bridge hook
  const {
    lastActiveBlockRef,
    syncWidgetState,
  } = useWidgetBridge({
    blocksRef,
    isResting,
    restEndTime: currentEndTime,
    restingExerciseId: restExerciseId,
  });

  // Keep ref in sync so rest timer callbacks always get latest syncWidgetState
  syncWidgetStateRef.current = syncWidgetState;

  // Exercise blocks hook (state + mutation handlers)
  const {
    exerciseBlocks, setExerciseBlocks,
    originalBestE1RMRef, currentBestE1RMRef, prSetIdsRef,
    flushPendingSetWrites, clearPendingSetWrites, saveSet, changingBlocks,
    handleSetChange, handleCycleTag, handleAddSet, handleDeleteSet,
    handleToggleMachineNotes, handleAdjustExerciseRest,
    handleMachineNotesChange, handleRemoveExercise,
  } = useExerciseBlocks({
    workoutRef,
    blocksRef,
    lastActiveBlockRef,
    debouncedSaveNotes,
  });

  // Workout lifecycle hook (loading, start/finish, add exercise, etc.)
  const lifecycle = useWorkoutLifecycle({
    changingBlocks,
    workoutRef,
    setExerciseBlocks,
    exerciseBlocks,
    blocksRef,
    originalBestE1RMRef,
    currentBestE1RMRef,
    prSetIdsRef,
    lastActiveBlockRef,
    syncWidgetState,
    dismissRest,
    restoreRestTimer,
    debouncedSaveNotes,
    flushPendingNotes,
    clearPendingNotes,
    flushPendingSetWrites,
    clearPendingSetWrites,
    startWorkoutActivity: (name, subtitle, startedAt) => {
      return startWorkoutActivity(name, subtitle, startedAt).catch(e => { Sentry.captureException(e); });
    },
  });

  // Set completion hook (handleToggleComplete, validation, reorder toast)
  const {
    validationErrors, reorderToast,
    handleToggleComplete,
  } = useSetCompletion({
    saveSet,
    blocksRef,
    setExerciseBlocks,
    prSetIdsRef,
    originalBestE1RMRef,
    currentBestE1RMRef,
    lastActiveBlockRef,
    workoutRef,
    startRestTimer,
    hasActiveRest,
    syncWidgetState,
    onConfetti,
  });

  // Stable callback for PR badge checks (avoids passing Set as prop)
  const isPRSet = useCallback((setId: string) => prSetIdsRef.current.has(setId), []);
  const handledTemplateRequestRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!startTemplateRequest || lifecycle.loading || handledTemplateRequestRef.current === startTemplateRequest.requestId) return;
    handledTemplateRequestRef.current = startTemplateRequest.requestId;
    if (lifecycle.activeWorkout || workoutRef.current) {
      onStartTemplateHandled?.();
      return;
    }
    const requestedId = startTemplateRequest.id;
    const cached = lifecycle.templates.find(item => item.id === requestedId);
    void (async () => {
      try {
        const template = cached ?? (await getAllTemplates()).find(item => item.id === requestedId);
        if (!mountedRef.current) return;
        if (!template) {
          Alert.alert('Routine unavailable', 'This routine could not be found. Try opening it again.');
          return;
        }
        if (!workoutRef.current) await lifecycle.handleStartFromTemplate(template);
      } catch (e) {
        Sentry.captureException(e);
        if (mountedRef.current) Alert.alert('Could not start routine', 'Please try again.');
      } finally {
        if (mountedRef.current) onStartTemplateHandled?.();
      }
    })();
  }, [startTemplateRequest, lifecycle.loading, lifecycle.activeWorkout, lifecycle.templates, onStartTemplateHandled]);

  useLayoutEffect(() => {
    const previousIds = previousExerciseIdsRef.current;
    const added = previousIds.size > 0
      ? exerciseBlocks.find(block => !previousIds.has(block.exercise.id))
      : null;
    const ids = new Set(exerciseBlocks.map(block => block.exercise.id));
    previousExerciseIdsRef.current = ids;
    const nextOpen = added?.exercise.id
      ?? (openExerciseId && ids.has(openExerciseId) ? openExerciseId
        : previousIds.size === 0 || openExerciseId ? exerciseBlocks[0]?.exercise.id ?? null : null);
    setOpenExerciseId(nextOpen);
    const moved = nextOpen && previousIds.has(nextOpen)
      && [...previousIds].indexOf(nextOpen) !== exerciseBlocks.findIndex(block => block.exercise.id === nextOpen);
    if (nextOpen && (added || moved)) {
      pendingScrollIdRef.current = nextOpen;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const y = blockPositionsRef.current[nextOpen];
        if (y != null && pendingScrollIdRef.current === nextOpen) {
          scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.md), animated: true });
          pendingScrollIdRef.current = null;
        }
      }));
    }
  }, [exerciseBlocks, openExerciseId]);

  const handleToggleExercise = useCallback((exerciseId: string) => {
    const opening = openExerciseId !== exerciseId;
    pendingScrollIdRef.current = opening ? exerciseId : null;
    setOpenExerciseId(opening ? exerciseId : null);
    if (opening) requestAnimationFrame(() => requestAnimationFrame(() => {
      const y = blockPositionsRef.current[exerciseId];
      if (y != null && pendingScrollIdRef.current === exerciseId) {
        scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.md), animated: true });
        pendingScrollIdRef.current = null;
      }
    }));
  }, [openExerciseId]);

  const handleBlockLayout = useCallback((exerciseId: string, y: number) => {
    blockPositionsRef.current[exerciseId] = y;
    if (pendingScrollIdRef.current === exerciseId) {
      scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.md), animated: true });
      pendingScrollIdRef.current = null;
    }
  }, []);

  const applyExerciseOrder = useCallback((orderedBlocks: ExerciseBlock[]) => {
    const workout = workoutRef.current;
    if (!workout) return;
    const blocks = blocksRef.current;
    const order = orderedBlocks.map(block => block.exercise.id);
    const byId = new Map(blocks.map(block => [block.exercise.id, block]));
    if (order.length !== blocks.length || new Set(order).size !== blocks.length || order.some(id => !byId.has(id))) return;
    // The drag gesture can outlive a set or note update. Only take the order from its snapshot.
    const next = normalizeExerciseOrder(order.map(id => byId.get(id)!));
    if (next.every((block, index) => block.exercise.id === blocks[index].exercise.id)) return;
    const activeId = blocks[lastActiveBlockRef.current]?.exercise.id;
    lastActiveBlockRef.current = Math.max(0, next.findIndex(block => block.exercise.id === activeId));
    blocksRef.current = next;
    setExerciseBlocks(next);
    stampExerciseOrder(workout.id, setOrderEntries(next)).catch(e => Sentry.captureException(e));
    syncWidgetState(next);
  }, [lastActiveBlockRef, setExerciseBlocks, syncWidgetState]);

  const handleMoveExercise = useCallback((exerciseId: string, delta: number) => {
    const blocks = blocksRef.current;
    const index = blocks.findIndex(block => block.exercise.id === exerciseId);
    if (index < 0) return;
    applyExerciseOrder(moveExercise(blocks, exerciseId, index + delta));
  }, [applyExerciseOrder]);

  const renderWorkoutOrderItem = useCallback(({ item, getIndex, drag, isActive }: RenderItemParams<ExerciseBlock>) => {
    const index = getIndex() ?? 0;
    return <ScaleDecorator>
      <View style={[styles.workoutOrderItem, isActive && styles.workoutOrderItemActive]} testID={`workout-order-row-${index}`}>
        <TouchableOpacity style={styles.workoutOrderDrag} onLongPress={drag} delayLongPress={150}
          accessibilityRole="button" accessibilityLabel={`Drag ${item.exercise.name} to reorder`} testID={`drag-workout-order-${index}`}>
          <Ionicons name="reorder-three" size={24} color={colors.textSecondary} />
        </TouchableOpacity>
        <Text style={styles.workoutOrderName} numberOfLines={2}>{item.exercise.name}</Text>
        {([-1, 1] as const).map(delta => {
          const disabled = delta < 0 ? index === 0 : index === exerciseBlocks.length - 1;
          return <TouchableOpacity key={delta} style={styles.workoutOrderMove} disabled={disabled}
            onPress={() => handleMoveExercise(item.exercise.id, delta)}
            accessibilityRole="button" accessibilityLabel={`Move ${item.exercise.name} ${delta < 0 ? 'up' : 'down'}`}
            accessibilityState={{ disabled }} testID={`workout-order-${delta < 0 ? 'up' : 'down'}-${index}`}>
            <Ionicons name={delta < 0 ? 'chevron-up' : 'chevron-down'} size={22} color={disabled ? colors.border : colors.text} />
          </TouchableOpacity>;
        })}
      </View>
    </ScaleDecorator>;
  }, [exerciseBlocks.length, handleMoveExercise]);

  // Update exercise blocks when notes change in detail modal
  const handleExerciseUpdated = useCallback((updated: ExerciseWithNotes) => {
    const { form_notes, machine_notes, ...exercise } = updated;
    setExerciseBlocks(prev => prev.map(block =>
      block.exercise.id === updated.id
        ? { ...block, exercise, machineNotes: machine_notes ?? '' }
        : block
    ));
  }, [setExerciseBlocks]);

  // Cleanup on unmount: flush pending writes
  useEffect(() => {
    const flush = () => {
      flushPendingSetWrites().catch(e => Sentry.captureException(e));
      flushPendingNotes().catch(e => Sentry.captureException(e));
    };
    const subscription = AppState.addEventListener('change', state => { if (state !== 'active') flush(); });
    return () => { subscription.remove(); flush(); };
  }, []);

  // ─── Memoized values ───

  const { completedSetsCount, totalSetsCount } = useMemo(() => ({
    completedSetsCount: exerciseBlocks.reduce((sum, b) => sum + b.sets.filter(s => s.is_completed).length, 0),
    totalSetsCount: exerciseBlocks.reduce((sum, b) => sum + b.sets.length, 0),
  }), [exerciseBlocks]);

  const filteredExercises = useMemo(
    () => filterExercises(lifecycle.availableExercises, lifecycle.exerciseSearch)
      .filter(exercise => !exerciseBlocks.some(block => block.exercise.id === exercise.id)),
    [lifecycle.availableExercises, lifecycle.exerciseSearch, exerciseBlocks],
  );

  // Pre-compute per-block validation error keys for O(1) areEqual comparison
  const blockErrorKeys = useMemo(() => {
    const lists: Record<number, string[]> = {};
    for (const key of Object.keys(validationErrors)) {
      const bi = parseInt(key.split('-')[0], 10);
      (lists[bi] ??= []).push(key);
    }
    const map: Record<number, string> = {};
    for (const [bi, keys] of Object.entries(lists)) {
      map[Number(bi)] = keys.sort().join(',');
    }
    return map;
  }, [validationErrors]);

  // ─── Render ───

  if (lifecycle.loading) {
    return (
      <SafeAreaView style={styles.centered} edges={['top']}>
        <ActivityIndicator color={colors.primary} size="large" />
      </SafeAreaView>
    );
  }

  if (lifecycle.showSummary) {
    return (
      <WorkoutSummary
        summaryStats={lifecycle.summaryStats}
        templateUpdatePlan={lifecycle.templateUpdatePlan}
        templateChangeDescriptions={lifecycle.templateChangeDescriptions}
        onUpdateTemplate={lifecycle.handleUpdateTemplate}
        onDismiss={lifecycle.handleDismissSummary}
      />
    );
  }

  if (!lifecycle.activeWorkout) {
    return (
      <>
        <NoActiveWorkout templates={lifecycle.templates} upcomingWorkout={lifecycle.upcomingWorkout} onStartTemplate={lifecycle.handleTemplatePress} onStartEmpty={lifecycle.handleStartEmpty} onStartUpcoming={lifecycle.handleStartFromUpcoming} startingTemplateId={lifecycle.startingTemplateId} lastPerformed={lifecycle.lastPerformed} {...{ onOpenRoutines, onOpenAccount }} />
        <Modal
          visible={!!lifecycle.previewTemplate}
          transparent
          animationType="fade"
          onRequestClose={() => lifecycle.setPreviewTemplate(null)}
        >
          <View style={modalStyles.overlay}>
            <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => lifecycle.setPreviewTemplate(null)} />
            <View accessibilityViewIsModal style={[modalStyles.card, { maxHeight: '70%' }]}>
              <Text style={modalStyles.title}>{lifecycle.previewTemplate?.name}</Text>

              {lifecycle.loadingPreview ? (
                <ActivityIndicator color={colors.primary} style={{ marginVertical: spacing.xl }} />
              ) : (
                <FlatList
                  data={lifecycle.previewExercises}
                  keyExtractor={(item) => item.id}
                  style={{ marginVertical: spacing.md }}
                  renderItem={({ item, index }) => (
                    <View style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      paddingVertical: spacing.sm,
                      borderBottomWidth: index < lifecycle.previewExercises.length - 1 ? 1 : 0,
                      borderBottomColor: colors.border,
                    }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: colors.text, fontSize: fontSize.md }}>
                          {item.exercise?.name}
                        </Text>
                        <Text style={{ color: colors.textMuted, fontSize: fontSize.sm }}>
                          {item.warmup_sets > 0 ? `${item.warmup_sets}W + ${item.default_sets} sets` : `${item.default_sets} sets`} · {item.exercise?.muscle_groups?.join(', ') || item.exercise?.type}
                        </Text>
                      </View>
                    </View>
                  )}
                  ListEmptyComponent={
                    <Text style={{ color: colors.textMuted, textAlign: 'center' as const, marginVertical: spacing.lg }}>
                      No exercises in this template
                    </Text>
                  }
                />
              )}

              <View style={[modalStyles.actions, { justifyContent: 'space-between' }]}>
                <TouchableOpacity
                  style={[modalStyles.cancelBtn, { borderWidth: 1, borderColor: colors.error }]}
                  onPress={() => lifecycle.setPreviewTemplate(null)}
                >
                  <Text style={[modalStyles.cancelText, { color: colors.error }]}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[modalStyles.confirmBtn, { backgroundColor: colors.primary }]}
                  onPress={() => {
                    if (lifecycle.previewTemplate) {
                      lifecycle.setPreviewTemplate(null);
                      lifecycle.handleStartFromTemplate(lifecycle.previewTemplate);
                    }
                  }}
                  testID="start-from-template-btn"
                >
                  <Text style={modalStyles.confirmText}>Start Workout</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      </>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerRow1}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {lifecycle.templateName ?? 'Workout'}
          </Text>
          <TouchableOpacity style={styles.finishBtn} onPress={lifecycle.handleFinish} accessibilityRole="button" testID="finish-workout-btn">
            <Text style={styles.finishBtnText}>Finish</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={lifecycle.handleCancelWorkout} hitSlop={HIT_SLOP_10} style={styles.cancelBtn} accessibilityRole="button" accessibilityLabel="Cancel workout" testID="cancel-workout-btn">
            <Ionicons name="close" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
        <View style={styles.headerRow2}>
          <View style={styles.timerRow}>
            <Ionicons name="time-outline" size={17} color={colors.textSecondary} style={{ marginRight: spacing.xs }} />
            {lifecycle.activeWorkout?.started_at && <ElapsedTimer startedAt={lifecycle.activeWorkout.started_at} />}
            <Text style={styles.headerProgress}>  ·  </Text>
            <Text style={styles.headerProgress} testID="sets-progress">{completedSetsCount}/{totalSetsCount} sets</Text>
          </View>
          <View style={styles.headerMeta}>
            {isSampleProfile && <Text style={styles.headerProgress} testID="sample-active-workout">Sample</Text>}
            {exerciseBlocks.length > 1 && <TouchableOpacity style={styles.openWorkoutOrder} onPress={() => setShowWorkoutOrder(true)}
              accessibilityRole="button" accessibilityLabel="Reorder exercises" testID="open-workout-order">
              <Ionicons name="reorder-three" size={19} color={colors.primary} />
              <Text style={styles.openWorkoutOrderText}>Reorder</Text>
            </TouchableOpacity>}
          </View>
        </View>
        <View style={styles.progressTrack} accessibilityLabel={`${completedSetsCount} of ${totalSetsCount} sets complete`}>
          <View style={[styles.progressFill, { width: `${totalSetsCount ? (completedSetsCount / totalSetsCount) * 100 : 0}%` }]} />
        </View>
      </View>

      {reorderToast && (
        <View style={styles.reorderToast}>
          <Ionicons name="swap-vertical" size={14} color={colors.primary} style={{ marginRight: spacing.xs }} />
          <Text style={styles.reorderToastText}>{reorderToast} moved up</Text>
        </View>
      )}

      <ScrollView ref={scrollRef} style={styles.scrollView} contentContainerStyle={styles.scrollContent} automaticallyAdjustKeyboardInsets keyboardDismissMode="on-drag" keyboardShouldPersistTaps="always">
        {exerciseBlocks.length === 0 && (
          <Text style={styles.emptyWorkoutHint}>Add your first exercise to begin logging.</Text>
        )}
        {exerciseBlocks.map((block, blockIdx) => (
          <ExerciseBlockItem
            key={block.exercise.id}
            expanded={openExerciseId === block.exercise.id}
            onToggleExpanded={handleToggleExercise}
            onBlockLayout={handleBlockLayout}
            block={block}
            blockIdx={blockIdx}
            blockErrorKey={blockErrorKeys[blockIdx] ?? ''}
            lastInList={blockIdx === exerciseBlocks.length - 1}
            isPRSet={isPRSet}
            onSaveRestDefault={saveExerciseRestDefault}
            onAdjustRest={handleAdjustExerciseRest}
            onCycleTag={handleCycleTag}
            onDeleteSet={handleDeleteSet}
            onSetChange={handleSetChange}
            onToggleComplete={handleToggleComplete}
            onAddSet={handleAddSet}
            onToggleMachineNotes={handleToggleMachineNotes}
            onRemoveExercise={handleRemoveExercise}
            onMachineNotesChange={handleMachineNotesChange}
            onExercisePress={lifecycle.setHistoryExercise}
          />
        ))}

        <TouchableOpacity style={styles.addExerciseBtn} onPress={lifecycle.handleOpenAddExercise} accessibilityRole="button" testID="add-exercise-btn">
          <Ionicons name="add" size={20} color={colors.primary} />
          <Text style={styles.addExerciseBtnText}>Add exercise</Text>
        </TouchableOpacity>
        {/* Session Notes */}
        <View style={styles.sessionNotesSection}>
          <View style={styles.sessionNotesHeader}>
            <Text style={styles.sessionNotesLabel}>Session Notes</Text>
          </View>
          <TextInput
            style={styles.sessionNotesInput}
            value={lifecycle.workoutNotes}
            onChangeText={lifecycle.handleSessionNotesChange}
            placeholder="How did this session feel?"
            placeholderTextColor={colors.textMuted}
            multiline
            textAlignVertical="top"
            testID="session-notes-input"
          />
        </View>

      </ScrollView>

      {isResting && currentEndTime > 0 && (
        <View style={styles.bottomDock}>
          <RestTimerBar
            endTime={currentEndTime}
            totalSeconds={restTotal}
            exerciseName={restExerciseName}
            onAdjust={adjustRestTimer}
            onDismiss={dismissRest}
          />
        </View>
      )}

      <Modal visible={showWorkoutOrder} transparent animationType="slide" onRequestClose={() => setShowWorkoutOrder(false)}>
        <GestureHandlerRootView style={styles.workoutOrderOverlay}>
          <View style={styles.workoutOrderSheet}>
            <View style={styles.workoutOrderHeader}>
              <View style={styles.workoutOrderHeading}>
                <Text style={styles.workoutOrderTitle}>Exercise order</Text>
                <Text style={styles.workoutOrderHint}>Hold the handle to drag, or use the arrows.</Text>
              </View>
              <TouchableOpacity onPress={() => setShowWorkoutOrder(false)} style={styles.workoutOrderDone}
                accessibilityRole="button" accessibilityLabel="Done reordering exercises" testID="done-workout-order">
                <Text style={styles.workoutOrderDoneText}>Done</Text>
              </TouchableOpacity>
            </View>
            <DraggableFlatList data={exerciseBlocks} keyExtractor={item => item.exercise.id}
              renderItem={renderWorkoutOrderItem} onDragEnd={({ data }) => applyExerciseOrder(data)}
              contentContainerStyle={styles.workoutOrderList} testID="workout-order-list" />
          </View>
        </GestureHandlerRootView>
      </Modal>

      {/* Add exercise modal — lazy-mounted */}
      {lifecycle.showAddExercise && (
      <Modal visible transparent animationType="slide" onRequestClose={() => lifecycle.setShowAddExercise(false)}>
        <SafeAreaView edges={['top', 'bottom']} style={styles.addExerciseModal}>
          <View style={styles.addExerciseModalHeader}>
            <Text style={styles.addExerciseModalTitle}>Add Exercise</Text>
            <TouchableOpacity onPress={() => lifecycle.setShowAddExercise(false)} accessibilityRole="button" accessibilityLabel="Close exercise picker" style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
          </View>
          {!lifecycle.showCreateInWorkout && <View style={styles.addExerciseSearchContainer}>
            <Ionicons name="search-outline" size={16} color={colors.textMuted} style={{ marginRight: spacing.sm }} />
            <TextInput
              style={styles.addExerciseSearchInput}
              value={lifecycle.exerciseSearch}
              onChangeText={lifecycle.setExerciseSearch}
              placeholder="Search exercises..."
              placeholderTextColor={colors.textMuted}
              autoFocus
              testID="exercise-search"
            />
          </View>}
          <TouchableOpacity
            style={styles.createToggleInModal}
            accessibilityRole="button"
            testID="workout-create-exercise"
            accessibilityLabel={lifecycle.showCreateInWorkout ? 'Back to exercise list' : 'Create exercise'}
            onPress={() => {
              if (!lifecycle.showCreateInWorkout && !lifecycle.newExName) lifecycle.setNewExName(lifecycle.exerciseSearch.trim());
              lifecycle.setShowCreateInWorkout(!lifecycle.showCreateInWorkout);
            }}
          >
            <Ionicons name={lifecycle.showCreateInWorkout ? 'chevron-up' : 'add-circle-outline'} size={18} color={colors.primary} style={{ marginRight: spacing.sm }} />
            <Text style={styles.createToggleText}>
              {lifecycle.showCreateInWorkout ? 'Back to exercise list' : 'Create New Exercise'}
            </Text>
          </TouchableOpacity>

          {lifecycle.showCreateInWorkout && (
            <ScrollView style={styles.createFormInModal} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
              <Text style={styles.createLabel}>Name</Text>
              <TextInput
                style={[styles.createInput, lifecycle.newExValidation ? { borderColor: colors.error } : null]}
                value={lifecycle.newExName}
                onChangeText={(v) => { lifecycle.setNewExName(v); lifecycle.setNewExValidation(''); }}
                placeholder='e.g. "Incline Dumbbell Press"'
                placeholderTextColor={colors.textMuted}
                testID="workout-exercise-name-input"
                accessibilityLabel="Exercise name"
              />
              {lifecycle.newExValidation ? <Text style={styles.createErrorText}>{lifecycle.newExValidation}</Text> : null}

              <Text style={styles.createLabel}>Equipment</Text>
              <ExerciseEquipmentOptions value={lifecycle.newExType} onChange={lifecycle.setNewExType} />

              <Text style={styles.createLabel}>Muscle Groups</Text>
              <View style={styles.createChipRow}>
                {MUSCLE_GROUPS.map((mg) => {
                  const sel = lifecycle.newExMuscles.includes(mg);
                  return (
                    <TouchableOpacity
                      key={mg}
                      accessibilityRole="checkbox" accessibilityLabel={mg} accessibilityState={{ checked: sel }}
                      style={[styles.createChip, sel && styles.createChipSelected]}
                      onPress={() => lifecycle.setNewExMuscles((prev) => sel ? prev.filter(m => m !== mg) : [...prev, mg])}
                    >
                      <Text style={[styles.createChipText, sel && styles.createChipTextSelected]}>{mg}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={styles.createLabel}>Description (optional)</Text>
              <TextInput
                style={[styles.createInput, { minHeight: 50, textAlignVertical: 'top' }]}
                value={lifecycle.newExDescription}
                onChangeText={lifecycle.setNewExDescription}
                placeholder="Form cues, setup notes..."
                placeholderTextColor={colors.textMuted}
                multiline
              />

              <TouchableOpacity style={styles.createSaveBtn} onPress={lifecycle.handleCreateAndAddExercise} accessibilityRole="button" accessibilityLabel="Save and add to workout" testID="workout-save-exercise">
                <Ionicons name="checkmark-circle" size={18} color={colors.background} style={{ marginRight: spacing.sm }} />
                <Text style={styles.createSaveBtnText}>Save & Add to Workout</Text>
              </TouchableOpacity>
            </ScrollView>
          )}

          {!lifecycle.showCreateInWorkout && <FlatList
            data={filteredExercises}
            ListEmptyComponent={<Text style={[styles.emptyWorkoutHint, { paddingHorizontal: spacing.md }]}>{lifecycle.exerciseSearch.trim() ? 'No matching exercises.' : 'No more exercises to add. Create an exercise to continue.'}</Text>}
            keyExtractor={(item) => item.id}
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item: e }) => (
              <TouchableOpacity
                style={styles.addExerciseItem}
                onPress={() => lifecycle.handleAddExerciseToWorkout(e)}
                activeOpacity={0.7}
                testID={`exercise-item-${e.name.replace(/\s+/g, '-')}`}
              >
                <Text style={styles.addExerciseItemName}>{e.name}</Text>
                <Text style={styles.addExerciseItemMeta}>
                  {exerciseEquipmentLabel(e)} · {e.muscle_groups.join(', ') || 'No muscles set'}
                </Text>
              </TouchableOpacity>
            )}
          />}
        </SafeAreaView>
      </Modal>
      )}

      {/* Finish confirmation modal — lazy-mounted */}
      {lifecycle.showFinishModal && (
      <Modal visible transparent animationType="fade" onRequestClose={() => lifecycle.setShowFinishModal(false)}>
        <View style={modalStyles.overlay}>
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => lifecycle.setShowFinishModal(false)} />
          <View accessibilityViewIsModal style={modalStyles.card}>
            <Text style={modalStyles.title}>Finish Workout</Text>
            <Text style={modalStyles.subtitle}>
              {completedSetsCount} of {totalSetsCount} sets completed. Finish this workout?
            </Text>
            <View style={[modalStyles.actions, { marginTop: 0 }]}>
              <TouchableOpacity onPress={() => lifecycle.setShowFinishModal(false)} style={modalStyles.cancelBtn}>
                <Text style={modalStyles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" testID="confirm-finish-workout" onPress={lifecycle.confirmFinish} style={[modalStyles.confirmBtn, { backgroundColor: colors.primary }]}>
                <Text style={modalStyles.confirmText}>Finish</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      )}

      {/* Exercise detail modal — lazy-mounted */}
      {lifecycle.historyExercise && (
      <ExerciseDetailModal
        visible
        exercise={lifecycle.historyExercise}
        onClose={lifecycle.handleCloseHistoryModal}
        onExerciseUpdated={handleExerciseUpdated}
      />
      )}

      {confettiKey > 0 && (
        <View style={styles.confettiContainer} pointerEvents="none">
          <ConfettiCannon
            key={confettiKey}
            count={150}
            origin={{ x: -10, y: 0 }}
            autoStart
            fadeOut
            onAnimationEnd={() => setConfettiKey(0)}
            colors={[colors.primary, colors.success, '#FFD700', colors.accent, '#FF6B6B']}
            explosionSpeed={350}
            fallSpeed={3000}
          />
        </View>
      )}
    </SafeAreaView>
  );
}
