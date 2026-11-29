import React, { useState, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, RefreshControl, TextInput, ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as Sentry from '@sentry/react-native';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from '../theme';
import { getWorkoutHistory, getWorkoutSets, getAllExercises } from '../services/database';
import { formatDuration, formatDate } from '../utils/format';
import { loggedRpe, setTypeNames } from '../utils/setTagUtils';
import HistorySetMarker from '../components/HistorySetMarker';
import ExerciseDetailModal from '../components/ExerciseDetailModal';
import ExerciseHistoryContent from '../components/ExerciseHistoryContent';
import type { Workout, WorkoutSet, Exercise } from '../types/database';

type Expansion =
  | { id: string; status: 'loading' | 'error' }
  | { id: string; status: 'ready'; groups: Map<string, WorkoutSet[]> };

const PAGE_SIZE = 100;

export default function HistoryScreen() {
  const [view, setView] = useState<'progress' | 'journal'>('progress');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedExerciseId, setSelectedExerciseId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [exerciseMap, setExerciseMap] = useState(() => new Map<string, Exercise>());
  const [expansion, setExpansion] = useState<Expansion | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [historyModalExercise, setHistoryModalExercise] = useState<Exercise | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const expandedId = useRef<string | null>(null);

  const loadHistory = useCallback(async (refresh = false) => {
    const request = ++listRequest.current;
    setLoadingOlder(false);
    setRefreshing(refresh);
    setLoadError(false);
    try {
      const [history, exercises] = await Promise.all([getWorkoutHistory(PAGE_SIZE + 1), getAllExercises()]);
      if (request !== listRequest.current) return;
      let recentExerciseId: string | undefined;
      const availableExerciseIds = new Set(exercises.map(exercise => exercise.id));
      for (const workout of history.slice(0, 5)) {
        try {
          const recentSets = await getWorkoutSets(workout.id);
          recentExerciseId = recentSets.find(set => set.is_completed && set.tag !== 'warmup' && availableExerciseIds.has(set.exercise_id))?.exercise_id;
          if (recentExerciseId) break;
        } catch (error) {
          Sentry.captureException(error);
        }
      }
      if (request !== listRequest.current) return;
      setWorkouts(history.slice(0, PAGE_SIZE));
      setHistoryRevision(revision => revision + 1);
      setHasOlder(history.length > PAGE_SIZE);
      const nextMap = new Map(exercises.map(exercise => [exercise.id, exercise]));
      setExerciseMap(nextMap);
      setSelectedExerciseId(previous => previous && nextMap.has(previous) ? previous : recentExerciseId ?? exercises[0]?.id ?? null);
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

  async function loadOlder() {
    const cursor = workouts[workouts.length - 1];
    if (!cursor || loadingOlder || refreshing) return;
    const request = ++listRequest.current;
    setLoadingOlder(true);
    setLoadError(false);
    try {
      const rows = await getWorkoutHistory(PAGE_SIZE + 1, cursor);
      if (request !== listRequest.current) return;
      setWorkouts(prev => [...prev, ...rows.slice(0, PAGE_SIZE)]);
      setHasOlder(rows.length > PAGE_SIZE);
    } catch (error) {
      Sentry.captureException(error);
      if (request === listRequest.current) setLoadError(true);
    } finally {
      if (request === listRequest.current) setLoadingOlder(false);
    }
  }

  useFocusEffect(useCallback(() => {
    setExpansion(null);
    void loadHistory();
    return () => {
      listRequest.current += 1;
      detailRequest.current += 1;
      expandedId.current = null;
    };
  }, [loadHistory]));

  const loadWorkoutSets = useCallback(async (id: string) => {
    const request = ++detailRequest.current;
    expandedId.current = id;
    setExpansion({ id, status: 'loading' });
    try {
      const sets = await getWorkoutSets(id);
      if (request !== detailRequest.current) return;
      const groups = new Map<string, WorkoutSet[]>();
      for (const set of sets) {
        if (!set.is_completed) continue;
        const group = groups.get(set.exercise_id);
        if (group) group.push(set);
        else groups.set(set.exercise_id, [set]);
      }
      setOpenGroup(groups.keys().next().value ?? null);
      setExpansion({ id, status: 'ready', groups });
    } catch (error) {
      Sentry.captureException(error);
      if (request === detailRequest.current) setExpansion({ id, status: 'error' });
    }
  }, []);

  const toggleWorkout = useCallback((id: string) => {
    if (expandedId.current === id) {
      expandedId.current = null;
      detailRequest.current += 1;
      setExpansion(null);
      return;
    }
    void loadWorkoutSets(id);
  }, [loadWorkoutSets]);

  const renderWorkout = useCallback(({ item }: { item: Workout }) => {
    const detail = expansion?.id === item.id ? expansion : null;
    return (
      <View style={styles.workout}>
        <TouchableOpacity
          style={styles.workoutHeader}
          accessibilityRole="button"
          accessibilityState={{ expanded: !!detail }}
          onPress={() => toggleWorkout(item.id)}
        >
          <View style={styles.workoutIdentity}>
            <Text style={styles.workoutName}>{item.template_name || 'Free Workout'}</Text>
            <Text style={styles.secondaryText}>{formatDate(item.started_at)}</Text>
          </View>
          <Text style={styles.duration}>{formatDuration(item.started_at, item.finished_at)}</Text>
          <Ionicons name={detail ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
        </TouchableOpacity>

        {detail && (
          <View style={styles.expandedSection}>
            {!!item.session_notes?.trim() && <Text style={styles.sessionNotes}>{item.session_notes}</Text>}
            {detail.status === 'loading' && (
              <ActivityIndicator color={colors.primaryLight} accessibilityLabel="Loading workout sets" />
            )}
            {detail.status === 'error' && (
              <View style={styles.statusRow}>
                <Text style={styles.statusText}>Couldn’t load workout sets.</Text>
                <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={() => loadWorkoutSets(item.id)}>
                  <Text style={styles.retryText}>Retry sets</Text>
                </TouchableOpacity>
              </View>
            )}
            {detail.status === 'ready' && (detail.groups.size === 0 ? (
              <Text style={styles.secondaryText}>No completed sets.</Text>
            ) : Array.from(detail.groups, ([exerciseId, sets]) => {
              const exercise = exerciseMap.get(exerciseId);
              return (
                <View key={exerciseId} style={styles.exerciseGroup}>
                  <View style={styles.exerciseLink}>
                    <TouchableOpacity style={styles.groupToggle} onPress={() => setOpenGroup(previous => previous === exerciseId ? null : exerciseId)}
                      accessibilityRole="button" accessibilityState={{ expanded: openGroup === exerciseId }} accessibilityLabel={exercise?.name ?? 'Unknown exercise'}>
                      <Text style={styles.exerciseName}>{exercise?.name ?? 'Unknown exercise'}</Text>
                      <Text style={styles.secondaryText}>{sets.length} {sets.length === 1 ? 'set' : 'sets'}</Text>
                      <Ionicons name={openGroup === exerciseId ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textSecondary} />
                    </TouchableOpacity>
                    {openGroup === exerciseId && exercise && <TouchableOpacity style={styles.liftDetails} accessibilityRole="button"
                      accessibilityLabel={`View ${exercise.name} progress`} onPress={() => setHistoryModalExercise(exercise)}>
                      <Ionicons name="stats-chart-outline" size={18} color={colors.primaryLight} />
                    </TouchableOpacity>}
                  </View>
                  {openGroup === exerciseId && <>
                  <View style={styles.setRow}>
                    <Text style={[styles.setColumnHeader, styles.setTypeColumn]}>Set</Text>
                    <Text style={[styles.setColumnHeader, styles.rpeColumn]}>RPE</Text>
                    <Text style={[styles.setColumnHeader, styles.setColumn]}>lb</Text>
                    <Text style={[styles.setColumnHeader, styles.setColumn]}>Reps</Text>
                  </View>
                  {sets.map(set => <View key={set.id} style={styles.setRow} accessible
                    accessibilityLabel={`${setTypeNames[set.tag]}, ${set.weight == null ? 'no load' : `${set.weight} lb`}, ${set.reps ?? 'no'} reps, RPE ${loggedRpe(set) ?? 'not recorded'}`}>
                    <View style={styles.setTypeColumn}><HistorySetMarker tag={set.tag} number={set.set_number} /></View>
                    <Text style={[styles.setValue, styles.rpeColumn]}>{loggedRpe(set) ?? '–'}</Text>
                    <Text style={[styles.setValue, styles.setColumn]}>{set.weight ?? '–'}</Text>
                    <Text style={[styles.setValue, styles.setColumn]}>{set.reps ?? '–'}</Text>
                  </View>)}
                  </>}
                </View>
              );
            }))}
          </View>
        )}
      </View>
    );
  }, [expansion, openGroup, exerciseMap, toggleWorkout, loadWorkoutSets]);

  const sortedExercises = useMemo(
    () => Array.from(exerciseMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    [exerciseMap],
  );
  const visibleExercises = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? sortedExercises.filter(exercise => exercise.name.toLocaleLowerCase().includes(term)) : sortedExercises;
  }, [query, sortedExercises]);
  const selectedExercise = selectedExerciseId ? exerciseMap.get(selectedExerciseId) : undefined;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.titleSection}>
        <Text accessibilityRole="header" style={styles.title}>Progress</Text>
        <View style={styles.segment} accessibilityRole="tablist">
          <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: view === 'progress' }}
            style={[styles.segmentButton, view === 'progress' && styles.segmentButtonActive]}
            onPress={() => { setView('progress'); setPickerOpen(false); }} testID="progress-lifts-tab">
            <Text style={[styles.segmentText, view === 'progress' && styles.segmentTextActive]}>Trends</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: view === 'journal' }}
            style={[styles.segmentButton, view === 'journal' && styles.segmentButtonActive]}
            onPress={() => { setView('journal'); setPickerOpen(false); }} testID="progress-journal-tab">
            <Text style={[styles.segmentText, view === 'journal' && styles.segmentTextActive]}>Journal</Text>
          </TouchableOpacity>
        </View>
      </View>
      {view === 'progress' && pickerOpen ? <FlatList
        data={visibleExercises}
        keyExtractor={exercise => exercise.id}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={<View style={styles.liftHeader}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back to trend" style={styles.backButton} onPress={() => setPickerOpen(false)}>
            <Ionicons name="arrow-back" size={19} color={colors.text} />
            <Text style={styles.backText}>Back to trend</Text>
          </TouchableOpacity>
          <Text style={styles.sectionHeading}>Change exercise</Text>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={19} color={colors.textSecondary} />
            <TextInput
              testID="progress-lift-search"
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Search exercises"
              placeholderTextColor={colors.textMuted}
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search exercises"
            />
            {!!query && <TouchableOpacity onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear search" style={styles.clearSearch}>
              <Ionicons name="close-circle" size={19} color={colors.textSecondary} />
            </TouchableOpacity>}
          </View>
          <Text style={styles.resultCount}>{query ? `${visibleExercises.length} matches` : `${visibleExercises.length} exercises`}</Text>
        </View>}
        renderItem={({ item }) => <TouchableOpacity
          style={styles.liftRow}
          accessibilityRole="button"
          accessibilityLabel={`View ${item.name} progress`}
          onPress={() => { setSelectedExerciseId(item.id); setPickerOpen(false); setQuery(''); }}
        >
          <View style={styles.liftIdentity}>
            <Text style={styles.liftName}>{item.name}</Text>
            <Text style={styles.liftMeta}>{item.muscle_groups.join(' · ') || item.type}</Text>
          </View>
          <Ionicons name="arrow-forward" size={18} color={colors.primary} />
        </TouchableOpacity>}
        ListEmptyComponent={loading ? (
          <ActivityIndicator style={styles.emptyState} color={colors.primary} accessibilityLabel="Loading exercises" />
        ) : <View style={styles.emptyState}>
          <Text style={styles.emptyText}>{loadError ? 'Couldn’t load exercises' : query ? 'No matching lifts' : 'No exercises yet'}</Text>
          <Text style={styles.secondaryText}>{loadError ? 'Pull down to try again.' : query ? 'Try another exercise name.' : 'Add an exercise to track its progress.'}</Text>
        </View>}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadHistory(true)} tintColor={colors.primary} />}
      /> : view === 'progress' ? <ScrollView style={styles.trendScroll} contentContainerStyle={styles.trendContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadHistory(true)} tintColor={colors.primary} />}>
        {loading && !selectedExercise ? <ActivityIndicator color={colors.primary} accessibilityLabel="Loading progress" /> : selectedExercise ? <>
          <View style={styles.trendHeader}>
            <View style={styles.trendIdentity}>
              <Text accessibilityRole="header" style={styles.featuredName}>{selectedExercise.name}</Text>
              <Text style={styles.liftMeta}>{selectedExercise.muscle_groups.join(' · ') || selectedExercise.type}</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" onPress={() => setPickerOpen(true)} style={styles.changeButton} testID="change-progress-exercise">
              <Text style={styles.changeText}>Change exercise</Text>
            </TouchableOpacity>
          </View>
          <ExerciseHistoryContent exercise={selectedExercise} refreshRevision={historyRevision} embedded />
        </> : <View style={styles.emptyState}>
          <Text style={styles.emptyText}>{loadError ? 'Couldn’t load progress' : 'No exercise history yet'}</Text>
          <Text style={styles.secondaryText}>{loadError ? 'Pull down to try again.' : 'Complete a workout, or choose an exercise to see its history.'}</Text>
          {visibleExercises.length > 0 && <TouchableOpacity accessibilityRole="button" style={styles.changeButton} onPress={() => setPickerOpen(true)}>
            <Text style={styles.changeText}>Choose exercise</Text>
          </TouchableOpacity>}
        </View>}
      </ScrollView> : <FlatList
        data={workouts}
        keyExtractor={workout => workout.id}
        renderItem={renderWorkout}
        contentContainerStyle={styles.list}
        ListFooterComponent={hasOlder ? (
          <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={loadOlder} disabled={loadingOlder || refreshing}>
            <Text style={styles.retryText}>{loadingOlder ? 'Loading older workouts…' : 'Load older workouts'}</Text>
          </TouchableOpacity>
        ) : null}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => loadHistory(true)} tintColor={colors.primaryLight} />
        }
        ListHeaderComponent={loadError ? (
          <View style={styles.statusRow}>
            <Text style={styles.statusText}>
              {workouts.length > 0 ? 'Couldn’t refresh history.' : 'Couldn’t load history.'}
            </Text>
            <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={() => loadHistory(true)}>
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : <Text style={styles.sectionHeading}>Workout journal</Text>}
        ListEmptyComponent={loading ? (
          <ActivityIndicator style={styles.emptyState} color={colors.primaryLight} accessibilityLabel="Loading history" />
        ) : !loadError && !refreshing ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyText}>No Workouts Yet</Text>
            <Text style={styles.secondaryText}>Complete a workout to see it here.</Text>
          </View>
        ) : null}
      />}
      <ExerciseDetailModal
        visible={!!historyModalExercise}
        exercise={historyModalExercise}
        initialTab="history"
        onClose={() => setHistoryModalExercise(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  titleSection: {
    paddingHorizontal: layout.screenPaddingH,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
  },
  title: { color: colors.text, fontSize: fontSize.title, fontWeight: fontWeight.bold },
  segment: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: borderRadius.md, padding: spacing.xs, marginTop: spacing.lg },
  segmentButton: { flex: 1, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center', borderRadius: borderRadius.sm },
  segmentButtonActive: { backgroundColor: colors.background },
  segmentText: { color: colors.textSecondary, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  segmentTextActive: { color: colors.primary },
  sectionHeading: { color: colors.text, fontSize: fontSize.xl, fontWeight: fontWeight.bold, marginTop: spacing.md, marginBottom: spacing.xs },
  liftHeader: { paddingBottom: spacing.sm },
  backButton: { minHeight: layout.touchMin, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, alignSelf: 'flex-start' },
  backText: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  trendScroll: { flex: 1 },
  trendContent: { paddingHorizontal: layout.screenPaddingH, paddingBottom: 100 },
  trendHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.md },
  trendIdentity: { flex: 1, gap: spacing.xs },
  featuredName: { color: colors.text, fontSize: fontSize.xl, fontWeight: fontWeight.bold },
  changeButton: { minHeight: layout.touchMin, justifyContent: 'center', paddingHorizontal: spacing.sm },
  changeText: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  searchBox: { minHeight: layout.buttonHeight, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderRadius: borderRadius.md, backgroundColor: colors.surface, paddingHorizontal: spacing.md, marginTop: spacing.md },
  searchInput: { color: colors.text, flex: 1, fontSize: fontSize.md, paddingVertical: spacing.sm },
  clearSearch: { minHeight: layout.touchMin, minWidth: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  resultCount: { color: colors.textSecondary, fontSize: fontSize.sm, marginTop: spacing.sm },
  liftRow: { minHeight: 72, borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  liftIdentity: { flex: 1, gap: spacing.xs },
  liftName: { color: colors.text, fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
  liftMeta: { color: colors.textSecondary, fontSize: fontSize.sm, textTransform: 'capitalize' },
  list: { flexGrow: 1, paddingHorizontal: layout.screenPaddingH, paddingBottom: 100 },
  workout: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  workoutHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    minHeight: layout.touchMin,
  },
  workoutIdentity: { flex: 1, gap: spacing.xs },
  workoutName: { color: colors.text, fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
  secondaryText: { color: colors.textSecondary, fontSize: fontSize.sm },
  duration: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
    fontVariant: ['tabular-nums'],
    marginRight: spacing.xs,
  },
  expandedSection: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  sessionNotes: { color: colors.textSecondary, fontSize: fontSize.md, lineHeight: 22 },
  exerciseGroup: { marginBottom: spacing.xs },
  exerciseLink: {
    minHeight: layout.touchMin,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  groupToggle: { flex: 1, minHeight: layout.touchMin, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  liftDetails: { width: layout.touchMin, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  exerciseName: { flex: 1, flexShrink: 1, color: colors.primaryLight, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  setRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  setTypeColumn: { width: 40 },
  rpeColumn: { width: 42, textAlign: 'left' },
  setColumn: { flex: 1, textAlign: 'right' },
  setColumnHeader: { color: colors.textSecondary, fontSize: fontSize.sm },
  setValue: { color: colors.text, fontSize: fontSize.md, fontVariant: ['tabular-nums'] },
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
  emptyState: { marginTop: spacing.xl, paddingVertical: spacing.md, gap: spacing.sm },
  emptyText: { color: colors.text, fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
});
