/**
 * EGDeskNativeBriefBuilders.sys.mjs: the resource summary and the memory summaries as widget cards
 * (Top 4, EGDESK_DESK_AUTHORING_PLUS, default off).
 *
 * Pure functions: what a screen or the bridge already read goes in, one or two checked widgets come out.
 * Nothing here draws, waits or asks for anything, and nothing handed in is written to.
 *
 * A bundle is { ok: true, bundleKey, widgets: [{ nativeBriefKey, spec }] } or { ok: false, reason, error }.
 * The keys stay the same from one time to the next, so that a card that is open can be renewed in place.
 *
 * Two promises hold for every card: a figure nobody measured is said to be missing, never made up, and no
 * forbidden memory, raw id, folder on this computer or secret gets in.
 */
import { validateVisualWidgetSpec } from './EGDeskVisualWidgets.sys.mjs';

const MAX_STEPS = 8; // what a timeline, a bar chart and the ring around a topic can hold
const MAX_ROWS = 12; // what a table can hold
const WAITING = '관측 대기';
const NAMELESS_TOPIC = '이름 없는 주제';
const NAMELESS_MEMORY = '이름 없는 기억';

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const recordOf = value => (isRecord(value) ? value : {});
const listOf = value => (Array.isArray(value) ? value : []);
const lower = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const joined = (...parts) => parts.filter(Boolean).join(' · ');

const refuse = (reason, error) => ({ ok: false, reason, error });

// ---- 1. words that may be shown ----

const LINE_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const INVISIBLE_RE = /[\u00ad\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const HIDDEN = '[REDACTED]';
// Keys by the way they begin, in capitals or small letters. Where an ordinary word could begin the same way ("desk-", "asia"), only at the start of a word.
const SECRET_RE = new RegExp([
  String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)`,
  String.raw`(?<![A-Z])Bearer\s+[A-Z0-9._~+/=-]{8,}`,
  String.raw`(?<![A-Z0-9])eyJ[A-Z0-9_-]{8,}\.[A-Z0-9_-]{8,}\.[A-Z0-9_-]{4,}`,
  String.raw`(?<![A-Z0-9])(?:sk|pk|rk)_(?:live|test)_[A-Z0-9_-]{10,}`,
  String.raw`(?<![A-Z0-9])(?:AKIA|ASIA(?=[A-Z]{0,15}\d))[A-Z0-9]{16}`,
  String.raw`gh[pousr]_[A-Z0-9]{20,}|github_pat_[A-Z0-9_]{20,}|glpat-[A-Z0-9_-]{16,}|xox[abprs]-[A-Z0-9-]{10,}|ya29\.[A-Z0-9._-]{16,}`,
  String.raw`(?<![A-Z0-9_./-])1\/\/0[A-Z0-9._-]{20,}`,
  String.raw`(?<=:\/\/)[^\s/@]+:[^\s/@]+(?=@)`,
].join('|'), 'gi');
// These also begin names and phrases ("SK-sample-contract", "basic information"): in letters other than the usual ones, what is plainly words stays.
const PLAIN_WORD = '(?:[A-Za-z][a-z]{0,13}|[A-Z]{2,14}|20[0-9]{2})';
const NOT_WORDS = String.raw`(?!${PLAIN_WORD}(?:[-._/]${PLAIN_WORD}){0,12}[-._/]?(?![A-Za-z0-9._~+/=-]))`;
const WORDLIKE_SECRET_RE = new RegExp([
  String.raw`(?<![A-Za-z0-9])(?:sk-|(?:SK|Sk|sK)-${NOT_WORDS})[A-Za-z0-9_-]{12,}`,
  String.raw`(?<![A-Za-z0-9])[Bb][Aa][Ss][Ii][cC]\s+${NOT_WORDS}[A-Za-z0-9._~+/=-]{8,}`,
  String.raw`AIza[A-Za-z0-9_-]{20,}|(?<![A-Za-z0-9])[Aa][Ii][Zz][Aa]${NOT_WORDS}[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}`,
].join('|'), 'g');
const VALUE = String.raw`(?:"[^"]+(?:"|$)|'[^']+(?:'|$)|[^\s,;]+)`;
// "비밀번호: ...", "api_key=...": the name of the secret stays, what it is does not.
const NAMED_SECRET_RE = new RegExp(String.raw`((?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd|secret|비밀\s*번호|패스워드|비번|암호(?!화)|시크릿(?:\s*키)?|(?:인증|액세스|리프레시)\s*토큰|(?:API|비밀|보안)\s*키)\s*[:=])\s*${VALUE}`, 'giu');
// "비밀번호는 ab12cd34": only when what follows looks like one, so that "비밀번호는 90일마다" stays.
const SPOKEN_SECRET_RE = /((?:비밀\s*번호|패스워드|비번)(?:은|는|이|가)?)\s+(?=[!-~]*\d)[!-~]{4,}/g;
const withoutSecrets = text => text.replace(SECRET_RE, HIDDEN).replace(WORDLIKE_SECRET_RE, HIDDEN).replace(NAMED_SECRET_RE, `$1 ${HIDDEN}`).replace(SPOKEN_SECRET_RE, `$1 ${HIDDEN}`);

// One path on this computer. A name in it may have spaces, so the words right after it may go too: too much is better than a folder.
const PATH_ROOT = String.raw`(?:file:\/{2,}|(?<![\p{L}\p{N}])[A-Za-z]:[\\/]|\\\\(?=[^\\\s])|(?<![\p{L}\p{N}])~[\\/]|\/(?:Users|home)\/|(?<![\p{L}\p{N}._~%/\\-])\/(?!\/|v\d+\/|api\/)(?=[^\s/]+\/))`;
const PATH_NAME = String.raw`[^\\/"'<>|:*?\x60]`;
const QUOTED_PATH_RE = new RegExp(String.raw`(["'\x60])${PATH_ROOT}.*?\1`, 'gu');
const PATH_RE = new RegExp(String.raw`${PATH_ROOT}(?:${PATH_NAME}{1,120}[\\/])*(?:${PATH_NAME}{0,60}?\.[A-Za-z][A-Za-z0-9]{0,7}(?![A-Za-z0-9])|[^\\/\s"'<>|:*?\x60]*)`, 'gu');
const ESCAPED_PATH_RE = /%2F(?:Users|home)%2F\S*/gi;

const RAW_ID_RE = /(?:[a-z]{1,24}[-_:]){0,3}(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{32,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{0,27}(?=\u2026))/gi;
// The inner ids of the memory end in a hash, a long number or a count. "fact-check-2026" and "node-exporter-v2" are names.
const KEY_NAME = '(?:chg|dream|turn|ans|log|prop|job|conf|occ|ref|snap|fact|node|subj)';
const KEY_MARK = String.raw`(?:(?=[a-f]*\d)[0-9a-f]{12,}|(?=[a-z]*\d+[a-z])[a-z0-9]{8,})(?![a-z0-9])`;
const INNER_KEY_RE = new RegExp(String.raw`(?<![\p{L}\p{N}_-])(?:(?:${KEY_NAME}-)+${KEY_MARK}(?:[-_][a-z0-9]+)*|(?:ontology|dream|nodes|snapshots)\/[\w./-]+)`, 'giu');
const ONLY_A_KEY_RE = /^(?:(?:(?:ans|log|turn)-)+\d+|(?:ontology|ontology-snapshot|snapshot|fact|subject|resource):\S+|\S+\.md)$/i;
const MAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

const EMPTY_PAIR_RE = /\(\s*\)|\[\s*\]|\{\s*\}|"\s*"|'\s*'|“\s*”|‘\s*’|「\s*」/g;
const LOOSE_ENDS_RE = /^[\s·,:;|>-]+|[\s·,:;|>-]+$/g;

function cut(text, max) {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 2);
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 2 : max - 1).trimEnd()}…`;
}

// On one line and without what is not seen, so that padding cannot move a key to where the text is cut. What the cut may have gone through is left out.
function oneLine(raw) {
  const text = raw.slice(0, 40_000).replace(LINE_CONTROL_RE, ' ').replace(INVISIBLE_RE, '').replace(LONE_SURROGATE_RE, '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (raw.length <= 40_000 && text.length <= 4000) return text;
  return text.slice(0, 4000).replace(/[\ud800-\udbff]$|(?<![!-~])[!-~]+$/, '').trim();
}

// A dash between two figures or two joined words means "to", one before a figure is a minus, any other parts two clauses.
const withoutDashes = text => text
  .replace(/(?<=\d) ?\u2013 ?(?=\d)|(?<=\S)\u2013(?=\S)/g, '~')
  .replace(/(?<!\S)\u2013(?=\d)/g, '-')
  .replace(/^[\u2013\u2014] ?| ?[\u2013\u2014]$/g, '')
  .replace(/ ?[\u2013\u2014] ?/g, ', ');

/** What may be shown of a text from outside, on one line. `ofBridge`: a sentence or label of the bridge, told without long dashes and without the mail address of an account. */
function words(raw, max, { ofBridge = false } = {}) {
  if (typeof raw !== 'string' && !Number.isFinite(raw)) return '';
  const plain = ofBridge ? withoutDashes(oneLine(String(raw))) : oneLine(String(raw));
  if (ONLY_A_KEY_RE.test(plain)) return '';
  const told = withoutSecrets(plain);
  let rest = told.replace(QUOTED_PATH_RE, '').replace(PATH_RE, '').replace(ESCAPED_PATH_RE, '').replace(INNER_KEY_RE, '').replace(RAW_ID_RE, '');
  if (ofBridge) rest = rest.replace(MAIL_RE, '');
  if (rest !== told) rest = withoutSecrets(rest).replace(EMPTY_PAIR_RE, ' ').replace(LOOSE_ENDS_RE, '');
  return cut(rest.replace(/\s+/g, ' ').trim(), max);
}

// The same key for the same thing each time: the id itself where it is a plain word, else a short mark that does not give it away.
function safeKey(raw) {
  const id = typeof raw === 'string' ? raw : '';
  if (/^[A-Za-z0-9._-]{1,48}$/.test(id) && words(id, 64) === id) return id;
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < id.length; i += 1) {
    a = Math.imul(a ^ id.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ id.charCodeAt(i), 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `t-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

// ---- 2. what must not be remembered is not told ----
// The rules of EGDeskOntologyMapV2 (filterProhibitedGraph), written again because this module stands alone, plus the marks
// for what was deleted, forgotten or private. The tests hold the two side by side.

const PUT_OUT_OF_SIGHT = ['tombstone', 'tombstoned', 'deleted', 'forgotten', 'erased', 'private', 'sensitive', 'secret'];
const FORBIDDEN_WORDS = new Set(['prohibited', 'forbidden', 'forbid', 'prohibit', 'never', 'do_not_remember', 'prohibition', 'memory_forbid', 'dream_forbid', ...PUT_OUT_OF_SIGHT]);
const FORBIDDEN_FLAGS = ['prohibited', 'forbidden', 'forbid', 'doNotRemember', 'isPrivate', ...PUT_OUT_OF_SIGHT];
const isForbidden = record => isRecord(record)
  && (FORBIDDEN_FLAGS.some(flag => record[flag] === true) || ['status', 'memoryPolicy', 'visibility', 'type', 'kind'].some(field => FORBIDDEN_WORDS.has(lower(record[field]))));

// By list of the graph: the names a record goes by, and what it hangs on. What hangs on something forbidden is forbidden too.
const GRAPH_RECORDS = {
  nodes: [['id'], ['subjectId', 'about', 'aboutConceptId', 'partId', 'targetId', 'snapshotId']],
  snapshots: [['snapshotId', 'id', 'rootRef'], ['subjectId', 'rootConceptId', 'conceptId']],
  occurrences: [['refId', 'id'], ['conceptId', 'subjectId', 'snapshotId', 'parentRef', 'snapshotDocId']],
  facts: [['id', 'factId', 'nodeId'], ['subjectId', 'aboutConceptId', 'partId', 'targetId', 'snapshotId']],
};
const RULE_LISTS = ['prohibitions', 'tombstones', 'doNotRemember', 'forbidRules'];
const RULE_TARGETS = ['factId', 'nodeId', 'targetId', 'snapshotId', 'refId', 'id', 'subjectId', 'conceptId'];
const plainId = value => (typeof value === 'string' ? value.trim().normalize('NFC').replace(/^ontology(?:-snapshot)?:/, '') : '');

function forbiddenIn(graph) {
  const ids = new Set();
  const add = (record, fields) => { for (const field of fields) { const id = plainId(record?.[field]); if (id) ids.add(id); } };
  const has = value => ids.has(plainId(value));

  for (const name of RULE_LISTS) {
    for (const rule of listOf(graph?.[name])) add(typeof rule === 'string' ? { id: rule } : rule, RULE_TARGETS);
  }
  for (const entry of listOf(graph?.membrainLog)) {
    if (!isForbidden(entry) && entry?.provenance?.prohibited !== true && entry?.provenance?.forbidden !== true) continue;
    add(entry, ['targetId', 'factId', 'nodeId', 'snapshotId']);
    for (const change of [entry.added, entry.removed, entry.changes].flatMap(listOf)) {
      add(change, ['key']);
      for (const record of [change?.record, change?.before, change?.after]) add(record, ['id', 'snapshotId', 'refId']);
    }
  }
  let before = -1;
  while (ids.size !== before) {
    before = ids.size;
    for (const [name, [names, ties]] of Object.entries(GRAPH_RECORDS)) {
      for (const record of listOf(graph?.[name])) {
        if (isForbidden(record) || [...names, ...ties].some(field => has(record?.[field]))) add(record, names);
      }
    }
  }
  return { has };
}

// ---- 3. a checked bundle ----

function bundleOf(bundleKey, cards, now) {
  const widgets = [];
  for (const [part, spec] of Object.entries(cards)) {
    if (!spec) continue;
    const checked = validateVisualWidgetSpec(spec, { now });
    if (!checked.ok) return refuse('bad-widget', checked.error);
    widgets.push({ nativeBriefKey: `${bundleKey}:${part}`, spec: checked.widget });
  }
  return { ok: true, bundleKey, widgets };
}

function attempt(build, input, options) {
  try {
    const now = Number.isFinite(options?.now) ? options.now : Date.now();
    return build(input, now);
  } catch {
    return refuse('unreadable', '요약할 내용을 읽지 못했습니다.');
  }
}

const metricsCard = (title, subtitle, items) => ({ widgetType: 'chart', variant: 'metrics', title, subtitle, items });
const timelineCard = (title, subtitle, items) => ({ widgetType: 'diagram', variant: 'timeline', title, subtitle, items });
const partOf = (total, max, unit) => (total > max ? `${total}${unit} 중 ${max}${unit} 표시` : '');

// The steps that need a look come first when not all fit; of what is over, the latest. They stay in the order they came in.
const STEP_RANK = { blocked: 0, active: 1, pending: 2, done: 3 };
function fittingSteps(steps) {
  if (steps.length <= MAX_STEPS) return steps;
  return steps
    .map((step, index) => ({ step, index }))
    .sort((a, b) => STEP_RANK[a.step.status] - STEP_RANK[b.step.status] || (a.step.status === 'done' ? b.index - a.index : a.index - b.index))
    .slice(0, MAX_STEPS)
    .sort((a, b) => a.index - b.index)
    .map(({ step }) => step);
}

// ---- 4. resources ----

const BACKLOG_NAMES = { unresolvedConflicts: '충돌', openQuestions: '열린 질문', activeGoals: '진행 목표', nearDuplicateTopics: '유사 주제', pendingDreamTurns: '기억 정리' };
const amount = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const ratio = value => (amount(value) === null ? null : Math.min(1, value));
const percent = value => Math.round(value * 100);
const resourceWords = (raw, max) => words(raw, max, { ofBridge: true });

function timeLeft(resetsAt, now) {
  const minutes = Math.max(1, Math.round((resetsAt - now) / 60_000)), hours = Math.round(minutes / 60);
  if (minutes < 60) return `약 ${minutes}분 후 초기화`;
  if (hours < 48) return `약 ${hours}시간 후 초기화`;
  return `약 ${Math.floor(hours / 24)}일${hours % 24 ? ` ${hours % 24}시간` : ''} 후 초기화`;
}

function readQuota(raw, now) {
  if (!isRecord(raw)) return null;
  const held = { ...raw, ...recordOf(raw.capacity) };
  const used = ratio(held.usedRatio);
  const left = ratio(held.remainingRatio) ?? (used === null ? null : 1 - used);
  if (left === null) return null;
  const paid = held.isPaidCredit === true;
  const resets = amount(held.resetsAtMs) ?? amount(held.resetsAt) ?? (typeof held.resetsAt === 'string' ? Date.parse(held.resetsAt) : NaN);
  const resetsAt = Number.isFinite(resets) ? resets : null;
  if (!paid && resetsAt !== null && resetsAt <= now) return null; // read before it was filled up again: nobody knows what is left now
  const engine = resourceWords(held.engineId, 24);
  const name = resourceWords(held.label, 48) || engine || '이름 없는 할당량';
  const percentLeft = percent(left);
  return {
    key: JSON.stringify([held.engineId, name, paid, resetsAt, percentLeft]),
    engine, name, percentLeft, paid, resetsAt,
    runsOut: held.perishable === true && !paid && resetsAt !== null,
    pressure: ratio(held.expiryPressure) ?? 0,
  };
}

// The answer of the bridge keeps the quotas under `evaluation` and among the memory nodes, not at the top. All places are read; the same quota is told once.
function readQuotas(payload, evaluation, now) {
  const quotas = [], known = new Map();
  for (const source of [payload.quotas, evaluation.breakdown?.quotas, listOf(payload.ontologyResourceNodes).filter(node => node?.capacity)]) {
    const seen = new Map();
    for (const raw of listOf(source).slice(0, 64)) {
      const quota = readQuota(raw, now);
      if (!quota) continue;
      const twins = known.get(quota.key) || [], nth = seen.get(quota.key) || 0;
      seen.set(quota.key, nth + 1);
      if (twins[nth]) {
        twins[nth].pressure = Math.max(twins[nth].pressure, quota.pressure);
        continue;
      }
      known.set(quota.key, [...twins, quota]);
      quotas.push(quota);
    }
  }
  return quotas;
}

function quotaTile(quotas, now) {
  const [atRisk] = quotas.filter(quota => quota.runsOut).sort((a, b) => b.pressure - a.pressure || a.resetsAt - b.resetsAt);
  const quota = atRisk || quotas[0];
  if (!quota) return { label: '할당량 상태', value: WAITING, delta: '확인된 할당량이 없습니다' };
  return {
    label: atRisk ? '다 못 쓰고 남을 수 있는 한도' : '할당량 상태',
    value: atRisk ? `${quota.percentLeft}% 남음` : `${quota.percentLeft}%`,
    delta: joined(quota.name, whenOf(quota, now)),
    tone: quota.percentLeft <= 15 ? 'warn' : 'primary',
  };
}

const whenOf = (quota, now) => (quota.paid ? '만료 없음' : quota.resetsAt === null ? '초기화 일정 없음' : timeLeft(quota.resetsAt, now));

function backlogTile(payload, evaluation) {
  const backlog = recordOf(payload.backlog ?? evaluation.breakdown?.backlog);
  const wiki = recordOf(payload.surplusSandboxPlan?.wikiSummary);
  const counts = Object.entries(BACKLOG_NAMES).map(([key, name]) => [name, amount(backlog[key])]).filter(([, count]) => count !== null);
  const total = counts.reduce((sum, [, count]) => sum + Math.floor(count), 0);
  const expired = Math.floor(amount(wiki.expiredCount) ?? 0), stale = Math.floor(amount(wiki.staleRefsCount) ?? 0);
  const label = '밀린 정리 항목';
  if (total > 0) {
    const parts = counts.filter(([, count]) => count >= 1).map(([name, count]) => `${name} ${Math.floor(count)}`);
    return { label, value: `${total}건`, delta: joined(...parts, expired + stale > 0 && `위키 점검 ${expired + stale}건 별도`), tone: 'primary' };
  }
  if (expired + stale > 0) return { label, value: `${expired + stale}건`, delta: joined(expired > 0 && `만료 기억 ${expired}`, stale > 0 && `오래된 참조 ${stale}`), tone: 'primary' };
  return counts.length ? { label, value: '0건', delta: '지금 밀린 항목이 없습니다' } : { label, value: WAITING };
}

function machineTiles(evaluation, telemetry) {
  const measured = evaluation.telemetryAvailable !== false && telemetry.telemetryAvailable !== false;
  const headroom = measured ? ratio(evaluation.headroom) : null;
  const workers = amount(evaluation.recommendedConcurrency);
  const room = headroom === null
    ? { label: '로컬 여유도', value: WAITING, delta: '배경 제안 보류' }
    : {
      label: '로컬 여유도',
      value: `${percent(headroom)}%`,
      delta: evaluation.shouldPauseBackground === true ? '배경 제안 보류' : workers === null ? '' : `동시 작업 권장 ${Math.floor(workers)}개`,
      tone: headroom >= 0.65 ? 'good' : headroom >= 0.35 ? 'primary' : 'warn',
    };

  // Beside a machine that was not measured the bridge still sends usual values (a free disk, full power): they are not told.
  const cpu = measured ? amount(telemetry.cpuPct) : null, memory = measured ? ratio(telemetry.memUsedRatio) : null, disk = measured ? amount(telemetry.diskFreeGb) : null;
  const battery = amount(telemetry.batteryPct), load = amount(evaluation.physicalLoad) ?? 0;
  const power = !measured ? '' : telemetry.onAcPower === true ? '전원 연결됨' : telemetry.onAcPower === false && battery !== null ? `배터리 ${Math.round(Math.min(100, battery))}%` : '';
  const state = joined(cpu !== null && `CPU ${Math.round(Math.min(100, cpu))}%`, memory !== null && `RAM ${percent(memory)}%`);
  return [room, {
    label: '기기 상태',
    value: state || WAITING,
    delta: joined(disk !== null && `디스크 여유 ${disk >= 10 ? Math.round(disk) : Math.round(disk * 10) / 10}GB`, power),
    tone: !state ? 'neutral' : load >= 0.75 ? 'bad' : load >= 0.45 ? 'warn' : 'neutral',
  }];
}

function quotaBars(quotas, now) {
  const named = new Map();
  for (const { name } of quotas) named.set(name, (named.get(name) || 0) + 1);
  return {
    widgetType: 'chart', variant: 'bar', title: '남은 할당량', subtitle: joined('남은 비율 기준', partOf(quotas.length, MAX_STEPS, '개')), unit: '%', max: 100,
    items: quotas.slice(0, MAX_STEPS).map(quota => ({
      label: named.get(quota.name) > 1 && quota.engine ? `${cut(quota.name, 20)} (${quota.engine})` : quota.name,
      value: quota.percentLeft,
      caption: whenOf(quota, now),
      tone: quota.percentLeft <= 15 ? 'warn' : 'primary',
    })),
  };
}

function tidyingCard(evaluation) {
  const actions = listOf(evaluation.suggestedBacklogActions)
    .map(action => ({ title: resourceWords(action?.title, 64), count: amount(action?.count) }))
    .filter(action => action.title);
  if (!actions.length) return null;
  return timelineCard('권장 정리 항목', partOf(actions.length, MAX_STEPS, '개'), actions.slice(0, MAX_STEPS).map(({ title, count }) => ({
    title, time: count === null ? '' : `${Math.floor(count)}건`, status: 'pending',
  })));
}

function resourceBundle(payload, now) {
  if (!isRecord(payload) || payload.ok === false) return refuse('no-payload', '자원 현황을 아직 받지 못했습니다.');
  const evaluation = recordOf(payload.evaluation), telemetry = recordOf(payload.telemetry);
  const quotas = readQuotas(payload, evaluation, now);
  return bundleOf('resource-utilization', {
    metrics: metricsCard('자원 현황 요약', resourceWords(evaluation.explanation, 120), [...machineTiles(evaluation, telemetry), quotaTile(quotas, now), backlogTile(payload, evaluation)]),
    ...(quotas.length >= 2 ? { quotas: quotaBars(quotas, now) } : { actions: tidyingCard(evaluation) }),
  }, now);
}

/** The resource summary, from the answer of GET /v1/resource-utilization. */
export function buildResourceUtilizationNativeWidgets(payload, options) {
  return attempt(resourceBundle, payload, options);
}

// ---- 5. one topic ----

const GONE = new Set(['cancelled', 'canceled', 'retracted']);
const isFiltered = view => Boolean(lower(view.query)) || !['', 'all'].includes(lower(view.activeFilter)) || !['', 'all'].includes(lower(view.activeSliceFilter)) || view.hideSuperseded === true;
const viewIn = input => recordOf(isRecord(input?.hvm) ? input.hvm : input);
const noTopic = () => refuse('no-topic', '요약할 주제를 찾지 못했습니다.');

// One record of a topic as a step in time. What was replaced or called off is over, whatever else is said of it.
function memoryStep(entry, slice) {
  const cancelled = entry.retracted === true || entry.statusCue === '취소됨' || GONE.has(lower(entry.status));
  const live = !cancelled && entry.superseded !== true;
  const clashes = live && (entry.contradicts === true || entry.conflictKind === 'contradicts' || entry.conflictKind === 'protected_conflict');
  const confirmed = live && (entry.humanProtected === true || entry.humanConfirmed === true);
  const mark = clashes ? '충돌 · 확인 필요' : words(entry.statusCue, 20) || (cancelled ? '취소됨' : live ? '' : '이전 값');
  return {
    live, clashes, confirmed,
    order: cancelled || slice.slice === 'past' ? 0 : slice.slice === 'future' ? 3 : live ? 2 : 1,
    title: words(entry.title, 64) || NAMELESS_MEMORY,
    time: words(entry.provenance?.whenLabel, 28) || words(slice.label, 28),
    detail: joined(mark, confirmed && '내가 확정', words(entry.asOfLine || entry.provenance?.originLine || entry.bodyText, 80)),
    status: clashes ? 'blocked' : !live || slice.slice === 'past' ? 'done' : slice.slice === 'future' ? 'pending' : 'active',
  };
}

function relationsCard(label, related) {
  const around = related.slice(0, MAX_STEPS);
  return {
    widgetType: 'diagram', variant: 'flow', title: `${label} · 연관 주제`, subtitle: partOf(related.length, MAX_STEPS, '개'),
    nodes: [{ id: 'n-0', label, tone: 'primary' }, ...around.map((topic, i) => ({ id: `n-${i + 1}`, label: words(topic.label, 40) || NAMELESS_TOPIC }))],
    edges: around.map((topic, i) => ({ from: 'n-0', to: `n-${i + 1}`, label: amount(topic.relationCount) ? `연결 ${Math.floor(topic.relationCount)}건` : '' })),
  };
}

function subjectBundle(input, now) {
  const view = viewIn(input), topic = view.focusedTopic;
  if (!isRecord(topic) || !topic.id || (input.subjectId ?? topic.id) !== topic.id) return noTopic();
  const forbidden = forbiddenIn(input.graph);
  const mayTell = (record, ...ids) => isRecord(record) && !isForbidden(record) && !ids.some(forbidden.has);
  if (!mayTell(topic, topic.id) || listOf(view.topics).some(each => each?.id === topic.id && isForbidden(each))) return noTopic();

  const steps = listOf(topic.slices)
    .flatMap(slice => listOf(slice?.entries)
      .filter(entry => mayTell(entry, entry?.id, entry?.factId, entry?.snapshotId, String(entry?.itemKey ?? '').replace(/^[a-z_]+:/, '')))
      .map(entry => memoryStep(entry, slice)))
    .sort((a, b) => a.order - b.order);
  const related = listOf(topic.relatedSubjects).filter(each => mayTell(each, each?.id));
  const twins = listOf(topic.nearDuplicatePeers).filter(each => mayTell(each, each?.id, each?.topicId));

  const label = words(topic.label, 60) || NAMELESS_TOPIC;
  const count = test => steps.filter(test).length;
  const confirmed = count(step => step.confirmed), clashes = count(step => step.clashes);
  const seenThrough = isFiltered(view) ? '걸러 본 목록 기준' : '';
  const nothingYet = !steps.length && !listOf(topic.extras).length ? '아직 적힌 기억이 없습니다' : '';
  const shown = fittingSteps(steps);
  return bundleOf(`ontology-subject:${safeKey(topic.id)}`, {
    metrics: metricsCard(`${label} · 기억 현황`, seenThrough || nothingYet, [
      { label: '활성 기억', value: `${count(step => step.live)}건`, tone: 'primary' },
      { label: '직접 확정', value: `${confirmed}건`, tone: confirmed ? 'good' : 'neutral' },
      { label: '충돌 확인', value: `${clashes}건`, tone: clashes ? 'warn' : 'neutral' },
      { label: '전체 이력', value: `${steps.length}건` },
      ...(twins.length ? [{ label: '유사 주제', value: `${twins.length}건`, delta: words(twins[0].label, 48), tone: 'warn' }] : []),
    ]),
    ...(steps.length
      ? { timeline: timelineCard(`${label} · 시간 흐름`, joined(seenThrough, partOf(steps.length, MAX_STEPS, '건')), shown.map(({ title, time, detail, status }) => ({ title, time, detail, status }))) }
      : { relations: related.length ? relationsCard(label, related) : null }),
  }, now);
}

/** One topic of the memory map: `{ subjectId, hvm, graph }`, or the view itself. `graph` tells what must not be told. */
export function buildOntologySubjectNativeWidgets(input, options) {
  return attempt(subjectBundle, input, options);
}

// ---- 6. every topic ----

const FACT_TYPES = new Set(['fact', 'world_correction', 'plan_progress', 'schedule', 'event', 'agent_note']);
const PEOPLE = new Set(['person', 'human', 'user']);
const decidedByPerson = record => record?.humanDecision === true || PEOPLE.has(lower(record?.decisionOwner));
const isPutAway = node => (lower(node.status) === 'expired' && Boolean(node.expiredAt)) || (lower(node.status) === 'shelved' && Boolean(node.shelvedAt));

// A person said so: on the record itself, or in the log of how it came to be.
function isConfirmed(node, log) {
  if (decidedByPerson(node) || node.protectedByHuman === true || PEOPLE.has(lower(node.authority)) || PEOPLE.has(lower(node.authorRole))) return true;
  return log.some(entry => {
    if (entry.kind === 'conflict_resolve') return listOf(entry.changes).some(change => change?.collection === 'nodes' && change.key === node.id && decidedByPerson(change.after));
    if (entry.kind === 'person_edit') return listOf(entry.added).some(change => change?.collection === 'nodes' && change.key === node.id && decidedByPerson(change.record));
    return entry.kind === 'human_decision' || decidedByPerson(entry.provenance) || entry.provenance?.protectedByHuman === true;
  });
}

/** How many live facts a person confirmed, by topic. A fact may hang on a part or on a dated picture of the topic. */
function confirmedByTopic(graph, topicIds, forbidden) {
  const nodes = listOf(graph.nodes).filter(node => isRecord(node) && !forbidden.has(node.id)), byId = new Map(nodes.map(node => [node.id, node]));
  const topicOf = new Map();
  for (const picture of listOf(graph.snapshots)) if (picture?.snapshotId && picture.subjectId && !forbidden.has(picture.snapshotId)) topicOf.set(picture.snapshotId, picture.subjectId);
  for (const seen of listOf(graph.occurrences)) {
    if (seen?.conceptId && topicOf.has(seen.snapshotId) && !topicOf.has(seen.conceptId)) topicOf.set(seen.conceptId, topicOf.get(seen.snapshotId));
  }
  for (const id of topicIds) topicOf.set(id, id);
  for (const edge of listOf(graph.edges)) {
    const owner = (edge?.relation || edge?.kind) === 'includes-part' && !isForbidden(edge) && byId.has(edge.target) ? byId.get(edge.source)?.subjectId : null;
    if (owner) topicOf.set(edge.target, owner);
  }
  const logs = new Map();
  for (const entry of listOf(graph.membrainLog)) {
    if (!isRecord(entry) || entry.revertedAt || entry.reverted) continue;
    for (const change of [...listOf(entry.added), ...listOf(entry.changes)]) {
      if (change?.collection === 'nodes' && change.key) logs.set(change.key, [...(logs.get(change.key) || []), entry]);
    }
  }

  const counts = new Map();
  for (const node of nodes) {
    const replaced = node.supersededBy && !forbidden.has(node.supersededBy);
    if (!FACT_TYPES.has(node.type) || replaced || GONE.has(lower(node.status)) || isPutAway(node)) continue;
    const topic = topicOf.get(node.subjectId) ?? topicOf.get(node.snapshotId) ?? topicOf.get(node.about);
    if (topic && isConfirmed(node, logs.get(node.id) || [])) counts.set(topic, (counts.get(topic) || 0) + 1);
  }
  return counts;
}

// Notes only an agent uses, places of the desk and this computer are not topics a person remembers.
const isOfTheSystem = record => isRecord(record) && ((record.scope ?? null) !== null || ['place', 'resource'].includes(lower(record.type)) || record.ephemeralResourceProjection === true);

function overviewBundle(input, now) {
  const view = viewIn(input), graph = isRecord(input.graph) ? input.graph : null;
  const forbidden = forbiddenIn(graph);
  const system = new Set(listOf(graph?.nodes).filter(isOfTheSystem).map(node => node.id));
  const topics = listOf(view.topics).filter(topic => isRecord(topic) && topic.id && !isForbidden(topic) && !forbidden.has(topic.id) && !isOfTheSystem(topic) && !system.has(topic.id));
  if (topics.length < 2) return refuse('too-few-topics', '주제가 두 개 이상일 때 전체 요약을 만들 수 있습니다.');

  const confirmedIn = Array.isArray(graph?.nodes) ? confirmedByTopic(graph, topics.map(topic => topic.id), forbidden) : null;
  const rows = topics.map(topic => {
    const active = Math.floor(amount(topic.activeFactCount) ?? 0);
    return { label: words(topic.label, 48) || NAMELESS_TOPIC, active, clashes: Math.floor(amount(topic.conflictCount) ?? 0), confirmed: confirmedIn && Math.min(active, confirmedIn.get(topic.id) || 0) };
  }).sort((a, b) => b.clashes - a.clashes || b.active - a.active);
  const active = rows.reduce((sum, row) => sum + row.active, 0);
  return bundleOf('ontology-overview', {
    matrix: {
      widgetType: 'compare', variant: 'matrix', title: '전체 기억 현황',
      subtitle: joined(`${isFiltered(view) ? '걸러 본' : '총'} ${rows.length}개 주제`, `활성 ${active}건`, rows.length > MAX_ROWS && `${MAX_ROWS}개만 표시`),
      columns: ['활성', '확정', '충돌'],
      rows: rows.slice(0, MAX_ROWS).map(row => ({
        label: row.label,
        recommended: row.clashes === 0 && row.confirmed > 0,
        cells: [
          { text: `${row.active}건`, tone: 'primary' },
          { text: row.confirmed === null ? '-' : `${row.confirmed}건`, tone: row.confirmed > 0 ? 'good' : 'neutral' },
          { text: `${row.clashes}건`, tone: row.clashes > 0 ? 'warn' : 'neutral' },
        ],
      })),
    },
  }, now);
}

/** Every topic of the memory map in one table: `{ hvm, graph }`. Without `graph` nobody knows what a person confirmed, and the table says so. */
export function buildOntologyOverviewNativeWidgets(input, options) {
  return attempt(overviewBundle, input, options);
}

// ---- 7. a brief made the older way ----

const OLD_TONES = { success: 'good', good: 'good', warning: 'warn', warn: 'warn', danger: 'bad', error: 'bad', bad: 'bad', info: 'primary', primary: 'primary' };
const OLD_STEPS = { done: 'done', active: 'active', 'in-progress': 'active', warn: 'blocked', blocked: 'blocked' };
const toneOf = raw => OLD_TONES[lower(raw)] || 'neutral';

const OLD_BLOCKS = {
  metrics: ['metrics', (block, title) => {
    const items = listOf(block.items).map(item => {
      const value = words(item?.value, 28), unit = words(item?.unit, 80);
      return { label: words(item?.label, 48), value: value && `${value}${unit.includes(HIDDEN) ? '' : cut(unit, 8)}`, delta: words(item?.delta, 48), caption: words(item?.caption, 72), tone: toneOf(item?.tone) };
    }).filter(item => item.label && item.value);
    return items.length ? metricsCard(title, '', items) : null;
  }],
  timeline: ['timeline', oldSteps],
  flow: ['relations', (block, title) => {
    const nodes = listOf(block.nodes).filter(node => words(node?.label, 40)).slice(0, 16);
    const names = new Map(nodes.map((node, i) => [node.id, `n-${i + 1}`]));
    if (nodes.length < 2) return null;
    return {
      widgetType: 'diagram', variant: 'flow', title,
      nodes: nodes.map((node, i) => ({ id: `n-${i + 1}`, label: words(node.label, 40), sublabel: words(node.sublabel, 48), tone: toneOf(node.tone) })),
      edges: listOf(block.edges).filter(edge => names.has(edge?.from) && names.has(edge.to)).map(edge => ({ from: names.get(edge.from), to: names.get(edge.to), label: words(edge.label, 32) })),
    };
  }],
  checklist: ['checklist', oldSteps],
};

function oldSteps(block, title) {
  const steps = listOf(block.items).map(item => ({
    title: words(item?.title ?? item?.label, 64),
    time: words(item?.time, 28),
    detail: joined(words(item?.badge ?? item?.owner, 30), words(item?.detail, 76)),
    status: OLD_STEPS[lower(item?.status)] || 'pending',
  })).filter(step => step.title);
  return steps.length ? timelineCard(title, partOf(steps.length, MAX_STEPS, '개'), fittingSteps(steps)) : null;
}

function legacyBundle(brief, now) {
  if (!isRecord(brief)) return refuse('no-blocks', '카드로 바꿀 요약이 없습니다.');
  const name = words(brief.title, 80) || '요약';
  const cards = {};
  for (const [type, [part, turn]] of Object.entries(OLD_BLOCKS)) {
    if (Object.keys(cards).length === 2) break;
    const block = listOf(brief.blocks).find(each => isRecord(each) && each.type === type);
    const card = block && turn(block, words(block.title, 80) || name);
    if (card) cards[part] = { ...card, subtitle: joined(card.title === name ? '' : name, card.subtitle) };
  }
  if (!Object.keys(cards).length) return refuse('no-blocks', '카드로 바꿀 요약이 없습니다.');
  return bundleOf(`legacy-brief:${safeKey(brief.title)}`, cards, now);
}

/** What buildSubjectVisualBrief and buildOverviewVisualBrief return (`{ version: 2, title, blocks }`), as one or two widgets. */
export function buildNativeWidgetsFromLegacyBrief(legacyBrief, options) {
  return attempt(legacyBundle, legacyBrief, options);
}
