// View builders for the Agent unified talk stream (flag EGDESK_AGENT_PROJECTS, design 4.1 & 3.3).
// Pure builders only: `el` and `icon` come from the screen, and no browser globals are touched here.
import { AGENT_PROJECT_ROUTE_TEXT as routeText } from './EGDeskAgentProjectRoute.sys.mjs';
import { projectRowNote } from './EGDeskAgentProjectRouteView.sys.mjs';
import { AGENT_TALK_STREAM_TEXT as text } from './EGDeskAgentTalkStream.sys.mjs';

/** Top trigger/sentinel while older rooms of the same Agent have not been loaded yet. */
export function streamOlderTrigger({ el }, { count = 0, loading = false, onLoad }) {
  if (!(count > 0)) return null;
  return el('div', {
    class: 'egd-codex-projects-stream-older',
    data: { testid: 'chat-stream-older', remaining: String(count) },
  },
    el('button', {
      type: 'button',
      class: 'egd-codex-projects-stream-older-btn',
      disabled: loading ? 'true' : null,
      'aria-busy': loading ? 'true' : null,
      data: { testid: 'chat-stream-older-btn', focusKey: 'chat-stream-older' },
      onclick: ev => { ev.stopPropagation(); if (!loading) onLoad?.(); },
    }, loading ? text.loadingOlder : text.loadOlder),
  );
}

/** The way on where a long stream is drawn only in part: what came after stands below it. */
export function streamNewerTrigger({ el }, { count = 0, onLoad }) {
  if (!(count > 0)) return null;
  return el('div', { class: 'egd-codex-projects-stream-newer', data: { testid: 'chat-stream-newer', remaining: String(count) } },
    el('button', {
      type: 'button',
      class: 'egd-codex-projects-stream-older-btn',
      data: { testid: 'chat-stream-newer-btn', focusKey: 'chat-stream-newer' },
      onclick: ev => { ev.stopPropagation(); onLoad?.(); },
    }, text.loadNewer),
  );
}

/** Stands where a room belongs whose words are still being read. */
export function streamComingLine({ el }) {
  return el('div', { class: 'egd-codex-projects-stream-newer', role: 'status', data: { testid: 'chat-stream-loading' } },
    el('span', { class: 'egd-codex-projects-stream-gap-note' }, text.loadingOlder));
}

/** Room-change separator: the day where it changed, and what goes on into the next room (roomBoundaryBetween). */
export function streamRoomBoundary({ el }, { dateLabel = '', text: notice = text.roomBoundary, fromThreadId = '', toThreadId = '' }) {
  const fullLabel = [dateLabel, notice].filter(Boolean).join(' · ');
  return el('div', {
    class: 'egd-codex-projects-stream-gap',
    role: 'separator',
    'aria-label': fullLabel,
    data: { testid: 'chat-stream-room-boundary', fromThreadId: fromThreadId || '', toThreadId: toThreadId || '' },
  },
    dateLabel ? el('span', { class: 'egd-codex-projects-stream-gap-date' }, dateLabel) : null,
    el('span', { class: 'egd-codex-projects-stream-gap-note' }, notice),
  );
}

/**
 * Project name shown above an assistant reply (or waiting approval bubble) when answers of 2+ projects have to be told apart
 * and this reply's project differs from the previous reply. Clicking opens the re-ask project picker.
 */
export function replyProjectHead({ el, icon }, {
  project,
  open = false,
  threadId = '',
  messageId = '',
  interactive = true,
  onPress,
}) {
  if (!project || !project.title) return null;
  if (!interactive) {
    return el('div', { class: 'egd-codex-projects-reply-head', data: { testid: 'chat-reply-project-head' } },
      el('span', {
        class: 'egd-codex-projects-reply-tag egd-codex-projects-reply-tag-static',
        data: { testid: 'chat-reply-project', projectId: project.projectId || '', threadId: threadId || '', messageId: messageId || '' },
      }, el('span', { class: 'egd-codex-projects-reply-tag-name' }, project.title)),
    );
  }
  return el('div', { class: 'egd-codex-projects-reply-head', data: { testid: 'chat-reply-project-head' } },
    el('button', {
      type: 'button',
      class: 'egd-codex-projects-reply-tag',
      'aria-haspopup': 'menu',
      'aria-expanded': String(Boolean(open)),
      'aria-label': text.reaskAction(project.title),
      title: '다른 프로젝트에서 다시 묻기',
      data: {
        testid: 'chat-reply-project',
        projectId: project.projectId || '',
        threadId: threadId || '',
        messageId: messageId || '',
        focusKey: `reply-project-${threadId}-${messageId}`,
      },
      onclick: ev => { ev.stopPropagation(); onPress?.(ev.currentTarget); },
    },
      el('span', { class: 'egd-codex-projects-reply-tag-name' }, project.title),
      icon ? icon('chevron', 'egd-codex-projects-reply-tag-caret') : null,
    ),
  );
}

/**
 * Floating chooser opened by clicking a reply's project name: re-asks the same prompt in another project
 * (or '프로젝트 없이') without deleting the prior answer, and lists any files modified by that prior run.
 */
export function replyProjectReaskMenu({ el, icon }, {
  candidates = [],
  currentProjectId = null,
  allProjects = [],
  changedFiles = [],
  style = {},
  onPick,
  onClose,
}) {
  const list = el('div', { class: 'egd-codex-projects-pick-list' },
    ...(candidates || []).map((row, index) => {
      const note = projectRowNote(row, candidates, allProjects);
      const selected = currentProjectId === row.projectId;
      return el('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': String(selected),
        class: `egd-codex-projects-pick-item${selected ? ' egd-codex-projects-pick-item-active' : ''}`,
        data: { testid: 'chat-reply-project-option', projectId: row.projectId, focusKey: `reply-project-opt-${index}` },
        onclick: ev => {
          ev.stopPropagation();
          if (selected) onClose?.();
          else onPick?.({ kind: 'project', project: row });
        },
      },
        el('span', { class: 'egd-codex-projects-pick-name' }, row.title),
        note ? el('span', { class: 'egd-codex-projects-pick-meta' }, note) : null,
        selected && icon ? icon('check', 'egd-codex-projects-pick-check') : null,
      );
    }),
  );

  const noneBtn = el('button', {
    type: 'button',
    role: 'menuitemradio',
    'aria-checked': 'false',
    class: 'egd-codex-projects-pick-item egd-codex-projects-pick-none',
    data: { testid: 'chat-reply-project-option-none', focusKey: 'reply-project-opt-none' },
    onclick: ev => { ev.stopPropagation(); onPick?.({ kind: 'none', project: null }); },
  },
    el('span', { class: 'egd-codex-projects-pick-name' }, routeText.withoutProject),
    el('span', { class: 'egd-codex-projects-pick-meta' }, routeText.withoutProjectNote),
  );

  return el('div', {
    class: 'egd-codex-thread-menu egd-codex-projects-pick egd-codex-projects-reask',
    role: 'menu',
    tabindex: '-1',
    'aria-label': text.reaskTitle,
    style,
    data: { testid: 'chat-reply-project-menu' },
    onclick: ev => ev.stopPropagation(),
    onpointerdown: ev => ev.stopPropagation(),
    onkeydown: ev => {
      if (ev.isComposing || ev.keyCode === 229) return;
      const items = [...ev.currentTarget.querySelectorAll('button:not([disabled])')];
      const at = items.indexOf(ev.currentTarget.ownerDocument?.activeElement);
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose?.();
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
    el('p', { class: 'egd-codex-projects-pick-head' }, text.reaskTitle),
    el('p', { class: 'egd-codex-projects-reask-note' }, text.reaskHint),
    changedFiles?.length ? el('p', {
      class: 'egd-codex-projects-reask-files',
      role: 'note',
      data: { testid: 'chat-reply-project-changed-files' },
    }, text.changedFilesNote(changedFiles)) : null,
    list,
    el('div', { class: 'egd-codex-projects-pick-foot' }, noneBtn),
  );
}
