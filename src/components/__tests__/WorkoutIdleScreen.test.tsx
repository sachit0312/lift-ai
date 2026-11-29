import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { createMockExercise, createMockUpcomingWorkout } from '../../__tests__/helpers/factories';
import WorkoutIdleScreen from '../WorkoutIdleScreen';

it('shows the planned exercise breakdown and supports starting either workout', () => {
  const onStartUpcoming = jest.fn();
  const onStartEmpty = jest.fn();
  const upcomingWorkout = createMockUpcomingWorkout({
    workout: { notes: 'Keep the first set light.' },
    exercises: [{
      exercise: createMockExercise({ name: 'Bench Press' }),
      sets: [{ tag: 'warmup' }, { tag: 'working' }, { tag: 'working' }, { tag: 'drop' }],
    }],
  });
  const { getByText, getByTestId } = render(
    <WorkoutIdleScreen
      templates={[]}
      upcomingWorkout={upcomingWorkout}
      onStartUpcoming={onStartUpcoming}
      onStartEmpty={onStartEmpty}
      onStartTemplate={jest.fn()}
      startingTemplateId={null}
      lastPerformed={{}}
    />,
  );

  expect(getByText('Bench Press')).toBeTruthy();
  expect(getByText('1 warm-up · 2 working · 1 drop')).toBeTruthy();
  fireEvent.press(getByTestId('start-upcoming-workout'));
  fireEvent.press(getByTestId('start-empty-workout'));
  expect(onStartUpcoming).toHaveBeenCalledTimes(1);
  expect(onStartEmpty).toHaveBeenCalledTimes(1);
});
