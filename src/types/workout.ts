import type { Exercise, SetTag, WorkoutSet } from './database';

export interface PreviousSetData {
  tag: SetTag;
  weight: number | null;
  reps: number | null;
}

export interface LocalSet extends Pick<WorkoutSet, 'target_weight' | 'target_reps' | 'target_rpe' | 'suggested_weight' | 'suggested_reps' | 'suggestion_captured'> {
  id: string;
  exercise_id: string;
  set_number: number;
  weight: string;
  reps: string;
  rpe: string;
  tag: SetTag;
  /** Set type to restore when an RPE 10 temporarily marks this set as failure. */
  rpePreviousTag?: 'working' | 'drop';
  is_completed: boolean;
  /** 1-indexed position of this exercise in the workout; 0 = unknown/historical */
  exercise_order?: number;
}

export interface ExerciseBlock {
  exercise: Exercise;
  sets: LocalSet[];
  previousSets?: PreviousSetData[];
  coachTip?: string | null;
  lastTime: string | null;
  machineNotesExpanded: boolean;
  machineNotes: string;
  restSeconds: number;
  restEnabled: boolean;
  bestE1RM?: number;
  originalWarmupSets?: number;
  originalWorkingSets?: number;
}
