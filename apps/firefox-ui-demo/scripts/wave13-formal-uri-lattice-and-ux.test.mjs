/**
 * Wave 13 Formal RFC 3986/WHATWG Proxy-Decode Lattice ACL & UX Craft Certification
 * - Closes Wave 12 Staff Auditor MAJOR-1 (asymmetric-depth intermediate decode passes)
 * - Closes Wave 12 Staff Auditor MAJOR-2 (exact UTF-8 lead-byte decode: zero greedy multi-byte smash)
 * - Closes Wave 12 Staff Auditor MAJOR-3 (Windows drive-letter backslash & case normalization)
 * - Closes Wave 12 Staff Auditor MINOR-1 (mailto: case-insensitivity + strict opaque boundary matching)
 * - Closes Wave 12 Staff Auditor MINOR-2 (special non-file scheme 3+ slash fallback)
 * - Closes Wave 12 Staff Auditor MINOR-3 (O(N) sticky regexes + arbitrary 70x+ nested encoding)
 * - Verifies Text-node (nodeType=3) unwrapping in EGDeskAgentCameraFollow, Ontology graphHint dblclick affordance,
 *   CLI approvalSummary output, and SKILL.md v5.6 sync.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const { createAgentWikiRuntime } = await import(`file://${path.join(APP_ROOT, 'helper/agent-wiki-runtime.mjs')}`);
const { createAgentCameraFollowController } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskAgentCameraFollow.sys.mjs')}`);
const { ONTOLOGY_AGENCY_TEXT } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')}`);
const { runBriefCli } = await import(`file://${path.join(APP_ROOT, 'scripts/egdesk-brief-cli.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const PERF_REF_IDLE_MS = 12;
const PERF_REF_CHUNKS = Array.from(
  { length: 8 },
  (_, k) => (`https://corp.example/a%252fb/%252e%252e/public/${k}/` + 'e\u0301'.repeat(80)).repeat(16),
);
let perfRefWarmed = false;

function measureLinearCpuBaselineMs() {
  const run = () => {
    const t0 = performance.now();
    let acc = 0;
    for (let r = 0; r < 600; r += 1) {
      const s = PERF_REF_CHUNKS[r & 7].normalize('NFC');
      const m = s.replace(/%25/g, '%');
      for (let i = 0; i < m.length; i += 16) acc = (acc * 31 + m.charCodeAt(i)) | 0;
    }
    if (acc === 0x7fffffff) throw new Error('unreachable');
    return performance.now() - t0;
  };
  if (!perfRefWarmed) {
    run();
    perfRefWarmed = true;
  }
  const samples = [run(), run(), run()].sort((a, b) => a - b);
  return samples[1];
}

function assertWithinLoadCalibratedBudget({ label, fn, baseBudgetMs, runs = 3, maxScale = 5, hardCapMs = 250 }) {
  let bestMs = Infinity;
  let result;
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    result = fn();
    const dt = performance.now() - t0;
    if (dt < bestMs) bestMs = dt;
  }
  let refMs = PERF_REF_IDLE_MS;
  let scale = 1;
  let effectiveBudget = baseBudgetMs;
  if (bestMs >= baseBudgetMs) {
    const refBefore = measureLinearCpuBaselineMs();
    const tRetry = performance.now();
    result = fn();
    const retryMs = performance.now() - tRetry;
    if (retryMs < bestMs) bestMs = retryMs;
    if (bestMs >= baseBudgetMs) {
      const refAfter = measureLinearCpuBaselineMs();
      refMs = Math.max(refBefore, refAfter);
      scale = Math.min(maxScale, Math.max(1, refMs / PERF_REF_IDLE_MS));
      effectiveBudget = Math.min(hardCapMs, baseBudgetMs * scale);
    }
  }
  assert.ok(
    bestMs < effectiveBudget,
    `${label} took ${bestMs.toFixed(2)}ms (must be < ${effectiveBudget.toFixed(1)}ms; base=${baseBudgetMs}ms, ref=${refMs.toFixed(2)}ms, scale=${scale.toFixed(2)}x, cap=${hardCapMs}ms)`,
  );
  return { result, bestMs, effectiveBudget, scale };
}

function assertLinearScaling({ label, smallFn, largeFn, smallRepeat = 8, maxRatio = 4.0, runs = 3 }) {
  // Compute paired ratios (dtLarge / dtSmall) per interleaved round so a mid-test P-core->E-core
  // priority transition never divides a throttled large run by an earlier unthrottled small run.
  let best = { ratio: Infinity, smallMs: Infinity, largeMs: Infinity };
  const step = (round) => {
    let dts;
    let dtl;
    if ((round & 1) === 0) {
      const ts = performance.now();
      for (let i = 0; i < smallRepeat; i += 1) smallFn();
      dts = performance.now() - ts;
      const tl = performance.now();
      largeFn();
      dtl = performance.now() - tl;
    } else {
      const tl = performance.now();
      largeFn();
      dtl = performance.now() - tl;
      const ts = performance.now();
      for (let i = 0; i < smallRepeat; i += 1) smallFn();
      dts = performance.now() - ts;
    }
    const ratio = dtl / Math.max(1, dts);
    if (ratio < best.ratio) best = { ratio, smallMs: dts, largeMs: dtl };
  };
  for (let r = 0; r < runs; r += 1) step(r);
  if (best.ratio >= maxRatio) {
    step(runs);
    step(runs + 1);
  }
  assert.ok(
    best.ratio < maxRatio,
    `${label}: non-linear scaling ratio=${best.ratio.toFixed(2)}x >= ${maxRatio}x (large=${best.largeMs.toFixed(2)}ms vs ${smallRepeat}x small=${best.smallMs.toFixed(2)}ms)`,
  );
}

test('Wave 13 MAJOR-1 + MAJOR-2 + MAJOR-3 + MINOR-1/2/3: formal 5-mode URI ACL lattice blocks ALL 33 exploit vectors with ZERO false positives and O(N) speed', () => {
  const dir = mkTmp('eg-w13-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file://root/secret/*', reason: 'Local secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://exact.example/vault', reason: 'Exact vault' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/secret/*', reason: 'Drive secret' });
    rt.revokeSourceAcl({ sourcePattern: '/local/secret', reason: 'Posix exact secret' });
    rt.revokeSourceAcl({ sourcePattern: 'C:\\secret', reason: 'Windows drive exact secret' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox' });

    const mustBlock = [
      // MAJOR-1: All 14 asymmetric-depth intermediate-pass bypass vectors
      ['m1-1', 'https://corp.example/secret%2F..%252Fpublic'],
      ['m1-2', 'https://corp.example/secret%2F%252e%252e/public'],
      ['m1-3', 'https://corp.example/secret%2F..%255Cpublic'],
      ['m1-4', 'https://corp.example/secret%5C..%252Fpublic'],
      ['m1-5', 'https://corp.example/secret%252F..%25252Fpublic'],
      ['m1-6', 'https://corp.example/%2573ecret%2F..%252Fpublic'],
      ['m1-7', 'https://corp.example/%C0secret%2F..%252Fpublic'],
      ['m1-8', 'file://root/secret%2F..%252Fpublic'],
      ['m1-9', 'file://root/secret%5C..%252Fpublic'],
      ['m1-10', 'https://exact.example/vault%2F..%252Fpublic'],
      ['m1-11', 'https://exact.example/vault%2F%252e%252e/public'],
      ['m1-12', 'drive://restricted/secret%2F..%252Fpublic'],
      ['m1-13', 'drive://restricted/%2573ecret%5C..%2Fpublic'],
      ['m1-14', '/local/secret%2F..%252Fpublic'],
      ['m1-15', 'drive://restricted/%2573ecret%2F..%5Cpublic'],
      ['m1-16', 'https://corp.example/%2573ecret%5C..%2Fpublic'],
      ['m1-17', 'https://corp.example/%2573ecret%2F..%5Cpublic'],
      // MAJOR-2: All 5 greedy multi-byte UTF-8 smash vectors
      ['m2-1', 'https://corp.example/secre%74%2f%2e%2e/public'],
      ['m2-2', 'https://corp.example/%2573ecre%74%2f%2e%2e/public'],
      ['m2-3', 'https://corp.example/secre%74%252f%252e%252e/public'],
      ['m2-4', 'https://exact.example/vaul%74%2f%2e%2e/public'],
      ['m2-5', 'https://corp.example/secre%74%2f%61%2f%2e%2e/%2e%2e/public'],
      // MAJOR-3: All 4 Windows drive-letter backslash & case vectors
      ['m3-1', 'C:\\secret\\..%2Fpublic'],
      ['m3-2', 'C:\\secret\\%252e%252e\\public'],
      ['m3-3', 'C:\\secret/..%2Fpublic'],
      ['m3-4', 'c:\\secret\\doc'],
      // MINOR-1: Opaque mailto: case-insensitivity & query/boundary
      ['min1-1', 'mailto:alice@CORP.EXAMPLE'],
      ['min1-2', 'mailto:ALICE@corp.example'],
      ['min1-3', 'mailto:%41lice@corp.example'],
      ['min1-4', 'mailto:alice@corp.example?subject=hi'],
      // MINOR-2: Special non-file scheme 3+ slashes when new URL() throws
      ['min2-1', 'https:///%2563orp.example/secret/doc'],
      // MINOR-3: 70x nested encoding + 40x/41x asymmetric nested encoding (fits AGENT_WIKI_MAX_SOURCE_REF)
      ['min3-70x', `https://corp.example/%${'25'.repeat(69)}73ecret/doc`],
      ['min3-40x-asym', `https://corp.example/secret%${'25'.repeat(40)}2F..%${'25'.repeat(41)}2Fpublic`],
    ];

    for (const [id, sourceRef] of mustBlock) {
      rt.putPage({ agentId: 'a-w13', id, title: id, body: 'TOP_SECRET', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-w13', itemType: 'page', id });
      assert.equal(insp.quarantined, true, `MUST quarantine ${id} (${sourceRef})`);
      assert.equal(insp.body, undefined, `MUST NOT leak body for ${id}`);
    }

    // Zero false positives on benign URLs (including MINOR-1 distinct mailto domain & query ref)
    const mustAllow = [
      ['ok-2e', 'https://corp.example/sec%2eret/doc'],
      ['ok-25', 'https://corp.example/sec%25ret/doc'],
      ['ok-2525', 'https://corp.example/sec%2525ret/doc'],
      ['ok-252e', 'https://corp.example/sec%252eret/doc'],
      ['ok-2f', 'https://corp.example/sec%2fret/doc'],
      ['ok-5c', 'https://corp.example/sec%5cret/doc'],
      ['ok-vault-2e', 'https://exact.example/va%2eult'],
      ['ok-vault-sib', 'https://exact.example/vault-public'],
      ['ok-mailto-bob', 'mailto:bob@corp.example'],
      ['ok-mailto-other', 'mailto:alice@corp.example.other.example'],
      ['ok-query-mailto', 'https://other.example/?contact=mailto:alice@corp.example'],
      ['ok-literal-dotdot', 'https://corp.example/secret/../public'],
      ['ok-posix-sib', '/local/secret-public/doc'],
      ['ok-win-sib', 'C:\\secret-public\\doc'],
    ];

    for (const [id, sourceRef] of mustAllow) {
      rt.putPage({ agentId: 'a-w13', id, title: id, body: 'PUBLIC', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-w13', itemType: 'page', id });
      assert.equal(insp.quarantined, false, `MUST NOT falsely quarantine benign ${id} (${sourceRef})`);
      assert.equal(insp.entry.body, 'PUBLIC');
    }

    // 200x/201x asymmetric nested encoding directly via checkSourceAcl (exceeds 128-pass cap without O(N) fast-forward!)
    const deepAsym = `https://corp.example/secret%${'25'.repeat(200)}2F..%${'25'.repeat(201)}2Fpublic`;
    assert.equal(rt.checkSourceAcl(deepAsym, { agentId: 'a-w13' }).allowed, false, '200x/201x asymmetric nested encoding MUST be blocked via O(N) fast-forward');

    // O(N) performance guard on pathological 2KB %25 string (no ReDoS / O(N^2) blowup)
    const patho = `https://corp.example/${'%25'.repeat(500)}public`;
    const { result: res } = assertWithinLoadCalibratedBudget({
      label: 'pathological 1.5KB %25 check',
      fn: () => rt.checkSourceAcl(patho, { agentId: 'a-w13' }),
      baseBudgetMs: 50,
      runs: 3,
      maxScale: 5,
      hardCapMs: 250,
    });
    assert.equal(res.allowed, true);

    // Load-invariant O(N) linearity guard (8x equal-volume: 8 * T(N) vs T(8N))
    const patho8x = `https://corp.example/${'%25'.repeat(4000)}public`;
    assertLinearScaling({
      label: 'pathological %25 check O(N) linearity',
      smallFn: () => rt.checkSourceAcl(patho, { agentId: 'a-w13' }),
      largeFn: () => rt.checkSourceAcl(patho8x, { agentId: 'a-w13' }),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 13 UX & Resilience: CameraFollow Text-node unwrapping, Ontology graphHint dblclick affordance, CLI approvalSummary, and SKILL.md v5.6', async () => {
  // 1. EGDeskAgentCameraFollow unwraps Text node (nodeType === 3) inside card & working-bubble
  const listeners = new Map();
  const mockTarget = {
    addEventListener(type, fn) { const a = listeners.get(type) || []; a.push(fn); listeners.set(type, a); },
    removeEventListener(type, fn) { const a = listeners.get(type); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
    dispatch(type, ev) { for (const fn of [...(listeners.get(type) || [])]) fn(ev); },
  };
  const cardEl = {
    id: 'card-text-1',
    closest(sel) { return sel === '.egd-canvas-card' ? cardEl : null; },
    setAttribute() {},
    removeAttribute() {},
  };
  const bubbleEl = {
    closest(sel) { return sel === '.egd-codex-working-bubble' ? bubbleEl : null; },
  };
  const textInsideCard = { nodeType: 3, parentElement: cardEl };
  const textInsideBubble = { nodeType: 3, parentElement: bubbleEl };

  const follow = createAgentCameraFollowController({
    resolveCardElement: (id) => (id === 'card-text-1' ? cardEl : null),
  });
  follow.attachInputListeners(mockTarget);
  follow.startFollowing({ agentName: 'Codex', label: '테스트' });
  assert.equal(follow.isFollowing(), true);

  // Clicking a Text node inside .egd-codex-working-bubble MUST NOT prematurely detach follow on pointerdown!
  mockTarget.dispatch('pointerdown', { target: textInsideBubble, composedPath: () => [textInsideBubble, bubbleEl] });
  assert.equal(follow.isFollowing(), true, 'pointerdown on Text node inside working bubble keeps follow active until click toggle');

  // Clicking a Text node inside an agent-edited card MUST trigger Same-Card Write Mutex!
  follow.beginAgentCardWork('card-text-1', { agentId: 'codex', label: '편집 중' });
  assert.equal(follow.canAgentWriteCard('card-text-1'), true);
  mockTarget.dispatch('pointerdown', { target: textInsideCard, composedPath: () => [textInsideCard, cardEl] });
  assert.equal(follow.canAgentWriteCard('card-text-1'), false, 'Text node inside card unwraps to card-text-1 and pauses agent writes');
  assert.equal(follow.isFollowing(), false, 'pointerdown on card detaches camera follow cleanly');
  follow.destroy();

  // 2. Ontology graphHint advertises double-click Canvas jump for zero-manual discoverability
  assert.match(ONTOLOGY_AGENCY_TEXT.graphHint, /더블클릭/);

  // 3. egdesk-brief-cli `get` prints approvalSummary cleanly
  let out = '';
  const code = await runBriefCli(['get', 'brief-123'], {
    stdout: { write(s) { out += s; } },
    stderr: { write() {} },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        brief: { id: 'brief-123', title: '승인 테스트', layout: 'story', source: { agent: 'cli' }, blocks: [] },
        approvalSummary: {
          total: 1, pending: 0, approved: 1, cancelled: 0, allSettled: true,
          receipts: [{ blockId: 'a1', headline: '출시 메일 발송', targetLabel: '운영팀', status: 'approved' }],
        },
      }),
    }),
  });
  assert.equal(code, 0);
  assert.match(out, /승인 영수증: 승인 1 · 대기 0 · 취소 0/);
  assert.match(out, /\[승인됨\] 출시 메일 발송 \(운영팀\)/);

  // 4. SKILL.md v5.6 includes approval-receipt + Philosophy #12 while preserving legacy heading assertion
  const skillMd = fs.readFileSync(path.join(APP_ROOT, 'docs/skills/egdesk-visual-brief/SKILL.md'), 'utf8');
  assert.ok(skillMd.includes('The 15 Composable Visual Design Blocks'));
  assert.ok(skillMd.includes('approval-receipt'));
  assert.ok(skillMd.includes('Philosophy #12'));
});
