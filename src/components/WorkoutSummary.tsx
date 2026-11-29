import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { TemplateUpdatePlan } from '../utils/setDiff';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from '../theme';

interface WorkoutSummaryProps {
  summaryStats: { exercises: number; sets: number; duration: string };
  templateUpdatePlan: TemplateUpdatePlan | null;
  templateChangeDescriptions: string[];
  onUpdateTemplate: () => void;
  onDismiss: () => void;
}

const SummaryStat = React.memo(function SummaryStat({ label, value, icon }: { label: string; value: string; icon?: keyof typeof Ionicons.glyphMap }) {
  return (
    <View style={styles.summaryStatRow}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {icon && <Ionicons name={icon} size={16} color={colors.textSecondary} style={{ marginRight: spacing.sm }} />}
        <Text style={styles.summaryStatLabel}>{label}</Text>
      </View>
      <Text style={styles.summaryStatValue}>{value}</Text>
    </View>
  );
});

export default function WorkoutSummary({
  summaryStats,
  templateUpdatePlan,
  templateChangeDescriptions,
  onUpdateTemplate,
  onDismiss,
}: WorkoutSummaryProps) {
  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView contentContainerStyle={styles.summaryContainer}>
        <View style={styles.savedMark}><Ionicons name="checkmark" size={23} color={colors.background} /></View>
        <Text style={styles.summaryTitle}>Workout saved</Text>
        <Text style={styles.summarySubtitle}>View your sets in Progress → Journal.</Text>
        <View style={styles.summaryCard}>
          <SummaryStat label="Time trained" value={summaryStats.duration} icon="time-outline" />
          <SummaryStat label="Exercises" value={String(summaryStats.exercises)} icon="barbell-outline" />
          <SummaryStat label="Sets" value={String(summaryStats.sets)} icon="layers-outline" />
        </View>
        {templateUpdatePlan && (
          <View style={styles.templateUpdateSection}>
            <Text style={styles.templateUpdateTitle}>Routine changes</Text>
            <View style={styles.templateUpdateCard}>
              {templateChangeDescriptions.map((desc) => (
                <View key={desc} style={styles.templateChangeRow}>
                  <Ionicons
                    name={desc.includes('order') ? 'swap-vertical' : 'fitness'}
                    size={16}
                    color={colors.primary}
                    style={{ marginRight: spacing.sm }}
                  />
                  <Text style={styles.templateChangeText}>{desc}</Text>
                </View>
              ))}
            </View>
            <TouchableOpacity style={styles.updateTemplateBtn} onPress={onUpdateTemplate}>
              <Text style={styles.updateTemplateBtnText}>Update routine</Text>
            </TouchableOpacity>
          </View>
        )}
        <TouchableOpacity style={styles.primaryBtn} onPress={onDismiss}>
          <Text style={styles.primaryBtnText}>Done</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  summaryContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: layout.screenPaddingH,
    paddingVertical: spacing.xxl,
  },
  savedMark: {
    width: 48,
    height: 48,
    borderRadius: borderRadius.full,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  summaryTitle: {
    color: colors.text,
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.xs,
  },
  summarySubtitle: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
    marginBottom: spacing.xl,
  },
  summaryCard: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.xl,
  },
  summaryStatRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  summaryStatLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
  },
  summaryStatValue: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.bold,
  },
  templateUpdateSection: {
    marginBottom: spacing.xl,
  },
  templateUpdateTitle: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  templateUpdateCard: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.sm,
    marginBottom: spacing.md,
  },
  templateChangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.xs,
  },
  templateChangeText: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    flex: 1,
  },
  updateTemplateBtn: {
    backgroundColor: colors.surface,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: layout.touchMin,
    borderWidth: 1,
    borderColor: colors.border,
  },
  updateTemplateBtnText: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.bold,
  },
  primaryBtn: {
    backgroundColor: colors.primary,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.sm,
    alignItems: 'center',
    minHeight: layout.buttonHeight,
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: colors.background,
    fontSize: fontSize.md,
    fontWeight: fontWeight.bold,
  },
});
