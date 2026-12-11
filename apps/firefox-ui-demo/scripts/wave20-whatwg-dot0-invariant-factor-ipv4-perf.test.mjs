import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
      let bestDt = Infinity;
      for (let run = 0; run < 2; run += 1) {
        const t0 = performance.now();
        const v = rt.checkSourceAcl(uri);
        const dt = performance.now() - t0;
        assert.equal(v.allowed, true, `Benign bomber [${label}] must be allowed`);
        if (dt < bestDt) bestDt = dt;
        if (bestDt < 50) break;
      }
      assert.ok(bestDt < 85, `Bomber [${label}] took ${bestDt.toFixed(2)}ms (must be < 85ms, was up to 345ms!)`);
    }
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
