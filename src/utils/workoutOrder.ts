import type { ExerciseBlock } from '../types/workout';

export function moveExercise(blocks: ExerciseBlock[], exerciseId: string, destination: number) {
  const index = blocks.findIndex(block => block.exercise.id === exerciseId);
  if (index < 0 || destination === index || destination < 0 || destination >= blocks.length) return blocks;
  const ordered = [...blocks];
  ordered.splice(destination, 0, ...ordered.splice(index, 1));
  return normalizeExerciseOrder(ordered);
}

export function normalizeExerciseOrder(ordered: ExerciseBlock[]) {
  return ordered.map((block, i) => block.sets.every(set => set.exercise_order === i + 1)
    ? block
    : { ...block, sets: block.sets.map(set => ({ ...set, exercise_order: i + 1 })) });
}

export function setOrderEntries(blocks: ExerciseBlock[]) {
  return blocks.flatMap((block, i) => block.sets.map(set => ({ id: set.id, order: i + 1 })));
}
