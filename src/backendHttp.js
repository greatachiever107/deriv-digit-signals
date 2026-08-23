import { getAccessToken } from './auth.js';

const WS_URL = import.meta.env.VITE_BACKEND_WS_URL || 'ws://localhost:3001/ws';

// Derive the backend's plain HTTP base URL from its WebSocket URL, so
// there's only one backend-location env var to configure instead of two
// that have to be kept in sync (wss://host/ws -> https://host).
const HTTP_BASE = WS_URL.replace(/^ws/, 'http').replace(/\/ws\/?$/, '');

export async function authFetch(path, options = {}) {
  const token = getAccessToken();
  if (!token) throw new Error('You need to be signed in to do that.');

  const res = await fetch(`${HTTP_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    if (body.reconnectRequired) err.reconnectRequired = true;
    throw err;
  }
  return body;
}

// For endpoints that don't require a signed-in user, like the crypto
// payment info (wallet address + price) — that's not sensitive, so there's
// no reason to gate it behind auth or make the login screen a prerequisite
// for even seeing how to pay.
export async function publicFetch(path, options = {}) {
  const res = await fetch(`${HTTP_BASE}${path}`, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}
