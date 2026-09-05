import { authFetch } from '../backendHttp.js';
import { onBotEvent } from '../backendSocket.js';
import { getAccessToken } from '../auth.js';
import { loadMarkets } from '../multiMarket.js';

// Deriv's current OAuth2 + PKCE flow (Authorization Code with PKCE) — see
// https://developers.deriv.com/docs/intro/oauth/. Requires VITE_DERIV_APP_ID
// (the app you registered at developers.deriv.com — NOT a legacy numeric
// app_id, those don't work with this flow).
const DERIV_APP_ID = import.meta.env.VITE_DERIV_APP_ID || '';
const AUTH_URL = 'https://auth.deriv.com/oauth2/auth';
const REDIRECT_URI = window.location.origin + window.location.pathname; // must exactly match a URL registered with your Deriv app, including trailing slash

function base64url(bytes) {
  let str = btoa(String.fromCharCode(...bytes));
  return str.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(len) {
  const array = new Uint8Array(len);
  crypto.getRandomValues(array);
  return base64url(array);
}

async function codeChallengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

async function startDerivOAuth() {
  const codeVerifier = randomString(64);
  const state = randomString(16);
  const codeChallenge = await codeChallengeFor(codeVerifier);

  sessionStorage.setItem('deriv_pkce_verifier', codeVerifier);
  sessionStorage.setItem('deriv_oauth_state', state);

  const url = new URL(AUTH_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', DERIV_APP_ID);
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('scope', 'trade');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  window.location.href = url.toString();
}

function clearOauthParamsFromUrl() {
  const url = new URL(window.location.href);
  ['code', 'state', 'error', 'error_description'].forEach((k) => url.searchParams.delete(k));
  window.history.replaceState({}, '', url.toString());
}

export function mount(container) {
  container.innerHTML = `
    <div class="card" id="bots-account-card" style="margin-bottom:20px;">
      <h2>Deriv Account</h2>
      <div id="bots-account-body">Loading…</div>
    </div>

    <div class="card" style="margin-bottom:20px; border-color:var(--border);">
      <h2>Before you start</h2>
      <div class="sub">
        These bots place <b>real trades automatically</b> once started, using a fixed stake you set per bot.
        The signals they act on are the same statistical reads shown elsewhere in this app — on Deriv's digit
        contracts in particular, the underlying digits are designed to be random, so no signal here is a
        guaranteed edge. Consider testing with a demo account first, and set a daily loss limit per bot if you want
        an automatic stop.
      </div>
    </div>

    <div id="bots-grid" class="grid"></div>
    <div class="card" style="margin-top:20px;">
      <h2>Live activity</h2>
      <div id="bots-log" style="font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--muted);max-height:280px;overflow-y:auto;">
        <div>No activity yet.</div>
      </div>
    </div>
  `;

  const els = {
    accountBody: container.querySelector('#bots-account-body'),
    grid: container.querySelector('#bots-grid'),
    log: container.querySelector('#bots-log'),
  };

  let account = null;
  let botDefs = [];
  let running = new Map(); // botId -> status row from /api/bots/status
  let marketOptions = []; // [{ symbol, name }] — loaded from the same live feed the other tabs use
  const selectedSymbol = new Map(); // botId -> symbol, for single-market bots only, defaults set once markets load

  function logLine(text) {
    if (els.log.firstChild && els.log.firstChild.textContent === 'No activity yet.') els.log.innerHTML = '';
    const line = document.createElement('div');
    line.textContent = `${new Date().toLocaleTimeString()} — ${text}`;
    els.log.prepend(line);
    while (els.log.children.length > 50) els.log.removeChild(els.log.lastChild);
  }

  const unsubBot = onBotEvent((data) => {
    if (data.type === 'bot:tradePlaced') {
      logLine(`${botName(data.botId)}: placed ${data.side.toUpperCase()} on ${data.symbol} for ${data.stake} (confidence ${Math.round(data.confidence)}%)`);
    } else if (data.type === 'bot:trade') {
      const sign = data.profit >= 0 ? '+' : '';
      logLine(`${botName(data.botId)}: contract settled, P/L ${sign}${data.profit.toFixed(2)} — total ${sign}${data.stats.pnl.toFixed(2)} (${data.stats.wins}W/${data.stats.losses}L)`);
      refreshStatus();
    } else if (data.type === 'bot:error') {
      // botId is null for connection-level errors (e.g. a dropped Deriv
      // session that couldn't be restored) that aren't specific to one bot.
      logLine(data.botId ? `${botName(data.botId)}: error — ${data.message}` : `Connection issue — ${data.message}`);
    } else if (data.type === 'bot:paused') {
      logLine(`${botName(data.botId)}: paused automatically — daily loss limit reached`);
      refreshStatus();
    } else if (data.type === 'bot:reconnected') {
      logLine(`Reconnected to Deriv — resuming normally.`);
    }
  });

  function botName(botId) {
    return botDefs.find((b) => b.id === botId)?.name || botId;
  }

  function renderAccount() {
    if (!account) {
      els.accountBody.innerHTML = `
        <div class="sub" style="margin-bottom:14px;">Connect your Deriv account to let bots trade for you.</div>
        <button id="bots-connect-btn" class="auth-submit" ${DERIV_APP_ID ? '' : 'disabled'}>
          <i class="ti ti-plug" aria-hidden="true"></i> Connect Deriv Account
        </button>
        ${DERIV_APP_ID ? '' : '<div class="sub" style="margin-top:8px;color:var(--err,#e5484d);">Deriv app not configured yet (VITE_DERIV_APP_ID) — ask your admin to set it up.</div>'}
      `;
      container.querySelector('#bots-connect-btn')?.addEventListener('click', () => {
        startDerivOAuth();
      });
    } else {
      els.accountBody.innerHTML = `
        <div class="signal-row">
          <div>
            <div class="signal-name">${account.accountId} ${account.isVirtual ? '(Demo)' : '(Real money)'}</div>
            <div class="sub">Currency: ${account.currency}</div>
          </div>
          <button id="bots-disconnect-btn" class="account-btn">Disconnect</button>
        </div>
      `;
      container.querySelector('#bots-disconnect-btn')?.addEventListener('click', async () => {
        if (!confirm('Disconnect your Deriv account? This will stop all running bots.')) return;
        await authFetch('/api/deriv/account', { method: 'DELETE' });
        account = null;
        running = new Map();
        renderAccount();
        renderBots();
      });
    }
  }

  function botCard(bot) {
    const status = running.get(bot.id);
    const isRunning = Boolean(status);
    const isSingleMarket = bot.scope === 'single';
    const isRiseFall = bot.family === 'rise-fall';
    const currentSymbol = selectedSymbol.get(bot.id) || (marketOptions[0]?.symbol ?? 'R_100');

    const marketRow = isSingleMarket ? `
      <div class="threshold-row" style="margin-bottom:10px;">
        <label class="lbl">Market</label>
        <select class="bots-market-select" data-bot-id="${bot.id}" style="width:180px;" ${account ? '' : 'disabled'}>
          ${marketOptions.length > 0
            ? marketOptions.map((m) => `<option value="${m.symbol}" ${m.symbol === currentSymbol ? 'selected' : ''}>${m.name}</option>`).join('')
            : `<option value="${currentSymbol}">${currentSymbol}</option>`}
        </select>
      </div>
    ` : `
      <div class="sub" style="margin-bottom:10px;">Scans every live market automatically — no fixed market to choose.</div>
    `;

    // Rise/Fall sensitivity: fast/slow SMA periods (ticks). Shorter periods
    // react to smaller/more recent price moves (more entries, more noise);
    // longer periods are steadier but slower and need more buffered ticks
    // before the bot has enough data to decide (100-tick history limit).
    const periodRow = isRiseFall ? `
      <div class="threshold-row" style="margin-bottom:10px;">
        <label class="lbl">Fast / Slow (ticks)</label>
        <input type="number" min="2" max="99" step="1" value="5" class="bots-fast-input" data-bot-id="${bot.id}" style="width:60px;" ${account ? '' : 'disabled'} />
        <input type="number" min="3" max="100" step="1" value="20" class="bots-slow-input" data-bot-id="${bot.id}" style="width:60px;margin-left:6px;" ${account ? '' : 'disabled'} />
      </div>
    ` : '';

    return `
      <div class="card" data-bot-id="${bot.id}">
        <h2>${bot.name}</h2>
        <div class="sub" style="margin-bottom:14px;">${bot.description}</div>
        ${isRunning ? `
          <div class="signal-block">
            <div class="signal-row">
              <div><div class="signal-name">Market</div></div>
              <div class="signal-val">${isSingleMarket ? status.symbol : 'All markets'}</div>
            </div>
            ${isRiseFall ? `
            <div class="signal-row">
              <div><div class="signal-name">Fast / Slow</div></div>
              <div class="signal-val">${status.fastPeriod} / ${status.slowPeriod}</div>
            </div>
            ` : ''}
            <div class="signal-row">
              <div><div class="signal-name">Trades</div></div>
              <div class="signal-val">${status.stats.trades} (${status.stats.wins}W / ${status.stats.losses}L)</div>
            </div>
            <div class="signal-row">
              <div><div class="signal-name">P/L</div></div>
              <div class="signal-val ${status.stats.pnl >= 0 ? 'even' : 'odd'}">${status.stats.pnl >= 0 ? '+' : ''}${status.stats.pnl.toFixed(2)}</div>
            </div>
          </div>
          ${status.pausedForLoss ? '<div class="sub" style="color:var(--err,#e5484d);margin:8px 0;">Paused — daily loss limit reached</div>' : ''}
          <button class="account-btn bots-stop-btn" data-bot-id="${bot.id}" style="margin-top:10px;">Stop bot</button>
        ` : `
          ${marketRow}
          ${periodRow}
          <div class="threshold-row" style="margin-bottom:10px;">
            <label class="lbl">Stake</label>
            <input type="number" min="0.35" step="0.01" value="1" class="bots-stake-input" data-bot-id="${bot.id}" style="width:90px;" ${account ? '' : 'disabled'} />
          </div>
          <div class="threshold-row" style="margin-bottom:10px;">
            <label class="lbl">Daily loss limit (optional)</label>
            <input type="number" min="0" step="0.01" placeholder="off" class="bots-loss-input" data-bot-id="${bot.id}" style="width:90px;" ${account ? '' : 'disabled'} />
          </div>
          <button class="auth-submit bots-start-btn" data-bot-id="${bot.id}" ${account ? '' : 'disabled'}>Start bot</button>
          ${account ? '' : '<div class="sub" style="margin-top:6px;">Connect your Deriv account above first.</div>'}
        `}
      </div>
    `;
  }

  function renderBots() {
    els.grid.innerHTML = botDefs.map(botCard).join('');

    els.grid.querySelectorAll('.bots-market-select').forEach((select) => {
      select.addEventListener('change', () => {
        selectedSymbol.set(select.dataset.botId, select.value);
      });
    });

    els.grid.querySelectorAll('.bots-start-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const botId = btn.dataset.botId;
        const stakeInput = els.grid.querySelector(`.bots-stake-input[data-bot-id="${botId}"]`);
        const lossInput = els.grid.querySelector(`.bots-loss-input[data-bot-id="${botId}"]`);
        const marketSelect = els.grid.querySelector(`.bots-market-select[data-bot-id="${botId}"]`);
        const fastInput = els.grid.querySelector(`.bots-fast-input[data-bot-id="${botId}"]`);
        const slowInput = els.grid.querySelector(`.bots-slow-input[data-bot-id="${botId}"]`);
        const stake = parseFloat(stakeInput.value);
        const dailyLossLimit = lossInput.value ? parseFloat(lossInput.value) : 0;
        const symbol = marketSelect ? marketSelect.value : undefined; // omitted entirely for multi-market bots, which ignore it anyway
        const fastPeriod = fastInput ? parseInt(fastInput.value, 10) : undefined;
        const slowPeriod = slowInput ? parseInt(slowInput.value, 10) : undefined;
        btn.disabled = true;
        btn.textContent = 'Starting…';
        try {
          const res = await authFetch(`/api/bots/${botId}/start`, {
            method: 'POST',
            body: JSON.stringify({ stake, dailyLossLimit, symbol, fastPeriod, slowPeriod }),
          });
          applyStatus(res.running);
          renderBots();
        } catch (err) {
          if (err.reconnectRequired) {
            alert('Your Deriv connection expired — please reconnect your account.');
            account = null;
            renderAccount();
          } else {
            alert(err.message);
          }
          btn.disabled = false;
          btn.textContent = 'Start bot';
        }
      });
    });

    els.grid.querySelectorAll('.bots-stop-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const botId = btn.dataset.botId;
        btn.disabled = true;
        btn.textContent = 'Stopping…';
        try {
          const res = await authFetch(`/api/bots/${botId}/stop`, { method: 'POST' });
          applyStatus(res.running);
          renderBots();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
          btn.textContent = 'Stop bot';
        }
      });
    });
  }

  function applyStatus(runningList) {
    running = new Map(runningList.map((r) => [r.botId, r]));
  }

  async function refreshStatus() {
    try {
      const res = await authFetch('/api/bots/status');
      applyStatus(res.running);
      renderBots();
    } catch (err) {
      // not signed in / not subscribed yet — leave whatever's shown
    }
  }

  async function handleOauthCallback() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const oauthError = params.get('error');

    if (oauthError) {
      alert(`Deriv sign-in was cancelled or failed: ${params.get('error_description') || oauthError}`);
      clearOauthParamsFromUrl();
      return;
    }
    if (!code) return;

    const savedState = sessionStorage.getItem('deriv_oauth_state');
    const savedVerifier = sessionStorage.getItem('deriv_pkce_verifier');
    sessionStorage.removeItem('deriv_oauth_state');
    sessionStorage.removeItem('deriv_pkce_verifier');

    if (!savedState || state !== savedState) {
      alert('Deriv sign-in could not be verified (state mismatch) — please try connecting again.');
      clearOauthParamsFromUrl();
      return;
    }
    if (!savedVerifier) {
      alert('Deriv sign-in session was lost — please try connecting again.');
      clearOauthParamsFromUrl();
      return;
    }

    try {
      const res = await authFetch('/api/deriv/oauth/exchange', {
        method: 'POST',
        body: JSON.stringify({ code, codeVerifier: savedVerifier, redirectUri: REDIRECT_URI }),
      });
      account = res.account;
    } catch (err) {
      alert(`Could not link Deriv account: ${err.message}`);
    }
    clearOauthParamsFromUrl();
  }

  async function init() {
    try {
      const [botsRes, accountRes] = await Promise.all([
        authFetch('/api/bots').catch(() => ({ bots: [] })),
        authFetch('/api/deriv/account'),
      ]);
      botDefs = botsRes.bots;
      account = accountRes.account;
    } catch (err) {
      els.accountBody.innerHTML = `<div class="sub">Sign in with an active subscription to connect a Deriv account.</div>`;
      return;
    }

    if (getAccessToken()) {
      await handleOauthCallback();
    }

    // Best-effort — reuses the same live market feed the other tabs already
    // depend on. If it's slow or fails (e.g. backend still cold-starting),
    // bot cards fall back to whatever symbol is already selected/default,
    // same as the rest of the app already handles this.
    loadMarkets().then((list) => {
      marketOptions = list;
      renderBots();
    }).catch(() => {});

    renderAccount();
    await refreshStatus();
  }

  init();

  return () => {
    unsubBot();
  };
}
