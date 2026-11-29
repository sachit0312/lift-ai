import { StyleSheet } from 'react-native';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from './tokens';

export const authStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  inner: {
    flexGrow: 1,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
    justifyContent: 'center',
  },
  wordmark: { color: colors.text, fontSize: fontSize.xl, fontWeight: fontWeight.semibold, letterSpacing: -1.5, marginBottom: spacing.xl },
  label: { color: colors.textSecondary, fontSize: fontSize.sm, marginBottom: spacing.xs },
  title: {
    color: colors.text,
    fontSize: fontSize.title,
    fontWeight: fontWeight.semibold,
    letterSpacing: -1.2,
    marginBottom: spacing.lg,
  },
  errorText: {
    color: colors.error,
    fontSize: fontSize.sm,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  input: {
    backgroundColor: colors.surface,
    color: colors.text,
    fontSize: fontSize.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    marginBottom: spacing.md,
  },
  primaryButton: {
    backgroundColor: colors.primary,
    borderRadius: borderRadius.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
    marginTop: spacing.sm,
    minHeight: layout.buttonHeight,
    justifyContent: 'center',
  },
  primaryButtonText: {
    color: colors.background,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  disabledButton: {
    opacity: 0.6,
  },
  switchLink: {
    minHeight: layout.touchMin,
    justifyContent: 'center',
    marginTop: spacing.md,
    alignItems: 'center',
  },
  switchText: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
  },
  switchTextBold: {
    color: colors.primary,
    fontWeight: fontWeight.semibold,
  },
});
