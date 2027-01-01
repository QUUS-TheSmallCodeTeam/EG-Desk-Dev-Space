// What is joined to the dot, the line or the row under the pointer, shown on the
// memory map itself: the joined dots and lines come forward, everything else falls
// back, and each line says what it means and which way it points. The map hands over
// its own dots, its own lines and the relations recorded for them. Nothing here looks
// a relation up, guesses one, or moves a dot, a card or the view.

/** It shows at once, waits this long before it goes, and takes this long to go. */
export const LINK_WAIT_MS = 80;
export const LINK_FADE_MS = 150;

/** Where a word may sit on what is seen of its line, measured from the end that is pointed at: on the line first, then resting against it. */
const SPOTS = [0.54, 0.46, 0.62, 0.38, 0.7, 0.3, 0.78, 0.22];
const LINE_SPOTS = [0.5, 0.42, 0.58, 0.34, 0.66];
const BESIDE = [0, 0.62, -0.62];
const WORD_PX = 13;
/** The map gives this name the colour of what lies behind the word: the sheet, or the ground. */
const BACK = 'var(--egdv-onto-graph-back, var(--egd-surface-elevated, var(--egd-surface)))';
const SMALLEST_ON_SCREEN_PX = 11;

/**
 * The relations recorded along one line, in the words the map uses. The same word the
 * same way is said once, and both ways is one word with a head at each end.
 */
export function wordsOfLine(links, wordOf) {
  const words = [];
  for (const link of links || []) {
    const word = wordOf(link);
    if (!word) continue;
    const same = words.find(item => item.word === word);
    if (!same) words.push({ word, from: link.source, to: link.target, both: false, directed: !link.shared, key: link.key || '' });
    else if (same.from !== link.source) same.both = true;
  }
  return words;
}

/**
 * The lines that touch what is pointed at, and every dot at their ends. Asked for from the
 * Desk (`nodes`), it is those dots alone: what joins them lies outside the map.
 */
export function reachOf(at, lines) {
  if (at?.nodes) return { lines: [], dots: new Set(at.nodes) };
  const touched = at?.line ? lines.filter(line => line.id === at.line)
    : at?.node ? lines.filter(line => line.source === at.node || line.target === at.node) : [];
  const dots = new Set(at?.node ? [at.node] : []);
  for (const line of touched) dots.add(line.source).add(line.target);
  return { lines: touched, dots };
}

/** A point on the line the map draws between two dots, straight or bowed by `bend`. */
export function pointOnLine(a, b, bend = 0, t = 0.5) {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1, u = 1 - t;
  const cx = (a.x + b.x) / 2 - dy / length * bend, cy = (a.y + b.y) / 2 + dx / length * bend;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y };
}

/**
 * How far along that line it comes out from under the name of its start, and goes under the
 * name of its end. A word in the middle of the whole line would rest against such a name
 * and read as its second row.
 */
export function seenOfLine(a, b, bend = 0, nameA = null, nameB = null) {
  const steps = 48;
  const under = (name, step) => {
    const at = pointOnLine(a, b, bend, step / steps);
    return at.x > name.x1 && at.x < name.x2 && at.y > name.y1 && at.y < name.y2;
  };
  let from = 0, till = steps;
  for (let step = 1; step < steps; step += 1) {
    if (nameA && under(nameA, step)) from = step;
    if (nameB && under(nameB, steps - step)) till = steps - step;
  }
  return till - from < steps / 5 ? [0, 1] : [from / steps, till / steps];
}

/** The way the map draws that line. */
export function pathOnLine(a, b, bend = 0) {
  const at = point => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
  if (!bend) return `M ${at(a)} L ${at(b)}`;
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
  return `M ${at(a)} Q ${at({ x: (a.x + b.x) / 2 - dy / length * bend, y: (a.y + b.y) / 2 + dx / length * bend })} ${at(b)}`;
}

/** How far a line between two dots has to bow so that it passes `room` clear of a third one. */
export function bendAround(a, b, third, room) {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
  const along = ((third.x - a.x) * dx + (third.y - a.y) * dy) / (length * length);
  const side = ((third.y - a.y) * dx - (third.x - a.x) * dy) / length;
  if (along <= 0.05 || along >= 0.95 || Math.abs(side) >= room) return 0;
  // A bowed line is only as far out there as 2t(1 - t) of its bend.
  return -(side < 0 ? -1 : 1) * (room - Math.abs(side)) / Math.max(0.3, 2 * along * (1 - along));
}

/**
 * A head on that line where it is last seen before `b`: `gap` short of its middle, or
 * where the line goes under the name of `b`. Without room for one there is none.
 */
export function headOnLine(a, b, bend = 0, gap = 0, name = null, size = 9) {
  const steps = Math.max(40, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
  const hidden = at => Math.hypot(b.x - at.x, b.y - at.y) < gap
    || Boolean(name && at.x > name.x1 - 2 && at.x < name.x2 + 2 && at.y > name.y1 - 2 && at.y < name.y2 + 2);
  let tip = null;
  for (let step = steps; step >= 0; step -= 1) {
    const at = pointOnLine(a, b, bend, step / steps);
    if (hidden(at)) tip = null;
    else if (!tip) tip = at;
    else if (Math.hypot(tip.x - at.x, tip.y - at.y) >= size) {
      const angle = Math.atan2(tip.y - at.y, tip.x - at.x);
      const wing = side => `${(tip.x - size * Math.cos(angle + side)).toFixed(1)} ${(tip.y - size * Math.sin(angle + side)).toFixed(1)}`;
      return `M ${wing(0.45)} L ${tip.x.toFixed(1)} ${tip.y.toFixed(1)} L ${wing(-0.45)} Z`;
    }
  }
  return '';
}

const covered = (box, others) => others.reduce((sum, other) => sum + (other.weight ?? 1)
  * Math.max(0, Math.min(box.x2, other.x2) - Math.max(box.x1, other.x1))
  * Math.max(0, Math.min(box.y2, other.y2) - Math.max(box.y1, other.y1)), 0);

/** The ground a head covers. */
export function boxOfHead(d) {
  const at = (String(d).match(/-?[\d.]+/g) || []).map(Number);
  const xs = at.filter((_, i) => i % 2 === 0), ys = at.filter((_, i) => i % 2 === 1);
  return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
}

/**
 * A place for every word: the first of its spots that covers no name and no other word,
 * and among those the first that leaves the heads in view, since a head is the way the
 * meaning runs. What does not fit in full is tried in its shorter form, and that one
 * takes the least covered spot. A word that would hide a name is left out, unless it is
 * the only one there is to read. A name that fell back weighs less than one that is joined.
 */
export function placeWords(words, taken = [], heads = []) {
  const boxes = [], placed = [];
  for (const word of words) {
    let best = null;
    for (const form of word.forms) {
      best = null;
      for (const spot of word.spots) {
        const at = word.at(spot, form);
        const box = { x1: at.x - form.width / 2, x2: at.x + form.width / 2, y1: at.y - form.height / 2, y2: at.y + form.height / 2 };
        const over = covered(box, taken) + covered(box, boxes), hides = covered(box, heads);
        if (!best || over < best.over || (over === best.over && hides < best.hides)) best = { ...at, form, box, over, hides };
        if (!over && !hides) break;
      }
      if (best && !best.over) break;
    }
    if (!best || (!word.must && best.over > best.form.width * best.form.height * 0.3)) continue;
    boxes.push(best.box);
    placed.push({ word, form: best.form, x: best.x, y: best.y });
  }
  return placed;
}

/**
 * Listens on the card once for the dots, the lines, the rows of the list, the names of
 * the subjects and the names of the two layers. `lines` are { id, source, target, bend, el, words }, `place`,
 * `reachesTo` and `nameOf` give a dot its middle, its rim and the box of its name,
 * `ground` is the height under which the map is painted in another colour, `held` is
 * what the person pressed.
 */
export function mountGraphLinks({
  root, panel, scene, under, svgEl, dots, lines, place, reachesTo, nameOf = () => null, taken, measure, ground = Infinity, listFor = null, pinnedWord = null, held = null, isCurrent = () => true, onPoint = null,
}) {
  let pointed = null, focused = null, called = null, timer = 0, words = null, shown = null;
  const marked = new Set(), leaving = new Set();
  const view = root.ownerDocument?.defaultView || globalThis;
  const still = () => view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
    || root.ownerDocument?.documentElement?.dataset?.egdMotion === 'reduce';
  const mark = (el, name, value) => {
    if (!el?.dataset) return;
    el.dataset[name] = value;
    marked.add([el, name]);
  };
  const lies = y => (y > ground ? { onGround: 'true' } : {});
  const lineTo = peer => lines.find(line => listFor && ((line.source === listFor && line.target === peer) || (line.target === listFor && line.source === peer)));

  const find = target => {
    for (let el = target; el && el !== root; el = el.parentNode) {
      const data = el.dataset;
      if (!data) continue;
      if (data.testid === 'ontology-graph-node') return { node: data.nodeId };
      if (data.linkLine) return { line: data.linkLine };
      if (data.testid === 'ontology-graph-relation') {
        const line = lineTo(data.peer);
        return line ? { line: line.id, key: data.relationKey || '' } : null;
      }
      if (data.testid === 'ontology-human-topic') return dots.has(data.subjectId) ? { node: data.subjectId } : null;
      // The name of a layer stands for the dots on its side of the ground line.
      if (data.testid === 'ontology-graph-layer') return { nodes: [...dots].filter(([, dot]) => (dot.dataset.onGround === 'true') === (data.layer === 'physical')).map(([id]) => id) };
    }
    return null;
  };

  const same = (a, b) => a === b || (Boolean(a && b) && a.node === b.node && a.line === b.line && a.key === b.key && String(a.nodes) === String(b.nodes));
  const each = (testid, run) => { for (const el of Array.from(root.querySelectorAll?.(`[data-testid="${testid}"]`) || [])) run(el, el.dataset); };

  const drop = (groups, atOnce = still()) => {
    for (const group of groups || []) {
      if (atOnce || !group.style) { group.remove(); continue; }
      group.style.transition = `opacity ${LINK_FADE_MS}ms`;
      group.style.opacity = '0';
      const end = setTimeout(() => { leaving.delete(end); group.remove(); }, LINK_FADE_MS);
      leaving.add(end);
    }
  };

  const write = (at, reach) => {
    const plain = { 'aria-hidden': 'true', 'pointer-events': 'none' };
    const group = svgEl('g', { class: 'egd-ontology-graph-link-words', ...plain, data: { testid: 'ontology-graph-link-words' } });
    const behind = svgEl('g', { class: 'egd-ontology-graph-link-lines', ...plain });
    // The map can be drawn small on a small card. A word still has to be read there.
    const scale = Math.abs(scene.getScreenCTM?.()?.a) || 1;
    const size = Math.min(24, Math.max(WORD_PX, SMALLEST_ON_SCREEN_PX / scale)), step = size * 1.4;
    const notes = [], heads = [];
    // One meaning to a row, each with its own way when they run opposite ways. One way is on the line itself.
    const formOf = (rows, said) => {
      const ways = rows.length > 1 && new Set(said.map(word => (word.both ? '' : word.from))).size > 1;
      const widths = rows.map(row => measure(row, size));
      return { rows, said, ways, widths, width: Math.max(...widths) + (ways ? size * 1.2 : 0) + 8, height: rows.length * step + 2 };
    };
    for (const line of reach.lines) {
      const a = place(line.source), b = place(line.target);
      if (!a || !b) continue;
      if (!line.el) {
        behind.appendChild(svgEl('path', {
          class: 'egd-ontology-graph-edge egd-ontology-graph-link-between', d: pathOnLine(a, b, line.bend), fill: 'none',
          stroke: 'var(--egd-on-surface, currentColor)', 'stroke-width': '2.2', 'stroke-linecap': 'round',
          data: { testid: 'ontology-graph-link-between', source: line.source, target: line.target, link: 'with' },
        }));
      }
      const chosen = at.key ? line.words.filter(word => word.key === at.key) : [];
      const said = chosen.length ? chosen : line.words;
      // The subject does not say of every part and every memory that it belongs to it.
      if (!said.length || (at.node === line.source && said.every(word => word.belongs))) continue;
      const pinned = at === held && line.id === pinnedWord?.line;
      const ends = [
        said.some(word => word.directed !== false && (word.both || word.to === line.target)) && headOnLine(a, b, line.bend, reachesTo(line.target) + 3, nameOf(line.target)),
        said.some(word => word.directed !== false && (word.both || word.to === line.source)) && headOnLine(b, a, -line.bend, reachesTo(line.source) + 3, nameOf(line.source)),
      ].filter(Boolean);
      for (const d of ends) {
        heads.push(boxOfHead(d));
        group.appendChild(svgEl('path', { d, class: 'egd-ontology-graph-link-head', fill: pinned ? 'var(--egd-primary, currentColor)' : 'var(--egd-on-surface, currentColor)', data: { testid: 'ontology-graph-link-head', line: line.id } }));
      }
      if (pinned) continue; // the map already writes the relation being read
      const fromHere = !at.node || line.source === at.node;
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const [from, till] = seenOfLine(a, b, line.bend, nameOf(line.source), nameOf(line.target));
      const all = said.map(word => word.word), short = [`${all[0]} 외 ${all.length - 1}`];
      notes.push({
        line, a, b, must: Boolean(at.line) || reach.lines.length === 1,
        forms: at.line || all.length === 1 ? [formOf(all, said)] : all.length === 2 ? [formOf(all, said), formOf(short, said)] : [formOf(short, said)],
        spots: BESIDE.flatMap(beside => (at.line ? LINE_SPOTS : SPOTS).map(along => [along, beside])),
        at: ([along, beside], { height }) => {
          const on = pointOnLine(a, b, line.bend, from + (fromHere ? along : 1 - along) * (till - from));
          return { x: on.x - (b.y - a.y) / length * beside * height, y: on.y + (b.x - a.x) / length * beside * height };
        },
      });
    }
    const names = taken().map(box => (reach.dots.has(box.id) ? box : { ...box, weight: 0.25 }));
    const kept = at === held && pinnedWord?.el;
    if (kept) {
      const x = Number(kept.getAttribute('x')), y = Number(kept.getAttribute('y')), half = measure(kept.textContent || '', 14) / 2 + 6;
      names.push({ x1: x - half, x2: x + half, y1: y - 11, y2: y + 11 });
    }
    for (const { word: note, form, x, y } of placeWords(notes, names, heads)) {
      // The width of a word is only guessed. Rows that show their way begin at one edge, so each head stands right before its own word however wide that is.
      const rowX = form.ways ? x + size * 0.6 - Math.max(...form.widths) / 2 : x;
      form.rows.forEach((row, i) => {
        const rowY = y + (i - (form.rows.length - 1) / 2) * step;
        if (form.ways && !form.said[i].both) {
          const [from, to] = form.said[i].from === note.line.source ? [note.a, note.b] : [note.b, note.a];
          const turn = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
          group.appendChild(svgEl('path', {
            d: 'M -5 -4 L 5 0 L -5 4 Z', class: 'egd-ontology-graph-link-way', fill: 'var(--egd-on-surface, currentColor)',
            stroke: BACK, 'stroke-width': (size * 0.5).toFixed(1), 'stroke-linejoin': 'round', 'paint-order': 'stroke', data: { ...lies(rowY) },
            transform: `translate(${(rowX - size * 0.7).toFixed(1)} ${rowY.toFixed(1)}) rotate(${turn.toFixed(0)})`,
          }));
        }
        group.appendChild(svgEl('text', {
          class: 'egd-ontology-graph-link-word', x: rowX.toFixed(1), y: rowY.toFixed(1),
          'text-anchor': form.ways ? 'start' : 'middle', 'dominant-baseline': 'central', 'font-size': size.toFixed(1), 'font-weight': '600',
          fill: 'var(--egd-on-surface, currentColor)', stroke: BACK,
          'stroke-width': (size * 0.5).toFixed(1), 'stroke-linejoin': 'round', 'paint-order': 'stroke',
          data: { testid: 'ontology-graph-link-word', line: note.line.id, source: note.line.source, target: note.line.target, ...lies(rowY) },
        }, row));
      });
    }
    return [behind, group];
  };

  // The first time the map is not on the card yet, so it cannot be asked whether it still is.
  const paint = (first = false) => {
    clearTimeout(timer);
    timer = 0;
    if (!first && !isCurrent()) return;
    const at = pointed || focused || called || held;
    const again = same(at, shown);
    shown = at;
    for (const [el, name] of marked) delete el.dataset[name];
    marked.clear();
    const old = words;
    words = null;
    if (!at || (!dots.has(at.node) && !at.nodes?.some(id => dots.has(id)) && !lines.some(line => line.id === at.line))) {
      delete panel.dataset.linkOn;
      if (pinnedWord?.el?.style) pinnedWord.el.style.opacity = '';
      drop(old);
      onPoint?.(null);
      return;
    }
    const reach = reachOf(at, lines), asked = at !== held;
    const own = reach.lines.find(line => line.id === at.line);
    // A line to the subject of the list, and its row there, are about the other end.
    const about = at.node || (own?.source === listFor ? own.target : own?.target === listFor ? own.source : null);
    panel.dataset.linkOn = asked ? 'point' : 'held';
    for (const [id, el] of dots) if (reach.dots.has(id)) mark(el, 'link', id === at.node ? 'self' : 'with');
    for (const line of reach.lines) mark(line.el, 'link', 'with');
    if (asked) {
      const peers = new Set(at.node && at.node !== listFor ? [at.node] : []);
      if (own) peers.add(own.source === listFor ? own.target : own.source);
      each('ontology-graph-relation', (el, data) => { if (peers.has(data.peer) && (!at.key || data.relationKey === at.key)) mark(el, 'relationPreview', 'true'); });
      each('ontology-human-topic', (el, data) => { if (data.subjectId && (at.nodes || [at.node]).includes(data.subjectId)) mark(el, 'linkSame', 'true'); });
    }
    const drawn = words = write(at, reach);
    // The word of the relation being read makes room while something else is spelled out.
    if (pinnedWord?.el?.style) pinnedWord.el.style.opacity = asked ? '0' : '';
    under.appendChild(drawn[0]);
    scene.appendChild(drawn[1]);
    drop(old, asked || again || still());
    onPoint?.({ at, asked, about, dots: [...reach.dots] });
  };

  const settle = () => { if (!timer) timer = setTimeout(() => paint(), LINK_WAIT_MS); };
  const point = at => {
    if (same(at, pointed)) {
      if (at && timer) { clearTimeout(timer); timer = 0; }
      return;
    }
    pointed = at;
    if (at) paint();
    else settle();
  };
  // Drawing the map again puts new dots under a mouse that never moved. A press that is
  // still down moves the map or a dot, and asks nothing.
  const onMove = ev => { if ((ev.movementX || ev.movementY) && !ev.buttons && isCurrent()) point(find(ev.target)); };
  const onLeave = () => point(null);
  const onFocus = ev => {
    const visible = typeof ev.target?.matches !== 'function' || ev.target.matches(':focus-visible');
    focused = visible ? find(ev.target) : null;
    if (focused) paint();
  };
  const onBlur = () => { if (focused) { focused = null; settle(); } };
  const events = [['pointermove', onMove], ['pointerleave', onLeave], ['focusin', onFocus], ['focusout', onBlur]];
  for (const [name, run] of events) root.addEventListener?.(name, run);
  if (held) {
    paint(true);
    // How large the map is drawn is only known once it lies on the card.
    view.requestAnimationFrame?.(() => { if (words) paint(); });
  }

  return {
    /**
     * The Desk asks for these dots while a card is pointed at. It is kept apart from the pointer on the map,
     * whose way out of the map is told only after the card it went to.
     */
    call(ids) {
      const at = ids?.length ? { nodes: ids } : null;
      if (same(at, called)) return;
      called = at;
      if (at) paint();
      else settle();
    },
    hold(at) { held = at; pinnedWord = at ? pinnedWord : null; paint(); },
    /** The dots or the scale moved under the words. */
    redraw() { if (words && (pointed || focused || called || held)) paint(); },
    destroy() {
      clearTimeout(timer);
      for (const end of leaving) clearTimeout(end);
      for (const [name, run] of events) root.removeEventListener?.(name, run);
    },
  };
}
