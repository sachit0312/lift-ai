import React from 'react';
import { render, waitFor, fireEvent } from '@testing-library/react-native';
import { createExercise, getAllExercises, updateExercise } from '../../services/database';

jest.mock('../../services/database', () => ({
  getAllExercises: jest.fn().mockResolvedValue([
    { id: 'ex1', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '', created_at: new Date().toISOString(), user_id: null },
    { id: 'ex2', name: 'Squat', type: 'weighted', muscle_groups: ['Quads'], training_goal: 'strength', description: '', created_at: new Date().toISOString(), user_id: 'user-1' },
  ]),
  updateExercise: jest.fn().mockResolvedValue(undefined),
  createExercise: jest.fn().mockResolvedValue({ id: 'ex3', name: 'Cable row', type: 'weighted', muscle_groups: ['Back'], training_goal: 'hypertrophy', description: '', user_id: 'user-1' }),
  upsertExerciseNote: jest.fn().mockResolvedValue(undefined),
  getBestE1RM: jest.fn().mockResolvedValue(null),
  updateExerciseFormNotes: jest.fn().mockResolvedValue(undefined),
  updateExerciseMachineNotes: jest.fn().mockResolvedValue(undefined),
  getUserExerciseNotes: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../services/sync', () => ({
  fireAndForgetSync: jest.fn(),
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
  useFocusEffect: (cb: Function) => {
    const mockReact = require('react');
    mockReact.useEffect(() => { cb(); }, []);
  },
}));

import ExercisesScreen from '../ExercisesScreen';

describe('ExercisesScreen', () => {
  it('renders exercise list with search', async () => {
    const { getByTestId, getByText } = render(<ExercisesScreen />);

    await waitFor(() => {
      expect(getByTestId('exercise-search')).toBeTruthy();
      expect(getByText('Bench Press')).toBeTruthy();
      expect(getByText('Squat')).toBeTruthy();
    });
  });

  it('shows empty list when no exercises', async () => {
    (getAllExercises as jest.Mock).mockResolvedValueOnce([]);

    const { queryByText, getByTestId } = render(<ExercisesScreen />);

    await waitFor(() => {
      expect(getByTestId('exercise-search')).toBeTruthy();
      expect(queryByText('Bench Press')).toBeNull();
    });
  });

  it('filters exercises by name search', async () => {
    const { getByTestId, getByText, queryByText } = render(<ExercisesScreen />);

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
      expect(getByText('Squat')).toBeTruthy();
    });

    fireEvent.changeText(getByTestId('exercise-search'), 'Bench');

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
      expect(queryByText('Squat')).toBeNull();
    });
  });

  it('filters exercises by muscle group', async () => {
    const { getByTestId, getByText, queryByText } = render(<ExercisesScreen />);

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
      expect(getByText('Squat')).toBeTruthy();
    });

    fireEvent.changeText(getByTestId('exercise-search'), 'Chest');

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
      expect(queryByText('Squat')).toBeNull();
    });
  });

  it('opens history modal when exercise tapped', async () => {
    const { getByText, getAllByText } = render(<ExercisesScreen />);

    await waitFor(() => {
      expect(getByText('Bench Press')).toBeTruthy();
    });

    fireEvent.press(getByText('Bench Press'));

    // Modal should be visible - check for exercise name as title
    await waitFor(() => {
      // The modal title shows the exercise name
      const titles = getAllByText('Bench Press');
      expect(titles.length).toBeGreaterThan(1); // One in list, one in modal
    });
  });

  it('opens the custom exercise editor on long-press', async () => {
    const { getByText, getByTestId } = render(<ExercisesScreen />);

    await waitFor(() => {
      expect(getByText('Squat')).toBeTruthy();
    });

    fireEvent(getByText('Squat'), 'longPress');

    await waitFor(() => {
      expect(getByText('Edit Exercise')).toBeTruthy();
      expect(getByTestId('edit-exercise-name')).toBeTruthy();
    });
  });

  it('preserves description prose while changing a custom exercise to plate-loaded', async () => {
    (getAllExercises as jest.Mock).mockResolvedValueOnce([
      { id: 'ex2', name: 'Squat', type: 'weighted', muscle_groups: ['Quads'], training_goal: 'strength', description: 'Use controlled depth.\nEquipment: Free weights', created_at: new Date().toISOString(), user_id: 'user-1' },
    ]);
    const view = render(<ExercisesScreen />);
    fireEvent.press(await view.findByLabelText('Edit Squat'));
    expect(view.getByTestId('equipment-free_weights').props.accessibilityState.selected).toBe(true);
    fireEvent.press(view.getByTestId('equipment-plate_loaded'));
    fireEvent.press(view.getByText('Save'));
    await waitFor(() => expect(updateExercise).toHaveBeenCalledWith('ex2', expect.objectContaining({
      type: 'weighted', description: 'Use controlled depth.\nEquipment: Plate-loaded',
    })));
  });

  it('keeps shared exercise definitions read-only', async () => {
    const { findByText, queryByTestId } = render(<ExercisesScreen />);

    fireEvent(await findByText('Bench Press'), 'longPress');

    expect(queryByTestId('edit-exercise-name')).toBeNull();
  });

  it('shows a filtered empty state and clears the query', async () => {
    const { getByTestId, findByText, getByLabelText } = render(<ExercisesScreen />);
    await findByText('Bench Press');

    fireEvent.changeText(getByTestId('exercise-search'), 'not in catalog');
    await findByText('No matching exercises');
    fireEvent.press(getByLabelText('Clear search'));

    expect(await findByText('Bench Press')).toBeTruthy();
  });

  it('creates a standalone exercise from an unmatched search', async () => {
    const view = render(<ExercisesScreen />);
    await view.findByText('Bench Press');
    fireEvent.changeText(view.getByTestId('exercise-search'), 'Cable row');
    fireEvent.press(view.getByTestId('create-exercise-toggle'));
    expect(view.getByTestId('exercise-name-input').props.value).toBe('Cable row');
    fireEvent.press(view.getByTestId('muscle-Back'));
    fireEvent.press(view.getByTestId('save-exercise-btn'));
    await waitFor(() => expect(createExercise).toHaveBeenCalledTimes(1));
    expect(view.getByText('Cable row')).toBeTruthy();
  });
});
