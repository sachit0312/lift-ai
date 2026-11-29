import React, { useState, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Modal,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as Sentry from '@sentry/react-native';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout, chipStyles } from '../theme';
import { modalStyles } from '../theme/sharedStyles';
import { getAllExercises, updateExercise } from '../services/database';
import { fireAndForgetSync } from '../services/sync';
import { filterExercises } from '../utils/exerciseSearch';
import { MUSCLE_GROUPS } from '../constants/exercise';
import ExerciseEquipmentOptions from '../components/ExerciseEquipmentOptions';
import { descriptionWithEquipment, exerciseEquipmentLabel, exerciseTypeForEquipment, getExerciseEquipment, type EquipmentType } from '../utils/exerciseEquipment';
import ExerciseDetailModal from '../components/ExerciseDetailModal';
import ExerciseCreateModal from '../components/ExerciseCreateModal';
import type { Exercise, ExerciseWithNotes } from '../types/database';

export default function ExercisesScreen() {
  const [loading, setLoading] = useState(true);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [search, setSearch] = useState('');
  const [selectedExercise, setSelectedExercise] = useState<Exercise | null>(null);
  const [selectedTab, setSelectedTab] = useState<'details' | 'history'>('details');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [myExercisesOnly, setMyExercisesOnly] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const listRequest = useRef(0);

  // Edit modal state
  const [editExercise, setEditExercise] = useState<Exercise | null>(null);
  const [editName, setEditName] = useState('');
  const [editEquipment, setEditEquipment] = useState<EquipmentType>('free_weights');
  const [editMuscles, setEditMuscles] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const loadExercises = useCallback(async (refresh = false) => {
    const request = ++listRequest.current;
    setRefreshing(refresh);
    setLoadError(false);
    try {
      const all = await getAllExercises();
      if (request === listRequest.current) setExercises(all);
    } catch (error) {
      Sentry.captureException(error);
      if (request === listRequest.current) setLoadError(true);
    } finally {
      if (request === listRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void loadExercises();
    return () => { listRequest.current += 1; };
  }, [loadExercises]));

  const openEditModal = useCallback((exercise: Exercise) => {
    Keyboard.dismiss();
    setEditExercise(exercise);
    setEditName(exercise.name);
    setEditEquipment(getExerciseEquipment(exercise));
    setEditMuscles([...exercise.muscle_groups]);
  }, []);

  const closeEditModal = useCallback(() => {
    setEditExercise(null);
  }, []);

  const handleExerciseUpdated = useCallback((updated: ExerciseWithNotes) => {
    const { form_notes, machine_notes, ...exercise } = updated;
    setExercises(prev => prev.map(e => e.id === exercise.id ? exercise : e));
    setSelectedExercise(previous => previous?.id === exercise.id ? exercise : previous);
  }, []);

  const handleSaveEdit = useCallback(async () => {
    if (!editExercise || !editName.trim() || editMuscles.length === 0) return;
    setSaving(true);
    try {
      await updateExercise(editExercise.id, {
        name: editName.trim(),
        type: exerciseTypeForEquipment(editEquipment),
        muscle_groups: editMuscles,
        description: descriptionWithEquipment(editExercise.description, editEquipment),
      });
      fireAndForgetSync();
      await loadExercises();
      closeEditModal();
    } catch (error) {
      Sentry.captureException(error);
      Alert.alert('Error', 'Failed to save exercise. Please try again.');
    } finally {
      setSaving(false);
    }
  }, [editExercise, editName, editEquipment, editMuscles, closeEditModal, loadExercises]);

  const filtered = useMemo(() => filterExercises(myExercisesOnly ? exercises.filter(exercise => !!exercise.user_id) : exercises, search), [exercises, myExercisesOnly, search]);

  const openExercise = useCallback((exercise: Exercise, tab: 'details' | 'history' = 'details') => {
    Keyboard.dismiss();
    setSelectedTab(tab);
    setSelectedExercise(exercise);
  }, []);

  const renderExercise = useCallback(({ item }: { item: Exercise }) => {
    const type = exerciseEquipmentLabel(item);
    const muscles = item.muscle_groups.join(', ');
    return (
      <View style={styles.exerciseRow}>
        <TouchableOpacity style={styles.exerciseInfo} accessibilityRole="button"
          onPress={() => openExercise(item)}
          onLongPress={item.user_id ? () => openEditModal(item) : undefined}
          accessibilityLabel={`${item.name}, ${type}${muscles ? `, ${muscles}` : ''}`}>
          <Text style={styles.exerciseName}>{item.name}</Text>
          <Text style={styles.exerciseMeta}>{type}{muscles ? ` · ${muscles}` : ''}</Text>
        </TouchableOpacity>
        {item.user_id ? (
          <TouchableOpacity style={styles.rowAction} onPress={() => openEditModal(item)} accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`}>
            <Text style={styles.rowActionText}>Edit</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity style={styles.rowAction} onPress={() => openExercise(item, 'history')} accessibilityRole="button" accessibilityLabel={`View ${item.name} progress`}>
          <Ionicons name="trending-up-outline" size={19} color={colors.primary} />
        </TouchableOpacity>
      </View>
    );
  }, [openEditModal, openExercise]);

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <Text accessibilityRole="header" style={styles.title}>Exercises</Text>
          <TouchableOpacity style={styles.createButton} onPress={() => setShowCreateModal(true)} accessibilityRole="button" accessibilityLabel="Create exercise" testID="create-exercise-toggle">
            <Ionicons name="add" size={20} color={colors.background} />
            <Text style={styles.createButtonText}>Create</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.searchContainer}>
        <Ionicons name="search-outline" size={18} color={colors.textSecondary} />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          accessibilityLabel="Search exercises"
          placeholder="Search exercises"
          placeholderTextColor={colors.textSecondary}
          testID="exercise-search"
        />
        {search.length > 0 && (
          <TouchableOpacity
            style={styles.clearSearch}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            onPress={() => setSearch('')}
          >
            <Ionicons name="close" size={19} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.filterRow}>
        <TouchableOpacity style={[styles.filterButton, !myExercisesOnly && styles.filterButtonSelected]} onPress={() => setMyExercisesOnly(false)} accessibilityRole="button" accessibilityState={{ selected: !myExercisesOnly }}>
          <Text style={[styles.filterText, !myExercisesOnly && styles.filterTextSelected]}>All exercises</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.filterButton, myExercisesOnly && styles.filterButtonSelected]} onPress={() => setMyExercisesOnly(true)} accessibilityRole="button" accessibilityState={{ selected: myExercisesOnly }}>
          <Text style={[styles.filterText, myExercisesOnly && styles.filterTextSelected]}>Mine</Text>
        </TouchableOpacity>
        <Text style={styles.resultCount}>{filtered.length}</Text>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        renderItem={renderExercise}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadExercises(true)}
            tintColor={colors.primaryLight}
          />
        }
        ListHeaderComponent={loadError ? (
          <View style={styles.statusRow}>
            <Text style={styles.statusText}>
              {exercises.length > 0 ? 'Couldn’t refresh exercises.' : 'Couldn’t load exercises.'}
            </Text>
            <TouchableOpacity style={styles.retry} accessibilityRole="button" onPress={() => loadExercises(true)}>
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        ListEmptyComponent={loading ? (
          <ActivityIndicator style={styles.emptyState} color={colors.primaryLight} accessibilityLabel="Loading exercises" />
        ) : !loadError && !refreshing ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyText}>{search.trim() ? 'No matching exercises' : 'No Exercises Yet'}</Text>
            <Text style={styles.emptySubtext}>
              {search.trim() ? 'Try another name or muscle group.' : myExercisesOnly ? 'Create an exercise to make it yours.' : 'Create your first exercise to see it here.'}
            </Text>
          </View>
        ) : null}
      />

      <ExerciseDetailModal
        visible={!!selectedExercise}
        exercise={selectedExercise}
        onClose={() => setSelectedExercise(null)}
        onExerciseUpdated={handleExerciseUpdated}
        initialTab={selectedTab}
      />

      <ExerciseCreateModal
        visible={showCreateModal}
        initialName={search.trim() && filtered.length === 0 ? search.trim() : ''}
        onClose={() => setShowCreateModal(false)}
        onCreated={exercise => {
          setShowCreateModal(false);
          setSearch('');
          setMyExercisesOnly(false);
          setExercises(previous => [...previous, exercise].sort((a, b) => a.name.localeCompare(b.name)));
        }}
      />

      {/* Edit Exercise Modal */}
      <Modal visible={!!editExercise} transparent animationType="fade" onRequestClose={closeEditModal}>
        <KeyboardAvoidingView style={modalStyles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[modalStyles.card, { width: '90%', maxWidth: 400 }]}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={modalStyles.title}>Edit Exercise</Text>

              <Text style={styles.editLabel}>Name</Text>
              <TextInput
                style={modalStyles.input}
                value={editName}
                onChangeText={setEditName}
                placeholder="Exercise name"
                placeholderTextColor={colors.textMuted}
                testID="edit-exercise-name"
              />

              <Text style={styles.editLabel}>Equipment</Text>
              <ExerciseEquipmentOptions value={editEquipment} onChange={setEditEquipment} />

              <Text style={styles.editLabel}>Muscle Groups</Text>
              <View style={chipStyles.muscleGrid}>
                {MUSCLE_GROUPS.map((mg) => {
                  const selected = editMuscles.includes(mg);
                  return (
                    <TouchableOpacity
                      key={mg}
                      style={[chipStyles.muscleChip, selected && chipStyles.muscleChipSelected]}
                      onPress={() =>
                        setEditMuscles((prev) =>
                          selected ? prev.filter((m) => m !== mg) : [...prev, mg],
                        )
                      }
                    >
                      <Text style={[chipStyles.chipText, selected && styles.selectedOptionText]}>{mg}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

            </ScrollView>

            <View style={modalStyles.actions}>
              <TouchableOpacity style={modalStyles.cancelBtn} onPress={closeEditModal}>
                <Text style={modalStyles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[modalStyles.confirmBtn, { backgroundColor: colors.primary, opacity: (!editName.trim() || editMuscles.length === 0 || saving) ? 0.5 : 1 }]}
                onPress={handleSaveEdit}
                disabled={!editName.trim() || editMuscles.length === 0 || saving}
              >
                <Text style={modalStyles.confirmText}>{saving ? 'Saving...' : 'Save'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  selectedOptionText: { color: colors.background },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    paddingHorizontal: layout.screenPaddingH,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
  },
  headerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: {
    color: colors.text,
    fontSize: fontSize.title,
    fontWeight: fontWeight.medium,
  },
  createButton: { minHeight: layout.touchMin, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.md, borderRadius: borderRadius.md, backgroundColor: colors.primary },
  createButtonText: { color: colors.background, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  filterRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: layout.screenPaddingH, paddingBottom: spacing.sm, gap: spacing.sm },
  filterButton: { minHeight: layout.touchMin, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: borderRadius.md, borderWidth: 1, borderColor: colors.border },
  filterButtonSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  filterText: { color: colors.textSecondary, fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  filterTextSelected: { color: colors.background },
  resultCount: { color: colors.textSecondary, fontSize: fontSize.sm, marginLeft: 'auto' },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    marginHorizontal: layout.screenPaddingH,
    marginBottom: spacing.md,
    paddingLeft: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    minHeight: layout.inputHeight,
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    fontSize: fontSize.md,
    marginLeft: spacing.sm,
    minHeight: layout.touchMin,
    paddingRight: spacing.sm,
  },
  clearSearch: { minHeight: layout.touchMin, minWidth: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: layout.screenPaddingH,
    paddingBottom: 100,
  },
  emptyState: {
    marginTop: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  emptyText: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  emptySubtext: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
  },
  exerciseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    minHeight: layout.touchMin,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  exerciseInfo: {
    flex: 1,
    minHeight: layout.touchMin,
    justifyContent: 'center',
  },
  rowAction: { minWidth: layout.touchMin, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  rowActionText: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  exerciseName: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  exerciseMeta: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    marginTop: spacing.xs,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.surfaceLight,
    borderRadius: borderRadius.md,
  },
  statusText: { flex: 1, color: colors.text, fontSize: fontSize.sm },
  retry: { minHeight: layout.touchMin, minWidth: layout.touchMin, paddingHorizontal: spacing.sm, justifyContent: 'center' },
  retryText: { color: colors.primaryLight, fontWeight: fontWeight.semibold, fontSize: fontSize.sm },
  editLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
});
