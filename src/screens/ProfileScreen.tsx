import React, { useState, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
  Modal,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout, modalStyles } from '../theme';
import { useAuth } from '../contexts/AuthContext';
import { supabase, deleteAccount } from '../services/supabase';
import { getFinishedWorkoutDates, getPRsThisWeek, getActiveWorkout, clearAllLocalData } from '../services/database';
import { parseWorkoutTime } from '../utils/format';
import { calculateStreak } from '../utils/streakCalculation';
import { SampleProfileButton } from '../components/SampleProfileButton';
import { isSampleProfile } from '../services/sampleProfile';
import * as Sentry from '@sentry/react-native';

interface Stats {
  totalWorkouts: number;
  thisMonth: number;
  prsThisWeek: number;
  streak: number;
}

export default function ProfileScreen() {
  const { user, session } = useAuth();
  const [stats, setStats] = useState<Stats>({
    totalWorkouts: 0,
    thisMonth: 0,
    prsThisWeek: 0,
    streak: 0,
  });
  const [loading, setLoading] = useState(true);
  const [tokenModalVisible, setTokenModalVisible] = useState(false);
  const [tokenCopied, setTokenCopied] = useState(false);
  const hasLoadedOnce = useRef(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        if (!hasLoadedOnce.current) setLoading(true);
        try {
          const [dates, prsThisWeek] = await Promise.all([getFinishedWorkoutDates(), getPRsThisWeek()]);

          const now = new Date();
          const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

          const thisMonth = dates.filter(date => parseWorkoutTime(date) >= monthStart.getTime()).length;
          const streak = calculateStreak(dates);

          if (!cancelled) {
            setStats({
              totalWorkouts: dates.length,
              thisMonth,
              prsThisWeek,
              streak,
            });
          }
        } catch (error) {
          Sentry.captureException(error);
        } finally {
          if (!cancelled) {
            hasLoadedOnce.current = true;
            setLoading(false);
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, []),
  );

  const statCards = useMemo(() => [
    { label: 'Total Workouts', value: String(stats.totalWorkouts) },
    { label: 'This Month', value: String(stats.thisMonth) },
    { label: 'PRs This Week', value: String(stats.prsThisWeek) },
    { label: 'Streak', value: stats.streak ? `${stats.streak} day${stats.streak === 1 ? '' : 's'}` : '—' },
  ], [stats]);

  const handleLogout = async () => {
    try {
      if (await getActiveWorkout()) {
        Alert.alert('Workout in progress', 'Finish or discard your workout before signing out.');
        return;
      }
    } catch (error) {
      Sentry.captureException(error);
      Alert.alert('Could not check your workout', 'Please try again.');
      return;
    }
    Alert.alert('Sign out?', 'You can sign back in with this account.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', onPress: async () => {
        try {
          const { error } = await supabase.auth.signOut();
          if (error) throw error;
        } catch (error) {
          Sentry.captureException(error);
          Alert.alert('Could not sign out', 'Please try again.');
        }
      } },
    ]);
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete Account?',
      'This will permanently delete your account and all data. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            Alert.alert(
              'Are you absolutely sure?',
              'All your workout data will be permanently lost.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Yes, Delete My Account',
                  style: 'destructive',
                  onPress: async () => {
                    try {
                      await deleteAccount();
                    } catch (e: unknown) {
                      Alert.alert(
                        'Error',
                        e instanceof Error ? e.message : 'Failed to delete account. Please try again.',
                      );
                      return;
                    }
                    // deleteAccount succeeded — Supabase account is gone.
                    // signOut and clearAllLocalData are best-effort.
                    try {
                      await supabase.auth.signOut();
                    } catch (signOutErr) {
                      if (__DEV__) console.error('signOut after deleteAccount failed:', signOutErr);
                    }
                    try {
                      await clearAllLocalData();
                    } catch (clearErr) {
                      if (__DEV__) console.error('clearAllLocalData after deleteAccount failed:', clearErr);
                    }
                  },
                },
              ],
            );
          },
        },
      ],
    );
  };

  const handleGetMCPToken = () => {
    setTokenCopied(false);
    setTokenModalVisible(true);
  };

  const handleCopyToken = async () => {
    if (session?.access_token) {
      try {
        await Clipboard.setStringAsync(session.access_token);
        setTokenCopied(true);
      } catch (error) {
        Sentry.captureException(error);
        Alert.alert('Could not copy the token', 'Please try again.');
      }
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom']}>
        <ActivityIndicator color={colors.primary} size="large" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
      {/* Profile header */}
      <View style={styles.profileHeader}>
        <Text accessibilityRole="header" style={styles.title}>{isSampleProfile ? 'Sample profile' : 'Profile'}</Text>
        <Text style={styles.subtitle}>{isSampleProfile ? 'Practice workouts are saved on this device.' : user?.email ?? 'Athlete'}</Text>
      </View>

      <Text style={styles.sectionTitle}>Training</Text>
      <View style={styles.statsGrid}>
        {statCards.map(card => (
          <View key={card.label} style={styles.statCard}>
            <Text style={styles.statValue}>{card.value}</Text>
            <Text style={styles.statLabel}>{card.label}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.sectionTitle}>Profiles</Text>
      <SampleProfileButton inProfile />
      {!isSampleProfile && <>
      <Text style={styles.sectionTitle}>Account access</Text>
      <TouchableOpacity style={styles.mcpTokenButton} onPress={handleGetMCPToken} testID="mcp-token-btn">
        <Ionicons name="key-outline" size={20} color={colors.primary} />
        <Text style={styles.mcpTokenText}>Coach connection</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.logoutButton} onPress={handleLogout} testID="logout-btn">
        <Ionicons name="log-out-outline" size={20} color={colors.error} />
        <Text style={styles.logoutText}>Sign out</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.deleteAccountButton} onPress={handleDeleteAccount} testID="delete-account-btn">
        <Ionicons name="trash-outline" size={20} color={colors.error} />
        <Text style={styles.deleteAccountText}>Delete Account</Text>
      </TouchableOpacity>
      </>}
      </ScrollView>

      {/* MCP Token Modal */}
      <Modal
        visible={tokenModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setTokenModalVisible(false)}
      >
        <View style={[modalStyles.overlay, { padding: spacing.lg }]}>
          <View style={styles.modalContent}>
            <Text style={[modalStyles.title, { textAlign: 'center' }]}>MCP API Token</Text>
            <Text style={styles.modalDescription}>
              Copy this private access token into your Lift AI MCP client. Get a fresh token here when it expires.
            </Text>


            <TouchableOpacity
              style={[styles.copyButton, tokenCopied && styles.copyButtonSuccess]}
              onPress={handleCopyToken}
            >
              <Ionicons
                name={tokenCopied ? 'checkmark' : 'copy-outline'}
                size={20}
                color={tokenCopied ? colors.success : colors.text}
              />
              <Text style={[styles.copyButtonText, tokenCopied && styles.copyButtonTextSuccess]}>
                {tokenCopied ? 'Copied!' : 'Copy Token'}
              </Text>
            </TouchableOpacity>


            <TouchableOpacity
              style={styles.closeButton}
              onPress={() => setTokenModalVisible(false)}
            >
              <Text style={styles.closeButtonText}>Done</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  centered: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: layout.screenPaddingH,
    paddingBottom: spacing.xxl,
  },
  profileHeader: { paddingTop: spacing.lg, paddingBottom: spacing.md },
  sectionTitle: { color: colors.textSecondary, fontSize: fontSize.sm, marginVertical: spacing.md },
  title: {
    color: colors.text,
    fontSize: fontSize.title,
    letterSpacing: -1,
    fontWeight: fontWeight.semibold,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    marginTop: spacing.xxs,
  },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  statCard: { width: '50%', paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  statValue: {
    color: colors.text,
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
  },
  statLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.xs,
    marginTop: spacing.xs,
  },
  mcpTokenButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    marginTop: spacing.lg,
    minHeight: layout.buttonHeight,
  },
  mcpTokenText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    marginTop: spacing.lg,
    minHeight: layout.touchMin,
  },
  logoutText: {
    color: colors.error,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  deleteAccountButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    marginTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    minHeight: layout.touchMin,
  },
  deleteAccountText: {
    color: colors.error,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    width: '100%',
    maxWidth: 400,
  },
  modalDescription: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    textAlign: 'center',
    marginBottom: spacing.lg,
    lineHeight: 22,
  },
  copyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surfaceLight,
    borderRadius: borderRadius.md,
    paddingVertical: spacing.md,
    marginBottom: spacing.lg,
    minHeight: layout.buttonHeight,
  },
  copyButtonSuccess: {
    backgroundColor: colors.success + '20',
  },
  copyButtonText: {
    color: colors.text,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  copyButtonTextSuccess: {
    color: colors.success,
  },
  closeButton: {
    backgroundColor: colors.primary,
    borderRadius: borderRadius.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
    minHeight: layout.buttonHeight,
    justifyContent: 'center',
  },
  closeButtonText: {
    color: colors.background,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});
