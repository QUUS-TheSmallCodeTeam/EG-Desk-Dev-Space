// How the projects entrusted to an Agent are drawn (flag EGDESK_AGENT_PROJECTS, default off): the line under its name, the window that opens from it, and the faces beside
// the name of a Board. What is drawn is worked out in EGDeskAgentProjects.sys.mjs; `el` and `icon` are the screen's own.
import { AGENT_PROJECTS_TEXT as text, namesLine } from './EGDeskAgentProjects.sys.mjs';

/** Under the name in a talk with an Agent: what it was entrusted with, or the way to do it. A press opens the window. Until the list was read once, only its room is kept. */
export function projectsLine({ el, icon }, { view, open = false, onpress }) {
  const names = namesLine(view.entrusted), known = view.status === 'ready' || view.status === 'failed';
  const words = view.status === 'failed' ? text.failed : names || text.entrust;
  return el('div', { class: 'egd-codex-agent-projects', data: { testid: 'chat-agent-projects' } },
    known ? el('button', { type: 'button', class: 'egd-codex-agent-projects-open', 'aria-haspopup': 'dialog', 'aria-expanded': String(open), title: names ? `${text.entrusted}: ${view.entrusted.map(row => row.title).join(', ')}` : null,
      'aria-label': names ? `${text.entrusted}: ${words}` : null, data: { focusKey: 'agent-projects', empty: String(!names) }, onclick: ev => { ev.stopPropagation(); onpress(ev.currentTarget); } },
    icon('folder'), el('span', { class: 'egd-codex-agent-projects-names' }, words), icon('chevron')) : null);
}

const STATE = { 'no-folder': text.noFolder, unknown: text.unknown };

/** The window: what it has, what can be entrusted, and at the foot what is not there yet. `projects`: createAgentProjects. `hold(input)`: a syllable on its way holds the redraw. */
export function projectsWindow({ el, icon }, { projects, view, agentName, style = {}, hold = node => node }) {
  const at = view.form, busy = at?.busy === true;
  const button = (words, key, onclick, more = {}) => el('button', { type: 'button', class: `egd-codex-projects-do${more.class ? ` ${more.class}` : ''}`, title: more.title || null, 'aria-label': more.label || null,
    'aria-expanded': more.expanded || null, 'aria-disabled': busy && !more.always ? 'true' : null, data: { focusKey: `projects-${key}` }, onclick }, words);
  const name = row => [el('span', { class: 'egd-codex-projects-name' }, row.title), row.folder ? el('span', { class: 'egd-codex-projects-folder' }, row.folder) : null];
  // Enter while a syllable is still being made belongs to the syllable.
  const field = (key, value, oninput, onenter, more = {}) => hold(el('input', { type: 'text', class: 'egd-codex-projects-field', maxlength: '120', value, 'aria-label': text.name, placeholder: text.name, autocomplete: 'off', data: { focusKey: `projects-${key}` }, ...more,
    oninput: ev => oninput(ev.currentTarget.value), onkeydown: (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter') { ev.preventDefault(); onenter(); }
      if (ev.key === 'Escape' && more['data-inside']) { ev.preventDefault(); ev.stopPropagation(); projects.naming(); }
    } }));
  const entrusted = (row) => {
    const naming = at?.naming?.projectId === row.projectId ? at.naming : null, asking = at?.asking?.projectId === row.projectId ? at.asking : null;
    const state = row.state === 'reconnect-required' ? row.reason === 'missing' ? text.gone : text.changed : STATE[row.state] || '';
    return el('div', { class: 'egd-codex-projects-row', role: 'group', 'aria-label': row.title, data: { testid: 'chat-agent-project', projectId: row.projectId } },
      naming ? el('div', { class: 'egd-codex-projects-naming' }, field('rename', naming.title, (value) => { naming.title = value; }, () => projects.rename(), { 'data-inside': 'true' }), button(text.save, 'rename-save', () => projects.rename()), button(text.cancel, 'rename-cancel', () => projects.naming()))
        : el('button', { type: 'button', class: 'egd-codex-projects-title', title: [row.path, text.rename].filter(Boolean).join(' · '), 'aria-label': `${row.title} ${text.rename}`, 'aria-disabled': busy ? 'true' : null, data: { focusKey: `projects-name-${row.projectId}` }, onclick: () => projects.naming(row.projectId) }, ...name(row)),
      naming ? null : el('span', { class: 'egd-codex-projects-acts' },
        row.state === 'no-folder' ? button(text.pick, `pick-${row.projectId}`, () => projects.pick(row.projectId), { label: `${row.title} ${text.pick}` }) : null,
        row.leaving ? button(text.keep, `keep-${row.projectId}`, () => projects.keep(row.projectId), { label: `${row.title} ${text.keep}` })
          : button(text.withdraw, `withdraw-${row.projectId}`, () => projects.withdraw(row.projectId), { label: `${row.title} ${text.withdraw}`, expanded: asking ? 'true' : null })),
      state && !naming ? el('span', { class: 'egd-codex-projects-state', data: { state: row.state } }, state) : null,
      row.state === 'reconnect-required' && !naming ? button(text.reconnect, `pick-${row.projectId}`, () => projects.pick(row.projectId), { class: 'egd-codex-projects-reconnect' }) : null,
      row.leaving ? el('span', { class: 'egd-codex-projects-state' }, row.leaving.stopped ? text.stopping : text.leaving) : null,
      asking ? el('div', { class: 'egd-codex-projects-ask', role: 'group', 'aria-label': text.busy },
        el('p', {}, text.busy), ...asking.rooms.map(room => el('p', { class: 'egd-codex-projects-ask-room' }, [room.name, room.word].filter(Boolean).join(' · '))),
        el('div', { class: 'egd-codex-projects-answers' }, button(text.stop, 'ask-stop', () => projects.answer('stop')), button(text.finish, 'ask-finish', () => projects.answer('finish')), button(text.cancel, 'ask-no', () => projects.answer()))) : null);
  };
  const list = el('div', { class: 'egd-codex-projects-list', onscroll: (ev) => { if (at) at.scroll = ev.currentTarget.scrollTop; } },
    view.status === 'failed' ? el('p', { class: 'egd-codex-projects-note' }, text.failed, ' ', button(text.again, 'again', () => projects.read(), { always: true })) : view.status !== 'ready' ? el('p', { class: 'egd-codex-projects-note' }, text.loading) : null,
    view.entrusted.length ? el('h4', {}, text.entrustedTo(agentName)) : null, ...view.entrusted.map(entrusted),
    view.entrustable.length ? el('h4', {}, text.toEntrust(agentName), el('span', {}, text.toEntrustNote)) : null,
    ...view.entrustable.map(row => el('button', { type: 'button', class: 'egd-codex-projects-add', title: row.path || null, 'aria-label': [row.title, row.folder, text.entrust].filter(Boolean).join(' · '), 'aria-disabled': busy ? 'true' : null,
      data: { testid: 'chat-agent-project-add', projectId: row.projectId, focusKey: `projects-add-${row.projectId}` }, onclick: () => projects.entrust(row.projectId) }, el('span', { class: 'egd-codex-projects-plus', 'aria-hidden': 'true' }, '+'), ...name(row))));
  const node = el('div', { class: 'egd-codex-thread-menu egd-codex-projects', role: 'dialog', tabindex: '-1', 'aria-label': (view.away ? text.entrustedTo : text.toEntrust)(agentName), 'aria-busy': busy ? 'true' : null, style, data: { testid: 'chat-agent-projects-window' },
    onfocusin: (ev) => { if (at) at.keys = ev.target.dataset.focusKey || at.keys; }, onfocusout: (ev) => { if (at && ev.relatedTarget && !ev.currentTarget.contains(ev.relatedTarget)) at.keys = ''; },
    // It stands in a row of the list as well: what is pressed or typed here is not for the row.
    onclick: ev => ev.stopPropagation(), onpointerdown: ev => ev.stopPropagation(), onkeydown: (ev) => { if (ev.key !== 'Escape') ev.stopPropagation(); } },
  list.childNodes.length ? list : null,
  view.away ? null : el('div', { class: 'egd-codex-projects-new' },
    el('div', { class: 'egd-codex-projects-new-line' }, field('new', at?.name || '', value => projects.typed(value), () => projects.entrustNew()), button(text.pick, 'pick', () => projects.pick())),
    at?.picked ? el('div', { class: 'egd-codex-projects-picked', title: at.picked.path }, icon('folder'), el('span', {}, at.picked.name), button('×', 'unpick', () => projects.unpick(), { label: `${at.picked.name} 폴더 빼기`, class: 'egd-codex-projects-unpick' }))
      : el('p', { class: 'egd-codex-projects-note' }, text.nameNote),
    button(text.entrust, 'entrust', () => projects.entrustNew(), { class: 'egd-codex-projects-go' })),
  el('p', { class: 'egd-codex-projects-said', role: 'status', data: at?.error ? { error: 'true' } : {} }, at?.error || at?.said || ''));
  // Drawn again, the list stands where it was read. A name to be written anew has the keys at once, and gives them back to the name. Keys that were on something
  // that is gone now (a project just taken back) go on from the window.
  Promise.resolve().then(() => {
    if (!at || !node.isConnected) return;
    if (at.scroll) list.scrollTop = at.scroll;
    const page = node.ownerDocument, on = key => [...node.querySelectorAll('[data-focus-key]')].find(item => item.dataset.focusKey === key);
    if (at.naming && at.named !== at.naming.projectId) { at.named = at.naming.projectId; on('projects-rename').select(); on('projects-rename').focus({ preventScroll: true }); return; }
    const named = at.naming ? '' : at.named;
    if (!at.naming) at.named = '';
    if (at.keys && [null, page.body, page.documentElement].includes(page.activeElement)) (named && on(`projects-name-${named}`) || node).focus({ preventScroll: true });
  });
  return node;
}

/** The faces of the Agents that have the project of a Board, beside its name. A press speaks to that Agent; what it can see of the Board is what it always was. */
export function boardFaces({ el }, { agents, onpress, limit = 4 }) {
  if (!agents.length) return null;
  return el('span', { class: 'egd-board-region-entrusted', role: 'group', 'aria-label': '이 프로젝트를 맡은 Agent', data: { testid: 'board-region-entrusted' } },
    ...agents.slice(0, limit).map(agent => el('button', { type: 'button', class: 'egd-board-region-entrusted-face', title: `${agent.name}에게 말하기`, 'aria-label': `${agent.name}에게 말하기`, data: { profileId: agent.id },
      onclick: (ev) => { ev.stopPropagation(); onpress(agent.id); } }, agent.face())),
    agents.length > limit ? el('span', { class: 'egd-board-region-entrusted-more', title: agents.slice(limit).map(agent => agent.name).join(', ') }, `+${agents.length - limit}`) : null);
}
