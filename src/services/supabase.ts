import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { isSampleProfile } from './sampleProfile';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error('Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY env vars');
}

const ExpoSecureStoreAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

// A request on a stalled mobile connection must release the serialized sync queue.
const fetchWithDeadline: typeof fetch = async (input, init) => {
  if (isSampleProfile) throw new Error('Sample profile is offline');
  const controller = new AbortController();
  const original = init?.signal ?? (typeof input === 'object' && 'signal' in input ? input.signal : undefined);
  const abort = () => controller.abort();
  if (original?.aborted) abort();
  original?.addEventListener('abort', abort);
  const deadline = setTimeout(abort, 20000);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(deadline);
    original?.removeEventListener('abort', abort);
  }
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: { fetch: fetchWithDeadline },
  auth: {
    storage: isSampleProfile ? undefined : ExpoSecureStoreAdapter,
    autoRefreshToken: !isSampleProfile,
    persistSession: !isSampleProfile,
    detectSessionInUrl: !isSampleProfile,
  },
});

export async function deleteAccount(): Promise<void> {
  // TODO: Create corresponding Supabase Edge Function 'delete-account'
  const { error } = await supabase.functions.invoke('delete-account');
  if (error) throw error;
}
