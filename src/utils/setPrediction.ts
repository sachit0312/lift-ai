import type { ExerciseBlock } from '../types/workout';

export function getSetPrediction(block: ExerciseBlock, setIdx: number) {
  const set = block.sets[setIdx];
  // Match the first warmup to the first previous warmup, and likewise for
  // each other tag. Derive this from the current rows after every edit.
  const tagIndex = block.sets.slice(0, setIdx).filter(row => row.tag === set.tag).length;
  const previous = block.previousSets?.filter(row => row.tag === set.tag)[tagIndex];

  return {
    weight: set.target_weight ?? previous?.weight ?? (block.exercise.type === 'bodyweight' ? 0 : undefined),
    reps: set.target_reps ?? previous?.reps,
    rpe: set.target_rpe,
  };
}
