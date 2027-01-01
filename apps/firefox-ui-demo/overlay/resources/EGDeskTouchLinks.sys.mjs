// Whatever the pointer or the keyboard is on shows what it is tied to, wherever
// the other end stands: a Board's small picture, its place on the small map, that
// Board on the Desk and the steps planned on it, one small paper and its card, a step of a task and the steps
// before and after it, a step that waits for a sign-in and the page of that site, a
// conversation and the Board and the cards it works with. It works both ways.
//
// One mark on the other ends, the look a card's neighbours already have. It is there
// at once and goes as the tools do that come with the hand: a short wait, a short
// fade. Nothing is saved, selected or opened, and the camera stays where the person
// left it; an end outside the window is shown by its dot at the edge.

export const LINKED = 'data-egd-linked';
const GONE_MS = 240; // the styles wait 80 ms and fade for 150 ms
const WRITING = 'input, textarea, select, [contenteditable="true"], browser, iframe';

const SOURCES = [
  '.egd-task-row[data-slip]', '.egd-task-strip-slip', '.egd-mini-paper[data-card]', '.egd-codex-thread-item[data-room]',
  '.egd-bag-board[data-mini]', '.egd-agenda-switch-row[data-mini]',
  '.egd-minimap-board', '[data-egd-leads]', '.egd-edge-dot', '.egd-board-region-head', '.egd-card-chrome-item', '.egd-canvas-card',
].join(', ');

/**
 * projections() -> state.boards.projections. slipEnds(node) and slipsOfCard(card) come from the task slips; cardsOfRoom(id) -> the cards of a conversation;
 * roomOfCard(card) -> { id, boardId } of the conversation a card shows, or null.
 * quiet(on): a row that lies on a card has ends on the Desk, so what the card itself is joined to is not shown meanwhile.
 * -> { refresh, attend, dispose }; refresh after rows were drawn again, so a mark never stays on a thing that is gone;
 * attend(row) for a row that is chosen while the keys stay in a text field, null when none is.
 */
export function createDeskTouchLinks({ window, projections, slipEnds = () => [], slipsOfCard = () => [], cardsOfRoom = () => [], roomOfCard = () => null, quiet = () => {} }) {
  const { document } = window;
  let pointed = null, focused = null, attended = null, attending = false, marked = new Set(), timer = 0;
  const leaving = new Set();

  const all = selector => Array.from(document.querySelectorAll(selector));
  // Where many cards lie out of sight on one side, the last dot stands for several of them.
  const dotsOf = ids => all('.egd-edge-dot').filter(dot => (dot._egdStandsFor || [dot.dataset.targetId]).some(id => ids.has(id)));
  const cardEnds = id => [document.getElementById(id), ...dotsOf(new Set([id]))];
  const papersOf = id => all('.egd-mini-paper').filter(paper => paper.getAttribute('data-card') === id);
  const openBoard = boardId => Object.values(projections() || {}).find(projection => projection?.boardId === boardId) || null;
  const boardEnds = boardId => {
    const open = openBoard(boardId);
    return open ? [document.getElementById(open.id), ...dotsOf(new Set((open.members || []).map(member => member?.viewId)))] : [];
  };
  const groundOf = boardId => document.getElementById(openBoard(boardId)?.id);
  const of = (selector, boardId) => (boardId ? all(selector).filter(node => node.dataset.boardId === boardId) : []);
  const picturesOf = boardId => [...of('.egd-bag-board[data-mini], .egd-agenda-switch-row[data-mini]', boardId).map(host => host.querySelector('.egd-board-mini')),
    ...all('.egd-minimap-board').filter(place => place.dataset.projectionId === openBoard(boardId)?.id)];
  const stepsOf = boardId => of('.egd-task-group, .egd-task-strip-run', boardId);
  const ROOMS = '.egd-codex-thread-item[data-room]';
  // A conversation is met in its list, and in the Chat card that shows it, on the Desk or in the Side Panel.
  const talksThat = meet => all('.egd-chat-card').filter(talk => { const room = roomOfCard(talk); return !!room && meet(room, talk); }).flatMap(talk => cardEnds(talk.id));
  const roomsOf = boardId => [...of(ROOMS, boardId), ...talksThat(room => !!boardId && room.boardId === boardId)];
  const roomsWith = card => [...all(ROOMS).filter(row => cardsOfRoom(row.dataset.room).includes(card)), ...talksThat((room, talk) => talk !== card && cardsOfRoom(room.id).includes(card))];

  // Words that name a card or a Board, wherever they stand: data-egd-leads="card:<id> board:<id>".
  const namedBy = words => words.split(' ').flatMap(end => {
    const id = end.slice(end.indexOf(':') + 1);
    return end.startsWith('board:') ? [...boardEnds(id), ...picturesOf(id)] : [...cardEnds(id), ...papersOf(id)];
  });

  function endsOf(node) {
    const kind = node.classList;
    if (node.dataset?.egdLeads) return namedBy(node.dataset.egdLeads);
    if (kind.contains('egd-task-row') || kind.contains('egd-task-strip-slip')) {
      const boardId = node._egdSlip?.boardId;
      return [...slipEnds(node).flatMap(end => (end.classList.contains('egd-canvas-card') ? [...cardEnds(end.id), ...papersOf(end.id)] : [end])),
        ...(boardId ? [groundOf(boardId), ...picturesOf(boardId)] : [])];
    }
    if (kind.contains('egd-codex-thread-item') || kind.contains('egd-rail-search-result')) {
      const { card, room, boardId } = node.dataset, cards = card ? [card] : room ? cardsOfRoom(room).map(one => one.id) : [];
      return [...cards.flatMap(id => [...cardEnds(id), ...papersOf(id)]), ...(boardId ? [...boardEnds(boardId), ...picturesOf(boardId)] : [])];
    }
    if (kind.contains('egd-mini-paper')) {
      const host = node.closest('[data-board-id]');
      const id = node.getAttribute('data-card');
      return [...cardEnds(id), ...papersOf(id), host && groundOf(host.dataset.boardId)];
    }
    if (kind.contains('egd-bag-board') || kind.contains('egd-agenda-switch-row') || kind.contains('egd-minimap-board')) {
      const boardId = node.dataset.boardId || projections()?.[node.dataset.projectionId]?.boardId;
      return boardId ? [...boardEnds(boardId), ...picturesOf(boardId), ...stepsOf(boardId), ...roomsOf(boardId)] : [];
    }
    if (kind.contains('egd-board-region-head')) {
      const boardId = node.closest('.egd-board-region')?.dataset.boardId;
      return [...picturesOf(boardId), ...stepsOf(boardId), ...roomsOf(boardId)];
    }
    const id = kind.contains('egd-edge-dot') ? node.dataset.targetId : node.getAttribute('data-card-id') || node.id;
    const card = document.getElementById(id), room = card ? roomOfCard(card) : null;
    // A conversation on the Desk leads where its row in the list does: to what it works with and to its Board.
    const met = room ? cardsOfRoom(room.id).filter(one => one !== card).flatMap(one => [...cardEnds(one.id), ...papersOf(one.id)]) : [];
    return id ? [...papersOf(id), ...(card ? [...slipsOfCard(card), ...roomsWith(card)] : []), ...met, ...(room?.boardId ? [...boardEnds(room.boardId), ...picturesOf(room.boardId)] : [])] : [];
  }

  function show() {
    const from = (attending ? [attended, pointed, focused] : [pointed, attended, focused]).find(node => node?.isConnected) || null; // the last one the person went to
    const next = new Set((from ? endsOf(from) : []).filter(node => node && !from.contains(node))); // what lies on a thing is not its other end
    for (const node of marked) if (!next.has(node)) { node.setAttribute(LINKED, 'leaving'); leaving.add(node); }
    for (const node of next) if (!marked.has(node)) { node.setAttribute(LINKED, ''); leaving.delete(node); }
    marked = next;
    quiet(Boolean(from && (from === attended || from.parentElement?.closest('.egd-canvas-card'))) && [...next].some(node => node.matches('.egd-canvas-card, .egd-board-region')));
    window.clearTimeout(timer);
    if (leaving.size) timer = window.setTimeout(sweep, GONE_MS);
  }

  function sweep() {
    for (const node of leaving) node.removeAttribute(LINKED);
    leaving.clear();
  }

  function moved(event) {
    const pointer = event.type.startsWith('pointer');
    const target = event.type.endsWith('out') ? event.relatedTarget : event.target;
    // While something is dragged, nothing else asks for attention. A press leaves focus behind, so only the keyboard's focus counts, and someone who writes is not asking.
    const held = pointer ? event.buttons > 0 : target?.matches?.(':focus-visible') === false || target?.matches?.(WRITING) === true;
    const source = !held && target?.closest ? target.closest(SOURCES) : null;
    if (pointer ? source === pointed : source === focused) return;
    if (pointer) { pointed = source; if (source) attending = false; }
    else focused = source;
    show();
  }

  const events = ['pointerover', 'pointerout', 'focusin', 'focusout'];
  for (const type of events) window.addEventListener(type, moved, true);
  return {
    refresh() { if (pointed || attended || focused || marked.size) show(); },
    attend(node) {
      if (attended === node) return;
      attended = node;
      attending = !!node;
      show();
    },
    dispose() {
      for (const type of events) window.removeEventListener(type, moved, true);
      pointed = attended = focused = null;
      show();
      window.clearTimeout(timer);
      sweep();
    },
  };
}
