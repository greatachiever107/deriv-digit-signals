// Single "active" symbol state — used by the header, the digit tape, and
// the Even/Odd and Digits Over/Under tabs. The backend already maintains a
// buffer for every market, so switching symbols here is just switching
// which one we're reading from — no new subscription needed.
import * as backend from './backendSocket.js';

export const state = {
  symbol: 'R_100',
  digits: [],
  lastPrice: null,
  tickCount: 0,
  status: 'connecting',
  phase: null,
  cycle: null,
  accuracy: null,
  parity: null,
  parityAccuracy: null,
  parityOutcomes: [],
};

const subscribers = new Set();

export function subscribe(cb) {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

function notify() {
  subscribers.forEach((cb) => cb(state));
}

function syncFromBackend() {
  const snap = backend.getSnapshot(state.symbol);
  if (snap) {
    state.digits = snap.digits;
    state.lastPrice = snap.lastPrice;
    state.tickCount = snap.tickCount;
    state.phase = snap.phase;
    state.cycle = snap.cycle;
    state.accuracy = snap.accuracy;
    state.parity = snap.parity;
    state.parityAccuracy = snap.parityAccuracy;
    state.parityOutcomes = snap.parityOutcomes || [];
  }
  notify();
}

backend.onUpdate((symbol) => {
  if (symbol === null || symbol === state.symbol) syncFromBackend();
});

backend.onStatus((status) => {
  state.status = status;
  notify();
});

export function init(tokenGetter) {
  backend.init(tokenGetter);
}

export function reconnectNow() {
  backend.reconnectNow();
}

export function changeSymbol(symbol) {
  state.symbol = symbol;
  state.digits = [];
  state.tickCount = 0;
  syncFromBackend();
}

export function lastDigits(n) {
  return state.digits.slice(-n);
}
