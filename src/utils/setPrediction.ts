import type { ExerciseBlock, PreviousSetData } from '../types/workout';
import type { SetTag } from '../types/database';

/** Capture historical suggestions once, while the original tag and occurrence are known. */
export function captureSetSuggestions<T extends { tag: SetTag }>(sets: T[], previousSets: PreviousSetData[]): (T & {
  suggested_weight: number | null;
  suggested_reps: number | null;
  suggestion_captured: true;
})[] {
  const occurrences = new Map<SetTag, number>();
  return sets.map(set => {
    const occurrence = occurrences.get(set.tag) ?? 0;
    occurrences.set(set.tag, occurrence + 1);
    const previous = previousSets.filter(row => row.tag === set.tag)[occurrence];
    return {
      ...set,
      suggested_weight: previous?.weight ?? null,
      suggested_reps: previous?.reps ?? null,
      suggestion_captured: true,
    };
  });
}

export function getSetPrediction(block: ExerciseBlock, setIdx: number) {
  const set = block.sets[setIdx];
  // Older in-memory rows may predate suggestion snapshots. New rows retain
  // their original match even if this row or another row changes tag.
  const tagIndex = block.sets.slice(0, setIdx).filter(row => row.tag === set.tag).length;
  const previous = set.suggestion_captured ? undefined : block.previousSets?.filter(row => row.tag === set.tag)[tagIndex];

  return {
    weight: set.target_weight ?? set.suggested_weight ?? previous?.weight ?? (block.exercise.type === 'bodyweight' ? 0 : undefined),
    reps: set.target_reps ?? set.suggested_reps ?? previous?.reps,
    rpe: set.target_rpe,
  };
}
