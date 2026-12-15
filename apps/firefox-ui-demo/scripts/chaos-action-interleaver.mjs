// EG-Desk Primitive H6: Seeded Probabilistic Chaos Action Interleaver
// & Append-Only Accepted Invariant Regression Ledger
// (EGDESK_POV_TIMESERIAL_HARNESS.md §3 H6 · EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md §1, §2)
// Pure ESM: zero Node built-ins, deterministic replay per seed, anti-rote-checklist.

export const CHAOS_LENSES = Object.freeze([
  'spatial_competition',
  'mode_transition',
  'input_ownership',
  'background_perturbation',
  'perceptual_continuity',
]);

export const CHAOS_ACTION_CATALOG = Object.freeze([
  // Lens 1: Spatial & Layer Competition
  { id: 'open-cmd-k', lens: 'spatial_competition', opensTransient: 'rail-search', weight: 1.4 },
  { id: 'open-board-switcher', lens: 'spatial_competition', opensTransient: 'agenda-switcher', weight: 1.2 },
  { id: 'open-resource-popover', lens: 'spatial_competition', opensTransient: 'resource-detail', weight: 1.2 },
  { id: 'toggle-side-dock', lens: 'spatial_competition', opensTransient: null, weight: 1.3 },

  // Lens 2: Transition & Orphaned State
  { id: 'enter-focus-card', lens: 'mode_transition', entersFocus: true, weight: 1.3 },
  { id: 'exit-focus-esc', lens: 'mode_transition', exitsFocus: true, weight: 1.1 },
  { id: 'toggle-theme', lens: 'mode_transition', weight: 1.2 },
  { id: 'macro-zoom-fold', lens: 'mode_transition', setsMacro: true, weight: 1.3 },

  // Lens 3: Input Ownership & Escape Stack
  { id: 'keycast-canvas-combo', lens: 'input_ownership', weight: 1.2 },
  { id: 'password-zero-echo-cmdk', lens: 'input_ownership', sensitiveInput: true, weight: 1.3 },
  { id: 'single-esc-escape', lens: 'input_ownership', weight: 1.1 },
  { id: 'same-card-mutex-touch', lens: 'input_ownership', weight: 1.2 },

  // Lens 4: Background & Fault Perturbation
  { id: 'bg-resource-tick', lens: 'background_perturbation', weight: 1.3 },
  { id: 'bg-agent-card-work', lens: 'background_perturbation', weight: 1.2 },
  { id: 'ontology-wiki-tab-switch', lens: 'background_perturbation', weight: 1.2 },

  // Lens 5: Perceptual Continuity in Motion
  { id: 'pin-open-macro-tile', lens: 'perceptual_continuity', weight: 1.2 },
  { id: 'entity-frame-wiki-jump', lens: 'perceptual_continuity', weight: 1.1 },
  { id: 'meso-zoom-restore', lens: 'perceptual_continuity', exitsMacro: true, weight: 1.2 },
].map((entry) => Object.freeze(entry)));

export const ACCEPTED_DESK_INVARIANTS = Object.freeze([
  {
    id: 'zero-transient-overlap',
    lens: 'spatial_competition',
    description: 'At most one transient desk popover (rail-search, agenda-switcher, resource-detail) may be open simultaneously.',
  },
  {
    id: 'zero-focus-leak',
    lens: 'mode_transition',
    description: 'Focus/Split mode must never leak desk transient popovers or active Tour HUD into foreground.',
  },
  {
    id: 'single-esc-escape',
    lens: 'input_ownership',
    description: 'Pressing Escape once must exit Focus Mode without orphan overlays stealing the keypress.',
  },
  {
    id: 'zero-password-keycast-echo',
    lens: 'input_ownership',
    description: 'Focusing a password input must immediately yield 0 Keycast chips and block Cmd+K rail search hijack.',
  },
  {
    id: 'zero-cmdk-hidden-orphan',
    lens: 'spatial_competition',
    description: 'Cmd+K rail search must never open floating orphaned when its .egd-rail-search anchor has 0x0 size.',
  },
  {
    id: 'zero-tick-box-variance',
    lens: 'background_perturbation',
    description: 'Live background resource ticks must produce 0px horizontal jitter on chrome capsules.',
  },
  {
    id: 'same-card-write-mutex',
    lens: 'input_ownership',
    description: 'Human interaction on the exact card an agent edits immediately blocks agent writes; touching another card keeps background agent running.',
  },
  {
    id: 'macro-fold-card-recovery',
    lens: 'perceptual_continuity',
    description: 'Pin-Open or returning to Meso zoom must restore all Macro-folded member cards with 0 stranded hidden cards.',
  },
].map((entry) => Object.freeze(entry)));

function normalizeChaosSeed(seed = 1) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    const s = Math.imul((seed | 0) ^ 0x9E3779B9, 0x85EBCA6B) >>> 0;
    return s || 0x9E3779B9;
  }
  let str;
  try {
    str = String(seed ?? '1');
  } catch {
    str = Object.prototype.toString.call(seed);
  }
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x9E3779B9;
}

/**
 * Deterministic mulberry32 PRNG so any chaos seed (including 0 or strings) can be replayed bit-for-bit.
 */
export function createSeededRng(seed = 1) {
  let a = normalizeChaosSeed(seed);
  return function nextRandom() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickWeighted(items, rng) {
  let total = 0;
  for (const item of items) total += Math.max(0.01, Number(item.weight) || 1);
  let cursor = rng() * total;
  for (const item of items) {
    cursor -= Math.max(0.01, Number(item.weight) || 1);
    if (cursor <= 0) return item;
  }
  return items[items.length - 1];
}

/**
 * Generates a genuinely interleaved, non-rote probabilistic chaos action schedule
 * parameterized by `seed`, guaranteeing coverage of all 5 Thinking Lenses and
 * real mid-action interruptions (starting B while A is still open).
 */
export function generateSeededChaosSchedule(options = {}) {
  const {
    seed = 20261212,
    length = 14,
    requireAllLenses = true,
    minInterruptions = 3,
  } = options && typeof options === 'object' ? options : {};
  const safeLen = Math.max(CHAOS_LENSES.length, Math.min(60, Math.floor(Number(length) || 14)));
  const parsedMinInt = Number(minInterruptions);
  const safeMinInterruptions = Number.isFinite(parsedMinInt)
    ? Math.max(0, Math.min(safeLen - 1, Math.floor(parsedMinInt)))
    : 3;
  const rng = createSeededRng(seed);
  const steps = [];
  const coveredLenses = new Set();

  let openTransient = null;
  let inFocus = false;
  let inMacro = false;
  let lastActionId = null;
  let interruptionCount = 0;

  for (let i = 0; i < safeLen; i += 1) {
    const remaining = safeLen - i;
    const missingLenses = CHAOS_LENSES.filter((l) => !coveredLenses.has(l));
    let pool = CHAOS_ACTION_CATALOG.filter((a) => a.id !== lastActionId);

    // Ensure all 5 lenses are covered before the schedule ends
    const deficit = Math.max(0, safeMinInterruptions - interruptionCount);
    const mustForceInterrupt = deficit > 0 && remaining <= deficit * 2 + (requireAllLenses ? missingLenses.length : 0) + 1;
    if (requireAllLenses && missingLenses.length > 0 && remaining <= missingLenses.length) {
      const targetLens = missingLenses[Math.floor(rng() * missingLenses.length)];
      pool = pool.filter((a) => a.lens === targetLens);
    } else if (deficit > 0 && (openTransient || inFocus)) {
      // Deliberately inject a mid-action interruption while a transient popover or Focus is still open!
      const interrupters = pool.filter((a) => (
        a.id !== 'single-esc-escape'
        && (!inFocus || !a.exitsFocus)
        && ((a.opensTransient && a.opensTransient !== openTransient) || a.entersFocus || a.lens === 'background_perturbation' || a.sensitiveInput)
      ));
      if (interrupters.length > 0 && (mustForceInterrupt || rng() < 0.72)) {
        pool = interrupters;
      }
    } else if (deficit > 0 && !openTransient && !inFocus && remaining > 1 && (mustForceInterrupt || rng() < 0.5)) {
      // Open a transient surface so the next step can interrupt it mid-flight
      const openers = pool.filter((a) => Boolean(a.opensTransient));
      if (openers.length > 0) pool = openers;
    } else if (requireAllLenses && missingLenses.length > 0 && remaining <= missingLenses.length + 1) {
      const targetLens = missingLenses[Math.floor(rng() * missingLenses.length)];
      pool = pool.filter((a) => a.lens === targetLens);
    }

    // Contextual boost: if currently in Focus, boost exit-focus-esc; if in Macro, boost pin-open/meso-zoom-restore
    const weightedPool = pool.map((a) => {
      let w = a.weight || 1;
      if (inFocus && (a.exitsFocus || a.id === 'single-esc-escape')) w *= 2.4;
      if (!inFocus && a.exitsFocus) w *= 0.25;
      if (inMacro && (a.id === 'pin-open-macro-tile' || a.exitsMacro)) w *= 2.4;
      if (!inMacro && a.id === 'pin-open-macro-tile') w *= 0.4;
      if (openTransient && a.opensTransient && a.opensTransient !== openTransient) w *= 1.8;
      return { ...a, weight: w };
    });

    const chosen = pickWeighted(weightedPool, rng);
    const interruptsPrevious = Boolean(
      (openTransient && chosen.id !== 'single-esc-escape')
      || (inFocus && !chosen.exitsFocus && chosen.id !== 'single-esc-escape'),
    );
    if (interruptsPrevious) interruptionCount += 1;

    steps.push({
      step: i,
      action: chosen.id,
      lens: chosen.lens,
      interruptsPrevious,
      preState: { openTransient, inFocus, inMacro },
    });

    coveredLenses.add(chosen.lens);
    lastActionId = chosen.id;

    if (chosen.opensTransient && !inFocus) openTransient = chosen.opensTransient;
    else if (chosen.entersFocus || chosen.id === 'single-esc-escape') openTransient = null;
    if (chosen.entersFocus) inFocus = true;
    if (chosen.exitsFocus || (inFocus && chosen.id === 'single-esc-escape')) inFocus = false;
    if (chosen.setsMacro) inMacro = true;
    if (chosen.exitsMacro || chosen.id === 'pin-open-macro-tile') inMacro = false;
  }

  return {
    seed: normalizeChaosSeed(seed),
    length: steps.length,
    coveredLenses: [...coveredLenses],
    interruptionCount,
    steps,
  };
}

/**
 * Evaluates all 8 Append-Only Accepted Desk Invariants across a sequence of live step observations.
 */
export function evaluateChaosInvariantLedger(observations = []) {
  const violations = [];
  const checkedCounts = Object.fromEntries(ACCEPTED_DESK_INVARIANTS.map((inv) => [inv.id, 0]));

  for (const obs of Array.isArray(observations) ? observations : []) {
    if (!obs || typeof obs !== 'object') continue;
    const step = obs.step ?? -1;
    const action = obs.action || 'unknown';

    // 1. zero-transient-overlap
    if (Array.isArray(obs.openTransients)) {
      checkedCounts['zero-transient-overlap'] += 1;
      if (obs.openTransients.length > 1) {
        violations.push({
          invariantId: 'zero-transient-overlap',
          step,
          action,
          detail: `Multiple transient popovers open simultaneously: ${obs.openTransients.join(', ')}`,
        });
      }
    }

    // 2. zero-focus-leak
    if (obs.focusActive === true) {
      checkedCounts['zero-focus-leak'] += 1;
      const leaks = Array.isArray(obs.openTransients) ? obs.openTransients : [];
      if (leaks.length > 0 || obs.tourHudVisible === true) {
        violations.push({
          invariantId: 'zero-focus-leak',
          step,
          action,
          detail: `Focus mode leaked transients=[${leaks.join(',')}] tourHudVisible=${Boolean(obs.tourHudVisible)}`,
        });
      }
    }

    // 3. single-esc-escape
    if (obs.escStepsToExitFocus !== undefined && obs.escStepsToExitFocus !== null) {
      checkedCounts['single-esc-escape'] += 1;
      if (!Number.isInteger(obs.escStepsToExitFocus) || obs.escStepsToExitFocus < 0 || obs.escStepsToExitFocus > 1) {
        violations.push({
          invariantId: 'single-esc-escape',
          step,
          action,
          detail: `Invalid or multi-step Esc focus exit: ${obs.escStepsToExitFocus} (must be integer 0..1)`,
        });
      }
    }

    // 4. zero-password-keycast-echo
    if (obs.passwordInputFocused === true) {
      checkedCounts['zero-password-keycast-echo'] += 1;
      const chipCount = obs.keycastChipCount;
      const chipInvalid = chipCount !== undefined && chipCount !== null && (!Number.isFinite(chipCount) || chipCount < 0);
      if (chipInvalid || (Number.isFinite(chipCount) && chipCount > 0) || obs.railSearchOpenedOnPwd === true) {
        violations.push({
          invariantId: 'zero-password-keycast-echo',
          step,
          action,
          detail: `Password focus leaked keycastChips=${obs.keycastChipCount} railSearchOpened=${Boolean(obs.railSearchOpenedOnPwd)}`,
        });
      }
    }

    // 5. zero-cmdk-hidden-orphan
    if (obs.railSearchAnchorHidden === true) {
      checkedCounts['zero-cmdk-hidden-orphan'] += 1;
      if (obs.railSearchOpen === true) {
        violations.push({
          invariantId: 'zero-cmdk-hidden-orphan',
          step,
          action,
          detail: 'Rail search popover opened while .egd-rail-search anchor had 0x0 size',
        });
      }
    }

    // 6. zero-tick-box-variance
    if (obs.tickBoxVariancePx !== undefined && obs.tickBoxVariancePx !== null) {
      checkedCounts['zero-tick-box-variance'] += 1;
      if (!Number.isFinite(obs.tickBoxVariancePx) || obs.tickBoxVariancePx < 0 || obs.tickBoxVariancePx > 0) {
        violations.push({
          invariantId: 'zero-tick-box-variance',
          step,
          action,
          detail: `Invalid or non-zero live tick jitter detected: ${obs.tickBoxVariancePx}px`,
        });
      }
    }

    // 7. same-card-write-mutex
    if (obs.mutexProbe && typeof obs.mutexProbe === 'object') {
      checkedCounts['same-card-write-mutex'] += 1;
      if (obs.mutexProbe.sameCardBlocked !== true || obs.mutexProbe.otherCardAllowed !== true) {
        violations.push({
          invariantId: 'same-card-write-mutex',
          step,
          action,
          detail: `Same-Card Write Mutex mismatch: sameCardBlocked=${obs.mutexProbe.sameCardBlocked} otherCardAllowed=${obs.mutexProbe.otherCardAllowed}`,
        });
      }
    }

    // 8. macro-fold-card-recovery
    if (obs.strandedHiddenCards !== undefined && obs.strandedHiddenCards !== null) {
      checkedCounts['macro-fold-card-recovery'] += 1;
      if (!Number.isFinite(obs.strandedHiddenCards) || obs.strandedHiddenCards < 0 || obs.strandedHiddenCards > 0) {
        violations.push({
          invariantId: 'macro-fold-card-recovery',
          step,
          action,
          detail: `Invalid or non-zero stranded hidden cards after Macro unfold: ${obs.strandedHiddenCards}`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    totalObservations: Array.isArray(observations) ? observations.length : 0,
    violationCount: violations.length,
    violations,
    checkedCounts,
  };
}
