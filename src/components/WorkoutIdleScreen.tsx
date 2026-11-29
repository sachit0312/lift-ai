import React from 'react';
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, ImageBackground, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from '../theme';
import { formatLastPerformed } from '../utils/formatLastPerformed';
import { isSampleProfile } from '../services/sampleProfile';
import type { SetTag, Template, UpcomingWorkoutSet } from '../types/database';
import type { getUpcomingWorkoutForToday } from '../services/database';

type Props = {
  onOpenRoutines?: () => void;
  onOpenAccount?: () => void;
  templates: Template[];
  upcomingWorkout: Awaited<ReturnType<typeof getUpcomingWorkoutForToday>>;
  onStartTemplate: (t: Template) => void;
  onStartEmpty: () => void;
  onStartUpcoming: () => void;
  startingTemplateId: string | null;
  lastPerformed: Record<string, string>;
};

const planTags: SetTag[] = ['warmup', 'working', 'failure', 'drop'];
const tagLabels: Record<SetTag, string> = { warmup: 'warm-up', working: 'working', failure: 'failure', drop: 'drop' };

function formatSetBreakdown(sets: UpcomingWorkoutSet[]): string {
  if (sets.length === 0) return 'No sets planned';
  const counts: Record<SetTag, number> = { warmup: 0, working: 0, failure: 0, drop: 0 };
  for (const set of sets) counts[set.tag ?? 'working'] += 1;
  return planTags.filter(tag => counts[tag] > 0).map(tag => `${counts[tag]} ${tagLabels[tag]}`).join(' · ');
}

const WorkoutIdleScreen = React.memo(function WorkoutIdleScreen({
  onOpenAccount, onOpenRoutines,
  templates,
  upcomingWorkout,
  onStartTemplate,
  onStartEmpty,
  onStartUpcoming,
  startingTemplateId,
  lastPerformed,
}: Props) {
  const upcomingTemplateName = upcomingWorkout
    ? templates.find(template => template.id === upcomingWorkout.workout.template_id)?.name
    : undefined;
  const totalSets = upcomingWorkout?.exercises.reduce((total, exercise) => total + (exercise.sets?.length ?? 0), 0) ?? 0;
  const noteLines = upcomingWorkout?.workout.notes?.split('\n').map(line => line.trim()).filter(Boolean) ?? [];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.mast}>
          <Text accessibilityRole="header" accessibilityLabel="Lift AI" style={styles.wordmark}>lift.ai</Text>
          <Text style={styles.date}>
            {isSampleProfile ? 'Sample · ' : ''}{new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
          </Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Account" testID="open-account" onPress={onOpenAccount} style={styles.account}>
            <Ionicons name="person-circle-outline" size={25} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        <ImageBackground source={require('../../assets/training-plates.jpg')} imageStyle={styles.coverImage} style={styles.cover}>
          <View style={styles.coverShade}>
            <Text style={styles.heroLabel}>Today’s workout</Text>
            <Text accessibilityRole="header" style={styles.planTitle}>
              {upcomingTemplateName ?? (upcomingWorkout ? 'Planned workout' : 'Open workout')}
            </Text>
            {upcomingWorkout && <Text style={styles.planMeta}>
              {upcomingWorkout.exercises.length} {upcomingWorkout.exercises.length === 1 ? 'exercise' : 'exercises'}
              {' · '}{totalSets} {totalSets === 1 ? 'set' : 'sets'}
            </Text>}
          </View>
        </ImageBackground>
        {noteLines.length > 0 && (
          <View style={styles.notes}>
            <Text accessibilityRole="header" style={styles.notesTitle}>Coach notes</Text>
            {noteLines.map((line, index) => (
              <Text key={index} style={styles.note}>{line}</Text>
            ))}
          </View>
        )}
        {upcomingWorkout && (
            <TouchableOpacity
              style={[styles.start, styles.primaryStart]}
              onPress={onStartUpcoming}
              accessibilityRole="button"
              testID="start-upcoming-workout"
            >
              <Text style={styles.primaryLabel}>Start workout</Text>
              <Ionicons name="arrow-forward" size={18} color={colors.background} />
            </TouchableOpacity>
        )}

        {!upcomingWorkout && <TouchableOpacity
          style={[styles.start, styles.primaryStart]}
          onPress={onStartEmpty}
          accessibilityRole="button"
          testID="start-empty-workout"
        >
          <Text style={styles.primaryLabel}>Start empty workout</Text>
          <Ionicons name="add" size={20} color={colors.background} />
        </TouchableOpacity>}

        {upcomingWorkout && (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Exercises</Text>
            {upcomingWorkout.exercises.map(exercise => (
              <View key={exercise.id} style={styles.planRow}>
                <Text style={styles.rowTitle}>{exercise.exercise?.name ?? 'Exercise'}</Text>
                <Text style={styles.rowMeta}>{formatSetBreakdown(exercise.sets ?? [])}</Text>
              </View>
            ))}
            <TouchableOpacity accessibilityRole="button" testID="start-empty-workout" style={[styles.start, styles.secondaryStart]} onPress={onStartEmpty}>
              <Ionicons name="add" size={19} color={colors.text} />
              <Text style={styles.secondaryLabel}>Start empty workout</Text>
            </TouchableOpacity>

          </View>
        )}

        <View style={styles.section}>
          <View style={styles.mast}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Routines</Text>
            <TouchableOpacity accessibilityRole="button" testID="open-routines" accessibilityLabel="Manage routines" onPress={onOpenRoutines} style={styles.manage}>
              <Text style={styles.secondaryLabel}>Manage routines</Text>
              <Ionicons name="chevron-forward" size={15} color={colors.primaryLight} />
            </TouchableOpacity>
          </View>
          {templates.length === 0 && (
            <Text style={styles.rowMeta}>Create a routine to reuse your exercises, sets and rest times.</Text>
          )}
          {templates.map(template => {
            const isLoading = startingTemplateId === template.id;
            return (
              <TouchableOpacity
                key={template.id}
                style={styles.templateRow}
                onPress={() => onStartTemplate(template)}
                disabled={isLoading}
                accessibilityRole="button"
                accessibilityState={{ busy: isLoading, disabled: isLoading }}
                testID={`template-card-${template.id}`}
              >
                <View style={styles.templateIdentity}>
                  <Text style={styles.rowTitle}>{template.name}</Text>
                  {!!lastPerformed[template.id] && (
                    <Text style={styles.rowMeta}>
                      Last workout · {formatLastPerformed(lastPerformed[template.id])}
                    </Text>
                  )}
                </View>
                {isLoading ? (
                  <ActivityIndicator size="small" color={colors.primaryLight} />
                ) : (
                  <Ionicons name="chevron-forward" size={17} color={colors.textSecondary} />
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
});

export default WorkoutIdleScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: layout.screenPaddingH, paddingTop: spacing.sm, paddingBottom: 100 },
  mast: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  wordmark: { fontSize: fontSize.xl, fontWeight: fontWeight.semibold, letterSpacing: -1.5, color: colors.text, flex: 1 },
  date: { fontSize: fontSize.sm, color: colors.textSecondary },
  account: { minWidth: layout.touchMin, minHeight: layout.touchMin, justifyContent: 'center', alignItems: 'center' },
  manage: { marginLeft: 'auto', minHeight: layout.touchMin, paddingHorizontal: spacing.xs, alignItems: 'center', flexDirection: 'row' },
  cover: { marginTop: spacing.sm, overflow: 'hidden', borderRadius: borderRadius.md, backgroundColor: colors.surface },
  coverImage: { opacity: 0.82 },
  coverShade: { backgroundColor: 'rgba(10,14,10,0.48)', justifyContent: 'flex-end', minHeight: 150, padding: spacing.md },
  heroLabel: { color: colors.text, fontSize: fontSize.sm },
  planTitle: { fontSize: fontSize.hero, color: colors.white, fontWeight: fontWeight.semibold, letterSpacing: -1.8 },
  planMeta: { color: colors.text, fontSize: fontSize.sm, fontVariant: ['tabular-nums'] },
  start: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: layout.buttonHeight,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
  },
  primaryStart: { backgroundColor: colors.primary, marginTop: spacing.sm, justifyContent: 'space-between' },
  secondaryStart: { marginTop: spacing.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  primaryLabel: { flexShrink: 1, color: colors.background, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  secondaryLabel: {
    flexShrink: 1, color: colors.primaryLight, fontSize: fontSize.md, fontWeight: fontWeight.semibold,
  },
  section: { marginTop: spacing.lg },
  sectionTitle: { color: colors.text, fontSize: fontSize.lg, fontWeight: fontWeight.semibold, marginBottom: spacing.sm },
  planRow: {
    paddingVertical: spacing.sm,
    gap: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  templateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.touchMin,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  templateIdentity: { flex: 1, gap: spacing.xs },
  rowTitle: { color: colors.text, fontSize: fontSize.md, fontWeight: fontWeight.medium },
  rowMeta: { color: colors.textSecondary, fontSize: fontSize.sm, fontVariant: ['tabular-nums'] },
  notes: { gap: spacing.sm, marginTop: spacing.md, padding: spacing.md, backgroundColor: colors.surface, borderRadius: borderRadius.md },
  notesTitle: { color: colors.text, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  note: { color: colors.textSecondary, fontSize: fontSize.sm, lineHeight: 20 },
});
