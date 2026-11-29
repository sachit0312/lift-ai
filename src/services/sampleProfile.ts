import { Platform } from 'react-native';
import preferences from 'expo-sqlite/kv-store';

const PROFILE_KEY = 'liftai-sample-profile';

// The profile is chosen once per JS runtime. In-flight writes, auth callbacks
// and timers therefore cannot switch databases underneath an active operation.
function sampleSelected(): boolean {
  const defaultSample = process.env.EXPO_PUBLIC_LIFTAI_SAMPLE === '1';
  try {
    const selection = Platform.OS === 'web'
      ? globalThis.localStorage?.getItem(PROFILE_KEY)
      : preferences.getItemSync(PROFILE_KEY);
    return selection == null ? defaultSample : selection === '1';
  } catch {
    // An unavailable preferences store must not prevent the normal sign-in screen.
    return defaultSample;
  }
}

export const isSampleProfile = sampleSelected();

export async function switchSampleProfile(enabled: boolean) {
  const value = enabled ? '1' : '0';
  if (Platform.OS === 'web') {
    globalThis.localStorage.setItem(PROFILE_KEY, value);
    globalThis.location.reload();
    return;
  }
  await preferences.setItemAsync(PROFILE_KEY, value);
  const { reloadAppAsync } = await import('expo');
  await reloadAppAsync();
}
