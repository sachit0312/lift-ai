import { captureSetSuggestions, getSetPrediction } from '../setPrediction';
import type { ExerciseBlock } from '../../types/workout';
import { createMockExercise } from '../../__tests__/helpers/factories';

it('captures matching warmup, working, and drop occurrences without moving them after a retag', () => {
  const previousSets = [
    { tag: 'warmup' as const, weight: 45, reps: 8 },
    { tag: 'working' as const, weight: 135, reps: 5 },
    { tag: 'working' as const, weight: 125, reps: 6 },
    { tag: 'drop' as const, weight: 95, reps: 10 },
  ];
  const initial = captureSetSuggestions([
    { tag: 'warmup' as const },
    { tag: 'working' as const },
    { tag: 'drop' as const },
    { tag: 'working' as const },
  ], previousSets);
  expect(initial.map(set => [set.suggested_weight, set.suggested_reps])).toEqual([
    [45, 8], [135, 5], [95, 10], [125, 6],
  ]);

  const block = {
    exercise: createMockExercise({ type: 'weighted' }),
    sets: initial.map((set, index) => ({
      ...set, id: `set-${index}`, exercise_id: 'exercise-1', set_number: index + 1,
      weight: '', reps: '', rpe: '', is_completed: false,
    })),
    previousSets,
  } as ExerciseBlock;
  block.sets[0].tag = 'failure';
  block.sets[1].tag = 'warmup';
  expect(block.sets.map((_, index) => getSetPrediction(block, index).weight)).toEqual([45, 135, 95, 125]);
});
