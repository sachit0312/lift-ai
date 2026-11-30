import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

jest.mock('../../services/database', () => ({
  getWorkoutHistory: jest.fn().mockResolvedValue([]),
  getWorkoutSets: jest.fn().mockResolvedValue([]),
  getAllExercises: jest.fn().mockResolvedValue([]),
  getBestE1RM: jest.fn().mockResolvedValue(null),
  updateExerciseFormNotes: jest.fn().mockResolvedValue(undefined),
  updateExerciseMachineNotes: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/sync', () => ({
  syncToSupabase: jest.fn().mockResolvedValue(undefined),
  pullUpcomingWorkout: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (cb: Function) => {
    const mockReact = require('react');
    mockReact.useEffect(() => { cb(); }, []);
  },
}));

jest.mock('../../components/ExerciseDetailModal', () => {
  const React = require('react');
  const { View } = require('react-native');
  const MockModal = (props: any) => props.visible ? React.createElement(View, { testID: 'exercise-detail-modal', initialTab: props.initialTab, exerciseName: props.exercise?.name }) : null;
  MockModal.default = MockModal;
  return MockModal;
});

jest.mock('../../components/ExerciseHistoryContent', () => {
  const React = require('react');
  const { View } = require('react-native');
  return (props: any) => React.createElement(View, { testID: 'inline-exercise-history', exerciseId: props.exercise.id });
});

import { getWorkoutHistory, getWorkoutSets, getAllExercises } from '../../services/database';
import HistoryScreen from '../HistoryScreen';
import { createMockWorkout, createMockWorkoutSet, createMockExercise } from '../../__tests__/helpers/factories';

const mockedGetWorkoutHistory = getWorkoutHistory as jest.Mock;
const mockedGetWorkoutSets = getWorkoutSets as jest.Mock;
const mockedGetAllExercises = getAllExercises as jest.Mock;

function renderJournal() {
  const view = render(<HistoryScreen />);
  fireEvent.press(view.getByTestId('progress-journal-tab'));
  return view;
}

describe('HistoryScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedGetWorkoutHistory.mockResolvedValue([]);
    mockedGetWorkoutSets.mockResolvedValue([]);
    mockedGetAllExercises.mockResolvedValue([]);
  });

  it('shows a lift trend inline and changes exercises through search', async () => {
    mockedGetAllExercises.mockResolvedValue([
      createMockExercise({ id: 'bench', name: 'Bench Press' }),
      createMockExercise({ id: 'squat', name: 'Back Squat' }),
    ]);
    const view = render(<HistoryScreen />);
    expect(await view.findByText('Bench Press')).toBeTruthy();
    expect(view.getByTestId('inline-exercise-history').props.exerciseId).toBe('bench');
    fireEvent.press(view.getByTestId('change-progress-exercise'));
    fireEvent.changeText(view.getByTestId('progress-lift-search'), 'squat');
    expect(view.queryByText('Bench Press')).toBeNull();
    fireEvent.press(view.getByText('Back Squat'));
    expect(view.getByTestId('inline-exercise-history').props.exerciseId).toBe('squat');
    expect(view.getByText('Back Squat')).toBeTruthy();
  });

  it('features a completed exercise from the latest workout', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([createMockWorkout({ id: 'latest' })]);
    mockedGetAllExercises.mockResolvedValue([
      createMockExercise({ id: 'bench', name: 'Bench Press' }),
      createMockExercise({ id: 'squat', name: 'Back Squat' }),
    ]);
    mockedGetWorkoutSets.mockResolvedValue([createMockWorkoutSet({ exercise_id: 'squat', is_completed: true, tag: 'working' })]);
    const view = render(<HistoryScreen />);
    await waitFor(() => expect(view.getByTestId('inline-exercise-history').props.exerciseId).toBe('squat'));
  });

  it('finds a performed lift when the latest workout has no completed sets', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([
      createMockWorkout({ id: 'empty-latest' }),
      createMockWorkout({ id: 'performed-earlier' }),
    ]);
    mockedGetAllExercises.mockResolvedValue([createMockExercise({ id: 'bench', name: 'Bench Press' })]);
    mockedGetWorkoutSets.mockResolvedValueOnce([]).mockResolvedValueOnce([
      createMockWorkoutSet({ exercise_id: 'bench', is_completed: true, tag: 'working' }),
    ]);
    const view = render(<HistoryScreen />);
    await waitFor(() => expect(view.getByTestId('inline-exercise-history').props.exerciseId).toBe('bench'));
    expect(mockedGetWorkoutSets.mock.calls.slice(0, 2)).toEqual([['empty-latest'], ['performed-earlier']]);
  });

  it('renders empty state when no workouts', async () => {
    const { getByText } = renderJournal();
    await waitFor(() => {
      expect(getByText('No Workouts Yet')).toBeTruthy();
    });
  });

  it('renders workout card with name and duration, no volume pill', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([
      {
        id: 'w1',
        template_id: 't1',
        template_name: 'Push Day',
        started_at: '2026-01-15T10:00:00Z',
        finished_at: '2026-01-15T11:05:00Z',
        is_active: 0,
      },
    ]);

    const { getByText, queryByText } = renderJournal();
    await waitFor(() => {
      expect(getByText('Push Day')).toBeTruthy();
    });
    expect(queryByText(/lb/)).toBeNull();
  });

  it('expands workout to show completed sets with symbols and recorded RPE', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([
      {
        id: 'w1',
        template_id: 't1',
        template_name: 'Push Day',
        started_at: '2026-01-15T10:00:00Z',
        finished_at: '2026-01-15T11:00:00Z',
        is_active: 0,
      },
    ]);
    mockedGetAllExercises.mockResolvedValue([
      { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '' },
    ]);
    mockedGetWorkoutSets.mockResolvedValue([
      { id: 's1', workout_id: 'w1', exercise_id: 'ex1', set_number: 1, weight: 135, reps: 10, rpe: 8, is_completed: true, tag: 'working' },
      { id: 's2', workout_id: 'w1', exercise_id: 'ex1', set_number: 2, weight: 95, reps: 8, is_completed: false, tag: 'warmup' },
      { id: 's3', workout_id: 'w1', exercise_id: 'ex1', set_number: 3, weight: 135, reps: 8, rpe: 10, is_completed: true, tag: 'failure' },
    ]);

    const { getByText, getAllByText, queryByText } = renderJournal();
    await waitFor(() => {
      expect(getByText('Push Day')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(getByText('Push Day'));
    });

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
    });

    expect(getByText('Set')).toBeTruthy();
    expect(getByText('1')).toBeTruthy();
    expect(getByText('F')).toBeTruthy();
    expect(queryByText('W')).toBeNull();
    expect(getByText('RPE')).toBeTruthy();
    expect(getByText('Load')).toBeTruthy();
    expect(getAllByText('135 lb')).toHaveLength(2);
    expect(getAllByText('8')).toHaveLength(2);
  });

  it('shows zero load as bodyweight in the journal', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([createMockWorkout({ id: 'w1', template_name: 'Pull Day' })]);
    mockedGetAllExercises.mockResolvedValue([createMockExercise({ id: 'pullup', name: 'Pull-up', type: 'bodyweight' })]);
    mockedGetWorkoutSets.mockResolvedValue([createMockWorkoutSet({ exercise_id: 'pullup', weight: 0, reps: 8 })]);

    const view = renderJournal();
    fireEvent.press(await view.findByText('Pull Day'));

    await view.findByText('Pull-up');
    expect(view.getByText('BW')).toBeTruthy();
    expect(view.getByLabelText('Working set 1, RPE not recorded, bodyweight, 8 reps')).toBeTruthy();
  });

  it('tapping exercise name opens history modal', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([
      {
        id: 'w1',
        template_id: 't1',
        template_name: 'Push Day',
        started_at: '2026-01-15T10:00:00Z',
        finished_at: '2026-01-15T11:00:00Z',
        is_active: 0,
      },
    ]);
    mockedGetAllExercises.mockResolvedValue([
      { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '' },
    ]);
    mockedGetWorkoutSets.mockResolvedValue([
      { id: 's1', workout_id: 'w1', exercise_id: 'ex1', set_number: 1, weight: 135, reps: 10, is_completed: true, tag: 'working' },
    ]);

    const { getByText, getByTestId, getByLabelText } = renderJournal();
    await waitFor(() => {
      expect(getByText('Push Day')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(getByText('Push Day'));
    });

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(getByLabelText('View Bench Press progress'));
    });

    await waitFor(() => {
      expect(getByTestId('exercise-detail-modal')).toBeTruthy();
    });
  });

  it('keeps the current workout expanded when an earlier request finishes later', async () => {
    const first = createMockWorkout({ id: 'first', template_name: 'Push Day' });
    const second = createMockWorkout({ id: 'second', template_name: 'Pull Day' });
    const bench = createMockExercise({ id: 'bench', name: 'Bench Press' });
    const curl = createMockExercise({ id: 'curl', name: 'Preacher Curl' });
    mockedGetWorkoutHistory.mockResolvedValue([first, second]);
    mockedGetAllExercises.mockResolvedValue([bench, curl]);
    let finishFirst!: (sets: unknown[]) => void;
    mockedGetWorkoutSets
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValueOnce([createMockWorkoutSet({ exercise_id: curl.id, is_completed: true })]);
    const { findByText, getByText, queryByText } = renderJournal();

    fireEvent.press(await findByText('Push Day'));
    fireEvent.press(getByText('Pull Day'));
    await findByText('Preacher Curl');
    await act(async () => {
      finishFirst([createMockWorkoutSet({ exercise_id: bench.id, is_completed: true })]);
    });

    expect(getByText('Preacher Curl')).toBeTruthy();
    expect(queryByText('Bench Press')).toBeNull();
  });

  it('allows retrying a failed history load', async () => {
    mockedGetWorkoutHistory
      .mockRejectedValueOnce(new Error('History unavailable'))
      .mockResolvedValueOnce([createMockWorkout({ template_name: 'Leg Day' })]);
    const { findByText, queryByText } = renderJournal();

    await findByText('Couldn’t load history.');
    expect(queryByText('No Workouts Yet')).toBeNull();
    fireEvent.press(await findByText('Retry'));

    expect(await findByText('Leg Day')).toBeTruthy();
  });

  it('allows retrying only the failed workout detail', async () => {
    mockedGetWorkoutHistory.mockResolvedValue([createMockWorkout({ id: 'w1', template_name: 'Pull Day' })]);
    mockedGetWorkoutSets.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Sets unavailable')).mockResolvedValueOnce([]);
    const { findByText } = renderJournal();


    fireEvent.press(await findByText('Pull Day'));
    fireEvent.press(await findByText('Retry sets'));

    expect(await findByText('No completed sets.')).toBeTruthy();
    expect(mockedGetWorkoutHistory).toHaveBeenCalledTimes(1);
    expect(mockedGetWorkoutSets.mock.calls).toEqual([['w1'], ['w1'], ['w1']]);
  });
});
