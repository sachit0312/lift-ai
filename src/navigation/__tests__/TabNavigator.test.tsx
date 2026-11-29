import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import { NavigationContainer } from '@react-navigation/native';

// Mock all screen components as lightweight placeholders
jest.mock('../../screens/WorkoutScreen', () => {
  const { Text } = require('react-native');
  return ({ onOpenAccount, onOpenRoutines }: { onOpenAccount: () => void; onOpenRoutines: () => void }) => <>
    <Text>WorkoutContent</Text>
    <Text onPress={onOpenAccount}>Account shortcut</Text>
    <Text onPress={onOpenRoutines}>Manage routines</Text>
  </>;
});
jest.mock('../../screens/TemplatesScreen', () => {
  const { Text } = require('react-native');
  return () => <Text>TemplatesContent</Text>;
});
jest.mock('../../screens/TemplateDetailScreen', () => {
  const { Text } = require('react-native');
  return () => <Text>TemplateDetailContent</Text>;
});
jest.mock('../../screens/ExercisePickerScreen', () => {
  const { Text } = require('react-native');
  return () => <Text>ExercisePickerContent</Text>;
});
// Lazy-loaded tabs need `{ __esModule: true, default: ... }` so React.lazy resolves them.
jest.mock('../../screens/HistoryScreen', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: () => <Text>HistoryContent</Text> };
});
jest.mock('../../screens/ProfileScreen', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: () => <Text>ProfileContent</Text> };
});
jest.mock('../../screens/ExercisesScreen', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: () => <Text>ExercisesContent</Text> };
});

import TabNavigator from '../TabNavigator';

const renderTabNavigator = () =>
  render(
    <NavigationContainer>
      <TabNavigator />
    </NavigationContainer>
  );

describe('TabNavigator', () => {
  it('renders the three primary tab labels', () => {
    const { getByText } = renderTabNavigator();

    expect(getByText('Train')).toBeTruthy();
    expect(getByText('Exercises')).toBeTruthy();
    expect(getByText('Progress')).toBeTruthy();
    expect(getByText('Account shortcut')).toBeTruthy();
  });

  it('defaults to Workout tab', () => {
    const { getByText } = renderTabNavigator();

    expect(getByText('WorkoutContent')).toBeTruthy();
  });

  it('opens routines from Train', async () => {
    const { getByText } = renderTabNavigator();

    fireEvent.press(getByText('Manage routines'));

    await waitFor(() => {
      expect(getByText('TemplatesContent')).toBeTruthy();
    });
  });

  it('switches to Exercises tab on press', async () => {
    const { getByText } = renderTabNavigator();

    await act(async () => {
      fireEvent.press(getByText('Exercises'));
    });

    await waitFor(() => {
      expect(getByText('ExercisesContent')).toBeTruthy();
    });
  });

  it('switches to History tab on press', async () => {
    const { getByText } = renderTabNavigator();

    await act(async () => {
      fireEvent.press(getByText('Progress'));
    });

    await waitFor(() => {
      expect(getByText('HistoryContent')).toBeTruthy();
    });
  });

  it('opens the account from Train', async () => {
    const { getByText } = renderTabNavigator();

    await act(async () => {
      fireEvent.press(getByText('Account shortcut'));
    });

    await waitFor(() => {
      expect(getByText('ProfileContent')).toBeTruthy();
    });
  });
});
