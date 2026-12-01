// Round n design ninth pass (lane ONTOCARD; philosophy P1, P2, P5, P7). The ontology window (one concept opened on the map) with
// the canonical look on: (1) machine letters are said in a person's words: the two 'snapshot' sentences, and a name that is only
// an id (a concept, a place or a record without a label) reads as ONTO_CARD_TEXT.unnamed; (2) when another concept opens, the
// freshly drawn map carries data-egd-onto-open for one short transition that starts where the press was; (3) the MemBrain record
// list carries data-egd-onto-log-open on the render that opens it. The V9-ONTOCARD CSS block reads the two attributes under the
// look's root class. Look off: applyOntoCard returns before it reads or writes anything. Every word of this lane is in
// ONTO_CARD_TEXT (awaiting approval). No timers, no document, no window: the surface hands the card in.
export const ONTO_CARD_TEXT = Object.freeze({
  unnamed: '이름 없는 항목',
  emptyGraph: '표시할 내용이 없습니다.',
  emptyPhase: '이 시점에는 기록이 없습니다',
  mapLabel: '온톨로지 지도',
});
export const ONTO_OPEN_ATTR = 'data-egd-onto-open';
export const ONTO_LOG_OPEN_ATTR = 'data-egd-onto-log-open';

// What the window says without the look (left) and with it (right). Whole sentences first, then the pieces inside spoken labels.
export const ONTO_CARD_MACHINE_TEXT = Object.freeze([
  ['표시할 composite snapshot이 없습니다.', ONTO_CARD_TEXT.emptyGraph],
  ['이 시점에는 snapshot이 없습니다', ONTO_CARD_TEXT.emptyPhase],
  ['시점에는 snapshot이 없습니다', '시점에는 기록이 없습니다'],
  [' pane 개념 분포 미니맵', ' 개념 분포 미니맵'],
  ['EG-Desk ontology interaction canvas', ONTO_CARD_TEXT.mapLabel],
]);

/** A sentence with its machine words replaced; any other text comes back as it is. */
export function humanText(value) {
  if (typeof value !== 'string' || value === '') return value;
  let out = value;
  for (const [from, to] of ONTO_CARD_MACHINE_TEXT) if (out.includes(from)) out = out.split(from).join(to);
  return out;
}

/** The window's own fallback for a missing label (EGDeskSurfaceOntology.mjs ontologyTitleCase): the id with capitals. */
export function titleCaseId(value) {
  return String(value || '').split(/[._-]+/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

const list = value => (Array.isArray(value) ? value : []);
const word = value => (typeof value === 'string' && value !== '' ? value : null);
const indexCache = new WeakMap();

/** ids: every id the graph holds. labels: every name a person gave. namedConcepts / namedRefs: what has a name of its own. */
export function machineIndex(graph) {
  if (!graph || typeof graph !== 'object') return null;
  const held = indexCache.get(graph);
  if (held) return held;
  const ids = new Set(), labels = new Set(), namedConcepts = new Set(), namedRefs = new Set(), conceptByRef = new Map();
  const id = value => { const v = word(value); if (v) ids.add(v); };
  const node = (key, record) => {
    id(key);
    if (!record || typeof record !== 'object') return;
    id(record.id); id(record.snapshotId);
    const label = word(record.label);
    if (label) { labels.add(label); if (word(record.id ?? key)) namedConcepts.add(record.id ?? key); }
  };
  for (const item of list(graph.nodes)) node(item?.id, item);
  for (const item of list(graph.snapshots)) { id(item?.id); id(item?.snapshotId); id(item?.rootRef); }
  for (const item of list(graph.occurrences)) {
    id(item?.refId); id(item?.conceptId);
    if (word(item?.refId) && word(item?.conceptId)) conceptByRef.set(item.refId, item.conceptId);
    const label = word(item?.label);
    if (label) { labels.add(label); if (word(item?.refId)) namedRefs.add(item.refId); }
  }
  for (const edge of list(graph.edges)) { id(edge?.source); id(edge?.target); }
  for (const entry of list(graph.membrainLog)) {
    if (!entry || typeof entry !== 'object') continue;
    id(entry.subjectId); id(entry.snapshotId);
    for (const added of list(entry.added)) if (added?.collection === 'nodes') node(added.key, added.record);
    for (const change of list(entry.changes)) { id(change?.before?.conceptId); id(change?.after?.conceptId); }
  }
  const index = { ids, labels, namedConcepts, namedRefs, conceptByRef };
  indexCache.set(graph, index);
  return index;
}

/** A word that is only an id: the graph holds it as an id and nobody gave it as a name. */
export function isMachineWord(index, value) {
  return !!index && typeof value === 'string' && index.ids.has(value) && !index.labels.has(value);
}

const ROW_SPLIT = /( · | → |, )/;
const ROW_LEAD = /^(새로: )([\s\S]*)$/;
/** One line of the record panel ('a → b', '새로: a, b', 'name · 2회 · 방금'): the pieces that are only ids read as 'unnamed'. */
export function humanRow(index, value) {
  if (!index || typeof value !== 'string' || value === '') return value;
  const lead = ROW_LEAD.exec(value);
  const head = lead ? lead[1] : '', rest = lead ? lead[2] : value;
  return head + rest.split(ROW_SPLIT).map(piece => (isMachineWord(index, piece) ? ONTO_CARD_TEXT.unnamed : piece)).join('');
}

/** A box, the way back, or the small map's line: text is `${before}${label}${after}`; a label that is the id with capitals reads as 'unnamed'. */
export function humanLabel(index, { text, conceptId, refId, before = '', after = '' } = {}) {
  if (!index || typeof text !== 'string') return text;
  if (!text.startsWith(before) || !text.endsWith(after) || text.length < before.length + after.length) return text;
  const label = text.slice(before.length, text.length - after.length);
  if (label === '' || index.labels.has(label)) return text;
  const concept = word(conceptId) ?? index.conceptByRef.get(refId) ?? null; // the way back names only its occurrence
  if (word(refId) && index.namedRefs.has(refId)) return text;
  if (concept && index.namedConcepts.has(concept)) return text;
  if (label !== titleCaseId(concept || refId || 'concept')) return text;
  return `${before}${ONTO_CARD_TEXT.unnamed}${after}`;
}

/** Another concept is open than the one this card last showed (the first drawing counts). */
export function openWanted({ designOn, shownRef, selectedRef } = {}) {
  return designOn === true && typeof selectedRef === 'string' && selectedRef !== '' && shownRef !== selectedRef;
}

/** Where a press was, in percent of the map's box ('42.0% 61.5%'); null when it cannot be told. */
export function originPercent(point, rect) {
  const w = Number(rect?.width), h = Number(rect?.height), x = Number(point?.x) - Number(rect?.left), y = Number(point?.y) - Number(rect?.top);
  if (!(w > 0) || !(h > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const pct = (value, size) => `${(Math.min(1, Math.max(0, value / size)) * 100).toFixed(1)}%`;
  return `${pct(x, w)} ${pct(y, h)}`;
}

const memory = new WeakMap(); // card -> { shownRef, logOpen, origin }
const hold = card => { let held = memory.get(card); if (!held) { held = { shownRef: undefined, logOpen: false, origin: null }; memory.set(card, held); } return held; };

/** The surface tells where the person pressed a concept box or the way back; the next drawing starts its transition there. */
export function noteOntoPress(card, designOn, point, rect) {
  try {
    if (designOn !== true || !card) return false;
    hold(card).origin = originPercent(point, rect);
    return true;
  } catch { return false; }
}

const all = (root, selector) => { try { return Array.from(root?.querySelectorAll?.(selector) ?? []); } catch { return []; } };
const setText = (node, next) => { if (node && typeof next === 'string' && node.textContent !== next) node.textContent = next; };
const setLabel = (node, next) => {
  if (!node || typeof node.getAttribute !== 'function') return;
  const now = node.getAttribute('aria-label');
  if (typeof now === 'string' && typeof next === 'string' && now !== next) node.setAttribute('aria-label', next);
};

/**
 * After the window drew itself. Look off: returns false before any read or write. Look on: words, then the two marks.
 * Returns { words, open, log } (how many texts changed, whether each mark was put) for the tests.
 */
export function applyOntoCard(card, designOn) {
  if (designOn !== true || !card) return false;
  try {
    const stage = card.querySelector?.('.egd-ontology-stage');
    if (!stage) return false;
    const held = hold(card), index = machineIndex(card._ontologyGraph);
    let words = 0;
    const text = (node, next) => { if (node && typeof next === 'string' && node.textContent !== next) { setText(node, next); words += 1; } };
    for (const node of all(stage, '.egd-ontology-empty, .egd-ontology-v2-empty-state-title')) text(node, humanText(node.textContent));
    for (const node of [stage, ...all(stage, '.egd-ontology-v2-empty-state, .egd-ontology-minimap')]) setLabel(node, humanText(node.getAttribute?.('aria-label')));
    if (index) {
      for (const box of all(stage, '.egd-ontology-v2-box')) {
        const label = box.querySelector?.('.egd-ontology-v2-label');
        if (label) text(label, humanLabel(index, { text: label.textContent, conceptId: box.dataset?.conceptId, refId: box.dataset?.refId }));
      }
      for (const tab of all(stage, '.egd-ontology-v2-breadcrumb')) {
        const label = tab.querySelector?.('.egd-ontology-v2-breadcrumb-label');
        if (label) text(label, humanLabel(index, { text: label.textContent, refId: tab.dataset?.refId, before: '← ' }));
      }
      for (const node of all(stage, '.egd-ontology-minimap-context-title')) {
        const next = humanLabel(index, { text: node.textContent, conceptId: card._ontologyState?.selectedConceptId, refId: card._ontologyState?.selectedRefId, after: ' 주변' });
        if (typeof next === 'string' && node.textContent !== next) { text(node, next); node.setAttribute?.('title', next); }
      }
      for (const node of all(stage, '.egd-ontology-window-log-row > span, .egd-ontology-window-log-place, .egd-ontology-agent-record > span:last-child')) text(node, humanRow(index, node.textContent));
    }
    const selectedRef = card._ontologyState?.selectedRefId ?? null;
    const map = stage.querySelector?.('.egd-ontology-svg');
    let open = false;
    if (map && openWanted({ designOn, shownRef: held.shownRef, selectedRef })) {
      if (held.origin && map.style) map.style.transformOrigin = held.origin;
      map.setAttribute(ONTO_OPEN_ATTR, held.origin ? 'press' : 'center');
      open = true;
    }
    if (map) held.shownRef = selectedRef;
    held.origin = null;
    const rows = stage.querySelector?.('.egd-ontology-window-log-list');
    let log = false;
    if (rows && held.logOpen !== true) { rows.setAttribute(ONTO_LOG_OPEN_ATTR, 'true'); log = true; }
    held.logOpen = !!rows;
    return { words, open, log };
  } catch { return false; }
}
