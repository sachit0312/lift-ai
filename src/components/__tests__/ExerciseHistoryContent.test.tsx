import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { LineChart } from 'react-native-chart-kit';
import { createMockExercise, createMockSession as makePartialSession, createMockWorkout } from '../../__tests__/helpers/factories';
import type { WorkoutSet } from '../../types/database';

function createMockSession(date: string, sets: Partial<WorkoutSet>[] = [{}]) {
  const session = makePartialSession(date, sets);
  return { workout: createMockWorkout(session.workout), sets: session.sets };
}

jest.mock('../../services/database', () => ({ getExerciseHistory: jest.fn().mockResolvedValue([]) }));
jest.mock('react-native-chart-kit', () => {
  const { View } = require('react-native');
  return { LineChart: jest.fn(() => require('react').createElement(View, { testID: 'line-chart' })) };
});

import ExerciseHistoryContent from '../ExerciseHistoryContent';
import { getExerciseHistory } from '../../services/database';

const bench = createMockExercise({ id: 'bench', name: 'Bench Press' });
const sessions = [
  createMockSession('2026-01-29T10:00:00Z', [{ weight: 145, reps: 6, rpe: 8 }]),
  createMockSession('2026-01-25T10:00:00Z', [{ weight: 140, reps: 6, rpe: 8 }]),
  createMockSession('2026-01-20T10:00:00Z', [{ weight: 135, reps: 6, rpe: 8 }]),
];

describe('ExerciseHistoryContent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-31T10:00:00Z'));
    jest.mocked(getExerciseHistory).mockResolvedValue(sessions);
  });
  afterEach(() => jest.restoreAllMocks());

  it('shows colored set symbols and the logged effort when a session is opened', async () => {
    const session = createMockSession('2026-01-29T10:00:00Z', [
      { tag: 'warmup', rpe: null }, { tag: 'working', rpe: 8 },
      { tag: 'failure', rpe: null }, { tag: 'drop', rpe: 9 },
    ]);
    jest.mocked(getExerciseHistory).mockResolvedValue([session]);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    fireEvent.press(await view.findByTestId('session-date-0'));
    for (const symbol of ['W', '2', 'F', 'D']) expect(view.getByText(symbol)).toBeTruthy();
    expect(view.getByText('RPE')).toBeTruthy();
    expect(view.getByText('8')).toBeTruthy();
    expect(view.getAllByText('10').length).toBeGreaterThan(0);
    expect(view.getByText('Load')).toBeTruthy();
    expect(view.getByText('Reps')).toBeTruthy();
    expect(view.getByLabelText('Working set 2, RPE 8, 135 lb, 10 reps')).toBeTruthy();
    expect(view.queryByText('Working')).toBeNull();
  });

  it('switches the single chart from estimated 1RM to session volume', async () => {
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    fireEvent(await view.findByTestId('exercise-chart-group'), 'layout', { nativeEvent: { layout: { width: 287.5 } } });
    expect(view.getAllByText('Estimated 1RM').length).toBeGreaterThan(0);
    const first = jest.mocked(LineChart).mock.calls.at(-1)?.[0];
    expect(first?.width).toBe(287);
    expect(first?.data.labels).toEqual(['1/20', '1/25', '1/29']);
    expect(view.getByText('since Jan 20')).toBeTruthy();
    fireEvent(view.getByTestId('line-chart'), 'dataPointClick', { index: 0 });
    expect(view.queryByText('since Jan 20')).toBeNull();
    fireEvent.press(view.getByTestId('metric-volume'));
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.datasets[0].data).toEqual([810, 840, 870]);
    expect(view.getAllByTestId('line-chart')).toHaveLength(1);
    expect(view.queryByText(/sessions within 30 days/)).toBeNull();
  });

  it('uses the best working or failure set at 1–10 reps, but counts higher reps and drops in volume', async () => {
    const mixed = [
      createMockSession('2026-01-20T10:00:00Z', [{ weight: 100, reps: 5 }]),
      createMockSession('2026-01-25T10:00:00Z', [{ weight: 100, reps: 5 }]),
      createMockSession('2026-01-29T10:00:00Z', [
        { weight: 300, reps: 5, tag: 'warmup' },
        { weight: 250, reps: 5, tag: 'drop' },
        { weight: 140, reps: 12, tag: 'working' },
        { weight: 150, reps: 5, tag: 'failure', rpe: null },
        { weight: 135, reps: 5, tag: 'working', rpe: 8 },
      ]),
    ];
    jest.mocked(getExerciseHistory).mockResolvedValue(mixed);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    fireEvent(await view.findByTestId('exercise-chart-group'), 'layout', { nativeEvent: { layout: { width: 300 } } });
    expect(view.getByText(/150 lb × 5 @ 10/)).toBeTruthy();
    fireEvent.press(view.getByTestId('metric-volume'));
    expect(view.getByText(/Jan 29 · Session volume/)).toBeTruthy();
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.datasets[0].data.at(-1))
      .toBe(250 * 5 + 140 * 12 + 150 * 5 + 135 * 5);
  });

  it('queries the 30-day window and rep range before limiting qualifying sessions', async () => {
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    await view.findByTestId('exercise-chart-group');
    expect(getExerciseHistory).toHaveBeenCalledWith('bench', 5, {
      requireLoadedWorkingSet: true, includeZeroLoad: false, maxReps: 10,
      since: '2026-01-01T10:00:00.000Z', until: '2026-01-31T10:00:00.000Z',
    });
  });

  it('hides a stale chart and retains earlier sessions', async () => {
    const old = [createMockSession('2025-12-15T10:00:00Z', [{ weight: 100, reps: 8 }])];
    jest.mocked(getExerciseHistory).mockImplementation(async (_id, limit) => limit === 21 ? old : []);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    expect(await view.findByText('No estimated 1RM sessions in the last 30 days')).toBeTruthy();
    expect(view.queryByTestId('exercise-chart-group')).toBeNull();
    expect(view.getByTestId('session-row-0')).toBeTruthy();
  });

  it('shows volume when high-rep sessions have no qualifying 1RM estimate', async () => {
    const highReps = [20, 25, 29].map(day => createMockSession(`2026-01-${day}T10:00:00Z`, [{ weight: 100, reps: 12 }]));
    jest.mocked(getExerciseHistory).mockImplementation(async (_id, limit, options) => options?.maxReps ? [] : highReps);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    expect(await view.findByText('No estimated 1RM sessions in the last 30 days')).toBeTruthy();
    fireEvent.press(view.getByTestId('metric-volume'));
    fireEvent(view.getByTestId('exercise-chart-group'), 'layout', { nativeEvent: { layout: { width: 300 } } });
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.datasets[0].data).toEqual([1200, 1200, 1200]);
  });

  it('labels each recent value with the selected metric', async () => {
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    await view.findByTestId('session-row-0');
    expect(view.getAllByText('Estimated 1RM').length).toBeGreaterThan(1);
    fireEvent.press(view.getByTestId('metric-volume'));
    expect(view.getAllByText('Session volume').length).toBeGreaterThan(1);
    expect(view.getByLabelText(/Jan 29, Session volume, 870 lb/)).toBeTruthy();
  });

  it('shows bodyweight best reps and total reps with zero added load', async () => {
    const pullup = createMockExercise({ id: 'pullup', type: 'bodyweight' });
    const reps = [12, 15, 18].map(day => createMockSession(`2026-01-${day}T10:00:00Z`, [
      { weight: 0, reps: day }, { weight: 0, reps: 5, tag: 'failure' }, { weight: 0, reps: 10, tag: 'warmup' },
    ]));
    jest.mocked(getExerciseHistory).mockResolvedValue(reps);
    const view = render(<ExerciseHistoryContent exercise={pullup} />);
    fireEvent(await view.findByTestId('exercise-chart-group'), 'layout', { nativeEvent: { layout: { width: 300 } } });
    expect(view.getAllByText('Best reps').length).toBeGreaterThan(0);
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.datasets[0].data).toEqual([12, 15, 18]);
    fireEvent.press(view.getByTestId('metric-volume'));
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.datasets[0].data).toEqual([17, 20, 23]);
  });

  it('includes the exact 30-day boundary and excludes older and future sessions', async () => {
    const boundary = [
      createMockSession('2026-02-01T10:00:00Z'),
      createMockSession('2026-01-31T10:00:00Z'),
      createMockSession('2026-01-15T10:00:00Z'),
      createMockSession('2026-01-01T02:00:00-08:00'),
      createMockSession('2026-01-01T09:59:59.999Z'),
    ];
    jest.mocked(getExerciseHistory).mockResolvedValue(boundary);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    fireEvent(await view.findByTestId('exercise-chart-group'), 'layout', { nativeEvent: { layout: { width: 300 } } });
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.labels).toEqual(['1/1', '1/15', '1/31']);
  });

  it('caps both chart metrics at the five most recent sessions', async () => {
    const seven = [31, 29, 27, 25, 23, 21, 19].map(day =>
      createMockSession(`2026-01-${day}T10:00:00Z`, [{ weight: day, reps: 5 }]));
    jest.mocked(getExerciseHistory).mockResolvedValue(seven);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    fireEvent(await view.findByTestId('exercise-chart-group'), 'layout', { nativeEvent: { layout: { width: 300 } } });
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.labels).toEqual(['1/23', '1/25', '1/27', '1/29', '1/31']);
    fireEvent.press(view.getByTestId('metric-volume'));
    expect(jest.mocked(LineChart).mock.calls.at(-1)?.[0].data.datasets[0].data).toEqual([115, 125, 135, 145, 155]);
  });

  it('ignores a late response after switching exercises', async () => {
    type History = Awaited<ReturnType<typeof getExerciseHistory>>;
    let resolveBench!: (value: History) => void;
    const pendingBench = new Promise<History>(resolve => { resolveBench = resolve; });
    jest.mocked(getExerciseHistory).mockImplementation(exerciseId =>
      exerciseId === bench.id ? pendingBench : Promise.resolve([]));
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    view.rerender(<ExerciseHistoryContent exercise={createMockExercise({ id: 'other' })} />);
    expect(await view.findByText('No workout data yet')).toBeTruthy();
    await act(async () => { resolveBench(sessions); });
    expect(view.queryByTestId('exercise-chart-group')).toBeNull();
    expect(view.getByText('No workout data yet')).toBeTruthy();
  });

  it('pages older sessions without changing the five-session chart limit', async () => {
    const twentyOne = Array.from({ length: 21 }, (_, index) =>
      createMockSession(`2025-12-${String(21 - index).padStart(2, '0')}T10:00:00Z`, [{ weight: 100 + index, reps: 5 }]));
    jest.mocked(getExerciseHistory).mockImplementation(async (_id, limit) => limit === 5 ? [] : twentyOne);
    const view = render(<ExerciseHistoryContent exercise={bench} />);
    fireEvent.press(await view.findByTestId('toggle-older-performances'));
    fireEvent.press(view.getByTestId('load-older-performances'));
    await waitFor(() => expect(getExerciseHistory).toHaveBeenCalledWith(bench.id, 41, {
      requireLoadedWorkingSet: true, includeZeroLoad: false, includeDrop: true,
    }));
    expect(jest.mocked(getExerciseHistory).mock.calls.filter(([, limit]) => limit === 5)).toHaveLength(4);
  });

  it('reloads the selected exercise when refreshRevision changes', async () => {
    let current = [] as Awaited<ReturnType<typeof getExerciseHistory>>;
    jest.mocked(getExerciseHistory).mockImplementation(async () => current);
    const view = render(<ExerciseHistoryContent exercise={bench} refreshRevision={1} />);
    expect(await view.findByText('No workout data yet')).toBeTruthy();
    current = sessions;
    view.rerender(<ExerciseHistoryContent exercise={bench} refreshRevision={2} />);
    expect(await view.findByTestId('exercise-chart-group')).toBeTruthy();
    expect(getExerciseHistory).toHaveBeenCalledTimes(6);
  });
});
