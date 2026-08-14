import { supabase, supabaseConfigured } from './supabaseClient.js';

export const authState = {
  ready: false, // becomes true once the initial session check has resolved
  session: null, // Supabase session object, or null when signed out
  profile: null, // { id, email, subscription_status, plan, current_period_end, stripe_customer_id }
  passwordRecovery: false, // true while the user is on a password-reset link, before they set a new password
};

const listeners = new Set();
export function onAuthChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
function notify() {
  listeners.forEach((cb) => cb(authState));
}

async function fetchProfile(userId) {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).single();
  if (error) {
    console.warn('[auth] failed to load profile', error.message);
    return null;
  }
  return data;
}

export async function initAuth() {
  if (!supabaseConfigured) {
    authState.ready = true;
    notify();
    return () => {};
  }

  const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
    if (event === 'PASSWORD_RECOVERY') authState.passwordRecovery = true;
    authState.session = session;
    authState.profile = session ? await fetchProfile(session.user.id) : null;
    authState.ready = true;
    notify();
  });

  const { data: { session } } = await supabase.auth.getSession();
  authState.session = session;
  authState.profile = session ? await fetchProfile(session.user.id) : null;
  authState.ready = true;
  notify();

  return () => subscription.unsubscribe();
}

export async function refreshProfile() {
  if (!authState.session) return;
  authState.profile = await fetchProfile(authState.session.user.id);
  notify();
}

export async function signUp(email, password) {
  return supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: window.location.origin },
  });
}

export async function signIn(email, password) {
  return supabase.auth.signInWithPassword({ email, password });
}

export async function signOut() {
  return supabase.auth.signOut();
}

export async function requestPasswordReset(email) {
  return supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin,
  });
}

export async function updatePassword(newPassword) {
  const result = await supabase.auth.updateUser({ password: newPassword });
  if (!result.error) authState.passwordRecovery = false;
  return result;
}

export function isSubscribed() {
  const p = authState.profile;
  return p?.is_admin === true || p?.subscription_status === 'active';
}

// Supabase access tokens are short-lived and auto-refreshed by the client
// library — always read the current one fresh rather than caching it,
// so a long-open tab doesn't end up handing the backend a stale token.
export function getAccessToken() {
  return authState.session?.access_token || null;
}

