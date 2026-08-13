import { loadMarkets, subscribeMarket } from '../multiMarket.js';

const SPARK_POINTS = 15;

// One palette per card, cycled by index. Volatility 10/25/50 (1s) intentionally
// match the navy/gold, cream/gold, dark-green/green reference; the rest fill
// in with distinct colors so every market is visually easy to tell apart.
const PALETTES = [
  { bg: '#0F1C3F', ring: '#D9A73B', fg: '#FFFFFF', fgMuted: '#A9B4CC' },
  { bg: '#FBF6EC', ring: '#D9A73B', fg: '#14181F', fgMuted: '#8A8272' },
  { bg: '#0B2E22', ring: '#3ED598', fg: '#FFFFFF', fgMuted: '#9FCBB8' },
  { bg: '#3A1220', ring: '#F2637E', fg: '#FFFFFF', fgMuted: '#D8A0AC' },
  { bg: '#241436', ring: '#A78BFA', fg: '#FFFFFF', fgMuted: '#C3B4E0' },
  { bg: '#101826', ring: '#4FA3F0', fg: '#FFFFFF', fgMuted: '#9CB2CC' },
  { bg: '#0B2A2E', ring: '#2DD4BF', fg: '#FFFFFF', fgMuted: '#9FC9C4' },
  { bg: '#1C1A16', ring: '#F0A93B', fg: '#FFFFFF', fgMuted: '#C7BBA0' },
  { bg: '#2E1B10', ring: '#F2884B', fg: '#FFFFFF', fgMuted: '#D7B29C' },
  { bg: '#161233', ring: '#B4A8F5', fg: '#FFFFFF', fgMuted: '#C6BEE8' },
];

function phaseText(phase) {
  if (!phase) return 'Upcoming prediction —';
  if (phase.phase === 'upcoming') return `Upcoming prediction in ${phase.remaining}s`;
  if (phase.phase === 'entry') return `Entry countdown in ${phase.remaining}sec`;
  return 'EXECUTE TRADE NOW';
}

function phaseClass(phase) {
  return `market-entry phase-${phase ? phase.phase : 'upcoming'}`;
}

function tierBadge(cycle) {
  if (!cycle) return '';
  const elevated = cycle.chiSquarePValue < 0.05;
  return elevated
    ? `<span class="tier-badge tier-elevated"><i class="ti ti-alert-triangle"></i> Elevated deviation</span>`
    : `<span class="tier-badge tier-baseline"><i class="ti ti-circle-check"></i> Baseline</span>`;
}

function sparkPoints(digits, color) {
  const points = digits.slice(-SPARK_POINTS);
  if (points.length < 2) return '';
  const stepX = 120 / (SPARK_POINTS - 1);
  const offset = SPARK_POINTS - points.length;
  return points
    .map((d, i) => `${(i + offset) * stepX},${40 - (d / 9) * 32 - 4}`)
    .join(' ');
}

function pulseIcon(color) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="2 12 7 12 9 6 13 18 16 12 22 12"/></svg>`;
}

function cardHtml({ symbol, name }, palette) {
  return `
    <div class="market-card" data-symbol="${symbol}" style="background:${palette.bg}">
      <div class="market-card-head">
        <div class="market-card-title-group">
          <div class="market-icon" style="background:${palette.ring}22">${pulseIcon(palette.ring)}</div>
          <div>
            <div class="market-card-name" style="color:${palette.fg}">${name}</div>
            <div class="market-card-sym" style="color:${palette.fgMuted}">${symbol}</div>
          </div>
        </div>
        <div class="live-badge"><span class="live-dot"></span>LIVE</div>
      </div>
      <div class="market-body">
        <div class="market-ring-wrap">
          <div class="market-ring" style="background:${palette.ring}">
            <div class="market-ring-inner" style="background:${palette.bg}">
              <span class="market-digit" style="color:${palette.fg}">—</span>
            </div>
          </div>
          <svg class="market-spark" viewBox="0 0 120 40">
            <polyline class="spark-line" fill="none" stroke="${palette.ring}" stroke-width="2" points="" />
          </svg>
        </div>
      </div>
      <div class="market-confidence">Match confidence: —</div>
      <div class="market-tier">—</div>
      <div class="market-entry phase-upcoming">Upcoming prediction —</div>
      <div class="market-subtext"></div>
      <div class="market-stats-row" style="color:${palette.fgMuted}">
        <div class="market-stat"><div class="market-stat-val" style="color:${palette.fg}">—</div><div class="market-stat-label">Sample</div></div>
        <div class="market-stat"><div class="market-stat-val" style="color:${palette.fg}">—</div><div class="market-stat-label">Entropy</div></div>
        <div class="market-stat"><div class="market-stat-val" style="color:${palette.fg}">—</div><div class="market-stat-label">Accuracy</div></div>
      </div>
    </div>
  `;
}

function loadingHtml() {
  return `<div class="market-load-state">Loading live markets…</div>`;
}

function errorHtml(message) {
  return `<div class="market-load-state">Couldn't load live markets (${message}).<br><button id="md-retry">Retry</button></div>`;
}

function modeHeaderHtml(mode) {
  return `
    <div class="threshold-row" style="margin-bottom:18px;">
      <label class="lbl">Mode</label>
      <div class="mode-toggle">
        <button class="mode-btn ${mode === 'matches' ? 'active' : ''}" data-mode="matches">Matches</button>
        <button class="mode-btn ${mode === 'differs' ? 'active' : ''}" data-mode="differs">Differs</button>
      </div>
    </div>
    <div class="note" style="margin-top:0;margin-bottom:18px;">
      ${mode === 'matches'
        ? '<b>Matches:</b> the pick is the digit the statistical model currently ranks highest — a Matches contract on Deriv pays out if the actual digit equals your pick. Baseline hit rate on random data is ~10%.'
        : '<b>Differs:</b> the pick is the digit the model currently ranks <i>lowest</i> — a Differs contract pays out if the actual digit does NOT equal your pick, so the best pick is whichever digit looks least likely. Baseline hit rate on random data is ~90%, since any 9 of 10 outcomes already satisfy "differs."'}
    </div>
  `;
}

export function mount(container) {
  let cancelled = false;
  let mode = 'matches'; // 'matches' | 'differs'
  const unsubscribers = [];
  const cardRenderers = new Map(); // symbol -> render function, so switching mode can re-render without a new subscription

  function cleanupSubs() {
    unsubscribers.forEach((unsub) => unsub());
    unsubscribers.length = 0;
    cardRenderers.clear();
  }

  function renderModeHeader() {
    const headerEl = container.querySelector('#mode-header');
    if (!headerEl) return;
    headerEl.innerHTML = modeHeaderHtml(mode);
    headerEl.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.mode === mode) return;
        mode = btn.dataset.mode;
        renderModeHeader();
        cardRenderers.forEach((render) => render(null)); // re-render every card with its last-known snapshot, new mode
      });
    });
  }

  function attemptLoad() {
    container.innerHTML = `<div id="mode-header"></div><div class="market-cards">${loadingHtml()}</div>`;
    renderModeHeader();

    loadMarkets().then((markets) => {
      if (cancelled) return;
      const listEl = container.querySelector('.market-cards');
      listEl.innerHTML = markets.map((m, i) => cardHtml(m, PALETTES[i % PALETTES.length])).join('');

      markets.forEach(({ symbol }, i) => {
        const palette = PALETTES[i % PALETTES.length];
        const card = container.querySelector(`.market-card[data-symbol="${symbol}"]`);
        const digitEl = card.querySelector('.market-digit');
        const confEl = card.querySelector('.market-confidence');
        const tierEl = card.querySelector('.market-tier');
        const sparkEl = card.querySelector('.spark-line');
        const entryEl = card.querySelector('.market-entry');
        const subtextEl = card.querySelector('.market-subtext');
        const statVals = card.querySelectorAll('.market-stat-val');

        let lastSnapshot = null;

        // Everything here — the cycle result, the phase/countdown, the
        // accuracy tally — is computed once, centrally, on the backend and
        // broadcast to every connected browser. This card just displays it,
        // and which side of the same numbers it shows (Matches vs Differs)
        // is purely a client-side view toggle.
        function render(snapshot) {
          if (snapshot) lastSnapshot = snapshot;
          if (!lastSnapshot) return;

          sparkEl.setAttribute('points', sparkPoints(lastSnapshot.digits, palette.ring));

          if (lastSnapshot.cycle) {
            const { topDigit, bottomDigit, scores, entropy, maxEntropy, sampleSize } = lastSnapshot.cycle;
            const pickDigit = mode === 'matches' ? topDigit : bottomDigit;
            const rawScore = scores && Number.isInteger(pickDigit) && typeof scores[pickDigit] === 'number'
              ? (mode === 'matches' ? scores[topDigit] : 100 - scores[bottomDigit])
              : undefined;
            digitEl.textContent = Number.isInteger(pickDigit) ? pickDigit : '—';
            confEl.textContent = Number.isFinite(rawScore)
              ? `${mode === 'matches' ? 'Match' : 'Differ'} confidence: ${Math.round(rawScore)}%`
              : `${mode === 'matches' ? 'Match' : 'Differ'} confidence: —`;
            tierEl.innerHTML = tierBadge(lastSnapshot.cycle);
            statVals[0].textContent = sampleSize;
            statVals[1].textContent = `${entropy.toFixed(2)}/${maxEntropy.toFixed(2)}`;
          }

          entryEl.textContent = phaseText(lastSnapshot.phase);
          entryEl.className = phaseClass(lastSnapshot.phase);
          subtextEl.textContent = lastSnapshot.phase && lastSnapshot.phase.phase === 'execute' ? 'Quantum window is open' : '';

          const acc = mode === 'matches' ? lastSnapshot.accuracy : lastSnapshot.differsAccuracy;
          statVals[2].textContent = acc ? `${acc.pct}%` : '—';
        }

        cardRenderers.set(symbol, render);
        unsubscribers.push(subscribeMarket(symbol, render));
      });
    }).catch((err) => {
      if (cancelled) return;
      console.error('[matches-differs] failed to load markets', err);
      container.innerHTML = `<div id="mode-header"></div><div class="market-cards">${errorHtml(err.message)}</div>`;
      renderModeHeader();
      const retryBtn = container.querySelector('#md-retry');
      if (retryBtn) retryBtn.addEventListener('click', () => { cleanupSubs(); attemptLoad(); });
    });
  }

  attemptLoad();

  return () => {
    cancelled = true;
    cleanupSubs();
  };
}
