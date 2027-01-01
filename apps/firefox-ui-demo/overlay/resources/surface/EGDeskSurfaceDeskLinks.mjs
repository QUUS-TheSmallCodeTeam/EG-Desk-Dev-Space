// What the card, the frame or the dot of a memory map under the pointer is joined to on
// the Desk, shown where it lies: every joined card gets a line around it and one word for
// what it is to the one that is pointed at, and a card off the screen is named at the edge
// it lies beyond. Only what is on record joins two things: what was attached, where a
// result or a memory came from, which subject a frame is about. Lying close never does.
// Nothing here moves a card or the view.

/** It shows at once, waits this long before it goes, and takes this long to go. */
export const DESK_LINK_WAIT_MS = 80;
export const DESK_LINK_FADE_MS = 150;

/**
 * [the card the record is kept on, as seen from the other one; the other one, as seen from it].
 * One word that reads the same from both sides stands alone.
 */
export const DESK_LINK_WORDS = Object.freeze({
  'memo-anchor': ['메모', '메모한 곳'],
  'memo-link': ['메모', '메모한 곳'],
  'result-chat': ['결과', '결과가 나온 대화'],
  'result-file': ['가리킨 답변', '가리킨 파일'],
  'source-card': ['당시 입력', '원본'],
  'source-chat': ['당시 입력', '첨부한 대화'],
  'chat-source': ['첨부한 대화', '첨부'],
  'chat-file': ['가리킨 대화', '가리킨 파일'],
  'map-talk': ['이 대화에서 기록'],
  'map-subject': ['같은 주제'],
});

const KEEPS = {
  'memo-anchor': (card, id) => card.memoAnchorCardId === id,
  'memo-link': (card, id) => (card.memoLinkIds || []).includes(id),
  'result-chat': (card, id) => card.resultChatCardId === id,
  'result-file': card => (card.resultFilePaths || []).length > 0,
  'source-card': card => Boolean(card.evidenceSourceViewId || card.evidenceSourcePath || card.evidenceSourceUri),
  'source-chat': (card, id) => card.evidenceChatCardId === id,
  'chat-source': (card, id) => (card.chatAttachedViewIds || []).includes(id),
  'chat-file': card => (card.chatArtifactPaths || []).length > 0,
};

/** What `peer` is to `subject`. */
export function wordOfRelation(relation, subject, peer) {
  // A file that was attached and opened again is still what was attached.
  const attached = (chat, file) => Boolean(file.filePath) && (chat.chatAttachedPaths || []).some(path => path.normalize('NFC') === file.filePath.normalize('NFC'));
  const said = relation === 'chat-file' && (attached(subject, peer) || attached(peer, subject)) ? 'chat-source' : relation;
  const words = DESK_LINK_WORDS[said];
  return words ? (words.length > 1 && KEEPS[relation](subject, peer.id) ? words[1] : words[0]) : '';
}

/**
 * Everything on the Desk that the subject is joined to: [{ id, word, dots }]. `subject` is a
 * card, a frame ({ about }) or a dot of a map ({ dot }); `relations` are those of the cards,
 * `maps` the maps that lie open: [{ id, dots: [{ id, talks, of }] }], where `of` is the subject a memory is about.
 */
export function joinedOnDesk(subject, { cards = [], frames = [], maps = [], relations = [] } = {}) {
  const joined = [];
  const add = (id, relation, dots = []) => {
    if (id === subject.id && !dots.length) return;
    if (!joined.some(one => one.id === id && one.word === DESK_LINK_WORDS[relation][0])) joined.push({ id, word: DESK_LINK_WORDS[relation][0], dots });
  };
  if (subject.dot) {
    for (const card of cards) if (card.talkId && (subject.dot.talks || []).includes(card.talkId)) add(card.id, 'map-talk');
    for (const frame of frames) if (frame.about === subject.dot.id) add(frame.id, 'map-subject');
    for (const map of maps) if (map.id !== subject.id && map.dots.some(dot => dot.id === subject.dot.id)) add(map.id, 'map-subject', [subject.dot.id]);
    return joined;
  }
  const byId = new Map(cards.map(card => [card.id, card]));
  for (const { toId, relation } of relations) {
    const peer = byId.get(toId), word = peer ? wordOfRelation(relation, subject, peer) : '';
    if (word) joined.push({ id: toId, word, dots: [] });
  }
  for (const map of maps) {
    const from = subject.talkId ? map.dots.filter(dot => (dot.talks || []).includes(subject.talkId)) : [];
    // The memory that came out of the conversation is on the map: it stands for its subject too.
    const told = from.filter(dot => !from.some(other => other.of === dot.id));
    const same = subject.about ? map.dots.filter(dot => dot.id === subject.about) : [];
    if (map.id !== subject.id && told.length) add(map.id, 'map-talk', told.map(dot => dot.id));
    if (map.id !== subject.id && same.length) add(map.id, 'map-subject', same.map(dot => dot.id));
  }
  return joined;
}

const middleOf = box => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
const between = (value, low, high) => (high < low ? (low + high) / 2 : Math.max(low, Math.min(high, value)));
const shared = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/** The part of the line from a to b that lies inside a box, as [start, end] of 0 to 1, or null. */
function insideOf(a, b, box) {
  let from = 0, to = 1;
  for (const [start, delta, low, high] of [[a.x, b.x - a.x, box.left, box.right], [a.y, b.y - a.y, box.top, box.bottom]]) {
    if (!delta) { if (start < low || start > high) return null; continue; }
    const one = (low - start) / delta, other = (high - start) / delta;
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
  }
  return to > from ? [from, to] : null;
}
const along = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** The stretch between two boxes on the line that joins `a` in the first and `b` in the second. Null where they touch or overlap. */
export function lineBetween(first, second, a = middleOf(first), b = middleOf(second)) {
  const leaves = insideOf(a, b, first)?.[1] ?? 0, enters = insideOf(a, b, second)?.[0] ?? 1;
  return enters > leaves ? { from: along(a, b, leaves), to: along(a, b, enters) } : null;
}

/** What is seen of a line when each end that is a dot has its `reach`: it stops at the rim, as the lines on the map do. Null where the two touch. */
function clearOfDots(a, b) {
  const length = Math.hypot(b.x - a.x, b.y - a.y), from = (a.reach || 0) / length, to = 1 - (b.reach || 0) / length;
  return to > from ? { from: along(a, b, from), to: along(a, b, to) } : null;
}

/**
 * The thread between two cards, in Desk units. One that goes in under another card and comes out again reads as that card's, so it runs clear of the `others`:
 * straight where it can (`straight`: memoTetherRoute, as the one of a memo), else round them (`round`: computeCanvasConnectorPath, as a drawn line).
 * { x1, y1, x2, y2, length, angle, d, legs }: where it bends, `d` is its way and `legs` the straight stretches of it, in order. Null where the two touch.
 */
export function threadBetween(from, to, others, { straight, round }) {
  const line = straight(from, to, others);
  const passes = ({ x, y, width, height }) => insideOf({ x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 }, { left: x + 1, top: y + 1, right: x + width - 1, bottom: y + height - 1 });
  const way = line && others.some(passes) ? round(from, to, { obstacleRects: others }) : null;
  if (!way?.detoured) return line;
  const legs = [], dx = way.to.x - way.from.x, dy = way.to.y - way.from.y;
  way.pathPoints.forEach((point, i, all) => {
    const last = legs.at(-1), before = all[i - 1];
    if (last && (last[0].x === last[1].x ? last[0].x === point.x : last[0].y === last[1].y && last[0].y === point.y)) last[1] = point;
    else if (before) legs.push([before, point]);
  });
  return { x1: way.from.x, y1: way.from.y, x2: way.to.x, y2: way.to.y, length: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) * 180 / Math.PI, d: way.d, legs };
}

/** Of the legs of a way what is seen in `view`: the one with the most room for a word, which is wider than it is high, and the last, on which the way `leaves`. Null when none is. */
function seenOf(legs, view) {
  const room = ({ from, to }) => Math.abs(to.x - from.x) * 3 + Math.abs(to.y - from.y);
  const seen = legs.map(([a, b]) => [a, b, insideOf(a, b, view)]).filter(leg => leg[2]).map(([a, b, [from, to]]) => ({ from: along(a, b, from), to: along(a, b, to) }));
  return seen.length ? { ...seen.reduce((best, one) => (room(one) > room(best) ? one : best)), leaves: seen.at(-1) } : null;
}

const ON_LINE = [0.5, 0.62, 0.74, 0.38, 0.86, 1];
/** A card is on the screen when this much of it is. */
const SEEN_PX = 24;
/** Two cards lie 24px apart as a rule: a word on that line may reach over the one that is pointed at by this part of itself. */
const OVER_SUBJECT = 0.4;

/**
 * Where the word of one joined card goes, all in screen pixels: on the line between the two,
 * else at the rim of the card, clear of the other words and of the `others`, the cards that it does not
 * name: on one of those it would be read as theirs. A card that lies off the screen has
 * its word where the line leaves the screen; `away` is the way it lies, in degrees.
 */
export function placeDeskWord({ line = null, peer, subject, view, size, taken = [], others = [] }) {
  const seen = { left: Math.max(peer.left, view.left), top: Math.max(peer.top, view.top), right: Math.min(peer.right, view.right), bottom: Math.min(peer.bottom, view.bottom) };
  const off = seen.right - seen.left < Math.min(SEEN_PX, peer.right - peer.left) || seen.bottom - seen.top < Math.min(SEEN_PX, peer.bottom - peer.top);
  const goal = middleOf(peer), spots = [];
  if (off) {
    const { from: start = middleOf(view), to: end = goal } = line?.leaves || line || {}, stretch = insideOf(start, end, view);
    const out = stretch ? along(start, end, stretch[1]) : { x: between(goal.x, view.left, view.right), y: between(goal.y, view.top, view.bottom) };
    const beside = Math.min(out.x - view.left, view.right - out.x) < Math.min(out.y - view.top, view.bottom - out.y);
    for (const turn of [0, 1, -1, 2, -2, 3, -3]) spots.push(beside ? { x: out.x, y: out.y + turn * (size.height + 6) } : { x: out.x + turn * (size.width + 6), y: out.y });
  } else {
    if (line) for (const t of ON_LINE) spots.push(along(line.from, line.to, t));
    const mid = middleOf(seen);
    spots.push({ x: mid.x, y: seen.top }, { x: seen.right, y: mid.y }, { x: mid.x, y: seen.bottom }, { x: seen.left, y: mid.y });
  }
  const free = off ? Infinity : size.width * size.height * OVER_SUBJECT;
  let best = null;
  for (const spot of spots) {
    const x = between(spot.x, view.left + size.width / 2, view.right - size.width / 2);
    const y = between(spot.y, view.top + size.height / 2, view.bottom - size.height / 2);
    const box = { left: x - size.width / 2, right: x + size.width / 2, top: y - size.height / 2, bottom: y + size.height / 2 };
    const over = taken.reduce((sum, other) => sum + shared(box, other) * 8, Math.max(0, shared(box, subject) - free))
      + (off ? 0 : others.reduce((sum, other) => sum + shared(box, other), 0));
    if (!best || over < best.over) best = { x, y, box, over };
    if (!over) break;
  }
  return { x: best.x, y: best.y, box: best.box, away: off ? Math.atan2(goal.y - best.y, goal.x - best.x) * 180 / Math.PI : null };
}

/** The same thing is said of this many cards. The others are marked without the word. */
const SAME_WORD = 4;
const RIM_PX = 5;

/**
 * Keeps the marks, the words and the lines to the dots of a map on the Desk while something is
 * pointed at. `desk` gives what is there: viewport, layer, el(tag, attrs, …), cards(), frames(),
 * relations(id, cards), thread(id, other, cards), camera(), safe(), nameOf(id), still().
 */
export function mountDeskLinks(desk) {
  const doc = desk.viewport.ownerDocument, view = doc.defaultView;
  const asked = { dot: null, frame: null, card: null, key: null };
  const leaving = new Set();
  let host = null, shown = null, timer = 0, frame = 0, anew = 0, watch = null, lit = new Set(), resting = false;

  const maps = () => Array.from(desk.layer.querySelectorAll('[data-testid="ontology-visual-graph"]'))
    .map(panel => ({ id: panel.closest('.egd-canvas-card')?.id || '', panel, map: panel._egdMap, dots: panel._egdMap?.dots() || [] }))
    .filter(one => one.id && one.map);
  const nodeOf = id => doc.getElementById(id) || Array.from(desk.layer.querySelectorAll('.egd-entity-frame')).find(node => node.dataset.frameId === id) || null;
  const onScreen = world => {
    const { x, y, zoom } = desk.camera();
    return { left: x + world.x * zoom, top: y + world.y * zoom, right: x + (world.x + world.width) * zoom, bottom: y + (world.y + world.height) * zoom };
  };
  const boxOf = (id, world) => {
    const node = nodeOf(id), rect = node?.className?.includes?.('egd-glide') ? null : node?.getBoundingClientRect?.(); // one on its way is where it goes
    if (rect?.width > 0 && rect.height > 0) return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    return world ? onScreen(world) : null;
  };

  const light = joined => {
    const next = new Set();
    for (const { panel, dots } of joined) { panel._egdMap?.point(dots); next.add(panel); }
    for (const panel of lit) if (!next.has(panel)) panel._egdMap?.point(null);
    lit = next;
  };

  const drop = old => {
    if (!old) return;
    if (desk.still()) { old.remove(); return; }
    old.dataset.leaving = 'true';
    const end = view.setTimeout(() => { leaving.delete(end); old.remove(); }, DESK_LINK_FADE_MS);
    leaving.add(end);
  };

  const clear = (atOnce = false) => {
    view.clearTimeout(timer);
    timer = 0;
    for (const id of [frame, anew]) if (id) view.cancelAnimationFrame(id);
    frame = anew = 0;
    watch?.disconnect();
    watch = null;
    light([]);
    if (atOnce) host?.remove();
    else drop(host);
    host = null;
    shown = null;
  };

  // The camera glides under the marks: they are put where their cards are now.
  const place = () => {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    if (!shown) return;
    const now = desk.camera(), was = shown.camera, grown = now.zoom / was.zoom;
    const at = point => ({ x: now.x + (point.x - was.x) * grown, y: now.y + (point.y - was.y) * grown, reach: (point.reach || 0) * grown });
    const moved = box => ({ left: at({ x: box.left, y: 0 }).x, top: at({ x: 0, y: box.top }).y, right: at({ x: box.right, y: 0 }).x, bottom: at({ x: 0, y: box.bottom }).y });
    const safe = desk.safe(), subject = moved(shown.box), taken = [], around = shown.around.map(one => ({ id: one.id, box: moved(one.box) }));
    for (const one of shown.joined) if (one.word) one.size ||= { width: one.word.offsetWidth || 60, height: one.word.offsetHeight || 24 };
    for (const one of shown.joined) {
      const peer = moved(one.box), start = shown.at ? at(shown.at) : undefined, ends = one.ends.map(at);
      const [from, to] = (one.thread?.ends || []).map(at), thread = one.thread?.legs ? seenOf(one.thread.legs.map(leg => leg.map(at)), safe) : from && { from, to };
      const line = thread || lineBetween(subject, peer, start, ends[0]);
      Object.assign(one.mark.style, { left: `${peer.left - RIM_PX}px`, top: `${peer.top - RIM_PX}px`, width: `${peer.right - peer.left + 2 * RIM_PX}px`, height: `${peer.bottom - peer.top + 2 * RIM_PX}px` });
      one.lines.forEach((node, i) => {
        const end = ends[i] || line?.to, leaves = shown.at ? start : lineBetween(subject, peer, undefined, end)?.from;
        const seen = leaves && end ? clearOfDots(leaves, end) : null;
        node.hidden = !seen;
        if (seen) Object.assign(node.style, { left: `${seen.from.x}px`, top: `${seen.from.y}px`, width: `${Math.hypot(seen.to.x - seen.from.x, seen.to.y - seen.from.y)}px`, rotate: `${Math.atan2(end.y - leaves.y, end.x - leaves.x)}rad` });
      });
      if (!one.word) continue;
      const spot = placeDeskWord({ line, peer, subject, view: safe, size: one.size, taken, others: around.filter(other => other.id !== one.id).map(other => other.box) });
      taken.push(spot.box);
      one.word.style.translate = `${Math.round(spot.x - one.size.width / 2)}px ${Math.round(spot.y - one.size.height / 2)}px`;
      // Off the screen the card cannot be seen, so the word also says which one it is, and which way.
      const away = spot.away === null ? '' : Math.abs(spot.away) > 90 ? 'start' : 'end';
      if (away) one.word.style.setProperty('--egd-link-way', `${Math.round(spot.away)}deg`);
      if (away === (one.word.dataset.away || '')) continue;
      if (away) one.word.dataset.away = away;
      else delete one.word.dataset.away;
      one.size = null; // it is as wide as what it says now
      frame ||= view.requestAnimationFrame(place);
    }
  };
  // A card is also moved, laid or taken away under a hand that rests: by an Agent, by ⌘Z, by the keys. Then what is joined is read again where it lies.
  const follow = changes => {
    if (!shown) return;
    if (changes.every(one => one.target === desk.layer && one.type === 'attributes')) place(); // in the picture that moves the cards: one later, the marks would shake beside them
    else anew ||= view.requestAnimationFrame(() => { anew = 0; if (asked.dot || asked.frame || asked.card || asked.key) paint(); });
  };

  const draw = (subject, joined) => {
    const old = host;
    host = desk.el('div', { class: 'egd-desk-links', 'aria-hidden': 'true', data: { testid: 'desk-links', fromId: subject.dot?.id || subject.id } });
    const said = new Map();
    for (const one of joined) {
      const times = said.get(one.said) || 0;
      said.set(one.said, times + 1);
      one.mark = host.appendChild(desk.el('div', { class: 'egd-desk-link-mark', data: { testid: 'desk-link-mark', toId: one.id } }));
      // Between two cards the Desk draws the line itself. To a dot, or from one, it is drawn here, over the map.
      one.lines = (subject.dot ? [0] : one.ends).map(() => host.appendChild(desk.el('div', { class: 'egd-desk-link-line', data: { testid: 'desk-link-line', toId: one.id } })));
      one.word = times >= SAME_WORD ? null : host.appendChild(desk.el('div', { class: 'egd-desk-link-word', data: { testid: 'desk-link-word', toId: one.id } },
        desk.el('span', {}, one.said), desk.el('span', { class: 'egd-desk-link-name' }, one.name), desk.el('span', { class: 'egd-desk-link-way' })));
    }
    desk.viewport.appendChild(host);
    old?.remove();
    watch?.disconnect();
    watch ||= view.MutationObserver ? new view.MutationObserver(follow) : null;
    watch?.observe(desk.layer, { attributes: true, attributeFilter: ['style'], childList: true });
    for (const { id } of [subject, ...joined]) if (nodeOf(id)) watch?.observe(nodeOf(id), { attributes: true, attributeFilter: ['style'] });
  };

  const same = (a, b) => Boolean(a && b) && a.id === b.id && a.dot?.id === b.dot?.id;
  const find = (subject, cards) => {
    const frames = desk.frames(), open = maps();
    const own = subject.dot ? null : cards.find(card => card.id === subject.id) || frames.find(one => one.id === subject.id);
    if (!subject.dot && !own) return [];
    const joined = joinedOnDesk(subject.dot ? subject : own, { cards, frames, maps: open, relations: own && !own.about ? desk.relations(subject.id, cards) : [] });
    const world = new Map([...cards, ...frames].map(one => [one.id, one.rect]));
    const { x, y, zoom } = desk.camera(), seen = point => ({ x: x + point.x * zoom, y: y + point.y * zoom });
    return joined.map(({ id, word, dots }) => {
      const map = dots.length ? open.find(one => one.id === id) : null;
      // The word stands on the thread as the Desk draws it.
      const run = subject.dot || map ? null : desk.thread?.(subject.id, id, cards);
      return { id, said: word, name: desk.nameOf(id) || '', box: boxOf(id, world.get(id)), dots, panel: map?.panel, ends: dots.map(dot => map.map.at(dot)).filter(Boolean),
        thread: run ? { ends: [{ x: run.x1, y: run.y1 }, { x: run.x2, y: run.y2 }].map(seen), legs: run.legs?.map(leg => leg.map(seen)) } : null };
    }).filter(one => one.box);
  };

  const letGo = () => {
    light([]); // a map waits by itself, as long as the marks do
    if (shown && !timer) timer = view.setTimeout(() => clear(), DESK_LINK_WAIT_MS);
  };

  const paint = (cards = null) => {
    view.clearTimeout(timer);
    timer = 0;
    if (resting) return;
    if (asked.key && !nodeOf(asked.key.id)) asked.key = null; // the focus went with the card and nothing told of it
    const list = cards || desk.cards();
    // A dot that is joined to nothing on the Desk leaves the card it lies on to speak.
    for (const subject of [asked.dot, asked.frame, asked.card, asked.key]) {
      if (!subject) continue;
      const joined = find(subject, list), box = joined.length ? boxOf(subject.id, list.find(card => card.id === subject.id)?.rect || desk.frames().find(one => one.id === subject.id)?.rect) : null;
      if (!box) continue;
      light(joined.filter(one => one.panel));
      const drawn = JSON.stringify([subject.id, subject.dot?.id, ...joined.map(({ id, said, name, ends }) => [id, said, name, ends.length])]);
      const kept = host && drawn === shown?.drawn ? shown.joined : null;
      const around = list.filter(card => card.rect && card.id !== subject.id).map(card => ({ id: card.id, box: onScreen(card.rect) }));
      shown = { subject, box, at: subject.dot ? subject.at() : null, camera: { ...desk.camera() }, joined, around, drawn };
      if (kept) joined.forEach((one, i) => Object.assign(one, { mark: kept[i].mark, lines: kept[i].lines, word: kept[i].word, size: kept[i].size }));
      else draw(subject, joined);
      place();
      return;
    }
    letGo();
  };

  const settle = () => {
    if (asked.dot || asked.frame || asked.card || asked.key) paint();
    else letGo();
  };
  const ask = (slot, subject, cards = null) => {
    if (!subject && !asked[slot]) return;
    if (same(subject, asked[slot]) && !cards) return;
    asked[slot] = subject;
    if (slot === 'key') desk.onKeys?.(subject?.id || null);
    if (subject) paint(cards);
    else settle();
  };

  const frameUnder = target => {
    const box = target?.closest?.('.egd-canvas-card') ? null : target?.closest?.('.egd-entity-frame');
    return box?.dataset?.frameId ? { id: box.dataset.frameId } : null;
  };
  // The empty ground of a group lets the hand through to the Desk behind it, so there the group is told by where the hand is.
  const groundUnder = ({ target, clientX: x, clientY: y }) => {
    if (target !== desk.viewport && target !== desk.layer) return null;
    const holds = box => box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const under = desk.frames().filter(one => one.rect && holds(onScreen(one.rect)) && holds(boxOf(one.id))).sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height)[0];
    return under ? { id: under.id } : null;
  };
  const onOver = ev => ask('frame', frameUnder(ev.target));
  const onOut = ev => { if (!frameUnder(ev.relatedTarget)) ask('frame', null); };
  const onLeave = ev => { if (ev.target === desk.viewport) ask('frame', null); };
  // The keys show the same as the pointer. Someone who is writing is not asking.
  const onFocus = ev => {
    const card = ev.target?.closest?.('.egd-canvas-card');
    const writes = ev.target?.matches?.('input, textarea, select, [contenteditable="true"], browser, iframe');
    ask('key', card?.id && card.parentNode === desk.layer && !writes && ev.target.matches?.(':focus-visible') ? { id: card.id } : null);
  };
  const onBlur = () => ask('key', null);
  // A hand that drags moves things: the words come back when it lets go.
  const onMove = ev => {
    if (!ev.buttons) ask('frame', frameUnder(ev.target) || groundUnder(ev));
    else if (ev.movementX || ev.movementY) { asked.frame = null; if (shown) clear(true); }
  };
  const events = [[desk.layer, 'pointerover', onOver], [desk.layer, 'pointerout', onOut], [desk.layer, 'focusin', onFocus], [desk.layer, 'focusout', onBlur], [desk.viewport, 'pointermove', onMove], [desk.viewport, 'pointerleave', onLeave]];
  for (const [node, name, run] of events) node.addEventListener(name, run, true);

  return {
    layer: desk.layer,
    threadBetween,
    /** The card under the pointer, with the cards of the Desk as they were just read. Null: none. */
    pointCard(id, cards = null) { ask('card', id ? { id } : null, id ? cards : null); },
    /** The dot under the pointer on the map in the card `id`: { dot: { id, talks }, at() }. Null: none, and the dot of another map stays. */
    pointDot(id, dot = null) {
      if (dot && id) ask('dot', { ...dot, id });
      else if (asked.dot?.id === id) ask('dot', null);
    },
    /** A row of a list on the card shows its own ends (EGDeskTouchLinks): the card stops speaking at once, so nothing on the Desk carries two lines. */
    rest(on) {
      if (on === resting) return;
      resting = on;
      if (on) clear(true);
      else settle();
    },
    destroy() {
      clear(true);
      for (const end of leaving) view.clearTimeout(end);
      for (const [node, name, run] of events) node.removeEventListener(name, run, true);
    },
  };
}
