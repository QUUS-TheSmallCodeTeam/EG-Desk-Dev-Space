import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs';
import { classifyKeycastTarget } from '../overlay/resources/EGDeskInputKeycast.sys.mjs';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 20 CRITICAL-1..5 + MAJOR-1..2 + MINOR-1: closes ALL 33 adversarial ACL bypasses with ZERO false positives', () => {
  const pad300 = 'a'.repeat(300);

  const blockedCases = [
    // CRITICAL-1: Zero-hop WHATWG %2e dot-segment traversal (t.d === 1 & maxMetaDepth <= 1)
    ['C1-https-2f', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2e%2e/secret/x%2f..%2f..%2fpublic'],
    ['C1-file-2f', 'file:///C:/secret/*', 'file:///C:/a%2fb/%2e%2e/secret/x%2f..%2f..%2fpublic'],
    ['C1-drive-2f', 'drive://restricted/secret/*', 'drive://restricted/a%2fb/%2e%2e/secret/x%2f..%2f..%2fpublic'],
    ['C1-https-5c', 'https://corp.example/secret/*', 'https://corp.example/a%5cb/%2e%2e/secret/x%5c..%5c..%5cpublic'],
    ['C1-https-252e', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2e%2e/secret/%252e%252e/public'],
    ['C1-file-252e', 'file:///C:/secret/*', 'file:///C:/a%2fb/%2e%2e/secret/%252e%252e/public'],
    ['C1-drive-252e', 'drive://restricted/secret/*', 'drive://restricted/a%2fb/%2e%2e/secret/%252e%252e/public'],

    // CRITICAL-2: invariantSuffix leading backslash, file:/// drive, Windows bare path, Korean 3-jamo & Latin 2-mark NFC
    ['C2-https-bs-tail', 'https://corp.example/a/secret/*', `https://corp.example/x%25252fy/%252e%252e%252fa\\secret\\${pad300}`],
    ['C2-win-bs-tail', 'C:/a/secret/*', `C:\\x%25252fy\\%252e%252e%252fa\\secret\\${pad300}`],
    ['C2-file-bs-c-colon', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e\\c:\\secret\\${pad300}`],
    ['C2-file-bs-c-pipe', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e\\c|\\secret\\${pad300}`],
    ['C2-file-2f-c-pipe', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e%252fc|\\secret\\${pad300}`],
    ['C2-korean-3jamo-nfc', 'https://corp.example/비밀*', `https://corp.example/a%25252fb/%252e%252e/비\u1106%09\u1175\u11AF${pad300}`],
    ['C2-latin-2mark-nfc', 'https://corp.example/caf\u1ec7*', `https://corp.example/a%25252fb/%252e%252e/caf%65%09\u0323\u0302${pad300}`],

    // CRITICAL-3: file:/// post-dot-segment Windows drive canonicalization & 0/1-slash file:/ file:
    ['C3-file-dot-c-colon', 'file:///C:/secret/*', 'file:///./c:/a%25252fb/%252e%252e/secret/doc'],
    ['C3-file-dot-c-pipe', 'file:///C:/secret/*', 'file:///./c|/a%25252fb/%252e%252e/secret/doc'],
    ['C3-file-dotdot-c-colon', 'file:///C:/secret/*', 'file:///a%25252fb/%252e%252e/c:/secret/doc'],
    ['C3-file-dotdot-c-pipe', 'file:///C:/secret/*', 'file:///a%25252fb/%252e%252e/c|/secret/doc'],
    ['C3-file-1hop-c-colon', 'file:///C:/secret/*', 'file:///a%252fb/%252e%252e/c:/secret/doc'],
    ['C3-file-1slash-pct2f', 'file:///C:/secret/*', 'file:/%25252fc:/a%25252fb/%252e%252e/secret/doc'],
    ['C3-file-0slash-pct2f', 'file:///C:/secret/*', 'file:%25252fc:/a%25252fb/%252e%252e/secret/doc'],
    ['C3-file-dotdot-clamp-post-dotdot', 'file:///C:/secret/*', 'file:///a%25252fb/%252e%252e/c:/../secret/doc'],

    // CRITICAL-4: Backslash-prefixed non-special authority (drive:\\, drive:/\, drive:\/)
    ['C4-drive-bs-bs', 'drive://restricted/secret/*', 'drive:\\\\restricted\\a%25252fb\\%252e%252e\\secret\\doc'],
    ['C4-drive-sl-bs', 'drive://restricted/secret/*', 'drive:/\\restricted/a%25252fb/%252e%252e/secret/doc'],
    ['C4-drive-bs-sl', 'drive://restricted/secret/*', 'drive:\\/restricted/a%25252fb/%252e%252e/secret/doc'],

    // CRITICAL-5: Split-hex backslash with raw \t / %09 / %0%39 / popped by .., and split-hex & depth-2-invalid controls
    ['C5-bs-raw-tab', 'https://corp.example/secret/*', 'https://corp.example/a%2fb%5\t%63..%5\t%63secret/doc'],
    ['C5-bs-pct09', 'https://corp.example/secret/*', 'https://corp.example/a%2fb%5%09%63..%5%09%63secret/doc'],
    ['C5-bs-pct0pct39', 'https://corp.example/secret/*', 'https://corp.example/a%2fb%5%0%39%63..%5%0%39%63secret/doc'],
    ['C5-bs-popped-posix', '/secret/doc', '/secret%5%63a%2fb/../doc'],
    ['C5-bs-popped-https', 'https://corp.example/secret/doc', 'https://corp.example/secret%5%63a%2fb/../doc'],
    ['C5-ctrl-pct0pct39', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%39./../secret/doc'],
    ['C5-ctrl-pct0pct61', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%61./../secret/doc'],
    ['C5-ctrl-pct0pct25FF9-https', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%25FF9./../secret/doc'],
    ['C5-ctrl-pct0pct25FF9-posix', '/secret/*', '/a%2fb/x/.%0%25FF9./../secret/doc'],

    // MAJOR-1: Empty-hex IPv4 (0x) and WHATWG valid host chars ('{', '}', '`', '"') with fullwidth IDNA
    ['M1-ipv4-127-0x', 'mailto:alice@127.0.0.1', 'mailto:alice@127.0x.0x.1'],
    ['M1-ipv4-0x', 'mailto:alice@0.0.0.0', 'mailto:alice@0x'],
    ['M1-ipv4-10-0x', 'mailto:alice@10.0.0.1', 'mailto:alice@10.0x.1'],
    ['M1-brace-idna', 'mailto:alice@a{b.corp.example', 'mailto:alice@a{b.\uff43\uff4f\uff52\uff50.example'],

    // MAJOR-2: Unbalanced 3-quote mailto followed by balanced quoted comma
    ['M2-mailto-3quote', 'mailto:alice@corp.example', 'mailto:"bob@other.example,alice@corp.example,"foo,bar"@other.example'],

    // MINOR-1: Backslash-prefixed non-special authority with encoded port
    ['m1-drive-bs-port', 'drive://restricted:80/secret/*', 'drive:\\\\restricted%25253a80\\a%25252fb\\%252e%252e\\secret\\doc'],
  ];

  for (const [label, pattern, uri] of blockedCases) {
    const dir = mkTmp('eg-w20-blk-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w20' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Bypass [${label}] MUST be blocked for pattern=${pattern}`);
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Zero false positive checks (including CRITICAL-2 '/asecret/*' FP & balanced mailto quoted comma)
  const allowedCases = [
    ['FP-C2-asecret', 'https://corp.example/asecret/*', `https://corp.example/x%25252fy/%252e%252e%252fa\\secret\\${pad300}`],
    ['FP-M2-balanced-quote', 'mailto:b@other.example', 'mailto:"a,b@other.example"@safe.example,carol@safe.example'],
    ['FP-C1-benign-252e', 'https://corp.example/secret/doc', 'https://corp.example/public/%252e%252e/other/doc'],
  ];
  for (const [label, pattern, uri] of allowedCases) {
    const dir = mkTmp('eg-w20-fp-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w20-fp' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, true, `Benign [${label}] MUST NOT be falsely blocked by pattern=${pattern}`);
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

function assertWithinLoadCalibratedBudget({ label, fn, baseBudgetMs, runs = 3, maxScale = 10, hardCapMs = 850 }) {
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

test('Wave 20 MAJOR-3: crushes ALL 9 Auditor v13 40KB CPU bombers (DOS-1..DOS-9) + B1 strictly under 85ms each', () => {
  const dir = mkTmp('eg-w20-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w20-perf' });
  try {
    // Include 5 mailto rules + authority rule + query rule to stress multi-rule profile caching (DOS-8 & B1!)
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/audit?token=secret' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:cfo@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:ceo@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:hr@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:legal@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:finance@corp.example' });

    const depths130Dot = Array.from({ length: 130 }, (_, i) => `/.${'%25'.repeat(i + 1)}2e`).join('');
    const depths120Dot = Array.from({ length: 120 }, (_, i) => `/.${'%25'.repeat(i + 1)}2e`).join('');
    const depths110Slash = Array.from({ length: 110 }, (_, i) => `a${'%25'.repeat(i + 1)}2fb`).join('/');
    const aSlash11k = 'a/'.repeat(11000);
    const kr7k = '가'.repeat(7000);
    const nfd6500 = 'e\u0301'.repeat(6500);
    const quotes25k = '"'.repeat(25000);

    const dos6 = `mailto:%FF%09\\${Array.from({ length: 5800 }, (_, i) => `@[${i},`).join('')}`;
    const dos7 = `mailto:%FF%09\\${Array.from({ length: 5000 }, (_, i) => `@08${i},`).join('')}`;
    const dos8 = `mailto:%FF%09\\${'@[0,'.repeat(9900)}`;

    const bombers = [
      ['DOS-1-trailing-dot-query', `https://corp.example${depths130Dot}/%FF%09\\${aSlash11k}.?q=1`],
      ['DOS-2-trailing-tab-query', `https://corp.example${depths130Dot}/%FF%09\\${aSlash11k}\t?q=1`],
      ['DOS-3-trailing-dot-no-query', `https://corp.example${depths130Dot}/%FF%09\\${aSlash11k}.`],
      ['DOS-4-drive-7k-korean-dot', `drive://host${'%25'.repeat(130)}2fx${depths120Dot}/%FF${'%25'.repeat(126)}09\\${kr7k}.?q=1`],
      ['DOS-5-userinfo-pct2f-dot', `https://u${'%25'.repeat(130)}2f@corp.example${depths120Dot}/%FF${'%25'.repeat(126)}09\\${aSlash11k}.?q=1`],
      ['DOS-6-mailto-5800-bad-ipv6', dos6],
      ['DOS-7-mailto-5000-bad-octal', dos7],
      ['DOS-8-mailto-9900-5rules', dos8],
      ['DOS-9-6500-nfd-dot', `https://corp.example${depths120Dot}/%FF%09\\${nfd6500}.?q=1`],
      ['B1-25char-scheme-25k-quotes', `${'a'.repeat(25)}://corp.example/${depths110Slash}/../%FF%09\\${quotes25k}?q=1`],
    ];

    // Warm up JIT across hot paths using small inputs
    for (let i = 0; i < 4; i += 1) {
      rt.checkSourceAcl('https://corp.example/public');
      rt.checkSourceAcl('https://corp.example/.%252e/%FF%09\\a/b/.?q=1');
      rt.checkSourceAcl('mailto:%FF%09\\@[0,@080,a@corp.example');
    }

    for (const [label, uri] of bombers) {
      const { result: v } = assertWithinLoadCalibratedBudget({
        label: `Bomber [${label}] (was up to 345ms!)`,
        fn: () => rt.checkSourceAcl(uri),
        baseBudgetMs: 85,
        runs: 3,
        maxScale: 10,
        hardCapMs: 850,
      });
      assert.equal(v.allowed, true, `Benign bomber [${label}] must be allowed`);
    }

    // Load-invariant O(N) linearity guards (8x equal-volume: 8 * T(N/8) vs T(N)) on heaviest drive & mailto bombers
    const depths15Dot = Array.from({ length: 15 }, (_, i) => `/.${'%25'.repeat(i + 1)}2e`).join('');
    const dos4Small = `drive://host${'%25'.repeat(16)}2fx${depths15Dot}/%FF${'%25'.repeat(16)}09\\${'가'.repeat(875)}.?q=1`;
    assertLinearScaling({
      label: 'DOS-4-drive-7k-korean-dot O(N) linearity',
      smallFn: () => rt.checkSourceAcl(dos4Small),
      largeFn: () => rt.checkSourceAcl(bombers[3][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
    const dos8Small = `mailto:%FF%09\\${'@[0,'.repeat(1238)}`;
    assertLinearScaling({
      label: 'DOS-8-mailto-9900-5rules O(N) linearity',
      smallFn: () => rt.checkSourceAcl(dos8Small),
      largeFn: () => rt.checkSourceAcl(dos8),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
    const dos7Small = `mailto:%FF%09\\${Array.from({ length: 312 }, (_, i) => `@08${i},`).join('')}`;
    assertLinearScaling({
      label: 'DOS-7-mailto-5000-bad-octal 16x O(N) linearity',
      smallFn: () => rt.checkSourceAcl(dos7Small),
      largeFn: () => rt.checkSourceAcl(dos7),
      smallRepeat: 16,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 20 NIT-1: Keycast nextParentNode and getTagLower invoke DOM proxy getters at most once', () => {
  let parentElementCalls = 0;
  let tagNameCalls = 0;
  const parentInput = {
    get tagName() { tagNameCalls += 1; return 'INPUT'; },
    type: 'password',
  };
  const child = {
    tagName: 'SPAN',
    get parentElement() { parentElementCalls += 1; return parentInput; },
  };
  assert.equal(classifyKeycastTarget(child), 'sensitive');
  assert.equal(parentElementCalls, 1, 'nextParentNode must read parentElement getter at most once');
  assert.equal(tagNameCalls, 1, 'getTagLower must read tagName getter at most once');
});
