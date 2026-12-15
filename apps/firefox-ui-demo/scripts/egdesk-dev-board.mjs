#!/usr/bin/env node
// P4 (round 2026-12-15): puts the three EG-Desk development Views (card-dev-files, card-dev-chat, widget-dev-shared-model) into ONE saved Board
// and takes that back. It only uses paths that already exist:
//   - bridge HTTP: GET /health, /v1/boards, /v1/desk/current (read); POST /v1/files/picker/* + /v1/files/projects/{attach,open,detach} (project folder of a Board).
//   - window functions of the Desk window: __egdesk.agenda.create / .delete, __egdesk.boards.save / .close, and the View bar's Board menu (the same
//     buttons a person presses). The window is driven by Marionette (--marionette-port, a test Firefox) or by one pasted snippet in the Browser Console.
// Nothing here adds a storage format or a route. The script is standalone (node builtins only) so a copy can run anywhere.
// 임시 이름 (제안, 승인 전): the file name, the function names below, the Board id default 'egdesk-dev' and the printed words are proposals, not approved names.
//
//   node egdesk-dev-board.mjs --port <bridge port> [--apply] [--marionette-port <port>] [--project-root <abs folder>] [--board-id egdesk-dev] [--title '이지데스크 개발']
//   node egdesk-dev-board.mjs --revert --port <bridge port> [--apply] ...
// Default is a dry run (reads only). Writes happen only with --apply. The live bridge port (39218) needs --allow-live as well.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LIVE_BRIDGE_PORT = 39218; // the owner's live bridge: refused unless --allow-live
export const FORBIDDEN_MARIONETTE_PORTS = Object.freeze([2828, LIVE_BRIDGE_PORT, 39219, 39228, 39229]); // default Marionette & live/reserved ports
export const DEV_CARD_IDS = Object.freeze(['card-dev-files', 'card-dev-chat', 'widget-dev-shared-model']);
export const DEFAULT_BOARD_ID = 'egdesk-dev'; // 임시 이름
export const DEFAULT_TITLE = '이지데스크 개발'; // the title the owner asked for
export const SOURCE_BOARD_ID = 'agenda-default'; // the Board the project folder is bound to today
const BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/; // the Desk store's own rule (helper/egdesk-desk-store.mjs)
const MAX_TITLE = 80; // serializeAgendaSnapshot's own limit for a new Board

const validPort = value => Number.isInteger(value) && value >= 1024 && value <= 65535;
const PORT_DECIMAL_RE = /^\d{4,5}$/;
const MAX_HTTP_BYTES = 10 * 1024 * 1024;
const MAX_STATE_BYTES = 1024 * 1024;
const MAX_MARIONETTE_FRAME_BYTES = 16 * 1024 * 1024;
const hasUnsafePathChars = value => typeof value !== 'string' || !value || /[\u0000-\u001f\u007f]/.test(value);
const parsePortToken = value => (typeof value === 'string' && PORT_DECIMAL_RE.test(value.trim()) ? Number(value.trim()) : NaN);

function runtimeGuardErrors(options) {
  const errors = [];
  if (!options || typeof options !== 'object') return ['실행 옵션이 올바르지 않습니다'];
  if (!validPort(options.port)) errors.push('--port 는 1024-65535 의 정수여야 합니다');
  if (options.port === LIVE_BRIDGE_PORT && !options.allowLive) {
    errors.push(`포트 ${LIVE_BRIDGE_PORT} 는 라이브 브리지입니다. 쓰기 전에 대표님 확인이 필요하며, 확인 뒤에만 --allow-live 를 붙이세요 (읽기 전용 dry-run 도 같습니다)`);
  }
  errors.push(...marionetteGuardErrors(options));
  if (typeof options.boardId !== 'string' || !BOARD_ID.test(options.boardId)) errors.push(`--board-id 는 ${BOARD_ID} 규칙을 따라야 합니다`);
  else if (options.boardId === SOURCE_BOARD_ID) errors.push(`--board-id 는 ${SOURCE_BOARD_ID} 와 달라야 합니다`);
  if (options.projectRoot !== null && options.projectRoot !== undefined && (hasUnsafePathChars(options.projectRoot) || !path.isAbsolute(options.projectRoot))) {
    errors.push('--project-root 는 제어 문자 없는 절대 경로여야 합니다');
  }
  if (options.stateFile !== null && options.stateFile !== undefined && hasUnsafePathChars(options.stateFile)) {
    errors.push('--state-file 경로에 제어 문자를 사용할 수 없습니다');
  }
  return errors;
}
function marionetteGuardErrors(options) {
  const errors = [];
  if (options.marionettePort === null || options.marionettePort === undefined) return errors;
  if (!validPort(options.marionettePort)) {
    errors.push('--marionette-port 는 1024-65535 의 정수여야 합니다');
    return errors;
  }
  if (options.port === LIVE_BRIDGE_PORT || options.allowLive) {
    errors.push(`라이브 대상(--port ${LIVE_BRIDGE_PORT} 또는 --allow-live)에서는 --marionette-port 를 사용할 수 없습니다 (라이브 Firefox 에는 Marionette 가 없으며 Browser Console 방식만 사용합니다)`);
  } else {
    if (FORBIDDEN_MARIONETTE_PORTS.includes(options.marionettePort) || (options.port !== null && options.marionettePort === options.port)) {
      errors.push(`--marionette-port ${options.marionettePort} 는 허용되지 않는 포트입니다 (기본 Marionette 포트 2828, 라이브/예약 포트 및 대상 브리지 포트와 같은 포트는 사용할 수 없습니다)`);
    }
    if (!options.allowMarionette) {
      errors.push('--marionette-port 는 시험용 Firefox 전용입니다. 시험 포트를 확인한 경우에만 --allow-marionette 를 함께 붙이세요');
    }
  }
  return errors;
}

// ───────────────────────── arguments ─────────────────────────
export function parseArgs(argv) {
  const out = { apply: false, revert: false, allowLive: false, allowMarionette: false /* 임시 이름 */, forceWithoutState: false /* 임시 이름 */,
    port: null, marionettePort: null, projectRoot: null, boardId: DEFAULT_BOARD_ID,
    title: DEFAULT_TITLE, stateFile: null, waitSeconds: 180, help: false, errors: [] };
  const needValue = new Set(['--port', '--marionette-port', '--project-root', '--board-id', '--title', '--state-file', '--wait-seconds']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') out.apply = true;
    else if (arg === '--revert') out.revert = true;
    else if (arg === '--allow-live') out.allowLive = true;
    else if (arg === '--allow-marionette') out.allowMarionette = true; // 임시 이름
    else if (arg === '--force-without-state') out.forceWithoutState = true; // 임시 이름
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (needValue.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) { out.errors.push(`${arg} 값이 없습니다`); continue; }
      if (arg === '--port') out.port = parsePortToken(value);
      else if (arg === '--marionette-port') out.marionettePort = parsePortToken(value);
      else if (arg === '--project-root') out.projectRoot = value;
      else if (arg === '--board-id') out.boardId = value;
      else if (arg === '--title') out.title = value;
      else if (arg === '--state-file') out.stateFile = value;
      else out.waitSeconds = Number(value);
    } else out.errors.push(`알 수 없는 인자: ${arg}`);
  }
  if (!out.help) {
    if (out.port === null) out.errors.push('--port <브리지 포트> 가 필요합니다 (대상 포트는 생략할 수 없습니다)');
    else if (!validPort(out.port)) out.errors.push('--port 는 1024-65535 의 정수여야 합니다');
    out.errors.push(...marionetteGuardErrors(out));
    if (!BOARD_ID.test(out.boardId)) out.errors.push(`--board-id 는 ${BOARD_ID} 규칙을 따라야 합니다`);
    if (out.boardId === SOURCE_BOARD_ID) out.errors.push(`--board-id 는 ${SOURCE_BOARD_ID} 와 달라야 합니다`);
    if (!out.title.trim() || out.title.trim().length > MAX_TITLE || /[\u0000-\u001f\u007f\u2028\u2029]/.test(out.title)) out.errors.push(`--title 은 한 줄 1-${MAX_TITLE}자여야 합니다`);
    if (out.projectRoot !== null && (hasUnsafePathChars(out.projectRoot) || !path.isAbsolute(out.projectRoot))) out.errors.push('--project-root 는 절대 경로여야 합니다');
    if (out.stateFile !== null && hasUnsafePathChars(out.stateFile)) out.errors.push('--state-file 경로가 올바르지 않습니다');
    if (!Number.isFinite(out.waitSeconds) || out.waitSeconds < 5 || out.waitSeconds > 900) out.errors.push('--wait-seconds 는 5-900 이어야 합니다');
    if (out.port === LIVE_BRIDGE_PORT && !out.allowLive) out.errors.push(`포트 ${LIVE_BRIDGE_PORT} 는 라이브 브리지입니다. 쓰기 전에 대표님 확인이 필요하며, 확인 뒤에만 --allow-live 를 붙이세요 (읽기 전용 dry-run 도 같습니다)`);
  }
  out.title = out.title.trim();
  return out;
}

// The printed commands name the file that is actually running: the operator copy (apply-dev-board.mjs + revert-dev-board.mjs) or this module itself.
const SELF_FILE = path.basename(fileURLToPath(import.meta.url));
export const applyCommand = () => `node ${SELF_FILE}`;
export const revertCommand = () => SELF_FILE === 'apply-dev-board.mjs' ? 'node revert-dev-board.mjs' : `node ${SELF_FILE} --revert`;

export const USAGE = `사용법:
  ${applyCommand()} --port <브리지 포트> [--apply] [--marionette-port <포트> --allow-marionette] [--project-root <절대경로>] [--board-id ${DEFAULT_BOARD_ID}] [--title '${DEFAULT_TITLE}']
  ${revertCommand()} --port <브리지 포트> [--apply] [--marionette-port <포트> --allow-marionette] [--state-file <경로>] [--force-without-state]
기본은 dry-run(읽기만). 쓰기는 --apply 일 때만. 대상 포트는 필수. 라이브 포트(${LIVE_BRIDGE_PORT})는 --allow-live 가 있어야 하며 --marionette-port 와 함께 쓸 수 없습니다.
--marionette-port 는 시험용 Firefox 전용(--allow-marionette 필요)이며, 생략하면 창 단계는 Browser Console 에 붙여 넣을 한 덩어리 코드로 출력하고 브리지에 결과가 나타날 때까지 기다린 뒤 검증합니다.
되돌리기는 실행 전 기록(state 파일)이 없으면 아무것도 지우지 않고 멈춥니다 (강제 실행 시에만 --force-without-state).`;

// ───────────────────────── bridge HTTP ─────────────────────────
async function readResponseTextBounded(res, maxBytes = MAX_HTTP_BYTES) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`응답 크기가 제한(${maxBytes}B)을 초과했습니다`);
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw new Error(`응답 크기가 제한(${maxBytes}B)을 초과했습니다`);
        }
        chunks.push(buf);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error(`응답 크기가 제한(${maxBytes}B)을 초과했습니다`);
  return text;
}

async function request(port, method, route, body, headers = {}) {
  if (!validPort(port)) throw new Error(`허용되지 않는 브리지 포트: ${port}`);
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || /[\r\n\0]/.test(route)) {
    throw new Error('허용되지 않는 브리지 경로');
  }
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method, redirect: 'error',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000),
  });
  const text = await readResponseTextBounded(res, MAX_HTTP_BYTES);
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, body: json };
}
export const bridgeGet = (port, route) => request(port, 'GET', route);

/** What the bridge says (reads only). A failed read is recorded, never thrown, so the plan can name it. */
export async function readFacts(port, { boardId = DEFAULT_BOARD_ID, memberIds = DEV_CARD_IDS } = {}) {
  const facts = { port, reachable: false, errors: [], health: null, boards: [], desk: null, source: null, target: null };
  try { facts.health = (await bridgeGet(port, '/health')).body; facts.reachable = facts.health?.ok === true; }
  catch (error) { facts.errors.push(`브리지에 연결하지 못했습니다 (127.0.0.1:${port}): ${error.cause?.code || error.message}`); return facts; }
  if (!facts.reachable) { facts.errors.push('브리지 /health 가 ok 가 아닙니다'); return facts; }
  const boards = await bridgeGet(port, '/v1/boards').catch(error => ({ status: 0, body: null, error }));
  if (boards.status === 200) facts.boards = boards.body?.boards || []; else facts.errors.push(`GET /v1/boards 실패 (${boards.status})`);
  const desk = await bridgeGet(port, '/v1/desk/current').catch(error => ({ status: 0, body: null, error }));
  if (desk.status === 200) facts.desk = desk.body; else facts.errors.push(`GET /v1/desk/current 실패 (${desk.status})`);
  for (const [slot, id] of [['source', SOURCE_BOARD_ID], ['target', boardId]]) {
    if (!facts.boards.some(board => board.boardId === id)) continue;
    const res = await bridgeGet(port, `/v1/boards/${encodeURIComponent(id)}`).catch(() => null);
    if (res?.status === 200) facts[slot] = res.body;
  }
  facts.memberIds = [...memberIds];
  return facts;
}

/** cardId → { present, type, projectionId, boardId, title } from the Desk snapshot the window last saved to the bridge. */
export function deskMemberships(desk, memberIds = DEV_CARD_IDS) {
  const state = desk?.state || {};
  const cards = new Map((Array.isArray(state.cards) ? state.cards : []).map(card => [card.id, card]));
  const projections = Object.values(state.boardProjections?.projections || {});
  return memberIds.map(id => {
    const card = cards.get(id);
    const owner = projections.find(projection => Array.isArray(projection.members) && projection.members.some(member => member.viewId === id)) || null;
    return { id, present: !!card, type: card?.type || null, projectionId: owner?.id || null, boardId: owner?.boardId || null, title: owner?.title || null };
  });
}

export function projectOfBoard(boardBody) { return boardBody?.head?.body?.agenda?.project || null; }

/** Active Board and selected Board region as the bridge's Desk snapshot last recorded them (used when no window answer is available). */
export function deskAgendaBefore(desk) {
  const state = desk?.state || {};
  const projections = state.boardProjections?.projections || {};
  const activeId = state.boardProjections?.activeProjectionId;
  const selected = typeof activeId === 'string' && Object.hasOwn(projections, activeId) ? projections[activeId] : null;
  return { activeAgendaId: state.desk?.activeAgendaId ?? null, closed: false, projectionBoardId: selected ? selected.boardId : null };
}
export const headBody = board => board?.head?.body || null;

// ───────────────────────── plan (pure) ─────────────────────────
/**
 * facts: readFacts(); options: parseArgs() result. Returns { blockers, warnings, lines (facts as lines), steps, memberships, sourceProject }.
 * A blocker stops --apply; a warning does not.
 */
export function planApply(facts, options, windowFacts = null) {
  const boardId = options.boardId, title = options.title, memberIds = options.memberIds || DEV_CARD_IDS;
  const blockers = [], warnings = [], lines = [];
  if (!facts.reachable) {
    for (const message of facts.errors) blockers.push({ code: 'BRIDGE_UNREACHABLE', text: message });
    return { blockers, warnings, lines, steps: [], memberships: [], sourceProject: null };
  }
  for (const message of facts.errors) blockers.push({ code: 'BRIDGE_READ_FAILED', text: message });
  if (facts.health?.deskStorageReady !== true) blockers.push({ code: 'DESK_STORE_NOT_READY', text: '브리지의 Desk 저장소가 준비되지 않았습니다 (/health deskStorageReady)' });
  lines.push(`브리지 응답: 예 (포트 ${facts.port}, Desk 저장소 ${facts.health?.deskStorageReady === true ? '준비됨' : '준비 안 됨'})`);
  const generation = facts.desk?.generation ?? null;
  if (generation === null) blockers.push({ code: 'DESK_EMPTY', text: 'Desk 에 저장된 세대가 없습니다 (창이 아직 한 번도 저장하지 않음)' });
  else lines.push(`Desk 세대: ${generation} (카드 ${facts.desk?.cardCount ?? '?'}장, 도형 ${facts.desk?.shapeCount ?? '?'}개)`);
  lines.push(`보드 목록: ${facts.boards.length ? facts.boards.map(board => `${board.boardId} '${board.title}' (rev ${board.headRevision})`).join(', ') : '(없음)'}`);

  const memberships = deskMemberships(facts.desk, memberIds);
  const missing = memberships.filter(item => !item.present).map(item => item.id);
  if (missing.length) blockers.push({ code: 'CARD_MISSING', text: `Desk 에 없는 카드: ${missing.join(', ')}` });
  lines.push(`개발 카드 ${memberships.filter(item => item.present).length}/${memberIds.length}장이 Desk 에 있음: ${memberships.map(item => `${item.id}(${item.type || '없음'})`).join(', ')}`);
  for (const item of memberships.filter(entry => entry.present)) {
    lines.push(`현재 소속: ${item.id} → ${item.boardId ? `보드 ${item.boardId} '${item.title}' (열린 보드 ${item.projectionId})` : '보드 없음'}`);
  }
  if (memberships.some(item => item.boardId && item.boardId !== boardId)) {
    warnings.push({ code: 'MOVES_FROM_OTHER_BOARD', text: '다른 보드에 들어 있는 카드는 한 카드 = 한 보드 규칙(D-V1)에 따라 새 보드로 옮겨지고, 옛 보드의 저장본에서도 빠집니다 (옛 보드도 저장함)' });
  }
  const existing = facts.boards.find(board => board.boardId === boardId);
  if (existing) {
    const already = memberships.every(item => item.boardId === boardId);
    if (already) warnings.push({ code: 'ALREADY_APPLIED', text: `보드 '${boardId}' 가 이미 있고 카드 3장이 모두 들어 있습니다 (다시 실행해도 바뀌는 것이 없습니다)` });
    else warnings.push({ code: 'BOARD_ID_EXISTS', text: `보드 id '${boardId}' 가 브리지에 이미 있습니다 (rev ${existing.headRevision}). 창에서 같은 id 로 만들면 새 버전으로 쌓입니다. 창 쪽에 같은 id 의 보드가 열려 있거나 목록에 있으면 창 단계가 멈춥니다` });
  }
  const sourceBody = headBody(facts.source);
  const sourceProject = sourceBody?.agenda?.project || null;
  if (!facts.source) warnings.push({ code: 'SOURCE_BOARD_MISSING', text: `브리지에 ${SOURCE_BOARD_ID} 보드가 없습니다 (프로젝트 연결 대상을 확인할 수 없음)` });
  else if (!sourceProject) warnings.push({ code: 'SOURCE_PROJECT_UNKNOWN', text: `${SOURCE_BOARD_ID} 의 저장본에 프로젝트 참조가 없습니다 (연결 뒤 같은 프로젝트인지 비교하지 못함)` });
  else lines.push(`프로젝트: ${SOURCE_BOARD_ID} 에 연결된 프로젝트 ${sourceProject.projectId} '${sourceProject.title}'`);
  if (windowFacts) {
    lines.push(`창 상태(Marionette 읽기): 카드 ${windowFacts.before?.filter(item => item.present).length}/${memberIds.length}장, 소속 ${windowFacts.before?.map(item => `${item.id}→${item.boardId || '없음'}`).join(', ')}`);
    if (windowFacts.before?.some(item => !item.present)) blockers.push({ code: 'WINDOW_CARD_MISSING', text: `창에 없는 카드: ${windowFacts.before.filter(item => !item.present).map(item => item.id).join(', ')}` });
    if (windowFacts.exists && !windowFacts.alreadyApplied) blockers.push({ code: 'WINDOW_BOARD_ID_IN_USE', text: `창에 보드 id '${boardId}' 가 이미 있습니다 (목록 또는 열린 보드). 다른 --board-id 를 쓰거나 먼저 되돌리세요` });
  } else if (!options.marionettePort) {
    warnings.push({ code: 'WINDOW_NOT_READ', text: '창은 읽지 않습니다 (Browser Console 방식). 위의 카드 소속은 창이 브리지에 마지막으로 저장한 Desk 기준입니다. 창 단계는 실행될 때 카드 존재와 보드 id 중복을 창에서 직접 확인하고, 맞지 않으면 아무것도 만들지 않고 멈춥니다' });
  }

  const root = options.projectRoot;
  const steps = [];
  steps.push({ kind: 'bridge-write', text: root
    ? `프로젝트 폴더 연결 — POST /v1/files/picker/channel → picker/begin → picker/complete {absolutePath: ${root}} → /v1/files/projects/attach {boardId: '${boardId}', title: '${sourceProject?.title || path.basename(root)}'}`
    : '--project-root 가 없어 건너뜁니다 (보드 머리에 프로젝트가 붙지 않습니다)' });
  steps.push({ kind: 'window', text: `__egdesk.agenda.create({agendaId: '${boardId}', title: '${title}', memberIds: [${memberIds.join(', ')}]}) → 영역 사각형은 구성 카드 범위(여백 24px, 제목줄 36px)로 자동 계산` });
  steps.push({ kind: 'window', text: '카드가 다른 열린 보드에서 왔다면 그 보드를 __egdesk.boards.save(...) 로 저장 (저장본에서도 카드를 뺌)' });
  if (root) steps.push({ kind: 'window', text: `프로젝트 참조가 보드 머리에 붙으면(자동) __egdesk.boards.save(<새 보드>) 로 저장 → 보드 본문 agenda.project 에 기록` });
  steps.push({ kind: 'verify', text: `/v1/boards 에 '${boardId}', /v1/boards/${boardId} 본문의 구성 카드 3장${root ? '·프로젝트 참조' : ''}, /v1/desk/current 의 보드 소속${root ? ', projects/open 의 연결·스크립트 수' : ''}` });
  return { blockers, warnings, lines, steps, memberships, sourceProject };
}

export function formatPlan({ mode, options, plan, extra = [] }) {
  const out = [];
  out.push(`[dev-board] 모드: ${mode === 'apply' ? 'APPLY (쓰기 실행)' : 'dry-run (쓰기 없음)'} · 대상 브리지 127.0.0.1:${options.port}${options.marionettePort ? ` · 창: Marionette ${options.marionettePort}` : ' · 창: Browser Console 붙여넣기'}`);
  out.push(`[dev-board] 읽기: GET /health, GET /v1/boards, GET /v1/desk/current, GET /v1/boards/${SOURCE_BOARD_ID}${plan.memberships.length ? `, GET /v1/boards/${options.boardId} (있을 때만)` : ''}`);
  out.push('확인 결과');
  for (const line of [...plan.lines, ...extra]) out.push(`  - ${line}`);
  if (plan.warnings.length) { out.push('주의'); for (const w of plan.warnings) out.push(`  ! [${w.code}] ${w.text}`); }
  if (plan.blockers.length) { out.push('막힘 (이 상태에서는 --apply 가 실행되지 않음)'); for (const b of plan.blockers) out.push(`  x [${b.code}] ${b.text}`); }
  out.push(`실행할 순서 (${mode === 'apply' ? '지금 실행' : '--apply 일 때만 실행'})`);
  plan.steps.forEach((step, index) => out.push(`  ${index + 1}. [${{ 'bridge-write': '브리지 쓰기', window: '창 함수', verify: '읽기 검증' }[step.kind]}] ${step.text}`));
  out.push(`되돌리기: ${revertCommand()} --port ${options.port}${options.marionettePort ? ` --marionette-port ${options.marionettePort} --allow-marionette` : ''} --apply   (카드를 원래 소속으로 옮기고, 보드를 닫아 휴지통으로 보내고, 이 보드의 프로젝트 연결을 해제)`);
  if (mode !== 'apply') out.push(plan.blockers.length ? '결과: dry-run 완료 — 막힘이 있어 --apply 를 붙여도 실행되지 않습니다. 아무것도 쓰지 않았습니다.' : '결과: dry-run 완료 — 아무것도 쓰지 않았습니다. 실행하려면 같은 명령에 --apply 를 붙이세요.');
  return out.join('\n');
}

// ───────────────────────── window functions (serialised into the window) ─────────────────────────
// Each function is self-contained: it is sent to the Desk window as source text (Marionette, or one pasted Browser Console snippet).
// `env.win` lets a test pass a fake window; in the real window it resolves itself.
export async function devBoardWindowRead(params, env = {}) {
  const win = env.win || ((typeof window !== 'undefined' && window.__egdesk) ? window : Services.wm.getMostRecentWindow('navigator:browser'));
  const api = win && win.__egdesk;
  if (!api) throw new Error('EG-Desk 창을 찾지 못했습니다 (window.__egdesk 없음)');
  const projections = api.state.boards.projections;
  const before = params.memberIds.map(id => {
    const view = win.document.getElementById(id);
    const projectionId = view && view.dataset ? view.dataset.projectionId || null : null;
    const owner = projectionId ? projections[projectionId] : null;
    return { id, present: !!view, projectionId, boardId: owner ? owner.boardId : null, title: owner ? owner.title : null };
  });
  const listed = api.agenda.list().find(item => item.id === params.boardId) || null;
  const open = Object.values(projections).find(item => item.boardId === params.boardId) || null;
  const alreadyApplied = !!open && params.memberIds.every(id => open.members.some(member => member.viewId === id));
  const store = api.agenda.readStore();
  const selected = projections[api.state.boards.activeProjectionId] || null;
  const agenda = { activeAgendaId: api.state.agenda.activeAgendaId, storeActiveAgendaId: store.activeAgendaId || null, activeTitle: api.state.agenda.activeTitle,
    closed: !!(store.meta && store.meta[api.state.agenda.activeAgendaId] && store.meta[api.state.agenda.activeAgendaId].closedAt), projectionBoardId: selected ? selected.boardId : null };
  return { before, agenda, exists: !!listed || !!open, listed: !!listed, openProjectionId: open ? open.id : null, alreadyApplied,
    boards: api.agenda.list().map(item => ({ id: item.id, title: item.title, count: item.count })) };
}

export async function devBoardWindowApply(params, env = {}) {
  const win = env.win || ((typeof window !== 'undefined' && window.__egdesk) ? window : Services.wm.getMostRecentWindow('navigator:browser'));
  const api = win && win.__egdesk;
  if (!api) throw new Error('EG-Desk 창을 찾지 못했습니다 (window.__egdesk 없음)');
  const wait = ms => new Promise(resolve => win.setTimeout(resolve, ms));
  const projections = () => api.state.boards.projections;
  const ownerOf = id => {
    const view = win.document.getElementById(id);
    const projectionId = view && view.dataset ? view.dataset.projectionId || null : null;
    const owner = projectionId ? projections()[projectionId] : null;
    return { id, present: !!view, projectionId, boardId: owner ? owner.boardId : null, title: owner ? owner.title : null };
  };
  const before = params.memberIds.map(ownerOf);
  const store = api.agenda.readStore();
  const activeBefore = api.state.agenda.activeAgendaId;
  const selectedBefore = projections()[api.state.boards.activeProjectionId] || null;
  const agendaBefore = { activeAgendaId: activeBefore, storeActiveAgendaId: store.activeAgendaId || null, activeTitle: api.state.agenda.activeTitle,
    closed: !!(store.meta && store.meta[activeBefore] && store.meta[activeBefore].closedAt), projectionBoardId: selectedBefore ? selectedBefore.boardId : null };
  const missing = before.filter(item => !item.present).map(item => item.id);
  if (missing.length) return { ok: false, code: 'CARD_MISSING', missing, before, agendaBefore };
  const open = Object.values(projections()).find(item => item.boardId === params.boardId) || null;
  if (open) {
    const all = params.memberIds.every(id => open.members.some(member => member.viewId === id));
    return { ok: all, code: all ? 'ALREADY_APPLIED' : 'BOARD_ID_IN_USE', projectionId: open.id, members: open.members.map(member => member.viewId), before, agendaBefore };
  }
  if (api.agenda.list().some(item => item.id === params.boardId)) return { ok: false, code: 'BOARD_ID_IN_USE', before, agendaBefore };
  const snapshot = api.agenda.create({ agendaId: params.boardId, title: params.title, memberIds: params.memberIds });
  if (!snapshot) return { ok: false, code: 'CREATE_REFUSED', before, agendaBefore };
  const created = Object.values(projections()).find(item => item.boardId === params.boardId) || null;
  if (!created) return { ok: false, code: 'NO_PROJECTION', before, agendaBefore, savedCards: snapshot.cards.length };
  // Cards that came from another open Board leave that Board's saved copy too.
  const previous = [...new Set(before.map(item => item.projectionId).filter(id => id && id !== created.id && projections()[id]))];
  const savedPrevious = previous.map(id => ({ projectionId: id, boardId: projections()[id].boardId, saved: !!api.boards.save(id) }));
  // The bridge binds the folder to this Board id; the window adopts it into the Board head by itself, then the Board is saved again.
  let project = projections()[created.id].project || null;
  const deadline = Date.now() + (params.waitProjectMs || 0);
  while (!project && Date.now() < deadline) { await wait(250); project = projections()[created.id] ? projections()[created.id].project || null : null; }
  let adopted = project ? 'window' : null;
  // The window asks the bridge for a Board's folder once per Board id and keeps the answer (a closure cache that nothing outside can reset).
  // When this Board id was already read earlier in this window session (apply, revert, apply again), nothing adopts the new binding by itself.
  // Then the reference the bridge just verified (params.project, from projects/attach) is written to the Board the way the window's own adoption writes it.
  if (!project && params.project && typeof params.project.projectId === 'string' && params.project.projectId && projections()[created.id]) {
    projections()[created.id].project = { projectId: params.project.projectId, title: (typeof params.project.title === 'string' && params.project.title ? params.project.title : '프로젝트').slice(0, 120) };
    projections()[created.id].dirty = true;
    project = projections()[created.id].project; adopted = 'fallback';
  }
  let savedAfterProject = null;
  if (projections()[created.id] && projections()[created.id].dirty) savedAfterProject = !!api.boards.save(created.id);
  if (typeof api.deskSession.persist === 'function') api.deskSession.persist({ reason: 'explicit' }); // the Desk session (preferences + the bridge's Desk store) carries the new Board now
  const finalProjection = projections()[created.id];
  const region = win.document.getElementById(created.id);
  return { ok: true, code: 'APPLIED', before, agendaBefore, projectionId: created.id, members: finalProjection.members.map(member => member.viewId), savedCards: snapshot.cards.length,
    project: finalProjection.project || null, projectAdopted: adopted, dirty: !!finalProjection.dirty, savedPrevious, savedAfterProject,
    region: region ? { left: region.style.left, top: region.style.top, width: region.style.width, height: region.style.height } : null };
}

export async function devBoardWindowRevert(params, env = {}) {
  const win = env.win || ((typeof window !== 'undefined' && window.__egdesk) ? window : Services.wm.getMostRecentWindow('navigator:browser'));
  const api = win && win.__egdesk;
  if (!api) throw new Error('EG-Desk 창을 찾지 못했습니다 (window.__egdesk 없음)');
  const wait = ms => new Promise(resolve => win.setTimeout(resolve, ms));
  const doc = win.document;
  const projections = () => api.state.boards.projections;
  const log = [];
  const escAttr = value => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const board = Object.values(projections()).find(item => item.boardId === params.boardId) || null;
  const restoredTo = new Set();
  for (const entry of params.restore) {
    const view = doc.getElementById(entry.id);
    if (!view) { log.push({ id: entry.id, result: 'missing' }); continue; }
    if (!board || view.dataset.projectionId !== board.id) { log.push({ id: entry.id, result: 'not-a-member', projectionId: view.dataset.projectionId || null }); continue; }
    const target = entry.boardId ? Object.values(projections()).find(item => item.boardId === entry.boardId) || null : null;
    const button = view.querySelector('[data-testid="window-board-menu"]');
    if (!button) { log.push({ id: entry.id, result: 'no-board-menu-button' }); continue; }
    button.click(); // the View bar's Board control, as a person would press it
    await wait(120);
    const menu = doc.querySelector('.egd-board-menu-view');
    const wanted = target ? `[data-action="move"][data-projection-id="${escAttr(target.id)}"]` : '[data-action="remove"]';
    const item = menu ? menu.querySelector(wanted) : null;
    if (!item) { log.push({ id: entry.id, result: 'menu-item-missing', wanted }); button.click(); continue; }
    item.click();
    await wait(120);
    if (target) restoredTo.add(target.id);
    log.push({ id: entry.id, result: target ? `moved-to:${entry.boardId}` : 'removed', projectionId: view.dataset.projectionId || null });
  }
  const savedRestored = [...restoredTo].map(id => ({ projectionId: id, boardId: Object.hasOwn(projections(), id) ? projections()[id].boardId : null, saved: !!api.boards.save(id) }));
  let closed = null, trashed = null;
  const stillThere = board && Object.hasOwn(projections(), board.id) ? projections()[board.id] : null;
  if (stillThere) {
    if (stillThere.members.length === 0) closed = await api.boards.close(stillThere.id, { force: true });
    else log.push({ result: 'board-not-empty', members: stillThere.members.map(member => member.viewId) });
  }
  await wait(300);
  const open = Object.values(projections()).some(item => item.boardId === params.boardId);
  let skippedClosedDelete = false;
  if (!open && api.agenda.list().some(item => item.id === params.boardId)) {
    if (board || params.allowDeleteClosed === true) trashed = await api.agenda.delete(params.boardId, { confirmed: true });
    else { skippedClosedDelete = true; log.push({ result: 'closed-board-not-deleted-without-state', boardId: params.boardId }); }
  }
  await wait(300);
  // The new Board had become the Desk's current Board; the Board that was current before is current again, and the Desk session is written.
  let activeRestored = null;
  const previous = params.previousActive;
  if (previous && previous.id && api.state.agenda.activeAgendaId !== previous.id && api.agenda.list().some(item => item.id === previous.id)) {
    activeRestored = !!api.agenda.markOpened(previous.id);
    if (previous.closed) api.agenda.markClosed(previous.id);
  }
  if (previous && previous.projectionBoardId) {
    const projection = Object.values(projections()).find(item => item.boardId === previous.projectionBoardId) || null;
    const select = projection ? doc.querySelector(`[data-testid="board-select"][data-projection-id="${escAttr(projection.id)}"]`) : null;
    if (select && api.state.boards.activeProjectionId !== projection.id) select.click(); // the Board's own title button, as a person would press it
  }
  if (doc.activeElement && typeof doc.activeElement.blur === 'function') doc.activeElement.blur();
  if (typeof api.deskSession.persist === 'function') api.deskSession.persist({ reason: 'explicit' });
  await wait(400);
  const after = params.restore.map(entry => {
    const view = doc.getElementById(entry.id);
    const pid = view && view.dataset ? view.dataset.projectionId || null : null;
    const owner = pid && Object.hasOwn(projections(), pid) ? projections()[pid] : null;
    return { id: entry.id, present: !!view, projectionId: pid, boardId: owner ? owner.boardId : null };
  });
  return { ok: !open && !skippedClosedDelete && after.every(item => item.present), log, savedRestored, closed: closed === undefined ? true : closed, trashed, boardStillOpen: open,
    boardStillListed: api.agenda.list().some(item => item.id === params.boardId), activeRestored, activeAgendaId: api.state.agenda.activeAgendaId, after };
}

/** Source text for a window function: `(async function ...)(params)`. Returns a promise inside the window. */
export function windowCallSource(fn, params) { return `(${fn.toString()})(${JSON.stringify(params)})`; }
/** One paste for the Browser Console (chrome scope of the console resolves the browser window itself). */
export function consoleSnippet(fn, params) {
  return `${windowCallSource(fn, params)}.then(result => { console.log('EGDESK_DEV_BOARD_RESULT ' + JSON.stringify(result)); return result; }, error => console.log('EGDESK_DEV_BOARD_ERROR ' + String(error && error.stack || error)));`;
}

// ───────────────────────── window drivers ─────────────────────────
class Marionette {
  constructor(port) { this.port = port; this.socket = null; this.buffer = Buffer.alloc(0); this.nextId = 1; this.pending = new Map(); this.rejectHello = null; }
  failAll(error, fatal = false) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (fatal) err.fatal = true;
    if (this.rejectHello) { const reject = this.rejectHello; this.rejectHello = null; this.resolveHello = null; reject(err); }
    for (const entry of this.pending.values()) entry.reject(err);
    this.pending.clear();
    this.buffer = Buffer.alloc(0);
    try { this.socket?.destroy(); } catch { /* closed */ }
  }
  async connect(timeoutMs = 20000) {
    if (!validPort(this.port)) throw new Error(`허용되지 않는 Marionette 포트: ${this.port}`);
    const start = Date.now(); let last = null;
    while (Date.now() - start < timeoutMs) {
      try {
        await new Promise((resolve, reject) => {
          const socket = net.createConnection({ host: '127.0.0.1', port: this.port });
          socket.once('error', reject);
          socket.once('connect', () => {
            this.socket = socket;
            this.hello = new Promise((r, rej) => { this.resolveHello = r; this.rejectHello = rej; });
            socket.on('data', chunk => this.onData(chunk));
            socket.on('error', err => this.failAll(err));
            socket.on('close', () => this.failAll(new Error('Marionette 연결이 닫혔습니다')));
            resolve();
          });
        });
        await this.hello; return;
      } catch (error) {
        if (error?.fatal) throw error;
        last = error;
        await new Promise(r => setTimeout(r, 300));
      }
    }
    throw new Error(`Marionette ${this.port} 에 연결하지 못했습니다: ${last?.message || '응답 없음'}`);
  }
  onData(chunk) {
    if (this.buffer.length + chunk.length > MAX_MARIONETTE_FRAME_BYTES) {
      this.failAll(new Error('Marionette 프레임 크기가 제한을 초과했습니다'), true);
      return;
    }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const colon = this.buffer.indexOf(0x3a);
      if (colon === -1) {
        if (this.buffer.length > 16) this.failAll(new Error('Marionette 프레임 길이가 올바르지 않습니다'), true);
        return;
      }
      const lenStr = this.buffer.subarray(0, colon).toString('utf8');
      if (!/^\d{1,9}$/.test(lenStr)) {
        this.failAll(new Error('Marionette 프레임 길이가 올바르지 않습니다'), true);
        return;
      }
      const length = Number(lenStr);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_MARIONETTE_FRAME_BYTES) {
        this.failAll(new Error('Marionette 프레임 크기가 제한을 초과했습니다'), true);
        return;
      }
      if (this.buffer.length < colon + 1 + length) return;
      let message;
      try {
        message = JSON.parse(this.buffer.subarray(colon + 1, colon + 1 + length).toString('utf8'));
      } catch {
        this.failAll(new Error('Marionette JSON 프레임 파싱 실패'), true);
        return;
      }
      this.buffer = this.buffer.subarray(colon + 1 + length);
      if (!Array.isArray(message)) {
        const resolve = this.resolveHello;
        this.resolveHello = null;
        this.rejectHello = null;
        resolve?.(message);
        continue;
      }
      const [, id, error, result] = message; const entry = this.pending.get(id);
      if (entry) { this.pending.delete(id); error ? entry.reject(new Error(JSON.stringify(error))) : entry.resolve(result); }
    }
  }
  send(name, params = {}) {
    const id = this.nextId++; const body = JSON.stringify([0, id, name, params]);
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) { reject(new Error('Marionette 연결이 닫혔습니다')); return; }
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${Buffer.byteLength(body)}:${body}`);
    });
  }
  close() { try { this.socket?.end(); } catch { /* closed */ } }
}

/** Runs `(fn)(params)` inside the window of a Marionette-enabled Firefox (chrome context) and returns its JSON result. */
export async function marionetteCall(port, fn, params) {
  if (!validPort(port)) throw new Error(`허용되지 않는 Marionette 포트: ${port}`);
  const client = new Marionette(port);
  await client.connect();
  try {
    await client.send('WebDriver:NewSession', { capabilities: {} });
    await client.send('Marionette:SetContext', { value: 'chrome' });
    await client.send('WebDriver:SetTimeouts', { script: 90000 });
    const script = `const done = arguments[arguments.length - 1]; ${windowCallSource(fn, params)}.then(done, error => done({ __error: String(error && error.stack || error) }));`;
    const res = await client.send('WebDriver:ExecuteAsyncScript', { script, args: [], newSandbox: false });
    if (res.value && res.value.__error) throw new Error(res.value.__error);
    return res.value;
  } finally { try { await client.send('WebDriver:DeleteSession'); } catch { /* ignore */ } client.close(); }
}

// ───────────────────────── project folder (bridge) ─────────────────────────
export async function attachProjectFolder(port, { boardId, absolutePath, title }) {
  if (!validPort(port)) throw new Error(`허용되지 않는 브리지 포트: ${port}`);
  if (typeof boardId !== 'string' || !BOARD_ID.test(boardId)) throw new Error(`허용되지 않는 boardId: ${boardId}`);
  if (hasUnsafePathChars(absolutePath) || !path.isAbsolute(absolutePath)) throw new Error('absolutePath 는 제어 문자 없는 절대 경로여야 합니다');
  // The native folder dialog hands the bridge a privileged selection; this CLI stands in for the dialog with the path the operator names.
  const channel = await request(port, 'POST', '/v1/files/picker/channel', {});
  const token = channel.body?.result?.token;
  if (!token) throw new Error(`picker channel 실패 (${channel.status})`);
  const headers = { 'X-EGDesk-Picker-Channel': token };
  const begin = await request(port, 'POST', '/v1/files/picker/begin', { purpose: 'folder' }, headers);
  const requestId = begin.body?.result?.requestId;
  if (!requestId) throw new Error(`picker begin 실패 (${begin.status})`);
  const complete = await request(port, 'POST', '/v1/files/picker/complete', { requestId, absolutePath }, headers);
  const selectionId = complete.body?.result?.selectionId;
  if (!selectionId) throw new Error(`picker complete 실패 (${complete.status})`);
  const attached = await request(port, 'POST', '/v1/files/projects/attach', { boardId, selectionId, ...(title ? { title } : {}) }, headers);
  if (!attached.body?.ok) throw new Error(`projects/attach 실패 (${attached.status}): ${attached.body?.code || ''} ${attached.body?.error || ''}`);
  return attached.body.result;
}
export const openProject = (port, boardId) => request(port, 'POST', '/v1/files/projects/open', { boardId }).then(res => res.body?.result || null);
export const detachProject = (port, boardId) => request(port, 'POST', '/v1/files/projects/detach', { boardId }).then(res => res.body);

// ───────────────────────── verification (reads) ─────────────────────────
const sameSet = (a, b) => {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const sa = new Set(a), sb = new Set(b);
  return sa.size === sb.size && [...sa].every(item => sb.has(item));
};
export function checkApplied({ facts, options, projectId = null, expectScripts = null, openedProject = null, sourceOpened = null }) {
  const memberIds = options.memberIds || DEV_CARD_IDS;
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const listed = facts.boards.find(board => board.boardId === options.boardId);
  add('보드 목록에 새 보드', listed && listed.title === options.title, listed ? `${listed.boardId} '${listed.title}' rev ${listed.headRevision}` : '없음');
  const body = headBody(facts.target);
  add('보드 본문의 구성 카드 3장', body && sameSet(body.agenda?.memberCardIds || [], memberIds) && sameSet((body.cards || []).map(card => card.id), memberIds),
    body ? `agenda.memberCardIds=[${(body.agenda?.memberCardIds || []).join(', ')}], cards=[${(body.cards || []).map(card => `${card.id}:${card.type}`).join(', ')}]` : '본문 없음');
  if (projectId) {
    const ref = body?.agenda?.project || null;
    add('보드 본문의 프로젝트 참조', ref && ref.projectId === projectId, ref ? `agenda.project=${ref.projectId} '${ref.title}'` : '참조 없음');
    add('프로젝트 연결(projects/open)', openedProject?.source === 'board' && openedProject?.project?.status === 'connected' && openedProject.project.projectId === projectId,
      openedProject?.project ? `status=${openedProject.project.status}, projectId=${openedProject.project.projectId}, scripts=${openedProject.project.scripts?.length}` : '연결 없음');
    if (expectScripts !== null) add('스크립트 수가 기존 보드와 같음', openedProject?.project?.scripts?.length === expectScripts, `새 보드 ${openedProject?.project?.scripts?.length} / 기존 보드 ${expectScripts}`);
    if (sourceOpened) add(`${SOURCE_BOARD_ID} 의 프로젝트 연결은 그대로`, sourceOpened?.project?.projectId === projectId && sourceOpened?.project?.status === 'connected', `projectId=${sourceOpened?.project?.projectId}`);
  }
  const memberships = deskMemberships(facts.desk, memberIds);
  add('Desk 의 카드 소속이 모두 새 보드', memberships.every(item => item.boardId === options.boardId), memberships.map(item => `${item.id}→${item.boardId || '없음'}`).join(', '));
  const owners = new Map();
  for (const projection of Object.values(facts.desk?.state?.boardProjections?.projections || {})) for (const member of projection.members || []) owners.set(member.viewId, [...(owners.get(member.viewId) || []), projection.id]);
  add('카드 한 장은 한 보드에만(D-V1)', memberIds.every(id => (owners.get(id) || []).length === 1), memberIds.map(id => `${id}:${(owners.get(id) || []).length}`).join(', '));
  return checks;
}

export function checkReverted({ facts, options, before, projectAfter = null, sourceOpened = null, projectId = null, previousActiveAgendaId = null, windowActiveAgendaId = null }) {
  const memberIds = options.memberIds || DEV_CARD_IDS;
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const projections = Object.values(facts.desk?.state?.boardProjections?.projections || {});
  add('Desk 에 새 보드의 열린 영역이 없음', !projections.some(projection => projection.boardId === options.boardId), `열린 보드: ${projections.map(projection => projection.boardId).join(', ') || '없음'}`);
  const now = deskMemberships(facts.desk, memberIds);
  add('카드 3장이 Desk 에 그대로 있음', now.every(item => item.present), now.map(item => `${item.id}:${item.present ? '있음' : '없음'}`).join(', '));
  const expected = new Map((before || []).map(item => [item.id, item.boardId || null]));
  add('카드 소속이 실행 전과 같음', now.every(item => (item.boardId || null) === (expected.has(item.id) ? expected.get(item.id) : null)),
    now.map(item => `${item.id}→${item.boardId || '없음'} (전: ${expected.get(item.id) || '없음'})`).join(', '));
  if (previousActiveAgendaId) {
    const bridgeActive = facts.desk?.state?.desk?.activeAgendaId ?? null;
    add('현재 보드가 실행 전과 같음', (windowActiveAgendaId ?? bridgeActive) === previousActiveAgendaId,
      `${windowActiveAgendaId !== null ? '창' : '브리지 Desk 저장본'} 의 activeAgendaId=${windowActiveAgendaId ?? bridgeActive} (전: ${previousActiveAgendaId})`);
  }
  if (projectId !== undefined) add('새 보드의 프로젝트 연결 해제', !projectAfter?.project, projectAfter?.project ? `아직 연결됨 ${projectAfter.project.projectId}` : '연결 없음');
  if (sourceOpened) add(`${SOURCE_BOARD_ID} 의 프로젝트 연결은 그대로`, sourceOpened?.project?.status === 'connected' && (!projectId || sourceOpened.project.projectId === projectId), `projectId=${sourceOpened?.project?.projectId}`);
  const stillListed = facts.boards.find(board => board.boardId === options.boardId);
  add('(정보) 브리지 보드 표의 이력', true, stillListed ? `'${options.boardId}' 는 브리지 보드 표에 이력(rev ${stillListed.headRevision})으로 남음 — 삭제 경로 없음` : '없음');
  return checks;
}

export const formatChecks = checks => checks.map(check => `  ${check.ok ? 'PASS' : 'FAIL'}  ${check.name} — ${check.detail}`).join('\n');

// ───────────────────────── state file ─────────────────────────
// The record of what was there before --apply sits next to this script (state/), so the revert run finds it whatever TMPDIR is.
export function defaultStateFile(options) {
  if (options?.stateFile) {
    if (hasUnsafePathChars(options.stateFile)) throw new Error('허용되지 않는 state 파일 경로');
    return options.stateFile;
  }
  if (!validPort(options?.port) || typeof options?.boardId !== 'string' || !BOARD_ID.test(options.boardId)) {
    throw new Error('올바른 포트와 boardId 가 필요합니다');
  }
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'state', `${options.port}-${options.boardId}.json`);
}
function assertSafeRegularOutput(file) {
  if (hasUnsafePathChars(file)) throw new Error('허용되지 않는 출력 파일 경로');
  let stat = null;
  try { stat = fs.lstatSync(file); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) throw new Error(`심볼릭 링크 또는 비일반 파일에는 쓸 수 없습니다: ${file}`);
}
function writeFileSafely(file, content) {
  assertSafeRegularOutput(file);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.egdesk-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`;
  let created = false;
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
    created = true;
    assertSafeRegularOutput(file);
    fs.renameSync(tmp, file);
    created = false;
  } finally {
    if (created) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  }
}
function writeState(file, state) { writeFileSafely(file, JSON.stringify(state, null, 2)); }
function readState(file) {
  try {
    if (hasUnsafePathChars(file)) return null;
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STATE_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

// ───────────────────────── runners ─────────────────────────
async function pollFor(predicate, seconds, intervalMs = 2000) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > end) return null;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
}

async function runWindow(options, fn, params, label) {
  if (options.marionettePort) return marionetteCall(options.marionettePort, fn, params);
  const file = path.join(path.dirname(defaultStateFile(options)), `${label}-snippet.js`);
  writeFileSafely(file, `${consoleSnippet(fn, params)}\n`);
  console.log(`\n[dev-board] 창 단계: Browser Console(Ctrl+Shift+J)에 아래 한 줄을 붙여 넣고 Enter. 같은 내용이 ${file} 에도 있습니다.\n`);
  console.log(consoleSnippet(fn, params));
  console.log('\n[dev-board] 붙여 넣은 뒤 브리지에 결과가 나타날 때까지 기다립니다 (최대 %d초).', options.waitSeconds);
  return null;
}

export async function runApply(options, out = console.log) {
  const guardErrors = runtimeGuardErrors(options);
  if (guardErrors.length) { out(`[dev-board] 막힘: ${guardErrors.join('; ')}`); return { exitCode: 1 }; }
  const memberIds = [...DEV_CARD_IDS];
  const opts = { ...options, memberIds };
  const mode = options.apply ? 'apply' : 'dry-run';
  const facts = await readFacts(options.port, { boardId: options.boardId, memberIds });
  let windowFacts = null;
  if (options.marionettePort) { try { windowFacts = await marionetteCall(options.marionettePort, devBoardWindowRead, { boardId: options.boardId, memberIds }); } catch (error) { facts.errors.push(`창 읽기 실패: ${error.message}`); } }
  const plan = planApply(facts, opts, windowFacts);
  out(formatPlan({ mode, options: opts, plan }));
  if (!options.apply) return { exitCode: plan.blockers.length ? 1 : 0, plan };
  if (plan.blockers.length) { out('\n[dev-board] 막힘이 있어 쓰지 않았습니다.'); return { exitCode: 1, plan }; }

  const stateFile = defaultStateFile(options);
  const preState = { savedAt: new Date().toISOString(), port: options.port, boardId: options.boardId, title: options.title, memberIds,
    before: windowFacts?.before || plan.memberships.map(({ id, boardId, title, projectionId }) => ({ id, boardId, title, projectionId, present: true })),
    boards: facts.boards.map(board => ({ boardId: board.boardId, headRevision: board.headRevision })), deskGeneration: facts.desk?.generation ?? null,
    agendaBefore: windowFacts?.agenda || deskAgendaBefore(facts.desk),
    sourceProject: plan.sourceProject, projectRoot: options.projectRoot };
  writeState(stateFile, preState);
  out(`\n[dev-board] 실행 전 상태를 ${stateFile} 에 기록했습니다 (되돌리기가 이 파일을 읽습니다).`);

  let projectId = plan.sourceProject?.projectId || null;
  let projectTitle = plan.sourceProject?.title || null;
  let sourceScripts = null;
  if (options.projectRoot && !projectId) {
    const opened = await openProject(options.port, SOURCE_BOARD_ID);
    projectId = opened?.project?.projectId || null;
    out(`[dev-board] ${SOURCE_BOARD_ID} 의 프로젝트(projects/open): ${projectId || '연결 없음'}`);
  }
  if (options.projectRoot) {
    const attached = await attachProjectFolder(options.port, { boardId: options.boardId, absolutePath: options.projectRoot, title: plan.sourceProject?.title });
    out(`[dev-board] 1. 프로젝트 연결됨: boardId=${options.boardId}, projectId=${attached.projectId}, 상태=${attached.status}, 스크립트 ${attached.scripts?.length ?? 0}개`);
    if (projectId && attached.projectId !== projectId) {
      await detachProject(options.port, options.boardId);
      out(`[dev-board] 중단: 이 폴더의 프로젝트(${attached.projectId})가 ${SOURCE_BOARD_ID} 의 프로젝트(${projectId})와 다릅니다. 방금 한 연결을 해제했습니다. --project-root 를 확인하세요.`);
      return { exitCode: 1, plan };
    }
    projectId = attached.projectId; sourceScripts = attached.scripts?.length ?? null;
    // The reference title is what the window itself would adopt: the name the bridge reports for this Board's folder (projects/open: name || title).
    const shown = await openProject(options.port, options.boardId);
    projectTitle = shown?.project?.name || shown?.project?.title || attached.title || plan.sourceProject?.title || path.basename(options.projectRoot);
    writeState(stateFile, { ...preState, projectId, attachedBoardId: options.boardId });
  }
  const params = { boardId: options.boardId, title: options.title, memberIds, waitProjectMs: options.projectRoot ? 4000 : 0, project: options.projectRoot && projectId ? { projectId, title: projectTitle } : null };
  let windowResult = await runWindow(options, devBoardWindowApply, params, 'window-apply');
  if (windowResult) {
    out(`[dev-board] 2-4. 창 단계 결과: ${JSON.stringify(windowResult)}`);
    if (windowResult.agendaBefore) writeState(stateFile, { ...readState(stateFile), agendaBefore: windowResult.agendaBefore });
    if (!windowResult.ok) return { exitCode: 1, plan, windowResult };
  }
  const appeared = await pollFor(async () => {
    const next = await readFacts(options.port, { boardId: options.boardId, memberIds });
    const body = headBody(next.target);
    const projectOk = !projectId || body?.agenda?.project?.projectId === projectId;
    const deskOk = deskMemberships(next.desk, memberIds).every(item => item.boardId === options.boardId);
    return next.target && body && projectOk && deskOk ? next : null;
  }, windowResult ? 40 : options.waitSeconds);
  const finalFacts = appeared || await readFacts(options.port, { boardId: options.boardId, memberIds });
  const opened = projectId ? await openProject(options.port, options.boardId) : null;
  const sourceOpened = projectId ? await openProject(options.port, SOURCE_BOARD_ID) : null;
  const checks = checkApplied({ facts: finalFacts, options: opts, projectId, expectScripts: sourceScripts, openedProject: opened, sourceOpened });
  out(`\n검증 (브리지 읽기)\n${formatChecks(checks)}`);
  const failed = checks.filter(check => !check.ok);
  out(failed.length ? `\n결과: 실패 ${failed.length}건 — 되돌리려면 \`${revertCommand()} --port ${options.port} --apply\` 를 실행하세요.` : '\n결과: 모두 통과');
  return { exitCode: failed.length ? 1 : 0, plan, checks, windowResult, finalFacts };
}

export async function runRevert(options, out = console.log) {
  const guardErrors = runtimeGuardErrors(options);
  if (guardErrors.length) { out(`[dev-board] 막힘: ${guardErrors.join('; ')}`); return { exitCode: 1 }; }
  const memberIds = [...DEV_CARD_IDS];
  const opts = { ...options, memberIds };
  const stateFile = defaultStateFile(options);
  const state = readState(stateFile);
  const hasValidState = !!(state && Array.isArray(state.before));
  const missingStateBlocked = !hasValidState && !options.forceWithoutState;
  const facts = await readFacts(options.port, { boardId: options.boardId, memberIds });
  const lines = [];
  lines.push(`[dev-board] 모드: ${options.apply ? 'APPLY (되돌리기 실행)' : 'dry-run (쓰기 없음)'} · 되돌리기 · 대상 브리지 127.0.0.1:${options.port}${options.marionettePort ? ` · 창: Marionette ${options.marionettePort}` : ' · 창: Browser Console 붙여넣기'}`);
  if (!facts.reachable) { lines.push(`막힘: ${facts.errors.join('; ')}`); out(lines.join('\n')); return { exitCode: 1 }; }
  const now = deskMemberships(facts.desk, memberIds);
  const restore = hasValidState ? state.before : memberIds.map(id => ({ id, boardId: null }));
  lines.push(hasValidState
    ? `실행 전 기록: ${stateFile} (${state.savedAt})`
    : options.forceWithoutState
      ? `주의: 실행 전 기록(${stateFile})이 없지만 --force-without-state 가 지정되어 카드를 '보드 없음'으로 되돌립니다`
      : `막힘: 실행 전 기록(${stateFile})이 없습니다 — 기록 없이는 아무것도 지우지 않고 멈춥니다 (강제 실행이 필요할 때만 --force-without-state 를 붙이세요)`);
  lines.push('지금 소속: ' + now.map(item => `${item.id}→${item.boardId || '없음'}`).join(', '));
  lines.push('되돌릴 소속: ' + restore.map(item => `${item.id}→${item.boardId || '없음'}`).join(', '));
  const boardListed = facts.boards.find(board => board.boardId === options.boardId);
  lines.push(`브리지 보드 표: ${boardListed ? `'${options.boardId}' rev ${boardListed.headRevision} (되돌려도 이력으로 남음: 삭제 경로 없음)` : `'${options.boardId}' 없음`}`);
  lines.push('순서: 1) 카드마다 View bar 의 보드 메뉴로 원래 보드로 옮기기/빼기  2) 옛 보드 저장  3) 비어 있는 새 보드 닫기(__egdesk.boards.close, force)  4) __egdesk.agenda.delete(..., {confirmed:true}) → 휴지통  5) 브리지: /v1/files/projects/detach {boardId}  6) 읽기 검증');
  out(lines.join('\n'));
  if (!options.apply) {
    out(missingStateBlocked
      ? '\n결과: dry-run 완료 — 실행 전 기록이 없어 --apply 를 붙여도 아무것도 지우지 않고 멈춥니다.'
      : '\n결과: dry-run 완료 — 아무것도 쓰지 않았습니다. 실행하려면 --apply 를 붙이세요.');
    return { exitCode: 0 };
  }
  if (missingStateBlocked) {
    out(`\n[dev-board] 막힘: 실행 전 기록(${stateFile})이 없어 아무것도 지우지 않고 멈췄습니다. --state-file 로 기록을 지정하거나, 기록 없이 강제 실행할 때만 --force-without-state 를 붙이세요.`);
    return { exitCode: 1, blocked: 'STATE_FILE_MISSING' };
  }

  const previousActive = state?.agendaBefore?.activeAgendaId ? { id: state.agendaBefore.activeAgendaId, closed: !!state.agendaBefore.closed, projectionBoardId: state.agendaBefore.projectionBoardId || null } : null;
  const params = { boardId: options.boardId, restore: restore.map(item => ({ id: item.id, boardId: item.boardId || null })), previousActive, allowDeleteClosed: hasValidState || !!options.forceWithoutState };
  const result = await runWindow(options, devBoardWindowRevert, params, 'window-revert');
  if (result) { out(`[dev-board] 창 단계 결과: ${JSON.stringify(result)}`); if (!result.ok) return { exitCode: 1, result }; }
  const detached = await detachProject(options.port, options.boardId);
  out(`[dev-board] 프로젝트 연결 해제: ${JSON.stringify(detached?.result || detached)}`);
  const settled = await pollFor(async () => {
    const next = await readFacts(options.port, { boardId: options.boardId, memberIds });
    return !Object.values(next.desk?.state?.boardProjections?.projections || {}).some(projection => projection.boardId === options.boardId)
      && deskMemberships(next.desk, memberIds).every(item => (item.boardId || null) === ((restore.find(entry => entry.id === item.id) || {}).boardId || null)) ? next : null;
  }, result ? 40 : options.waitSeconds);
  const finalFacts = settled || await readFacts(options.port, { boardId: options.boardId, memberIds });
  const projectAfter = await openProject(options.port, options.boardId);
  const sourceOpened = await openProject(options.port, SOURCE_BOARD_ID);
  const checks = checkReverted({ facts: finalFacts, options: opts, before: restore, projectAfter, sourceOpened, projectId: state?.projectId ?? state?.sourceProject?.projectId ?? null,
    previousActiveAgendaId: previousActive ? previousActive.id : null, windowActiveAgendaId: result?.activeAgendaId ?? null });
  out(`\n검증 (브리지 읽기)\n${formatChecks(checks)}`);
  const failed = checks.filter(check => !check.ok);
  out(failed.length ? `\n결과: 실패 ${failed.length}건` : '\n결과: 모두 통과');
  return { exitCode: failed.length ? 1 : 0, result, checks };
}

export async function main(argv = process.argv.slice(2), { forceMode = null } = {}) {
  const options = parseArgs(argv);
  if (forceMode === 'revert') options.revert = true;
  if (options.help) { console.log(USAGE); return 0; }
  if (options.errors.length) { console.error(`[dev-board] 인자 오류:\n  - ${options.errors.join('\n  - ')}\n\n${USAGE}`); return 2; }
  try { return (options.revert ? await runRevert(options) : await runApply(options)).exitCode; }
  catch (error) { console.error(`[dev-board] 실패: ${error.message}`); return 1; }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = await main();
