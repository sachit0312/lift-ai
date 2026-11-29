import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { act } from 'react';
import ExercisePickerScreen from '../ExercisePickerScreen';
import { getAllExercises, createExercise, addExerciseToTemplate, upsertExerciseNote } from '../../services/database';

jest.mock('../../services/database', () => ({
  getAllExercises: jest.fn().mockResolvedValue([]),
  createExercise: jest.fn().mockResolvedValue({ id: 'new-1', name: 'Test' }),
  addExerciseToTemplate: jest.fn().mockResolvedValue(undefined),
  getTemplateExercises: jest.fn().mockResolvedValue([]),
  upsertExerciseNote: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/sync', () => ({
  syncTemplateExerciseChanges: jest.fn().mockResolvedValue(undefined),
  fireAndForgetSync: jest.fn(),
}));

const mockGoBack = jest.fn();
const mockNavigate = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: mockGoBack, navigate: mockNavigate }),
  useRoute: () => ({ params: { templateId: 'tmpl-1' } }),
  useFocusEffect: (cb: Function) => {
    const mockReact = require('react');
    mockReact.useEffect(() => { cb(); }, []);
  },
}));

describe('ExercisePickerScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAllExercises as jest.Mock).mockResolvedValue([]);
  });

  it('renders search bar', async () => {
    const { getByPlaceholderText } = render(<ExercisePickerScreen />);
    await waitFor(() => {
      expect(getByPlaceholderText(/Search/)).toBeTruthy();
    });
  });

  it('toggles muscle group chip selection', async () => {
    const { getByTestId, findByTestId } = render(<ExercisePickerScreen />);

    // Wait for loading to finish, then open the create form
    const createToggle = await findByTestId('create-exercise-toggle');
    await act(async () => {
      fireEvent.press(createToggle);
    });

    const chestChip = getByTestId('muscle-Chest');

    // Select
    await act(async () => {
      fireEvent.press(chestChip);
    });

    // Deselect (should not throw)
    await act(async () => {
      fireEvent.press(chestChip);
    });
  });

  it('shows validation error for empty name', async () => {
    const { getByTestId, getByText, findByTestId } = render(<ExercisePickerScreen />);

    // Wait for loading to finish before interacting
    const createToggle = await findByTestId('create-exercise-toggle');
    await act(async () => {
      fireEvent.press(createToggle);
    });

    await act(async () => {
      fireEvent.press(getByTestId('save-exercise-btn'));
    });

    expect(getByText('Exercise name is required')).toBeTruthy();
  });

  it('filters exercises by search', async () => {
    (getAllExercises as jest.Mock).mockResolvedValue([
      { id: '1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '' },
      { id: '2', name: 'Squat', type: 'weighted', muscle_groups: ['Quads'], training_goal: 'hypertrophy', description: '' },
    ]);

    const { getByPlaceholderText, getByText, queryByText } = render(<ExercisePickerScreen />);

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
      expect(getByText('Squat')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.changeText(getByPlaceholderText(/Search/), 'bench');
    });

    expect(getByText('Bench Press')).toBeTruthy();
    expect(queryByText('Squat')).toBeNull();
  });

  it('opens full-screen modal for create exercise', async () => {
    const { getByTestId } = render(<ExercisePickerScreen />);

    await waitFor(() => expect(getByTestId('create-exercise-toggle')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('create-exercise-toggle')); });

    await waitFor(() => {
      expect(getByTestId('create-exercise-modal')).toBeTruthy();
    });
  });

  it('search bar remains visible when modal is open', async () => {
    const { getByTestId, getByPlaceholderText } = render(<ExercisePickerScreen />);

    // Initially visible
    await waitFor(() => {
      expect(getByPlaceholderText(/Search/)).toBeTruthy();
    });

    // Open create modal
    await act(async () => {
      fireEvent.press(getByTestId('create-exercise-toggle'));
    });

    // Search bar should still be in the DOM (modal is separate)
    expect(getByPlaceholderText(/Search/)).toBeTruthy();
  });

  it('saves notes field when creating exercise', async () => {
    const { getByTestId } = render(<ExercisePickerScreen />);

    await waitFor(() => expect(getByTestId('create-exercise-toggle')).toBeTruthy());
    await act(async () => { fireEvent.press(getByTestId('create-exercise-toggle')); });

    await act(async () => {
      fireEvent.changeText(getByTestId('exercise-name-input'), 'Test Exercise');
      fireEvent.changeText(getByTestId('exercise-notes-input'), 'Keep elbows tucked');
      fireEvent.press(getByTestId('muscle-Chest'));
    });

    await act(async () => { fireEvent.press(getByTestId('save-exercise-btn')); });

    expect(createExercise).toHaveBeenCalledWith(
      expect.not.objectContaining({ notes: expect.anything() })
    );
    expect(upsertExerciseNote).toHaveBeenCalledWith(expect.any(String), 'form_notes', 'Keep elbows tucked');
  });

  it('saves a selected plate-loaded exercise using the weighted wire type', async () => {
    const view = render(<ExercisePickerScreen />);
    fireEvent.press(await view.findByTestId('create-exercise-toggle'));
    fireEvent.changeText(view.getByTestId('exercise-name-input'), 'Machine row');
    expect(view.getByTestId('equipment-machine').props.accessibilityState.selected).toBe(true);
    fireEvent.press(view.getByTestId('equipment-plate_loaded'));
    fireEvent.press(view.getByTestId('muscle-Back'));
    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(createExercise).toHaveBeenCalledWith(expect.objectContaining({ type: 'weighted', description: 'Equipment: Plate-loaded' }));
  });

  it('retries routine membership without recreating an exercise', async () => {
    (addExerciseToTemplate as jest.Mock).mockRejectedValueOnce(new Error('SQLite busy'));
    const view = render(<ExercisePickerScreen />);
    await view.findByTestId('create-exercise-toggle');
    fireEvent.press(view.getByTestId('create-exercise-toggle'));
    fireEvent.changeText(view.getByTestId('exercise-name-input'), 'Cable row');
    fireEvent.press(view.getByTestId('muscle-Back'));

    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(createExercise).toHaveBeenCalledTimes(1);
    expect(mockGoBack).not.toHaveBeenCalled();

    await act(async () => { fireEvent.press(view.getByTestId('save-exercise-btn')); });
    expect(createExercise).toHaveBeenCalledTimes(1);
    expect(addExerciseToTemplate).toHaveBeenCalledTimes(2);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });
});
