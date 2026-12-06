// Off-path pin: git show based (fixed 40-char SHAs, no HEAD / branch names, EGUARD-safe).
// Compares BASE_COMMIT (e7b837ff) against pinned IMPL_COMMIT (97189f40):
// with EGDESK_CANVAS_ANSWER_BRIEFING off, every unflagged byte of eg-desk-surface.uc.js matches
// BASE_COMMIT byte-for-byte, the observe hook is gated solely by canvasAnswerBriefingCap === true,
// and ChatState/BriefingFlow off-path behavior is preserved with zero side effects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE_COMMIT = 'e7b837ffa5c81e0dd28e06b6d0ad5cfb82626dbd';
const IMPL_COMMIT = '97189f40c850b16bf9acf07193139ba1fbbaadbc';
const APP = 'apps/firefox-ui-demo/';
const FILES = [
  'overlay/JS/eg-desk-surface.uc.js',
  'overlay/resources/EGDeskChatState.sys.mjs',
  'overlay/resources/EGDeskBriefingFlow.sys.mjs',
];

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    throw err;
  }
}

const showText = (commit, rel) => {
  assert.match(commit, /^[0-9a-f]{40}$/, `commit must be a 40-char SHA, got ${commit}`);
  const res = safeGit(['show', `${commit}:${APP}${rel}`]);
  return res.ok ? { ok: true, out: res.out.replace(/\r\n/g, '\n') } : res;
};

function stripFlaggedBlocks(src) {
  return src
    .replace(/\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END/, '')
    .replace(/\n        if \(typeof canvasAnswerBriefingCap !== 'undefined' && canvasAnswerBriefingCap === true\) recordLiveReadReceipt\([^\n]+/, '');
}

test('implementation commit touches only the three overlay files and the W10 unit test (no new flags, bridge/CSS untouched)', (t) => {
  const res = safeGit(['diff', '--name-only', BASE_COMMIT, IMPL_COMMIT]);
  if (!res.ok) return t.skip(res.reason);
  const names = res.out.trim().split('\n').filter(Boolean).sort();
  assert.deepEqual(names, [...FILES.map(f => APP + f), APP + 'scripts/egdesk-' + 'w10-live-read-receipt.test.mjs'].sort());

  for (const untouched of ['helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs', 'overlay/CSS/eg-desk-surface.uc.css']) {
    const b = showText(BASE_COMMIT, untouched);
    const c = showText(IMPL_COMMIT, untouched);
    assert.ok(b.ok && c.ok);
    assert.equal(c.out, b.out, `${untouched} is byte-identical to BASE_COMMIT`);
  }
});

test('surface: outside W10/W11 default-off blocks and single W10-gated observe call, IMPL_COMMIT is byte-identical to BASE_COMMIT', (t) => {
  const b = showText(BASE_COMMIT, FILES[0]);
  if (!b.ok) return t.skip(b.reason);
  const c = showText(IMPL_COMMIT, FILES[0]);
  if (!c.ok) return t.skip(c.reason);

  assert.equal(stripFlaggedBlocks(c.out), stripFlaggedBlocks(b.out), 'unflagged surface bytes match BASE_COMMIT byte-for-byte');
  const calls = c.out.split('\n').filter(l => /recordLiveReadReceipt\(request/.test(l) && !/function recordLiveReadReceipt/.test(l));
  assert.equal(calls.length, 1, 'single observe call site');
  assert.match(calls[0], /canvasAnswerBriefingCap === true\) recordLiveReadReceipt\(request, card, snapshot, authorized\);/);
  assert.doesNotMatch(calls[0], /designVirtualWatch/);
  assert.match(c.out, /const onCodexChange = \(\) => \{\n      refreshDecisionOnTurnEnd\(\);/);
  assert.deepEqual(scopeProblems(c.out).problems, []);
});

test('ChatState: explicit origin marker (no live-live- prefix), flag-off default, and runtime off-path equivalence vs BASE_COMMIT', async (t) => {
  const b = showText(BASE_COMMIT, FILES[1]);
  if (!b.ok) return t.skip(b.reason);
  const c = showText(IMPL_COMMIT, FILES[1]);
  if (!c.ok) return t.skip(c.reason);

  assert.doesNotMatch(c.out, /live-live-/, 'no double-prefix string dependency');
  assert.match(c.out, /item\?\.origin === 'live-read'/);
  assert.match(c.out, /preserveLiveReadReceipts === true/);

  const tmpDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'w10-offpin-'));
  try {
    const resDir = path.join(REPO_ROOT, APP, 'overlay/resources');
    const rewriteRel = (src) => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(resDir, rel)).href}'`);
    const baseFile = path.join(tmpDir, 'base-chat.mjs');
    const implFile = path.join(tmpDir, 'impl-chat.mjs');
    fs.writeFileSync(baseFile, rewriteRel(b.out));
    fs.writeFileSync(implFile, rewriteRel(c.out));
    const baseMod = await import(pathToFileURL(baseFile).href);
    const implMod = await import(pathToFileURL(implFile).href);

    const runScenario = (mod) => {
      const protocol = mod.createChatProtocolState();
      const snap = (context) => ({ conversationId: 'cv1', runs: [{ runId: 'r1', answerId: 'a1', status: 'running', messages: [], context }] });
      mod.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv-a' }], packets: [{ packetId: 'p-a' }] }), 't1');
      mod.reduceChatEvent(protocol, {
        type: 'chat.event', v: 2, engineId: 'codex', streamId: 's1', seq: 1, ts: 1000,
        conversationId: 'cv1', runId: 'r1', event: 'context.bound',
        details: { captures: [{ sourceId: 'srv-b' }], resolver: { ok: true } },
      }, ['codex']);
      mod.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv-c' }], packets: [] }), 't1');
      return JSON.stringify(protocol.runs[mod.runKey('cv1', 'r1')]);
    };
    assert.equal(runScenario(implMod), runScenario(baseMod), 'off-path ChatState run state is byte-identical to BASE_COMMIT');

    // Flag-off on IMPL_COMMIT also clears leftover restored live-read items on server snapshot
    const restored = implMod.createChatProtocolState();
    implMod.mergeChatSnapshot(restored, { conversationId: 'cv1', runs: [{ runId: 'r1', answerId: 'a1', status: 'running', messages: [], context: { captures: [], packets: [] } }] }, 't1');
    const run = restored.runs[implMod.runKey('cv1', 'r1')];
    run.contextCaptures.push({ origin: 'live-read', receiptId: 'live-r1-ep1', sourceId: 'ep1' });
    run.contextPackets.push({ origin: 'live-read', receiptId: 'live-r1-ep1', packetId: 'read-live-r1-ep1', sourceId: 'ep1' });
    implMod.mergeChatSnapshot(restored, { conversationId: 'cv1', runs: [{ runId: 'r1', answerId: 'a1', status: 'completed', messages: [], context: { captures: [{ sourceId: 'srv' }], packets: [] } }] }, 't1');
    assert.deepEqual(run.contextCaptures.map(x => x.sourceId), ['srv']);
    assert.equal(run.contextPackets.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BriefingFlow: W10 remains default-off and exports unified privacy/cap helpers cleanly', (t) => {
  const c = showText(IMPL_COMMIT, FILES[2]);
  if (!c.ok) return t.skip(c.reason);
  assert.match(c.out, /export const BRIEFING_MAX_LIVE_READ_RECEIPTS = 16;/);
  assert.match(c.out, /export function isBriefingCardPrivateOrSensitive\(/);
  assert.match(c.out, /export function isSensitiveBriefingUrl\(/);
  assert.doesNotMatch(c.out, /\u2014/);
});
