// What an Agent lays on the Desk through the desk tools: where it goes, what is
// kept about it, and how it is taken back. The first half is pure (no DOM, no
// imports); createAgentDesk(deps) is the part the surface calls.
//
// - A card goes where it can be seen without covering anything, beside what it
//   is about, smaller when that is what fits and can still be read.
// - Only when nothing fits does it go out of sight. Then the person is told
//   where it is, with a button that goes there. The camera never moves by itself.
// - Every such card remembers which Agent laid it, when, and what it is about.
// - Taking back leaves whatever the person moved, wrote or used since.

const finiteRect = r => !!r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
const finiteBox = b => !!b && [b.left, b.top, b.right, b.bottom].every(Number.isFinite) && b.right > b.left && b.bottom > b.top;
const finiteSize = s => !!s && Number.isFinite(s.width) && Number.isFinite(s.height) && s.width > 0 && s.height > 0;
const rightOf = r => r.x + r.width;
const bottomOf = r => r.y + r.height;
const clamp = (value, low, high) => (high < low ? low : Math.min(high, Math.max(low, value)));
const holds = (a, b) => a.x <= b.x && a.y <= b.y && rightOf(a) >= rightOf(b) && bottomOf(a) >= bottomOf(b);

const GAP = 24; // px between cards that stand side by side
const HEAD_ROOM = 32; // px on screen between a card and the one above it: the head of a card is counted there
const TIGHT_GAP = 16; // px a memo may come down to, on every side, to stay beside what it is about
const BLOCK_LIMIT = 80;

/** Every largest empty rectangle of the area in sight that a card of size `least` fits in, `gap` clear of what is beside it and `down` of what is above or below. */
export function emptyPlaces({ safe, occupied = [], gap = GAP, down = gap, least = { width: 160, height: 100 } } = {}) {
  if (!finiteBox(safe) || !finiteSize(least) || !(gap >= 0) || !(down >= 0)) return [];
  const blocks = (Array.isArray(occupied) ? occupied : []).filter(finiteRect)
    .map(r => ({ left: r.x - gap, top: r.y - down, right: rightOf(r) + gap, bottom: bottomOf(r) + down }))
    .filter(b => b.left < safe.right && b.right > safe.left && b.top < safe.bottom && b.bottom > safe.top)
    .slice(0, BLOCK_LIMIT);
  const lefts = [...new Set([safe.left, ...blocks.map(b => b.right)])].filter(x => x >= safe.left && x + least.width <= safe.right);
  const rights = [...new Set([safe.right, ...blocks.map(b => b.left)])].filter(x => x <= safe.right && x - least.width >= safe.left);
  const found = [];
  for (const left of lefts) for (const right of rights) {
    if (right - left < least.width) continue;
    const across = blocks.filter(b => b.left < right && b.right > left).sort((a, b) => a.top - b.top);
    let top = safe.top;
    for (const b of [...across, { top: safe.bottom, bottom: safe.bottom }]) {
      const end = Math.min(b.top, safe.bottom);
      if (end - top >= least.height) found.push({ x: left, y: top, width: right - left, height: end - top });
      top = Math.max(top, b.bottom);
    }
  }
  return found.filter((a, i) => !found.some((b, j) => j !== i && holds(b, a) && (!holds(a, b) || j < i)));
}

const sideOf = (about, r) => {
  if (r.x >= rightOf(about)) return 'right';
  if (rightOf(r) <= about.x) return 'left';
  if (r.y >= bottomOf(about)) return 'below';
  return bottomOf(r) <= about.y ? 'above' : 'over';
};
const SIDES = Object.freeze(['right', 'below', 'left', 'above', 'over']); // of two places as near, the one read next comes first
const between = (a, b) => Math.hypot(Math.max(0, b.x - rightOf(a), a.x - rightOf(b)), Math.max(0, b.y - bottomOf(a), a.y - bottomOf(b)));

/**
 * The places in sight for a card of `size`, or for the largest size down to
 * `least` that fits, best first: nearest to `near`, level with its top when
 * beside it and flush with its left edge when under it. Empty when nothing in
 * sight holds it. Losing size counts for more than standing further away.
 * `head`: how far below another card. `tight`: it may come closer than usual
 * rather than go to another side or out of sight.
 */
export function placesInSight({ size, least = size, near = null, side = 'auto', safe, occupied = [], head = HEAD_ROOM, tight = false } = {}) {
  if (!finiteSize(size) || !finiteBox(safe)) return [];
  const small = { width: Math.min(size.width, finiteSize(least) ? least.width : size.width), height: Math.min(size.height, finiteSize(least) ? least.height : size.height) };
  const about = finiteRect(near) ? near : null;
  const middle = about ? { x: about.x + about.width / 2, y: about.y + about.height / 2 } : { x: (safe.left + safe.right) / 2, y: (safe.top + safe.bottom) / 2 };
  const ways = [{ gap: GAP, down: head, cost: 0 }, ...(tight ? [{ gap: TIGHT_GAP, down: TIGHT_GAP, cost: 60 }] : [])];
  return ways.flatMap(({ gap, down, cost }) => emptyPlaces({ safe, occupied, gap, down, least: small }).map(room => {
    const width = Math.floor(Math.min(size.width, room.width)), height = Math.floor(Math.min(size.height, room.height));
    const under = about && (room.y >= bottomOf(about) || bottomOf(room) <= about.y);
    const beside = about && !under && (room.x >= rightOf(about) || rightOf(room) <= about.x);
    const aim = { x: under ? about.x : beside ? (room.x >= rightOf(about) ? rightOf(about) + GAP : about.x - GAP - width) : middle.x - width / 2,
      y: beside ? about.y : under ? (room.y >= bottomOf(about) ? bottomOf(about) + head : about.y - head - height) : middle.y - height / 2 };
    const x = Math.round(clamp(aim.x, Math.ceil(room.x), Math.floor(rightOf(room) - width)));
    const y = Math.round(clamp(aim.y, Math.ceil(room.y), Math.floor(bottomOf(room) - height)));
    const rect = { x, y, width, height };
    const lost = (1 - width / size.width) + (1 - height / size.height);
    const away = about ? between(about, rect) : Math.hypot(x + width / 2 - middle.x, y + height / 2 - middle.y) / 4;
    const stands = about ? sideOf(about, rect) : '';
    const turned = !about ? 0 : side === 'auto' ? SIDES.indexOf(stands) * 4 : stands !== side ? 240 : 0;
    return { cost: cost + lost * 900 + away + turned, place: { ...rect, room, inView: true, ...(about ? { side: stands } : {}) } };
  })).sort((a, b) => a.cost - b.cost).map(item => item.place);
}
export const placeInSight = (options) => placesInSight(options)[0] || null;

/** Several cards laid by one request stand together: in a row, in a column or in two rows, whichever is seen best. */
export function placeSetInSight({ sizes = [], leasts = sizes, head = HEAD_ROOM, ...ask } = {}) {
  const rest = { ...ask, head };
  const count = sizes.length;
  if (!count || !sizes.every(finiteSize)) return null;
  if (count === 1) {
    const one = placeInSight({ ...rest, size: sizes[0], least: leasts[0] });
    return one ? [one] : null;
  }
  const widest = key => Math.max(...sizes.map(s => s[key])), least = key => Math.max(...leasts.map((s, i) => Math.min(s[key], sizes[i][key])));
  const shapes = [...new Set([count, Math.ceil(count / 2), 1])].map(columns => ({ columns, rows: Math.ceil(count / columns) }));
  const whole = (cell, shape) => ({ width: cell.width * shape.columns + GAP * (shape.columns - 1), height: cell.height * shape.rows + head * (shape.rows - 1) });
  let best = null;
  for (const shape of shapes) {
    const size = whole({ width: widest('width'), height: widest('height') }, shape);
    const place = placeInSight({ ...rest, size, least: whole({ width: least('width'), height: least('height') }, shape) });
    if (!place) continue;
    const lost = (1 - place.width / size.width) + (1 - place.height / size.height);
    if (!best || lost < best.lost - 0.02) best = { lost, place, shape };
  }
  return best ? splitPlace(best.place, best.shape, sizes, head) : null;
}

function splitPlace(place, shape, sizes, head) {
  const width = Math.floor((place.width - GAP * (shape.columns - 1)) / shape.columns), height = Math.floor((place.height - head * (shape.rows - 1)) / shape.rows);
  return sizes.map((size, i) => {
    const room = { x: place.x + (i % shape.columns) * (width + GAP), y: place.y + Math.floor(i / shape.columns) * (height + head), width, height };
    return { x: room.x, y: room.y, width: Math.min(width, size.width), height: Math.min(height, size.height), room, inView: place.inView };
  });
}

/** The box around several rects, or null. */
export function around(rects = []) {
  const all = rects.filter(finiteRect);
  if (!all.length) return null;
  const x = Math.min(...all.map(r => r.x)), y = Math.min(...all.map(r => r.y));
  return { x, y, width: Math.max(...all.map(rightOf)) - x, height: Math.max(...all.map(bottomOf)) - y };
}

/**
 * Nothing in sight holds them: laid out as on an empty screen, so that one look
 * shows all of them, and put as a whole in the closest empty place. Never on
 * top of a card. `spot` is SurfaceState.nearestFreeCanvasSpot.
 */
export function placeOutOfSight({ sizes = [], leasts = sizes, near = null, side = 'auto', safe, occupied = [], head = HEAD_ROOM, spot } = {}) {
  if (!sizes.length || !sizes.every(finiteSize) || !finiteBox(safe) || typeof spot !== 'function') return null;
  const screen = { left: 0, top: 0, right: safe.right - safe.left, bottom: safe.bottom - safe.top };
  const one = { width: Math.max(...sizes.map(s => s.width)), height: Math.max(...sizes.map(s => s.height)) };
  const set = placeSetInSight({ sizes, leasts, head, safe: screen })
    || splitPlace({ x: 0, y: 0, width: one.width * sizes.length + GAP * (sizes.length - 1), height: one.height }, { columns: sizes.length, rows: 1 }, sizes, head);
  const box = around(set), about = finiteRect(near) ? near : null;
  const target = !about ? { x: (safe.left + safe.right - box.width) / 2, y: (safe.top + safe.bottom - box.height) / 2 }
    : side === 'left' ? { x: about.x - GAP - box.width, y: about.y } : side === 'below' ? { x: about.x, y: bottomOf(about) + head }
      : side === 'above' ? { x: about.x, y: about.y - head - box.height } : { x: rightOf(about) + GAP, y: about.y };
  const at = spot({ width: box.width, height: box.height, target: { x: Math.round(target.x), y: Math.round(target.y) }, gap: GAP, reach: { width: screen.right, height: screen.bottom },
    occupied: occupied.filter(finiteRect).map(r => ({ ...r, y: r.y - (head - GAP), height: r.height + 2 * (head - GAP) })) }); // `spot` keeps one gap on every side
  if (!at) return null;
  return set.map(p => {
    const rect = { x: Math.round(at.x + p.x - box.x), y: Math.round(at.y + p.y - box.y), width: p.width, height: p.height };
    return { ...rect, room: { ...rect }, inView: false };
  });
}

/** Is the card seen whole, in part or not at all, and which way is it from what the person sees. */
export function whereSeen(rect, safe) {
  if (!finiteRect(rect) || !finiteBox(safe)) return null;
  const width = Math.max(0, Math.min(rightOf(rect), safe.right) - Math.max(rect.x, safe.left));
  const height = Math.max(0, Math.min(bottomOf(rect), safe.bottom) - Math.max(rect.y, safe.top));
  const seen = (width * height) / (rect.width * rect.height);
  if (seen >= 0.97) return { inView: true };
  const over = [['오른쪽', rightOf(rect) - safe.right], ['왼쪽', safe.left - rect.x], ['아래쪽', bottomOf(rect) - safe.bottom], ['위쪽', safe.top - rect.y]];
  over.sort((a, b) => b[1] - a[1]);
  return { inView: false, side: over[0][0], ...(seen > 0.03 ? { seenPart: Math.round(seen * 100) / 100 } : {}) };
}

/** What is in sight after the camera has gone to `rect` the shortest way (SurfaceState.revealRectPan). */
export function sightAt(rect, safe) {
  const step = (from, size, low, high) => (size > high - low || from < low ? from - low : Math.max(0, from + size - high));
  const x = step(rect.x, rect.width, safe.left, safe.right), y = step(rect.y, rect.height, safe.top, safe.bottom);
  return { left: safe.left + x, right: safe.right + x, top: safe.top + y, bottom: safe.bottom + y };
}

/** The cards a card lies on: shares of 5% and more of the covered card, largest first. */
export function coveredBy(rect, others = []) {
  if (!finiteRect(rect)) return [];
  return others.filter(o => finiteRect(o?.rect)).map(o => {
    const width = Math.min(rightOf(rect), rightOf(o.rect)) - Math.max(rect.x, o.rect.x);
    const height = Math.min(bottomOf(rect), bottomOf(o.rect)) - Math.max(rect.y, o.rect.y);
    return { id: o.id, title: o.title, part: width > 0 && height > 0 ? (width * height) / (o.rect.width * o.rect.height) : 0 };
  }).filter(o => o.part >= 0.05).sort((a, b) => b.part - a.part);
}

const MEMO_LEAST = Object.freeze({ width: 240, height: 160 }); // the sheet is never drawn smaller
const MEMO_TALLEST = 420;
/** A memo the size its words need, so nothing has to be scrolled. `asked`: the size a request named; `tied`: it hangs on a card, whose name takes a row of its head. */
export function memoSizeFor(text, { asked = null, tied = false } = {}) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const wide = line => [...line].reduce((sum, ch) => sum + (ch.codePointAt(0) > 0x2e7f ? 14 : 7.6), 0);
  const longest = Math.max(0, ...lines.map(wide)), total = lines.reduce((sum, line) => sum + wide(line), 0);
  const width = Math.round(Math.max(MEMO_LEAST.width, asked?.width > 0 ? asked.width : Math.max(total > 1400 ? 320 : 0, Math.min(longest + 40, total > 700 ? 300 : 260))));
  const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(wide(line) / (width - 40))), 0);
  const height = Math.min(MEMO_TALLEST, rows * 19 + (tied ? 126 : 90));
  return { width, height: Math.round(Math.max(MEMO_LEAST.height, height, asked?.height > 0 ? asked.height : 0)) };
}
/** Other sheets the same words fit on, for when the usual one finds no room in sight: wider and lower, or narrower. */
export function memoShapes(text, { tied = false } = {}) {
  const usual = memoSizeFor(text, { tied });
  return [340, 240, 420, 480].map(width => memoSizeFor(text, { asked: { width }, tied }))
    .filter(size => (size.width > usual.width ? size.height < usual.height : size.width < usual.width && size.height < MEMO_TALLEST));
}

// ── What is kept about a card an Agent laid ──

const AGENT_NAMES = Object.freeze({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' });
/** The name the person knows the Agent by, from the name its program gives. */
export function agentName(raw) {
  const name = typeof raw === 'string' ? raw.toLowerCase() : '';
  for (const key of Object.keys(AGENT_NAMES)) if (name.includes(key)) return AGENT_NAMES[key];
  return 'AI';
}

const inOrder = value => (!value || typeof value !== 'object' ? value : Array.isArray(value) ? value.map(inOrder)
  : Object.fromEntries(Object.keys(value).sort().map(key => [key, inOrder(value[key])])));
/** A short stamp of a state, to tell later whether it is still the same. */
export function stamp(value) {
  const text = JSON.stringify(inOrder(value)) ?? '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(36);
}

const STAMP = /^[0-9a-z]{1,8}$/;
const RUN = /^[0-9a-z]{4,16}$/;
const CARD_ID = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$/;
const STAMPS_KEPT = 8; // a state leaves up to two
const stamps = raw => (Array.isArray(raw) ? raw : []).filter(item => typeof item === 'string' && STAMP.test(item)).slice(-STAMPS_KEPT);
const ids = raw => (Array.isArray(raw) ? raw : []).filter(id => typeof id === 'string' && CARD_ID.test(id)).slice(0, 8);
/**
 * What is kept on a card an Agent laid. place and words: stamps of every state
 * the Agent itself left it in, so undoing one of its steps is no change by the
 * person. lines and frames: those an Agent drew to it, or put it in. Anything
 * else in a saved card than what this module writes is dropped.
 */
export function normalizeAgentMark(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const drawn = list => (Array.isArray(list) ? list : []).filter(id => typeof id === 'string' && id.length <= 240).slice(-16);
  const place = stamps(raw.place), words = stamps(raw.words), near = ids(raw.near), lines = drawn(raw.lines);
  if (!Number.isSafeInteger(raw.at) || raw.at <= 0 || !place.length || !words.length) return null;
  const why = typeof raw.why === 'string' ? raw.why.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  return { by: agentName(raw.by), ...(typeof raw.run === 'string' && RUN.test(raw.run) ? { run: raw.run } : {}), at: raw.at, place, words,
    // Older marks covered both new cards and cards reopened from history.
    ...(['new', 'reopened'].includes(raw.placement) ? { placement: raw.placement } : {}),
    ...(why ? { why } : {}), ...(near.length ? { near } : {}), ...(lines.length ? { lines } : {}), ...(Array.isArray(raw.frames) ? { frames: drawn(raw.frames) } : {}) };
}

/** Local time as a person reads it: '오늘 14:05', '어제 18:20', '12월 24일 09:10'. */
export function whenSaid(at, now = Date.now()) {
  const then = new Date(at), today = new Date(now);
  const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(today) - day(then)) / 86400000);
  const clock = `${String(then.getHours()).padStart(2, '0')}:${String(then.getMinutes()).padStart(2, '0')}`;
  return `${days === 0 ? '오늘' : days === 1 ? '어제' : `${then.getMonth() + 1}월 ${then.getDate()}일`} ${clock}`;
}

export const KEPT = Object.freeze({
  moved: '사용자가 옮겼어요',
  changed: '사용자가 고쳤어요',
  unsure: '사용자가 고쳤을 수 있어요',
  busy: '사용자가 지금 쓰고 있어요',
  used: '사용자가 써 본 카드예요',
  linked: '사용자가 이은 선이 있어요',
  relined: '사용자가 고친 선이 이어져 있어요',
  named: '이미 이어진 선이고, 사용자가 지은 이름일 수 있어 그대로 두었어요',
  board: '사용자가 보드에 넣은 카드예요',
  boardLine: '사용자가 보드에 넣은 카드들의 선이에요',
  boardFrame: '사용자가 보드에 넣은 카드들의 묶음이에요',
  grouped: '사용자가 묶음에 넣은 카드예요',
  groupedMaybe: '사용자가 묶음에 넣었을 수 있어요', // laid before it was kept who put a card in a frame
  line: '사용자가 고친 선이에요',
  frame: '사용자가 이름을 짓거나 카드를 더 넣은 묶음이에요',
  drawing: '사용자가 옮기거나 글을 적은 강조예요',
  person: '사용자가 놓은 카드예요',
  missing: '이 책상에 없는 카드예요',
  unkept: '지난 책상에서 이 카드를 찾지 못했어요',
  unopened: '저장된 그대로 열지 못했어요',
  unlisted: '이 폴더 카드의 목록에 보이지 않아요',
  shut: '목록에 있지만 지금은 열리지 않아요. 지워졌거나 폴더 연결이 끊겼을 수 있어요',
});

// ── The part the surface calls ──

// Tools that float over the Desk. A card would be under them, so their ground counts as taken while there is other ground.
const TOOL_IDS = Object.freeze(['egd-desk-minimap', 'egd-canvas-design-bar', 'egd-zoom-indicator', 'egd-preset-bag', 'egd-storyline-hud', 'egd-canvas-return']);
const EDGE_IDS = Object.freeze(['egd-desk-rail', 'egd-dock', 'egd-side-dock']); // what is in sight ends at these: only a card laid outside it could come to lie half under one
const CARD_BAR = 32; // screen px of the bar that stands above a card in the older look
const CUT = 2; // px of overflow that is only rounding
const SPARE = 12; // px left under the words of a card made smaller, or higher, than it asked for: at another zoom they take a little more
const BOARD_ASK = 30; // px of '○○에 넣을까요?', which comes up under the head of a card laid on a saved Board
const FILES_SHOWN = 40;
const STOPPED_MS = 350; // the view has come to rest: only then is it asked what the person sees
const same = (a, b) => ['x', 'y', 'width', 'height'].every(key => Math.abs((a?.[key] ?? NaN) - (b?.[key] ?? NaN)) <= 1);
const hasPoint = g => Number.isFinite(g?.x) && Number.isFinite(g?.y);

/**
 * deps: the window's document, window and state, and the surface functions named
 * below. Nothing here holds a card back from the person: every change goes
 * through the same functions as a press on the Desk.
 */
export function createAgentDesk(deps) {
  const { document, window, state, geometry, setGeometry, safeWorld, toWorld, spot, frames, viewSize, titleOf, kindOf, isCard, isLarge, MemoState, el } = deps;
  // A disk may give the letters of a Korean name taken apart. The Agent reads them together and writes them so.
  const composed = text => String(text ?? '').normalize('NFC'), clean = (text, about) => composed(deps.clean(text, about));
  // What an Agent drew between cards, and around them, by id. One that is taken away keeps its place here: undo brings it back by that id.
  const drawnLines = new Map();
  const drawnFrames = new Map(), framedBy = frame => { const drawn = drawnFrames.get(frame?.frameId); return drawn && drawn.made === frame.createdAt ? drawn : null; }; // a frame the person makes later may get that id
  const drawnShapes = new Map(); // and on the Desk itself
  const zoom = () => Math.max(0.001, state.zoomTarget || state.zoom || 1);
  const byId = id => (typeof id === 'string' && id ? document.getElementById(id) : null);
  const inDock = node => node.classList.contains('egd-side-dock-card') || node.dataset?.sideDockPinned === 'true';
  const shown = node => !node.hidden && !node.dataset?.closeState && node.dataset?.egdEntityFrameHidden !== 'true' && !inDock(node);
  const laidOut = selector => [...document.querySelectorAll(`#egd-canvas-layer > ${selector}`)].filter(shown);
  const cards = () => laidOut('.egd-canvas-card');
  // Folded away in a frame, a card is out of sight and still has its place there.
  const foldedAway = () => [...document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')].filter(node => node.dataset?.egdEntityFrameHidden === 'true' && !node.dataset.closeState && !inDock(node));
  const boxOf = node => {
    const { x, y, width, height } = geometry(node), folded = node.classList.contains('egd-card-collapsed');
    return { x, y, width: (folded && node.offsetWidth) || width, height: (folded && node.offsetHeight) || height };
  };
  const barAbove = () => {
    const root = document.documentElement;
    if (root.getAttribute('data-egd-card-chrome-layer') !== '1' || root.getAttribute('data-egd-edge-context-bar') === '1') return 0;
    return Math.ceil((CARD_BAR * Math.min(1, zoom())) / zoom());
  };
  // Seen from far away the head of a card takes more of the Desk. A bar that stands above the cards is counted with each of them already.
  const headRoom = () => Math.max(GAP, Math.ceil(HEAD_ROOM / Math.min(1, zoom())) - barAbove());
  const boxesOf = ids => [...ids.map(id => document.getElementById(id)), ...document.querySelectorAll('.egd-reopen-chip')].filter(node => {
    if (!node || node.hidden) return false;
    const look = window.getComputedStyle(node);
    return look.display !== 'none' && look.visibility === 'visible' && Number(look.opacity) > 0.05;
  }).map(node => {
    const r = node.getBoundingClientRect(), at = toWorld(r.left, r.top);
    return { x: at.x, y: at.y, width: r.width / zoom(), height: r.height / zoom() };
  });

  // ── Where ──

  // What a card must stay clear of, strictest first: the floating tools, then the frame around what it is about, then the drawings give way before it has to go out of sight.
  // Any other frame is a group it is no part of, so it never lies on one.
  function grounds(except = [], near = []) {
    const bar = barAbove(), skip = new Set(except);
    const own = [...cards(), ...foldedAway()].filter(node => !skip.has(node)).map(node => { const r = boxOf(node); return { ...r, y: r.y - bar, height: r.height + bar }; });
    const drawn = laidOut('.egd-canvas-shape').map(boxOf), tools = boxesOf(TOOL_IDS), framed = frames();
    const groups = framed.map(frame => frame.whole || frame.rect), others = groups.filter((_, i) => !memberIds(framed[i].id).some(id => near.includes(id)));
    return [[...own, ...drawn, ...groups, ...tools], [...own, ...drawn, ...groups], [...own, ...drawn, ...others], [...own, ...others]];
  }
  // What a request is about: cards, or frames around cards.
  const aboutBox = id => { const card = byId(id); return isCard(card) ? (shown(card) ? boxOf(card) : null) : frames().find(frame => frame.id === id)?.rect || null; };
  const aboutOf = near => around((near || []).map(aboutBox).filter(Boolean));
  const known = list => [...new Set(Array.isArray(list) ? list : [])].filter(id => isCard(byId(id)) || frames().some(frame => frame.id === id));
  /** Of the ids an Agent named, those of nothing on this Desk. */
  const absent = list => (Array.isArray(list) ? list : []).filter((id, i, all) => typeof id === 'string' && id && all.indexOf(id) === i && !known([id]).length);
  // What it is about is itself out of sight: the card belongs beside it, not where the person happens to look.
  const awayFrom = (about, safe) => { const seen = about && whereSeen(about, safe); return !!seen && !seen.inView && !(seen.seenPart > 0.2); };
  const lower = (p, bar) => ({ ...p, y: p.y + bar, height: p.height - bar, room: { ...p.room, y: p.room.y + bar, height: p.room.height - bar } });

  /** Places for the cards of one request, or null. `inView` says whether the person sees them there. `others`: shapes they can take instead, `coming`: where the rest of the request goes, `tight`: memos, which may stand a little closer. */
  function place({ sizes, leasts = sizes, others = [], near = [], side = 'auto', except = [], coming = [], tight = false }) {
    const safe = safeWorld(), bar = barAbove(), tall = s => ({ width: s.width, height: s.height + bar });
    const about = aboutOf(near), ask = { sizes: sizes.map(tall), leasts: leasts.map(tall), near: about, side, safe, tight, head: headRoom() };
    const soon = coming.map(r => ({ ...r, y: r.y - bar, height: r.height + bar })), taken = grounds(except, near).map(list => [...list, ...soon]);
    const shapes = [ask, ...others.map(other => ({ ...ask, sizes: other.sizes.map(tall), leasts: other.leasts.map(tall) }))];
    if (!awayFrom(about, safe)) for (const occupied of taken) for (const shape of shapes) {
      const found = placeSetInSight({ ...shape, occupied });
      if (found) return found.map(p => lower(p, bar));
    }
    // About nothing in particular, it joins the last one the person has yet to look at: one look then shows both.
    const waiting = !about && told?.show.isConnected ? aboutBox(told.ids.at(-1)) : null;
    return placeOutOfSight({ ...ask, near: about || waiting, occupied: [...taken[0], ...boxesOf(EDGE_IDS)], spot })?.map(p => lower(p, bar)) || null;
  }

  // How much of what is in a card is cut off right now.
  function cutOff(card) {
    const paper = card.querySelector('.egd-widget-card-body, .egd-memo-text');
    if (!paper || !(paper.clientHeight > 0)) return { width: 0, height: 0 };
    const inner = paper.matches('textarea') ? [] : [...paper.querySelectorAll('*')].filter(node => node.clientHeight > 0 && ['auto', 'scroll', 'hidden', 'clip'].includes(window.getComputedStyle(node).overflowY));
    const over = key => Math.max(0, ...[paper, ...inner].map(node => node[`scroll${key}`] - node[`client${key}`]));
    return { width: over('Width'), height: over('Height') };
  }
  // Grows the card inside the empty room it stands in until nothing in it is cut. False when the room is too small for that. `size`: what it asked for, which has room to spare.
  function fit(card, at, size, widest = at.width) {
    const { room } = at, right = Math.min(room.width, Math.max(at.width, widest)), strip = state.boards?.activeProjectionId ? BOARD_ASK : 0;
    const set = (width, height) => setGeometry(card, { x: clamp(at.x, room.x, rightOf(room) - width), y: clamp(at.y, room.y, bottomOf(room) - height), width, height });
    for (const width of [...new Set([at.width, Math.round((at.width + right) / 2), Math.floor(right)])]) {
      let height = Math.floor(Math.min(at.height, room.height));
      for (let turn = 0; turn < 6; turn += 1) {
        const spare = strip + (Math.abs(width - size.width) <= 1 && Math.abs(height - size.height) <= 1 ? 0 : SPARE);
        set(width, height - spare);
        const over = cutOff(card);
        if (over.height <= CUT && over.width <= CUT) { if (spare) set(width, height); return true; }
        if (over.height <= CUT || height >= Math.floor(room.height)) break;
        height = Math.floor(Math.min(room.height, height + Math.ceil(over.height) + 1));
      }
    }
    return false;
  }
  /** A card already made is put where all of it can be read: in sight when any empty place there holds it, else whole in the closest place outside. */
  function settle(card, { size, least = size, near = [], side = 'auto' }) {
    const safe = safeWorld(), bar = barAbove(), tall = s => ({ width: s.width, height: s.height + bar });
    const about = aboutOf(near), taken = grounds([card], near), widest = Math.max(size.width, 900);
    if (!awayFrom(about, safe)) for (const occupied of taken) {
      for (const at of placesInSight({ size: tall(size), least: tall(least), near: about, side, safe, occupied, head: headRoom() }).slice(0, 5)) if (fit(card, lower(at, bar), size, widest)) return true;
    }
    const free = { ...geometry(card), width: size.width, height: size.height };
    fit(card, { ...free, room: { x: free.x, y: free.y, width: Math.max(size.width, 1180), height: 2000 } }, size, size.width);
    const whole = geometry(card), [at] = place({ sizes: [{ width: whole.width, height: whole.height }], near, side, except: [card] }) || [];
    if (at) setGeometry(card, { x: at.x, y: at.y, width: whole.width, height: whole.height });
    return at?.inView === true;
  }

  // ── What is kept about a card an Agent laid ──

  const placeOf = (card, rect = null, anchor = card._memoRecord?.anchor) => {
    if (anchor?.kind === 'card') return [anchor.cardId, anchor.x, anchor.y, anchor.offset?.x ?? 0, anchor.offset?.y ?? 0]; // it goes where its card goes
    const { x, y, width, height } = rect || geometry(card);
    // The map fits its own width, a memo opens and closes, and a folded card has another box: their size says nothing about the person.
    return card._memoRecord || kindOf(card) === 'ontology' || card.classList.contains('egd-card-collapsed') ? [x, y] : [x, y, width, height];
  };
  const wordsOf = card => {
    const memo = card._memoRecord, view = card._fileView?.snapshot?.();
    if (memo) return [card.querySelector('textarea')?.value ?? memo.text, memo.resolved === true, memo.replies?.length || 0, memo.asks?.length || 0];
    if (card._widgetRecord) { const { updatedAt, createdAt, ...words } = card._widgetRecord; return words; }
    if (view) return [view.dirty === true, view.originalDirty === true];
    return card._ontologyProductFocus?.() || null;
  };
  const placeStamps = card => (card.classList.contains('egd-card-collapsed') || card._memoRecord || kindOf(card) === 'ontology' ? [stamp(placeOf(card))]
    : [stamp(placeOf(card)), stamp(placeOf(card).slice(0, 2))]); // the second is for later, when it may be folded
  const add = (list, more) => [...new Set([...list, ...more])].slice(-STAMPS_KEPT);
  const frameOf = card => state.entityFrames?.getFrameForCard?.(card.id) || null;
  function keepMark(card, kept) {
    card._agentMark = kept;
    // With the edge context bar the visible title belongs to the card itself.
    // Keep the name and the placement separate for search, renaming and restore.
    const identity = card.querySelector?.('.egd-desk-window-titlebar > .egd-desk-window-identity');
    if (identity) {
      const origin = identity.parentNode.querySelector('.egd-card-origin');
      if (kept?.placement !== 'new') origin?.remove();
      else if (!origin) identity.after(el('span', { class: 'egd-card-origin' }, 'AI가 놓음'));
    }
    state.cardChromeLayer?.scheduleSync?.();
  }
  function mark(card, { agent = null, why = '', near = [], reopened = false } = {}) {
    if (!card?.classList) return null;
    keepMark(card, normalizeAgentMark({ by: agent?.name, run: agent?.run, at: Date.now(), place: placeStamps(card), words: [stamp(wordsOf(card))],
      placement: reopened ? 'reopened' : 'new',
      why: clean(why || ''), near: known(near).filter(id => id !== card.id), frames: [frameOf(card)?.frameId] }));
    return card._agentMark;
  }
  /** Is the card still where, and does it still say what, an Agent left? */
  const asLeft = card => ({ place: !!card?._agentMark?.place.includes(stamp(placeOf(card))), words: !!card?._agentMark?.words.includes(stamp(wordsOf(card))) });
  // The Agent changed its own card. What it leaves is its own again, except what the person had changed before that (`was`: asLeft before the change).
  function remark(card, was, { why, near } = {}) {
    const kept = card?._agentMark;
    if (was.words === false) card._agentToldWords = stamp(wordsOf(card)); // it has just written them itself
    if (!kept) return;
    card._agentMark = normalizeAgentMark({ ...kept, ...(was.place ? { place: add(kept.place, placeStamps(card)) } : {}), ...(was.words ? { words: add(kept.words, [stamp(wordsOf(card))]) } : {}),
      ...(why ? { why: clean(why) } : {}), ...(near?.length ? { near } : {}) });
  }
  /** What the person answered on a card that asks for leave, or ''. The question is not put to them again on that card. */
  function answered(card) {
    const asked = card?._widgetRecord;
    if (asked?.widgetType !== 'approval' || !['approved', 'cancelled'].includes(asked.status) || !Number.isFinite(asked.decidedAt) || asLeft(card).words) return '';
    return `사용자가 이미 ${asked.status === 'approved' ? '승인' : asked.rejectMode || String(asked.cancelLabel || '').includes('반려') ? '반려' : '취소'}했어요`;
  }
  /** Why an Agent leaves the words of this card as they are, or null when they are its own. Where the person put the card is no reason. */
  function wordsHeld(card, locked = null) {
    const kept = card._agentMark;
    if (!kept) return KEPT.person;
    return locked?.(card) || isLarge(card) ? KEPT.busy : kept.words.includes(stamp(wordsOf(card))) ? null : KEPT.changed;
  }
  /**
   * An Agent writes a table whole, from what it remembers. What the person changed in it since is not in that: why, or false. `named`: the Agent said
   * which card it means, and is told once to read it; what it sends next is taken. A guess at this card never is.
   */
  function unread(card, named) {
    if (!card?._widgetRecord || asLeft(card).words) return false;
    if (answered(card)) return answered(card);
    const now = stamp(wordsOf(card)), told = named && card._agentToldWords === now;
    if (named) card._agentToldWords = now;
    return told ? false : card._agentMark ? KEPT.changed : KEPT.unsure;
  }
  /** Where a widget goes when the Agent named no card. `decide(passed)`: the best without those. Its own that fits is written again before another is laid beside one the person changed. */
  function ownGuess(decide) {
    const first = decide([]), passed = [];
    for (let now = first; now?.action === 'update-existing'; now = decide([...passed])) {
      const id = now.updateCardId || now.updateExistingCandidate?.cardId;
      if (!unread(byId(id), false)) return now;
      if (passed.includes(id)) break;
      passed.push(id);
    }
    return first;
  }
  /** Of the changes a check proposes, those to cards the Agent may change: not the person's, nor what the person changed since. */
  const ownOnly = list => (Array.isArray(list) ? list : []).filter(item => [item?.cardId, ...(Array.isArray(item?.cardIds) ? item.cardIds : [])].filter(Boolean)
    .every(id => byId(id) && !touched(byId(id))));
  /** The memo a request means by "the one that is there already", or ''. */
  const memoNamed = intent => (intent?.relation !== 'update-existing' ? ''
    : [intent.updateExistingCandidate, ...(Array.isArray(intent.anchorIds) ? intent.anchorIds : [])].find(id => byId(id)?._memoRecord) || '');
  const field = card => (card?._agentMark ? { agentMark: card._agentMark } : {});
  function restore(card, record) {
    const kept = normalizeAgentMark(record?.agentMark);
    if (kept && card && !card._savedBoardMember) keepMark(card, kept);
  }

  /** After an arrange step: whose cards it moved. A card of the person's keeps the place it had, for taking back. */
  function noteMoves(items, ties, agent) {
    for (const { id, before, after } of items) {
      const card = byId(id), kept = card?._agentMark;
      if (!card || same(before, after)) continue;
      if (kept) { if (kept.place.includes(stamp(placeOf(card, before, ties?.get?.(id)?.anchor)))) remark(card, { place: true }); continue; }
      const last = card._agentMoved, first = last && same(last.to, before) ? last : { from: before, tie: ties?.get?.(id) };
      card._agentMoved = { from: first.from, tie: first.tie, to: after, run: agent?.run || null };
    }
  }
  const lineWords = line => stamp([line.from, line.to, line.label || '', line.state || 'idle', line.direction || 'forward', line.kind || 'causal']);
  const asDrawn = line => { const drawn = drawnLines.get(line?.id); return drawn?.words === lineWords(line || {}) ? drawn : null; };
  const asFramed = frame => { const drawn = framedBy(frame); return drawn?.label === frame?.label && (frame?.cardIds || []).every(id => drawn.members.includes(id)) ? drawn : null; };
  const shapeLeft = shape => stamp([boxOf(shape), shape._labelText || '']);
  const noteShape = (shape, agent) => { if (shape) drawnShapes.set(shape.id, { run: agent?.run || null, left: shapeLeft(shape) }); };
  const asShaped = shape => { const drawn = drawnShapes.get(shape?.id); return drawn && drawn.left === shapeLeft(shape) ? drawn : null; };
  // Unified user-touched checks across cards, lines, frames, drawings, canvas groups and Boards.
  const cardBoard = card => card?.dataset?.projectionId || '';
  const boardOfCard = id => cardBoard(byId(id));
  const boardOfFrame = frame => {
    const ids = Array.isArray(frame?.cardIds) ? frame.cardIds : [];
    const first = ids.length ? boardOfCard(ids[0]) : '';
    return first && ids.every(id => boardOfCard(id) === first) ? first : '';
  };
  const boardOfEnd = end => (end?.kind === 'frame' ? boardOfFrame(state.entityFrames?.getFrame?.(end.id)) : boardOfCard(end?.id));
  const inCanvasGroup = id => Array.isArray(state.canvasGroups) && state.canvasGroups.some(group => Array.isArray(group?.viewIds) && group.viewIds.includes(id));
  const endsOn = (line, kind, id) => [line?.from, line?.to].some(end => (kind === 'frame' ? end?.kind === 'frame' : end?.kind !== 'frame') && end?.id === id);
  const linesOn = (kind, id, list = null) => (list || state.canvasConnectors?.list?.({ targetKind: kind, targetId: id }) || []).filter(line => endsOn(line, kind, id));
  function attachedLineTouched(kind, id, knownLines = null, list = null) {
    const attached = linesOn(kind, id, list);
    if (attached.some(line => !drawnLines.has(line.id) && !knownLines?.includes(line.id))) return KEPT.linked;
    return attached.some(line => drawnLines.has(line.id) && !asDrawn(line)) ? KEPT.relined : null;
  }
  function touched(card, locked = null) {
    const kept = card._agentMark;
    if (!kept) return KEPT.person;
    if (locked?.(card) || isLarge(card) || card.dataset?.egdAgentControl === 'operating' || card._egdWriting?.()) return KEPT.busy; // an answer not sent yet is kept nowhere else
    if (card._personUsedPage === true) return KEPT.used;
    if (!kept.words.includes(stamp(wordsOf(card)))) return kindOf(card) === 'ontology' ? KEPT.used : answered(card) || KEPT.changed;
    if (inDock(card) || !kept.place.includes(stamp(placeOf(card)))) return KEPT.moved;
    if (cardBoard(card)) return KEPT.board; // only the person puts a card on a Board
    if (inCanvasGroup(card.id)) return KEPT.grouped; // only the person makes a canvas group
    const frame = frameOf(card);
    if (frame && !kept.frames?.includes(frame.frameId) && !framedBy(frame)?.members.includes(card.id)) return kept.frames ? KEPT.grouped : KEPT.groupedMaybe;
    return attachedLineTouched('card', card.id, kept.lines);
  }
  function lineTouched(line) {
    if (!line || !drawnLines.has(line.id)) return KEPT.linked;
    if (!asDrawn(line)) return KEPT.line;
    return boardOfEnd(line.from) && boardOfEnd(line.to) ? KEPT.boardLine : null;
  }
  function frameTouched(frame, list = null) {
    if (!frame || !framedBy(frame)) return KEPT.person;
    if (!asFramed(frame)) return KEPT.frame;
    if (boardOfFrame(frame)) return KEPT.boardFrame;
    return attachedLineTouched('frame', frame.frameId, null, list);
  }
  const shapeTouched = shape => (!shape || !drawnShapes.has(shape.id) ? KEPT.person : asShaped(shape) ? null : KEPT.drawing);

  // A line the person drew, or changed since, does not become the Agent's by a touch.
  function noteLines(changes, agent) {
    for (const { id, before, after } of changes) {
      if (before && !asDrawn(before)) continue;
      if (!after) continue;
      drawnLines.set(id, { run: agent?.run || null, words: lineWords(after) });
      for (const end of [after.from, after.to]) {
        const card = end?.kind === 'card' ? byId(end.id) : null;
        if (card?._agentMark) card._agentMark = normalizeAgentMark({ ...card._agentMark, lines: [...(card._agentMark.lines || []).filter(line => line !== id), id] });
      }
    }
  }
  /** The line that joins the same two already. Asked to join them again, an Agent sends the name it remembers: over one the person may have given, it is not written. */
  function joined({ id, from, to }, named) {
    const end = (a, b) => a.kind === b.kind && a.id === b.id;
    const line = (state.canvasConnectors?.list?.() || []).find(one => (named ? one.id === id : end(one.from, from) && end(one.to, to)));
    if (!line) return null;
    return { line, kept: line.label && !asDrawn(line) ? [{ id: line.id, title: line.label, why: `${KEPT.named}. 이름을 바꿔 달라는 부탁이면 action "update"로 이 id를 고치세요.` }] : null };
  }
  const memberIds = id => [...(state.entityFrames?.getFrame?.(id)?.cardIds || [])].sort();
  // `before`: the frames as they stood before the step. A frame the person made, or changed or named since, does not become the Agent's by a touch.
  function noteFrames(touchedIds, before, agent) {
    const beforeById = new Map((before?.frames || []).map(frame => [frame.frameId, frame]));
    for (const id of new Set(touchedIds)) {
      const beforeFrame = beforeById.get(id) || null, were = beforeFrame?.cardIds || [];
      for (const card of memberIds(id).filter(cardId => !were.includes(cardId)).map(byId)) if (card?._agentMark) card._agentMark = normalizeAgentMark({ ...card._agentMark, frames: [...(card._agentMark.frames || []).filter(one => one !== id), id] });
      const frame = state.entityFrames?.getFrame?.(id), drawn = framedBy(frame);
      if (!frame || (beforeFrame && !asFramed(beforeFrame))) continue;
      // A card lies in one frame: what this one took out of another goes back there when it is taken back.
      const members = memberIds(id), from = new Map(drawn?.from);
      for (const other of before?.frames || []) for (const cardId of other.cardIds || []) if (other.frameId !== id && members.includes(cardId)) from.set(cardId, framedBy(other)?.from.get(cardId) || other.frameId);
      drawnFrames.set(id, { run: agent?.run || null, made: frame.createdAt, label: frame.label, members, from });
    }
  }
  /** Writes into the saved Desk which lines, frames and drawings an Agent made, and which of them the person changed since. The rest are the person's. */
  function signed(desk) {
    const changed = same => (same ? {} : { changed: true });
    for (const line of desk?.canvasConnectors?.connectors || []) { const drawn = drawnLines.get(line.id); if (drawn) line.agentMark = { run: drawn.run, ...changed(asDrawn(line)) }; }
    for (const frame of desk?.entityFrames?.frames || []) { const drawn = framedBy(frame); if (drawn) frame.agentMark = { run: drawn.run, from: [...drawn.from], ...changed(asFramed(frame)) }; }
    for (const shape of desk?.shapes || []) { const drawn = drawnShapes.get(shape.id); if (drawn) shape.agentMark = { run: drawn.run, ...changed(asShaped(byId(shape.id))) }; }
    return desk;
  }
  /** Reads it again, once the lines, frames and drawings of that Desk stand. */
  function recall(desk) {
    const runOf = mark => (typeof mark.run === 'string' && RUN.test(mark.run) ? mark.run : null);
    const lines = new Map((state.canvasConnectors?.list?.() || []).map(line => [line.id, line]));
    for (const { id, agentMark } of desk?.canvasConnectors?.connectors || []) if (agentMark && lines.has(id)) drawnLines.set(id, { run: runOf(agentMark), words: agentMark.changed ? null : lineWords(lines.get(id)) });
    for (const { frameId, agentMark } of desk?.entityFrames?.frames || []) {
      const frame = agentMark && state.entityFrames?.getFrame?.(frameId);
      if (frame) drawnFrames.set(frameId, { run: runOf(agentMark), made: frame.createdAt, label: agentMark.changed ? null : frame.label, members: agentMark.changed ? [] : memberIds(frameId), from: new Map((Array.isArray(agentMark.from) ? agentMark.from : []).filter(pair => Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === 'string'))) });
    }
    for (const { id, agentMark } of desk?.shapes || []) { const shape = agentMark && byId(id); if (shape) drawnShapes.set(id, { run: runOf(agentMark), left: agentMark.changed ? null : shapeLeft(shape) }); }
  }

  // ── What the Agent is told ──

  // A card with a file open is named after the file: its own heading is the folder, the same for every file of it.
  const opening = new WeakMap(); // just laid, and still reading the file
  const openedIn = card => { const view = card._fileView; return (view?.snapshot?.().fileId && view.element?.querySelector?.('.egdesk-file-title')?.textContent?.trim()) || opening.get(card) || ''; };
  // A memo goes by its first line. What kind of card it is stands beside its name already.
  const firstLine = card => String(card._memoRecord?.text || '').split('\n').map(line => line.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
  const nameOf = card => clean(openedIn(card) || firstLine(card) || titleOf(card), { kind: kindOf(card) }).slice(0, 96);
  const inShort = text => ([...text].length > 24 ? `${[...text].slice(0, 23).join('').trimEnd()}…` : text);
  const whatIsUnder = (rect, except = []) => coveredBy(rect, cards().filter(card => !except.includes(card.id)).map(card => ({ id: card.id, rect: boxOf(card) })))
    .slice(0, 4).map(({ id }) => ({ id, title: nameOf(byId(id)) }));
  // Cards that lay on each other when the person last had them so are as the person wants them.
  const cameBack = new WeakMap();
  const asItStood = (was, card) => { const now = boxOf(card); return finiteRect(was) && Math.abs(was.x - now.x) <= 2 && Math.abs(was.y - now.y) <= 2 && now.width <= was.width + 2 && now.height <= was.height + 2; };
  const standingSo = then => (then || []).filter(was => isCard(byId(was.id)) && asItStood(was.box, byId(was.id))).map(was => was.id);
  // A memo tied to a card keeps its place on or beside that card, also while the card is closed.
  const tiedTo = id => cards().filter(card => !card._memoAnchorProjectionId && card._memoRecord?.anchor?.kind === 'card' && card._memoRecord.anchor.cardId === id);
  /** Of those, the memos that lie where they are now when the card has this box: the person had them so. */
  const lyingSo = (id, box) => tiedTo(id).filter(memo => { const at = MemoState.memoPosition(memo._memoRecord, [{ id, rect: box }]), now = geometry(memo); return at && Math.abs(at.x - now.x) <= 2 && Math.abs(at.y - now.y) <= 2; });
  // Placement reserves whole strips for tools such as the file bag. A card can
  // still be visible below it. Use the window edges where no tool covers the
  // part on screen, keeping the conservative estimate under fixed controls.
  function seenHere(rect, safe) {
    const placed = whereSeen(rect, safe);
    if (!placed || placed.inView || !deps.clientRectInSight) return placed;
    const origin = toWorld(0, 0), z = zoom();
    const box = { x: (rect.x - origin.x) * z, y: (rect.y - origin.y) * z, width: rect.width * z, height: rect.height * z };
    const left = Math.max(0, box.x), top = Math.max(0, box.y), right = window.innerWidth, bottom = window.innerHeight;
    const part = { left, top, width: Math.min(right, rightOf(box)) - left, height: Math.min(bottom, bottomOf(box)) - top };
    return deps.clientRectInSight(part, { barRow: true }) ? whereSeen(box, { left: 0, top: 0, right, bottom }) : placed;
  }
  /** Where these cards are now, whether the person sees them, and what they lie on. */
  function whereAre(list) {
    const safe = safeWorld();
    return [...new Set(list)].map(byId).filter(card => card && isCard(card)).map(card => {
      const rect = boxOf(card), back = cameBack.get(card), covers = whatIsUnder(rect, [card.id, card._memoRecord?.anchor?.cardId, ...tiedTo(card.id).map(memo => memo.id), ...(back && asItStood(back.box, card) ? standingSo(back.then) : [])]);
      return { id: card.id, title: nameOf(card), geometry: rect, ...seenHere(rect, safe), ...(covers.length ? { covers } : {}) };
    });
  }
  /** The same about one card, in the words callers of the older answer read. */
  function decision(card, near, action = 'place') {
    const box = boxOf(card), safe = safeWorld(), sight = { x: safe.left, y: safe.top, width: safe.right - safe.left, height: safe.bottom - safe.top };
    const shared = other => Math.max(0, Math.min(rightOf(box), rightOf(other)) - Math.max(box.x, other.x)) * Math.max(0, Math.min(bottomOf(box), bottomOf(other)) - Math.max(box.y, other.y));
    const others = cards().filter(other => other !== card);
    return { action, ...(others.length ? {} : { strategy: 'empty-board-center' }), anchorIdsResolved: known(near), overlapPx2: Math.round(others.reduce((sum, other) => sum + shared(boxOf(other)), 0)),
      viewportFitRatio: Math.round((shared(sight) / (box.width * box.height)) * 1000) / 1000 };
  }
  const unseen = list => list.filter(p => !p.inView && !(p.seenPart > 0.6));
  const whichWay = list => (list.every(p => p.side === list[0].side) ? `${list[0].side} ` : '');
  const outOfSight = list => `${list.length === 1 ? `‘${inShort(list[0].title)}’` : `카드 ${list.length}장`} · ${whichWay(list)}화면 밖`;
  let told = null; // the button that is still up, and the cards it goes to: laid in several steps, they are one thing to go and see
  /** Tells the person about cards that were laid, or changed, out of their sight, until they have looked. Returns what the Agent should say about it. */
  function sayWhere(places) {
    const away = unseen(places);
    if (!away.length) { told?.again(); return null; } // it may have brought into sight what the button goes to
    const last = new Set(away.map(p => p.id)), before = told?.show.isConnected ? told.ids.filter(id => !last.has(id)) : [];
    offerToShow(unseen(whereAre([...before, ...last])));
    return `${whichWay(away)}화면 밖에 있어요. 책상에 뜬 ‘보기’를 누르면 그 자리로 가요.`;
  }
  /** The button brings what was laid last into sight whole, with as many of the earlier ones as one look holds, and then offers the rest. */
  function offerToShow(all) {
    if (!all.length) return;
    const words = outOfSight(all), notice = deps.notice(words);
    const show = el('button', { type: 'button', data: { testid: 'agent-desk-show' }, onclick: () => {
      notice.remove();
      const there = all.map(p => ({ ...p, node: byId(p.id) })).filter(p => p.node && shown(p.node)).map(p => ({ ...p, box: boxOf(p.node) }));
      if (!there.length) return;
      // Even cards reported together can be too far apart for one view. Start with the last one.
      const safe = safeWorld(), looked = [there.at(-1)];
      for (const p of there.slice(0, -1).reverse()) {
        const both = around([...looked, p].map(q => q.box));
        if (both.width <= safe.right - safe.left && both.height <= safe.bottom - safe.top) looked.push(p);
      }
      const look = around(looked.map(p => p.box));
      const then = sightAt(look, safe), dx = then.left - safe.left, dy = then.top - safe.top;
      const left = unseen(there.map(({ id, title, box }) => ({ id, title, ...seenHere({ ...box, x: box.x - dx, y: box.y - dy }, safe) })));
      deps.goTo(looked.length === 1 ? looked[0].node : { id: looked[0].id, style: {}, classList: { contains: () => false }, _minimapWorldRect: look });
      if (left.length) offerToShow(left);
    } }, '보기');
    notice?.insertBefore(show, notice.lastChild);
    const ids = all.map(p => p.id);
    notice?.setAttribute('data-egd-leads', ids.map(id => `card:${id}`).join(' ')); // pointed at, it shows at the edge of the window where they lie
    // It goes with the cards it goes to: taken back, undone or closed, there is nothing left to look at. Nor of those the person went to by hand.
    let still = 0;
    const again = () => {
      const left = show.isConnected ? unseen(whereAre(ids.filter(byId))) : [];
      if (left.length === ids.length && outOfSight(left) === words) return;
      watch?.disconnect();
      if (!show.isConnected) return;
      notice.remove();
      offerToShow(left);
    };
    const watch = window.MutationObserver && new window.MutationObserver(changes => {
      // Opening a memo or closing an unrelated card must not cancel the
      // visibility check scheduled by the last camera movement.
      const removed = !show.isConnected || !ids.every(byId);
      if (!removed && !changes.some(change => change.type === 'attributes')) return;
      window.clearTimeout(still);
      if (removed) again();
      else still = window.setTimeout(again, STOPPED_MS);
    });
    watch?.observe(document.getElementById('egd-canvas-layer'), { childList: true, attributes: true, attributeFilter: ['style'] }); // the camera moves the layer
    told = { show, ids, again };
  }
  /** The cards the button that is up goes to. */
  const toSee = () => (told?.show.isConnected ? told.ids : []);
  /** What to add about a line just drawn: its name is hidden while every place along the line lies on a card. */
  function aboutLine(id) {
    const name = id && [...document.querySelectorAll('.egd-desk-connector-pill')].find(node => node.getAttribute('data-connector-id') === id);
    return name?.getAttribute('data-connector-occluded') === 'true' ? { labelHidden: true, next: '선은 이었지만 이름은 카드에 가려 안 보여요. 선이 지나는 자리가 비면 보여요.' } : {};
  }
  /** What desk_inspect adds to a card. */
  function about(card, now = Date.now()) {
    const kept = card._agentMark, seen = seenHere(boxOf(card), safeWorld()), meant = card._placementMeta || {}, memo = card._memoRecord;
    const change = kept ? touched(card) : null, why = kept?.why || clean(meant.topic || ''), near = kept?.near || known(meant.anchorIds);
    const linkedTo = known([memo?.anchor?.kind === 'card' ? memo.anchor.cardId : '', ...(memo?.links || []).map(link => link.targetViewId)]);
    return { title: nameOf(card), ...seen,
      ...(kept ? { laidBy: kept.by, laidAt: whenSaid(kept.at, now), ...(change ? { since: change } : {}) } : {}),
      ...(why ? { why } : {}), ...(near.length ? { near } : {}), ...(linkedTo.length ? { linkedTo } : {}),
      ...(kindOf(card) === 'file' ? filesShown(card) : {}) };
  }
  /** The empty places in sight, largest first: where a card can go and how large it can be. */
  function emptyNow(limit = 3) {
    const [strict] = grounds();
    return emptyPlaces({ safe: safeWorld(), occupied: strict, down: headRoom(), least: { width: 240, height: 160 } })
      .sort((a, b) => b.width * b.height - a.width * a.height).slice(0, limit)
      .map(r => ({ x: Math.ceil(r.x), y: Math.ceil(r.y), width: Math.floor(r.width), height: Math.floor(r.height) }));
  }

  /** What the person has chosen: the card in use, and every chosen card when there are several. */
  function chosen() {
    const ids = cards().filter(node => node.classList.contains('egd-entity-selected') && node.id).map(node => node.id);
    return { selectedCardId: isCard(byId(state.activeEntityId)) ? state.activeEntityId : null, ...(ids.length > 1 ? { selectedCardIds: ids } : {}) };
  }

  // ── Files the person already connected ──

  const rowsOf = card => [...(card?._fileView?.element?.querySelectorAll?.('.egdesk-file-tree [role="treeitem"]') || [])].filter(row => row.dataset?.name && !row.closest('[hidden]'));
  const fileName = name => clean(name, { kind: 'file' });
  function filesShown(card) {
    const names = rowsOf(card).filter(row => row.dataset.kind === 'file').map(row => fileName(row.dataset.name)).filter(Boolean);
    return names.length ? { files: names.slice(0, FILES_SHOWN), ...(names.length > FILES_SHOWN ? { moreFiles: names.length - FILES_SHOWN } : {}) } : {};
  }
  /**
   * What a request to open only names is looked up before anything opens.
   * - A file, as its folder card shows it. The folder is asked anew for each,
   *   so a handle is never kept or handed out: only a file of a folder the
   *   person connected and has on the Desk opens.
   * - A card of an earlier day, as the Desk kept it then.
   */
  async function lookUp(requests) {
    const found = [], points = new Map();
    for (const request of requests) {
      if (request?.kind === 'earlier') {
        if (!points.has(request.generation)) points.set(request.generation, await deps.savedCards(request.generation).catch(() => []));
        const kept = points.get(request.generation).filter(card => card?.id);
        found.push({ ...request, saved: kept.find(card => card.id === request.id) || null, then: kept.map(card => ({ id: card.id, box: card.geometry })) });
        continue;
      }
      if (request?.kind !== 'file') { found.push(request); continue; }
      const card = byId(request.folder), root = card?._fileRecord?.root;
      const row = isCard(card) && kindOf(card) === 'file' && root ? rowsOf(card).find(item => item.dataset.kind === 'file' && [fileName(item.dataset.name), composed(item.dataset.name)].includes(composed(request.name))) : null;
      let file = null;
      if (row) try { file = await deps.resolveFile({ rootId: root.rootId, path: row.dataset.relativePath }); } catch { file = null; }
      found.push(file?.kind === 'file' && typeof file.id === 'string'
        ? { ...request, record: { version: 1, root: { rootId: root.rootId, directoryId: root.directoryId, name: root.name }, fileId: file.id } }
        : { ...request, listed: !!row });
    }
    return found;
  }

  // ── Laying ──

  const sameAddress = (a, b) => { try { return new URL(a).href === new URL(b).href; } catch { return false; } };
  const openPage = url => cards().find(card => kindOf(card) === 'browser' && !card._signinSessionId && deps.pageOf(card).some(at => sameAddress(at, url))) || null;
  const openFile = fileId => cards().find(card => card._fileView?.snapshot?.().fileId === fileId) || null;
  const openAgain = ({ id, type, runtimeState: was }) => (isCard(byId(id)) && byId(id)) || (type === 'browser' ? openPage(was.uri) : type === 'file' && was.fileId ? openFile(was.fileId)
    : type === 'memo' ? cards().find(card => card._memoRecord?.id === was.id) : type === 'ontology' ? cards().find(card => kindOf(card) === 'ontology') : null) || null;
  // The way every card comes back when the Desk opens. What the person works in, and what they see, stays.
  function standAgain(saved) {
    if (state.surface.restoring || state.agenda?.restoreInProgress) return null;
    const working = byId(state.activeEntityId);
    state.surface.restoring = true;
    try {
      const card = deps.mount({ id: '', boardId: '', offset: { x: 0, y: 0 } }, { sourceId: saved.id, viewId: saved.id, kind: 'card', record: saved });
      if (!card?.classList.contains('egd-board-missing')) return card || null;
      card.remove();
      return null;
    } catch { return null; } finally { state.surface.restoring = false; if (working) deps.activate(working); }
  }
  const hangsOn = near => near.map(byId).find(card => isCard(card) && !card._memoRecord && shown(card)) || null;
  function sizeOf(kind, text, given = {}, near = []) {
    const room = safeWorld(), asked = size => ({ width: given?.width > 0 ? given.width : size.width, height: given?.height > 0 ? given.height : size.height });
    if (kind === 'memo') {
      const tied = !!hangsOn(near), size = memoSizeFor(text, { asked: given, tied });
      return { size, least: size, others: given?.width > 0 || given?.height > 0 ? [] : memoShapes(text, { tied }) };
    }
    const usual = viewSize(kind, { width: room.right - room.left, height: room.bottom - room.top });
    return { size: asked(usual), least: { width: usual.minWidth, height: usual.minHeight } };
  }
  /** Where the map opens when the request names no place. Null leaves the place to the request. */
  function placeFor({ kind, geometry: given, near, side }) {
    if (hasPoint(given)) return null;
    const { size, least } = sizeOf(kind, '', given), [at] = place({ sizes: [size], leasts: [least], near, side }) || [];
    return at ? { x: at.x, y: at.y, width: at.width, height: at.height } : null;
  }
  function layMemo(text, rect, near, agent, loose) {
    const about = hangsOn(near), name = agentName(agent?.name);
    const memo = deps.spawnMemo({ restore: true, text, point: { x: rect.x, y: rect.y }, freeAnchor: loose && !about,
      target: about ? { id: about.id, label: deps.labelOf(about), rect: boxOf(about) } : null, author: { kind: 'agent', agentId: name.toLowerCase(), name } });
    if (memo) setGeometry(memo, { width: rect.width, height: rect.height });
    return memo;
  }
  // A card of an earlier day comes back to where the person had it, while that is in sight and nothing new lies there.
  function again({ id, saved, then, when, topic, near }, clear) {
    if (!saved) return { refused: { id, why: KEPT.unkept } };
    const there = openAgain(saved), box = clear(saved.geometry, { minWidth: 96, minHeight: 60 });
    if (there) return { there };
    const { size, least } = sizeOf(saved.type, '', box || {}), item = { kind: 'earlier', saved, then, topic: topic || `${when}에 책상에 있던 카드`, near: known(near),
      size, least: saved.type === 'widget' ? size : { width: Math.min(least.width, size.width), height: Math.min(least.height, size.height) } }; // a drawing smaller than it was would be cut
    const old = { ...box, ...item.size };
    if (hasPoint(box) && whereSeen(old, safeWorld())?.inView && !whatIsUnder(old, [...standingSo(then), ...lyingSo(saved.id, old).map(memo => memo.id)]).length) item.at = { x: box.x, y: box.y, ...item.size };
    return item;
  }
  /** The memo stays at this place, still tied to what it was tied to, open or closed. One the Agent laid is as it left it. */
  function stay(memo, { x, y }) {
    const was = asLeft(memo), { anchor } = memo._memoRecord;
    deps.repin(memo, { x, y }, { anchor, ...(anchor?.kind === 'card' && !isCard(byId(anchor.cardId)) ? { missing: true } : {}) });
    remark(memo, { place: was.place });
  }
  /**
   * Opens the cards of one request: { kind, text | url | record | saved,
   * geometry?, near?, side?, topic?, avoid? }. Those without a place of their
   * own stand together in sight, beside what they are about. `avoid`: the place
   * given counts only while nothing is there. A page or a file that is open
   * already is not opened a second time. `clear` and `address` are the
   * surface's own checks of a box and of an address.
   */
  function lay(requests, { agent = null, clear = box => box, address = url => url } = {}) {
    const out = { created: [], open: [], refused: [], notFound: absent(requests.flatMap(request => request?.near || [])) }, todo = [];
    for (const request of requests) {
      if (request?.kind === 'earlier') {
        const item = again(request, clear);
        if (item.there) out.open.push(item.there.id); else if (item.refused) out.refused.push(item.refused); else todo.push(item);
        continue;
      }
      if (!['memo', 'browser', 'file'].includes(request?.kind)) continue;
      const { kind } = request, text = String(request.text || '').slice(0, 420), url = kind === 'browser' ? address(request.url) : null;
      if (kind === 'browser' && !url) continue;
      if (kind === 'file' && !request.record) { out.refused.push({ name: request.name, why: request.listed ? KEPT.shut : KEPT.unlisted }); continue; }
      const there = url ? openPage(url) : kind === 'file' ? openFile(request.record.fileId) : null;
      if (there) { out.open.push(there.id); continue; }
      const given = clear(request.geometry, kind === 'memo' ? { minWidth: 160, minHeight: 100 } : { minWidth: 240, minHeight: 150 });
      const near = known(request.near), item = { kind, text, url, record: request.record, name: request.name, topic: request.topic, ...sizeOf(kind, text, given, near), near };
      if (hasPoint(given)) item.at = { x: given.x, y: given.y, ...item.size };
      if (request.avoid && item.at && whatIsUnder(item.at).length) item.at = null;
      if (!item.near.length && isCard(byId(request.folder))) item.near = [request.folder];
      item.side = request.side;
      todo.push(item);
    }
    const loose = todo.filter(item => !item.at);
    const turned = Math.max(0, ...loose.map(item => item.others?.length || 0));
    const others = Array.from({ length: turned }, (_, k) => ({ sizes: loose.map(item => item.others?.[k] || item.size), leasts: loose.map(item => item.others?.[k] || item.least) }));
    const spots = loose.length ? place({ sizes: loose.map(item => item.size), leasts: loose.map(item => item.least), others, near: loose.flatMap(item => item.near), side: loose[0].side || 'auto', coming: todo.flatMap(item => item.at || []),
      tight: loose.every(item => (item.saved?.type || item.kind) === 'memo') }) : null;
    for (const item of todo) {
      const free = loose.includes(item), at = free ? spots?.[loose.indexOf(item)] : item.at;
      if (!at) continue;
      const box = { x: at.x, y: at.y, width: at.width, height: at.height }, { kind, text, url, record, saved } = item;
      const tied = saved ? tiedTo(saved.id).map(memo => ({ memo, place: geometry(memo) })) : [];
      const card = kind === 'memo' ? layMemo(text, box, item.near, agent, free)
        : saved ? standAgain(saved)
          : url ? deps.spawnBrowser(url, { openMode: 'new', background: true, placement: box })
            : deps.spawnFile({ openMode: 'new', restore: true, record, placement: box });
      if (!card) { if (saved) out.refused.push({ id: saved.id, why: KEPT.unopened }); continue; }
      if (kind !== 'memo') setGeometry(card, box);
      if (saved && item.at) cameBack.set(card, { box, then: item.then });
      if (saved && card._memoRecord) stay(card, box);
      const so = tied.length ? lyingSo(card.id, geometry(card)) : [];
      for (const { memo, place } of tied) if (card.id === saved.id && !so.includes(memo)) stay(memo, place); // the memo would go along to where the card is now
      if (saved) deps.dirty('reopen-card', card);
      if (kind === 'file') { opening.set(card, String(item.name || '')); deps.dirty('create-file-card', card); }
      mark(card, { agent, why: item.topic, near: item.near, reopened: Boolean(saved) });
      out.created.push({ id: card.id, kind, ...(url ? { url } : {}), ...(kind === 'memo' ? { text } : {}), ...(record ? { record } : {}), ...(saved ? { saved } : {}), geometry: geometry(card), agentMark: card._agentMark });
    }
    if (out.created.some(item => item.saved)) deps.reopened?.();
    return out;
  }
  /** New words in a memo the Agent laid. The frame grows with them while the ground under it is empty. */
  function rewriteMemo(card, text) {
    const was = asLeft(card), before = { text: card._memoRecord.text, geometry: geometry(card) };
    deps.updateMemo(card, MemoState.editMemoText(card._memoRecord, text), 'memo-edit');
    const next = { ...before.geometry, ...memoSizeFor(text, { asked: before.geometry, tied: card._memoRecord.anchor?.kind === 'card' }) };
    if (!same(before.geometry, next) && !cards().some(other => other !== card && meets(next, boxOf(other)))) setGeometry(card, { width: next.width, height: next.height });
    remark(card, { place: was.place, words: true });
    return { before, after: { text: card._memoRecord.text, geometry: geometry(card) } };
  }
  const meets = (a, b) => a.x < rightOf(b) && rightOf(a) > b.x && a.y < bottomOf(b) && bottomOf(a) > b.y;

  // ── Taking back ──

  const ofRun = (kept, agent) => !!kept && (!agent?.run || kept.run === agent.run);
  /**
   * Takes back what an Agent did on this Desk: closes the cards it laid, puts
   * the person's cards it moved back where they were, and removes its lines,
   * frames and drawings. `wanted` is ['all'] for what this Agent did in this
   * conversation, or card ids. What the person moved, wrote or used since
   * stays, with the reason. One press of undo brings all of it back.
   */
  function takeBack(wanted, { agent = null, locked = null, boardId = null } = {}) {
    if (!Array.isArray(wanted)) return { boardId, takenBack: [], putBack: [], kept: [] };
    const all = wanted.includes('all'), every = [...document.querySelectorAll('.egd-canvas-card')].filter(card => card._agentMark || card._agentMoved);
    const kept = [], closing = [], goingBack = [], names = new Map();
    const say = (card, why) => kept.push({ id: card.id, title: nameOf(card), why });
    const targets = all ? every.filter(card => ofRun(card._agentMark || card._agentMoved, agent)) : wanted.map(id => byId(id) || id);
    for (const card of new Set(targets)) {
      if (typeof card === 'string' || !card.classList?.contains('egd-canvas-card')) { kept.push({ id: typeof card === 'string' ? card : card.id, why: KEPT.missing }); continue; }
      names.set(card, nameOf(card));
      if (card._agentMark) { const why = touched(card, locked); if (why) say(card, why); else closing.push(card); continue; }
      const moved = card._agentMoved;
      if (!moved) say(card, KEPT.person);
      else if (locked?.(card) || isLarge(card)) say(card, KEPT.busy);
      else if (inDock(card) || !same(geometry(card), moved.to)) { if (!all) say(card, KEPT.moved); } else goingBack.push(card);
    }
    const gone = new Set(closing.map(card => card.id));
    const onGoneCard = line => [line.from, line.to].some(end => end?.kind !== 'frame' && gone.has(end?.id));
    const lineList = state.canvasConnectors?.list?.() || [], frameList = state.entityFrames?.listFrames?.() || [];
    const lines = [], frames = [], shapes = [];
    // Its own lines, frames and drawings the person changed or built on since stay as well, and it is told which.
    const stays = (id, name, why) => kept.push({ id, ...(name ? { title: clean(name).slice(0, 96) } : {}), why });
    if (all) {
      for (const line of lineList) {
        if (!ofRun(drawnLines.get(line.id), agent) || onGoneCard(line)) continue;
        const why = lineTouched(line);
        if (why) stays(line.id, line.label, why); else lines.push(line);
      }
      for (const frame of frameList) {
        if (!ofRun(framedBy(frame), agent)) continue;
        const why = frameTouched(frame, lineList);
        if (why) stays(frame.frameId, frame.label, why); else frames.push(frame.frameId);
      }
      for (const shape of document.querySelectorAll('#egd-canvas-layer > .egd-canvas-shape')) {
        if (!ofRun(drawnShapes.get(shape.id), agent)) continue;
        const why = shapeTouched(shape);
        if (why) stays(shape.id, shape._labelText, why); else shapes.push(shape);
      }
    }
    const goneFrames = new Set(frames);
    // Lines from another conversation attached to a frame being removed vanish with removeFrame; record them so ⌘Z brings them back.
    const frameLines = frames.length ? lineList.filter(line => !lines.includes(line) && !onGoneCard(line) && [line.from, line.to].some(end => end?.kind === 'frame' && goneFrames.has(end.id))) : [];
    const result = { takenBack: closing.map(card => ({ id: card.id, title: names.get(card) })), putBack: goingBack.map(card => ({ id: card.id, title: names.get(card) })), kept };
    if (closing.length || goingBack.length || lines.length || frames.length || shapes.length) deps.together(() => {
      for (const card of closing) { card._closeApproved = true; deps.closeCard(card); }
      const beforeFrames = frames.length ? state.entityFrames.serialize() : null;
      const connectorChanges = [...lines, ...frameLines].map(line => ({ id: line.id, before: deps.clone(line), after: null }));
      const createdShapes = shapes.map(deps.shapeRecord).filter(Boolean);
      const movedItems = goingBack.map(card => {
        const before = geometry(card), { from, tie } = card._agentMoved;
        setGeometry(card, { x: from.x, y: from.y, width: from.width, height: from.height });
        if (card._memoRecord) deps.repin(card, { x: from.x, y: from.y }, tie);
        delete card._agentMoved;
        deps.dirty('move-card', card);
        return { id: card.id, before, after: geometry(card) };
      });
      for (const line of [...lines, ...frameLines]) state.canvasConnectors.remove(line.id);
      for (const id of frames) {
        const members = memberIds(id), { from } = drawnFrames.get(id);
        state.entityFrames.removeFrame(id);
        for (const [cardId, home] of from) { const frame = members.includes(cardId) && state.entityFrames.getFrame(home); if (frame) state.entityFrames.restoreFrame({ ...frame, cardIds: [cardId] }); }
      }
      for (const shape of shapes) { try { shape._cleanup?.(); } catch { /* it goes all the same */ } shape.remove(); }
      if (!movedItems.length && !connectorChanges.length && !createdShapes.length && !beforeFrames) return;
      state.recordAtomicUndoGroup?.(`take-back-${Date.now().toString(36)}`, {
        before: { frames: beforeFrames, connectors: null, connectorChanges, createdShapes },
        after: { frames: beforeFrames ? state.entityFrames.serialize() : null, connectors: null, connectorChanges, createdCards: [], createdShapes: [] },
        movedItems,
      });
    }, closing);
    const removed = { ...(lines.length ? { lines: lines.length } : {}), ...(frames.length ? { frames: frames.length } : {}), ...(shapes.length ? { drawings: shapes.length } : {}) };
    // Laid in an earlier conversation: named, never taken without being asked for.
    const earlier = all ? cards().filter(card => card._agentMark && !gone.has(card.id) && !ofRun(card._agentMark, agent)).slice(0, 12)
      .map(card => ({ id: card.id, title: nameOf(card), laidBy: card._agentMark.by, laidAt: whenSaid(card._agentMark.at) })) : [];
    return { boardId, ...result, ...removed, ...(earlier.length ? { laidEarlier: earlier } : {}) };
  }
  return { placeFor, absent, settle, mark, asLeft, remark, touched, ownOnly, wordsHeld, answered, unread, ownGuess, memoNamed, field, restore, noteMoves, noteLines, joined, noteFrames, signed, recall, noteShape, whereAre, decision, sayWhere, toSee, about, aboutLine, emptyNow, chosen, lookUp, lay, standAgain, rewriteMemo, takeBack };
}
