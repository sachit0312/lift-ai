import type { PreviousSetData } from '../types/workout';
import { getExerciseHistory } from '../services/database';

/**
 * Fetches the last workout session for an exercise, returning previous set data
 * and a summary string. Used by both useExerciseBlocks and useWorkoutLifecycle.
 */
export async function getExerciseHistoryData(exerciseId: string): Promise<{ previousSets: PreviousSetData[]; lastTime: string | null }> {
  try {
    const hist = await getExerciseHistory(exerciseId, 1);
    if (hist.length === 0) return { previousSets: [], lastTime: null };
    const sets = hist[0].sets.filter((s) => s.is_completed);
    const previousSets = sets.map(({ tag, weight, reps }) => ({ tag, weight, reps }));
    let lastTime: string | null = null;
    const working = sets.filter(set => set.tag !== 'warmup' && set.weight != null && set.reps != null);
    if (working.length) {
      const top = working.reduce((best, set) => (set.weight! > best.weight! ? set : best));
      lastTime = `Last session · ${top.weight} lb × ${top.reps}`;
    }
    return { previousSets, lastTime };
  } catch {
    return { previousSets: [], lastTime: null };
  }
}
