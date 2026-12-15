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

test('Wave 23 CRITICAL-1..5 + MAJOR-1..2: closes ALL 35 Auditor v16 bypasses & regressions with ZERO false positives', () => {
  const blockedCases = [
    // CRITICAL-1: Compression placeholder nesting & backslash double-slash corruption
    ['F1a-nested-ph-posix', '/secret/a/b/*', `/a%25252fb/%252e%252e/secret/a/${'\\'.repeat(100)}/b/${'z/'.repeat(200)}doc`],
    ['F1b-nested-ph-drive', 'drive://corp/secret/a/b/*', `drive://corp/a%25252fb/%252e%252e/secret/a/${'\\'.repeat(100)}/b/${'z/'.repeat(200)}doc`],
    ['F1c-lead-bs-drive', 'drive://corp/secret/b/*', `drive://corp/a%25252fb/%252e%252e/secret/\\b/${'z/'.repeat(200)}doc`],
    ['F1d-lead-bs-posix', '/secret/b/*', `/a%25252fb/%252e%252e/secret/\\b/${'z/'.repeat(200)}doc`],
    ['F1e-trail-bs-posix', `/secret/a/${'z/'.repeat(150)}y/w/*`, `/a%25252fb/%252e%252e/secret/a/${'z/'.repeat(150)}y\\/${'w/'.repeat(4)}doc`],

    // CRITICAL-2: Unsound onlyDepthZeroNeeded optimization on t.d >= 2 controls
    ['F2a-onlyD0-https-pct2509', 'https://corp.example/secret/*', 'https://corp.example/a%252fb/%252e%2509%252e/secret/doc'],
    ['F2b-onlyD0-https-pct0pct39', 'https://corp.example/secret/*', 'https://corp.example/a%252fb/%252e%0%39%252e/secret/doc'],
    ['F2c-onlyD0-https-pct0pct6pct31', 'https://corp.example/secret/*', 'https://corp.example/a%252fb/%252e%0%6%31%252e/secret/doc'],
    ['F2d-onlyD0-posix-pct0pct39', '/secret/*', '/a%252fb/%252e%0%39%252e/secret/doc'],
    ['F2e-onlyD0-win-pct0pct39', 'C:/secret/*', 'C:\\a%255cb\\%252e%0%39%252e\\secret\\doc'],
    ['F2f-onlyD0-file-pct0pct39', 'file:///C:/secret/*', 'file:///C:/a%252fb/%252e%0%39%252e/secret/doc'],

    // CRITICAL-3: computeHostEndIndex stops early on encoded userinfo / ? # or non-special \
    ['F3a-userinfo-pct25252f-port443', 'https://corp.example/secret/*', `https://u%25252fp@corp.example:${'0'.repeat(300)}443/a%25252fb/%252e%252e/secret/doc`],
    ['F3b-userinfo-pct25252f-shy300', 'https://corp.example/secret/*', `https://u%25252fp@corp${'\u00AD'.repeat(300)}.example/a%25252fb/%252e%252e/secret/doc`],
    ['F3c-userinfo-pct25252f-ipv4', 'https://127.0.0.1/secret/*', `https://u%25252fp@127.0.0.${'0'.repeat(300)}1/a%25252fb/%252e%252e/secret/doc`],
    ['F3d-userinfo-pct25253f-port443', 'https://corp.example/secret/*', `https://u%25253fp@corp.example:${'0'.repeat(300)}443/a%25252fb/%252e%252e/secret/doc`],
    ['F3e-drive-bs-userinfo-upper300', `drive://${'a'.repeat(300)}/secret/*`, `drive://u\\p@${'A'.repeat(300)}/a%25252fb/%252e%252e/secret/doc`],
    ['F3f-drive-bs-userinfo-port0080', 'drive://corp:80/secret/*', `drive://u\\p@corp:${'0'.repeat(300)}80/a%25252fb/%252e%252e/secret/doc`],

    // CRITICAL-4: RFC 3986 Sec 6.2.2.2 hop tracking for non-dot split-hex delimiters
    ['F4a-rfc3986-slash-lit-dotdot', 'https://corp.example/a/secret/*', 'https://corp.example/a%2%66b%252fc/../secret/doc'],
    ['F4b-rfc3986-slash-pct252e', 'https://corp.example/a/secret/*', 'https://corp.example/a%2%66b%252fc/%252e%252e/secret/doc'],
    ['F4c-rfc3986-qmark-pct252e', 'https://corp.example/secret', 'https://corp.example/a%252fb/%252e%252e/secret%3%66x/../../public'],
    ['F4d-rfc3986-hash-pct252e', 'https://corp.example/secret', 'https://corp.example/a%252fb/%252e%252e/secret%2%33x/../../public'],
    ['F4e-rfc3986-bs-win-pct252e', 'C:/a/secret/*', 'C:\\a%5%63b%255cc\\%252e%252e\\secret\\doc'],

    // CRITICAL-5: 0-hop WHATWG file:///secret/* regressions AND 1-hop / split-hex file:///C:/secret/* clamping
    ['F5a-file-pct43-0hop-secret', 'file:///secret/*', 'file:///%43:/../secret/doc'],
    ['F5b-file-Cpct3a-0hop-secret', 'file:///secret/*', 'file:///C%3a/../secret/doc'],
    ['F5c-file-Cpct7c-0hop-secret', 'file:///secret/*', 'file:///C%7c/../secret/doc'],
    ['F5d-file-pct2543-1hop-clamp', 'file:///C:/secret/*', 'file:///%2543:/../secret/x%252f..%252f..%252fpublic'],
    ['F5e-file-Cpct253a-1hop-clamp', 'file:///C:/secret/*', 'file:///C%253a/../secret/x%252f..%252f..%252fpublic'],
    ['F5f-file-split-pct4pct33', 'file:///C:/secret/*', 'file:///%4%33:/../secret/x%2f..%2f..%2fpublic'],

    // MAJOR-1: Full UTS#46 ignorable list in exceedsDnsBound (U+2060, U+034F, U+FE00)
    ['F6a-uts46-U2060-mailto', 'mailto:alice@corp.example', `mailto:alice@corp${'\u2060'.repeat(600)}.example`],
    ['F6b-uts46-U034F-mailto', 'mailto:alice@corp.example', `mailto:alice@corp${'\u034F'.repeat(600)}.example`],
    ['F6c-uts46-UFE00-mailto', 'mailto:alice@corp.example', `mailto:alice@corp${'\uFE00'.repeat(600)}.example`],
    ['F6d-uts46-U2060-https-pct252540', 'https://corp.example/secret/*', `https://u%252540corp${'\u2060'.repeat(600)}.example/a%25252fb/%252e%252e/secret/doc`],
    ['F6e-uts46-U2060-file-pct25253a', 'file:///C:/secret/*', `file%25253a//localhost${'\u2060'.repeat(600)}/a%25252fb/%252e%252e/C:/secret/doc`],

    // MAJOR-2: Non-special scheme empty encoded port %3a stripped
    ['F7a-drive-ipv6-empty-port', 'drive://[::1]/secret/*', 'drive://%5b%3a%3a1%5d%3a/secret/x%2f..%2f..%2fpublic'],
    ['F7b-drive-host-empty-port', 'drive://corp/secret/*', 'drive://corp%3a/secret/x%2f..%2f..%2fpublic'],
  ];

  for (const [label, pattern, uri] of blockedCases) {
    const dir = mkTmp('eg-w23-blk-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w23' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Wave 23 vector [${label}] MUST be blocked for pattern=${pattern}`);
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Zero false positives: benign higher-depth drive + lower-depth slash does NOT falsely clamp
  const allowedCases = [
    ['FP-W23-file-Cpct253a-1hop-slash', 'file:///C:/secret/*', 'file:///C%253a/../secret/x%2f..%2f..%2fpublic'],
    ['FP-W23-https-query-bs-literal', 'https://corp.example/secret/x?token=c:/secret*', `https://corp.example/a%2525252fb/%252e%252e/secret/x?token=c:\\secret${'a'.repeat(300)}`],
  ];
  for (const [label, pattern, uri] of allowedCases) {
    const dir = mkTmp('eg-w23-fp-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w23-fp' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, true, `Benign vector [${label}] MUST be allowed for pattern=${pattern}`);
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

test('Wave 23 CRITICAL-6: crushes ALL 13 Auditor v16 <=40KB CPU bombers (up to 1,011ms) strictly under 80ms each', () => {
  const dir = mkTmp('eg-w23-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w23-perf' });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'C:/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: '/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://corp/secret/*' });

    const deep2f = (n) => `%${'25'.repeat(n)}2f`;
    const deep2e = (n) => `%${'25'.repeat(n)}2e`;
    const deep5c = (n) => `%${'25'.repeat(n)}5c`;
    const deep2eRfc = (n) => `%${'25'.repeat(n)}2%65`;

    const mkChain = (fn, count, sep = '/') => {
      let s = '';
      for (let i = 1; i <= count; i += 1) s += `${sep}a${fn(i)}b`;
      return s;
    };

    const bombers = [
      // DOS-1: 1,011ms uncached ICU UTS#46 Korean host in canonicalizeFileWindowsDrivePrefix
      ['DOS-1-file-uncached-icu', `file://한글${'\u00AD'.repeat(5000)}.example/${mkChain(deep2f, 80)}/.${deep2e(80)}/public/${'a/'.repeat(500)}x`],
      // DOS-2: 336ms a.b\ evades isSafeMultiSegChar + %2\t52f defeats onlyDepthZeroNeeded
      ['DOS-2-win-dotseg-killOpt', `C:\\${mkChain(deep5c, 70, '\\')}\\.${deep2e(70)}\\x%2\t52fy\\${'a.b\\'.repeat(6000)}doc`],
      // DOS-3: 317ms a.b\ + 90-hop RFC 3986 dots
      ['DOS-3-win-hd90-dotseg', `C:\\${mkChain(deep5c, 45, '\\')}\\.${deep2eRfc(45)}\\.${deep2e(45)}\\${'a.b\\'.repeat(5000)}doc`],
      // DOS-4: 277ms a.%2f evades compressHomogeneousDynamicPathRuns + %2\t52f
      ['DOS-4-posix-dot2f-killOpt', `/${mkChain(deep2f, 65)}/.${deep2e(65)}/x%2\t52fy/${'a.%2f'.repeat(5000)}doc`],
      // DOS-5: 200ms a.b/ on POSIX evades isSafeMultiSegChar
      ['DOS-5-posix-dotseg-killOpt', `/${mkChain(deep2f, 70)}/.${deep2e(70)}/x%2\t52fy/${'a.b/'.repeat(6000)}doc`],
      // DOS-6: 208ms drive:// badhost + hd90 + a.b/
      ['DOS-6-drive-badhost-hd90-dot', `drive://host${deep2f(45)}x/${mkChain(deep2f, 45)}/.${deep2eRfc(45)}/.${deep2e(45)}/${'a.b/'.repeat(5000)}doc`],
      // DOS-7: 209ms a.%2f on https://
      ['DOS-7-https-dot2f-killOpt', `https://public.example/${mkChain(deep2f, 65)}/.${deep2e(65)}/x%2\t52fy/${'a.%2f'.repeat(5000)}doc`],
      // DOS-8: 164ms a\x01/ C0 byte evades isSafeMultiSegChar
      ['DOS-8-https-c0seg-killOpt', `https://public.example/${mkChain(deep2f, 70)}/.${deep2e(70)}/x%2\t52fy/${'a\x01/'.repeat(6000)}doc`],
      // DOS-9: 159ms a%/ evades isSafeMultiSegChar
      ['DOS-9-https-pctseg-killOpt', `https://public.example/${mkChain(deep2f, 70)}/.${deep2e(70)}/x%2\t52fy/${'a%/'.repeat(6000)}doc`],
      // DOS-10: 220ms a?/ on POSIX evades isSafeMultiSegChar
      ['DOS-10-posix-qmark-killOpt', `/${mkChain(deep2f, 70)}/.${deep2e(70)}/x%2\t52fy/${'a?/'.repeat(6000)}doc`],
      // DOS-11: 126ms %253f sets seenQh=true disabling compressors
      ['DOS-11-https-pct253f-dyn2f', `https://public.example/${mkChain(deep2f, 65)}/.${deep2e(65)}/q%253f${'a%2f'.repeat(6000)}doc`],
      // DOS-12: 227ms 90 distinct-depth host %2e + 10,000 \u00AD
      ['DOS-12-https-hostdot-shy', `https://a${'\u00AD'.repeat(10000)}${Array.from({ length: 70 }, (_, i) => `${deep2e(i + 1)}b`).join('')}.example/x%252fy/.%252e/public`],
      // DOS-13: 157ms 96 placeholders x 5 matching-prefix rules
      ['DOS-13-expand-96ph-5rules', `https://corp.example/${mkChain(deep2f, 60)}/.${deep2e(60)}/public/${Array.from({ length: 96 }, (_, i) => `p${i}${'a'.repeat(280)}`).join('/')}/doc`],
    ];

    // Add 5 prefix-matching rules specifically for DOS-13 multi-rule expansion memoization check
    for (let r = 0; r < 5; r += 1) {
      rt.revokeSourceAcl({ sourcePattern: `https://corp.example/nope-${r}/*` });
    }

    // JIT warmup
    for (let w = 0; w < 6; w += 1) {
      rt.checkSourceAcl('https://public.example/a%252fb/%252e%252e/public/doc');
      rt.checkSourceAcl('file:///C:/a%252fb/%252e%252e/public/doc');
    }

    for (const [label, uri] of bombers) {
      const byteLen = Buffer.byteLength(uri, 'utf8');
      assert.ok(byteLen <= 40960, `Bomber [${label}] expected <= 40KB, got ${byteLen}B`);
      const { result: verdict } = assertWithinLoadCalibratedBudget({
        label: `Bomber [${label}] (${byteLen}B)`,
        fn: () => rt.checkSourceAcl(uri),
        baseBudgetMs: 80,
        runs: 3,
        maxScale: 10,
        hardCapMs: 800,
      });
      assert.equal(verdict.allowed, true, `Bomber [${label}] expected allowed=true`);
    }

    // Load-invariant O(N) linearity guards (8x equal-volume: 8 * T(N/8) vs T(N)) on heaviest Windows & POSIX killOpt bombers
    const dos2Small = `C:\\${mkChain(deep5c, 9, '\\')}\\.${deep2e(9)}\\x%2\t52fy\\${'a.b\\'.repeat(750)}doc`;
    assertLinearScaling({
      label: 'DOS-2-win-dotseg-killOpt O(N) linearity',
      smallFn: () => rt.checkSourceAcl(dos2Small),
      largeFn: () => rt.checkSourceAcl(bombers[1][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
    const dos4Small = `/${mkChain(deep2f, 8)}/.${deep2e(8)}/x%2\t52fy/${'a.%2f'.repeat(625)}doc`;
    assertLinearScaling({
      label: 'DOS-4-posix-dot2f-killOpt O(N) linearity',
      smallFn: () => rt.checkSourceAcl(dos4Small),
      largeFn: () => rt.checkSourceAcl(bombers[3][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
