import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, fontSize, fontWeight, spacing } from '../theme';
import type { WorkoutSet } from '../types/database';
import { loggedRpe, setTypeNames } from '../utils/setTagUtils';
import HistorySetMarker from './HistorySetMarker';

interface Props {
  sets: WorkoutSet[];
  bodyweight?: boolean;
}

function formatLoad(weight: number | null, bodyweight: boolean): string {
  if (weight == null) return '—';
  if (bodyweight) return weight === 0 ? 'BW' : `${weight > 0 ? '+' : ''}${weight} lb`;
  return `${weight} lb`;
}

export default function HistorySetTable({ sets, bodyweight = false }: Props) {
  return (
    <View>
      <View style={styles.row} accessibilityRole="header">
        <Text style={[styles.header, styles.typeColumn]}>Set</Text>
        <Text style={[styles.header, styles.rpeColumn]}>RPE</Text>
        <Text style={[styles.header, styles.loadColumn]}>Load</Text>
        <Text style={[styles.header, styles.repsColumn]}>Reps</Text>
      </View>
      {sets.map(set => {
        const effort = loggedRpe(set);
        const load = formatLoad(set.weight, bodyweight);
        return <View key={set.id} style={styles.row} accessible
          accessibilityLabel={`${setTypeNames[set.tag]} set ${set.set_number}, RPE ${effort ?? 'not recorded'}, ${load === '—' ? 'load not recorded' : bodyweight && set.weight === 0 ? 'bodyweight' : load}, ${set.reps == null ? 'reps not recorded' : `${set.reps} reps`}`}>
          <View style={styles.typeColumn}><HistorySetMarker tag={set.tag} number={set.set_number} /></View>
          <Text style={[styles.value, styles.rpeColumn]}>{effort ?? '—'}</Text>
          <Text style={[styles.value, styles.loadColumn]}>{load}</Text>
          <Text style={[styles.value, styles.repsColumn]}>{set.reps ?? '—'}</Text>
        </View>;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingVertical: spacing.xs,
  },
  typeColumn: { width: 38 },
  rpeColumn: { width: 42, textAlign: 'center' },
  loadColumn: { flex: 1, textAlign: 'right' },
  repsColumn: { width: 45, textAlign: 'right' },
  header: { color: colors.textSecondary, fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  value: { color: colors.text, fontSize: fontSize.md, fontVariant: ['tabular-nums'] },
});
