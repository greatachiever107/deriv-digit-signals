// Thin wrapper over backendSocket for the Matches/Differs card view. The
// backend already discovers markets, maintains buffers, and runs analysis
// cycles centrally — this module just exposes that in the shape the card
// view expects.
import * as backend from './backendSocket.js';

let marketsList = [];
let loadPromise = null;

export function loadMarkets() {
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    const existing = backend.getMarkets();
    if (existing.length > 0) {
      marketsList = existing;
      resolve(marketsList);
      return;
    }

    // Render's free-tier backend can take up to ~60s to wake from a cold
    // start, so this needs real headroom beyond that — a shorter timeout
    // was firing WHILE the backend was still waking up, and since nothing
    // retried afterward, the UI stayed on the static fallback list even
    // after the backend came online moments later.
    const timeoutId = setTimeout(() => {
      unsub();
      loadPromise = null; // allow a fresh attempt on retry
      reject(new Error('Timed out waiting for markets from the backend'));
    }, 65000);

    const unsub = backend.onUpdate(() => {
      const list = backend.getMarkets();
      if (list.length > 0) {
        clearTimeout(timeoutId);
        marketsList = list;
        resolve(marketsList);
        unsub();
      }
    });
  });

  return loadPromise;
}

export function getMarkets() {
  return marketsList;
}

// Fires whenever this symbol's snapshot changes (tick, cycle, phase, or
// accuracy update) with the latest snapshot.
export function subscribeMarket(symbol, callback) {
  return backend.onUpdate((updatedSymbol) => {
    if (updatedSymbol === null || updatedSymbol === symbol) {
      const snap = backend.getSnapshot(symbol);
      if (snap) callback(snap);
    }
  });
}

export function getMarketDigits(symbol, n) {
  return backend.getDigits(symbol, n);
}

export function getMarketSnapshot(symbol) {
  return backend.getSnapshot(symbol);
}
