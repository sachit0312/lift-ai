export const colors = {
  background: '#151715',
  surface: '#20231F',
  surfaceLight: '#282D25',
  border: '#3B4037',
  primary: '#D1E99A',
  primaryLight: '#D6E8B8',
  primaryDim: '#394E30',
  accent: '#E2AC89',
  success: '#A9D4AC',
  warning: '#E2BE86',
  error: '#F09285',
  text: '#F3F2E9',
  textSecondary: '#B9BEB2',
  textMuted: '#A4AB9F',
  white: '#FFFFFF',
  black: '#000000',
  overlay: 'rgba(0,0,0,0.6)',
  primaryPlaceholder: '#C0D5A5',
  successBg: 'rgba(82, 199, 124, 0.08)',
  errorBg: 'rgba(240, 82, 82, 0.08)',
  warningBg: 'rgba(255, 183, 77, 0.08)',
  borderSubtle: '#2B3029',
  primaryMuted: 'rgba(209, 233, 154, 0.12)',
  primaryBorderSubtle: 'rgba(209, 233, 154, 0.2)',
  info: '#A9CADE',
};

export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const fontSize = {
  xs: 11,
  sm: 13,
  md: 15,
  lg: 18,
  xl: 22,
  xxl: 28,
  title: 34,
  hero: 42,
} as const;

export const fontWeight = {
  regular: '400' as const,
  medium: '500' as const,
  semibold: '600' as const,
  bold: '700' as const,
};

export const layout = {
  screenPaddingH: 20,
  cardGap: 12,
  cardPadding: 16,
  sectionGap: 32,
  inputHeight: 48,
  buttonHeight: 50,
  buttonHeightSm: 44,
  touchMin: 44,
} as const;

export const borderRadius = {
  sm: 6,
  md: 10,
  lg: 16,
  xl: 24,
  full: 9999,
} as const;
