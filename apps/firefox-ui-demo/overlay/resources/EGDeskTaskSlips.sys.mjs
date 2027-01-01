// The task list as paper slips on a cord, so the list is read by its shape before
// its words: a finished step lies flat, a running one moves at its edge, one that
// waits for the person lies on top in the warm colour of a memo, and one that waits
// for the step above it is tucked under that step. A cord runs from each step to
// the steps that come after it.
//
// - The list itself, its order, its buttons and its words stay as the chat draws
//   them. A state the shape already says keeps its word for a screen reader only;
//   a failure, a stop, a reason or an unknown state keeps it on screen.
// - The folded line carries the same slips, small. Pressing one opens the list there.
// - Nothing here decides, sends or keeps anything.

const listOf = value => (Array.isArray(value) ? value : []);
const WAITING = new Set(['queued', 'waiting-on-dependency', 'approval-required', 'ready']);
// Words the shape of a slip already says.
const SAID_BY_SHAPE = new Set(['대기 중', '준비됨', '실행 중', '완료']);

/** done | running | mine | waiting | failed | stopped | unknown */
export function slipState(task) {
  const status = task?.status;
  if (status === 'completed') return 'done';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'stopped';
  if (listOf(task?.conditions).some(condition => condition?.mine)) return 'mine';
  if (status === 'running') return 'running';
  return WAITING.has(status) ? 'waiting' : 'unknown';
}

/**
 * Where each cord runs. slips: [{ taskId, after: [taskId] }] in list order.
 * One cord per step others wait for; it reaches down to the last of them. Two
 * cords share a lane when one ends where the other begins.
 * -> { lanes, parts: [[{ lane, from, part: 'start'|'tee'|'through'|'end' }]] } by row.
 */
export function slipCords(slips) {
  const rowOf = new Map(listOf(slips).map((slip, row) => [slip.taskId, row]));
  const cords = new Map();
  listOf(slips).forEach((slip, row) => {
    for (const before of new Set(listOf(slip.after))) {
      const start = rowOf.get(before);
      if (start === undefined || start === row) continue;
      if (!cords.has(before)) cords.set(before, { from: before, rows: new Set([start]) });
      cords.get(before).rows.add(row);
    }
  });
  const parts = listOf(slips).map(() => []), endOf = [];
  const inOrder = [...cords.values()].map(cord => ({ ...cord, first: Math.min(...cord.rows), last: Math.max(...cord.rows) }))
    .sort((a, b) => a.first - b.first || a.last - b.last);
  for (const cord of inOrder) {
    const free = endOf.findIndex(end => end <= cord.first), lane = free < 0 ? endOf.length : free;
    endOf[lane] = cord.last;
    for (let row = cord.first; row <= cord.last; row++) {
      parts[row].push({ lane, from: cord.from, part: row === cord.first ? 'start' : row === cord.last ? 'end' : cord.rows.has(row) ? 'tee' : 'through' });
    }
  }
  return { lanes: endOf.length, parts };
}

/** The slips of every group the list shows. view = ChatState.taskBoardView(board); the order between steps is in the board's own gates. */
export function taskSlips(view, board) {
  const entryOf = new Map(listOf(board?.graphs).map(entry => [entry?.graphId, entry]));
  return listOf(view?.groups).map(group => {
    const tasks = listOf(group?.tasks), shown = new Set(tasks.map(task => task.taskId));
    const entry = entryOf.get(group.graphId), boardId = entry?.boardId || null;
    const gatesOf = new Map(listOf(entry?.graph?.tasks).map(task => [task?.taskId, listOf(task?.gates)]));
    const slips = tasks.map(task => {
      const gates = gatesOf.get(task.taskId) || [];
      const before = gates.filter(gate => gate?.kind === 'task' && gate.taskId !== task.taskId && shown.has(gate.taskId));
      return { graphId: group.graphId, boardId, taskId: task.taskId, state: slipState(task), after: [...new Set(before.map(gate => gate.taskId))],
        onCord: before.map(gate => gate.gateId), waits: gates.filter(gate => gate?.status === 'waiting' && ['oauth', 'file'].includes(gate.kind)) };
    });
    slips.forEach((slip, row) => { slip.tucked = slip.state === 'waiting' && row > 0 && slips[row - 1].state !== 'done' && slip.after.includes(slips[row - 1].taskId); });
    return { graphId: group.graphId, boardId, slips, ...slipCords(slips) };
  });
}

/**
 * What goes on at each Board now: boardId -> { working?, waits? }. talks: [{ boardId, waits }] of the runs that are not
 * over; view and board as in taskSlips. A Board that is not in it has nothing going on.
 */
export function boardsAtWork(talks, view, board) {
  const now = new Map();
  const say = (boardId, fact, reason) => {
    if (!boardId) return;
    const before = now.get(boardId);
    const next = { ...before, [fact]: true };
    // A Board waiting both for an answer and for an approval must not
    // describe all its work as just one of the two.
    if (fact === 'waits') {
      if (['question', 'approval'].includes(reason) && (!before?.waits || before.waitingFor === reason)) next.waitingFor = reason;
      else delete next.waitingFor;
    }
    now.set(boardId, next);
  };
  for (const talk of listOf(talks)) say(talk.boardId, talk.waits ? 'waits' : 'working', talk.waits);
  for (const { boardId, slips } of taskSlips(view, board)) for (const { state } of slips) {
    if (state === 'mine') say(boardId, 'waits');
    else if (state === 'running') say(boardId, 'working');
  }
  return now;
}

let pressed = null; // the small slip the person pressed; the list opens there
/** The list is drawn next at this step: { graphId, taskId }. */
export function openAtStep({ graphId, taskId }) { pressed = { graphId, taskId }; }
const LINE_SLIPS = 40; // more than fit on the folded line: a long run then shows only what is still to be done

function markSlip(node, slip, row) {
  node.dataset.slip = slip.state;
  node.dataset.taskId = slip.taskId;
  if (slip.tucked) node.dataset.tucked = 'true';
  node._egdSlip = { ...slip, row };
}

function smallSlips(doc, groups) {
  const strip = doc.createElement('span');
  strip.className = 'egd-task-strip';
  strip.setAttribute('aria-hidden', 'true');
  for (const { slips, boardId } of groups) {
    const run = doc.createElement('span');
    run.className = 'egd-task-strip-run';
    if (boardId) run.dataset.boardId = boardId;
    slips.forEach((slip, row) => {
      if (run.children.length >= LINE_SLIPS || slips.length > LINE_SLIPS && slip.state === 'done') return;
      const small = doc.createElement('span');
      small.className = 'egd-task-strip-slip';
      markSlip(small, slip, row);
      run.appendChild(small);
    });
    strip.appendChild(run);
  }
  // The line around it opens the list; this only says where.
  strip.addEventListener('click', event => { pressed = event.target?.closest?.('.egd-task-strip-slip')?._egdSlip || null; });
  return strip;
}

/** Gives the drawn list its slips and cords. board is the element renderChatTaskBoard made; it comes back as the same element. */
export function dressTaskBoard(board, view, taskBoard) {
  if (!board?.querySelectorAll) return board;
  const doc = board.ownerDocument, groups = taskSlips(view, taskBoard), open = board.dataset.open === 'true';
  board.dataset.slips = 'true';
  // The talk is drawn again with every word that comes in; the beat of the running step goes on from where it was.
  board.style.setProperty('--egd-breath-from', `-${Date.now() % 2400}ms`);
  const summary = board.querySelector('.egd-task-board-summary');
  if (!open) {
    summary?.insertBefore(smallSlips(doc, groups), summary.querySelector('.egd-task-board-summary-text'));
    // The one step that waits for the person stands in the folded line with its answer: the same slip, taken out of the list.
    const name = board.querySelector(':scope > .egd-task-name'), waits = board.querySelector(':scope > .egd-task-conditions');
    const mine = name && waits && groups.flatMap(group => group.slips).find(slip => slip.state === 'mine');
    if (mine) {
      const slip = doc.createElement('div');
      slip.className = 'egd-task-row egd-task-line-slip';
      markSlip(slip, mine, 0);
      name.replaceWith(slip);
      slip.append(name, waits);
    }
    return board;
  }
  Array.from(board.querySelectorAll('.egd-task-group')).forEach((section, index) => {
    const group = groups[index];
    if (!group) return;
    if (group.lanes) section.style.setProperty('--egd-cords', String(group.lanes));
    if (group.boardId) section.dataset.boardId = group.boardId;
    Array.from(section.querySelectorAll('.egd-task-row')).forEach((row, place) => {
      const slip = group.slips[place], task = view.groups[index].tasks[place];
      if (!slip) return;
      markSlip(row, slip, place);
      row.style.setProperty('--egd-slip', String(place));
      if (SAID_BY_SHAPE.has(task.statusText)) row.dataset.word = 'shape';
      // A wait the cord shows is said to a screen reader only; when there is no other, its list takes no room either.
      const lines = Array.from(row.querySelectorAll('.egd-task-condition'));
      const onCord = lines.filter((line, at) => slip.onCord.includes(task.conditions[at]?.gateId));
      for (const line of onCord) line.dataset.cord = 'true';
      if (lines.length && onCord.length === lines.length) lines[0].parentNode.dataset.cord = 'true';
      for (const { lane, from, part } of group.parts[place]) {
        const cord = doc.createElement('span');
        cord.className = 'egd-task-cord';
        cord.setAttribute('aria-hidden', 'true');
        Object.assign(cord.dataset, { part, from, ...(group.slips.find(other => other.taskId === from)?.state === 'done' ? { past: 'true' } : {}) });
        cord.style.setProperty('--egd-lane', String(lane));
        cord._egdCord = { graphId: group.graphId, from, row: place };
        row.appendChild(cord);
      }
    });
  });
  if (pressed) {
    const { graphId, taskId } = pressed;
    pressed = null;
    const row = Array.from(board.querySelectorAll('.egd-task-row')).find(node => node._egdSlip?.graphId === graphId && node._egdSlip.taskId === taskId);
    const list = row?.closest('.egd-task-board-list');
    // Only the list moves; scrollIntoView would move the Desk under a card that stands at its edge.
    if (list) doc.defaultView?.requestAnimationFrame(() => { list.scrollTop = row.offsetTop - list.offsetTop - 12; });
  }
  return board;
}

const originOf = address => { try { return new URL(address).origin; } catch { return null; } };

/** A sign-in is waited for on a page of that site, a file in the card that shows that folder. */
export function waitLooksAt(gate, card) {
  if (gate?.kind === 'oauth') return typeof gate.origin === 'string' && originOf(card?._browserState?.uri) === gate.origin;
  return gate?.kind === 'file' && typeof gate.root === 'string' && card?._fileRecord?.root === gate.root;
}

// bound: { graphId, taskId, gateId, cardId } rows of sign-ins that already have their own page. Such a wait looks at that page only.
function looksAt(slip, card, bound) {
  return listOf(slip?.waits).some(gate => {
    const own = bound.find(row => row.cardId && row.graphId === slip.graphId && row.taskId === slip.taskId && row.gateId === gate.gateId);
    return own ? own.cardId === card.id : waitLooksAt(gate, card);
  });
}

const slipsIn = root => Array.from(root.querySelectorAll('.egd-task-row[data-slip], .egd-task-strip-slip'));

/** The other ends of one slip: the steps before and after it, the cords between, and the cards its waits look at. */
export function slipEnds(node, { document, bound = [] }) {
  const slip = node?._egdSlip, board = node?.closest?.('.egd-task-board');
  if (!slip || !board) return [];
  const near = slipsIn(board).filter(other => other !== node && other._egdSlip?.graphId === slip.graphId
    && (slip.after.includes(other._egdSlip.taskId) || other._egdSlip.after.includes(slip.taskId)));
  const cords = Array.from(board.querySelectorAll('.egd-task-cord')).filter(({ _egdCord: cord }) => cord?.graphId === slip.graphId
    && (cord.from === slip.taskId || slip.after.includes(cord.from) && cord.row <= slip.row));
  const cards = slip.waits.length ? Array.from(document.querySelectorAll('.egd-browser-card, .egd-file-card')).filter(card => looksAt(slip, card, bound)) : [];
  return [...near, ...cords, ...cards];
}

/** The slips that wait for something this card has. */
export function slipsOfCard(card, { document, bound = [] }) {
  return card?.id ? slipsIn(document).filter(node => looksAt(node._egdSlip, card, bound)) : [];
}
