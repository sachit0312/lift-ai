import React, { useState, useEffect } from 'react';
import { View, Text, ScrollView, StyleSheet, ActivityIndicator, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LineChart } from 'react-native-chart-kit';
import { colors, spacing, fontSize, fontWeight, borderRadius } from '../theme';
import { getExerciseHistory } from '../services/database';
import { calculateEstimated1RM } from '../utils/oneRepMax';
import { parseWorkoutTime } from '../utils/format';
import { loggedRpe } from '../utils/setTagUtils';
import HistorySetMarker from './HistorySetMarker';
import * as Sentry from '@sentry/react-native';
import type { Exercise, WorkoutSet } from '../types/database';

interface Props {
  exercise: Exercise;
  embedded?: boolean;
  refreshRevision?: number;
}

const CHART_SESSION_LIMIT = 5;
const CHART_MIN_SESSIONS = 3;
const CHART_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

type LoadedSet = WorkoutSet & { weight: number; reps: number };

interface HistorySession {
  id: string;
  date: Date;
  sets: LoadedSet[];
  bestSetValue: number;
  bestSet?: LoadedSet;
  heaviestLoad: number;
  mostReps: number;
  volume: number;
}

interface HistoryData {
  primarySessions: HistorySession[];
  volumeSessions: HistorySession[];
  recentSessions: HistorySession[];
  hasOlder: boolean;
}

function colorWithOpacity(hex: string, opacity: number): string {
  const value = hex.replace('#', '');
  const [red, green, blue] = [0, 2, 4].map(index => parseInt(value.slice(index, index + 2), 16));
  return `rgba(${red}, ${green}, ${blue}, ${opacity})`;
}

function isCompletedLoadedSet(set: WorkoutSet, bodyweight: boolean): set is LoadedSet {
  return set.is_completed
    && set.weight != null && Number.isFinite(set.weight) && (bodyweight ? set.weight >= 0 : set.weight > 0)
    && set.reps != null && Number.isFinite(set.reps) && set.reps > 0;
}

function formatSessionDate(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export default function ExerciseHistoryContent({ exercise, embedded = false, refreshRevision = 0 }: Props) {
  const bodyweight = exercise.type === 'bodyweight';
  const [result, setResult] = useState<{ exerciseId: string; data: HistoryData | null } | null>(null);
  const [chartWidth, setChartWidth] = useState(0);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [showVolume, setShowVolume] = useState(false);
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null);
  const [openSession, setOpenSession] = useState<string | null>(null);
  const [historyLimit, setHistoryLimit] = useState(20);

  useEffect(() => {
    setShowAllSessions(false);
    setShowVolume(false);
    setHistoryLimit(20);
    setOpenSession(null);
    setSelectedPoint(null);
  }, [exercise.id, bodyweight]);

  useEffect(() => {
    const exerciseId = exercise.id;
    let cancelled = false;
    setResult(null);

    async function loadData() {
      try {
        const now = Date.now();
        const cutoff = now - CHART_WINDOW_DAYS * DAY_MS;
        const [history, eligibleHistory, volumeHistory] = await Promise.all([
          getExerciseHistory(exerciseId, historyLimit + 1, { requireLoadedWorkingSet: true, includeZeroLoad: bodyweight, includeDrop: true }),
          getExerciseHistory(exerciseId, CHART_SESSION_LIMIT, { requireLoadedWorkingSet: true, includeZeroLoad: bodyweight, maxReps: bodyweight ? undefined : 10, since: new Date(cutoff).toISOString(), until: new Date(now).toISOString() }),
          getExerciseHistory(exerciseId, CHART_SESSION_LIMIT, { requireLoadedWorkingSet: true, includeZeroLoad: bodyweight, includeDrop: true, since: new Date(cutoff).toISOString(), until: new Date(now).toISOString() }),
        ]);
        if (cancelled) return;

        const toSessions = (items: typeof history) => items.flatMap(({ workout, sets }): HistorySession[] => {
          const date = new Date(parseWorkoutTime(workout.started_at));
          const completedSets = sets.filter((set): set is LoadedSet => isCompletedLoadedSet(set, bodyweight));
          const volumeSets = completedSets.filter(set => set.tag !== 'warmup');
          const workingSets = completedSets.filter(set => set.tag === 'working' || set.tag === 'failure');
          if (!Number.isFinite(date.getTime()) || volumeSets.length === 0) return [];

          let bestSetValue = 0;
          let bestSet: LoadedSet | undefined;
          let heaviestLoad = 0;
          let mostReps = 0;
          let volume = 0;
          for (const set of volumeSets) {
            volume += bodyweight ? set.reps : set.weight * set.reps;
          }
          for (const set of workingSets) {
            const rpe = set.tag === 'failure' ? 10 : set.rpe;
            const value = bodyweight ? set.reps : set.reps <= 10 ? calculateEstimated1RM(set.weight, set.reps, rpe) : 0;
            if (Number.isFinite(value) && value > bestSetValue) { bestSetValue = value; bestSet = set; }
            heaviestLoad = Math.max(heaviestLoad, set.weight);
            mostReps = Math.max(mostReps, set.reps);
          }

          if (!Number.isFinite(volume)) return [];
          return [{
            id: workout.id,
            date,
            sets: completedSets.sort((a, b) => a.set_number - b.set_number),
            bestSetValue: Math.round(bestSetValue),
            bestSet,
            heaviestLoad,
            mostReps,
            volume,
          }];
        }).sort((a, b) => b.date.getTime() - a.date.getTime());
        const sessions = toSessions(history.slice(0, historyLimit));
        const eligibleSessions = toSessions(eligibleHistory);

        const inWindow = ({ date }: HistorySession) => {
          const timestamp = date.getTime();
          return timestamp >= cutoff && timestamp <= now;
        };
        const primarySessions = eligibleSessions.filter(session => session.bestSetValue > 0 && inWindow(session)).slice(0, CHART_SESSION_LIMIT).reverse();
        const volumeSessions = toSessions(volumeHistory).filter(inWindow).slice(0, CHART_SESSION_LIMIT).reverse();

        if (!cancelled) {
          setResult({ exerciseId, data: { primarySessions, volumeSessions, recentSessions: sessions, hasOlder: history.length > historyLimit } });
        }
      } catch (error) {
        Sentry.captureException(error);
        if (!cancelled) setResult({ exerciseId, data: null });
      }
    }

    loadData();
    return () => { cancelled = true; };
  }, [exercise.id, bodyweight, historyLimit, refreshRevision]);

  if (result?.exerciseId !== exercise.id) {
    return <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} />;
  }

  if (!result.data) return <Text style={styles.noData}>Couldn’t load workout history. Reopen this exercise to retry.</Text>;

  const { primarySessions, volumeSessions, recentSessions, hasOlder } = result.data;
  const chartSessions = showVolume ? volumeSessions : primarySessions;
  const chartLabels = chartSessions.map(({ date }) => `${date.getMonth() + 1}/${date.getDate()}`);
  const missingSessions = CHART_MIN_SESSIONS - chartSessions.length;
  const firstSession = chartSessions[0];
  const pointIndex = selectedPoint != null && selectedPoint < chartSessions.length ? selectedPoint : chartSessions.length - 1;
  const pointSession = chartSessions[pointIndex];
  const displayedSessions = showAllSessions ? recentSessions : recentSessions.slice(0, 3);
  const metricValue = (session: HistorySession) => showVolume ? session.volume : session.bestSetValue;
  const metricUnit = bodyweight ? 'reps' : 'lb';
  const primaryLabel = bodyweight ? 'Best reps' : 'Estimated 1RM';
  const secondaryLabel = bodyweight ? 'Total reps' : 'Session volume';
  const ContentContainer = embedded ? View : ScrollView;

  return (
    <ContentContainer style={embedded ? styles.embeddedBody : styles.body}>
      <View style={styles.metricSwitcher}>
        {[primaryLabel, secondaryLabel].map((label, index) => <TouchableOpacity key={label}
          accessibilityRole="tab" accessibilityState={{ selected: showVolume === !!index }}
          style={[styles.metricButton, showVolume === !!index && styles.metricButtonActive]}
          onPress={() => { setShowVolume(!!index); setSelectedPoint(null); }} testID={index ? 'metric-volume' : 'metric-primary'}>
          <Text style={[styles.metricText, showVolume === !!index && styles.metricTextActive]}>{label}</Text>
        </TouchableOpacity>)}
      </View>
      {missingSessions <= 0 ? (
        <View
          onLayout={({ nativeEvent }) => setChartWidth(Math.floor(nativeEvent.layout.width))}
          testID="exercise-chart-group"
        >
          <View style={styles.trendSummary}>
            <View style={styles.trendReading}>
              <Text style={styles.trendValue}>{metricValue(pointSession).toLocaleString()}<Text style={styles.trendUnit}> {metricUnit}</Text></Text>
              <Text style={styles.trendLabel}>{formatSessionDate(pointSession.date)} · {showVolume ? bodyweight ? 'Total completed reps' : 'Session volume' : bodyweight ? 'Most reps in one set' : pointSession.bestSet ? `${pointSession.bestSet.weight} lb × ${pointSession.bestSet.reps} @ ${pointSession.bestSet.tag === 'failure' ? 10 : pointSession.bestSet.rpe ?? '—'}` : primaryLabel}</Text>
            </View>
            {pointIndex > 0 && <View style={styles.trendComparison}>
              <Text style={styles.trendChange}>{metricValue(pointSession) >= metricValue(firstSession) ? '+' : ''}{(metricValue(pointSession) - metricValue(firstSession)).toLocaleString()} {metricUnit}</Text>
              <Text style={styles.trendLabel}>since {formatSessionDate(firstSession.date)}</Text>
            </View>}
          </View>
          <View style={styles.chartContainer}>
            {chartWidth > 0 && (
              <View accessible accessibilityRole="summary"
                accessibilityLabel={`${showVolume ? secondaryLabel : primaryLabel}: ${chartSessions.map(session => `${formatSessionDate(session.date)} ${metricValue(session)} ${metricUnit}`).join(', ')}`}>
              <LineChart
                data={{
                  labels: chartLabels,
                  datasets: [{ data: chartSessions.map(metricValue) }],
                }}
                width={chartWidth}
                height={180}
                onDataPointClick={({ index }) => setSelectedPoint(index)}
                chartConfig={{
                  backgroundColor: colors.surface,
                  backgroundGradientFrom: colors.surface,
                  backgroundGradientTo: colors.surface,
                  decimalPlaces: 0,
                  color: (opacity = 1) => colorWithOpacity(colors.primary, opacity),
                  labelColor: () => colors.textSecondary,
                  propsForDots: { r: '4', strokeWidth: '2', stroke: colors.background },
                }}
                style={{ borderRadius: borderRadius.md }}
              />
              </View>
            )}
          </View>
        </View>
      ) : (
        <View style={styles.sparseState}>
          <Text style={styles.sparseTitle}>{chartSessions.length === 0 && recentSessions.length > 0 ? showVolume ? 'No volume sessions in the last 30 days' : bodyweight ? 'No best-rep sessions in the last 30 days' : 'No estimated 1RM sessions in the last 30 days' : chartSessions.length === 0 ? 'No workout data yet' : `${missingSessions} more recent session${missingSessions === 1 ? '' : 's'} needed for chart`}</Text>
          <Text style={styles.sparseDescription}>{chartSessions.length === 0 && recentSessions.length > 0 ? 'Earlier logged sets are below.' : `Log three ${showVolume ? 'completed' : 'working'} sessions in 30 days to see a trend.`}</Text>
          {chartSessions.map(session => <View key={session.id} style={styles.sparseRow}>
            <Text style={styles.sessionDate}>{formatSessionDate(session.date)}</Text>
            <Text style={styles.sessionSetDetail}>{metricValue(session)} {metricUnit}</Text>
          </View>)}
        </View>
      )}

      {recentSessions.length > 0 && (
        <View style={styles.recentSection}>
          <Text style={styles.sectionTitle}>Recent sessions</Text>
          {displayedSessions.map((session, i) => (
            <View key={session.id} style={styles.sessionCard} testID={`session-row-${i}`}>
              <TouchableOpacity style={styles.sessionHeading} accessibilityRole="button" accessibilityState={{ expanded: openSession === session.id }}
                onPress={() => setOpenSession(current => current === session.id ? null : session.id)}>
                <Text style={styles.sessionDate} testID={`session-date-${i}`}>{formatSessionDate(session.date)}</Text>
                <Text style={styles.sessionSummary}>{metricValue(session) > 0 ? `${metricValue(session).toLocaleString()} ${metricUnit}` : '—'}</Text>
                <Ionicons name={openSession === session.id ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSecondary} />
              </TouchableOpacity>
              {openSession === session.id && session.sets.map((s) => (
                <View key={s.id} style={styles.sessionSetRow}>
                  <HistorySetMarker tag={s.tag} number={s.set_number} />
                  <Text style={styles.sessionRpe}>{loggedRpe(s) == null ? '—' : `RPE ${loggedRpe(s)}`}</Text>
                  <Text style={styles.sessionSetDetail}>
                    {bodyweight && s.weight === 0 ? 'Bodyweight' : `${s.weight}lb`} × {s.reps}
                  </Text>
                </View>
              ))}
            </View>
          ))}
          {(recentSessions.length > 3 || hasOlder) && <TouchableOpacity
            accessibilityRole="button"
            style={styles.showMoreButton}
            onPress={() => setShowAllSessions(value => !value)}
            testID="toggle-older-performances"
          >
            <Text style={styles.showMoreText}>{showAllSessions ? 'Show recent only' : 'Show older sessions'}</Text>
            <Ionicons name={showAllSessions ? 'chevron-up' : 'chevron-down'} size={17} color={colors.primary} />
          </TouchableOpacity>}
          {showAllSessions && hasOlder && <TouchableOpacity accessibilityRole="button" style={styles.showMoreButton}
            onPress={() => setHistoryLimit(limit => limit + 20)} testID="load-older-performances">
            <Text style={styles.showMoreText}>Load older sessions</Text>
          </TouchableOpacity>}
        </View>
      )}

      <View style={{ height: spacing.xl }} />
    </ContentContainer>
  );
}

const styles = StyleSheet.create({
  volumeToggle: { minHeight: 64, marginTop: spacing.sm, paddingVertical: spacing.sm, borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  volumeLabel: { color: colors.textSecondary, fontSize: fontSize.sm },
  volumeValue: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold, marginTop: spacing.xs, fontVariant: ['tabular-nums'] },
  metricSwitcher: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg },
  metricButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: borderRadius.md, backgroundColor: colors.surface },
  metricButtonActive: { backgroundColor: colors.primary },
  metricText: { color: colors.textSecondary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  metricTextActive: { color: colors.background },
  sparseState: { marginTop: spacing.lg, padding: spacing.md, borderRadius: borderRadius.md, backgroundColor: colors.surface, gap: spacing.sm },
  sparseTitle: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  sparseDescription: { color: colors.textSecondary, fontSize: fontSize.sm, lineHeight: 19 },
  sparseRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md, borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm },
  trendSummary: { backgroundColor: colors.surface, borderRadius: borderRadius.md, padding: spacing.md, marginTop: spacing.md, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: spacing.sm },
  trendLabel: { color: colors.textSecondary, fontSize: fontSize.sm },
  trendValue: { color: colors.text, fontSize: fontSize.xxl, fontWeight: fontWeight.bold, fontVariant: ['tabular-nums'] },
  trendUnit: { color: colors.textSecondary, fontSize: fontSize.md, fontWeight: fontWeight.medium },
  trendReading: { flex: 1 },
  trendComparison: { alignItems: 'flex-end', flexShrink: 1 },
  trendChange: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold, textAlign: 'right', lineHeight: 18 },
  showMoreButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  showMoreText: { color: colors.primary, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  chartPeriod: { color: colors.textSecondary, fontSize: fontSize.sm, marginBottom: spacing.sm },
  body: {
    flex: 1,
    paddingHorizontal: spacing.md,
  },
  embeddedBody: { paddingBottom: spacing.md },
  prBanner: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginTop: spacing.md,
  },
  prHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: spacing.xs,
  },
  prLabel: {
    color: colors.warning,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  prValue: {
    color: colors.text,
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
  },
  currentRow: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  currentValue: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  prSubtext: {
    color: colors.textMuted,
    fontSize: fontSize.sm,
    marginTop: spacing.xxs,
  },
  chartContainer: {
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    letterSpacing: 0.5,
    marginBottom: spacing.sm,
    textTransform: 'uppercase',
  },
  noData: {
    color: colors.textMuted,
    fontSize: fontSize.sm,
    textAlign: 'center',
    marginTop: spacing.lg,
  },
  recentSection: {
    marginTop: spacing.lg,
  },
  sessionHeading: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  sessionSummary: { flex: 1, textAlign: 'right', color: colors.text, fontVariant: ['tabular-nums'] },
  sessionCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  sessionDate: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  sessionSetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  sessionRpe: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    minWidth: 52,
  },
  sessionSetDetail: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    flex: 1,
  },
  plateauBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginTop: spacing.sm,
  },
  plateauText: {
    color: colors.warning,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
});
