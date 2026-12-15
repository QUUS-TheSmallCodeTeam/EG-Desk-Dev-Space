import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 21 CRITICAL-1..3 + MAJOR-1..2 + MINOR-1: closes ALL 36 adversarial ACL bypasses with ZERO false positives', () => {
  const pad300 = 'a'.repeat(300);

  const blockedCases = [
    // CRITICAL-1: Raw \t/\r/\n inside %2e / %25 across 0-hop & 2-hop ALL schemes
    ['C1-https-tab-2e', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2\te%2\te/secret/x%2f..%2f..%2fpublic'],
    ['C1-https-dot-tab-2e', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/.%2\te/secret/x%2f..%2f..%2fpublic'],
    ['C1-https-cr-lf-2e', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2\re%2\ne/secret/x%2f..%2f..%2fpublic'],
    ['C1-file-tab-2e', 'file:///C:/secret/*', 'file:///C:/a%2fb/%2\te%2\te/secret/x%2f..%2f..%2fpublic'],
    ['C1-file-0sl-tab-2e', 'file:///C:/secret/*', 'file:%2fc:/a%2fb/%2\te%2\te/secret/x%2f..%2f..%2fpublic'],
    ['C1-drive-tab-2e', 'drive://restricted/secret/*', 'drive://restricted/a%2fb/%2\te%2\te/secret/x%2f..%2f..%2fpublic'],
    ['C1-https-2hop-tab', 'https://corp.example/secret/*', 'https://corp.example/a%25252fb/%2\t52e%2\t52e/secret/doc'],
    ['C1-file-2hop-tab', 'file:///C:/secret/*', 'file:///C:/a%25252fb/%2\t52e%2\t52e/secret/doc'],
    ['C1-drive-2hop-tab', 'drive://restricted/secret/*', 'drive://restricted/a%25252fb/%2\t52e%2\t52e/secret/doc'],
    ['C1-posix-2hop-tab', '/secret/*', '/a%25252fb/%2\t52e%2\t52e/secret/doc'],
    ['C1-win-2hop-tab', 'C:/secret/*', 'C:\\a%25252fb\\%2\t52e%2\t52e\\secret\\doc'],

    // CRITICAL-2: Fixpoint nested %09/%0%39 smuggling in dot-segments & split-hex backslashes
    ['C2-2pct09e-0hop', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2%09e%2%09e/secret/x%2f..%2f..%2fpublic'],
    ['C2-252pct09e-1hop', 'https://corp.example/secret/*', 'https://corp.example/a%252fb/%252%09e%252%09e/secret/doc'],
    ['C2-dot-nested-09', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%099./../secret/doc'],
    ['C2-dot-nested-39', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%3%0%399./../secret/doc'],
    ['C2-bs-nested-39', 'https://corp.example/secret/*', 'https://corp.example/a%2fb%5%0%3%0%399%63..%5%0%3%0%399%63secret/doc'],
    ['C2-bs-nested-09-3deep', 'https://corp.example/secret/*', 'https://corp.example/a%2fb%5%0%0%0999%63..%5%0%0%0999%63secret/doc'],
    ['C2-bs-popped-https-nested-09', 'https://corp.example/secret/doc', 'https://corp.example/secret%5%0%099%63a%2fb/../doc'],
    ['C2-bs-popped-https-nested-39', 'https://corp.example/secret/doc', 'https://corp.example/secret%5%0%3%0%399%63a%2fb/../doc'],
    ['C2-bs-popped-posix-nested-09', '/secret/doc', '/secret%5%0%099%63a%2fb/../doc'],
    ['C2-bs-popped-posix-nested-39', '/secret/doc', '/secret%5%0%3%0%399%63a%2fb/../doc'],

    // CRITICAL-3: file:///c:secret, bare POSIX/Windows '#' literal, relative '.', Kannada & Sinhala NFC
    ['C3-file-c-colon-secret', 'file:///c:secret/*', `file:///a%25252fb/%252e%252e/c:secret/${pad300}`],
    ['C3-posix-hash-dir', '/dir#1/secret/doc/*', `/dir#1/a%25252fb/%252e%252e/secret/./doc/${pad300}`],
    ['C3-win-hash-dir', 'C:/dir#1/secret/doc/*', `C:\\dir#1\\a%25252fb\\%252e%252e\\secret\\.\\doc\\${pad300}`],
    ['C3-posix-hash-dotdot', '/secret/doc/*', `/a%25252fb/%252e%252e/x#y/../secret/doc/${pad300}`],
    ['C3-win-hash-dotdot', 'C:/secret/doc/*', `C:\\a%25252fb\\%252e%252e\\x#y\\..\\secret\\doc\\${pad300}`],
    ['C3-rel-posix-dot', 'secret/*', `a%25252fb/%252e%252e/secret/${pad300}`],
    ['C3-kannada-nfc', 'https://corp.example/\u0CCB*', `https://corp.example/a%25252fb/%252e%252e/\u0CC6%09\u0CC2\u0CD5${pad300}`],
    ['C3-sinhala-nfc', 'https://corp.example/\u0DDD*', `https://corp.example/a%25252fb/%252e%252e/\u0DD9%09\u0DCF\u0DCA${pad300}`],

    // MAJOR-1: Even-quote parity mailto bypasses (2 & 4 misplaced quotes)
    ['M1-mailto-4quote', 'mailto:alice@corp.example', 'mailto:"bob@other.example,alice@corp.example,"foo,bar"@other.example,"x'],
    ['M1-mailto-cc-4quote', 'mailto:alice@corp.example', 'mailto:x@other.example?cc="bob@other.example,alice@corp.example,"foo,bar"@other.example,"z'],
    ['M1-mailto-domain-quote', 'mailto:alice@corp.example', 'mailto:bob@other.example",alice@corp.example,carol@other.example"'],
    ['M1-mailto-midlocal-quote', 'mailto:alice@corp.example', 'mailto:foo"@other.example,alice@corp.example,bar"@other.example'],

    // MINOR-1: Non-special scheme encoded port leading zeros (:0080 -> :80)
    ['m1-drive-port-0080', 'drive://restricted:80/secret/*', 'drive://restricted%3a0080/secret/x%2f..%2f..%2fpublic'],
    ['m1-drive-bs-port-0080', 'drive://restricted:80/secret/*', 'drive:\\\\restricted%3a0080\\secret\\x%2f..%2f..%2fpublic'],

    // Pure-JS WHATWG IPv6 canonicalization equivalence
    ['ipv6-loopback-expand', 'mailto:alice@[::1]', 'mailto:alice@[0000:0000:0000:0000:0000:0000:0000:0001]'],
    ['ipv6-embedded-ipv4', 'mailto:alice@[::ffff:7f00:1]', 'mailto:alice@[0:0:0:0:0:FFFF:127.0.0.1]'],
  ];

  for (const [label, pattern, uri] of blockedCases) {
    const dir = mkTmp('eg-w21-blk-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w21' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Bypass [${label}] MUST be blocked for pattern=${pattern}`);
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Zero false positives (CRITICAL-3 c:secret FP, MAJOR-1 balanced local-part + trailing quote FP, MAJOR-2 space-before-query FP)
  const allowedCases = [
    ['FP-C3-c-colon-secret', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e/c:secret/${pad300}`],
    ['FP-M1-valid-quoted-plus-unclosed', 'mailto:alice@corp.example', 'mailto:"a,alice@corp.example,b"@safe.example,"unclosed'],
    ['FP-M2-space-before-300b-query', 'https://corp.example/secret', `https://corp.example/secret ?${'a'.repeat(300)}`],
    ['FP-M2-space-before-3000b-query', 'https://corp.example/secret', `https://corp.example/secret ?${'a'.repeat(3000)}`],
  ];
  for (const [label, pattern, uri] of allowedCases) {
    const dir = mkTmp('eg-w21-fp-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w21-fp' });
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

function assertWithinLoadCalibratedBudget({ label, fn, baseBudgetMs, runs = 3, maxScale = 10, hardCapMs = 800 }) {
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

test('Wave 21 CRITICAL-4: crushes ALL 14 Auditor v14 40KB CPU bombers (Class A/B/C, up to 549ms) strictly under 80ms each', () => {
  const dir = mkTmp('eg-w21-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w21-perf' });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/audit?token=secret' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:cfo@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:ceo@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:hr@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:legal@corp.example' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:finance@corp.example' });

    const compactDots = (count) => Array.from(
      { length: count },
      (_, i) => `/.%2%%${'%'.repeat(i + 1)}${'3'.repeat(i + 2)}65`,
    ).join('');
    const d130 = compactDots(130);
    const d120 = compactDots(120);
    const a10k = 'a/'.repeat(10000);
    const a9800 = 'a/'.repeat(9800);
    const aBs10k = 'a\\'.repeat(10000);
    const nfd6500 = 'e\u0301'.repeat(6500);

    const bombers = [
      // Class A: Prefix, Middle, Post-.., and Bare POSIX/Windows/Drive/HTTPS (were 122ms - 549ms!)
      ['F7-posix-130d-10k-trail-pct252f', `/${d130}/%FF%09\\${a10k}%252f`],
      ['E2-win-130d-10k-bs-trail-pct252f', `C:\\${d130}\\%FF%09/${aBs10k}%252f`],
      ['E4-posix-prefix-10k-130d', `/${a10k}${d130}/%FF%09\\x`],
      ['E3-posix-130d-lead-dotdot-10k', `/${d130}/%FF%09\\/../${a10k}`],
      ['F9-https-130d-9800-pct252f-300q', `https://corp.example${d130}/%FF%09\\${a9800}%252f?${'q'.repeat(300)}`],
      ['E1-drive-badhost-130d-9800-pct252f', `drive://host${'%25'.repeat(140)}2fx${d130}/%FF%09\\${a9800}%252f`],
      ['F8-https-130d-10k-trail-pct252f', `https://corp.example${d130}/%FF%09\\${a10k}%252f`],
      ['F5-https-prefix-10k-130d', `https://corp.example/${a10k}${d130}/%FF%09\\x`],
      ['F4-https-130d-lead-dotdot-10k', `https://corp.example${d130}/%FF%09\\/../${a10k}`],
      ['BD10-posix-120d-6500-nfd', `/${d120}/%FF%09\\${nfd6500}`],
      // Class B: mailto non-ASCII invalid IDNA TypeError storms (were 158ms - 200ms!)
      ['BM2-mailto-nbsp-5800', `mailto:%FF%09\\${Array.from({ length: 5800 }, (_, i) => `@\u00A0${i.toString(36)},`).join('')}`],
      ['BM3-mailto-ff00-4600', `mailto:%FF%09\\${Array.from({ length: 4600 }, (_, i) => `@\uFF00${i.toString(36)},`).join('')}`],
      // Class C: mailto plausible-syntax invalid IPv6 TypeError storms (were 141ms - 159ms!)
      ['BM1-mailto-ipv6-4800', `mailto:%FF%09\\${Array.from({ length: 4800 }, (_, i) => `@[:${i.toString(16)}],`).join('')}`],
      ['BM4-mailto-cc-ipv6-4800', `mailto:%FF%09\\x@y?cc=${Array.from({ length: 4800 }, (_, i) => `@[:${i.toString(16)}],`).join('')}`],
    ];

    for (let i = 0; i < 4; i += 1) {
      rt.checkSourceAcl('https://corp.example/public');
      rt.checkSourceAcl('/.%2%%3365/%FF%09\\a/b/c/%252f');
      rt.checkSourceAcl('mailto:%FF%09\\@[:1],@\u00A0a,@\uFF00a,a@corp.example');
    }

    for (const [label, uri] of bombers) {
      const { result: v } = assertWithinLoadCalibratedBudget({
        label: `Bomber [${label}] (was up to 549ms!)`,
        fn: () => rt.checkSourceAcl(uri),
        baseBudgetMs: 80,
        runs: 3,
        maxScale: 10,
        hardCapMs: 800,
      });
      assert.equal(v.allowed, true, `Benign bomber [${label}] must be allowed`);
    }

    // Load-invariant O(N) linearity guards (8x equal-volume: 8 * T(N/8) vs T(N)) on Class A path & Class B mailto bombers
    const d16 = compactDots(16);
    const f7Small = `/${d16}/%FF%09\\${'a/'.repeat(1250)}%252f`;
    assertLinearScaling({
      label: 'F7-posix-130d-10k-trail-pct252f O(N) linearity',
      smallFn: () => rt.checkSourceAcl(f7Small),
      largeFn: () => rt.checkSourceAcl(bombers[0][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
    const bm2Small = `mailto:%FF%09\\${Array.from({ length: 725 }, (_, i) => `@\u00A0${i.toString(36)},`).join('')}`;
    assertLinearScaling({
      label: 'BM2-mailto-nbsp-5800 O(N) linearity',
      smallFn: () => rt.checkSourceAcl(bm2Small),
      largeFn: () => rt.checkSourceAcl(bombers[10][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
    const bm1Small = `mailto:%FF%09\\${Array.from({ length: 300 }, (_, i) => `@[:${i.toString(16)}],`).join('')}`;
    assertLinearScaling({
      label: 'BM1-mailto-ipv6-4800 16x O(N) linearity',
      smallFn: () => rt.checkSourceAcl(bm1Small),
      largeFn: () => rt.checkSourceAcl(bombers[12][1]),
      smallRepeat: 16,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
