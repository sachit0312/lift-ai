import React from 'react';
import { render } from '@testing-library/react-native';
import { createMockWorkoutSet } from '../../__tests__/helpers/factories';
import HistorySetTable from '../HistorySetTable';

describe('HistorySetTable', () => {
  it('aligns set type, effort, load and reps with one header', () => {
    const view = render(<HistorySetTable sets={[
      createMockWorkoutSet({ id: 'working', set_number: 1, weight: 135, reps: 8, rpe: 8 }),
      createMockWorkoutSet({ id: 'failure', set_number: 2, tag: 'failure', weight: 0, reps: 5, rpe: null }),
      createMockWorkoutSet({ id: 'missing', set_number: 3, weight: null, reps: null, rpe: null }),
    ]} />);

    for (const header of ['Set', 'RPE', 'Load', 'Reps']) expect(view.getByText(header)).toBeTruthy();
    expect(view.getByLabelText('Working set 1, RPE 8, 135 lb, 8 reps')).toBeTruthy();
    expect(view.getByLabelText('Failure set 2, RPE 10, 0 lb, 5 reps')).toBeTruthy();
    expect(view.getByLabelText('Working set 3, RPE not recorded, load not recorded, reps not recorded')).toBeTruthy();
  });

  it('distinguishes bodyweight from added load', () => {
    const view = render(<HistorySetTable bodyweight sets={[
      createMockWorkoutSet({ id: 'plain', weight: 0 }),
      createMockWorkoutSet({ id: 'added', set_number: 2, weight: 20 }),
    ]} />);
    expect(view.getByText('BW')).toBeTruthy();
    expect(view.getByText('+20 lb')).toBeTruthy();
    expect(view.getByLabelText('Working set 1, RPE not recorded, bodyweight, 10 reps')).toBeTruthy();
  });
});
