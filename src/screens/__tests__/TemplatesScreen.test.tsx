import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

jest.mock('../../services/database', () => ({
  getAllTemplates: jest.fn().mockResolvedValue([]),
  createTemplate: jest.fn().mockResolvedValue({ id: 't1', name: 'Test Template' }),
  deleteTemplate: jest.fn().mockResolvedValue(undefined),
  getTemplateExerciseCountsBatch: jest.fn().mockResolvedValue(new Map()),
}));

jest.mock('../../services/sync', () => ({
  deleteTemplateFromSupabase: jest.fn().mockResolvedValue(undefined),
  fireAndForgetSync: jest.fn(),
}));

const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
  useFocusEffect: (cb: Function) => {
    const mockReact = require('react');
    mockReact.useEffect(() => { cb(); }, []);
  },
}));

import { createTemplate, deleteTemplate, getAllTemplates } from '../../services/database';
import { deleteTemplateFromSupabase } from '../../services/sync';
import TemplatesScreen from '../TemplatesScreen';

describe('TemplatesScreen', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders empty state when no templates', async () => {
    const { getByText } = render(<TemplatesScreen />);
    await waitFor(() => {
      expect(getByText('No routines yet')).toBeTruthy();
    });
  });

  it('renders template list', async () => {
    (getAllTemplates as jest.Mock).mockResolvedValue([
      { id: 't1', name: 'Push Day', created_at: '2025-01-01', updated_at: '2025-01-01' },
      { id: 't2', name: 'Pull Day', created_at: '2025-01-01', updated_at: '2025-01-01' },
    ]);

    const { getByText } = render(<TemplatesScreen />);
    await waitFor(() => {
      expect(getByText('Push Day')).toBeTruthy();
      expect(getByText('Pull Day')).toBeTruthy();
    });
  });

  it('renders FAB button', async () => {
    const { getByTestId } = render(<TemplatesScreen />);
    await waitFor(() => {
      expect(getByTestId('create-template-fab')).toBeTruthy();
    });
  });

  it('keeps the create input outside accessible backdrop buttons with one dim layer', async () => {
    (getAllTemplates as jest.Mock).mockResolvedValue([]);
    const view = render(<TemplatesScreen />);
    await view.findByText('No routines yet');
    fireEvent.press(view.getByTestId('create-template-fab'));
    const input = view.getByTestId('template-name-input');
    expect(input.props.accessibilityLabel).toBe('Routine name');
    let ancestor = input.parent;
    while (ancestor) {
      expect(ancestor.props.accessible).not.toBe(true);
      ancestor = ancestor.parent;
    }
    const backdrop = view.getByTestId('create-routine-backdrop');
    expect(backdrop.props.accessible).toBe(false);
    expect(StyleSheet.flatten(backdrop.props.style).backgroundColor).toBeUndefined();
    fireEvent.press(backdrop);
    expect(view.queryByTestId('template-name-input')).toBeNull();
    expect(createTemplate).not.toHaveBeenCalled();
  });

  it('searches routines and keeps creation canceled when the form is dismissed', async () => {
    (getAllTemplates as jest.Mock).mockResolvedValue([
      { id: 't1', name: 'Push Day', created_at: '2025-01-01', updated_at: '2025-01-01' },
      { id: 't2', name: 'Pull Day', created_at: '2025-01-01', updated_at: '2025-01-01' },
    ]);
    const view = render(<TemplatesScreen />);
    await view.findByText('Push Day');
    fireEvent.changeText(view.getByTestId('template-search'), 'push');
    expect(view.getByText('Push Day')).toBeTruthy();
    expect(view.queryByText('Pull Day')).toBeNull();
    fireEvent.press(view.getByTestId('create-template-fab'));
    fireEvent.press(view.getByText('Cancel'));
    expect(createTemplate).not.toHaveBeenCalled();
  });

  it('keeps the name available after a failed create and retries once', async () => {
    (createTemplate as jest.Mock).mockRejectedValueOnce(new Error('SQLite busy'));
    const view = render(<TemplatesScreen />);
    fireEvent.press(view.getByTestId('create-template-fab'));
    fireEvent.changeText(view.getByTestId('template-name-input'), 'Upper body');
    await act(async () => { fireEvent.press(view.getByTestId('template-create-btn')); });
    expect(view.getByTestId('template-name-input').props.value).toBe('Upper body');
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('template-create-btn')); });
    expect(createTemplate).toHaveBeenCalledTimes(2);
    expect(mockNavigate).toHaveBeenCalledWith('TemplateDetail', { templateId: 't1', templateName: 'Test Template' });
  });

  it('calls deleteTemplateFromSupabase when deleting a template', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert');

    (getAllTemplates as jest.Mock).mockResolvedValue([
      { id: 't1', name: 'Push Day', created_at: '2025-01-01', updated_at: '2025-01-01' },
    ]);

    const { getByText } = render(<TemplatesScreen />);
    await waitFor(() => {
      expect(getByText('Push Day')).toBeTruthy();
    });

    // Long-press to trigger delete alert
    await act(async () => {
      fireEvent(getByText('Push Day'), 'longPress');
    });

    // Press the "Delete" button in the alert
    const alertCall = alertSpy.mock.calls[0];
    const buttons = alertCall[2] as any[];
    const deleteButton = buttons.find((btn: any) => btn.text === 'Delete');
    await act(async () => {
      deleteButton.onPress();
    });

    expect(deleteTemplateFromSupabase).toHaveBeenCalledWith('t1');

    alertSpy.mockRestore();
  });

  it('preserves the cloud template when the local deletion fails', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert');
    (deleteTemplate as jest.Mock).mockRejectedValueOnce(new Error('Local deletion failed'));
    (getAllTemplates as jest.Mock).mockResolvedValueOnce([
      { id: 't1', name: 'Push Day', created_at: '2025-01-01', updated_at: '2025-01-01' },
    ]);
    const { findByText } = render(<TemplatesScreen />);

    fireEvent(await findByText('Push Day'), 'longPress');
    const confirm = alertSpy.mock.calls[0][2]?.find(button => button.text === 'Delete');
    await act(async () => { confirm?.onPress?.(); });

    expect(deleteTemplate).toHaveBeenCalledWith('t1');
    expect(deleteTemplateFromSupabase).not.toHaveBeenCalled();
    expect(await findByText('Push Day')).toBeTruthy();
    alertSpy.mockRestore();
  });
});
