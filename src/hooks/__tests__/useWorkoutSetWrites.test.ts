import { renderHook } from '@testing-library/react-native';
import { updateWorkoutSet } from '../../services/database';
import { useWorkoutSetWrites } from '../useWorkoutSetWrites';

jest.mock('../../services/database', () => ({ updateWorkoutSet: jest.fn() }));

it('persists newer edits queued behind a failed write and retries the unsaved fields', async () => {
  let failFirst!: (error: Error) => void;
  const firstWrite = new Promise<void>((_, reject) => { failFirst = reject; });
  const update = jest.mocked(updateWorkoutSet);
  update.mockImplementationOnce(() => firstWrite).mockResolvedValue(undefined);
  const { result } = renderHook(useWorkoutSetWrites);
  const first = result.current.save('set-1', { weight: 100, reps: 5 });
  const second = result.current.save('set-1', { weight: 105, is_completed: true });
  const firstFailure = expect(first).rejects.toThrow('write failed');
  failFirst(new Error('write failed'));
  await firstFailure;
  await second;
  await result.current.flush();
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith('set-1', { weight: 105, reps: 5, is_completed: true });
});
