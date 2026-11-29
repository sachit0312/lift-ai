import { act, renderHook } from '@testing-library/react-native';
import { useExerciseBlocks } from '../useExerciseBlocks';
import type { ExerciseBlock, LocalSet } from '../../types/workout';
import { createMockExercise } from '../../__tests__/helpers/factories';

jest.mock('../../services/database', () => ({
  updateWorkoutSet: jest.fn().mockResolvedValue(undefined),
  saveWorkoutRest: jest.fn().mockResolvedValue(undefined),
}));

const { updateWorkoutSet, saveWorkoutRest } = jest.requireMock('../../services/database');

function setup(tag: LocalSet['tag'] = 'working') {
  const set: LocalSet = {
    id: 'set-1', exercise_id: 'exercise-1', set_number: 1,
    weight: '100', reps: '5', rpe: '', tag, is_completed: false,
    target_weight: null, target_reps: null, target_rpe: null,
  };
  const block: ExerciseBlock = {
    exercise: createMockExercise({ id: 'exercise-1', name: 'Squat' }),
    sets: [set], lastTime: null, machineNotesExpanded: false,
    machineNotes: '', restSeconds: 90, restEnabled: true,
  };
  const blocksRef = { current: [] as ExerciseBlock[] };
  const { result } = renderHook(() => useExerciseBlocks({
    workoutRef: { current: { id: 'workout-1' } as never },
    blocksRef,
    lastActiveBlockRef: { current: 0 },
    debouncedSaveNotes: jest.fn(),
  }));
  act(() => result.current.setExerciseBlocks([block]));
  return result;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

it('marks RPE 10 as failure, then restores the prior set type on a lower selection', async () => {
  const result = setup('drop');
  act(() => result.current.handleSetChange(0, 0, 'rpe', '10'));
  expect(result.current.exerciseBlocks[0].sets[0]).toMatchObject({ tag: 'failure', rpe: '10', rpePreviousTag: 'drop' });

  act(() => result.current.handleSetChange(0, 0, 'rpe', '8'));
  expect(result.current.exerciseBlocks[0].sets[0]).toMatchObject({ tag: 'drop', rpe: '8' });
  await act(async () => { jest.runOnlyPendingTimers(); });
  expect(updateWorkoutSet).toHaveBeenLastCalledWith('set-1', expect.objectContaining({ tag: 'drop', rpe: 8, rpe_previous_tag: null }));
});

it('restores a legacy failure set to working when a lower RPE is chosen', async () => {
  const result = setup('failure');
  act(() => result.current.handleSetChange(0, 0, 'rpe', '9'));
  expect(result.current.exerciseBlocks[0].sets[0]).toMatchObject({ tag: 'working', rpe: '9' });
  await act(async () => { jest.runOnlyPendingTimers(); });
  expect(updateWorkoutSet).toHaveBeenLastCalledWith('set-1', expect.objectContaining({ tag: 'working', rpe_previous_tag: null }));
});

it('keeps rest enabled while changing the current workout duration', () => {
  const result = setup();
  act(() => result.current.handleAdjustExerciseRest(0, 15));
  expect(result.current.exerciseBlocks[0]).toMatchObject({ restSeconds: 105, restEnabled: true });
  expect(saveWorkoutRest).toHaveBeenCalledWith('workout-1', 'exercise-1', 105, true);
});
