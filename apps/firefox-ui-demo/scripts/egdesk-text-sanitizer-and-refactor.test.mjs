import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import { sanitizeCanvasContext } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import { buildSpatialBriefChatPrompt } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import { createBriefMcpServer } from '../helper/egdesk-brief-mcp-core.mjs';
import {
  ONTOLOGY_GRAPH_LAYOUT_METRICS,
  resolveOntologyGraphLabelY,
} from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

test('EGDeskTextSanitizer redacts secrets, PII, URLs, file paths, and clips cleanly', () => {
  const fakeSk = 'sk-' + 'abc1234567890XYZ987654';
  const fakeGh = 'ghp_' + '1234567890abcdefghij1234567890';
  const fakeBearer = 'Bearer ' + 'eyJhbGciOiJIUzI1NiJ9.tokenpayload123';
  const fakeEmail = 'ops.lead@' + 'corp.example';
  const fakeHome = '/Users/' + 'alice/private/release-plan.md';

  const sanitized = TextSanitizer.sanitizeChatDropText(
    `note ${fakeSk} ${fakeGh} ${fakeBearer} token=supersecret_99 ${fakeEmail} 900101-1234567 010-1234-5678 4111-1111-1111-1111 \u2014 ok`,
    300,
  );
  assert.equal(sanitized.includes(fakeSk), false);
  assert.equal(sanitized.includes(fakeGh), false);
  assert.equal(sanitized.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(sanitized.includes('supersecret_99'), false);
  assert.equal(sanitized.includes(fakeEmail), false);
  assert.equal(sanitized.includes('900101-1234567'), false);
  assert.equal(sanitized.includes('010-1234-5678'), false);
  assert.equal(sanitized.includes('4111-1111-1111-1111'), false);
  assert.equal(sanitized.includes('\u2014'), false);
  assert.ok(sanitized.includes('Bearer [REDACTED]'));
  assert.ok(sanitized.includes('token=[REDACTED]'));

  // Brief context redaction preserves lowercase [redacted] placeholder and replaces Bearer entirely
  const ctx = sanitizeCanvasContext({
    board: { id: 'b1', title: `Board ${fakeBearer} ${fakeEmail}` },
    cards: [{ id: 'c1', kind: 'browser', title: `Key ${fakeSk}`, url: 'https://docs.example/guide?tok=1' }],
    capturedAt: 1700000000000,
  });
  assert.equal(ctx.board.title.includes('Bearer'), false);
  assert.equal(ctx.board.title.includes(fakeEmail), false);
  assert.ok(ctx.board.title.includes('[redacted]'));
  assert.equal(ctx.cards[0].title.includes(fakeSk), false);

  // URL sanitization strips credentials, query, hash, and rejects dangerous schemes
  assert.equal(
    TextSanitizer.sanitizeChatDropUrl('https://alice:pw@docs.example/path/page?token=123#sec'),
    'https://docs.example/path/page',
  );
  assert.equal(TextSanitizer.sanitizeChatDropUrl('javascript:alert(1)'), '');
  assert.equal(TextSanitizer.sanitizeChatDropUrl('data:text/html,hi'), '');
  assert.equal(TextSanitizer.sanitizeChatDropUrl('about:blank'), '');
  // P1 #2: file:// URLs scrub full host directory paths to basename only (or local-file)
  assert.equal(
    TextSanitizer.sanitizeChatDropUrl('file:///Users/alice/private/docs/report.pdf?view=1#p2'),
    'file://report.pdf',
  );
  assert.equal(
    TextSanitizer.sanitizeChatDropUrl('file:///Users/alice/Desktop/my%20notes.html'),
    'file://my notes.html',
  );
  assert.equal(
    TextSanitizer.sanitizeChatDropUrl('file:///C:/Users/alice/secret/plan.md'),
    'file://plan.md',
  );
  assert.equal(TextSanitizer.sanitizeChatDropUrl('file:///'), 'file://local-file');
  assert.equal(TextSanitizer.sanitizeChatDropUrl('file:///Users/alice/..').includes('/Users/'), false);

  // File label & snippet local path sanitization
  assert.equal(TextSanitizer.sanitizeChatDropFileLabel(fakeHome), 'release-plan.md');
  assert.equal(TextSanitizer.sanitizeChatDropFileLabel('../../secrets/config.env'), 'config.env');
  assert.equal(TextSanitizer.extractSafeFileBaseName('infra/deploy.yaml', { collapseAllSlashes: true }), 'deploy.yaml');
  assert.equal(
    TextSanitizer.redactLocalPathsInSnippet(`see ${fakeHome} now`),
    'see [경로 숨김] now',
  );

  // Single-line clip
  assert.equal(TextSanitizer.clipSingleLineText('  hello   world  ', 8), 'hello w…');
  assert.equal(TextSanitizer.clipSingleLineText('short', 10), 'short');
});

test('Single-source-of-truth wiring: Surface, BriefSchema, and SideDock share EGDeskTextSanitizer', () => {
  const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const briefSchemaJs = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskBriefSchema.sys.mjs'), 'utf8');
  const sideDockJs = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskSideDock.sys.mjs'), 'utf8');

  assert.match(surfaceJs, /ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskTextSanitizer\.sys\.mjs'\)/);
  assert.match(briefSchemaJs, /from '\.\/EGDeskTextSanitizer\.sys\.mjs'/);
  assert.match(sideDockJs, /from '\.\/EGDeskTextSanitizer\.sys\.mjs'/);
  assert.equal(briefSchemaJs.includes('CONTEXT_SECRET_REDACT_RE'), false, 'no duplicated secret regex in BriefSchema');
  assert.equal(briefSchemaJs.includes('CONTEXT_EMAIL_REDACT_RE'), false, 'no duplicated email regex in BriefSchema');
  assert.equal(surfaceJs.includes('BEGIN [A-Z0-9 ]*PRIVATE KEY'), false, 'no duplicated private-key regex in Surface');
});

test('ONTOLOGY_GRAPH_LAYOUT_METRICS & resolveOntologyGraphLabelY stay frozen and shared across Ontology modules', () => {
  assert.equal(Object.isFrozen(ONTOLOGY_GRAPH_LAYOUT_METRICS), true);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.subjectLabelOffset, 18);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.liveResourceLabelOffset, 19);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.defaultLabelOffset, 17);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.subLabelLineGap, 22);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.subLabelBottomPad, 37);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.viewBoxPadTop, 96);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.zoomMin, 0.45);
  assert.equal(ONTOLOGY_GRAPH_LAYOUT_METRICS.zoomMax, 2.6);

  assert.equal(resolveOntologyGraphLabelY({ kind: 'subject', radius: 18 }), 36);
  assert.equal(resolveOntologyGraphLabelY({ kind: 'resource-machine', isLiveResource: true, radius: 14 }), 33);
  assert.equal(resolveOntologyGraphLabelY({ kind: 'fact', radius: 8 }), 25);
  assert.equal(resolveOntologyGraphLabelY({ kind: 'fact', radius: 8, labelDy: -16 }), -16);

  const surfaceOnto = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  assert.ok(surfaceOnto.includes('ONTOLOGY_GRAPH_LAYOUT_METRICS'), 'SurfaceOntology consumes shared layout metrics');
  assert.ok(surfaceOnto.includes('resolveOntologyGraphLabelY'), 'SurfaceOntology consumes shared labelY helper');
});

test('isOntologyVisualGraphView predicate unifies Visual Graph mode detection cleanly', () => {
  const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const start = surfaceJs.indexOf('  function isOntologyVisualGraphView(');
  const end = surfaceJs.indexOf('\n  function inspectOntologySubjectFromEntityFrame(', start);
  assert.ok(start > 0 && end > start, 'isOntologyVisualGraphView helper exists in eg-desk-surface.uc.js');

  const isOntologyVisualGraphView = new Function(
    `${surfaceJs.slice(start, end)}\nreturn isOntologyVisualGraphView;`,
  )();

  assert.equal(isOntologyVisualGraphView(null), false);
  assert.equal(isOntologyVisualGraphView({}), true);
  assert.equal(isOntologyVisualGraphView({ viewMode: 'graph', debugMode: false, humanResourceTimeline: false }), true);
  assert.equal(isOntologyVisualGraphView({ viewMode: 'list' }), false);
  assert.equal(isOntologyVisualGraphView({ viewMode: 'timeline' }), false);
  assert.equal(isOntologyVisualGraphView({ humanResourceTimeline: true }), false);
  assert.equal(isOntologyVisualGraphView({ debugMode: true }), false);
  assert.equal(isOntologyVisualGraphView({ debugMode: true }, { allowDebugExit: true }), true);
  assert.equal(isOntologyVisualGraphView({ debugMode: true, viewMode: 'list' }, { allowDebugExit: true }), false);
});

test('Round 2 consolidation: MCP core & Spatial Canvas share EGDeskTextSanitizer with zero bare timers/innerHTML/instanceof', async () => {
  const mcpCoreJs = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-brief-mcp-core.mjs'), 'utf8');
  const spatialJs = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs'), 'utf8');

  assert.match(mcpCoreJs, /from '\.\.\/overlay\/resources\/EGDeskTextSanitizer\.sys\.mjs'/);
  assert.equal(mcpCoreJs.includes('EMAIL_REDACT_RE'), false, 'no duplicated email regex in MCP core');
  assert.equal(mcpCoreJs.includes('SECRET_REDACT_RE'), false, 'no duplicated secret regex in MCP core');

  const spatialCodeOnly = spatialJs
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.match(spatialJs, /from '\.\/EGDeskTextSanitizer\.sys\.mjs'/);
  assert.equal(spatialJs.includes('BEGIN [A-Z0-9 ]*PRIVATE KEY'), false, 'no duplicated private-key regex in Spatial Canvas');
  assert.doesNotMatch(spatialCodeOnly, /\b(?:setTimeout|clearTimeout)\b/, 'zero bare setTimeout/clearTimeout in Spatial Canvas');
  assert.doesNotMatch(spatialCodeOnly, /\binnerHTML\b/, 'zero innerHTML in Spatial Canvas');
  assert.doesNotMatch(spatialCodeOnly, /\binstanceof\s+(?:Map|Array|Set)\b/, 'zero cross-realm instanceof Map/Array/Set in Spatial Canvas');

  // Verify live MCP resource_utilization sanitization strips emails and redacts secrets via EGDeskTextSanitizer
  const fakeSk = 'sk-' + 'abc1234567890XYZ987654';
  const fakeBearer = 'Bearer ' + 'eyJhbGciOiJIUzI1NiJ9.payloadtoken12345';
  const fakeEmail = 'alice.ops@' + 'corp.example';
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39217',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        sampledAt: '2026-12-11T04:00:00.000Z',
        evaluation: {
          physicalLoad: 0.2,
          expiryPressure: 0.5,
          depletionRisk: 0.1,
          backlogValue: 0.4,
          initiative: 0.3,
          recommendedConcurrency: 2,
          recommendedTestConcurrency: 2,
          explanation: `안정 ${fakeSk} ${fakeBearer} ${fakeEmail} \u2014 계속`,
          breakdown: { quotas: [] },
        },
        telemetry: { cpuPct: 12, memUsedRatio: 0.35, diskFreeGb: 90, batteryPct: 100, onAcPower: true },
        backlog: { activeGoals: 1 },
      }),
    }),
  });
  const res = await mcp.callTool('egdesk_resource_utilization', {});
  assert.equal(res.isError, undefined);
  const parsed = JSON.parse(res.content[0].text);
  assert.equal(parsed.koreanInsight.includes(fakeSk), false);
  assert.equal(parsed.koreanInsight.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(parsed.koreanInsight.includes(fakeEmail), false);
  assert.equal(parsed.koreanInsight.includes('\u2014'), false);
  assert.ok(parsed.koreanInsight.includes('[redacted]'));
});

test('P2 #4 & Ontology nit: Spatial Brief prompt preserves benign token/key notes while redacting real secrets, and OntologyMapV2 uses M.subjectLabelOffset', () => {
  const fakeSk = 'sk-' + 'abc1234567890XYZ987654';
  const fakeBearer = 'Bearer ' + 'eyJhbGciOiJIUzI1NiJ9.payloadtoken12345';
  const fakeEmail = 'dev.ops@' + 'corp.example';

  const prompt = buildSpatialBriefChatPrompt({
    id: 'brief-benign-notes',
    title: '성능 분석 브리프',
    summary: 'token: 4096, key: latency 기준 검토',
    blocks: [
      {
        id: 'b1',
        type: 'hero',
        headline: '메모 검증',
        lead: 'token: 128000',
      },
    ],
    userNotes: [
      {
        nodeId: 'sb-brief-benign-notes-b1',
        blockIndex: 0,
        blockId: 'b1',
        text: `token: 4096 | key: latency | ${fakeSk} | ${fakeBearer} | api_key=my_prod_secret | password=pass1234 | token: supersecret_99 | ${fakeEmail}`,
      },
    ],
  });

  // Benign numeric / prose token:/key: values preserved
  assert.ok(prompt.includes('token: 4096'), 'benign numeric token: 4096 preserved');
  assert.ok(prompt.includes('key: latency'), 'benign prose key: latency preserved');
  // Real secrets / credentials / emails redacted
  assert.equal(prompt.includes(fakeSk), false, 'sk- secret redacted');
  assert.equal(prompt.includes('eyJhbGciOiJIUzI1NiJ9'), false, 'Bearer token redacted');
  assert.equal(prompt.includes('my_prod_secret'), false, 'api_key value redacted');
  assert.equal(prompt.includes('pass1234'), false, 'password value redacted');
  assert.equal(prompt.includes('supersecret_99'), false, 'long random token value redacted');
  assert.equal(prompt.includes(fakeEmail), false, 'email redacted');
  assert.ok(prompt.includes('api_key=[REDACTED]'));
  assert.ok(prompt.includes('password=[REDACTED]'));
  assert.ok(prompt.includes('token:[REDACTED]'));

  // OntologyMapV2 uses M.subjectLabelOffset instead of hardcoded 15
  const ontoV2Js = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  assert.equal(ontoV2Js.includes('other.y + other.radius + 15'), false, 'no hardcoded 15 for neighbor subject label offset');
  assert.ok(ontoV2Js.includes('other.y + other.radius + M.subjectLabelOffset'), 'uses M.subjectLabelOffset');
});

test('#SOAK-1: SENSITIVE_CARD_NUMBER_RE / Korean PII regexes never corrupt RFC-4122 UUIDs or hyphenated machine IDs while still redacting real card/phone/RRN numbers', () => {
  // Synthetic UUID reproducing the Wave 55 numeric-prefix case (first 3 groups all decimal digits)
  const uuidSamples = [
    'msg-13579024-2468-4123-8ab1-90c456d1234e',
    '13579024-2468-4123-8ab1-90c456d1234e',
    '11111111-1111-4111-8111-111111111111',
    'msg-11111111-1111-4111-8111-111111111111',
    'req-4111-1111-1111-1111-rev2',
    'job-900101-1234567-ok',
    'evt-010-1234-5678-trace',
  ];
  for (const id of uuidSamples) {
    assert.equal(TextSanitizer.redactSensitiveText(id), id, `must preserve machine ID / UUID verbatim: ${id}`);
    assert.equal(TextSanitizer.redactSensitiveText(`id=${id} ok`), `id=${id} ok`, `must preserve inline ID verbatim: ${id}`);
  }

  // Real credit card numbers (hyphen, space, contiguous 16 digits, Korean/punctuation-adjacent) MUST still be redacted
  const realCardSamples = [
    ['4111-1111-1111-1111', '4111-1111-1111-1111'],
    ['4111 1111 1111 1111', '4111 1111 1111 1111'],
    ['4111111111111111', '4111111111111111'],
    ['카드:4111-1111-1111-1111', '4111-1111-1111-1111'],
    ['카드4111111111111111', '4111111111111111'],
    ['"card":"4111-1111-1111-1111"', '4111-1111-1111-1111'],
    ['연락처:010-1234-5678', '010-1234-5678'],
    ['전화 01012345678', '01012345678'],
    ['주민번호:900101-1234567', '900101-1234567'],
  ];
  for (const [input, secret] of realCardSamples) {
    const out = TextSanitizer.redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `must redact real PII in: ${input} -> ${out}`);
    assert.ok(out.includes('[REDACTED]'), `must insert [REDACTED] for: ${input} -> ${out}`);
  }
});
