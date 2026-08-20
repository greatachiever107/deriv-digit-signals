import './style.css';
import { state, subscribe, init, changeSymbol } from './store.js';
import { loadMarkets } from './multiMarket.js';
import { onUpdate, getAllSnapshots } from './backendSocket.js';
import * as matchesDiffers from './tabs/matchesDiffers.js';
import * as evenOdd from './tabs/evenOdd.js';
import * as digits from './tabs/digits.js';
import * as mlLab from './tabs/mlLab.js';
import * as bots from './tabs/bots.js';
import { initAuth, onAuthChange, isSubscribed, getAccessToken } from './auth.js';
import { mountGate, mountAccountWidget } from './authUI.js';
import { supabaseConfigured } from './supabaseClient.js';

const tabs = {
  'matches-differs': matchesDiffers,
  'even-odd': evenOdd,
  'digits': digits,
  'ml-lab': mlLab,
  'bots': bots,
};

const els = {
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  symbolSelect: document.getElementById('symbolSelect'),
  lastPrice: document.getElementById('lastPrice'),
  tickCount: document.getElementById('tickCount'),
  tape: document.getElementById('tape'),
  tapeSymbol: document.getElementById('tapeSymbol'),
  tabsNav: document.getElementById('tabs'),
  tabContent: document.getElementById('tabContent'),
  themeToggle: document.getElementById('themeToggle'),
  marketsLive: document.getElementById('marketsLive'),
  avgAccuracy: document.getElementById('avgAccuracy'),
  appRoot: document.getElementById('appRoot'),
  authGate: document.getElementById('authGate'),
  accountWidget: document.getElementById('accountSettingsWidget'),
  landingWrap: document.getElementById('landingWrap'),
};

const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function resolveSystemTheme() {
  return systemDarkQuery.matches ? 'dark' : 'light';
}

function applyTheme(theme) {
  const effective = theme === 'system' ? resolveSystemTheme() : theme;
  if (effective === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  localStorage.setItem('theme', theme);
  [...els.themeToggle.children].forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === theme);
  });
}

els.themeToggle.addEventListener('click', (e) => {
  const choice = e.target.closest('button')?.dataset.themeChoice;
  if (choice) applyTheme(choice);
});

systemDarkQuery.addEventListener('change', () => {
  if (localStorage.getItem('theme') === 'system') applyTheme('system');
});

applyTheme(localStorage.getItem('theme') || 'light');

let activeTab = 'matches-differs';
let unmountCurrentTab = null;
let lastRenderedTickCount = 0;

function renderHeader() {
  els.lastPrice.textContent = state.lastPrice ?? '—';
  els.tickCount.textContent = state.tickCount;
  els.tapeSymbol.textContent = state.symbol;

  els.statusText.textContent = state.status;
  els.statusDot.className = 'dot' + (
    state.status === 'live' ? ' live' :
    /error|disconnected/i.test(state.status) ? ' err' : ''
  );

  // append a tape chip whenever a new tick has landed
  if (state.tickCount !== lastRenderedTickCount && state.digits.length > 0) {
    lastRenderedTickCount = state.tickCount;
    const digit = state.digits[state.digits.length - 1];
    const chip = document.createElement('div');
    chip.className = 'chip newest ' + (digit % 2 === 0 ? 'even' : 'odd');
    chip.textContent = digit;
    els.tape.appendChild(chip);

    const chips = els.tape.querySelectorAll('.chip');
    chips.forEach((c, i) => { if (i < chips.length - 1) c.classList.remove('newest'); });

    while (els.tape.children.length > 26) {
      els.tape.removeChild(els.tape.firstChild);
    }
  }
}

function switchTab(tabId) {
  if (unmountCurrentTab) unmountCurrentTab();
  activeTab = tabId;
  [...els.tabsNav.children].forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  els.tabContent.innerHTML = '';
  unmountCurrentTab = tabs[tabId].mount(els.tabContent);
}

els.tabsNav.addEventListener('click', (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  const tabId = e.target.dataset.tab;
  if (tabId && tabId !== activeTab) switchTab(tabId);
});

els.symbolSelect.addEventListener('change', (e) => {
  changeSymbol(e.target.value);
  els.tape.innerHTML = '';
  lastRenderedTickCount = 0;
});

async function populateMarkets(retriesLeft = 3) {
  try {
    const marketList = await loadMarkets();
    if (marketList.length === 0) return; // keep the static fallback in index.html

    els.symbolSelect.innerHTML = marketList
      .map((m) => `<option value="${m.symbol}">${m.name}</option>`)
      .join('');

    const stillValid = marketList.some((m) => m.symbol === state.symbol);
    if (stillValid) {
      els.symbolSelect.value = state.symbol;
    } else {
      // our default (or last-picked) symbol isn't live anymore — fall back
      // to the first available market instead of erroring
      const fallback = marketList[0].symbol;
      els.symbolSelect.value = fallback;
      changeSymbol(fallback);
    }
  } catch (e) {
    console.warn('[app] could not load live market list, keeping static options', e);
    // A cold-starting backend can still come online after this attempt
    // times out — retry a few times instead of leaving the UI stuck on
    // the static list for the rest of the session.
    if (retriesLeft > 0) {
      setTimeout(() => populateMarkets(retriesLeft - 1), 5000);
    }
  }
}

subscribe(renderHeader);

// Header stat cards that summarize across ALL live markets — real numbers,
// not decorative. Accuracy is the honest per-market tracker average, so
// this should hover near 10% on genuinely random data, same as each
// individual card's own accuracy line.
function renderAggregateStats() {
  const snapshots = getAllSnapshots();
  els.marketsLive.textContent = snapshots.length || '—';

  const withAccuracy = snapshots.filter((s) => s.accuracy && s.accuracy.n > 0);
  if (withAccuracy.length === 0) {
    els.avgAccuracy.textContent = '—';
  } else {
    const avg = withAccuracy.reduce((sum, s) => sum + s.accuracy.pct, 0) / withAccuracy.length;
    els.avgAccuracy.textContent = `${Math.round(avg)}%`;
  }
}
onUpdate(renderAggregateStats);

// --- Auth / subscription gate ------------------------------------------
// The main app (WebSocket connection, tabs, everything) only starts once
// the person is signed in AND has an active subscription. Until then,
// #authGate shows sign-in/sign-up/subscribe screens and #appRoot stays
// hidden. If Supabase isn't configured at all yet, we don't block —
// that's a setup-in-progress state, not a real access decision.
let appStarted = false;
let unmountGate = null;

function startAppOnce() {
  if (appStarted) return;
  appStarted = true;
  init(getAccessToken); // backendSocket attaches this token to the WebSocket connection
  switchTab(activeTab);
  populateMarkets();
}

function renderGate() {
  const allowed = !supabaseConfigured || isSubscribed();

  if (allowed) {
    els.appRoot.style.display = '';
    els.landingWrap.style.display = 'none';
    if (unmountGate) { unmountGate(); unmountGate = null; els.authGate.innerHTML = ''; }
    startAppOnce();
  } else {
    els.appRoot.style.display = 'none';
    els.landingWrap.style.display = '';
    if (!unmountGate) unmountGate = mountGate(els.authGate);
  }
}

mountAccountWidget(els.accountWidget);
onAuthChange(renderGate);
initAuth().then(renderGate);
