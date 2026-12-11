import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHAOS_LENSES,
  ACCEPTED_DESK_INVARIANTS,
  createSeededRng,
  generateSeededChaosSchedule,
  evaluateChaosInvariantLedger,
} from './chaos-action-interleaver.mjs';
import {
  createAgentWikiRuntime,
  createAgentWikiHttpHandler,
} from '../helper/agent-wiki-runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

test('Wave 7 Primitive H6: Seeded Probabilistic Chaos Interleaver is deterministic per seed, non-rote across seeds, covers all 5 lenses, and injects real interruptions', () => {
  // Deterministic replay for same seed
  const s1 = generateSeededChaosSchedule({ seed: 20261212, length: 14 });
  const s2 = generateSeededChaosSchedule({ seed: 20261212, length: 14 });
  assert.deepEqual(s1, s2, 'same seed must replay bit-for-bit');
  assert.equal(s1.coveredLenses.length, CHAOS_LENSES.length, 'must cover all 5 Thinking Lenses');
  assert.ok(s1.interruptionCount >= 3, 'must inject mid-action interruptions');

  // Anti-rote diversity across 20 distinct seeds
  const signatures = new Set();
  for (let seed = 1001; seed <= 1020; seed += 1) {
    const sched = generateSeededChaosSchedule({ seed, length: 12 });
    assert.equal(sched.coveredLenses.length, CHAOS_LENSES.length);
    signatures.add(sched.steps.map((st) => st.action).join('>'));
  }
  assert.ok(signatures.size >= 18, `expected >= 18 distinct schedules across 20 seeds, got ${signatures.size}`);

  // PRNG produces bounded [0, 1) numbers
  const rng = createSeededRng(42);
  for (let i = 0; i < 50; i += 1) {
    const v = rng();
    assert.ok(v >= 0 && v < 1);
  }
});

test('Wave 7 Primitive H6: Append-Only Accepted Desk Invariant Ledger flags every single one of the 8 invariants on breach and passes cleanly on valid traces', () => {
  assert.equal(ACCEPTED_DESK_INVARIANTS.length, 8);

  const clean = evaluateChaosInvariantLedger([
    {
      step: 0,
      action: 'open-cmd-k',
      openTransients: ['rail-search'],
      focusActive: false,
      railSearchAnchorHidden: false,
      railSearchOpen: true,
      tickBoxVariancePx: 0,
      mutexProbe: { sameCardBlocked: true, otherCardAllowed: true },
      strandedHiddenCards: 0,
    },
    {
      step: 1,
      action: 'password-zero-echo-cmdk',
      openTransients: [],
      focusActive: false,
      passwordInputFocused: true,
      keycastChipCount: 0,
      railSearchOpenedOnPwd: false,
      escStepsToExitFocus: 1,
    },
  ]);
  assert.equal(clean.ok, true);
  assert.equal(clean.violationCount, 0);

  const dirty = evaluateChaosInvariantLedger([
    {
      step: 0,
      action: 'chaos-all-breaches',
      openTransients: ['rail-search', 'agenda-switcher'],
      focusActive: true,
      tourHudVisible: true,
      escStepsToExitFocus: 3,
      passwordInputFocused: true,
      keycastChipCount: 1,
      railSearchOpenedOnPwd: true,
      railSearchAnchorHidden: true,
      railSearchOpen: true,
      tickBoxVariancePx: 4,
      mutexProbe: { sameCardBlocked: false, otherCardAllowed: true },
      strandedHiddenCards: 2,
    },
  ]);
  assert.equal(dirty.ok, false);
  assert.equal(dirty.violationCount, 8, 'must catch all 8 invariant violations independently');
  const flaggedIds = new Set(dirty.violations.map((v) => v.invariantId));
  for (const inv of ACCEPTED_DESK_INVARIANTS) {
    assert.ok(flaggedIds.has(inv.id), `expected violation for ${inv.id}`);
  }
});

test('Wave 7 Primitive H4: Monotonic State Epoch Clock persists across restarts, exposes GET /v1/agent-wiki/epoch, and tags Live-Overrides-Memory freshness', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w7-epoch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const rt1 = createAgentWikiRuntime({ dataDir: dir });
  const e0 = rt1.getStateEpoch();
  assert.equal(e0.ok, true);
  assert.equal(e0.stateEpoch, 1);

  const p1 = rt1.putPage({
    title: 'Initial Snapshot',
    body: 'First observation',
    sourceRef: 'file://repo/a.md',
  });
  assert.equal(p1.stateEpoch, 2);

  const inspFresh = rt1.inspectEntry({ itemType: 'page', id: p1.page.id });
  assert.equal(inspFresh.stateEpoch, 2);
  assert.equal(inspFresh.entryEpoch, 2);
  assert.equal(inspFresh.freshness, 'live-current');

  // Another mutation advances monotonic stateEpoch -> p1 now reports epoch-behind
  rt1.putPage({
    title: 'Newer Snapshot',
    body: 'Second observation',
    sourceRef: 'file://repo/b.md',
  });
  const inspBehind = rt1.inspectEntry({ itemType: 'page', id: p1.page.id });
  assert.equal(inspBehind.stateEpoch, 3);
  assert.equal(inspBehind.entryEpoch, 2);
  assert.equal(inspBehind.freshness, 'epoch-behind');

  // ACL revocation also advances monotonic stateEpoch
  const rev = rt1.revokeSourceAcl({ sourcePattern: 'file://repo/b.md', reason: 'test' });
  assert.equal(rev.stateEpoch, 4);
  rt1.close();

  // Cold restart preserves monotonic stateEpoch === 4!
  const rt2 = createAgentWikiRuntime({ dataDir: dir });
  t.after(() => { try { rt2.close(); } catch {} });
  const replies = [];
  const handler = createAgentWikiHttpHandler({
    runtime: rt2,
    send: (_res, status, payload) => replies.push({ status, payload }),
  });
  const handled = await handler(
    { method: 'GET', url: '/v1/agent-wiki/epoch' },
    {},
    new URL('http://127.0.0.1:39218/v1/agent-wiki/epoch'),
  );
  assert.equal(handled, true);
  assert.equal(replies[0].status, 200);
  assert.equal(replies[0].payload.stateEpoch, 4);
  assert.equal(replies[0].payload.aclEpoch, 2);
  assert.equal(replies[0].payload.quarantinedCount, 1);
});

test('Wave 7 P0 Chaos Fix & Blind-Auditor Visual Polish contracts (Focus Escape DeskReveal, Agenda Switcher Focus guard, Approval approved green ink, Flow label lift, Full-width Wiki detail)', () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(surfaceSrc, /deskReveal\.exiting = Boolean\(commitOnDone && !returnToFocus\)/);
  assert.match(surfaceSrc, /deskReveal\?\.active === true && deskReveal\?\.exiting === true/);
  assert.match(surfaceSrc, /if \(state\.cardFullscreen\?\.mode === 'focus' \|\| state\.surface\?\.initialBrowserFocus\) return;/);

  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  assert.match(cssSrc, /\.egd-vbrief-approval-receipt\[data-status="approved"\] \.egd-vbrief-approval-consequence/);
  assert.match(cssSrc, /\.egd-vbrief-approval-receipt\[data-status="cancelled"\] \.egd-vbrief-approval-consequence/);
  assert.match(cssSrc, /translate\(-50%, calc\(-100% - 10px\)\)/);
  assert.match(cssSrc, /\.egd-ontology-wiki-detail\s*\{[\s\S]*flex:\s*1 0 100%/);
});
