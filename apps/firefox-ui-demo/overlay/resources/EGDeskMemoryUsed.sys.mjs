// Flag EGDESK_MEMORY_USED_MARK (bridge capability memoryUsedMark, default off): under the newest answer of an Agent DM a quiet mark says
// that memory rows were delivered to that answer. Facts only: the bridge's '/memory-evidence/state' names the row delivered to the
// conversation's last finished answer (recentId); this module counts it and remembers one read per finished answer. No words are judged.

import { dayLabel } from './EGDeskChatHistoryView.sys.mjs';

// The same words the '기억 근거' panel shows on its own button for that row (EGDeskMemoryEvidence.sys.mjs).
export const MEMORY_USED_LABEL = '직전 답에 전달된 근거';
export const MEMORY_USED_GLYPH = '\u25C6';
export const MEMORY_USED_CLASS = 'egd-codex-message-memused';

export const memoryUsedEnabled = bridgeState => bridgeState?.capabilities?.memoryUsedMark === true;

// The answer the bridge's "last answer" can be about: the conversation's very last message, an Agent answer that is no longer being written,
// while nothing is being sent. Anything else (a newer message of the person, an answer still streaming): null.
export function latestFinishedAnswer(thread, busy = false) {
  const list = Array.isArray(thread?.messages) ? thread.messages : [];
  const last = list.length ? list[list.length - 1] : null;
  if (busy === true || !last || last.role !== 'assistant' || last.status === 'streaming'
      || typeof last.answerId !== 'string' || !last.answerId || typeof last.id !== 'string' || !last.id) return null;
  return last;
}

// How many permitted rows the state names as delivered to the last answer (the panel's own rule: a row with an id and a label).
export function recentRowCount(state) {
  if (!state || typeof state.recentId !== 'string' || !state.recentId || !Array.isArray(state.rows)) return 0;
  return state.rows.filter(row => row && row.id === state.recentId && typeof row.label === 'string' && !!row.label.trim()).length;
}

export const memoryUsedName = count => `${MEMORY_USED_LABEL} ${count}`;

// One fact per conversation: the newest finished answer and how many rows it received (null until its one read answered).
// A newer answer replaces the older one, so an older answer never keeps the mark.
export function createMemoryUsed(options = null) {
  const cap = Number.isSafeInteger(options?.max) && options.max > 0 ? options.max : 200;
  const facts = new Map();
  const held = (conversationId, answerId) => {
    const fact = facts.get(conversationId);
    return fact && fact.answerId === answerId ? fact : null;
  };
  return {
    // True exactly once per (conversation, answer): the caller then reads the state once. A failed read is not repeated.
    claim(conversationId, answerId) {
      if (typeof conversationId !== 'string' || !conversationId || typeof answerId !== 'string' || !answerId) return false;
      if (held(conversationId, answerId)) return false;
      facts.delete(conversationId);
      while (facts.size >= cap) facts.delete(facts.keys().next().value);
      facts.set(conversationId, { answerId, count: null });
      return true;
    },
    settle(conversationId, answerId, count) {
      const fact = held(conversationId, answerId);
      if (!fact || fact.count !== null) return false;
      fact.count = Number.isSafeInteger(count) && count > 0 ? count : 0;
      return fact.count > 0;
    },
    count(conversationId, answerId) { return held(conversationId, answerId)?.count || 0; },
  };
}

// Flag EGDESK_MEMORY_USED_FACTS (bridge capability memoryUsedFacts, default off; it needs the mark above): instead of the glyph and a number, one line in words says what the answer was
// given from, and its press unfolds which ones: the words that were remembered and when they were said, or the file. The run record already keeps the list: the 'decisionContext' activity
// rows with detail.attached === true name what really rode with the turn (detail.items: { id, title, source }). This only READS them and, when unfolded, the memory as it is now; nothing is
// stored and nothing is guessed from words. An ontology item has the id `ontology:<nodeId>`, a fact's source is its own file `ontology/facts/<nodeId>.md`.
export const memoryUsedFactsEnabled = bridgeState => bridgeState?.capabilities?.memoryUsedFacts === true;
export const USED_LINE_CLASS = 'egd-codex-used';
const FACT_ID_PREFIX = 'ontology:';
const FACT_SOURCE_PREFIX = 'ontology/facts/';
const SAID_PREFIX = 'said:';
const FILE_PREFIX = 'workspace:';
export const USED_MAP_LABEL = '기억 지도에서 보기'; // the same words a memory record's line uses
// A file row that opens nothing: the words other file openers use.
export const USED_FILE_TEXT = Object.freeze({ missing: '참조된 파일을 열 수 없습니다. 경로와 접근 권한을 확인해 주세요.', outside: '이 파일은 연결된 폴더 밖에 있어 열지 않습니다.', failed: name => `파일을 열지 못했습니다 · ${name}` });
export const FACT_ID_MAX = 200;
const USED_WORDS_MAX = 160;
const USED_NAMES = Object.freeze({ said: '하신 말씀', memory: '기억', file: '파일', board: '보드', attached: '첨부', other: '자료' });

function usedKind(id, fromMemory) {
  if (id.startsWith(SAID_PREFIX)) return 'said';
  if (fromMemory || /^(?:ontology:|ontology-snapshot:|memory-|conversation:)/.test(id)) return 'memory';
  if (id.startsWith(FILE_PREFIX)) return 'file';
  if (/^(?:board|place):/.test(id)) return 'board';
  return id.startsWith('selected:') ? 'attached' : 'other';
}
const factIdOf = (id, source) => (id.startsWith(FACT_ID_PREFIX) && source.startsWith(FACT_SOURCE_PREFIX) && !source.includes('..') ? id.slice(FACT_ID_PREFIX.length).trim() : '');

// What the turn of this run was given, each once, in the order it was given: [{ id, kind, title, factId }].
export function usedItemsOfRun(run) {
  const out = [];
  (Array.isArray(run?.activities) ? run.activities : []).filter(row => row?.kind === 'decisionContext' && row.detail?.attached === true && Array.isArray(row.detail.items)).forEach(row => row.detail.items.forEach(item => {
    const id = typeof item?.id === 'string' ? item.id : '';
    if (!id || out.length >= FACT_ID_MAX || out.some(held => held.id === id)) return;
    out.push({ id, kind: usedKind(id, row.detail.feature === 'turnMemory'), title: typeof item.title === 'string' ? item.title.trim() : '', factId: factIdOf(id, typeof item.source === 'string' ? item.source : '') });
  }));
  return out;
}

// The remembered facts among them, by id, for the memory map.
export const factIdsOfRun = run => [...new Set(usedItemsOfRun(run).map(item => item.factId).filter(Boolean))];

// '기억 2개와 파일 1개를 보고 답했습니다'; '' when nothing was given.
export function usedLineText(items) {
  const parts = Object.keys(USED_NAMES).map(kind => [USED_NAMES[kind], items.filter(item => item.kind === kind).length]).filter(([, count]) => count).map(([name, count]) => `${name} ${count}개`);
  return parts.length ? `${parts.length === 2 ? parts.join('와 ') : parts.join(', ')}를 보고 답했습니다` : '';
}

const clip = (value, max = USED_WORDS_MAX) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text; };
const factWords = node => clip([node?.displayFact, node?.value, node?.label].find(value => typeof value === 'string' && value.trim()) || '');
const timeOf = value => (typeof value === 'number' ? value : Date.parse(value ?? ''));
// '오늘 오후 3:12', '어제 오후 3:12', '12월 18일 오후 3:12'
function usedWhen(at, now) {
  if (!Number.isFinite(at)) return '';
  const time = dayLabel(at, at).split(' · ')[1] || '';
  return `${dayLabel(at, now).split(' · ')[0]} ${time}`.trim();
}

function factRow(item, graph, now) {
  if (graph === undefined) return { what: '…', where: '', open: null };
  if (!graph) return { what: item.title || USED_NAMES.memory, where: '기억 지도 저장소를 불러오지 못했습니다', open: null };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [], node = nodes.find(entry => entry?.id === item.factId);
  if (!node) return { what: '지금은 기억에 없습니다', where: '', open: null };
  const row = (Array.isArray(graph.membrainLog) ? graph.membrainLog : []).filter(entry => !entry?.revertedAt && Array.isArray(entry?.added) && entry.added.some(added => added?.collection === 'nodes' && added.key === node.id)).at(-1);
  const turn = row?.provenance?.turn, said = typeof turn?.conversationId === 'string' && !!turn.conversationId, when = usedWhen(timeOf(row?.at), now);
  const how = said ? '하신 말씀' : node.humanDecision === true ? '적으신 기억' : '적은 기억';
  // the words of today's facts about the same thing: a replaced one that says them is no earlier value. Neither is one the store marked (broken chain or quiet): something was forgotten or undone
  const standing = new Set([factWords(node), ...nodes.filter(entry => entry?.type === 'fact' && !entry.supersededBy && node.about && entry.about === node.about).map(factWords)]);
  const before = graph.correctedValues?.on === true && nodes.filter(entry => entry?.type === 'fact' && entry.supersededBy === node.id && !graph.correctedValues.broken?.includes(entry.id) && !graph.correctedValues.quiet?.includes(entry.id) && factWords(entry) && !standing.has(factWords(entry))).at(-1);
  const where = [when ? `${when}에 ${how}` : '', node.supersededBy ? '그 뒤에 바뀌었습니다' : '', before ? `전에는: ${clip(factWords(before), 60)}` : ''].filter(Boolean).join(' · ');
  return { what: factWords(node), where, open: said && typeof turn.answerId === 'string' && turn.answerId ? { type: 'answer', conversationId: turn.conversationId, answerId: turn.answerId, factId: node.id } : { type: 'fact', factId: node.id } };
}
function saidRow(item, messages, now) {
  const key = item.id.slice(SAID_PREFIX.length), list = Array.isArray(messages) ? messages : [];
  const answerAt = list.findIndex(message => message?.role === 'assistant' && message.answerId === key);
  const message = list.find(entry => entry?.role === 'user' && (entry.requestId || entry.clientId) === key) || (answerAt > 0 ? list.slice(0, answerAt).filter(entry => entry?.role === 'user').at(-1) : null);
  if (!message) return { what: item.title, where: '', open: null };
  const when = usedWhen(timeOf(message.createdAt), now);
  return { what: clip(message.content ?? message.text) || item.title, where: when ? `이 대화에서 ${when}에 하신 말씀` : '', open: message.id ? { type: 'message', id: message.id } : null };
}
function fileRow(item, cwd) {
  const parts = item.id.slice(FILE_PREFIX.length).split('/'), name = parts.pop(), inside = !!name && !parts.includes('..') && name !== '..';
  return { what: name || item.title, where: [USED_NAMES.file, parts.join('/')].filter(Boolean).join(' · '), open: inside && typeof cwd === 'string' && cwd.startsWith('/') ? { type: 'file', path: [cwd.replace(/\/+$/, ''), ...parts, name].join('/') } : null };
}

// One row per item: what it is, where it is from, and what its press opens (null: nothing to open).
// graph: the memory as it is now; undefined while it is being read, null when it could not be read. messages: this conversation's. cwd: the folder the files are named from.
export function usedRows(items, { graph, messages = [], now = Date.now(), cwd = '' } = {}) {
  return items.map(item => ({ id: item.id, kind: item.kind, ...(item.factId ? factRow(item, graph, now) : item.kind === 'said' ? saidRow(item, messages, now) : item.kind === 'file' ? fileRow(item, cwd)
    : { what: item.title || USED_NAMES[item.kind], where: /^(?:memory-|conversation:)/.test(item.id) ? '기억 근거' : item.kind === 'memory' ? '기억 지도' : item.kind === 'other' ? '' : USED_NAMES[item.kind], open: null }) }));
}
