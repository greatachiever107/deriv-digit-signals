import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(url && anonKey);

if (!supabaseConfigured) {
  console.warn(
    '[auth] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set — login will not work until these are configured. See AUTH_BILLING_SETUP.md.'
  );
}

// "Remember me" is implemented for real here, not as a decorative
// checkbox: when checked, the session is written to localStorage (default
// Supabase behavior — survives closing the browser). When unchecked, it
// goes to sessionStorage instead, which the browser clears the moment the
// tab/window closes. setRememberMe() is called by the sign-in form right
// before signing in; it only affects where the NEXT session gets written.
let rememberMe = true;
export function setRememberMe(value) {
  rememberMe = value;
}

const dualStorage = {
  getItem: (key) => localStorage.getItem(key) ?? sessionStorage.getItem(key),
  setItem: (key, value) => {
    if (rememberMe) {
      localStorage.setItem(key, value);
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, value);
      localStorage.removeItem(key);
    }
  },
  removeItem: (key) => {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  },
};

// A placeholder client is created either way so importing modules don't
// have to null-check everywhere — calls against it will just fail
// gracefully (caught and surfaced as an error message) until real
// credentials are set.
export const supabase = createClient(
  url || 'https://placeholder.supabase.co',
  anonKey || 'placeholder-anon-key',
  { auth: { storage: dualStorage } }
);

