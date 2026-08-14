import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(url && anonKey);

if (!supabaseConfigured) {
  console.warn(
    '[auth] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set — login will not work until these are configured. See AUTH_BILLING_SETUP.md.'
  );
}

// A placeholder client is created either way so importing modules don't
// have to null-check everywhere — calls against it will just fail
// gracefully (caught and surfaced as an error message) until real
// credentials are set.
export const supabase = createClient(
  url || 'https://placeholder.supabase.co',
  anonKey || 'placeholder-anon-key'
);
