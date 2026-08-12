import { subscribe, lastDigits, state } from '../store.js';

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

// Over(threshold) wins only if the digit is strictly greater; Under(threshold)
// wins only if strictly less — same rule as Deriv's real Digit Over/Under
// contracts. A digit equal to the threshold means BOTH sides lose, it isn't
// a push in either direction.
function sideForDigit(digit, threshold) {
  if (digit > threshold) return 'over';
  if (digit < threshold) return 'under';
  return 'equal';
}

export function mount(container) {
  let windowSize = 50;
  let threshold = 5; // "over" means digit > threshold, "under" means digit < threshold

  container.innerHTML = `
    <div class="threshold-row" style="margin-bottom:14px;">
      <label class="lbl">Sample</label>
      <div class="seg" id="dg-window">
        <button data-n="25">25</button>
        <button data-n="50" class="active">50</button>
        <button data-n="100">100</button>
        <button data-n="250">250</button>
      </div>
    </div>
    <div class="threshold-row">
      <label class="lbl">Threshold: digit</label>
      <input type="range" id="dg-threshold" min="0" max="9" step="1" value="5">
      <span class="signal-val" id="dg-threshold-val" style="font-size:16px;">5</span>
    </div>
    <div class="grid">
      <div class="card">
        <h2>Digit distribution (last <span id="dg-count">50</span> ticks)</h2>
        <div class="hist" id="dg-hist"></div>
      </div>
      <div class="card">
        <h2>Signal</h2>
        <div class="sub" style="margin-bottom:10px;">Same weighted statistical model (frequency + gap + Markov) as Matches/Differs, grouped by threshold instead of a single digit.</div>
        <div class="signal-block">
          <div class="signal-row">
            <div>
              <div class="signal-name" id="dg-over-label">Over 5</div>
              <div class="sub" id="dg-over-sub">—</div>
            </div>
            <div class="signal-val match" id="dg-over-pct">—</div>
          </div>
          <div class="signal-row">
            <div>
              <div class="signal-name" id="dg-under-label">Under 5</div>
              <div class="sub" id="dg-under-sub">—</div>
            </div>
            <div class="signal-val differ" id="dg-under-pct">—</div>
          </div>
          <div class="signal-row">
            <div>
              <div class="signal-name">Equal to threshold</div>
              <div class="sub" id="dg-eq-sub">—</div>
            </div>
            <div class="signal-val" id="dg-eq-pct">—</div>
          </div>
        </div>
      </div>
      <div class="card">
        <h2>Prediction</h2>
        <div class="signal-block">
          <div class="signal-row">
            <div>
              <div class="signal-name">Model-favored side this cycle</div>
              <div class="sub" id="dg-pred-sub">Backend-computed, not a guarantee</div>
            </div>
            <div class="signal-val" id="dg-pred-val">—</div>
          </div>
        </div>
        <div id="dg-pred-tier" style="margin-bottom:12px;">—</div>
        <div class="market-entry phase-upcoming" id="dg-pred-phase">Upcoming prediction —</div>
        <div class="market-stats-row" style="margin-top:14px;">
          <div class="market-stat"><div class="market-stat-val" id="dg-pred-sample">—</div><div class="market-stat-label">Sample</div></div>
          <div class="market-stat"><div class="market-stat-val" id="dg-pred-entropy">—</div><div class="market-stat-label">Entropy</div></div>
          <div class="market-stat"><div class="market-stat-val" id="dg-pred-accuracy">—</div><div class="market-stat-label">Accuracy</div></div>
        </div>
        <div class="sub" style="margin-top:8px;">Tracked in this browser tab only, per-threshold — resets if you change the threshold or reload. A digit equal to the threshold counts as a loss for whichever side was picked, same as a real Over/Under contract.</div>
      </div>
    </div>
  `;

  const els = {
    hist: container.querySelector('#dg-hist'),
    count: container.querySelector('#dg-count'),
    windowSeg: container.querySelector('#dg-window'),
    thresholdInput: container.querySelector('#dg-threshold'),
    thresholdVal: container.querySelector('#dg-threshold-val'),
    overLabel: container.querySelector('#dg-over-label'),
    overPct: container.querySelector('#dg-over-pct'),
    overSub: container.querySelector('#dg-over-sub'),
    underLabel: container.querySelector('#dg-under-label'),
    underPct: container.querySelector('#dg-under-pct'),
    underSub: container.querySelector('#dg-under-sub'),
    eqPct: container.querySelector('#dg-eq-pct'),
    eqSub: container.querySelector('#dg-eq-sub'),
    predVal: container.querySelector('#dg-pred-val'),
    predSub: container.querySelector('#dg-pred-sub'),
    predTier: container.querySelector('#dg-pred-tier'),
    predPhase: container.querySelector('#dg-pred-phase'),
    predSample: container.querySelector('#dg-pred-sample'),
    predEntropy: container.querySelector('#dg-pred-entropy'),
    predAccuracy: container.querySelector('#dg-pred-accuracy'),
  };

  // --- Session-local accuracy tracking for the model's Over/Under pick.
  // Unlike Matches/Differs/Even-Odd, the threshold here is a client-side
  // choice, so there's no single backend tally that would even mean the
  // same thing from one threshold to the next — Over(2) and Over(8) have
  // wildly different baselines. Tracked per-threshold, in this tab only.
  let currentSymbol = state.symbol;
  let lastCycleTimestamp = null;
  let pendingPick = null; // { side, atTickCount }
  let ouAccuracy = { correct: 0, total: 0 };

  function resetAccuracy() {
    pendingPick = null;
    lastCycleTimestamp = null;
    ouAccuracy = { correct: 0, total: 0 };
  }

  function tryResolvePendingPick() {
    if (!pendingPick) return;
    if (state.tickCount <= pendingPick.atTickCount) return; // no new digit yet
    if (state.digits.length === 0) return;

    const actualDigit = state.digits[state.digits.length - 1];
    const actualSide = sideForDigit(actualDigit, threshold);
    const won = actualSide === pendingPick.side; // 'equal' never matches 'over' or 'under', so a tie is correctly scored as a loss
    ouAccuracy.total += 1;
    if (won) ouAccuracy.correct += 1;
    pendingPick = null;
  }

  function maybeCapturePick() {
    if (pendingPick) return; // already waiting on one
    if (!state.cycle || state.cycle.timestamp === lastCycleTimestamp) return; // no new cycle yet
    lastCycleTimestamp = state.cycle.timestamp;

    const { scores } = state.cycle;
    let overP = 0, underP = 0;
    for (let d = 0; d < 10; d++) {
      if (d > threshold) overP += scores[d];
      else if (d < threshold) underP += scores[d];
    }
    pendingPick = {
      side: overP >= underP ? 'over' : 'under',
      confidence: Math.max(overP, underP),
      atTickCount: state.tickCount,
    };
  }

  function renderPrediction() {
    if (state.cycle) {
      const { scores, entropy, maxEntropy, sampleSize } = state.cycle;
      let overP = 0, underP = 0, eqP = scores[threshold];
      for (let d = 0; d < 10; d++) {
        if (d > threshold) overP += scores[d];
        else if (d < threshold) underP += scores[d];
      }
      const favoredSide = overP >= underP ? 'over' : 'under';
      const favoredPct = Math.max(overP, underP);

      els.predVal.textContent = favoredSide === 'over' ? `OVER ${threshold}` : `UNDER ${threshold}`;
      els.predVal.className = 'signal-val ' + (favoredSide === 'over' ? 'match' : 'differ');
      els.predSub.textContent = `Confidence: ${Math.round(favoredPct)}% — backend-computed, not a guarantee`;
      els.predTier.innerHTML = tierBadge(state.cycle);
      els.predSample.textContent = sampleSize;
      els.predEntropy.textContent = `${entropy.toFixed(2)}/${maxEntropy.toFixed(2)}`;
    }

    els.predPhase.textContent = phaseText(state.phase);
    els.predPhase.className = phaseClass(state.phase);

    els.predAccuracy.textContent = ouAccuracy.total > 0
      ? `${Math.round((ouAccuracy.correct / ouAccuracy.total) * 100)}% (n=${ouAccuracy.total})`
      : '— (warming up)';
  }

  function render() {
    if (state.symbol !== currentSymbol) {
      currentSymbol = state.symbol;
      resetAccuracy();
    }

    tryResolvePendingPick();
    maybeCapturePick();

    const digits = lastDigits(windowSize);
    const counts = new Array(10).fill(0);
    digits.forEach((d) => counts[d]++);
    const total = digits.length || 1;
    const maxCount = Math.max(...counts, 1);

    els.count.textContent = windowSize;
    els.hist.innerHTML = '';
    for (let d = 0; d < 10; d++) {
      const pct = ((counts[d] / total) * 100).toFixed(1);
      const heightPct = (counts[d] / maxCount) * 100;
      let cls = '';
      if (d > threshold) cls = 'hi';
      else if (d < threshold) cls = 'lo';
      else cls = 'in-range';
      const col = document.createElement('div');
      col.className = 'bar-col';
      col.innerHTML = `
        <div class="pct">${pct}%</div>
        <div class="bar ${cls}" style="height:${Math.max(heightPct, 2)}%"></div>
        <div class="digit-lbl">${d}</div>
      `;
      els.hist.appendChild(col);
    }

    // Signal card now uses the same weighted model score as Matches/Differs
    // (frequency + gap + Markov blend) instead of raw local frequency, so
    // the "Signal" and "Prediction" cards are always describing the same
    // number, not two different methodologies.
    els.overLabel.textContent = `Over ${threshold}`;
    els.underLabel.textContent = `Under ${threshold}`;
    if (state.cycle) {
      const { scores, sampleSize } = state.cycle;
      let overP = 0, underP = 0;
      for (let d = 0; d < 10; d++) {
        if (d > threshold) overP += scores[d];
        else if (d < threshold) underP += scores[d];
      }
      els.overPct.textContent = overP.toFixed(1) + '%';
      els.overSub.textContent = `model-weighted, n=${sampleSize}`;
      els.underPct.textContent = underP.toFixed(1) + '%';
      els.underSub.textContent = `model-weighted, n=${sampleSize}`;
      els.eqPct.textContent = scores[threshold].toFixed(1) + '%';
      els.eqSub.textContent = `model-weighted, n=${sampleSize}`;
    }

    renderPrediction();
  }

  els.windowSeg.addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    [...els.windowSeg.children].forEach((b) => b.classList.remove('active'));
    e.target.classList.add('active');
    windowSize = parseInt(e.target.dataset.n, 10);
    render();
  });

  els.thresholdInput.addEventListener('input', (e) => {
    threshold = parseInt(e.target.value, 10);
    els.thresholdVal.textContent = threshold;
    resetAccuracy(); // a different threshold is a different bet with a different baseline
    render();
  });

  const unsubscribe = subscribe(render);
  render();

  return () => unsubscribe();
}
