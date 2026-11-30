import { useState, useCallback, useEffect, useRef } from 'react';
import { Vibration, Alert, AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import * as Sentry from '@sentry/react-native';
import type { LocalSet, ExerciseBlock } from '../types/workout';
import { getExerciseHistoryData } from '../utils/exerciseHistory';
import { captureSetSuggestions } from '../utils/setPrediction';
import { recomputeSessionBestE1RM } from '../utils/bestE1RM';
import type {
  Template,
  TemplateExercise,
  Workout,
  WorkoutSet,
  Exercise,
} from '../types/database';
import { descriptionWithEquipment, exerciseTypeForEquipment, getExerciseEquipment, type EquipmentType } from '../utils/exerciseEquipment';
import { REST_SECONDS, DEFAULT_REST_SECONDS } from '../constants/exercise';
import { withTimeout } from '../utils/withTimeout';
import { computeSetDiffs, buildTemplateUpdatePlan } from '../utils/setDiff';
import type { TemplateUpdatePlan } from '../utils/setDiff';
import {
  fireAndForgetSync,
  pushTemplateOrderToSupabase,
  pullUpcomingWorkout,
  pullExercisesAndTemplates,
  pullWorkoutHistory,
  deleteUpcomingWorkoutFromSupabase,
} from '../services/sync';
import {
  requestNotificationPermissions,
  stopWorkoutActivity,
  scheduleRestNotification,
  restoreRestSessionId,
} from '../services/liveActivity';
import {
  getUpcomingWorkoutForToday,
  getUpcomingWorkoutById,
  getAllTemplates,
  getTemplateExercises,
  getActiveWorkout,
  startWorkout,
  publishWorkoutStart,
  safeJsonParse,
  finishWorkout,
  addWorkoutSet,
  updateWorkoutSet,
  getWorkoutSets,
  deleteWorkout,
  getAllExercises,
  createExercise,
  getBulkExercises,
  addWorkoutSetsBatch,
  getLastPerformedByTemplate,
  getBestE1RM,
  stampExerciseOrder,
  setPlannedExerciseIds,
  getPlannedExerciseIds,
  insertSkippedPlaceholderSets,
  applyWorkoutChangesToTemplate,
  updateWorkoutSessionNotes,
  clearLocalUpcomingWorkout,
  getUserExerciseNotes,
  getUserExerciseNotesBatch,
  updateWorkoutCoachNotes,
} from '../services/database';

const BACKGROUND_PULL_TIMEOUT_MS = 15000;

function initialRestSettings(blocks: ExerciseBlock[]) {
  return Object.fromEntries(blocks.map(block => [
    block.exercise.id, { seconds: block.restSeconds, enabled: block.restEnabled },
  ]));
}

// ─── Types ───

export interface UseWorkoutLifecycleOptions {
  workoutRef: React.MutableRefObject<Workout | null>;
  setExerciseBlocks: React.Dispatch<React.SetStateAction<ExerciseBlock[]>>;
  exerciseBlocks: ExerciseBlock[];
  blocksRef: React.MutableRefObject<ExerciseBlock[]>;
  originalBestE1RMRef: React.MutableRefObject<Map<string, number | undefined>>;
  currentBestE1RMRef: React.MutableRefObject<Map<string, number | undefined>>;
  prSetIdsRef: React.MutableRefObject<Set<string>>;
  lastActiveBlockRef: React.MutableRefObject<number>;
  syncWidgetState: (blocks?: ExerciseBlock[], isResting?: boolean, restEnd?: number, restingExerciseId?: string, restTotalSeconds?: number) => void;
  dismissRest: () => void;
  restoreRestTimer?: (workoutId: string, exerciseIds: string[]) => { endTime: number; exerciseId: string; totalSeconds: number; sessionId: string } | null;
  debouncedSaveNotes: (exerciseId: string, notes: string) => void;
  flushPendingNotes: () => Promise<void>;
  clearPendingNotes: () => void;
  flushPendingSetWrites: () => void | Promise<void>;
  changingBlocks?: React.RefObject<number>;
  clearPendingSetWrites: () => void;
  startWorkoutActivity: (exerciseName: string, subtitle: string, startedAt: string) => void | Promise<void>;
}

export interface UseWorkoutLifecycleReturn {
  loading: boolean;
  activeWorkout: Workout | null;
  templateName: string | null;
  templates: Template[];
  startingTemplateId: string | null;
  upcomingWorkout: Awaited<ReturnType<typeof getUpcomingWorkoutForToday>>;
  showFinishModal: boolean;
  setShowFinishModal: React.Dispatch<React.SetStateAction<boolean>>;
  showSummary: boolean;
  summaryStats: { exercises: number; sets: number; duration: string };
  templateUpdatePlan: TemplateUpdatePlan | null;
  templateChangeDescriptions: string[];
  workoutNotes: string;
  lastPerformed: Record<string, string>;
  previewTemplate: Template | null;
  setPreviewTemplate: React.Dispatch<React.SetStateAction<Template | null>>;
  previewExercises: TemplateExercise[];
  loadingPreview: boolean;
  showAddExercise: boolean;
  setShowAddExercise: React.Dispatch<React.SetStateAction<boolean>>;
  availableExercises: Exercise[];
  exerciseSearch: string;
  setExerciseSearch: React.Dispatch<React.SetStateAction<string>>;
  showCreateInWorkout: boolean;
  setShowCreateInWorkout: React.Dispatch<React.SetStateAction<boolean>>;
  newExName: string;
  setNewExName: React.Dispatch<React.SetStateAction<string>>;
  newExType: EquipmentType;
  setNewExType: (equipment: EquipmentType) => void;
  newExMuscles: string[];
  setNewExMuscles: React.Dispatch<React.SetStateAction<string[]>>;
  newExDescription: string;
  setNewExDescription: React.Dispatch<React.SetStateAction<string>>;
  newExValidation: string;
  setNewExValidation: React.Dispatch<React.SetStateAction<string>>;
  historyExercise: Exercise | null;
  setHistoryExercise: React.Dispatch<React.SetStateAction<Exercise | null>>;
  sessionNotesDebounceRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  handleStartFromTemplate: (template: Template) => Promise<void>;
  handleTemplatePress: (template: Template) => Promise<void>;
  handleStartEmpty: () => Promise<void>;
  handleStartFromUpcoming: () => Promise<void>;
  handleOpenAddExercise: () => Promise<void>;
  handleAddExerciseToWorkout: (exercise: Exercise) => Promise<void>;
  handleCreateAndAddExercise: () => Promise<void>;
  handleCancelWorkout: () => void;
  handleFinish: () => void;
  confirmFinish: () => Promise<void>;
  handleUpdateTemplate: () => void;
  handleDismissSummary: () => void;
  handleSessionNotesChange: (text: string) => void;
  handleCloseHistoryModal: () => void;
}

// ─── Hook ───

export function useWorkoutLifecycle(options: UseWorkoutLifecycleOptions): UseWorkoutLifecycleReturn {
  const {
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
    restoreRestTimer = () => null,
    debouncedSaveNotes,
    flushPendingNotes,
    clearPendingNotes,
    flushPendingSetWrites,
    clearPendingSetWrites,
    startWorkoutActivity: startWorkoutActivityProp,
  } = options;

  // ─── State ───
  const [loading, setLoading] = useState(true);
  const [activeWorkout, setActiveWorkout] = useState<Workout | null>(null);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [startingTemplateId, setStartingTemplateId] = useState<string | null>(null);
  const [upcomingWorkout, setUpcomingWorkout] = useState<Awaited<ReturnType<typeof getUpcomingWorkoutForToday>>>(null);
  const [showFinishModal, setShowFinishModal] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [summaryStats, setSummaryStats] = useState({ exercises: 0, sets: 0, duration: '' });
  const [templateUpdatePlan, setTemplateUpdatePlan] = useState<TemplateUpdatePlan | null>(null);
  const [templateChangeDescriptions, setTemplateChangeDescriptions] = useState<string[]>([]);
  const [workoutNotes, setWorkoutNotes] = useState('');
  const [lastPerformed, setLastPerformed] = useState<Record<string, string>>({});
  const [previewTemplate, setPreviewTemplate] = useState<Template | null>(null);
  const [previewExercises, setPreviewExercises] = useState<TemplateExercise[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [showAddExercise, setShowAddExercise] = useState(false);
  const [availableExercises, setAvailableExercises] = useState<Exercise[]>([]);
  const [exerciseSearch, setExerciseSearch] = useState('');
  const [showCreateInWorkout, setShowCreateInWorkout] = useState(false);
  const [newExName, setNewExName] = useState('');
  const [equipmentChoice, setNewExType] = useState<EquipmentType | null>(null);
  const newExType = equipmentChoice ?? getExerciseEquipment({ name: newExName, type: 'weighted', description: '' });
  const [newExMuscles, setNewExMuscles] = useState<string[]>([]);
  const [newExDescription, setNewExDescription] = useState('');
  const [newExValidation, setNewExValidation] = useState('');
  const [historyExercise, setHistoryExercise] = useState<Exercise | null>(null);

  // ─── Refs ───
  const hasLoadedOnce = useRef(false);
  const startingRef = useRef(false);
  const addingExerciseRef = useRef(false);
  const creatingExerciseRef = useRef(false);
  const pendingCreatedExerciseRef = useRef<Exercise | null>(null);
  const sessionNotesDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirror workoutNotes state so confirmFinish always reads the latest value
  // regardless of React's async state batching (same pattern as blocksRef).
  const workoutNotesRef = useRef('');
  workoutNotesRef.current = workoutNotes;
  // Incremented on every cancel. Each start handler captures the current
  // value before its first await; if the captured generation no longer matches
  // when the handler is ready to call activateWorkout, the start has been
  // superseded by a cancel (or another start) and must bail out.
  const cancelGenerationRef = useRef(0);
  /** True while confirmFinish is running, so a second Finish tap cannot re-enter it. */
  const finishingRef = useRef(false);
  /** True when the last loadActiveWorkout threw, so the focus-skip guard retries instead
   *  of treating the resulting empty block list as a legitimately empty workout. */
  const loadFailedRef = useRef(false);

  useEffect(() => () => { cancelGenerationRef.current += 1; }, []);

  // ─── Helpers ───

  async function buildExerciseBlock(
    workoutId: string,
    exercise: Exercise,
    setPlans: Pick<WorkoutSet, 'tag' | 'target_weight' | 'target_reps' | 'target_rpe'>[],
    restSec: number,
    programmedOrder: number,
  ): Promise<ExerciseBlock> {
    const oneIndexed = programmedOrder + 1;
    const { previousSets, lastTime } = await getExerciseHistoryData(exercise.id);
    const setsToInsert = captureSetSuggestions(setPlans, previousSets).map((plan, i) => ({
      ...plan,
      workout_id: workoutId,
      exercise_id: exercise.id,
      set_number: i + 1,
      reps: null,
      weight: null,
      rpe: null,
      is_completed: false,
      notes: null,
      exercise_order: oneIndexed,
      programmed_order: oneIndexed,
    }));
    const [bestE1RMRaw, inserted, userNotes] = await Promise.all([
      getBestE1RM(exercise.id),
      addWorkoutSetsBatch(setsToInsert),
      getUserExerciseNotes(exercise.id),
    ]);
    const bestE1RM = bestE1RMRaw ?? undefined;
    originalBestE1RMRef.current.set(exercise.id, bestE1RM);
    currentBestE1RMRef.current.set(exercise.id, bestE1RM);
    const sets: LocalSet[] = inserted.map(ws => ({
      id: ws.id,
      exercise_id: exercise.id,
      set_number: ws.set_number,
      weight: '',
      reps: '',
      rpe: '',
      tag: ws.tag,
      is_completed: false,
      target_weight: ws.target_weight,
      target_reps: ws.target_reps,
      target_rpe: ws.target_rpe,
      suggested_weight: ws.suggested_weight,
      suggested_reps: ws.suggested_reps,
      suggestion_captured: ws.suggestion_captured,
      exercise_order: oneIndexed,
    }));
    const stickyNotes = userNotes?.machine_notes ?? '';
    return { exercise, sets, previousSets, lastTime, machineNotesExpanded: false, machineNotes: stickyNotes, restSeconds: userNotes?.default_rest_seconds ?? restSec ?? REST_SECONDS[exercise.training_goal] ?? DEFAULT_REST_SECONDS, restEnabled: true, bestE1RM };
  }

  function activateWorkout(workout: Workout, blocks: ExerciseBlock[], name: string | null = null) {
    setTemplateName(name);
    setActiveWorkout(workout);
    workoutRef.current = workout;
    // The flag describes the workout we were last trying to load, so it must not outlive it.
    // Left stale, a failed load of an abandoned workout would force a full reload of the NEXT
    // workout on its first focus — clobbering exactly the in-flight debounced edits the
    // focus-skip path exists to protect.
    loadFailedRef.current = false;
    setExerciseBlocks(blocks);
    setWorkoutNotes(workout.session_notes ?? '');

    const firstBlock = blocks[0];
    if (firstBlock) {
      startWorkoutActivityProp(firstBlock.exercise.name, `Set 1/${firstBlock.sets.length}`, workout.started_at);
      syncWidgetState(blocks, false, 0);
    }
  }

  // ─── Focus effect ───

  useFocusEffect(
    useCallback(() => {
      loadState();
    }, []),
  );

  async function loadState() {
    if (startingRef.current || finishingRef.current) return;
    const generation = cancelGenerationRef.current;
    if (!hasLoadedOnce.current) setLoading(true);
    let active: Workout | null = null;
    try {
      active = await getActiveWorkout();
      if (generation !== cancelGenerationRef.current || startingRef.current || finishingRef.current) return;
      setActiveWorkout(active);
      const prevWorkoutId = workoutRef.current?.id;
      workoutRef.current = active;

      if (active) {
        setTemplateName(active.template_name ?? null);

        // FIX-4: If this workout is already loaded in memory (same ID), skip the
        // full loadActiveWorkout() which would overwrite in-flight debounced changes.
        // Only do a full load on first mount or after a fresh workout start.
        // NOTE: no `blocksRef.current.length > 0` condition. Requiring it meant an empty
        // workout (Start Empty, before any exercise is added) failed the check and re-ran the
        // full load on every tab re-focus — ending in setWorkoutNotes() from a row read before
        // the 500ms notes debounce fired, which blanked the field and let the next keystroke
        // save the blank over the user's text.
        // loadFailedRef distinguishes "successfully loaded a workout that happens to have no
        // exercises yet" from "the load threw and left blocks empty". Without it, one
        // transient failure sets hasLoadedOnce and every later focus takes the skip path, so
        // the user is stuck on a blank exercise list with no retry for the rest of the session.
        if (hasLoadedOnce.current && !loadFailedRef.current && prevWorkoutId === active.id) {
          // Workout already loaded — just update auth state refs and bail out.
          // Background sync is intentionally skipped here to avoid the
          // setExerciseBlocks(blocks) call inside loadActiveWorkout clobbering
          // pending set-input changes that haven't been flushed to the DB yet.
          setLoading(false);
          return;
        }

        await loadActiveWorkout(active);
        loadFailedRef.current = false;
        hasLoadedOnce.current = true;
        setLoading(false);
      } else {
        const t = await getAllTemplates();
        setTemplates(t);

        if (t.length > 0) {
          const lp = await getLastPerformedByTemplate(t.map(tmpl => tmpl.id));
          setLastPerformed(lp);
        }

        hasLoadedOnce.current = true;
        setLoading(false);

        setUpcomingWorkout(await getUpcomingWorkoutForToday());
        loadUpcomingWorkoutInBackground().catch(e => Sentry.captureException(e));
      }
    } catch (e: unknown) {
      if (__DEV__) console.error('Failed to load workout state', e);
      Sentry.captureException(e);
      if (active) {
        setActiveWorkout(active);
        workoutRef.current = active;
        setTemplateName(active.template_name ?? null);
        setExerciseBlocks([]);
        // Mark the load as failed so the next focus retries instead of taking the skip path.
        loadFailedRef.current = true;
        Alert.alert('Error', 'Failed to load workout exercises. You can cancel this workout or try again.');
      }
      hasLoadedOnce.current = true;
      setLoading(false);
    }
  }

  async function loadUpcomingWorkoutInBackground() {
    // Refresh the idle screen while the locally cached plan remains usable offline.
    try {
      await withTimeout(pullExercisesAndTemplates(), BACKGROUND_PULL_TIMEOUT_MS, 'timeout');
      setTemplates(await getAllTemplates());
    } catch (e) {
      Sentry.captureException(e);
    }
    try {
      await withTimeout(pullUpcomingWorkout(), BACKGROUND_PULL_TIMEOUT_MS, 'timeout');
    } catch (e) {
      Sentry.captureException(e);
    }
    const upcoming = await getUpcomingWorkoutForToday();
    setUpcomingWorkout(upcoming);
    await withTimeout(pullWorkoutHistory(), BACKGROUND_PULL_TIMEOUT_MS, 'timeout');
  }

  async function loadActiveWorkout(workout: Workout) {
    const sets = await getWorkoutSets(workout.id);
    let exerciseCoachNotes: Record<string, unknown> | null = null;
    if (workout.exercise_coach_notes) {
      try {
        exerciseCoachNotes = JSON.parse(workout.exercise_coach_notes);
      } catch (e) {
        Sentry.captureException(e);
      }
    }
    const exerciseOrder: string[] = [];
    const exerciseMap: Record<string, WorkoutSet[]> = {};

    for (const s of sets) {
      if (s.programmed_order != null && s.exercise_order === 0 && !s.is_completed && s.reps === 0 && s.weight === 0) continue;
      if (!exerciseMap[s.exercise_id]) {
        exerciseMap[s.exercise_id] = [];
        exerciseOrder.push(s.exercise_id);
      }
      exerciseMap[s.exercise_id].push(s);
    }

    const blocks: ExerciseBlock[] = [];
    const exercises = await getBulkExercises(exerciseOrder);
    const exerciseLookup = new Map(exercises.map(e => [e.id, e]));

    const notesMap = await getUserExerciseNotesBatch(exerciseOrder);

    const validExIds = exerciseOrder.filter(id => exerciseLookup.has(id));
    const [historyResults, e1rmResults] = await Promise.all([
      Promise.all(validExIds.map(id => getExerciseHistoryData(id))),
      Promise.all(validExIds.map(id => getBestE1RM(id))),
    ]);

    for (let i = 0; i < validExIds.length; i++) {
      const exId = validExIds[i];
      const wSets = exerciseMap[exId];
      const exercise = exerciseLookup.get(exId)!;
      const { lastTime, previousSets } = historyResults[i];
      const captured = captureSetSuggestions(wSets, previousSets);
      const restoredSets = wSets.map((set, index) => set.suggestion_captured ? set : {
        ...set,
        suggested_weight: captured[index].suggested_weight,
        suggested_reps: captured[index].suggested_reps,
        suggestion_captured: true,
      });
      await Promise.all(restoredSets.filter((set, index) => !wSets[index].suggestion_captured).map(set =>
        updateWorkoutSet(set.id, {
          suggested_weight: set.suggested_weight,
          suggested_reps: set.suggested_reps,
          suggestion_captured: true,
        }),
      ));
      const bestE1RM = e1rmResults[i] ?? undefined;
      originalBestE1RMRef.current.set(exId, bestE1RM);
      currentBestE1RMRef.current.set(exId, bestE1RM);
      const restoredNotes = notesMap.get(exId)?.machine_notes ?? '';
      const coachTip = exerciseCoachNotes?.[exId];

      blocks.push({
        exercise,
        sets: restoredSets.map(s => ({
          id: s.id,
          exercise_id: s.exercise_id,
          set_number: s.set_number,
          weight: s.weight != null ? String(s.weight) : '',
          reps: s.reps != null ? String(s.reps) : '',
          rpe: s.rpe != null ? String(s.rpe) : '',
          tag: s.tag,
          rpePreviousTag: s.rpe_previous_tag ?? undefined,
          is_completed: s.is_completed,
          target_weight: s.target_weight,
          target_reps: s.target_reps,
          target_rpe: s.target_rpe,
          suggested_weight: s.suggested_weight,
          suggested_reps: s.suggested_reps,
          suggestion_captured: s.suggestion_captured,
          exercise_order: s.exercise_order ?? 0,
        })),
        previousSets,
        coachTip: typeof coachTip === 'string' ? coachTip : null,
        lastTime,
        machineNotesExpanded: false,
        machineNotes: restoredNotes,
        restSeconds: REST_SECONDS[exercise.training_goal] ?? DEFAULT_REST_SECONDS,
        restEnabled: true,
        bestE1RM,
      });
    }

    if (workout.template_id) {
      try {
        const templateExercises = await getTemplateExercises(workout.template_id);
        const teLookup = new Map(templateExercises.map(te => [te.exercise_id, te]));
        for (const block of blocks) {
          const te = teLookup.get(block.exercise.id);
          if (te) {
            block.originalWarmupSets = te.warmup_sets;
            block.originalWorkingSets = te.default_sets;
            block.restSeconds = te.rest_seconds ?? block.restSeconds;
          }
        }
      } catch (e) {
        if (__DEV__) console.warn('Failed to restore template set counts:', e);
        Sentry.captureException(e);
      }
    }

    if (workout.upcoming_workout_id) {
      try {
        const upcoming = await getUpcomingWorkoutById(workout.upcoming_workout_id);
        if (upcoming) {
          for (const block of blocks) {
            const upEx = upcoming.exercises.find(e => e.exercise_id === block.exercise.id);
            if (upEx?.rest_seconds) {
              block.restSeconds = upEx.rest_seconds;
            }
            block.coachTip ??= upEx?.notes;
          }
        }
      } catch (e) {
        if (__DEV__) console.warn('Failed to restore upcoming targets:', e);
        Sentry.captureException(e);
      }
    }

    const settings = workout.rest_settings
      ? safeJsonParse<Record<string, { seconds: number; enabled: boolean }>>(workout.rest_settings, {})
      : {};
    for (const block of blocks) {
      const rest = settings?.[block.exercise.id];
      block.restSeconds = rest && Number.isFinite(rest.seconds) && rest.seconds > 0
        ? rest.seconds
        : notesMap.get(block.exercise.id)?.default_rest_seconds ?? block.restSeconds;
      const best = recomputeSessionBestE1RM(block.sets, block.bestE1RM);
      block.bestE1RM = best;
      currentBestE1RMRef.current.set(block.exercise.id, best);
    }
    setExerciseBlocks(blocks);
    setWorkoutNotes(workout.session_notes ?? '');

    const restoredRest = restoreRestTimer(workout.id, blocks.map(b => b.exercise.id));
    const firstIncomplete = blocks.find(b => b.sets.some(s => !s.is_completed));
    const activityBlock = firstIncomplete ?? blocks[blocks.length - 1];
    if (activityBlock) {
      const setIdx = activityBlock.sets.findIndex(s => !s.is_completed);
      const setNum = setIdx >= 0 ? activityBlock.sets[setIdx].set_number : activityBlock.sets.length;
      await startWorkoutActivityProp(activityBlock.exercise.name, `Set ${setNum}/${activityBlock.sets.length}`, workout.started_at);
    }
    if (restoredRest && restoredRest.endTime > Date.now()) {
      restoreRestSessionId(restoredRest.sessionId);
      scheduleRestNotification(Math.max(1, Math.ceil((restoredRest.endTime - Date.now()) / 1000)));
      syncWidgetState(blocks, true, restoredRest.endTime, restoredRest.exerciseId, restoredRest.totalSeconds);
    } else {
      if (restoredRest) dismissRest();
      syncWidgetState(blocks, false, 0);
    }
  }

  // ─── Start workout handlers ───

  async function handleStartFromTemplate(template: Template) {
    if (startingRef.current || workoutRef.current) return;
    startingRef.current = true;
    let createdWorkout: Workout | undefined;
    const startGeneration = cancelGenerationRef.current;
    try {
      setStartingTemplateId(template.id);
      const workout = await startWorkout(template.id, null, true);
      createdWorkout = workout;
      const templateExercises = await getTemplateExercises(template.id);

      // Persist the plan BEFORE Promise.all so the full planned_exercise_ids is
      // written even if the app is interrupted while blocks are being built.
      const plannedIds = templateExercises.filter(te => te.exercise).map(te => te.exercise_id);
      await setPlannedExerciseIds(workout.id, plannedIds);

      const blocks = await Promise.all(
        templateExercises
          .filter(te => te.exercise)
          .map(async (te, i) => {
            const setPlans = Array.from({ length: te.warmup_sets + te.default_sets }, (_, setIdx) => ({
              tag: setIdx < te.warmup_sets ? 'warmup' as const : 'working' as const,
            }));
            const block = await buildExerciseBlock(workout.id, te.exercise!, setPlans, te.rest_seconds, i);
            block.originalWarmupSets = te.warmup_sets;
            block.originalWorkingSets = te.default_sets;
            return block;
          })
      );

      if (startGeneration !== cancelGenerationRef.current) {
        await deleteWorkout(workout.id).catch(error => Sentry.captureException(error));
        return;
      }
      await publishWorkoutStart(workout.id, initialRestSettings(blocks));
      activateWorkout(workout, blocks, template.name);
    } catch (e: unknown) {
      if (createdWorkout) await deleteWorkout(createdWorkout.id).catch(error => Sentry.captureException(error));
      if (__DEV__) console.error('Failed to start workout', e);
      Sentry.captureException(e);
      Alert.alert('Error', 'Failed to start workout. Please try again.');
    } finally {
      startingRef.current = false;
      setStartingTemplateId(null);
    }
  }

  const handleTemplatePress = useCallback(async (template: Template) => {
    setPreviewTemplate(template);
    setLoadingPreview(true);
    try {
      const exercises = await getTemplateExercises(template.id);
      setPreviewExercises(exercises);
    } catch (e: unknown) {
      if (__DEV__) console.error('Failed to load template exercises:', e);
      Sentry.captureException(e);
      setPreviewExercises([]);
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  async function handleStartEmpty() {
    if (startingRef.current || workoutRef.current) return;
    startingRef.current = true;
    const startGeneration = cancelGenerationRef.current;
    try {
      setLoading(true);
      const workout = await startWorkout(null);
      // No plan to persist — planned_exercise_ids defaults to NULL in the DB.
      // confirmFinish guards with `if (plannedIds && plannedIds.length > 0)`.
      if (startGeneration !== cancelGenerationRef.current) {
        await deleteWorkout(workout.id).catch(error => Sentry.captureException(error));
        return;
      }
      activateWorkout(workout, []);
    } catch (e: unknown) {
      if (__DEV__) console.error('Failed to start empty workout', e);
      Sentry.captureException(e);
      Alert.alert('Error', 'Failed to start workout. Please try again.');
    } finally {
      startingRef.current = false;
      setLoading(false);
    }
  }

  async function handleStartFromUpcoming() {
    if (!upcomingWorkout || startingRef.current || workoutRef.current) return;
    startingRef.current = true;
    let createdWorkout: Workout | undefined;
    const startGeneration = cancelGenerationRef.current;
    try {
      setLoading(true);
      const workout = await startWorkout(upcomingWorkout.workout.template_id, upcomingWorkout.workout.id, true);
      createdWorkout = workout;
      const plannedExercises = upcomingWorkout.exercises.filter(upEx => upEx.exercise);

      // Persist the plan BEFORE Promise.all so the full planned_exercise_ids is
      // written even if the app is interrupted while blocks are being built.
      await setPlannedExerciseIds(workout.id, plannedExercises.map(upEx => upEx.exercise_id));

      const blocks = await Promise.all(
        plannedExercises.map(async (upEx, i) => {
          const setPlans = upEx.sets?.length
            ? upEx.sets.map(s => ({
                tag: s.tag ?? 'working',
                target_weight: s.target_weight,
                target_reps: s.target_reps,
                target_rpe: s.target_rpe,
              }))
            : [{ tag: 'working' as const }];
          const block = await buildExerciseBlock(workout.id, upEx.exercise!, setPlans, upEx.rest_seconds, i);
          return { ...block, coachTip: upEx.notes };
        })
      );

      if (upcomingWorkout.workout.template_id) {
        try {
          const templateExercises = await getTemplateExercises(upcomingWorkout.workout.template_id);
          const teLookup = new Map(templateExercises.map(te => [te.exercise_id, te]));
          for (const block of blocks) {
            const te = teLookup.get(block.exercise.id);
            if (te) {
              block.originalWarmupSets = te.warmup_sets;
              block.originalWorkingSets = te.default_sets;
            }
          }
        } catch (e) {
          if (__DEV__) console.warn('Failed to load template set counts:', e);
          Sentry.captureException(e);
        }
      }

      const exerciseNotes = Object.fromEntries(plannedExercises.filter(ex => ex.notes).map(ex => [ex.exercise_id, ex.notes]));
      await updateWorkoutCoachNotes(workout.id, upcomingWorkout.workout.notes ?? null,
        Object.keys(exerciseNotes).length ? JSON.stringify(exerciseNotes) : null);

      if (startGeneration !== cancelGenerationRef.current) {
        await deleteWorkout(workout.id).catch(error => Sentry.captureException(error));
        return;
      }
      await publishWorkoutStart(workout.id, initialRestSettings(blocks));
      activateWorkout(workout, blocks, templates.find(t => t.id === workout.template_id)?.name);
    } catch (e: unknown) {
      if (createdWorkout) await deleteWorkout(createdWorkout.id).catch(error => Sentry.captureException(error));
      if (__DEV__) console.error('Failed to start upcoming workout', e);
      Sentry.captureException(e);
      Alert.alert('Error', 'Failed to start workout. Please try again.');
    } finally {
      startingRef.current = false;
      setLoading(false);
    }
  }

  // ─── Add exercise mid-workout ───

  async function handleOpenAddExercise() {
    try {
      const exercises = await getAllExercises();
      setAvailableExercises(exercises);
      setExerciseSearch('');
      setShowAddExercise(true);
    } catch (e) {
      if (__DEV__) console.error('Failed to load exercises for add exercise modal:', e);
      Sentry.captureException(e);
    }
  }

  async function handleAddExerciseToWorkout(exercise: Exercise) {
    const workout = workoutRef.current;
    if (!workout || addingExerciseRef.current || blocksRef.current.some(b => b.exercise.id === exercise.id)) return;
    addingExerciseRef.current = true;
    try {
      await appendExercise(workout, exercise);
    } catch (e) {
      Sentry.captureException(e);
      Alert.alert('Could not add exercise', 'Please try again.');
    } finally {
      addingExerciseRef.current = false;
    }
  }

  async function appendExercise(workout: Workout, exercise: Exercise): Promise<boolean> {
    const [{ previousSets, lastTime }, userNotes, bestE1RMRaw] = await Promise.all([
      getExerciseHistoryData(exercise.id), getUserExerciseNotes(exercise.id), getBestE1RM(exercise.id),
    ]);
    if (workoutRef.current?.id !== workout.id || finishingRef.current) return false;
    // Use max(existing exercise_order) + 1 instead of length + 1 to avoid collision
    // when handleRemoveExercise has left gaps in the sequence (e.g. blocks=[1,3], length+1=3 collides).
    const existingOrders = blocksRef.current.flatMap(b => b.sets.map(s => s.exercise_order ?? 0));
    const nextExerciseOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 1;
    // programmed_order: null — user-added mid-workout, not part of the original plan.
    const suggestion = captureSetSuggestions([{ tag: 'working' as const }], previousSets)[0];
    const ws = await addWorkoutSet({
      workout_id: workout.id,
      exercise_id: exercise.id,
      set_number: 1,
      reps: null,
      weight: null,
      tag: 'working',
      rpe: null,
      is_completed: false,
      notes: null,
      exercise_order: nextExerciseOrder,
      programmed_order: null,
      suggested_weight: suggestion.suggested_weight,
      suggested_reps: suggestion.suggested_reps,
      suggestion_captured: true,
    });
    if (workoutRef.current?.id !== workout.id) return false;
    const stickyNotes = userNotes?.machine_notes ?? '';
    const bestE1RM = bestE1RMRaw ?? undefined;
    originalBestE1RMRef.current.set(exercise.id, bestE1RM);
    currentBestE1RMRef.current.set(exercise.id, bestE1RM);
    const newBlock: ExerciseBlock = {
      exercise,
      sets: [{
        id: ws.id,
        exercise_id: exercise.id,
        set_number: 1,
        weight: '',
        reps: '',
        rpe: '',
        tag: 'working',
        is_completed: false,
        suggested_weight: suggestion.suggested_weight,
        suggested_reps: suggestion.suggested_reps,
        suggestion_captured: true,
        exercise_order: nextExerciseOrder,
      }],
      previousSets,
      lastTime,
      machineNotesExpanded: false,
      machineNotes: stickyNotes,
      restSeconds: userNotes?.default_rest_seconds ?? REST_SECONDS[exercise.training_goal] ?? DEFAULT_REST_SECONDS,
      restEnabled: true,
      bestE1RM,
    };

    const wasEmpty = blocksRef.current.length === 0;
    setExerciseBlocks((prev) => [...prev, newBlock]);
    setShowAddExercise(false);
    if (wasEmpty) {
      startWorkoutActivityProp(newBlock.exercise.name, `Set 1/${newBlock.sets.length}`, workout.started_at);
    }
    syncWidgetState([...blocksRef.current, newBlock]);
    return true;
  }

  async function handleCreateAndAddExercise() {
    if (creatingExerciseRef.current || addingExerciseRef.current) return;
    if (!newExName.trim()) {
      setNewExValidation('Exercise name is required');
      return;
    }
    const workout = workoutRef.current;
    if (!workout) return;
    creatingExerciseRef.current = true;
    let exerciseWasCreated = false;
    setNewExValidation('');
    try {
      let exercise = pendingCreatedExerciseRef.current;
      if (!exercise || exercise.name !== newExName.trim()) {
        exercise = await createExercise({
          name: newExName.trim(),
          type: exerciseTypeForEquipment(newExType),
          muscle_groups: newExMuscles,
          training_goal: 'hypertrophy',
          description: descriptionWithEquipment(newExDescription.trim(), newExType),
        });
        pendingCreatedExerciseRef.current = exercise;
        exerciseWasCreated = true;
      }
      addingExerciseRef.current = true;
      let added = false;
      try { added = await appendExercise(workout, exercise); }
      finally { addingExerciseRef.current = false; }
      if (!added) return;
      pendingCreatedExerciseRef.current = null;
      setNewExName('');
      setNewExType(null);
      setNewExMuscles([]);
      setNewExDescription('');
      setShowCreateInWorkout(false);
    } catch (e) {
      if (__DEV__) console.error('Failed to create and add exercise:', e);
      Sentry.captureException(e);
      Alert.alert('Could not add exercise', exerciseWasCreated || pendingCreatedExerciseRef.current
        ? 'The exercise was saved. Try adding it again.'
        : 'Please try again.');
    } finally {
      creatingExerciseRef.current = false;
    }
  }

  // ─── Session notes ───

  const handleSessionNotesChange = useCallback((text: string) => {
    workoutNotesRef.current = text;
    setWorkoutNotes(text);
    const workout = workoutRef.current;
    if (sessionNotesDebounceRef.current) clearTimeout(sessionNotesDebounceRef.current);
    sessionNotesDebounceRef.current = setTimeout(() => {
      sessionNotesDebounceRef.current = null;
      if (workout) updateWorkoutSessionNotes(workout.id, text || null).catch(e => Sentry.captureException(e));
    }, 500);
  }, []);

  // Flush (don't just cancel) the session notes debounce on unmount.
  //
  // Clearing the timer alone discarded whatever the user had typed in the last 500ms — sign
  // out, or any auth-phase transition that swaps RootNavigator to the AuthStack, unmounts this
  // screen and the note was never written. useNotesDebounce and confirmFinish both flush via a
  // ref for exactly this reason; workoutNotesRef already existed here but went unused on unmount.
  useEffect(() => {
    const flushSessionNotes = () => {
      if (sessionNotesDebounceRef.current) {
        clearTimeout(sessionNotesDebounceRef.current);
        sessionNotesDebounceRef.current = null;
        const workout = workoutRef.current;
        if (workout) {
          updateWorkoutSessionNotes(workout.id, workoutNotesRef.current || null)
            .catch(e => Sentry.captureException(e));
        }
      }
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') flushSessionNotes();
    });
    return () => { subscription.remove(); flushSessionNotes(); };
  }, [workoutRef]);

  // ─── Cancel workout ───

  function handleCancelWorkout() {
    Alert.alert(
      'Cancel Workout',
      'Discard this workout? All progress will be lost.',
      [
        { text: 'Keep Going', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: async () => {
            cancelGenerationRef.current += 1;
            const workout = workoutRef.current;
            if (!workout || finishingRef.current) return;
            try {
              await deleteWorkout(workout.id);
            } catch (error) {
              Sentry.captureException(error);
              Alert.alert('Could not discard workout', 'Your workout is still open. Please try again.');
              return;
            }
            if (sessionNotesDebounceRef.current) {
              clearTimeout(sessionNotesDebounceRef.current);
              sessionNotesDebounceRef.current = null;
            }
            clearPendingSetWrites();
            clearPendingNotes();
            dismissRest();
            Promise.resolve(stopWorkoutActivity()).catch(e => Sentry.captureException(e));
            setActiveWorkout(null);
            workoutRef.current = null;
            loadFailedRef.current = false;
            setTemplateName(null);
            setExerciseBlocks([]);
            setWorkoutNotes('');
            prSetIdsRef.current = new Set();
            originalBestE1RMRef.current.clear();
            currentBestE1RMRef.current.clear();
            loadState();
          },
        },
      ],
    );
  }

  // ─── Finish workout ───

  function handleFinish() {
    if (addingExerciseRef.current || options.changingBlocks?.current) {
      Alert.alert('Saving exercise changes', 'Try Finish again in a moment.');
      return;
    }
    // Read from blocksRef.current — not exerciseBlocks state — to avoid stale
    // validation when Finish fires inside the 300ms debounce window. Matches
    // confirmFinish, which also reads the ref.
    const totalCompleted = blocksRef.current.reduce(
      (sum, b) => sum + b.sets.filter(s => s.is_completed).length, 0
    );
    if (totalCompleted === 0) {
      Alert.alert('No Sets Completed', 'Complete at least one set before finishing.');
      return;
    }
    setShowFinishModal(true);
  }

  async function confirmFinish() {
    const workout = workoutRef.current;
    if (!workout) return;

    // A second tap can arrive before the modal closes and SQLite commits.
    if (finishingRef.current) return;
    finishingRef.current = true;

    setShowFinishModal(false);
    setLoading(true);

    try {
      await runFinish(workout);
    } catch (e) {
      if (__DEV__) console.error('Failed to finish workout:', e);
      Sentry.captureException(e);
      Alert.alert(
        'Finish Failed',
        'Your workout could not be completed. Your sets are still saved — please try again.',
      );
    } finally {
      finishingRef.current = false;
      setLoading(false);
    }
  }

  async function runFinish(workout: Workout) {
    // Flush any pending debounced writes before finishing
    await Promise.all([flushPendingSetWrites(), flushPendingNotes()]);

    // FIX-2: Use blocksRef.current instead of exerciseBlocks (React state) to
    // avoid a stale closure if sets were completed while the Finish modal was open.
    const currentBlocks = blocksRef.current;

    // FIX-3: Before stamping performed order, insert ghost rows for any planned
    // exercise that is missing from the current blocks (user removed it mid-workout
    // or never engaged with it). Ghosts carry programmed_order so the coach can
    // detect "planned but skipped" after finish.
    const plannedIds = await getPlannedExerciseIds(workout.id);
    if (plannedIds?.length) {
      const seen = new Set(currentBlocks.map(b => b.exercise.id));
      const skipped: Array<{ exercise_id: string; programmed_order: number }> = [];
      plannedIds.forEach((exerciseId, i) => {
        if (!seen.has(exerciseId)) skipped.push({ exercise_id: exerciseId, programmed_order: i + 1 });
        seen.add(exerciseId);
      });
      if (skipped.length) await insertSkippedPlaceholderSets(workout.id, skipped);
    }

    const setOrderEntries: Array<{ id: string; order: number }> = [];
    currentBlocks.forEach((block, blockIdx) => {
      for (const set of block.sets) {
        setOrderEntries.push({ id: set.id, order: blockIdx + 1 });
      }
    });
    await stampExerciseOrder(workout.id, setOrderEntries);

    let totalSets = 0;
    const exerciseCount = currentBlocks.filter(block => block.sets.some(set => set.is_completed)).length;
    for (const block of currentBlocks) {
      for (const s of block.sets) {
        if (s.is_completed) {
          totalSets++;
        }
      }
    }

    const diff = Math.max(0, Math.floor((Date.now() - new Date(workout.started_at).getTime()) / 1000));
    const m = Math.floor(diff / 60);
    const s = diff % 60;
    const durationStr = `${m}m ${s}s`;

    // FIX-1: Cancel the session notes debounce and flush the latest value using
    // workoutNotesRef.current (always up-to-date) rather than the workoutNotes
    // React state (which may lag due to async batching).
    if (sessionNotesDebounceRef.current) {
      clearTimeout(sessionNotesDebounceRef.current);
      sessionNotesDebounceRef.current = null;
    }

    const latestNotes = workoutNotesRef.current;
    await finishWorkout(workout.id, latestNotes || undefined);

    if (workout.upcoming_workout_id) {
      clearLocalUpcomingWorkout(workout.upcoming_workout_id).catch(e => Sentry.captureException(e));
      // Fire-and-forget: this is an unbounded network round trip, and awaiting it here held
      // back dismissRest/stopWorkoutActivity/setShowSummary. On gym wifi the modal had already
      // closed, the Live Activity kept running, and nothing happened for as long as the request
      // hung. deleteUpcomingWorkoutFromSupabase never throws — it reports to Sentry itself.
      deleteUpcomingWorkoutFromSupabase(workout.upcoming_workout_id).catch(e => Sentry.captureException(e));
      setUpcomingWorkout(null);
    }

    fireAndForgetSync();

    dismissRest();
    Promise.resolve(stopWorkoutActivity()).catch(e => Sentry.captureException(e));

    try { Vibration.vibrate([0, 100, 50, 100, 50, 200]); } catch {}

    let updatePlan: TemplateUpdatePlan | null = null;
    if (workout.template_id) {
      try {
        const templateExercises = await getTemplateExercises(workout.template_id);
        updatePlan = buildTemplateUpdatePlan(workout.template_id, currentBlocks, templateExercises);
        if (updatePlan) {
          const descriptions: string[] = [];
          const setDiffs = computeSetDiffs(currentBlocks);
          for (const diff of setDiffs) {
            const parts: string[] = [];
            const describeChange = (label: string, before: number, after: number): string | null => {
              const delta = after - before;
              if (delta === 0) return null;
              const noun = `${label} set${Math.abs(delta) !== 1 ? 's' : ''}`;
              return delta > 0 ? `added ${delta} ${noun}` : `removed ${Math.abs(delta)} ${noun}`;
            };
            const warmupChange = describeChange('warmup', diff.warmupBefore, diff.warmupAfter);
            const workingChange = describeChange('working', diff.workingBefore, diff.workingAfter);
            if (warmupChange) parts.push(warmupChange);
            if (workingChange) parts.push(workingChange);
            if (parts.length > 0) descriptions.push(`${diff.exerciseName}: ${parts.join(', ')}`);
          }
          if (updatePlan.reorderedTemplateExerciseIds) descriptions.push('Exercise order updated');
          setTemplateChangeDescriptions(descriptions);
        }
      } catch (e) {
        if (__DEV__) console.warn('Failed to compute template update plan:', e);
        Sentry.captureException(e);
        setTemplateChangeDescriptions([]);
      }
    }
    setTemplateUpdatePlan(updatePlan);

    setSummaryStats({
      exercises: exerciseCount,
      sets: totalSets,
      duration: durationStr,
    });
    setShowSummary(true);
  }

  function handleUpdateTemplate() {
    if (!templateUpdatePlan) return;
    Alert.alert(
      'Update routine?',
      'Use these changes the next time you start this routine.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Update',
          onPress: async () => {
            try {
              await applyWorkoutChangesToTemplate(templateUpdatePlan);
              fireAndForgetSync();
              if (templateUpdatePlan.reorderedTemplateExerciseIds) {
                pushTemplateOrderToSupabase(templateUpdatePlan.templateId).catch(e => Sentry.captureException(e));
              }
              setTemplateUpdatePlan(null);
              setTemplateChangeDescriptions([]);
            } catch (e) {
              if (__DEV__) console.error('Failed to update template:', e);
              Sentry.captureException(e);
              Alert.alert('Couldn’t update routine', 'Your workout is saved. Try updating the routine again.');
            }
          },
        },
      ]
    );
  }

  function handleDismissSummary() {
    const dismiss = () => {
      setShowSummary(false);
      setActiveWorkout(null);
      workoutRef.current = null;
      loadFailedRef.current = false;
      setTemplateName(null);
      setExerciseBlocks([]);
      setWorkoutNotes('');
      prSetIdsRef.current = new Set();
      originalBestE1RMRef.current.clear();
      currentBestE1RMRef.current.clear();
      setTemplateUpdatePlan(null);
      setTemplateChangeDescriptions([]);
      loadState();
    };
    if (templateUpdatePlan) {
      Alert.alert(
        'Keep the original routine?',
        "Your workout is saved. You can keep the routine as it was or go back to update it.",
        [
          { text: 'Go back', style: 'cancel' },
          { text: 'Keep routine', onPress: dismiss },
        ]
      );
    } else {
      dismiss();
    }
  }

  const handleCloseHistoryModal = useCallback(() => {
    setHistoryExercise(null);
  }, []);

  // ─── Notification permissions (one-time) ───

  useEffect(() => {
    Promise.resolve(requestNotificationPermissions()).catch(e => Sentry.captureException(e));
  }, []);

  return {
    loading,
    activeWorkout,
    templateName,
    templates,
    startingTemplateId,
    upcomingWorkout,
    showFinishModal,
    setShowFinishModal,
    showSummary,
    summaryStats,
    templateUpdatePlan,
    templateChangeDescriptions,
    workoutNotes,
    lastPerformed,
    previewTemplate,
    setPreviewTemplate,
    previewExercises,
    loadingPreview,
    showAddExercise,
    setShowAddExercise,
    availableExercises,
    exerciseSearch,
    setExerciseSearch,
    showCreateInWorkout,
    setShowCreateInWorkout,
    newExName,
    setNewExName,
    newExType,
    setNewExType,
    newExMuscles,
    setNewExMuscles,
    newExDescription,
    setNewExDescription,
    newExValidation,
    setNewExValidation,
    historyExercise,
    setHistoryExercise,
    sessionNotesDebounceRef,
    handleStartFromTemplate,
    handleTemplatePress,
    handleStartEmpty,
    handleStartFromUpcoming,
    handleOpenAddExercise,
    handleAddExerciseToWorkout,
    handleCreateAndAddExercise,
    handleCancelWorkout,
    handleFinish,
    confirmFinish,
    handleUpdateTemplate,
    handleDismissSummary,
    handleSessionNotesChange,
    handleCloseHistoryModal,
  };
}
