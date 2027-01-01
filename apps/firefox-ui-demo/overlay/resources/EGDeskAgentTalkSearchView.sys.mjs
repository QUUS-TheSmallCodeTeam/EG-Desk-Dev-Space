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
 * The field and its way out. onType(value, { composing, attachments?, day?, speaker? }): what stands in the field now; onSubmit(): Enter.
 * Drawn once while the search is open: the results are drawn apart from it, for a field that is drawn again loses the syllable being made.
 */
export function talkSearchBar({ el, icon }, { text: value = '', onType, onSubmit, onClose }) {
  let composing = false, endedAt = 0, attachments = false, day = '', speaker = 'all';
  const type = (words, making) => onType(words, { composing: making, ...(attachments && { attachments }), ...(day && { day }), ...(speaker !== 'all' && { speaker }) });
  const toggle = ev => {
    ev.stopPropagation();
    const button = ev.currentTarget;
    attachments = !attachments;
    button.setAttribute('aria-pressed', String(attachments));
    button.textContent = attachments ? `✓ ${text.attachments}` : text.attachments;
    button.style.backgroundColor = attachments ? 'var(--egd-primary-container)' : 'transparent';
    field.placeholder = attachments ? text.attachmentField : text.field;
    field.setAttribute('aria-label', field.placeholder);
    type(field.value, composing);
    field.focus({ preventScroll: true });
  };
  // A text field that is said to be a search: Gecko draws a clearing button of its own in type="search", next to ours.
  const field = el('input', {
    type: 'text',
    role: 'searchbox',
    inputmode: 'search',
    class: 'egd-codex-talk-search-input',
    style: { paddingInlineEnd: '92px' },
    maxlength: String(TALK_SEARCH_MAX_QUERY),
    placeholder: text.field,
    'aria-label': text.field,
    autocomplete: 'off',
    value,
    data: { testid: 'chat-talk-search-input', focusKey: 'talk-search-input' },
    oncompositionstart: () => { composing = true; },
    oncompositionend: ev => { composing = false; endedAt = ev.timeStamp; type(ev.currentTarget.value, false); },
    oninput: ev => type(ev.currentTarget.value, composing || ev.isComposing === true),
    onkeydown: ev => {
      // The Enter that ends a syllable, or the Esc that gives it up, can come just after the composition ended.
      if (imeHoldsKey({ key: ev.key === 'Escape' ? 'Enter' : ev.key, isComposing: ev.isComposing, keyCode: ev.keyCode, composing, endedAt, now: ev.timeStamp })) return;
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); onSubmit(); } else escapes(ev, onClose);
    },
  });
  const setDay = () => {
    if (day === date.value) return;
    day = date.value;
    clear.hidden = !day;
    type(field.value, composing);
  };
  const date = el('input', {
    type: 'date', lang: 'ko', 'aria-label': text.day, class: 'egd-codex-talk-search-date', autocomplete: 'off',
    style: { boxSizing: 'border-box', minWidth: '0', flex: '1 1 120px', height: '28px', margin: '0', padding: '0 6px',
      border: '1px solid var(--egd-outline-variant)', borderRadius: '8px', background: 'var(--egd-surface)', color: 'var(--egd-on-surface)', font: '400 12px/1.4 var(--egd-font)' },
    data: { testid: 'chat-talk-search-date', focusKey: 'talk-search-date' },
    oninput: setDay, onchange: setDay, onkeydown: ev => escapes(ev, onClose),
  });
  const clear = el('button', {
    type: 'button', class: 'egd-codex-talk-search-date-clear', hidden: true,
    style: { ...FINGER, flex: 'none', padding: '2px 6px', border: 'none', borderRadius: 'var(--egdv-radius-pill)', background: 'transparent',
      color: 'var(--egd-primary)', font: '500 12px/1.3 var(--egd-font)', whiteSpace: 'nowrap', cursor: 'pointer' },
    data: { testid: 'chat-talk-search-date-clear', focusKey: 'talk-search-date-clear' },
    onclick: ev => { ev.stopPropagation(); date.value = ''; setDay(); field.focus({ preventScroll: true }); },
    onkeydown: ev => escapes(ev, onClose),
  }, text.clearDay);
  const speakerStyle = active => ({
    backgroundColor: active ? 'var(--egd-primary-container)' : 'transparent',
    fontWeight: active ? '700' : '400', textDecoration: active ? 'underline' : 'none',
  });
  const speakers = Object.entries(text.speakers).map(([role, label]) => el('button', {
    type: 'button', class: 'egd-codex-talk-search-speaker', 'aria-pressed': String(speaker === role),
    style: { ...FINGER, flex: '1 0 auto', margin: '0', padding: '3px 6px', border: 'none', borderRadius: 'var(--egdv-radius-pill)',
      color: 'var(--egd-on-surface)', font: '400 12px/1.4 var(--egd-font)', whiteSpace: 'nowrap', cursor: 'pointer', ...speakerStyle(speaker === role) },
    data: { testid: `chat-talk-search-speaker-${role}`, focusKey: `talk-search-speaker-${role}`, speaker: role },
    onclick: ev => {
      ev.stopPropagation();
      if (speaker === role) return;
      speaker = role;
      for (const button of speakers) {
        const active = button === ev.currentTarget;
        button.setAttribute('aria-pressed', String(active));
        Object.assign(button.style, speakerStyle(active));
      }
      type(field.value, composing);
    },
    onkeydown: ev => escapes(ev, onClose),
  }, label));
  return el('div', { class: 'egd-codex-talk-search', role: 'search', 'aria-label': text.field, data: { testid: 'chat-talk-search' } },
    icon ? icon('search', 'egd-codex-talk-search-icon') : null,
    field,
    el('button', {
      type: 'button', class: 'egd-codex-talk-search-attachments',
      style: { ...FINGER, zIndex: '1', justifySelf: 'end', marginInlineEnd: '34px', padding: '2px 6px', border: 'none', borderRadius: 'var(--egdv-radius-pill)',
        background: 'transparent', color: 'var(--egd-on-surface)', font: '500 12px/1.3 var(--egd-font)', whiteSpace: 'nowrap', cursor: 'pointer' },
      'aria-label': text.attachmentsOnly, 'aria-pressed': 'false', title: text.attachmentsOnly,
      data: { testid: 'chat-talk-search-attachments', focusKey: 'talk-search-attachments' },
      onclick: toggle, onkeydown: ev => escapes(ev, onClose),
    }, text.attachments),
    el('button', {
      type: 'button',
      class: 'egd-codex-talk-search-close',
      style: FINGER,
      'aria-label': text.close,
      title: text.close,
      data: { testid: 'chat-talk-search-close', focusKey: 'talk-search-close' },
      onclick: ev => { ev.stopPropagation(); onClose(); },
    }, icon ? icon('close') : '×'),
    // Keep the search box first for focus restoration. The native calendar gets its own line even on narrow cards.
    el('div', { class: 'egd-codex-talk-search-date-row',
      style: { gridArea: '2 / 1', display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0', marginTop: '4px',
        boxSizing: 'border-box', width: '100%', paddingInlineEnd: '4px',
        color: 'var(--egd-on-surface-variant)', font: '500 12px/1.3 var(--egd-font)', whiteSpace: 'nowrap' } },
      el('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', flex: '1', minWidth: '0' } }, text.day, date), clear),
    el('div', { class: 'egd-codex-talk-search-speakers', role: 'group', 'aria-label': text.speaker,
      style: { gridArea: '3 / 1', display: 'flex', gap: '4px', minWidth: '0', marginTop: '4px' } }, ...speakers),
  );
}

const whoSaid = (row, agentName) => row.role === 'user' ? text.me : row.heldBack === 'otherAgent' && row.agentId ? text.otherAgent : agentName;

function snippetLine({ el }, { snippet, match }) {
  return el('span', { class: 'egd-codex-talk-search-snippet' }, ...(match
    ? [snippet.slice(0, match.start), el('mark', { class: 'egd-codex-talk-search-mark' }, snippet.slice(match.start, match.end)), snippet.slice(match.end)] : [snippet]));
}

function stateWords({ status, query, rows, hasMore, moreFailed }) {
  if (status === 'speaker' || (query?.speaker && (status === 'day' || status === 'attachments'))) return rows.length ? text.speakerFound(rows.length, hasMore) : text.speakerNone;
  if (status === 'day') return rows.length ? text.dayFound(rows.length, hasMore) : text.dayNone;
  if (status === 'attachments') return rows.length ? text.attachmentFound(rows.length, hasMore) : text.attachmentNone;
  if (status === 'searching') return text.looking;
  if (status === 'local') return rows.length ? text.onlyLoaded : text.noneLoaded;
  if (moreFailed) return text.moreFailed;
  if (query?.speaker && hasMore) return text.speakerPartial(rows.length);
  if (query?.day && !rows.length && hasMore) return text.dayNoneYet;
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
        'aria-label': `${[row.project?.title, when, who].filter(Boolean).join(', ')}: ${[row.attachment?.snippet, row.snippet].filter(Boolean).join(', ')}. ${text.go}`,
        data: { testid: 'chat-talk-search-open', focusKey: `talk-search-open-${id}` },
        onclick: ev => { ev.stopPropagation(); onOpen(row); },
      },
        row.project ? el('span', { class: 'egd-codex-talk-search-project' }, row.project.title) : null,
        el('span', { class: 'egd-codex-talk-search-when' }, when),
        el('span', { class: 'egd-codex-talk-search-who' }, who),
        row.attachment ? snippetLine({ el }, row.attachment) : null,
        row.snippet ? snippetLine({ el }, row) : null),
      row.attachment ? null : quoteOf(row, id));
  };
  const localMore = { speaker: text.loadedMore, local: text.loadedMore, attachments: text.attachmentMore, day: text.dayMore };
  const more = localMore[view.status] || (view.loadingMore ? text.looking : text.more);
  return el('div', {
    class: 'egd-codex-talk-search-results',
    'aria-busy': view.status === 'searching' || view.loadingMore ? 'true' : null,
    data: { testid: 'chat-talk-search-results', status: view.status },
    onkeydown: ev => {
      if (ev.key === 'Escape') return escapes(ev, onClose);
      if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
      // Only the buttons that open a result participate. Tab still reaches quote, retry and more.
      const items = [...ev.currentTarget.querySelectorAll('.egd-codex-talk-search-open')];
      const at = items.indexOf(ev.target);
      if (at < 0) return;
      const step = ev.key === 'ArrowDown' ? 1 : -1;
      const to = ev.key === 'Home' ? 0 : ev.key === 'End' ? items.length - 1 : (at + step + items.length) % items.length;
      ev.preventDefault();
      ev.stopPropagation();
      items[to].focus();
    },
  },
    el('p', { class: 'egd-codex-talk-search-state', role: 'status', data: { testid: 'chat-talk-search-state' } }, stateWords(view)),
    view.status === 'local' ? act(text.retry, { className: 'egd-codex-talk-search-retry', focusKey: 'retry', testid: 'chat-talk-search-retry', onpress: onRetry }) : null,
    view.rows.length ? el('ul', { class: 'egd-codex-talk-search-list' }, ...view.rows.map(rowOf)) : null,
    view.hasMore ? act(more,
      { className: 'egd-codex-talk-search-more', focusKey: 'more', testid: 'chat-talk-search-more', off: view.loadingMore, onpress: onMore }) : null,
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
