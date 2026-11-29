import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import ExerciseBlockItem from '../ExerciseBlockItem';
import type { ExerciseBlock } from '../../types/workout';
import { createMockExercise } from '../../__tests__/helpers/factories';

const block: ExerciseBlock = {
  exercise: createMockExercise({ id: 'exercise-1', name: 'Squat' }),
  sets: [{ id: 'set-1', exercise_id: 'exercise-1', set_number: 1, weight: '', reps: '', rpe: '', tag: 'working', is_completed: false, target_weight: 135, target_reps: 5, target_rpe: 8 }],
  lastTime: null, machineNotesExpanded: false, machineNotes: '', restSeconds: 90,
  restEnabled: true, coachTip: 'Brace before each rep.',
};

function setup(saveDefault = jest.fn().mockResolvedValue(undefined)) {
  const onSetChange = jest.fn();
  const onAdjustRest = jest.fn();
  const screen = render(<ExerciseBlockItem
    expanded onToggleExpanded={jest.fn()} block={block} blockIdx={0}
    blockErrorKey="" isPRSet={() => false} onAdjustRest={onAdjustRest}
    onSaveRestDefault={saveDefault} onCycleTag={jest.fn()} onDeleteSet={jest.fn()}
    onSetChange={onSetChange} onToggleComplete={jest.fn()} onAddSet={jest.fn()}
    onToggleMachineNotes={jest.fn()} onRemoveExercise={jest.fn()}
    onMachineNotesChange={jest.fn()} onExercisePress={jest.fn()}
  />);
  return { ...screen, onSetChange, onAdjustRest, saveDefault };
}

it('offers four RPE choices and sends the selected value', () => {
  const screen = setup();
  fireEvent.press(screen.getByTestId('rpe-0-0'), { nativeEvent: { pageX: 180, pageY: 300 } });
  expect(screen.getByTestId('rpe-choice-7')).toBeTruthy();
  expect(screen.getByTestId('rpe-choice-8')).toBeTruthy();
  expect(screen.getByTestId('rpe-choice-9')).toBeTruthy();
  fireEvent.press(screen.getByTestId('rpe-choice-10'));
  expect(screen.onSetChange).toHaveBeenCalledWith(0, 0, 'rpe', '10');
});

it('shows an existing failure set as RPE 10 and lets it be lowered', () => {
  const screen = render(<ExerciseBlockItem
    expanded onToggleExpanded={jest.fn()} block={{ ...block, sets: [{ ...block.sets[0], tag: 'failure', rpe: '' }] }} blockIdx={0}
    blockErrorKey="" isPRSet={() => false} onAdjustRest={jest.fn()}
    onSaveRestDefault={jest.fn()} onCycleTag={jest.fn()} onDeleteSet={jest.fn()}
    onSetChange={jest.fn()} onToggleComplete={jest.fn()} onAddSet={jest.fn()}
    onToggleMachineNotes={jest.fn()} onRemoveExercise={jest.fn()}
    onMachineNotesChange={jest.fn()} onExercisePress={jest.fn()}
  />);
  expect(screen.getByText('10')).toBeTruthy();
  fireEvent.press(screen.getByTestId('rpe-0-0'));
  expect(screen.getByTestId('rpe-choice-10')).toBeTruthy();
});

it('shows a retryable save action after adjusting rest', async () => {
  const saveDefault = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  const screen = setup(saveDefault);
  expect(screen.queryByTestId('save-rest-default-0')).toBeNull();
  fireEvent.press(screen.getByLabelText('Add 15 seconds to Squat rest'));
  expect(screen.onAdjustRest).toHaveBeenCalledWith(0, 15);
  await act(async () => { fireEvent.press(screen.getByTestId('save-rest-default-0')); });
  await waitFor(() => expect(screen.getByText('Save failed · Retry')).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByTestId('save-rest-default-0')); });
  await waitFor(() => expect(screen.queryByTestId('save-rest-default-0')).toBeNull());
  expect(saveDefault).toHaveBeenCalledTimes(2);
});
