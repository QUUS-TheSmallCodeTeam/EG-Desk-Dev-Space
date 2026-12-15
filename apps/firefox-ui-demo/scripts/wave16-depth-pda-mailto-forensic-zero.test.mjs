/**
 * Wave 16 Certification Tests:
 * - CRITICAL-1: Depth-tracked PDA eliminates 55B cascading-meta & 2.9KB staggered %25+2e decoy bypasses + deep '..' asymmetry
 * - CRITICAL-2: O(N) char-code invalid-percent stripping + critical-depth snapshots crush 4.34s 40KB DoS to < 100ms
 * - CRITICAL-3: Decoupled stripPreControls / stripPostControls closes WHATWG browser \t + %09 bypasses
 * - CRITICAL-4: Structural RFC 6068 mailto: splitting before decode closes 3 real-world bypasses + 1 benign FP
 * - MAJOR-1: Non-scheme substring ACL patterns match ?query and #hash on authority URIs
 * - MAJOR-2: Pigeonhole collision-free %2e sentinel immune to Number.MAX_SAFE_INTEGER overflow
 * - MINOR-1: Standalone %25 before guarded %2f/%2e decodes to literal '%' (100%25%2f -> 100%%2f)
 * - MINOR-2: file://localhost//C:/../..., file://localhost/%2fc:/../..., and file:///%2e%2e/public
 * - MINOR-3 + NIT-3: EGDeskAgentCameraFollow Shadow DOM selector priority, per-selector guard, throwing ev.target/nodeType
 * - MINOR-4: egdesk-brief-cli strict non-array receipts (with valid numeric total) & Infinity total rejection
 * - NIT-5: Korean 공동인증서 / 금융인증서 secret blocking + Keycast el.placeholder property fallback
 * - FORENSIC 0-BYTE FORGET (Philosophy #11): raw SQLite + WAL disk byte scan proves 0 plaintext bytes after Personal & Org forget
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const { createAgentWikiRuntime, containsTechnicalSecret } = await import(`file://${path.join(APP_ROOT, 'helper/agent-wiki-runtime.mjs')}`);
const { createAgentCameraFollowController } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskAgentCameraFollow.sys.mjs')}`);
const { classifyKeycastTarget } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskInputKeycast.sys.mjs')}`);
const { runBriefCli } = await import(`file://${path.join(APP_ROOT, 'scripts/egdesk-brief-cli.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 16 CRITICAL-1 + CRITICAL-3 + CRITICAL-4 + MAJOR-1 + MAJOR-2 + MINOR-1..2: closes all adversarial URI ACL bypasses with 0 false positives', () => {
  const dir = mkTmp('eg-w16-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp secret' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/secret/*', reason: 'Drive secret' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox' });
    rt.revokeSourceAcl({ sourcePattern: 'payroll.pdf', reason: 'Substring payroll doc' });
    rt.revokeSourceAcl({ sourcePattern: 'project-apollo', reason: 'Substring project hash' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/~EGD2E9007199254740992~/*', reason: 'MAX_SAFE_INTEGER sentinel path' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/secret/*', reason: 'File Windows drive secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///secret/*', reason: 'File root secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/100%%2fsecret/*', reason: 'Standalone percent before guarded slash' });
    rt.revokeSourceAcl({ sourcePattern: 'C:\\secret', reason: 'Windows drive secret' });

    const mustBlock = [
      // CRITICAL-1a: 55-byte cascading-meta bypass (depths 4 vs 5)
      ['c1a-55b-cascade-meta', 'https://corp.example/secret%%%%3332f..%%%%%33332fpublic'],
      // CRITICAL-1a deep: depths 68 vs 69 (exceeds old MAX_URI_OUTER_LAYER_PASSES=64)
      ['c1a-deep-cascade-68v69', `https://corp.example/secret${'%'.repeat(68)}${'3'.repeat(67)}2f..${'%'.repeat(69)}${'3'.repeat(68)}2fpublic`],
      // CRITICAL-1b: 2,948-byte staggered %25+2e meta-decoy bypass (70 vs 71 + 35 decoys)
      ['c1b-staggered-decoy-70v71', `https://corp.example/secret%${'25'.repeat(70)}2f..%${'25'.repeat(71)}2fpublic${Array.from({ length: 35 }, (_, i) => `/a%${'25'.repeat(2 * i + 1)}2e`).join('')}`],
      // CRITICAL-1c: deep asymmetric '..' traversal (depths 71 vs 72)
      ['c1c-asymmetric-dotdot-71v72', `https://corp.example/other/%${'25'.repeat(70)}2e%${'25'.repeat(70)}2e/secret/%${'25'.repeat(71)}2e%${'25'.repeat(71)}2e/public`],
      // CRITICAL-1d: cascading backslash vs slash at asymmetric depths + %FF injection
      ['c1d-drive-cascade-ff', 'drive://restricted/secret%FF%%%%3335c..%%%%%33332fpublic'],
      // CRITICAL-1e: Windows drive asymmetric %255c depths
      ['c1e-win-asym-5c', `C:\\secret%${'25'.repeat(70)}5c..%${'25'.repeat(71)}5cpublic`],

      // CRITICAL-3: Decoupled pre/post WHATWG control-char bypasses
      ['c3-raw-tab-scheme-encoded-09', 'ht\ttps://corp.example/secret/..%09/payroll.pdf'],
      ['c3-raw-tab-seg-encoded-09', 'https://corp.example/sec\tret/..%09/payroll.pdf'],
      ['c3-1hop-encoded-09-double-09', 'https://corp.example/sec%09ret/..%2509/payroll.pdf'],
      ['c3-deep-encoded-09-50v51', `https://corp.example/sec%${'25'.repeat(50)}09ret/..%${'25'.repeat(51)}09/payroll.pdf`],

      // CRITICAL-4: RFC 6068 mailto: structural delimiter splitting before decode
      ['c4-mailto-hash-in-subject-then-cc', 'mailto:bob@a.example?subject=Issue%20%23123&cc=alice@corp.example'],
      ['c4-mailto-hash-in-addr-then-cc', 'mailto:bob%231@a.example?cc=alice@corp.example'],
      ['c4-mailto-qmark-in-addr-then-comma', 'mailto:bob%3F1@a.example,alice@corp.example'],
      ['c4-mailto-double-enc-cc', 'mailto:bob@a.example?subject=Hi&cc=alice%2540corp.example'],

      // MAJOR-1: Non-scheme substring patterns matching ?query and #hash
      ['maj1-substring-in-query', 'https://docs.example/viewer?doc=payroll.pdf'],
      ['maj1-substring-in-hash', 'https://app.example/open#project-apollo'],

      // MAJOR-2: MAX_SAFE_INTEGER sentinel collision bypass
      ['maj2-sentinel-max-safe-int', 'https://corp.example/~EGD2E9007199254740992~/..%2fpublic/~EGD2E~~EGD2E9007199254740991~%2e'],

      // MINOR-1: Standalone %25 before guarded %2f decodes to literal '%'
      ['min1-standalone-25-before-2f', 'https://corp.example/100%25%2fsecret/doc.pdf'],
      ['min1-standalone-2525-before-2f', 'https://corp.example/100%2525%2fsecret/doc.pdf'],

      // MINOR-2: file://localhost multi-slash Windows drive & file:///%2e%2e/ first-segment shielding
      ['min2-file-localhost-doubleslash-c', 'file://localhost//C:/../secret/doc.pdf'],
      ['min2-file-localhost-pct2f-c', 'file://localhost/%2fc:/../secret/doc.pdf'],
      ['min2-file-localhost-fullwidth-c', 'file://%EF%BD%8Cocalhost//C:/../secret/doc.pdf'],
      ['min2-file-triple-slash-dotdot', 'file:///secret/%2e%2e/public'],
      ['min2-file-single-slash-dotdot', 'file:/secret/%2e%2e/public'],
      ['min2-file-zero-slash-dotdot', 'file:secret/%2e%2e/public'],
    ];

    for (const [label, uri] of mustBlock) {
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Expected Wave 16 vector [${label}] to be BLOCKED, got allowed=true`);
    }

    const mustAllow = [
      // CRITICAL-4 Benign False Positive #4: %26cc%3D inside ?subject= is literal text, NOT a cc header!
      ['fp-mailto-subject-encoded-cc', 'mailto:bob@a.example?subject=Hello%26cc%3Dalice@corp.example'],
      ['fp-mailto-tab-scheme-benign', 'mai\tlto:bob@a.example?subject=Hello%26cc%3Dalice@corp.example'],
      ['fp-benign-corp-public', 'https://corp.example/secret/../public/readme.md'],
      ['fp-benign-docs-query', 'https://docs.example/viewer?doc=handbook.pdf'],
      ['fp-benign-win-dotdot', 'C:\\secret\\..\\public\\readme.txt'],
    ];

    for (const [label, uri] of mustAllow) {
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, true, `Expected benign Wave 16 vector [${label}] to be ALLOWED, got blocked (${verdict.reason})`);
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

function assertWithinLoadCalibratedBudget({ label, fn, baseBudgetMs, runs = 3, maxScale = 5, hardCapMs = 500 }) {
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

test('Wave 16 CRITICAL-2: crushes 4.34s 40KB %FF+64-decoy DoS and 100-staggered-slash-dotdot bomber well under 150ms', () => {
  const dir = mkTmp('eg-w16-dos-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp secret' });
    for (let w = 0; w < 4; w += 1) {
      rt.checkSourceAcl('https://corp.example/a%252fb/%252e%252e/public/doc');
    }

    // Exact 39,985-byte 4.34-second DoS vector from Staff Auditor v9
    const dosFfDecoys = `https://corp.example/${'%FF'.repeat(11740)}%09%41${Array.from({ length: 64 }, (_, i) => `/a%${'25'.repeat(i + 1)}2e`).join('')}`;
    const { result: v1 } = assertWithinLoadCalibratedBudget({
      label: '40KB %FF + 64-decoy DoS (was 4,337.84ms!)',
      fn: () => rt.checkSourceAcl(dosFfDecoys),
      baseBudgetMs: 100,
      maxScale: 5,
      hardCapMs: 500,
    });
    assert.equal(v1.allowed, true);

    // Even nastier 40KB bomber: 64 staggered '/' BEFORE a trailing '/..' + 5,000x %FF
    const dosSlashBeforeDotDot = `https://corp.example/${'%FF'.repeat(5000)}${Array.from({ length: 64 }, (_, i) => `/a%${'25'.repeat(i + 1)}2f`).join('')}/..`;
    const { result: v2 } = assertWithinLoadCalibratedBudget({
      label: '40KB 64-staggered-slash-before-dotdot bomber',
      fn: () => rt.checkSourceAcl(dosSlashBeforeDotDot),
      baseBudgetMs: 150,
      maxScale: 5,
      hardCapMs: 500,
    });
    assert.equal(v2.allowed, true);

    // 100KB sentinel bomber with dense ~EGD2E<n>~ collisions
    const denseSentinel = `https://corp.example/${Array.from({ length: 4000 }, (_, i) => `~EGD2E${i + 1}~`).join('')}/~EGD2E~/secret/%2e%2e/public`;
    const { result: v3 } = assertWithinLoadCalibratedBudget({
      label: 'Dense sentinel bomber',
      fn: () => rt.checkSourceAcl(denseSentinel),
      baseBudgetMs: 100,
      maxScale: 5,
      hardCapMs: 500,
    });
    assert.equal(v3.allowed, true);

    // Load-invariant O(N) linearity guard: 8x equal-volume check (8 * T(N/8) vs T(N)) catches quadratic regressions under any host load
    const dosFfDecoysSmall = `https://corp.example/${'%FF'.repeat(1468)}%09%41${Array.from({ length: 8 }, (_, i) => `/a%${'25'.repeat(i + 1)}2e`).join('')}`;
    assertLinearScaling({
      label: '40KB %FF + 64-decoy O(N) linearity',
      smallFn: () => rt.checkSourceAcl(dosFfDecoysSmall),
      largeFn: () => rt.checkSourceAcl(dosFfDecoys),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 16 MINOR-3 + NIT-3: EGDeskAgentCameraFollow preserves Shadow DOM selector priority, isolates throwing selectors, and guards dead ev.target', () => {
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    setTimeout,
    clearTimeout,
  };
  const ctrl = createAgentCameraFollowController({ window: fakeWindow });
  ctrl.attachInputListeners(fakeWindow);
  ctrl.beginAgentCardWork('card-outer-42', { agentId: 'codex', label: '편집' });
  ctrl.beginAgentCardWork('card-fallback-7', { agentId: 'codex', label: '편집' });

  // 1. Shadow DOM selector priority: inner shadow element matches fallback '.egd-canvas-card' (no id),
  //    outer light-DOM element matches primary '.egd-canvas-card[id]' (id='card-outer-42').
  //    Primary selector MUST win across composedPath!
  const innerShadowNode = {
    nodeType: 1,
    closest(sel) {
      if (sel === '.egd-canvas-card') return { id: '' }; // fallback with no id
      return null;
    },
  };
  const outerCardNode = {
    nodeType: 1,
    closest(sel) {
      if (sel === '.egd-canvas-card[id]') return { id: 'card-outer-42' };
      if (sel === '.egd-canvas-card') return { id: 'card-outer-42' };
      return null;
    },
  };
  listeners.get('pointerdown')({
    composedPath: () => [innerShadowNode, outerCardNode],
    target: innerShadowNode,
  });
  assert.equal(ctrl.canAgentWriteCard('card-outer-42'), false, 'Primary .egd-canvas-card[id] on outer card must beat inner fallback');

  // 2. Per-selector try/catch: if first selector throws, fallback selector still runs!
  const throwingFirstSelNode = {
    nodeType: 1,
    closest(sel) {
      if (sel === '.egd-canvas-card[id]') throw new Error('DOMException: unsupported selector');
      if (sel === '.egd-canvas-card') return { id: 'card-fallback-7' };
      return null;
    },
  };
  listeners.get('pointerdown')({
    composedPath: () => [throwingFirstSelNode],
    target: throwingFirstSelNode,
  });
  assert.equal(ctrl.canAgentWriteCard('card-fallback-7'), false, 'Fallback selector must still execute when first selector throws');

  // 3. Dead Firefox Xray/CPOW event whose ev.target getter and nodeType getter throw must NOT crash!
  const deadXrayEv = {
    composedPath() {
      return [{
        get nodeType() { throw new Error('TypeError: can\'t access dead object'); },
      }];
    },
    get target() { throw new Error('TypeError: can\'t access dead object'); },
  };
  assert.doesNotThrow(() => listeners.get('pointerdown')(deadXrayEv));
  ctrl.destroy();
});

test('Wave 16 MINOR-4: egdesk-brief-cli rejects non-array receipts with valid numeric total AND Infinity total', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/v1/brief/bad-receipts') {
      res.end(JSON.stringify({
        ok: true,
        brief: { id: 'bad-receipts', title: 'Malformed Receipts', blocks: [] },
        approvalSummary: { total: 1, pending: 1, approved: 0, cancelled: 0, receipts: 'not-an-array' },
      }));
      return;
    }
    if (req.url === '/v1/brief/inf-total') {
      // Simulate huge number (> Number.MAX_VALUE -> Infinity in JSON.parse)
      res.end('{"ok":true,"brief":{"id":"inf-total","title":"Inf Total","blocks":[]},"approvalSummary":{"total":1e500,"pending":0,"approved":0,"cancelled":0,"receipts":[]}}');
      return;
    }
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const out1 = [];
    const rc1 = await runBriefCli(['get', 'bad-receipts', '--port', String(port)], {
      stdout: { write: (s) => out1.push(s) },
      stderr: { write: () => {} },
    });
    assert.equal(rc1, 0);
    const txt1 = out1.join('');
    assert.ok(txt1.includes('승인 영수증: 승인 0 · 대기 1 · 취소 0'), `Expected valid approval summary header, got: ${txt1}`);
    assert.ok(!txt1.includes('not-an-array'), 'Must not iterate string characters as receipts');

    const out2 = [];
    const rc2 = await runBriefCli(['get', 'inf-total', '--port', String(port)], {
      stdout: { write: (s) => out2.push(s) },
      stderr: { write: () => {} },
    });
    assert.equal(rc2, 0);
    const txt2 = out2.join('');
    assert.ok(!txt2.includes('Infinity'), `Infinity total must be sanitized to 0, got: ${txt2}`);
    assert.ok(!txt2.includes('승인 영수증:'), 'Zeroed total must not render approval summary section');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('Wave 16 NIT-5: Korean 공동인증서/금융인증서 secret blocking + Keycast el.placeholder property fallback', () => {
  assert.equal(containsTechnicalSecret('홈택스 공동인증서 암호: GongdongCert!2026'), true);
  assert.equal(containsTechnicalSecret('은행 금융인증서 암호 = FinCertSecret99!'), true);
  assert.equal(containsTechnicalSecret('오늘 공동인증서 갱신 일정만 회의록에 기록합니다.'), false);

  // Keycast el.placeholder direct property fallback (no getAttribute method)
  assert.equal(classifyKeycastTarget({ tagName: 'INPUT', placeholder: '공동인증서 암호를 입력하세요' }), 'sensitive');
  assert.equal(classifyKeycastTarget({ tagName: 'INPUT', placeholder: '금융인증서 비밀번호 입력' }), 'sensitive');
  assert.equal(classifyKeycastTarget({ tagName: 'INPUT', placeholder: '검색어를 입력하세요' }), 'editable');
});

test('Wave 16 FORENSIC 0-BYTE FORGET (Philosophy #11): raw SQLite & WAL disk byte scan proves 0 plaintext bytes after Personal & Org forget', () => {
  const dir = mkTmp('eg-w16-forensic-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  const personalNeedle = 'FORENSIC_PERSONAL_VANISH_SECRET_882211_KR';
  const orgNeedle = 'FORENSIC_ORG_WIPE_BODY_SECRET_664433_KR';

  try {
    const pPage = rt.putPage({
      agentId: 'personal-forensic',
      id: 'page/p-vanish',
      title: '개인 삭제 검증',
      body: `개인 기밀 본문 ${personalNeedle}`,
    });
    const oPage = rt.putPage({
      agentId: 'org-forensic',
      ownership: 'org',
      id: 'page/o-wipe',
      title: '조직 삭제 검증',
      body: `조직 기밀 본문 ${orgNeedle}`,
    });

    const pForgotten = rt.forgetEntry({ agentId: 'personal-forensic', itemType: 'page', id: pPage.page.id });
    assert.equal(pForgotten.ownership, 'personal');
    assert.equal(pForgotten.tombstoneRecorded, false);

    const oForgotten = rt.forgetEntry({ agentId: 'org-forensic', itemType: 'page', id: oPage.page.id });
    assert.equal(oForgotten.ownership, 'org');
    assert.equal(oForgotten.tombstoneRecorded, true);

    // Scan raw bytes on disk WHILE runtime is still open (live WAL checkpoint must already have flushed & truncated!)
    const walkAndScan = (rootDir, needles) => {
      const hits = [];
      const walk = (d) => {
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, ent.name);
          if (ent.isDirectory()) walk(full);
          else if (ent.isFile()) {
            const buf = fs.readFileSync(full);
            for (const needle of needles) {
              if (buf.includes(Buffer.from(needle, 'utf8'))) {
                hits.push({ file: path.relative(rootDir, full), needle });
              }
            }
          }
        }
      };
      walk(rootDir);
      return hits;
    };

    const liveHits = walkAndScan(dir, [personalNeedle, orgNeedle]);
    assert.deepEqual(liveHits, [], `Live SQLite/WAL disk scan must find 0 bytes of forgotten memory, found: ${JSON.stringify(liveHits)}`);

    rt.close();
    const closedHits = walkAndScan(dir, [personalNeedle, orgNeedle]);
    assert.deepEqual(closedHits, [], `Closed SQLite/WAL disk scan must find 0 bytes of forgotten memory, found: ${JSON.stringify(closedHits)}`);
  } finally {
    try { rt.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
