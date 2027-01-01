// What can be done with a Board: the three things done day after day lie open, and the rest is one press further in. Nothing is taken away,
// every item keeps its name, its words and its turn among the others.

// Saving, taking the Board to a conversation and putting it away stood on the Board's own name tag before they moved into its menu.
// A Board with a conversation of its own is taken there.
const OFTEN = [['board-save'], ['board-thread-open', 'board-attach-chat'], ['board-close']];
// What belongs together among the rest; a little room stands between the lots.
const LOTS = [['board-save-as', 'board-history'], ['board-project-folder', 'board-project-detach'], ['joint-propose-from-board', 'board-attach-chat'], ['board-export', 'board-export-json-canvas'],
  ['board-consent', 'board-agent-ask-policy', 'board-review-request', 'board-review-results']];
const lotOf = item => LOTS.findIndex(lot => lot.includes(item.dataset.testid));

/** Longer or shorter, the menu stays under the hand that pressed it: it opens downwards from its place, and goes up only as far as the window is short. */
export function growInPlace(menu, top, { innerHeight, margin = 8 }) {
  menu.style.top = `${Math.round(top)}px`;
  menu.style.top = `${Math.round(Math.max(margin, Math.min(top, innerHeight - margin - menu.getBoundingClientRect().height)))}px`;
}

/**
 * items: the buttons of the menu in their order. title: the Board. icon: what turns when the rest is open. onFold(): another number of lines shows now.
 * -> { nodes, reach(), key(event) } or null when the menu is short enough as it is. reach(): what the arrow keys go through now; key(event) -> true when it was handled.
 */
export function foldBoardMenu(document, items, { title = '', icon = null, onFold = () => {} } = {}) {
  const often = OFTEN.map(names => names.map(name => items.find(item => item.dataset.testid === name)).find(Boolean)).filter(Boolean), rest = items.filter(item => !often.includes(item));
  if (rest.length < 3) return null;
  const more = document.createElement('button'), inner = document.createElement('div');
  more.className = 'egd-board-menu-item egd-board-menu-more';
  more.append('더 보기', ...(icon ? [icon] : []));
  inner.className = 'egd-board-menu-rest';
  inner.append(...rest);
  for (const [name, value] of Object.entries({ type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `${title} 보드 작업 더 보기`, 'data-testid': 'board-menu-more' })) more.setAttribute(name, value);
  for (const [name, value] of Object.entries({ role: 'group', 'aria-label': '더 보기' })) inner.setAttribute(name, value);
  rest.forEach((item, at) => { if (at && lotOf(item) !== lotOf(rest[at - 1])) item.dataset.apart = ''; });
  inner.hidden = true;
  function turn(open) {
    inner.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    onFold();
    (open ? rest[0] : more).focus();
  }
  more.addEventListener('click', event => { event.stopPropagation(); turn(inner.hidden); });
  return {
    nodes: [...often, more, inner],
    reach: () => [...often, more, ...(inner.hidden ? [] : rest)],
    key(event) {
      const at = document.activeElement;
      if (event.key === 'ArrowRight' && at === more && inner.hidden) turn(true);
      else if (event.key === 'ArrowLeft' && !inner.hidden && (at === more || inner.contains(at))) turn(false);
      else return false;
      return true;
    },
  };
}
