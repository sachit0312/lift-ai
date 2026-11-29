import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  ScrollView,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Sentry from '@sentry/react-native';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout, modalStyles } from '../theme';
import { exerciseTypeColor } from '../utils/exerciseTypeColor';
import { exerciseEquipmentLabel } from '../utils/exerciseEquipment';
import {
  updateExerciseFormNotes,
  updateExerciseMachineNotes,
  getUserExerciseNotes,
} from '../services/database';
import { fireAndForgetSync } from '../services/sync';
// Lazy: ExerciseHistoryContent pulls react-native-chart-kit (+ react-native-svg).
// Loading at mount would parse those into every modal-opening tab. Defer until
// the user activates the History tab inside the modal.
const ExerciseHistoryContent = React.lazy(() => import('./ExerciseHistoryContent'));
import type { Exercise, ExerciseNotes, ExerciseWithNotes } from '../types/database';

type NoteField = 'form_notes' | 'machine_notes';
type PendingNoteWrite = { exercise: Exercise; field: NoteField; value: string; revision: number };

const noteKey = (exerciseId: string, field: NoteField) => `${exerciseId}:${field}`;

interface Props {
  visible: boolean;
  exercise: Exercise | null;
  onClose: () => void;
  onExerciseUpdated?: (exercise: ExerciseWithNotes) => void;
  initialTab?: 'details' | 'history';
}

export default function ExerciseDetailModal({ visible, exercise, onClose, onExerciseUpdated, initialTab = 'details' }: Props) {
  const [formNotes, setFormNotes] = useState('');
  const [machineNotes, setMachineNotes] = useState('');
  const [activeTab, setActiveTab] = useState<'details' | 'history'>('details');
  const [historyExerciseId, setHistoryExerciseId] = useState<string | null>(null);
  const [loadedExerciseId, setLoadedExerciseId] = useState<string | null>(null);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesLoadError, setNotesLoadError] = useState(false);
  const [notesLoadAttempt, setNotesLoadAttempt] = useState(0);
  const [failedWrites, setFailedWrites] = useState<PendingNoteWrite[]>([]);
  const [closing, setClosing] = useState(false);

  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const pendingWritesRef = useRef<Map<string, PendingNoteWrite>>(new Map());
  const failedWritesRef = useRef<Map<string, PendingNoteWrite>>(new Map());
  const latestRevisionRef = useRef<Map<string, number>>(new Map());
  const notesByExerciseRef = useRef<Map<string, ExerciseNotes>>(new Map());
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const loadGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const closeInFlightRef = useRef(false);
  const alertedFailureKeysRef = useRef<Set<string>>(new Set());
  const exerciseRef = useRef(exercise);
  exerciseRef.current = exercise;
  const onExerciseUpdatedRef = useRef(onExerciseUpdated);
  onExerciseUpdatedRef.current = onExerciseUpdated;

  function publishFailures() {
    if (mountedRef.current) setFailedWrites([...failedWritesRef.current.values()]);
  }

  function enqueueWrite(write: PendingNoteWrite) {
    const key = noteKey(write.exercise.id, write.field);
    if (pendingWritesRef.current.get(key)?.revision !== write.revision) return;
    pendingWritesRef.current.delete(key);
    const save = writeQueueRef.current.then(async () => {
      try {
        const value = write.value || null;
        if (write.field === 'form_notes') await updateExerciseFormNotes(write.exercise.id, value);
        else await updateExerciseMachineNotes(write.exercise.id, value);
        fireAndForgetSync();
        const hadFailure = failedWritesRef.current.delete(key);
        alertedFailureKeysRef.current.delete(key);
        if (hadFailure) publishFailures();
        // A later keystroke may already be queued. Do not report this older
        // value as current, even though its write completed successfully.
        if (latestRevisionRef.current.get(key) === write.revision) {
          const notes = { ...(notesByExerciseRef.current.get(write.exercise.id) ?? { form_notes: null, machine_notes: null }), [write.field]: value };
          notesByExerciseRef.current.set(write.exercise.id, notes);
          if (mountedRef.current) onExerciseUpdatedRef.current?.({ ...write.exercise, ...notes });
        }
      } catch (error) {
        if (__DEV__) console.error(`updateExercise${write.field === 'form_notes' ? 'Form' : 'Machine'}Notes failed`, error);
        Sentry.captureException(error);
        if (latestRevisionRef.current.get(key) === write.revision) {
          if (!pendingWritesRef.current.has(key)) pendingWritesRef.current.set(key, write);
          failedWritesRef.current.set(key, write);
          publishFailures();
          if (!alertedFailureKeysRef.current.has(key)) {
            alertedFailureKeysRef.current.add(key);
            Alert.alert('Note not saved', `Couldn’t save notes for ${write.exercise.name}. Retry before closing.`);
          }
        }
      }
    });
    // Keep the chain live after a failed write. Every error is handled above.
    writeQueueRef.current = save.catch(error => { Sentry.captureException(error); });
  }

  async function flushPending(): Promise<boolean> {
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
    for (const write of [...pendingWritesRef.current.values()]) enqueueWrite(write);
    await writeQueueRef.current;
    return pendingWritesRef.current.size === 0 && failedWritesRef.current.size === 0;
  }

  function scheduleWrite(field: NoteField, value: string) {
    const currentExercise = exerciseRef.current;
    if (!currentExercise || loadedExerciseId !== currentExercise.id || notesLoading || notesLoadError || closing) return;
    const key = noteKey(currentExercise.id, field);
    const revision = (latestRevisionRef.current.get(key) ?? 0) + 1;
    latestRevisionRef.current.set(key, revision);
    const write = { exercise: currentExercise, field, value, revision };
    pendingWritesRef.current.set(key, write);
    if (failedWritesRef.current.delete(key)) publishFailures();
    const oldTimer = timersRef.current.get(key);
    if (oldTimer) clearTimeout(oldTimer);
    timersRef.current.set(key, setTimeout(() => {
      timersRef.current.delete(key);
      enqueueWrite(write);
    }, 500));
  }

  useEffect(() => {
    setActiveTab(initialTab);
    setHistoryExerciseId(initialTab === 'history' && visible && exercise ? exercise.id : null);
    const generation = ++loadGenerationRef.current;
    setLoadedExerciseId(null);
    setFormNotes('');
    setMachineNotes('');
    setNotesLoadError(false);
    setNotesLoading(!!visible && !!exercise);
    if (!visible || !exercise) return () => { loadGenerationRef.current += 1; };
    writeQueueRef.current.then(() => getUserExerciseNotes(exercise.id)).then(n => {
      if (generation !== loadGenerationRef.current || exerciseRef.current?.id !== exercise.id) return;
      const notes = n ?? { form_notes: null, machine_notes: null };
      notesByExerciseRef.current.set(exercise.id, notes);
      setFormNotes(notes.form_notes ?? '');
      setMachineNotes(notes.machine_notes ?? '');
      setLoadedExerciseId(exercise.id);
      setNotesLoading(false);
    }).catch(e => {
      if (generation !== loadGenerationRef.current || exerciseRef.current?.id !== exercise.id) return;
      if (__DEV__) console.error('getUserExerciseNotes failed', e);
      Sentry.captureException(e);
      setNotesLoadError(true);
      setNotesLoading(false);
    });
    return () => {
      loadGenerationRef.current += 1;
      void flushPending().catch(error => Sentry.captureException(error));
    };
  }, [visible, exercise?.id, initialTab, notesLoadAttempt]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      void flushPending().catch(error => Sentry.captureException(error));
    };
  }, []);

  const handleFormNotesChange = (text: string) => {
    if (!exerciseRef.current || loadedExerciseId !== exerciseRef.current.id || notesLoading || notesLoadError || closing) return;
    setFormNotes(text);
    scheduleWrite('form_notes', text);
  };

  const handleMachineNotesChange = (text: string) => {
    if (!exerciseRef.current || loadedExerciseId !== exerciseRef.current.id || notesLoading || notesLoadError || closing) return;
    setMachineNotes(text);
    scheduleWrite('machine_notes', text);
  };

  const handleClose = useCallback(async () => {
    if (closeInFlightRef.current) return;
    closeInFlightRef.current = true;
    setClosing(true);
    try {
      const saved = await flushPending();
      if (!mountedRef.current) return;
      if (saved) onClose();
      else setActiveTab('details');
    } finally {
      closeInFlightRef.current = false;
      if (mountedRef.current) setClosing(false);
    }
  }, [onClose]);

  if (!exercise) return null;

  const typeColor = exerciseTypeColor(exercise.type);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={handleClose}>
      <View style={styles.overlay}>
        <View style={[modalStyles.card, styles.container]}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerInfo}>
              <Text style={styles.exerciseName}>{exercise.name}</Text>
              <View style={styles.badgeRow}>
                <View style={[styles.typeBadge, { backgroundColor: typeColor }]}>
                  <Text style={styles.typeBadgeText}>{exerciseEquipmentLabel(exercise)}</Text>
                </View>
                {exercise.muscle_groups.length > 0 && (
                  <Text style={styles.muscleText}>
                    {exercise.muscle_groups.join(', ')}
                  </Text>
                )}
              </View>
            </View>
            <TouchableOpacity
              onPress={handleClose}
              disabled={closing}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close exercise"
              accessibilityState={{ busy: closing, disabled: closing }}
              testID="close-exercise-btn"
            >
              {closing ? <ActivityIndicator color={colors.primary} /> : <Ionicons name="close" size={24} color={colors.text} />}
            </TouchableOpacity>
          </View>

          {/* Tab bar */}
          <View style={styles.tabBar}>
            <TouchableOpacity
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab === 'details' }}
              style={[styles.tab, activeTab === 'details' && styles.tabActive]}
              onPress={() => setActiveTab('details')}
              testID="tab-details"
            >
              <Text style={[styles.tabText, activeTab === 'details' && styles.tabTextActive]}>Details</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab === 'history' }}
              style={[styles.tab, activeTab === 'history' && styles.tabActive]}
              onPress={() => {
                setHistoryExerciseId(exercise.id);
                setActiveTab('history');
              }}
              testID="tab-history"
            >
              <Text style={[styles.tabText, activeTab === 'history' && styles.tabTextActive]}>Progress</Text>
            </TouchableOpacity>
          </View>

          {/* Details tab — always mounted to preserve note editing state */}
          <View style={activeTab !== 'details' ? styles.hiddenTab : styles.visibleTab}>
              <ScrollView style={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                {notesLoading && <ActivityIndicator style={styles.notesLoading} color={colors.primary} accessibilityLabel="Loading exercise notes" />}
                {/* Form Notes */}
                {notesLoadError && (
                  <View style={styles.loadErrorBanner}>
                    <Ionicons name="warning-outline" size={14} color={colors.error} />
                    <Text style={styles.loadErrorText}>Couldn’t load saved notes. Retry before editing.</Text>
                    <TouchableOpacity style={styles.retryButton} onPress={() => setNotesLoadAttempt(attempt => attempt + 1)} accessibilityRole="button" accessibilityLabel="Retry loading exercise notes" testID="retry-load-exercise-notes-btn">
                      <Text style={styles.retryText}>Retry</Text>
                    </TouchableOpacity>
                  </View>
                )}
                {failedWrites.length > 0 && (
                  <View style={styles.loadErrorBanner}>
                    <Text style={styles.loadErrorText}>
                      {`Couldn’t save notes for ${[...new Set(failedWrites.map(write => write.exercise.name))].join(', ')}.`}
                    </Text>
                    <TouchableOpacity
                      style={styles.retryButton}
                      onPress={() => { void flushPending().catch(error => Sentry.captureException(error)); }}
                      accessibilityRole="button"
                      accessibilityLabel="Retry saving exercise notes"
                      testID="retry-exercise-notes-btn"
                    >
                      <Text style={styles.retryText}>Retry</Text>
                    </TouchableOpacity>
                  </View>
                )}
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionTitle}>Form Notes</Text>
                    <View style={styles.syncBadge}>
                      <Ionicons name="sync-outline" size={10} color={colors.primary} />
                      <Text style={styles.syncBadgeText}>Synced with coach</Text>
                    </View>
                  </View>
                  <TextInput
                    style={styles.notesInput}
                    multiline
                    editable={!notesLoading && !notesLoadError && !closing && loadedExerciseId === exercise.id}
                    value={loadedExerciseId === exercise.id ? formNotes : ''}
                    onChangeText={handleFormNotesChange}
                    placeholder="Grip width, foot position, cues..."
                    placeholderTextColor={colors.textMuted}
                    testID="form-notes-input"
                  />
                </View>

                {/* Machine Notes */}
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionTitle}>Machine Settings</Text>
                    <View style={styles.privateBadge}>
                      <Ionicons name="lock-closed" size={10} color={colors.textMuted} />
                      <Text style={styles.privateBadgeText}>Private</Text>
                    </View>
                  </View>
                  <TextInput
                    style={styles.notesInput}
                    multiline
                    editable={!notesLoading && !notesLoadError && !closing && loadedExerciseId === exercise.id}
                    value={loadedExerciseId === exercise.id ? machineNotes : ''}
                    onChangeText={handleMachineNotesChange}
                    placeholder="Seat position, attachments, pin settings..."
                    placeholderTextColor={colors.textMuted}
                    testID="machine-notes-input"
                  />
                </View>

                <View style={{ height: spacing.xl }} />
              </ScrollView>
          </View>

          {/* Keep History mounted after the first visit to avoid a re-fetch on tab switch. */}
          {visible && historyExerciseId === exercise.id && (
            <View style={activeTab !== 'history' ? styles.hiddenTab : styles.visibleTab}>
              <Suspense fallback={
                <View style={styles.historyFallback}>
                  <ActivityIndicator color={colors.primary} />
                </View>
              }>
                <ExerciseHistoryContent exercise={exercise} />
              </Suspense>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  container: {
    width: '100%',
    maxWidth: '100%',
    borderRadius: 0,
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    height: '85%',
    paddingBottom: spacing.xl,
    backgroundColor: colors.background,
    borderWidth: 0,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerInfo: {
    flex: 1,
    marginRight: spacing.md,
  },
  exerciseName: {
    color: colors.text,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xs,
    gap: spacing.sm,
  },
  typeBadge: {
    borderRadius: borderRadius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  typeBadgeText: {
    color: colors.white,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
    textTransform: 'capitalize',
  },
  muscleText: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
  },
  closeButton: {
    minWidth: layout.touchMin,
    minHeight: layout.touchMin,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  tab: {
    flex: 1,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: layout.touchMin,
  },
  tabActive: {
    borderBottomWidth: 2,
    borderBottomColor: colors.primary,
  },
  tabText: {
    color: colors.textMuted,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  tabTextActive: {
    color: colors.primary,
  },
  visibleTab: {
    flex: 1,
  },
  hiddenTab: {
    height: 0,
    overflow: 'hidden',
  },
  body: {
    paddingHorizontal: spacing.md,
  },
  section: {
    marginTop: spacing.lg,
  },
  loadErrorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.md,
    padding: spacing.sm,
    borderRadius: borderRadius.md,
    backgroundColor: colors.errorBg,
  },
  loadErrorText: {
    flex: 1,
    color: colors.error,
    fontSize: fontSize.xs,
  },
  notesLoading: { marginTop: spacing.lg },
  retryButton: { minWidth: layout.touchMin, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  syncBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    backgroundColor: colors.primaryMuted,
    borderRadius: borderRadius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  syncBadgeText: {
    color: colors.primary,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  privateBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    backgroundColor: colors.surfaceLight,
    borderRadius: borderRadius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  privateBadgeText: {
    color: colors.textMuted,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  notesInput: {
    backgroundColor: colors.surface,
    color: colors.text,
    fontSize: fontSize.sm,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    minHeight: 80,
    textAlignVertical: 'top',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  historyFallback: {
    paddingVertical: spacing.xl,
    alignItems: 'center',
  },
});
