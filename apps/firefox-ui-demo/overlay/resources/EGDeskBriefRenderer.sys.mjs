// Pure, 100% XSS-safe DOM + SVG renderer & controller for EG-Desk Visual Briefs v2.
//
// Security guarantees:
//   - NEVER uses innerHTML, outerHTML, insertAdjacentHTML, or raw HTML strings.
//   - Every text node uses textContent; every SVG node uses createElementNS + safe attributes.
//   - Zero raw color literals in script or attributes; all styling delegates to CSS classes
//     and semantic data-* attributes (data-tone, data-kind, data-diff-line, data-status).
//   - Host-mode agnostic: works identically as a Canvas deck (`hostMode: 'canvas'`) or
//     inside Viewport Side-Dock (`hostMode: 'side-dock'`).

import {
  briefToMarkdown as schemaBriefToMarkdown,
  formatBriefPreziBreadcrumb,
  validateVisualBrief,
  VISUAL_BRIEF_PREZI_LEVEL_LABELS,
} from './EGDeskBriefSchema.sys.mjs';
import { setInlineMarkdown } from './EGDeskMarkdown.sys.mjs';

export { formatBriefPreziBreadcrumb };

const SVG_NS = 'http://www.w3.org/2000/svg';
const USER_NOTE_BLOCK_ID_RE = /^user-note-[A-Za-z0-9_.:-]{1,64}$/;
export const BRIEF_PRESENTER_CHANGE_EVENT = ['egdesk', 'brief', 'presenter', 'change'].join('-');
export const BRIEF_SPATIAL_TOGGLE_EVENT = ['egdesk', 'brief', 'spatial', 'toggle'].join('-');
export const BRIEF_STEP_CHANGE_EVENT = ['egdesk', 'brief', 'step', 'change'].join('-');

const MIN_VALID_TIMESTAMP_MS = 946684800000; // 2000-01-01T00:00:00.000Z

/**
 * Pure helper computing scroll-edge cue states for `.egd-vbrief`.
 * `scrollTop` is true when scrolled away from top (content hidden above);
 * `scrollBottom` is true when more scrollable content exists below the fold.
 */
export function computeBriefScrollCues({
  scrollTop = 0,
  clientHeight = 0,
  scrollHeight = 0,
  threshold = 2,
} = {}) {
  const st = typeof scrollTop === 'number' && Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const ch = typeof clientHeight === 'number' && Number.isFinite(clientHeight) ? Math.max(0, clientHeight) : 0;
  const sh = typeof scrollHeight === 'number' && Number.isFinite(scrollHeight) ? Math.max(0, scrollHeight) : 0;
  const th = typeof threshold === 'number' && Number.isFinite(threshold) ? Math.max(0, threshold) : 2;
  const maxScroll = Math.max(0, sh - ch);
  const scrollable = ch > 0 && maxScroll > th;
  return {
    scrollable,
    scrollTop: scrollable && st > th,
    scrollBottom: scrollable && st < maxScroll - th,
  };
}

/**
 * Pure helper formatting a quiet compact timestamp (`HH:MM` today, `MM.DD HH:MM` otherwise).
 * Returns empty string for synthetic or missing timestamps.
 */
export function formatBriefTimestamp(timestampMs, nowMs = Date.now()) {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < MIN_VALID_TIMESTAMP_MS) return '';
  const dt = new Date(timestampMs);
  if (Number.isNaN(dt.getTime())) return '';
  const pad2 = n => String(n).padStart(2, '0');
  const hhmm = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  const now = new Date(Number.isSafeInteger(nowMs) ? nowMs : Date.now());
  const sameDay = !Number.isNaN(now.getTime())
    && dt.getFullYear() === now.getFullYear()
    && dt.getMonth() === now.getMonth()
    && dt.getDate() === now.getDate();
  if (sameDay) return hhmm;
  return `${pad2(dt.getMonth() + 1)}.${pad2(dt.getDate())} ${hhmm}`;
}

const AGENT_LABELS = Object.freeze({
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  egdesk: 'EG-Desk',
  cli: 'CLI',
  external: '연결된 에이전트',
});

const CALLOUT_ICONS = Object.freeze({
  info: 'i',
  tip: '*',
  success: '✓',
  warning: '!',
  danger: '×',
});

const CHECK_ICONS = Object.freeze({
  done: '✓',
  'in-progress': '◐',
  todo: '○',
  blocked: '×',
  warn: '!',
});

const CHECK_LABELS = Object.freeze({
  done: '완료',
  'in-progress': '진행 중',
  todo: '예정',
  blocked: '차단됨',
  warn: '주의',
});

const TREND_ARROWS = Object.freeze({
  up: '↑',
  down: '↓',
  flat: '→',
});

const LAYOUT_CYCLE = Object.freeze(['story', 'compare', 'flow-detail']);
const LAYOUT_LABELS = Object.freeze({
  story: '스토리',
  compare: '비교',
  'flow-detail': '흐름',
});

const TIMELINE_STATUS_LABELS = Object.freeze({
  done: '완료',
  active: '진행 중',
  upcoming: '예정',
  warn: '주의',
});

const ACTION_KIND_LABELS = Object.freeze({
  'open-file': '파일 열기',
  'open-url': '링크 열기',
  'spotlight-card': '카드 이동',
  'ask-chat': '채팅 질문',
  'focus-split': '분할 보기',
});

const TOC_BLOCK_LABELS = Object.freeze({
  hero: '개요',
  metrics: '핵심 지표',
  flow: '흐름도',
  compare: '비교',
  code: '코드',
  checklist: '체크리스트',
  callout: '노트',
  spotlight: '관련 카드',
  'bar-chart': '차트',
  timeline: '타임라인',
  tabs: '탭',
  layers: '계층',
  sequence: '시퀀스',
  actions: '실행',
  quadrant: '2×2 매트릭스',
});

const CARD_TYPE_LABELS = Object.freeze({
  browser: 'Browser',
  file: 'File',
  terminal: 'Terminal',
  memo: 'Memo',
  ontology: 'Ontology',
  chat: 'Chat',
});

const ownLookup = (table, key, fallback = '') => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : fallback);

function createEl(doc, tag, { className = '', attrs = null, data = null, text = null } = {}, children = []) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined && v !== false) {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }
  if (data) {
    for (const [k, v] of Object.entries(data)) {
      if (v !== null && v !== undefined) node.dataset[k] = String(v);
    }
  }
  if (text !== null && text !== undefined) node.textContent = String(text);
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function measureSvgUnits(raw) {
  let units = 0;
  for (const ch of String(raw || '')) {
    units += /[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 1.65 : 1;
  }
  return units;
}

function fitSvgText(raw, maxUnits) {
  const str = String(raw || '').trim();
  if (!str) return '';
  let units = 0;
  let out = '';
  for (const ch of str) {
    const w = /[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 1.65 : 1;
    if (units + w > maxUnits) {
      return `${out.trimEnd()}…`;
    }
    units += w;
    out += ch;
  }
  return out;
}

function createSvgEl(doc, tag, attrs = {}, text = null) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function measureFlowEdgePill(label) {
  const text = fitSvgText(label, 12);
  const width = Math.max(28, Math.round(measureSvgUnits(text) * 6.2 + 12));
  return { text, width, height: 16 };
}

const SIDE_PANEL_FLOW_WIDTH = 378; // the room for a flow in the side panel at the width it opens with

/**
 * Pure deterministic layered layout engine for `flow` blocks.
 * Assigns topological/BFS ranks to nodes and computes crisp SVG coordinates + Bezier edges.
 * Exported for direct unit testing.
 */
export function computeFlowLayout(block, options = {}) {
  const nodes = (Array.isArray(block?.nodes) ? block.nodes : [])
    .filter(n => n && typeof n === 'object' && typeof n.id === 'string' && n.id)
    .slice(0, 256);
  const edges = (Array.isArray(block?.edges) ? block.edges : [])
    .filter(e => e && typeof e === 'object' && typeof e.from === 'string' && typeof e.to === 'string')
    .slice(0, 512);
  let maxEdgePillW = 0;
  for (const e of edges) {
    if (typeof e?.label === 'string' && e.label.trim()) {
      const m = measureFlowEdgePill(e.label);
      if (m.width > maxEdgePillW) maxEdgePillW = m.width;
    }
  }
  let direction = block?.direction === 'vertical' ? 'vertical' : 'horizontal';
  // The side panel has no room for a row of boxes: there the steps go from top to bottom.
  if (options?.compact === true && direction === 'horizontal') {
    const ids = new Set(nodes.map(n => n.id));
    if (edges.some(e => e.from !== e.to && ids.has(e.from) && ids.has(e.to))) direction = 'vertical';
  }

  const nodeW = direction === 'vertical' ? 220 : 164;
  const nodeH = 64;
  const gapPrimary = direction === 'vertical' ? 54 : Math.max(64, maxEdgePillW + 24);
  const gapSecondary = direction === 'vertical' ? 32 : 28;
  let padX = 24;
  const padY = 24;

  const byId = new Map(nodes.map(n => [n.id, n]));
  const inDegree = new Map(nodes.map(n => [n.id, 0]));
  const outgoing = new Map(nodes.map(n => [n.id, []]));

  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    outgoing.get(e.from).push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }

  // Cycle-safe rank assignment: iterative DFS discovers DAG edges (ignoring back-edges),
  // then longest-path relaxation runs on the acyclic edge subset so deep chains never overflow stack.
  const color = new Map(nodes.map(n => [n.id, 0])); // 0=unvisited, 1=visiting, 2=done
  const dagOut = new Map(nodes.map(n => [n.id, []]));
  const roots = nodes.filter(n => (inDegree.get(n.id) || 0) === 0).map(n => n.id);
  const rootSet = new Set(roots);
  const dfsOrder = [...roots, ...nodes.map(n => n.id).filter(id => !rootSet.has(id))];
  for (const startId of dfsOrder) {
    if (color.get(startId) !== 0) continue;
    color.set(startId, 1);
    const stack = [{ id: startId, nextIdx: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const neighbors = outgoing.get(top.id) || [];
      if (top.nextIdx >= neighbors.length) {
        color.set(top.id, 2);
        stack.pop();
        continue;
      }
      const next = neighbors[top.nextIdx++];
      const state = color.get(next);
      if (state === 1) continue; // back-edge (cycle): skip for ranking
      dagOut.get(top.id).push(next);
      if (state === 0) {
        color.set(next, 1);
        stack.push({ id: next, nextIdx: 0 });
      }
    }
  }

  const rank = new Map(nodes.map(n => [n.id, 0]));
  const queue = roots.length > 0 ? [...roots] : nodes.length > 0 ? [nodes[0].id] : [];
  let qHead = 0;
  let steps = 0;
  const maxSteps = Math.min(4096, nodes.length * nodes.length + 16);
  while (qHead < queue.length && steps < maxSteps) {
    steps++;
    const curr = queue[qHead++];
    const currRank = rank.get(curr) || 0;
    for (const next of dagOut.get(curr) || []) {
      const candidate = Math.min(currRank + 1, nodes.length - 1);
      if (candidate > (rank.get(next) || 0)) {
        rank.set(next, candidate);
        queue.push(next);
      }
    }
  }

  // Group nodes by rank in original declaration order.
  const layers = new Map();
  for (const n of nodes) {
    const r = rank.get(n.id) || 0;
    if (!layers.has(r)) layers.set(r, []);
    layers.get(r).push(n);
  }
  const sortedRanks = [...layers.keys()].sort((a, b) => a - b);

  // Swimlane detection: when any node declares `group`, organize secondary axis into labeled bands.
  const groupNames = [];
  for (const n of nodes) {
    if (n.group && !groupNames.includes(n.group)) groupNames.push(n.group);
  }
  const hasSwimlanes = groupNames.length > 0;
  const hasUngrouped = hasSwimlanes && nodes.some(n => !n.group);
  const allLaneKeys = hasSwimlanes ? [...groupNames, ...(hasUngrouped ? [''] : [])] : [];

  const positioned = [];
  const posById = new Map();
  const lanes = [];

  const inPanel = options?.compact === true && direction === 'vertical';
  if (inPanel) {
    // One lane under another, and in each a row for every step. Two that go side by side still fit; more get a row each.
    const bands = (hasSwimlanes ? allLaneKeys : ['']).map(key => ({
      key,
      rows: sortedRanks.map(r => layers.get(r).filter(n => !hasSwimlanes || (n.group || '') === key)).filter(row => row.length > 0),
    }));
    const widest = Math.max(1, ...bands.flatMap(band => band.rows.map(row => row.length)));
    const pairs = widest === 2 && !options.tight;
    if (!pairs) for (const band of bands) band.rows = band.rows.flat().map(n => [n]);
    const boxW = pairs ? 150 : options.tight ? 176 : nodeW;
    const pairGap = 20;
    const rowW = pairs ? boxW * 2 + pairGap : boxW;
    const lanePad = hasSwimlanes ? 14 : 0;
    if (pairs) padX = 12;
    let y = padY;
    bands.forEach((band, lIdx) => {
      const top = y;
      y += band.key ? 26 : lanePad;
      band.rows.forEach((row, rowIdx) => {
        if (rowIdx > 0) y += gapPrimary;
        const left = padX + lanePad + (rowW - row.length * boxW - (row.length - 1) * pairGap) / 2;
        row.forEach((node, slot) => {
          const box = { ...node, x: Math.round(left + slot * (boxW + pairGap)), y, width: boxW, height: nodeH };
          positioned.push(box);
          posById.set(node.id, box);
        });
        y += nodeH;
      });
      y += lanePad;
      if (band.key) lanes.push({ id: `lane-${lIdx + 1}`, label: band.key, x: padX, y: top, width: rowW + lanePad * 2, height: y - top });
      y += 18;
    });
  } else if (hasSwimlanes) {
    const laneHeader = 26;
    const lanePad = 14;
    const laneGap = 18;
    const rankIndex = new Map(sortedRanks.map((r, idx) => [r, idx]));
    const primarySpan = Math.max(1, sortedRanks.length);

    if (direction === 'horizontal') {
      let curY = padY;
      const laneW = primarySpan * nodeW + (primarySpan - 1) * gapPrimary + lanePad * 2;
      for (let lIdx = 0; lIdx < allLaneKeys.length; lIdx++) {
        const laneKey = allLaneKeys[lIdx];
        const laneNodes = nodes.filter(n => (n.group || '') === laneKey);
        const byCol = new Map();
        for (const n of laneNodes) {
          const c = rankIndex.get(rank.get(n.id) || 0) ?? 0;
          if (!byCol.has(c)) byCol.set(c, []);
          byCol.get(c).push(n);
        }
        const maxStack = Math.max(1, ...[...byCol.values()].map(arr => arr.length));
        const innerTop = curY + (laneKey ? laneHeader : lanePad);
        const laneH = (laneKey ? laneHeader : lanePad) + maxStack * nodeH + (maxStack - 1) * gapSecondary + lanePad;
        if (laneKey) {
          lanes.push({ id: `lane-${lIdx + 1}`, label: laneKey, x: padX, y: Math.round(curY), width: Math.round(laneW), height: Math.round(laneH) });
        }
        for (const [colIdx, colList] of byCol.entries()) {
          for (let slot = 0; slot < colList.length; slot++) {
            const node = colList[slot];
            const x = padX + lanePad + colIdx * (nodeW + gapPrimary);
            const y = innerTop + slot * (nodeH + gapSecondary);
            const box = { ...node, x: Math.round(x), y: Math.round(y), width: nodeW, height: nodeH };
            positioned.push(box);
            posById.set(node.id, box);
          }
        }
        curY += laneH + laneGap;
      }
    } else {
      let curX = padX;
      const laneH = laneHeader + primarySpan * nodeH + (primarySpan - 1) * gapPrimary + lanePad;
      for (let lIdx = 0; lIdx < allLaneKeys.length; lIdx++) {
        const laneKey = allLaneKeys[lIdx];
        const laneNodes = nodes.filter(n => (n.group || '') === laneKey);
        const byRow = new Map();
        for (const n of laneNodes) {
          const r = rankIndex.get(rank.get(n.id) || 0) ?? 0;
          if (!byRow.has(r)) byRow.set(r, []);
          byRow.get(r).push(n);
        }
        const maxStack = Math.max(1, ...[...byRow.values()].map(arr => arr.length));
        const laneW = maxStack * nodeW + (maxStack - 1) * gapSecondary + lanePad * 2;
        if (laneKey) {
          lanes.push({ id: `lane-${lIdx + 1}`, label: laneKey, x: Math.round(curX), y: padY, width: Math.round(laneW), height: Math.round(laneH) });
        }
        for (const [rowIdx, rowList] of byRow.entries()) {
          for (let slot = 0; slot < rowList.length; slot++) {
            const node = rowList[slot];
            const x = curX + lanePad + slot * (nodeW + gapSecondary);
            const y = padY + laneHeader + rowIdx * (nodeH + gapPrimary);
            const box = { ...node, x: Math.round(x), y: Math.round(y), width: nodeW, height: nodeH };
            positioned.push(box);
            posById.set(node.id, box);
          }
        }
        curX += laneW + laneGap;
      }
    }
  } else {
    const maxPerLayer = Math.max(1, ...sortedRanks.map(r => layers.get(r).length));
    for (let layerIdx = 0; layerIdx < sortedRanks.length; layerIdx++) {
      const list = layers.get(sortedRanks[layerIdx]);
      const count = list.length;
      for (let slot = 0; slot < count; slot++) {
        const node = list[slot];
        let x, y;
        if (direction === 'horizontal') {
          const colSpan = maxPerLayer * nodeH + (maxPerLayer - 1) * gapSecondary;
          const thisSpan = count * nodeH + (count - 1) * gapSecondary;
          const offsetY = (colSpan - thisSpan) / 2;
          x = padX + layerIdx * (nodeW + gapPrimary);
          y = padY + offsetY + slot * (nodeH + gapSecondary);
        } else {
          const rowSpan = maxPerLayer * nodeW + (maxPerLayer - 1) * gapSecondary;
          const thisSpan = count * nodeW + (count - 1) * gapSecondary;
          const offsetX = (rowSpan - thisSpan) / 2;
          x = padX + offsetX + slot * (nodeW + gapSecondary);
          y = padY + layerIdx * (nodeH + gapPrimary);
        }
        const box = { ...node, x: Math.round(x), y: Math.round(y), width: nodeW, height: nodeH };
        positioned.push(box);
        posById.set(node.id, box);
      }
    }
  }

  let maxContentRight = 0;
  for (const n of positioned) {
    const r = n.x + n.width;
    if (r > maxContentRight) maxContentRight = r;
  }
  for (const l of lanes) {
    const r = l.x + l.width;
    if (r > maxContentRight) maxContentRight = r;
  }

  let maxDetourRight = maxContentRight;
  let laidEdges = [];
  if (direction === 'horizontal') {
    for (const e of edges) {
      const src = posById.get(e.from);
      const dst = posById.get(e.to);
      if (!src || !dst) continue;
      let x1, y1, x2, y2, cx1, cy1, cx2, cy2;
      if (dst.x >= src.x) {
        x1 = src.x + src.width;
        y1 = src.y + src.height / 2;
        x2 = dst.x;
        y2 = dst.y + dst.height / 2;
      } else {
        x1 = src.x;
        y1 = src.y + src.height / 2;
        x2 = dst.x + dst.width;
        y2 = dst.y + dst.height / 2;
      }
      const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
      cx1 = dst.x >= src.x ? x1 + dx : x1 - dx;
      cy1 = y1;
      cx2 = dst.x >= src.x ? x2 - dx : x2 + dx;
      cy2 = y2;
      const midX = Math.round((x1 + x2) / 2);
      const midY = Math.round((y1 + y2) / 2);
      const pathD = `M ${Math.round(x1)} ${Math.round(y1)} C ${Math.round(cx1)} ${Math.round(cy1)}, ${Math.round(cx2)} ${Math.round(cy2)}, ${Math.round(x2)} ${Math.round(y2)}`;
      laidEdges.push({ ...e, pathD, midX, midY });
    }
  } else {
    const rectsOverlap = (a, b, pad = 0) => (
      a.x1 - pad < b.x2 && a.x2 + pad > b.x1 && a.y1 - pad < b.y2 && a.y2 + pad > b.y1
    );
    const nodeBoxOf = (n) => ({ x1: n.x, y1: n.y, x2: n.x + n.width, y2: n.y + n.height });
    const segIntersectsNode = (ax, ay, bx, by, box, pad = 4) => {
      const minX = box.x - pad;
      const maxX = box.x + box.width + pad;
      const minY = box.y - pad;
      const maxY = box.y + box.height + pad;
      const dx = bx - ax;
      const dy = by - ay;
      let t0 = 0;
      let t1 = 1;
      const clip = (p, q) => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
        return true;
      };
      return (
        clip(-dx, ax - minX)
        && clip(dx, maxX - ax)
        && clip(-dy, ay - minY)
        && clip(dy, maxY - ay)
        && t0 <= t1
      );
    };

    const validEdges = [];
    for (const e of edges) {
      const src = posById.get(e.from);
      const dst = posById.get(e.to);
      if (src && dst) validEdges.push({ e, src, dst });
    }
    laidEdges = new Array(validEdges.length);
    const placedPills = [];
    const detours = [];

    for (let idx = 0; idx < validEdges.length; idx++) {
      const { e, src, dst } = validEdges[idx];
      const pill = e.label ? measureFlowEdgePill(e.label) : null;
      if (src.id === dst.id) {
        detours.push({ idx, e, src, dst, pill, kind: 'self', span: 0 });
        continue;
      }
      if (dst.y < src.y) {
        detours.push({ idx, e, src, dst, pill, kind: 'back', span: src.y - dst.y });
        continue;
      }
      if (dst.y === src.y) {
        if (src.x === dst.x) {
          detours.push({ idx, e, src, dst, pill, kind: 'same-row', span: 0 });
          continue;
        }
        const goRight = dst.x > src.x;
        const x1 = goRight ? src.x + src.width : src.x;
        const y1 = src.y + src.height / 2;
        const x2 = goRight ? dst.x : dst.x + dst.width;
        const y2 = dst.y + dst.height / 2;
        const midX = Math.round((x1 + x2) / 2);
        const midY = Math.round((y1 + y2) / 2);
        const pillBox = pill
          ? { x1: midX - pill.width / 2, y1: midY - pill.height / 2, x2: midX + pill.width / 2, y2: midY + pill.height / 2 }
          : null;
        const blocked = positioned.some((other) => {
          if (other.id === src.id || other.id === dst.id) {
            return Boolean(pillBox && rectsOverlap(pillBox, nodeBoxOf(other), 2));
          }
          return segIntersectsNode(x1, y1, x2, y2, other, 4)
            || Boolean(pillBox && rectsOverlap(pillBox, nodeBoxOf(other), 2));
        });
        if (blocked) {
          detours.push({ idx, e, src, dst, pill, kind: 'same-row', span: Math.abs(dst.x - src.x) });
          continue;
        }
        const dx = Math.max(16, Math.abs(x2 - x1) * 0.4);
        const cx1 = goRight ? x1 + dx : x1 - dx;
        const cx2 = goRight ? x2 - dx : x2 + dx;
        const pathD = `M ${Math.round(x1)} ${Math.round(y1)} C ${Math.round(cx1)} ${Math.round(y1)}, ${Math.round(cx2)} ${Math.round(y2)}, ${Math.round(x2)} ${Math.round(y2)}`;
        laidEdges[idx] = { ...e, pathD, midX, midY };
        if (pillBox) placedPills.push(pillBox);
        continue;
      }

      // Forward vertical edge (dst.y > src.y)
      const x1 = src.x + src.width / 2;
      const y1 = src.y + src.height;
      const x2 = dst.x + dst.width / 2;
      const y2 = dst.y;
      const midX = Math.round((x1 + x2) / 2);
      const midY = Math.round((y1 + y2) / 2);
      const pillBox = pill
        ? { x1: midX - pill.width / 2, y1: midY - pill.height / 2, x2: midX + pill.width / 2, y2: midY + pill.height / 2 }
        : null;
      const blocked = positioned.some((other) => {
        if (other.id === src.id || other.id === dst.id) {
          return Boolean(pillBox && rectsOverlap(pillBox, nodeBoxOf(other), 2));
        }
        return segIntersectsNode(x1, y1, x2, y2, other, 4)
          || Boolean(pillBox && rectsOverlap(pillBox, nodeBoxOf(other), 2));
      });
      if (blocked) {
        detours.push({ idx, e, src, dst, pill, kind: 'skip', span: dst.y - src.y });
        continue;
      }
      const dy = Math.max(20, Math.abs(y2 - y1) * 0.45);
      const cx1 = x1;
      const cy1 = y1 + dy;
      const cx2 = x2;
      const cy2 = y2 - dy;
      const pathD = `M ${Math.round(x1)} ${Math.round(y1)} C ${Math.round(cx1)} ${Math.round(cy1)}, ${Math.round(cx2)} ${Math.round(cy2)}, ${Math.round(x2)} ${Math.round(y2)}`;
      laidEdges[idx] = { ...e, pathD, midX, midY };
      if (pillBox) placedPills.push(pillBox);
    }

    // Route self-loops, cyclic back-edges, and multi-rank skip edges cleanly along right-side gutter rails.
    detours.sort((a, b) => (a.span - b.span) || (a.idx - b.idx));
    let gutterRailX = maxContentRight + 16;
    const detourCurveBoxes = [];
    for (const d of detours) {
      const { idx, e, src, dst, pill, kind } = d;
      const pillW = pill ? pill.width : 0;
      const pillH = pill ? pill.height : 16;
      const pillHalfW = Math.ceil(pillW / 2);
      const pillHalfH = Math.ceil(pillH / 2);
      const pillBoxAt = (cx, cy) => ({ x1: cx - pillHalfW, y1: cy - pillHalfH, x2: cx + pillHalfW, y2: cy + pillHalfH });

      if (kind === 'self') {
        const x1 = src.x + src.width;
        const y1 = Math.round(src.y + src.height * 0.3);
        const x2 = src.x + src.width;
        const y2 = Math.round(src.y + src.height * 0.7);
        const midY = Math.round((y1 + y2) / 2);
        let apexX = pill
          ? Math.max(gutterRailX + 10, maxContentRight + 12 + pillHalfW)
          : Math.max(gutterRailX + 10, maxContentRight + 26);
        if (pill) {
          for (let tries = 0; tries < 16; tries++) {
            const pb = pillBoxAt(apexX, midY);
            const hit = placedPills.find(other => rectsOverlap(pb, other, 4));
            if (!hit) break;
            apexX = Math.max(apexX + 16, Math.ceil(hit.x2) + pillHalfW + 8);
          }
        }
        const cx = Math.round(x1 + ((apexX - x1) * 4) / 3);
        const pathD = `M ${Math.round(x1)} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${Math.round(x2)} ${y2}`;
        const midX = Math.round(apexX);
        detourCurveBoxes.push({ x1: Math.round(x1), y1: y1 - 4, x2: midX + 4, y2: y2 + 4 });
        if (pill) placedPills.push(pillBoxAt(midX, midY));
        gutterRailX = Math.max(gutterRailX, midX + 14);
        maxDetourRight = Math.max(maxDetourRight, pill ? (midX + pillHalfW) : (midX + 4));
        laidEdges[idx] = { ...e, pathD, midX, midY };
        continue;
      }

      const x1 = src.x + src.width;
      let y1 = Math.round(src.y + src.height / 2);
      const x2 = dst.x + dst.width;
      let y2 = Math.round(dst.y + dst.height / 2);
      if (y1 === y2) {
        y1 = Math.round(src.y + src.height * 0.35);
        y2 = Math.round(dst.y + dst.height * 0.65);
      }
      let railX = pill
        ? Math.max(gutterRailX + 10, maxContentRight + 12 + pillHalfW)
        : Math.max(gutterRailX + 12, Math.max(x1, x2) + 24);
      let midY = Math.round((y1 + y2) / 2);

      if (pill) {
        const minY = Math.min(y1, y2) + 14;
        const maxY = Math.max(y1, y2) - 14;
        const clampY = (y) => (maxY > minY ? Math.max(minY, Math.min(maxY, Math.round(y))) : midY);
        const rawCandidates = [
          midY,
          midY - 59,
          midY + 59,
          midY - 28,
          midY + 28,
          midY - 88,
          midY + 88,
          Math.round((minY + midY) / 2),
          Math.round((midY + maxY) / 2),
        ];
        const yCandidates = [];
        for (const c of rawCandidates) {
          const cy = clampY(c);
          if (!yCandidates.includes(cy)) yCandidates.push(cy);
        }
        const pickClearY = (rx, avoidCurves) => yCandidates.find((cy) => {
          const pb = pillBoxAt(rx, cy);
          if (placedPills.some(other => rectsOverlap(pb, other, 4))) return false;
          if (avoidCurves && detourCurveBoxes.some(cb => rectsOverlap(pb, cb, 4))) return false;
          return true;
        });
        let chosenY = pickClearY(railX, true);
        if (chosenY === undefined) chosenY = pickClearY(railX, false);
        if (chosenY === undefined) {
          for (let tries = 0; tries < 16; tries++) {
            const pb = pillBoxAt(railX, midY);
            const hit = placedPills.find(other => rectsOverlap(pb, other, 4));
            if (!hit) break;
            railX = Math.max(railX + 16, Math.ceil(hit.x2) + pillHalfW + 8);
            const retryY = pickClearY(railX, true) ?? pickClearY(railX, false);
            if (retryY !== undefined) {
              chosenY = retryY;
              break;
            }
          }
        }
        if (chosenY !== undefined) midY = chosenY;
      }

      const spanY = Math.abs(y2 - y1);
      const dirY = y2 >= y1 ? 1 : -1;
      const reachX = Math.max(1, railX - Math.max(x1, x2));
      const r = Math.max(2, Math.min(14, Math.floor(spanY / 2), Math.floor(reachX / 2)));
      const rx1 = Math.round(x1);
      const rx2 = Math.round(x2);
      const rRail = Math.round(railX);
      const pathD = `M ${rx1} ${y1} L ${rRail - r} ${y1} Q ${rRail} ${y1}, ${rRail} ${y1 + dirY * r} L ${rRail} ${y2 - dirY * r} Q ${rRail} ${y2}, ${rRail - r} ${y2} L ${rx2} ${y2}`;
      const midX = rRail;
      detourCurveBoxes.push({ x1: rRail - 4, y1: Math.min(y1, y2), x2: rRail + 4, y2: Math.max(y1, y2) });
      if (pill) placedPills.push(pillBoxAt(midX, midY));
      gutterRailX = Math.max(gutterRailX, rRail + 14);
      maxDetourRight = Math.max(maxDetourRight, pill ? (midX + pillHalfW) : (rRail + 6));
      laidEdges[idx] = { ...e, pathD, midX, midY };
    }
  }

  let width = 280;
  let height = 110;
  for (const n of positioned) {
    const right = n.x + n.width + padX;
    const bottom = n.y + n.height + padY;
    if (right > width) width = right;
    if (bottom > height) height = bottom;
  }
  for (const l of lanes) {
    const right = l.x + l.width + padX;
    const bottom = l.y + l.height + padY;
    if (right > width) width = right;
    if (bottom > height) height = bottom;
  }
  if (maxDetourRight > maxContentRight) {
    const detourWidth = Math.ceil(maxDetourRight + 14);
    if (detourWidth > width) width = detourWidth;
  }

  // Lines that go round the boxes take room of their own; the boxes give way before the panel has to scroll.
  if (inPanel && !options.tight && width > SIDE_PANEL_FLOW_WIDTH) {
    const tight = computeFlowLayout(block, { ...options, tight: true });
    if (tight.width < width) return tight;
  }

  return { width, height, direction, lanes, nodes: positioned, edges: laidEdges };
}

/**
 * Pure deterministic layout engine for `sequence` SVG diagrams.
 * Computes actor boxes, vertical lifelines, horizontal message arrows (and self-loops), and pill labels.
 */
export function computeSequenceLayout(block) {
  const actors = (Array.isArray(block?.actors) ? block.actors : [])
    .filter(a => a && typeof a === 'object' && typeof a.id === 'string' && a.id)
    .slice(0, 32);
  const messages = (Array.isArray(block?.messages) ? block.messages : [])
    .filter(m => m && typeof m === 'object' && typeof m.from === 'string' && typeof m.to === 'string')
    .slice(0, 128);

  const padX = 22;
  const padY = 20;
  const actorW = actors.length >= 5 ? 104 : actors.length === 4 ? 116 : 128;
  const actorH = 48;
  const colGap = actors.length >= 4 ? 22 : 32;
  const rowStart = padY + actorH + 32;
  const rowStep = 52;
  const bottomPad = 28;

  const laidActors = actors.map((a, idx) => {
    const x = padX + idx * (actorW + colGap);
    return {
      ...a,
      x,
      y: padY,
      width: actorW,
      height: actorH,
      cx: Math.round(x + actorW / 2),
    };
  });
  const byId = new Map(laidActors.map(a => [a.id, a]));

  const laidMessages = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const src = byId.get(m.from);
    const dst = byId.get(m.to);
    if (!src || !dst) continue;
    const y = rowStart + i * rowStep;
    if (src.id === dst.id) {
      const loopW = 36;
      const loopH = 22;
      const pathD = `M ${src.cx} ${y - 6} C ${src.cx + loopW} ${y - 6}, ${src.cx + loopW} ${y + loopH - 6}, ${src.cx + 4} ${y + loopH - 6}`;
      laidMessages.push({
        ...m,
        selfLoop: true,
        y,
        pathD,
        labelX: src.cx + Math.round(loopW * 0.9),
        labelY: y + 4,
      });
    } else {
      const dir = dst.cx > src.cx ? 1 : -1;
      const x1 = src.cx;
      const x2 = dst.cx - dir * 4;
      const pathD = `M ${x1} ${y} L ${x2} ${y}`;
      laidMessages.push({
        ...m,
        selfLoop: false,
        y,
        pathD,
        labelX: Math.round((x1 + x2) / 2),
        labelY: y - 10,
      });
    }
  }

  const lifelineY1 = padY + actorH;
  const lifelineY2 = rowStart + Math.max(1, laidMessages.length) * rowStep + 6;
  const width = Math.max(
    300,
    padX * 2 + Math.max(1, laidActors.length) * actorW + Math.max(0, laidActors.length - 1) * colGap
  );
  const height = lifelineY2 + bottomPad;

  return {
    width,
    height,
    actorW,
    lifelineY1,
    lifelineY2,
    actors: laidActors,
    messages: laidMessages,
  };
}

/**
 * Pure deterministic layout engine for `quadrant` 2x2 SVG plot.
 * Maps x/y (0..100) cleanly onto a bounded SVG plot with axis & quadrant labels.
 */
export function computeQuadrantLayout(block) {
  const width = 380;
  const height = 280;
  const plotX = 48;
  const plotY = 30;
  const plotW = 296;
  const plotH = 204;
  const midX = plotX + plotW / 2;
  const midY = plotY + plotH / 2;

  const rawPoints = (Array.isArray(block?.points) ? block.points : [])
    .filter(p => p && typeof p === 'object')
    .slice(0, 64)
    .map(p => {
      const rawX = typeof p.x === 'number' && Number.isFinite(p.x) ? p.x : 50;
      const rawY = typeof p.y === 'number' && Number.isFinite(p.y) ? p.y : 50;
      const clampedX = Math.max(0, Math.min(100, rawX));
      const clampedY = Math.max(0, Math.min(100, rawY));
      const cx = Math.round(plotX + (clampedX / 100) * plotW);
      const cy = Math.round(plotY + ((100 - clampedY) / 100) * plotH);
      const fitted = fitSvgText(p.label, 14);
      const labelW = Math.max(24, Math.round(measureSvgUnits(fitted) * 6.6));
      return { ...p, x: clampedX, y: clampedY, cx, cy, labelW };
    });

  const labelH = 14;
  const placedBoxes = [];
  const boxFor = (labelX, labelY, anchor, labelW) => {
    const x1 = anchor === 'end' ? labelX - labelW : anchor === 'middle' ? labelX - labelW / 2 : labelX;
    const y1 = labelY - 10;
    return { x1, y1, x2: x1 + labelW, y2: y1 + labelH };
  };
  const boxesOverlap = (a, b, padX = 4, padY = 3) => (
    a.x1 - padX < b.x2 && a.x2 + padX > b.x1 && a.y1 - padY < b.y2 && a.y2 + padY > b.y1
  );

  const points = rawPoints.map((p, idx) => {
    const nearRight = p.cx > plotX + plotW - 96;
    const clampedMidX = Math.max(plotX + p.labelW / 2 + 4, Math.min(plotX + plotW - p.labelW / 2 - 4, p.cx));
    const candidates = [
      nearRight
        ? { labelX: p.cx - 10, labelY: p.cy + 3.5, textAnchor: 'end', pref: 0 }
        : { labelX: p.cx + 10, labelY: p.cy + 3.5, textAnchor: 'start', pref: 0 },
      nearRight
        ? { labelX: p.cx + 10, labelY: p.cy + 3.5, textAnchor: 'start', pref: 1 }
        : { labelX: p.cx - 10, labelY: p.cy + 3.5, textAnchor: 'end', pref: 1 },
      { labelX: clampedMidX, labelY: p.cy - 11, textAnchor: 'middle', pref: 2 },
      { labelX: clampedMidX, labelY: p.cy + 19, textAnchor: 'middle', pref: 2.2 },
      { labelX: p.cx - 10, labelY: p.cy - 9, textAnchor: 'end', pref: 3 },
      { labelX: p.cx + 10, labelY: p.cy + 16, textAnchor: 'start', pref: 3.1 },
      { labelX: clampedMidX, labelY: p.cy - 23, textAnchor: 'middle', pref: 4 },
      { labelX: clampedMidX, labelY: p.cy + 31, textAnchor: 'middle', pref: 4.1 },
    ];

    let best = candidates[0];
    let bestScore = Infinity;
    for (const cand of candidates) {
      const box = boxFor(cand.labelX, cand.labelY, cand.textAnchor, p.labelW);
      let score = cand.pref;
      // Keep inside plot frame
      if (box.x1 < plotX + 3) score += 60 + (plotX + 3 - box.x1);
      if (box.x2 > plotX + plotW - 3) score += 60 + (box.x2 - (plotX + plotW - 3));
      if (box.y1 < plotY + 18) score += 25; // avoid top quadrant corner captions
      if (box.y2 > plotY + plotH - 16) score += 25; // avoid bottom quadrant corner captions
      if (box.y1 < plotY + 2 || box.y2 > plotY + plotH - 2) score += 80;
      // Avoid crossing other dots
      for (let j = 0; j < rawPoints.length; j++) {
        if (j === idx) continue;
        const other = rawPoints[j];
        const dotBox = { x1: other.cx - 8, y1: other.cy - 8, x2: other.cx + 8, y2: other.cy + 8 };
        if (boxesOverlap(box, dotBox, 2, 2)) score += 100;
      }
      // Avoid overlapping already-placed labels
      for (const prev of placedBoxes) {
        if (boxesOverlap(box, prev, 4, 3)) score += 120;
      }
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    const chosenBox = boxFor(best.labelX, best.labelY, best.textAnchor, p.labelW);
    placedBoxes.push(chosenBox);
    const { labelW: _ignoredW, ...cleanPoint } = p;
    return {
      ...cleanPoint,
      labelX: Math.round(best.labelX),
      labelY: Math.round(best.labelY * 10) / 10,
      textAnchor: best.textAnchor,
    };
  });

  return {
    width,
    height,
    plotX,
    plotY,
    plotW,
    plotH,
    midX,
    midY,
    xAxis: block?.xAxis || { low: 'Low', high: 'High' },
    yAxis: block?.yAxis || { low: 'Low', high: 'High' },
    quadrants: Array.isArray(block?.quadrants) ? block.quadrants : ['', '', '', ''],
    points,
  };
}

/**
 * Pure helper collecting all canvas-linked tour stops across a Visual Brief
 * (`spotlight` targets + `cardRef` / `spotlightCardId` links on flow, sequence,
 * layers, tabs, timeline, quadrant blocks, and spatial `steps[]`) in reading order,
 * preserving Prezi spatial hierarchy hints (`level`, `parentRef`, `zoomHint`, `breadcrumb`).
 */
export function collectBriefCanvasTourStops(brief) {
  if (!brief || !Array.isArray(brief.blocks)) return [];
  const stops = [];
  const seen = new Set();
  const stopByTargetSig = new Map();

  const buildTargetSig = cardRef => [
    cardRef.cardId || '',
    cardRef.cardType || '',
    cardRef.titleMatch || '',
    cardRef.urlMatch || '',
    cardRef.annotationSetId || '',
    cardRef.canvasRect ? `${cardRef.canvasRect.x},${cardRef.canvasRect.y}` : '',
    cardRef.level || '',
  ].join('|');

  const resolveSpatial = (cardRef, hint = null) => {
    const level = (typeof cardRef?.level === 'string' && cardRef.level)
      ? cardRef.level
      : (typeof hint?.level === 'string' && hint.level ? hint.level : null);
    const parentRef = (typeof cardRef?.parentRef === 'string' && cardRef.parentRef.trim())
      ? cardRef.parentRef.trim()
      : (typeof hint?.parentRef === 'string' && hint.parentRef.trim() ? hint.parentRef.trim() : null);
    const rawZoom = typeof cardRef?.zoomHint === 'number' && Number.isFinite(cardRef.zoomHint)
      ? cardRef.zoomHint
      : (typeof hint?.zoomHint === 'number' && Number.isFinite(hint.zoomHint) ? hint.zoomHint : null);
    return { level, parentRef, zoomHint: rawZoom };
  };

  const pushStop = (cardRef, title, note, blockId, spatialHint = null) => {
    if (!cardRef || typeof cardRef !== 'object' || stops.length >= 16) return;
    const { level, parentRef, zoomHint } = resolveSpatial(cardRef, spatialHint);
    const mergedRef = (level || parentRef || zoomHint !== null)
      ? {
          ...cardRef,
          ...(level ? { level } : {}),
          ...(parentRef ? { parentRef } : {}),
          ...(zoomHint !== null ? { zoomHint } : {}),
        }
      : cardRef;
    const targetSig = buildTargetSig(mergedRef);
    const sig = `${blockId || ''}|${targetSig}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    const cleanTitle = String(title || mergedRef.label || '책상 카드').trim();
    const breadcrumb = level ? formatBriefPreziBreadcrumb({ level, parentRef, title: cleanTitle }) : '';
    const stop = {
      cardRef: mergedRef,
      title: cleanTitle,
      note: String(note || mergedRef.note || '').trim(),
      blockId: blockId || '',
      ...(level ? { level } : {}),
      ...(parentRef ? { parentRef } : {}),
      ...(zoomHint !== null ? { zoomHint } : {}),
      ...(breadcrumb ? { breadcrumb } : {}),
    };
    stops.push(stop);
    if (!stopByTargetSig.has(targetSig)) {
      stopByTargetSig.set(targetSig, stop);
    }
    const matcherOnlySig = [
      mergedRef.cardId || '',
      mergedRef.cardType || '',
      mergedRef.titleMatch || '',
      mergedRef.urlMatch || '',
      mergedRef.annotationSetId || '',
      mergedRef.canvasRect ? `${mergedRef.canvasRect.x},${mergedRef.canvasRect.y}` : '',
    ].join('|');
    if (matcherOnlySig !== '|||||' && !stopByTargetSig.has(`m:${matcherOnlySig}`)) {
      stopByTargetSig.set(`m:${matcherOnlySig}`, stop);
    }
  };

  for (const block of brief.blocks) {
    if (!block || typeof block !== 'object') continue;
    switch (block.type) {
      case 'spotlight': {
        for (const t of block.targets || []) {
          pushStop(t, t.label, t.note || block.caption || block.title, block.id);
        }
        break;
      }
      case 'flow': {
        for (const n of block.nodes || []) {
          const ref = n.cardRef || (n.spotlightCardId ? { label: n.label, cardId: n.spotlightCardId, emphasis: 'spotlight' } : null);
          if (ref) pushStop(ref, n.label, n.sublabel || block.title, block.id, n);
        }
        break;
      }
      case 'sequence': {
        for (const a of block.actors || []) {
          if (a.cardRef) pushStop(a.cardRef, a.label, a.sublabel || block.title, block.id);
        }
        for (const m of block.messages || []) {
          if (m.cardRef) pushStop(m.cardRef, m.label, m.note || block.title, block.id);
        }
        break;
      }
      case 'bar-chart': {
        for (const it of block.items || []) {
          if (it.cardRef) pushStop(it.cardRef, it.label, it.caption || block.title, block.id);
        }
        break;
      }
      case 'layers': {
        for (const l of block.layers || []) {
          for (const it of l.items || []) {
            if (it.cardRef) pushStop(it.cardRef, it.label, it.detail || l.name, block.id);
          }
        }
        break;
      }
      case 'tabs': {
        for (const tab of block.tabs || []) {
          if (tab.cardRef) pushStop(tab.cardRef, tab.label, tab.summary || block.title, block.id);
        }
        break;
      }
      case 'timeline': {
        for (const it of block.items || []) {
          if (it.cardRef) pushStop(it.cardRef, it.title, it.detail || it.time || block.title, block.id);
        }
        break;
      }
      case 'quadrant': {
        for (const pt of block.points || []) {
          if (pt.cardRef) pushStop(pt.cardRef, pt.label, pt.detail || block.title, block.id);
        }
        break;
      }
    }
  }

  // Include step-only spotlight / Prezi hierarchy stops without duplicating targets already in blocks
  if (Array.isArray(brief.steps)) {
    for (const step of brief.steps) {
      if (!step || typeof step !== 'object') continue;
      const stepTargets = Array.isArray(step.spotlight) && step.spotlight.length > 0
        ? step.spotlight
        : (step.level ? [{ label: step.title || ownLookup(VISUAL_BRIEF_PREZI_LEVEL_LABELS, step.level, step.level), level: step.level, ...(step.parentRef ? { parentRef: step.parentRef } : {}), ...(typeof step.zoomHint === 'number' ? { zoomHint: step.zoomHint } : {}) }] : []);
      const primaryBlockId = Array.isArray(step.blockIds) && step.blockIds.length ? step.blockIds[0] : '';
      for (const target of stepTargets) {
        if (!target || typeof target !== 'object') continue;
        const { level, parentRef, zoomHint } = resolveSpatial(target, step);
        const matcherOnlySig = [
          target.cardId || '',
          target.cardType || '',
          target.titleMatch || '',
          target.urlMatch || '',
          target.annotationSetId || '',
          target.canvasRect ? `${target.canvasRect.x},${target.canvasRect.y}` : '',
        ].join('|');
        const existing = (matcherOnlySig !== '|||||' && stopByTargetSig.get(`m:${matcherOnlySig}`))
          || stopByTargetSig.get(buildTargetSig({ ...target, ...(level ? { level } : {}) }));
        if (existing) {
          if (!existing.level && level) {
            existing.level = level;
            existing.cardRef = { ...existing.cardRef, level };
          }
          if (!existing.parentRef && parentRef) {
            existing.parentRef = parentRef;
            existing.cardRef = { ...existing.cardRef, parentRef };
          }
          if (existing.zoomHint === undefined && zoomHint !== null) {
            existing.zoomHint = zoomHint;
            existing.cardRef = { ...existing.cardRef, zoomHint };
          }
          if (existing.level && !existing.breadcrumb) {
            existing.breadcrumb = formatBriefPreziBreadcrumb({
              level: existing.level,
              parentRef: existing.parentRef,
              title: existing.title,
            });
          }
        } else {
          pushStop(
            target,
            target.label || step.title,
            step.callout || step.caption || target.note || '',
            primaryBlockId,
            step
          );
        }
      }
    }
  }

  return stops;
}

/**
 * Pure helper building a concise, structured chat handoff prompt from a Visual Brief,
 * preserving active tour/step context and a 1-line summary snippet without dumping walls of text.
 */
export function buildBriefAskChatPrompt(brief, { activeStepIndex = 0, canvasTourStop = null, userPrompt = '' } = {}) {
  const cleanLine = (raw, maxLen) => {
    const s = String(raw || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s;
  };
  const title = cleanLine(brief?.title, 100) || 'Visual Brief';
  const activeStep = Array.isArray(brief?.steps) ? brief.steps[activeStepIndex] : null;
  const focusHint = canvasTourStop?.title
    ? ` (투어: ${cleanLine(canvasTourStop.title, 48)})`
    : activeStep?.title
      ? ` (${cleanLine(activeStep.title, 48)})`
      : '';
  const heroBlock = Array.isArray(brief?.blocks) ? brief.blocks.find(b => b?.type === 'hero') : null;
  const rawSummary = brief?.summary || heroBlock?.lead || heroBlock?.headline || brief?.subtitle || '';
  const summary = cleanLine(rawSummary, 120);
  const summaryPart = summary && summary.toLowerCase() !== title.toLowerCase() ? ` - ${summary}` : '';
  const header = `[브리프: ${title}]${focusHint}${summaryPart}`;
  const cleanPrompt = cleanLine(userPrompt, 300);
  if (cleanPrompt) {
    return cleanPrompt.startsWith('[브리프:') ? cleanPrompt : `${header}\n${cleanPrompt}`;
  }
  return `${header} `;
}

/**
 * Pure helper for eg-desk-surface.uc.js to match an external agent's Spotlight target
 * against live Canvas cards ({ id, type, title, url, geometry }).
 */
export function resolveBriefTargetCard(target, cards = []) {
  if (!target || typeof target !== 'object' || !Array.isArray(cards) || cards.length === 0) return null;
  if (typeof target.cardId === 'string' && target.cardId) {
    const exact = cards.find(c => c?.id === target.cardId);
    if (exact) return exact;
  }
  const wantType = typeof target.cardType === 'string' ? target.cardType.trim().toLowerCase() : '';
  const wantTitle = typeof target.titleMatch === 'string' ? target.titleMatch.normalize('NFC').trim().toLowerCase() : '';
  const wantUrl = typeof target.urlMatch === 'string' ? target.urlMatch.trim().toLowerCase() : '';
  const wantLevel = typeof target.level === 'string' ? target.level.trim().toLowerCase() : '';
  const isEntityType = (t) => t === 'entity' || t === 'entity-frame';

  let best = null;
  let bestScore = 0;
  for (const card of cards) {
    if (!card || typeof card.id !== 'string') continue;
    const cType = String(card.type || card.cardType || '').trim().toLowerCase();
    const cKind = String(card.kind || '').trim().toLowerCase();
    const isEntityCard = isEntityType(cType) || cKind === 'entity-frame';
    const cTitle = String(card.title || '').normalize('NFC').trim().toLowerCase();
    const cUrl = String(card.url || '').trim().toLowerCase();

    const exactTypeMatch = Boolean(wantType && cType && cType === wantType);
    const compatTypeMatch = Boolean(
      wantType && cType && !exactTypeMatch && (
        (wantType === 'ontology' && isEntityCard)
        || (isEntityType(wantType) && (cType === 'ontology' || isEntityCard))
      )
    );
    if (wantType && cType && !exactTypeMatch && !compatTypeMatch) continue;

    const titleMatches = Boolean(wantTitle && cTitle.includes(wantTitle));
    const titleExact = Boolean(wantTitle && cTitle === wantTitle);
    const urlMatches = Boolean(wantUrl && cUrl.includes(wantUrl));
    if (wantTitle && !titleMatches && !wantUrl) continue;
    if (wantUrl && !urlMatches && !wantTitle) continue;
    if (wantTitle && wantUrl && !titleMatches && !urlMatches) continue;

    let score = 0;
    if (exactTypeMatch) score += 2;
    else if (compatTypeMatch) score += 1;
    if (wantLevel === 'entity' && isEntityCard) score += 4;
    if (titleMatches) score += 5;
    if (titleExact) score += 3;
    if (urlMatches) score += 5;
    if (score > bestScore) {
      bestScore = score;
      best = card;
    }
  }
  return best;
}

function classifyDiffLine(line) {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+') && !line.startsWith('+++')) return 'add';
  if (line.startsWith('-') && !line.startsWith('---')) return 'del';
  return 'ctx';
}

function nonEmptyText(val) {
  return typeof val === 'string' ? val.trim() : '';
}

function renderBriefCodeCard(doc, codeSpec, { onCopyCode, numbered = true } = {}) {
  const kind = codeSpec.kind || 'snippet';
  const card = createEl(doc, 'div', {
    className: 'egd-vbrief-code-card',
    data: { kind },
  });
  const metaParts = [codeSpec.filename, codeSpec.language];
  if (numbered && kind === 'diff' && String(codeSpec.language || '').trim().toLowerCase() !== 'diff') {
    metaParts.push('diff');
  }
  const metaText = metaParts.filter(Boolean).join(' · ') || 'code';
  const copyBtn = createEl(doc, 'button', {
    className: 'egd-vbrief-code-copy',
    attrs: { type: 'button', 'aria-label': '코드 복사' },
    data: { testid: 'vbrief-code-copy' },
    text: '복사',
  });
  copyBtn.addEventListener('click', () => {
    if (typeof onCopyCode === 'function') onCopyCode(codeSpec.content, copyBtn);
  });

  if (!numbered) {
    card.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-code-bar' }, [
      createEl(doc, 'span', { className: 'egd-vbrief-code-meta', text: metaText }),
      copyBtn,
    ]));
    card.appendChild(createEl(doc, 'pre', { className: 'egd-vbrief-compare-code' }, [
      createEl(doc, 'code', { text: codeSpec.content }),
    ]));
    return card;
  }

  const pre = createEl(doc, 'pre', {
    className: 'egd-vbrief-code-pre',
    data: { wrap: 'false' },
  });
  const wrapBtn = createEl(doc, 'button', {
    className: 'egd-vbrief-code-wrap',
    attrs: { type: 'button', 'aria-pressed': 'false', 'aria-label': '코드 줄바꿈 전환' },
    data: { testid: 'vbrief-code-wrap', active: 'false' },
    text: '줄바꿈',
  });
  wrapBtn.addEventListener('click', () => {
    const nextWrap = pre.dataset.wrap !== 'true';
    pre.dataset.wrap = nextWrap ? 'true' : 'false';
    wrapBtn.setAttribute('aria-pressed', nextWrap ? 'true' : 'false');
    wrapBtn.dataset.active = nextWrap ? 'true' : 'false';
  });
  card.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-code-bar' }, [
    createEl(doc, 'span', { className: 'egd-vbrief-code-meta', attrs: { title: metaText }, text: metaText }),
    createEl(doc, 'div', { className: 'egd-vbrief-code-actions' }, [wrapBtn, copyBtn]),
  ]));

  const highlightSet = new Set(Array.isArray(codeSpec.highlightLines) ? codeSpec.highlightLines : []);
  const lines = String(codeSpec.content || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    const lineNum = i + 1;
    const lineData = { line: String(lineNum) };
    if (highlightSet.has(lineNum)) lineData.highlight = 'true';
    if (kind === 'diff') lineData.diffLine = classifyDiffLine(lineText);
    pre.appendChild(createEl(doc, 'div', {
      className: 'egd-vbrief-code-line',
      data: lineData,
    }, [
      createEl(doc, 'span', { className: 'egd-vbrief-code-ln', attrs: { 'aria-hidden': 'true' }, text: String(lineNum) }),
      createEl(doc, 'span', { className: 'egd-vbrief-code-text', text: lineText || ' ' }),
    ]));
  }
  card.appendChild(pre);
  return card;
}

function renderBlock(doc, block, { onSpotlight, onCopyCode, onChecklistToggle, onAction, svgMarkerPrefix, isInspector = false, userNotes = [] }) {
  const section = createEl(doc, 'section', {
    className: 'egd-vbrief-block',
    data: { briefBlockId: block.id, briefBlockType: block.type },
  });

  const blockTitle = nonEmptyText(block.title);
  const hasCollapsibleHead = Boolean(blockTitle && block.type !== 'hero' && block.type !== 'callout');
  const contentHost = hasCollapsibleHead
    ? createEl(doc, 'div', { className: 'egd-vbrief-block-content' })
    : section;

  if (hasCollapsibleHead) {
    const collapseBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-block-collapse',
      attrs: { type: 'button', 'aria-expanded': 'true', 'aria-label': `${blockTitle} 접기 또는 펼치기` },
      data: { testid: 'vbrief-block-collapse' },
      text: '▾',
    });
    const setCollapsed = collapsed => {
      contentHost.hidden = collapsed;
      collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      collapseBtn.textContent = collapsed ? '▸' : '▾';
      if (collapsed) section.dataset.collapsed = 'true';
      else delete section.dataset.collapsed;
    };
    collapseBtn.addEventListener('click', () => setCollapsed(!contentHost.hidden));
    section._setBriefCollapsed = setCollapsed;
    section.appendChild(
      createEl(doc, 'div', { className: 'egd-vbrief-block-head' }, [
        createEl(doc, 'h3', { className: 'egd-vbrief-block-title', attrs: { title: blockTitle }, text: blockTitle }),
        collapseBtn,
      ])
    );
    section.appendChild(contentHost);
  }

  switch (block.type) {
    case 'hero': {
      const hero = createEl(doc, 'div', {
        className: 'egd-vbrief-hero',
        data: { tone: block.tone || 'primary' },
      });
      const eyebrow = nonEmptyText(block.eyebrow);
      if (eyebrow) {
        hero.appendChild(createEl(doc, 'span', { className: 'egd-vbrief-hero-eyebrow', text: eyebrow }));
      }
      hero.appendChild(createEl(doc, 'h2', { className: 'egd-vbrief-hero-headline', text: block.headline }));
      const lead = nonEmptyText(block.lead);
      if (lead) {
        hero.appendChild(setInlineMarkdown(createEl(doc, 'p', { className: 'egd-vbrief-hero-lead' }), lead));
      }
      const heroBadges = Array.isArray(block.badges) ? block.badges.map(nonEmptyText).filter(Boolean) : [];
      if (heroBadges.length) {
        const badgesRow = createEl(doc, 'div', { className: 'egd-vbrief-hero-badges' });
        for (const badge of heroBadges) {
          badgesRow.appendChild(createEl(doc, 'span', { className: 'egd-vbrief-badge', text: badge }));
        }
        hero.appendChild(badgesRow);
      }
      section.appendChild(hero);
      break;
    }

    case 'metrics': {
      const metricItems = Array.isArray(block.items) ? block.items : [];
      const grid = createEl(doc, 'div', {
        className: 'egd-vbrief-metrics-grid',
        data: { count: String(metricItems.length), compact: isInspector ? 'true' : 'false' },
      });
      for (const item of metricItems) {
        const card = createEl(doc, 'div', {
          className: 'egd-vbrief-metric',
          data: { tone: item.tone || 'neutral' },
        });
        card.appendChild(createEl(doc, 'div', {
          className: 'egd-vbrief-metric-label',
          attrs: { title: item.label },
          text: item.label,
        }));
        const unitText = nonEmptyText(item.unit);
        const valRow = createEl(doc, 'div', { className: 'egd-vbrief-metric-value-row' }, [
          createEl(doc, 'span', { className: 'egd-vbrief-metric-value', text: item.value }),
          unitText ? createEl(doc, 'span', { className: 'egd-vbrief-metric-unit', text: unitText }) : null,
        ]);
        card.appendChild(valRow);
        const trendArrow = ownLookup(TREND_ARROWS, item.trend, '');
        const deltaText = `${trendArrow ? `${trendArrow} ` : ''}${nonEmptyText(item.delta)}`.trim();
        if (deltaText) {
          card.appendChild(createEl(doc, 'div', {
            className: 'egd-vbrief-metric-delta',
            attrs: { title: deltaText },
            data: item.trend ? { trend: item.trend } : null,
            text: deltaText,
          }));
        }
        const captionText = nonEmptyText(item.caption);
        if (captionText) {
          card.appendChild(createEl(doc, 'div', {
            className: 'egd-vbrief-metric-caption',
            attrs: { title: captionText },
            text: captionText,
          }));
        }
        grid.appendChild(card);
      }
      contentHost.appendChild(grid);
      break;
    }

    case 'flow': {
      const layout = computeFlowLayout(block, { compact: isInspector });
      const wrap = createEl(doc, 'div', {
        className: 'egd-vbrief-flow-wrap',
        data: { direction: layout.direction },
      });
      const markerId = `${svgMarkerPrefix}-arrow-${block.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
      const svg = createSvgEl(doc, 'svg', {
        class: 'egd-vbrief-flow-svg',
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        width: layout.width,
        height: layout.height,
        preserveAspectRatio: 'xMidYMid meet',
        role: 'img',
        'aria-label': block.title || 'Visual architecture flow diagram',
      });
      const defs = createSvgEl(doc, 'defs');
      const marker = createSvgEl(doc, 'marker', {
        id: markerId,
        viewBox: '0 0 10 10',
        refX: 8.5,
        refY: 5,
        markerWidth: 6,
        markerHeight: 6,
        orient: 'auto-start-reverse',
      });
      marker.appendChild(createSvgEl(doc, 'path', {
        d: 'M 0 1.5 L 8.5 5 L 0 8.5 z',
        class: 'egd-vbrief-flow-arrow',
      }));
      defs.appendChild(marker);
      svg.appendChild(defs);

      if (Array.isArray(layout.lanes) && layout.lanes.length > 0) {
        const lanesGroup = createSvgEl(doc, 'g', { class: 'egd-vbrief-flow-lanes' });
        for (const lane of layout.lanes) {
          const laneG = createSvgEl(doc, 'g', { class: 'egd-vbrief-flow-lane', 'data-lane-id': lane.id });
          laneG.appendChild(createSvgEl(doc, 'rect', {
            x: lane.x,
            y: lane.y,
            width: lane.width,
            height: lane.height,
            rx: 14,
            ry: 14,
            class: 'egd-vbrief-flow-lane-rect',
          }));
          laneG.appendChild(createSvgEl(doc, 'text', {
            x: lane.x + 12,
            y: lane.y + 17,
            class: 'egd-vbrief-flow-lane-label',
          }, lane.label));
          lanesGroup.appendChild(laneG);
        }
        svg.appendChild(lanesGroup);
      }

      const edgesGroup = createSvgEl(doc, 'g', { class: 'egd-vbrief-flow-edges' });
      const edgeLabelsGroup = createSvgEl(doc, 'g', { class: 'egd-vbrief-flow-edge-labels' });
      for (const edge of layout.edges) {
        const edgeG = createSvgEl(doc, 'g', {
          class: 'egd-vbrief-flow-edge',
          'data-style': edge.style || 'solid',
          'data-tone': edge.tone || 'neutral',
        });
        edgeG.appendChild(createSvgEl(doc, 'path', {
          d: edge.pathD,
          class: 'egd-vbrief-flow-edge-path',
          'marker-end': `url(#${markerId})`,
        }));
        if (edge.label) {
          edgeG.appendChild(createSvgEl(doc, 'title', {}, edge.label));
          const pill = measureFlowEdgePill(edge.label);
          const pillW = pill.width;
          const pillH = pill.height;
          const pillX = Math.max(6, Math.min(layout.width - pillW - 6, Math.round(edge.midX - pillW / 2)));
          const labelG = createSvgEl(doc, 'g', {
            class: 'egd-vbrief-flow-edge-label-group',
            'data-tone': edge.tone || 'neutral',
          });
          labelG.appendChild(createSvgEl(doc, 'title', {}, edge.label));
          labelG.appendChild(createSvgEl(doc, 'rect', {
            x: pillX,
            y: Math.round(edge.midY - pillH / 2),
            width: pillW,
            height: pillH,
            rx: 8,
            ry: 8,
            class: 'egd-vbrief-flow-edge-bg',
          }));
          labelG.appendChild(createSvgEl(doc, 'text', {
            x: Math.round(pillX + pillW / 2),
            y: edge.midY + 3.5,
            'text-anchor': 'middle',
            class: 'egd-vbrief-flow-edge-label',
          }, pill.text));
          edgeLabelsGroup.appendChild(labelG);
        }
        edgesGroup.appendChild(edgeG);
      }
      svg.appendChild(edgesGroup);

      const nodesGroup = createSvgEl(doc, 'g', { class: 'egd-vbrief-flow-nodes' });
      for (const node of layout.nodes) {
        const baseRef = node.cardRef || (node.spotlightCardId ? { label: node.label, cardId: node.spotlightCardId, emphasis: 'spotlight' } : null);
        const nodeLevel = node.level || baseRef?.level || '';
        const nodeParentRef = node.parentRef || baseRef?.parentRef || '';
        const nodeZoomHint = typeof node.zoomHint === 'number' ? node.zoomHint : baseRef?.zoomHint;
        const refTarget = baseRef
          ? {
              ...baseRef,
              ...(nodeLevel && !baseRef.level ? { level: nodeLevel } : {}),
              ...(nodeParentRef && !baseRef.parentRef ? { parentRef: nodeParentRef } : {}),
              ...(typeof nodeZoomHint === 'number' && baseRef.zoomHint === undefined ? { zoomHint: nodeZoomHint } : {}),
            }
          : null;
        const nodeCrumb = nodeLevel ? formatBriefPreziBreadcrumb({ level: nodeLevel, parentRef: nodeParentRef, title: node.label }) : '';
        const clickable = Boolean(refTarget && typeof onSpotlight === 'function');
        const refAttr = refTarget ? (refTarget.cardId || refTarget.titleMatch || refTarget.cardType || refTarget.label || 'card') : '';
        const g = createSvgEl(doc, 'g', {
          class: 'egd-vbrief-flow-node',
          'data-node-id': node.id,
          'data-kind': node.kind || 'process',
          'data-tone': node.tone || 'neutral',
          ...(nodeLevel ? { 'data-prezi-level': nodeLevel } : {}),
          ...(refTarget ? { 'data-has-card-ref': 'true', 'data-card-ref': refAttr } : {}),
          ...(clickable ? { 'data-clickable': 'true', tabindex: '0', role: 'button', 'aria-label': `${node.label} 카드로 이동` } : {}),
        });
        const rx = node.kind === 'start' || node.kind === 'end' ? 20 : 12;
        g.appendChild(createSvgEl(doc, 'rect', {
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height,
          rx,
          ry: rx,
          class: 'egd-vbrief-flow-node-rect',
        }));
        const nodeTip = [
          node.sublabel ? `${node.label} - ${node.sublabel}` : node.label,
          nodeCrumb ? `[${nodeCrumb}]` : '',
        ].filter(Boolean).join(' ');
        g.appendChild(createSvgEl(doc, 'title', {}, nodeTip));
        const labelY = node.sublabel ? node.y + 26 : node.y + 37;
        g.appendChild(createSvgEl(doc, 'text', {
          x: node.x + node.width / 2,
          y: labelY,
          'text-anchor': 'middle',
          class: 'egd-vbrief-flow-node-label',
        }, fitSvgText(node.label, node.width >= 200 ? 22 : 16)));
        if (node.sublabel) {
          g.appendChild(createSvgEl(doc, 'text', {
            x: node.x + node.width / 2,
            y: node.y + 46,
            'text-anchor': 'middle',
            class: 'egd-vbrief-flow-node-sub',
          }, fitSvgText(node.sublabel, node.width >= 200 ? 28 : 20)));
        }
        if (node.badge) {
          g.appendChild(createSvgEl(doc, 'text', {
            x: node.x + node.width - 8,
            y: node.y + 14,
            'text-anchor': 'end',
            class: 'egd-vbrief-flow-node-badge',
          }, node.badge));
        } else if (refTarget) {
          g.appendChild(createSvgEl(doc, 'text', {
            x: node.x + node.width - 8,
            y: node.y + 14,
            'text-anchor': 'end',
            class: 'egd-vbrief-flow-node-link',
          }, '↗'));
        }
        if (clickable) {
          const trigger = () => onSpotlight(refTarget);
          g.addEventListener('click', trigger);
          g.addEventListener('keydown', ev => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              trigger();
            }
          });
        }
        nodesGroup.appendChild(g);
      }
      svg.appendChild(nodesGroup);
      svg.appendChild(edgeLabelsGroup);
      wrap.appendChild(svg);
      contentHost.appendChild(wrap);
      break;
    }

    case 'compare': {
      const grid = createEl(doc, 'div', {
        className: 'egd-vbrief-compare-grid',
        data: { mode: block.mode || 'side-by-side' },
      });
      const renderSide = (side, sideKey) => {
        const col = createEl(doc, 'div', {
          className: 'egd-vbrief-compare-col',
          data: { side: sideKey, tone: side.tone || 'neutral' },
        });
        const sideBadge = nonEmptyText(side.badge);
        const head = createEl(doc, 'div', { className: 'egd-vbrief-compare-head' }, [
          createEl(doc, 'h4', { className: 'egd-vbrief-compare-heading', attrs: { title: side.heading }, text: side.heading }),
          sideBadge ? createEl(doc, 'span', { className: 'egd-vbrief-badge', text: sideBadge }) : null,
        ]);
        col.appendChild(head);
        const sideSummary = nonEmptyText(side.summary);
        if (sideSummary) {
          col.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-compare-summary', text: sideSummary }));
        }
        const sidePoints = Array.isArray(side.points) ? side.points.map(nonEmptyText).filter(Boolean) : [];
        if (sidePoints.length) {
          const ul = createEl(doc, 'ul', { className: 'egd-vbrief-compare-points' });
          for (const pt of sidePoints) {
            ul.appendChild(createEl(doc, 'li', { text: pt }));
          }
          col.appendChild(ul);
        }
        if (side.code?.content) {
          col.appendChild(renderBriefCodeCard(doc, side.code, { onCopyCode, numbered: false }));
        }
        return col;
      };
      grid.appendChild(renderSide(block.left, 'left'));
      grid.appendChild(renderSide(block.right, 'right'));
      contentHost.appendChild(grid);
      const verdictText = nonEmptyText(block.verdict);
      if (verdictText) {
        contentHost.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-compare-verdict', text: verdictText }));
      }
      break;
    }

    case 'code': {
      contentHost.appendChild(renderBriefCodeCard(doc, block, { onCopyCode }));
      break;
    }

    case 'checklist': {
      if (block.variant === 'matrix') {
        const wrap = createEl(doc, 'div', { className: 'egd-vbrief-matrix-wrap' });
        const table = createEl(doc, 'table', { className: 'egd-vbrief-matrix' });
        const thead = createEl(doc, 'thead');
        const headRow = createEl(doc, 'tr');
        headRow.appendChild(createEl(doc, 'th', { attrs: { scope: 'col' }, text: '옵션' }));
        for (const col of block.columns || []) {
          headRow.appendChild(createEl(doc, 'th', { attrs: { scope: 'col' }, text: col }));
        }
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = createEl(doc, 'tbody');
        for (const row of block.rows || []) {
          const tr = createEl(doc, 'tr', {
            className: 'egd-vbrief-matrix-row',
            data: row.recommended ? { recommended: 'true' } : null,
          });
          const labelCell = createEl(doc, 'th', { attrs: { scope: 'row' }, className: 'egd-vbrief-matrix-label' }, [
            createEl(doc, 'span', { attrs: { title: row.label }, text: row.label }),
            row.recommended ? createEl(doc, 'span', { className: 'egd-vbrief-badge', text: '추천' }) : null,
          ]);
          tr.appendChild(labelCell);
          for (const cell of row.cells || []) {
            tr.appendChild(createEl(doc, 'td', {
              className: 'egd-vbrief-matrix-cell',
              data: { tone: cell.tone || 'neutral' },
              text: cell.text,
            }));
          }
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        contentHost.appendChild(wrap);
      } else {
        const items = Array.isArray(block.items) ? block.items : [];
        const progressEl = createEl(doc, 'div', {
          className: 'egd-vbrief-check-progress',
          data: { testid: 'vbrief-check-progress' },
        });
        const feedbackFooterEl = createEl(doc, 'div', {
          className: 'egd-vbrief-check-footer',
          data: { testid: 'vbrief-check-footer' },
        });
        const updateProgress = () => {
          const doneCount = Array.from(ul.children || []).filter(c => c.dataset?.status === 'done').length;
          progressEl.textContent = `${doneCount} / ${items.length} 완료`;
          feedbackFooterEl.textContent = `${doneCount} / ${items.length} 선택됨 · 에이전트와 공유됨`;
        };
        const ul = createEl(doc, 'ul', { className: 'egd-vbrief-checklist' });
        for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
          const item = items[itemIndex];
          const status = item.status || 'todo';
          const li = createEl(doc, 'li', {
            className: 'egd-vbrief-check-item',
            data: { status, checkId: item.id },
          });
          const icon = createEl(doc, 'button', {
            className: 'egd-vbrief-check-icon',
            attrs: {
              type: 'button',
              role: 'checkbox',
              'aria-checked': status === 'done' ? 'true' : 'false',
              'aria-label': `${item.label} (${ownLookup(CHECK_LABELS, status, status)})`,
              title: ownLookup(CHECK_LABELS, status, status),
            },
            data: { testid: 'vbrief-check-toggle' },
            text: ownLookup(CHECK_ICONS, status, '○'),
          });
          icon.addEventListener('click', () => {
            const nextStatus = li.dataset.status === 'done' ? 'todo' : 'done';
            li.dataset.status = nextStatus;
            item.status = nextStatus;
            icon.textContent = ownLookup(CHECK_ICONS, nextStatus, '○');
            icon.setAttribute('aria-checked', nextStatus === 'done' ? 'true' : 'false');
            icon.setAttribute('aria-label', `${item.label} (${ownLookup(CHECK_LABELS, nextStatus, nextStatus)})`);
            icon.setAttribute('title', ownLookup(CHECK_LABELS, nextStatus, nextStatus));
            updateProgress();
            if (typeof onChecklistToggle === 'function') {
              onChecklistToggle(block.id, itemIndex, nextStatus);
            }
          });
          const checkDetail = nonEmptyText(item.detail);
          const content = createEl(doc, 'div', { className: 'egd-vbrief-check-content' }, [
            createEl(doc, 'div', { className: 'egd-vbrief-check-label', attrs: { title: item.label }, text: item.label }),
            checkDetail ? createEl(doc, 'div', { className: 'egd-vbrief-check-detail', attrs: { title: checkDetail }, text: checkDetail }) : null,
          ]);
          li.appendChild(icon);
          li.appendChild(content);
          const checkOwner = nonEmptyText(item.owner);
          if (checkOwner) {
            li.appendChild(createEl(doc, 'span', { className: 'egd-vbrief-check-owner', text: checkOwner }));
          }
          if (item.spotlightCardId && typeof onSpotlight === 'function') {
            const btn = createEl(doc, 'button', {
              className: 'egd-vbrief-btn',
              attrs: { type: 'button' },
              text: '카드 보기',
            });
            btn.addEventListener('click', () => onSpotlight({ label: item.label, cardId: item.spotlightCardId, emphasis: 'spotlight' }));
            li.appendChild(btn);
          }
          ul.appendChild(li);
        }
        updateProgress();
        contentHost.appendChild(progressEl);
        contentHost.appendChild(ul);
        contentHost.appendChild(feedbackFooterEl);
      }
      break;
    }

    case 'callout': {
      const tone = block.tone || 'info';
      const box = createEl(doc, 'div', {
        className: 'egd-vbrief-callout',
        attrs: { role: tone === 'danger' || tone === 'warning' ? 'alert' : 'note' },
        data: { tone },
      });
      const calloutTitle = nonEmptyText(block.title);
      const head = createEl(doc, 'div', { className: 'egd-vbrief-callout-head' }, [
        createEl(doc, 'span', { className: 'egd-vbrief-callout-icon', attrs: { 'aria-hidden': 'true' }, text: ownLookup(CALLOUT_ICONS, tone, 'i') }),
        calloutTitle ? createEl(doc, 'strong', { className: 'egd-vbrief-callout-title', text: calloutTitle }) : null,
      ]);
      box.appendChild(head);
      const rawCalloutBody = nonEmptyText(block.body);
      const calloutBody = (
        isUserNoteCalloutBlock(block)
        && rawCalloutBody === '새 메모'
        && Array.isArray(userNotes)
        && userNotes.length > 0
        && nonEmptyText(userNotes[0]?.text)
      )
        ? nonEmptyText(userNotes[0].text)
        : rawCalloutBody;
      if (calloutBody) {
        const bodyEl = createEl(doc, 'p', { className: 'egd-vbrief-callout-body' });
        if (isUserNoteCalloutBlock(block)) bodyEl.textContent = calloutBody;
        else setInlineMarkdown(bodyEl, calloutBody);
        box.appendChild(bodyEl);
      }
      const calloutBullets = Array.isArray(block.bullets) ? block.bullets.map(nonEmptyText).filter(Boolean) : [];
      if (calloutBullets.length) {
        const ul = createEl(doc, 'ul', { className: 'egd-vbrief-callout-list' });
        for (const b of calloutBullets) {
          ul.appendChild(createEl(doc, 'li', { text: b }));
        }
        box.appendChild(ul);
      }
      section.appendChild(box);
      break;
    }

    case 'spotlight': {
      const spotCaption = nonEmptyText(block.caption);
      if (spotCaption) {
        contentHost.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-spotlight-caption', text: spotCaption }));
      }
      const list = createEl(doc, 'div', { className: 'egd-vbrief-spotlight-list' });
      for (const target of block.targets || []) {
        const kindLabel = target.cardType
          ? ownLookup(CARD_TYPE_LABELS, target.cardType, target.cardType)
          : target.level
            ? ownLookup(VISUAL_BRIEF_PREZI_LEVEL_LABELS, target.level, target.level)
            : target.canvasRect
              ? '캔버스 영역'
              : target.annotationSetId
                ? '주석'
                : '책상 카드';
        const targetNote = nonEmptyText(target.note);
        const preziCrumb = target.level ? formatBriefPreziBreadcrumb(target) : '';
        const btn = createEl(doc, 'button', {
          className: 'egd-vbrief-spotlight-item',
          attrs: { type: 'button' },
          data: {
            testid: 'vbrief-spotlight-btn',
            emphasis: target.emphasis || 'spotlight',
            ...(target.level ? { preziLevel: target.level } : {}),
          },
        }, [
          createEl(doc, 'span', { className: 'egd-vbrief-spotlight-kind', text: kindLabel }),
          createEl(doc, 'span', { className: 'egd-vbrief-spotlight-target', attrs: { title: target.label }, text: target.label }),
          preziCrumb ? createEl(doc, 'span', {
            className: 'egd-vbrief-badge egd-vbrief-prezi-crumb',
            attrs: { title: preziCrumb },
            data: { testid: 'vbrief-spotlight-level', preziLevel: target.level },
            text: preziCrumb,
          }) : null,
          targetNote ? createEl(doc, 'span', { className: 'egd-vbrief-spotlight-note', attrs: { title: targetNote }, text: targetNote }) : null,
          createEl(doc, 'span', { className: 'egd-vbrief-spotlight-go', text: '이동 →' }),
        ]);
        btn.addEventListener('click', () => {
          if (typeof onSpotlight === 'function') onSpotlight(target);
        });
        list.appendChild(btn);
      }
      contentHost.appendChild(list);
      break;
    }

    case 'bar-chart': {
      const barSub = nonEmptyText(block.subtitle);
      if (barSub) {
        contentHost.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-barchart-sub', text: barSub }));
      }
      const items = (Array.isArray(block.items) ? block.items : []).filter(i => i && typeof i === 'object');
      let computedMax = Math.max(typeof block.max === 'number' && Number.isFinite(block.max) ? block.max : 0, 1);
      for (const it of items) {
        if (typeof it.value === 'number' && Number.isFinite(it.value) && it.value > computedMax) computedMax = it.value;
      }
      const list = createEl(doc, 'div', { className: 'egd-vbrief-barchart-list', attrs: { role: 'list' } });
      for (const item of items) {
        const numericVal = typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : 0;
        const pct = Math.max(0, Math.min(100, Math.round((numericVal / computedMax) * 1000) / 10));
        const displayVal = item.valueText || `${numericVal}${block.unit ? ` ${block.unit}` : ''}`;
        const barTip = `${item.label}: ${displayVal}${item.caption ? ` - ${item.caption}` : ''}`;
        const refAttr = item.cardRef ? (item.cardRef.cardId || item.cardRef.titleMatch || item.cardRef.cardType || item.label) : '';
        const clickable = Boolean(item.cardRef && typeof onSpotlight === 'function');
        const row = createEl(doc, 'div', {
          className: 'egd-vbrief-barchart-row',
          attrs: clickable
            ? { role: 'button', tabindex: '0', 'aria-label': `${barTip} - 카드로 이동`, title: barTip }
            : { role: 'listitem' },
          data: {
            tone: item.tone || 'primary',
            ...(item.cardRef ? { hasCardRef: 'true', cardRef: refAttr } : {}),
            ...(clickable ? { clickable: 'true' } : {}),
          },
        });
        row.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-barchart-row-head' }, [
          createEl(doc, 'span', { className: 'egd-vbrief-barchart-label', attrs: { title: item.label }, text: item.label }),
          createEl(doc, 'span', { className: 'egd-vbrief-barchart-value', text: displayVal }),
        ]));
        const barSvg = createSvgEl(doc, 'svg', {
          class: 'egd-vbrief-barchart-svg',
          viewBox: '0 0 100 10',
          preserveAspectRatio: 'none',
          role: 'progressbar',
          'aria-label': barTip,
          'aria-valuenow': String(numericVal),
          'aria-valuemin': '0',
          'aria-valuemax': String(computedMax),
        });
        barSvg.appendChild(createSvgEl(doc, 'title', {}, barTip));
        barSvg.appendChild(createSvgEl(doc, 'rect', {
          x: 0,
          y: 0,
          width: 100,
          height: 10,
          rx: 5,
          ry: 5,
          class: 'egd-vbrief-barchart-track',
        }));
        barSvg.appendChild(createSvgEl(doc, 'rect', {
          x: 0,
          y: 0,
          width: pct,
          height: 10,
          rx: 5,
          ry: 5,
          class: 'egd-vbrief-barchart-fill',
          'data-tone': item.tone || 'primary',
        }));
        row.appendChild(barSvg);
        const barCap = nonEmptyText(item.caption);
        if (barCap) {
          row.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-barchart-caption', attrs: { title: barCap }, text: barCap }));
        }
        if (clickable) {
          const trigger = () => onSpotlight(item.cardRef);
          row.addEventListener('click', trigger);
          row.addEventListener('keydown', ev => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault?.(); trigger(); }
          });
        }
        list.appendChild(row);
      }
      contentHost.appendChild(list);
      break;
    }

    case 'timeline': {
      const ol = createEl(doc, 'ol', { className: 'egd-vbrief-timeline' });
      for (const item of block.items || []) {
        const status = item.status || 'done';
        const li = createEl(doc, 'li', {
          className: 'egd-vbrief-timeline-item',
          data: { status, timelineId: item.id },
        });
        const statusLabel = ownLookup(TIMELINE_STATUS_LABELS, status, status);
        li.appendChild(createEl(doc, 'span', {
          className: 'egd-vbrief-timeline-dot',
          attrs: { 'aria-label': statusLabel, title: statusLabel },
        }));
        const body = createEl(doc, 'div', { className: 'egd-vbrief-timeline-body' });
        const tlTime = nonEmptyText(item.time);
        const tlBadge = nonEmptyText(item.badge);
        if (tlTime || tlBadge) {
          body.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-timeline-meta' }, [
            tlTime ? createEl(doc, 'span', { className: 'egd-vbrief-timeline-time', text: tlTime }) : null,
            tlBadge ? createEl(doc, 'span', { className: 'egd-vbrief-badge', text: tlBadge }) : null,
          ]));
        }
        body.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-timeline-title', attrs: { title: item.title }, text: item.title }));
        const tlDetail = nonEmptyText(item.detail);
        if (tlDetail) {
          body.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-timeline-detail', text: tlDetail }));
        }
        if (item.cardRef && typeof onSpotlight === 'function') {
          const jump = createEl(doc, 'button', {
            className: 'egd-vbrief-btn',
            attrs: { type: 'button' },
            data: { testid: 'vbrief-timeline-spotlight' },
            text: '카드 보기',
          });
          jump.addEventListener('click', () => onSpotlight(item.cardRef));
          body.appendChild(jump);
        }
        li.appendChild(body);
        ol.appendChild(li);
      }
      contentHost.appendChild(ol);
      break;
    }

    case 'tabs': {
      const tabs = Array.isArray(block.tabs) ? block.tabs : [];
      const container = createEl(doc, 'div', { className: 'egd-vbrief-tabs' });
      const tabList = createEl(doc, 'div', {
        className: 'egd-vbrief-tabs-list',
        attrs: { role: 'tablist', 'aria-label': block.title || '멀티 뷰 탭' },
      });
      const tabBtns = [];
      const tabPanels = [];
      let activeIdx = Math.max(0, tabs.findIndex(t => t.id === block.defaultTabId));

      const selectTab = (nextIdx, { moveFocus = false } = {}) => {
        if (!tabs.length) return;
        activeIdx = ((nextIdx % tabs.length) + tabs.length) % tabs.length;
        for (let k = 0; k < tabs.length; k++) {
          const selected = k === activeIdx;
          tabBtns[k].setAttribute('aria-selected', selected ? 'true' : 'false');
          tabBtns[k].setAttribute('tabindex', selected ? '0' : '-1');
          tabPanels[k].hidden = !selected;
        }
        if (moveFocus) tabBtns[activeIdx]?.focus?.();
      };

      for (let tIdx = 0; tIdx < tabs.length; tIdx++) {
        const tab = tabs[tIdx];
        const btnId = `${svgMarkerPrefix}-tab-${block.id}-${tab.id}`;
        const panelId = `${svgMarkerPrefix}-panel-${block.id}-${tab.id}`;
        const selected = tIdx === activeIdx;

        const tabBadge = nonEmptyText(tab.badge);
        const btn = createEl(doc, 'button', {
          className: 'egd-vbrief-tab-btn',
          attrs: {
            type: 'button',
            role: 'tab',
            id: btnId,
            'aria-selected': selected ? 'true' : 'false',
            'aria-controls': panelId,
            tabindex: selected ? '0' : '-1',
          },
          data: { testid: 'vbrief-tab-btn', tabId: tab.id },
        }, [
          createEl(doc, 'span', { attrs: { title: tab.label }, text: tab.label }),
          tabBadge ? createEl(doc, 'span', { className: 'egd-vbrief-badge', text: tabBadge }) : null,
        ]);
        btn.addEventListener('click', () => selectTab(tIdx));
        tabBtns.push(btn);
        tabList.appendChild(btn);

        const panel = createEl(doc, 'div', {
          className: 'egd-vbrief-tab-panel',
          attrs: { role: 'tabpanel', id: panelId, 'aria-labelledby': btnId },
          data: { testid: 'vbrief-tab-panel', tabId: tab.id },
        });
        panel.hidden = !selected;
        const tabSummary = nonEmptyText(tab.summary);
        if (tabSummary) {
          panel.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-tab-summary', text: tabSummary }));
        }
        const tabItemsList = Array.isArray(tab.items) ? tab.items.map(nonEmptyText).filter(Boolean) : [];
        if (tabItemsList.length) {
          const ul = createEl(doc, 'ul', { className: 'egd-vbrief-tab-items' });
          for (const pt of tabItemsList) ul.appendChild(createEl(doc, 'li', { text: pt }));
          panel.appendChild(ul);
        }
        if (tab.code?.content) {
          panel.appendChild(renderBriefCodeCard(doc, tab.code, { onCopyCode }));
        }
        if (tab.cardRef && typeof onSpotlight === 'function') {
          const jump = createEl(doc, 'button', {
            className: 'egd-vbrief-btn',
            attrs: { type: 'button' },
            data: { testid: 'vbrief-tab-spotlight' },
            text: '카드 보기',
          });
          jump.addEventListener('click', () => onSpotlight(tab.cardRef));
          panel.appendChild(jump);
        }
        tabPanels.push(panel);
      }

      // Keyboard navigation isolated inside tablist (never triggers root presenter ArrowLeft/ArrowRight!)
      tabList.addEventListener('keydown', ev => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'ArrowRight') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          selectTab(activeIdx + 1, { moveFocus: true });
        } else if (ev.key === 'ArrowLeft') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          selectTab(activeIdx - 1, { moveFocus: true });
        } else if (ev.key === 'Home') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          selectTab(0, { moveFocus: true });
        } else if (ev.key === 'End') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          selectTab(tabs.length - 1, { moveFocus: true });
        }
      });

      container.appendChild(tabList);
      for (const panel of tabPanels) container.appendChild(panel);
      contentHost.appendChild(container);
      break;
    }

    case 'layers': {
      const layerSub = nonEmptyText(block.subtitle);
      if (layerSub) {
        contentHost.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-layers-sub', text: layerSub }));
      }
      const stack = createEl(doc, 'div', { className: 'egd-vbrief-layers', attrs: { role: 'list' } });
      for (const layer of block.layers || []) {
        const band = createEl(doc, 'div', {
          className: 'egd-vbrief-layer',
          attrs: { role: 'listitem' },
          data: { tone: layer.tone || 'neutral', layerId: layer.id },
        });
        const layerBadge = nonEmptyText(layer.badge);
        const layerCaption = nonEmptyText(layer.caption);
        const head = createEl(doc, 'div', { className: 'egd-vbrief-layer-head' }, [
          createEl(doc, 'span', { className: 'egd-vbrief-layer-name', attrs: { title: layer.name }, text: layer.name }),
          layerBadge ? createEl(doc, 'span', { className: 'egd-vbrief-badge', text: layerBadge }) : null,
          layerCaption ? createEl(doc, 'span', { className: 'egd-vbrief-layer-caption', attrs: { title: layerCaption }, text: layerCaption }) : null,
        ]);
        band.appendChild(head);

        const itemsRow = createEl(doc, 'div', { className: 'egd-vbrief-layer-items' });
        for (const item of layer.items || []) {
          const clickable = Boolean(item.cardRef && typeof onSpotlight === 'function');
          const itemDetail = nonEmptyText(item.detail);
          const pill = createEl(doc, clickable ? 'button' : 'div', {
            className: 'egd-vbrief-layer-pill',
            attrs: clickable ? { type: 'button', 'aria-label': `${item.label} 카드로 이동` } : null,
            data: {
              tone: item.tone || 'neutral',
              ...(item.cardRef ? { hasCardRef: 'true' } : {}),
              ...(clickable ? { clickable: 'true', testid: 'vbrief-layer-pill-btn' } : {}),
            },
          }, [
            createEl(doc, 'span', { className: 'egd-vbrief-layer-pill-label', attrs: { title: item.label }, text: item.label }),
            itemDetail ? createEl(doc, 'span', { className: 'egd-vbrief-layer-pill-detail', attrs: { title: itemDetail }, text: itemDetail }) : null,
            item.cardRef ? createEl(doc, 'span', { className: 'egd-vbrief-layer-pill-link', attrs: { 'aria-hidden': 'true' }, text: '↗' }) : null,
          ]);
          if (clickable) {
            pill.addEventListener('click', () => onSpotlight(item.cardRef));
          }
          itemsRow.appendChild(pill);
        }
        band.appendChild(itemsRow);
        stack.appendChild(band);
      }
      contentHost.appendChild(stack);
      break;
    }

    case 'sequence': {
      const seqSub = nonEmptyText(block.subtitle);
      if (seqSub) {
        contentHost.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-seq-sub', text: seqSub }));
      }
      const layout = computeSequenceLayout(block);
      const wrap = createEl(doc, 'div', { className: 'egd-vbrief-seq-wrap' });
      const markerId = `${svgMarkerPrefix}-seq-arrow-${block.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
      const svg = createSvgEl(doc, 'svg', {
        class: 'egd-vbrief-seq-svg',
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        width: layout.width,
        height: layout.height,
        preserveAspectRatio: 'xMidYMid meet',
        role: 'img',
        'aria-label': block.title || 'Visual sequence diagram',
      });
      const defs = createSvgEl(doc, 'defs');
      const marker = createSvgEl(doc, 'marker', {
        id: markerId,
        viewBox: '0 0 10 10',
        refX: 8.5,
        refY: 5,
        markerWidth: 6,
        markerHeight: 6,
        orient: 'auto-start-reverse',
      });
      marker.appendChild(createSvgEl(doc, 'path', {
        d: 'M 0 1.5 L 8.5 5 L 0 8.5 z',
        class: 'egd-vbrief-seq-arrow',
      }));
      defs.appendChild(marker);
      svg.appendChild(defs);

      const linesG = createSvgEl(doc, 'g', { class: 'egd-vbrief-seq-lifelines' });
      for (const actor of layout.actors) {
        linesG.appendChild(createSvgEl(doc, 'line', {
          x1: actor.cx,
          y1: layout.lifelineY1,
          x2: actor.cx,
          y2: layout.lifelineY2,
          class: 'egd-vbrief-seq-lifeline',
        }));
      }
      svg.appendChild(linesG);

      const msgsG = createSvgEl(doc, 'g', { class: 'egd-vbrief-seq-messages' });
      for (const msg of layout.messages) {
        const msgTip = msg.note ? `${msg.label} (${msg.note})` : msg.label;
        const refAttr = msg.cardRef ? (msg.cardRef.cardId || msg.cardRef.titleMatch || msg.cardRef.cardType || msg.label) : '';
        const clickable = Boolean(msg.cardRef && typeof onSpotlight === 'function');
        const msgG = createSvgEl(doc, 'g', {
          class: 'egd-vbrief-seq-msg',
          'data-style': msg.style || 'solid',
          'data-tone': msg.tone || 'neutral',
          'aria-label': clickable ? `${msgTip} - 카드로 이동` : msgTip,
          ...(msg.cardRef ? { 'data-has-card-ref': 'true', 'data-card-ref': refAttr } : {}),
          ...(clickable ? { 'data-clickable': 'true', tabindex: '0', role: 'button' } : {}),
        });
        msgG.appendChild(createSvgEl(doc, 'title', {}, msgTip));
        msgG.appendChild(createSvgEl(doc, 'path', {
          d: msg.pathD,
          class: 'egd-vbrief-seq-msg-path',
          'marker-end': `url(#${markerId})`,
        }));
        const fitted = fitSvgText(msg.label, 20);
        const pillW = Math.max(36, Math.round(measureSvgUnits(fitted) * 6.0 + 12));
        const pillH = 16;
        const pillX = Math.max(6, Math.min(layout.width - pillW - 6, Math.round(msg.labelX - pillW / 2)));
        msgG.appendChild(createSvgEl(doc, 'rect', {
          x: pillX,
          y: Math.round(msg.labelY - pillH / 2),
          width: pillW,
          height: pillH,
          rx: 8,
          ry: 8,
          class: 'egd-vbrief-seq-msg-bg',
        }));
        msgG.appendChild(createSvgEl(doc, 'text', {
          x: Math.round(pillX + pillW / 2),
          y: msg.labelY + 3.5,
          'text-anchor': 'middle',
          class: 'egd-vbrief-seq-msg-label',
        }, fitted));
        if (clickable) {
          const trigger = () => onSpotlight(msg.cardRef);
          msgG.addEventListener('click', trigger);
          msgG.addEventListener('keydown', ev => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault?.(); trigger(); }
          });
        }
        msgsG.appendChild(msgG);
      }
      svg.appendChild(msgsG);

      const actorsG = createSvgEl(doc, 'g', { class: 'egd-vbrief-seq-actors' });
      for (const actor of layout.actors) {
        const refAttr = actor.cardRef ? (actor.cardRef.cardId || actor.cardRef.titleMatch || actor.cardRef.cardType || actor.label) : '';
        const clickable = Boolean(actor.cardRef && typeof onSpotlight === 'function');
        const g = createSvgEl(doc, 'g', {
          class: 'egd-vbrief-seq-actor',
          'data-actor-id': actor.id,
          'data-kind': actor.kind || 'service',
          'data-tone': actor.tone || 'neutral',
          ...(actor.cardRef ? { 'data-has-card-ref': 'true', 'data-card-ref': refAttr } : {}),
          ...(clickable ? { 'data-clickable': 'true', tabindex: '0', role: 'button', 'aria-label': `${actor.label} 카드로 이동` } : {}),
        });
        g.appendChild(createSvgEl(doc, 'title', {}, actor.sublabel ? `${actor.label} - ${actor.sublabel}` : actor.label));
        g.appendChild(createSvgEl(doc, 'rect', {
          x: actor.x,
          y: actor.y,
          width: actor.width,
          height: actor.height,
          rx: 12,
          ry: 12,
          class: 'egd-vbrief-seq-actor-rect',
        }));
        const actorLabelUnits = layout.actorW <= 112 ? 11 : 14;
        const actorSubUnits = layout.actorW <= 112 ? 13 : 16;
        g.appendChild(createSvgEl(doc, 'text', {
          x: actor.cx,
          y: actor.sublabel ? actor.y + 20 : actor.y + 28,
          'text-anchor': 'middle',
          class: 'egd-vbrief-seq-actor-label',
        }, fitSvgText(actor.label, actorLabelUnits)));
        if (actor.sublabel) {
          g.appendChild(createSvgEl(doc, 'text', {
            x: actor.cx,
            y: actor.y + 36,
            'text-anchor': 'middle',
            class: 'egd-vbrief-seq-actor-sub',
          }, fitSvgText(actor.sublabel, actorSubUnits)));
        }
        if (clickable) {
          const trigger = () => onSpotlight(actor.cardRef);
          g.addEventListener('click', trigger);
          g.addEventListener('keydown', ev => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault?.(); trigger(); }
          });
        }
        actorsG.appendChild(g);
      }
      svg.appendChild(actorsG);
      wrap.appendChild(svg);
      contentHost.appendChild(wrap);
      break;
    }

    case 'actions': {
      const actCaption = nonEmptyText(block.caption);
      if (actCaption) {
        contentHost.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-actions-caption', text: actCaption }));
      }
      const grid = createEl(doc, 'div', { className: 'egd-vbrief-actions-grid' });
      for (const act of block.items || []) {
        const actDetail = nonEmptyText(act.detail);
        const btn = createEl(doc, 'button', {
          className: 'egd-vbrief-action-btn',
          attrs: { type: 'button' },
          data: {
            testid: 'vbrief-action-btn',
            actionId: act.id,
            actionType: act.type,
            tone: act.tone || 'primary',
          },
        }, [
          createEl(doc, 'span', { className: 'egd-vbrief-action-kind', text: ownLookup(ACTION_KIND_LABELS, act.type, act.type) }),
          createEl(doc, 'span', { className: 'egd-vbrief-action-body' }, [
            createEl(doc, 'span', { className: 'egd-vbrief-action-label', attrs: { title: act.label }, text: act.label }),
            actDetail ? createEl(doc, 'span', { className: 'egd-vbrief-action-detail', attrs: { title: actDetail }, text: actDetail }) : null,
          ]),
          createEl(doc, 'span', { className: 'egd-vbrief-action-arrow', attrs: { 'aria-hidden': 'true' }, text: '→' }),
        ]);
        btn.addEventListener('click', () => {
          if (typeof onAction === 'function') onAction(act, block);
        });
        grid.appendChild(btn);
      }
      contentHost.appendChild(grid);
      break;
    }

    case 'quadrant': {
      const quadSub = nonEmptyText(block.subtitle);
      if (quadSub) {
        contentHost.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-quad-sub', text: quadSub }));
      }
      const layout = computeQuadrantLayout(block);
      const wrap = createEl(doc, 'div', { className: 'egd-vbrief-quad-wrap' });
      const svg = createSvgEl(doc, 'svg', {
        class: 'egd-vbrief-quad-svg',
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        width: layout.width,
        height: layout.height,
        preserveAspectRatio: 'xMidYMid meet',
        role: 'img',
        'aria-label': block.title || '2x2 quadrant matrix plot',
      });

      svg.appendChild(createSvgEl(doc, 'rect', {
        x: layout.plotX,
        y: layout.plotY,
        width: layout.plotW,
        height: layout.plotH,
        rx: 14,
        ry: 14,
        class: 'egd-vbrief-quad-bg',
      }));
      svg.appendChild(createSvgEl(doc, 'line', {
        x1: layout.midX,
        y1: layout.plotY,
        x2: layout.midX,
        y2: layout.plotY + layout.plotH,
        class: 'egd-vbrief-quad-axis',
      }));
      svg.appendChild(createSvgEl(doc, 'line', {
        x1: layout.plotX,
        y1: layout.midY,
        x2: layout.plotX + layout.plotW,
        y2: layout.midY,
        class: 'egd-vbrief-quad-axis',
      }));

      // Optional 4 quadrant corner labels [topLeft, topRight, bottomLeft, bottomRight]
      const qPositions = [
        { x: layout.plotX + 8, y: layout.plotY + 15, anchor: 'start' },
        { x: layout.plotX + layout.plotW - 8, y: layout.plotY + 15, anchor: 'end' },
        { x: layout.plotX + 8, y: layout.plotY + layout.plotH - 7, anchor: 'start' },
        { x: layout.plotX + layout.plotW - 8, y: layout.plotY + layout.plotH - 7, anchor: 'end' },
      ];
      for (let qIdx = 0; qIdx < 4; qIdx++) {
        const qText = layout.quadrants[qIdx];
        if (!qText) continue;
        svg.appendChild(createSvgEl(doc, 'text', {
          x: qPositions[qIdx].x,
          y: qPositions[qIdx].y,
          'text-anchor': qPositions[qIdx].anchor,
          class: 'egd-vbrief-quad-label',
        }, fitSvgText(qText, 16)));
      }

      // Axis labels
      svg.appendChild(createSvgEl(doc, 'text', {
        x: layout.plotX,
        y: layout.plotY + layout.plotH + 18,
        'text-anchor': 'start',
        class: 'egd-vbrief-quad-axis-label',
      }, fitSvgText(layout.xAxis.low, 14)));
      svg.appendChild(createSvgEl(doc, 'text', {
        x: layout.plotX + layout.plotW,
        y: layout.plotY + layout.plotH + 18,
        'text-anchor': 'end',
        class: 'egd-vbrief-quad-axis-label',
      }, fitSvgText(layout.xAxis.high, 14)));
      svg.appendChild(createSvgEl(doc, 'text', {
        x: layout.plotX + layout.plotW / 2,
        y: layout.plotY - 8,
        'text-anchor': 'middle',
        class: 'egd-vbrief-quad-axis-label',
      }, fitSvgText(layout.yAxis.high, 16)));
      svg.appendChild(createSvgEl(doc, 'text', {
        x: layout.plotX - 6,
        y: layout.plotY + layout.plotH - 4,
        'text-anchor': 'end',
        class: 'egd-vbrief-quad-axis-label',
      }, fitSvgText(layout.yAxis.low, 8)));

      // Plotted points
      const ptsG = createSvgEl(doc, 'g', { class: 'egd-vbrief-quad-points' });
      for (const pt of layout.points) {
        const tip = `${pt.label} (${pt.x}, ${pt.y})${pt.detail ? ` - ${pt.detail}` : ''}`;
        const refAttr = pt.cardRef ? (pt.cardRef.cardId || pt.cardRef.titleMatch || pt.cardRef.cardType || pt.label) : '';
        const clickable = Boolean(pt.cardRef && typeof onSpotlight === 'function');
        const g = createSvgEl(doc, 'g', {
          class: 'egd-vbrief-quad-point',
          'data-point-id': pt.id,
          'data-tone': pt.tone || 'primary',
          'aria-label': clickable ? `${tip} - 카드로 이동` : tip,
          ...(pt.cardRef ? { 'data-has-card-ref': 'true', 'data-card-ref': refAttr } : {}),
          ...(clickable ? { 'data-clickable': 'true', tabindex: '0', role: 'button' } : {}),
        });
        g.appendChild(createSvgEl(doc, 'title', {}, tip));
        g.appendChild(createSvgEl(doc, 'circle', {
          cx: pt.cx,
          cy: pt.cy,
          r: clickable ? 7.5 : 6.5,
          class: 'egd-vbrief-quad-dot',
        }));
        g.appendChild(createSvgEl(doc, 'text', {
          x: pt.labelX,
          y: pt.labelY,
          'text-anchor': pt.textAnchor,
          class: 'egd-vbrief-quad-point-label',
        }, fitSvgText(pt.label, 14)));
        if (clickable) {
          const trigger = () => onSpotlight(pt.cardRef);
          g.addEventListener('click', trigger);
          g.addEventListener('keydown', ev => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault?.(); trigger(); }
          });
        }
        ptsG.appendChild(g);
      }
      svg.appendChild(ptsG);
      wrap.appendChild(svg);
      contentHost.appendChild(wrap);
      break;
    }

    case 'approval-receipt': {
      const actionBadges = {
        'send-email': '외부 메일 발송',
        'shared-write': '공유 문서 저장',
        delete: '영구 삭제',
        'erp-save': 'ERP 전표 반영',
        'external-post': '외부 실행 확인',
      };
      const statusLabels = {
        pending: '승인 대기',
        approved: '승인됨',
        cancelled: '취소됨',
      };
      let currentStatus = block.status || 'pending';
      const receipt = createEl(doc, 'div', {
        className: 'egd-vbrief-approval-receipt',
        data: {
          testid: 'vbrief-approval-receipt',
          actionType: block.actionType || 'external-post',
          status: currentStatus,
          requestId: block.requestId || block.id,
        },
      });
      const head = createEl(doc, 'div', { className: 'egd-vbrief-approval-head' }, [
        createEl(doc, 'span', { className: 'egd-vbrief-approval-kind', text: ownLookup(actionBadges, block.actionType, '실행 확인') }),
        createEl(doc, 'span', {
          className: 'egd-vbrief-approval-status',
          data: { testid: 'vbrief-approval-status' },
          text: ownLookup(statusLabels, currentStatus, '승인 대기'),
        }),
      ]);
      const statusBadge = head.children[1];
      receipt.appendChild(head);
      receipt.appendChild(createEl(doc, 'h4', { className: 'egd-vbrief-approval-headline', text: block.headline || block.title || '' }));
      receipt.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-approval-target', text: `대상: ${block.targetLabel || ''}` }));
      const previewBox = createEl(doc, 'div', {
        className: 'egd-vbrief-approval-preview',
        data: { testid: 'vbrief-approval-preview' },
      });
      for (const line of block.previewLines || []) {
        previewBox.appendChild(createEl(doc, 'div', { className: 'egd-vbrief-approval-line', text: line }));
      }
      receipt.appendChild(previewBox);
      const cancelledCopyForAction = (actionType) => {
        const key = String(actionType || '').trim().toLowerCase();
        if (key === 'send-email' || key === 'email' || key === 'mail') {
          return '발송을 취소했습니다. 메일은 전송되지 않았습니다.';
        }
        if (key === 'send-message' || key === 'dm' || key === 'chat') {
          return '전송을 취소했습니다. 메시지는 보내지 않았습니다.';
        }
        if (key === 'delete' || key === 'remove' || key === 'purge') {
          return '삭제를 취소했습니다. 기존 내용은 그대로 유지됩니다.';
        }
        if (key === 'external-post' || key === 'publish' || key === 'post') {
          return '게시를 취소했습니다. 외부로 전송되지 않았습니다.';
        }
        return '취소되었습니다. 요청한 작업은 실행되지 않았습니다.';
      };
      const consequenceTextFor = (s) => (
        s === 'approved'
          ? '승인되었습니다.'
          : s === 'cancelled'
            ? cancelledCopyForAction(block.actionType)
            : (block.consequence || '')
      );
      const consequenceEl = createEl(doc, 'p', {
        className: 'egd-vbrief-approval-consequence',
        data: { testid: 'vbrief-approval-consequence' },
        text: consequenceTextFor(currentStatus),
      });
      if (!consequenceEl.textContent) consequenceEl.hidden = true;
      receipt.appendChild(consequenceEl);
      const approveBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-approval-approve-btn',
        attrs: { type: 'button', ...(currentStatus !== 'pending' ? { disabled: '' } : {}) },
        data: { testid: 'vbrief-approval-approve', requestId: block.requestId || block.id },
        text: block.approveLabel || '승인',
      });
      const cancelBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-approval-cancel-btn',
        attrs: { type: 'button', ...(currentStatus !== 'pending' ? { disabled: '' } : {}) },
        data: { testid: 'vbrief-approval-cancel', requestId: block.requestId || block.id },
        text: block.cancelLabel || '취소',
      });
      const actionsRow = createEl(doc, 'div', { className: 'egd-vbrief-approval-actions' }, [approveBtn, cancelBtn]);
      if (currentStatus !== 'pending') actionsRow.hidden = true;
      const settleDecision = (decision) => {
        if (currentStatus !== 'pending') return;
        currentStatus = decision === 'approve' ? 'approved' : 'cancelled';
        receipt.setAttribute('data-status', currentStatus);
        if (statusBadge) statusBadge.textContent = ownLookup(statusLabels, currentStatus, '승인 대기');
        consequenceEl.textContent = consequenceTextFor(currentStatus);
        consequenceEl.hidden = false;
        approveBtn.disabled = true;
        cancelBtn.disabled = true;
        approveBtn.setAttribute('disabled', '');
        cancelBtn.setAttribute('disabled', '');
        actionsRow.hidden = true;
        if (typeof onAction === 'function') {
          onAction({
            type: 'approval-decision',
            decision,
            requestId: block.requestId || block.id,
            blockId: block.id,
            actionType: block.actionType,
          }, block);
        }
      };
      approveBtn.addEventListener('click', (ev) => { ev?.stopPropagation?.(); settleDecision('approve'); });
      cancelBtn.addEventListener('click', (ev) => { ev?.stopPropagation?.(); settleDecision('cancel'); });
      receipt.appendChild(actionsRow);
      contentHost.appendChild(receipt);
      break;
    }
  }

  const effectiveBlockForNotes = isUserNoteCalloutBlock(block) && nonEmptyText(block.body) === '새 메모' && Array.isArray(userNotes) && userNotes.length > 0 && nonEmptyText(userNotes[0]?.text)
    ? { ...block, body: nonEmptyText(userNotes[0].text) }
    : block;
  const visibleUserNotes = filterRedundantUserNotesForBlock(effectiveBlockForNotes, userNotes);
  if (visibleUserNotes.length > 0) {
    const notesWrap = createEl(doc, 'div', {
      className: 'egd-vbrief-user-notes',
      attrs: { role: 'region', 'aria-label': '사용자 메모' },
      data: { testid: 'vbrief-block-user-notes' },
    });
    for (const note of visibleUserNotes) {
      const noteText = nonEmptyText(note?.text);
      if (!noteText) continue;
      notesWrap.appendChild(
        createEl(doc, 'div', {
          className: 'egd-vbrief-user-note',
          attrs: { role: 'note' },
          data: {
            testid: 'vbrief-user-note',
            ...(note.nodeId ? { nodeId: note.nodeId } : {}),
            ...(Number.isInteger(note.blockIndex) ? { blockIndex: String(note.blockIndex) } : {}),
          },
        }, [
          createEl(doc, 'span', { className: 'egd-vbrief-user-note-label', text: '내 메모' }),
          createEl(doc, 'p', { className: 'egd-vbrief-user-note-text', text: noteText }),
        ])
      );
    }
    if (notesWrap.children.length > 0) {
      contentHost.appendChild(notesWrap);
    }
  }

  return section;
}

/**
 * Create a live, interactive, XSS-safe Visual Brief DOM view + controller.
 */
export function createVisualBriefView({
  document: doc,
  window: win = null,
  brief: rawBrief,
  hostMode = 'canvas',
  history = [],
  onSpotlight = null,
  onJumpBack = null,
  onPinToSideDock = null,
  onUnpinToCanvas = null,
  onDismiss = null,
  onSelectBrief = null,
  onPresentFocus = null,
  onSaveAsMemo = null,
  onAskAboutBrief = null,
  onChecklistChange = null,
  onAction = null,
  onExportHtml = null,
  spatialExpanded = false,
} = {}) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('createVisualBriefView requires a DOM document');
  }

  let currentHostMode = hostMode === 'side-dock' ? 'side-dock' : 'canvas';
  let currentBrief = null;
  let currentHistory = Array.isArray(history) ? history : [];
  let leadLine = ''; // what the host says ahead of the title while this view shows this brief
  let activeStepIndex = 0;
  let hasJumped = false;
  let renderSeq = 0;
  let destroyed = false;
  let statusSeq = 0;
  let copyFallbackSeq = 0;
  let moreMenuOpenSeq = 0;
  let cleanupMoreMenuListeners = null;
  let resizeObserver = null;
  const pendingTimers = new Set();
  const buttonResetTimers = new WeakMap();
  const cancelPendingTimer = (id) => {
    if (id === undefined) return;
    pendingTimers.delete(id);
    const clearT = win?.clearTimeout || clearTimeout;
    try { clearT(id); } catch {}
  };
  const scheduleTimer = (fn, ms) => {
    if (destroyed) return undefined;
    const setT = win?.setTimeout || setTimeout;
    let id;
    let fired = false;
    id = setT(() => {
      fired = true;
      if (id !== undefined) pendingTimers.delete(id);
      if (!destroyed) fn();
    }, ms);
    if (!fired && id !== undefined) pendingTimers.add(id);
    return id;
  };
  const scheduleButtonReset = (btn, ms, fn) => {
    if (!btn || destroyed) return undefined;
    const prev = buttonResetTimers.get(btn);
    if (prev && prev.id !== undefined) cancelPendingTimer(prev.id);
    const token = {};
    const id = scheduleTimer(() => {
      const cur = buttonResetTimers.get(btn);
      if (!cur || cur.token !== token) return;
      buttonResetTimers.delete(btn);
      fn();
    }, ms);
    if (id !== undefined) buttonResetTimers.set(btn, { id, token });
    return id;
  };
  const clearPendingTimers = () => {
    const clearT = win?.clearTimeout || clearTimeout;
    for (const id of pendingTimers) {
      try { clearT(id); } catch {}
    }
    pendingTimers.clear();
  };
  let canvasTourStops = [];
  let canvasTourActive = false;
  let canvasTourIndex = 0;
  let syncCanvasTourBar = null;
  let presenterActive = false;
  let presenterBlockIndex = 0;
  let isSpatialExpanded = Boolean(spatialExpanded);

  function syncSpatialToggleBtn() {
    root.dataset.spatialExpanded = isSpatialExpanded ? 'true' : 'false';
    const btn = root.querySelector?.('.egd-vbrief-spatial-toggle-btn');
    if (!btn) return;
    btn.textContent = isSpatialExpanded ? '카드로 접기' : '캔버스에 펼치기';
    btn.setAttribute('aria-pressed', isSpatialExpanded ? 'true' : 'false');
    btn.setAttribute('title', isSpatialExpanded ? '캔버스에서 카드로 접기' : '캔버스에 카드로 펼치기');
    if (btn.dataset) btn.dataset.spatialExpanded = isSpatialExpanded ? 'true' : 'false';
  }

  function setSpatialExpanded(nextExpanded) {
    isSpatialExpanded = Boolean(nextExpanded);
    syncSpatialToggleBtn();
  }

  function syncPresenterChrome() {
    root.dataset.presenter = presenterActive ? 'true' : 'false';
    const baseCls = 'egd-vbrief';
    root.className = presenterActive ? `${baseCls} egd-vbrief-presenter` : baseCls;
    const bar = root.querySelector?.('[data-testid="vbrief-presenter-bar"]');
    if (!bar) return;
    bar.hidden = !presenterActive;
    const steps = Array.isArray(currentBrief?.steps) ? currentBrief.steps : [];
    const blocks = Array.isArray(currentBrief?.blocks) ? currentBrief.blocks : [];
    const useSteps = steps.length > 0;
    const total = useSteps ? steps.length : blocks.length;
    const idx = useSteps ? activeStepIndex : presenterBlockIndex;
    const progressEl = bar.querySelector?.('[data-testid="vbrief-presenter-progress"]');
    const prevBtn = bar.querySelector?.('[data-testid="vbrief-presenter-prev"]');
    const nextBtn = bar.querySelector?.('[data-testid="vbrief-presenter-next"]');
    if (progressEl) {
      const label = useSteps
        ? (steps[idx]?.title || '')
        : (blocks[idx]?.title || blocks[idx]?.headline || ownLookup(TOC_BLOCK_LABELS, blocks[idx]?.type, ''));
      progressEl.textContent = total > 0 ? `${idx + 1} / ${total}${label ? ` · ${label}` : ''}` : '0 / 0';
    }
    const held = doc.activeElement;
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= Math.max(0, total - 1);
    // A step button that goes out at the first or last step would drop the keys; the arrows still work from the show itself.
    if (presenterActive && held?.disabled && (held === prevBtn || held === nextBtn)) root.focus?.({ preventScroll: true });
  }

  function stepPresenter(delta) {
    if (!currentBrief) return;
    const steps = Array.isArray(currentBrief.steps) ? currentBrief.steps : [];
    if (steps.length > 0) {
      applyActiveStep(activeStepIndex + delta);
      syncPresenterChrome();
      return;
    }
    const blocks = Array.isArray(currentBrief.blocks) ? currentBrief.blocks : [];
    if (blocks.length === 0) return;
    const bounded = Math.max(0, Math.min(presenterBlockIndex + delta, blocks.length - 1));
    presenterBlockIndex = bounded;
    const targetBlockId = blocks[bounded]?.id;
    const blockNodes = Array.from(root.querySelectorAll?.('.egd-vbrief-block') || []);
    for (const bNode of blockNodes) {
      const match = Boolean(targetBlockId && bNode.dataset?.briefBlockId === targetBlockId);
      if (match) {
        bNode._setBriefCollapsed?.(false);
        bNode.dataset.briefActive = 'true';
        try { bNode.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } catch {}
      } else if (bNode.dataset && Object.hasOwn(bNode.dataset, 'briefActive')) {
        delete bNode.dataset.briefActive;
      }
    }
    syncPresenterChrome();
  }

  function setPresenterMode(active, { silent = false } = {}) {
    const next = Boolean(active);
    const changed = presenterActive !== next;
    presenterActive = next;
    syncPresenterChrome();
    if (next && currentBrief) {
      if (Array.isArray(currentBrief.steps) && currentBrief.steps.length > 0) {
        applyActiveStep(activeStepIndex, { fireSpotlight: false });
      } else {
        stepPresenter(0);
      }
    }
    if (changed && !silent) {
      emitBriefCustomEvent(BRIEF_PRESENTER_CHANGE_EVENT, {
        active: presenterActive,
        briefId: currentBrief?.id || null,
      });
    }
  }

  function emitBriefCustomEvent(name, detail) {
    if (typeof root.dispatchEvent !== 'function') return;
    const CustomEvt = win?.CustomEvent || globalThis.CustomEvent;
    const ev = typeof CustomEvt === 'function'
      ? new CustomEvt(name, { bubbles: true, detail })
      : { type: name, bubbles: true, detail };
    try { root.dispatchEvent(ev); } catch {}
  }

  function endCanvasTour({ silent = false } = {}) {
    const wasActive = canvasTourActive;
    canvasTourActive = false;
    canvasTourIndex = 0;
    syncCanvasTourBar?.();
    if (wasActive && !silent) {
      emitBriefCustomEvent('egdesk-brief-tour-end', { briefId: currentBrief?.id || null });
    }
  }

  function applyCanvasTourStop(index) {
    if (canvasTourStops.length < 2) return;
    const bounded = Math.max(0, Math.min(index, canvasTourStops.length - 1));
    canvasTourActive = true;
    canvasTourIndex = bounded;
    hasJumped = true;
    updateJumpBackVisibility();
    const stop = canvasTourStops[bounded];

    // Sync Story Step counter first (without spotlight), then expand & highlight the active Canvas Tour stop's own block
    if (Array.isArray(currentBrief?.steps) && currentBrief.steps.length > 0) {
      const matchedStepIdx = stop.blockId
        ? currentBrief.steps.findIndex((s) => Array.isArray(s?.blockIds) && s.blockIds.includes(stop.blockId))
        : -1;
      const syncStepIdx = matchedStepIdx >= 0
        ? matchedStepIdx
        : Math.min(bounded, currentBrief.steps.length - 1);
      applyActiveStep(syncStepIdx, { fireSpotlight: false });
    }

    const blockNodes = Array.from(root.querySelectorAll?.('.egd-vbrief-block') || []);
    for (const bNode of blockNodes) {
      const match = Boolean(stop.blockId && bNode.dataset?.briefBlockId === stop.blockId);
      if (match) {
        bNode._setBriefCollapsed?.(false);
        bNode.dataset.briefActive = 'true';
        try { bNode.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } catch {}
      } else if (bNode.dataset && Object.hasOwn(bNode.dataset, 'briefActive')) {
        delete bNode.dataset.briefActive;
      }
    }

    syncCanvasTourBar?.();
    const stopBlockIndex = stop.blockId && Array.isArray(currentBrief?.blocks)
      ? currentBrief.blocks.findIndex(b => b?.id === stop.blockId)
      : -1;
    emitBriefCustomEvent('egdesk-brief-tour-step', {
      briefId: currentBrief?.id || null,
      cardRef: stop.cardRef,
      title: stop.title,
      note: stop.note,
      blockId: stop.blockId || '',
      blockIndex: stopBlockIndex >= 0 ? stopBlockIndex : bounded,
      level: stop.level || null,
      parentRef: stop.parentRef || null,
      zoomHint: typeof stop.zoomHint === 'number' ? stop.zoomHint : null,
      breadcrumb: stop.breadcrumb || '',
      stepIndex: bounded,
      totalSteps: canvasTourStops.length,
      nextStep: bounded < canvasTourStops.length - 1 ? () => applyCanvasTourStop(bounded + 1) : null,
      prevStep: bounded > 0 ? () => applyCanvasTourStop(bounded - 1) : null,
      endTour: () => endCanvasTour(),
    });
  }

  const root = createEl(doc, 'article', {
    className: 'egd-vbrief',
    attrs: { role: 'region', 'aria-label': 'EG-Desk Visual Brief', tabindex: '-1' },
    data: {
      testid: 'egd-visual-brief',
      egdBriefHost: currentHostMode,
      briefSurface: currentHostMode === 'side-dock' ? 'inspector' : 'deck',
      scrollable: 'false',
      scrollTop: 'false',
      scrollBottom: 'false',
    },
  });

  function syncScrollCues() {
    const cues = computeBriefScrollCues({
      scrollTop: typeof root.scrollTop === 'number' ? root.scrollTop : 0,
      clientHeight: typeof root.clientHeight === 'number' ? root.clientHeight : 0,
      scrollHeight: typeof root.scrollHeight === 'number' ? root.scrollHeight : 0,
    });
    const nextScrollable = cues.scrollable ? 'true' : 'false';
    const nextTop = cues.scrollTop ? 'true' : 'false';
    const nextBottom = cues.scrollBottom ? 'true' : 'false';
    if (root.dataset.scrollable !== nextScrollable) root.dataset.scrollable = nextScrollable;
    if (root.dataset.scrollTop !== nextTop) root.dataset.scrollTop = nextTop;
    if (root.dataset.scrollBottom !== nextBottom) root.dataset.scrollBottom = nextBottom;
    return cues;
  }

  function disconnectResizeObserver() {
    if (!resizeObserver) return;
    try { resizeObserver.disconnect?.(); } catch {}
    resizeObserver = null;
  }

  function observeScrollTargets(bodyEl = null) {
    disconnectResizeObserver();
    const ResizeObsCtor = win?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof ResizeObsCtor !== 'function') return;
    try {
      resizeObserver = new ResizeObsCtor(() => {
        syncScrollCues();
      });
      resizeObserver.observe?.(root);
      if (bodyEl) resizeObserver.observe?.(bodyEl);
    } catch {
      resizeObserver = null;
    }
  }

  const onRootScroll = () => {
    syncScrollCues();
  };
  root.addEventListener?.('scroll', onRootScroll, { passive: true });

  // Presenter keyboard tour navigation on root (IME-safe, never hijacks editable controls or tablist).
  const onRootKeyDown = ev => {
    if (!currentBrief) return;
    if (ev.isComposing === true || ev.keyCode === 229 || ev.which === 229 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = String(ev.target?.tagName || '').toUpperCase();
    const targetRole = typeof ev.target?.getAttribute === 'function' ? ev.target.getAttribute('role') : ev.target?.role;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ev.target?.isContentEditable || targetRole === 'tab') return;
    if (presenterActive && ev.key === 'Escape') {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setPresenterMode(false);
      return;
    }
    const hasSteps = Array.isArray(currentBrief.steps) && currentBrief.steps.length >= 2;
    const hasBlocks = presenterActive && Array.isArray(currentBrief.blocks) && currentBrief.blocks.length >= 2;
    if (!hasSteps && !hasBlocks) return;
    if (ev.key === 'ArrowLeft') {
      ev.preventDefault?.();
      stepPresenter(-1);
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault?.();
      stepPresenter(1);
    } else if (presenterActive && (ev.key === ' ' || ev.code === 'Space') && tag !== 'BUTTON' && tag !== 'A') {
      ev.preventDefault?.();
      stepPresenter(ev.shiftKey ? -1 : 1);
    }
  };
  root.addEventListener('keydown', onRootKeyDown);

  let srLiveEl = null;

  function announceStatus(message, seq = null) {
    if (destroyed || !srLiveEl) return;
    if (seq !== null && seq !== statusSeq) return;
    srLiveEl.textContent = String(message || '');
  }

  function writeClipboardWithFallback(text, onDone, opts = {}) {
    if (destroyed || typeof text !== 'string' || !text) return;
    const startRenderSeq = renderSeq;
    const myFallbackSeq = ++copyFallbackSeq;
    const myStatusSeq = ++statusSeq;
    const btn = opts.btn || null;
    const menuEl = opts.menuEl || null;
    const requireMenuOpen = Boolean(opts.requireMenuOpen && menuEl && !menuEl.hidden);
    const startMenuSeq = moreMenuOpenSeq;
    const startActiveEl = doc.activeElement || null;

    const canApply = ({ isFallback = false, isAsyncFallback = false } = {}) => {
      if (destroyed || renderSeq !== startRenderSeq) return false;
      if (btn && btn.isConnected === false) return false;
      if (requireMenuOpen && (menuEl.hidden === true || moreMenuOpenSeq !== startMenuSeq)) return false;
      if (isFallback) {
        if (myFallbackSeq !== copyFallbackSeq) return false;
        if (doc.visibilityState === 'hidden') return false;
        const curActive = doc.activeElement || null;
        const hasActiveElement = doc.activeElement !== undefined;
        const isEditable = Boolean(curActive && (['INPUT', 'TEXTAREA'].includes(String(curActive.localName || curActive.tagName).toUpperCase()) || curActive.isContentEditable));
        if (isAsyncFallback && curActive !== btn && (
          (hasActiveElement && curActive == null) || curActive === doc.body || curActive === doc.documentElement || isEditable
        )) return false;
        if (curActive !== startActiveEl && curActive !== btn) return false;
        if (curActive?._egdImeComposing === true) return false;
      }
      return true;
    };

    const tryExecFallback = (isAsyncFallback = false) => {
      if (!canApply({ isFallback: true, isAsyncFallback })) return;
      if (!doc.body || typeof doc.body.appendChild !== 'function' || typeof doc.execCommand !== 'function') return;
      const prevActive = doc.activeElement || null;
      let ok = false;
      let ta = null;
      try {
        ta = doc.createElement('textarea');
        ta.value = String(text);
        ta.setAttribute('readonly', 'true');
        doc.body.appendChild(ta);
        ta.select?.();
        ok = doc.execCommand('copy') === true;
      } catch {
        ok = false;
      } finally {
        const taStillOwned = Boolean(ta && doc.activeElement === ta);
        try { ta?.remove?.(); } catch {}
        if (taStillOwned && prevActive && prevActive !== ta && prevActive.isConnected !== false) {
          try { prevActive.focus?.({ preventScroll: true }); } catch {}
        }
      }
      if (ok === true && canApply({ isFallback: false })) {
        try { onDone(myStatusSeq); } catch {}
      }
    };

    let nav = null;
    let clip = null;
    let writeTextFn = null;
    try {
      nav = win?.navigator || (typeof navigator !== 'undefined' ? navigator : null);
      clip = nav?.clipboard || null;
      if (clip && typeof clip.writeText === 'function') {
        writeTextFn = clip.writeText.bind(clip);
      }
    } catch (err) {
      const errName = String(err?.name || '');
      if (errName === 'NotAllowedError' || errName === 'SecurityError') return;
      writeTextFn = null;
    }

    if (writeTextFn) {
      let result;
      let thenFn = null;
      try {
        result = writeTextFn(text);
        if (result != null && (typeof result === 'object' || typeof result === 'function')) {
          thenFn = result.then;
        }
      } catch (err) {
        const errName = String(err?.name || '');
        if (errName === 'NotAllowedError' || errName === 'SecurityError') return;
        tryExecFallback();
        return;
      }
      if (typeof thenFn === 'function') {
        try {
          Promise.resolve(result).then(
            (val) => {
              if (val === undefined && canApply({ isFallback: false })) {
                try { onDone(myStatusSeq); } catch {}
              }
            },
            (err) => {
              const errName = String(err?.name || '');
              if (errName === 'NotAllowedError' || errName === 'SecurityError') return;
              tryExecFallback(true);
            },
          );
          return;
        } catch {
          tryExecFallback();
          return;
        }
      }
    }
    tryExecFallback();
  }

  function copyCode(text, btn) {
    const done = (seq) => {
      announceStatus('코드를 복사했습니다.', seq);
      if (!btn) return;
      btn.textContent = '복사됨 ✓';
      btn.dataset.copied = 'true';
      scheduleButtonReset(btn, 1400, () => {
        btn.textContent = '복사';
        delete btn.dataset.copied;
      });
    };
    writeClipboardWithFallback(text, done, { btn });
  }

  function triggerSpotlight(target, step = null) {
    hasJumped = true;
    updateJumpBackVisibility();
    if (typeof onSpotlight === 'function') {
      const steps = Array.isArray(currentBrief?.steps) ? currentBrief.steps : [];
      const hasStep = Boolean(step && steps.length > 0);
      const callout = hasStep
        ? (step.callout || step.caption || step.title || '')
        : (target?.note || target?.label || '');
      const level = target?.level || step?.level || null;
      const parentRef = target?.parentRef || step?.parentRef || null;
      const zoomHint = typeof target?.zoomHint === 'number'
        ? target.zoomHint
        : (typeof step?.zoomHint === 'number' ? step.zoomHint : null);
      const breadcrumb = level
        ? formatBriefPreziBreadcrumb({ level, parentRef, title: target?.label || step?.title || '' })
        : '';
      onSpotlight(target, {
        brief: currentBrief,
        step,
        stepIndex: hasStep ? activeStepIndex : null,
        totalSteps: steps.length,
        callout,
        level,
        parentRef,
        zoomHint,
        breadcrumb,
        nextStep: hasStep && activeStepIndex < steps.length - 1 ? () => applyActiveStep(activeStepIndex + 1) : null,
        prevStep: hasStep && activeStepIndex > 0 ? () => applyActiveStep(activeStepIndex - 1) : null,
      });
    }
  }

  function updateJumpBackVisibility() {
    const btn = root.querySelector?.('[data-testid="vbrief-jump-back"]');
    if (btn) btn.hidden = !hasJumped;
  }

  function applyActiveStep(index, { fireSpotlight = true } = {}) {
    const steps = currentBrief?.steps;
    if (!Array.isArray(steps) || !steps.length) return;
    const bounded = Math.max(0, Math.min(index, steps.length - 1));
    activeStepIndex = bounded;
    const step = steps[bounded];

    // Highlight linked blocks
    const linked = new Set(Array.isArray(step.blockIds) ? step.blockIds : []);
    const blockNodes = Array.from(root.querySelectorAll?.('.egd-vbrief-block') || []);
    let firstActive = null;
    for (const bNode of blockNodes) {
      const match = linked.size > 0 && linked.has(bNode.dataset?.briefBlockId);
      if (match) {
        bNode._setBriefCollapsed?.(false);
        bNode.dataset.briefActive = 'true';
        if (!firstActive) firstActive = bNode;
      } else if (bNode.dataset && Object.hasOwn(bNode.dataset, 'briefActive')) {
        delete bNode.dataset.briefActive;
      }
    }
    const tocChips = Array.from(root.querySelectorAll?.('.egd-vbrief-toc-chip') || []);
    for (const chip of tocChips) {
      chip.dataset.active = linked.has(chip.dataset?.targetBlockId) ? 'true' : 'false';
    }
    if (firstActive && typeof firstActive.scrollIntoView === 'function') {
      try { firstActive.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {}
    }

    // Update tour controls
    const pills = Array.from(root.querySelectorAll?.('.egd-vbrief-tour-pill') || []);
    for (const pill of pills) {
      const isCurrent = Number(pill.dataset?.stepIndex) === bounded;
      pill.dataset.active = isCurrent ? 'true' : 'false';
      pill.setAttribute('aria-current', isCurrent ? 'step' : 'false');
    }
    const counter = root.querySelector?.('[data-testid="vbrief-step-counter"]');
    if (counter) counter.textContent = `${bounded + 1} / ${steps.length}`;
    const stepTitle = root.querySelector?.('[data-testid="vbrief-step-title"]');
    if (stepTitle) {
      stepTitle.textContent = step.title || '';
      stepTitle.setAttribute('title', step.caption || step.title || '');
    }
    const stepCrumb = root.querySelector?.('[data-testid="vbrief-step-prezi-crumb"]');
    if (stepCrumb) {
      const stepLevel = step.level || step.spotlight?.[0]?.level || '';
      const crumbText = stepLevel
        ? formatBriefPreziBreadcrumb({
            level: stepLevel,
            parentRef: step.parentRef || step.spotlight?.[0]?.parentRef || '',
            title: step.spotlight?.[0]?.label || step.title || '',
          })
        : '';
      if (crumbText) {
        stepCrumb.hidden = false;
        stepCrumb.textContent = crumbText;
        stepCrumb.setAttribute('title', crumbText);
        stepCrumb.dataset.preziLevel = stepLevel;
      } else {
        stepCrumb.hidden = true;
        stepCrumb.textContent = '';
        if (stepCrumb.dataset && Object.hasOwn(stepCrumb.dataset, 'preziLevel')) {
          delete stepCrumb.dataset.preziLevel;
        }
      }
    }
    const caption = root.querySelector?.('[data-testid="vbrief-step-caption"]');
    if (caption) setInlineMarkdown(caption, step.caption || step.title);
    const prevBtn = root.querySelector?.('[data-testid="vbrief-step-prev"]');
    const nextBtn = root.querySelector?.('[data-testid="vbrief-step-next"]');
    if (prevBtn) prevBtn.disabled = bounded <= 0;
    if (nextBtn) nextBtn.disabled = bounded >= steps.length - 1;

    if (fireSpotlight) {
      const blocks = Array.isArray(currentBrief?.blocks) ? currentBrief.blocks : [];
      const firstBlockId = Array.isArray(step.blockIds) && step.blockIds.length > 0 ? step.blockIds[0] : '';
      const matchedBlockIndex = firstBlockId ? blocks.findIndex(b => b?.id === firstBlockId) : -1;
      const resolvedBlockIndex = matchedBlockIndex >= 0
        ? matchedBlockIndex
        : (blocks.length > 0 ? Math.min(bounded, blocks.length - 1) : 0);
      emitBriefCustomEvent(BRIEF_STEP_CHANGE_EVENT, {
        briefId: currentBrief?.id || null,
        stepIndex: bounded,
        totalSteps: steps.length,
        blockIds: Array.isArray(step.blockIds) ? [...step.blockIds] : [],
        blockIndex: resolvedBlockIndex,
      });
    }
    if (fireSpotlight && Array.isArray(step.spotlight) && step.spotlight.length > 0) {
      triggerSpotlight(step.spotlight[0], step);
    }
    syncPresenterChrome();
  }

  function render() {
    renderSeq++;
    clearPendingTimers();
    cleanupMoreMenuListeners?.();
    cleanupMoreMenuListeners = null;
    disconnectResizeObserver();
    root.replaceChildren();
    const isInspector = currentHostMode === 'side-dock';
    root.dataset.egdBriefHost = currentHostMode;
    root.dataset.briefSurface = isInspector ? 'inspector' : 'deck';
    if (!currentBrief) {
      root.appendChild(createEl(doc, 'div', {
        className: 'egd-vbrief-empty',
        text: '표시할 브리프가 없습니다.',
      }));
      observeScrollTargets(null);
      syncScrollCues();
      return;
    }

    root.dataset.egdBriefLayout = currentBrief.layout || 'story';
    root.dataset.egdBriefAccent = currentBrief.accent || 'primary';
    root.dataset.briefId = currentBrief.id;
    root.setAttribute('aria-label', `Visual Brief: ${currentBrief.title}`);

    // Header
    const sourceLabel = currentBrief.source?.label
      || ownLookup(AGENT_LABELS, currentBrief.source?.agent, '')
      || AGENT_LABELS.external;
    const sourceBadge = createEl(doc, 'span', {
      className: 'egd-vbrief-source-badge',
      attrs: { title: sourceLabel },
      data: { agent: currentBrief.source?.agent || 'external' },
      text: sourceLabel,
    });

    const rawTimestamp = Number.isSafeInteger(currentBrief.updatedAt) && currentBrief.updatedAt >= MIN_VALID_TIMESTAMP_MS
      ? currentBrief.updatedAt
      : currentBrief.createdAt;
    const formattedTime = formatBriefTimestamp(rawTimestamp);
    const timestampEl = formattedTime
      ? createEl(doc, 'time', {
          className: 'egd-vbrief-timestamp',
          attrs: { datetime: new Date(rawTimestamp).toISOString() },
          data: { testid: 'vbrief-timestamp' },
          text: formattedTime,
        })
      : null;

    const isUpdated = Number.isSafeInteger(currentBrief.updatedAt) && Number.isSafeInteger(currentBrief.createdAt)
      && currentBrief.updatedAt > currentBrief.createdAt;
    const updatedBadge = isUpdated
      ? createEl(doc, 'span', {
          className: 'egd-vbrief-updated-badge',
          data: { testid: 'vbrief-updated-badge' },
          text: '업데이트됨',
        })
      : null;

    const metaRow = createEl(doc, 'div', { className: 'egd-vbrief-meta-row' }, [
      sourceBadge,
      timestampEl,
      updatedBadge,
    ]);

    const shownTitle = leadLine || currentBrief.title;
    const briefSubtitle = leadLine ? currentBrief.title : nonEmptyText(currentBrief.subtitle);
    const titleGroup = createEl(doc, 'div', { className: 'egd-vbrief-title-group' }, [
      isInspector ? null : metaRow,
      createEl(doc, 'h1', { className: 'egd-vbrief-title', attrs: { title: shownTitle }, text: shownTitle }),
      briefSubtitle
        ? createEl(doc, 'p', { className: 'egd-vbrief-subtitle', attrs: { title: briefSubtitle }, text: briefSubtitle })
        : null,
    ]);

    const actions = createEl(doc, 'div', {
      className: 'egd-vbrief-actions',
      data: { compact: isInspector ? 'true' : 'false' },
    });

    // Jump-Back button (hidden until user spotlights a canvas card)
    if (typeof onJumpBack === 'function') {
      const jumpBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-btn',
        attrs: { type: 'button', title: '카메라를 원래 시점으로 되돌립니다' },
        data: { testid: 'vbrief-jump-back' },
        text: '원래 시점',
      });
      jumpBtn.hidden = !hasJumped;
      jumpBtn.addEventListener('click', () => {
        hasJumped = false;
        updateJumpBackVisibility();
        onJumpBack({ brief: currentBrief });
      });
      actions.appendChild(jumpBtn);
    }

    // Primary calm header action 1: Spatial Canvas expand/collapse toggle (Mode A <-> Mode B)
    const spatialToggleBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-btn egd-vbrief-spatial-toggle-btn',
      attrs: {
        type: 'button',
        'data-brief-action': 'toggle-spatial',
        'aria-pressed': isSpatialExpanded ? 'true' : 'false',
        title: isSpatialExpanded ? '캔버스에서 카드로 접기' : '캔버스에 카드로 펼치기',
      },
      data: {
        briefAction: 'toggle-spatial',
        testid: 'vbrief-spatial-toggle',
        spatialExpanded: isSpatialExpanded ? 'true' : 'false',
      },
      text: isSpatialExpanded ? '카드로 접기' : '캔버스에 펼치기',
    });
    spatialToggleBtn.addEventListener('click', () => {
      const nextExpanded = !isSpatialExpanded;
      setSpatialExpanded(nextExpanded);
      emitBriefCustomEvent(BRIEF_SPATIAL_TOGGLE_EVENT, {
        briefId: currentBrief?.id || null,
        expanded: nextExpanded,
      });
    });
    actions.appendChild(spatialToggleBtn);

    // Primary calm header action 2: Presenter Focus Mode (when wired)
    if (typeof onPresentFocus === 'function') {
      const presentBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-btn egd-vbrief-btn-present',
        attrs: { type: 'button', title: '1x 집중 발표 모드로 봅니다' },
        data: { testid: 'vbrief-present-focus' },
        text: '발표',
      });
      presentBtn.addEventListener('click', () => {
        setPresenterMode(true);
        onPresentFocus(currentBrief);
      });
      actions.appendChild(presentBtn);
    }

    // Primary calm header action 2: Pin to Side-Dock when on Canvas
    // (In Side-Dock inspector mode, '캔버스로' lives cleanly inside the ⋯ overflow menu
    // so the header stays strictly single-row without wrapping pill clutter.)
    if (!isInspector && typeof onPinToSideDock === 'function') {
      const pinBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-btn',
        attrs: { type: 'button', title: '사이드 패널에 고정' },
        data: { testid: 'vbrief-pin-side-dock' },
        text: '사이드 패널',
      });
      pinBtn.addEventListener('click', () => onPinToSideDock(currentBrief));
      actions.appendChild(pinBtn);
    }

    // Overflow menu (`⋯`) holding secondary editorial utilities (Unpin to Canvas in Side-Dock, Ask Chat, Save Memo, Copy MD, Layout, History)
    const moreWrap = createEl(doc, 'div', { className: 'egd-vbrief-more-wrap' });
    const moreBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-btn egd-vbrief-btn-more',
      attrs: {
        type: 'button',
        'aria-label': '브리프 더 보기 메뉴',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        title: '추가 작업 (질문, 메모 저장, 복사, 레이아웃)',
      },
      data: { testid: 'vbrief-more-menu-btn' },
      text: '⋯',
    });
    const moreMenu = createEl(doc, 'div', {
      className: 'egd-vbrief-more-menu',
      attrs: { role: 'menu', 'aria-label': '브리프 추가 작업' },
      data: { testid: 'vbrief-more-menu' },
    });
    moreMenu.hidden = true;

    const setMoreOpen = open => {
      moreMenuOpenSeq += 1;
      moreMenu.hidden = !open;
      moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    const onDocPointerDown = ev => {
      if (moreMenu.hidden) return;
      if (typeof moreWrap.contains === 'function' && ev?.target && moreWrap.contains(ev.target)) return;
      setMoreOpen(false);
    };
    const onDocKeyDown = ev => {
      if (moreMenu.hidden) return;
      if (ev?.isComposing || ev?.keyCode === 229) return;
      if (ev?.key === 'Escape') {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        setMoreOpen(false);
        moreBtn.focus?.();
      }
    };
    moreBtn.addEventListener('click', ev => {
      ev?.stopPropagation?.();
      setMoreOpen(moreMenu.hidden);
    });
    if (typeof doc.addEventListener === 'function' && typeof doc.removeEventListener === 'function') {
      doc.addEventListener('pointerdown', onDocPointerDown);
      doc.addEventListener('keydown', onDocKeyDown, true);
      cleanupMoreMenuListeners = () => {
        doc.removeEventListener('pointerdown', onDocPointerDown);
        doc.removeEventListener('keydown', onDocKeyDown, true);
      };
    }

    // Secondary item 0 (Side-Dock inspector mode): Move brief to Canvas card
    if (isInspector && typeof onUnpinToCanvas === 'function') {
      const unpinBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-more-item egd-vbrief-btn-unpin-canvas',
        attrs: { type: 'button', role: 'menuitem', title: '캔버스 카드로 보내기' },
        data: { testid: 'vbrief-unpin-canvas' },
        text: '캔버스로',
      });
      unpinBtn.addEventListener('click', () => {
        setMoreOpen(false);
        onUnpinToCanvas(currentBrief);
      });
      moreMenu.appendChild(unpinBtn);
    }

    // Secondary item 1: Ask Chat about Brief (when wired)
    if (typeof onAskAboutBrief === 'function') {
      const askBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-more-item egd-vbrief-btn-ask-chat',
        attrs: { type: 'button', role: 'menuitem', title: '이 브리프 내용을 바탕으로 채팅에서 질문합니다' },
        data: { testid: 'vbrief-ask-chat' },
        text: '이 브리프로 질문',
      });
      askBtn.addEventListener('click', () => {
        const activeTourStop = canvasTourActive ? canvasTourStops[canvasTourIndex] || null : null;
        const prompt = buildBriefAskChatPrompt(currentBrief, {
          activeStepIndex,
          canvasTourStop: activeTourStop,
        });
        setMoreOpen(false);
        onAskAboutBrief(currentBrief, prompt);
      });
      moreMenu.appendChild(askBtn);
    }

    // Secondary item 2: Save as Memo (when wired)
    if (typeof onSaveAsMemo === 'function') {
      const saveMemoBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-more-item egd-vbrief-btn-save-memo',
        attrs: { type: 'button', role: 'menuitem', title: '브리프를 메모 카드로 저장합니다' },
        data: { testid: 'vbrief-save-memo' },
        text: '메모로 저장',
      });
      saveMemoBtn.addEventListener('click', () => {
        const md = briefToMarkdown(currentBrief);
        const saved = onSaveAsMemo(currentBrief, md);
        if (saved === false) return;
        saveMemoBtn.textContent = '저장됨';
        saveMemoBtn.dataset.saved = 'true';
        scheduleButtonReset(saveMemoBtn, 1400, () => {
          saveMemoBtn.textContent = '메모로 저장';
          delete saveMemoBtn.dataset.saved;
        });
      });
      moreMenu.appendChild(saveMemoBtn);
    }

    // Secondary item 3: Copy as Markdown
    const copyMdBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-more-item egd-vbrief-btn-copy-md',
      attrs: { type: 'button', role: 'menuitem', title: '브리프 전체를 마크다운으로 복사합니다' },
      data: { testid: 'vbrief-copy-md' },
      text: '마크다운 복사',
    });
    copyMdBtn.addEventListener('click', () => {
      let md = '';
      try { md = briefToMarkdown(currentBrief); } catch { md = ''; }
      if (!md) return;
      const done = (seq) => {
        announceStatus('마크다운을 복사했습니다.', seq);
        copyMdBtn.textContent = '복사했습니다';
        copyMdBtn.dataset.copied = 'true';
        scheduleButtonReset(copyMdBtn, 1400, () => {
          copyMdBtn.textContent = '마크다운 복사';
          delete copyMdBtn.dataset.copied;
        });
      };
      writeClipboardWithFallback(md, done, { btn: copyMdBtn, menuEl: moreMenu, requireMenuOpen: true });
    });
    moreMenu.appendChild(copyMdBtn);

    // Secondary item 3b: Export Self-Contained Standalone HTML
    const exportHtmlBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-more-item egd-vbrief-btn-export-html',
      attrs: { type: 'button', role: 'menuitem', title: '오프라인에서도 볼 수 있는 단일 HTML 파일로 내보냅니다' },
      data: { testid: 'vbrief-export-html' },
      text: 'HTML로 내보내기',
    });
    exportHtmlBtn.addEventListener('click', () => {
      const html = briefToStandaloneHtml(currentBrief);
      const filename = buildBriefExportFilename(currentBrief);
      if (typeof onExportHtml === 'function') {
        onExportHtml(currentBrief, html, filename);
      } else {
        try {
          const BlobCtor = win?.Blob || globalThis.Blob;
          const UrlApi = win?.URL || globalThis.URL;
          if (typeof BlobCtor === 'function' && typeof UrlApi?.createObjectURL === 'function') {
            const blob = new BlobCtor([html], { type: 'text/html;charset=utf-8' });
            const href = UrlApi.createObjectURL(blob);
            const a = createEl(doc, 'a', { attrs: { href, download: filename } });
            if (doc.body && typeof doc.body.appendChild === 'function') {
              doc.body.appendChild(a);
              a.click?.();
              a.remove?.();
            } else {
              a.click?.();
            }
            scheduleTimer(() => { try { UrlApi.revokeObjectURL?.(href); } catch {} }, 1000);
          }
        } catch {}
      }
      const exportSeq = ++statusSeq;
      announceStatus('HTML 파일로 내보냈습니다.', exportSeq);
      exportHtmlBtn.textContent = '내보냄 ✓';
      exportHtmlBtn.dataset.exported = 'true';
      scheduleButtonReset(exportHtmlBtn, 1400, () => {
        exportHtmlBtn.textContent = 'HTML로 내보내기';
        delete exportHtmlBtn.dataset.exported;
      });
    });
    moreMenu.appendChild(exportHtmlBtn);

    // Secondary item 4: Layout switcher (story -> compare -> flow-detail)
    const layoutBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-more-item',
      attrs: { type: 'button', role: 'menuitem', title: '브리프 레이아웃 전환 (스토리 / 비교 / 흐름)' },
      data: { testid: 'vbrief-layout-toggle' },
      text: `레이아웃 · ${ownLookup(LAYOUT_LABELS, currentBrief.layout, LAYOUT_LABELS.story)}`,
    });
    layoutBtn.addEventListener('click', () => {
      const idx = LAYOUT_CYCLE.indexOf(currentBrief.layout);
      const nextLayout = LAYOUT_CYCLE[(idx + 1) % LAYOUT_CYCLE.length];
      currentBrief = { ...currentBrief, layout: nextLayout };
      root.dataset.egdBriefLayout = nextLayout;
      layoutBtn.textContent = `레이아웃 · ${ownLookup(LAYOUT_LABELS, nextLayout, LAYOUT_LABELS.story)}`;
    });
    moreMenu.appendChild(layoutBtn);

    // Secondary item 5: Calm Session Brief History Switcher inside overflow menu (>= 2 briefs)
    if (currentHistory.length >= 2) {
      const histList = createEl(doc, 'div', {
        className: 'egd-vbrief-history-list',
        attrs: { role: 'group', 'aria-label': '최근 브리프' },
      });
      for (const item of currentHistory.slice(0, 8)) {
        const isActive = item.id === currentBrief.id;
        const itemTitle = String(item.title || item.id);
        const histBtn = createEl(doc, 'button', {
          className: 'egd-vbrief-more-item egd-vbrief-history-item',
          attrs: {
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': isActive ? 'true' : 'false',
            title: itemTitle,
          },
          data: {
            testid: 'vbrief-history-item',
            briefId: item.id,
            active: isActive ? 'true' : 'false',
          },
        }, [
          createEl(doc, 'span', {
            className: 'egd-vbrief-history-dot',
            attrs: { 'aria-hidden': 'true' },
          }),
          createEl(doc, 'span', {
            className: 'egd-vbrief-history-title',
            text: itemTitle.length > 34 ? `${itemTitle.slice(0, 33)}…` : itemTitle,
          }),
        ]);
        histBtn.addEventListener('click', () => {
          setMoreOpen(false);
          if (!item.id || item.id === currentBrief.id) return;
          if (typeof onSelectBrief === 'function') onSelectBrief(item.id);
          emitBriefCustomEvent('egdesk-brief-select', { briefId: item.id });
        });
        histList.appendChild(histBtn);
      }
      moreMenu.appendChild(
        createEl(doc, 'div', { className: 'egd-vbrief-more-section', data: { testid: 'vbrief-history-section' } }, [
          createEl(doc, 'span', { className: 'egd-vbrief-more-label', text: '최근 브리프' }),
          histList,
        ])
      );
    }

    moreWrap.appendChild(moreBtn);
    moreWrap.appendChild(moreMenu);
    actions.appendChild(moreWrap);

    if (typeof onDismiss === 'function') {
      const closeBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-btn egd-vbrief-btn-close',
        attrs: { type: 'button', 'aria-label': '브리프 닫기', title: '브리프 닫기' },
        data: { testid: 'vbrief-dismiss' },
        text: '×',
      });
      closeBtn.addEventListener('click', () => onDismiss(currentBrief.id));
      actions.appendChild(closeBtn);
    }

    srLiveEl = createEl(doc, 'span', {
      className: 'egd-vbrief-sr-live',
      attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
      data: { testid: 'vbrief-sr-live' },
    });
    root.appendChild(srLiveEl);
    if (isInspector) {
      const headerBar = createEl(doc, 'div', {
        className: 'egd-vbrief-header-bar',
        data: { testid: 'vbrief-header-bar' },
      }, [metaRow, actions]);
      root.appendChild(createEl(doc, 'header', {
        className: 'egd-vbrief-header',
        data: { briefHeader: 'inspector' },
      }, [headerBar, titleGroup]));
    } else {
      root.appendChild(createEl(doc, 'header', {
        className: 'egd-vbrief-header',
        data: { briefHeader: 'deck' },
      }, [titleGroup, actions]));
    }

    const cleanTags = Array.isArray(currentBrief.tags) ? currentBrief.tags.map(nonEmptyText).filter(Boolean) : [];
    if (cleanTags.length) {
      const tagsRow = createEl(doc, 'div', { className: 'egd-vbrief-tags' });
      for (const tag of cleanTags) {
        tagsRow.appendChild(createEl(doc, 'span', { className: 'egd-vbrief-tag', text: `#${tag}` }));
      }
      root.appendChild(tagsRow);
    }

    const briefSummary = nonEmptyText(currentBrief.summary);
    if (briefSummary) {
      root.appendChild(createEl(doc, 'p', { className: 'egd-vbrief-summary', text: briefSummary }));
    }

    // Optional interactive guided step tour bar
    // Side-Dock inspector mode renders a sleek single-line 32px stepper (`◀  1 / N · Step Title  ▶`)
    // without wrapping horizontal pill overflow or floating card shadow.
    if (Array.isArray(currentBrief.steps) && currentBrief.steps.length > 0) {
      const firstStep = currentBrief.steps[0];
      const tour = createEl(doc, 'nav', {
        className: 'egd-vbrief-tour',
        attrs: { 'aria-label': '브리프 단계 이동' },
        data: { testid: 'vbrief-tour', compact: isInspector ? 'true' : 'false' },
      });
      const prevBtn = createEl(doc, 'button', {
        className: isInspector ? 'egd-vbrief-btn egd-vbrief-tour-step-btn' : 'egd-vbrief-btn',
        attrs: { type: 'button', 'aria-label': '이전 단계', title: '이전 단계 (←)' },
        data: { testid: 'vbrief-step-prev' },
        text: isInspector ? '◀' : '←',
      });
      const nextBtn = createEl(doc, 'button', {
        className: isInspector ? 'egd-vbrief-btn egd-vbrief-tour-step-btn' : 'egd-vbrief-btn',
        attrs: { type: 'button', 'aria-label': '다음 단계', title: '다음 단계 (→)' },
        data: { testid: 'vbrief-step-next' },
        text: isInspector ? '▶' : '→',
      });
      prevBtn.addEventListener('click', () => applyActiveStep(activeStepIndex - 1));
      nextBtn.addEventListener('click', () => applyActiveStep(activeStepIndex + 1));

      const counterEl = createEl(doc, 'span', {
        className: 'egd-vbrief-tour-counter',
        data: { testid: 'vbrief-step-counter' },
        text: `1 / ${currentBrief.steps.length}`,
      });
      const hintEl = createEl(doc, 'span', {
        className: 'egd-vbrief-tour-hint',
        data: { testid: 'vbrief-tour-hint' },
        text: '←/→ 단계 이동',
      });
      const captionEl = createEl(doc, 'div', {
        className: 'egd-vbrief-tour-caption',
        data: { testid: 'vbrief-step-caption' },
      });
      setInlineMarkdown(captionEl, firstStep.caption || firstStep.title);

      const firstStepLevel = firstStep.level || firstStep.spotlight?.[0]?.level || '';
      const firstStepCrumbText = firstStepLevel
        ? formatBriefPreziBreadcrumb({
            level: firstStepLevel,
            parentRef: firstStep.parentRef || firstStep.spotlight?.[0]?.parentRef || '',
            title: firstStep.spotlight?.[0]?.label || firstStep.title || '',
          })
        : '';
      const hasAnyPreziStep = currentBrief.steps.some(s => Boolean(s?.level || s?.spotlight?.[0]?.level));
      const stepCrumbEl = hasAnyPreziStep
        ? createEl(doc, 'span', {
            className: 'egd-vbrief-badge egd-vbrief-prezi-crumb',
            attrs: firstStepCrumbText ? { title: firstStepCrumbText } : null,
            data: { testid: 'vbrief-step-prezi-crumb', ...(firstStepLevel ? { preziLevel: firstStepLevel } : {}) },
            text: firstStepCrumbText,
          })
        : null;
      if (stepCrumbEl && !firstStepCrumbText) stepCrumbEl.hidden = true;

      if (isInspector) {
        const stepTitleEl = createEl(doc, 'span', {
          className: 'egd-vbrief-tour-current-title',
          attrs: { title: firstStep.caption || firstStep.title || '' },
          data: { testid: 'vbrief-step-title' },
          text: firstStep.title || '',
        });
        const summaryEl = createEl(doc, 'div', {
          className: 'egd-vbrief-tour-summary',
          data: { testid: 'vbrief-step-summary' },
        }, [
          counterEl,
          createEl(doc, 'span', { className: 'egd-vbrief-tour-sep', attrs: { 'aria-hidden': 'true' }, text: '·' }),
          stepTitleEl,
        ]);
        const navRow = createEl(doc, 'div', { className: 'egd-vbrief-tour-nav' }, [
          prevBtn,
          summaryEl,
          nextBtn,
        ]);
        hintEl.hidden = true;
        captionEl.hidden = true;
        tour.appendChild(navRow);
        if (stepCrumbEl) tour.appendChild(stepCrumbEl);
        tour.appendChild(hintEl);
        tour.appendChild(captionEl);
      } else {
        const pillsWrap = createEl(doc, 'div', { className: 'egd-vbrief-tour-pills' });
        for (let i = 0; i < currentBrief.steps.length; i++) {
          const s = currentBrief.steps[i];
          const pill = createEl(doc, 'button', {
            className: 'egd-vbrief-tour-pill',
            attrs: { type: 'button', title: s.title },
            data: { stepIndex: String(i), active: i === 0 ? 'true' : 'false' },
            text: `${i + 1}. ${s.title}`,
          });
          pill.addEventListener('click', () => applyActiveStep(i));
          pillsWrap.appendChild(pill);
        }

        const navRow = createEl(doc, 'div', { className: 'egd-vbrief-tour-nav' }, [
          prevBtn,
          counterEl,
          nextBtn,
          hintEl,
          pillsWrap,
        ]);
        tour.appendChild(navRow);
        if (stepCrumbEl) tour.appendChild(stepCrumbEl);
        tour.appendChild(captionEl);
      }
      root.appendChild(tour);
    }

    // Guided Canvas Tour bar (auto-shown when brief has >= 2 canvas-linked spotlight/cardRef stops)
    canvasTourStops = collectBriefCanvasTourStops(currentBrief);
    syncCanvasTourBar = null;
    if (canvasTourStops.length >= 2) {
      const tourBar = createEl(doc, 'div', {
        className: 'egd-vbrief-canvas-tour',
        attrs: { role: 'region', 'aria-label': '캔버스 카드 가이드 투어' },
        data: { testid: 'vbrief-canvas-tour', active: canvasTourActive ? 'true' : 'false' },
      });
      const renderTourBarContents = () => {
        tourBar.replaceChildren();
        tourBar.dataset.active = canvasTourActive ? 'true' : 'false';
        if (!canvasTourActive) {
          const startBtn = createEl(doc, 'button', {
            className: 'egd-vbrief-canvas-tour-start',
            attrs: { type: 'button' },
            data: { testid: 'vbrief-canvas-tour-start' },
            text: `투어 시작 · ${canvasTourStops.length}단계`,
          });
          startBtn.addEventListener('click', () => applyCanvasTourStop(0));
          tourBar.appendChild(startBtn);
        } else {
          const stop = canvasTourStops[canvasTourIndex] || canvasTourStops[0];
          const status = createEl(doc, 'span', {
            className: 'egd-vbrief-canvas-tour-status',
            attrs: { title: stop.title },
            data: { testid: 'vbrief-canvas-tour-status' },
            text: `${canvasTourIndex + 1} / ${canvasTourStops.length} · ${stop.title}`,
          });
          const preziCrumb = stop.level && stop.breadcrumb
            ? createEl(doc, 'span', {
                className: 'egd-vbrief-badge egd-vbrief-prezi-crumb',
                attrs: { title: stop.breadcrumb },
                data: { testid: 'vbrief-tour-prezi-crumb', preziLevel: stop.level },
                text: stop.breadcrumb,
              })
            : null;
          const prevBtn = createEl(doc, 'button', {
            className: 'egd-vbrief-canvas-tour-btn egd-vbrief-canvas-tour-prev',
            attrs: { type: 'button', 'aria-label': '이전 투어 단계', title: '이전 투어 단계' },
            data: { testid: 'vbrief-canvas-tour-prev' },
            text: '◀',
          });
          prevBtn.disabled = canvasTourIndex <= 0;
          prevBtn.addEventListener('click', () => applyCanvasTourStop(canvasTourIndex - 1));
          const nextBtn = createEl(doc, 'button', {
            className: 'egd-vbrief-canvas-tour-btn egd-vbrief-canvas-tour-next',
            attrs: { type: 'button', 'aria-label': '다음 투어 단계', title: '다음 투어 단계' },
            data: { testid: 'vbrief-canvas-tour-next' },
            text: '▶',
          });
          nextBtn.disabled = canvasTourIndex >= canvasTourStops.length - 1;
          nextBtn.addEventListener('click', () => applyCanvasTourStop(canvasTourIndex + 1));
          const endBtn = createEl(doc, 'button', {
            className: 'egd-vbrief-canvas-tour-btn egd-vbrief-canvas-tour-end',
            attrs: { type: 'button', 'aria-label': '투어 종료' },
            data: { testid: 'vbrief-canvas-tour-end' },
            text: '종료',
          });
          endBtn.addEventListener('click', () => endCanvasTour());
          tourBar.appendChild(status);
          if (preziCrumb) tourBar.appendChild(preziCrumb);
          tourBar.appendChild(
            createEl(doc, 'div', { className: 'egd-vbrief-canvas-tour-controls' }, [prevBtn, nextBtn, endBtn])
          );
        }
      };
      syncCanvasTourBar = renderTourBarContents;
      renderTourBarContents();
      root.appendChild(tourBar);
    }

    // Auto Jump-to-Section TOC strip for dense briefs (>= 4 blocks);
    // collapsed behind an inline disclosure trigger in narrow side-dock so Hero & diagrams own the first screen.
    if (Array.isArray(currentBrief.blocks) && currentBrief.blocks.length >= 4) {
      const isCompact = currentHostMode === 'side-dock';
      const toc = createEl(doc, 'nav', {
        className: 'egd-vbrief-toc',
        attrs: { 'aria-label': '섹션 바로가기' },
        data: { testid: 'vbrief-toc', compact: isCompact ? 'true' : 'false' },
      });
      const chipsWrap = createEl(doc, 'div', {
        className: 'egd-vbrief-toc-chips',
        data: { testid: 'vbrief-toc-chips' },
      });
      if (isCompact) {
        chipsWrap.hidden = true;
        const tocToggle = createEl(doc, 'button', {
          className: 'egd-vbrief-toc-toggle',
          attrs: { type: 'button', 'aria-expanded': 'false' },
          data: { testid: 'vbrief-toc-toggle' },
          text: `목차 · ${currentBrief.blocks.length}개 섹션 ▾`,
        });
        tocToggle.addEventListener('click', () => {
          const nextOpen = chipsWrap.hidden;
          chipsWrap.hidden = !nextOpen;
          tocToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
          tocToggle.textContent = `목차 · ${currentBrief.blocks.length}개 섹션 ${nextOpen ? '▴' : '▾'}`;
          syncScrollCues();
        });
        toc.appendChild(tocToggle);
      }
      const filterInput = createEl(doc, 'input', {
        className: 'egd-vbrief-toc-filter',
        attrs: {
          type: 'text',
          role: 'searchbox',
          placeholder: '섹션 빠르게 찾기…',
          'aria-label': '브리프 섹션 필터',
        },
        data: { testid: 'vbrief-toc-filter' },
      });
      const filterClearBtn = createEl(doc, 'button', {
        className: 'egd-vbrief-toc-filter-clear',
        attrs: { type: 'button', 'aria-label': '섹션 필터 지우기', title: '필터 초기화' },
        data: { testid: 'vbrief-toc-filter-clear' },
        text: '×',
      });
      filterClearBtn.hidden = true;

      const tocChipEntries = [];
      const applyTocFilter = rawQuery => {
        const q = String(rawQuery || '').normalize('NFC').trim().toLowerCase();
        filterClearBtn.hidden = !q;
        const blockNodes = Array.from(root.querySelectorAll?.('.egd-vbrief-block') || []);
        const matchedIds = new Set();
        for (const entry of tocChipEntries) {
          const bNode = blockNodes.find(n => n.dataset?.briefBlockId === entry.blockId);
          const haystack = `${entry.searchText} ${bNode?.textContent || ''}`.normalize('NFC').toLowerCase();
          const match = !q || haystack.includes(q);
          entry.chip.hidden = !match;
          if (match) matchedIds.add(entry.blockId);
        }
        for (const bNode of blockNodes) {
          if (!q) {
            if (bNode.dataset) {
              delete bNode.dataset.filterMatch;
              delete bNode.dataset.filterDim;
            }
          } else if (matchedIds.has(bNode.dataset?.briefBlockId)) {
            bNode.dataset.filterMatch = 'true';
            delete bNode.dataset.filterDim;
          } else {
            delete bNode.dataset.filterMatch;
            bNode.dataset.filterDim = 'true';
          }
        }
      };
      filterInput.addEventListener('input', () => applyTocFilter(filterInput.value));
      filterInput.addEventListener('keydown', ev => {
        if (ev?.isComposing || ev?.keyCode === 229) return;
        if (ev?.key === 'Escape' && filterInput.value) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          filterInput.value = '';
          applyTocFilter('');
        }
      });
      filterClearBtn.addEventListener('click', () => {
        filterInput.value = '';
        applyTocFilter('');
        filterInput.focus?.();
      });
      chipsWrap.appendChild(
        createEl(doc, 'div', { className: 'egd-vbrief-toc-filter-wrap' }, [filterInput, filterClearBtn])
      );

      for (const blk of currentBrief.blocks) {
        const tocTypeLabel = ownLookup(TOC_BLOCK_LABELS, blk.type, '');
        const chipLabel = blk.title || blk.headline || tocTypeLabel || String(blk.type || '');
        const chip = createEl(doc, 'button', {
          className: 'egd-vbrief-toc-chip',
          attrs: { type: 'button', title: chipLabel },
          data: { testid: 'vbrief-toc-chip', targetBlockId: blk.id },
          text: chipLabel.length > 22 ? `${chipLabel.slice(0, 21)}…` : chipLabel,
        });
        tocChipEntries.push({
          blockId: blk.id,
          chip,
          searchText: `${chipLabel} ${blk.type} ${tocTypeLabel}`,
        });
        chip.addEventListener('click', () => {
          for (const c of Array.from(chipsWrap.querySelectorAll?.('.egd-vbrief-toc-chip') || [])) {
            c.dataset.active = c === chip ? 'true' : 'false';
          }
          const blockNodes = Array.from(root.querySelectorAll?.('.egd-vbrief-block') || []);
          for (const bNode of blockNodes) {
            const match = bNode.dataset?.briefBlockId === blk.id;
            if (match) {
              bNode._setBriefCollapsed?.(false);
              bNode.dataset.briefActive = 'true';
              try { bNode.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } catch {}
            } else if (bNode.dataset && Object.hasOwn(bNode.dataset, 'briefActive')) {
              delete bNode.dataset.briefActive;
            }
          }
        });
        chipsWrap.appendChild(chip);
      }
      toc.appendChild(chipsWrap);
      root.appendChild(toc);
    }

    // Blocks body
    const body = createEl(doc, 'div', { className: 'egd-vbrief-body' });
    const svgMarkerPrefix = `egdb-${renderSeq}`;
    const dispatchAction = (action, block) => {
      if (!action) return;
      if (action.type === 'spotlight-card' && action.target) {
        hasJumped = true;
        updateJumpBackVisibility();
      }
      if (typeof onAction === 'function') {
        onAction(action, { brief: currentBrief, block });
        return;
      }
      if (action.type === 'spotlight-card' && action.target && typeof onSpotlight === 'function') {
        triggerSpotlight(action.target, null);
      } else if (action.type === 'ask-chat' && action.prompt && typeof onAskAboutBrief === 'function') {
        const activeTourStop = canvasTourActive ? canvasTourStops[canvasTourIndex] || null : null;
        const structuredPrompt = buildBriefAskChatPrompt(currentBrief, {
          activeStepIndex,
          canvasTourStop: activeTourStop,
          userPrompt: action.prompt,
        });
        onAskAboutBrief(currentBrief, structuredPrompt);
      }
    };

    const allUserNotes = Array.isArray(currentBrief.userNotes) ? currentBrief.userNotes : [];
    const briefId = currentBrief.id || '';
    const blocksList = currentBrief.blocks || [];
    for (let blockIdx = 0; blockIdx < blocksList.length; blockIdx++) {
      const block = blocksList[blockIdx];
      const matchedNotes = matchUserNotesForBlock(allUserNotes, briefId, block, blockIdx, blocksList);
      body.appendChild(renderBlock(doc, block, {
        onSpotlight: target => triggerSpotlight(target, null),
        onCopyCode: copyCode,
        onChecklistToggle: (blockId, itemIndex, status) => {
          if (typeof onChecklistChange === 'function' && currentBrief?.id) {
            onChecklistChange(currentBrief.id, blockId, itemIndex, status);
          }
        },
        onAction: dispatchAction,
        svgMarkerPrefix,
        isInspector,
        userNotes: matchedNotes,
      }));
    }
    root.appendChild(body);

    // Floating Presenter bottom step bar (visible when presenterActive === true)
    const pPrevBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-presenter-btn',
      attrs: { type: 'button', 'aria-label': '이전 발표 단계', title: '이전 단계 (←)' },
      data: { testid: 'vbrief-presenter-prev' },
      text: '←',
    });
    pPrevBtn.addEventListener('click', () => stepPresenter(-1));
    const pProgress = createEl(doc, 'span', {
      className: 'egd-vbrief-presenter-progress',
      data: { testid: 'vbrief-presenter-progress' },
    });
    const pNextBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-presenter-btn',
      attrs: { type: 'button', 'aria-label': '다음 발표 단계', title: '다음 단계 (→ / Space)' },
      data: { testid: 'vbrief-presenter-next' },
      text: '→',
    });
    pNextBtn.addEventListener('click', () => stepPresenter(1));
    const pExitBtn = createEl(doc, 'button', {
      className: 'egd-vbrief-presenter-exit',
      attrs: { type: 'button', 'aria-label': '발표 모드 종료', title: '발표 모드 종료 (Esc)' },
      data: { testid: 'vbrief-presenter-exit' },
      text: '발표 종료',
    });
    pExitBtn.addEventListener('click', () => setPresenterMode(false));
    const presenterBar = createEl(doc, 'div', {
      className: 'egd-vbrief-presenter-bar',
      attrs: { role: 'toolbar', 'aria-label': '발표 모드 제어' },
      data: { testid: 'vbrief-presenter-bar' },
    }, [pPrevBtn, pProgress, pNextBtn, pExitBtn]);
    presenterBar.hidden = !presenterActive;
    root.appendChild(presenterBar);
    syncPresenterChrome();

    if (Array.isArray(currentBrief.steps) && currentBrief.steps.length > 0) {
      applyActiveStep(activeStepIndex, { fireSpotlight: false });
    }
    observeScrollTargets(body);
    syncScrollCues();
  }

  function updateBrief(nextRawBrief, { history: nextHistory = null } = {}) {
    if (!nextRawBrief) {
      if (Array.isArray(nextHistory)) currentHistory = nextHistory;
      endCanvasTour({ silent: false });
      currentBrief = null;
      activeStepIndex = 0;
      hasJumped = false;
      render();
      return { ok: true, brief: null };
    }
    const checked = validateVisualBrief(nextRawBrief, { assignId: true });
    if (!checked.ok) {
      return { ok: false, errors: checked.errors };
    }
    if (Array.isArray(nextHistory)) currentHistory = nextHistory;
    const sameBrief = currentBrief && currentBrief.id === checked.brief.id;
    const prevScrollTop = typeof root.scrollTop === 'number' ? root.scrollTop : 0;
    const prevStep = activeStepIndex;
    currentBrief = checked.brief;
    if (sameBrief) {
      const maxIdx = Math.max(0, (currentBrief.steps?.length || 1) - 1);
      activeStepIndex = Math.max(0, Math.min(prevStep, maxIdx));
    } else {
      endCanvasTour({ silent: true });
      activeStepIndex = 0;
      hasJumped = false;
      leadLine = '';
    }
    render();
    if (sameBrief && typeof root.scrollTop === 'number') {
      try { root.scrollTop = prevScrollTop; } catch {}
    }
    syncScrollCues();
    return { ok: true, brief: currentBrief };
  }

  function setLeadLine(text) {
    leadLine = nonEmptyText(text);
    render();
  }

  function setHostMode(nextMode) {
    currentHostMode = nextMode === 'side-dock' ? 'side-dock' : 'canvas';
    render();
  }

  if (rawBrief) {
    const res = updateBrief(rawBrief);
    if (!res.ok) {
      throw new Error(`Invalid Visual Brief: ${res.errors.join('; ')}`);
    }
  } else {
    render();
  }

  return {
    element: root,
    getBrief: () => currentBrief,
    getHostMode: () => currentHostMode,
    getStepIndex: () => activeStepIndex,
    selectStep: (idx, opts) => applyActiveStep(idx, opts),
    startCanvasTour: (idx = 0) => applyCanvasTourStop(idx),
    endCanvasTour,
    getCanvasTourState: () => ({ active: canvasTourActive, index: canvasTourIndex, total: canvasTourStops.length }),
    setPresenterMode,
    isPresenterMode: () => presenterActive,
    setSpatialExpanded,
    isSpatialExpanded: () => isSpatialExpanded,
    setLeadLine,
    setHostMode,
    updateBrief,
    syncScrollCues,
    destroy: () => {
      destroyed = true;
      renderSeq += 1;
      statusSeq += 1;
      copyFallbackSeq += 1;
      endCanvasTour({ silent: false });
      setPresenterMode(false, { silent: true });
      clearPendingTimers();
      cleanupMoreMenuListeners?.();
      cleanupMoreMenuListeners = null;
      disconnectResizeObserver();
      root.removeEventListener?.('scroll', onRootScroll);
      root.removeEventListener?.('keydown', onRootKeyDown);
      root.replaceChildren();
    },
  };
}

function isUserNoteCalloutBlock(block) {
  return Boolean(
    block
    && typeof block === 'object'
    && block.type === 'callout'
    && typeof block.id === 'string'
    && USER_NOTE_BLOCK_ID_RE.test(block.id.trim())
  );
}

function matchUserNotesForBlock(allUserNotes, briefId, block, blockIdx, allBlocks = null) {
  if (!Array.isArray(allUserNotes) || allUserNotes.length === 0 || !block || typeof block !== 'object') {
    return [];
  }
  const exactNodeId = briefId && block.id ? `sb-${briefId}-${block.id}` : '';
  const prefixNodeId = exactNodeId ? `${exactNodeId}-` : '';
  const hasSubNodes = block.type === 'flow';
  const flowSubNodeIds = hasSubNodes && prefixNodeId && Array.isArray(block.nodes) && block.nodes.length > 0
    ? new Set(block.nodes.map((fn, fIdx) => `${prefixNodeId}${(fn && fn.id) || `n${fIdx + 1}`}`))
    : null;
  const matchesLongerSibling = (noteNodeId) => {
    if (!briefId || !Array.isArray(allBlocks) || !block.id) return false;
    return allBlocks.some((other) => {
      if (!other || other === block || typeof other.id !== 'string' || other.id.length <= block.id.length) return false;
      const otherExact = `sb-${briefId}-${other.id}`;
      if (noteNodeId === otherExact) return true;
      if (other.type !== 'flow' || !noteNodeId.startsWith(`${otherExact}-`)) return false;
      if (Array.isArray(other.nodes) && other.nodes.length > 0) {
        return other.nodes.some((fn, fIdx) => noteNodeId === `${otherExact}-${(fn && fn.id) || `n${fIdx + 1}`}`);
      }
      return !flowSubNodeIds;
    });
  };
  const matchesExplicitFlowSibling = (noteNodeId) => {
    if (!briefId || !Array.isArray(allBlocks)) return false;
    return allBlocks.some((other) => {
      if (!other || other === block || other.type !== 'flow' || typeof other.id !== 'string' || !other.id) return false;
      if (!Array.isArray(other.nodes) || other.nodes.length === 0) return false;
      const otherExact = `sb-${briefId}-${other.id}`;
      return other.nodes.some((fn, fIdx) => noteNodeId === `${otherExact}-${(fn && fn.id) || `n${fIdx + 1}`}`);
    });
  };
  return allUserNotes.filter(note => {
    if (!note || typeof note !== 'object' || !nonEmptyText(note.text)) return false;
    const noteNodeId = typeof note.nodeId === 'string' && note.nodeId ? note.nodeId : '';
    const noteBlockId = typeof note.blockId === 'string' && note.blockId ? note.blockId : '';
    if (noteNodeId) {
      if (exactNodeId && noteNodeId === exactNodeId) return !noteBlockId || noteBlockId === block.id;
      if (hasSubNodes && prefixNodeId && noteNodeId.startsWith(prefixNodeId)) {
        if (noteBlockId) return noteBlockId === block.id;
        if (flowSubNodeIds) return flowSubNodeIds.has(noteNodeId) && !matchesLongerSibling(noteNodeId);
        return !matchesLongerSibling(noteNodeId) && !matchesExplicitFlowSibling(noteNodeId);
      }
      return false;
    }
    if (noteBlockId) {
      return Boolean(block.id && noteBlockId === block.id);
    }
    if (Number.isInteger(note.blockIndex) && note.blockIndex === blockIdx) {
      return true;
    }
    return false;
  });
}

function filterRedundantUserNotesForBlock(block, matchedNotes) {
  if (!Array.isArray(matchedNotes) || matchedNotes.length === 0) return [];
  if (!isUserNoteCalloutBlock(block)) return matchedNotes;
  const bodyText = nonEmptyText(block.body);
  if (!bodyText) return matchedNotes;
  return matchedNotes.filter(note => nonEmptyText(note?.text) !== bodyText);
}

/**
 * Pure deterministic Markdown exporter with full `userNotes` parity
 * and zero duplicate text on user-added `user-note-*` callout cards.
 */
export function briefToMarkdown(brief) {
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) return '';
  const blocks = Array.isArray(brief.blocks) ? brief.blocks : [];
  const rawNotes = Array.isArray(brief.userNotes) ? brief.userNotes : [];
  if (!rawNotes.length) {
    return schemaBriefToMarkdown(brief);
  }
  const briefId = typeof brief.id === 'string' ? brief.id : '';
  const nextBlocks = blocks.map(b => (b && typeof b === 'object' ? { ...b } : b));
  const redundantNotes = new Set();

  for (let blockIdx = 0; blockIdx < nextBlocks.length; blockIdx++) {
    const block = nextBlocks[blockIdx];
    if (!isUserNoteCalloutBlock(block)) continue;
    const matched = matchUserNotesForBlock(rawNotes, briefId, block, blockIdx, nextBlocks);
    if (!matched.length) continue;
    if (nonEmptyText(block.body) === '새 메모') {
      const replacement = nonEmptyText(matched[0]?.text);
      if (replacement) {
        block.body = replacement;
      }
    }
    const bodyText = nonEmptyText(block.body);
    for (const note of matched) {
      if (bodyText && nonEmptyText(note?.text) === bodyText) {
        redundantNotes.add(note);
      }
    }
  }

  const remainingNotes = rawNotes.filter(note => !redundantNotes.has(note));
  const sanitizedBrief = {
    ...brief,
    blocks: nextBlocks,
  };
  if (remainingNotes.length > 0) {
    sanitizedBrief.userNotes = remainingNotes;
  } else {
    delete sanitizedBrief.userNotes;
  }
  return schemaBriefToMarkdown(sanitizedBrief);
}

function escHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeExportHref(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u0020\u007f"'<>]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password || !parsed.hostname) return '';
    return trimmed;
  } catch {
    return '';
  }
}

export function buildBriefExportFilename(brief) {
  const raw = String(brief?.id || brief?.title || 'egdesk-brief')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, '')
    .replace(/[/\\:*?"<>|]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|-$/g, '')
    .slice(0, 64);
  const slug = raw || 'egdesk-brief';
  return slug.endsWith('.html') ? slug : `${slug}.html`;
}

function renderStandaloneCodeHtml(codeObj) {
  const meta = [codeObj?.filename, codeObj?.language, codeObj?.kind === 'diff' ? 'diff' : '']
    .filter(Boolean)
    .join(' · ') || 'code';
  const lines = String(codeObj?.content || '').split('\n');
  const hl = new Set(Array.isArray(codeObj?.highlightLines) ? codeObj.highlightLines : []);
  const rows = lines.map((line, i) => {
    const ln = i + 1;
    const diffAttr = codeObj?.kind === 'diff' ? ` data-diff="${escHtml(classifyDiffLine(line))}"` : '';
    const hlAttr = hl.has(ln) ? ' data-hl="true"' : '';
    return `<div class="code-line"${diffAttr}${hlAttr}><span class="ln">${ln}</span><span class="tx">${escHtml(line || ' ')}</span></div>`;
  }).join('');
  return `<div class="code-card"><div class="code-bar"><span>${escHtml(meta)}</span></div><pre class="code-pre">${rows}</pre></div>`;
}

function renderStandaloneFlowSvg(block, idx) {
  const layout = computeFlowLayout(block);
  const markerId = `flow-arr-${idx}`;
  const lanesSvg = (layout.lanes || []).map(l => (
    `<g class="lane"><rect x="${l.x}" y="${l.y}" width="${l.width}" height="${l.height}" rx="14" ry="14" class="lane-rect"/><text x="${l.x + 12}" y="${l.y + 17}" class="lane-label">${escHtml(l.label)}</text></g>`
  )).join('');
  const edgesSvg = (layout.edges || []).map(e => {
    let labelSvg = '';
    if (e.label) {
      const fitted = fitSvgText(e.label, 12);
      const pillW = Math.max(28, Math.round(measureSvgUnits(fitted) * 6.2 + 12));
      const pillX = Math.max(6, Math.min(layout.width - pillW - 6, Math.round(e.midX - pillW / 2)));
      labelSvg = `<rect x="${pillX}" y="${Math.round(e.midY - 8)}" width="${pillW}" height="16" rx="8" ry="8" class="pill-bg"/><text x="${Math.round(pillX + pillW / 2)}" y="${e.midY + 3.5}" text-anchor="middle" class="pill-tx">${escHtml(fitted)}</text>`;
    }
    return `<g data-style="${escHtml(e.style || 'solid')}" data-tone="${escHtml(e.tone || 'neutral')}"><path d="${escHtml(e.pathD)}" class="edge-path" marker-end="url(#${markerId})"/>${labelSvg}</g>`;
  }).join('');
  const nodesSvg = (layout.nodes || []).map(n => {
    const rx = n.kind === 'start' || n.kind === 'end' ? 20 : 12;
    const labelY = n.sublabel ? n.y + 26 : n.y + 37;
    const sub = n.sublabel ? `<text x="${n.x + n.width / 2}" y="${n.y + 46}" text-anchor="middle" class="node-sub">${escHtml(fitSvgText(n.sublabel, n.width >= 200 ? 28 : 20))}</text>` : '';
    const crumb = n.level ? formatBriefPreziBreadcrumb({ level: n.level, parentRef: n.parentRef || '', title: n.label }) : '';
    const tipText = [n.sublabel ? `${n.label} - ${n.sublabel}` : n.label, crumb ? `[${crumb}]` : ''].filter(Boolean).join(' ');
    const levelAttr = n.level ? ` data-prezi-level="${escHtml(n.level)}"` : '';
    return `<g class="flow-node" data-tone="${escHtml(n.tone || 'neutral')}"${levelAttr}><title>${escHtml(tipText)}</title><rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="${rx}" ry="${rx}" class="node-rect"/><text x="${n.x + n.width / 2}" y="${labelY}" text-anchor="middle" class="node-label">${escHtml(fitSvgText(n.label, n.width >= 200 ? 22 : 16))}</text>${sub}</g>`;
  }).join('');
  return `<div class="svg-wrap"><svg viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" role="img" aria-label="${escHtml(block.title || 'Flow diagram')}"><defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" class="arr"/></marker></defs>${lanesSvg}${edgesSvg}${nodesSvg}</svg></div>`;
}

function renderStandaloneSequenceSvg(block, idx) {
  const layout = computeSequenceLayout(block);
  const markerId = `seq-arr-${idx}`;
  const linesSvg = layout.actors.map(a => `<line x1="${a.cx}" y1="${layout.lifelineY1}" x2="${a.cx}" y2="${layout.lifelineY2}" class="lifeline"/>`).join('');
  const msgsSvg = layout.messages.map(m => {
    const fitted = fitSvgText(m.label, 20);
    const pillW = Math.max(36, Math.round(measureSvgUnits(fitted) * 6.0 + 12));
    const pillX = Math.max(6, Math.min(layout.width - pillW - 6, Math.round(m.labelX - pillW / 2)));
    return `<g data-style="${escHtml(m.style || 'solid')}" data-tone="${escHtml(m.tone || 'neutral')}"><path d="${escHtml(m.pathD)}" class="edge-path" marker-end="url(#${markerId})"/><rect x="${pillX}" y="${Math.round(m.labelY - 8)}" width="${pillW}" height="16" rx="8" ry="8" class="pill-bg"/><text x="${Math.round(pillX + pillW / 2)}" y="${m.labelY + 3.5}" text-anchor="middle" class="pill-tx">${escHtml(fitted)}</text></g>`;
  }).join('');
  const actorUnits = layout.actorW <= 112 ? 11 : 14;
  const actorsSvg = layout.actors.map(a => {
    const sub = a.sublabel ? `<text x="${a.cx}" y="${a.y + 36}" text-anchor="middle" class="node-sub">${escHtml(fitSvgText(a.sublabel, actorUnits + 2))}</text>` : '';
    return `<g class="flow-node" data-tone="${escHtml(a.tone || 'neutral')}"><rect x="${a.x}" y="${a.y}" width="${a.width}" height="${a.height}" rx="12" ry="12" class="node-rect"/><text x="${a.cx}" y="${a.sublabel ? a.y + 20 : a.y + 28}" text-anchor="middle" class="node-label">${escHtml(fitSvgText(a.label, actorUnits))}</text>${sub}</g>`;
  }).join('');
  return `<div class="svg-wrap"><svg viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" role="img" aria-label="${escHtml(block.title || 'Sequence diagram')}"><defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" class="arr"/></marker></defs>${linesSvg}${msgsSvg}${actorsSvg}</svg></div>`;
}

function renderStandaloneQuadrantSvg(block) {
  const layout = computeQuadrantLayout(block);
  const qPositions = [
    { x: layout.plotX + 8, y: layout.plotY + 15, anchor: 'start' },
    { x: layout.plotX + layout.plotW - 8, y: layout.plotY + 15, anchor: 'end' },
    { x: layout.plotX + 8, y: layout.plotY + layout.plotH - 7, anchor: 'start' },
    { x: layout.plotX + layout.plotW - 8, y: layout.plotY + layout.plotH - 7, anchor: 'end' },
  ];
  const qLabels = qPositions.map((pos, qIdx) => (
    layout.quadrants[qIdx]
      ? `<text x="${pos.x}" y="${pos.y}" text-anchor="${pos.anchor}" class="quad-corner">${escHtml(fitSvgText(layout.quadrants[qIdx], 16))}</text>`
      : ''
  )).join('');
  const ptsSvg = layout.points.map(pt => (
    `<g data-tone="${escHtml(pt.tone || 'primary')}"><circle cx="${pt.cx}" cy="${pt.cy}" r="6.5" class="quad-dot"/><text x="${pt.labelX}" y="${pt.labelY}" text-anchor="${escHtml(pt.textAnchor)}" class="quad-pt-tx">${escHtml(fitSvgText(pt.label, 14))}</text></g>`
  )).join('');
  return `<div class="svg-wrap"><svg viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" role="img" aria-label="${escHtml(block.title || '2x2 Quadrant Matrix')}"><rect x="${layout.plotX}" y="${layout.plotY}" width="${layout.plotW}" height="${layout.plotH}" rx="14" ry="14" class="quad-bg"/><line x1="${layout.midX}" y1="${layout.plotY}" x2="${layout.midX}" y2="${layout.plotY + layout.plotH}" class="quad-axis"/><line x1="${layout.plotX}" y1="${layout.midY}" x2="${layout.plotX + layout.plotW}" y2="${layout.midY}" class="quad-axis"/>${qLabels}<text x="${layout.plotX}" y="${layout.plotY + layout.plotH + 18}" text-anchor="start" class="quad-ax-tx">${escHtml(fitSvgText(layout.xAxis.low, 14))}</text><text x="${layout.plotX + layout.plotW}" y="${layout.plotY + layout.plotH + 18}" text-anchor="end" class="quad-ax-tx">${escHtml(fitSvgText(layout.xAxis.high, 14))}</text><text x="${layout.plotX + layout.plotW / 2}" y="${layout.plotY - 8}" text-anchor="middle" class="quad-ax-tx">${escHtml(fitSvgText(layout.yAxis.high, 16))}</text><text x="${layout.plotX - 6}" y="${layout.plotY + layout.plotH - 4}" text-anchor="end" class="quad-ax-tx">${escHtml(fitSvgText(layout.yAxis.low, 8))}</text>${ptsSvg}</svg></div>`;
}

function renderStandaloneUserNotesHtml(notes) {
  if (!Array.isArray(notes) || notes.length === 0) return '';
  const items = [];
  for (const note of notes) {
    const noteText = nonEmptyText(note?.text);
    if (!noteText) continue;
    items.push(
      `<div class="user-note" role="note"><span class="user-note-label">내 메모</span><p class="user-note-text">${escHtml(noteText)}</p></div>`
    );
  }
  if (!items.length) return '';
  return `<div class="user-notes" role="region" aria-label="사용자 메모">${items.join('')}</div>`;
}

/**
 * Generate a 100% self-contained, zero-script, zero-external-dependency,
 * Light/Dark/High-Contrast Studio Craft standalone HTML report for any Visual Brief
 * covering all 15 composable block types with strict XSS escaping.
 */
export function briefToStandaloneHtml(brief, { lang = 'ko' } = {}) {
  const checked = validateVisualBrief(brief, { assignId: false });
  const b = checked.ok ? checked.brief : (brief && typeof brief === 'object' ? brief : { title: 'Visual Brief', blocks: [] });
  const sourceLabel = b.source?.label || ownLookup(AGENT_LABELS, b.source?.agent, '') || AGENT_LABELS.external;
  const cleanExportTags = Array.isArray(b.tags) ? b.tags.map(nonEmptyText).filter(Boolean) : [];
  const tagsHtml = cleanExportTags.length
    ? `<div class="tags">${cleanExportTags.map(t => `<span class="tag">#${escHtml(t)}</span>`).join('')}</div>`
    : '';
  const summaryHtml = b.summary ? `<p class="summary">${escHtml(b.summary)}</p>` : '';
  const allUserNotes = Array.isArray(b.userNotes) ? b.userNotes : [];
  const exportBriefId = typeof b.id === 'string' ? b.id : '';
  const matchedNoteSet = new Set();

  const blocksHtml = (Array.isArray(b.blocks) ? b.blocks : []).map((rawBlock, bIdx, allBlocks) => {
    if (!rawBlock || typeof rawBlock !== 'object') return '';
    const matchedNotes = matchUserNotesForBlock(allUserNotes, exportBriefId, rawBlock, bIdx, allBlocks);
    for (const n of matchedNotes) matchedNoteSet.add(n);
    const block = (
      isUserNoteCalloutBlock(rawBlock)
      && nonEmptyText(rawBlock.body) === '새 메모'
      && matchedNotes.length > 0
      && nonEmptyText(matchedNotes[0]?.text)
    )
      ? { ...rawBlock, body: nonEmptyText(matchedNotes[0].text) }
      : rawBlock;
    const visibleNotes = filterRedundantUserNotesForBlock(block, matchedNotes);
    const notesHtml = renderStandaloneUserNotesHtml(visibleNotes);
    const titleHtml = block.title && block.type !== 'hero' && block.type !== 'callout'
      ? `<h2 class="sec-title">${escHtml(block.title)}</h2>`
      : '';
    let inner = '';
    switch (block.type) {
      case 'hero': {
        const eyebrow = block.eyebrow ? `<div class="eyebrow">${escHtml(block.eyebrow)}</div>` : '';
        const lead = block.lead ? `<p class="hero-lead">${escHtml(block.lead)}</p>` : '';
        const badges = Array.isArray(block.badges) && block.badges.length
          ? `<div class="badges">${block.badges.map(bg => `<span class="badge">${escHtml(bg)}</span>`).join('')}</div>`
          : '';
        inner = `<div class="hero" data-tone="${escHtml(block.tone || 'primary')}">${eyebrow}<h2 class="hero-hl">${escHtml(block.headline)}</h2>${lead}${badges}</div>`;
        break;
      }
      case 'metrics': {
        const cards = (block.items || []).map(item => {
          const trendArrow = ownLookup(TREND_ARROWS, item.trend, '');
          const arrow = trendArrow ? `${trendArrow} ` : '';
          const delta = item.delta || item.trend ? `<div class="m-delta" data-trend="${escHtml(item.trend || '')}">${escHtml(`${arrow}${item.delta || ''}`.trim())}</div>` : '';
          const cap = item.caption ? `<div class="m-cap">${escHtml(item.caption)}</div>` : '';
          return `<div class="metric" data-tone="${escHtml(item.tone || 'neutral')}"><div class="m-lbl">${escHtml(item.label)}</div><div class="m-val"><span>${escHtml(item.value)}</span>${item.unit ? `<span class="m-unit">${escHtml(item.unit)}</span>` : ''}</div>${delta}${cap}</div>`;
        }).join('');
        inner = `<div class="metrics">${cards}</div>`;
        break;
      }
      case 'flow':
        inner = renderStandaloneFlowSvg(block, bIdx);
        break;
      case 'sequence':
        inner = `${block.subtitle ? `<p class="sub">${escHtml(block.subtitle)}</p>` : ''}${renderStandaloneSequenceSvg(block, bIdx)}`;
        break;
      case 'quadrant':
        inner = `${block.subtitle ? `<p class="sub">${escHtml(block.subtitle)}</p>` : ''}${renderStandaloneQuadrantSvg(block)}`;
        break;
      case 'approval-receipt': {
        const previewHtml = (block.previewLines || []).map(l => `<div>${escHtml(l)}</div>`).join('');
        const warnHtml = block.consequence ? `<p class="sub">${escHtml(block.consequence)}</p>` : '';
        inner = `<div class="approval-receipt"><h3>${escHtml(block.headline || '')}</h3><p>${escHtml(block.targetLabel || '')}</p><blockquote>${previewHtml}</blockquote>${warnHtml}</div>`;
        break;
      }
      case 'compare': {
        const renderSide = side => {
          if (!side) return '';
          const pts = Array.isArray(side.points) && side.points.length
            ? `<ul>${side.points.map(p => `<li>${escHtml(p)}</li>`).join('')}</ul>`
            : '';
          const code = side.code?.content ? renderStandaloneCodeHtml(side.code) : '';
          return `<div class="cmp-col" data-tone="${escHtml(side.tone || 'neutral')}"><div class="cmp-head"><h3>${escHtml(side.heading)}</h3>${side.badge ? `<span class="badge">${escHtml(side.badge)}</span>` : ''}</div>${side.summary ? `<p class="cmp-sum">${escHtml(side.summary)}</p>` : ''}${pts}${code}</div>`;
        };
        inner = `<div class="cmp-grid">${renderSide(block.left)}${renderSide(block.right)}</div>${block.verdict ? `<div class="verdict">${escHtml(block.verdict)}</div>` : ''}`;
        break;
      }
      case 'code':
        inner = renderStandaloneCodeHtml(block);
        break;
      case 'checklist': {
        if (block.variant === 'matrix') {
          const ths = (block.columns || []).map(c => `<th scope="col">${escHtml(c)}</th>`).join('');
          const trs = (block.rows || []).map(r => {
            const cells = (r.cells || []).map(c => {
              const txt = typeof c === 'string' ? c : (c?.text ?? '');
              const tn = typeof c === 'object' && c?.tone ? c.tone : 'neutral';
              return `<td data-tone="${escHtml(tn)}">${escHtml(txt)}</td>`;
            }).join('');
            return `<tr${r.recommended ? ' data-rec="true"' : ''}><th scope="row">${escHtml(r.label)}${r.recommended ? ' <span class="badge">추천</span>' : ''}</th>${cells}</tr>`;
          }).join('');
          inner = `<div class="tbl-wrap"><table><thead><tr><th scope="col">옵션</th>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
        } else {
          const items = Array.isArray(block.items) ? block.items : [];
          const doneCount = items.filter(it => it.status === 'done').length;
          const lis = items.map(it => {
            const st = it.status || 'todo';
            const mark = ownLookup(CHECK_ICONS, st, '○');
            return `<li class="chk-li" data-status="${escHtml(st)}"><span class="chk-mark" aria-hidden="true">${escHtml(mark)}</span><div class="chk-body"><div class="chk-lbl">${escHtml(it.label)}</div>${it.detail ? `<div class="chk-det">${escHtml(it.detail)}</div>` : ''}</div>${it.owner ? `<span class="badge">${escHtml(it.owner)}</span>` : ''}</li>`;
          }).join('');
          inner = `<div class="chk-prog">${doneCount} / ${items.length} 완료</div><ul class="chk-ul">${lis}</ul>`;
        }
        break;
      }
      case 'callout': {
        const tone = block.tone || 'info';
        const bullets = Array.isArray(block.bullets) && block.bullets.length
          ? `<ul>${block.bullets.map(bl => `<li>${escHtml(bl)}</li>`).join('')}</ul>`
          : '';
        inner = `<div class="callout" data-tone="${escHtml(tone)}"><div class="callout-head"><span class="c-ico">${escHtml(ownLookup(CALLOUT_ICONS, tone, 'i'))}</span>${block.title ? `<strong>${escHtml(block.title)}</strong>` : ''}</div>${block.body ? `<p>${escHtml(block.body)}</p>` : ''}${bullets}</div>`;
        break;
      }
      case 'spotlight': {
        const rows = (block.targets || []).map(t => {
          const kind = t.cardType
            ? ownLookup(CARD_TYPE_LABELS, t.cardType, t.cardType)
            : t.level
              ? ownLookup(VISUAL_BRIEF_PREZI_LEVEL_LABELS, t.level, t.level)
              : '책상 카드';
          const crumb = t.level ? formatBriefPreziBreadcrumb(t) : '';
          const crumbHtml = crumb ? `<span class="badge" data-prezi-level="${escHtml(t.level)}">${escHtml(crumb)}</span>` : '';
          return `<div class="spot-row"><span class="badge">${escHtml(kind)}</span><strong>${escHtml(t.label)}</strong>${crumbHtml}${t.note ? `<span class="muted">${escHtml(t.note)}</span>` : ''}</div>`;
        }).join('');
        inner = `${block.caption ? `<p class="sub">${escHtml(block.caption)}</p>` : ''}<div class="spot-list">${rows}</div>`;
        break;
      }
      case 'bar-chart': {
        const items = (Array.isArray(block.items) ? block.items : []).filter(it => it && typeof it === 'object');
        let maxVal = Math.max(typeof block.max === 'number' && Number.isFinite(block.max) ? block.max : 0, 1);
        for (const it of items) {
          if (typeof it.value === 'number' && Number.isFinite(it.value) && it.value > maxVal) maxVal = it.value;
        }
        const rows = items.map(it => {
          const numericVal = typeof it.value === 'number' && Number.isFinite(it.value) ? it.value : 0;
          const pct = Math.max(0, Math.min(100, Math.round((numericVal / maxVal) * 1000) / 10));
          const valText = it.valueText || `${numericVal}${block.unit ? ` ${block.unit}` : ''}`;
          return `<div class="bar-row"><div class="bar-head"><span>${escHtml(it.label)}</span><strong>${escHtml(valText)}</strong></div><svg class="bar-svg" viewBox="0 0 100 10" preserveAspectRatio="none"><rect x="0" y="0" width="100" height="10" rx="5" ry="5" class="bar-track"/><rect x="0" y="0" width="${pct}" height="10" rx="5" ry="5" class="bar-fill" data-tone="${escHtml(it.tone || 'primary')}"/></svg>${it.caption ? `<div class="m-cap">${escHtml(it.caption)}</div>` : ''}</div>`;
        }).join('');
        inner = `${block.subtitle ? `<p class="sub">${escHtml(block.subtitle)}</p>` : ''}<div class="bar-list">${rows}</div>`;
        break;
      }
      case 'timeline': {
        const lis = (block.items || []).map(it => {
          const metaInner = `${it.time ? `<span class="muted">${escHtml(it.time)}</span>` : ''}${it.badge ? `<span class="badge">${escHtml(it.badge)}</span>` : ''}`;
          const metaHtml = metaInner ? `<div class="tl-meta">${metaInner}</div>` : '';
          return `<li class="tl-li" data-status="${escHtml(it.status || 'done')}"><span class="tl-dot" aria-hidden="true"></span><div>${metaHtml}<div class="tl-title">${escHtml(it.title)}</div>${it.detail ? `<p class="tl-det">${escHtml(it.detail)}</p>` : ''}</div></li>`;
        }).join('');
        inner = `<ol class="tl-ol">${lis}</ol>`;
        break;
      }
      case 'tabs': {
        const cards = (block.tabs || []).map(tab => {
          const pts = Array.isArray(tab.items) && tab.items.length ? `<ul>${tab.items.map(it => `<li>${escHtml(it)}</li>`).join('')}</ul>` : '';
          const code = tab.code?.content ? renderStandaloneCodeHtml(tab.code) : '';
          return `<div class="tab-card"><div class="cmp-head"><h3>${escHtml(tab.label)}</h3>${tab.badge ? `<span class="badge">${escHtml(tab.badge)}</span>` : ''}</div>${tab.summary ? `<p class="cmp-sum">${escHtml(tab.summary)}</p>` : ''}${pts}${code}</div>`;
        }).join('');
        inner = `<div class="tab-stack">${cards}</div>`;
        break;
      }
      case 'layers': {
        const bands = (block.layers || []).map(l => {
          const pills = (l.items || []).map(it => `<span class="layer-pill"><strong>${escHtml(it.label)}</strong>${it.detail ? `<span class="muted"> · ${escHtml(it.detail)}</span>` : ''}</span>`).join('');
          return `<div class="layer" data-tone="${escHtml(l.tone || 'neutral')}"><div class="cmp-head"><strong>${escHtml(l.name)}</strong>${l.badge ? `<span class="badge">${escHtml(l.badge)}</span>` : ''}${l.caption ? `<span class="muted">${escHtml(l.caption)}</span>` : ''}</div><div class="layer-items">${pills}</div></div>`;
        }).join('');
        inner = `${block.subtitle ? `<p class="sub">${escHtml(block.subtitle)}</p>` : ''}<div class="layers">${bands}</div>`;
        break;
      }
      case 'actions': {
        const acts = (block.items || []).map(act => {
          const kind = ownLookup(ACTION_KIND_LABELS, act.type, act.type);
          const href = act.type === 'open-url' ? safeExportHref(act.url) : '';
          const targetDesc = act.detail
            || (act.path ? `${act.path}${act.line ? `:${act.line}` : ''}` : '')
            || (act.primary && act.secondary ? `${act.primary.label} + ${act.secondary.label}` : '')
            || act.prompt
            || act.target?.label
            || '';
          const labelHtml = href
            ? `<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer">${escHtml(act.label)} ↗</a>`
            : `<strong>${escHtml(act.label)}</strong>`;
          return `<div class="act-row"><span class="badge">${escHtml(kind)}</span><div>${labelHtml}${targetDesc ? `<div class="muted">${escHtml(targetDesc)}</div>` : ''}</div></div>`;
        }).join('');
        inner = `${block.caption ? `<p class="sub">${escHtml(block.caption)}</p>` : ''}<div class="act-list">${acts}</div>`;
        break;
      }
    }
    return `<section class="block" data-type="${escHtml(block.type)}">${titleHtml}${inner}${notesHtml}</section>`;
  }).join('\n');

  const orphanNotes = allUserNotes.filter(note => note && typeof note === 'object' && nonEmptyText(note.text) && !matchedNoteSet.has(note));
  const orphanNotesHtml = orphanNotes.length
    ? `<section class="block" data-type="user-notes"><h2 class="sec-title">User Notes</h2>${renderStandaloneUserNotesHtml(orphanNotes)}</section>`
    : '';

  const stepsHtml = Array.isArray(b.steps) && b.steps.length
    ? `<section class="block"><h2 class="sec-title">Guided Steps</h2><ol class="steps-ol">${b.steps.map(s => {
        const stepLevel = s.level || s.spotlight?.[0]?.level || '';
        const crumb = stepLevel
          ? formatBriefPreziBreadcrumb({
              level: stepLevel,
              parentRef: s.parentRef || s.spotlight?.[0]?.parentRef || '',
              title: s.spotlight?.[0]?.label || s.title || '',
            })
          : '';
        const crumbHtml = crumb ? ` <span class="badge" data-prezi-level="${escHtml(stepLevel)}">${escHtml(crumb)}</span>` : '';
        return `<li><strong>${escHtml(s.title)}</strong>${crumbHtml}${s.caption ? `<span> - ${escHtml(s.caption)}</span>` : ''}${s.callout && s.callout !== s.caption ? `<div class="muted">${escHtml(s.callout)}</div>` : ''}</li>`;
      }).join('')}</ol></section>`
    : '';

  const css = [
    ':root{--bg:#f8f7f3;--surf:#ffffff;--well:#f0eee8;--ink:#1e241f;--muted:#5c665f;--edge:rgba(30,36,31,.11);--pri:#2d6a4f;--pri-s:rgba(45,106,79,.10);--ok:#247a4b;--ok-s:rgba(36,122,75,.11);--warn:#a15c07;--warn-s:rgba(161,92,7,.11);--err:#b42318;--err-s:rgba(180,35,24,.10);--info:#1d5c8c;--info-s:rgba(29,92,140,.10);}',
    '@media(prefers-color-scheme:dark){:root{--bg:#141614;--surf:#1c1f1c;--well:#242824;--ink:#edece7;--muted:#a2aba4;--edge:rgba(237,236,231,.12);--pri:#6bb892;--pri-s:rgba(107,184,146,.14);--ok:#65c48c;--ok-s:rgba(101,196,140,.14);--warn:#e5a94c;--warn-s:rgba(229,169,76,.14);--err:#f0746c;--err-s:rgba(240,116,108,.14);--info:#72b7e8;--info-s:rgba(114,183,232,.14);}}',
    '@media(prefers-contrast:more){:root{--edge:currentColor;}}',
    '*{box-sizing:border-box;}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Pretendard","Segoe UI",sans-serif;word-break:keep-all;}',
    'main{max-width:880px;margin:0 auto;padding:36px 24px 56px;}header{margin-bottom:24px;padding-bottom:18px;border-bottom:1px solid var(--edge);}',
    '.src{display:inline-block;padding:3px 10px;border-radius:999px;background:var(--pri-s);color:var(--pri);font-size:12px;font-weight:600;margin-bottom:10px;}',
    'h1{margin:0 0 6px;font-size:28px;line-height:1.25;letter-spacing:-0.02em;}.subtitle,.summary,.sub,.muted{color:var(--muted);}.subtitle{margin:0;font-size:15px;}.summary{margin:12px 0 0;}',
    '.tags,.badges,.layer-items{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;}.tag,.badge{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;background:var(--well);font-size:12px;color:var(--muted);font-weight:500;}',
    '.block{margin:22px 0;padding-top:18px;border-top:1px solid var(--edge);}.block:first-of-type{border-top:0;padding-top:0;}.sec-title{margin:0 0 12px;font-size:17px;letter-spacing:-0.01em;}',
    '.hero{background:var(--surf);border:1px solid var(--edge);border-radius:16px;padding:22px 24px;}.eyebrow{font-size:11px;font-weight:700;letter-spacing:.08em;color:var(--pri);text-transform:uppercase;margin-bottom:6px;}.hero-hl{margin:0 0 8px;font-size:23px;line-height:1.3;}.hero-lead{margin:0;color:var(--muted);}',
    '.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;}.metric{background:var(--surf);border:1px solid var(--edge);border-radius:14px;padding:14px 16px;}.m-lbl{font-size:12px;color:var(--muted);}.m-val{font-size:26px;font-weight:700;letter-spacing:-0.025em;font-variant-numeric:tabular-nums;margin-top:4px;}.m-unit{font-size:13px;font-weight:500;color:var(--muted);margin-left:4px;}.m-delta{font-size:12px;color:var(--pri);margin-top:4px;}.m-cap{font-size:12px;color:var(--muted);margin-top:4px;}',
    '.svg-wrap{background:var(--surf);border:1px solid var(--edge);border-radius:14px;padding:14px;overflow-x:auto;}svg{display:block;max-width:100%;height:auto;margin:0 auto;}',
    '.lane-rect{fill:var(--well);stroke:var(--edge);stroke-width:1;}.lane-label,.quad-corner,.quad-ax-tx,.node-sub{fill:var(--muted);font-size:11px;}.node-rect{fill:var(--surf);stroke:var(--edge);stroke-width:1.2;}[data-tone="primary"] .node-rect{stroke:var(--pri);}[data-tone="success"] .node-rect{stroke:var(--ok);}[data-tone="warning"] .node-rect{stroke:var(--warn);}[data-tone="danger"] .node-rect{stroke:var(--err);}',
    '.node-label,.quad-pt-tx{fill:var(--ink);font-size:12px;font-weight:600;}.edge-path{fill:none;stroke:var(--muted);stroke-width:1.4;}[data-style="dashed"] .edge-path{stroke-dasharray:5 4;}.arr{fill:var(--muted);}.lifeline{stroke:var(--edge);stroke-dasharray:4 4;stroke-width:1.2;}.pill-bg{fill:var(--well);stroke:var(--edge);stroke-width:.8;}.pill-tx{fill:var(--ink);font-size:10px;font-weight:500;}',
    '.quad-bg{fill:var(--well);stroke:var(--edge);stroke-width:1;}.quad-axis{stroke:var(--edge);stroke-dasharray:4 4;stroke-width:1;}.quad-dot{fill:var(--pri);}[data-tone="success"] .quad-dot{fill:var(--ok);}[data-tone="warning"] .quad-dot{fill:var(--warn);}[data-tone="danger"] .quad-dot{fill:var(--err);}[data-tone="info"] .quad-dot{fill:var(--info);}[data-tone="neutral"] .quad-dot{fill:var(--muted);}',
    '.cmp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;}.cmp-col,.tab-card,.layer{background:var(--surf);border:1px solid var(--edge);border-radius:14px;padding:16px 18px;}.cmp-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;}.cmp-head h3{margin:0;font-size:15px;}.cmp-sum{margin:0 0 8px;color:var(--muted);font-size:14px;}.cmp-col ul,.tab-card ul,.callout ul{margin:6px 0 0;padding-left:18px;}.verdict{margin-top:10px;padding:10px 14px;border-radius:10px;background:var(--pri-s);color:var(--pri);font-weight:600;font-size:14px;}',
    '.code-card{background:var(--surf);border:1px solid var(--edge);border-radius:12px;overflow:hidden;margin-top:8px;}.code-bar{padding:8px 12px;background:var(--well);font-size:12px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}.code-pre{margin:0;padding:10px 0;overflow-x:auto;font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;}.code-line{display:flex;padding:0 12px;white-space:pre;}.code-line[data-diff="add"]{background:var(--ok-s);}.code-line[data-diff="del"]{background:var(--err-s);}.code-line[data-diff="hunk"]{background:var(--info-s);color:var(--info);}.code-line[data-hl="true"]{background:var(--pri-s);}.ln{width:34px;flex:0 0 auto;color:var(--muted);user-select:none;}',
    '.tbl-wrap{overflow-x:auto;background:var(--surf);border:1px solid var(--edge);border-radius:12px;}table{width:100%;border-collapse:collapse;font-size:14px;}th,td{padding:10px 12px;text-align:left;border-bottom:1px solid var(--edge);}thead th{background:var(--well);font-size:12px;color:var(--muted);}tr[data-rec="true"] th{color:var(--pri);}td[data-tone="success"]{color:var(--ok);font-weight:600;}td[data-tone="warning"]{color:var(--warn);}td[data-tone="danger"]{color:var(--err);}',
    '.chk-prog{font-size:12px;color:var(--muted);margin-bottom:8px;font-variant-numeric:tabular-nums;}.chk-ul,.tl-ol,.steps-ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;}.chk-li,.spot-row,.act-row{display:flex;align-items:flex-start;gap:10px;background:var(--surf);border:1px solid var(--edge);border-radius:12px;padding:10px 14px;}.chk-mark{font-weight:700;color:var(--pri);}.chk-li[data-status="done"] .chk-mark{color:var(--ok);}.chk-lbl{font-weight:600;}.chk-det{font-size:13px;color:var(--muted);}',
    '.callout{border-radius:14px;padding:14px 16px;background:var(--info-s);border:1px solid var(--edge);}.callout[data-tone="tip"],.callout[data-tone="success"]{background:var(--ok-s);}.callout[data-tone="warning"]{background:var(--warn-s);}.callout[data-tone="danger"]{background:var(--err-s);}.callout-head{display:flex;align-items:center;gap:8px;margin-bottom:4px;}.callout p{margin:4px 0 0;}',
    '.user-notes{margin-top:10px;display:flex;flex-direction:column;gap:8px;}.user-note{background:var(--ok-s);border:1px solid var(--edge);border-left:3px solid var(--pri);border-radius:10px;padding:10px 12px;}.user-note-label{display:inline-block;font-size:11px;font-weight:700;color:var(--pri);margin-bottom:3px;}.user-note-text{margin:0;font-size:13.5px;white-space:pre-wrap;}',
    '.bar-list,.spot-list,.tab-stack,.layers,.act-list{display:flex;flex-direction:column;gap:10px;}.bar-row{background:var(--surf);border:1px solid var(--edge);border-radius:12px;padding:10px 14px;}.bar-head{display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px;}.bar-svg{width:100%;height:10px;}.bar-track{fill:var(--well);}.bar-fill{fill:var(--pri);}.bar-fill[data-tone="success"]{fill:var(--ok);}.bar-fill[data-tone="warning"]{fill:var(--warn);}.bar-fill[data-tone="danger"]{fill:var(--err);}.bar-fill[data-tone="info"]{fill:var(--info);}',
    '.tl-li{display:flex;gap:12px;align-items:flex-start;background:var(--surf);border:1px solid var(--edge);border-radius:12px;padding:12px 14px;}.tl-dot{width:10px;height:10px;border-radius:999px;background:var(--pri);margin-top:6px;flex:0 0 auto;}.tl-li[data-status="done"] .tl-dot{background:var(--ok);}.tl-li[data-status="warn"] .tl-dot{background:var(--warn);}.tl-title{font-weight:600;}.tl-det{margin:4px 0 0;font-size:13.5px;color:var(--muted);}',
    '.layer-pill{display:inline-flex;align-items:center;padding:5px 10px;border-radius:999px;background:var(--well);font-size:13px;}.act-row a{color:var(--pri);font-weight:600;text-decoration:none;}.act-row a:hover{text-decoration:underline;}',
    '.steps-ol{list-style:decimal;padding-left:20px;}footer{margin-top:36px;padding-top:14px;border-top:1px solid var(--edge);font-size:12px;color:var(--muted);}',
    '@page{size:A4;margin:16mm 14mm;}',
    '@media print{:root{--bg:#ffffff;--surf:#ffffff;--well:#f5f5f3;--ink:#111111;--muted:#444444;--edge:#d0d0cc;}body{background:#fff;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact;}main{max-width:none;padding:0;}h1,h2,h3,.sec-title{break-after:avoid;page-break-after:avoid;}.block,.hero,.metric,.cmp-col,.code-card,.callout,.svg-wrap,.tab-card,.layer,.chk-li,.tl-li,.user-note{break-inside:avoid;page-break-inside:avoid;}a[href]::after{content:" (" attr(href) ")";font-size:11px;color:#555;}}',
  ].join('\n');

  return [
    '<!DOCTYPE html>',
    `<html lang="${escHtml(lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escHtml(b.title || 'EG-Desk Visual Brief')}</title>`,
    `<style>\n${css}\n</style>`,
    '</head>',
    '<body>',
    '<main>',
    '<header>',
    `<span class="src">${escHtml(sourceLabel)}</span>`,
    `<h1>${escHtml(b.title || 'EG-Desk Visual Brief')}</h1>`,
    b.subtitle ? `<p class="subtitle">${escHtml(b.subtitle)}</p>` : '',
    tagsHtml,
    summaryHtml,
    '</header>',
    blocksHtml,
    orphanNotesHtml,
    stepsHtml,
    '<footer>Generated by EG-Desk Visual Brief (Self-Contained Offline Report)</footer>',
    '</main>',
    '</body>',
    '</html>',
  ].filter(Boolean).join('\n') + '\n';
}
