import React from 'react';
import { render, waitFor, fireEvent, act } from '@testing-library/react-native';
import { createMockExercise } from '../../__tests__/helpers/factories';

jest.mock('../../services/database', () => ({
  updateExerciseFormNotes: jest.fn().mockResolvedValue(undefined),
  updateExerciseMachineNotes: jest.fn().mockResolvedValue(undefined),
  getUserExerciseNotes: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../services/sync', () => ({
  fireAndForgetSync: jest.fn(),
}));

jest.mock('../ExerciseHistoryContent', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: () => React.createElement(View, { testID: 'exercise-history-content' }),
  };
});

import ExerciseDetailModal from '../ExerciseDetailModal';
import {
  updateExerciseFormNotes,
  updateExerciseMachineNotes,
  getUserExerciseNotes,
} from '../../services/database';
import { fireAndForgetSync } from '../../services/sync';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function settleNotesLoad() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

const defaultExercise = createMockExercise({
  name: 'Bench Press',
  type: 'weighted',
  muscle_groups: ['Chest', 'Triceps'],
});

describe('ExerciseDetailModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders nothing when exercise is null', () => {
    const { toJSON } = render(
      <ExerciseDetailModal visible={true} exercise={null} onClose={jest.fn()} />
    );
    expect(toJSON()).toBeNull();
  });

  it('renders header with exercise name, type badge, and muscle groups', async () => {
    const { getByText } = render(
      <ExerciseDetailModal
        visible={true}
        exercise={defaultExercise}
        onClose={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
      expect(getByText('Free weights')).toBeTruthy();
      expect(getByText('Chest, Triceps')).toBeTruthy();
    });
  });

  it('renders form notes textarea with initial value from exercise', async () => {
    const exercise = createMockExercise({});
    (getUserExerciseNotes as jest.Mock).mockResolvedValueOnce({ form_notes: 'Keep elbows tucked', machine_notes: null });

    const { findByTestId } = render(
      <ExerciseDetailModal
        visible={true}
        exercise={exercise}
        onClose={jest.fn()}
      />
    );

    const input = await findByTestId('form-notes-input');
    expect(input.props.value).toBe('Keep elbows tucked');
  });

  it('renders machine notes textarea with initial value from exercise', async () => {
    const exercise = createMockExercise({});
    (getUserExerciseNotes as jest.Mock).mockResolvedValueOnce({ form_notes: null, machine_notes: 'Seat 5' });

    const { findByTestId } = render(
      <ExerciseDetailModal
        visible={true}
        exercise={exercise}
        onClose={jest.fn()}
      />
    );

    const input = await findByTestId('machine-notes-input');
    expect(input.props.value).toBe('Seat 5');
  });

  it('shows "Synced with coach" badge on form notes section', async () => {
    const { findByText } = render(
      <ExerciseDetailModal
        visible={true}
        exercise={defaultExercise}
        onClose={jest.fn()}
      />
    );

    expect(await findByText('Synced with coach')).toBeTruthy();
  });

  it('shows "Private" badge on machine notes section', async () => {
    const { findByText } = render(
      <ExerciseDetailModal
        visible={true}
        exercise={defaultExercise}
        onClose={jest.fn()}
      />
    );

    expect(await findByText('Private')).toBeTruthy();
  });

  it('shows Details and History tab buttons', async () => {
    const { findByTestId } = render(
      <ExerciseDetailModal visible={true} exercise={defaultExercise} onClose={jest.fn()} />
    );
    expect(await findByTestId('tab-details')).toBeTruthy();
    expect(await findByTestId('tab-history')).toBeTruthy();
  });

  it('mounts History on first visit and keeps it mounted while switching tabs', async () => {
    const { findByTestId, getByTestId, queryByTestId } = render(
      <ExerciseDetailModal visible={true} exercise={defaultExercise} onClose={jest.fn()} />
    );
    expect(await findByTestId('form-notes-input')).toBeTruthy();
    expect(queryByTestId('exercise-history-content', { includeHiddenElements: true })).toBeNull();

    fireEvent.press(getByTestId('tab-history'));
    const history = await findByTestId('exercise-history-content');
    fireEvent.press(getByTestId('tab-details'));
    expect(getByTestId('exercise-history-content', { includeHiddenElements: true })).toBe(history);
    fireEvent.press(getByTestId('tab-history'));
    expect(getByTestId('exercise-history-content')).toBe(history);
  });

  it('opens directly to progress when requested', async () => {
    const view = render(<ExerciseDetailModal visible exercise={defaultExercise} initialTab="history" onClose={jest.fn()} />);
    expect(await view.findByTestId('exercise-history-content')).toBeTruthy();
    expect(view.getByTestId('tab-history').props.accessibilityState).toEqual({ selected: true });
  });

  it('keeps notes disabled until the selected exercise loads and ignores a late previous load', async () => {
    const oldLoad = deferred<{ form_notes: string | null; machine_notes: string | null } | null>();
    const first = createMockExercise({ id: 'first-exercise', name: 'Bench Press' });
    const second = createMockExercise({ id: 'second-exercise', name: 'Cable Row' });
    (getUserExerciseNotes as jest.Mock)
      .mockImplementationOnce(() => oldLoad.promise)
      .mockResolvedValueOnce({ form_notes: 'Row cue', machine_notes: 'Seat 3' });
    const view = render(<ExerciseDetailModal visible exercise={first} onClose={jest.fn()} />);
    await settleNotesLoad();
    expect(view.getByTestId('form-notes-input').props.editable).toBe(false);

    view.rerender(<ExerciseDetailModal visible exercise={second} onClose={jest.fn()} />);
    await waitFor(() => expect(view.getByTestId('form-notes-input').props.value).toBe('Row cue'));
    expect(view.getByTestId('form-notes-input').props.editable).toBe(true);
    await act(async () => { oldLoad.resolve({ form_notes: 'Old bench cue', machine_notes: null }); });
    expect(view.getByTestId('form-notes-input').props.value).toBe('Row cue');
    expect(view.getByTestId('machine-notes-input').props.value).toBe('Seat 3');
  });

  it('retries a failed notes load before enabling editing', async () => {
    (getUserExerciseNotes as jest.Mock).mockRejectedValueOnce(new Error('Read failed'));
    const view = render(<ExerciseDetailModal visible exercise={defaultExercise} onClose={jest.fn()} />);
    await waitFor(() => expect(view.getByTestId('retry-load-exercise-notes-btn')).toBeTruthy());
    expect(view.getByTestId('form-notes-input').props.editable).toBe(false);
    fireEvent.press(view.getByTestId('retry-load-exercise-notes-btn'));
    await waitFor(() => expect(view.getByTestId('form-notes-input').props.editable).toBe(true));
    expect(getUserExerciseNotes).toHaveBeenCalledTimes(2);
  });

  describe('debounced saves', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('debounces form notes save and calls onExerciseUpdated', async () => {
      const onExerciseUpdated = jest.fn();
      const exercise = createMockExercise({ name: 'Squat' });

      const { findByTestId } = render(
        <ExerciseDetailModal
          visible={true}
          exercise={exercise}
          onClose={jest.fn()}
          onExerciseUpdated={onExerciseUpdated}
        />
      );

      const input = await findByTestId('form-notes-input');
      await settleNotesLoad();
      expect(input.props.editable).toBe(true);
      fireEvent.changeText(input, 'New form note');

      expect(updateExerciseFormNotes).not.toHaveBeenCalled();

      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(updateExerciseFormNotes).toHaveBeenCalledWith(
        exercise.id,
        'New form note'
      );
      expect(onExerciseUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ form_notes: 'New form note' })
      );
    });

    it('debounces machine notes save and calls onExerciseUpdated', async () => {
      const onExerciseUpdated = jest.fn();
      const exercise = createMockExercise({ name: 'Lat Pulldown' });

      const { findByTestId } = render(
        <ExerciseDetailModal
          visible={true}
          exercise={exercise}
          onClose={jest.fn()}
          onExerciseUpdated={onExerciseUpdated}
        />
      );

      const input = await findByTestId('machine-notes-input');
      await settleNotesLoad();
      expect(input.props.editable).toBe(true);
      fireEvent.changeText(input, 'Pin 7');

      expect(updateExerciseMachineNotes).not.toHaveBeenCalled();

      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(updateExerciseMachineNotes).toHaveBeenCalledWith(
        exercise.id,
        'Pin 7'
      );
      expect(onExerciseUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ machine_notes: 'Pin 7' })
      );
    });

    it('flushes pending notes on close', async () => {
      const exercise = createMockExercise({ name: 'Deadlift' });
      const onClose = jest.fn();

      const { findByTestId, getByTestId } = render(
        <ExerciseDetailModal
          visible={true}
          exercise={exercise}
          onClose={onClose}
          onExerciseUpdated={jest.fn()}
        />
      );

      const formInput = await findByTestId('form-notes-input');
      const machineInput = await findByTestId('machine-notes-input');
      await settleNotesLoad();

      fireEvent.changeText(formInput, 'Hinge at hips');
      fireEvent.changeText(machineInput, 'Bar pad position 3');

      expect(updateExerciseFormNotes).not.toHaveBeenCalled();
      expect(updateExerciseMachineNotes).not.toHaveBeenCalled();

      await act(async () => { fireEvent.press(getByTestId('close-exercise-btn')); });

      expect(updateExerciseFormNotes).toHaveBeenCalledWith(
        exercise.id,
        'Hinge at hips'
      );
      expect(updateExerciseMachineNotes).toHaveBeenCalledWith(
        exercise.id,
        'Bar pad position 3'
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps an in-flight write attached to the old exercise after switching', async () => {
      const save = deferred<void>();
      const first = createMockExercise({ id: 'first-exercise', name: 'Bench Press' });
      const second = createMockExercise({ id: 'second-exercise', name: 'Cable Row' });
      const onExerciseUpdated = jest.fn();
      (getUserExerciseNotes as jest.Mock).mockResolvedValueOnce(null).mockResolvedValueOnce({ form_notes: 'Row cue', machine_notes: null });
      (updateExerciseFormNotes as jest.Mock).mockImplementationOnce(() => save.promise);
      const view = render(<ExerciseDetailModal visible exercise={first} onClose={jest.fn()} onExerciseUpdated={onExerciseUpdated} />);
      await settleNotesLoad();
      fireEvent.changeText(view.getByTestId('form-notes-input'), 'Bench cue');
      await act(async () => { jest.advanceTimersByTime(500); await Promise.resolve(); });
      expect(updateExerciseFormNotes).toHaveBeenCalledWith(first.id, 'Bench cue');

      view.rerender(<ExerciseDetailModal visible exercise={second} onClose={jest.fn()} onExerciseUpdated={onExerciseUpdated} />);
      expect(view.getByTestId('form-notes-input').props.editable).toBe(false);
      await act(async () => { save.resolve(); await Promise.resolve(); await Promise.resolve(); });
      await settleNotesLoad();
      expect(view.getByTestId('form-notes-input').props.value).toBe('Row cue');
      expect(onExerciseUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: first.id, form_notes: 'Bench cue' }));
      expect(onExerciseUpdated).not.toHaveBeenCalledWith(expect.objectContaining({ id: second.id, form_notes: 'Bench cue' }));
    });

    it('waits for an in-flight save before Close reports completion', async () => {
      const save = deferred<void>();
      (updateExerciseFormNotes as jest.Mock).mockImplementationOnce(() => save.promise);
      const onClose = jest.fn();
      const view = render(<ExerciseDetailModal visible exercise={defaultExercise} onClose={onClose} />);
      await settleNotesLoad();
      fireEvent.changeText(view.getByTestId('form-notes-input'), 'Wait for me');
      await act(async () => { fireEvent.press(view.getByTestId('close-exercise-btn')); await Promise.resolve(); });
      expect(updateExerciseFormNotes).toHaveBeenCalledWith(defaultExercise.id, 'Wait for me');
      expect(onClose).not.toHaveBeenCalled();
      expect(view.getByTestId('close-exercise-btn').props.accessibilityState.busy).toBe(true);
      await act(async () => { save.resolve(); await Promise.resolve(); });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps Close open after a failed write and retries the same note', async () => {
      const onClose = jest.fn();
      const onExerciseUpdated = jest.fn();
      (updateExerciseMachineNotes as jest.Mock).mockRejectedValueOnce(new Error('SQLite busy'));
      const view = render(<ExerciseDetailModal visible exercise={defaultExercise} onClose={onClose} onExerciseUpdated={onExerciseUpdated} />);
      await settleNotesLoad();
      fireEvent.changeText(view.getByTestId('machine-notes-input'), 'Seat 4');
      await act(async () => { fireEvent.press(view.getByTestId('close-exercise-btn')); await Promise.resolve(); });
      expect(onClose).not.toHaveBeenCalled();
      expect(onExerciseUpdated).not.toHaveBeenCalled();
      expect(fireAndForgetSync).not.toHaveBeenCalled();
      expect(view.getByTestId('retry-exercise-notes-btn')).toBeTruthy();

      await act(async () => { fireEvent.press(view.getByTestId('retry-exercise-notes-btn')); await Promise.resolve(); });
      expect(updateExerciseMachineNotes).toHaveBeenCalledTimes(2);
      expect(onExerciseUpdated).toHaveBeenCalledWith(expect.objectContaining({ machine_notes: 'Seat 4' }));
      expect(fireAndForgetSync).toHaveBeenCalledTimes(1);
      await act(async () => { fireEvent.press(view.getByTestId('close-exercise-btn')); });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
