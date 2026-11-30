import React, { useState, useEffect } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, fontSize, fontWeight, layout } from '../theme';

// ─── RestTimerBar (self-contained countdown, avoids parent re-renders every second) ───

export const RestTimerBar = React.memo(function RestTimerBar({
  endTime,
  totalSeconds,
  exerciseName,
  onAdjust,
  onDismiss,
}: {
  endTime: number;
  totalSeconds: number;
  exerciseName: string;
  onAdjust: (delta: number) => void;
  onDismiss: () => void;
}) {
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, Math.round((endTime - Date.now()) / 1000))
  );

  useEffect(() => {
    const update = () => {
      setRemaining(Math.max(0, Math.round((endTime - Date.now()) / 1000)));
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [endTime]);

  return (
    <View style={styles.restBar}>
      <View style={styles.restBarHeader}>
        <View style={styles.restContext}>
          <Ionicons name="timer-outline" size={17} color={colors.textSecondary} />
          <Text style={styles.restBarLabel}>Rest ·</Text>
          <Text style={styles.restExerciseName} numberOfLines={1} testID="rest-owner">{exerciseName}</Text>
        </View>
        <TouchableOpacity style={styles.restSkipBtn} onPress={onDismiss} accessibilityRole="button" accessibilityLabel="Skip rest">
          <Text style={styles.restSkipText}>Skip</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.restBarInner}>
        <View
          style={[
            styles.restBarFill,
            { width: `${totalSeconds > 0 ? Math.min(100, (remaining / totalSeconds) * 100) : 0}%` },
          ]}
        />
      </View>
      <View style={styles.restBarActions}>
        <TouchableOpacity style={styles.restAdjustBtn} onPress={() => onAdjust(-15)} accessibilityRole="button" accessibilityLabel="Reduce rest by 15 seconds">
          <Text style={styles.restAdjustText}>−15s</Text>
        </TouchableOpacity>
        <Text style={styles.restBarTime} testID="rest-countdown">
          {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
        </Text>
        <TouchableOpacity style={styles.restAdjustBtn} onPress={() => onAdjust(15)} accessibilityRole="button" accessibilityLabel="Add 15 seconds of rest">
          <Text style={styles.restAdjustText}>+15s</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
});

// ─── ElapsedTimer (self-contained, avoids parent re-renders) ───

export const ElapsedTimer = React.memo(function ElapsedTimer({ startedAt }: { startedAt: string }) {
  const [elapsed, setElapsed] = useState('00:00');
  useEffect(() => {
    const update = () => {
      const diff = Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000);
      const h = Math.floor(diff / 3600);
      const m = Math.floor((diff % 3600) / 60);
      const s = diff % 60;
      if (h > 0) {
        setElapsed(`${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
      } else {
        setElapsed(`${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
      }
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  return <Text style={styles.headerTimer}>{elapsed}</Text>;
});

const styles = StyleSheet.create({
  restBar: {
    maxWidth: 600,
    alignSelf: 'center',
    width: '100%',
  },
  restBarHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  restContext: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  restBarLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
  },
  restExerciseName: {
    flexShrink: 1,
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  restBarTime: {
    color: colors.primary,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    fontVariant: ['tabular-nums'],
  },
  restBarInner: {
    height: 2,
    borderRadius: 2,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  restBarFill: {
    height: '100%',
    backgroundColor: colors.primary,
    borderRadius: 2,
  },
  restBarActions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.xs,
  },
  restAdjustBtn: {
    paddingHorizontal: spacing.xs,
    minWidth: layout.touchMin,
    minHeight: layout.touchMin,
    justifyContent: 'center',
    alignItems: 'center',
  },
  restAdjustText: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  restSkipBtn: {
    minWidth: layout.touchMin,
    minHeight: layout.touchMin,
    justifyContent: 'center',
    alignItems: 'center',
  },
  restSkipText: {
    color: colors.primaryLight,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  headerTimer: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    fontVariant: ['tabular-nums'],
  },
});
