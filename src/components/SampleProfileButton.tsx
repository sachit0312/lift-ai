import React, { useRef, useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity } from 'react-native';
import * as Sentry from '@sentry/react-native';
import { getActiveWorkout } from '../services/database';
import { isSampleProfile, switchSampleProfile } from '../services/sampleProfile';
import { prepareSampleProfile } from '../services/sampleData';
import { colors, layout, spacing, fontWeight } from '../theme';

export function SampleProfileButton({ inProfile = false }: { inProfile?: boolean }) {
  const [switching, setSwitching] = useState(false);
  const switchingRef = useRef(false);
  async function switchProfile() {
    if (switchingRef.current) return;
    switchingRef.current = true;
    setSwitching(true);
    try {
      if (inProfile && await getActiveWorkout()) {
        Alert.alert('Workout in progress', 'Finish or discard the current workout before switching profiles.');
        return;
      }
      await switchSampleProfile(!isSampleProfile);
    } catch (error) {
      Sentry.captureException(error);
      Alert.alert('Could not switch profiles', 'Please try again.');
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
  }
  function confirmReset() {
    Alert.alert('Reset sample workouts?', 'Replace your practice edits with the original workouts and a new plan dated today.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reset sample workouts', style: 'destructive', onPress: async () => {
        if (switchingRef.current) return;
        switchingRef.current = true;
        setSwitching(true);
        try {
          await prepareSampleProfile(true);
          await switchSampleProfile(true);
        } catch (error) {
          Sentry.captureException(error);
          Alert.alert('Could not reset sample workouts', error instanceof Error ? error.message : 'Please try again.');
        } finally {
          switchingRef.current = false;
          setSwitching(false);
        }
      } },
    ]);
  }
  return (
    <>
      {inProfile && isSampleProfile && (
        <TouchableOpacity accessibilityRole="button" disabled={switching} onPress={confirmReset}
          testID="reset-sample-btn" style={styles.action}>
          <Text style={styles.resetLabel}>Reset sample workouts</Text>
        </TouchableOpacity>
      )}
      <TouchableOpacity accessibilityRole="button" disabled={switching} onPress={switchProfile}
        testID="sample-profile-btn" style={[styles.action, styles.switchAction]}>
        <Text style={styles.switchLabel}>
          {isSampleProfile ? 'Leave sample profile' : 'Explore sample profile'}
        </Text>
      </TouchableOpacity>
    </>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', justifyContent: 'center', minHeight: layout.touchMin },
  switchAction: { marginTop: spacing.sm },
  switchLabel: { color: colors.primaryLight, fontWeight: fontWeight.semibold },
  resetLabel: { color: colors.textSecondary },
});
