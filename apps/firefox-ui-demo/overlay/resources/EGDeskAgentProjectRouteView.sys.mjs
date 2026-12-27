// How the composer project line and chooser are drawn (flag EGDESK_AGENT_PROJECTS, design 3.3).
// Pure view builders only; `el` and `icon` come from the screen, and no browser globals are touched here.
import { folderWords } from './EGDeskAgentProjects.sys.mjs';
import { AGENT_PROJECT_ROUTE_TEXT as text } from './EGDeskAgentProjectRoute.sys.mjs';

// What a finger needs. It stands on the button itself, so that no style sheet has to be there for it.
export const FINGER = Object.freeze({ minWidth: '24px', minHeight: '24px' });

/**
 * One quiet line above the composer ("바다산업 배선 일로 보내요" + "바꾸기") ONLY when text, card, or manual pick sets it.
 * Returns null for continuations, replies, or unresolved states.
 * A message for several projects (status 'multi', flag EGDESK_AGENT_MULTI_SEARCH) names each of them with a button of its own that leaves it out: onExclude(projectId).
 * While some are left out (route.excludedProjects), also when one is left and the line is an ordinary one, a button puts them back: onInclude(projectIds). Without them, or without onInclude, there is no such button.
 */
export function projectRouteBar({ el }, { route, open = false, onChange, onExclude, onInclude }) {
  if (!route || route.showLine !== true || !route.lineText) return null;
  const several = route.status === 'multi' && Array.isArray(route.projects) && route.projects.length > 1;
  const out = onInclude && Array.isArray(route.excludedProjects) ? route.excludedProjects : [];
  return el('div', {
    class: several ? 'egd-codex-projects-send egd-codex-multi-send' : 'egd-codex-projects-send',
    role: 'status',
    data: { testid: 'chat-agent-project-route', source: route.source || '', status: route.status || '' },
  },
    ...(several ? severalTargets({ el }, route.projects, onExclude)
      : [el('span', { class: 'egd-codex-projects-send-text', title: route.blockText || null }, route.lineText)]),
    el('button', {
      type: 'button',
      class: 'egd-codex-projects-send-change',
      'aria-haspopup': 'menu',
      'aria-expanded': String(Boolean(open)),
      data: { testid: 'chat-agent-project-change', focusKey: 'agent-project-change' },
      onclick: ev => { ev.stopPropagation(); onChange(ev.currentTarget); },
    }, text.change),
    out.length ? el('button', {
      type: 'button',
      class: 'egd-codex-projects-send-change egd-codex-multi-include',
      'aria-label': `${text.putBack}: ${out.map(({ title }) => title).join(', ')}`,
      title: `${text.putBack}: ${out.map(({ title }) => title).join(', ')}`,
      data: { testid: 'chat-agent-project-include', focusKey: 'agent-project-include' },
      onclick: ev => { ev.stopPropagation(); onInclude(out.map(({ projectId }) => projectId)); },
    }, text.putBack) : null,
  );
}

// "[바다산업 ×] [구름상사 덕트 ×] 일로 각각 보내요"
const severalTargets = ({ el }, projects, onExclude) => [
  ...projects.map(({ projectId, title }) => el('span', { class: 'egd-codex-multi-target', data: { testid: 'chat-agent-project-target', projectId } },
    el('span', { class: 'egd-codex-multi-target-name' }, title),
    el('button', {
      type: 'button',
      class: 'egd-codex-multi-target-remove',
      style: FINGER,
      'aria-label': text.leaveOut(title),
      title: text.leaveOut(title),
      data: { testid: 'chat-agent-project-exclude', projectId, focusKey: `agent-project-exclude-${projectId}` },
      onclick: ev => { ev.stopPropagation(); onExclude?.(projectId); },
    }, el('span', { 'aria-hidden': 'true' }, '×')))),
  el('span', { class: 'egd-codex-multi-send-text' }, text.eachEnd),
];

/** What stands beside a project in a chooser: its folder where the name alone does not say it, and '폴더 없음' only while another row has one. */
export function projectRowNote(row, rows, allProjects = []) {
  return folderWords(row, allProjects) || (!row.name && rows.some(other => other.name) ? text.noFolder : '');
}

/**
 * Floating project chooser anchored above the composer footer (never pushes the textarea).
 * Always places '프로젝트 없이' at the very bottom.
 */
export function projectRouteChooser({ el, icon }, {
  mode = 'change',
  candidates = [],
  selectedProjectId = undefined,
  allProjects = [],
  onPick,
  onClose,
}) {
  const list = el('div', { class: 'egd-codex-projects-pick-list' },
    ...(candidates || []).map((row, index) => {
      const note = projectRowNote(row, candidates, allProjects);
      const selected = selectedProjectId === row.projectId;
      return el('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': String(selected),
        class: `egd-codex-projects-pick-item${selected ? ' egd-codex-projects-pick-item-active' : ''}`,
        data: { testid: 'chat-agent-project-option', projectId: row.projectId, focusKey: `agent-project-opt-${index}` },
        onclick: ev => { ev.stopPropagation(); onPick({ kind: 'project', projectId: row.projectId }); },
      },
        el('span', { class: 'egd-codex-projects-pick-name' }, row.title),
        note ? el('span', { class: 'egd-codex-projects-pick-meta' }, note) : null,
        selected && icon ? icon('check', 'egd-codex-projects-pick-check') : null,
      );
    }),
  );

  const noneSelected = selectedProjectId === null;
  const noneBtn = el('button', {
    type: 'button',
    role: 'menuitemradio',
    'aria-checked': String(noneSelected),
    class: `egd-codex-projects-pick-item egd-codex-projects-pick-none${noneSelected ? ' egd-codex-projects-pick-item-active' : ''}`,
    data: { testid: 'chat-agent-project-option-none', focusKey: 'agent-project-opt-none' },
    onclick: ev => { ev.stopPropagation(); onPick({ kind: 'none' }); },
  },
    el('span', { class: 'egd-codex-projects-pick-name' }, text.withoutProject),
    el('span', { class: 'egd-codex-projects-pick-meta' }, text.withoutProjectNote),
    noneSelected && icon ? icon('check', 'egd-codex-projects-pick-check') : null,
  );

  return el('div', {
    class: 'egd-codex-projects-pick',
    role: 'menu',
    tabindex: '-1',
    'aria-label': text.askTitle,
    data: { testid: 'chat-agent-project-chooser', mode },
    onclick: ev => ev.stopPropagation(),
    onpointerdown: ev => ev.stopPropagation(),
    onkeydown: ev => {
      if (ev.isComposing || ev.keyCode === 229) return;
      const items = [...ev.currentTarget.querySelectorAll('button:not([disabled])')];
      const at = items.indexOf(ev.currentTarget.ownerDocument?.activeElement);
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      } else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && items.length) {
        ev.preventDefault();
        ev.stopPropagation();
        const step = ev.key === 'ArrowDown' ? 1 : -1;
        items[(at + step + items.length) % items.length].focus({ preventScroll: true });
      } else if ((ev.key === 'Home' || ev.key === 'End') && items.length) {
        ev.preventDefault();
        ev.stopPropagation();
        items[ev.key === 'Home' ? 0 : items.length - 1].focus({ preventScroll: true });
      }
    },
  },
    el('p', { class: 'egd-codex-projects-pick-head' }, text.askTitle),
    list,
    el('div', { class: 'egd-codex-projects-pick-foot' }, noneBtn),
  );
}

/**
 * "어느 일을 멈출까요?": opens when a stop can mean several tasks (detectRunningStopIntent, kind 'choose'), where the project chooser opens. Nothing is stopped before a button is pressed.
 * onStop(threadIds): the tasks picked. onClose(): Esc, or '닫기'; everything goes on.
 */
export function runningStopChooser({ el }, { candidates, onStop, onClose }) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const item = (words, { label = words, note = '', key, more = {}, onpress }) => el('button', {
    type: 'button',
    class: 'egd-codex-projects-pick-item egd-codex-multi-stop-item',
    style: FINGER,
    'aria-label': label,
    data: { focusKey: `agent-stop-${key}`, ...more },
    onclick: ev => { ev.stopPropagation(); onpress(); },
  },
    el('span', { class: 'egd-codex-projects-pick-name' }, words),
    note ? el('span', { class: 'egd-codex-projects-pick-meta' }, note) : null,
  );
  const both = candidates.length === 2;
  return el('div', {
    class: 'egd-codex-projects-pick egd-codex-multi-stop',
    role: 'dialog',
    tabindex: '-1',
    'aria-label': text.stopTitle,
    data: { testid: 'chat-agent-stop-chooser' },
    onclick: ev => ev.stopPropagation(),
    onpointerdown: ev => ev.stopPropagation(),
    onkeydown: ev => {
      if (ev.isComposing || ev.keyCode === 229) return;
      const items = [...ev.currentTarget.querySelectorAll('button:not([disabled])')], last = items.length - 1;
      const at = items.indexOf(ev.currentTarget.ownerDocument?.activeElement);
      let to = null;
      if (ev.key === 'ArrowDown') to = at === last ? 0 : at + 1;
      else if (ev.key === 'ArrowUp') to = at > 0 ? at - 1 : last;
      else if (ev.key === 'Home') to = 0;
      else if (ev.key === 'End') to = last;
      else if (ev.key === 'Tab' && ev.shiftKey && at <= 0) to = last; // the question stands until it is answered or closed: Tab goes round in it
      else if (ev.key === 'Tab' && !ev.shiftKey && at === last) to = 0;
      else if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      if (to === null) onClose(); else items[to].focus({ preventScroll: true });
    },
  },
    el('p', { class: 'egd-codex-projects-pick-head' }, text.stopTitle),
    el('div', { class: 'egd-codex-projects-pick-list' }, ...candidates.map(({ threadId, title, roomTitle }) => {
      const note = candidates.some(other => other.threadId !== threadId && other.title === title) && roomTitle || '';
      return item(title, { label: text.stopOne([title, note].filter(Boolean).join(' ')), note, key: threadId, more: { testid: 'chat-agent-stop-one', threadId }, onpress: () => onStop([threadId]) });
    })),
    el('div', { class: 'egd-codex-projects-pick-foot' },
      candidates.length > 1 ? item(both ? text.stopBoth : text.stopAll, { label: both ? text.stopOne(text.stopBoth) : text.stopAll, key: 'all', more: { testid: 'chat-agent-stop-all' }, onpress: () => onStop(candidates.map(({ threadId }) => threadId)) }) : null,
      item(text.stopNone, { key: 'none', more: { testid: 'chat-agent-stop-none' }, onpress: () => onClose() })),
  );
}
