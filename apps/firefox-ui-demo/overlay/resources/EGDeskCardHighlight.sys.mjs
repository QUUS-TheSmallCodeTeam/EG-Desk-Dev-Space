// A highlight drawn inside one card stays on what it was drawn over.
// The place is kept as counts and hashes of the text around it, never the text, so a Desk record holds no page or chat words.
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT']);
const FRAMES = new Set(['IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'BROWSER']);
const BEFORE = 32, LONG = 24, MAX_TEXT = 2_000_000, MAX_SPAN = 4000, BASE = 16777619;

export function textHash(text, from = 0, to = text.length) {
  let h = 7;
  for (let i = from; i < to; i++) h = (Math.imul(h, BASE) + text.charCodeAt(i)) | 0;
  return h;
}

// Every place where a run of this length has this hash.
export function hashPlaces(text, length, hash) {
  if (!(length > 0) || text.length < length) return [];
  let drop = 1, seed = 7, h = 0;
  for (let i = 0; i < length; i++) { drop = Math.imul(drop, BASE); seed = Math.imul(seed, BASE); h = (Math.imul(h, BASE) + text.charCodeAt(i)) | 0; }
  const out = [];
  for (let i = 0; ; i++) {
    if (((h + seed) | 0) === hash) out.push(i);
    if (i + length >= text.length) return out;
    h = (Math.imul(h, BASE) + text.charCodeAt(i + length) - Math.imul(drop, text.charCodeAt(i))) | 0;
  }
}

// Where the marked text is now, or -1. Short words stand in many places, so they count only after the same words;
// a wrong amount marked is worse than none.
export function findText(text, a) {
  const places = hashPlaces(text, a.before + a.length, a.leadHash).map(p => p + a.before);
  if (a.before === BEFORE && places.length) return places.reduce((best, p) => (Math.abs(p - a.at) < Math.abs(best - a.at) ? p : best));
  // Fewer words before it than usual: the text began there, so they say less.
  if (places.includes(a.at)) return a.at;
  if (places.length === 1 && a.before + a.length >= LONG) return places[0];
  if (a.near) {
    const row = hashPlaces(text, a.near + a.length, a.nearHash);
    if (row.length === 1) return row[0] + a.near;
  }
  if (a.length < LONG) return -1;
  const alone = hashPlaces(text, a.length, a.hash);
  return alone.length === 1 ? alone[0] : -1;
}

function readText(root) {
  const nodes = [], starts = [];
  let text = '';
  const walk = root.ownerDocument.createTreeWalker(root, 4);
  for (let n = walk.nextNode(); n && text.length < MAX_TEXT; n = walk.nextNode()) {
    if (SKIP.has(n.parentElement?.tagName?.toUpperCase())) continue;
    nodes.push(n); starts.push(text.length); text += n.data;
  }
  return { nodes, starts, text };
}

function nodeAt({ nodes, starts }, offset) {
  let lo = 0, hi = nodes.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  return [nodes[lo], offset - starts[lo]];
}

// How far back the row or paragraph of this place begins, if its words before the place tell it from every other place.
function nearOf({ nodes, starts, text }, root, first, end) {
  let k = nodes.indexOf(nodeAt({ nodes, starts }, first)[0]);
  for (let n = nodes[k].parentElement; n; n = n === root ? null : n.parentElement) {
    while (k > 0 && n.contains(nodes[k - 1])) k--;
    const near = first - starts[k];
    if (near > BEFORE) return {};
    if (/^(inline|contents|table-cell)/.test(root.ownerDocument.defaultView.getComputedStyle(n).display)
      || (text.slice(first - near, first).match(/[\p{L}\p{N}]/gu) || []).length < 2) continue;
    const nearHash = textHash(text, first - near, end);
    return hashPlaces(text, near + end - first, nearHash).length === 1 ? { near, nearHash } : {};
  }
  return {};
}

// Which picture this is, by its address and its words.
const pictureKey = (el, address = v => v) => [el, el.querySelector?.('img')].map(n => ['src', 'alt', 'aria-label'].map(k => {
  const v = n?.getAttribute?.(k) || '';
  return k === 'src' ? address(v) : v;
}).join('\n')).join('\n');
const pictureHash = el => textHash(pictureKey(el));
// Some sites sign the address anew on every load. Short values (?id=2) can tell pictures apart and stay.
const unsigned = src => src.replace(/[?#].*$/s, q => q.split(/[?&#]/).filter(v => v && v.slice(v.indexOf('=') + 1).length < 10).join('&'));
const sameWords = el => (el.getAttribute?.('alt') && el.getAttribute('src') ? textHash(pictureKey(el, unsigned)) : undefined);
const onlyOne = (root, el, key) => [...root.getElementsByTagName(el.tagName)].filter(n => key(n) === key(el)).length === 1;

// A picture with no address or words of its own (canvas, svg, a painted box) is told by what it is painted with and the words by it.
const MANY = 60, WORDS = 200;
const wordsOf = n => (n.textContent || '').replace(/\s+/g, ' ').trim();
function lookOf(root, el) {
  let words = '';
  for (let n = el; n; n = n === root ? null : n.parentElement) {
    words = wordsOf(n);
    if (!words) continue;
    if (n === root || words.length > WORDS) {
      const title = [...n.querySelectorAll('h1, h2, h3, h4, h5, h6, caption, legend')].filter(h => h.compareDocumentPosition(el) & 4).at(-1);
      words = title ? wordsOf(title).slice(0, WORDS) : '';
    }
    break;
  }
  const own = [el.getAttribute('poster'), ...[...el.children].map(n => n.getAttribute('src') || n.getAttribute('href')), root.ownerDocument.defaultView.getComputedStyle(el).backgroundImage];
  return textHash([...own.map(v => v || ''), words].join('\n'));
}
// Pictures that look alike are told only by their order, which holds while nothing was put in or taken out.
function alikeOf(root, el, look) {
  const all = root.getElementsByTagName(el.tagName);
  return all.length > MANY || [...all].some(n => n !== el && lookOf(root, n) === look);
}
function countsOf(root, el) {
  const counts = [];
  for (let n = el; n !== root; n = n.parentElement) counts.push(n.parentElement.children.length);
  return textHash(counts.join());
}
function pictureOf(root, el) {
  const what = pictureHash(el);
  if (pictureKey(el).trim()) {
    const words = sameWords(el);
    return { what, ...(words !== undefined && onlyOne(root, el, sameWords) ? { words } : {}) };
  }
  const look = lookOf(root, el);
  return { what, look, ...(alikeOf(root, el, look) ? { count: countsOf(root, el) } : {}) };
}
// A wrong picture marked is worse than none.
function samePicture(root, el, a) {
  if (a.what === undefined) return true; // saved before pictures were told apart
  if (pictureKey(el).trim()) return a.what === pictureHash(el) || (a.words !== undefined && a.words === sameWords(el) && onlyOne(root, el, sameWords));
  if (a.what !== pictureHash(el) || a.look === undefined || a.look !== lookOf(root, el)) return false;
  return a.count === undefined ? !alikeOf(root, el, a.look) : a.count === countsOf(root, el);
}

const charRect = (range, node, i) => { range.setStart(node, i); range.setEnd(node, i + 1); return range.getBoundingClientRect(); };
const shown = r => r.width > 0 && r.height > 0;
const joined = (a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });

function pathOf(root, el) {
  const path = [];
  for (let n = el; n !== root; n = n.parentElement) { if (!n?.parentElement) return null; path.unshift([...n.parentElement.children].indexOf(n)); }
  return path;
}

// The characters a stroke marks: those whose middle it covers. A stroke is often thinner than the words it runs through;
// then the ones it runs through on that one line, since the boxes of two lines can overlap.
export function strokeChars(chars, box) {
  const mid = (box.top + box.bottom) / 2, center = c => (c.r.top + c.r.bottom) / 2;
  const through = c => c.r.top <= mid && c.r.bottom >= mid;
  let base = chars.filter(c => center(c) >= box.top && center(c) <= box.bottom);
  if (!base.length) base = chars.filter(through).reduce((best, c) => (!best.length || Math.abs(center(c) - mid) < Math.abs(center(best[0]) - mid) ? [c] : best), []);
  const covered = new Set(base);
  return chars.filter(c => covered.has(c) || (through(c) && base.some(b => center(b) >= c.r.top && center(b) <= c.r.bottom)));
}

// One box for each line of these text boxes, from the top.
export function linesOf(rects) {
  const lines = [];
  for (const r of [...rects].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const mid = (r.top + r.bottom) / 2, k = lines.findIndex(l => mid >= l.top && mid <= l.bottom);
    if (k < 0) lines.push(joined(r, r)); else lines[k] = joined(lines[k], r);
  }
  return lines;
}

// box: client pixels. scale: client pixels per unscaled pixel. page: which page or room this is.
export function captureAnchor(root, box, { scale = 1, page = '' } = {}) {
  const doc = root.ownerDocument;
  const hit = doc.elementsFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2).find(n => n === root || root.contains(n)) || (root === doc.body ? root : null);
  if (!hit || FRAMES.has(hit.tagName?.toUpperCase()) || hit.shadowRoot) return null;
  let around = hit;
  const holds = r => r.left <= box.left && r.top <= box.top && r.right >= box.right && r.bottom >= box.bottom;
  while (around !== root && !holds(around.getBoundingClientRect())) around = around.parentElement;
  const all = readText(root), range = doc.createRange(), chars = [];
  all.nodes.forEach((node, k) => {
    if (!around.contains(node) || !node.data.trim()) return;
    range.selectNodeContents(node);
    if (![...range.getClientRects()].some(r => r.right > box.left && r.left < box.right && r.bottom >= box.top && r.top <= box.bottom)) return;
    for (let i = 0; i < node.data.length; i++) {
      if (!node.data[i].trim()) continue;
      const r = charRect(range, node, i), x = (r.left + r.right) / 2;
      if (shown(r) && x >= box.left && x <= box.right && r.bottom >= box.top && r.top <= box.bottom) chars.push({ at: all.starts[k] + i, r });
    }
  });
  const marked = strokeChars(chars, box), ends = [marked[0]?.r, marked.at(-1)?.r];
  const first = marked[0]?.at ?? -1, last = marked.at(-1)?.at ?? -1;
  const base = { page: textHash(page) };
  if (first >= 0 && last - first < MAX_SPAN) {
    const t = joined(...ends), before = Math.min(BEFORE, first), length = last - first + 1;
    return { ...base, at: first, length, before, hash: textHash(all.text, first, last + 1), leadHash: textHash(all.text, first - before, last + 1), ...nearOf(all, root, first, last + 1),
      ...(linesOf(marked.map(c => c.r)).length === 1 ? { line: true } : {}),
      // Never less than the words themselves: a thin band across an amount reads as crossed out.
      pad: [t.left - box.left, t.top - box.top, box.right - t.right, box.bottom - t.bottom].map(v => Math.max(0, Math.round(v / scale * 10) / 10)) };
  }
  if (first >= 0) return null;
  const path = pathOf(root, hit), r = hit.getBoundingClientRect();
  if (!path || !shown(r)) return null;
  return { ...base, path, tag: hit.tagName, ...pictureOf(root, hit), part: [(box.left - r.left) / r.width, (box.top - r.top) / r.height, (box.right - r.left) / r.width, (box.bottom - r.top) / r.height].map(v => Math.round(v * 1e4) / 1e4) };
}

const num = v => typeof v === 'number' && Number.isFinite(v);
// A saved place is data from disk: anything malformed is no place at all.
export function cleanAnchor(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.page)) return null;
  if (Array.isArray(raw.path)) {
    if (raw.path.length > 200 || !raw.path.every(i => Number.isInteger(i) && i >= 0) || !(Array.isArray(raw.part) && raw.part.length === 4 && raw.part.every(num))
      || ['what', 'words', 'look', 'count'].some(k => raw[k] !== undefined && !Number.isInteger(raw[k]))) return null;
    return { page: raw.page, path: [...raw.path], tag: String(raw.tag || '').slice(0, 40), ...Object.fromEntries(['what', 'words', 'look', 'count'].filter(k => raw[k] !== undefined).map(k => [k, raw[k]])), part: [...raw.part] };
  }
  if (!['at', 'length', 'before', 'hash', 'leadHash'].every(k => Number.isInteger(raw[k])) || raw.at < 0 || raw.length < 1 || raw.length > MAX_SPAN
    || raw.before < 0 || raw.before > BEFORE || !(Array.isArray(raw.pad) && raw.pad.length === 4 && raw.pad.every(num))) return null;
  if (raw.near !== undefined && !(Number.isInteger(raw.near) && raw.near > 0 && raw.near <= raw.before && Number.isInteger(raw.nearHash))) return null;
  return { page: raw.page, at: raw.at, length: raw.length, before: raw.before, hash: raw.hash, leadHash: raw.leadHash, ...(raw.near === undefined ? {} : { near: raw.near, nearHash: raw.nearHash }), ...(raw.line === true ? { line: true } : {}), pad: [...raw.pad] };
}

// Follows a set of places inside one root and reports their boxes (client pixels, null = not to be seen now).
export function createAnchorFollower(root, { page = () => '', scale = () => 1, report }) {
  const doc = root.ownerDocument, win = doc.defaultView, live = new Map();
  let anchors = [], stale = true, frame = 0, timer = 0, sent = '';
  const resolve = () => {
    stale = false; live.clear();
    const here = textHash(page());
    let all = null;
    for (const { id, anchor: a } of anchors) {
      if (a.page !== here) continue;
      if (a.path) {
        let el = root;
        for (const i of a.path) el = el?.children[i];
        if (el && el.tagName === a.tag && samePicture(root, el, a)) live.set(id, { a, el });
        continue;
      }
      all ||= readText(root);
      const at = findText(all.text, a);
      if (at < 0) continue;
      const from = nodeAt(all, at), to = nodeAt(all, at + a.length - 1);
      live.set(id, { a, from, to, nodes: all.nodes.slice(all.nodes.indexOf(from[0]), all.nodes.indexOf(to[0]) + 1) });
    }
    // The root of a scrolling list keeps its size while what is in it grows, so what is in it and the boxes around each place are watched too.
    size.disconnect(); size.observe(root);
    if (live.size) for (const n of root.children) size.observe(n);
    for (const { el, from } of live.values()) for (let n = el || from[0].parentElement; n && n !== root; n = n.parentElement) size.observe(n);
  };
  const boxOf = ({ a, el, from, to, nodes }) => {
    let box, holder, lines = [];
    if (el) {
      const r = el.getBoundingClientRect(), [l, t, rr, b] = a.part;
      if (!el.isConnected || !shown(r)) return null;
      box = { left: r.left + l * r.width, top: r.top + t * r.height, right: r.left + rr * r.width, bottom: r.top + b * r.height }; holder = el;
    } else {
      if (!from[0].isConnected || !to[0].isConnected || from[1] >= from[0].length || to[1] >= to[0].length) return null;
      const range = doc.createRange(), r1 = charRect(range, ...from), r2 = charRect(range, ...to), s = scale();
      if (!shown(r1) || !shown(r2)) return null;
      const t = joined(r1, r2), pad = a.pad.map(v => Math.max(0, v) * s); // records from before could hold less than the words
      box = { left: t.left - pad[0], top: t.top - pad[1], right: t.right + pad[2], bottom: t.bottom + pad[3] }; holder = from[0].parentElement;
      // Marked on one line and wrapped since: one box over both lines would cover words nobody marked.
      if (a.line && linesOf([r1, r2]).length > 1) {
        lines = linesOf(nodes.flatMap(node => {
          range.setStart(node, node === from[0] ? from[1] : 0); range.setEnd(node, node === to[0] ? to[1] + 1 : node.length);
          return [...range.getClientRects()].filter(shown);
        })).map((l, i, all) => ({ left: l.left - (i ? 0 : pad[0]), top: l.top - pad[1], right: l.right + (i < all.length - 1 ? 0 : pad[2]), bottom: l.bottom + pad[3] }));
        if (lines.length) box = lines.reduce(joined);
      }
    }
    // Only the part its scrolling areas show, so a mark never floats over a page's fixed neighbor pane.
    for (let n = holder; n; n = n === root ? null : n.parentElement) {
      if (n === doc.documentElement || n === doc.body) continue;
      const css = win.getComputedStyle(n);
      if (css.visibility === 'hidden' && n === holder) return null;
      if (css.overflowX === 'visible' && css.overflowY === 'visible') continue;
      const r = n.getBoundingClientRect();
      box = { left: Math.max(box.left, r.left), top: Math.max(box.top, r.top), right: Math.min(box.right, r.right), bottom: Math.min(box.bottom, r.bottom) };
    }
    if (!(box.right - box.left > 1 && box.bottom - box.top > 1)) return null;
    return lines.length > 1 ? { ...box, lines } : box;
  };
  const read = () => { if (stale) resolve(); return anchors.map(({ id }) => ({ id, box: live.has(id) ? boxOf(live.get(id)) : null })); };
  const tell = () => { frame = 0; const now = read(), key = JSON.stringify(now); if (key !== sent) { sent = key; report(now); } };
  const move = () => { if (anchors.length) frame ||= win.requestAnimationFrame(tell); };
  const change = () => { if (anchors.length) timer ||= win.setTimeout(() => { timer = 0; stale = true; move(); }, 150); };
  const watch = new win.MutationObserver(change);
  watch.observe(root, { childList: true, characterData: true, attributes: true, subtree: true });
  // Words can rewrap with no change to the tree.
  const size = new win.ResizeObserver(move);
  size.observe(root);
  win.addEventListener('scroll', move, { capture: true, passive: true });
  // The boxes are told as parts of the window, so a new window size is news even where nothing on the page moved.
  const resized = () => { sent = ''; move(); };
  win.addEventListener('resize', resized);
  const settled = ['transitionend', 'animationend', 'load'];
  for (const type of settled) root.addEventListener(type, move, true);
  return {
    follow(list) { anchors = list; stale = true; const now = read(); sent = JSON.stringify(now); return now; },
    move,
    stop() {
      watch.disconnect(); size.disconnect(); win.clearTimeout(timer); win.cancelAnimationFrame(frame);
      win.removeEventListener('scroll', move, { capture: true });
      win.removeEventListener('resize', resized);
      for (const type of settled) root.removeEventListener(type, move, true);
    },
  };
}

// The painted box that covers the same ground as this one, by the shared part of both.
export function sameGround(box, painted, share) {
  const area = r => (r.right - r.left) * (r.bottom - r.top);
  return painted.find(p => {
    const w = Math.min(box.right, p.right) - Math.max(box.left, p.left), h = Math.min(box.bottom, p.bottom) - Math.max(box.top, p.top);
    return w > 0 && h > 0 && w * h >= share * (area(box) + area(p) - w * h);
  }) || null;
}

// Chrome side: which cards can hold a highlight, and keeping each one over its place.
export function createCardHighlights({ document, askPage, chatRoom = () => null, wakePage = () => {} }) {
  const win = document.defaultView, cards = new Map();
  const marksOf = card => [...card.querySelectorAll(':scope > .egd-canvas-shape')];
  const scaleOf = card => card.getBoundingClientRect().width / (card.offsetWidth || 1) || 1;
  const rootOf = card => {
    if (card.classList.contains('egd-chat-card')) return card.querySelector('.egd-codex-messages');
    if (card.dataset.widgetType === 'chart') return card.querySelector('.egd-card-body');
    return null;
  };
  const isPage = card => card.classList.contains('egd-browser-card') && !!card._xulBrowser;
  const areaOf = card => (isPage(card) ? card._xulBrowser : rootOf(card));
  const pageOf = card => (card.classList.contains('egd-chat-card') ? String(chatRoom(card) || '') : '');
  const put = (card, shape, box) => {
    const c = card.getBoundingClientRect(), s = scaleOf(card), body = card.querySelector('.egd-card-body')?.getBoundingClientRect() || c;
    const l = box ? Math.max(box.left, body.left) : 0, t = box ? Math.max(box.top, body.top) : 0;
    const r = box ? Math.min(box.right, body.right) : 0, b = box ? Math.min(box.bottom, body.bottom) : 0;
    shape.hidden = !(r - l > 1 && b - t > 1);
    if (shape.hidden) return;
    const set = (k, v) => { const px = `${Math.round(v / s * 10) / 10}px`; if (shape.style[k] !== px) shape.style[k] = px; };
    set('left', l - c.left - card.clientLeft * s); set('top', t - c.top - card.clientTop * s); set('width', r - l); set('height', b - t);
    // The painted lines are layers of the one mark, cut to it by the browser.
    const px = v => `${Math.round(v / s * 10) / 10}px`, fill = 'linear-gradient(var(--egd-mark-highlight), var(--egd-mark-highlight))';
    const paint = (box.lines || []).map(q => `${fill} ${px(q.left - l)} ${px(q.top - t)} / ${px(q.right - q.left)} ${px(q.bottom - q.top)} no-repeat`).join(', ');
    if ((shape._paint || '') !== paint) { shape._paint = paint; shape.style.background = paint; }
  };
  const place = (card, list) => {
    const b = isPage(card) ? card._xulBrowser.getBoundingClientRect() : null;
    // A mark the answer does not name is not on this page: its body may not be there yet.
    for (const shape of marksOf(card)) {
      if (!shape._cardAnchor) continue;
      const box = list.find(({ id }) => id === shape.id)?.box;
      const inCard = r => ({ left: b.left + r.left * b.width, top: b.top + r.top * b.height, right: b.left + r.right * b.width, bottom: b.top + r.bottom * b.height });
      const at = box && b ? { ...inCard(box), ...(box.lines ? { lines: box.lines.map(inCard) } : {}) } : box;
      put(card, shape, at);
    }
  };
  const show = (card, held, list) => {
    // A resting card shows an old picture; the highlight must not move without it.
    if (held.last && JSON.stringify(held.last) !== JSON.stringify(list)) wakePage(card);
    held.last = list;
    place(card, list);
  };
  const forget = card => { const held = cards.get(card); if (!held) return; held.follower?.stop(); held.watch?.disconnect(); cards.delete(card); };
  const refresh = async card => {
    const marks = marksOf(card).map(s => ({ id: s.id, anchor: s._cardAnchor }));
    const held = cards.get(card) || {};
    if (!card.isConnected || !marks.length) { forget(card); return; }
    cards.set(card, held);
    if (isPage(card)) {
      if (!held.watch) {
        // The page is fitted again when the card or the zoom changes; the page itself does not hear of it.
        held.watch = new win.MutationObserver(() => { if (held.last) place(card, held.last); });
        held.watch.observe(card.querySelector('.egd-card-wrap') || card, { attributes: true, attributeFilter: ['style'] });
        card._followHighlights = () => void refresh(card); // called when another page is loaded
        card._xulBrowser.addEventListener('egd-highlights-moved', ev => {
          show(card, held, ev.detail);
        });
      }
      const turn = held.turn = (held.turn || 0) + 1;
      let list = null;
      try { list = await askPage(card, 'followHighlights', { anchors: marks }); } catch {}
      if (cards.get(card) !== held || turn !== held.turn) return;
      show(card, held, Array.isArray(list) ? list : marks.map(({ id }) => ({ id, box: null })));
      return;
    }
    const root = rootOf(card);
    if (held.root !== root) {
      held.follower?.stop(); held.follower = null; held.root = root;
      held.watch ||= new win.MutationObserver(() => { if (rootOf(card) !== held.root) void refresh(card); else held.follower?.move(); });
      held.watch.disconnect();
      held.watch.observe(card, { attributes: true, attributeFilter: ['style', 'class'] });
      held.watch.observe(card.querySelector('.egd-card-body') || card, { childList: true, subtree: true });
      if (root) held.follower = createAnchorFollower(root, { page: () => pageOf(card), scale: () => scaleOf(card), report: list => place(card, list) });
    }
    place(card, held.follower ? held.follower.follow(marks) : marks.map(({ id }) => ({ id, box: null })));
  };
  return {
    refresh, forget,
    // Both ends of the stroke over what the card shows, not over its bars or its input.
    holds(card, ...points) {
      const r = areaOf(card)?.getBoundingClientRect();
      return !!r && points.every(p => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom);
    },
    async capture(card, box) {
      if (!isPage(card)) return captureAnchor(rootOf(card), box, { scale: scaleOf(card), page: pageOf(card) });
      const b = card._xulBrowser.getBoundingClientRect();
      try {
        return cleanAnchor(await askPage(card, 'captureHighlight', { box: { left: (box.left - b.left) / b.width, top: (box.top - b.top) / b.height,
          right: (box.right - b.left) / b.width, bottom: (box.bottom - b.top) / b.height } }));
      } catch { return null; }
    },
    // Marking the same words again would only make them darker: the highlight already there is the answer.
    repeats(box, card = null, anchor = null) {
      const near = [...document.querySelectorAll('#egd-canvas-layer > .egd-canvas-shape-highlight:not(.egd-canvas-shape-drawing)')];
      const shapes = (card ? marksOf(card) : near).filter(s => !s.hidden);
      const same = anchor?.length && shapes.find(s => s._cardAnchor?.at === anchor.at && s._cardAnchor.length === anchor.length);
      if (same) return same;
      const mid = (box.top + box.bottom) / 2;
      return shapes.find(shape => {
        const { left, top, right, bottom } = shape.getBoundingClientRect();
        // A thin stroke through marked words would be painted as high as they are.
        const thin = card && anchor?.length && mid >= top && mid <= bottom && box.bottom - box.top < bottom - top;
        return sameGround(thin ? { ...box, top, bottom } : box, [{ left, top, right, bottom }], card ? 0.6 : 0.9);
      }) || null;
    },
    attach(card, shape, anchor) {
      shape._cardAnchor = cleanAnchor(anchor);
      if (!shape._cardAnchor) return false;
      shape.dataset.inCard = 'true'; shape.hidden = true; shape.style.zIndex = '';
      card.appendChild(shape);
      // Scrolling over the mark scrolls what is under it.
      shape.addEventListener('wheel', () => { shape.style.pointerEvents = 'none'; win.clearTimeout(shape._wheelRest); shape._wheelRest = win.setTimeout(() => { shape.style.pointerEvents = ''; }, 400); }, { passive: true });
      const cleanup = shape._cleanup;
      shape._cleanup = () => { cleanup?.(); win.setTimeout(() => void refresh(card), 0); };
      return refresh(card).then(() => true);
    },
    // A card that is not chosen yet has a layer over it that takes the press, so the target alone does not tell.
    markAt: (card, x, y) => (card && marksOf(card).length ? document.elementsFromPoint(x, y).find(n => n._cardAnchor && n.parentNode === card) || null : null),
    marksOf: card => marksOf(card).filter(s => s._cardAnchor),
  };
}
