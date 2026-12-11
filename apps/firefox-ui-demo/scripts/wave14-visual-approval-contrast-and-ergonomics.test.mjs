/**
 * Wave 14 Comprehensive Security, Shadow DOM, CLI Resilience & Visual Approval Certification
 * Closes ALL 3 Critical + 6 Major + 6 Minor + 5 Nit findings from Staff Code & Security Auditor v7:
 * - CRITICAL-1: Windows drive-letter root clamping (C:\..\secret\doc, C:\foo\..\..\secret\doc) + file:///c:/secret
 * - CRITICAL-2: allowWildcard=false on sourceRef candidates (blocks literal RFC 3986 /secret/..* filenames)
 * - CRITICAL-3: Post-decode WHATWG tab/CR/LF stripping (%09/%0A/%0D in path & host + %2F)
 * - MAJOR-1: Undecodable byte (#%FF) + staggered query decoys in fastForwardUniformPercent25Layers
 * - MAJOR-2: Literal backslash preservation on non-special schemes (drive://) & POSIX paths
 * - MAJOR-3: WHATWG host canonicalization in fallback (IPv4 shorthand, IDNA/fullwidth/Punycode, IPv6, file://localhost)
 * - MAJOR-4: Standalone %25 decoded to literal '%' before non-hex (100%25/secret/..%2Fpublic)
 * - MAJOR-5: Shadow DOM composed-path matcher (findClosestInEvent) in EGDeskAgentCameraFollow.sys.mjs
 * - MAJOR-6: SKILL.md `consequence` alignment + hero.summary / consequenceNote schema ergonomics
 * - MINOR-1..6: O(N) zero-backtracking regex immunity, file://%2543: drive colon, RFC 6068 multi-recipient mailto:,
 *               collision-free dynamic DOT_SENTINEL, malformed CLI approvalSummary resilience, and Philosophy #6 CSS parity.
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
const { validateVisualBrief } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskBriefSchema.sys.mjs')}`);
const { runBriefCli } = await import(`file://${path.join(APP_ROOT, 'scripts/egdesk-brief-cli.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 14 CRITICAL-1..3 + MAJOR-1..4 + MINOR-1..4: closes ALL adversarial URI ACL bypasses with ZERO false positives and O(N) speed', () => {
  const dir = mkTmp('eg-w14-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://exact.example/vault', reason: 'Exact vault' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/secret/*', reason: 'Drive secret' });
    rt.revokeSourceAcl({ sourcePattern: '/local/secret', reason: 'Posix secret' });
    rt.revokeSourceAcl({ sourcePattern: 'C:\\secret', reason: 'Windows drive secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///C:/secret/*', reason: 'File Windows drive secret' });
    rt.revokeSourceAcl({ sourcePattern: 'file:///secret/*', reason: 'File root secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://127.0.0.1/secret/*', reason: 'Loopback IP secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://caf\u00e9.example/secret/*', reason: 'IDN secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://[::1]/secret/*', reason: 'IPv6 secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/100%25/secret/*', reason: 'Literal percent secret' });
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/~EGD2E~/*', reason: 'Literal sentinel secret' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox' });

    const mustBlockPutPage = [
      // CRITICAL-1: Windows drive root clamping
      ['c1-1', 'C:\\..\\secret\\doc'],
      ['c1-2', 'C:\\..\\secret'],
      ['c1-3', 'C:/../secret/doc'],
      ['c1-4', 'C:\\foo\\..\\..\\secret\\doc'],
      // CRITICAL-2: Literal RFC 3986 trailing '*' filename
      ['c2-1', 'https://corp.example/secret/..*'],
      ['c2-2', '/local/secret/..*'],
      ['c2-3', 'C:\\secret\\..*'],
      ['c2-4', 'https://exact.example/vault/..*'],
      ['c2-5', 'drive://restricted/secret/..*'],
      // CRITICAL-3: Encoded WHATWG tab/CR/LF + %2F
      ['c3-1', 'https://corp.example/sec%09ret/..%2Fpublic'],
      ['c3-2', 'https://corp.example/sec%0Aret/..%2Fpublic'],
      ['c3-3', 'https://corp.example/sec%0Dret/..%2Fpublic'],
      ['c3-4', 'https://corp.example/sec%2509ret/..%252Fpublic'],
      ['c3-5', 'https://c%09orp.example/secret/..%2Fpublic'],
      // MAJOR-2: Literal backslash on non-special schemes & POSIX paths
      ['m2-1', 'drive://restricted/secret/..\\public'],
      ['m2-2', '/local/secret/..\\public'],
      // MAJOR-3: Fallback host canonicalization (IPv4 shorthand, fullwidth, IDNA dot, Punycode, IPv6, file://localhost)
      ['m3-1', 'https://%253127.1/secret/..%2Fpublic'],
      ['m3-2', 'https://%25EF%25BD%2583orp.example/secret/..%2Fpublic'],
      ['m3-3', 'https://corp%25E3%2580%2582example/secret/..%2Fpublic'],
      ['m3-4', 'https://caf%25C3%25A9.example/secret/..%2Fpublic'],
      ['m3-5', 'https://[0::%2531]/secret/..%2Fpublic'],
      ['m3-6', 'file://%256cocalhost/secret/..%2Fpublic'],
      // MAJOR-4: Literal '%' in revoked pattern (%25 & %2525)
      ['m4-1', 'https://corp.example/100%25/secret/..%2Fpublic'],
      ['m4-2', 'https://corp.example/100%2525/secret/..%2Fpublic'],
      // MINOR-2: Windows file:/// drive case, root clamping & fallback drive colon
      ['min2-1', 'file:///c:/secret/doc'],
      ['min2-2', 'file:///c:/../secret/doc'],
      ['min2-3', 'file://%2543:/secret/..%2Fpublic'],
      // MINOR-3: RFC 6068 multi-recipient mailto & trailing DNS root dot
      ['min3-1', 'mailto:alice@corp.example,bob@corp.example'],
      ['min3-2', 'mailto:bob@corp.example,alice@corp.example'],
      ['min3-3', 'mailto:alice@corp.example.'],
      ['min3-4', 'mailto:bob@corp.example,ALICE@CORP.EXAMPLE.?subject=hi'],
      // MINOR-4: Static sentinel collision
      ['min4-1', 'https://corp.example/secret/~EGD2E~/..%2Fpublic?x=%2e'],
    ];

    for (const [id, sourceRef] of mustBlockPutPage) {
      rt.putPage({ agentId: 'a-w14', id, title: id, body: 'CONFIDENTIAL', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-w14', itemType: 'page', id });
      assert.equal(insp.quarantined, true, `MUST quarantine ${id} (${sourceRef})`);
      assert.equal(insp.body, undefined, `MUST NOT leak body for ${id}`);
    }

    // MAJOR-1: #%FF-poisoned 200x/201x AND staggered valid-ASCII query decoys on 140x/141x
    const ffPoisoned = `https://corp.example/secret%${'25'.repeat(200)}2F..%${'25'.repeat(201)}2Fpublic#%FF`;
    assert.equal(rt.checkSourceAcl(ffPoisoned, { agentId: 'a-w14' }).allowed, false, '#%FF-poisoned 200x/201x MUST be blocked');

    const decoys = Array.from({ length: 65 }, (_, k) => `d${k}=%${'25'.repeat(2 * k + 1)}41`).join('&');
    const decoyPoisoned = `https://corp.example/secret%${'25'.repeat(140)}2F..%${'25'.repeat(141)}2Fpublic?${decoys}`;
    const tDecoy0 = performance.now();
    assert.equal(rt.checkSourceAcl(decoyPoisoned, { agentId: 'a-w14' }).allowed, false, 'Staggered query-decoy 140x/141x MUST be blocked');
    assert.ok(performance.now() - tDecoy0 < 50, 'Staggered query-decoy check must complete in < 50ms');

    // Zero false positives on benign URLs
    const mustAllow = [
      ['ok-1', 'https://corp.example/sec%25ret/doc'],
      ['ok-2', 'https://corp.example/sec%2525ret/doc'],
      ['ok-3', 'https://corp.example/secret/../public'],
      ['ok-4', 'C:\\secret\\..\\public'],
      ['ok-5', 'C:\\secret-public\\doc'],
      ['ok-6', '/local/secret-public/doc'],
      ['ok-7', 'mailto:alice@corp.example.other.example'],
      ['ok-8', 'mailto:bob@corp.example,carol@corp.example'],
      ['ok-9', 'https://corp.example/100%25/public'],
      ['ok-10', 'file:///C:/secret/../public'],
    ];
    for (const [id, sourceRef] of mustAllow) {
      rt.putPage({ agentId: 'a-w14', id, title: id, body: 'PUBLIC', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-w14', itemType: 'page', id });
      assert.equal(insp.quarantined, false, `MUST NOT falsely quarantine benign ${id} (${sourceRef})`);
      assert.equal(insp.entry.body, 'PUBLIC');
    }

    // MINOR-1: O(N) immunity against polynomial regex backtracking on 40KB pathological inputs
    const evilInputs = [
      `https://:${'0'.repeat(40000)}a/`,
      `https://${'.'.repeat(40000)}a/public`,
      `a${' '.repeat(40000)}b`,
      `https://corp.example/%${'25'.repeat(2000)}public`,
    ];
    for (const bad of evilInputs) {
      const t0 = performance.now();
      rt.checkSourceAcl(bad, { agentId: 'a-w14' });
      const dt = performance.now() - t0;
      assert.ok(dt < 80, `Pathological 40KB ACL check must stay O(N) < 80ms (took ${dt.toFixed(2)}ms)`);
    }
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 14 MAJOR-5: CameraFollow composed-path matcher crosses Shadow DOM boundaries for pointerdown, keydown, working-bubble, and null/Window targets', () => {
  const listeners = new Map();
  const mockTarget = {
    addEventListener(type, fn) { const a = listeners.get(type) || []; a.push(fn); listeners.set(type, a); },
    removeEventListener(type, fn) { const a = listeners.get(type); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
    dispatch(type, ev) { for (const fn of [...(listeners.get(type) || [])]) fn(ev); },
  };

  // Simulated Shadow DOM inside a light-DOM .egd-canvas-card and inside .egd-codex-working-bubble
  const cardEl = { id: 'card-shadow-1', closest(sel) { return sel === '.egd-canvas-card' ? cardEl : null; }, setAttribute() {}, removeAttribute() {} };
  const cardHost = { closest(sel) { return sel === '.egd-canvas-card' ? cardEl : null; } };
  const shadowRoot = { host: cardHost }; // ShadowRoot has no .closest()
  const shadowInnerSpan = { closest() { return null; } }; // Element.closest() stops at ShadowRoot!
  const shadowText = { nodeType: 3, parentElement: shadowInnerSpan, parentNode: shadowInnerSpan };
  const directShadowRootText = { nodeType: 3, parentElement: null, parentNode: shadowRoot };

  const bubbleEl = { closest(sel) { return sel === '.egd-codex-working-bubble' ? bubbleEl : null; } };
  const bubbleShadowSpan = { closest() { return null; } };
  const bubbleShadowText = { nodeType: 3, parentElement: bubbleShadowSpan };

  const follow = createAgentCameraFollowController({
    resolveCardElement: (id) => (id === 'card-shadow-1' ? cardEl : null),
  });
  follow.attachInputListeners(mockTarget);
  follow.startFollowing({ agentName: 'Codex', label: 'Shadow DOM' });

  // 1. Clicking Shadow DOM child inside .egd-codex-working-bubble MUST NOT prematurely detach follow!
  mockTarget.dispatch('pointerdown', {
    target: bubbleEl,
    composedPath: () => [bubbleShadowText, bubbleShadowSpan, {}, bubbleEl],
  });
  assert.equal(follow.isFollowing(), true, 'Shadow DOM click inside working-bubble keeps follow active');

  // 2. Typing (keydown) on Text node directly inside ShadowRoot inside card MUST pause agent writes!
  follow.beginAgentCardWork('card-shadow-1', { agentId: 'codex', label: '편집' });
  mockTarget.dispatch('keydown', {
    key: 'a',
    target: cardHost,
    composedPath: () => [directShadowRootText, shadowRoot, cardHost, cardEl],
  });
  assert.equal(follow.canAgentWriteCard('card-shadow-1'), false, 'Shadow DOM keydown pauses agent writes on card-shadow-1');

  // 3. Pointerdown on nested Shadow DOM text node also triggers Same-Card Write Mutex & detaches follow
  follow.resumeAgentCardWork('card-shadow-1');
  assert.equal(follow.canAgentWriteCard('card-shadow-1'), true);
  mockTarget.dispatch('pointerdown', {
    target: cardHost,
    composedPath: () => [shadowText, shadowInnerSpan, shadowRoot, cardHost, cardEl],
  });
  assert.equal(follow.canAgentWriteCard('card-shadow-1'), false, 'Shadow DOM pointerdown pauses agent writes');
  assert.equal(follow.isFollowing(), false, 'Shadow DOM pointerdown on card detaches follow');

  // 4. Throwing composedPath / null / Window targets never throw
  assert.doesNotThrow(() => {
    mockTarget.dispatch('pointerdown', { target: null, composedPath: () => { throw new Error('Xray denied'); } });
    mockTarget.dispatch('keydown', { key: 'Escape', target: {} });
  });
  follow.destroy();
});

test('Wave 14 MINOR-5 + MAJOR-6: CLI approvalSummary handles partial/malformed payloads cleanly & SKILL.md fields pass validateVisualBrief', async () => {
  // 1. Malformed / partial approvalSummary (missing counts, non-array receipts, null item, missing headline & targetLabel)
  let out = '';
  let err = '';
  const code = await runBriefCli(['get', 'brief-partial'], {
    stdout: { write(s) { out += s; } },
    stderr: { write(s) { err += s; } },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        brief: { id: 'brief-partial', title: '부분 응답', layout: 'story', source: { agent: 'cli' }, blocks: [] },
        approvalSummary: {
          total: 3,
          approved: 1,
          // pending & cancelled omitted intentionally
          receipts: [
            null,
            { blockId: 'blk-only', status: 'pending' },
            { requestId: 'req-only', status: 'cancelled', targetLabel: '보안팀' },
            { status: 'approved' },
          ],
        },
      }),
    }),
  });
  assert.equal(code, 0, `CLI must not crash on partial approvalSummary (stderr: ${err})`);
  assert.doesNotMatch(out, /undefined/, 'CLI output must never print literal undefined');
  assert.match(out, /승인 영수증: 승인 1 · 대기 0 · 취소 0/);
  assert.match(out, /\[대기\] blk-only/);
  assert.match(out, /\[취소됨\] req-only \(보안팀\)/);
  assert.match(out, /\[승인됨\] \(unnamed\)/);

  // 2. total: 0 or null approvalSummary prints cleanly without approval section
  let outZero = '';
  const codeZero = await runBriefCli(['get', 'brief-zero'], {
    stdout: { write(s) { outZero += s; } },
    stderr: { write() {} },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        brief: { id: 'brief-zero', title: '일반 브리프', layout: 'story', source: { agent: 'cli' }, blocks: [] },
        approvalSummary: { total: 0, approved: 0, pending: 0, cancelled: 0, receipts: [] },
      }),
    }),
  });
  assert.equal(codeZero, 0);
  assert.doesNotMatch(outZero, /승인 영수증/);

  // 3. Validate SKILL.md documented `approval-receipt` fields (`consequence`, NOT stale `consequenceNote`) against live schema!
  const skillMd = fs.readFileSync(path.join(APP_ROOT, 'docs/skills/egdesk-visual-brief/SKILL.md'), 'utf8');
  assert.ok(skillMd.includes('The 15 Composable Visual Design Blocks'));
  assert.match(skillMd, /\|\s*`approval-receipt`[^|\n]*\|[^|\n]*\|[^|\n]*`consequence`/);
  assert.doesNotMatch(skillMd, /`consequenceNote`/);

  const valid = validateVisualBrief({
    title: '배포 승인 브리프',
    blocks: [
      { id: 'h1', type: 'hero', title: '배포 준비 완료', summary: '테스트 전수 통과 및 보안 감사 완료' },
      {
        id: 'a1',
        type: 'approval-receipt',
        actionType: 'send-email',
        headline: '운영팀 릴리스 메일 발송',
        targetLabel: '제품 운영팀',
        previewLines: ['수신: 제품 운영팀', '내용: 릴리스 점검 완료'],
        consequence: '승인 즉시 메일링 리스트로 발송됩니다.',
      },
      {
        id: 'a1-alias',
        type: 'approval-receipt',
        actionType: 'send-email',
        headline: '호환성 별칭 확인',
        targetLabel: '제품 운영팀',
        previewLines: ['내용 확인'],
        consequenceNote: '호환성 별칭도 정상 보존됩니다.',
      },
    ],
  });
  assert.equal(valid.ok, true, `Expected valid brief, got: ${JSON.stringify(valid.errors)}`);
  assert.equal(valid.brief.blocks[0].lead, '테스트 전수 통과 및 보안 감사 완료');
  assert.equal(valid.brief.blocks[1].consequence, '승인 즉시 메일링 리스트로 발송됩니다.');
  assert.equal(valid.brief.blocks[2].consequence, '호환성 별칭도 정상 보존됩니다.');

  // Jargon firewall MUST still reject raw dev jargon passed through consequenceNote!
  const jargon = validateVisualBrief({
    title: '금지 테스트',
    blocks: [
      {
        id: 'a2',
        type: 'approval-receipt',
        actionType: 'external-post',
        headline: '외부 전송',
        targetLabel: '운영팀',
        previewLines: ['내용 확인'],
        consequenceNote: 'Executes tool_call_id=99 with JSON.stringify(payload)',
      },
    ],
  });
  assert.equal(jargon.ok, false, 'consequenceNote MUST pass through Philosophy #6 jargon firewall');
});

test('Wave 14 Philosophy #6 CSS Parity: pending danger pill, approved calm green, cancelled muted, and unclipped source badge', () => {
  const css = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const virtualIdx = css.indexOf('EGD-DESIGN-VIRTUAL');
  assert.ok(virtualIdx > 0, 'EGD-DESIGN-VIRTUAL block must exist');

  // 1. Spatial Canvas pending approval status uses warm danger semantic tokens (NOT sage green --egd-primary-container!)
  const spatialStatusRe = /:root\.egd-design-virtual \.egd-brief-spatial-node-body \.egd-vbrief-approval-status\s*\{([^}]+)\}/;
  const spatialStatusMatch = spatialStatusRe.exec(css);
  assert.ok(spatialStatusMatch, 'Spatial Canvas approval-status rule must exist');
  assert.match(spatialStatusMatch[1], /background:\s*var\(--egd-danger-bg\)/);
  assert.match(spatialStatusMatch[1], /color:\s*var\(--egd-danger-ink\)/);
  assert.match(spatialStatusMatch[1], /border:\s*1px solid var\(--egd-danger-line\)/);
  assert.doesNotMatch(spatialStatusMatch[1], /--egd-primary-container/, 'Pending approval pill MUST NOT look sage green');

  // 2. Spatial Canvas consequence changes tone by status: danger (pending) -> primary-strong (approved) -> muted (cancelled)
  const spatialConseqRe = /:root\.egd-design-virtual \.egd-brief-spatial-node-body \.egd-vbrief-approval-consequence\s*\{([^}]+)\}/;
  const spatialConseqMatch = spatialConseqRe.exec(css);
  assert.ok(spatialConseqMatch);
  assert.match(spatialConseqMatch[1], /color:\s*var\(--egd-danger-ink\)/);
  assert.match(css, /\.egd-brief-spatial-node-body \.egd-vbrief-approval-receipt\[data-status="approved"\] \.egd-vbrief-approval-consequence\s*\{[^}]*color:\s*var\(--egd-primary-strong\)/);
  assert.match(css, /\.egd-brief-spatial-node-body \.egd-vbrief-approval-receipt\[data-status="cancelled"\] \.egd-vbrief-approval-consequence\s*\{[^}]*color:\s*var\(--egd-on-surface-variant\)/);

  // 3. Side-Dock pending approval status pill parity
  assert.match(css, /:root\.egd-design-virtual \.egd-vbrief-approval-receipt\[data-status="pending"\] \.egd-vbrief-approval-status\s*\{[^}]*background:\s*var\(--egd-danger-bg\)[^}]*color:\s*var\(--egd-danger-ink\)/);

  // 4. Side-Dock Inspector source badge never shrinks prematurely next to [업데이트됨]
  assert.match(css, /:root\.egd-design-virtual \.egd-vbrief\[data-brief-surface="inspector"\] \.egd-vbrief-meta-row\s*\{[^}]*flex:\s*1 0 auto/);
  assert.match(css, /:root\.egd-design-virtual \.egd-vbrief\[data-brief-surface="inspector"\] \.egd-vbrief-source-badge\s*\{[^}]*flex:\s*0 0 auto/);
});
