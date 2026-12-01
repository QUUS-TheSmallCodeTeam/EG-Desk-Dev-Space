// Round n design ninth pass (lane AGENTON; philosophy P16, gap V15: the working Agent is seen on the card it works on). With the
// canonical look on, a card an Agent is working on carries one small mark at its head corner: the Agent's face as the chat draws
// it. The V9-AGENTON CSS block lets it breathe while the work goes on and gives it one ring when the work stops; then it is gone.
// The mark is drawn only from a fact the surface already holds:
//   Browser card: the BRW-13 badge says 'operating' and the run bindings of that card name the Agent (AGENT-05 identity).
//   File card: a run in progress changed files inside the card's verified project root (AGENT-05 file badge, busy).
// No fact, no mark: nothing is guessed for other kinds of card. Paint only: the card's place, size and stacking are never written.
// Look off: sync returns before any write (a mark this module itself put earlier is taken away). Pure: timers are handed in.
export const AGENTON_CLASS = 'egd-agent-on';
export const AGENTON_AVATAR_CLASS = 'egd-codex-message-avatar';
export const AGENTON_STATE_ATTR = 'data-egd-agent-on';
export const AGENTON_SIGNATURE_ATTR = 'data-egd-agent-on-face';
export const AGENTON_RING_MS = 1200; // the CSS block's ring time (kept equal by the lane test)

const nameOf = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

/** Browser card: working only while the badge is 'operating' and the bindings resolved an Agent ('recent' shows a remembered one: not working). */
export function browserFact(badgeView, identityView) {
  const name = nameOf(identityView?.name);
  if (badgeView?.mode !== 'operating' || identityView?.shown !== true || !name) return null;
  return { working: true, name, avatar: identityView.avatar || null };
}

/** File card: working only while the badge's run is in progress. */
export function fileFact(badge) {
  const name = nameOf(badge?.name);
  if (badge?.busy !== true || !name) return null;
  return { working: true, name, avatar: badge.avatar || null };
}

/**
 * createAgentOn({ isOn, setTimer, clearTimer, face, make }) → { sync }.
 * - face(avatar, name) → { text, photo, toneClass }: the chat's own face view.
 * - make({ className, name, text, photo }) → a new element (the surface builds it; nothing is looked up here).
 * - sync(card, fact): fact from browserFact / fileFact (null: no work). True while a mark is on the card.
 */
export function createAgentOn({ isOn, setTimer, clearTimer, face, make } = {}) {
  const on = () => { try { return typeof isOn === 'function' && isOn() === true; } catch { return false; } };
  const leaving = new WeakMap(); // mark → timer id
  const find = card => { try { return [...(card?.children || [])].find(child => child?.classList?.contains(AGENTON_CLASS)) || null; } catch { return null; } };
  const drop = mark => {
    try {
      const timer = leaving.get(mark);
      if (timer !== undefined) { leaving.delete(mark); if (typeof clearTimer === 'function') clearTimer(timer); }
      mark.remove();
    } catch { /* the mark is gone */ }
  };
  return {
    sync(card, fact) {
      const mark = find(card);
      if (!on()) { if (mark) drop(mark); return false; }
      if (!card || typeof card.appendChild !== 'function') return false;
      if (fact?.working === true && nameOf(fact.name)) {
        if (typeof face !== 'function' || typeof make !== 'function') return false;
        let view = null;
        try { view = face(fact.avatar || null, fact.name); } catch { return false; }
        const text = typeof view?.text === 'string' ? view.text : '';
        const photo = typeof view?.photo === 'string' && view.photo ? view.photo : null;
        const toneClass = typeof view?.toneClass === 'string' ? view.toneClass : '';
        if (!text && !photo) return false;
        const signature = [fact.name, photo || text, toneClass].join('\u0000');
        if (mark && mark.getAttribute(AGENTON_STATE_ATTR) === 'working' && mark.getAttribute(AGENTON_SIGNATURE_ATTR) === signature) return true;
        try {
          const next = make({ className: `${AGENTON_AVATAR_CLASS} ${AGENTON_CLASS}${toneClass}`, name: fact.name, text, photo });
          if (!next || typeof next.setAttribute !== 'function') return false;
          next.setAttribute(AGENTON_STATE_ATTR, 'working');
          next.setAttribute(AGENTON_SIGNATURE_ATTR, signature);
          if (mark) drop(mark);
          card.appendChild(next);
          return true;
        } catch { return false; }
      }
      if (!mark) return false;
      if (leaving.has(mark)) return true; // the ring is running
      if (typeof setTimer !== 'function') { drop(mark); return false; } // without a timer the ring could never be taken off
      try {
        mark.setAttribute(AGENTON_STATE_ATTR, 'done');
        leaving.set(mark, setTimer(() => { leaving.delete(mark); try { mark.remove(); } catch { /* gone */ } }, AGENTON_RING_MS));
        return true;
      } catch { drop(mark); return false; }
    },
  };
}
