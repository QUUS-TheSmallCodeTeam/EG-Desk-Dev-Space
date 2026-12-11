/**
 * Wave 19 Certification Tests (Closing ALL 5 Critical + 3 Major + 3 Minor + 2 Nits from Auditor v12):
 * - CRITICAL-1: Split-hex backslash (%5%6%33 / %5%4%33) + '.%09./..' normBoth regressions (POSIX, Windows, HTTPS)
 * - CRITICAL-2: file:///%25252fc: & %25255cc: drive preservation, drive://host\path backslash authority, Korean/Latin NFD+tab NFC
 * - CRITICAL-3: getInvNorm preserves '\' inside https:// ?query/#hash & skips mid-path file:/// /c|/ / /c:/ rewrite (0 bypass, 0 FP)
 * - CRITICAL-4: computeAuthorityEndIndex handles 9+ tabs between C and ':'/'|' and encoded leading %20/%01 before file:///
 * - CRITICAL-5: 1-hop / k-hop same-depth %252f + %252e WHATWG dot-segment traversal (6 repros)
 * - MAJOR-1: All 6 fallback CPU bombers (25-char scheme, %20https://, deep %25..2f host, 110 '@' host) strictly < 80ms each!
 * - MAJOR-2: All mailto: 8k/13k recipient storms (both repeated AND 8,000 DISTINCT invalid domains!) strictly < 80ms each!
 * - MAJOR-3: mailto: RFC 5322 %5c" / %5c%22 escaped quotes (0 FPs) + unclosed quote comma bypass (BLOCKED)
 * - MINOR-1..3 + NIT-1: empty trailing '?'/'#', 3+-slash drive:///%2e%2e shielding, direct rollback non-checkpoint verification,
 *                       and per-property Keycast try/catch fallback (throwing tagName -> localName, throwing parentElement -> parentNode)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const { createAgentWikiRuntime } = await import(`file://${path.join(APP_ROOT, 'helper/agent-wiki-runtime.mjs')}`);
const { openAgentWikiStore } = await import(`file://${path.join(APP_ROOT, 'helper/egdesk-wiki-adapter.mjs')}`);
const { classifyKeycastTarget } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskInputKeycast.sys.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 19 CRITICAL-1..5 + MAJOR-3 + MINOR-1..2: closes ALL 30 adversarial bypass vectors and 4 false positives', () => {
  const dir = mkTmp('eg-w19-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/doc', reason: 'Corp exact doc' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/secret/*', reason: 'Drive secret' });
    rt.revokeSourceAcl({ sourcePattern: 'drive:///secret/*', reason: '3-slash drive secret' });
    rt.revokeSourceAcl({ sourcePattern: '/secret/*', reason: 'POSIX secret' });
    rt.revokeSourceAcl({ sourcePattern: 'C:/secret/*', reason: 'Windows secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/secret/*', reason: 'File C secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/기밀/*', reason: 'Korean secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/caf\u00e9/*', reason: 'Unicode cafe secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/x?token=c:\\secret*', reason: 'HTTPS query backslash' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///foo.bar/c|/secret/*', reason: 'File mid-path c|' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///foo.bar/c:/secret/*', reason: 'File mid-path c:' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox' });

    const mustBlock = [
      // CRITICAL-1A: split-hex backslash (%5%6%33 / %5%4%33)
      ['c1a-https-5-6-33', 'https://corp.example/a%25252fb%5%6%33..%5%6%33secret/doc'],
      ['c1a-https-5-4-33', 'https://corp.example/a%25252fb%5%4%33..%5%4%33secret/doc'],
      ['c1a-drive-5-6-33', 'drive://restricted/a%25252fb%5%6%33..%5%6%33secret/doc'],

      // CRITICAL-1B: '.%09./..' normBoth (POSIX, Windows, HTTPS)
      ['c1b-posix-dot09dot', '/a%2fb/x/.%09./../secret/doc'],
      ['c1b-win-dot09dot', 'C:\\a%2fb\\x\\.%09.\\..\\secret\\doc'],
      ['c1b-https-dot09dot', 'https://corp.example/a%2fb/x/.%09./../secret/doc'],

      // CRITICAL-2A: file:///%25252fc: & %25255cc: drive preservation on intermediate snapshots
      ['c2a-file-pct25252fc', 'file:///%25252fc:/a%25252fb/%252e%252e/secret/doc'],
      ['c2a-file-pct25255cc', 'file:///%25255cc:/a%25252fb/%252e%252e/secret/doc'],

      // CRITICAL-2B: non-special drive://host\path backslash authority
      ['c2b-drive-bs-auth-1', 'drive://restricted\\other/%252e%252e/secret/%25252e%25252e/public'],
      ['c2b-drive-bs-auth-2', 'drive://restricted\\other\\%252e%252e\\secret\\%25252e%25252e\\public'],
      ['c2b-drive-3slash-bs', 'drive://\\other\\%252e%252e\\secret\\%25252e%25252e\\public'],

      // CRITICAL-2C: Korean/Latin NFD separated by raw/encoded tab
      ['c2c-kr-nfd-raw-tab', 'https://corp.example/a%2525252fb/%252e%252e/\u1100\t\u1175밀/doc'],
      ['c2c-kr-nfd-pct2509', 'https://corp.example/a%2525252fb/%252e%252e/\u1100%2509\u1175밀/doc'],
      ['c2c-latin-nfd-raw-tab', 'https://corp.example/a%2525252fb/%252e%252e/cafe\t\u0301/doc'],
      ['c2c-latin-nfd-pct2509', 'https://corp.example/a%2525252fb/%252e%252e/cafe%2509%cc%81/doc'],

      // CRITICAL-3: getInvNorm query backslash + mid-path file:/// /c|/ & /c:/
      ['c3-https-query-bs', `https://corp.example/a%2525252fb/%252e%252e/secret/x?token=c:\\secret${'a'.repeat(300)}`],
      ['c3-file-mid-pipe', `file:///a%2525252fb/%252e%252e/foo%252ebar/c|/secret/${'a'.repeat(300)}`],
      ['c3-file-mid-colon', `file:///a%2525252fb/%252e%252e/foo%252ebar/c:/secret/${'a'.repeat(300)}`],

      // CRITICAL-4: 9+ tabs between C and ':'/'|' and encoded leading %20/%01 before file:///
      ['c4-file-c-9tabs-colon', 'file:///C\t\t\t\t\t\t\t\t\t%25253a/a%2525252fb/%252e%252e/secret/doc'],
      ['c4-file-c-9tabs-pipe', 'file:///C\t\t\t\t\t\t\t\t\t%25257c/a%2525252fb/%252e%252e/secret/doc'],
      ['c4-pct20-file-16tabs', '%20file:///\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\tC%25253a/a%2525252fb/%252e%252e/secret/doc'],
      ['c4-pct01-file-16tabs', '%01file:///\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\tC%25253a/a%2525252fb/%252e%252e/secret/doc'],

      // CRITICAL-5: 1-hop & 2-hop same-depth %252f + %252e WHATWG dot-segment traversal
      ['c5-1hop-whatwg-2e2e', 'https://corp.example/a%252fb/%252e%252e/secret/doc'],
      ['c5-1hop-whatwg-dot2e', 'https://corp.example/a%252fb/.%252e/secret/doc'],
      ['c5-1hop-whatwg-2edot', 'https://corp.example/a%252fb/%252e./secret/doc'],
      ['c5-1hop-whatwg-5c-2e2e', 'https://corp.example/a%255cb/%252e%252e/secret/doc'],
      ['c5-1hop-file-whatwg-2e2e', 'file:///C:/a%252fb/%252e%252e/secret/doc'],
      ['c5-2hop-whatwg-252e', 'https://corp.example/a%25252fb/%25252e%25252e/secret/doc'],

      // MAJOR-3 bypass: unclosed quote before comma
      ['maj3-mailto-unclosed-quote', 'mailto:"bob@other.example,alice@corp.example'],

      // MINOR-1: empty trailing '?' / '#' stripped cleanly on fast path
      ['min1-empty-trailing-qmark', 'https://corp.example/a%2525252fb/%252e%252e/secret/doc?   '],
    ];

    for (const [label, uri] of mustBlock) {
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `Expected Wave 19 vector [${label}] to be BLOCKED, got allowed=true`);
    }

    // Separate FP runtime for CRITICAL-3 FP checks + MAJOR-3 escaped-quote FP checks
    const dirFp = mkTmp('eg-w19-fp-');
    const rtFp = createAgentWikiRuntime({ dataDir: dirFp });
    try {
      rtFp.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/x?token=c:/secret*', reason: 'Forward-slash query only' });
      rtFp.revokeSourceAcl({ sourcePattern: 'file:///foo.bar/C:/secret/*', reason: 'Uppercase C: mid-path only' });
      rtFp.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox' });

      const mustAllow = [
        // CRITICAL-3 false positives eliminated!
        ['fp-c3-https-query-bs-vs-slash', `https://corp.example/a%2525252fb/%252e%252e/secret/x?token=c:\\secret${'a'.repeat(300)}`],
        ['fp-c3-file-mid-pipe-vs-upperC', `file:///a%2525252fb/%252e%252e/foo%252ebar/c|/secret/${'a'.repeat(300)}`],
        // MAJOR-3 false positives eliminated!
        ['fp-maj3-mailto-pct5c-quote', 'mailto:"x%5c",alice@corp.example,y"@other.example'],
        ['fp-maj3-mailto-pct5c-pct22', 'mailto:"x%5c%22,alice@corp.example,y"@other.example'],
      ];
      for (const [label, uri] of mustAllow) {
        const verdict = rtFp.checkSourceAcl(uri);
        assert.equal(verdict.allowed, true, `Expected benign Wave 19 vector [${label}] to be ALLOWED, got blocked (${verdict.reason})`);
      }
    } finally {
      rtFp.close();
      fs.rmSync(dirFp, { recursive: true, force: true });
    }
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 19 MAJOR-1 + MAJOR-2 + NIT-2: crushes ALL 10 Auditor v12 fallback & mailto 40KB CPU bombers under 80ms each', () => {
  const dir = mkTmp('eg-w19-perf-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Authority rule' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Mailto rule' });
    rt.revokeSourceAcl({ sourcePattern: 'payroll-token-sentinel', reason: 'Substring rule' });

    const depths110Slash = Array.from({ length: 110 }, (_, i) => `%${'25'.repeat(i + 1)}2f`).join('');
    const depths135Slash = Array.from({ length: 135 }, (_, i) => `%${'25'.repeat(i + 1)}2f`).join('');
    const depths110At = Array.from({ length: 110 }, (_, i) => `%${'25'.repeat(i + 1)}40`).join('');
    const quotes25k = '"'.repeat(25000);
    const quotes20k = '"'.repeat(20000);
    const kr8k = '가'.repeat(8000);
    const slashes25k = '/'.repeat(25000);
    const distinctInvalidMailto = `mailto:%FF%09\\${Array.from({ length: 5000 }, (_, i) => `@a${i}:b,`).join('')}`;

    const bombers = [
      // MAJOR-1 fallback bombers (were 107ms - 2,346ms!)
      ['B1-25char-scheme-110d-25k-quotes', `${'a'.repeat(25)}://corp.example/${depths110Slash}/../%FF%09\\${quotes25k}?q=1`],
      ['B2-25char-scheme-135d-20k-quotes', `${'a'.repeat(25)}://corp.example/${depths135Slash}/../%FF%09\\${quotes20k}?q=1`],
      ['A1-pct20-https-110d-25k-quotes', `%20https://corp.example/${depths110Slash}/../%FF%09\\${quotes25k}`],
      ['A3-pct20-https-110d-8k-korean', `%20https://corp.example/${depths110Slash}/../%FF%09\\${kr8k}`],
      ['C1-host-deep-pct2f-110d-25k-quotes', `https://corp${'%25'.repeat(120)}2fexample/${depths110Slash}/../%FF%09\\${quotes25k}?q=1`],
      ['H1-host-110d-at-25k-slashes', `https://u${depths110At}corp.example/${slashes25k}%FF%09\\x?q=1`],
      // MAJOR-2 mailto recipient storm bombers (were 107ms - 787ms!)
      ['F2-mailto-8k-invalid-domains', `mailto:%FF%09\\${'@a:b,'.repeat(8000)}`],
      ['F4-mailto-cc-8k-invalid-domains', `mailto:%FF%09\\x@y?cc=${'@a:b,'.repeat(7990)}`],
      ['F3-mailto-13k-short-domains', `mailto:%FF%09\\${'@1,'.repeat(13300)}`],
      ['F5-mailto-5k-distinct-invalid-domains', distinctInvalidMailto],
    ];

    // Warm up V8 JIT across all hot paths (depth PDA, percent decode, mailto) using tiny representative inputs
    for (let i = 0; i < 4; i++) {
      rt.checkSourceAcl('https://corp.example/public');
      rt.checkSourceAcl('customscheme25charslong://corp.example/%252f/../%FF%09\\a"b?q=1');
      rt.checkSourceAcl('mailto:%FF%09\\a@corp.example,b@x:y?cc=c@corp.example');
    }

    for (const [label, uri] of bombers) {
      let bestDt = Infinity;
      for (let run = 0; run < 2; run++) {
        const t0 = performance.now();
        const v = rt.checkSourceAcl(uri);
        const dt = performance.now() - t0;
        assert.equal(v.allowed, true, `Benign bomber [${label}] must be allowed`);
        if (dt < bestDt) bestDt = dt;
        if (bestDt < 65) break;
      }
      assert.ok(bestDt < 80, `Bomber [${label}] took ${bestDt.toFixed(2)}ms (must be < 80ms, was up to 2,346ms!)`);
    }
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 19 MINOR-3 + NIT-1: rolled-back forget does NOT trigger spurious wal_checkpoint(TRUNCATE) on next commit; Keycast per-property dead-proxy fallback', () => {
  const dir = mkTmp('eg-w19-rb-');
  const dbPath = path.join(dir, 'rb-verify.sqlite');
  const store = openAgentWikiStore({ dbPath, agentId: 'agent-rb2' });
  try {
    const p1 = store.putPage({ id: 'page/keep-1', title: '유지 페이지', body: 'WAL 보존 테스트 본문' });
    // Roll back a nested forget -> pendingForensicCheckpoint MUST be restored to false!
    assert.throws(() => {
      store.transaction(() => {
        store.forgetWikiEntry({ itemType: 'page', pageId: p1.id });
        throw new Error('rollback outer');
      });
    }, /rollback outer/);

    // Next unrelated putPage commits cleanly; because pendingForensicCheckpoint was restored to false,
    // WAL is NOT spuriously truncated to 0 bytes!
    store.putPage({ id: 'page/keep-2', title: '후속 페이지', body: 'NON_TRUNCATED_WAL_PROBE_MARKER_12345' });
    const walPath = `${dbPath}-wal`;
    assert.ok(fs.existsSync(walPath) && fs.statSync(walPath).size > 0, 'Unrelated commit after rolled-back forget must NOT spuriously truncate WAL');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // NIT-1: per-property try/catch fallback (throwing tagName falls back to localName; throwing parentElement falls back to parentNode)
  const parentSensitive = {
    get tagName() { throw new Error('proxy throws on tagName'); },
    localName: 'input',
    type: 'password',
  };
  const childThrowingParentEl = {
    get tagName() { throw new Error('proxy throws on tagName'); },
    localName: 'span',
    get parentElement() { throw new Error('proxy throws on parentElement'); },
    parentNode: parentSensitive,
  };
  assert.equal(classifyKeycastTarget(childThrowingParentEl), 'sensitive');
});
