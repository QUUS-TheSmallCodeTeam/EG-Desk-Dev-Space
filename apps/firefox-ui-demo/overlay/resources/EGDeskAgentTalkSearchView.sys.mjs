// How the search through what was said with an Agent is drawn, and the past words put on the next message (flag EGDESK_AGENT_MULTI_SEARCH, design 4.5).
// Pure view builders only; `el` and `icon` come from the screen, and no browser globals are touched here. The state is EGDeskAgentTalkSearch.sys.mjs.
import { FINGER } from './EGDeskAgentProjectRouteView.sys.mjs';
import { AGENT_TALK_SEARCH_TEXT as text, TALK_SEARCH_MAX_QUERY, talkWhen } from './EGDeskAgentTalkSearch.sys.mjs';
import { imeHoldsKey } from './EGDeskRailSearchView.sys.mjs';

const escapes = (ev, onClose) => {
  if (ev.key !== 'Escape' || ev.isComposing || ev.keyCode === 229) return;
  ev.preventDefault();
  ev.stopPropagation();
  onClose?.();
};

/**
 * The field and its way out. onType(value, { composing }): what stands in the field now; onSubmit(): Enter.
 * Drawn once while the search is open: the results are drawn apart from it, for a field that is drawn again loses the syllable being made.
 */
export function talkSearchBar({ el, icon }, { text: value = '', onType, onSubmit, onClose }) {
  let composing = false, endedAt = 0;
  return el('div', { class: 'egd-codex-talk-search', role: 'search', 'aria-label': text.field, data: { testid: 'chat-talk-search' } },
    icon ? icon('search', 'egd-codex-talk-search-icon') : null,
    // A text field that is said to be a search: Gecko draws a clearing button of its own in type="search", next to ours.
    el('input', {
      type: 'text',
      role: 'searchbox',
      inputmode: 'search',
      class: 'egd-codex-talk-search-input',
      maxlength: String(TALK_SEARCH_MAX_QUERY),
      placeholder: text.field,
      'aria-label': text.field,
      autocomplete: 'off',
      value,
      data: { testid: 'chat-talk-search-input', focusKey: 'talk-search-input' },
      oncompositionstart: () => { composing = true; },
      oncompositionend: ev => { composing = false; endedAt = ev.timeStamp; onType(ev.currentTarget.value, { composing: false }); },
      oninput: ev => onType(ev.currentTarget.value, { composing: composing || ev.isComposing === true }),
      onkeydown: ev => {
        // The Enter that ends a syllable, or the Esc that gives it up, can come just after the composition ended.
        if (imeHoldsKey({ key: ev.key === 'Escape' ? 'Enter' : ev.key, isComposing: ev.isComposing, keyCode: ev.keyCode, composing, endedAt, now: ev.timeStamp })) return;
        if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); onSubmit(); } else escapes(ev, onClose);
      },
    }),
    el('button', {
      type: 'button',
      class: 'egd-codex-talk-search-close',
      style: FINGER,
      'aria-label': text.close,
      title: text.close,
      data: { testid: 'chat-talk-search-close', focusKey: 'talk-search-close' },
      onclick: ev => { ev.stopPropagation(); onClose(); },
    }, icon ? icon('close') : '×'),
  );
}

const whoSaid = (row, agentName) => row.role === 'user' ? text.me : row.heldBack === 'otherAgent' && row.agentId ? text.otherAgent : agentName;

function snippetLine({ el }, { snippet, match }) {
  return el('span', { class: 'egd-codex-talk-search-snippet' }, ...(match
    ? [snippet.slice(0, match.start), el('mark', { class: 'egd-codex-talk-search-mark' }, snippet.slice(match.start, match.end)), snippet.slice(match.end)] : [snippet]));
}

function stateWords({ status, rows, hasMore, moreFailed }) {
  if (status === 'searching') return text.looking;
  if (status === 'local') return rows.length ? text.onlyLoaded : text.noneLoaded;
  if (moreFailed) return text.moreFailed;
  return rows.length ? text.found(rows.length) : hasMore ? text.noneYet : text.none;
}

/**
 * What was found (view: createTalkSearch().view()); null while nothing is looked for. A press on a row goes to where it was said: onOpen(row). onQuote(row): onto the next message.
 * quoted(row): is it on it already; full: it holds as many as it can.
 */
export function talkSearchResults({ el }, { view, now, formatTime, agentName = 'Agent', quoted = () => false, full = false, onOpen, onQuote, onMore, onRetry, onClose }) {
  if (view.status === 'idle') return null;
  // It stays where the keyboard is and says why nothing happens, so it is not `disabled`.
  const act = (words, { className, focusKey, testid, label = null, title = null, off = false, onpress }) => el('button', {
    type: 'button', class: className, style: FINGER, 'aria-label': label, title, 'aria-disabled': off ? 'true' : null, data: { testid, focusKey: `talk-search-${focusKey}` },
    onclick: ev => { ev.stopPropagation(); if (!off) onpress?.(); },
  }, words);
  const quoteOf = (row, id) => {
    if (row.attachable === false) return el('span', { class: 'egd-codex-talk-search-held', data: { heldBack: row.heldBack || 'unknown' } }, text.held[row.heldBack] || text.held.unknown);
    const on = quoted(row), no = !on && full;
    return act(on ? text.quoted : text.quote, { className: 'egd-codex-talk-search-quote', focusKey: `quote-${id}`, testid: 'chat-talk-search-quote', off: on || no, title: no ? text.full : null,
      label: `${on ? text.quoted : text.quote}: ${row.snippet}${no ? `. ${text.full}` : ''}`, onpress: () => onQuote?.(row) });
  };
  const rowOf = row => {
    const when = talkWhen(row.ts, now, { formatTime }), who = whoSaid(row, agentName), id = `${row.clientThreadId}-${row.localMessageId ?? row.messageId}`;
    return el('li', { class: 'egd-codex-talk-search-row', data: { testid: 'chat-talk-search-row', clientThreadId: row.clientThreadId, messageId: row.messageId } },
      el('button', {
        type: 'button',
        class: 'egd-codex-talk-search-open',
        style: FINGER,
        'aria-label': `${[row.project?.title, when, who].filter(Boolean).join(', ')}: ${row.snippet}. ${text.go}`,
        data: { testid: 'chat-talk-search-open', focusKey: `talk-search-open-${id}` },
        onclick: ev => { ev.stopPropagation(); onOpen(row); },
      },
        row.project ? el('span', { class: 'egd-codex-talk-search-project' }, row.project.title) : null,
        el('span', { class: 'egd-codex-talk-search-when' }, when),
        el('span', { class: 'egd-codex-talk-search-who' }, who),
        snippetLine({ el }, row)),
      quoteOf(row, id));
  };
  return el('div', {
    class: 'egd-codex-talk-search-results',
    'aria-busy': view.status === 'searching' || view.loadingMore ? 'true' : null,
    data: { testid: 'chat-talk-search-results', status: view.status },
    onkeydown: ev => escapes(ev, onClose),
  },
    el('p', { class: 'egd-codex-talk-search-state', role: 'status', data: { testid: 'chat-talk-search-state' } }, stateWords(view)),
    view.status === 'local' ? act(text.retry, { className: 'egd-codex-talk-search-retry', focusKey: 'retry', testid: 'chat-talk-search-retry', onpress: onRetry }) : null,
    view.rows.length ? el('ul', { class: 'egd-codex-talk-search-list' }, ...view.rows.map(rowOf)) : null,
    view.status === 'ready' && view.hasMore ? act(view.loadingMore ? text.looking : text.more, { className: 'egd-codex-talk-search-more', focusKey: 'more', testid: 'chat-talk-search-more', off: view.loadingMore, onpress: onMore }) : null,
  );
}

/** Over the composer: the past words that go along with the next message (createQuotedTalk().list), each with a way to take it off: onRemove(key). null when there are none. */
export function quotedTalkBar({ el, icon }, { quotes, agentName = 'Agent', onRemove }) {
  if (!quotes?.length) return null;
  return el('div', { class: 'egd-codex-talk-search-chips', role: 'group', 'aria-label': text.quotes(quotes.length), data: { testid: 'chat-quoted-talk' } },
    el('span', { class: 'egd-codex-talk-search-chips-head', 'aria-hidden': 'true' }, text.quotesHead),
    ...quotes.map(row => el('span', { class: 'egd-codex-talk-search-chip', title: row.snippet, data: { testid: 'chat-quoted-talk-chip' } },
      el('span', { class: 'egd-codex-talk-search-chip-from' }, row.project?.title || whoSaid(row, agentName)),
      el('span', { class: 'egd-codex-talk-search-chip-words' }, row.snippet),
      el('button', {
        type: 'button',
        class: 'egd-codex-talk-search-chip-remove',
        style: FINGER,
        'aria-label': text.unquote(row.snippet),
        title: text.unquote(row.snippet),
        data: { testid: 'chat-quoted-talk-remove', focusKey: `talk-unquote-${row.clientThreadId}-${row.localMessageId}` },
        onclick: ev => { ev.stopPropagation(); onRemove(row.key); },
      }, icon ? icon('close') : '×'))));
}
