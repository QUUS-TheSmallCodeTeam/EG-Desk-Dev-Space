// A Board drawn small: the same papers at the same places, so the left rail and
// the Board list show what is on a Board before anyone reads its name.
//
// - Place, size and stacking come from the Board itself. Nothing is sorted or
//   aligned, and no paper gets an icon of its kind.
// - What is written on a paper is drawn as the lines it really has: a memo's own
//   rows, a table's own cells, a chart's own values, a page's own picture. A paper
//   whose content is not known stays blank.
// - An open Board lies flat, as on the Desk. A Board that is not on the Desk
//   stands in its folder, its papers looking out. A Board with nothing is a mat.

const SVG = 'http://www.w3.org/2000/svg';
const MOST_PAPERS = 400;
const MOST_WRITTEN = 60;
const MOST_ROWS = 14;

// width/height: the room a picture may take. scale: a paper is never drawn larger
// than this part of its real size, so a Board with one memo stays a small paper.
// row: the least distance between two written lines. fill: the picture always takes that whole room, its papers in the middle. stretch: it is as wide as
// what it stands in, said here and not in the styles, so that the size of a picture is decided in one place.
export const BOARD_MINI_SIZES = Object.freeze({
  rail: Object.freeze({ width: 60, height: 36, scale: 0.08, pad: 3, least: 3, row: 2.4, empty: Object.freeze([34, 24]) }),
  list: Object.freeze({ width: 118, height: 78, scale: 0.17, pad: 5, least: 4, row: 3, empty: Object.freeze([64, 42]) }),
  find: Object.freeze({ width: 64, height: 40, scale: 0.13, pad: 2, least: 3, row: 2.8, empty: Object.freeze([64, 40]), fill: true }),
  then: Object.freeze({ width: 152, height: 92, scale: 0.17, pad: 6, least: 3, row: 2.4, empty: Object.freeze([152, 92]), fill: true, stretch: true }),
  both: Object.freeze({ width: 226, height: 138, scale: 0.17, pad: 8, least: 4, row: 2.8, empty: Object.freeze([226, 138]), fill: true, stretch: true }),
  map: Object.freeze({ width: 64, height: 64, scale: 0.1, pad: 0, least: 3, row: 2.4, empty: Object.freeze([8, 8]), stretch: true }),
  pick: Object.freeze({ width: 76, height: 56, scale: 0.16, pad: 2, least: 4, row: 2.8, empty: Object.freeze([76, 56]), fill: true }),
  seat: Object.freeze({ width: 640, height: 900, scale: 1, pad: 0, least: 4, row: 9, empty: Object.freeze([8, 8]), stretch: true }),
});

const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : fallback);
const tenth = value => Math.round(value * 10) / 10;
const listOf = value => (Array.isArray(value) ? value : []);

// The room a line of text takes, in Hangul letters.
function textUnits(text) {
  let units = 0;
  for (const letter of String(text ?? '')) units += letter.codePointAt(0) > 0x2e80 ? 1 : 0.55;
  return units;
}

// Rows are [[start, length], ...] in parts of the paper's written width.
function memoRows(text, width) {
  const perRow = Math.max(4, (width - 36) / 13);
  const rows = [];
  for (const line of String(text ?? '').split('\n')) {
    let left = textUnits(line.trim());
    if (left <= 0) rows.push([]);
    while (left > 0.4 && rows.length < MOST_ROWS) {
      rows.push([[0, Math.min(1, left / perRow)]]);
      left -= perRow;
    }
    if (rows.length >= MOST_ROWS) break;
  }
  return rows;
}

function widgetContent(spec) {
  const items = listOf(spec?.items);
  const values = items.map(item => finite(item?.value, NaN));
  const top = Math.max(0, ...values.filter(Number.isFinite));
  if (top > 0) return { bars: values.slice(0, MOST_ROWS).map(value => [[0, Number.isFinite(value) ? Math.max(0.03, value / top) : 0]]) };
  const table = listOf(spec?.rows).map(row => [row?.label, ...listOf(row?.cells).map(cell => cell?.text ?? cell)]);
  if (table.length) {
    const columns = Math.max(1, ...table.map(row => row.length));
    return { rows: table.slice(0, MOST_ROWS).map(row => row.map((text, index) => [index / columns, Math.min(0.84, Math.max(0.12, textUnits(text) / 9)) / columns])) };
  }
  const said = items.map(item => [item?.label, item?.text].filter(part => typeof part === 'string').join(' ')).filter(Boolean);
  return { rows: said.slice(0, MOST_ROWS).map(text => [[0, Math.min(1, textUnits(text) / 24)]]) };
}

// The last words of a talk where they stand on its card: the person's at the right, the answers at the left.
function talkRows(talk) {
  const rows = [];
  for (const said of listOf(talk).slice(-5)) {
    for (let left = Math.min(2, textUnits(String(said?.text ?? '').slice(0, 200).trim()) / 22); left > 0.05; left -= 1) {
      const length = 0.68 * Math.max(0.2, Math.min(1, left));
      rows.push([[said.mine ? 1 - length : 0, length]]);
    }
  }
  return rows;
}

/** What a paper has on it. type and content as the Desk keeps them; an unknown kind stays blank. */
export function paperContent(type, content = {}, width = 320) {
  if (type === 'memo') return { rows: memoRows(content?.text, width) };
  if (type === 'chat') return { rows: talkRows(content?.talk) };
  const titled = typeof content?.title === 'string' && content.title.trim() ? { title: Math.min(1, textUnits(content.title.trim()) * 13 / Math.max(60, width - 40)) } : {};
  return type === 'widget' ? { ...titled, ...widgetContent(content) } : titled;
}

function bounds(papers) {
  return papers.reduce((box, paper) => ({
    left: Math.min(box.left, paper.x), top: Math.min(box.top, paper.y),
    right: Math.max(box.right, paper.x + paper.width), bottom: Math.max(box.bottom, paper.y + paper.height),
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

// The written lines of one paper, as two path strings: thin lines and heavy ones (a title, a chart's bars).
function writtenLines(paper, box, k, size) {
  if (box.w < 8 || box.h < 7) return { thin: '', heavy: '', thick: 0 };
  const inset = Math.max(1.2, Math.min(7, 15 * k)), inner = box.w - inset * 2, end = box.y + box.h - Math.max(1, inset * 0.6);
  const thin = [], heavy = [];
  let y = box.y + Math.max(size.row, 30 * k);
  if (paper.title && !paper.picture) {
    y = box.y + Math.max(size.row, 18 * k);
    heavy.push(`M${tenth(box.x + inset)} ${tenth(y)}h${tenth(inner * paper.title)}`);
    y += Math.max(size.row * 1.4, 34 * k);
  }
  const bars = listOf(paper.bars), rows = bars.length ? bars : listOf(paper.rows);
  const spread = bars.length || rows.some(row => row.length > 1);
  const step = spread ? Math.max(size.row, Math.min(58 * k, (end - y) / Math.max(1, rows.length - 0.4))) : Math.max(size.row, 19 * k);
  if (!paper.picture) for (const row of rows) {
    if (y > end) break;
    for (const [from, length] of row) {
      if (length > 0) (bars.length ? heavy : thin).push(`M${tenth(box.x + inset + inner * from)} ${tenth(y)}h${tenth(Math.max(0.8, inner * length))}`);
    }
    y += step;
  }
  return { thin: thin.join(''), heavy: heavy.join(''), thick: tenth(Math.min(size === BOARD_MINI_SIZES.rail ? 1.6 : 2.6, Math.max(1.2, bars.length ? step * 0.42 : 1.6))) };
}

/**
 * The drawing of one Board: { width, height, state: 'open'|'closed'|'empty', current, working, waits, papers }.
 * papers in, in Desk units: [{ card?, type, x, y, width, height, z, ...paperContent, picture?, stamp? }].
 * working: something is being done at it now. waits: something there waits for the person.
 * frame: the part of the Desk to draw, so two drawings can be laid side by side.
 */
export function boardMiniModel(papers, { size: name = 'list', open = false, current = false, working = false, waits = false, frame = null } = {}) {
  const size = BOARD_MINI_SIZES[name] || BOARD_MINI_SIZES.list, { fill = false } = size;
  let known = listOf(papers).filter(paper => paper && [paper.x, paper.y, paper.width, paper.height].every(value => Number.isFinite(value)) && paper.width > 0 && paper.height > 0);
  if (!known.length) return { size: name, width: size.empty[0], height: size.empty[1], state: 'empty', open, current, working, waits, papers: [] };
  // Past the limit the smallest ones are bare paper: their lines would not be seen anyway. Every paper keeps its place, or a Board of a hundred
  // memos would have another shape, and the one memo that is gone since then would not be in the picture.
  const first = known.length > MOST_WRITTEN ? [...known].sort((a, b) => !!b.changed - !!a.changed || b.width * b.height - a.width * a.height) : known;
  const written = new Set(first.slice(0, MOST_WRITTEN));
  if (known.length > MOST_PAPERS) { const kept = new Set(first.slice(0, MOST_PAPERS)); known = known.filter(paper => kept.has(paper)); }
  const box = frame || bounds(known);
  const k = Math.min(size.scale, (size.width - size.pad * 2) / (box.right - box.left), (size.height - size.pad * 2) / (box.bottom - box.top));
  const spare = (room, part) => (fill ? Math.max(0, (room - size.pad * 2 - part * k) / 2) : 0), dx = spare(size.width, box.right - box.left), dy = spare(size.height, box.bottom - box.top);
  const drawn = known.map((paper, order) => ({ paper, order })).sort((a, b) => finite(a.paper.z) - finite(b.paper.z) || a.order - b.order).map(({ paper }) => {
    const place = {
      x: tenth(size.pad + dx + (paper.x - box.left) * k), y: tenth(size.pad + dy + (paper.y - box.top) * k),
      w: tenth(Math.max(size.least, paper.width * k)), h: tenth(Math.max(size.least, paper.height * k)),
    };
    const tone = paper.type === 'memo' ? 'note' : paper.type === 'line' ? 'line' : paper.type === 'mark' ? 'mark' : 'paper';
    return {
      card: paper.card || null, tone, ...place, ...(paper.changed ? { changed: paper.changed } : {}),
      ...(tone === 'line' ? { turn: paper.turn === true } : written.has(paper) ? writtenLines(paper, place, k, size) : { bare: true }),
      ...(paper.picture && name !== 'rail' && place.w >= 18 && written.has(paper) ? { picture: paper.picture, stamp: String(paper.stamp ?? ''), head: tenth(Math.min(place.h * 0.3, 46 * k)) } : {}),
    };
  });
  return {
    size: name, state: open ? 'open' : 'closed', open, current, working, waits, papers: drawn,
    width: fill ? size.width : tenth(Math.min(size.width, Math.max(...drawn.map(paper => paper.x + paper.w)) + size.pad)),
    height: fill ? size.height : tenth(Math.min(size.height, Math.max(...drawn.map(paper => paper.y + paper.h)) + size.pad)),
  };
}

/** Equal signatures draw the same picture. */
export function boardMiniSignature(model) {
  if (!model) return '';
  return JSON.stringify([model.size, model.state, model.open, model.current, model.working, model.waits, model.width, model.height,
    model.papers.map(paper => [paper.card, paper.tone, paper.x, paper.y, paper.w, paper.h, paper.thin, paper.heavy, paper.thick, paper.turn, paper.stamp])]);
}

export function drawBoardMini(doc, model) {
  const node = (tag, attributes, ...children) => {
    const made = doc.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) if (value != null && value !== '') made.setAttribute(name, String(value));
    for (const child of children) if (child) made.appendChild(child);
    return made;
  };
  const { width, height, papers } = model, corner = ['rail', 'then'].includes(model.size) ? 1.5 : 2.5, { stretch } = BOARD_MINI_SIZES[model.size] || {};
  const drawn = papers.map(paper => {
    const { x, y, w, h } = paper;
    const group = { class: 'egd-mini-paper', 'data-tone': paper.tone, 'data-card': paper.card, 'data-changed': paper.changed };
    if (paper.tone === 'line') return node('g', group, node('path', { class: 'egd-mini-heavy', 'stroke-width': 1.2, d: paper.turn ? `M${x} ${tenth(y + h)}L${tenth(x + w)} ${y}` : `M${x} ${y}L${tenth(x + w)} ${tenth(y + h)}` }));
    return node('g', group,
      paper.tone === 'mark' || paper.bare ? null : node('rect', { class: 'egd-mini-shade', x, y: tenth(y + (model.size === 'rail' ? 0.8 : 1.4)), width: w, height: h, rx: corner }),
      node('rect', { class: 'egd-mini-face', x, y, width: w, height: h, rx: corner }),
      paper.picture ? node('image', { class: 'egd-mini-picture', href: paper.picture, x: tenth(x + 0.5), y: tenth(y + paper.head), width: tenth(w - 1), height: tenth(h - paper.head - 0.5), preserveAspectRatio: 'xMidYMin slice' }) : null,
      paper.thin ? node('path', { class: 'egd-mini-thin', d: paper.thin }) : null,
      paper.heavy ? node('path', { class: 'egd-mini-heavy', d: paper.heavy, 'stroke-width': paper.thick }) : null);
  });
  const folder = model.state === 'closed';
  const lip = tenth(height * 0.5), notch = tenth(Math.min(width * 0.36, 34));
  return node('svg', {
    class: 'egd-board-mini', viewBox: `0 0 ${width} ${height}`, width: stretch ? '100%' : width, height: stretch ? null : height, 'aria-hidden': 'true', focusable: 'false',
    'data-size': model.size, 'data-state': model.state, 'data-current': model.current ? 'true' : null, 'data-working': model.working ? 'true' : null,
  },
  model.state === 'paper' ? null : node('rect', { class: folder ? 'egd-mini-folder-back' : 'egd-mini-mat', x: 0.5, y: folder ? tenth(height * 0.24) : 0.5, width: tenth(width - 1), height: tenth(folder ? height * 0.76 - 0.5 : height - 1), rx: corner + 2 }),
  ...drawn,
  // The front of the folder: a low tab at the left, then the pocket the papers stand in.
  folder ? node('path', { class: 'egd-mini-folder-front', d: `M0.5 ${lip}a2 2 0 0 1 2 -2h${tenth(notch - 4)}l3 3h${tenth(width - notch - 4)}a2 2 0 0 1 2 2v${tenth(height - lip - 5.5)}a2 2 0 0 1 -2 2h${tenth(5 - width)}a2 2 0 0 1 -2 -2z` }) : null,
  // The bubble a far conversation hangs on its corner when it waits for the person, without its words.
  model.waits ? node('path', { class: 'egd-mini-waits', d: model.size === 'rail' ? `M${tenth(width - 5)} ${tenth(height - 15)}h5a4 4 0 0 1 4 4v5h-9a4 4 0 0 1 -4 -4v-1a4 4 0 0 1 4 -4z` : `M${tenth(width - 9)} ${tenth(height - 24)}h8a6 6 0 0 1 6 6v7h-14a6 6 0 0 1 -6 -6v-1a6 6 0 0 1 6 -6z` }) : null);
}

/**
 * Up and Down among things that lie side by side: the nearest one on the line below (forward) or above, and from the
 * last line on to the first. items are in reading order; in a plain column this is simply the next one.
 */
export function nextOnLine(items, at, forward = true) {
  const boxes = items.map(item => item.getBoundingClientRect()), count = items.length;
  const beside = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;
  const away = index => Math.abs(boxes[index].left - boxes[at].left);
  const line = [];
  for (let step = 1; step < count; step++) {
    const index = (at + (forward ? step : count - step)) % count;
    if (line.length ? !beside(boxes[index], boxes[line[0]]) : beside(boxes[index], boxes[at])) { if (line.length) break; continue; }
    line.push(index);
  }
  return items[line.reduce((best, index) => (away(index) < away(best) ? index : best), line[0] ?? (at + (forward ? 1 : count - 1)) % count)] || null;
}

const LINE_SHAPES = new Set(['line', 'arrow']);

// One card, one drawn shape: where it lies and what is on it.
const paperOf = ({ type, geometry, content, card = null, dx = 0, dy = 0, picture = null }) => ({
  card, type, x: finite(geometry?.x, NaN) + dx, y: finite(geometry?.y, NaN) + dy, width: finite(geometry?.width, NaN), height: finite(geometry?.height, NaN), z: finite(geometry?.zIndex),
  ...paperContent(type, content || {}, finite(geometry?.width, 320)), ...(picture ? { picture: picture.src, stamp: picture.stamp } : {}),
});
const shapeOf = ({ type, geometry, runtime, dx = 0, dy = 0 }) => ({
  type: LINE_SHAPES.has(type) ? 'line' : 'mark', x: finite(geometry?.x, NaN) + dx, y: finite(geometry?.y, NaN) + dy, width: finite(geometry?.width, NaN), height: finite(geometry?.height, NaN), z: finite(geometry?.zIndex),
  ...(LINE_SHAPES.has(type) ? { turn: (parseFloat(runtime?.y1) > parseFloat(runtime?.y2)) !== (parseFloat(runtime?.x1) > parseFloat(runtime?.x2)) } : {}),
  ...(type === 'label' ? { rows: memoRows(runtime?.text, finite(geometry?.width, 120)) } : {}),
});

/** The papers of a saved body: a Board, or the whole Desk. nameOf(id) -> what a paper is called, so the card on the Desk answers to it; without it they are nobody's. */
export function papersOfBody(body, nameOf = null) {
  const of = thing => (nameOf ? { id: thing?.id ?? null, card: nameOf(thing?.id) } : {});
  return [
    ...listOf(body?.cards).map(card => ({ ...paperOf({ type: card?.type, geometry: card?.geometry, content: card?.runtimeState }), ...of(card) })),
    ...listOf(body?.shapes).filter(shape => !shape?.cardId).map(shape => ({ ...shapeOf({ type: shape?.type, geometry: shape?.geometry, runtime: shape?.runtimeState }), ...of(shape) })),
  ];
}

/** The part of the Desk that holds all of these papers. null when there is none. */
export function papersFrame(papers) {
  const box = bounds(listOf(papers).filter(paper => [paper.x, paper.y, paper.width, paper.height].every(Number.isFinite)));
  return box.left < box.right && box.top < box.bottom ? box : null;
}

// A card on the Desk carries what it shows; a saved Board carries the same record.
function contentOfCard(card, type) {
  if (type === 'memo') return card?._memoRecord;
  if (type === 'widget') return card?._widgetRecord;
  if (type === 'browser') return { title: card?._browserState?.title };
  return {};
}

/**
 * The papers of every Board, from the Desk while it is open and from its saved body otherwise.
 * projections() -> state.boards.projections; saved() -> the Board store; geometryOf(node) and kindOf(node) read one card;
 * pictureOf(card) -> { src, stamp } or null; roomOf(card or room id) -> { talk: [{ mine, text }], boardId } or null; nowAt(boardId) -> { working?, waits? } or undefined;
 * on() -> false keeps the plain icon and the plain rows.
 */
export function createBoardMinis({ document, projections, saved, geometryOf, kindOf, pictureOf = () => null, roomOf = () => null, nowAt = () => undefined, on = () => true }) {
  const kept = new Map(); // size:boardId -> { signature, node }
  const resting = new Map(); // boardId -> { stamp, papers } of a Board that is not on the Desk
  const wordsOf = new WeakMap(); // the button of a Board -> what its row said in words

  const cardPaper = node => {
    const type = kindOf(node);
    return paperOf({ type, geometry: geometryOf(node), content: type === 'chat' ? roomOf(node) : contentOfCard(node, type), card: node.id, picture: type === 'browser' ? pictureOf(node) : null });
  };

  const lyingShape = node => shapeOf({ type: node.dataset?.shapeType, geometry: geometryOf(node), runtime: node.dataset });

  function livePapers(projection) {
    const papers = [];
    for (const member of listOf(projection?.members)) {
      const node = member?.viewId ? document.getElementById(member.viewId) : null, record = member?.record;
      const dx = finite(projection.offset?.x), dy = finite(projection.offset?.y);
      if (member?.kind === 'shape') papers.push(node ? lyingShape(node) : shapeOf({ type: record?.type, geometry: record?.geometry, runtime: record?.runtimeState, dx, dy }));
      else if (node) papers.push(cardPaper(node));
      else if (record?.geometry) papers.push(paperOf({ type: record.type, geometry: record.geometry, content: record.runtimeState, dx, dy }));
    }
    return papers;
  }

  function savedPapers(boardId, body) {
    const stamp = [body.savedAt, listOf(body.cards).length, listOf(body.shapes).length].join(':');
    const before = resting.get(boardId);
    if (before?.stamp === stamp) return before.papers;
    const papers = papersOfBody(body);
    resting.set(boardId, { stamp, papers });
    return papers;
  }

  // A Board this window knows only by name (a shared one not yet opened, say) has no picture and keeps its plain look.
  function pictures(entries, size) {
    const out = new Map();
    if (!on()) return out;
    const bodies = saved()?.agendas || {}, open = new Map(Object.values(projections() || {}).filter(Boolean).map(projection => [projection.boardId, projection]));
    for (const entry of listOf(entries)) {
      const id = entry?.id, live = open.get(id), body = bodies[id];
      if (entry?.joint || !live && !body) continue;
      out.set(id, boardMiniModel(live ? livePapers(live) : savedPapers(id, body), { size, open: !!live, current: entry.current === true, ...(entry.quiet ? {} : nowAt(id)) }));
    }
    return out;
  }

  // place: where the picture stands. An element is in one place, so a second picture of a Board has its own.
  function nodeFor(boardId, model, place = '') {
    const key = `${model.size}:${place}:${boardId}`, signature = boardMiniSignature(model), before = kept.get(key);
    if (before?.signature === signature) return before.node;
    const node = drawBoardMini(document, model);
    kept.set(key, { signature, node });
    if (kept.size > 400) for (const old of [...kept.keys()].slice(0, kept.size - 400)) kept.delete(old);
    return node;
  }

  // What a row of the search leads to: a Board, one sheet on the Desk, a conversation, or one sheet of a Board that is put away.
  function foundThing(key) {
    const [kind, id, inBoard] = String(key ?? '').split(':'), sheet = (paper, open = true) => ({ ...boardMiniModel([paper], { size: 'find', open }), ...(open ? { state: 'paper' } : {}) });
    if (kind === 'agenda') return { boardId: id, model: pictures([{ id, quiet: true }], 'find').get(id) };
    if (kind === 'card') {
      const node = document.getElementById(id);
      return node && { card: id, model: sheet(cardPaper(node)) };
    }
    if (kind === 'thread') {
      const room = roomOf(id);
      return room && { room: id, boardId: room.boardId, model: sheet(paperOf({ type: 'chat', geometry: { x: 0, y: 0, width: 360, height: 300 }, content: room })) };
    }
    const record = kind === 'history' ? listOf(saved()?.agendas?.[id]?.cards).find(card => card?.id === inBoard) : null;
    return record ? { boardId: id, model: sheet(paperOf({ type: record.type, geometry: record.geometry, content: record.runtimeState }), false) } : null;
  }

  // The rail and the list draw their rows again as a whole; the picture of an unchanged Board is the same element.
  function dress(hosts, entries, size, place) {
    const models = pictures(entries, size), byId = new Map(listOf(entries).map(entry => [entry.id, entry]));
    for (const host of hosts) {
      const boardId = host.dataset?.boardId, model = models.get(boardId);
      if (!model) continue;
      const button = place(host, nodeFor(boardId, model), byId.get(boardId));
      host.dataset.mini = model.state;
      const reason = model.waits && nowAt(boardId)?.waitingFor;
      const waiting = reason === 'question' ? '답변 대기' : reason === 'approval' ? '승인 대기' : '';
      // The small corner bubble and the moving outline need words even
      // when the pointer is elsewhere or motion is turned off.
      if (size === 'rail') {
        const words = [model.waits && (waiting || '확인 필요'), model.working && '작업 중'].filter(Boolean).join('\n');
        let status = button.querySelector('.egd-bag-work');
        if (!words) status?.remove();
        else {
          if (!status) {
            status = document.createElement('span');
            status.className = 'egd-bag-work';
            status.setAttribute('aria-hidden', 'true');
            button.append(status);
          }
          if (status.textContent !== words) status.textContent = words;
        }
      }
      const said = [model.waits && (waiting || '내 확인 있음'), model.working && 'Agent 작업 중', wordsOf.get(button) || ''].filter(Boolean).join(' · ');
      if (said) button.setAttribute('aria-description', said);
      else button.removeAttribute('aria-description');
    }
  }

  return {
    /** One sheet by itself, as it lies on the Desk now; without a card a blank one of that size. */
    sheetOf(card, { type = 'card', width = 320, height = 240, size = 'pick' } = {}) {
      const paper = card ? cardPaper(card) : paperOf({ type, geometry: { x: 0, y: 0, width, height } });
      return nodeFor(card?.id || type, { ...boardMiniModel([paper], { size, open: true }), state: 'paper' }, 'sheet');
    },
    /** Every card that lies on the Desk now, as a paper with its id. */
    deskPapers: () => Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')).map(node => ({ ...cardPaper(node), id: node.id })),
    /**
     * The small map of the Desk: every marker becomes the sheet it stands for, one over the other as they lie, and a Board carries its name to where there is
     * room for it. entities: the cards and shapes on the map; width: how wide the map is. What is no sheet (a frame, a brief) keeps its own look.
     */
    dressMap(map, entities, width) {
      if (!on() || !map?.querySelectorAll) return;
      const lying = entities.filter(node => node.nodeType === 1), above = new Map([...lying].sort((a, b) => finite(a.style.zIndex) - finite(b.style.zIndex)).map((node, order) => [node.id, { node, order }]));
      for (const marker of map.querySelectorAll('.egd-minimap-entity')) {
        const { node, order } = above.get(marker.dataset.entityId) || {};
        if (!node) continue;
        const paper = node.classList.contains('egd-canvas-shape') ? lyingShape(node) : cardPaper(node);
        const sheet = nodeFor(node.id, { ...boardMiniModel([paper], { size: 'map', open: true }), state: 'paper' }, 'map');
        if (marker.firstChild !== sheet) marker.replaceChildren(sheet);
        marker.dataset.sheet = 'true';
        marker.style.setProperty('--egd-map-z', String(order + 1));
      }
      for (const board of map.querySelectorAll('.egd-minimap-board')) board.dataset.side = parseFloat(board.style.left) > width / 2 ? 'end' : 'start';
    },
    /** The Board another thing belongs to, drawn beside it, or null. What goes on at the Board is said on the rail, not here. */
    pictureOf(boardId, place, size = 'rail') {
      const model = pictures([{ id: boardId, quiet: true }], size).get(boardId);
      return model ? nodeFor(boardId, model, place) : null;
    },
    // Called again for chips that already have a picture too: only the picture of a Board that changed is put in.
    dressRail(list, rows) {
      dress(Array.from(list?.children || []), rows, 'rail', (chip, picture) => {
        const before = chip.querySelector('.egd-board-mini, .egd-ui-icon');
        if (!before) chip.insertBefore(picture, chip.firstChild);
        else if (before !== picture) before.replaceWith(picture);
        return chip;
      });
    },
    // What the search finds is drawn as it lies on the Desk. The words that only name its kind leave the screen; what has no sheet (the web, a request) keeps its words.
    dressFound(panel, results) {
      if (!on() || !panel?.querySelectorAll) return;
      const hush = (host, words) => { const said = document.createElement('span'); said.className = 'egd-rail-search-said'; said.textContent = words; host.append(said); };
      let heading = null, bare = true, drawn = 0;
      const close = () => { if (heading && !bare) heading.dataset.shown = 'shape'; };
      for (const node of panel.querySelectorAll('.egd-rail-search-section, .egd-rail-search-result')) {
        if (node.classList.contains('egd-rail-search-section')) { close(); heading = node; bare = false; continue; }
        const found = foundThing(results[Number(node.dataset.index)]?.key);
        if (!found?.model?.papers) { bare = true; continue; }
        drawn += 1;
        node.insertBefore(nodeFor(node.dataset.key, found.model, 'found'), node.firstChild);
        node.dataset.mini = found.model.state;
        for (const name of ['card', 'room', 'boardId']) if (found[name]) node.dataset[name] = found[name];
        const title = node.querySelector('.egd-rail-search-title'), under = node.querySelector('.egd-rail-search-subtitle');
        const words = String(under?.textContent || '').split(' · '), kinds = words.filter(word => /(^|\s)(메모|위젯) 카드$/.test(word));
        if (kinds.length) { under.textContent = words.filter(word => !kinds.includes(word)).join(' · '); hush(under, ` · ${kinds.join(' · ')}`); }
        if (kinds.includes('메모 카드') && title?.textContent.startsWith('메모 · ')) { const name = title.textContent.slice(5); title.textContent = ''; hush(title, '메모 · '); title.append(name); }
      }
      close();
      if (drawn) panel.dataset.pictured = 'true';
      else delete panel.dataset.pictured;
    },
    // A row becomes the Board itself: its picture, its name, and only the facts a picture cannot say. How many and how long ago is told on a rest of the pointer, as on the rail.
    dressList(panel, entries) {
      dress(Array.from(panel?.querySelectorAll?.('.egd-agenda-switch-row') || []), entries, 'list', (row, picture, entry) => {
        const opener = row.querySelector('.egd-switcher-calm-row-open') || row, before = opener.querySelector(':scope > .egd-board-mini');
        if (before && before !== picture) before.replaceWith(picture);
        if (before) return opener;
        opener.insertBefore(picture, opener.firstChild);
        const words = row.querySelector('.egd-agenda-switch-row-meta');
        if (words) {
          wordsOf.set(opener, words.textContent);
          opener.title ||= [entry?.title, words.textContent].filter(Boolean).join(' · ');
          words.textContent = [entry?.dirty ? '저장 안 됨' : null, entry?.archived ? '보관됨' : null].filter(Boolean).join(' · ');
        }
        return opener;
      });
    },
  };
}
