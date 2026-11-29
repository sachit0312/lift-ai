import React, { useState, useRef, useEffect } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, ScrollView,
  StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Sentry from '@sentry/react-native';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from '../theme';
import { MUSCLE_GROUPS } from '../constants/exercise';
import ExerciseEquipmentOptions from './ExerciseEquipmentOptions';
import { descriptionWithEquipment, exerciseTypeForEquipment, getExerciseEquipment, type EquipmentType } from '../utils/exerciseEquipment';
import { createExercise, upsertExerciseNote } from '../services/database';
import { fireAndForgetSync } from '../services/sync';
import type { Exercise } from '../types/database';

interface Props {
  visible: boolean;
  initialName?: string;
  onClose: () => void;
  onCreated: (exercise: Exercise) => void;
}

export default function ExerciseCreateModal({ visible, initialName = '', onClose, onCreated }: Props) {
  const [name, setName] = useState('');
  const [equipment, setEquipment] = useState<EquipmentType>('free_weights');
  const [muscles, setMuscles] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const equipmentTouchedRef = useRef(false);
  const createdExerciseRef = useRef<Exercise | null>(null);

  useEffect(() => {
    if (visible && !createdExerciseRef.current) {
      setName(initialName);
      if (!equipmentTouchedRef.current) setEquipment(getExerciseEquipment({ name: initialName, type: 'weighted', description: '' }));
    }
  }, [visible, initialName]);

  const close = () => {
    if (savingRef.current) return;
    setName('');
    setEquipment('free_weights');
    equipmentTouchedRef.current = false;
    setMuscles([]);
    setNotes('');
    setError('');
    const created = createdExerciseRef.current;
    createdExerciseRef.current = null;
    if (created) onCreated(created);
    else onClose();
  };

  const save = async () => {
    if (savingRef.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter an exercise name.');
      return;
    }
    if (muscles.length === 0) {
      setError('Choose at least one muscle group.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const exercise = createdExerciseRef.current ?? await createExercise({
        name: trimmed,
        type: exerciseTypeForEquipment(equipment),
        muscle_groups: muscles,
        training_goal: 'hypertrophy',
        description: descriptionWithEquipment('', equipment),
      });
      createdExerciseRef.current = exercise;
      try {
        if (notes.trim()) await upsertExerciseNote(exercise.id, 'form_notes', notes.trim());
      } finally {
        fireAndForgetSync();
      }
      setName('');
      setEquipment('free_weights');
      equipmentTouchedRef.current = false;
      setMuscles([]);
      setNotes('');
      createdExerciseRef.current = null;
      onCreated(exercise);
    } catch (cause) {
      Sentry.captureException(cause);
      Alert.alert(
        createdExerciseRef.current ? 'Exercise created' : 'Couldn’t create exercise',
        createdExerciseRef.current
          ? 'Its form notes did not save. Try again, or close to keep the exercise without notes.'
          : 'Your exercise was not saved. Try again.',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close} testID="create-exercise-modal">
      <SafeAreaView style={styles.container}>
        <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.header}>
            <TouchableOpacity style={styles.close} onPress={close} disabled={saving} accessibilityRole="button" accessibilityLabel="Close create exercise">
              <Ionicons name="close" size={23} color={colors.text} />
            </TouchableOpacity>
            <Text accessibilityRole="header" style={styles.title}>New exercise</Text>
          </View>
          <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
            <Text style={styles.lead}>Give it a name you’ll recognize in your routines and history.</Text>
            <Text style={styles.label}>Name</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={value => {
                setName(value);
                if (!equipmentTouchedRef.current) setEquipment(getExerciseEquipment({ name: value, type: 'weighted', description: '' }));
                setError('');
              }}
              editable={!createdExerciseRef.current}
              maxLength={60}
              autoCorrect={false}
              placeholder="e.g. Incline dumbbell press"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="Exercise name"
              testID="exercise-name-input"
            />
            <Text style={styles.label}>Equipment</Text>
            <ExerciseEquipmentOptions value={equipment} onChange={value => { equipmentTouchedRef.current = true; setEquipment(value); }} disabled={!!createdExerciseRef.current} />
            <Text style={styles.label}>Muscle groups</Text>
            <View style={styles.options}>
              {MUSCLE_GROUPS.map(muscle => {
                const selected = muscles.includes(muscle);
                return (
                  <TouchableOpacity
                    key={muscle}
                    style={[styles.option, selected && styles.optionSelected, createdExerciseRef.current && styles.lockedOption]}
                    onPress={() => { setMuscles(current => selected ? current.filter(item => item !== muscle) : [...current, muscle]); setError(''); }}
                    disabled={!!createdExerciseRef.current}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected, disabled: !!createdExerciseRef.current }}
                    testID={`muscle-${muscle}`}
                  >
                    <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{muscle}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={styles.label}>Form notes <Text style={styles.optional}>optional</Text></Text>
            <TextInput
              style={[styles.input, styles.notes]}
              value={notes}
              onChangeText={setNotes}
              placeholder="Setup and technique cues"
              placeholderTextColor={colors.textMuted}
              multiline
              accessibilityLabel="Form notes"
              testID="exercise-notes-input"
            />
            {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          </ScrollView>
          <View style={styles.footer}>
            <TouchableOpacity style={[styles.save, saving && styles.disabled]} onPress={() => void save()} disabled={saving} accessibilityRole="button" testID="save-exercise-btn">
              {saving ? <ActivityIndicator color={colors.background} /> : null}
              <Text style={styles.saveText}>{saving ? 'Saving…' : 'Create exercise'}</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  keyboard: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: layout.screenPaddingH, paddingTop: spacing.md, paddingBottom: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  close: { width: layout.touchMin, height: layout.touchMin, justifyContent: 'center' },
  title: { color: colors.text, fontSize: fontSize.xl, fontWeight: fontWeight.semibold },
  form: { paddingHorizontal: layout.screenPaddingH, paddingTop: spacing.lg, paddingBottom: spacing.xxl },
  lead: { color: colors.textSecondary, fontSize: fontSize.md, lineHeight: 22, marginBottom: spacing.lg },
  label: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold, marginBottom: spacing.sm, marginTop: spacing.lg },
  optional: { color: colors.textSecondary, fontWeight: fontWeight.regular },
  input: { minHeight: layout.inputHeight, borderWidth: 1, borderColor: colors.border, borderRadius: borderRadius.md, backgroundColor: colors.surface, color: colors.text, fontSize: fontSize.md, paddingHorizontal: spacing.md },
  notes: { minHeight: 88, paddingTop: spacing.md, textAlignVertical: 'top' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  option: { minHeight: layout.touchMin, justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: borderRadius.md, paddingHorizontal: spacing.md, backgroundColor: colors.surface },
  optionSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  lockedOption: { opacity: 0.7 },
  optionText: { color: colors.text, fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  optionTextSelected: { color: colors.background },
  error: { color: colors.error, fontSize: fontSize.sm, marginTop: spacing.md },
  footer: { padding: spacing.md, paddingBottom: spacing.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.surface },
  save: { minHeight: layout.buttonHeight, borderRadius: borderRadius.md, backgroundColor: colors.primary, flexDirection: 'row', gap: spacing.sm, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.6 },
  saveText: { color: colors.background, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
});
