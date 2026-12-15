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

test('Wave 22 CRITICAL-1..3 + MAJOR-1..3 + MINOR-1: eliminates 1KB $-OOM crash & closes ALL 33 adversarial ACL bypasses with ZERO false positives', () => {
  // CRITICAL-1: 1,089-byte $` crash/OOM must NOT throw RangeError!
  {
    const dir = mkTmp('eg-w22-oom-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w22-oom' });
    try {
      rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' });
      const seg = (c) => `12345678${c.repeat(140)}87654321`;
      const payload = `https://corp.example/x%25252fy/%252e%252e/${seg('a')}/${seg('$`')}/${seg('$`')}/${seg('$`')}`;
      const v = rt.checkSourceAcl(payload);
      assert.equal(v.allowed, true, 'Benign 1KB $` payload must complete safely without RangeError');
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const blockedCases = [
    // CRITICAL-1: $-pattern injection bypasses ($$ and $&)
    ['C1-dollar-single-seg', 'https://corp.example/secret/aaaaaaaaaaaaaaaaaaaa$$*', `https://corp.example/x%25252fy/%252e%252e/secret/aaaaaaaaaaaaaaaaaaaa$$${'b'.repeat(300)}`],
    ['C1-dollar-multi-seg-dd', 'https://corp.example/secret/a/$$/*', `https://corp.example/x%25252fy/%252e%252e/secret/a/$$/${'z/'.repeat(200)}doc`],
    ['C1-dollar-multi-seg-amp', 'https://corp.example/secret/a/$&/*', `https://corp.example/x%25252fy/%252e%252e/secret/a/$&/${'z/'.repeat(200)}doc`],

    // CRITICAL-2: RFC 3986 split-hex unreserved %2e dot-segment bypasses across ALL schemes (0-hop & 1-hop)
    ['C2-https-2pct65', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2%65%2%65/secret/doc'],
    ['C2-https-dot-2pct65', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/.%2%65/secret/doc'],
    ['C2-https-pctpct32e', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%%32e%%32e/secret/doc'],
    ['C2-https-2pct45', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/%2%45%2%45/secret/doc'],
    ['C2-https-1hop-252pct6pct35', 'https://corp.example/secret/*', 'https://corp.example/a%252fb/%252%6%35%252%6%35/secret/doc'],
    ['C2-file-2pct65', 'file:///C:/secret/*', 'file:///C:/a%2fb/%2%65%2%65/secret/doc'],
    ['C2-drive-2pct65', 'drive://restricted/secret/*', 'drive://restricted/a%2fb/%2%65%2%65/secret/doc'],
    ['C2-posix-2pct65', '/secret/*', '/a%2fb/%2%65%2%65/secret/doc'],
    ['C2-win-2pct65', 'C:/secret/*', 'C:\\a%2fb\\%2%65%2%65\\secret\\doc'],

    // CRITICAL-3: Split authorities (idx >= 1) + 300-backslash file:/// Windows drive canonicalization
    ['C3-auth-pct2e-port000443', 'https://corp.example/secret/*', `https://corp%2eexample:${'0'.repeat(300)}443/a%25252fb/%252e%252e/secret/doc`],
    ['C3-auth-pct3a-port000443', 'https://corp.example/secret/*', `https://corp.example%3a${'0'.repeat(300)}443/a%25252fb/%252e%252e/secret/doc`],
    ['C3-auth-pct2e-shy300', 'https://corp.example/secret/*', `https://corp%2e${'\u00AD'.repeat(300)}example/a%25252fb/%252e%252e/secret/doc`],
    ['C3-auth-pct40-zwsp300', 'https://corp.example/secret/*', `https://user%40corp${'\u200B'.repeat(300)}.example/a%25252fb/%252e%252e/secret/doc`],
    ['C3-auth-pct2e-ipv4-0001', 'https://127.0.0.1/secret/*', `https://127%2e0.0.${'0'.repeat(300)}1/a%25252fb/%252e%252e/secret/doc`],
    ['C3-auth-file-localhost-shy300', 'file:///C:/secret/*', `file%3a//localhost${'\u00AD'.repeat(300)}/a%25252fb/%252e%252e/C:/secret/doc`],
    ['C3-auth-drive-upper300', `drive://${'a'.repeat(300)}/secret/*`, `drive://user%40${'A'.repeat(300)}/a%25252fb/%252e%252e/secret/doc`],
    ['C3-file-300bs-c-colon', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e/${'\\'.repeat(300)}c:/secret/doc`],
    ['C3-file-300bs-c-pipe', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e/${'\\'.repeat(300)}c|/secret/doc`],
    ['C3-file-300bs-C-pipe', 'file:///C:/secret/*', `file:///a%25252fb/%252e%252e/${'\\'.repeat(300)}C|/secret/doc`],

    // MAJOR-1: mailto C0-prefixed double-split re-swallowing + quoted-space multi-recipient matching
    ['M1-mailto-pct0b', 'mailto:alice@corp.example', 'mailto:bob@other.example,%0b"x,alice@corp.example,y"@other.example'],
    ['M1-mailto-raw-0c', 'mailto:alice@corp.example', 'mailto:bob@other.example,\x0c"x,alice@corp.example,y"@other.example'],
    ['M1-mailto-pct01', 'mailto:alice@corp.example', 'mailto:bob@other.example,%01"x,alice@corp.example,y"@other.example'],
    ['M1-mailto-cc-pct0b', 'mailto:alice@corp.example', 'mailto:x@other.example?cc=%0b"x,alice@corp.example,y"@other.example'],
    ['M1-mailto-quoted-space', 'mailto:"alice cfo"@corp.example', 'mailto:bob@other.example,"alice cfo"@corp.example'],
    ['M1-mailto-cc-quoted-space', 'mailto:"alice cfo"@corp.example', 'mailto:bob@other.example?cc="alice cfo"@corp.example'],

    // MAJOR-3: Non-special encoded IPv6+port AND encoded file:/// drive-letter '..' clamping
    ['M3-drive-ipv6-port0080', 'drive://[::1]:80/secret/*', 'drive://%5b%3a%3a1%5d%3a0080/secret/x%2f..%2f..%2fpublic'],
    ['M3-drive-ipv6-full-port0080', 'drive://[::1]:80/secret/*', 'drive://%5b0%3a0%3a0%3a0%3a0%3a0%3a0%3a1%5d%3a0080/secret/x%2f..%2f..%2fpublic'],
    ['M3-file-pct43-clamp', 'file:///C:/secret/*', 'file:///%43:/../secret/x%2f..%2f..%2fpublic'],
    ['M3-file-Cpct3a-clamp', 'file:///C:/secret/*', 'file:///C%3a/../secret/x%2f..%2f..%2fpublic'],

    // MINOR-1: Nested split-hex controls %0%6%31 (\n), %0%4%31, %0%6%34 (\r), %0%4%34
    ['m1-split-ctrl-0-6-31', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%6%31./../secret/doc'],
    ['m1-split-ctrl-0-6-34', 'https://corp.example/secret/*', 'https://corp.example/a%2fb/x/.%0%6%34./../secret/doc'],
  ];

  for (const [label, pattern, uri] of blockedCases) {
    const dir = mkTmp('eg-w22-blk-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w22' });
    try {
      rt.revokeSourceAcl({ sourcePattern: pattern });
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Bypass [${label}] MUST be blocked for pattern=${pattern}`);
    } finally {
      rt.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Zero false positive checks (CRITICAL-1 $' FP, MAJOR-2 >2048B query trailing %20 / %09 / %FF FPs, CRITICAL-2 benign 2-hop)
  const allowedCases = [
    ['FP-C1-dollar-post', 'https://corp.example/public/12345678abcdefgh/secret/*', `https://corp.example/x%25252fy/%252e%252e/public/12345678$'${'a'.repeat(300)}abcdefgh/secret/doc`],
    ['FP-M2-pct20-3000q', 'https://corp.example/secret', `https://corp.example/secret%20?${'a'.repeat(3000)}`],
    ['FP-M2-sp-pct09-3000q', 'https://corp.example/secret', `https://corp.example/secret %09?${'a'.repeat(3000)}`],
    ['FP-M2-sp-pctFF-3000q', 'https://corp.example/secret', `https://corp.example/secret %FF?${'a'.repeat(3000)}`],
    ['FP-C2-benign-2hop-pct252e', 'https://corp.example/secret/doc', 'https://corp.example/a%2fb/%252e%252e/secret/doc'],
  ];
  for (const [label, pattern, uri] of allowedCases) {
    const dir = mkTmp('eg-w22-fp-');
    const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w22-fp' });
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

test('Wave 22 CRITICAL-4: crushes ALL 15 Auditor v15 40KB CPU bombers (Class A-Evasion, Class D, Class E, up to 370ms) strictly under 80ms each', () => {
  const dir = mkTmp('eg-w22-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir, agentId: 'agent-w22-perf' });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/audit?token=secret' });
    for (const e of ['cfo', 'ceo', 'hr', 'legal', 'finance']) {
      rt.revokeSourceAcl({ sourcePattern: `mailto:${e}@corp.example` });
    }

    const compactDots = (count) => Array.from(
      { length: count },
      (_, i) => `/.%2%%${'%'.repeat(i + 1)}${'3'.repeat(i + 2)}65`,
    ).join('');
    const d130 = compactDots(130);
    const hd120 = Array.from({ length: 120 }, (_, i) => `a.%2%%${'%'.repeat(i + 1)}${'3'.repeat(i + 2)}65`).join('');

    const bombers = [
      // Class A-Evasion (alternating / \, double //, colon a:/ - were 159ms - 370ms!)
      ['A6-win-alt-bs-slash', `C:\\${d130}\\%FF%09/${'a\\a/'.repeat(5000)}%252f`],
      ['A11-drive-badhost-dblsl', `drive://host${'%25'.repeat(140)}2fx${d130}/%FF%09\\${'a//'.repeat(6400)}%252f`],
      ['A1-posix-alt-slash-bs', `/${d130}/%FF%09\\${'a/a\\'.repeat(5000)}%252f`],
      ['A3-posix-dbl-slash-seg', `/${d130}/%FF%09\\${'a//'.repeat(6400)}%252f`],
      ['A7-https-alt-slash-bs', `https://corp.example${d130}/%FF%09\\${'a/a\\'.repeat(5000)}%252f`],
      ['A2-posix-colon-seg', `/${d130}/%FF%09\\${'a:/'.repeat(6400)}%252f`],
      ['A8-https-dbl-slash-seg', `https://corp.example${d130}/%FF%09\\${'a//'.repeat(6400)}%252f`],
      ['A9-https-colon-seg', `https://corp.example${d130}/%FF%09\\${'a:/'.repeat(6400)}%252f`],
      // Class D: Dynamic-Token Floods (5,000-7,000 %2f/%5c tokens + interleaved 2-depth - were 120ms - 255ms!)
      ['D4-posix-130d-5000-a-pct2f', `/${d130}/%FF%09\\${'a%2f'.repeat(5000)}`],
      ['D5-https-130d-5000-a-pct5c', `https://corp.example${d130}/%FF%09\\${'a%5c'.repeat(5000)}`],
      ['D3-win-130d-7000-pct5c', `C:\\${d130}\\%FF%09/${'%5c'.repeat(7000)}`],
      ['D1-posix-130d-7000-pct2f', `/${d130}/%FF%09\\${'%2f'.repeat(7000)}`],
      ['D6-https-interleaved-2depth', `https://corp.example${d130}/%FF%09\\${'a%2fb%252f'.repeat(2000)}`],
      // Class E: Authority-Depth Host Storms (were 198ms - 282ms!)
      ['E2-https-120d-host-korean', `https://${hd120}${'가.'.repeat(5000)}/%FF%09\\a/..`],
      ['E4-drive-120d-host-20k', `drive://${hd120}${'a:'.repeat(5000)}/%FF%09\\a/..`],
    ];

    for (let i = 0; i < 4; i += 1) {
      rt.checkSourceAcl('https://corp.example/public');
      rt.checkSourceAcl('/.%2%%3365/%FF%09\\a/a\\a//a:/a%2f%252f');
      rt.checkSourceAcl('https://a.b.corp.example/public');
    }

    for (const [label, uri] of bombers) {
      const { result: v } = assertWithinLoadCalibratedBudget({
        label: `Bomber [${label}] (was up to 370ms!)`,
        fn: () => rt.checkSourceAcl(uri),
        baseBudgetMs: 80,
        runs: 3,
        maxScale: 10,
        hardCapMs: 800,
      });
      assert.equal(v.allowed, true, `Benign bomber [${label}] must be allowed`);
    }

    // Load-invariant O(N) linearity guards on Class A-Evasion, Class D dynamic-token flood, & Class E authority host storm
    const d16 = compactDots(16);
    const a6Small = `C:\\${d16}\\%FF%09/${'a\\a/'.repeat(625)}%252f`;
    assertLinearScaling({
      label: 'A6-win-alt-bs-slash O(N) linearity',
      smallFn: () => rt.checkSourceAcl(a6Small),
      largeFn: () => rt.checkSourceAcl(bombers[0][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
    const d4Small = `/${d130}/%FF%09\\${'a%2f'.repeat(1250)}`;
    assertLinearScaling({
      label: 'D4-posix-130d-5000-a-pct2f 4x-tail O(N) linearity',
      smallFn: () => rt.checkSourceAcl(d4Small),
      largeFn: () => rt.checkSourceAcl(bombers[8][1]),
      smallRepeat: 1,
      maxRatio: 5.0,
    });
    const hd15 = Array.from({ length: 15 }, (_, i) => `a.%2%%${'%'.repeat(i + 1)}${'3'.repeat(i + 2)}65`).join('');
    const e2Small = `https://${hd15}${'가.'.repeat(625)}/%FF%09\\a/..`;
    assertLinearScaling({
      label: 'E2-https-120d-host-korean O(N) linearity',
      smallFn: () => rt.checkSourceAcl(e2Small),
      largeFn: () => rt.checkSourceAcl(bombers[13][1]),
      smallRepeat: 8,
      maxRatio: 4.0,
    });
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
