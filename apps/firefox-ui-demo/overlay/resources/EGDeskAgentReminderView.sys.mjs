// How a reminder is drawn (flag EGDESK_AGENT_REMINDERS, default off): the card that asks before anything is kept, the chip with what waits, and its list. The state is EGDeskAgentReminderState.sys.mjs.
// Pure view builders only: `document` comes from the screen, and no browser globals are touched here. Words are put in as text, never as markup.
// Each gives null, and makes no element, while the switch is off or there is nothing to show. None takes the focus, calls the bridge or keeps anything: that is for the screen, when a button is pressed.
import { FINGER } from './EGDeskAgentProjectRouteView.sys.mjs';
import { AGENT_REMINDER_TEXT as text, agentRemindersEnabled, reminderDueLabel, reminderFailure, reminderNeedsOtherTime, waitingReminders } from './EGDeskAgentReminderState.sys.mjs';

const PANEL_ID = 'egd-codex-reminder-list';

/** One element: its attributes, what listens on it ({ click }), and what it holds: words, or elements (null for none). */
function make(document, tag, attributes, holds, listeners = {}) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value != null) node.setAttribute(name, String(value));
  for (const [type, run] of Object.entries(listeners)) node.addEventListener(type, run);
  if (Array.isArray(holds)) node.append(...holds.filter(Boolean)); else node.textContent = holds;
  return node;
}
const stop = event => event.stopPropagation();

function button(document, words, { action, name = action, off = false, onpress, ...more }) {
  const node = make(document, 'button', {
    type: 'button', class: `egd-codex-reminder-button egd-codex-reminder-${action}`, 'data-action': action, 'data-testid': `chat-agent-reminder-${action}`, 'data-focus-key': `agent-reminder-${name}`, disabled: off ? '' : null, ...more,
  }, words, { click: event => { event.stopPropagation(); onpress(); } });
  Object.assign(node.style, FINGER);
  return node;
}

// Enter and Esc of a field or a window, but not those that end a syllable being written.
const onKey = (key, run) => event => {
  if (event.key !== key || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.stopPropagation();
  run();
};

/**
 * Where the person says another time: one field for the date and the time, what is wrong with it (error, in words), and two ways on. name tells two of them on one screen apart.
 * onSubmit(value) comes once for each drawing, by the button or by Enter. onLeave(): '그대로 두기' or Esc. A date half written is nowhere but in the field, so the screen takes this along whole and
 * makes another only when something came of a press.
 */
export function renderReminderTimeForm({ document }, { capabilities, value = '', min, max, busy = false, error = null, submitText = text.keepAt, name = 'other', onSubmit, onLeave } = {}) {
  if (!agentRemindersEnabled({ capabilities })) return null;
  const id = `egd-codex-reminder-when-${name}`;
  let pressed = busy;
  const submit = () => {
    if (pressed) return;
    pressed = true;
    onSubmit?.(field.value);
  };
  const leave = () => { if (!pressed) onLeave?.(); };
  const field = make(document, 'input', {
    type: 'datetime-local', id, class: 'egd-codex-reminder-field', value, min, max, required: '', disabled: busy ? '' : null, 'data-testid': 'chat-agent-reminder-field',
    'data-focus-key': `agent-reminder-field-${name}`, 'aria-invalid': error ? 'true' : null, 'aria-describedby': error ? `${id}-error` : null,
  }, [], { keydown: onKey('Enter', submit) });
  field.value = value;
  return make(document, 'div', { class: 'egd-codex-reminder-form', role: 'group', 'aria-busy': busy ? 'true' : null, 'data-testid': 'chat-agent-reminder-form' }, [
    make(document, 'label', { for: id, class: 'egd-codex-reminder-label' }, text.when),
    field,
    error && make(document, 'p', { id: `${id}-error`, class: 'egd-codex-reminder-error', role: 'alert', 'data-testid': 'chat-agent-reminder-error' }, error),
    make(document, 'div', { class: 'egd-codex-reminder-actions' }, [
      button(document, submitText, { action: 'submit', name: `submit-${name}`, off: busy, onpress: submit }),
      button(document, text.leave, { action: 'leave', name: `leave-${name}`, off: busy, onpress: leave }),
    ]),
  ], { keydown: onKey('Escape', leave) });
}

/**
 * The card over the composer. proposal, notice: what POST /chat/reminders/propose answered; neither: no card.
 * After a press on '그날로 잡기' the screen draws it again: with busy while POST /chat/reminders runs, then with the reminder it answered, or with the error.
 * onConfirm() is the only way to a kept reminder at the time on the card, and comes once for each drawing. onDismiss(): '안 잡기' or '닫기'; the card goes, and nothing is sent.
 * onOther(): '다른 때로', on a screen that asks for one. What it asks with (form, a renderReminderTimeForm) stands in place of the buttons.
 */
export function renderReminderProposalCard({ document }, { capabilities, proposal, notice, reminder = null, busy = false, error = null, agentLabel, now, form = null, onConfirm, onOther, onDismiss } = {}) {
  if (!agentRemindersEnabled({ capabilities }) || (!proposal && !notice && !reminder)) return null;
  const failure = !reminder && !busy && proposal && error ? reminderFailure(error) : null;
  const state = reminder ? 'saved' : !proposal ? 'notice' : form ? 'other' : busy ? 'saving' : failure ? 'failed' : 'asking';
  let pressed = state === 'saving';
  const buttons = [], once = act => () => {
    if (pressed) return;
    pressed = true; // a second press can come before the card is drawn again
    for (const node of buttons) node.setAttribute('disabled', '');
    act?.();
  };
  const line = (part, words, role = null) => make(document, 'p', { class: `egd-codex-reminder-${part}`, role, 'data-testid': `chat-agent-reminder-${part}` }, words);
  const lines = state === 'saved' ? [line('saved', text.saved(proposal?.dueLabel || reminderDueLabel(reminder.dueAt, { tzOffsetMin: reminder.tzOffsetMin, now }), agentLabel), 'status')]
    : state === 'notice' ? [line('notice', typeof notice.text === 'string' && notice.text || text.notKept, 'status')]
      : [state === 'other' || failure && !failure.retry ? null : line('ask', typeof proposal.promptText === 'string' && proposal.promptText || text.prompt, 'status'), // no question where it cannot be answered with yes
        line('detail', `${proposal.dueLabel || reminderDueLabel(proposal.dueAt, { tzOffsetMin: proposal.tzOffsetMin, now })} · ${proposal.summary}`), state === 'failed' && line('error', failure.text, 'alert')];
  const asks = state === 'asking' || state === 'saving' || state === 'failed' && failure.retry;
  if (asks) buttons.push(button(document, text.confirm, { action: 'confirm', off: pressed, onpress: once(onConfirm) }));
  if (onOther && (asks || state === 'failed' && reminderNeedsOtherTime(error))) buttons.push(button(document, text.other, { action: 'other', off: pressed, onpress: once(onOther) }));
  if (state !== 'other') buttons.push(button(document, asks ? text.dismiss : text.close, { action: 'dismiss', off: pressed, onpress: once(onDismiss) }));
  return make(document, 'div', { class: 'egd-codex-reminder', role: 'group', 'aria-label': text.card, 'aria-busy': state === 'saving' ? 'true' : null, 'data-testid': 'chat-agent-reminder-card', 'data-state': state },
    [...lines, state === 'other' ? form : make(document, 'div', { class: 'egd-codex-reminder-actions' }, buttons)]);
}

/** '약속 2' at the head of the room, only while something waits there. panelId: the id its list is drawn with, where a screen can show two. */
export function renderReminderChip({ document }, { capabilities, reminders, open = false, panelId = PANEL_ID, onToggle } = {}) {
  const count = waitingReminders(reminders).length;
  if (!agentRemindersEnabled({ capabilities }) || !count) return null;
  return button(document, text.chip(count), { action: 'chip', 'aria-label': text.chipLabel(count), 'aria-haspopup': 'dialog', 'aria-expanded': String(Boolean(open)), 'aria-controls': panelId, onpress: () => onToggle?.() });
}

/**
 * The list behind the chip, the earliest first. onCancel(reminderId): one press for each drawing; cancelling: the ids on their way (an array or a Set); error: why the last one was not called off;
 * told: another line about the last press, in words. Esc and '닫기': onClose(). now: the screen's clock, for the year.
 * On a screen that can: onChange(reminderId), '시간 변경', with edit = { reminderId, form } while its new time is asked for (a renderReminderTimeForm); and onOpen(reminderId), the way to the talk it was
 * asked in, on each row whose place(reminder) says in words where that is, null where the person is there already.
 */
export function renderReminderListPanel({ document }, { capabilities, reminders, now, panelId = PANEL_ID, cancelling = [], error = null, told = null, edit = null, place = () => null, onCancel, onChange, onOpen, onClose } = {}) {
  if (!agentRemindersEnabled({ capabilities })) return null;
  const sent = new Set(cancelling);
  const row = given => {
    const { reminderId, dueAt, tzOffsetMin, summary } = given, where = place(given), form = edit?.reminderId === reminderId ? edit.form : null;
    const when = reminderDueLabel(dueAt, { tzOffsetMin, now }), going = sent.has(reminderId);
    const cancel = button(document, text.cancel, { action: 'cancel', name: `cancel-${reminderId}`, off: going, 'aria-label': `${text.cancel}: ${when} ${summary}`, onpress: () => {
      if (sent.has(reminderId)) return;
      sent.add(reminderId);
      cancel.setAttribute('disabled', '');
      onCancel?.(reminderId);
    } });
    return make(document, 'li', { class: 'egd-codex-reminder-row', 'aria-busy': going ? 'true' : null, 'data-testid': 'chat-agent-reminder-row', 'data-reminder-id': reminderId }, [
      make(document, 'span', { class: 'egd-codex-reminder-when', 'data-testid': 'chat-agent-reminder-when' }, when),
      make(document, 'span', { class: 'egd-codex-reminder-summary', 'data-testid': 'chat-agent-reminder-summary' }, summary),
      where && make(document, 'span', { class: 'egd-codex-reminder-place', 'data-testid': 'chat-agent-reminder-place' }, where),
      ...form ? [form] : [
        where && onOpen && button(document, text.open, { action: 'open', name: `open-${reminderId}`, 'aria-label': `${text.open}: ${where} ${summary}`, onpress: () => onOpen(reminderId) }),
        onChange && button(document, text.change, { action: 'change', name: `change-${reminderId}`, off: going, 'aria-label': `${text.change}: ${when} ${summary}`, onpress: () => onChange(reminderId) }),
        cancel,
      ],
    ]);
  };
  const rows = waitingReminders(reminders).map(row);
  return make(document, 'div', { id: panelId, class: 'egd-codex-reminder-panel', role: 'dialog', tabindex: '-1', 'data-focus-key': 'agent-reminder-list', 'aria-label': text.list, 'data-testid': 'chat-agent-reminder-panel' }, [
    make(document, 'p', { class: 'egd-codex-reminder-head', 'aria-hidden': 'true' }, text.list),
    error && make(document, 'p', { class: 'egd-codex-reminder-error', role: 'alert', 'data-testid': 'chat-agent-reminder-error' }, reminderFailure(error, 'cancel').text),
    told && make(document, 'p', { class: 'egd-codex-reminder-error', role: 'alert', 'data-testid': 'chat-agent-reminder-told' }, told),
    rows.length ? make(document, 'ul', { class: 'egd-codex-reminder-rows' }, rows)
      : make(document, 'p', { class: 'egd-codex-reminder-empty', role: 'status', 'data-testid': 'chat-agent-reminder-empty' }, text.empty),
    button(document, text.close, { action: 'close', onpress: () => onClose?.() }),
  ], {
    click: stop, pointerdown: stop, keydown: onKey('Escape', () => onClose?.()),
  });
}
