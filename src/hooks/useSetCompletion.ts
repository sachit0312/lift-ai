import { useState, useCallback, useEffect, useRef } from 'react';
import { LayoutAnimation, Vibration } from 'react-native';
import * as Sentry from '@sentry/react-native';
import type { ExerciseBlock, LocalSet } from '../types/workout';
import { updateWorkoutSet, stampExerciseOrder } from '../services/database';
import { calculateE1RM, getPRGatingMargin } from '../utils/oneRepMax';
import { recomputeSessionBestE1RM } from '../utils/bestE1RM';
import { getSetPrediction } from '../utils/setPrediction';
import type { Workout } from '../types/database';
import { moveExercise, setOrderEntries } from '../utils/workoutOrder';

// ─── Pure helpers ───

/**
 * Return where an exercise should move when its first set is completed.
 * The calculation is intentionally based on the array being transformed: a
 * confirmed exercise removal may be reduced before a queued completion update.
 */
function getReorderInsertIndex(
  blocks: ExerciseBlock[],
  exerciseId: string,
): number | null {
  const currentIdx = blocks.findIndex(b => b.exercise.id === exerciseId);
  if (currentIdx < 0) return null;

  const block = blocks[currentIdx];
  if (block.sets.some(s => s.is_completed)) return null;

  // Preserve the order in which exercises were started, even if the lifter
  // left a checkbox empty before moving to the next station.
  for (let i = currentIdx - 1; i >= 0; i--) {
    if (blocks[i].sets.some(s => s.is_completed || s.weight !== '' || s.reps !== '' || s.rpe !== '')) {
      return i + 1 < currentIdx ? i + 1 : null;
    }
  }
  return currentIdx > 0 ? 0 : null;
}

// ─── Types ───

export interface UseSetCompletionOptions {
  saveSet?: typeof updateWorkoutSet;
  blocksRef: React.MutableRefObject<ExerciseBlock[]>;
  setExerciseBlocks: React.Dispatch<React.SetStateAction<ExerciseBlock[]>>;
  prSetIdsRef: React.MutableRefObject<Set<string>>;
  originalBestE1RMRef: React.MutableRefObject<Map<string, number | undefined>>;
  currentBestE1RMRef: React.MutableRefObject<Map<string, number | undefined>>;
  lastActiveBlockRef: React.MutableRefObject<number>;
  workoutRef: React.MutableRefObject<Workout | null>;
  startRestTimer: (seconds: number, exerciseName: string, exerciseId: string) => number;
  hasActiveRest?: () => boolean;
  syncWidgetState: (blocks?: ExerciseBlock[], isResting?: boolean, restEnd?: number, restingExerciseId?: string, restTotalSeconds?: number) => void;
  onConfetti: () => void;
}

export interface UseSetCompletionReturn {
  validationErrors: Record<string, boolean>;
  reorderToast: string | null;
  handleToggleComplete: (blockIdx: number, setIdx: number) => void;
}

// ─── Hook ───

export function useSetCompletion(options: UseSetCompletionOptions): UseSetCompletionReturn {
  const {
    saveSet = updateWorkoutSet,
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
  } = options;

  const [validationErrors, setValidationErrors] = useState<Record<string, boolean>>({});
  const [reorderToast, setReorderToast] = useState<string | null>(null);
  const reorderToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const validationTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // Two event handlers can see the same immutable rendered row before React commits.
  const pendingCompletionRef = useRef(new WeakSet<LocalSet>());
  const pendingBlocks = useRef<{ rendered: ExerciseBlock[]; next: ExerciseBlock[] } | null>(null);

  useEffect(() => () => {
    validationTimers.current.forEach(timer => clearTimeout(timer));
    validationTimers.current.clear();
    if (reorderToastTimer.current) clearTimeout(reorderToastTimer.current);
  }, []);

  const handleToggleComplete = useCallback((blockIdx: number, setIdx: number) => {
    const block = blocksRef.current[blockIdx];
    let set = block?.sets[setIdx];
    if (!set || !block) return;

    const renderedSet = set;
    if (pendingCompletionRef.current.has(renderedSet)) return;
    pendingCompletionRef.current.add(renderedSet);
    const latestBlocks = pendingBlocks.current?.rendered === blocksRef.current
      ? pendingBlocks.current.next : blocksRef.current;

    // Capture timer data NOW, before state update (avoid stale closure)
    const { restEnabled, restSeconds: blockRestSeconds, exercise } = block;
    const exerciseName = exercise.name;

    // Auto-fill empty weight/reps from target or previous values on completion
    if (!set.is_completed) {
      let weightFilled = set.weight;
      let repsFilled = set.reps;
      let rpeFilled = set.rpe;

      const prediction = getSetPrediction(block, setIdx);

      if (!weightFilled.trim() && prediction.weight != null) {
        weightFilled = String(prediction.weight);
      }
      if (!repsFilled.trim() && prediction.reps != null) {
        repsFilled = String(prediction.reps);
      }
      if (!rpeFilled.trim() && prediction.rpe != null && set.tag !== 'warmup' && set.tag !== 'failure') {
        rpeFilled = String(prediction.rpe);
      }

      if (Number(rpeFilled) === 10 && (set.tag === 'working' || set.tag === 'drop')) {
        set = { ...set, rpePreviousTag: set.tag, tag: 'failure' };
      }
      if (weightFilled !== set.weight || repsFilled !== set.reps || rpeFilled !== set.rpe) {
        set = { ...set, weight: weightFilled, reps: repsFilled, rpe: rpeFilled };
      }
    }

    // Validate when marking complete (not when unchecking)
    const weight = Number(set.weight);
    const reps = Number(set.reps);
    const rpe = Number(set.rpe);
    if (!set.is_completed && (
      !set.weight.trim() || !Number.isFinite(weight) || weight < 0 ||
      !Number.isSafeInteger(reps) || reps <= 0 ||
      (set.rpe.trim() !== '' && (!Number.isFinite(rpe) || rpe < 1 || rpe > 10))
    )) {
      const errorKey = `${blockIdx}-${setIdx}`;
      setValidationErrors(prev => ({ ...prev, [errorKey]: true }));
      // Clear error after 2 seconds
      const existingTimer = validationTimers.current.get(errorKey);
      if (existingTimer) clearTimeout(existingTimer);
      const validationTimer = setTimeout(() => {
        setValidationErrors(prev => {
          const { [errorKey]: _, ...rest } = prev;
          return rest;
        });
        validationTimers.current.delete(errorKey);
      }, 2000);
      validationTimers.current.set(errorKey, validationTimer);
      // Release the double-tap guard so the user can re-try after fixing inputs
      pendingCompletionRef.current.delete(renderedSet);
      return;

    }

    const newCompleted = !set.is_completed;

    // Pre-compute reorder decision using blocksRef (safe: hasn't re-rendered yet)
    const reorderInsertIdx = newCompleted
      ? getReorderInsertIndex(latestBlocks, block.exercise.id)
      : null;
    const shouldReorder = reorderInsertIdx !== null;

    // Pre-compute PR result (pure CPU, ~0.1ms)
    // Read bestE1RM from ref (always in sync) rather than blocksRef (may lag behind render)
    let isPR = false;
    let newBestE1RM: number | undefined;
    if (newCompleted && set.tag !== 'warmup') {
      const w = Number(set.weight), r = Number(set.reps);
      const rpe = set.tag === 'failure' ? 10 : (set.rpe ? Number(set.rpe) : null);
      if (w > 0 && r > 0) {
        const result = calculateE1RM(w, r, rpe);
        const bestE1RM = currentBestE1RMRef.current.get(block.exercise.id);
        const gatingMargin = getPRGatingMargin(result.confidence);
        const threshold = bestE1RM != null ? bestE1RM * (1 + gatingMargin) : 0;
        if (bestE1RM != null && result.value > threshold) {
          isPR = true;
          newBestE1RM = result.value;
        }
      }
    }

    // Single coalesced state update: completion + auto-fill + reorder + PR bestE1RM
    if (shouldReorder) {
      LayoutAnimation.configureNext({
        duration: 250,
        update: { type: LayoutAnimation.Types.easeInEaseOut },
      });
    }

    // Snapshot the PR membership BEFORE building the transform.
    //
    // applyUpdate runs twice — once eagerly here, once later when React invokes the updater
    // during render. Reading prSetIdsRef.current *inside* the transform made those two runs
    // see different inputs: the synchronous code below deletes set.id from prSetIdsRef, so by
    // the time React re-ran the transform the revert branch was skipped entirely. The
    // committed block kept the too-high PR bestE1RM while currentBestE1RMRef held the correct
    // reverted value — a silent split between the gate and what the user sees.
    const wasPRSet = prSetIdsRef.current.has(set.id);

    // Pure transform from the pre-update block list to the post-update one. Depends only on
    // its argument and values captured above, so both invocations produce identical output.
    const applyUpdate = (source: ExerciseBlock[]): ExerciseBlock[] => {
      const next = [...source];
      const currentBlockIdx = next.findIndex(b => b.exercise.id === block.exercise.id);
      if (currentBlockIdx < 0) return next;

      const currentSetIdx = next[currentBlockIdx].sets.findIndex(candidate => candidate.id === set.id);
      if (currentSetIdx < 0) return next;

      const currentReorderInsertIdx = newCompleted
        ? getReorderInsertIndex(next, block.exercise.id)
        : null;

      // 1. Apply completion + auto-fill
      const updatedBlock = { ...next[currentBlockIdx], sets: [...next[currentBlockIdx].sets] };
      updatedBlock.sets[currentSetIdx] = {
        ...updatedBlock.sets[currentSetIdx],
        weight: set.weight,
        reps: set.reps,
        rpe: set.rpe,
        tag: set.tag,
        rpePreviousTag: set.rpePreviousTag,
        is_completed: newCompleted,
      };
      next[currentBlockIdx] = updatedBlock;

      // 2. Apply reorder (if needed) — use shared helper to avoid duplication
      const reordered = currentReorderInsertIdx !== null
        ? moveExercise(next, block.exercise.id, currentReorderInsertIdx)
        : next;

      // 3. Apply PR bestE1RM update (if needed)
      if (isPR && newBestE1RM != null) {
        const prIdx = reordered.findIndex(b => b.exercise.id === block.exercise.id);
        if (prIdx >= 0) reordered[prIdx] = { ...reordered[prIdx], bestE1RM: newBestE1RM };
      }

      // 4. Un-complete: recompute bestE1RM if this was a PR set. Any OTHER PR set still
      // completed in this session must keep counting, so this cannot just restore the
      // pre-workout best (see recomputeSessionBestE1RM).
      if (!newCompleted && wasPRSet) {
        const originalBest = originalBestE1RMRef.current.get(block.exercise.id);
        const idx = reordered.findIndex(b => b.exercise.id === block.exercise.id);
        if (idx >= 0) {
          const revertedBest = recomputeSessionBestE1RM(reordered[idx].sets, originalBest, set.id);
          reordered[idx] = { ...reordered[idx], bestE1RM: revertedBest };
        }
      }

      return reordered;
    };

    // blocksRef.current is the pre-update list (the ref is assigned during render, so it has
    // not caught up yet inside this handler). Deriving the post-update list here is what lets
    // the widget show the correct "next incomplete set" — passing nothing made buildWidgetState
    // read the stale list and report the set the user had just checked off, leaving the lock
    // screen counter one behind for the entire workout.
    const nextBlocks = applyUpdate(latestBlocks);
    pendingBlocks.current = { rendered: blocksRef.current, next: nextBlocks };
    setExerciseBlocks(applyUpdate);
    // NOTE: blocksRef is deliberately NOT advanced here. The double-tap guard above detects a
    // stale second tap precisely by blocksRef still lagging; advancing it makes the guard
    // clear itself immediately, so a bounced finger completes and then un-completes the set.
    // The widget instead receives nextBlocks explicitly at each sync site below.

    // Mirror the recomputed PR baseline into the ref (kept out of applyUpdate so the transform
    // stays pure and can be run twice without double-applying side effects).
    if (!newCompleted && wasPRSet) {
      const idx = nextBlocks.findIndex(b => b.exercise.id === block.exercise.id);
      if (idx >= 0) {
        currentBestE1RMRef.current.set(block.exercise.id, nextBlocks[idx].bestE1RM);
      }
    }

    // Persist auto-reorder to DB so reload preserves the new sequence.
    // Without this, exercise_order rows would still reflect the original
    // insert-time plan order, and loadActiveWorkout would revert visually
    // after a tab switch or app relaunch.
    // NOTE: blocksRef.current still holds the PRE-UPDATE list here (ref-sync
    // useEffect hasn't fired yet), so we apply the same splice to a local copy
    // to derive the correct post-reorder layout.
    if (shouldReorder && workoutRef.current) {
      const workoutId = workoutRef.current.id;
      stampExerciseOrder(workoutId, setOrderEntries(nextBlocks)).catch(e => Sentry.captureException(e));
    }

    // DB write (fire-and-forget)
    saveSet(set.id, {
      ...(set.tag !== renderedSet.tag ? { tag: set.tag, rpe_previous_tag: set.rpePreviousTag } : {}),
      is_completed: newCompleted,
      weight: set.weight === '' ? null : Number(set.weight),
      reps: set.reps === '' ? null : Number(set.reps),
      rpe: set.rpe === '' ? null : Number(set.rpe),
    }).catch(e => Sentry.captureException(e));

    // Side effects after single state update
    if (newCompleted) {
      lastActiveBlockRef.current = shouldReorder ? reorderInsertIdx : blockIdx;

      // Reorder toast
      if (shouldReorder) {
        if (reorderToastTimer.current) clearTimeout(reorderToastTimer.current);
        setReorderToast(block.exercise.name);
        reorderToastTimer.current = setTimeout(() => {
          setReorderToast(null);
          reorderToastTimer.current = null;
        }, 2000);
      }

      // PR ref tracking + haptics
      if (isPR && newBestE1RM != null) {
        prSetIdsRef.current = new Set(prSetIdsRef.current).add(set.id);
        currentBestE1RMRef.current.set(block.exercise.id, newBestE1RM);
        try { Vibration.vibrate([0, 80, 40, 80]); } catch {}
        try { onConfetti(); } catch {}
      } else {
        try { Vibration.vibrate(50); } catch {}
      }

      // Rest timer or widget sync. Pass the post-update blocks explicitly — the default
      // (blocksRef.current) is still the pre-update list inside this handler.
      if (restEnabled) {
        if (hasActiveRest?.()) {
          // A set entered late must not silently replace a rest already running for another lift.
          syncWidgetState(nextBlocks);
          return;
        }
        const restEndTime = startRestTimer(blockRestSeconds, exerciseName, block.exercise.id);
        // startRestTimer reaches the widget through useRestTimer's onRestUpdate callback,
        // which reads the (still stale) blocksRef. Re-sync with the post-update blocks now
        // that the rest refs are armed, so the lock screen shows the set the user is about
        // to do rather than the one they just finished.
        //
        // The rest state MUST be passed explicitly. Leaving it undefined made syncWidgetState
        // fall back to isRestingRef, which is assigned during render and is therefore still
        // false inside this handler — so the non-rest branch ran and stripped the countdown
        // off the lock screen roughly 500ms after arming it, on every single set.
        syncWidgetState(nextBlocks, true, restEndTime, block.exercise.id, blockRestSeconds);
      } else {
        syncWidgetState(nextBlocks);
      }
    } else {
      // Un-completing: clear the PR badge. The bestE1RM ref is recomputed above, where the
      // post-update set list is available.
      if (wasPRSet) {
        const updated = new Set(prSetIdsRef.current);
        updated.delete(set.id);
        prSetIdsRef.current = updated;
      }
      syncWidgetState(nextBlocks);
    }
  }, [blocksRef, setExerciseBlocks, prSetIdsRef, originalBestE1RMRef, currentBestE1RMRef, lastActiveBlockRef, workoutRef, startRestTimer, hasActiveRest, syncWidgetState, onConfetti, saveSet]);

  return {
    validationErrors,
    reorderToast,
    handleToggleComplete,
  };
}
