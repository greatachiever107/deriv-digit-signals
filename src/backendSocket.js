// Connection to our own backend (see /backend in the project root, deployed
// separately on Render) instead of connecting to Deriv directly. The
// backend owns one shared upstream connection to Deriv and broadcasts live
// state to every browser — this file is just the client side of that.
const WS_URL = import.meta.env.VITE_BACKEND_WS_URL || 'ws://localhost:3001/ws';
const MAX_BUFFER = 500;

let getToken = () => null; // set via init(); called fresh on every connect so a refreshed token is always used
let ws = null;
let reconnectAttempts = 0;
let reconnectTimer = null;
let status = 'connecting';
let unauthorized = false; // true if the backend rejected us for auth/subscription reasons — don't keep retrying blindly

const marketState = new Map(); // symbol -> { name, digits, lastPrice, tickCount, phase, cycle, accuracy }
const updateListeners = new Set(); // called with the affected symbol, or null for a bulk update
const statusListeners = new Set();
const mlListeners = new Set();
const botListeners = new Set(); // called with { type, ...payload } for any bot:* message — private to the signed-in user

let mlState = { symbol: null, lastResult: null, lastClassicalResult: null, lastEnsembleResult: null };

function emitUpdate(symbol) {
  updateListeners.forEach((cb) => cb(symbol));
}

function emitStatus() {
  statusListeners.forEach((cb) => cb(status));
}

function emitMl() {
  mlListeners.forEach((cb) => cb(mlState));
}

function mergeSnapshot(m) {
  const existing = marketState.get(m.symbol);
  marketState.set(m.symbol, {
    name: m.name,
    digits: m.digits || (existing ? existing.digits : []),
    lastPrice: m.lastPrice,
    tickCount: m.tickCount,
    phase: m.phase,
    cycle: m.cycle,
    accuracy: m.accuracy,
    differsAccuracy: m.differsAccuracy,
    parity: m.parity,
    parityAccuracy: m.parityAccuracy,
    parityOutcomes: m.parityOutcomes || (existing ? existing.parityOutcomes : []),
  });
}

function connect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  unauthorized = false;
  status = 'connecting';
  emitStatus();

  const token = getToken();
  const url = token ? `${WS_URL}?token=${encodeURIComponent(token)}` : WS_URL;
  ws = new WebSocket(url);

  ws.onopen = () => {
    reconnectAttempts = 0;
  };

  ws.onmessage = (msg) => {
    const data = JSON.parse(msg.data);

    switch (data.type) {
      case 'snapshot': {
        data.markets.forEach(mergeSnapshot);
        emitUpdate(null);
        break;
      }
      case 'status': {
        status = data.status;
        emitStatus();
        break;
      }
      case 'tick': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.digits = [...s.digits, data.digit].slice(-MAX_BUFFER);
        s.lastPrice = data.quote;
        s.tickCount = data.tickCount;
        emitUpdate(data.symbol);
        break;
      }
      case 'cycle': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.cycle = data.result;
        emitUpdate(data.symbol);
        break;
      }
      case 'phase': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.phase = data.phase;
        emitUpdate(data.symbol);
        break;
      }
      case 'accuracy': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.accuracy = data.accuracy;
        s.differsAccuracy = data.differsAccuracy;
        emitUpdate(data.symbol);
        break;
      }
      case 'parity': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.parity = data.result;
        emitUpdate(data.symbol);
        break;
      }
      case 'parityAccuracy': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.parityAccuracy = data.accuracy;
        emitUpdate(data.symbol);
        break;
      }
      case 'parityOutcome': {
        const s = marketState.get(data.symbol);
        if (!s) break;
        s.parityOutcomes = [...(s.parityOutcomes || []), data.outcome].slice(-30);
        emitUpdate(data.symbol);
        break;
      }
      case 'mlState': {
        mlState = {
          symbol: data.symbol,
          lastResult: data.lastResult,
          lastClassicalResult: data.lastClassicalResult,
          lastEnsembleResult: data.lastEnsembleResult,
        };
        emitMl();
        break;
      }
      case 'ml': {
        mlState = { ...mlState, symbol: data.result.symbol, lastResult: data.result };
        emitMl();
        break;
      }
      case 'classicalMl': {
        mlState = { ...mlState, symbol: data.result.symbol, lastClassicalResult: data.result };
        emitMl();
        break;
      }
      case 'ensemble': {
        mlState = { ...mlState, symbol: data.result.symbol, lastEnsembleResult: data.result };
        emitMl();
        break;
      }
      case 'bot:tradePlaced':
      case 'bot:trade':
      case 'bot:error':
      case 'bot:paused':
      case 'bot:reconnected': {
        botListeners.forEach((cb) => cb(data));
        break;
      }
      default:
        break;
    }
  };

  ws.onerror = () => {
    console.error('[backend] WebSocket error — is the backend running/reachable at', WS_URL, '?');
  };

  ws.onclose = (event) => {
    // 4001 = the backend rejected us for auth/subscription reasons (see
    // server.js). Retrying immediately with the same token would just
    // get rejected again — back off harder and let the UI's auth gate
    // (which reacts to subscription state independently) be the thing
    // that decides when to try again, rather than hammering the backend.
    if (event.code === 4001) {
      unauthorized = true;
      status = 'unauthorized';
      emitStatus();
      reconnectTimer = setTimeout(connect, 15000);
      return;
    }

    status = 'disconnected — retrying…';
    emitStatus();
    reconnectAttempts += 1;
    const delay = Math.min(1000 * 2 ** reconnectAttempts, 15000);
    reconnectTimer = setTimeout(connect, delay);
  };
}

export function init(tokenGetter) {
  getToken = tokenGetter || (() => null);
  connect();
}

// Call after a sign-in or subscription change so a previously-rejected
// connection retries immediately with the new token, instead of waiting
// out the 15s backoff above.
export function reconnectNow() {
  connect();
}

// Fires on any update. If symbol is null, it's a bulk/initial update —
// callers that care about a specific symbol should just re-check their
// own market's snapshot rather than assuming symbol !== null.
export function onUpdate(cb) {
  updateListeners.add(cb);
  return () => updateListeners.delete(cb);
}

export function onStatus(cb) {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
}

export function getStatus() {
  return status;
}

export function getMarkets() {
  return [...marketState.entries()]
    .map(([symbol, s]) => ({ symbol, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getSnapshot(symbol) {
  return marketState.get(symbol) || null;
}

export function getDigits(symbol, n) {
  const s = marketState.get(symbol);
  if (!s) return [];
  return n ? s.digits.slice(-n) : s.digits;
}

export function getAllSnapshots() {
  return [...marketState.entries()].map(([symbol, s]) => ({ symbol, ...s }));
}

export function onMl(cb) {
  mlListeners.add(cb);
  return () => mlListeners.delete(cb);
}

export function getMlState() {
  return mlState;
}

function send(message) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

export function startMl(symbol) {
  send({ type: 'ml:start', symbol });
}

export function stopMl() {
  send({ type: 'ml:stop' });
}

// Bot start/stop themselves go through authFetch (REST) in backendHttp.js,
// not this socket — this is just for the live trade/error stream bots push
// back once running, which is private per-user (the backend only ever
// sends these to the socket belonging to the user whose bot generated them).
export function onBotEvent(cb) {
  botListeners.add(cb);
  return () => botListeners.delete(cb);
}
