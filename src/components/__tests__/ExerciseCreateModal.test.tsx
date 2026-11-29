import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { createExercise, upsertExerciseNote } from '../../services/database';
import ExerciseCreateModal from '../ExerciseCreateModal';

jest.mock('../../services/database', () => ({
  createExercise: jest.fn().mockResolvedValue({ id: 'created-1', name: 'Cable row', type: 'weighted', muscle_groups: ['Back'], user_id: 'user-1' }),
  upsertExerciseNote: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../services/sync', () => ({ fireAndForgetSync: jest.fn() }));

describe('ExerciseCreateModal', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates from a search query and saves selected muscle groups', async () => {
    const onCreated = jest.fn();
    const view = render(<ExerciseCreateModal visible initialName="Cable row" onClose={jest.fn()} onCreated={onCreated} />);
    expect(view.getByTestId('exercise-name-input').props.value).toBe('Cable row');
    fireEvent.press(view.getByTestId('muscle-Back'));
    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(createExercise).toHaveBeenCalledWith(expect.objectContaining({ name: 'Cable row', muscle_groups: ['Back'] }));
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('persists an explicit plate-loaded choice with the compatible weighted type', async () => {
    const view = render(<ExerciseCreateModal visible initialName="Machine row" onClose={jest.fn()} onCreated={jest.fn()} />);
    expect(view.getByTestId('equipment-machine').props.accessibilityState.selected).toBe(true);
    fireEvent.press(view.getByTestId('equipment-plate_loaded'));
    fireEvent.press(view.getByTestId('muscle-Back'));
    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(createExercise).toHaveBeenCalledWith(expect.objectContaining({ type: 'weighted', description: 'Equipment: Plate-loaded' }));
  });

  it('suggests bodyweight from a name until the user selects equipment', () => {
    const view = render(<ExerciseCreateModal visible onClose={jest.fn()} onCreated={jest.fn()} />);
    fireEvent.changeText(view.getByTestId('exercise-name-input'), 'Pull-up');
    expect(view.getByTestId('equipment-bodyweight').props.accessibilityState.selected).toBe(true);
    fireEvent.press(view.getByTestId('equipment-machine'));
    fireEvent.changeText(view.getByTestId('exercise-name-input'), 'Push-up');
    expect(view.getByTestId('equipment-machine').props.accessibilityState.selected).toBe(true);
  });

  it('retries failed notes against the already created exercise', async () => {
    (upsertExerciseNote as jest.Mock).mockRejectedValueOnce(new Error('SQLite busy'));
    const onCreated = jest.fn();
    const view = render(<ExerciseCreateModal visible onClose={jest.fn()} onCreated={onCreated} />);
    fireEvent.changeText(view.getByTestId('exercise-name-input'), 'Cable row');
    fireEvent.press(view.getByTestId('muscle-Back'));
    fireEvent.changeText(view.getByTestId('exercise-notes-input'), 'Lead with elbows');
    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(onCreated).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(createExercise).toHaveBeenCalledTimes(1);
    expect(upsertExerciseNote).toHaveBeenCalledTimes(2);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });
});
