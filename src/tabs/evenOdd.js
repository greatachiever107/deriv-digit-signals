import { subscribe, lastDigits, state } from '../store.js';
import { onMl, getMlState } from '../backendSocket.js';

function phaseText(phase) {
  if (!phase) return 'Upcoming prediction —';
  if (phase.phase === 'upcoming') return `Upcoming prediction in ${phase.remaining}s`;
  if (phase.phase === 'entry') return `Entry countdown in ${phase.remaining}sec`;
  return 'EXECUTE TRADE NOW';
}

function phaseClass(phase) {
  return `market-entry phase-${phase ? phase.phase : 'upcoming'}`;
}

function tierBadge(parityCycle) {
  if (!parityCycle) return '';
  const elevated = parityCycle.chiSquarePValue < 0.05;
  return elevated
    ? `<span class="tier-badge tier-elevated"><i class="ti ti-alert-triangle"></i> Elevated deviation</span>`
    : `<span class="tier-badge tier-baseline"><i class="ti ti-circle-check"></i> Baseline</span>`;
}

export function mount(container) {
  let windowSize = 50;

  container.innerHTML = `
    <div class="threshold-row" style="margin-bottom:14px;">
      <label class="lbl">Sample</label>
      <div class="seg" id="eo-window">
        <button data-n="25">25</button>
        <button data-n="50" class="active">50</button>
        <button data-n="100">100</button>
        <button data-n="250">250</button>
      </div>
    </div>
    <div class="grid">
      <div class="card">
        <h2>Even vs Odd split (last <span id="eo-count">50</span> ticks)</h2>
        <div class="hist" id="eo-hist" style="height:160px;"></div>
      </div>
      <div class="card">
        <h2>Signal</h2>
        <div class="signal-block">
          <div class="signal-row">
            <div>
              <div class="signal-name">Even</div>
              <div class="sub" id="eo-even-sub">—</div>
            </div>
            <div class="signal-val even" id="eo-even-pct">—</div>
          </div>
          <div class="signal-row">
            <div>
              <div class="signal-name">Odd</div>
              <div class="sub" id="eo-odd-sub">—</div>
            </div>
            <div class="signal-val odd" id="eo-odd-pct">—</div>
          </div>
        </div>
        <div class="signal-block">
          <div class="signal-row">
            <div>
              <div class="signal-name">Current streak</div>
              <div class="sub" id="eo-streak-sub">—</div>
            </div>
            <div class="signal-val" id="eo-streak-val">—</div>
          </div>
          <div class="signal-row">
            <div>
              <div class="signal-name">Longest streak (session)</div>
              <div class="sub">since page loaded</div>
            </div>
            <div class="signal-val" id="eo-longest-val">—</div>
          </div>
        </div>
      </div>
      <div class="card">
        <h2>Prediction</h2>
        <div class="signal-block">
          <div class="signal-row">
            <div>
              <div class="signal-name">Top-ranked parity this cycle</div>
              <div class="sub" id="eo-pred-sub">Backend-computed, not a guarantee</div>
            </div>
            <div class="signal-val" id="eo-pred-val">—</div>
          </div>
        </div>
        <div id="eo-pred-tier" style="margin-bottom:12px;">—</div>
        <div class="market-entry phase-upcoming" id="eo-pred-phase">Upcoming prediction —</div>
        <div class="market-stats-row" style="margin-top:14px;">
          <div class="market-stat"><div class="market-stat-val" id="eo-pred-sample">—</div><div class="market-stat-label">Sample</div></div>
          <div class="market-stat"><div class="market-stat-val" id="eo-pred-entropy">—</div><div class="market-stat-label">Entropy</div></div>
          <div class="market-stat"><div class="market-stat-val" id="eo-pred-accuracy">—</div><div class="market-stat-label">Accuracy</div></div>
        </div>
      </div>
      <div class="card">
        <h2>Track record</h2>
        <div class="sub" style="margin-bottom:10px;">Every resolved prediction, scored against the digit that actually landed — win count comes straight from the backend's running tally.</div>
        <div class="signal-block">
          <div class="signal-row">
            <div>
              <div class="signal-name">Wins</div>
              <div class="sub">expect ~50% long-run on random data</div>
            </div>
            <div class="signal-val" id="eo-tr-val">—</div>
          </div>
        </div>
        <div id="eo-tr-history" style="margin-top:10px;font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--muted);"></div>
      </div>
      <div class="card" id="eo-ensemble-card">
        <h2>Full ML ensemble</h2>
        <div class="sub" style="margin-bottom:10px;">Derived from the same LSTM, logistic regression, random forest, gradient boosting, and HMM models running in ML Lab — even/odd probability here is just their digit predictions grouped by parity, weighted the same way the digit ensemble already weighs itself.</div>
        <div id="eo-ens-status" class="sub">—</div>
        <div class="signal-block" id="eo-ens-body" style="display:none;">
          <div class="signal-row">
            <div>
              <div class="signal-name">Ensemble-favored side</div>
              <div class="sub" id="eo-ens-sub">—</div>
            </div>
            <div class="signal-val" id="eo-ens-val">—</div>
          </div>
          <div class="signal-row">
            <div>
              <div class="signal-name">Accuracy (tracked in this tab)</div>
              <div class="sub">one pick per cycle, resets on reload — expect ~50% long-run on random data</div>
            </div>
            <div class="signal-val" id="eo-ens-accuracy">—</div>
          </div>
        </div>
      </div>
    </div>
  `;

  const els = {
    hist: container.querySelector('#eo-hist'),
    count: container.querySelector('#eo-count'),
    evenPct: container.querySelector('#eo-even-pct'),
    evenSub: container.querySelector('#eo-even-sub'),
    oddPct: container.querySelector('#eo-odd-pct'),
    oddSub: container.querySelector('#eo-odd-sub'),
    streakVal: container.querySelector('#eo-streak-val'),
    streakSub: container.querySelector('#eo-streak-sub'),
    longestVal: container.querySelector('#eo-longest-val'),
    windowSeg: container.querySelector('#eo-window'),
    predVal: container.querySelector('#eo-pred-val'),
    predSub: container.querySelector('#eo-pred-sub'),
    predTier: container.querySelector('#eo-pred-tier'),
    predPhase: container.querySelector('#eo-pred-phase'),
    predSample: container.querySelector('#eo-pred-sample'),
    predEntropy: container.querySelector('#eo-pred-entropy'),
    predAccuracy: container.querySelector('#eo-pred-accuracy'),
    trVal: container.querySelector('#eo-tr-val'),
    trHistory: container.querySelector('#eo-tr-history'),
    ensStatus: container.querySelector('#eo-ens-status'),
    ensBody: container.querySelector('#eo-ens-body'),
    ensVal: container.querySelector('#eo-ens-val'),
    ensSub: container.querySelector('#eo-ens-sub'),
    ensAccuracy: container.querySelector('#eo-ens-accuracy'),
  };

  const MAX_HISTORY_SHOWN = 8;

  // --- Full ML ensemble, derived from digit-level model output -------
  // ML Lab's ensemble already blends statistical + LSTM + logreg + RF +
  // GBM + HMM into one 10-digit distribution for whichever single symbol
  // is currently being trained there. Even/Odd doesn't need its own copy
  // of those models — summing that same distribution over even digits vs
  // odd digits gives a mathematically valid parity probability from
  // exactly the same trained models, with zero extra training cost.
  let mlState = getMlState();
  let prevPhaseKind = null;
  let pendingEnsemblePick = null; // { side: 0|1, atTickCount }
  let ensembleTally = { correct: 0, total: 0 };
  let ensembleTrackedSymbol = state.symbol;

  const unsubMl = onMl((next) => { mlState = next; render(); });

  function deriveParityScores(ensembleResult) {
    let evenP = 0, oddP = 0;
    ensembleResult.scores.forEach((score, digit) => {
      if (digit % 2 === 0) evenP += score;
      else oddP += score;
    });
    return { evenP, oddP };
  }

  function ensembleActiveForThisMarket() {
    return mlState.symbol === state.symbol && mlState.lastEnsembleResult && mlState.lastEnsembleResult.scores;
  }

  function tryResolveEnsemblePick() {
    if (!pendingEnsemblePick) return;
    if (state.tickCount <= pendingEnsemblePick.atTickCount) return;
    if (state.digits.length === 0) return;

    const actualParity = state.digits[state.digits.length - 1] % 2;
    ensembleTally.total += 1;
    if (actualParity === pendingEnsemblePick.side) ensembleTally.correct += 1;
    pendingEnsemblePick = null;
  }

  function maybeCaptureEnsemblePick() {
    // Captured on the same execute->upcoming cadence as the statistical
    // prediction, so it's comparing itself fairly — one pick per cycle,
    // not one per tick, even though the ensemble itself updates every tick.
    const phaseKind = state.phase ? state.phase.phase : null;
    const justEnteredUpcoming = prevPhaseKind === 'execute' && phaseKind === 'upcoming';
    prevPhaseKind = phaseKind;

    if (!justEnteredUpcoming || pendingEnsemblePick || !ensembleActiveForThisMarket()) return;

    const { evenP, oddP } = deriveParityScores(mlState.lastEnsembleResult);
    pendingEnsemblePick = { side: evenP >= oddP ? 0 : 1, atTickCount: state.tickCount };
  }

  function renderEnsemble() {
    if (!ensembleActiveForThisMarket()) {
      els.ensStatus.textContent = mlState.symbol
        ? `ML Lab is currently training on ${mlState.symbol}, not this market — switch ML Lab to this market, or view Even/Odd for ${mlState.symbol}, to see this section.`
        : 'Not running yet — start training on this market from the ML Lab tab to enable the full ensemble here.';
      els.ensBody.style.display = 'none';
      return;
    }

    els.ensStatus.textContent = '';
    els.ensBody.style.display = '';

    const { evenP, oddP } = deriveParityScores(mlState.lastEnsembleResult);
    const favored = evenP >= oddP ? 0 : 1;
    els.ensVal.textContent = favored === 0 ? 'EVEN' : 'ODD';
    els.ensVal.className = 'signal-val ' + (favored === 0 ? 'even' : 'odd');
    els.ensSub.textContent = `Even ${evenP.toFixed(1)}% / Odd ${oddP.toFixed(1)}% — from the live digit ensemble`;
    els.ensAccuracy.textContent = ensembleTally.total > 0
      ? `${Math.round((ensembleTally.correct / ensembleTally.total) * 100)}% (n=${ensembleTally.total})`
      : '— (warming up)';
  }

  function renderTrackRecord() {
    const acc = state.parityAccuracy;
    els.trVal.textContent = acc ? `${acc.correct}/${acc.n} (${acc.pct}%)` : '— (warming up)';

    // Rendered straight from the backend's own log of exactly what it
    // scored — the same predicted/actual pairs that produced the Wins
    // count above, so the two can never disagree.
    const outcomes = state.parityOutcomes || [];
    els.trHistory.innerHTML = outcomes
      .slice(-MAX_HISTORY_SHOWN)
      .reverse()
      .map((h) => {
        const time = new Date(h.timestamp).toLocaleTimeString();
        const predLabel = h.predicted === 0 ? 'EVEN' : 'ODD';
        const actualLabel = h.actual === 0 ? 'EVEN' : 'ODD';
        const mark = h.correct ? '✓' : '✗';
        return `<div>${time} — called <b>${predLabel}</b>, actual <b>${actualLabel}</b> ${mark}</div>`;
      })
      .join('') || '<div>No resolved calls yet.</div>';
  }

  let longestStreak = 0;

  function computeStreak(allDigits) {
    if (allDigits.length === 0) return { parity: null, length: 0 };
    const lastParity = allDigits[allDigits.length - 1] % 2;
    let len = 0;
    for (let i = allDigits.length - 1; i >= 0; i--) {
      if (allDigits[i] % 2 === lastParity) len++;
      else break;
    }
    return { parity: lastParity, length: len };
  }

  function renderPrediction() {
    const parityCycle = state.parity;

    if (parityCycle) {
      const { topParity, scores, entropy, maxEntropy, sampleSize } = parityCycle;
      els.predVal.textContent = topParity === 0 ? 'EVEN' : 'ODD';
      els.predVal.className = 'signal-val ' + (topParity === 0 ? 'even' : 'odd');
      els.predSub.textContent = `Confidence: ${Math.round(scores[topParity])}% — backend-computed, not a guarantee`;
      els.predTier.innerHTML = tierBadge(parityCycle);
      els.predSample.textContent = sampleSize;
      els.predEntropy.textContent = `${entropy.toFixed(2)}/${maxEntropy.toFixed(2)}`;
    }

    els.predPhase.textContent = phaseText(state.phase);
    els.predPhase.className = phaseClass(state.phase);

    els.predAccuracy.textContent = state.parityAccuracy ? `${state.parityAccuracy.pct}%` : '—';
  }

  function render() {
    if (state.symbol !== ensembleTrackedSymbol) {
      ensembleTrackedSymbol = state.symbol;
      pendingEnsemblePick = null;
      prevPhaseKind = null;
      ensembleTally = { correct: 0, total: 0 };
    }

    tryResolveEnsemblePick();
    maybeCaptureEnsemblePick();

    const digits = lastDigits(windowSize);
    const total = digits.length || 1;
    const evenCount = digits.filter((d) => d % 2 === 0).length;
    const oddCount = total - evenCount;

    els.count.textContent = windowSize;
    els.hist.innerHTML = '';
    [
      { label: 'Even', count: evenCount, cls: 'in-range' },
      { label: 'Odd', count: oddCount, cls: 'lo' },
    ].forEach(({ label, count, cls }) => {
      const pct = ((count / total) * 100).toFixed(1);
      const col = document.createElement('div');
      col.className = 'bar-col';
      col.innerHTML = `
        <div class="pct">${pct}%</div>
        <div class="bar ${cls}" style="height:${Math.max((count/total)*100, 2)}%"></div>
        <div class="digit-lbl">${label}</div>
      `;
      els.hist.appendChild(col);
    });

    els.evenPct.textContent = ((evenCount/total)*100).toFixed(1) + '%';
    els.evenSub.textContent = `${evenCount}/${total} ticks`;
    els.oddPct.textContent = ((oddCount/total)*100).toFixed(1) + '%';
    els.oddSub.textContent = `${oddCount}/${total} ticks`;

    // streak uses the full available buffer, not just the windowed sample
    const allDigits = lastDigits(500);
    const streak = computeStreak(allDigits);
    if (streak.length > longestStreak) longestStreak = streak.length;

    if (streak.parity !== null) {
      els.streakVal.textContent = streak.length;
      els.streakVal.className = 'signal-val ' + (streak.parity === 0 ? 'even' : 'odd');
      els.streakSub.textContent = `current run: ${streak.parity === 0 ? 'even' : 'odd'}`;
    }
    els.longestVal.textContent = longestStreak;

    renderPrediction();
    renderTrackRecord();
    renderEnsemble();
  }

  els.windowSeg.addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    [...els.windowSeg.children].forEach((b) => b.classList.remove('active'));
    e.target.classList.add('active');
    windowSize = parseInt(e.target.dataset.n, 10);
    render();
  });

  const unsubscribe = subscribe(render);
  render();

  return () => {
    unsubscribe();
    unsubMl();
  };
}
