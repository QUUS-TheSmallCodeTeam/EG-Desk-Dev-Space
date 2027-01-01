// The list of conversations as sheets of paper: which room is being worked in, which
// one waits for the person and which lies quiet is seen before anything is read.
//
// - The shapes are those of a step of a task (EGDeskTaskSlips). The edge of a room an
//   Agent works in moves, the one that waits for me lies on top in the colour of a memo,
//   a failure has its edge and keeps its word. A quiet room lies flat, as before.
// - A room that is tied to a Board has that Board at its end, as small as on the rail.
// - Keep the status at the start of the preview, even before the pointer arrives.
//   The rows keep their order, their height, their keys.

const BEAT_MS = 2400; // the beat of a card at work
const SHAPE_SAYS = new Set(['답변 작성 중']);
const listOf = value => (Array.isArray(value) ? value : []);

/** doing: { word, waits } of the room, or null. lost: its last answer ended without one, so nothing goes on there now. */
export function roomShape(doing, lost = false) {
  if (!doing) return 'quiet';
  return doing.waits ? 'mine' : lost ? 'failed' : 'working';
}

/** The cards that went with the last words of a room and show now what they showed then. A page that moved on is not what was sent. */
export function sentCards(thread, cards) {
  const went = listOf(thread?.messages).slice(-20).flatMap(message => listOf(message?.inputReferences)).map(one => one?.localSource?.sourceRef).filter(ref => ref?.viewId);
  const page = uri => String(uri || '').split('#')[0];
  const shows = (card, ref) => (ref.uri ? page(card._browserState?.uri) === page(ref.uri) : !ref.fileId || card._fileView?.snapshot?.()?.fileId === ref.fileId);
  return listOf(cards).filter(card => went.some(ref => ref.viewId === card.id && shows(card, ref)));
}

/** A disk may give the letters of a Korean name taken apart, and an answer names the file with them together. */
const plain = path => (typeof path === 'string' ? path.normalize('NFC') : '');
/**
 * The cards on the Desk a room works with: what was attached to it, the files it was given or wrote, and the results it
 * laid down. fileOf(card) -> the path of the file a card shows.
 */
export function roomCards(thread, cards, fileOf = () => null) {
  if (!thread) return [];
  const attached = [...listOf(thread.inputSources), ...listOf(thread.briefingInputs)].map(item => item?.sourceRef);
  const ids = new Set([...attached.map(ref => ref?.viewId), ...sentCards(thread, cards).map(card => card.id)].filter(Boolean)), paths = new Set(attached.map(ref => plain(ref?.path)).filter(Boolean));
  for (const message of listOf(thread.messages).slice(-20)) for (const made of listOf(message?.artifacts)) if (made?.target?.path) paths.add(plain(made.target.path));
  const hers = from => !!from && (from.conversationId ? from.conversationId === thread.conversationId : !!from.threadId && from.threadId === thread.id);
  return listOf(cards).filter(card => ids.has(card.id) || hers(card._resultRecord?.source) || hers(card._inputReference) || (paths.size > 0 && paths.has(plain(fileOf(card)))));
}

/** One row of the list, just drawn. picture: the small Board of the room, or null. */
export function dressRoom(row, { id, doing = null, lost = false, boardId = null, picture = null }) {
  const shape = roomShape(doing, lost);
  row.dataset.room = id;
  row.dataset.roomState = shape;
  if (boardId) row.dataset.boardId = boardId;
  // The list is drawn again with every word that comes in: the beat goes on where it was.
  if (shape === 'working') row.style.setProperty('--egd-breath-from', `-${Date.now() % BEAT_MS}ms`);
  const word = shape === 'working' ? row.querySelector('.egd-codex-thread-preview')?.firstChild : null;
  if (word?.nodeType === 3 && SHAPE_SAYS.has(word.data)) {
    const said = row.ownerDocument.createElement('span'), dot = word.nextSibling;
    said.className = 'egd-codex-thread-said';
    word.before(said);
    said.append(...[word, dot].filter(Boolean));
  }
  if (picture) row.querySelector('.egd-codex-thread-item-row')?.append(picture);
  return row;
}
