// The recovery record and the versions of a Board as they looked. A saved point is the
// Desk of that moment, small, and the papers that are another way now stand out in it.
// The point that is picked lies beside the Desk of now in the same frame, so what a
// return brings back, moves or takes away is seen before anything is pressed.
//
// - A point is read only when its row comes into sight, one after the other.
// - What was written is drawn as the length of its lines. The saved text is never shown.
// - Looking changes nothing. Pointing at a paper shows the same paper in the other
//   picture and the card on the Desk (EGDeskTouchLinks).

const listOf = value => (Array.isArray(value) ? value : []);
const SIDES = ['x', 'y', 'width', 'height'];

// What a card says, as one line to compare: a memo with its replies, its tick and what it is tied to, a drawing as a whole, a file card by its folder
// and the file on it. What only goes by itself (the page a browser scrolled to, say) is no change of the Desk, and neither is a name only one of the two kept.
const fileOn = card => (card?.runtimeState?.fileId ? card.runtimeState.name || null : '');
function written(card, other) {
  const held = card?.runtimeState || {};
  if (card?.type === 'memo') return JSON.stringify([held.text ?? '', held.resolved === true, listOf(held.replies).map(reply => reply?.text), listOf(held.links).map(link => link?.targetViewId)]);
  if (card?.type === 'label') return String(held.text ?? '');
  if (card?.type === 'widget') return JSON.stringify({ ...held, updatedAt: 0 });
  if (card?.type === 'file') return JSON.stringify([held.root?.name ?? '', [card, other].some(each => fileOn(each) === null) ? '' : fileOn(card)]);
  return String(held.uri || card?.sourceRef?.uri || card?.sourceRef?.path || '');
}

// What joins the papers and is no paper itself: the lines, the named frames and the groups. A Board keeps them as plain lists, the Desk with a version.
function ties(body) {
  const all = (list, line) => listOf(list).map(line).map(part => JSON.stringify(part)).sort();
  return JSON.stringify([
    all(body?.canvasConnectors?.connectors || body?.canvasConnectors, line => [line?.from?.id, line?.to?.id, line?.label || '', line?.direction || '']),
    all(body?.entityFrames?.frames || body?.entityFrames, frame => [frame?.label || '', listOf(frame?.cardIds).toSorted()]),
    all(body?.groups, group => listOf(group?.viewIds).toSorted()),
  ]);
}

const thingsOf = body => new Map([...listOf(body?.cards), ...listOf(body?.shapes)].filter(thing => thing?.id).map(thing => [thing.id, thing]));

/** What is not the same in two saved bodies: id -> 'gone' (was there, is not now), 'new' (is there now, was not), 'written' or 'moved'. */
export function changedPapers(then, now) {
  const before = thingsOf(then), after = thingsOf(now), changed = new Map();
  for (const [id, thing] of before) {
    const other = after.get(id);
    if (!other) changed.set(id, 'gone');
    else if (written(thing, other) !== written(other, thing)) changed.set(id, 'written');
    else if (SIDES.some(side => Math.abs(Number(thing.geometry?.[side]) - Number(other.geometry?.[side])) > 1)) changed.set(id, 'moved');
  }
  for (const id of after.keys()) if (!before.has(id)) changed.set(id, 'new');
  return changed;
}

/** The same in words, for a screen reader. then, now: both bodies, for what is not a paper and so cannot stand out in the pictures. */
export function changedWords(changed, then = null, now = null) {
  const count = (...kinds) => [...changed.values()].filter(kind => kinds.includes(kind)).length, tied = ties(then) !== ties(now);
  const papers = [[count('gone'), '지금은 없는 것'], [count('moved'), '옮긴 것'], [count('written'), '내용이 바뀐 것'], [count('new'), '그때는 없던 것']]
    .filter(([number]) => number > 0).map(([number, words]) => `${words} ${number}개`);
  if (!papers.length) return tied ? '묶음이나 연결선이 다릅니다' : '지금과 같습니다';
  return [...papers, ...(tied ? ['묶음이나 연결선이 다름'] : [])].join(' · ');
}

/**
 * The same part of the Desk twice, beside each other. sides: [{ words, papers, frame? }, { words, papers, frame? }]; without a frame both show all the papers of both.
 * changed: id -> what is another way (changedPapers). label: what a screen reader hears. same: the words below when nothing is another way.
 */
export function drawSides(document, mini, sides, changed, { label = '', same = '' } = {}) {
  const pair = document.createElement('div'), whole = mini.papersFrame(sides.flatMap(side => side.papers));
  pair.className = 'egd-then-pair';
  pair.setAttribute('role', 'img');
  pair.setAttribute('aria-label', label);
  if (changed.size) pair.dataset.differs = String(changed.size); // what stays is drawn faint
  for (const { words, papers, frame = whole } of sides) {
    const figure = document.createElement('figure'), caption = document.createElement('figcaption');
    caption.textContent = words;
    figure.append(mini.drawBoardMini(document, mini.boardMiniModel(papers.map(paper => ({ ...paper, changed: changed.get(paper.id) || null })), { size: 'both', open: true, frame })), caption);
    pair.append(figure);
  }
  if (same && !changed.size) {
    const words = document.createElement('p');
    words.className = 'egd-then-same';
    words.textContent = same;
    pair.append(words);
  }
  return pair;
}

/**
 * mini: the module that draws small papers (EGDeskBoardMini). read(key) -> the saved body of a point, or null; now(keys) -> the body of now, or a promise of it.
 * cardOf(id) -> the name a paper carries, so the card on the Desk and the other pictures answer to it. common: the reason nearly every point has, which a row need not say.
 * -> { dress(panel, keys, body) }: call it after the panel was drawn; keys in the order of its rows, body of the picked point.
 */
export function createThenAndNow({ document, window, mini, read, now, cardOf = id => id, common = '', on = () => true }) {
  const kept = new Map(); // key -> the picture of a point that was read
  let newest = null, present = null, asking = null, watch = null, queue = [], busy = false, turn = 0;

  function forget() {
    turn += 1;
    kept.clear();
    queue = [];
    present = asking = null;
  }

  const papersOf = body => mini.papersOfBody(body, cardOf);
  // A point that cannot be read has no picture; its row and its words stay.
  const quietly = async ask => { try { return await ask(); } catch { return null; } };
  const drawn = (papers, changed, size, others) => {
    const marked = papers.map(paper => ({ ...paper, changed: changed.get(paper.id) || null }));
    return mini.drawBoardMini(document, mini.boardMiniModel(marked, { size, open: true, frame: mini.papersFrame([...papers, ...others]) }));
  };

  // The Desk of now is read once for all points, and again when one is picked: it may have gone on while the record was open.
  async function presentBody(keys, again = false) {
    if (again) present = asking = null;
    if (present) return present;
    const mine = turn, answer = (asking ||= quietly(() => now(keys))), body = await answer;
    if (mine !== turn) return null;
    const got = { body: body || {}, papers: papersOf(body || {}) };
    if (answer === asking) present ||= got;
    return present || got;
  }

  function put(row, node) {
    const before = row.querySelector(':scope > .egd-board-mini');
    if (before === node) return;
    if (before) before.replaceWith(node);
    else row.insertBefore(node, row.firstChild);
  }

  async function pump(keys) {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const { key, row } = queue.shift();
        if (kept.has(key) || !row.isConnected) continue;
        const mine = turn, nowIs = await presentBody(keys), body = nowIs && await quietly(() => read(key));
        if (mine !== turn) continue;
        const papers = body ? papersOf(body) : null, changed = body ? changedPapers(body, nowIs.body) : null;
        kept.set(key, papers ? drawn(papers, changed, 'then', nowIs.papers) : blank());
        if (row.isConnected) put(row, kept.get(key));
      }
    } finally { busy = false; }
  }

  const blank = () => mini.drawBoardMini(document, mini.boardMiniModel([], { size: 'then', open: true }));

  function dressList(list, keys) {
    list.dataset.then = 'true';
    watch?.disconnect();
    const rows = [...list.querySelectorAll('.egd-store-row')], keyOf = new Map(rows.map((row, index) => [row, keys[index]]));
    const ask = row => { const key = keyOf.get(row); if (!kept.has(key)) { queue.push({ key, row }); void pump(keys); } };
    queue = [];
    watch = typeof window.IntersectionObserver === 'function'
      ? new window.IntersectionObserver(seen => { for (const entry of seen) if (entry.isIntersecting) { watch?.unobserve(entry.target); ask(entry.target); } }, { root: list, rootMargin: '120px' }) : null;
    rows.forEach((row, index) => {
      const known = kept.get(keyOf.get(row)), tag = row.querySelector('.egd-store-row-tag');
      put(row, known || blank());
      if (tag && tag.textContent === common) tag.dataset.common = 'true';
      const meta = row.querySelector('.egd-store-row-meta');
      if (meta) row.title = meta.textContent;
      if (known) return;
      if (watch) watch.observe(row);
      else if (index < 12) ask(row);
    });
  }

  async function dressChosen(box, body, keys, list) {
    const before = present, nowIs = await presentBody(keys, true);
    if (!nowIs || !box.isConnected || box.querySelector('.egd-then-pair')) return;
    if (before && changedPapers(before.body, nowIs.body).size) {
      kept.clear();
      dressList(list, keys);
    }
    const papers = papersOf(body), changed = changedPapers(body, nowIs.body), told = changedWords(changed, body, nowIs.body), title = box.querySelector('strong');
    const pair = drawSides(document, mini, [{ words: '지금', papers: nowIs.papers }, { words: title?.textContent || '그때', papers }], changed,
      { label: `지금과 고른 시점의 차이: ${told}`, same: `${told}.` });
    const lines = [...box.querySelectorAll(':scope > p')], named = body.title && nowIs.body.title && body.title !== nowIs.body.title ? body.title : null;
    pair.title = lines.map(line => line.textContent).join('\n');
    // The papers are drawn; that the Board had another name is not, so that line stays in sight.
    for (const line of lines) if (named && line.textContent.includes(named)) line.dataset.kept = 'true';
    box.dataset.then = 'true';
    box.insertBefore(pair, box.firstChild);
  }

  return {
    dress(panel, keys, body = null) {
      if (!panel) return;
      if (!on()) { delete panel.dataset.then; return; } // the panel itself is kept between two openings
      if (!keys.length || keys[0] !== newest) { forget(); newest = keys[0] ?? null; }
      const list = panel.querySelector('.egd-store-list'), box = panel.querySelector('.egd-store-preview');
      if (list && keys.length) {
        dressList(list, keys);
        list.querySelector('.egd-store-row[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }); // the list was drawn from its top again
      }
      panel.dataset.then = 'true';
      if (box && body) void dressChosen(box, body, keys, list);
    },
    forget,
  };
}
