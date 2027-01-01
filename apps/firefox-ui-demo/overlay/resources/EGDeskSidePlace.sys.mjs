// The side panel while nothing stands in it: a place with a dashed edge, and under it the sheets that can be put there with one press.
//
// - A dashed edge is a place something is about to take. The place has the size of the card that would stand there: of the one that is carried on the Desk,
//   or of the sheet that is pointed at. The hand anywhere over the panel is enough to put a carried card there.
// - A sheet is drawn as that card lies on the Desk now. While there is none it is blank and its edge is dashed too: pressing makes a new one, as before.
// - Nothing is measured while a card is carried except once, at its start: the panel stands still under it.

/** As large as the card is when the Desk is seen at full size, and no larger than the room there is. */
export function seatSize({ width, height } = {}, room) {
  if (!(width > 0 && height > 0 && room?.width > 0 && room?.height > 0)) return null;
  const part = Math.min(1, room.width / width, room.height / height);
  return { width: Math.round(width * part), height: Math.round(height * part) };
}

const holds = (box, point) => !!box && box.width > 0 && point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;

/**
 * minis() -> the small pictures of the Desk; cardOf(kind) -> the card a press on that sheet would take, or null; sizeOf(card, kind) -> { width, height } in Desk
 * units, without a card the size a new one of that kind gets; on() -> false leaves the panel in words.
 */
export function createSidePlace({ document, minis, sizeOf, cardOf = () => null, on = () => true }) {
  let shown = null, near = false, frame = null, stands = null; // what the place is for now; the hand is over the panel; where the panel and the place are while a card is carried
  const empty = () => document.getElementById('egd-side-dock-empty');
  const open = () => { const box = empty(); return on() && box && !box.hidden && document.getElementById('egd-side-dock')?.hidden === false ? box : null; };
  const sheet = (card, type, size) => { const { width, height } = sizeOf(card, type); return minis().sheetOf(card, { type, width, height, size }); };

  // key: a card, or the kind of a new one.
  function stand(box, key, size, picture) {
    const seat = box.querySelector('.egd-side-place-seat');
    if (!seat || shown === key) return;
    shown = key;
    const room = seat.parentNode.getBoundingClientRect(), fit = key ? seatSize(size, room) : null;
    seat.style.width = fit ? `${fit.width}px` : '';
    seat.style.height = fit ? `${fit.height}px` : '';
    seat.replaceChildren(...(fit && picture ? [picture()] : []));
  }

  function rest() {
    const box = empty();
    if (box && shown) stand(box, null);
    if (near) box?.removeAttribute('data-near');
    shown = frame = stands = null;
    near = false;
  }

  function dressSheets(box) {
    for (const button of box.querySelectorAll('.egd-side-dock-quick-btn')) dressSheet(button, cardOf(button.dataset.quickAction));
  }

  function point(event) {
    const box = open(), out = event.type.endsWith('out');
    if (!box || event.buttons > 0) return;
    if (!out && !box.contains(event.relatedTarget)) dressSheets(box); // the Desk may have changed since the panel opened
    const button = (out ? event.relatedTarget : event.target)?.closest?.('.egd-side-dock-quick-btn'), kind = button?.dataset.quickAction;
    if (!kind) { rest(); return; }
    const card = cardOf(kind);
    dressSheet(button, card);
    stand(box, card || kind, sizeOf(card, kind), () => sheet(card, kind, 'seat'));
  }

  function dressSheet(button, card) {
    const picture = sheet(card, button.dataset.quickAction, 'pick'), before = button.querySelector('.egd-board-mini');
    if (!before) button.prepend(picture);
    else if (before !== picture) before.replaceWith(picture);
    if (card) button.dataset.egdLeads = `card:${card.id}`;
    else delete button.dataset.egdLeads;
    // That it is put beside the Desk is what the place says; the whole name stays for a screen reader and on a rest of the pointer.
    const name = button.querySelector('span:not([class])'), [, thing, act] = /^(.+?)( 옆에 두기| 보기)$/.exec(name?.textContent || '') || [];
    if (!thing || name.firstElementChild) return;
    const said = document.createElement('span');
    said.className = 'egd-ask-said';
    said.textContent = act;
    name.replaceChildren(thing, said);
  }

  return {
    /** The panel has just opened with nothing in it, or the look was changed. */
    dress() {
      const box = empty();
      if (!box) return;
      if (!on() || !minis()) { delete box.dataset.place; return; }
      if (!box.querySelector('.egd-side-place')) {
        const place = document.createElement('div'), seat = document.createElement('div');
        place.className = 'egd-side-place';
        place.setAttribute('aria-hidden', 'true');
        seat.className = 'egd-side-place-seat';
        place.append(seat);
        box.prepend(place);
        for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) box.addEventListener(type, point);
      }
      box.dataset.place = '';
      dressSheets(box);
      rest();
    },
    /** A card is carried on the Desk, the hand at this point: the place takes its size. -> where the place is, while letting go would put the card there; else null. */
    hold(card, at) {
      const box = open(), seat = box?.querySelector('.egd-side-place-seat');
      if (!seat) return null;
      frame ||= document.getElementById('egd-side-dock').getBoundingClientRect();
      stand(box, card, sizeOf(card), () => sheet(card, 'card', 'seat'));
      const over = holds(frame, at);
      if (over !== near) box.toggleAttribute('data-near', near = over); // the sheets under the hand do not answer to it meanwhile
      return over ? stands ||= seat.getBoundingClientRect() : null;
    },
    rest,
  };
}
