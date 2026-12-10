import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  candidatesFromOntologyGraph,
  findRecallCandidatesForQuery,
  stripSafeKoreanParticle,
} from '../helper/egdesk-context-setup.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import {
  analyzeCorpusDirectory,
  isInsideRepoPath,
} from './audit-ontology-korean-corpus.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_SCRIPT = path.join(THIS_DIR, 'audit-ontology-korean-corpus.mjs');

function makeNode(id, label, extra = {}) {
  return {
    id,
    type: 'world_subject',
    layer: 'virtual',
    path: `ontology/${id}.md`,
    body: `# ${label}`,
    label,
    ...extra,
  };
}

function makeFact(id, subjectId, value, extra = {}) {
  return {
    id,
    type: 'fact',
    layer: 'virtual',
    path: `ontology/facts/${id}.md`,
    body: value,
    label: value,
    about: subjectId,
    subjectId,
    value,
    timeSlice: 'present',
    ...extra,
  };
}

// ---- Group 1: Extended Conservative Korean Particles ----

test('O5-01: all extended Korean particles normalize cleanly in recall queries', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버', '서버'] }),
      makeFact('f-srv-port', 'company-server', 'SSH 포트는 2222번이다'),
      makeNode('pay-sys', '결제 시스템', { aliases: ['결제시스템'] }),
      makeFact('f-pay-sched', 'pay-sys', '결제 점검은 일요일 새벽 2시다'),
      makeNode('orion-qa', '오리온-QA', { aliases: ['오리온 QA'] }),
      makeFact('f-orion-rel', 'orion-qa', '배포는 매주 목요일이다'),
      makeNode('main-db', '데이터베이스', { aliases: ['메인 데이터베이스'] }),
      makeFact('f-db-ver', 'main-db', '백업은 매일 오전 4시다'),
    ],
    edges: [
      { id: 'e1', source: 'f-srv-port', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-pay-sched', target: 'pay-sys', relation: 'about' },
      { id: 'e3', source: 'f-orion-rel', target: 'orion-qa', relation: 'about' },
      { id: 'e4', source: 'f-db-ver', target: 'main-db', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  const extendedParticles = [
    '에서도', '에서는', '으로는', '부터', '까지', '한테', '에게', '처럼', '보다', '이랑', '랑', '와', '과',
  ];
  for (const p of extendedParticles) {
    const hits = findRecallCandidatesForQuery(cands, `회사서버${p} 포트`);
    assert.ok(hits.some((c) => c.id === 'ontology:company-server'), `extended particle "${p}" should match company-server`);
    assert.ok(hits.some((c) => c.id === 'ontology:f-srv-port'), `extended particle "${p}" should recall port fact`);
  }

  const cases = [
    ['회사서버에서도 포트 확인', 'ontology:company-server', 'ontology:f-srv-port'],
    ['결제시스템부터 점검 일정', 'ontology:pay-sys', 'ontology:f-pay-sched'],
    ['오리온QA까지 배포 일정', 'ontology:orion-qa', 'ontology:f-orion-rel'],
    ['서버랑 연결된 포트', 'ontology:company-server', 'ontology:f-srv-port'],
    ['데이터베이스와 백업 시간', 'ontology:main-db', 'ontology:f-db-ver'],
    ['데이터베이스이랑 백업 시간', 'ontology:main-db', 'ontology:f-db-ver'],
  ];
  for (const [query, expectedSubject, expectedFact] of cases) {
    const hits = findRecallCandidatesForQuery(cands, query);
    assert.ok(hits.some((c) => c.id === expectedSubject), `"${query}" should match ${expectedSubject}`);
    assert.ok(hits.some((c) => c.id === expectedFact), `"${query}" should match ${expectedFact}`);
  }
});

test('O5-02: matchCanvasCardsForSubject handles all extended Korean particles cleanly', () => {
  const srvSubject = {
    id: 'company-server',
    label: '회사 서버',
    aliases: ['회사서버'],
    slices: [{ slice: 'present', entries: [{ title: 'PostgreSQL DB 포트 5432 운영', superseded: false }] }],
  };
  const paySubject = {
    id: 'pay-sys',
    label: '결제 시스템',
    aliases: ['결제시스템'],
    slices: [{ slice: 'present', entries: [{ title: '정기 점검 알림 관리', superseded: false }] }],
  };
  const orionSubject = {
    id: 'orion-qa',
    label: '오리온-QA',
    slices: [{ slice: 'present', entries: [{ title: '배포 체크리스트', superseded: false }] }],
  };
  const dbSubject = {
    id: 'main-db',
    label: '데이터베이스',
    slices: [{ slice: 'present', entries: [{ title: '매일 백업 정책', superseded: false }] }],
  };

  const openCards = [
    { id: 'c-srv-esedo', kind: 'memo', title: '운영 메모', text: '회사서버에서도 동일한 설정 유지' },
    { id: 'c-pay-buteo', kind: 'memo', title: '점검 계획', text: '결제시스템부터 순차 재시작' },
    { id: 'c-orion-kkaji', kind: 'memo', title: '릴리즈 노트', text: '오리온QA까지 검증 완료' },
    { id: 'c-db-wa', kind: 'memo', title: '백업 문서', text: '데이터베이스와 로그 보관 주기' },
    { id: 'c-srv-cheoreom', kind: 'memo', title: '구성 비교', text: '회사서버처럼 이중화 구성' },
  ];

  const srvMatch = MapV2.matchCanvasCardsForSubject(srvSubject, openCards);
  assert.ok(srvMatch.matchedCardIds.includes('c-srv-esedo'));
  assert.ok(srvMatch.matchedCardIds.includes('c-srv-cheoreom'));
  assert.equal(srvMatch.matchedCardIds.includes('c-orion-kkaji'), false);

  const payMatch = MapV2.matchCanvasCardsForSubject(paySubject, openCards);
  assert.ok(payMatch.matchedCardIds.includes('c-pay-buteo'));

  const orionMatch = MapV2.matchCanvasCardsForSubject(orionSubject, openCards);
  assert.ok(orionMatch.matchedCardIds.includes('c-orion-kkaji'));

  const dbMatch = MapV2.matchCanvasCardsForSubject(dbSubject, openCards);
  assert.ok(dbMatch.matchedCardIds.includes('c-db-wa'));
});

// ---- Group 2: Negative Guards for Short / Dictionary Korean Words ----

test('O5-03: short and dictionary Korean words (사과, 과제, 회의, 속도, 보다, 위로) are never corrupted', () => {
  const mustStayIntact = ['사과', '과제', '회의', '속도', '보다', '위로', 'A와', '1개만', '중에서'];
  for (const word of mustStayIntact) {
    assert.equal(stripSafeKoreanParticle(word), word, `"${word}" must not be corrupted by particle stripping`);
  }

  // Multi-syllable stems and >=2 Latin/digit stems strip safely
  assert.equal(stripSafeKoreanParticle('회사서버에서도'), '회사서버');
  assert.equal(stripSafeKoreanParticle('결제시스템부터'), '결제시스템');
  assert.equal(stripSafeKoreanParticle('오리온QA까지'), '오리온QA');
  assert.equal(stripSafeKoreanParticle('서버랑'), '서버');
  assert.equal(stripSafeKoreanParticle('데이터베이스와'), '데이터베이스');
  assert.equal(stripSafeKoreanParticle('PostgreSQL에서'), 'PostgreSQL');
  assert.equal(stripSafeKoreanParticle('API랑'), 'API');
  assert.equal(stripSafeKoreanParticle('웹UI에서'), '웹UI');
  assert.equal(stripSafeKoreanParticle('회사서버에서.'), '회사서버.');

  const g = {
    nodes: [
      makeNode('apple-farm', '사과 농장'),
      makeFact('f-apple', 'apple-farm', '사과 수확은 10월이다'),
      makeNode('office-dir', '사무실 안내'),
      makeFact('f-office', 'office-dir', '사무실 출입 카드 발급'),
      makeNode('task-board', '과제 보드'),
      makeFact('f-task', 'task-board', '이번 주 과제 마감은 금요일이다'),
      makeNode('weekly-meeting', '주간 회의'),
      makeFact('f-meet', 'weekly-meeting', '매주 월요일 오전 10시'),
      makeNode('member-db', '회원 관리'),
      makeFact('f-mem', 'member-db', '신규 회원 가입 절차'),
      makeNode('speed-bench', '속도 측정'),
      makeFact('f-spd', 'speed-bench', '응답 속도 기준 20ms 이하'),
    ],
    edges: [
      { id: 'e1', source: 'f-apple', target: 'apple-farm', relation: 'about' },
      { id: 'e2', source: 'f-office', target: 'office-dir', relation: 'about' },
      { id: 'e3', source: 'f-task', target: 'task-board', relation: 'about' },
      { id: 'e4', source: 'f-meet', target: 'weekly-meeting', relation: 'about' },
      { id: 'e5', source: 'f-mem', target: 'member-db', relation: 'about' },
      { id: 'e6', source: 'f-spd', target: 'speed-bench', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // "사과" must NOT be stripped to "사" (which would pollute 사무실 안내)
  const appleHits = findRecallCandidatesForQuery(cands, '사과 수확');
  assert.ok(appleHits.some((c) => c.id === 'ontology:apple-farm'));
  assert.equal(appleHits.some((c) => c.id === 'ontology:office-dir'), false);

  // "과제" stays intact
  const taskHits = findRecallCandidatesForQuery(cands, '과제 마감');
  assert.ok(taskHits.some((c) => c.id === 'ontology:task-board'));

  // "회의" must NOT be stripped to "회"
  const meetHits = findRecallCandidatesForQuery(cands, '회의 일정');
  assert.ok(meetHits.some((c) => c.id === 'ontology:weekly-meeting'));
  assert.equal(meetHits.some((c) => c.id === 'ontology:member-db'), false);

  // "속도" stays intact
  const spdHits = findRecallCandidatesForQuery(cands, '속도 기준');
  assert.ok(spdHits.some((c) => c.id === 'ontology:speed-bench'));

  // Standalone extended particles must return []
  assert.deepEqual(
    findRecallCandidatesForQuery(cands, '와 과 랑 이랑 부터 까지 한테 에게 처럼 보다 에서도 에서는 으로는'),
    [],
  );

  // Canvas card matcher also preserves short dictionary words without false cross-matching
  const appleSubject = { id: 'apple-farm', label: '사과 농장', slices: [] };
  const cards = [
    { id: 'c-apple', kind: 'memo', title: '수확 메모', text: '사과랑 배 주문 일정' },
    { id: 'c-office', kind: 'memo', title: '사무실 공지', text: '사무실 출입증 갱신' },
  ];
  const cardMatch = MapV2.matchCanvasCardsForSubject(appleSubject, cards);
  assert.ok(cardMatch.matchedCardIds.includes('c-apple'));
  assert.equal(cardMatch.matchedCardIds.includes('c-office'), false);
});

// ---- Group 3: Mixed Hangul+Latin Compound Matching ----

test('O5-04: mixed Hangul+Latin compounds (PostgreSQL에서, EG-Desk/EGDesk/EG Desk, API랑) match seamlessly in recall and canvas cards', () => {
  const g = {
    nodes: [
      makeNode('pg-cluster', 'PostgreSQL'),
      makeFact('f-pg-port', 'pg-cluster', '기본 포트는 5432번이다'),
      makeFact('f-pg-ver', 'pg-cluster', '현재 버전은 16.4이다'),
      makeNode('eg-desk', 'EG-Desk'),
      makeFact('f-eg-api', 'eg-desk', '내부 API 포트는 9090번이다'),
      makeFact('f-eg-ui', 'eg-desk', '캔버스 UI 프레임은 60fps 목표다'),
      makeNode('api-gw', 'API 게이트웨이'),
      makeFact('f-api-rate', 'api-gw', 'API 요청 제한은 분당 1000회다'),
    ],
    edges: [
      { id: 'e1', source: 'f-pg-port', target: 'pg-cluster', relation: 'about' },
      { id: 'e2', source: 'f-pg-ver', target: 'pg-cluster', relation: 'about' },
      { id: 'e3', source: 'f-eg-api', target: 'eg-desk', relation: 'about' },
      { id: 'e4', source: 'f-eg-ui', target: 'eg-desk', relation: 'about' },
      { id: 'e5', source: 'f-api-rate', target: 'api-gw', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // PostgreSQL에서 + PostgreSQL포트 (no space between Latin and Hangul)
  for (const q of ['PostgreSQL에서 포트 뭐야?', 'PostgreSQL포트 확인']) {
    const hits = findRecallCandidatesForQuery(cands, q);
    assert.ok(hits.some((c) => c.id === 'ontology:pg-cluster'), `"${q}" should match pg-cluster`);
    const portIdx = hits.findIndex((c) => c.id === 'ontology:f-pg-port');
    const verIdx = hits.findIndex((c) => c.id === 'ontology:f-pg-ver');
    assert.ok(portIdx >= 0, `"${q}" should recall port fact`);
    assert.ok(verIdx === -1 || portIdx < verIdx, `"${q}" should rank port fact above version fact`);
  }

  // EGDesk / EG-Desk / EG Desk variants all match seamlessly regardless of case, hyphen, space, or particle
  for (const q of ['EGDesk에서 API 포트', 'EG-Desk랑 API 포트', 'EG Desk의 API 포트', 'egdesk에서도 API']) {
    const hits = findRecallCandidatesForQuery(cands, q);
    assert.ok(hits.some((c) => c.id === 'ontology:eg-desk'), `"${q}" should match EG-Desk subject`);
    const apiIdx = hits.findIndex((c) => c.id === 'ontology:f-eg-api');
    const uiIdx = hits.findIndex((c) => c.id === 'ontology:f-eg-ui');
    assert.ok(apiIdx >= 0, `"${q}" should recall API fact`);
    assert.ok(uiIdx === -1 || apiIdx < uiIdx, `"${q}" should rank API fact above UI fact`);
  }

  // API랑 particle stripping
  const apiHits = findRecallCandidatesForQuery(cands, 'API랑 요청 제한');
  assert.ok(apiHits.some((c) => c.id === 'ontology:api-gw'));
  assert.ok(apiHits.some((c) => c.id === 'ontology:f-api-rate'));

  // Canvas card matching across EG Desk / EG-Desk / EGDesk / PostgreSQL에서 / API랑
  const egDeskSpacedSubject = {
    id: 'eg-desk',
    label: 'EG Desk 플랫폼',
    slices: [{ slice: 'present', entries: [{ title: 'PostgreSQL에서 API랑 연동한다', superseded: false }] }],
  };
  const openCards = [
    { id: 'c-egdesk', kind: 'memo', title: '운영 가이드', text: 'EGDesk에서도 동일한 포트 사용' },
    { id: 'c-eg-hyphen', kind: 'file', title: 'EG-Desk-config.md', filePath: '/workspace/EG-Desk-config.md' },
    { id: 'c-pg-api', kind: 'memo', title: '연동 노트', text: 'PostgreSQL에서 API랑 동기화 점검' },
    { id: 'c-unrelated', kind: 'memo', title: '점심 메뉴', text: '오늘 점심은 된장찌개' },
  ];
  const matched = MapV2.matchCanvasCardsForSubject(egDeskSpacedSubject, openCards);
  assert.ok(matched.matchedCardIds.includes('c-egdesk'), 'EG Desk subject matches EGDesk에서도 card');
  assert.ok(matched.matchedCardIds.includes('c-eg-hyphen'), 'EG Desk subject matches EG-Desk file card');
  assert.ok(matched.matchedCardIds.includes('c-pg-api'), 'PostgreSQL에서 API랑 card matches');
  assert.equal(matched.matchedCardIds.includes('c-unrelated'), false);
});

// ---- Group 4: Multi-Clause Korean Comparison Queries & Extended Referential Resolution ----

test('O5-05: multi-clause Korean comparison query ranks both relevant subjects and matching port facts above siblings and zero unrelated noise', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeFact('f-srv-gpu', 'company-server', 'GPU는 RTX 4090 2장이다'),
      makeFact('f-srv-port', 'company-server', 'SSH 포트는 2222번으로 변경되었다'),
      makeFact('f-srv-db', 'company-server', 'DB는 PostgreSQL 16을 운영한다'),
      makeNode('pay-sys', '결제 시스템', { aliases: ['결제시스템'] }),
      makeFact('f-pay-maint', 'pay-sys', '결제 시스템 정기 점검은 일요일 새벽 2시다'),
      makeFact('f-pay-port', 'pay-sys', '결제 API 포트는 8443번으로 변경되었다'),
      makeNode('weekly-meeting', '주간 회의'),
      makeFact('f-meet-noise', 'weekly-meeting', '아까 얘기한 회의 안건은 다음 주로 바뀐 상태다'),
      makeNode('orion-qa', '오리온-QA'),
      makeFact('f-orion-acct', 'orion-qa', '테스트 계정은 QA-01이다'),
    ],
    edges: [
      { id: 'e1', source: 'f-srv-gpu', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-srv-port', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-srv-db', target: 'company-server', relation: 'about' },
      { id: 'e4', source: 'f-pay-maint', target: 'pay-sys', relation: 'about' },
      { id: 'e5', source: 'f-pay-port', target: 'pay-sys', relation: 'about' },
      { id: 'e6', source: 'f-meet-noise', target: 'weekly-meeting', relation: 'about' },
      { id: 'e7', source: 'f-orion-acct', target: 'orion-qa', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  const query = '아까 얘기한 회사서버랑 결제시스템 중에서 포트 바뀐 거 뭐였지?';
  const hits = findRecallCandidatesForQuery(cands, query);
  const ids = hits.map((c) => c.id);

  // Both relevant subjects and both port facts must be present in top 4
  const top4 = new Set(ids.slice(0, 4));
  assert.ok(top4.has('ontology:company-server'), 'company-server must be in top 4');
  assert.ok(top4.has('ontology:pay-sys'), 'pay-sys must be in top 4');
  assert.ok(top4.has('ontology:f-srv-port'), 'company-server port fact must be in top 4');
  assert.ok(top4.has('ontology:f-pay-port'), 'pay-sys port fact must be in top 4');

  // Specific matching port facts must outrank sibling non-port facts (including f-pay-maint which repeats 결제 시스템)
  const srvPortIdx = ids.indexOf('ontology:f-srv-port');
  const payPortIdx = ids.indexOf('ontology:f-pay-port');
  const srvGpuIdx = ids.indexOf('ontology:f-srv-gpu');
  const payMaintIdx = ids.indexOf('ontology:f-pay-maint');
  assert.ok(srvGpuIdx === -1 || srvPortIdx < srvGpuIdx, 'port fact must outrank GPU sibling fact');
  assert.ok(payMaintIdx === -1 || payPortIdx < payMaintIdx, 'pay port fact must outrank pay maintenance sibling fact');

  // Zero false noise from unrelated subjects whose facts mention filler words like "아까", "얘기한", "바뀐"
  assert.equal(ids.includes('ontology:weekly-meeting'), false, 'unrelated weekly-meeting must not match');
  assert.equal(ids.includes('ontology:f-meet-noise'), false, 'foreign fact with discourse fillers must be excluded');
  assert.equal(ids.includes('ontology:orion-qa'), false, 'unrelated orion-qa must not match');
});

test('O5-06: extended corpus referential cues (저거, 방금, 아까) resolve prior subject without cross-turn bleed', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeFact('f-srv-port', 'company-server', 'SSH 포트는 2222번이다'),
      makeFact('f-srv-db', 'company-server', 'DB는 PostgreSQL 16이다'),
      makeNode('pay-sys', '결제 시스템', { aliases: ['결제시스템'] }),
      makeFact('f-pay-port', 'pay-sys', '결제 포트는 8443번이다'),
    ],
    edges: [
      { id: 'e1', source: 'f-srv-port', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-srv-db', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-pay-port', target: 'pay-sys', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  const hits1 = findRecallCandidatesForQuery(cands, '방금 말한 거 포트 뭐였지?', {
    recentQueries: ['회사서버 상태 알려줘'],
  });
  assert.ok(hits1.some((c) => c.id === 'ontology:company-server'));
  assert.equal(hits1[0]?.id, 'ontology:f-srv-port');
  assert.equal(hits1.some((c) => c.id === 'ontology:f-pay-port'), false);

  const hits2 = findRecallCandidatesForQuery(cands, '저거 DB 버전 알려줘', {
    recentQueries: ['회사서버에서 장애 났어?'],
  });
  assert.ok(hits2.some((c) => c.id === 'ontology:company-server'));
  assert.ok(hits2.some((c) => c.id === 'ontology:f-srv-db'));
  assert.equal(hits2.some((c) => c.id === 'ontology:pay-sys'), false);
});

// ---- Group 5: External-Only Corpus Analyzer & Pinned Contract Guards ----

test('O5-07: audit-ontology-korean-corpus.mjs strictly refuses in-repo paths and computes aggregate-only stats on external synthetic corpus', async (t) => {
  // 1. In-repo path enforcement (function + CLI)
  assert.equal(isInsideRepoPath(THIS_DIR), true);
  await assert.rejects(
    () => analyzeCorpusDirectory(THIS_DIR),
    (err) => err && err.code === 'IN_REPO_INPUT_FORBIDDEN',
  );

  const badCli = spawnSync(process.execPath, [AUDIT_SCRIPT, '--input', THIS_DIR], { encoding: 'utf8' });
  assert.notEqual(badCli.status, 0, 'CLI must exit non-zero for in-repo path');
  assert.match(badCli.stderr, /Refusing in-repo/i);

  // 2. External synthetic corpus (strictly public synthetic fixtures in os.tmpdir())
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-o5-corpus-'));
  t.after(() => fs.rmSync(extDir, { recursive: true, force: true }));
  const examplesDir = path.join(extDir, 'examples');
  fs.mkdirSync(examplesDir, { recursive: true });

  const syntheticMarker = 'SYNTHETIC_SENTINEL_NEVER_PRINT_98765';
  const syntheticRows = [
    { user: { text: `회사서버에서도 PostgreSQL에서 API랑 연동 확인해줘 ${syntheticMarker}` } },
    { user: { text: '아까 얘기한 결제시스템부터 오리온QA까지 포트 바뀐 거 뭐였지?' } },
    { user: { text: '방금 말한 그거 DB보다 서버랑 비교해서 알려줘' } },
    { user: { text: 'EG-Desk에서 CLI처럼 MCP까지 연결 테스트' } },
    { user: { text: '사과 과제 회의 속도 보다 짧은 문장' } },
  ];
  fs.writeFileSync(
    path.join(examplesDir, 'synthetic-public.jsonl'),
    `${syntheticRows.map((r) => JSON.stringify(r)).join('\n')}\n`,
    'utf8',
  );

  const cliRun = spawnSync(process.execPath, [AUDIT_SCRIPT, '--input', extDir], { encoding: 'utf8' });
  assert.equal(cliRun.status, 0, `CLI stderr: ${cliRun.stderr}`);

  // Privacy check: zero verbatim text, zero marker, zero filename in stdout
  assert.equal(cliRun.stdout.includes(syntheticMarker), false, 'stdout must never leak verbatim text');
  assert.equal(cliRun.stdout.includes('synthetic-public.jsonl'), false, 'stdout must never leak corpus filenames');

  const stats = JSON.parse(cliRun.stdout);
  assert.equal(stats.filesAnalyzed, 1);
  assert.equal(stats.totalTurns, 5);
  assert.equal(stats.hangulTurns, 5);
  assert.ok(stats.turnLength.median >= 20);
  assert.ok(stats.turnLength.p90 >= stats.turnLength.median);
  assert.ok(stats.mixedHangulAscii.turns >= 3);
  assert.ok(stats.mixedHangulAscii.asciiWithParticleTurns >= 3);
  assert.ok(stats.referentialPronouns.byCue['아까'] >= 1);
  assert.ok(stats.referentialPronouns.byCue['방금'] >= 1);
  assert.ok(stats.referentialPronouns.byCue['그거'] >= 1);
  assert.ok(stats.koreanParticles.byParticleTokenCount['에서도'] >= 1);
  assert.ok(stats.koreanParticles.byParticleTokenCount['부터'] >= 1);
  assert.ok(stats.koreanParticles.byParticleTokenCount['까지'] >= 1);
  assert.ok(stats.koreanParticles.byParticleTokenCount['랑'] >= 2);
  assert.ok(stats.koreanParticles.byParticleTokenCount['보다'] >= 1);
  assert.ok(stats.koreanParticles.byParticleTokenCount['처럼'] >= 1);

  // Pinned 18-key ONTOLOGY_WORLD_LOOP_COPY contract
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});
