import React, { useCallback, useMemo, useRef, useState } from 'react';
import * as Sentry from '@sentry/react-native';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Keyboard,
  Modal,
  Pressable,
  Dimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedStyle, SharedValue, interpolate, Extrapolation } from 'react-native-reanimated';
import type { LocalSet, ExerciseBlock } from '../types/workout';
import type { Exercise } from '../types/database';
import { getSetTagLabel, getSetTagColor } from '../utils/setTagUtils';
import { getSetPrediction } from '../utils/setPrediction';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from '../theme';

// Pre-allocated style/hitSlop objects to avoid re-creation in render loops
const HIT_SLOP_8 = { top: 8, bottom: 8, left: 8, right: 8 };
const CHECK_COL_STYLE = { position: 'relative' as const };

// ─── SwipeableSetRow helpers ───

interface SwipeableSetRowProps {
  set: LocalSet;
  setIdx: number;
  blockIdx: number;
  block: ExerciseBlock;
  onDelete: (blockIdx: number, setIdx: number) => void;
  children: React.ReactNode;
}

// Swipe-to-delete: red expands with swipe, trash icon fades in as you swipe further
const SetRightAction = React.memo(function SetRightAction({ drag }: { drag: SharedValue<number> }) {
  const animatedStyle = useAnimatedStyle(() => {
    const dragVal = typeof drag?.value === 'number' ? -drag.value : 0;
    return {
      width: Math.max(80, dragVal),
    };
  });

  const iconStyle = useAnimatedStyle(() => {
    const dragVal = typeof drag?.value === 'number' ? -drag.value : 0;
    const opacity = interpolate(dragVal, [0, 60, 100], [0, 0.6, 1], Extrapolation.CLAMP);
    const scale = interpolate(dragVal, [0, 60, 100], [0.5, 0.85, 1], Extrapolation.CLAMP);
    return { opacity, transform: [{ scale }] };
  });

  return (
    <Animated.View style={[styles.swipeDeleteContainer, animatedStyle]}>
      <Animated.View style={[styles.swipeDeleteContent, iconStyle]}>
        <Ionicons name="trash" size={20} color={colors.white} />
        <Text style={styles.swipeDeleteLabel}>Delete</Text>
      </Animated.View>
    </Animated.View>
  );
});

const SwipeableSetRow = React.memo(function SwipeableSetRow({
  setIdx,
  blockIdx,
  block,
  onDelete,
  children,
}: SwipeableSetRowProps) {
  const canDelete = block.sets.length > 1;

  const renderRightActions = useCallback(
    (_progress: SharedValue<number>, drag: SharedValue<number>) => {
      if (!canDelete) return null;
      return <SetRightAction drag={drag} />;
    },
    [canDelete]
  );

  const handleSwipeableWillOpen = useCallback(
    (direction: 'left' | 'right') => {
      if (direction === 'left' && canDelete) {
        onDelete(blockIdx, setIdx);
      }
    },
    [canDelete, blockIdx, setIdx, onDelete]
  );

  if (!canDelete) {
    return (
      <View testID={`swipeable-set-${blockIdx}-${setIdx}`}>
        {children}
      </View>
    );
  }

  return (
    <ReanimatedSwipeable
      renderRightActions={renderRightActions}
      onSwipeableWillOpen={handleSwipeableWillOpen}
      rightThreshold={120}
      overshootRight={false}
      testID={`swipeable-set-${blockIdx}-${setIdx}`}
    >
      {children}
    </ReanimatedSwipeable>
  );
});

// ─── ExerciseBlockItem (memoized) ───

export interface ExerciseBlockItemProps {
  expanded: boolean;
  onToggleExpanded: (exerciseId: string) => void;
  onBlockLayout?: (exerciseId: string, y: number) => void;
  block: ExerciseBlock;
  blockIdx: number;
  blockErrorKey: string;
  lastInList?: boolean;
  isPRSet: (setId: string) => boolean;
  onAdjustRest: (blockIdx: number, delta: number) => void;
  onSaveRestDefault: (exerciseId: string, seconds: number) => Promise<void>;
  onCycleTag: (blockIdx: number, setIdx: number) => void;
  onDeleteSet: (blockIdx: number, setIdx: number) => void;
  onSetChange: (blockIdx: number, setIdx: number, field: 'weight' | 'reps' | 'rpe', value: string) => void;
  onToggleComplete: (blockIdx: number, setIdx: number) => void;
  onAddSet: (blockIdx: number) => void;
  onToggleMachineNotes: (blockIdx: number) => void;
  onRemoveExercise: (blockIdx: number) => void;
  onMachineNotesChange: (blockIdx: number, text: string) => void;
  onExercisePress: (exercise: Exercise) => void;
}

const ExerciseBlockItem = React.memo(function ExerciseBlockItem({
  expanded,
  onToggleExpanded,
  onBlockLayout,
  block,
  blockIdx,
  blockErrorKey,
  lastInList,
  isPRSet,
  onAdjustRest,
  onSaveRestDefault,
  onCycleTag,
  onDeleteSet,
  onSetChange,
  onToggleComplete,
  onAddSet,
  onToggleMachineNotes,
  onRemoveExercise,
  onMachineNotesChange,
  onExercisePress,
}: ExerciseBlockItemProps) {
  const { coachTip } = block;
  const [rpeMenu, setRpeMenu] = useState<{ setId: string; top: number; left: number } | null>(null);
  const [restDirty, setRestDirty] = useState(false);
  const [restSaving, setRestSaving] = useState(false);
  const [restSaveError, setRestSaveError] = useState(false);
  const restSecondsRef = useRef(block.restSeconds);
  restSecondsRef.current = block.restSeconds;

  const saveRestDefault = useCallback(async () => {
    if (restSaving) return;
    setRestSaving(true);
    setRestSaveError(false);
    const savedSeconds = block.restSeconds;
    try {
      await onSaveRestDefault(block.exercise.id, savedSeconds);
      setRestDirty(restSecondsRef.current !== savedSeconds);
    } catch (error) {
      Sentry.captureException(error);
      setRestSaveError(true);
    } finally {
      setRestSaving(false);
    }
  }, [block.exercise.id, block.restSeconds, onSaveRestDefault, restSaving]);

  // Pre-compute per-block error set for O(1) lookup per set row
  const errorSet = useMemo(() => {
    if (!blockErrorKey) return null;
    const s = new Set<string>();
    for (const k of blockErrorKey.split(',')) s.add(k);
    return s;
  }, [blockErrorKey]);

  const completedSets = block.sets.filter(set => set.is_completed).length;

  return (
    <View style={[styles.exerciseCard, blockIdx === 0 && styles.firstExercise, lastInList && styles.lastExercise, expanded && styles.expandedExercise]} testID={`exercise-block-${block.exercise.id}`} onLayout={event => onBlockLayout?.(block.exercise.id, event.nativeEvent.layout.y)}>
      {/* Exercise header with name */}
      <View style={styles.exerciseHeaderRow}>
        <TouchableOpacity
          style={styles.disclosureButton}
          onPress={() => onToggleExpanded(block.exercise.id)}
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? 'Collapse' : 'Expand'} ${block.exercise.name}`}
          accessibilityValue={{ text: `${completedSets} of ${block.sets.length} sets complete` }}
          accessibilityState={{ expanded }}
          testID={`exercise-disclosure-${blockIdx}`}
        >
          <View style={styles.exerciseNameContainer}>
            <Text style={styles.exerciseName}>{block.exercise.name}</Text>
          </View>
          <Text style={styles.setCount}>{completedSets}/{block.sets.length}</Text>
          <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
        </TouchableOpacity>
        {expanded && <TouchableOpacity style={styles.settingsButton} testID={`exercise-settings-${blockIdx}`}
          accessibilityRole="button" accessibilityLabel={`${block.machineNotesExpanded ? 'Hide' : 'Show'} settings for ${block.exercise.name}`}
          accessibilityState={{ expanded: block.machineNotesExpanded }} onPress={() => onToggleMachineNotes(blockIdx)}>
          <Ionicons name="options-outline" size={20} color={block.machineNotesExpanded ? colors.primary : colors.textSecondary} />
        </TouchableOpacity>}
      </View>

      {expanded && <>
      {coachTip?.trim() ? (
        <View style={styles.coachTipContent}>
          <View style={styles.coachTipHeading}><Ionicons name="chatbubble-ellipses-outline" size={14} color={colors.primaryLight} /><Text style={styles.coachTipLabel}>Coach note</Text></View>
          <Text style={styles.coachTipText}>{coachTip}</Text>
        </View>
      ) : null}

      {/* Set header row */}
      <View style={styles.setHeaderRow}>
        <Text style={[styles.setHeaderCell, { width: layout.touchMin }]}>SET</Text>
        <Text style={[styles.setHeaderCell, styles.colFlex]}>LBS</Text>
        <Text style={[styles.setHeaderCell, styles.colFlex]}>REPS</Text>
        <Text style={[styles.setHeaderCell, styles.colRpe]}>RPE</Text>
        <Text style={[styles.setHeaderCell, styles.checkCol]} />
      </View>

      {/* Set rows */}
      {block.sets.map((set, setIdx) => {
        const tagLabel = getSetTagLabel(set.tag);
        const tagColor = getSetTagColor(set.tag);
        const hasError = errorSet?.has(`${blockIdx}-${setIdx}`) ?? false;
        const prediction = getSetPrediction(block, setIdx);
        const displayedRpe = set.rpe || (set.tag === 'failure' ? '10' : '');
        const previousPlaceholderColor = colors.textMuted;
        return (
          <SwipeableSetRow
            key={set.id}
            set={set}
            setIdx={setIdx}
            blockIdx={blockIdx}
            block={block}
            onDelete={onDeleteSet}
          >
            <View
              style={[
                styles.setRow,
                set.is_completed && set.tag === 'working' && styles.setRowCompleted,
                set.is_completed && set.tag === 'warmup' && styles.setRowWarmup,
                set.is_completed && set.tag === 'failure' && styles.setRowFailure,
                set.is_completed && set.tag === 'drop' && styles.setRowDrop,
              ]}
            >
              <TouchableOpacity
                style={styles.setNumCol}
                accessibilityRole="button" accessibilityLabel={`Set ${set.set_number}, ${set.tag}. Change set type`}
                onPress={() => onCycleTag(blockIdx, setIdx)}
                onLongPress={() => onDeleteSet(blockIdx, setIdx)}
                hitSlop={HIT_SLOP_8}
                testID={`set-tag-${blockIdx}-${setIdx}`}
              >
                {tagLabel ? (
                  <Text style={[styles.setNumBadgeText, { color: tagColor }]}>{tagLabel}</Text>
                ) : (
                  <Text style={[styles.setNum, set.is_completed && styles.setNumCompleted]}>
                    {set.set_number}
                  </Text>
                )}
              </TouchableOpacity>
              <TextInput
                style={[styles.setInput, styles.colFlex, set.is_completed && styles.setInputCompleted, hasError && styles.setInputError]}
                keyboardType="numeric"
                value={set.weight}
                accessibilityLabel={`${block.exercise.name}, set ${set.set_number}, weight in pounds`}
                selectTextOnFocus
                onChangeText={(v) => onSetChange(blockIdx, setIdx, 'weight', v)}
                placeholder={prediction.weight != null ? String(prediction.weight) : ''}
                placeholderTextColor={previousPlaceholderColor}
                testID={`weight-${blockIdx}-${setIdx}`}
              />
              <TextInput
                style={[styles.setInput, styles.colFlex, set.is_completed && styles.setInputCompleted, hasError && styles.setInputError]}
                keyboardType="numeric"
                value={set.reps}
                accessibilityLabel={`${block.exercise.name}, set ${set.set_number}, reps`}
                selectTextOnFocus
                onChangeText={(v) => onSetChange(blockIdx, setIdx, 'reps', v)}
                placeholder={prediction.reps != null ? String(prediction.reps) : ''}
                placeholderTextColor={previousPlaceholderColor}
                testID={`reps-${blockIdx}-${setIdx}`}
              />
              {set.tag === 'warmup' ? (
                <View style={styles.colRpe} testID={`rpe-${blockIdx}-${setIdx}`} />
              ) : (
                <TouchableOpacity
                  style={[styles.setInput, styles.colRpe, styles.rpeButton, set.is_completed && styles.setInputCompleted]}
                  accessibilityLabel={`${block.exercise.name}, set ${set.set_number}, RPE`}
                  accessibilityRole="button"
                  onPress={event => {
                    Keyboard.dismiss();
                    const { width, height } = Dimensions.get('window');
                    const pageY = event?.nativeEvent?.pageY ?? height / 2;
                    const pageX = event?.nativeEvent?.pageX ?? width / 2;
                    setRpeMenu({ setId: set.id, top: Math.max(8, Math.min(height - 64, pageY + 16)), left: Math.max(8, Math.min(width - 232, pageX - 100)) });
                  }}
                  testID={`rpe-${blockIdx}-${setIdx}`}
                ><Text style={displayedRpe ? styles.rpeEntered : styles.rpePlaceholder}>{displayedRpe || (prediction.rpe != null ? String(prediction.rpe) : '—')}</Text></TouchableOpacity>
              )}
              <View style={[styles.checkCol, CHECK_COL_STYLE]}>
                <TouchableOpacity
                  style={styles.checkTarget}
                  onPress={() => {
                    Keyboard.dismiss();
                    onToggleComplete(blockIdx, setIdx);
                  }}
                  accessibilityRole="checkbox"
                  accessibilityLabel={`${block.exercise.name}, set ${set.set_number} complete`}
                  accessibilityState={{ checked: set.is_completed }}
                  testID={`check-${blockIdx}-${setIdx}`}
                >
                  <View style={[styles.checkBox, set.is_completed && styles.checkBoxDone,
                    set.is_completed && set.tag === 'warmup' && styles.checkBoxWarmup,
                    set.is_completed && set.tag === 'failure' && styles.checkBoxFailure]}>
                    {set.is_completed && <Ionicons name="checkmark" size={15} color={colors.background} />}
                  </View>
                </TouchableOpacity>
                {isPRSet(set.id) && (
                  <View style={styles.prBadge}>
                    <Text style={styles.prBadgeText}>PR</Text>
                  </View>
                )}
              </View>
            </View>
            {hasError && <Text accessibilityLiveRegion="polite" style={styles.inputErrorText}>
              Enter a weight and a positive whole rep count. Optional RPE is 1–10.
            </Text>}
          </SwipeableSetRow>
        );
      })}

      {/* Add set + notes + remove */}
      <View style={styles.exerciseActions}>
        <TouchableOpacity style={styles.actionBtn} onPress={() => onExercisePress(block.exercise)} accessibilityRole="button" accessibilityLabel={`View ${block.exercise.name} details`} testID={`exercise-details-${blockIdx}`}>
          <Ionicons name="information-circle-outline" size={16} color={colors.primary} />
          <Text style={styles.actionBtnText}>Details</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionBtn} onPress={() => onAddSet(blockIdx)} accessibilityRole="button" accessibilityLabel={`Add set to ${block.exercise.name}`} testID={`add-set-${blockIdx}`}>
          <Ionicons name="add" size={16} color={colors.primary} />
          <Text style={styles.actionBtnText}>Add Set</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.restTimerRow}>
        <TouchableOpacity
          style={styles.headerRestBtn}
          onPress={() => { onAdjustRest(blockIdx, -15); setRestDirty(true); setRestSaveError(false); }}
          accessibilityRole="button" accessibilityLabel={`Reduce ${block.exercise.name} rest by 15 seconds`}
          hitSlop={HIT_SLOP_8}
        >
          <Text style={styles.headerRestBtnText}>−15s</Text>
        </TouchableOpacity>
        <View style={styles.restHeading}><Text style={styles.restLabel}>Rest timer</Text><Text style={styles.restDuration}>{`${Math.floor(block.restSeconds / 60)}:${String(block.restSeconds % 60).padStart(2, '0')}`}</Text></View>
        <TouchableOpacity
          style={styles.headerRestBtn}
          onPress={() => { onAdjustRest(blockIdx, 15); setRestDirty(true); setRestSaveError(false); }}
          accessibilityRole="button" accessibilityLabel={`Add 15 seconds to ${block.exercise.name} rest`}
          hitSlop={HIT_SLOP_8}
        >
          <Text style={styles.headerRestBtnText}>+15s</Text>
        </TouchableOpacity>
      </View>
      {(restDirty || restSaveError) && <TouchableOpacity onPress={saveRestDefault} disabled={restSaving} accessibilityRole="button" accessibilityLabel={`Save ${block.exercise.name} rest as default`} testID={`save-rest-default-${blockIdx}`} style={styles.saveRestDefault}>
        <Text style={styles.saveRestDefaultText}>{restSaving ? 'Saving…' : restSaveError ? 'Save failed · Retry' : 'Save as default'}</Text>
      </TouchableOpacity>}

      {block.machineNotesExpanded && <>
        <Text style={styles.settingsLabel}>Equipment notes</Text>
        <TextInput
          style={styles.notesInput}
          multiline
          value={block.machineNotes}
          onChangeText={(v) => onMachineNotesChange(blockIdx, v)}
          placeholder="Seat position, attachments..."
          placeholderTextColor={colors.textMuted}
          testID={`machine-notes-${blockIdx}`}
        />
        <TouchableOpacity
          style={styles.removeExerciseBtn}
          accessibilityRole="button" accessibilityLabel={`Remove ${block.exercise.name}`}
          onPress={() => onRemoveExercise(blockIdx)}
          testID={`remove-exercise-${blockIdx}`}
        >
          <Text style={styles.removeLabel}>Remove exercise</Text>
        </TouchableOpacity>

      </>}
      </>}
      <Modal visible={rpeMenu !== null} transparent animationType="fade" onRequestClose={() => setRpeMenu(null)}>
        <View style={styles.rpeModal}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setRpeMenu(null)} accessibilityLabel="Close RPE choices" />
          {rpeMenu && <View style={[styles.rpePopover, { top: rpeMenu.top, left: rpeMenu.left }]} accessibilityLabel="Choose RPE">
            {[7, 8, 9, 10].map(value => {
              const selectedSet = block.sets.find(row => row.id === rpeMenu.setId);
              const selected = selectedSet && (selectedSet.rpe || (selectedSet.tag === 'failure' ? '10' : '')) === String(value);
              return <TouchableOpacity key={value} style={[styles.rpeChoice, selected && styles.rpeChoiceSelected]} onPress={() => {
                const currentSetIdx = block.sets.findIndex(row => row.id === rpeMenu.setId);
                if (currentSetIdx >= 0) onSetChange(blockIdx, currentSetIdx, 'rpe', String(value));
                setRpeMenu(null);
              }} accessibilityRole="button" accessibilityLabel={`RPE ${value}`} testID={`rpe-choice-${value}`}><Text style={[styles.rpeChoiceText, selected && styles.rpeChoiceTextSelected]}>{value}</Text></TouchableOpacity>;
            })}
          </View>}
        </View>
      </Modal>
    </View>
  );
}, (prev, next) => {
  // Custom areEqual: skip comparing stable callbacks, deep-check only what matters
  if (prev.block !== next.block) return false;
  if (prev.expanded !== next.expanded) return false;
  if (prev.blockIdx !== next.blockIdx) return false;
  if (prev.lastInList !== next.lastInList) return false;
  // O(1) string comparison for validation errors (pre-computed in parent)
  if (prev.blockErrorKey !== next.blockErrorKey) return false;
  // The parent supplies stable callbacks for row actions.
  return true;
});

export default ExerciseBlockItem;

// ─── Styles ───

const styles = StyleSheet.create({
  // Exercise card
  exerciseCard: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  firstExercise: { borderTopLeftRadius: borderRadius.lg, borderTopRightRadius: borderRadius.lg },
  lastExercise: { borderBottomLeftRadius: borderRadius.lg, borderBottomRightRadius: borderRadius.lg, borderBottomWidth: 0, marginBottom: layout.cardGap },
  expandedExercise: { paddingBottom: spacing.sm },
  exerciseHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  disclosureButton: {
    flex: 1,
    minHeight: layout.touchMin,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  exerciseNameContainer: {
    flex: 1,
    minHeight: layout.touchMin,
    justifyContent: 'center',
  },
  setCount: { color: colors.textSecondary, fontSize: fontSize.sm, fontVariant: ['tabular-nums'] },
  restLabel: { color: colors.textSecondary, fontSize: fontSize.sm },
  restHeading: { flex: 1, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', flexWrap: 'wrap', gap: spacing.xs },
  restDuration: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold, fontVariant: ['tabular-nums'] },
  inputErrorText: { color: colors.error, fontSize: fontSize.sm, marginBottom: spacing.sm },
  exerciseName: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
  },
  settingsButton: { minWidth: layout.touchMin, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  settingsLabel: { fontSize: fontSize.sm, color: colors.textSecondary, marginTop: spacing.sm },
  removeLabel: { fontSize: fontSize.sm, color: colors.error },
  coachTipLabel: { color: colors.primaryLight, fontSize: fontSize.xs, fontWeight: fontWeight.semibold },
  coachTipHeading: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  coachTipContent: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceLight, borderRadius: borderRadius.md, padding: spacing.sm, marginVertical: spacing.sm, gap: spacing.xxs },
  coachTipText: {
    color: colors.text,
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  restTimerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.xs,
  },
  saveRestDefault: { alignSelf: 'flex-start', minHeight: layout.touchMin, justifyContent: 'center', paddingHorizontal: spacing.sm },
  saveRestDefaultText: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  headerRestBtn: {
    minWidth: layout.touchMin,
    height: layout.touchMin,
    borderRadius: borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRestBtnText: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  // Set header
  setHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xs,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xxs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  setHeaderCell: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: fontWeight.semibold,
    textAlign: 'center',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  setNumCol: { width: layout.touchMin, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  colFlex: { flex: 1.2, marginHorizontal: spacing.xs },
  colRpe: { width: layout.touchMin, marginHorizontal: spacing.xs },
  checkCol: { width: 44, alignItems: 'center', marginLeft: spacing.xs },

  // Set row
  setRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xs,
    paddingVertical: spacing.xs,
    paddingLeft: spacing.xxs,
    paddingRight: spacing.xs,
    borderRadius: borderRadius.sm,
  },
  setRowCompleted: {
    backgroundColor: '#33452E',
  },
  setRowWarmup: {
    backgroundColor: '#4C4227',
  },
  setRowFailure: {
    backgroundColor: '#4C302F',
  },
  setRowDrop: {
    backgroundColor: '#3E3547',
  },
  setNum: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.bold,
    textAlign: 'center',
  },
  setNumCompleted: { color: colors.primary },
  setNumBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  setNumBadgeText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.bold,
  },
  setInput: {
    minHeight: layout.touchMin,
    fontVariant: ['tabular-nums'],
    backgroundColor: colors.surfaceLight,
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    borderRadius: borderRadius.sm,
    paddingVertical: 8,
    paddingHorizontal: spacing.sm,
    textAlign: 'center',
  },
  setInputCompleted: { backgroundColor: 'transparent' },
  rpeButton: { justifyContent: 'center' },
  rpeEntered: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.medium, textAlign: 'center' },
  rpePlaceholder: { color: colors.textMuted, fontSize: fontSize.md, textAlign: 'center' },
  rpeModal: { flex: 1 },
  rpePopover: { position: 'absolute', flexDirection: 'row', gap: spacing.xs, padding: spacing.sm, backgroundColor: colors.surfaceLight, borderColor: colors.border, borderWidth: 1, borderRadius: borderRadius.md },
  rpeChoice: { width: layout.touchMin, height: layout.touchMin, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderRadius: borderRadius.sm, borderWidth: 1, borderColor: colors.border },
  rpeChoiceSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  rpeChoiceText: { color: colors.text, fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
  rpeChoiceTextSelected: { color: colors.background },
  setInputError: {
    backgroundColor: colors.errorBg,
  },
  prBadge: {
    position: 'absolute',
    right: -4,
    top: -4,
    backgroundColor: colors.warning,
    borderRadius: borderRadius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  prBadgeText: {
    color: colors.black,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
  },
  swipeDeleteContainer: {
    backgroundColor: colors.error,
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: borderRadius.md,
  },
  swipeDeleteContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  swipeDeleteLabel: {
    color: colors.white,
    fontSize: 10,
    fontWeight: fontWeight.semibold,
    letterSpacing: 0.5,
  },

  // Checkbox
  checkTarget: {
    width: layout.touchMin,
    height: layout.touchMin,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBox: {
    width: 23,
    height: 23,
    borderRadius: borderRadius.full,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBoxDone: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  checkBoxWarmup: { backgroundColor: colors.warning, borderColor: colors.warning },
  checkBoxFailure: { backgroundColor: colors.error, borderColor: colors.error },

  // Exercise actions
  exerciseActions: {
    flexDirection: 'row',
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xs,
    gap: spacing.sm,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: layout.touchMin,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
    backgroundColor: colors.surfaceLight,
  },
  actionBtnText: {
    color: colors.primary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginLeft: spacing.xs,
  },
  removeExerciseBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
    backgroundColor: 'transparent',
  },
  notesInput: {
    backgroundColor: colors.background,
    color: colors.text,
    fontSize: fontSize.sm,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginTop: spacing.sm,
    minHeight: 48,
    textAlignVertical: 'top',
    borderWidth: 1,
    borderColor: colors.border,
  },
});
