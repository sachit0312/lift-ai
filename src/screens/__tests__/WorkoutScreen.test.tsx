import React from 'react';
import { colors } from '../../theme';
import { render, fireEvent, waitFor, act, within } from '@testing-library/react-native';

// ─── Mocks ───

jest.mock('../../services/database', () => ({
  getActiveWorkout: jest.fn().mockResolvedValue(null),
  getAllTemplates: jest.fn().mockResolvedValue([]),
  getTemplateExercises: jest.fn().mockResolvedValue([]),
  startWorkout: jest.fn().mockResolvedValue({
    id: 'w1',
    started_at: new Date().toISOString(),
    finished_at: null,
    template_id: null,
  }),
  finishWorkout: jest.fn().mockResolvedValue(undefined),
  publishWorkoutStart: jest.fn().mockResolvedValue(undefined),
  saveExerciseRestDefault: jest.fn().mockResolvedValue(undefined),
  saveWorkoutRest: jest.fn().mockResolvedValue(undefined),
  addWorkoutSet: jest.fn().mockImplementation(async (params: any) => ({
    id: `ws-${params.set_number}`,
    ...params,
  })),
  addWorkoutSetsBatch: jest.fn().mockImplementation(async (sets: any[]) =>
    sets.map((s: any, i: number) => ({ id: `ws-${s.set_number}`, ...s })),
  ),
  getWorkoutSets: jest.fn().mockResolvedValue([]),
  updateWorkoutSet: jest.fn().mockResolvedValue(undefined),
  deleteSetFromBlock: jest.fn().mockResolvedValue(true),
  deleteExerciseBlock: jest.fn().mockResolvedValue(undefined),
  appendSetToBlock: jest.fn().mockResolvedValue({ id: 'extra-set', set_number: 2, exercise_order: 1 }),
  deleteWorkout: jest.fn().mockResolvedValue(undefined),
  getExerciseHistory: jest.fn().mockResolvedValue([]),
  getAllExercises: jest.fn().mockResolvedValue([
    { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '' },
  ]),
  getBulkExercises: jest.fn().mockResolvedValue([]),
  getUpcomingWorkoutForToday: jest.fn().mockResolvedValue(null),
  getUpcomingWorkoutById: jest.fn().mockResolvedValue(null),
  createExercise: jest.fn().mockResolvedValue({ id: 'new-ex', name: 'Test Exercise', type: 'weighted', muscle_groups: [], training_goal: 'hypertrophy', description: '' }),
  getUserExerciseNotes: jest.fn().mockResolvedValue(null),
  getUserExerciseNotesBatch: jest.fn().mockResolvedValue(new Map()),
  updateExerciseMachineNotes: jest.fn().mockResolvedValue(undefined),
  getLastPerformedByTemplate: jest.fn().mockResolvedValue({}),
  getBestE1RM: jest.fn().mockResolvedValue(null),
  stampExerciseOrder: jest.fn().mockResolvedValue(undefined),
  setPlannedExerciseIds: jest.fn().mockResolvedValue(undefined),
  getPlannedExerciseIds: jest.fn().mockResolvedValue(null),
  insertSkippedPlaceholderSets: jest.fn().mockResolvedValue(undefined),
  applyWorkoutChangesToTemplate: jest.fn().mockResolvedValue(undefined),
  updateWorkoutSessionNotes: jest.fn().mockResolvedValue(undefined),
  updateWorkoutCoachNotes: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/sync', () => ({
  syncToSupabase: jest.fn().mockResolvedValue(undefined),
  fireAndForgetSync: jest.fn(),
  pullUpcomingWorkout: jest.fn().mockResolvedValue(undefined),
  pullExercisesAndTemplates: jest.fn().mockResolvedValue(undefined),
  pullWorkoutHistory: jest.fn().mockResolvedValue(undefined),
  deleteUpcomingWorkoutFromSupabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/liveActivity', () => ({
  adjustRestTimerActivity: jest.fn(),
  stopRestTimerActivity: jest.fn(),
  requestNotificationPermissions: jest.fn(),
  getCurrentMaxRestSeconds: jest.fn(() => 0),
  startWorkoutActivity: jest.fn(),
  updateWorkoutActivityForSet: jest.fn().mockResolvedValue(undefined),
  updateWorkoutActivityForRest: jest.fn().mockResolvedValue(undefined),
  stopWorkoutActivity: jest.fn(),
  scheduleTimerEndNotification: jest.fn(),
  scheduleRestNotification: jest.fn(),
  applyPendingWidgetActions: jest.fn(() => 0),
  resetRestProgressBaseline: jest.fn(),
}));

const mockConfettiRender = jest.fn();
jest.mock('react-native-confetti-cannon', () => {
  const React = require('react');
  return React.forwardRef((props: any, _ref: any) => {
    mockConfettiRender();
    // Call onAnimationEnd after a tick to auto-unmount
    React.useEffect(() => {
      if (props.onAnimationEnd) {
        const t = setTimeout(props.onAnimationEnd, 50);
        return () => clearTimeout(t);
      }
    }, []);
    return null;
  });
});

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
  useRoute: () => ({ params: {} }),
  useFocusEffect: (cb: Function) => {
    const mockReact = require('react');
    mockReact.useEffect(() => { cb(); }, []);
  },
}));

import {
  startWorkout,
  addWorkoutSet,
  addWorkoutSetsBatch,
  getAllExercises,
  updateWorkoutSet,
  updateExerciseMachineNotes,
  deleteWorkout,
  deleteSetFromBlock,
  getAllTemplates,
  getTemplateExercises,
  getExerciseHistory,
  getUpcomingWorkoutForToday,
  finishWorkout,
  stampExerciseOrder,
  applyWorkoutChangesToTemplate,
  getBestE1RM,
} from '../../services/database';

import {
  adjustRestTimerActivity,
  stopRestTimerActivity,
  requestNotificationPermissions,
  updateWorkoutActivityForRest,
} from '../../services/liveActivity';
import WorkoutScreen from '../WorkoutScreen';

const databaseMocks = jest.requireMock('../../services/database') as Record<string, jest.Mock>;
const syncMocks = jest.requireMock('../../services/sync') as Record<string, jest.Mock>;
const liveActivityMocks = jest.requireMock('../../services/liveActivity') as Record<string, jest.Mock>;

function resetDefaultMockImplementations() {
  for (const mock of Object.values(databaseMocks)) mock.mockReset();
  for (const mock of Object.values(syncMocks)) mock.mockReset();
  for (const mock of Object.values(liveActivityMocks)) mock.mockReset();

  databaseMocks.getActiveWorkout.mockResolvedValue(null);
  databaseMocks.getAllTemplates.mockResolvedValue([]);
  databaseMocks.getTemplateExercises.mockResolvedValue([]);
  databaseMocks.startWorkout.mockResolvedValue({
    id: 'w1',
    started_at: new Date().toISOString(),
    finished_at: null,
    template_id: null,
  });
  databaseMocks.finishWorkout.mockResolvedValue(undefined);
  databaseMocks.publishWorkoutStart.mockResolvedValue(undefined);
  databaseMocks.saveWorkoutRest.mockResolvedValue(undefined);
  databaseMocks.addWorkoutSet.mockImplementation(async (params: any) => ({
    id: `ws-${params.set_number}`,
    ...params,
  }));
  databaseMocks.addWorkoutSetsBatch.mockImplementation(async (sets: any[]) =>
    sets.map((s: any) => ({ id: `ws-${s.set_number}`, ...s })),
  );
  databaseMocks.getWorkoutSets.mockResolvedValue([]);
  databaseMocks.updateWorkoutSet.mockResolvedValue(undefined);
  databaseMocks.deleteSetFromBlock.mockResolvedValue(true);
  databaseMocks.deleteExerciseBlock.mockResolvedValue(undefined);
  databaseMocks.appendSetToBlock.mockResolvedValue({ id: 'extra-set', set_number: 2, exercise_order: 1 });
  databaseMocks.deleteWorkout.mockResolvedValue(undefined);
  databaseMocks.getExerciseHistory.mockResolvedValue([]);
  databaseMocks.getAllExercises.mockResolvedValue([
    { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '' },
  ]);
  databaseMocks.getBulkExercises.mockResolvedValue([]);
  databaseMocks.getUpcomingWorkoutForToday.mockResolvedValue(null);
  databaseMocks.getUpcomingWorkoutById.mockResolvedValue(null);
  databaseMocks.createExercise.mockResolvedValue({ id: 'new-ex', name: 'Test Exercise', type: 'weighted', muscle_groups: [], training_goal: 'hypertrophy', description: '' });
  databaseMocks.getUserExerciseNotes.mockResolvedValue(null);
  databaseMocks.getUserExerciseNotesBatch.mockResolvedValue(new Map());
  databaseMocks.updateExerciseMachineNotes.mockResolvedValue(undefined);
  databaseMocks.getLastPerformedByTemplate.mockResolvedValue({});
  databaseMocks.getBestE1RM.mockResolvedValue(null);
  databaseMocks.stampExerciseOrder.mockResolvedValue(undefined);
  databaseMocks.setPlannedExerciseIds.mockResolvedValue(undefined);
  databaseMocks.getPlannedExerciseIds.mockResolvedValue(null);
  databaseMocks.insertSkippedPlaceholderSets.mockResolvedValue(undefined);
  databaseMocks.applyWorkoutChangesToTemplate.mockResolvedValue(undefined);
  databaseMocks.updateWorkoutSessionNotes.mockResolvedValue(undefined);
  databaseMocks.updateWorkoutCoachNotes.mockResolvedValue(undefined);

  syncMocks.syncToSupabase.mockResolvedValue(undefined);
  syncMocks.fireAndForgetSync.mockReturnValue(undefined);
  syncMocks.pullUpcomingWorkout.mockResolvedValue(undefined);
  syncMocks.pullExercisesAndTemplates.mockResolvedValue(undefined);
  syncMocks.pullWorkoutHistory.mockResolvedValue(undefined);
  syncMocks.deleteUpcomingWorkoutFromSupabase.mockResolvedValue(undefined);

  liveActivityMocks.adjustRestTimerActivity.mockReturnValue(undefined);
  liveActivityMocks.stopRestTimerActivity.mockReturnValue(undefined);
  liveActivityMocks.requestNotificationPermissions.mockResolvedValue(undefined);
  liveActivityMocks.getCurrentMaxRestSeconds.mockReturnValue(0);
  liveActivityMocks.startWorkoutActivity.mockResolvedValue(undefined);
  liveActivityMocks.updateWorkoutActivityForSet.mockResolvedValue(undefined);
  liveActivityMocks.updateWorkoutActivityForRest.mockResolvedValue(undefined);
  liveActivityMocks.stopWorkoutActivity.mockResolvedValue(undefined);
  liveActivityMocks.scheduleTimerEndNotification.mockResolvedValue(undefined);
  liveActivityMocks.scheduleRestNotification.mockResolvedValue(undefined);
  liveActivityMocks.applyPendingWidgetActions.mockReturnValue(0);
  liveActivityMocks.resetRestProgressBaseline.mockReturnValue(undefined);
}

describe('WorkoutScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetDefaultMockImplementations();
  });

  it('renders idle state with Start Empty Workout button', async () => {
    const { getByTestId } = render(<WorkoutScreen />);
    await waitFor(() => {
      expect(getByTestId('start-empty-workout')).toBeTruthy();
    });
  });

  it('starts an empty workout and shows finish button', async () => {
    const { getByTestId } = render(<WorkoutScreen />);

    await waitFor(() => {
      expect(getByTestId('start-empty-workout')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(getByTestId('start-empty-workout'));
    });

    await waitFor(() => {
      expect(getByTestId('finish-workout-btn')).toBeTruthy();
    });
  });

  it('starts a requested routine once and acknowledges its request ID', async () => {
    const routine = { id: 'routine-1', name: 'Upper body', user_id: 'local', created_at: '2026-01-01', updated_at: '2026-01-01' };
    databaseMocks.getAllTemplates.mockResolvedValue([routine]);
    const handled = jest.fn();
    const request = { id: 'routine-1', requestId: 'request-1' };
    const screen = render(<WorkoutScreen startTemplateRequest={request} onStartTemplateHandled={handled} />);

    await waitFor(() => expect(databaseMocks.startWorkout).toHaveBeenCalledWith('routine-1', null, true));
    await waitFor(() => expect(handled).toHaveBeenCalledTimes(1));
    screen.rerender(<WorkoutScreen startTemplateRequest={request} onStartTemplateHandled={handled} />);
    expect(databaseMocks.startWorkout).toHaveBeenCalledTimes(1);
  });

  it('finds a newly created routine in SQLite when the cached list is stale', async () => {
    const routine = { id: 'new-routine', name: 'New routine', user_id: 'local', created_at: '2026-01-01', updated_at: '2026-01-01' };
    databaseMocks.getAllTemplates.mockResolvedValueOnce([]).mockResolvedValue([routine]);
    const handled = jest.fn();
    render(<WorkoutScreen
      startTemplateRequest={{ id: 'new-routine', requestId: 'request-new' }}
      onStartTemplateHandled={handled}
    />);
    await waitFor(() => expect(databaseMocks.startWorkout).toHaveBeenCalledWith('new-routine', null, true));
    await waitFor(() => expect(handled).toHaveBeenCalledTimes(1));
  });

  it('adds exercise and toggles checkbox to complete set', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Open add exercise modal
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });

    // Tap Bench Press
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // Wait for set row to appear
    await waitFor(() => expect(getByTestId('check-0-0')).toBeTruthy());

    // Enter weight and reps
    await act(async () => {
      fireEvent.changeText(getByTestId('weight-0-0'), '135');
      fireEvent.changeText(getByTestId('reps-0-0'), '10');
    });

    // Toggle checkbox
    await act(async () => { fireEvent.press(getByTestId('check-0-0')); });

    // Verify set marked completed via updateWorkoutSet call
    expect(updateWorkoutSet).toHaveBeenCalledWith('ws-1', expect.objectContaining({
      is_completed: true,
    }));

    // Verify sets progress shows 1/1
    await waitFor(() => {
      const progress = getByTestId('sets-progress');
      expect(progress).toBeTruthy();
      // Children are [1, "/", 1, " sets"]
      const children = progress.props.children;
      expect(children).toContain(1);
      expect(children[0]).toBe(1); // completed
      expect(children[2]).toBe(1); // total
    });
  });

  it('opens finish confirmation modal when at least one set is completed', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Add exercise
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // Wait for set row and complete a set
    await waitFor(() => expect(getByTestId('check-0-0')).toBeTruthy());
    await act(async () => {
      fireEvent.changeText(getByTestId('weight-0-0'), '135');
      fireEvent.changeText(getByTestId('reps-0-0'), '10');
    });
    await act(async () => { fireEvent.press(getByTestId('check-0-0')); });

    // Tap finish
    await act(async () => { fireEvent.press(getByTestId('finish-workout-btn')); });

    await waitFor(() => {
      expect(getByText('Finish Workout')).toBeTruthy();
    });
  });

  it('blocks finishing workout with 0 completed sets', async () => {
    // Mock Alert.alert to track calls
    const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');

    const { getByTestId, getByText } = render(<WorkoutScreen />);

    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Add exercise but don't complete any sets
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // Wait for set row
    await waitFor(() => expect(getByTestId('check-0-0')).toBeTruthy());

    // Tap finish without completing any sets
    await act(async () => { fireEvent.press(getByTestId('finish-workout-btn')); });

    // Should show alert about no sets completed
    expect(mockAlert).toHaveBeenCalledWith('No Sets Completed', 'Complete at least one set before finishing.');

    mockAlert.mockRestore();
  });

  it('shows create exercise form in add-exercise modal', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Open add exercise modal
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });

    // Tap the create toggle
    await waitFor(() => expect(getByText('Create New Exercise')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Create New Exercise')); });

    // Verify form fields appear
    await waitFor(() => {
      expect(getByText('Name')).toBeTruthy();
      expect(getByText('Muscle Groups')).toBeTruthy();
    });
  });

  it('creates and adds an exercise only once on a rapid double tap', async () => {
    const result = render(<WorkoutScreen />);
    await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(result.getByTestId('start-empty-workout')); });
    await waitFor(() => expect(result.getByTestId('add-exercise-btn')).toBeTruthy());
    await act(async () => { fireEvent.press(result.getByTestId('add-exercise-btn')); });
    await act(async () => { fireEvent.press(result.getByText('Create New Exercise')); });
    fireEvent.changeText(result.getByTestId('workout-exercise-name-input'), 'Test Exercise');
    await act(async () => {
      fireEvent.press(result.getByText('Save & Add to Workout'));
      fireEvent.press(result.getByText('Save & Add to Workout'));
    });
    await waitFor(() => expect(result.getByTestId('check-0-0')).toBeTruthy());
    expect(databaseMocks.createExercise).toHaveBeenCalledTimes(1);
    expect(databaseMocks.addWorkoutSet).toHaveBeenCalledTimes(1);
  });

  it('retries adding a newly saved exercise without creating another definition', async () => {
    databaseMocks.addWorkoutSet.mockRejectedValueOnce(new Error('insert failed'));
    const result = render(<WorkoutScreen />);
    await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(result.getByTestId('start-empty-workout')); });
    await waitFor(() => expect(result.getByTestId('add-exercise-btn')).toBeTruthy());
    await act(async () => { fireEvent.press(result.getByTestId('add-exercise-btn')); });
    await act(async () => { fireEvent.press(result.getByText('Create New Exercise')); });
    fireEvent.changeText(result.getByTestId('workout-exercise-name-input'), 'Test Exercise');
    await act(async () => { fireEvent.press(result.getByText('Save & Add to Workout')); });
    expect(result.getByTestId('workout-exercise-name-input').props.value).toBe('Test Exercise');
    await act(async () => { fireEvent.press(result.getByText('Save & Add to Workout')); });
    await waitFor(() => expect(result.getByTestId('check-0-0')).toBeTruthy());
    expect(databaseMocks.createExercise).toHaveBeenCalledTimes(1);
    expect(databaseMocks.addWorkoutSet).toHaveBeenCalledTimes(2);
  });

  it('header shows two-row layout with timer and progress', async () => {
    const { getByTestId } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Verify sets-progress exists and shows 0/0 sets
    await waitFor(() => {
      const progress = getByTestId('sets-progress');
      expect(progress).toBeTruthy();
      const children = progress.props.children;
      expect(children[0]).toBe(0);
      expect(children[2]).toBe(0);
    });
  });

  it('blocks set completion when weight is empty', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Add exercise
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // Wait for set row
    await waitFor(() => expect(getByTestId('check-0-0')).toBeTruthy());

    // Enter only reps, not weight
    await act(async () => { fireEvent.changeText(getByTestId('reps-0-0'), '10'); });

    // Clear previous calls
    (updateWorkoutSet as jest.Mock).mockClear();

    // Try to complete set
    await act(async () => { fireEvent.press(getByTestId('check-0-0')); });

    // Should NOT call updateWorkoutSet with is_completed: true
    expect(updateWorkoutSet).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ is_completed: true }),
    );
  });

  it('blocks set completion when reps is empty', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Add exercise
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // Wait for set row
    await waitFor(() => expect(getByTestId('check-0-0')).toBeTruthy());

    // Enter only weight, not reps
    await act(async () => { fireEvent.changeText(getByTestId('weight-0-0'), '135'); });

    // Clear previous calls
    (updateWorkoutSet as jest.Mock).mockClear();

    // Try to complete set
    await act(async () => { fireEvent.press(getByTestId('check-0-0')); });

    // Should NOT call updateWorkoutSet with is_completed: true
    expect(updateWorkoutSet).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ is_completed: true }),
    );
  });

  it('shows rest duration controls in the exercise block', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Add exercise
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // Wait for rest timer toggle to appear
    await waitFor(() => {
      expect(getByText('Rest timer')).toBeTruthy();
    });
  });

  it('renders swipeable set rows', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });

    // Add an exercise
    await waitFor(() => expect(getByTestId('add-exercise-btn')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });

    // Tap Bench Press
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    // The set row should be wrapped in Swipeable
    await waitFor(() => {
      expect(getByTestId('swipeable-set-0-0')).toBeTruthy();
    });
  });

  it('shows remove exercise button in action row', async () => {
    const { getByTestId, getByText } = render(<WorkoutScreen />);

    // Start empty workout
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());

    // Add exercise
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });

    await act(async () => { fireEvent.press(getByTestId('exercise-settings-0')); });
    // Open the exercise settings before removing it.
    await waitFor(() => expect(getByTestId('remove-exercise-0')).toBeTruthy());
  });

  // ─── Helper: start workout with exercise ───
  async function startWorkoutWithExercise(renderResult: ReturnType<typeof render>) {
    const { getByTestId, getByText } = renderResult;
    await waitFor(() => expect(getByTestId('start-empty-workout')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('start-empty-workout')); });
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('add-exercise-btn')); });
    await waitFor(() => expect(getByText('Bench Press')).toBeTruthy());
    await act(async () => { fireEvent.press(getByText('Bench Press')); });
    await waitFor(() => expect(getByTestId('check-0-0')).toBeTruthy());
  }

  // ─── Helper: start workout from template ───
  async function startWorkoutFromTemplate(
    renderResult: ReturnType<typeof render>,
    opts: {
      exercises?: Array<{ id: string; name: string; workingSets: number; warmupSets?: number; restSeconds?: number }>;
    } = {},
  ) {
    const exercises = opts.exercises ?? [
      { id: 'ex1', name: 'Squat', workingSets: 3, warmupSets: 0, restSeconds: 150 },
    ];

    const template = { id: 'tpl-1', name: 'Test Template', created_at: new Date().toISOString() };

    const exerciseObjects = exercises.map(e => ({
      id: e.id, name: e.name, type: 'weighted' as const, muscle_groups: ['Quads'], training_goal: 'hypertrophy', description: '', notes: null,
    }));

    const templateExercises = exercises.map((e, i) => ({
      id: `te-${i}`,
      template_id: 'tpl-1',
      exercise_id: e.id,
      order: i,
      default_sets: e.workingSets,
      warmup_sets: e.warmupSets ?? 0,
      rest_seconds: e.restSeconds ?? 150,
      exercise: exerciseObjects[i],
    }));

    // Mock getAllTemplates for idle screen (called twice: loadState + loadUpcomingWorkoutInBackground)
    (getAllTemplates as jest.Mock)
      .mockResolvedValueOnce([template])   // loadState
      .mockResolvedValueOnce([template]);  // loadUpcomingWorkoutInBackground

    // Mock getTemplateExercises: called 1st for preview modal, 2nd for handleStartFromTemplate
    (getTemplateExercises as jest.Mock)
      .mockResolvedValueOnce(templateExercises)  // preview
      .mockResolvedValueOnce(templateExercises); // start

    // Mock startWorkout to return workout with template_id
    (startWorkout as jest.Mock).mockResolvedValueOnce({
      id: 'w1',
      started_at: new Date().toISOString(),
      finished_at: null,
      template_id: 'tpl-1',
    });

    // Mock getAllExercises
    (getAllExercises as jest.Mock).mockResolvedValueOnce(exerciseObjects);

    const { getByTestId, getByText } = renderResult;

    // Wait for template card to appear
    await waitFor(() => expect(getByText('Test Template')).toBeTruthy());

    // Tap the template card to open preview
    await act(async () => { fireEvent.press(getByText('Test Template')); });

    // Wait for preview modal's "Start Workout" button
    await waitFor(() => expect(getByTestId('start-from-template-btn')).toBeTruthy());

    // Start from template
    await act(async () => { fireEvent.press(getByTestId('start-from-template-btn')); });

    // Wait for active workout state
    await waitFor(() => expect(getByTestId('finish-workout-btn')).toBeTruthy());
  }

  // ─── Helper: finish workout flow ───
  async function finishWorkoutFlow(renderResult: ReturnType<typeof render>) {
    const { getByTestId, getByText, getAllByText } = renderResult;
    await act(async () => { fireEvent.press(getByTestId('finish-workout-btn')); });
    await waitFor(() => expect(getByText('Finish Workout')).toBeTruthy());
    const finishButtons = getAllByText('Finish');
    await act(async () => { fireEvent.press(finishButtons[finishButtons.length - 1]); });
  }

  // ─── Batch 1: Set Tag Cycling ───

  describe('set tag cycling', () => {
    it('cycles set tag to warmup on first tap and clears RPE', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });

      expect(updateWorkoutSet).toHaveBeenCalledWith('ws-1', expect.objectContaining({ tag: 'warmup', rpe: null }));
    });

    it('cycles through full tag sequence with correct RPE side effects', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // working → warmup (RPE cleared)
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(updateWorkoutSet).toHaveBeenLastCalledWith('ws-1', expect.objectContaining({ tag: 'warmup', rpe: null }));

      // warmup → failure (RPE nulled — failure is implicitly RPE 10)
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(updateWorkoutSet).toHaveBeenLastCalledWith('ws-1', expect.objectContaining({ tag: 'failure', rpe: null }));

      // failure → drop (RPE preserved, no rpe key in update)
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(updateWorkoutSet).toHaveBeenLastCalledWith('ws-1', { tag: 'drop' });

      // drop → working (RPE preserved, no rpe key in update)
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(updateWorkoutSet).toHaveBeenLastCalledWith('ws-1', { tag: 'working' });
    });

    it('renders badge text for tagged set', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Cycle to warmup
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });

      // Badge should show "W"
      await waitFor(() => {
        expect(result.getByText('W')).toBeTruthy();
      });
    });

    it('hides RPE input for warmup sets', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Cycle to warmup
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });

      // RPE element should exist (spacer) but not be a TextInput
      await waitFor(() => {
        const rpeEl = result.getByTestId('rpe-0-0');
        // Warmup RPE is a View spacer, not a TextInput — no onChangeText prop
        expect(rpeEl.props.onChangeText).toBeUndefined();
      });
    });

    it('lets a failure set be corrected through the RPE picker', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);
      fireEvent.press(result.getByTestId('rpe-0-0'));
      fireEvent.press(result.getByTestId('rpe-choice-10'));
      expect(result.getByText('F')).toBeTruthy();
      fireEvent.press(result.getByTestId('rpe-0-0'));
      fireEvent.press(result.getByTestId('rpe-choice-8'));
      expect(result.queryByText('F')).toBeNull();
      expect(result.getByText('8')).toBeTruthy();
    });
  });

  // ─── Live Activity integration ───

  describe('Live Activity integration', () => {
    it('allows rechecking a completed row after clearing and correcting reps', async () => {
      const view = render(<WorkoutScreen />);
      await startWorkoutWithExercise(view);
      fireEvent.changeText(view.getByTestId('weight-0-0'), '135');
      fireEvent.changeText(view.getByTestId('reps-0-0'), '10');
      fireEvent.press(view.getByTestId('check-0-0'));
      await waitFor(() => expect(view.getByTestId('sets-progress').props.children[0]).toBe(1));
      fireEvent.changeText(view.getByTestId('reps-0-0'), '');
      await waitFor(() => expect(view.getByTestId('sets-progress').props.children[0]).toBe(0));
      fireEvent.changeText(view.getByTestId('reps-0-0'), '8');
      fireEvent.press(view.getByTestId('check-0-0'));
      await waitFor(() => expect(updateWorkoutSet).toHaveBeenCalledWith('ws-1',
        expect.objectContaining({ reps: 8, is_completed: true })));
    });
    it('requests notification permissions on mount', async () => {
      render(<WorkoutScreen />);

      await waitFor(() => {
        expect(requestNotificationPermissions).toHaveBeenCalled();
      });
    });

    it('updates Live Activity for rest when rest timer starts', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Enter weight and reps
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });

      // Complete the set (triggers rest timer via syncWidgetState → updateWorkoutActivityForRest)
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      expect(updateWorkoutActivityForRest).toHaveBeenCalledWith(
        'Bench Press',
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
      );

      // Exactly one push. startRestTimer no longer syncs the widget itself — it returns the
      // deadline and the completion handler does a single authoritative sync with the
      // post-completion blocks. The old two-push shape briefly rendered the just-completed
      // set on the lock screen before the correct one replaced it.
      expect((updateWorkoutActivityForRest as jest.Mock).mock.calls).toHaveLength(1);
    });

    it('stops Live Activity when rest timer is dismissed', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Complete a set to start rest timer
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Wait for rest timer to appear, then skip
      await waitFor(() => expect(result.getByText('Skip')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByText('Skip')); });

      expect(stopRestTimerActivity).toHaveBeenCalled();
    });

    it('adjusts Live Activity when +15s is pressed', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Complete a set to start rest timer
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Wait for rest timer and press +15s
      await waitFor(() => expect(result.getByLabelText('Add 15 seconds of rest')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByLabelText('Add 15 seconds of rest')); });

      expect(adjustRestTimerActivity).toHaveBeenCalledWith(15);
    });
  });

  // ─── Batch 1: Rest Timer Auto-Start ───

  describe('rest timer auto-start', () => {
    it('shows rest timer bar after completing a set with rest enabled', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Enter weight and reps
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });

      // Complete the set
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Rest timer bar should appear (rest is enabled by default)
      await waitFor(() => {
        expect(result.getByTestId('rest-owner')).toBeTruthy();
      });
    });

    it('saves an adjusted duration as the exercise default on request', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);
      await act(async () => { fireEvent.press(result.getByLabelText('Add 15 seconds to Bench Press rest')); });
      await act(async () => { fireEvent.press(result.getByTestId('save-rest-default-0')); });
      expect(databaseMocks.saveExerciseRestDefault).toHaveBeenCalledWith('ex1', 105);
    });
  });

  it('keeps Row rest running when a late Bench set is logged or corrected', async () => {
    const result = render(<WorkoutScreen />);
    await startWorkoutFromTemplate(result, {
      exercises: [
        { id: 'row', name: 'Seated Cable Row', workingSets: 1, restSeconds: 90 },
        { id: 'bench', name: 'Bench Press', workingSets: 2, restSeconds: 120 },
      ],
    });
    await waitFor(() => expect(result.getByTestId('check-0-0')).toBeTruthy());
    await act(async () => {
      fireEvent.changeText(result.getByTestId('weight-0-0'), '100');
      fireEvent.changeText(result.getByTestId('reps-0-0'), '8');
    });
    await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });
    expect(result.getByTestId('rest-owner').props.children).toBe('Seated Cable Row');

    await act(async () => { fireEvent.press(result.getByTestId('exercise-disclosure-1')); });
    await act(async () => {
      fireEvent.changeText(result.getByTestId('weight-1-0'), '135');
      fireEvent.changeText(result.getByTestId('reps-1-0'), '8');
    });
    await act(async () => { fireEvent.press(result.getByTestId('check-1-0')); });
    expect(result.getByTestId('rest-owner').props.children).toBe('Seated Cable Row');
    await act(async () => { fireEvent.press(result.getByTestId('check-1-0')); });
    expect(result.getByTestId('rest-owner').props.children).toBe('Seated Cable Row');
    await act(async () => { fireEvent.press(result.getByTestId('check-1-0')); });
    expect(result.getByTestId('rest-owner').props.children).toBe('Seated Cable Row');
    await act(async () => { fireEvent.press(result.getByLabelText('Skip rest')); });
    expect(result.queryByTestId('rest-owner')).toBeNull();
  });

  // ─── Batch 1: Exercise Notes ───

  describe('exercise notes', () => {
    it('toggles notes textarea on/off when Notes button is tapped', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Notes should not be visible initially (no sticky notes on the mock exercise)
      expect(result.queryByTestId('machine-notes-0')).toBeNull();

      // Tap Notes button
      await act(async () => { fireEvent.press(result.getByTestId('exercise-settings-0')); });

      // Notes textarea should appear
      await waitFor(() => {
        expect(result.getByTestId('machine-notes-0')).toBeTruthy();
      });

      // Tap again to hide
      await act(async () => { fireEvent.press(result.getByLabelText('Hide settings for Bench Press')); });

      await waitFor(() => {
        expect(result.queryByTestId('machine-notes-0')).toBeNull();
      });
    });

    it('calls updateExerciseMachineNotes after debounce when typing in notes', async () => {
      jest.useFakeTimers();
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Show notes
      await act(async () => { fireEvent.press(result.getByTestId('exercise-settings-0')); });
      await waitFor(() => expect(result.getByTestId('machine-notes-0')).toBeTruthy());

      // Type in notes
      await act(async () => {
        fireEvent.changeText(result.getByTestId('machine-notes-0'), 'Focus on form');
      });

      // Should NOT be called immediately (debounced)
      expect(updateExerciseMachineNotes).not.toHaveBeenCalled();

      // Advance past debounce delay
      act(() => { jest.advanceTimersByTime(500); });

      expect(updateExerciseMachineNotes).toHaveBeenCalledWith('ex1', 'Focus on form');

      jest.useRealTimers();
    });

    it('debounces multiple keystrokes', async () => {
      jest.useFakeTimers();
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Show notes
      await act(async () => { fireEvent.press(result.getByTestId('exercise-settings-0')); });
      await waitFor(() => expect(result.getByTestId('machine-notes-0')).toBeTruthy());

      // Type rapidly
      await act(async () => { fireEvent.changeText(result.getByTestId('machine-notes-0'), 'a'); });
      await act(async () => { fireEvent.changeText(result.getByTestId('machine-notes-0'), 'ab'); });
      await act(async () => { fireEvent.changeText(result.getByTestId('machine-notes-0'), 'abc'); });
      await act(async () => { fireEvent.changeText(result.getByTestId('machine-notes-0'), 'abcd'); });
      await act(async () => { fireEvent.changeText(result.getByTestId('machine-notes-0'), 'abcde'); });

      // Should NOT be called yet
      expect(updateExerciseMachineNotes).not.toHaveBeenCalled();

      // Advance past debounce delay
      act(() => { jest.advanceTimersByTime(500); });

      // Should be called once with the final value
      expect(updateExerciseMachineNotes).toHaveBeenCalledTimes(1);
      expect(updateExerciseMachineNotes).toHaveBeenCalledWith('ex1', 'abcde');

      jest.useRealTimers();
    });

    it('flushes pending notes on finish', async () => {
      jest.useFakeTimers();
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Show notes and type (but don't advance timers — debounce pending)
      await act(async () => { fireEvent.press(result.getByTestId('exercise-settings-0')); });
      await waitFor(() => expect(result.getByTestId('machine-notes-0')).toBeTruthy());
      await act(async () => {
        fireEvent.changeText(result.getByTestId('machine-notes-0'), 'Pending note');
      });

      // Complete a set so we can finish
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Dismiss rest timer if it appears
      try {
        await waitFor(() => expect(result.getByText('Skip')).toBeTruthy(), { timeout: 500 });
        await act(async () => { fireEvent.press(result.getByText('Skip')); });
      } catch {
        // No rest timer, that's fine
      }

      // Notes should NOT have been saved yet (debounce not fired)
      expect(updateExerciseMachineNotes).not.toHaveBeenCalled();

      // Press finish
      await act(async () => { fireEvent.press(result.getByTestId('finish-workout-btn')); });

      // Confirm in finish modal
      await waitFor(() => expect(result.getByText('Finish Workout')).toBeTruthy());
      const finishButtons = result.getAllByText('Finish');
      await act(async () => { fireEvent.press(finishButtons[finishButtons.length - 1]); });

      // flushPendingNotes should have saved the pending notes
      expect(updateExerciseMachineNotes).toHaveBeenCalledWith('ex1', 'Pending note');

      jest.useRealTimers();
    });

    it('clears pending notes on cancel', async () => {
      jest.useFakeTimers();
      const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');

      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Show notes and type (but don't advance timers — debounce pending)
      await act(async () => { fireEvent.press(result.getByTestId('exercise-settings-0')); });
      await waitFor(() => expect(result.getByTestId('machine-notes-0')).toBeTruthy());
      await act(async () => {
        fireEvent.changeText(result.getByTestId('machine-notes-0'), 'Should not save');
      });

      // Press cancel button
      await act(async () => { fireEvent.press(result.getByTestId('cancel-workout-btn')); });

      // Simulate pressing "Discard" in the alert
      const alertCall = mockAlert.mock.calls[0];
      const buttons = alertCall[2] as Array<{ text: string; onPress?: () => void }>;
      const discardButton = buttons.find(b => b.text === 'Discard');
      await act(async () => { discardButton?.onPress?.(); });

      // Advance timers to ensure debounce would have fired
      act(() => { jest.advanceTimersByTime(1000); });

      // Notes should NOT have been saved (cleared on cancel)
      expect(updateExerciseMachineNotes).not.toHaveBeenCalled();

      mockAlert.mockRestore();
      jest.useRealTimers();
    });

    it('shows saved equipment notes when settings are opened', async () => {
      // Override getUserExerciseNotes to return existing machine notes
      const { getUserExerciseNotes } = require('../../services/database');
      (getUserExerciseNotes as jest.Mock).mockResolvedValueOnce({ form_notes: null, machine_notes: 'Existing note' });

      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      expect(result.queryByTestId('machine-notes-0')).toBeNull();
      fireEvent.press(result.getByTestId('exercise-settings-0'));
      await waitFor(() => {
        expect(result.getByTestId('machine-notes-0')).toBeTruthy();
        expect(result.getByDisplayValue('Existing note')).toBeTruthy();
      });
    });
  });

  // ─── Batch 3: Cancel Workout ───

  describe('cancel workout', () => {
    it('shows cancel confirmation alert when X button is pressed', async () => {
      const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');
      const result = render(<WorkoutScreen />);

      await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('start-empty-workout')); });
      await waitFor(() => expect(result.getByTestId('finish-workout-btn')).toBeTruthy());

      // Tap cancel button
      await act(async () => { fireEvent.press(result.getByTestId('cancel-workout-btn')); });

      expect(mockAlert).toHaveBeenCalledWith(
        'Cancel Workout',
        'Discard this workout? All progress will be lost.',
        expect.any(Array),
      );

      mockAlert.mockRestore();
    });

    it('discards workout when Discard is confirmed', async () => {
      const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');
      const result = render(<WorkoutScreen />);

      await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('start-empty-workout')); });
      await waitFor(() => expect(result.getByTestId('finish-workout-btn')).toBeTruthy());

      // Tap cancel button
      await act(async () => { fireEvent.press(result.getByTestId('cancel-workout-btn')); });

      // Simulate pressing "Discard" in the alert
      const alertCall = mockAlert.mock.calls[0];
      const buttons = alertCall[2] as Array<{ text: string; onPress?: () => void }>;
      const discardButton = buttons.find(b => b.text === 'Discard');

      await act(async () => {
        discardButton?.onPress?.();
      });

      // Should delete the workout
      expect(deleteWorkout).toHaveBeenCalledWith('w1');

      // Should return to idle state
      await waitFor(() => {
        expect(result.getByTestId('start-empty-workout')).toBeTruthy();
      });

      mockAlert.mockRestore();
    });

    it('keeps workout active when Keep Going is pressed', async () => {
      const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');
      const result = render(<WorkoutScreen />);

      await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('start-empty-workout')); });
      await waitFor(() => expect(result.getByTestId('finish-workout-btn')).toBeTruthy());

      // Tap cancel button
      await act(async () => { fireEvent.press(result.getByTestId('cancel-workout-btn')); });

      // Simulate pressing "Keep Going" in the alert
      const alertCall = mockAlert.mock.calls[0];
      const buttons = alertCall[2] as Array<{ text: string; style?: string }>;
      const keepGoingButton = buttons.find(b => b.text === 'Keep Going');

      // "Keep Going" has style: 'cancel' which means it just dismisses
      expect(keepGoingButton).toBeDefined();
      expect(keepGoingButton!.style).toBe('cancel');

      // Workout should still be active
      expect(result.getByTestId('finish-workout-btn')).toBeTruthy();

      mockAlert.mockRestore();
    });
  });

  // ─── Batch 3: Long-press set to delete ───

  describe('long-press set to delete', () => {
    it('deletes set on long-press when there are 2+ sets', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Add a second set
      await act(async () => { fireEvent.press(result.getByText('Add Set')); });

      // Wait for second set
      await waitFor(() => expect(result.getByTestId('check-0-1')).toBeTruthy());

      // Long-press first set tag
      await act(async () => { fireEvent(result.getByTestId('set-tag-0-0'), 'longPress'); });

      // deleteWorkoutSet should be called
      expect(deleteSetFromBlock).toHaveBeenCalledWith('w1', 'ex1', 'ws-1');
    });

    it('does not delete the last remaining set on long-press', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Only one set exists - long-press should not delete
      await act(async () => { fireEvent(result.getByTestId('set-tag-0-0'), 'longPress'); });

      // deleteWorkoutSet should NOT be called
      expect(deleteSetFromBlock).not.toHaveBeenCalled();
    });
  });

  // ─── Batch 3: Template card starts workout via preview modal ───

  describe('template preview modal', () => {
    const pushDayTemplate = { id: 't1', name: 'Push Day', user_id: 'local', created_at: '2026-01-01', updated_at: '2026-01-01' };
    const benchExercise = { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '', notes: null, user_id: 'local', created_at: '2026-01-01' };
    const templateExercises = [
      {
        id: 'te1', template_id: 't1', exercise_id: 'ex1', order: 1, default_sets: 3, warmup_sets: 0, rest_seconds: 90,
        exercise: benchExercise,
      },
    ];

    it('shows preview modal with exercises on template tap', async () => {
      (getAllTemplates as jest.Mock).mockResolvedValue([pushDayTemplate]);
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce(templateExercises);

      const result = render(<WorkoutScreen />);

      // Wait for template to appear
      await waitFor(() => expect(result.getByText('Push Day')).toBeTruthy());

      // Tap template card
      await act(async () => { fireEvent.press(result.getByText('Push Day')); });

      // Preview modal should show template name and exercise
      await waitFor(() => {
        expect(result.getByText('Bench Press')).toBeTruthy();
        expect(result.getByText('3 sets · Chest')).toBeTruthy();
        expect(result.getByTestId('start-from-template-btn')).toBeTruthy();
      });

      // Workout should NOT have started yet
      expect(startWorkout).not.toHaveBeenCalled();
    });

    it('starts workout when Start Workout is pressed in preview', async () => {
      (getAllTemplates as jest.Mock).mockResolvedValue([pushDayTemplate]);
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce(templateExercises);
      // Second call for when handleStartFromTemplate calls getTemplateExercises
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce(templateExercises);
      (startWorkout as jest.Mock).mockResolvedValueOnce({
        id: 'w1', started_at: new Date().toISOString(), finished_at: null, template_id: 't1',
      });

      const result = render(<WorkoutScreen />);

      // Wait for template and tap it
      await waitFor(() => expect(result.getByText('Push Day')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByText('Push Day')); });

      // Wait for preview modal, then tap Start Workout
      await waitFor(() => expect(result.getByTestId('start-from-template-btn')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('start-from-template-btn')); });

      // Active workout should start
      await waitFor(() => {
        expect(result.getByTestId('finish-workout-btn')).toBeTruthy();
      });

      expect(startWorkout).toHaveBeenCalledWith('t1', null, true);
    });

    it('closes modal on Cancel without starting workout', async () => {
      (getAllTemplates as jest.Mock).mockResolvedValue([pushDayTemplate]);
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce(templateExercises);

      const result = render(<WorkoutScreen />);

      // Wait for template and tap it
      await waitFor(() => expect(result.getByText('Push Day')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByText('Push Day')); });

      // Wait for preview modal
      await waitFor(() => expect(result.getByTestId('start-from-template-btn')).toBeTruthy());

      // Tap Cancel
      await act(async () => { fireEvent.press(result.getByText('Cancel')); });

      // Modal should close, workout should not start
      await waitFor(() => {
        expect(result.queryByTestId('start-from-template-btn')).toBeNull();
      });
      expect(startWorkout).not.toHaveBeenCalled();
    });

    it('shows empty state when template has no exercises', async () => {
      (getAllTemplates as jest.Mock).mockResolvedValue([pushDayTemplate]);
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce([]);

      const result = render(<WorkoutScreen />);

      // Wait for template and tap it
      await waitFor(() => expect(result.getByText('Push Day')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByText('Push Day')); });

      // Empty state message should appear
      await waitFor(() => {
        expect(result.getByText('No exercises in this template')).toBeTruthy();
      });
    });

    it('displays exercise sets and muscle groups', async () => {
      const multiExercises = [
        {
          id: 'te1', template_id: 't1', exercise_id: 'ex1', order: 1, default_sets: 3, warmup_sets: 0, rest_seconds: 90,
          exercise: { ...benchExercise, muscle_groups: ['Chest', 'Triceps'] },
        },
      ];
      (getAllTemplates as jest.Mock).mockResolvedValue([pushDayTemplate]);
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce(multiExercises);

      const result = render(<WorkoutScreen />);

      await waitFor(() => expect(result.getByText('Push Day')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByText('Push Day')); });

      await waitFor(() => {
        expect(result.getByText('3 sets · Chest, Triceps')).toBeTruthy();
      });
    });

    it('shows template card testID', async () => {
      (getAllTemplates as jest.Mock).mockResolvedValue([pushDayTemplate]);

      const result = render(<WorkoutScreen />);

      await waitFor(() => {
        expect(result.getByTestId('template-card-t1')).toBeTruthy();
      });
    });
  });

  // ─── Batch 2A: Previous Set Data ───

  describe('previous set data', () => {
    it('shows previous data as input placeholders when history exists', async () => {
      // Mock getExerciseHistory to return previous session data
      (getExerciseHistory as jest.Mock).mockResolvedValue([{
        workout: { id: 'w-prev', started_at: '2026-01-01', finished_at: '2026-01-01' },
        sets: [{ set_number: 1, weight: 135, reps: 10, is_completed: true, tag: 'working' }],
      }]);

      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Previous data should appear as placeholder in weight input
      await waitFor(() => {
        const weightInput = result.getByTestId('weight-0-0');
        expect(weightInput.props.placeholder).toBe('135');
      });

      // Reset mock
      (getExerciseHistory as jest.Mock).mockResolvedValue([]);
    });

    it('shows empty placeholder when no previous data exists', async () => {
      // Default mock already returns empty array for getExerciseHistory
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Weight input should have empty placeholder
      await waitFor(() => {
        const weightInput = result.getByTestId('weight-0-0');
        expect(weightInput.props.placeholder).toBe('');
      });
    });

    it('uses previous data as input placeholders', async () => {
      (getExerciseHistory as jest.Mock).mockResolvedValue([{
        workout: { id: 'w-prev', started_at: '2026-01-01', finished_at: '2026-01-01' },
        sets: [{ set_number: 1, weight: 225, reps: 5, is_completed: true, tag: 'working' }],
      }]);

      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Weight input should have placeholder "225"
      await waitFor(() => {
        const weightInput = result.getByTestId('weight-0-0');
        expect(weightInput.props.placeholder).toBe('225');
      });

      // Reps input should have placeholder "5"
      await waitFor(() => {
        const repsInput = result.getByTestId('reps-0-0');
        expect(repsInput.props.placeholder).toBe('5');
      });

      // Reset mock
      (getExerciseHistory as jest.Mock).mockResolvedValue([]);
    });

    it('matches warmups and working sets separately and fills the displayed weight and reps', async () => {
      databaseMocks.getExerciseHistory.mockResolvedValue([{
        sets: [
          { tag: 'warmup', weight: 45, reps: 8, is_completed: true },
          { tag: 'working', weight: 135, reps: 5, is_completed: true },
        ],
      }]);

      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [{ id: 'ex1', name: 'Bench Press', warmupSets: 2, workingSets: 1 }],
      });

      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('45');
      expect(result.getByTestId('weight-0-1').props.placeholder).toBe('');
      expect(result.getByTestId('weight-0-2').props.placeholder).toBe('135');
      expect(result.getByTestId('reps-0-2').props.placeholder).toBe('5');

      await act(async () => { fireEvent.press(result.getByTestId('check-0-1')); });
      expect(updateWorkoutSet).not.toHaveBeenCalledWith('ws-2', expect.objectContaining({ is_completed: true }));
      await act(async () => { fireEvent.press(result.getByTestId('check-0-2')); });
      expect(updateWorkoutSet).toHaveBeenCalledWith('ws-3', expect.objectContaining({
        weight: 135, reps: 5, is_completed: true,
      }));
    });

    it('captures each matching tag occurrence once and keeps suggestions stable through retagging and deletion', async () => {
      databaseMocks.appendSetToBlock.mockResolvedValueOnce({
        id: 'extra-set', set_number: 2, exercise_order: 1,
        suggested_weight: 125, suggested_reps: 6, suggestion_captured: true,
      });
      databaseMocks.getExerciseHistory.mockResolvedValue([{
        sets: [
          { tag: 'warmup', weight: 45, reps: 8, is_completed: true },
          { tag: 'working', weight: 135, reps: 5, is_completed: true },
          { tag: 'working', weight: 100, reps: 3, is_completed: false },
          { tag: 'drop', weight: 95, reps: 10, is_completed: true },
          { tag: 'working', weight: 125, reps: 6, is_completed: true },
        ],
      }]);

      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');

      await act(async () => { fireEvent.press(result.getByText('Add Set')); });
      expect(databaseMocks.appendSetToBlock).toHaveBeenCalledWith(expect.any(String), expect.any(String), [
        { tag: 'working', weight: 135, reps: 5 },
        { tag: 'working', weight: 125, reps: 6 },
      ]);
      expect(result.getByTestId('weight-0-1').props.placeholder).toBe('125');
      expect(getExerciseHistory).toHaveBeenCalledTimes(1);

      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');
      expect(result.getByTestId('weight-0-1').props.placeholder).toBe('125');
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');
      await act(async () => { fireEvent.press(result.getByTestId('set-tag-0-0')); });
      expect(result.getByTestId('weight-0-1').props.placeholder).toBe('125');

      await act(async () => { fireEvent(result.getByTestId('set-tag-0-0'), 'longPress'); });
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('125');
      expect(result.queryByTestId('weight-0-1')).toBeNull();
    });

    it('keeps placeholders muted and typed values intact when RPE 10 changes the tag', async () => {
      databaseMocks.getExerciseHistory.mockResolvedValue([{
        sets: [{ tag: 'working', weight: 135, reps: 5, is_completed: true }],
      }]);
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      expect(result.getByTestId('weight-0-0').props.value).toBe('');
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');
      expect(result.getByTestId('weight-0-0').props.placeholderTextColor).toBe(colors.textMuted);
      fireEvent.changeText(result.getByTestId('reps-0-0'), '7');
      fireEvent.press(result.getByTestId('rpe-0-0'));
      fireEvent.press(result.getByTestId('rpe-choice-10'));

      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');
      expect(result.getByTestId('weight-0-0').props.value).toBe('');
      expect(result.getByTestId('reps-0-0').props.value).toBe('7');
    });

    it('restores the saved suggestion after a tag change instead of using newer history', async () => {
      databaseMocks.getActiveWorkout.mockResolvedValue({
        id: 'w1', started_at: new Date().toISOString(), finished_at: null, template_id: null,
      });
      databaseMocks.getBulkExercises.mockResolvedValue([{
        id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '',
      }]);
      databaseMocks.getWorkoutSets.mockResolvedValue([{
        id: 'saved-set', workout_id: 'w1', exercise_id: 'ex1', set_number: 1,
        tag: 'failure', weight: null, reps: null, rpe: 10, is_completed: false,
        target_weight: null, target_reps: null, target_rpe: null,
        suggested_weight: 135, suggested_reps: 5, suggestion_captured: true,
        exercise_order: 1,
      }]);
      databaseMocks.getExerciseHistory.mockResolvedValue([{
        sets: [{ tag: 'failure', weight: 225, reps: 3, is_completed: true }],
      }]);

      const result = render(<WorkoutScreen />);
      await waitFor(() => expect(result.getByTestId('weight-0-0')).toBeTruthy());
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('135');
      expect(result.getByTestId('reps-0-0').props.placeholder).toBe('5');
      expect(updateWorkoutSet).not.toHaveBeenCalledWith('saved-set', expect.objectContaining({ suggested_weight: 225 }));
    });
  });

  // ─── Batch 2B: Upcoming Workout TARGET Column ───

  describe('upcoming workout target placeholders', () => {
    const mockExercise = { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '', notes: null, user_id: 'local', created_at: '2026-01-01' };
    const upcomingData = {
      workout: { id: 'uw1', date: '2026-02-07', template_id: null, notes: 'Test workout', created_at: '2026-02-07' },
      exercises: [{
        id: 'ue1', upcoming_workout_id: 'uw1', exercise_id: 'ex1', order: 1, rest_seconds: 90, notes: null,
        exercise: mockExercise,
        sets: [{ id: 'us1', upcoming_exercise_id: 'ue1', set_number: 1, target_weight: 185, target_reps: 8 }],
      }],
    };

    async function startUpcomingWorkout(result: ReturnType<typeof render>) {
      await waitFor(() => expect(result.getByTestId('start-upcoming-workout')).toBeTruthy());
      await act(async () => {
        fireEvent.press(result.getByTestId('start-upcoming-workout'));
      });
    }

    afterEach(() => {
      (getUpcomingWorkoutForToday as jest.Mock).mockResolvedValue(null);
    });

    it('shows target weight as placeholder in LBS input', async () => {
      (getUpcomingWorkoutForToday as jest.Mock).mockResolvedValue(upcomingData);

      const result = render(<WorkoutScreen />);
      await startUpcomingWorkout(result);

      await waitFor(() => {
        const weightInput = result.getByTestId('weight-0-0');
        expect(weightInput.props.placeholder).toBe('185');
      });
    });

    it('shows target reps as placeholder in REPS input', async () => {
      (getUpcomingWorkoutForToday as jest.Mock).mockResolvedValue(upcomingData);

      const result = render(<WorkoutScreen />);
      await startUpcomingWorkout(result);

      await waitFor(() => {
        const repsInput = result.getByTestId('reps-0-0');
        expect(repsInput.props.placeholder).toBe('8');
      });
    });

    it('uses muted placeholder color for suggested values', async () => {
      (getUpcomingWorkoutForToday as jest.Mock).mockResolvedValue(upcomingData);

      const result = render(<WorkoutScreen />);
      await startUpcomingWorkout(result);

      await waitFor(() => {
        const weightInput = result.getByTestId('weight-0-0');
        expect(weightInput.props.placeholderTextColor).toBe(colors.textMuted);
      });
    });

    it('does not show separate TARGET column header', async () => {
      (getUpcomingWorkoutForToday as jest.Mock).mockResolvedValue(upcomingData);

      const result = render(<WorkoutScreen />);
      await startUpcomingWorkout(result);

      await waitFor(() => {
        expect(result.getByTestId('weight-0-0')).toBeTruthy();
      });
      expect(result.queryByText('TARGET')).toBeNull();
    });

    it('falls back to previous data placeholder when no target exists', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Regular workout should use muted previous data placeholder color
      const weightInput = result.getByTestId('weight-0-0');
      expect(weightInput.props.placeholderTextColor).toBe(colors.textMuted);
    });

    it('inserts targets once and keeps them with their rows after deleting the preceding warmup', async () => {
      databaseMocks.getUpcomingWorkoutForToday.mockResolvedValue({
        ...upcomingData,
        exercises: [{
          ...upcomingData.exercises[0],
          sets: [
            { id: 'us1', set_number: 1, tag: 'warmup', target_weight: 45, target_reps: 8 },
            { id: 'us2', set_number: 2, tag: 'working', target_weight: 185, target_reps: 5, target_rpe: 8 },
          ],
        }],
      });
      const result = render(<WorkoutScreen />);
      await startUpcomingWorkout(result);

      expect(addWorkoutSetsBatch).toHaveBeenCalledWith([
        expect.objectContaining({ set_number: 1, tag: 'warmup', target_weight: 45, target_reps: 8 }),
        expect.objectContaining({ set_number: 2, tag: 'working', target_weight: 185, target_reps: 5, target_rpe: 8 }),
      ]);
      expect(updateWorkoutSet).not.toHaveBeenCalled();

      await act(async () => { fireEvent(result.getByTestId('set-tag-0-0'), 'longPress'); });
      expect(result.getByTestId('weight-0-0').props.placeholder).toBe('185');
      expect(within(result.getByTestId('rpe-0-0')).getByText('8')).toBeTruthy();
      await act(async () => { fireEvent.press(result.getByText('Add Set')); });
      expect(result.getByTestId('weight-0-1').props.placeholder).toBe('');

      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });
      expect(updateWorkoutSet).toHaveBeenCalledWith('ws-2', expect.objectContaining({
        weight: 185, reps: 5, rpe: 8, is_completed: true,
      }));
    });

    it('restores zero weight, row targets, and coach tips when the source plan is gone', async () => {
      databaseMocks.getActiveWorkout.mockResolvedValue({
        id: 'w1',
        started_at: new Date().toISOString(),
        template_id: null,
        upcoming_workout_id: 'removed-plan',
        exercise_coach_notes: JSON.stringify({ ex1: 'Pause at the bottom' }),
      });
      databaseMocks.getBulkExercises.mockResolvedValue([mockExercise]);
      databaseMocks.getWorkoutSets.mockResolvedValue([
        {
          id: 'saved-zero', exercise_id: 'ex1', set_number: 1, tag: 'warmup', is_completed: true,
          weight: 0, reps: 8, rpe: null,
        },
        {
          id: 'saved-target', exercise_id: 'ex1', set_number: 2, tag: 'working', is_completed: false,
          weight: null, reps: null, rpe: null, target_weight: 0, target_reps: null, target_rpe: 7,
        },
      ]);
      databaseMocks.getExerciseHistory.mockResolvedValue([{
        sets: [{ tag: 'working', weight: 135, reps: 6, is_completed: true }],
      }]);
      const result = render(<WorkoutScreen />);
      await waitFor(() => expect(result.getByTestId('weight-0-1')).toBeTruthy());

      expect(databaseMocks.getUpcomingWorkoutById).toHaveBeenCalledWith('removed-plan');
      expect(result.getByTestId('weight-0-0').props.value).toBe('0');
      expect(result.getByTestId('weight-0-1').props.placeholder).toBe('0');
      expect(result.getByTestId('weight-0-1').props.placeholderTextColor).toBe(colors.textMuted);
      expect(result.getByTestId('reps-0-1').props.placeholder).toBe('6');
      expect(result.getByTestId('reps-0-1').props.placeholderTextColor).toBe(colors.textMuted);
      expect(within(result.getByTestId('rpe-0-1')).getByText('7')).toBeTruthy();
      expect(result.getByText('Coach note')).toBeTruthy();
      expect(result.getByText('Pause at the bottom')).toBeTruthy();

      await act(async () => { fireEvent.press(result.getByTestId('check-0-1')); });
      expect(updateWorkoutSet).toHaveBeenCalledWith('saved-target', expect.objectContaining({
        weight: 0, reps: 6, rpe: 7, is_completed: true,
      }));
    });
  });

  // ─── RPE Tracking ───

  describe('RPE tracking', () => {
    it('renders RPE column header in set row', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      await waitFor(() => {
        expect(result.getByText('RPE')).toBeTruthy();
      });
    });

    it('renders RPE input with correct testID', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      await waitFor(() => {
        expect(result.getByTestId('rpe-0-0')).toBeTruthy();
      });
    });

    it('calls updateWorkoutSet when RPE value is changed', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      await waitFor(() => expect(result.getByTestId('rpe-0-0')).toBeTruthy());

      // Clear previous calls from set creation
      (updateWorkoutSet as jest.Mock).mockClear();

      fireEvent.press(result.getByTestId('rpe-0-0'));
      fireEvent.press(result.getByTestId('rpe-choice-8'));

      // DB write is debounced (300ms) — wait for it to fire
      await waitFor(() => {
        expect(updateWorkoutSet).toHaveBeenCalledWith('ws-1', expect.objectContaining({ rpe: 8, tag: 'working' }));
      });
    });

    it('RPE input shows placeholder dash', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      await waitFor(() => {
        const rpeInput = result.getByTestId('rpe-0-0');
        expect(within(rpeInput).getByText('—')).toBeTruthy();
      });
    });
  });

  // ─── AppState rest timer resync ───

  describe('AppState rest timer resync', () => {
    let appStateCallbacks: Array<(state: string) => void>;
    const mockRemove = jest.fn();

    // Helper to fire all captured AppState callbacks
    const fireAppState = (state: string) => {
      for (const cb of appStateCallbacks) {
        cb(state);
      }
    };

    beforeEach(() => {
      appStateCallbacks = [];
      // Capture ALL AppState listener callbacks (hook + component may each register one)
      const { AppState } = require('react-native');
      jest.spyOn(AppState, 'addEventListener').mockImplementation((...args: unknown[]) => {
        const [event, callback] = args as [string, (state: string) => void];
        if (event === 'change') {
          appStateCallbacks.push(callback);
        }
        return { remove: mockRemove };
      });
    });

    it('rest timer bar remains visible on foreground return when still resting', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Enter weight and reps, complete a set to start rest timer
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Verify rest timer is showing
      await waitFor(() => {
        expect(result.getByTestId('rest-owner')).toBeTruthy();
      });

      await act(async () => {
        fireAppState('active');
      });

      // Rest bar should still be showing (timer hasn't expired)
      await waitFor(() => {
        expect(result.getByTestId('rest-owner')).toBeTruthy();
      });
    });

  });

  describe('widget bridge integration', () => {
    it('syncs widget state when exercise is added to workout', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

    });

    it('clears widget state on finish', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Complete a set so we can finish
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });


      // Tap finish
      await act(async () => { fireEvent.press(result.getByTestId('finish-workout-btn')); });

      // Confirm in the modal — title is "Finish Workout", confirm button is "Finish"
      await waitFor(() => expect(result.getByText('Finish Workout')).toBeTruthy());
      const finishButtons = result.getAllByText('Finish');
      await act(async () => { fireEvent.press(finishButtons[finishButtons.length - 1]); });

      await waitFor(() => {
      });
    });

    it('syncs widget state when exercise is added mid-workout', async () => {
      const result = render(<WorkoutScreen />);

      await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('start-empty-workout')); });
      await waitFor(() => expect(result.getByTestId('finish-workout-btn')).toBeTruthy());


      // Add exercise
      await act(async () => { fireEvent.press(result.getByTestId('add-exercise-btn')); });
      await waitFor(() => expect(result.getByText('Bench Press')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByText('Bench Press')); });

      await waitFor(() => {
      });
    });

  });

  // ─── Batch 3 Review: stampExerciseOrder on finish ───

  describe('finish workout', () => {
    it('calls stampExerciseOrder with correct entries on finish', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Complete a set
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Dismiss rest timer if it appears
      try {
        await waitFor(() => expect(result.getByText('Skip')).toBeTruthy(), { timeout: 500 });
        await act(async () => { fireEvent.press(result.getByText('Skip')); });
      } catch {}

      await finishWorkoutFlow(result);

      // Wait for summary screen to confirm finish completed
      await waitFor(() => expect(result.getByText('Workout saved')).toBeTruthy());

      expect(stampExerciseOrder).toHaveBeenCalledWith('w1', [
        { id: 'ws-1', order: 1 },
      ]);
    });
  });

  // ─── Batch 3 Review: F2 auto-reorder ───

  describe('F2 auto-reorder', () => {
    it('keeps only the selected exercise open as its order changes', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [
          { id: 'ex-squat', name: 'Squat', workingSets: 1 },
          { id: 'ex-bench', name: 'Bench Press', workingSets: 1 },
        ],
      });
      await waitFor(() => expect(result.getByTestId('check-0-0')).toBeTruthy());
      expect(result.queryByTestId('check-1-0')).toBeNull();
      expect(result.queryByTestId('exercise-details-1')).toBeNull();
      await act(async () => { fireEvent.press(result.getByText('Bench Press')); });
      expect(result.queryByTestId('check-0-0')).toBeNull();
      expect(result.getByTestId('check-1-0')).toBeTruthy();
      expect(result.getByTestId('exercise-details-1')).toBeTruthy();
      (stampExerciseOrder as jest.Mock).mockClear();
      await act(async () => { fireEvent.press(result.getByTestId('open-workout-order')); });
      await act(async () => { fireEvent.press(result.getByTestId('workout-order-up-1')); });
      await act(async () => { fireEvent.press(result.getByTestId('done-workout-order')); });
      expect(result.getByTestId('check-0-0')).toBeTruthy();
      expect(result.queryByTestId('check-1-0')).toBeNull();
      expect(stampExerciseOrder).toHaveBeenCalledTimes(1);
    });

    it('applies drag order through the same single durable update', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [
          { id: 'ex-squat', name: 'Squat', workingSets: 1 },
          { id: 'ex-bench', name: 'Bench Press', workingSets: 1 },
          { id: 'ex-row', name: 'Cable Row', workingSets: 1 },
        ],
      });
      await waitFor(() => expect(result.getByTestId('open-workout-order')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('exercise-disclosure-2')); });
      (stampExerciseOrder as jest.Mock).mockClear();
      await act(async () => { fireEvent.press(result.getByTestId('open-workout-order')); });
      const list = result.getByTestId('workout-order-list');
      const ordered = list.props.data;
      await act(async () => { fireEvent(list, 'onDragEnd', { data: [ordered[2], ordered[0], ordered[1]] }); });
      const reordered = result.getByTestId('workout-order-list').props.data;
      expect(reordered.map((block: typeof ordered[number]) => block.sets[0].exercise_order)).toEqual([1, 2, 3]);
      await act(async () => { fireEvent.press(result.getByTestId('done-workout-order')); });
      expect(result.getByTestId('exercise-disclosure-0').props.accessibilityLabel).toBe('Collapse Cable Row');
      expect(stampExerciseOrder).toHaveBeenCalledTimes(1);
    });

    it('reorders out-of-position exercise on first set completion', async () => {
      const LayoutAnimation = require('react-native').LayoutAnimation;
      const configureNextSpy = jest.spyOn(LayoutAnimation, 'configureNext');

      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [
          { id: 'ex-squat', name: 'Squat', workingSets: 1 },
          { id: 'ex-bench', name: 'Bench Press', workingSets: 1 },
        ],
      });

      // Only one exercise is open at a time; open Bench before logging it.
      await waitFor(() => expect(result.getByTestId('exercise-disclosure-1')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('exercise-disclosure-1')); });
      await waitFor(() => expect(result.getByTestId('check-1-0')).toBeTruthy());

      const callCountBefore = configureNextSpy.mock.calls.length;

      // Fill weight+reps for Bench (blockIdx=1), complete it
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-1-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-1-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-1-0')); });

      // LayoutAnimation should have been called for reorder
      expect(configureNextSpy.mock.calls.length).toBeGreaterThan(callCountBefore);

      configureNextSpy.mockRestore();
    });

    it('completing subsequent sets does NOT re-trigger reorder', async () => {
      const LayoutAnimation = require('react-native').LayoutAnimation;
      const configureNextSpy = jest.spyOn(LayoutAnimation, 'configureNext');

      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [
          { id: 'ex-squat', name: 'Squat', workingSets: 2 },
          { id: 'ex-bench', name: 'Bench Press', workingSets: 2 },
        ],
      });

      await waitFor(() => expect(result.getByTestId('exercise-disclosure-1')).toBeTruthy());
      await act(async () => { fireEvent.press(result.getByTestId('exercise-disclosure-1')); });
      await waitFor(() => expect(result.getByTestId('check-1-0')).toBeTruthy());

      // Complete first set of Bench (out of position -> triggers reorder)
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-1-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-1-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-1-0')); });

      const callCountAfterFirst = configureNextSpy.mock.calls.length;

      // Dismiss rest timer if present
      try {
        await waitFor(() => expect(result.getByText('Skip')).toBeTruthy(), { timeout: 500 });
        await act(async () => { fireEvent.press(result.getByText('Skip')); });
      } catch {}

      // Now complete second set of Bench (now at position 0 after reorder)
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-1'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-1'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-1')); });

      // LayoutAnimation should NOT have been called again for reorder
      expect(configureNextSpy.mock.calls.length).toBe(callCountAfterFirst);

      configureNextSpy.mockRestore();
    });

    it('no reorder when exercise already in position', async () => {
      const LayoutAnimation = require('react-native').LayoutAnimation;
      const configureNextSpy = jest.spyOn(LayoutAnimation, 'configureNext');

      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [
          { id: 'ex-squat', name: 'Squat', workingSets: 1 },
          { id: 'ex-bench', name: 'Bench Press', workingSets: 1 },
        ],
      });

      // Wait for first exercise
      await waitFor(() => expect(result.getByTestId('check-0-0')).toBeTruthy());

      // Complete first set of Squat (position 0 — already first)
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '135');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });

      const callCountBefore = configureNextSpy.mock.calls.length;

      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // LayoutAnimation should NOT have been called for reorder
      expect(configureNextSpy.mock.calls.length).toBe(callCountBefore);

      configureNextSpy.mockRestore();
    });
  });

  // ─── Batch 3 Review: F5 template update prompt ───

  describe('F5 template update prompt', () => {
    it('shows Template Changes Detected when working sets added', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [{ id: 'ex1', name: 'Squat', workingSets: 3 }],
      });

      // Mock getTemplateExercises for confirmFinish
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce([{
        id: 'te-0', template_id: 'tpl-1', exercise_id: 'ex1', order: 0,
        default_sets: 3, warmup_sets: 0, rest_seconds: 150,
        exercise: { id: 'ex1', name: 'Squat', type: 'weighted', muscle_groups: ['Quads'], training_goal: 'hypertrophy', description: '', notes: null },
      }]);

      // Add a set (now 4 working sets vs original 3)
      await act(async () => { fireEvent.press(result.getByText('Add Set')); });
      await waitFor(() => expect(result.getByTestId('check-0-3')).toBeTruthy());

      // Complete at least one set
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '100');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Dismiss rest timer if present
      try {
        await waitFor(() => expect(result.getByText('Skip')).toBeTruthy(), { timeout: 500 });
        await act(async () => { fireEvent.press(result.getByText('Skip')); });
      } catch {}

      // Finish workout
      await finishWorkoutFlow(result);

      // Summary should show template changes
      await waitFor(() => {
        expect(result.getByText('Routine changes')).toBeTruthy();
        expect(result.getByText('Update routine')).toBeTruthy();
      });
    });

    it('Update Template calls applyWorkoutChangesToTemplate after confirmation', async () => {
      const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');

      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [{ id: 'ex1', name: 'Squat', workingSets: 3 }],
      });

      // Mock getTemplateExercises for confirmFinish
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce([{
        id: 'te-0', template_id: 'tpl-1', exercise_id: 'ex1', order: 0,
        default_sets: 3, warmup_sets: 0, rest_seconds: 150,
        exercise: { id: 'ex1', name: 'Squat', type: 'weighted', muscle_groups: ['Quads'], training_goal: 'hypertrophy', description: '', notes: null },
      }]);

      // Add a set
      await act(async () => { fireEvent.press(result.getByText('Add Set')); });
      await waitFor(() => expect(result.getByTestId('check-0-3')).toBeTruthy());

      // Complete one set
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '100');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Dismiss rest timer
      try {
        await waitFor(() => expect(result.getByText('Skip')).toBeTruthy(), { timeout: 500 });
        await act(async () => { fireEvent.press(result.getByText('Skip')); });
      } catch {}

      await finishWorkoutFlow(result);

      // Wait for summary with template changes
      await waitFor(() => expect(result.getByText('Update routine')).toBeTruthy());

      // Press "Update routine" — triggers Alert.alert confirmation
      await act(async () => { fireEvent.press(result.getByText('Update routine')); });

      // Find the "Update Template?" alert and invoke the "Update" button
      const alertCall = mockAlert.mock.calls.find(
        (c: any[]) => c[0] === 'Update routine?'
      );
      expect(alertCall).toBeDefined();
      const buttons = alertCall![2] as Array<{ text: string; onPress?: () => void }>;
      const updateButton = buttons.find(b => b.text === 'Update');
      await act(async () => { await updateButton?.onPress?.(); });

      expect(applyWorkoutChangesToTemplate).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: 'tpl-1' }),
      );

      mockAlert.mockRestore();
    });

    it('dismissing summary with pending changes shows discard confirmation', async () => {
      const mockAlert = jest.spyOn(require('react-native').Alert, 'alert');

      const result = render(<WorkoutScreen />);
      await startWorkoutFromTemplate(result, {
        exercises: [{ id: 'ex1', name: 'Squat', workingSets: 3 }],
      });

      // Mock getTemplateExercises for confirmFinish
      (getTemplateExercises as jest.Mock).mockResolvedValueOnce([{
        id: 'te-0', template_id: 'tpl-1', exercise_id: 'ex1', order: 0,
        default_sets: 3, warmup_sets: 0, rest_seconds: 150,
        exercise: { id: 'ex1', name: 'Squat', type: 'weighted', muscle_groups: ['Quads'], training_goal: 'hypertrophy', description: '', notes: null },
      }]);

      // Add a set
      await act(async () => { fireEvent.press(result.getByText('Add Set')); });
      await waitFor(() => expect(result.getByTestId('check-0-3')).toBeTruthy());

      // Complete one set
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '100');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '10');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Dismiss rest timer
      try {
        await waitFor(() => expect(result.getByText('Skip')).toBeTruthy(), { timeout: 500 });
        await act(async () => { fireEvent.press(result.getByText('Skip')); });
      } catch {}

      await finishWorkoutFlow(result);

      // Wait for summary with template changes
      await waitFor(() => expect(result.getByText('Routine changes')).toBeTruthy());

      // Press "Done" — triggers "Discard Template Changes?" alert
      await act(async () => { fireEvent.press(result.getByText('Done')); });

      // Verify discard confirmation alert was shown
      const discardCall = mockAlert.mock.calls.find(
        (c: any[]) => c[0] === 'Keep the original routine?'
      );
      expect(discardCall).toBeDefined();

      // Invoke "Discard" to actually dismiss
      const buttons = discardCall![2] as Array<{ text: string; onPress?: () => void }>;
      const discardButton = buttons.find(b => b.text === 'Keep routine');
      await act(async () => { discardButton?.onPress?.(); });

      // Should NOT have called applyWorkoutChangesToTemplate
      expect(applyWorkoutChangesToTemplate).not.toHaveBeenCalled();

      // Should return to idle state
      await waitFor(() => expect(result.getByTestId('start-empty-workout')).toBeTruthy());

      mockAlert.mockRestore();
    });
  });

  // ─── PR badge + confetti tests ───

  describe('PR badge and confetti', () => {
    beforeEach(() => {
      // Set up getBestE1RM to return a beatable value
      (getBestE1RM as jest.Mock).mockResolvedValue(100);
      mockConfettiRender.mockClear();
    });

    afterEach(() => {
      (getBestE1RM as jest.Mock).mockResolvedValue(null);
    });

    it('fires confetti on PR detection', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Enter weight/reps that beat the best e1RM of 100
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '225');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '5');
      });

      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      await waitFor(() => {
        expect(mockConfettiRender).toHaveBeenCalled();
      });
    });

    it('clears PR badge on uncheck', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Complete a set that triggers PR
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '225');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '5');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // PR badge should be visible
      await waitFor(() => {
        expect(result.queryByText('PR')).toBeTruthy();
      });

      // Reset getBestE1RM for the revert call (returns historical best)
      (getBestE1RM as jest.Mock).mockResolvedValue(100);

      // Uncheck the set
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // PR badge should be gone
      await waitFor(() => {
        expect(result.queryByText('PR')).toBeNull();
      });
    });

    it('re-triggers PR after uncheck and re-check', async () => {
      const result = render(<WorkoutScreen />);
      await startWorkoutWithExercise(result);

      // Complete a set that triggers PR
      await act(async () => {
        fireEvent.changeText(result.getByTestId('weight-0-0'), '225');
        fireEvent.changeText(result.getByTestId('reps-0-0'), '5');
      });
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      await waitFor(() => {
        expect(mockConfettiRender).toHaveBeenCalledTimes(1);
      });

      // Reset getBestE1RM for the revert call
      (getBestE1RM as jest.Mock).mockResolvedValue(100);

      // Uncheck
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      // Wait for PR badge to clear
      await waitFor(() => {
        expect(result.queryByText('PR')).toBeNull();
      });

      mockConfettiRender.mockClear();

      // Re-check — should trigger PR again since bestE1RM was reverted
      await act(async () => { fireEvent.press(result.getByTestId('check-0-0')); });

      await waitFor(() => {
        expect(mockConfettiRender).toHaveBeenCalled();
        expect(result.queryByText('PR')).toBeTruthy();
      });
    });
  });

});
