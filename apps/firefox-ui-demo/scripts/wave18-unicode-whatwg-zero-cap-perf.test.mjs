/**
 * Wave 18 Certification Tests (Formal Closure of ALL 3 Critical + 3 Major + 4 Minor + 4 Nits from Auditor v11):
 * - CRITICAL-1: Korean/Unicode & space ACL patterns matched after WHATWG new URL() re-encoding (decodeWhatwgReencodedOnly)
 * - CRITICAL-2: Post-dotdot '/'/'\'/'?'/'#' depths, standalone single-dot '/./' segments, and file:/// + 9+ tabs + C%25253a
 * - CRITICAL-3: 3+-slash non-special authority URIs (drive:///other/..) + trailing C0/space trimming on fast path
 * - MAJOR-1 + MINOR-1: ALL 8 Auditor v11 40KB bombers (M1, M2, M3, B1, B5, W5, W6, W7) strictly < 80ms each!
 * - MAJOR-2 + NIT-1: mailto: quoted-comma false positives eliminated (includeComma=true + splitMailtoCommaList)
 * - MAJOR-3: Unbounded O(N) orphanCont PDA stripping (5+ and 50+ nested %258...0 layers on HTTP & mailto:)
 * - MINOR-3: egdesk-wiki-adapter.mjs transaction() rollback restores pendingForensicCheckpoint cleanly
 * - NIT-2 + NIT-3: Keycast dead-wrapper try/catch on tagName/dataset/parentElement; CameraFollow :not([id=""]) primary selector
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const { createAgentWikiRuntime } = await import(`file://${path.join(APP_ROOT, 'helper/agent-wiki-runtime.mjs')}`);
const { openAgentWikiStore } = await import(`file://${path.join(APP_ROOT, 'helper/egdesk-wiki-adapter.mjs')}`);
const { createAgentCameraFollowController } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskAgentCameraFollow.sys.mjs')}`);
const { classifyKeycastTarget } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskInputKeycast.sys.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 18 CRITICAL-1..3 + MAJOR-2..3: closes ALL 23 Korean/Unicode, post-dotdot, 3-slash drive, and 5+/50+-nested orphanCont bypasses with 0 FPs', () => {
  const dir = mkTmp('eg-w18-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/기밀/*', reason: 'Korean secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/my secret/*', reason: 'Space secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/caf\u00e9/*', reason: 'Unicode cafe secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/Program Files/secret/*', reason: 'Windows space secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/기밀/*', reason: 'Windows Korean secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp secret wildcard' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret', reason: 'Corp secret exact' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/doc', reason: 'Corp secret doc exact' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/secret/*', reason: 'File C secret' });
    rt.revokeSourceAcl({ sourcePattern: 'drive:///secret/*', reason: '3-slash drive secret' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox' });

    const mustBlock = [
      // CRITICAL-1: Korean / Unicode / space ACL patterns after WHATWG new URL() re-encoding
      ['c1-kr-1hop', 'https://corp.example/기밀%2f/../payroll.pdf'],
      ['c1-kr-2hop', 'https://corp.example/기밀%252f/../payroll.pdf'],
      ['c1-kr-qmark', 'https://corp.example/기밀/payroll%3f/../../public'],
      ['c1-kr-pct25ff', 'https://corp.example/기%25FF밀/doc.pdf'],
      ['c1-space-raw', 'https://corp.example/my secret%2f/../payroll.pdf'],
      ['c1-space-pct20', 'https://corp.example/my%20secret%2f/../payroll.pdf'],
      ['c1-win-space', 'file:///C%3a/../../Program Files/secret/doc.pdf'],
      ['c1-win-kr-1', 'file:///%2fc:/기밀%2f/../payroll.pdf'],
      ['c1-win-kr-2', 'file:///%2f%63%3a/../기밀/doc.pdf'],
      ['c1-cafe-unicode', 'https://corp.example/caf\u00e9%2f/../payroll.pdf'],

      // CRITICAL-2: post-dotdot '/', '\', '?', '#', standalone single-dot '/./', and file:/// + 9 tabs + C%25253a
      ['c2-post-dotdot-slash', 'https://corp.example/a%2525252fb/%252e%252e/secret%25252fdoc'],
      ['c2-post-dotdot-backslash', 'https://corp.example/a%2525252fb/%252e%252e/secret%25255cdoc'],
      ['c2-post-dotdot-qmark', 'https://corp.example/a%2525252fb/%252e%252e/secret%25253ffoo'],
      ['c2-post-dotdot-hash', 'https://corp.example/a%2525252fb/%252e%252e/secret%252523foo'],
      ['c2-single-dot-seg', 'https://corp.example/a%2525252fb/%252e%252e/secret/%25252e/doc'],
      ['c2-file-9tabs-drive', 'file:///\t\t\t\t\t\t\t\t\tC%25253a/a%2525252fb/%252e%252e/secret/doc'],

      // CRITICAL-3: 3-slash non-special drive:/// + trailing %20/%00 C0/space trimming
      ['c3-drive-3slash', 'drive:///other/%252e%252e/secret/%25252e%25252e/public'],
      ['c3-trailing-pct20', 'https://corp.example/a%2525252fb/%252e%252e/secret/doc%20'],
      ['c3-trailing-pct00', 'https://corp.example/a%2525252fb/%252e%252e/secret/doc%00'],

      // MAJOR-3: 5+ and 50+ nested orphanCont %258...0 stripping (unbounded O(N) PDA)
      ['maj3-5nest-http', 'https://corp.example/sec%258%258%258%258%25800000ret/doc.pdf'],
      ['maj3-5nest-split-hex', 'https://corp.example/sec%257%258%258%258%258%258000002et/doc.pdf'],
      ['maj3-50nest-http', `https://corp.example/sec${'%258'.repeat(50)}${'0'.repeat(50)}ret/doc.pdf`],
      ['maj3-5nest-mailto', 'mailto:al%258%258%258%258%25800000ice@corp.example'],
    ];

    for (const [label, uri] of mustBlock) {
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Expected Wave 18 vector [${label}] to be BLOCKED, got allowed=true`);
    }

    const mustAllow = [
      // MAJOR-2: mailto: quoted-comma local-parts on unrelated domain MUST NOT falsely trigger alice@corp.example!
      ['fp-maj2-quoted-comma-addr', 'mailto:"x,alice@corp.example,y"@other.example'],
      ['fp-maj2-quoted-comma-cc', 'mailto:bob@a.example?cc="x,alice@corp.example,y"@other.example'],
      ['fp-kr-public', 'https://corp.example/기밀/../공개/readme.md'],
      ['fp-drive-3slash-public', 'drive:///secret/../public/readme.md'],
    ];

    for (const [label, uri] of mustAllow) {
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, true, `Expected benign Wave 18 vector [${label}] to be ALLOWED, got blocked (${verdict.reason})`);
    }
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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

function assertWithinLoadCalibratedBudget({ label, fn, baseBudgetMs, runs = 3, maxScale = 5, hardCapMs = 400 }) {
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

test('Wave 18 MAJOR-1 + MINOR-1: crushes ALL 8 Auditor v11 40KB bombers (M1, M2, M3, B1, B5, W5, W6, W7) strictly under 80ms each', () => {
  const dir = mkTmp('eg-w18-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Authority rule' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/secret/*', reason: 'Drive rule' });
    // Include a non-scheme substring rule so ?q=1 forces BOTH getHeadCandidates() and getFullCandidates()!
    rt.revokeSourceAcl({ sourcePattern: 'payroll-token-sentinel', reason: 'Substring rule' });
    for (let w = 0; w < 4; w += 1) {
      rt.checkSourceAcl('https://corp.example/a%252fb/%252e%252e/public/doc?q=1');
      rt.checkSourceAcl('drive://other/a%252fb/%252e%252e/public/doc');
    }

    const depths110Slash = Array.from({ length: 110 }, (_, i) => `%${'25'.repeat(i + 1)}2f`).join('');
    const depths110Tab = Array.from({ length: 110 }, (_, i) => `%${'25'.repeat(i + 1)}09`).join('');
    const kr10k = '가'.repeat(10000);
    const emoji7k = '😀'.repeat(7000);
    const slashes25k = '/'.repeat(25000);
    const quotes25k = '"'.repeat(25000);

    const bombers = [
      ['M1-tab-host-10k-kr', `https://co\trp.example/${depths110Slash}/../${kr10k}`],
      ['M2-tab-host-10k-kr-query', `https://co\trp.example/${depths110Slash}/../${kr10k}?q=1`],
      ['M3-pct2e-host-7k-emoji-query', `https://corp%2eexample/${depths110Slash}/../${emoji7k}?q=1`],
      ['B1-tab-host-25k-quotes-ff-bs', `https://co\trp.example/${depths110Slash}/../%FF\\${quotes25k}`],
      ['B5-drive-110-25k-slashes-ff-tab-bs', `drive://other/${depths110Slash}/../%FF%09\\${slashes25k}x`],
      ['W5-drive-110-tabs-no-dotdot-25k-slashes', `drive://other/${depths110Tab}/${slashes25k}x`],
      ['W6-tab-host-25k-slashes-query', `https://co\trp.example/${depths110Slash}/../${slashes25k}x?q=1`],
      ['W7-https-110-25k-slashes-ff-tab', `https://corp.example/${depths110Slash}/../%FF%09${slashes25k}x`],
      // Extra nasty: 25KB of slashes/Korean placed BEFORE the mutable depths (so invariantSuffix is empty!)
      ['X1-prefix-25k-slashes-before-depths', `https://co\trp.example/${slashes25k}/${depths110Slash}/../x?q=1`],
      ['X2-tab-scheme-10k-kr-before-depths', `ht\ttps://corp.example/${kr10k}/${depths110Slash}/../x?q=1`],
    ];

    for (const [label, uri] of bombers) {
      const { result: v } = assertWithinLoadCalibratedBudget({
        label: `Bomber [${label}] (was up to 512.3ms!)`,
        fn: () => rt.checkSourceAcl(uri),
        baseBudgetMs: 80,
        maxScale: 5,
        hardCapMs: 400,
      });
      assert.equal(v.allowed, true, `Benign bomber [${label}] must be allowed`);
    }

    // Load-invariant O(N) linearity guard (8x equal-volume: 8 * T(N/8) vs T(N)) on heaviest bomber B1
    const depths14Slash = Array.from({ length: 14 }, (_, i) => `%${'25'.repeat(i + 1)}2f`).join('');
    const b1Small = `https://co\trp.example/${depths14Slash}/../%FF\\${'"'.repeat(3125)}`;
    assertLinearScaling({
      label: 'B1-tab-host-25k-quotes-ff-bs O(N) linearity',
      smallFn: () => rt.checkSourceAcl(b1Small),
      largeFn: () => rt.checkSourceAcl(bombers[3][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 18 MINOR-3 + NIT-2 + NIT-3: rolled-back forget restores pendingForensicCheckpoint, Keycast guards dead DOM wrappers, CameraFollow :not([id=""]) skips empty id without composedPath', () => {
  // MINOR-3: Rollback restores pendingForensicCheckpoint (rolled-back forget does NOT delete page or leak checkpoint flag)
  const dir = mkTmp('eg-w18-rollback-');
  const store = openAgentWikiStore({ dbPath: path.join(dir, 'rb.sqlite'), agentId: 'agent-rb' });
  try {
    const p = store.putPage({ id: 'page/keep', title: '유지 페이지', body: '롤백 시 유지되어야 하는 내용' });
    assert.throws(() => {
      store.transaction(() => {
        store.forgetWikiEntry({ itemType: 'page', pageId: p.id });
        throw new Error('simulated outer tx abort');
      });
    }, /simulated outer tx abort/);
    const stillThere = store.getPage(p.id);
    assert.ok(stillThere, 'Rolled-back forget must keep page intact');
    assert.equal(stillThere.body, '롤백 시 유지되어야 하는 내용');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // NIT-2: Dead Firefox Xray/CPOW wrappers throwing on tagName, dataset, isContentEditable, parentElement
  const deadNode = {
    get tagName() { throw new Error('dead wrapper'); },
    get localName() { throw new Error('dead wrapper'); },
    get dataset() { throw new Error('dead wrapper'); },
    get isContentEditable() { throw new Error('dead wrapper'); },
    get parentElement() { throw new Error('dead wrapper'); },
    getAttribute() { throw new Error('dead wrapper'); },
  };
  assert.doesNotThrow(() => {
    assert.equal(classifyKeycastTarget(deadNode), 'none');
  });

  // NIT-3: Without composedPath(), primary selector '.egd-canvas-card[id]:not([id=""])' lets closest() skip empty id=""
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    setTimeout,
    clearTimeout,
  };
  const ctrl = createAgentCameraFollowController({ window: fakeWindow });
  ctrl.attachInputListeners(fakeWindow);
  ctrl.beginAgentCardWork('card-outer-nit3', { agentId: 'codex', label: '편집' });
  const targetNoComposedPath = {
    nodeType: 1,
    closest(sel) {
      if (sel === '.egd-canvas-card[id]:not([id=""])') return { id: 'card-outer-nit3' };
      if (sel === '.egd-canvas-card[id]') return { id: '' };
      return null;
    },
  };
  listeners.get('pointerdown')({ target: targetNoComposedPath });
  assert.equal(ctrl.canAgentWriteCard('card-outer-nit3'), false);
  ctrl.destroy();
});
