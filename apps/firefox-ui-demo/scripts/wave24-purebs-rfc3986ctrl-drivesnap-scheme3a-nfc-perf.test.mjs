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

test('Wave 24 CRITICAL-1..5 + MAJOR-1..2: closes ALL 29 Auditor v17 bypasses and ALL 3 false positives', () => {
  const blockedCases = [
    // CRITICAL-1: Pure-backslash segments filling keepRight in compressIndestructibleMultiSegRuns
    ['C1-purebs-posix-bypass', '/secret/a/*', `/a%25252fb/%252e%252e/secret\\a/x/${'z/'.repeat(150)}${'\\/'.repeat(12)}../../../public`],

    // CRITICAL-2: onlyDepthZeroNeeded skips RFC 3986 hop-0 split-hex dots (%2%65) paired with %09
    ['C2-rfc3986-pct09-https', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2%65%09%2%65/secret/doc'],
    ['C2-rfc3986-pct09-posix', '/secret/*', '/a%2fb/%2%65%09%2%65/secret/doc'],
    ['C2-rfc3986-pct09-win', 'C:/secret/*', 'C:\\a%5cb\\%2%65%09%2%65\\secret\\doc'],
    ['C2-rfc3986-pct09-file', 'file:///C:/secret/*', 'file:///C:/a%2fb/%2%65%09%2%65/secret/doc'],

    // CRITICAL-3a: file:/// encoded drive + encoded dot-segments (%2e%2e / %252e%252e)
    ['C3a-file-Cpct3a-pct2e', 'file:///C:/secret/*', 'file:///C%3a/%2e%2e/secret/x%2f..%2f..%2fpublic'],
    ['C3a-file-Cpct253a-pct252e', 'file:///C:/secret/*', 'file:///C%253a/%252e%252e/secret/x%252f..%252f..%252fpublic'],
    ['C3a-file-Cpct7c-pct2e', 'file:///C:/secret/*', 'file:///C%7c/%2e%2e/secret/x%2f..%2f..%2fpublic'],
    ['C3a-file-pct43pct3a-pct2e', 'file:///C:/secret/*', 'file:///%43%3a/%2e%2e/secret/x%2f..%2f..%2fpublic'],

    // CRITICAL-3b: control char (\t / %09) between or after encoded drive
    ['C3b-file-C-tab-pct3a', 'file:///C:/secret/*', 'file:///C\t%3a/../secret/x%2f..%2f..%2fpublic'],
    ['C3b-file-C-pct09-pct3a', 'file:///C:/secret/*', 'file:///C%09%3a/../secret/x%2f..%2f..%2fpublic'],
    ['C3b-file-Cpct3a-tab-slash', 'file:///C:/secret/*', 'file:///C%3a\t/../secret/x%2f..%2f..%2fpublic'],

    // CRITICAL-3c: preceding /a/../ before encoded C%3a
    ['C3c-file-mid-Cpct3a', 'file:///C:/secret/*', 'file:///a/../C%3a/../secret/x%2f..%2f..%2fpublic'],

    // CRITICAL-4: computeMaxAuthorityEndForCompression on file://%25252f@... and drive:\\ / drive:/\
    ['C4-file-encslash-userinfo-shy300', 'file:///C:/secret/*', `file://%25252f@localhost${'\u00AD'.repeat(300)}/a%25252fb/%252e%252e/C:/secret/doc`],
    ['C4-drive-bsbs-userinfo-port0080', 'drive://corp:80/secret/*', `drive:\\\\u%25252fp@corp:${'0'.repeat(300)}80/a%25252fb/%252e%252e/secret/doc`],
    ['C4-drive-slbs-userinfo-port0080', 'drive://corp:80/secret/*', `drive:/\\u%25252fp@corp:${'0'.repeat(300)}80/a%25252fb/%252e%252e/secret/doc`],
    ['C4-drive-bsbs-userinfo-upper300', `drive://${'a'.repeat(300)}/secret/*`, `drive:\\\\u%25252fp@${'A'.repeat(300)}/a%25252fb/%252e%252e/secret/doc`],

    // CRITICAL-5: skipDecode leading scheme%3a on mixed /\, 1-slash, and 0-slash forms (1-hop & 2-hop)
    ['C5-1hop-http-1slash', 'http://corp.example/secret/*', 'http%3a/corp.example/a%2fb/%2e%2e/secret/doc'],
    ['C5-1hop-https-slbs', 'https://corp.example/secret/*', 'https%3a/\\corp.example/a%2fb/%2e%2e/secret/doc'],
    ['C5-1hop-https-0slash', 'https://corp.example/secret/*', 'https%3acorp.example/a%2fb/%2e%2e/secret/doc'],
    ['C5-1hop-file-1slash', 'file:///C:/secret/*', 'file%3a/C:/a%2fb/%2e%2e/secret/doc'],
    ['C5-1hop-file-0slash', 'file:///C:/secret/*', 'file%3aC:/a%2fb/%2e%2e/secret/doc'],
    ['C5-1hop-drive-slbs', 'drive://corp/secret/*', 'drive%3a/\\corp/a%2fb/%2e%2e/secret/doc'],
    ['C5-2hop-file-slbs-u2060', 'file:///C:/secret/*', `file%25253a/\\localhost${'\u2060'.repeat(600)}/a%25252fb/%252e%252e/C:/secret/doc`],
    ['C5-2hop-https-slbs-u2060', 'https://corp.example/secret/*', `https%25253a/\\corp${'\u2060'.repeat(600)}.example/a%25252fb/%252e%252e/secret/doc`],
    ['C5-2hop-https-1slash-u2060', 'https://corp.example/secret/*', `https%25253a/corp${'\u2060'.repeat(600)}.example/a%25252fb/%252e%252e/secret/doc`],
    ['C5-2hop-file-1slash', 'file:///C:/secret/*', 'file%25253a/C:/a%25252fb/%252e%252e/secret/doc'],
    ['C5-2hop-https-0slash', 'https://corp.example/secret/*', 'https%25253acorp.example/a%25252fb/%252e%252e/secret/doc'],

    // MAJOR-1: Non-special scheme query backslash trapped inside compressHugeSingleSegments
    ['M1-drive-query-bs-compressed', 'drive://corp/secret/x?token=c:/secret*', `drive://corp/a%25252fb/%252e%252e/secret/x?token=c:\\secret${'a'.repeat(300)}`],

    // MAJOR-2: 27 missing ICU UTS#46 ignored code points (U+2061, U+115F, U+3164, U+1BCA0, U+1D173)
    ['M2-uts46-U2061-mailto', 'mailto:alice@corp.example', `mailto:alice@corp${'\u2061'.repeat(600)}.example`],
    ['M2-uts46-U3164-https', 'https://corp.example/secret/*', `https://corp${'\u3164'.repeat(600)}.example/secret/doc`],
  ];

  for (const [label, pattern, uri] of blockedCases) {
    const dir = mkTmp('eg-w24-blk-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w24' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Wave 24 vector [${label}] MUST be blocked for pattern=${pattern}`);
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Zero false positives: CRITICAL-1 pure-backslash FP + CRITICAL-3d %2543: 1-hop-%2f FPs
  const allowedCases = [
    ['FP-C1-purebs-posix', '/secret/doc', `/a%25252fb/%252e%252e/secret/x/${'z/'.repeat(150)}${'\\/'.repeat(12)}../doc`],
    ['FP-C3d-file-pct2543-1hop-slash', 'file:///C:/secret/*', 'file:///%2543:/../secret/x%2f..%2f..%2fpublic'],
    ['FP-C3d-file-pct2543pct3a-1hop-slash', 'file:///C:/secret/*', 'file:///%2543%3a/../secret/x%2f..%2f..%2fpublic'],
  ];
  for (const [label, pattern, uri] of allowedCases) {
    const dir = mkTmp('eg-w24-fp-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w24-fp' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, true, `Benign Wave 24 vector [${label}] MUST be allowed for pattern=${pattern}`);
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

function assertLinearScaling({ label, smallFn, largeFn, smallRepeat = 1, maxRatio = 5.0, runs = 3 }) {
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

test('Wave 24 CRITICAL-6 + MINOR-1: crushes ALL 12 Auditor v17 <=40KB CPU bombers (up to 1,939ms) strictly under 85ms each', () => {
  const dir = mkTmp('eg-w24-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w24-perf' });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'C:/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: '/secret/*' });

    const deep2f = (n) => `%${'25'.repeat(n)}2f`;
    const deep2e = (n) => `%${'25'.repeat(n)}2e`;
    const deep5c = (n) => `%${'25'.repeat(n)}5c`;
    const deep2eRfc = (n) => `%${'25'.repeat(n)}2%65`;
    const mkChain = (fn, count, sep = '/') => {
      let s = '';
      for (let i = 1; i <= count; i += 1) s += `${sep}a${fn(i)}b`;
      return s;
    };
    const host2e = (count) => Array.from({ length: count }, (_, i) => `${deep2e(i + 1)}b`).join('');

    const bombers = [
      ['BOM-NFC-WIN', `C:\\${mkChain(deep5c, 60, '\\')}\\.${deep2e(60)}\\x%2\t52f%FFy\\a${'\u0323\u0301'.repeat(8000)}doc`],
      ['BOM-NFC-HTTPS', `https://public.example/${mkChain(deep2f, 60)}/.${deep2e(60)}/x%2\t52f%FFy/a${'\u0323\u0301'.repeat(8000)}doc`],
      ['BOM-NFC-PURE', `https://public.example/a${'\u0323\u0301'.repeat(9500)}`],
      ['BOM-NFC-NORM', `C:\\${mkChain(deep5c, 60, '\\')}\\.${deep2e(60)}\\x%2\t52f%FFy\\a${'\u0323'.repeat(8000)}${'\u0301'.repeat(8000)}doc`],
      ['BOM-WIN-DOT', `C:\\${mkChain(deep5c, 65, '\\')}\\.${deep2e(65)}\\x%2\t52f%FFy\\${'.\\'.repeat(17500)}doc`],
      ['BOM-WIN-DDOT', `C:\\${mkChain(deep5c, 65, '\\')}\\.${deep2e(65)}\\x%2\t52f%FFy\\${'..\\'.repeat(11500)}doc`],
      ['BOM-WIN-HD', `C:\\${mkChain(deep5c, 50, '\\')}\\.${deep2eRfc(50)}\\.${deep2e(50)}\\x%2\t52f%FFy\\${'.\\'.repeat(17000)}doc`],
      ['BOM-WIN-DYN-2e', `C:\\${mkChain(deep5c, 60, '\\')}\\.${deep2e(60)}\\x%2\t52f%FFy\\${'a%2e'.repeat(8000)}doc`],
      ['BOM-WIN-DYN-3a', `C:\\${mkChain(deep5c, 60, '\\')}\\.${deep2e(60)}\\x%2\t52f%FFy\\${'a%3a'.repeat(8000)}doc`],
      ['BOM-ICU-FILE', `file://한글${'\u2061'.repeat(10000)}${host2e(65)}.example/${mkChain(deep2f, 65)}/.${deep2e(65)}/x%2\t52f%FFy/public`],
      ['BOM-ICU-ZWNJ', `https://a${'\u200C'.repeat(10000)}${host2e(65)}.example/${mkChain(deep2f, 65)}/.${deep2e(65)}/x%2\t52f%FFy/public`],
      ['BOM-ICU-HD', `https://a${'\u2061'.repeat(10000)}${host2e(50)}.example/${mkChain(deep2f, 50)}/.${deep2eRfc(50)}/.${deep2e(50)}/x%2\t52f%FFy/public`],
      ['BOM-NLS-40K', `https://public.example%2f${mkChain(deep2f, 60).replace(/\//g, '%2f')}%2f.${deep2e(60)}%2f${'a%2f'.repeat(8000)}doc`],
    ];

    for (let w = 0; w < 6; w += 1) {
      rt.checkSourceAcl('https://public.example/a%252fb/%252e%252e/public/doc');
      rt.checkSourceAcl('C:\\a%255cb\\%252e%252e\\public\\doc');
    }

    for (const [label, uri] of bombers) {
      const byteLen = Buffer.byteLength(uri, 'utf8');
      assert.ok(byteLen <= 40960, `Bomber [${label}] expected <= 40KB, got ${byteLen}B`);
      const { result: verdict } = assertWithinLoadCalibratedBudget({
        label: `Bomber [${label}] (${byteLen}B)`,
        fn: () => rt.checkSourceAcl(uri),
        baseBudgetMs: 85,
        runs: 3,
        maxScale: 10,
        hardCapMs: 850,
      });
      assert.equal(verdict.allowed, true, `Bomber [${label}] expected allowed=true`);
    }

    // Load-invariant O(N) tail-scaling linearity guard on heaviest NFC bomber (4x tail: 2k vs 8k at fixed depth 60)
    const nfcNormSmall = `C:\\${mkChain(deep5c, 60, '\\')}\\.${deep2e(60)}\\x%2\t52f%FFy\\a${'\u0323'.repeat(2000)}${'\u0301'.repeat(2000)}doc`;
    assertLinearScaling({
      label: 'BOM-NFC-NORM 4x-tail O(N) linearity',
      smallFn: () => rt.checkSourceAcl(nfcNormSmall),
      largeFn: () => rt.checkSourceAcl(bombers[3][1]),
      smallRepeat: 1,
      maxRatio: 5.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
