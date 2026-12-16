// 임시 이름(승인 대기): Lane perf-wave2-lifecycle-sameframe-1216
// Behavioral regression & negative-control test suite for Cycle R Wave 2 performance optimizations:
//   Target 1 [M1]: Chat lifecycle incremental patching (run.started / message.started / message.completed /
//                  run.completed) -> 0 full DOM wipes, rAF scroll-bottom pin resilience, '새 메시지'
//                  preservation when reading above, safe full-rebuild fallbacks, _lifecycleEmitMeta
//                  propagation with flushedDeltaIds, single-pass agentOnsiteSyncBadgeInset without outer
//                  scope leak, and EGDeskAgentOn.setEdgeTrace no-op onEdgeChange dedupe.
//   Target 2 [M2]: Same-frame pre-rAF Layer-2 Chrome Bar pure-arithmetic sync during active drag &
//                  SE/NW resize at 1.0x and 0.78x zoom (0px pre-rAF dl/db/dw, 0 extra gBCR/gCS).
//   Target 3 [M3]: Large 60-node / 140-edge Korean Ontology Map V2 layout repulsion fix (0 label-label &
//                  0 label-dot overlaps), WeakMap layout cache + in-place mutation invalidation,
//                  EGDeskSurfaceOntology cached beginDrag SVG scale (0 gBCR on pointermove),
//                  in-place live search patching (0 stage wipes, focused input kept alive),
//                  idempotent re-render guard, and ontologyFitCardWidthToViewport redundant write skip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultAppDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetRoot = path.resolve(process.env.EGDESK_PERF_WAVE2_TARGET_ROOT || defaultAppDir);

const surfacePath = path.join(targetRoot, 'overlay/JS/eg-desk-surface.uc.js');
const agentOnPath = path.join(targetRoot, 'overlay/resources/EGDeskAgentOn.sys.mjs');
const cardChromePath = path.join(targetRoot, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs');
const mapV2Path = path.join(targetRoot, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
const surfaceOntoPath = path.join(targetRoot, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const chatHistoryPath = path.join(targetRoot, 'overlay/resources/EGDeskChatHistoryView.sys.mjs');

const cacheBust = `?t=${Date.now()}`;
const surfaceJs = readFileSync(surfacePath, 'utf8').replace(/\r\n/g, '\n');
const AgentOn = await import(`${pathToFileURL(agentOnPath).href}${cacheBust}`);
const CardChromeLayer = await import(`${pathToFileURL(cardChromePath).href}${cacheBust}`);
const MapV2 = await import(`${pathToFileURL(mapV2Path).href}${cacheBust}`);
const SurfaceOntology = await import(`${pathToFileURL(surfaceOntoPath).href}${cacheBust}`);
const ChatHistoryView = await import(`${pathToFileURL(chatHistoryPath).href}${cacheBust}`);

function extractTopLevelFunction(src, name) {
  const re = new RegExp(`^  (?:async )?function ${name}\\(`, 'm');
  const m = re.exec(src);
  assert.ok(m, `function ${name} found in ${surfacePath}`);
  const start = m.index;
  const openParen = src.indexOf('(', start);
  let pDepth = 0;
  let closeParen = openParen;
  for (let i = openParen; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { closeParen = i; break; }
    }
  }
  const openBrace = src.indexOf('{', closeParen);
  return extractBalancedBlock(src, start, openBrace);
}

function extractBalancedBlock(src, sliceStart, openBrace) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (inSingle) { if (ch === '\\') i += 1; else if (ch === '\'') inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') i += 1; else if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') i += 1; else if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(sliceStart, i + 1);
    }
  }
  throw new Error(`Unclosed brace block starting at ${openBrace}`);
}

function build60NodeKoreanGraph() {
  const nowIso = '2026-12-16T01:00:00.000Z';
  const pastIso = '2026-12-02T01:00:00.000Z';
  const futureResetIso = '2026-12-16T05:25:00.000Z';
  const subjectDefs = [
    ['subj-hub-01', '결제 엔진 아키텍처', 'mixed'],
    ['subj-02', '한국어 IME 입력기', 'virtual'],
    ['subj-03', '캔버스 렌더 파이프라인', 'virtual'],
    ['subj-04', '온톨로지 그래프 엔진', 'virtual'],
    ['subj-05', '세션 복원 프로토콜', 'virtual'],
    ['subj-06', '카드 크롬 동기화 계층', 'virtual'],
    ['subj-07', '터미널 PTY 브리지', 'physical'],
    ['subj-08', '로컬 파일 감시 데몬', 'physical'],
    ['subj-09', '결제 엔진 아키텍처 정리', 'virtual'],
    ['subj-10', '보안 권한 승인 게이트', 'virtual'],
    ['subj-11', '마그네틱 커넥터 라우터', 'virtual'],
    ['subj-12', '사이드 도크 레이아웃', 'virtual'],
    ['subj-13', '시각 브리프 컴파일러', 'virtual'],
    ['subj-14', '보드 전환 격리 저장소', 'virtual'],
    ['subj-15', '메모 질문 연동 허브', 'virtual'],
    ['subj-16', '브라우저 원격 제어기', 'physical'],
    ['subj-17', '오디오 녹음 타임라인', 'physical'],
    ['subj-18', 'GPU 합성 레이어 캐시', 'physical'],
    ['subj-19', '에이전트 현장 배지', 'virtual'],
    ['subj-20', '자동 메모리 추출기', 'virtual'],
    ['subj-21', '충돌 판정 규칙 엔진', 'virtual'],
    ['subj-22', '프레임 예산 모니터', 'physical'],
    ['subj-23', '다중 계정 격리 정책', 'virtual'],
    ['subj-24', '단축키 포커스 라우팅', 'virtual'],
    ['subj-25', '마크다운 리치 텍스트 파서', 'virtual'],
    ['subj-26', '지식 위키 인덱서', 'virtual'],
    ['subj-27', '실행 활동 감사 로그', 'virtual'],
    ['subj-28', '스크롤 레일 동기화기', 'virtual'],
    ['subj-29', '미니맵 뷰포트 투영', 'virtual'],
    ['subj-30', '창 최소화 타일 관리자', 'virtual'],
    ['subj-31', '비동기 SSE 이벤트 버스', 'virtual'],
    ['subj-32', '워크스페이스 프로젝트 바인더', 'physical'],
    ['subj-33', '오클루전 클립패스 계산기', 'virtual'],
    ['subj-34', '시맨틱 줌 단계 제어', 'virtual'],
    ['subj-35', '문서 인용 출처 추적기', 'virtual'],
    ['subj-36', '로컬 스토리지 백업 데몬', 'physical'],
  ];
  const nodes = [];
  const edges = [];
  const membrainLog = [];
  for (let i = 0; i < subjectDefs.length; i += 1) {
    const [id, label, layer] = subjectDefs[i];
    nodes.push({
      id, type: 'world_subject', label, layer,
      summary: `${label}의 핵심 설계 원칙, 성능 예산 및 의존성 그래프 요약`,
      ...(id === 'subj-09' ? { aliases: ['결제 엔진 아키텍처'] } : {}),
    });
    membrainLog.push({
      changeId: `chg-subj-${i + 1}`, kind: 'membrain_record',
      at: i === 0 ? nowIso : pastIso,
      conversationId: i % 2 === 0 ? 'conv-perf-wave2' : 'conv-arch-review',
      roomName: i % 2 === 0 ? '성능 핫패스 검증방' : '아키텍처 검토방',
      subjectId: id, about: label, reason: `${label} 핵심 개념 등록`,
      added: [{ collection: 'nodes', key: id, record: { id, label, type: 'world_subject' } }],
    });
  }
  const hubFactsAndParts = [
    { id: 'part-hub-01', type: 'world_part', label: '승인 파이프라인 게이트', layer: 'virtual', subjectId: 'subj-hub-01' },
    { id: 'part-hub-02', type: 'world_part', label: '로컬 HSM 서명 모듈', layer: 'physical', subjectId: 'subj-hub-01' },
    { id: 'part-hub-03', type: 'world_part', label: '재시도 멱등성 원장', layer: 'virtual', subjectId: 'subj-hub-01' },
    { id: 'fact-hub-01', type: 'fact', label: '승인 응답 예산', value: '승인 응답 16ms 이내 유지', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-hub-01', humanDecision: true },
    { id: 'fact-hub-02', type: 'fact', label: '배치 정산 주기', value: '매일 새벽 2시 자동 정산', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-hub-01' },
    { id: 'fact-hub-03', type: 'fact', label: '배치 정산 주기 충돌', value: '매시간 실시간 정산 전환', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-hub-01' },
    { id: 'fact-hub-04', type: 'fact', label: '분산 락 타임아웃', value: '분산 락 최대 대기 3초 제한', timeSlice: 'present', layer: 'physical', subjectId: 'subj-hub-01' },
    { id: 'fact-hub-05', type: 'fact', label: '구 정산 프로토콜', value: 'CSV 수동 정산 방식 사용', timeSlice: 'past', layer: 'virtual', subjectId: 'subj-hub-01', supersededBy: 'fact-hub-02' },
    { id: 'fact-hub-06', type: 'fact', label: '차기 멀티리전 계획', value: '도쿄 리전 액티브-액티브 확장', timeSlice: 'future', layer: 'physical', subjectId: 'subj-hub-01' },
    { id: 'fact-hub-07', type: 'fact', label: '결제 감사 로그 보존', value: '암호화 감사 로그 5년 보관', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-hub-01' },
  ];
  const peerFacts = [
    { id: 'fact-peer-01', type: 'fact', label: 'IME 조합 보호', value: '한글 조합 중 DOM 재구축 금지', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-02' },
    { id: 'fact-peer-02', type: 'fact', label: '60FPS 프레임 예산', value: '드래그/팬 프레임 16.7ms 이내', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-03' },
    { id: 'fact-peer-03', type: 'fact', label: '위성 알약 충돌 회피', value: '밀집 허브 이중 궤도 배치 적용', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-04' },
    { id: 'fact-peer-04', type: 'fact', label: '동일 프레임 크롬 바', value: 'pre-rAF 0px 산술 동기화 보장', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-06' },
    { id: 'fact-peer-05', type: 'fact', label: 'PTY 출력 버퍼링', value: '고빈도 스트림 중 터미널 연결 유지', timeSlice: 'present', layer: 'physical', subjectId: 'subj-07' },
    { id: 'fact-peer-06', type: 'fact', label: '커넥터 3단계 동기화', value: '읽기-계산-쓰기 분리로 리플로우 제거', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-11' },
    { id: 'fact-peer-07', type: 'fact', label: '보드 전환 일괄 갱신', value: '복원 루프 종료 후 커넥터 1회 동기화', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-14' },
    { id: 'fact-peer-08', type: 'fact', label: '대화 생명주기 증분 갱신', value: '완료 전이 시 기존 히스토리 DOM 재사용', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-25' },
    { id: 'fact-peer-09', type: 'fact', label: 'SSE 델타 배칭', value: 'message.delta rAF 1회 병합 렌더', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-31' },
    { id: 'fact-peer-10', type: 'fact', label: '오클루전 캐시 무효화', value: '순수 팬 프레임 가림 계산 재사용', timeSlice: 'present', layer: 'virtual', subjectId: 'subj-33' },
  ];
  for (const item of [...hubFactsAndParts, ...peerFacts]) {
    nodes.push(item);
    membrainLog.push({
      changeId: `chg-${item.id}`, kind: 'membrain_record', at: nowIso,
      conversationId: 'conv-perf-wave2', roomName: '성능 핫패스 검증방',
      subjectId: item.subjectId, about: item.label, reason: item.value || item.label,
      added: [{ collection: 'nodes', key: item.id, record: { id: item.id, label: item.label, type: item.type } }],
      evidence: [{ turnId: `turn-${item.id}`, quote: item.value || item.label }],
    });
  }
  const resourceNodes = [
    { id: 'res-macbook-m3', type: 'hardware_resource', ephemeralResourceProjection: true, resourceKind: 'machine', label: '개발용 맥북 프로 M3', layer: 'physical', metrics: { cpuPct: 24, ramUsedGb: 18.4, ramTotalGb: 36, diskFreeGb: 128 }, summary: 'CPU 24% · 메모리 18.4/36GB · 정상 가동 중' },
    { id: 'res-quota-codex', type: 'resource', ephemeralResourceProjection: true, resourceKind: 'quota', label: 'Codex 주간 한도', layer: 'virtual', remainingPct: 76, resetsAt: futureResetIso, summary: '잔여 76% · 4시간 뒤 초기화' },
    { id: 'res-quota-claude', type: 'resource', ephemeralResourceProjection: true, resourceKind: 'quota', label: 'Claude 세션 한도', layer: 'virtual', remainingPct: 62, resetsAt: futureResetIso, summary: '잔여 62% · 안정 범위' },
    { id: 'res-quota-api', type: 'resource', ephemeralResourceProjection: true, resourceKind: 'quota', label: '로컬 GPU 추론 슬롯', layer: 'physical', remainingPct: 88, resetsAt: futureResetIso, summary: '잔여 88% · 대기열 없음' },
  ];
  for (const rn of resourceNodes) nodes.push(rn);
  const seen = new Set();
  const pushEdge = (source, target, relation) => {
    const key = `${relation}:${source}->${target}`;
    if (source === target || seen.has(key)) return;
    seen.add(key);
    edges.push({ id: `e-${edges.length + 1}`, source, target, relation });
  };
  pushEdge('fact-hub-01', 'part-hub-01', 'includes-part');
  pushEdge('fact-hub-04', 'part-hub-02', 'includes-part');
  pushEdge('fact-hub-02', 'part-hub-03', 'includes-part');
  pushEdge('fact-hub-02', 'fact-hub-03', 'contradicts');
  const subjIds = subjectDefs.map((d) => d[0]);
  for (let i = 1; i <= 10; i += 1) pushEdge(subjIds[0], subjIds[i], i % 2 === 0 ? 'depends_on' : 'related_to');
  for (let stride = 1; stride <= 11 && edges.length < 140; stride += 1) {
    for (let i = 0; i < subjIds.length && edges.length < 140; i += 1) {
      pushEdge(subjIds[i], subjIds[(i + stride) % subjIds.length], (i + stride) % 3 === 0 ? 'depends_on' : 'related_to');
    }
  }
  return {
    schemaVersion: 3, version: 2, mapV2: true, windowLog: true, generatedAt: nowIso,
    nodes, edges, snapshots: [], occurrences: [], referenceEdges: [], membrainLog,
  };
}

// ============================================================================
// T1a [M1]: Lifecycle emit metadata, onsite badge dedupe & edge-trace dedupe
// ============================================================================
test('T1a [M1]: emit() propagates _lifecycleEmitMeta (with flushedDeltaIds), agentOnsiteSyncCardWithRun avoids double inset sync without outer leak, and EGDeskAgentOn.setEdgeTrace skips redundant onEdgeChange', () => {
  // 1) EGDeskAgentOn.setEdgeTrace dedupe on repeated identical working syncs
  let edgeChanges = 0;
  let updates = 0;
  const fakeCard = {
    id: 'card-chat-wave2',
    isConnected: true,
    children: [],
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild(node) { node.parentNode = this; this.children.push(node); return node; },
  };
  const makeNode = () => ({
    attrs: new Map(),
    classList: { contains: (c) => c === AgentOn.AGENT_ONSITE_CLASS },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    },
  });
  const onsite = AgentOn.createOnsitePresence({
    isOn: () => true,
    setTimer: () => 1,
    clearTimer: () => {},
    face: (_av, name) => ({ text: name[0], photo: null, toneClass: '' }),
    make: makeNode,
    update: () => { updates += 1; },
    onEdgeChange: () => { edgeChanges += 1; },
  });
  const workingFact = AgentOn.onsiteCardFact('chat', { state: 'working', name: 'Codex', agentKey: 'codex', connected: true });
  for (let i = 0; i < 20; i += 1) {
    assert.equal(onsite.sync(fakeCard, workingFact), true);
  }
  assert.equal(edgeChanges, 1, '20 identical working syncs must fire onEdgeChange ONLY once (not 20 times)');
  const doneFact = AgentOn.onsiteCardFact('chat', { state: 'done', name: 'Codex', agentKey: 'codex', connected: true });
  assert.equal(onsite.sync(fakeCard, doneFact), true);
  assert.equal(edgeChanges, 2, 'transition working -> done must still notify onEdgeChange');

  // 2) agentOnsiteSyncCardWithRun standalone (no outer agentOnsiteSyncingCard leak) + single inset sync
  const syncFnSrc = extractTopLevelFunction(surfaceJs, 'agentOnsiteSyncCardWithRun');
  const controllerIdx = surfaceJs.indexOf('function agentOnsiteController()');
  assert.ok(controllerIdx > 0, 'agentOnsiteController found');
  const controllerSrc = extractTopLevelFunction(surfaceJs, 'agentOnsiteController');
  assert.ok(
    controllerSrc.includes('_egdOnsiteSyncingBadge') && syncFnSrc.includes('_egdOnsiteSyncingBadge'),
    'agentOnsiteController update & agentOnsiteSyncCardWithRun coordinate via card._egdOnsiteSyncingBadge (no outer global)',
  );
  let insetCalls = 0;
  const markEl = {
    parentNode: null,
    hidden: false,
    textContent: 'Codex · 작업 중',
    classList: { contains: (c) => c === AgentOn.AGENT_ONSITE_CLASS },
    getAttribute: (k) => (k === AgentOn.AGENT_ONSITE_STATE_ATTR ? 'working' : null),
  };
  const cardForInset = {
    id: 'card-chat-1',
    style: { left: '60px', top: '74px' },
    children: [markEl],
    querySelector: () => markEl,
  };
  markEl.parentNode = cardForInset;
  const syncCardFn = runInNewContext(`(${syncFnSrc})`, {
    AgentOn,
    window: { innerWidth: 1280, innerHeight: 720 },
    state: { pan: { x: 0, y: 0 }, zoom: 1 },
    agentOnsiteController: () => ({
      sync(card) {
        // Simulates update(node, payload) callback firing synchronously inside ctrl.sync
        if (markEl.parentNode && !markEl.parentNode._egdOnsiteSyncingBadge) insetCalls += 1;
        return card === cardForInset;
      },
    }),
    agentOnsiteSyncBadgeInset: () => { insetCalls += 1; },
    agentOnsiteBindCardRun: () => {},
    agentOnsiteUnbindCardRun: () => {},
  });
  assert.equal(syncCardFn(cardForInset, { state: AgentOn.AGENT_ONSITE_STATES.working }, 'run-1'), true);
  assert.equal(insetCalls, 1, 'first sync calls agentOnsiteSyncBadgeInset exactly once (not twice via update + post-sync)');
  assert.equal(cardForInset._egdOnsiteSyncingBadge, undefined, '_egdOnsiteSyncingBadge cleaned up in finally');
  assert.equal(syncCardFn(cardForInset, { state: AgentOn.AGENT_ONSITE_STATES.working }, 'run-1'), true);
  assert.equal(insetCalls, 1, 'unchanged repeated sync skips redundant agentOnsiteSyncBadgeInset');

  // 3) emit() + chat.event _activeLifecycleEvent -> _lifecycleEmitMeta propagation with flushedDeltaIds
  const emitMatch = surfaceJs.match(/^    const emit = \(\) => \{[\s\S]*?^    \};/m);
  assert.ok(emitMatch, 'emit() extracted');
  const chatEventStart = surfaceJs.indexOf("case 'chat.event': {");
  const chatEventEnd = surfaceJs.indexOf("case 'auth-status':", chatEventStart);
  const chatEventBlock = surfaceJs.slice(chatEventStart, chatEventEnd);
  assert.ok(chatEventBlock.includes('if (run) { syncProtocolRun(run); emit(); }'), 'static pin preserved');
  assert.ok(chatEventBlock.includes('_activeLifecycleEvent'), 'chat.event tags _activeLifecycleEvent');

  const rafQueue = [];
  const cancelledRafs = [];
  let nextRafId = 1;
  const state = { codex: { threads: [{ id: 't1', messages: [] }] } };
  const listeners = new Set();
  const seenMeta = [];
  listeners.add((codex) => {
    seenMeta.push({
      delta: codex._deltaEmitBatch ? [...codex._deltaEmitBatch.messageIds] : null,
      lifecycle: codex._lifecycleEmitMeta ? {
        eventName: codex._lifecycleEmitMeta.eventName,
        messageId: codex._lifecycleEmitMeta.messageId,
        flushedDeltaIds: [...(codex._lifecycleEmitMeta.flushedDeltaIds || [])],
      } : null,
    });
  });
  const emitFn = runInNewContext(`${emitMatch[0]}; emit;`, {
    window: {
      requestAnimationFrame(fn) { const id = nextRafId++; rafQueue.push({ id, fn }); return id; },
      cancelAnimationFrame(id) { cancelledRafs.push(id); const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
      addEventListener() {},
    },
    document: { getElementById: () => null },
    state,
    listeners,
    normalizeThreads() {},
    syncOpenConversation() {},
    memoReadWatches: new Map(),
    observeMemoReadWatch() {},
    taskAnswers: null,
    renderCodexActivityPanel() {},
    refreshFileCardAgentBadges() {},
    scheduleDeskSessionSave() {},
    TAG: '[test]',
    console,
  });

  // Queue pending delta rAF first
  state.codex._activeDeltaEvent = { eventName: 'message.delta', messageId: 'm-live-1', runId: 'r1', run: { localThreadId: 't1' } };
  emitFn();
  assert.equal(rafQueue.length, 1, 'delta queued in rAF');
  assert.equal(seenMeta.length, 0, 'delta deferred');

  // Fire message.completed immediately before rAF -> must cancel delta rAF and carry flushedDeltaIds!
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm-live-1', runId: 'r1', run: { localThreadId: 't1' } };
  emitFn();
  assert.equal(rafQueue.length, 0, 'pending delta rAF cancelled on lifecycle event');
  assert.equal(cancelledRafs.length, 1, 'cancelAnimationFrame invoked');
  assert.equal(seenMeta.length, 1, 'lifecycle event rendered synchronously');
  assert.deepEqual(seenMeta[0].lifecycle, {
    eventName: 'message.completed',
    messageId: 'm-live-1',
    flushedDeltaIds: ['m-live-1'],
  }, 'lifecycle listener receives eventName + flushedDeltaIds');
  assert.equal(state.codex._lifecycleEmitMeta, null, '_lifecycleEmitMeta cleared after emit');
});

// ============================================================================
// T1b [M1]: mountCodexHUD incremental lifecycle patch & rAF scroll-pin fix
// ============================================================================
test('T1b [M1]: planIncrementalLifecycle + tail commit preserve historic rows (0 wipes), pin bottom across 32px clientHeight shrink via rAF pinIntent, keep 새 메시지 when scrolled up, and fall back safely', () => {
  // Verify critical static pins are intact and zero duplication occurred
  assert.equal(
    (surfaceJs.match(/joinAnswerChipRow\(messageStack, resultRow, briefingControl/g) || []).length,
    1,
    'joinAnswerChipRow callsite must remain single-instance',
  );
  assert.equal(
    (surfaceJs.match(/chatWaitSync\(body, run\)/g) || []).length,
    1,
    'chatWaitSync(body, run) must remain single-instance',
  );

  const planStart = surfaceJs.indexOf('const planIncrementalLifecycle = () => {');
  assert.ok(planStart > 0, 'planIncrementalLifecycle exists in mountCodexHUD');
  const planBrace = surfaceJs.indexOf('{', planStart);
  const planSrc = extractBalancedBlock(surfaceJs, planStart, planBrace);

  const commitMarker = '        if (lifecyclePatch) {\n          const { liveMsgEl, convEl, statusRow,';
  const commitStart = surfaceJs.indexOf(commitMarker);
  assert.ok(commitStart > 0, 'lifecyclePatch commit block exists in mountCodexHUD');
  const commitBrace = surfaceJs.indexOf('{', commitStart);
  const commitSrc = extractBalancedBlock(surfaceJs, commitStart, commitBrace);
  assert.ok(commitSrc.includes('pendingMessageScroll = pinIntent'), 'lifecyclePatch schedules rAF pinIntent for bottom scroll resilience');

  // Build realistic mock DOM with 25 historic chat rows
  class MiniNode {
    constructor(tag, opts = {}, ...kids) {
      this.tagName = String(tag).toUpperCase();
      this.className = opts.class || '';
      this.dataset = { ...(opts.data || {}) };
      this.children = [];
      this.parentNode = null;
      this.isConnected = true;
      this.scrollTop = 0;
      this.scrollHeight = 1000;
      this.clientHeight = 400;
      this.disabled = Boolean(opts.disabled);
      this.value = opts.value || '';
      this.textContent = '';
      for (const k of kids) {
        if (typeof k === 'string') this.textContent += k;
        else if (k) this.appendChild(k);
      }
    }
    get firstChild() { return this.children[0] || null; }
    get classList() {
      const self = this;
      return {
        contains: (c) => self.className.split(/\s+/).includes(c),
        add: (c) => { if (!self.className.split(/\s+/).includes(c)) self.className = `${self.className} ${c}`.trim(); },
      };
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    replaceChild(next, prev) {
      const idx = this.children.indexOf(prev);
      if (idx >= 0) {
        prev.parentNode = null;
        next.parentNode = this;
        this.children[idx] = next;
      }
      return prev;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
    _matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        const m = part.match(/^\[data-testid="([^"]+)"\]$/);
        if (m) return this.dataset.testid === m[1];
        return false;
      });
    }
    querySelector(sel) {
      for (const c of this.children) {
        if (c._matches?.(sel)) return c;
        const found = c.querySelector?.(sel);
        if (found) return found;
      }
      return null;
    }
  }

  const body = new MiniNode('div', { class: 'egd-chat-card-body' });
  const convEl = new MiniNode('div', { class: 'egd-codex-conversation-pane' });
  const liveMsgEl = new MiniNode('div', { class: 'egd-codex-messages', data: { threadId: 't-wave2', lastAnswerId: 'hist-25', lastUserMessageId: 'hist-24' } });
  const statusRow = new MiniNode('div', { data: { testid: 'chat-run-status', status: 'idle' } });
  const actionsWrap = new MiniNode('div', { class: 'egd-codex-compose-actions' });
  const liveInput = new MiniNode('textarea', { class: 'egd-codex-input', value: '' });
  const liveSend = new MiniNode('button', { data: { testid: 'chat-send' } });
  actionsWrap.appendChild(liveSend);
  convEl.appendChild(liveMsgEl);
  convEl.appendChild(statusRow);
  convEl.appendChild(actionsWrap);
  convEl.appendChild(liveInput);
  body.appendChild(convEl);

  const historicMessages = [];
  const historicRowRefs = [];
  for (let i = 1; i <= 25; i += 1) {
    const id = `hist-${i}`;
    historicMessages.push({
      id, role: i % 2 === 1 ? 'user' : 'assistant', status: 'completed',
      content: `히스토리 메시지 #${i}`, createdAt: 1700000000000 + i * 1000,
    });
    const row = new MiniNode('div', { class: 'egd-codex-message-row', data: { testid: 'chat-message', messageId: id } });
    row.appendChild(new MiniNode('div', { class: 'egd-codex-bubble' }));
    liveMsgEl.appendChild(row);
    historicRowRefs.push(row);
  }
  // Start at bottom: scrollHeight=2400, clientHeight=400, scrollTop=2000
  liveMsgEl.scrollHeight = 2400;
  liveMsgEl.clientHeight = 400;
  liveMsgEl.scrollTop = 2000;

  let pendingMessageScroll = null;
  let newMessageNotice = null;
  let afterRenderCalls = 0;
  const rafs = [];
  const thread = { id: 't-wave2', type: 'dm', messages: [...historicMessages] };
  let activeRun = { runId: 'r-1', status: 'running', localThreadId: 't-wave2' };

  const runPlanner = (lifecycleMeta, codexOverrides = {}) => {
    const codex = {
      threads: [thread],
      activeThreadId: thread.id,
      hudView: 'conversation',
      connected: true,
      chatProtocol: { requests: {} },
      ...codexOverrides,
    };
    const sandbox = {
      codex,
      lifecycleMeta,
      body,
      pendingMessageScroll,
      ChatHistoryView,
      getCodexThreadById: (c, id) => c.threads.find((t) => t.id === id) || null,
      normalizeHudView: (v) => v || 'list',
      ChatState: {
        nativeBindingHeld: () => false,
        taskBoardSummary: (tb) => ({ total: Array.isArray(tb) ? tb.length : 0 }),
        requestBelongsToThread: () => false,
        runRateLimitNotice: () => null,
        pendingUserInputCount: () => 0,
        computerUseView: () => null,
        subAgentSummary: () => ({ blocked: false, rows: [] }),
        displayRunKey: (x) => x?.runId || '',
        awaitResumeMessageView: () => null,
        systemNoticeMessageView: () => null,
      },
      ChatStatusView: { resultScope: () => null },
      codexCurrentRun: () => activeRun,
      formatMessageTime: () => '오전 9:37',
      runProjectTalkAsking: () => false,
    };
    return runInNewContext(`${planSrc}; planIncrementalLifecycle();`, sandbox);
  };

  const runCommit = (lifecyclePatch, freshMessagesEl, freshStatusStatus) => {
    const conversation = new MiniNode('div');
    conversation.appendChild(new MiniNode('div', { data: { testid: 'chat-run-status', status: freshStatusStatus } }));
    const sandbox = {
      lifecyclePatch,
      messages: freshMessagesEl,
      conversation,
      body,
      activeThread: thread,
      run: activeRun,
      codex: { connected: true, authStatus: { isLoggedIn: true }, isSending: false },
      activeEngine: { ready: true, reason: '' },
      pendingMessageScroll,
      newMessageNotice,
      ChatState: {
        isRunBusy: (r) => r?.status === 'running',
        canResumeNativeThread: () => true,
        normalizeRequestProjectTarget: () => {},
      },
      ChatHistoryView,
      CHAT_REQUEST_PROJECT_INVALID: 'invalid',
      chatRoomProjectSendBlock: () => '',
      codexMessageAuthorLabel: (m) => m.role,
      codexBridge: { interrupt() {} },
      el: (tag, opts, ...kids) => new MiniNode(tag, opts, ...kids),
      buildCodexNewMessageButton: () => new MiniNode('div', { class: 'egd-codex-new-message-dock' }, '새 메시지'),
      taskAnswerReveal: { afterRender: () => { afterRenderCalls += 1; } },
      requestAnimationFrame: (fn) => { rafs.push(fn); return rafs.length; },
    };
    const res = runInNewContext(
      `(() => { ${commitSrc} })(); ({ pendingMessageScroll, newMessageNotice });`,
      sandbox,
    );
    pendingMessageScroll = res.pendingMessageScroll;
    newMessageNotice = res.newMessageNotice;
  };

  // Cycle 1: run.started -> 0 historic rows rebuilt, working row added, stop button added, rAF pinIntent heals 32px inset shrink!
  const plan1 = runPlanner({ eventName: 'run.started', run: activeRun });
  assert.ok(plan1 && !plan1.noopOtherThread, 'run.started hits incremental fast-path');
  assert.equal(plan1.startRawIdx, 25, 'run.started skips all 25 historic messages');
  assert.equal(plan1.replaceRows.length, 0);
  assert.equal(plan1.wasAtBottom, true);

  const fresh1 = new MiniNode('div', { data: { lastAnswerId: 'hist-25', lastUserMessageId: 'hist-24' } });
  fresh1.appendChild(new MiniNode('div', { class: 'egd-codex-working-row', data: { testid: 'chat-agent-working' } }));
  liveMsgEl.scrollHeight = 2440;
  runCommit(plan1, fresh1, 'running');
  assert.equal(body.querySelector('[data-testid="chat-stop"]') != null, true, 'stop button added on run.started');
  assert.equal(liveMsgEl.querySelector('[data-testid="chat-agent-working"]') != null, true, 'working row appended');
  // Simulate agentOnsiteSyncBadgeInset setting margin-top: 32px right after render (clientHeight shrinks 400 -> 368!)
  liveMsgEl.scrollTop = liveMsgEl.scrollHeight - 400; // 2040 (clamped before shrink)
  liveMsgEl.clientHeight = 368; // shrunk by 32px -> scrollDist = 2440 - 2040 - 368 = 32px (> 24px slack!)
  assert.equal(ChatHistoryView.atLogBottom(liveMsgEl), false, 'without rAF pinIntent, 32px inset shrink would break atLogBottom');
  assert.equal(rafs.length, 1, 'rAF pinIntent scheduled');
  // Flush rAF pinIntent -> re-pins to bottom!
  rafs.shift()();
  assert.equal(liveMsgEl.scrollTop, liveMsgEl.scrollHeight, 'rAF pinIntent re-pins scrollTop to scrollHeight after inset shrink');
  liveMsgEl.scrollTop = liveMsgEl.scrollHeight - liveMsgEl.clientHeight; // browser clamps to max scrollTop (2072)
  assert.equal(ChatHistoryView.atLogBottom(liveMsgEl), true, 'atLogBottom restored to true after rAF pinIntent');

  // Cycle 2: message.started -> appends 1 new row while keeping all 25 historic DOM nodes identical by reference!
  thread.messages.push({ id: 'live-1', role: 'assistant', status: 'streaming', content: '### 실시간 응답 #1', runId: 'r-1', createdAt: 1700000030000 });
  const plan2 = runPlanner({ eventName: 'message.started', messageId: 'live-1', run: activeRun });
  assert.ok(plan2, 'message.started hits incremental fast-path');
  assert.equal(plan2.startRawIdx, 25, 'only new index 25 is built');
  const fresh2 = new MiniNode('div', { data: { lastAnswerId: 'live-1', lastUserMessageId: 'hist-24' } });
  fresh2.appendChild(new MiniNode('div', { class: 'egd-codex-message-row', data: { testid: 'chat-message', messageId: 'live-1' } }));
  liveMsgEl.scrollHeight = 2640;
  runCommit(plan2, fresh2, 'running');
  for (let i = 0; i < 25; i += 1) {
    assert.equal(liveMsgEl.children[i], historicRowRefs[i], `historic row #${i + 1} DOM node preserved by identity`);
  }
  assert.equal(liveMsgEl.children[25]?.dataset?.messageId, 'live-1', 'new streaming message appended at tail');

  // Cycle 3: run.completed when user scrolled UP -> keeps scroll position & renders '새 메시지' dock
  liveMsgEl.scrollTop = 200; // user scrolled far above bottom
  pendingMessageScroll = null;
  activeRun = { runId: 'r-1', status: 'completed', localThreadId: 't-wave2' };
  thread.messages[25] = { ...thread.messages[25], status: 'completed', content: '최종 완료 응답' };
  const plan3 = runPlanner({ eventName: 'run.completed', run: activeRun, flushedDeltaIds: new Set(['live-1']) });
  assert.ok(plan3, 'run.completed hits incremental fast-path');
  assert.equal(plan3.wasAtBottom, false, 'detects user scrolled up');
  assert.equal(plan3.replaceRows.length, 1, 'replaces ONLY the completed tail row');
  const fresh3 = new MiniNode('div', { data: { lastAnswerId: 'live-1-final', lastUserMessageId: 'hist-24' } });
  fresh3.appendChild(new MiniNode('div', { class: 'egd-codex-message-row', data: { testid: 'chat-message', messageId: 'live-1' } }));
  runCommit(plan3, fresh3, 'completed');
  assert.equal(liveMsgEl.scrollTop, 200, 'scrollTop NOT hijacked when reading history above');
  assert.equal(liveMsgEl.querySelector('.egd-codex-new-message-dock') != null, true, '새 메시지 dock shown when reading above');
  assert.equal(body.querySelector('[data-testid="chat-stop"]'), null, 'stop button removed on run.completed');
  assert.equal(afterRenderCalls, 3);

  // Safety fallback checks -> MUST return null so full rebuild runs
  assert.equal(runPlanner({ eventName: 'run.started', run: activeRun }, { error: 'bridge error' }), null, 'falls back on codex.error');
  assert.equal(runPlanner({ eventName: 'run.started', run: activeRun }, { taskBoard: [{ id: 'tb-1' }] }), null, 'falls back when taskBoard non-empty');
  thread.messages.pop(); // shrink messages below existingRows
  assert.equal(runPlanner({ eventName: 'run.completed', run: activeRun }), null, 'falls back when message list shrinks');
});

// ============================================================================
// T2 [M2]: Same-frame pre-rAF Layer-2 Chrome Bar alignment (0px dl/db/dw, 0 gBCR/gCS)
// ============================================================================
test('T2 [M2]: EGDeskCardChromeLayer aligns Layer-2 chrome bar synchronously pre-rAF on drag, SE resize, NW resize (1.0x & 0.78x) with 0 extra gBCR/gCS', () => {
  const byId = new Map();
  const winListeners = new Map();
  const rafQueue = [];
  let nextRaf = 1;
  let gbcrCount = 0;
  let gcsCount = 0;
  const camera = { pan: { x: 40, y: 60 }, zoom: 1 };

  class ChromeMiniEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this.listeners = new Map();
      this._id = '';
      this._classes = new Set();
      const self = this;
      this.classList = {
        add(...ns) { for (const n of ns) if (n) self._classes.add(n); },
        remove(...ns) { for (const n of ns) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
        toggle(n, f) { const on = f === undefined ? !self._classes.has(n) : !!f; if (on) self._classes.add(n); else self._classes.delete(n); return on; },
      };
    }
    get parentElement() { return this.parentNode; }
    get isConnected() { let c = this; while (c) { if (c === doc.documentElement) return true; c = c.parentNode; } return false; }
    get id() { return this._id; }
    set id(v) { if (this._id && byId.get(this._id) === this) byId.delete(this._id); this._id = String(v || ''); if (this._id) byId.set(this._id, this); }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'id') this.id = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(v); }
    removeAttribute(k) { this.attrs.delete(k); if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())]; }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    appendChild(child) { if (child.parentNode) child.remove(); child.parentNode = this; this.children.push(child); return child; }
    append(...kids) { for (const k of kids) if (k && typeof k === 'object') this.appendChild(k); }
    insertBefore(child, ref) { if (child.parentNode) child.remove(); child.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, child); else this.children.push(child); return child; }
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } this.parentNode = null; }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { const arr = this.listeners.get(t); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
    dispatchEvent(ev) {
      const e = { target: this, currentTarget: this, button: 0, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of (this.listeners.get(e.type) || []).slice()) fn(e);
      return true;
    }
    contains(n) { let c = n; while (c) { if (c === this) return true; c = c.parentNode; } return false; }
    closest(sel) { let c = this; while (c) { if (c._matches(sel)) return c; c = c.parentNode; } return null; }
    _matches(sel) {
      return String(sel || '').split(',').map((s) => s.trim()).filter(Boolean).some((s) => {
        if (s.startsWith(':scope > ')) s = s.slice(9);
        if (s.startsWith('#')) return this.id === s.slice(1);
        if (s.startsWith('.')) return this.classList.contains(s.slice(1));
        const m = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        if (m) { const val = this.getAttribute(m[1]); return m[2] === undefined ? val !== null : val === m[2]; }
        return this.tagName.toLowerCase() === s.toLowerCase();
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c._matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    getBoundingClientRect() {
      gbcrCount += 1;
      if (this.id === 'egd-canvas-viewport') return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
      if (this.classList.contains('egd-canvas-card')) {
        const l = camera.pan.x + (parseFloat(this.style.left) || 0) * camera.zoom;
        const t = camera.pan.y + (parseFloat(this.style.top) || 0) * camera.zoom;
        const w = (parseFloat(this.style.width) || 0) * camera.zoom;
        const h = (parseFloat(this.style.height) || 0) * camera.zoom;
        return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
      }
      return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
    }
  }

  const root = new ChromeMiniEl('html');
  root.classList.add('egd-design-virtual');
  const viewport = new ChromeMiniEl('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = new ChromeMiniEl('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const card = new ChromeMiniEl('section');
  card.id = 'card-browser-wave2';
  card.classList.add('egd-canvas-card', 'egd-browser-card');
  card.style.left = '120px';
  card.style.top = '140px';
  card.style.width = '480px';
  card.style.height = '360px';
  card.style.zIndex = '40020';
  const header = new ChromeMiniEl('div');
  header.classList.add('egd-card-header');
  const titleEl = new ChromeMiniEl('span');
  titleEl.classList.add('egd-card-title');
  titleEl.textContent = '기준 카드 #1';
  header.appendChild(titleEl);
  card.appendChild(header);
  layer.appendChild(card);

  const doc = {
    documentElement: root,
    activeElement: null,
    createElement: (tag) => new ChromeMiniEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame(fn) { const id = nextRaf++; rafQueue.push({ id, fn }); return id; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
    removeEventListener(t, fn) { const arr = winListeners.get(t); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatchWindow(ev) { for (const fn of (winListeners.get(ev.type) || []).slice()) fn({ preventDefault() {}, stopPropagation() {}, ...ev }); },
    getComputedStyle() { gcsCount += 1; return { display: 'flex', visibility: 'visible', opacity: '1', zIndex: '40020' }; },
    flushRaf() { const q = rafQueue.splice(0, rafQueue.length); for (const item of q) item.fn(16); },
  };

  const state = {
    pan: camera.pan,
    zoom: camera.zoom,
    activeEntityId: card.id,
    cardFullscreen: null,
    canvasSnapEnabled: false,
  };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
    focusCard: () => {},
  });
  ctrl.scheduleSync();
  win.flushRaf();

  const item = ctrl.getItemForCard(card.id);
  assert.ok(item, 'Layer-2 chrome item mounted');
  const bar = item.querySelector('.egd-card-chrome-bar');
  const dragTitle = bar?.querySelector('.egd-card-chrome-title');
  assert.ok(bar && dragTitle, 'Layer-2 chrome bar and drag title found');

  const readItemPos = (el) => {
    const tf = String(el.style.transform || '');
    const m = tf.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
    const left = m ? parseFloat(m[1]) : parseFloat(el.style.left);
    const top = m ? parseFloat(m[2]) : parseFloat(el.style.top);
    return { left, top, width: parseFloat(el.style.width), height: parseFloat(el.style.height) };
  };
  const expectedScreen = () => ({
    left: camera.pan.x + parseFloat(card.style.left) * camera.zoom,
    top: camera.pan.y + parseFloat(card.style.top) * camera.zoom,
    width: parseFloat(card.style.width) * camera.zoom,
    height: parseFloat(card.style.height) * camera.zoom,
  });

  // 1) Drag at 1.0x WITHOUT flushing rAF -> pre-rAF MUST already be aligned to 0px with 0 gBCR/gCS!
  const beforeDragLeft = parseFloat(card.style.left);
  const beforeDragTop = parseFloat(card.style.top);
  bar.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 200, target: dragTitle });
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 235, clientY: 248 });
  assert.equal(parseFloat(card.style.left), beforeDragLeft + 35, 'drag1x actually moved card left by +35px');
  assert.equal(parseFloat(card.style.top), beforeDragTop + 48, 'drag1x actually moved card top by +48px');
  assert.equal(gbcrCount, 0, 'drag1x mousemove must execute 0 extra gBCR');
  assert.equal(gcsCount, 0, 'drag1x mousemove must execute 0 extra gCS');
  let pos = readItemPos(item);
  let exp = expectedScreen();
  assert.ok(Math.abs(pos.left - exp.left) <= 0.1, `drag1x pre-rAF dl <= 0.1px (got ${pos.left} vs ${exp.left})`);
  assert.ok(Math.abs(pos.top - exp.top) <= 0.1, `drag1x pre-rAF db <= 0.1px (got ${pos.top} vs ${exp.top})`);
  win.dispatchWindow({ type: 'mouseup', clientX: 235, clientY: 248 });
  win.flushRaf();
  pos = readItemPos(item);
  assert.ok(Math.abs(pos.left - exp.left) <= 0.1 && Math.abs(pos.top - exp.top) <= 0.1, 'drag1x post-rAF remains flush');

  // 2) SE Resize at 1.0x WITHOUT flushing rAF -> pre-rAF width/height MUST align to 0px with 0 gBCR/gCS!
  const seHandle = item.querySelector('[data-resize-edge="se"]');
  assert.ok(seHandle, 'SE resize handle found');
  seHandle.dispatchEvent({ type: 'mousedown', button: 0, clientX: 600, clientY: 500, target: seHandle });
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 642, clientY: 531 });
  assert.equal(gbcrCount, 0, 'resizeSE mousemove must execute 0 extra gBCR');
  assert.equal(gcsCount, 0, 'resizeSE mousemove must execute 0 extra gCS');
  pos = readItemPos(item);
  exp = expectedScreen();
  assert.ok(Math.abs(pos.width - exp.width) <= 0.1, `resizeSE pre-rAF dw <= 0.1px (got ${pos.width} vs ${exp.width})`);
  assert.ok(Math.abs(pos.height - exp.height) <= 0.1, `resizeSE pre-rAF dh <= 0.1px (got ${pos.height} vs ${exp.height})`);
  win.dispatchWindow({ type: 'mouseup', clientX: 642, clientY: 531 });
  win.flushRaf();

  // 3) NW Resize at 1.0x WITHOUT flushing rAF -> pre-rAF left/top/width/height MUST all align!
  const nwHandle = item.querySelector('[data-resize-edge="nw"]');
  assert.ok(nwHandle, 'NW resize handle found');
  nwHandle.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 200, target: nwHandle });
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 175, clientY: 180 });
  assert.equal(gbcrCount, 0, 'resizeNW mousemove must execute 0 extra gBCR');
  assert.equal(gcsCount, 0, 'resizeNW mousemove must execute 0 extra gCS');
  pos = readItemPos(item);
  exp = expectedScreen();
  assert.ok(Math.abs(pos.left - exp.left) <= 0.1, `resizeNW pre-rAF dl <= 0.1px (got ${pos.left} vs ${exp.left})`);
  assert.ok(Math.abs(pos.top - exp.top) <= 0.1, `resizeNW pre-rAF db <= 0.1px (got ${pos.top} vs ${exp.top})`);
  assert.ok(Math.abs(pos.width - exp.width) <= 0.1, `resizeNW pre-rAF dw <= 0.1px (got ${pos.width} vs ${exp.width})`);
  win.dispatchWindow({ type: 'mouseup', clientX: 175, clientY: 180 });
  win.flushRaf();

  // 4) Zoomed (0.78x) Drag + SE Resize WITHOUT flushing rAF!
  camera.pan = { x: -42, y: 18 };
  camera.zoom = 0.78;
  state.pan = camera.pan;
  state.zoom = camera.zoom;
  ctrl.scheduleSync();
  win.flushRaf();

  const beforeZoomDragLeft = parseFloat(card.style.left);
  bar.dispatchEvent({ type: 'mousedown', button: 0, clientX: 220, clientY: 220, target: dragTitle });
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 266, clientY: 274 });
  assert.ok(Math.abs(parseFloat(card.style.left) - beforeZoomDragLeft) > 50, 'dragZoomed actually moved card in world coords');
  assert.equal(gbcrCount, 0, 'dragZoomed mousemove 0 gBCR');
  assert.equal(gcsCount, 0, 'dragZoomed mousemove 0 gCS');
  pos = readItemPos(item);
  exp = expectedScreen();
  assert.ok(Math.abs(pos.left - exp.left) <= 0.15, `dragZoomed pre-rAF dl <= 0.15px (got ${pos.left} vs ${exp.left})`);
  assert.ok(Math.abs(pos.top - exp.top) <= 0.15, `dragZoomed pre-rAF db <= 0.15px (got ${pos.top} vs ${exp.top})`);
  win.dispatchWindow({ type: 'mouseup', clientX: 266, clientY: 274 });
  win.flushRaf();

  seHandle.dispatchEvent({ type: 'mousedown', button: 0, clientX: 500, clientY: 450, target: seHandle });
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 538, clientY: 472 });
  assert.equal(gbcrCount, 0, 'resizeZoomed mousemove 0 gBCR');
  assert.equal(gcsCount, 0, 'resizeZoomed mousemove 0 gCS');
  pos = readItemPos(item);
  exp = expectedScreen();
  assert.ok(Math.abs(pos.width - exp.width) <= 0.15, `resizeZoomed pre-rAF dw <= 0.15px (got ${pos.width} vs ${exp.width})`);
  win.dispatchWindow({ type: 'mouseup', clientX: 538, clientY: 472 });
  ctrl.destroy();
});

// ============================================================================
// T3a [M3]: 60-node Korean Ontology Map V2 zero overlap + WeakMap layout cache
// ============================================================================
test('T3a [M3]: EGDeskOntologyMapV2 60-node Korean graph yields 0 label-label & 0 label-dot overlaps, hits WeakMap cache on repeat/search, and invalidates on in-place mutation', () => {
  const graph = build60NodeKoreanGraph();
  const world = MapV2.buildOntologyWorldModel(graph);
  const human = MapV2.buildOntologyHumanModel(graph, { world, focusedSubjectId: 'subj-hub-01' });
  const nowMs = Date.parse('2026-12-16T01:00:00.000Z');

  const t0 = performance.now();
  const vgm1 = MapV2.buildOntologyVisualGraphModel(graph, {
    hvm: human, focusedSubjectId: 'subj-hub-01', width: 920, height: 500, nowMs,
  });
  const firstMs = performance.now() - t0;

  // Verify 0 label-label and 0 label-dot overlaps using exact MapV2 label geometry
  const estimatePx = (text, fontSize) => {
    let w = 0;
    for (const ch of String(text || '')) {
      const code = ch.charCodeAt(0);
      if ((code >= 0x1100 && code <= 0x11FF) || (code >= 0x3000 && code <= 0x9FFF) || (code >= 0xAC00 && code <= 0xD7AF)) w += fontSize * 1.02;
      else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 37) w += fontSize * 0.78;
      else w += fontSize * 0.62;
    }
    return w;
  };
  const boxes = vgm1.nodes.map((n) => {
    const fs = n.kind === 'subject' ? 11.5 : (n.isLiveResource ? 11 : 10.5);
    const lw = estimatePx(n.shortLabel || n.label, fs);
    const lh = fs + 4;
    const dx = Number.isFinite(n.labelDx) ? n.labelDx : 0;
    const dy = MapV2.resolveOntologyGraphLabelY(n);
    const x1 = n.labelAnchor === 'start' ? n.x + dx : (n.labelAnchor === 'end' ? n.x + dx - lw : n.x + dx - lw / 2);
    const labelY = n.y + dy;
    return {
      id: n.id,
      dot: { x1: n.x - n.radius, y1: n.y - n.radius, x2: n.x + n.radius, y2: n.y + n.radius },
      lbl: { x1, y1: labelY - lh + 2, x2: x1 + lw, y2: labelY + 2 },
    };
  });
  let labelLabelOverlaps = 0;
  let labelDotOverlaps = 0;
  const overlapArea = (a, b) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (overlapArea(boxes[i].lbl, boxes[j].lbl) > 12) labelLabelOverlaps += 1;
    }
    for (let j = 0; j < boxes.length; j += 1) {
      if (i === j) continue;
      if (overlapArea(boxes[i].lbl, boxes[j].dot) > 12) labelDotOverlaps += 1;
    }
  }
  assert.equal(labelLabelOverlaps, 0, `60-node Korean graph must have 0 label-label overlaps (got ${labelLabelOverlaps})`);
  assert.equal(labelDotOverlaps, 0, `60-node Korean graph must have 0 label-dot overlaps (got ${labelDotOverlaps})`);

  // Verify WeakMap cache hit on repeated call
  const t1 = performance.now();
  const vgm2 = MapV2.buildOntologyVisualGraphModel(graph, {
    hvm: human, focusedSubjectId: 'subj-hub-01', width: 920, height: 500, nowMs,
  });
  const cachedMs = performance.now() - t1;
  assert.equal(vgm2.nodes.length, vgm1.nodes.length);
  assert.equal(vgm2.nodes[0].x, vgm1.nodes[0].x);
  assert.ok(cachedMs < Math.max(2.0, firstMs * 0.35), `cached visual graph call must hit WeakMap cache (first=${firstMs.toFixed(2)}ms, cached=${cachedMs.toFixed(2)}ms)`);

  // Verify in-place mutation cleanly invalidates WeakMap cache
  const targetNode = graph.nodes.find((n) => n.id === 'subj-02');
  targetNode.label = '한국어 IME 조합 엔진 V2';
  const worldMut = MapV2.buildOntologyWorldModel(graph);
  const humanMut = MapV2.buildOntologyHumanModel(graph, { world: worldMut, focusedSubjectId: 'subj-hub-01' });
  const vgmMut = MapV2.buildOntologyVisualGraphModel(graph, {
    hvm: humanMut, focusedSubjectId: 'subj-hub-01', width: 920, height: 500, nowMs,
  });
  const updatedVisualNode = vgmMut.nodes.find((n) => n.id === 'subj-02');
  assert.equal(updatedVisualNode?.label, '한국어 IME 조합 엔진 V2', 'in-place node label mutation must invalidate layout cache');
});

// ============================================================================
// T3b [M3]: EGDeskSurfaceOntology beginDrag SVG scale cache, in-place live search,
//           and idempotent re-render guard
// ============================================================================
test('T3b [M3]: EGDeskSurfaceOntology caches SVG scale on pan/node-drag (<=1 gBCR), patches live search in-place (0 stage wipes, keeps input), and skips idempotent re-renders', async (t) => {
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const graph = build60NodeKoreanGraph();

  let svgGbcrCount = 0;
  let stageWipes = 0;

  class ClassList {
    constructor(owner) { this.owner = owner; }
    _parts() { return String(this.owner.className || '').split(/\s+/).filter(Boolean); }
    contains(c) { return this._parts().includes(c); }
    add(...cs) { const s = new Set(this._parts()); cs.forEach((c) => c && s.add(c)); this.owner.className = [...s].join(' '); }
    remove(...cs) { const s = new Set(this._parts()); cs.forEach((c) => s.delete(c)); this.owner.className = [...s].join(' '); }
    toggle(c, force) { const on = force === undefined ? !this.contains(c) : !!force; if (on) this.add(c); else this.remove(c); return on; }
  }
  class OntoEl {
    constructor(tag, props = {}, children = []) {
      this.tagName = String(tag).toUpperCase();
      this.tag = String(tag).toLowerCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.className = '';
      this.classList = new ClassList(this);
      this.listeners = new Map();
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.clientWidth = 920;
      this.clientHeight = 500;
      this.hidden = false;
      this.isConnected = true;
      this.value = '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.ownerDocument = null;
      for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') this.className = String(v);
        else if (k === 'data') Object.assign(this.dataset, v);
        else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
        else if (k === 'value') this.value = String(v);
        else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
        else this.attrs[k] = v === true ? '' : String(v);
      }
      for (const c of children.flat()) this.appendChild(c);
    }
    set textContent(v) {
      if (v === '' && (this.classList.contains('egd-ontology-stage') || this.classList.contains('egd-ontology-human-stage'))) stageWipes += 1;
      this.children = v ? [String(v)] : [];
    }
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
    appendChild(c) {
      if (c == null || c === false) return c;
      if (typeof c === 'object') { c.parentNode = this; if (this.ownerDocument && !c.ownerDocument) c._setOwnerDoc(this.ownerDocument); }
      this.children.push(c);
      return c;
    }
    _setOwnerDoc(d) { this.ownerDocument = d; for (const c of this.children) if (c && typeof c === 'object' && c._setOwnerDoc) c._setOwnerDoc(d); }
    append(...cs) { cs.forEach((c) => this.appendChild(c)); }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; if (k === 'class') this.className = String(v); }
    removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; }
    getAttribute(k) { return k === 'class' ? this.className : (Object.hasOwn(this.attrs, k) ? this.attrs[k] : null); }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    setPointerCapture() {}
    releasePointerCapture() {}
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
    removeEventListener(type, fn) { const arr = this.listeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
    dispatchEvent(ev) {
      const e = { target: this, currentTarget: this, button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of (this.listeners.get(e.type) || []).slice()) fn(e);
      return true;
    }
    focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    getClientRects() { return [{ width: 300, height: 40 }]; }
    getBoundingClientRect() {
      if (this.tag === 'svg') svgGbcrCount += 1;
      return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight };
    }
    closest(sel) { let c = this; while (c) { if (c._matchesSimple(sel)) return c; c = c.parentNode; } return null; }
    _matchesSimple(sel) {
      return String(sel || '').split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(part);
        if (tagMatch && this.tag !== tagMatch[1].toLowerCase()) return false;
        for (const m of part.matchAll(/\.([A-Za-z0-9_-]+)/g)) if (!this.classList.contains(m[1])) return false;
        for (const m of part.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
          const attr = m[1], want = m[2];
          let val = null;
          if (attr.startsWith('data-')) {
            const camel = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            val = Object.hasOwn(this.dataset, camel) ? String(this.dataset[camel]) : null;
          } else val = this.getAttribute(attr);
          if (val === null || (want !== undefined && val !== want)) return false;
        }
        return true;
      });
    }
    contains(n) { let c = n; while (c) { if (c === this) return true; c = c.parentNode; } return false; }
    find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof OntoEl) c.find(pred, out); return out; }
    querySelectorAll(sel) { return this.find((n) => n !== this && n._matchesSimple(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const oldWin = globalThis.window;
  const docListeners = new Map();
  const winListeners = new Map();
  const fakeDoc = {
    documentElement: new OntoEl('html', { class: 'egd-design-virtual' }),
    defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '0ms' }) },
    activeElement: null,
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
    removeEventListener(type, fn) { const arr = docListeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
    removeEventListener(type, fn) { const arr = winListeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) winListeners.splice?.(i, 1) || arr.splice(i, 1); },
    dispatch(ev) {
      for (const fn of (winListeners.get(ev.type) || []).slice()) fn({ preventDefault() {}, stopPropagation() {}, ...ev });
      for (const fn of (docListeners.get(ev.type) || []).slice()) fn({ preventDefault() {}, stopPropagation() {}, ...ev });
    },
  };
  globalThis.document = fakeDoc;
  globalThis.window = fakeWin;
  globalThis.fetch = async (url) => ({
    ok: true, status: 200,
    json: async () => (String(url).endsWith('egdesk-ontology-binding.json') ? { version: 1, profileId: PROFILE, token: TOKEN } : graph),
    headers: { get: (n) => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });
  const cleanup = [];
  t.after(() => {
    for (const fn of cleanup) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
    globalThis.window = oldWin;
  });

  const identity = new OntoEl('div');
  const body = new OntoEl('div');
  const root = new OntoEl('div', { class: 'egd-ontology-card' });
  root._setOwnerDoc(fakeDoc);
  root.appendChild(body);
  const el = (tag, props = {}, ...c) => { const n = new OntoEl(tag, props, c); n._setOwnerDoc(fakeDoc); return n; };
  const zone = SurfaceOntology.createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) }),
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      text: () => ({}),
      flashMs: () => 1600,
      settleMs: () => 420,
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      factSplitOn: () => false,
      sinceOn: () => false,
      cardShown: () => true,
    },
  });

  const card = zone.spawnOntologyMapCard();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const svgBefore = root.querySelector('svg.egd-ontology-v2-svg');
  const searchInput = root.querySelector('[data-testid="ontology-human-search"]');
  assert.ok(svgBefore, 'Ontology Map V2 SVG rendered');
  assert.ok(searchInput, 'Live search input rendered');

  // 1) Idempotent refresh -> 0 stage wipes!
  stageWipes = 0;
  card._ontologyRender?.();
  await new Promise((r) => setImmediate(r));
  assert.equal(stageWipes, 0, 'idempotent re-render must skip stage.textContent = "" wipe');
  assert.equal(root.querySelector('svg.egd-ontology-v2-svg'), svgBefore, 'SVG element preserved across idempotent refresh');

  // 2) Live Korean search -> in-place patch (0 stage wipes, SVG & search input preserved, summary updates!)
  stageWipes = 0;
  searchInput.focus();
  for (const q of ['결', '결제', '성능', '']) {
    searchInput.value = q;
    searchInput.selectionStart = q.length;
    searchInput.selectionEnd = q.length;
    searchInput.dispatchEvent({ type: 'input', target: searchInput });
  }
  assert.equal(stageWipes, 0, 'live search keystrokes must patch SVG in-place with 0 stage wipes');
  assert.equal(root.querySelector('svg.egd-ontology-v2-svg'), svgBefore, 'SVG node kept alive across live search');
  assert.equal(root.querySelector('[data-testid="ontology-human-search"]'), searchInput, 'search input kept alive across live search');
  assert.equal(fakeDoc.activeElement, searchInput, 'search input focus never lost');

  // 3) 20-step SVG pan -> <= 1 svg.getBoundingClientRect() (cached in beginDrag, 0 during pointermoves!)
  const camGroup = svgBefore.querySelector('g.egd-ontology-graph-camera') || svgBefore.children.find((c) => c.tag === 'g');
  const camBeforePan = camGroup?.getAttribute?.('transform') || '';
  svgGbcrCount = 0;
  svgBefore.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 400, clientY: 250, target: svgBefore });
  for (let i = 1; i <= 20; i += 1) {
    const ev = { type: 'pointermove', pointerId: 1, clientX: 400 + i * 5, clientY: 250 + i * 3 };
    svgBefore.dispatchEvent(ev);
    fakeWin.dispatch(ev);
  }
  svgBefore.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 500, clientY: 310 });
  fakeWin.dispatch({ type: 'pointerup', pointerId: 1, clientX: 500, clientY: 310 });
  assert.notEqual(camGroup?.getAttribute?.('transform') || '', camBeforePan, '20-step SVG pan actually mutated camera transform');
  assert.ok(svgGbcrCount <= 1, `20-step SVG pan must call svg.getBoundingClientRect() <= 1 time (got ${svgGbcrCount})`);

  // 4) 15-step topic node drag -> <= 1 svg.getBoundingClientRect()!
  const topicNode = svgBefore.querySelector('.egd-ontology-graph-node');
  assert.ok(topicNode, 'topic node found in SVG');
  const nodeBeforeDrag = topicNode.getAttribute('transform') || '';
  svgGbcrCount = 0;
  topicNode.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 2, clientX: 300, clientY: 200, target: topicNode });
  for (let i = 1; i <= 15; i += 1) {
    const ev = { type: 'pointermove', pointerId: 2, clientX: 300 + i * 4, clientY: 200 + i * 2 };
    topicNode.dispatchEvent(ev);
    svgBefore.dispatchEvent(ev);
    fakeWin.dispatch(ev);
  }
  topicNode.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 360, clientY: 230 });
  fakeWin.dispatch({ type: 'pointerup', pointerId: 2, clientX: 360, clientY: 230 });
  assert.notEqual(topicNode.getAttribute('transform') || '', nodeBeforeDrag, '15-step node drag actually moved node transform');
  assert.ok(svgGbcrCount <= 1, `15-step node drag must call svg.getBoundingClientRect() <= 1 time (got ${svgGbcrCount})`);
});

// ============================================================================
// T3c [M3]: ontologyFitCardWidthToViewport redundant style.width write guard
// ============================================================================
test('T3c [M3]: ontologyFitCardWidthToViewport skips redundant style.width write when width is unchanged', () => {
  const fnSrc = extractTopLevelFunction(surfaceJs, 'ontologyFitCardWidthToViewport');
  let widthWrites = 0;
  let curWidth = '720px';
  const card = {
    classList: { contains: (c) => c === 'egd-ontology-card' },
    dataset: { ontologyHumanMap: 'true' },
    style: {
      get width() { return curWidth; },
      set width(v) { widthWrites += 1; curWidth = String(v); },
    },
  };
  const fitFn = runInNewContext(`(${fnSrc})`, {
    state: { codex: { ontologyHumanMapUi: true }, zoom: 1, zoomTarget: 1 },
    isCardFullscreen: () => false,
    ontologyMapV2Module: () => ({ fitOntologyCardWidth: () => 960 }),
    persistentEntityGeometry: () => ({ x: 0, y: 0, width: 720, height: 640 }),
    safeViewportRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  });

  assert.equal(fitFn(card), true);
  assert.equal(curWidth, '960px');
  assert.equal(widthWrites, 1, 'initial width update writes style.width once');

  assert.equal(fitFn(card), true);
  assert.equal(fitFn(card), true);
  assert.equal(widthWrites, 1, 'repeated calls with identical computed width must NOT write style.width again');
});
