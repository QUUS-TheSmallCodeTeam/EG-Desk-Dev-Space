// 임시 이름(승인 대기): Cycle P2 Korean Ontology & MemBrain endurance, linguistic edge-case & privacy regression suite.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openOntologyStore } from './egdesk-ontology-store.mjs';
import { createOntologyHttpHandler } from './egdesk-ontology-http.mjs';
import { openOntologyDraftLifecycleStore } from './egdesk-ontology-draft-lifecycle.mjs';
import { ontologyAmbiguityView } from './egdesk-ontology-ambiguity.mjs';
import { lintOntologyGraph, findNearDuplicateSubjects } from './egdesk-ontology-lint.mjs';
import { graphForAgent } from './egdesk-ontology-agent-scope.mjs';
import { readOntologySeed } from './egdesk-ontology-migration.mjs';
import { canonField, planSeedImport } from './egdesk-ontology-seed-plan.mjs';
import { windowLogProvenance } from './egdesk-ontology-window-log.mjs';
import { candidatesFromOntologyGraph, findRecallCandidatesForQuery } from './egdesk-context-setup.mjs';
import { priorFacts } from './egdesk-membrain-conflict.mjs';
import { conflictReadView, findRecallCandidatesForQuery as directConflictRecall } from './egdesk-membrain-conflict-read.mjs';
import { MULTI_THING_TEXT } from './egdesk-membrain-facts.mjs';
import { conceptPool, subjectsOfGraph } from './egdesk-membrain-create.mjs';
import { branchView } from './egdesk-membrain-branch.mjs';
import { checkTimeExpression } from './egdesk-membrain-plan-time.mjs';
import { recordDetail } from './egdesk-membrain-auto.mjs';
import { checkConceptName, planDescription } from './egdesk-membrain-ontology.mjs';
import { graphChange } from './egdesk-membrain-batch.mjs';
import { compileDream, dreamCandidates, dreamGraphDigest, dreamSlice } from './egdesk-membrain-dream-schema.mjs';
import { createDreamCandidateSelector } from './egdesk-membrain-dream-gate.mjs';
import { literalSpan, resolveEvidence } from './egdesk-membrain-dream-evidence.mjs';
import { createDreamAskNext } from './egdesk-membrain-dream-ask-next.mjs';
import {
  analyzeCorpusDirectory,
  createCorpusStatsAccumulator,
  ingestUserTurnText,
  isInsideRepoPath as isInsideRepoKorean,
} from '../scripts/audit-ontology-korean-corpus.mjs';
import {
  analyzeCorrectionsCorpusDirectory,
  createCorrectionsStatsAccumulator,
  ingestCorrectionTurnText,
  isInsideRepoPath as isInsideRepoCorrections,
} from '../scripts/audit-ontology-corrections-corpus.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function hasLoneSurrogate(str) {
  return typeof str === 'string' && LONE_SURROGATE_RE.test(str);
}

function makeTempDir(prefix = 'egd-onto-ko-test-') {
  const dir = fs.mkdtempSync(path.join('/private/tmp', prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function makeConceptNode(id, label, extra = {}) {
  return {
    id,
    label,
    type: 'world_subject',
    layer: 'virtual',
    summary: `${label} 요약`,
    aliases: [],
    abbreviations: {},
    path: `ontology/concepts/${id}.md`,
    ontologyPath: `concepts/${id}.md`,
    relations: {},
    relationEdges: [],
    viewCells: [],
    subjectId: null,
    snapshotId: null,
    timeSlice: null,
    snapshotStatus: null,
    continuesFrom: null,
    rootRef: null,
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
    body: `# ${label}`,
    ...extra,
  };
}

function httpJson(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
        ...headers,
      },
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('T01: corpus audit scripts resist quadratic ReDoS on adversarial 30k-char Hangul & ASCII lines', () => {
  const accCorr = createCorrectionsStatsAccumulator();
  const t0 = performance.now();
  ingestCorrectionTurnText(accCorr, `${'가'.repeat(30000)}!`);
  const corrMs = performance.now() - t0;
  assert.ok(corrMs < 100, `corrections corpus regex took ${corrMs.toFixed(1)}ms (expected <100ms linear)`);

  // Positive control: colloquial contractions still match identically
  ingestCorrectionTurnText(accCorr, '안걸린거야 붙여넣는거만 확인해줘');
  assert.equal(accCorr.colloquialByPattern.geo_contraction_no_space, 1);
  assert.equal(accCorr.colloquialByPattern.spaced_particle_or_aux_contraction, 1);

  const accKo = createCorpusStatsAccumulator();
  const t1 = performance.now();
  ingestUserTurnText(accKo, `${'a'.repeat(30000)}!`);
  const koMs = performance.now() - t1;
  assert.ok(koMs < 100, `korean corpus regex took ${koMs.toFixed(1)}ms (expected <100ms linear)`);

  // Positive control: hyphen compounds still match identically
  ingestUserTurnText(accKo, 'eg-desk_service 확인');
  assert.equal(accKo.hyphenCompoundTurns, 1);
});

test('T02: corpus audit scripts refuse symlinked examples/ inside repo and deep nonexistent paths under repo symlink', async () => {
  const tmp = makeTempDir('egd-corpus-sym-');
  try {
    const extDir = path.join(tmp, 'external');
    fs.mkdirSync(extDir, { recursive: true });
    fs.symlinkSync(path.join(REPO_ROOT, 'apps/firefox-ui-demo/scripts'), path.join(extDir, 'examples'));

    await assert.rejects(
      () => analyzeCorpusDirectory(extDir, { repoRoot: REPO_ROOT }),
      (err) => err?.code === 'IN_REPO_INPUT_FORBIDDEN',
    );
    await assert.rejects(
      () => analyzeCorrectionsCorpusDirectory(extDir, { repoRoot: REPO_ROOT }),
      (err) => err?.code === 'IN_REPO_INPUT_FORBIDDEN',
    );

    const symToRepo = path.join(tmp, 'sym-to-repo');
    fs.symlinkSync(REPO_ROOT, symToRepo);
    const deepSub = path.join(symToRepo, 'missing-a', 'missing-b', 'missing-c');
    assert.equal(isInsideRepoKorean(deepSub, REPO_ROOT), true);
    assert.equal(isInsideRepoCorrections(deepSub, REPO_ROOT), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T03: corpus audit scripts sanitize unreadable-file errors without leaking paths/emails and handle BOM/malformed/NFD JSONL', async () => {
  const tmp = makeTempDir('egd-corpus-priv-');
  const unreadableDir = path.join(tmp, 'secret_owner@example.com');
  const unreadableFile = path.join(unreadableDir, 'private_user@corp.invalid.jsonl');
  try {
    fs.mkdirSync(unreadableDir, { recursive: true });
    fs.writeFileSync(unreadableFile, '{"text":"테스트"}\n', 'utf8');
    fs.chmodSync(unreadableFile, 0o000);

    await assert.rejects(
      () => analyzeCorpusDirectory(unreadableDir, { repoRoot: REPO_ROOT }),
      (err) => {
        const msg = String(err?.message ?? '');
        assert.equal(err?.code, 'INPUT_UNREADABLE');
        assert.equal(msg.includes('secret_owner@example.com'), false, `leaked dir/email: ${msg}`);
        assert.equal(msg.includes('private_user@corp.invalid'), false, `leaked filename/email: ${msg}`);
        return true;
      },
    );
    await assert.rejects(
      () => analyzeCorrectionsCorpusDirectory(unreadableDir, { repoRoot: REPO_ROOT }),
      (err) => {
        const msg = String(err?.message ?? '');
        assert.equal(err?.code, 'INPUT_UNREADABLE');
        assert.equal(msg.includes('secret_owner@example.com'), false, `leaked dir/email: ${msg}`);
        assert.equal(msg.includes('private_user@corp.invalid'), false, `leaked filename/email: ${msg}`);
        return true;
      },
    );

    const advDir = path.join(tmp, 'adv-jsonl');
    fs.mkdirSync(advDir, { recursive: true });
    fs.writeFileSync(path.join(advDir, '01-empty.jsonl'), '', 'utf8');
    const bomLines = '\uFEFF' + [
      JSON.stringify({ user: { text: '아니 confidential@secret.invalid 말고 PostgreSQL에서 5433으로 바꿔줘'.normalize('NFD') } }),
      '{not-valid-json',
      JSON.stringify({ text: '그거 취소하고 나중에 보류하자'.normalize('NFD') }),
    ].join('\n');
    fs.writeFileSync(path.join(advDir, '02-mixed.jsonl'), bomLines, 'utf8');

    const koRes = await analyzeCorpusDirectory(advDir, { repoRoot: REPO_ROOT });
    const corrRes = await analyzeCorrectionsCorpusDirectory(advDir, { repoRoot: REPO_ROOT });
    const dump = JSON.stringify({ koRes, corrRes });
    assert.equal(dump.includes('confidential@secret.invalid'), false);
    assert.equal(dump.includes('02-mixed'), false);
    assert.equal(koRes.filesAnalyzed, 2);
    assert.equal(koRes.totalTurns, 2);
    assert.equal(corrRes.corrections.turnsWithAnyCue, 1);
    assert.equal(corrRes.cancellationDeferral.cancellationTurns, 1);
    assert.equal(corrRes.cancellationDeferral.deferralTurns, 1);
  } finally {
    try { fs.chmodSync(unreadableFile, 0o600); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T04: dream evidence literalSpan & resolveEvidence match NFD<->NFC Korean and block surrogate/combining splits', () => {
  const nfdRaw = '결제API 포트는 5432번이고 타임아웃은 30초다'.normalize('NFD');
  const nfcQuote = '결제API 포트는 5432번';
  const span = literalSpan(nfdRaw, nfcQuote);
  assert.ok(span, 'NFC quote must resolve against macOS NFD Korean turn');
  assert.equal(nfdRaw.slice(span.start, span.end), span.quote);
  assert.equal(span.quote.normalize('NFC'), nfcQuote);
  assert.equal(hasLoneSurrogate(span.quote), false);

  const ev = resolveEvidence({ id: 't1', text: nfdRaw }, { quote: nfcQuote });
  assert.equal(ev.quote.normalize('NFC'), nfcQuote);

  // Must never split UTF-16 surrogate pairs
  const emojiRaw = '배포 🚀 완료';
  assert.equal(literalSpan(emojiRaw, '🚀'[0]), null);
  assert.equal(literalSpan(emojiRaw, '🚀'[1]), null);
  assert.ok(literalSpan(emojiRaw, '🚀'));

  // Must still reject accent stripping even when raw is NFD (e + combining acute)
  assert.equal(literalSpan('cafe\u0301', 'cafe'), null);
  assert.ok(literalSpan('cafe\u0301', 'café'));
  assert.equal(literalSpan('Output Ax', 'Output ax'), null);
});

test('T05: dream schema ownerNames terminates safely on cyclic occurrence parentRef', () => {
  const schemaHref = pathToFileURL(path.join(HERE, 'egdesk-membrain-dream-schema.mjs')).href;
  const code = `
    import { compileDream } from ${JSON.stringify(schemaHref)};
    const graph = {
      nodes: [
        { id: 'sn1', type: 'composite_snapshot', label: 'S1', body: '# S1' },
        { id: 'sn2', type: 'composite_snapshot', label: 'S2', body: '# S2' },
        { id: 'ram', type: 'hardware_resource', label: 'RAM' },
        { id: 'cpu', type: 'hardware_resource', label: 'CPU' },
      ],
      snapshots: [
        {
          id: 'sn1', snapshotId: 's1', subjectId: 'srv', timeSlice: 'present', status: 'observed', rootRef: 'r1',
          occurrences: [
            { refId: 'r1', conceptId: 'ram', parentRef: 'r2', label: 'RAM' },
            { refId: 'r2', conceptId: 'cpu', parentRef: 'r1', label: 'CPU' },
          ],
        },
        {
          id: 'sn2', snapshotId: 's2', subjectId: 'srv', timeSlice: 'future', status: 'planned', rootRef: 'r3',
          occurrences: [{ refId: 'r3', conceptId: 'ram', parentRef: null, label: 'RAM' }],
        },
      ],
      edges: [],
      membrainLog: [],
    };
    const res = compileDream({
      graph,
      op: {
        kind: 'fact', subjectId: 'srv', snapshotId: 's1', occurrenceId: 'r1',
        timeSlice: 'present', attribute: 'size', value: '64GB',
        evidence: [{ turnId: 't1', quote: 'CPU RAM 64GB', mood: 'statement' }],
      },
      turns: [{ id: 't1', text: 'CPU RAM 64GB', answerId: 'a1' }],
      freshIds: ['t1'],
      conversationId: 'c1',
      allowed: { snapshots: graph.snapshots, nodes: graph.nodes },
      at: new Date().toISOString(),
    });
    console.log(res.entry.kind);
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 2000 });
  assert.equal(run.status, 0, `expected clean exit, got status=${run.status} signal=${run.signal} stderr=${run.stderr}`);
  assert.equal(run.stdout.trim(), 'dream_fact');
});

test('T06: dream compileDream deduplicates NFC/NFD world_subject IDs and honors NFD Korean negation guard (아니라)', () => {
  const emptyG = { nodes: [], snapshots: [], edges: [], membrainLog: [] };
  const allowedEmpty = { snapshots: [], nodes: [] };
  const rNfc = compileDream({
    graph: emptyG,
    op: {
      kind: 'world_observation',
      topic: '결제서버',
      statement: '결제서버 응답속도는 50ms이다',
      timeSlice: 'present',
      temporalBasis: 'ongoing',
      layer: 'virtual',
      evidence: [{ turnId: 't1', quote: '결제서버 응답속도는 50ms이다', mood: 'statement' }],
    },
    turns: [{ id: 't1', text: '결제서버 응답속도는 50ms이다', answerId: 'a1' }],
    freshIds: ['t1'],
    conversationId: 'conv-1',
    allowed: allowedEmpty,
    at: new Date().toISOString(),
  });
  const rNfd = compileDream({
    graph: emptyG,
    op: {
      kind: 'world_observation',
      topic: '결제서버'.normalize('NFD'),
      statement: '결제서버 처리량은 1000TPS이다'.normalize('NFD'),
      timeSlice: 'present',
      temporalBasis: 'ongoing',
      layer: 'virtual',
      evidence: [{ turnId: 't2', quote: '결제서버 처리량은 1000TPS이다'.normalize('NFD'), mood: 'statement' }],
    },
    turns: [{ id: 't2', text: '결제서버 처리량은 1000TPS이다'.normalize('NFD'), answerId: 'a2' }],
    freshIds: ['t2'],
    conversationId: 'conv-1',
    allowed: allowedEmpty,
    at: new Date().toISOString(),
  });
  assert.equal(rNfc.entry.subjectId, rNfd.entry.subjectId, 'NFC and NFD Korean topic must map to identical world_subject ID');

  // NFD '아니라' negation must trigger dream_hold instead of falsely attributing 64GB to 맥북
  const negGraph = {
    nodes: [
      { id: 'sn1', type: 'composite_snapshot', label: '맥북', body: '' },
      { id: 'sn2', type: 'composite_snapshot', label: '서버랙', body: '' },
      { id: 'mac', type: 'hardware_resource', label: '맥북' },
      { id: 'rack', type: 'hardware_resource', label: '서버랙' },
      { id: 'ram', type: 'hardware_resource', label: 'RAM' },
    ],
    snapshots: [
      {
        id: 'sn1', snapshotId: 'mac@present', subjectId: 'srv', timeSlice: 'present', status: 'observed', rootRef: 'm0',
        occurrences: [
          { refId: 'm0', conceptId: 'mac', parentRef: null, label: '맥북' },
          { refId: 'm1', conceptId: 'ram', parentRef: 'm0', label: 'RAM' },
        ],
      },
      {
        id: 'sn2', snapshotId: 'rack@future', subjectId: 'srv', timeSlice: 'future', status: 'planned', rootRef: 'k0',
        occurrences: [
          { refId: 'k0', conceptId: 'rack', parentRef: null, label: '서버랙' },
          { refId: 'k1', conceptId: 'ram', parentRef: 'k0', label: 'RAM' },
        ],
      },
    ],
    edges: [],
    membrainLog: [],
  };
  const negText = '맥북이 아니라 다른 장비 RAM을 64GB로 올렸다'.normalize('NFD');
  const negRes = compileDream({
    graph: negGraph,
    op: {
      kind: 'fact',
      subjectId: 'srv',
      snapshotId: 'mac@present',
      occurrenceId: 'm1',
      timeSlice: 'present',
      attribute: 'memory',
      value: '64GB',
      evidence: [{ turnId: 'tn1', quote: negText, mood: 'statement' }],
    },
    turns: [{ id: 'tn1', text: negText, answerId: 'a1' }],
    freshIds: ['tn1'],
    conversationId: 'c-neg',
    allowed: { snapshots: negGraph.snapshots, nodes: negGraph.nodes },
    at: new Date().toISOString(),
  });
  assert.equal(negRes.entry.kind, 'dream_hold');
  assert.equal(negRes.entry.reason, 'shared_part_owner_unproven');
});

test('T07: dreamCandidates, dreamSlice, and dreamGraphDigest exclude P4/P15 prohibited & tombstoned records', () => {
  const g = {
    nodes: [
      makeConceptNode('pub-srv', '공개서버'),
      makeConceptNode('secret-acct', '비밀계좌번호', { prohibited: true }),
      makeConceptNode('tomb-subj', '삭제된개인정보'),
      makeConceptNode('agent-b-only', '베타전용메모', { scope: { agentProfileId: 'agent-beta' } }),
    ],
    snapshots: [],
    occurrences: [],
    edges: [],
    tombstones: ['tomb-subj'],
    prohibitions: [{ factId: 'tomb-subj' }],
  };
  const cands = dreamCandidates(g, 'agent-alpha');
  assert.deepEqual(cands.map((c) => c.id), ['pub-srv']);

  const slice = dreamSlice(g, [{ id: 't1', text: '비밀계좌번호 삭제된개인정보 베타전용메모 공개서버' }], 'agent-alpha');
  assert.deepEqual(slice.nodes.map((n) => n.id), ['pub-srv']);

  // Digest must not change when prohibited/other-agent records are modified
  const g2 = structuredClone(g);
  g2.nodes.find((n) => n.id === 'secret-acct').label = '변경된비밀';
  assert.equal(dreamGraphDigest(g, 'agent-alpha'), dreamGraphDigest(g2, 'agent-alpha'));
});

test('T08: graphForAgent strips prohibited/cross-agent nested snapshot occurrences and scoped edges', () => {
  const g = {
    nodes: [
      makeConceptNode('pub-srv', '공개서버'),
      makeConceptNode('secret-part', '비밀부품', { prohibited: true }),
      {
        ...makeConceptNode('snap-doc', '공개서버 · 현재', { type: 'composite_snapshot', snapshotId: 'pub@present', subjectId: 'pub-srv', timeSlice: 'present' }),
        occurrences: [
          { refId: 'r0', conceptId: 'pub-srv', parentRef: null, label: '공개서버' },
          { refId: 'r1', conceptId: 'secret-part', parentRef: 'r0', label: '비밀부품', prohibited: true },
        ],
        referenceEdges: [{ sourceRef: 'r0', relation: 'refers_to', targetRef: 'r1' }],
      },
    ],
    edges: [
      { id: 'e-common', source: 'pub-srv', target: 'snap-doc', relation: 'related_to' },
      { id: 'e-beta-scoped', source: 'pub-srv', target: 'snap-doc', relation: 'note', scope: { agentProfileId: 'agent-beta' } },
    ],
    snapshots: [{
      id: 'snap-doc',
      snapshotId: 'pub@present',
      subjectId: 'pub-srv',
      timeSlice: 'present',
      status: 'observed',
      rootRef: 'r0',
      occurrences: [
        { refId: 'r0', conceptId: 'pub-srv', parentRef: null, label: '공개서버' },
        { refId: 'r1', conceptId: 'secret-part', parentRef: 'r0', label: '비밀부품', prohibited: true },
      ],
      referenceEdges: [{ sourceRef: 'r0', relation: 'refers_to', targetRef: 'r1' }],
    }],
    occurrences: [
      { refId: 'r0', conceptId: 'pub-srv', snapshotId: 'pub@present', snapshotDocId: 'snap-doc', subjectId: 'pub-srv', parentRef: null, label: '공개서버' },
      { refId: 'r1', conceptId: 'secret-part', snapshotId: 'pub@present', snapshotDocId: 'snap-doc', subjectId: 'pub-srv', parentRef: 'r0', label: '비밀부품', prohibited: true },
    ],
    referenceEdges: [{ id: 're1', sourceRef: 'r0', targetRef: 'r1', relation: 'refers_to', declaredBy: 'snap-doc' }],
  };

  const alphaView = graphForAgent(g, 'agent-alpha');
  assert.equal(alphaView.edges.some((e) => e.id === 'e-beta-scoped'), false);
  assert.equal(alphaView.edges.some((e) => e.id === 'e-common'), true);
  assert.equal(alphaView.snapshots[0].occurrences.some((o) => o.conceptId === 'secret-part'), false);
  assert.equal(alphaView.snapshots[0].referenceEdges.length, 0);
  const snapDoc = alphaView.nodes.find((n) => n.id === 'snap-doc');
  assert.equal(snapDoc.occurrences.some((o) => o.conceptId === 'secret-part'), false);
});

test('T09: ontologyAmbiguityView detects Dream ConceptSense homonyms and excludes prohibited records', () => {
  const g = {
    nodes: [
      { id: 'cs-1', type: 'ConceptSense', label: '에이전트', term: '에이전트', boundary: 'EG-Desk', definition: '데스크 AI 어시스턴트' },
      { id: 'cs-2', type: 'ConceptSense', label: '에이전트', term: '에이전트', boundary: '영업팀', definition: '외부 파트너 대리점' },
      { id: 'cs-prohib', type: 'ConceptSense', label: '에이전트', term: '에이전트', boundary: '비밀조직', definition: '유출금지', prohibited: true },
    ],
    snapshots: [],
    occurrences: [],
    edges: [],
  };
  const { byCandidateId } = ontologyAmbiguityView(g);
  const entry = byCandidateId.get('ontology:cs-1');
  assert.equal(entry?.kind, 'term_senses');
  assert.equal(entry?.candidates.length, 2);
  assert.equal(entry?.candidates.some((c) => c.boundary === '비밀조직'), false);
  assert.equal(byCandidateId.has('ontology:cs-prohib'), false);
});

test('T10: membrain-facts objectParticle handles macOS NFD Hangul batchim accurately', () => {
  const nfdWithBatchim = '4개 이상'.normalize('NFD');
  const nfdNoBatchim = '3개'.normalize('NFD');
  assert.ok(MULTI_THING_TEXT.confirm(nfdWithBatchim, '메모').includes(`${nfdWithBatchim}을 `));
  assert.ok(MULTI_THING_TEXT.confirm(nfdNoBatchim, '메모').includes(`${nfdNoBatchim}를 `));
});

test('T11: membrain-plan-time checkTimeExpression matches NFC time quote against NFD Korean message', () => {
  const nfdMsg = '설 연휴 끝나고 바로 배포할 예정이야'.normalize('NFD');
  assert.equal(checkTimeExpression('설 연휴 끝나고', nfdMsg), '설 연휴 끝나고');
  assert.equal(checkTimeExpression('설 연휴 끝나고'.normalize('NFD'), '설 연휴 끝나고 배포'), '설 연휴 끝나고');
  assert.equal(checkTimeExpression('없는표현', nfdMsg), null);
});

test('T12: membrain-ontology checkConceptName handles NFD notName & 17-syllable NFD names and planDescription is surrogate-safe', () => {
  const dup = checkConceptName('결제시스템'.normalize('NFD'), { notName: '결제시스템' });
  assert.equal(dup.reason, 'engine_name_rejected');

  const title17 = '결제시스템프로덕트최종배포일정계획'; // 17 NFC chars, 45 NFD code units > 40
  const ok = checkConceptName(title17.normalize('NFD'));
  assert.equal(ok.name, title17);

  const desc = planDescription({ occurrences: [{ snapshotId: 's1', label: `${'가'.repeat(254)}🚀끝` }] }, 's1');
  assert.equal(hasLoneSurrogate(desc), false);
});

test('T13: readOntologySeed accepts macOS NFD Korean .md filenames matching NFC graph.json while rejecting symlinks', () => {
  const tmp = makeTempDir('egd-mig-nfd-');
  try {
    const ontoRoot = path.join(tmp, 'ontology');
    fs.mkdirSync(path.join(ontoRoot, 'concepts'), { recursive: true });
    const nfcRel = 'concepts/결제서버.md';
    const mdBody = '# 결제서버\n\n결제 서버 운영 문서\n';
    fs.writeFileSync(path.join(ontoRoot, nfcRel.normalize('NFD')), mdBody, 'utf8');
    const graph = {
      schemaVersion: 1,
      sourceRoot: 'ontology',
      sourceHash: crypto.createHash('sha1').update(mdBody).digest('hex'),
      nodes: [{
        id: 'pay-srv', label: '결제서버', type: 'concept_handle', layer: 'runtime',
        path: `ontology/${nfcRel}`, ontologyPath: nfcRel, body: mdBody,
      }],
      edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    };
    const graphPath = path.join(tmp, 'graph.json');
    fs.writeFileSync(graphPath, JSON.stringify(graph), 'utf8');

    const seed = readOntologySeed({ graphPath, ontologyRoot: ontoRoot });
    assert.equal(seed.sourceDocuments.length, 1);

    // Negative control: symlinked .md must still be refused
    const outsideMd = path.join(tmp, 'outside.md');
    fs.writeFileSync(outsideMd, '# outside', 'utf8');
    fs.symlinkSync(outsideMd, path.join(ontoRoot, 'concepts/link.md'));
    assert.throws(() => readOntologySeed({ graphPath, ontologyRoot: ontoRoot }), /Symlinks are not allowed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T14: UTF-16 surrogate pairs are never split across store, windowLog, auto, conflictRead, ambiguity, dream, and batch clippers', async () => {
  const emojiAt = (n) => `${'가'.repeat(n)}🚀완료`;
  const tmp = makeTempDir('egd-surr-');
  let store;
  try {
    store = openOntologyStore({ dbPath: path.join(tmp, 'ontology.sqlite') });
    store.importGraph({
      schemaVersion: 1, sourceRoot: 'ontology', sourceHash: 'a'.repeat(40),
      nodes: [makeConceptNode('s1', '배포테스트')],
      edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    });
    const rec = store.recordPersonFact({ subjectId: 's1', factText: emojiAt(158), provenance: { source: 'test' } });
    const factNode = store.readGraph().nodes.find((n) => n.id === rec.factId);
    assert.equal(hasLoneSurrogate(factNode.summary), false);

    const prov = windowLogProvenance({ roomName: emojiAt(39), message: emojiAt(39) });
    assert.equal(hasLoneSurrogate(prov.roomName), false);
    assert.equal(hasLoneSurrogate(prov.messageSnippet), false);

    const detail = recordDetail({
      kind: 'fact_note',
      added: [{ collection: 'nodes', key: 'f1', record: { type: 'fact', about: 's1', value: emojiAt(1998) } }],
    });
    assert.equal(hasLoneSurrogate(detail), false);

    const cr = conflictReadView({
      nodes: [
        { id: 'f1', type: 'fact', about: 's1', value: emojiAt(298) },
        { id: 'f2', type: 'fact', about: 's1', value: emojiAt(298) },
      ],
      edges: [{ id: 'c1', source: 'f1', target: 'f2', relation: 'contradicts' }],
      membrainLog: [],
    });
    assert.equal(hasLoneSurrogate(cr.notes.get('f1')), false);

    const amb = ontologyAmbiguityView({
      nodes: [
        { id: 't1', type: 'term_sense', term: '테스트', boundary: 'A', definition: emojiAt(118) },
        { id: 't2', type: 'term_sense', term: '테스트', boundary: 'B', definition: emojiAt(118) },
      ],
      snapshots: [], occurrences: [], edges: [],
    });
    assert.equal(hasLoneSurrogate(amb.byCandidateId.get('ontology:t1').candidates[0].definition), false);

    const dc = dreamCandidates({ nodes: [makeConceptNode('e1', emojiAt(79))], snapshots: [], edges: [] }, null);
    assert.equal(hasLoneSurrogate(dc[0].title), false);

    let gateInput = '';
    const sel = createDreamCandidateSelector({
      gapMs: 0,
      client: {
        decide: async (req) => {
          gateInput = req.input;
          return { answers: { dream_cand_1: { type: 'predicate', probability: 0.9 } } };
        },
      },
    });
    await sel({ turns: [{ id: 't1', text: '배포' }], candidates: [{ id: 'c1', kind: 'concept', title: emojiAt(79), aliases: [emojiAt(39)] }] });
    assert.equal(hasLoneSurrogate(gateInput), false);

    const delta = graphChange(
      { nodes: [], snapshots: [], occurrences: [], edges: [], referenceEdges: [], membrainLog: [] },
      { nodes: [{ id: 'n1', label: emojiAt(39) }], snapshots: [], occurrences: [], edges: [], referenceEdges: [], membrainLog: [] },
    );
    assert.equal(hasLoneSurrogate(delta.added.nodes[0]), false);
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T15: OntologyStore accepts 17-syllable NFD Korean subjectTitle and refuses writes/edits/merges on prohibited or tombstoned nodes', () => {
  const tmp = makeTempDir('egd-store-p4-');
  let store;
  try {
    store = openOntologyStore({ dbPath: path.join(tmp, 'ontology.sqlite') });
    store.importGraph({
      schemaVersion: 1, sourceRoot: 'ontology', sourceHash: 'b'.repeat(40),
      nodes: [
        makeConceptNode('ok-sub', '정상대상'),
        makeConceptNode('prohib-sub', '금지대상', { prohibited: true }),
        makeConceptNode('tomb-sub', '톰스톤대상'),
        {
          ...makeConceptNode('prohib-fact', '금지사실', { type: 'fact', about: 'ok-sub', subjectId: 'ok-sub', value: '비밀값', status: 'prohibited' }),
          timeSlice: 'present',
        },
      ],
      edges: [{ id: 'e1', source: 'prohib-fact', target: 'ok-sub', relation: 'about', declaredBy: null, kind: 'fact' }],
      snapshots: [], occurrences: [], referenceEdges: [],
      tombstones: ['tomb-sub'],
    });

    const title17 = '결제시스템프로덕트최종배포일정계획';
    const rec = store.recordPersonFact({ subjectTitle: title17.normalize('NFD'), factText: '출시 일정 확정', provenance: { source: 'test' } });
    assert.equal(rec.status, 'recorded');
    assert.equal(rec.subjectTitle, title17);

    assert.throws(() => store.recordPersonFact({ subjectId: 'prohib-sub', factText: '새 사실' }), (e) => e.code === 'ONTOLOGY_CHANGE_REFUSED');
    assert.throws(() => store.editPersonFact({ factId: 'prohib-fact', newFactText: '수정' }), (e) => e.code === 'ONTOLOGY_CHANGE_REFUSED');
    assert.throws(() => store.applyFactNote({ aboutConceptId: 'tomb-sub', label: '메모', text: '내용', provenance: { confirmationId: 'c1' } }), (e) => e.code === 'ONTOLOGY_CHANGE_REFUSED');
    assert.throws(() => store.mergeSubjects('ok-sub', 'tomb-sub'), (e) => e.code === 'ONTOLOGY_CHANGE_REFUSED');
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T16: branchView excludes cyclic self-reference & NFD duplicate alias, and conflictRead strips trailing dots/particles', () => {
  const cyc = [
    { refId: 'root', conceptId: 'c0', parentRef: null, label: '루트' },
    { refId: 'a', conceptId: 'c1', parentRef: 'b', label: 'A' },
    { refId: 'b', conceptId: 'c2', parentRef: 'a', label: 'B' },
  ];
  const nodes = new Map([['c1', { id: 'c1', label: '서버', aliases: ['서버'.normalize('NFD'), '별칭'] }]]);
  const bv = branchView(cyc, nodes, (o) => (o.conceptId === 'c1' ? '서버' : o.label));
  assert.equal(bv.belowOf('a').some((x) => x.refId === 'a'), false);
  assert.deepEqual(bv.aliasesOf(cyc[1]), ['별칭']);

  const hits = directConflictRecall(
    [{ id: 'ontology:pay', kind: 'document', title: '결제API', aliases: [], summary: '결제 시스템' }],
    '결제API한테.',
  );
  assert.equal(hits[0]?.id, 'ontology:pay');
});

test('T17: conflict priorFacts & conflictReadView exclude prohibited, tombstoned, and retracted facts', () => {
  const g = {
    nodes: [
      { id: 'f-ok', type: 'fact', about: 'auth', value: '포트 8443' },
      { id: 'f-prohib', type: 'fact', about: 'auth', value: '비밀키-999', status: 'prohibited' },
      { id: 'f-tomb', type: 'fact', about: 'auth', value: '삭제비밀-888' },
      { id: 'f-retract', type: 'fact', about: 'auth', value: '철회값-777', status: 'retracted' },
    ],
    edges: [
      { id: 'c1', source: 'f-ok', target: 'f-prohib', relation: 'contradicts' },
      { id: 'c2', source: 'f-ok', target: 'f-tomb', relation: 'contradicts' },
    ],
    tombstones: ['f-tomb'],
    membrainLog: [],
  };
  const priors = priorFacts(g, 'auth', null, { message: '포트에서는 9443' });
  assert.deepEqual(priors.map((p) => p.id), ['f-ok']);

  const cr = conflictReadView(g);
  assert.equal(cr.notes.has('f-ok'), false);
});

test('T18: ontology-recall-query matches fullwidth NFKC 2-char attributes and NFC<->NFD Korean queries identically', () => {
  const g = {
    nodes: [
      makeConceptNode('pay', '결제API', { aliases: ['결제 API'] }),
      { ...makeConceptNode('f-db', '결제API · 사실', { type: 'fact', about: 'pay', subjectId: 'pay', value: '사용 ＤＢ는 PostgreSQL이다', body: '사용 ＤＢ는 PostgreSQL이다' }), timeSlice: 'present', status: 'active' },
      { ...makeConceptNode('f-to', '결제API · 사실', { type: 'fact', about: 'pay', subjectId: 'pay', value: '타임아웃은 30초다', body: '타임아웃은 30초다' }), timeSlice: 'present', status: 'active' },
    ],
    edges: [
      { id: 'e1', source: 'f-db', target: 'pay', relation: 'about' },
      { id: 'e2', source: 'f-to', target: 'pay', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);
  const hits = findRecallCandidatesForQuery(cands, '결제API DB 뭐 써?');
  assert.equal(hits[0]?.id, 'ontology:f-db');

  const nfcHits = findRecallCandidatesForQuery(cands, '결제API의 타임아웃 알려줘').map((c) => c.id);
  const nfdHits = findRecallCandidatesForQuery(cands, '결제API의 타임아웃 알려줘'.normalize('NFD')).map((c) => c.id);
  assert.deepEqual(nfdHits, nfcHits);
});

test('T19: seed-plan handles __proto__ & declaredBy dangers, lint ignores tombstones, and create pools exclude prohibited nodes', () => {
  const protoObj = JSON.parse('{"__proto__":["a"],"rel":["b"]}');
  const canon = canonField('relations', protoObj);
  assert.equal(Object.hasOwn(canon, '__proto__'), true);
  assert.deepEqual(canon['__proto__'], ['a']);

  const plan = planSeedImport(
    {
      nodes: [{ id: 'n1', label: 'N1', ontologyPath: 'c/n1.md', path: 'o/c/n1.md' }, { id: 'decl', label: 'D', ontologyPath: 'c/d.md', path: 'o/c/d.md' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n1', relation: 'r', declaredBy: 'decl' }],
      snapshots: [], occurrences: [], referenceEdges: [],
    },
    {
      nodes: [{ id: 'n1', label: 'N1', ontologyPath: 'c/n1.md', path: 'o/c/n1.md' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n1', relation: 'r', declaredBy: 'decl' }],
      snapshots: [], occurrences: [], referenceEdges: [],
    },
  );
  assert.ok(plan.dangers.some((d) => d.includes('edges.e1')));

  const g = {
    nodes: [
      makeConceptNode('ok1', '결제API'),
      makeConceptNode('tomb1', '결제 API'),
      makeConceptNode('prohib1', '비밀노드', { prohibited: true }),
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    tombstones: ['tomb1'],
  };
  const lint = lintOntologyGraph(g);
  assert.equal(lint.findings.some((f) => f.subject === 'tomb1' || f.subject === 'prohib1'), false);
  assert.equal(findNearDuplicateSubjects(g).findings.length, 0);
  assert.deepEqual(conceptPool(g).map((c) => c.id), ['ok1']);
  assert.equal(subjectsOfGraph({ ...g, snapshots: [{ id: 's', snapshotId: 's', subjectId: 'tomb1', timeSlice: 'present', status: 'observed' }] }).length, 0);
});

test('T20: 225-entity / 560-edge 3-board Korean endurance loop, live HTTP API, draft-lifecycle, and SQLite WAL cold reopen', async () => {
  const tmp = makeTempDir('egd-endurance-e2e-');
  const stores = [];
  const servers = [];
  let draftStore = null;
  try {
    // Build 225+ entities, 560+ edges including cycles, diamond DAG, 10-hop chain, NFD aliases
    const nodes = [
      makeConceptNode('postgresql', 'PostgreSQL', { aliases: ['포스트그레스'] }),
      makeConceptNode('payment-api', '결제API', { aliases: ['결제 API'.normalize('NFD')] }),
      makeConceptNode('auth-server', '인증서버', { aliases: ['인증 서버'] }),
    ];
    const edges = [];
    const seen = new Set();
    const addE = (s, r, t) => {
      const k = `${s}\0${r}\0${t}`;
      if (s === t || seen.has(k)) return;
      seen.add(k);
      edges.push({ id: `${s}:${r}:${t}`, source: s, target: t, relation: r, declaredBy: null, kind: r });
    };
    for (let i = 1; i <= 222; i++) {
      nodes.push(makeConceptNode(`ko-svc-${i}`, `서비스모듈-${i}`, { aliases: [`모듈${i}`.normalize(i % 5 === 0 ? 'NFD' : 'NFC')] }));
    }
    // 3-cycle + 10-hop chain + diamond
    addE('ko-svc-1', 'depends_on', 'ko-svc-2');
    addE('ko-svc-2', 'depends_on', 'ko-svc-3');
    addE('ko-svc-3', 'depends_on', 'ko-svc-1');
    for (let i = 10; i < 20; i++) addE(`ko-svc-${i}`, 'depends_on', `ko-svc-${i + 1}`);
    addE('payment-api', 'depends_on', 'auth-server');
    addE('auth-server', 'depends_on', 'postgresql');
    for (let hop = 1; edges.length < 565; hop++) {
      for (let i = 0; i < nodes.length && edges.length < 565; i++) {
        addE(nodes[i].id, 'related_to', nodes[(i + hop) % nodes.length].id);
      }
    }
    const seed = {
      schemaVersion: 1,
      sourceRoot: 'ontology',
      sourceHash: crypto.createHash('sha1').update('e2e-seed').digest('hex'),
      nodeCount: nodes.length,
      edgeCount: edges.length,
      nodes,
      edges,
      snapshots: [],
      occurrences: [],
      referenceEdges: [],
    };
    assert.ok(seed.nodes.length >= 225 && seed.edges.length >= 560);

    // Launch 2 isolated board stores + HTTP servers + draft-lifecycle store
    const boards = [];
    for (const bName of ['board-alpha', 'board-beta']) {
      const bDir = path.join(tmp, bName);
      fs.mkdirSync(bDir, { recursive: true, mode: 0o700 });
      const dbPath = path.join(bDir, 'ontology.sqlite');
      const store = openOntologyStore({ dbPath });
      stores.push(store);
      store.importGraph(structuredClone(seed));
      const binding = {
        profileId: crypto.createHash('sha256').update(bName).digest('hex'),
        token: crypto.randomBytes(32).toString('hex'),
      };
      let port = 0;
      const srv = http.createServer((req, res) => {
        const url = new URL(req.url, `http://127.0.0.1:${port}`);
        const h = createOntologyHttpHandler({
          binding,
          store: () => store,
          runtime: { nodeVersion: process.versions.node, sqliteVersion: '3.50.0', patched: true, supported: true, error: null },
          port,
          windowLog: true,
          lint: true,
        });
        Promise.resolve(h(req, res, url)).catch(() => { if (!res.headersSent) { res.statusCode = 500; res.end('{}'); } });
      });
      await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
      port = srv.address().port;
      servers.push(srv);
      boards.push({ name: bName, dbPath, store, binding, port });
    }

    const [alpha, beta] = boards;
    const hdr = (b) => ({ 'X-EGDesk-Ontology-Profile': b.binding.profileId, 'X-EGDesk-Ontology-Token': b.binding.token });

    // Cross-profile mismatch rejected
    const bad = await httpJson(alpha.port, 'GET', '/ontology/graph', {
      headers: { 'X-EGDesk-Ontology-Profile': beta.binding.profileId, 'X-EGDesk-Ontology-Token': alpha.binding.token },
    });
    assert.equal(bad.status, 409);

    // Concurrent HTTP writes across both boards
    const [rA, rB] = await Promise.all([
      httpJson(alpha.port, 'POST', '/ontology/fact/record', {
        headers: hdr(alpha),
        body: { subjectId: 'payment-api', factText: '알파보드 결제API 타임아웃 30초' },
      }),
      httpJson(beta.port, 'POST', '/ontology/fact/record', {
        headers: hdr(beta),
        body: { subjectId: 'auth-server', factText: '베타보드 인증서버 포트 8443' },
      }),
    ]);
    assert.equal(rA.status, 200);
    assert.equal(rB.status, 200);

    // Forbid on alpha via HTTP
    const fSecret = await httpJson(alpha.port, 'POST', '/ontology/fact/record', {
      headers: hdr(alpha),
      body: { subjectId: 'auth-server', factText: '비밀토큰 XYZ-777 기억 금지' },
    });
    const forbidRes = await httpJson(alpha.port, 'POST', '/ontology/fact/forbid', {
      headers: hdr(alpha),
      body: { factId: fSecret.body.factId },
    });
    assert.equal(forbidRes.status, 200);

    // Draft lifecycle promote + activate + rollback
    const draftDb = path.join(tmp, 'board-alpha', 'draft-lifecycle.sqlite');
    draftStore = openOntologyDraftLifecycleStore({ dbPath: draftDb });
    const d1 = draftStore.createDraft({ targetId: 'payment-api', statement: '타임아웃 30초', changeKind: 'update_constraint', evidenceRefs: ['turn:1'] });
    assert.equal(draftStore.validateDraft({ draftId: d1.draftId }).ok, true);
    const rev1 = draftStore.promoteDraft({ draftId: d1.draftId }).revision;
    draftStore.activateScope({ scopeId: 'board-alpha', revision: rev1 });

    // Ask-next per-profile isolation
    const askNext = createDreamAskNext();
    askNext.committed('room-1', 'agent-alpha', {
      membrainLog: [{ changeId: 'chg-1', kind: 'dream_question', about: '결제API', reason: '타임아웃이 30초 맞나요?', provenance: { conversationId: 'room-1', agentProfileId: 'agent-alpha', answerId: 'a1' } }],
    }, 'chg-1');
    assert.equal(askNext.pending('room-1', 'agent-alpha').length, 1);
    assert.equal(askNext.pending('room-1', 'agent-beta').length, 0);

    // Cold reopen SQLite WAL stores
    const beforeCount = alpha.store.readGraph().nodes.length;
    alpha.store.close();
    draftStore.close();
    draftStore = null;

    const reopened = openOntologyStore({ dbPath: alpha.dbPath });
    stores.push(reopened);
    assert.equal(reopened.integrity().ok, true);
    const afterGraph = reopened.readGraph();
    assert.equal(afterGraph.nodes.length, beforeCount);
    assert.equal(afterGraph.nodes.some((n) => String(n.value ?? '').includes('XYZ-777')), false);
    assert.equal(afterGraph.nodes.some((n) => String(n.value ?? '').includes('베타보드')), false);
    // Forbidden secret remains blocked even in NFD after cold reopen
    assert.throws(
      () => reopened.recordPersonFact({ subjectId: 'auth-server', factText: '비밀토큰 XYZ-777 기억 금지'.normalize('NFD') }),
      (e) => e.code === 'MEMORY_PROHIBITED',
    );
    // Recall on reopened 225+ node graph succeeds
    const cands = candidatesFromOntologyGraph(afterGraph, { conflictRead: true, ambiguityHint: true });
    const recalled = findRecallCandidatesForQuery(cands, '결제API에서 타임아웃 알려줘'.normalize('NFD'));
    assert.ok(recalled.some((c) => c.id === `ontology:${rA.body.factId}`));

    const reopenedDraft = openOntologyDraftLifecycleStore({ dbPath: draftDb });
    draftStore = reopenedDraft;
    assert.equal(reopenedDraft.readActiveRevision('board-alpha')?.revision, rev1);
  } finally {
    for (const srv of servers) await new Promise((r) => { try { srv.close(() => r()); } catch { r(); } });
    for (const s of stores) { try { s.close(); } catch {} }
    try { draftStore?.close(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
