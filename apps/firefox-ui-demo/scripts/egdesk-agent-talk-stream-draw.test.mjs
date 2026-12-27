// Unified chronological Agent talk stream & reply project tag drawn by the production source in headless Firefox:
// - switch-off parity
// - '지난 대화' separated rooms (forked & stateless) at the very bottom
// - room boundaries (what goes on into the next room, and the day where it changed) & jump-free older room prepend on scroll up
// - concurrent two-room exchanges keeping each late answer directly beneath its asking prompt
// - reply project names (hidden for 0/1 entrusted, shown on change for 2+, never on old/pre-setAt replies)
// - reply project re-ask popover (keyboard Escape, changed-files note, >=24x24px, light/dark, widths 320 & 420)
// - unread, attention visibility, reveal, pin, search, Side Panel tab parity
// - 10 rooms x 100 messages (1,000 messages) scroll smoothness measurement in Gecko
// - pure .sys.mjs no-browser-globals and CSS scope checks
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { headSource, openListPage, pressTalkName, surfaceSource } from './egdesk-agent-chat-list.support.mjs';
import { setUpProjects } from './egdesk-agent-projects.support.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const agent = (id, name, role) => ({ id, name, role, lifecycle: 'active', origin: 'user', activeRevision: 1, headRevision: 1, avatar: null });
const profiles = [agent('p-jian', '지안', '견적·발주'), agent('p-doyun', '도윤', '현장 일정')];
const msg = (id, role, content, createdAt, more = {}) => ({ id, role, content, createdAt, status: 'completed', ...more });
const room = (id, title, agentProfileId = 'p-jian', more = {}) => ({
  id, type: 'dm', title, participants: ['나', 'Codex'], participantRoles: {},
  profileEnabled: Boolean(agentProfileId), agentProfileId,
  createdAt: NOW - 10000, updatedAt: NOW - 1000,
  unreadCount: 0, pinned: false, messages: [], inputSources: [], ...more,
});
const project = (projectId, title, more = {}) => ({
  projectId, title, name: title, displayPath: `/일/${title}`, boardIds: [], roomIds: [],
  agents: [{ agentId: 'p-jian', entrustedAt: 100 }], withdrawn: [], ...more,
});

async function inStreamPage(t, projects, run, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-talk-stream-draw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try {
    return await withHeadlessGecko(async (session) => {
      await openListPage(session, dir, { width: 520, height: 820, ...options });
      await session.call(setUpProjects, projects);
      await session.call((profs) => {
        window.streamScreen = {
          async mount({ threads, activeId, runs = [], on = true, projectsOn = true, width = 420, height = 560, dark = false, initialLoaded = null }) {
            const root = document.documentElement;
            root.classList.toggle('egd-theme-dark', dark);
            root.style.colorScheme = dark ? 'dark' : 'light';
            await window.projectScreen.show({ on, projects: projectsOn, threads, profiles: profs, active: activeId, runs });
            const state = window.inside('state');
            state.codex.agentListUi = on;
            state.codex.agentProjectsUi = projectsOn && on;
            state.codex.threads = threads;
            state.codex.activeThreadId = activeId;
            state.codex.hudView = 'conversation';
            state.codex.agentProjectReask = null;
            if (on && projectsOn) await window.inside('agentProjects')().read();

            window.streamHost?.remove();
            const host = window.streamHost = document.createElement('div');
            host.className = 'egd-canvas-card egd-chat-card egd-codex-chat-shell egd-codex-chat-shell-canvas';
            host.id = 'stream-card-1';
            Object.assign(host.style, {
              position: 'fixed', left: '20px', top: '20px', zIndex: '2147483647',
              width: `${width}px`, height: `${height}px`,
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
              background: 'var(--egd-surface-card, #fff)',
            });
            const pane = document.createElement('div');
            pane.className = 'egd-codex-conversation-pane';
            Object.assign(pane.style, { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '0', position: 'relative' });
            host.append(pane);
            document.body.append(host);

            const el = window.inside('el');
            const deskIcon = window.inside('deskIcon');
            const AgentTalkStream = window.inside('AgentTalkStream');
            const AgentTalkStreamView = window.inside('AgentTalkStreamView');
            const agentHasProjects = window.inside('agentHasProjects');
            const agentStreamActiveFor = window.inside('agentStreamActiveFor');
            const agentStreamRooms = window.inside('agentStreamRooms');
            const activeThread = threads.find(th => th.id === activeId);
            const streamAgentId = agentStreamActiveFor(activeThread);
            const loadedSet = new Set(initialLoaded || [activeId]);
            const reaskPicks = window.streamReaskPicks = [];
            let openReask = null;

            const runsByThreadId = new Map();
            for (const r of runs) {
              const list = runsByThreadId.get(r.localThreadId) || [];
              list.push(r);
              runsByThreadId.set(r.localThreadId, list);
            }

            const renderMessageRow = (sourceThread, message, { replyProject, showProjectTag, isStream }) => {
              const replyHead = isStream && showProjectTag && replyProject
                ? AgentTalkStreamView.replyProjectHead({ el, icon: deskIcon }, {
                  project: replyProject,
                  open: openReask?.threadId === sourceThread.id && openReask?.messageId === message.id,
                  threadId: sourceThread.id,
                  messageId: message.id,
                  interactive: Boolean(AgentTalkStream.questionTextForReply(sourceThread, message)),
                  onPress: (anchor) => {
                    if (openReask && openReask.threadId === sourceThread.id && openReask.messageId === message.id) {
                      openReask = null;
                    } else {
                      const box = anchor.getBoundingClientRect();
                      const hostBox = pane.getBoundingClientRect();
                      openReask = {
                        threadId: sourceThread.id,
                        messageId: message.id,
                        left: Math.max(8, Math.min(box.left - hostBox.left, Math.max(8, hostBox.width - 268))),
                        top: Math.max(8, Math.min(box.bottom - hostBox.top + 6, Math.max(8, hostBox.height - 240))),
                        anchor,
                      };
                    }
                    renderReaskPopover();
                  },
                })
                : null;
              const bubble = el('div', { class: `egd-codex-bubble egd-codex-bubble-${message.role}` },
                el('div', { class: 'egd-codex-message-text' }, message.content || ''));
              const roleLabel = message.role !== 'user' ? el('div', { class: 'egd-codex-message-role' }, '지안') : null;
              const stack = el('div', { class: 'egd-codex-message-stack' }, roleLabel, replyHead, el('div', { class: 'egd-codex-message-line' }, bubble));
              return el('div', {
                class: `egd-codex-message-row egd-codex-message-row-${message.role}`,
                data: {
                  testid: 'chat-message',
                  messageId: message.id,
                  role: message.role,
                  ...(isStream ? { threadId: sourceThread.id } : {}),
                },
              }, stack);
            };

            const renderReaskPopover = () => {
              pane.querySelector('.egd-codex-projects-reask')?.remove();
              for (const b of pane.querySelectorAll('[data-testid="chat-reply-project"]')) {
                b.setAttribute('aria-expanded', String(Boolean(openReask && b.dataset.threadId === openReask.threadId && b.dataset.messageId === openReask.messageId)));
              }
              if (!openReask || !streamAgentId) return;
              const sourceThread = threads.find(th => th.id === openReask.threadId);
              const targetMsg = sourceThread?.messages?.find(m => m.id === openReask.messageId);
              if (!sourceThread || !targetMsg) return;
              const changedFiles = AgentTalkStream.changedFilesForReply(sourceThread, targetMsg, runsByThreadId.get(sourceThread.id) || []);
              const pop = AgentTalkStreamView.replyProjectReaskMenu({ el, icon: deskIcon }, {
                candidates: agentHasProjects(streamAgentId),
                currentProjectId: sourceThread.project?.projectId || null,
                allProjects: window.inside('agentProjects')().projects(),
                changedFiles,
                style: { left: `${openReask.left}px`, top: `${openReask.top}px` },
                onPick: picked => {
                  reaskPicks.push({ sourceThreadId: sourceThread.id, messageId: targetMsg.id, target: picked });
                  openReask = null;
                  renderReaskPopover();
                },
                onClose: () => {
                  const back = openReask?.anchor;
                  openReask = null;
                  renderReaskPopover();
                  back?.focus?.();
                },
              });
              pane.append(pop);
              pop.querySelector('button')?.focus?.();
            };

            const messagesEl = el('div', {
              class: 'egd-codex-messages',
              data: {
                threadId: activeThread.id,
                solePartner: 'true',
                ...(streamAgentId ? { streamAgentId } : {}),
              },
              style: { flex: '1 1 auto', overflowY: 'auto', minHeight: '0' },
            });
            pane.append(messagesEl);

            const t0 = performance.now();
            if (!streamAgentId) {
              for (const m of activeThread.messages || []) {
                messagesEl.append(renderMessageRow(activeThread, m, { isStream: false }));
              }
              window.streamApi = { host, pane, messagesEl, initialMs: performance.now() - t0, loadOlder: async () => false };
              return;
            }

            const plan = AgentTalkStream.composeAgentStream({
              threads,
              agentId: streamAgentId,
              activeThreadId: activeThread.id,
              runsByThreadId,
              entrustedIds: agentHasProjects(streamAgentId).map(project => project.projectId),
              loadedRoomIds: loadedSet,
              now: Date.now(),
            });
            for (const id of plan.loadedRoomIds) loadedSet.add(id);
            messagesEl._egdStreamThreadIds = new Set(plan.loadedRoomIds);

            let earliestTurn = plan.entries.find(e => e.kind === 'turn') || null;

            const loadOlder = () => {
              const all = agentStreamRooms(streamAgentId, activeThread.id);
              const remaining = all.filter(r => !loadedSet.has(r.id));
              if (!remaining.length) return { loaded: false, ms: 0, jump: 0 };
              const [older] = AgentTalkStream.nextOlderRoomBatch(remaining, 1);
              if (!older) return { loaded: false, ms: 0, jump: 0 };
              const beforeH = messagesEl.scrollHeight;
              const beforeTop = messagesEl.scrollTop;
              const start = performance.now();
              loadedSet.add(older.id);
              messagesEl._egdStreamThreadIds.add(older.id);
              const subPlan = AgentTalkStream.composeAgentStream({
                threads: [older],
                agentId: streamAgentId,
                activeThreadId: older.id,
                runsByThreadId: new Map([[older.id, runsByThreadId.get(older.id) || []]]),
                namesProjects: plan.namesProjects,
                loadedRoomIds: new Set([older.id]),
                now: Date.now(),
              });
              const frag = document.createDocumentFragment();
              let lastOlderReplyPid = null;
              let sawOlderAssistant = false;
              for (const entry of subPlan.entries) {
                if (entry.kind !== 'turn') continue;
                for (const item of entry.messages) {
                  if (item.message.role === 'assistant') {
                    sawOlderAssistant = true;
                    lastOlderReplyPid = item.replyProject?.projectId ?? null;
                  }
                  frag.append(renderMessageRow(older, item.message, {
                    replyProject: item.replyProject,
                    showProjectTag: item.showProjectTag,
                    isStream: true,
                  }));
                }
              }
              if (frag.childNodes.length && earliestTurn && older.id !== earliestTurn.threadId) {
                frag.append(AgentTalkStreamView.streamRoomBoundary({ el }, AgentTalkStream.roomBoundaryBetween(subPlan.entries.findLast(e => e.kind === 'turn'), earliestTurn, { rooms: all })));
              }
              if (sawOlderAssistant && lastOlderReplyPid) {
                const firstAst = messagesEl.querySelector('[data-testid="chat-message"][data-role="assistant"]');
                const tag = firstAst?.querySelector?.('[data-testid="chat-reply-project"]');
                if (tag && tag.dataset.projectId === lastOlderReplyPid) tag.closest('.egd-codex-projects-reply-head')?.remove();
              }
              const olderBar = messagesEl.querySelector('.egd-codex-projects-stream-older');
              const stillLeft = remaining.length - 1;
              if (olderBar) {
                if (stillLeft <= 0) {
                  const after = olderBar.nextSibling;
                  olderBar.remove();
                  messagesEl.insertBefore(frag, after);
                } else {
                  olderBar.dataset.remaining = String(stillLeft);
                  messagesEl.insertBefore(frag, olderBar.nextSibling);
                }
              } else {
                messagesEl.insertBefore(frag, messagesEl.firstChild);
              }
              const subFirst = subPlan.entries.find(e => e.kind === 'turn');
              if (subFirst) earliestTurn = subFirst;
              const deltaH = messagesEl.scrollHeight - beforeH;
              if (deltaH > 0) messagesEl.scrollTop = beforeTop + deltaH;
              const afterTop = messagesEl.scrollTop;
              const ms = performance.now() - start;
              return { loaded: true, roomId: older.id, ms, beforeTop, afterTop, deltaH, jump: Math.abs(afterTop - beforeTop - deltaH) };
            };

            const olderBar = AgentTalkStreamView.streamOlderTrigger({ el }, {
              count: plan.unloadedOlderRooms.length,
              onLoad: () => loadOlder(),
            });
            if (olderBar) messagesEl.append(olderBar);
            for (const entry of plan.entries) {
              if (entry.kind === 'room-boundary') {
                messagesEl.append(AgentTalkStreamView.streamRoomBoundary({ el }, entry));
                continue;
              }
              for (const item of entry.messages) {
                messagesEl.append(renderMessageRow(entry.thread, item.message, {
                  replyProject: item.replyProject,
                  showProjectTag: item.showProjectTag,
                  isStream: true,
                }));
              }
            }
            messagesEl.scrollTop = messagesEl.scrollHeight;
            window.streamApi = { host, pane, messagesEl, initialMs: performance.now() - t0, loadOlder };
          },
          snapshot() {
            const log = window.streamApi.messagesEl;
            const rows = [...log.querySelectorAll('[data-testid="chat-message"]')].map(node => ({
              id: node.dataset.messageId,
              threadId: node.dataset.threadId || null,
              role: node.dataset.role,
              text: node.querySelector('.egd-codex-message-text')?.textContent || '',
              tag: node.querySelector('[data-testid="chat-reply-project"]')?.textContent || null,
            }));
            const boundaries = [...log.querySelectorAll('[data-testid="chat-stream-room-boundary"]')].map(node => ({
              date: node.querySelector('.egd-codex-projects-stream-gap-date')?.textContent || '',
              text: node.querySelector('.egd-codex-projects-stream-gap-note')?.textContent || '',
            }));
            const olderBtn = log.querySelector('[data-testid="chat-stream-older-btn"]');
            const reask = window.streamApi.pane.querySelector('[data-testid="chat-reply-project-menu"]');
            return {
              streamAgentId: log.dataset.streamAgentId || null,
              hasOlder: Boolean(olderBtn),
              boundaries,
              rows,
              reask: reask ? {
                title: reask.querySelector('.egd-codex-projects-pick-head')?.textContent || '',
                note: reask.querySelector('[data-testid="chat-reply-project-changed-files"]')?.textContent || null,
                items: [...reask.querySelectorAll('button')].map(b => b.querySelector('.egd-codex-projects-pick-name')?.textContent || b.textContent),
                lastTestId: [...reask.querySelectorAll('button')].at(-1)?.dataset.testid || null,
              } : null,
            };
          },
        };
      }, profiles);
      const page = (code, ...args) => session.call(new Function('...args', `const ss = window.streamScreen; return (async () => (${code}))();`), ...args);
      await run(page, session);
      return true;
    }, { prefix: 'egdesk-talk-stream-draw-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return false; }
    throw error;
  }
}

// Rows whose keyboard ring is cut by a box that hides what goes over its edge: the first and the last row of the list at its ends, and '프로젝트 없이'.
const ringsCut = chooser => `(() => {
  const root = document.querySelector('[data-testid="${chooser}"]'), list = root.querySelector('.egd-codex-projects-pick-list'), rows = [...list.querySelectorAll('button')], cut = [];
  for (const [row, top] of [[rows[0], 0], [rows.at(-1), list.scrollHeight], [[...root.querySelectorAll('button')].at(-1), 0]]) {
    row.focus({ preventScroll: true });
    list.scrollTop = top;
    const name = row.dataset.focusKey, style = getComputedStyle(row), ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset), at = row.getBoundingClientRect();
    if (!row.matches(':focus-visible') || style.outlineStyle === 'none' || !(ring > 0)) { cut.push([name, 'no ring']); continue; }
    for (let box = row.parentElement; box; box = box === root ? null : box.parentElement) {
      if (getComputedStyle(box).overflowY === 'visible') continue;
      const edge = box.getBoundingClientRect(), left = edge.left + box.clientLeft, up = edge.top + box.clientTop;
      for (const [side, over] of [['top', up - (at.top - ring)], ['left', left - (at.left - ring)], ['right', at.right + ring - left - box.clientWidth], ['bottom', at.bottom + ring - up - box.clientHeight]]) if (over > 0.5) cut.push([name, side, Math.round(over)]);
    }
  }
  return cut;
})()`;

test('switch off leaves single-room view and past-talks list untouched', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반');
  const sea = project('p-sea', '바다산업 배선');
  const rOld = room('r-old', '하늘테크 견적', 'p-jian', {
    project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - DAY },
    messages: [msg('u1', 'user', '하늘테크 견적?', NOW - DAY), msg('a1', 'assistant', '1,280만 원입니다.', NOW - DAY + 1000)],
  });
  const rNew = room('r-new', '바다산업 배선', 'p-jian', {
    project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 4000 },
    messages: [msg('u2', 'user', '바다산업 배선은?', NOW - 3000), msg('a2', 'assistant', '1,150만 원입니다.', NOW - 2000)],
  });
  const rFork = room('r-fork', '분기 확인', 'p-jian', {
    forkedFrom: { conversationId: 'conv-1', runId: 'run-1' },
    messages: [msg('uf', 'user', '분기', NOW - 1500)],
  });
  await inStreamPage(t, [sky, sea], async (page) => {
    for (const flags of [{ on: false, projectsOn: false }, { on: true, projectsOn: false }]) {
      await page('ss.mount({ threads: args[0], activeId: "r-new", ...args[1] })', [rOld, rNew, rFork], flags);
      const snap = await page('ss.snapshot()');
      assert.equal(snap.streamAgentId, null);
      assert.equal(snap.hasOlder, false);
      assert.deepEqual(snap.boundaries, []);
      assert.deepEqual(snap.rows.map(r => r.id), ['u2', 'a2']);
      assert.deepEqual(snap.rows.map(r => r.tag), [null, null]);
    }
  });
});

test('past talks menu places forked and stateless rooms at the very bottom behind a separator when switch is on', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반');
  const sea = project('p-sea', '바다산업 배선');
  const rOld = room('r-old', '하늘테크 제어반', 'p-jian', {
    updatedAt: NOW - 8000,
    messages: [msg('u1', 'user', '하늘', NOW - 8000)],
  });
  const rNew = room('r-new', '바다산업 배선', 'p-jian', {
    updatedAt: NOW - 2000,
    messages: [msg('u2', 'user', '바다', NOW - 2000)],
  });
  // Even though forked & stateless rooms are NEWER, they must sit at the bottom of '지난 대화'!
  const rFork = room('r-fork', '분기 검토', 'p-jian', {
    updatedAt: NOW - 500,
    forkedFrom: { conversationId: 'c1', runId: 'run1' },
    messages: [msg('uf', 'user', '분기', NOW - 500)],
  });
  const rStateless = room('r-stateless', '잠깐 확인', 'p-jian', {
    updatedAt: NOW - 200,
    startStateless: true,
    messages: [msg('us', 'user', '일회성', NOW - 200)],
  });
  await inStreamPage(t, [sky, sea], async (page) => {
    await page('window.projectScreen.show({ on: true, projects: true, threads: args[0], profiles: args[1], active: "r-new", menu: { threadId: "r-new", left: 40, top: 60 } })', [rOld, rNew, rFork, rStateless], profiles);
    const pastInfo = await page(`(() => {
      const state = window.inside('state');
      const al = window.inside('mountAgentList')({ body: document.getElementById('body'), codexBridge: state.codexBridge, openRoom: () => {}, redraw: () => {} });
      const node = al.past(state.codex.threads.find(t => t.id === 'r-new'));
      const children = [...node.querySelector('.egd-codex-past-talks').children].map(el => ({
        sep: el.classList.contains('egd-codex-past-sep'),
        title: el.querySelector?.('.egd-codex-past-name')?.textContent || null,
        state: el.querySelector?.('.egd-codex-past-state')?.textContent || null,
      }));
      return children;
    })()`);
    assert.deepEqual(pastInfo, [
      { sep: false, title: '하늘테크 제어반', state: null },
      { sep: true, title: null, state: null },
      { sep: false, title: '잠깐 확인', state: '일회성' },
      { sep: false, title: '분기 검토', state: '분기됨' },
    ]);
  });
});

test('unified stream: progressive jump-free older load, boundary note, concurrent turn pairing, reply project tags & re-ask popover', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반');
  const sea = project('p-sea', '바다산업 배선', { name: 'bada-2026' });
  const dec = project('p-dec', '12월 마감', { name: undefined, displayPath: undefined });

  const rLegacy = room('r-legacy', '옛 견적', 'p-jian', {
    createdAt: NOW - 2 * DAY, updatedAt: NOW - 2 * DAY + 5000,
    messages: [
      msg('u-leg', 'user', '예전 양식 기억해?', NOW - 2 * DAY),
      msg('a-leg', 'assistant', '네, 표 양식으로 정리했습니다.', NOW - 2 * DAY + 3000),
    ],
  });
  const rSky = room('r-sky', '지안 · 하늘테크 제어반', 'p-jian', {
    createdAt: NOW - DAY, updatedAt: NOW - 1500,
    project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - DAY - 1000 },
    messages: [
      msg('u-sky-1', 'user', '하늘테크 설치비 포함이야?', NOW - 5000),
      // Late answer arrives AFTER 바다산업 question at NOW - 4000!
      msg('a-sky-1', 'assistant', '하늘테크 설치비는 120만 원 별도입니다.', NOW - 1500, { runId: 'run-sky-1' }),
    ],
  });
  const rSea = room('r-sea', '지안 · 바다산업 배선', 'p-jian', {
    createdAt: NOW - 4500, updatedAt: NOW - 1000,
    project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 4500 },
    messages: [
      msg('u-sea-1', 'user', '바다산업 배선 납기 알려 줘', NOW - 4000, { runId: 'run-sea-1' }),
      msg('a-sea-1', 'assistant', '바다산업 배선은 2주 납기입니다.', NOW - 2500, { runId: 'run-sea-1' }),
      msg('u-sea-2', 'user', '설치 일정도 알려 줘', NOW - 1200, { runId: 'run-sea-2' }),
      msg('a-sea-2', 'assistant', '1월 7일부터 이틀입니다.', NOW - 1000, { runId: 'run-sea-2' }),
    ],
  });
  const rFork = room('r-fork', '분기 방', 'p-jian', {
    forkedFrom: { conversationId: 'conv-x', runId: 'run-x' },
    messages: [msg('uf', 'user', '분기 질문', NOW - 300), msg('af', 'assistant', '분기 답', NOW - 200)],
  });
  const rStateless = room('r-stateless', '기록 없음', 'p-jian', {
    startStateless: true,
    messages: [msg('us', 'user', '일회성 질문', NOW - 100)],
  });
  const runs = [{
    localThreadId: 'r-sea',
    runId: 'run-sea-1',
    status: 'completed',
    activities: [{ kind: 'fileChange', paths: ['견적_요약.md'], status: 'completed' }],
  }];

  await inStreamPage(t, [sky, sea, dec], async (page) => {
    await page('ss.mount({ threads: args[0], activeId: "r-sea", runs: args[1] })', [rLegacy, rSky, rSea, rFork, rStateless], runs);
    const snap1 = await page('ss.snapshot()');

    // Concurrent rooms rSky & rSea both loaded automatically; rLegacy stays unloaded behind older trigger; forked & stateless excluded!
    assert.equal(snap1.streamAgentId, 'p-jian');
    assert.equal(snap1.hasOlder, true);
    assert.deepEqual(snap1.rows.map(r => r.id), ['u-sky-1', 'a-sky-1', 'u-sea-1', 'a-sea-1', 'u-sea-2', 'a-sea-2'], 'late answer a-sky-1 stays right under u-sky-1; forked/stateless excluded');
    // Reply project tags: 하늘테크 제어반 on a-sky-1, 바다산업 배선 on a-sea-1, NONE on consecutive a-sea-2!
    assert.deepEqual(snap1.rows.map(r => r.tag), [null, '하늘테크 제어반', null, '바다산업 배선', null, null]);
    assert.equal(snap1.boundaries.length, 1);
    assert.equal(snap1.boundaries[0].text, '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다');
    assert.equal(snap1.boundaries[0].date, '', 'the same day with another project: the day is not said again');

    // Load older legacy room -> zero scroll jump, boundary added, legacy answer stays untagged!
    const loaded = await page('window.streamApi.loadOlder()');
    assert.equal(loaded.loaded, true);
    assert.equal(loaded.roomId, 'r-legacy');
    assert.ok(loaded.jump < 2, `scroll jump was ${loaded.jump}px`);
    const snap2 = await page('ss.snapshot()');
    assert.equal(snap2.hasOlder, false);
    assert.deepEqual(snap2.rows.map(r => r.id), ['u-leg', 'a-leg', 'u-sky-1', 'a-sky-1', 'u-sea-1', 'a-sea-1', 'u-sea-2', 'a-sea-2']);
    assert.equal(snap2.rows[1].tag, null, 'old untagged room answer never gets a project tag');
    // From the ordinary room nothing goes over, and the day changed.
    assert.deepEqual(snap2.boundaries.map(b => [b.text, Boolean(b.date)]), [['이전 대화 내용은 자동으로 옮겨지지 않습니다', true], ['파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다', false]]);

    // Click 바다산업 배선 project name above a-sea-1 -> opens re-ask popover with changed files note & '프로젝트 없이' at bottom!
    await page('document.querySelector(\'[data-testid="chat-reply-project"][data-message-id="a-sea-1"]\').click()');
    const snap3 = await page('ss.snapshot()');
    assert.equal(snap3.reask.title, '어느 프로젝트 일로 보낼까요?');
    assert.match(snap3.reask.note, /견적_요약\.md/);
    assert.deepEqual(snap3.reask.items, ['하늘테크 제어반', '바다산업 배선', '12월 마감', '프로젝트 없이']);
    assert.equal(snap3.reask.lastTestId, 'chat-reply-project-option-none');

    assert.deepEqual(await page(ringsCut('chat-reply-project-menu')), [], 'the keyboard ring stands whole');

    // Escape closes popover and returns focus to the reply project button!
    const esc = await page(`(() => {
      const pop = document.querySelector('[data-testid="chat-reply-project-menu"]');
      pop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return [Boolean(document.querySelector('[data-testid="chat-reply-project-menu"]')), document.activeElement?.dataset?.messageId || null];
    })()`);
    assert.deepEqual(esc, [false, 'a-sea-1']);

    // Re-open and pick 하늘테크 제어반 -> fires re-ask callback with target project!
    await page('document.querySelector(\'[data-testid="chat-reply-project"][data-message-id="a-sea-1"]\').click()');
    await page('document.querySelector(\'[data-testid="chat-reply-project-option"][data-project-id="p-sky"]\').click()');
    const picks = await page('window.streamReaskPicks');
    assert.equal(picks.length, 1);
    assert.equal(picks[0].sourceThreadId, 'r-sea');
    assert.equal(picks[0].messageId, 'a-sea-1');
    assert.equal(picks[0].target.kind, 'project');
    assert.equal(picks[0].target.project.projectId, 'p-sky');

    // Single entrusted project -> NO reply project tags drawn!
    await page('window.projectFiles.service.withdrawProject({ agentId: "p-jian", projectId: "p-sea" })');
    await page('window.projectFiles.service.withdrawProject({ agentId: "p-jian", projectId: "p-dec" })');
    await page('ss.mount({ threads: args[0], activeId: "r-sky", initialLoaded: ["r-sky"] })', [rSky]);
    const singleSnap = await page('ss.snapshot()');
    assert.deepEqual(singleSnap.rows.map(r => r.tag), [null, null], 'single entrusted project shows no reply project tag');

    // 바다산업 배선 was taken back, its answers stay: every run of answers still says whose it is, also when the older room comes in above.
    const rSkyOld = { ...rSky, id: 'r-sky-old', createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY + 2000, project: { ...rSky.project, setAt: NOW - 4 * DAY },
      messages: [msg('u-old', 'user', '제어반 견적은?', NOW - 3 * DAY), msg('a-old', 'assistant', '120만 원입니다.', NOW - 3 * DAY + 2000)] };
    await page('ss.mount({ threads: args[0], activeId: "r-sea", initialLoaded: ["r-sea"] })', [rSkyOld, rSea]);
    assert.deepEqual((await page('ss.snapshot()')).rows.map(r => r.tag), [null, '바다산업 배선', null, null]);
    await page('window.streamApi.loadOlder()');
    assert.deepEqual((await page('ss.snapshot()')).rows.map(r => r.tag), [null, '하늘테크 제어반', null, '바다산업 배선', null, null]);
    // The name of the one taken back still opens the same window, with what is left to ask in.
    await page('document.querySelector(\'[data-testid="chat-reply-project"][data-message-id="a-sea-1"]\').click()');
    assert.deepEqual((await page('ss.snapshot()')).reask.items, ['하늘테크 제어반', '프로젝트 없이']);
  });
});

test('the screen composes the stream with the projects the Agent has now, and the part loaded above with what the rest was drawn with', () => {
  const surface = surfaceSource(), from = surface.indexOf('const plan = AgentTalkStream.composeAgentStream({'), at = surface.indexOf('const subPlan = AgentTalkStream.composeAgentStream({');
  assert.ok(from > 0 && at > from);
  assert.match(surface.slice(from, from + 1200), /entrustedIds: agentHasProjects\(streamAgentId\)\.map\(project => project\.projectId\)/);
  assert.match(surface.slice(at, at + 1200), /namesProjects: streamPlan\.namesProjects/);
  assert.match(surface.slice(at, at + 3600), /AgentTalkStream\.roomBoundaryBetween\(subPlan\.entries\.findLast\(entry => entry\.kind === 'turn'\), earliestLoadedTurn, \{ rooms: agentStreamRooms\(streamAgentId, activeThread\.id\), now: Date\.now\(\), formatTime: formatMessageTime \}\)/, 'the line above an older room is the same line, and knows of the rooms further up');
});

test('light & dark themes at widths 320 and 420: nothing clipped and all interactive targets >= 24x24px', async (t) => {
  const longTitle = '하늘테크산업개발 2026년 상반기 제어반 교체 공사와 전기 안전 점검';
  const projects = [
    project('p-long', longTitle, { name: 'haneultech-2026-control-panel' }),
    project('p-dec', '12월 마감', { name: undefined, displayPath: undefined }),
    project('p-sea', '바다산업 배선'),
  ];
  const r1 = room('r1', '지안 · 긴 이름', 'p-jian', {
    project: { projectId: 'p-long', title: longTitle, setAt: NOW - DAY },
    messages: [msg('u1', 'user', '제어반 확인', NOW - DAY + 100), msg('a1', 'assistant', '확인했습니다.', NOW - DAY + 200)],
  });
  const r2 = room('r2', '지안 · 바다산업 배선', 'p-jian', {
    project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 4000 },
    messages: [msg('u2', 'user', '바다산업 배선 일정은?', NOW - 3000), msg('a2', 'assistant', '다음 주 화요일 설치입니다.', NOW - 2000)],
  });
  await inStreamPage(t, projects, async (page) => {
    for (const dark of [false, true]) {
      for (const width of [320, 420]) {
        await page('ss.mount({ threads: args[0], activeId: "r2", width: args[1], dark: args[2], initialLoaded: ["r1", "r2"] })', [r1, r2], width, dark);
        await page('document.querySelector(\'[data-testid="chat-reply-project"][data-message-id="a2"]\').click()');
        const bad = await page(`(() => {
          const out = [];
          const paneBox = window.streamApi.pane.getBoundingClientRect();
          const targets = [
            ...window.streamApi.pane.querySelectorAll('[data-testid="chat-reply-project"]'),
            ...window.streamApi.pane.querySelectorAll('[data-testid="chat-stream-room-boundary"]'),
            ...window.streamApi.pane.querySelectorAll('[data-testid="chat-reply-project-menu"] button'),
          ];
          for (const node of targets) {
            const box = node.getBoundingClientRect();
            if (!box.width) continue;
            if (box.left < paneBox.left - 1 || box.right > paneBox.right + 1) out.push(['overflow-x', node.className, node.textContent]);
            if (node.matches('button') && (box.width < 24 || box.height < 24)) out.push(['small', node.className, node.textContent, box.width, box.height]);
          }
          const pop = window.streamApi.pane.querySelector('[data-testid="chat-reply-project-menu"]');
          if (!pop) out.push(['missing-reask']);
          else {
            const pBox = pop.getBoundingClientRect();
            if (pBox.left < paneBox.left - 1 || pBox.right > paneBox.right + 1) out.push(['popover-overflow-x', pBox.left, pBox.right, paneBox.left, paneBox.right]);
          }
          return out;
        })()`);
        assert.deepEqual(bad, [], `width=${width} dark=${dark}`);
      }
    }
  });
});

test('10 rooms x 100 messages (1,000 messages) scroll smoothness and jump-free progressive loading in Gecko', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반');
  const sea = project('p-sea', '바다산업 배선');
  const rooms = [];
  const baseAt = NOW - 10 * DAY;
  for (let ri = 0; ri < 10; ri += 1) {
    const isSky = ri % 2 === 0;
    const roomStart = baseAt + ri * DAY;
    const msgs = [];
    for (let mi = 0; mi < 50; mi += 1) {
      const tTurn = roomStart + mi * 10000;
      msgs.push(msg(`r${ri}-u${mi}`, 'user', `${isSky ? '하늘테크 제어반' : '바다산업 배선'} 항목 ${ri}-${mi} 확인 부탁해요.`, tTurn));
      msgs.push(msg(`r${ri}-a${mi}`, 'assistant', `${isSky ? '하늘테크 제어반' : '바다산업 배선'} 항목 ${ri}-${mi} 점검을 마쳤습니다. 납기와 금액 변동은 없습니다.`, tTurn + 2000));
    }
    rooms.push(room(`r-${ri}`, isSky ? `하늘테크 ${ri}` : `바다산업 ${ri}`, 'p-jian', {
      createdAt: roomStart,
      updatedAt: roomStart + 50 * 10000,
      project: { projectId: isSky ? 'p-sky' : 'p-sea', title: isSky ? '하늘테크 제어반' : '바다산업 배선', setAt: roomStart - 1000 },
      messages: msgs,
    }));
  }

  await inStreamPage(t, [sky, sea], async (page) => {
    await page('ss.mount({ threads: args[0], activeId: "r-9", width: 420, height: 600 })', rooms);
    const metrics = await page(`(async () => {
      const initialMs = window.streamApi.initialMs;
      const log = window.streamApi.messagesEl;
      const loadTimes = [];
      let maxJump = 0;
      for (let i = 0; i < 9; i += 1) {
        log.scrollTop = 10;
        const r = window.streamApi.loadOlder();
        if (!r.loaded) break;
        loadTimes.push(r.ms);
        if (r.jump > maxJump) maxJump = r.jump;
      }
      const totalRows = log.querySelectorAll('[data-testid="chat-message"]').length;
      const totalBoundaries = log.querySelectorAll('[data-testid="chat-stream-room-boundary"]').length;
      const totalTags = log.querySelectorAll('[data-testid="chat-reply-project"]').length;

      // Measure 40 scroll + layout steps sweeping across the 1,000-message container in Gecko.
      const maxScroll = Math.max(1, log.scrollHeight - log.clientHeight);
      const step = Math.floor(maxScroll / 40);
      log.scrollTop = maxScroll;
      const stepMs = [];
      for (let s = 1; s <= 40; s += 1) {
        const t0 = performance.now();
        log.scrollTop = Math.max(0, maxScroll - s * step);
        // Force Gecko layout & paint rect computation for visible viewport during scroll.
        void log.getBoundingClientRect().height;
        stepMs.push(performance.now() - t0);
      }
      // Also measure 10 rAF ticks with scroll updates.
      const rafMs = [];
      for (let s = 1; s <= 10; s += 1) {
        await new Promise(resolve => requestAnimationFrame(() => {
          const t0 = performance.now();
          log.scrollTop = Math.round((s / 10) * maxScroll);
          void log.getBoundingClientRect().height;
          rafMs.push(performance.now() - t0);
          resolve();
        }));
      }
      stepMs.sort((a, b) => a - b);
      const p50 = stepMs[Math.floor(stepMs.length * 0.5)];
      const p95 = stepMs[Math.floor(stepMs.length * 0.95)];
      const maxStep = stepMs[stepMs.length - 1];
      const maxRafWork = Math.max(...rafMs);
      const maxLoadMs = Math.max(...loadTimes);
      const avgLoadMs = loadTimes.reduce((a, b) => a + b, 0) / loadTimes.length;
      return { initialMs, loadCount: loadTimes.length, avgLoadMs, maxLoadMs, maxJump, totalRows, totalBoundaries, totalTags, p50, p95, maxStep, maxRafWork };
    })()`);

    console.log('[1000-msg-stream-perf]', JSON.stringify({
      initialMs: Number(metrics.initialMs.toFixed(1)),
      avgLoadMs: Number(metrics.avgLoadMs.toFixed(1)),
      maxLoadMs: Number(metrics.maxLoadMs.toFixed(1)),
      maxJumpPx: Number(metrics.maxJump.toFixed(2)),
      totalRows: metrics.totalRows,
      totalBoundaries: metrics.totalBoundaries,
      totalTags: metrics.totalTags,
      scrollStepP50Ms: Number(metrics.p50.toFixed(2)),
      scrollStepP95Ms: Number(metrics.p95.toFixed(2)),
      scrollStepMaxMs: Number(metrics.maxStep.toFixed(2)),
      rafWorkMaxMs: Number(metrics.maxRafWork.toFixed(2)),
    }));

    assert.equal(metrics.loadCount, 9, 'all 9 older rooms loaded progressively');
    assert.equal(metrics.totalRows, 1000, 'all 1,000 messages rendered');
    assert.equal(metrics.totalBoundaries, 9, '9 room boundaries drawn');
    assert.equal(metrics.totalTags, 10, 'only 10 project tags drawn (once per room switch, not 500!)');
    assert.ok(metrics.maxJump < 2, `zero scroll jump expected, got ${metrics.maxJump}px`);
    assert.ok(metrics.maxLoadMs < 400, `room prepend too slow: ${metrics.maxLoadMs}ms`);
    assert.ok(metrics.p95 < 16, `1,000-message scroll layout p95 exceeded 16ms frame budget: ${metrics.p95}ms`);
    assert.ok(metrics.maxRafWork < 16, `1,000-message rAF scroll work exceeded 16ms: ${metrics.maxRafWork}ms`);
  });
});

test('unread, attention visibility, reveal, search find, and stream helper parity work across sibling project rooms', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반');
  const sea = project('p-sea', '바다산업 배선');
  const rSky = room('r-sky', '하늘테크 제어반', 'p-jian', {
    unreadCount: 2,
    pinned: true,
    project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 5000 },
    messages: [msg('u-s', 'user', '특수 부품 단가 확인해 줘', NOW - 5000), msg('a-s', 'assistant', '단가는 45만 원입니다.', NOW - 4000)],
  });
  const rSea = room('r-sea', '바다산업 배선', 'p-jian', {
    unreadCount: 1,
    pinned: false,
    project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 2000 },
    messages: [msg('u-b', 'user', '배선 일정', NOW - 2000), msg('a-b', 'assistant', '다음 주입니다.', NOW - 1000)],
  });
  const rFork = room('r-fork', '분기 방', 'p-jian', {
    unreadCount: 3,
    forkedFrom: { conversationId: 'c1', runId: 'r1' },
    messages: [msg('u-f', 'user', '분기 확인', NOW - 500)],
  });
  const rDoyun = room('r-doyun', '도윤 방', 'p-doyun', {
    unreadCount: 1,
    messages: [msg('u-d', 'user', '현장 방문', NOW - 300)],
  });

  await inStreamPage(t, [sky, sea], async (page) => {
    await page('ss.mount({ threads: args[0], activeId: "r-sea", initialLoaded: ["r-sky", "r-sea"] })', [rSky, rSea, rFork, rDoyun]);
    const check = await page(`(() => {
      const state = window.inside('state');
      const sameStream = window.inside('sameAgentStreamThreadIds');
      const findMsgId = window.inside('agentListFindMessageId');
      const reveal = window.inside('revealRequestedMessage');
      const visibleForAttention = window.inside('chatVisibleForAttention');
      const log = window.streamApi.messagesEl;
      // Same stream checks: r-sky <-> r-sea true; separated fork false; different Agent doyun false.
      const streamChecks = [
        sameStream('r-sky', 'r-sea'),
        sameStream('r-sea', 'r-fork'),
        sameStream('r-sea', 'r-doyun'),
      ];
      // Search helper finds the matched message inside older project room r-sky.
      const foundId = findMsgId(state.codex.threads.find(t => t.id === 'r-sky'), '특수 부품');
      // revealRequestedMessage scrolls & marks message from sibling room r-sky inside r-sea's stream log!
      state.codex.revealMessage = { threadId: 'r-sky', messageId: 'a-s' };
      const revealed = reveal(log);
      const revealedMarked = Boolean(log.querySelector('[data-message-id="a-s"]')?.classList?.contains('egd-codex-message-row-revealed'));
      // chatVisibleForAttention sees sibling room r-sky in log._egdStreamThreadIds, rejects r-doyun!
      const attSky = visibleForAttention({ localThreadId: 'r-sky' });
      const attDoyun = visibleForAttention({ localThreadId: 'r-doyun' });
      return { streamChecks, foundId, revealed, revealedMarked, attSky, attDoyun };
    })()`);
    assert.deepEqual(check.streamChecks, [true, false, false]);
    assert.equal(check.foundId, 'u-s');
    assert.equal(check.revealed, true);
    assert.equal(check.revealedMarked, true);
    assert.equal(check.attSky, true);
    assert.equal(check.attDoyun, false);
  });
});

// The part of the screen's source that composes the stream and draws it, run in the page. Stood in for: how one message looks, and the draw of the whole Chat.
function streamDrawSource() {
  const surface = surfaceSource(), cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
  return { plan: cut('      const streamAgentId = isHudConversationView && ', '      const hasConversation = Boolean(activeThread && ('),
    draw: cut('            const roomCtxMap = new Map();', '          }\n        }\n        // Before the first message to Antigravity') };
}
const ids = rooms => rooms.map(item => item.id);
const direct = (id, at, more = {}) => room(id, id, null, {
  createdAt: at, updatedAt: at + 1000, engineId: 'codex', messages: [msg(`${id}-u`, 'user', `${id} 질문`, at), msg(`${id}-a`, 'assistant', `${id} 답`, at + 1000, { authorName: more.engineId === 'claude' ? 'Claude' : 'Codex' })], ...more,
});

async function inDrawnStream(t, run) {
  await inStreamPage(t, [], async (page, session) => {
    await page('window.projectScreen.show({ on: true, projects: true, threads: [], profiles: args[0], active: null })', profiles);
    await session.call(({ plan, draw }) => {
      const state = window.inside('state');
      window.stream = {
        open({ threads, activeId, recipient = 'Codex', projects = true, list = true, bridge = {} }) {
          Object.assign(state.codex, { threads, activeThreadId: activeId, hudView: 'conversation', connected: true, localHistoryStatus: 'ready', agentListUi: list, agentProjectsUi: projects && list, revealMessage: null });
          this.body?.remove();
          this.body = document.createElement('div');
          document.body.append(this.body);
          this.asked = [];
          this.recipient = recipient;
          this.came = null;
          this.fails = [...(bridge.fails || [])];
          this.missed = [];
          state.codexBridge = { missedRoomHistory: () => this.missed, redrawForRunProjectTalk: () => {}, olderRoomHistoryDue: id => !!bridge.due?.includes(id) && !threads.find(item => item.id === id).messages.length,
            loadDueRoomHistory: async (id) => { this.asked.push(['behind', id]); return new Promise(() => {}); },
            loadOlderRoomHistory: async (id) => {
              this.asked.push(['press', id]);
              this.missed = this.missed.filter(item => item !== id);
              if (this.fails.includes(id)) { this.missed.push(id); return false; }
              threads.find(item => item.id === id).messages = [{ id: `${id}-u`, role: 'user', content: '읽어 온 말', createdAt: threads.find(item => item.id === id).createdAt }];
              return true;
            } };
          this.draws = 0;
          this.draw();
        },
        draw() {
          this.draws += 1;
          const old = this.log, activeThread = state.codex.threads.find(item => item.id === state.codex.activeThreadId);
          const messageState = this.came || (old?.isConnected ? { threadId: old.dataset.threadId, lastAnswerId: old.dataset.lastAnswerId, lastUserMessageId: old.dataset.lastUserMessageId } : null);
          this.body.textContent = '';
          const log = this.log = document.createElement('div');
          log.className = 'egd-codex-messages';
          Object.assign(log.dataset, { threadId: activeThread.id, lastAnswerId: '', lastUserMessageId: '' });
          Object.assign(log.style, { width: '360px', height: '300px', overflow: 'auto' });
          this.body.append(log);
          const el = window.inside('el'), nameOf = window.inside('roomEngineName'), sole = window.inside('codexSolePartner');
          const look = (thread, { streamSolePartner = true } = {}) => {
            const partner = nameOf(thread), solePartner = streamSolePartner && sole(thread, partner);
            return { thread, partner, solePartner, speaks: thread.messages.some(item => item.role === 'assistant'), appendTurnWorkingRuns() {}, flushTrailing() {},
              appendMessage(target, message) { target.append(el('div', { data: { testid: 'chat-message', messageId: message.id, threadId: thread.id, role: message.role } }, message.role === 'assistant' && !solePartner ? el('b', {}, partner) : null, message.content)); } };
          };
          const made = window.inside(`(function ({ activeThread, activeIdentity, body, messages, createRoomStreamRenderer, codexBridge, redraw, messageState }) {
            const codex = state.codex, isHudConversationView = true, isHudListView = false, membrainLastCodex = codex, render = () => redraw(pendingMessageScroll);
            let pendingMessageScroll = null;
            ${plan}
            if (!streamPlan) return { streamPlan: null };
            messages._egdStreamThreadIds = new Set(streamPlan.loadedRoomIds);
            const lastOf = role => streamPlan.entries.filter(entry => entry.kind === 'turn').flatMap(entry => entry.messages).findLast(item => item.message.role === role)?.message.id || '';
            Object.assign(messages.dataset, { lastUserMessageId: lastOf('user'), lastAnswerId: lastOf('assistant') });
            ${draw}
            return { streamPlan, loaded: [...streamLoadedSet] };
          })`)({ activeThread, activeIdentity: { recipient: this.recipient }, body: this.body, messages: log, createRoomStreamRenderer: look, codexBridge: state.codexBridge, messageState,
            redraw: (pending) => { this.came = pending?.state || null; this.pending = pending?.state || null; this.draw(); this.came = null; } });
          this.plan = made.streamPlan;
          this.state = messageState;
        },
        now() {
          const log = this.log, words = node => (node.dataset.testid === 'chat-message' ? `${node.querySelector('b')?.textContent || ''}:${node.dataset.messageId}`
            : ({ 'chat-stream-older': '[지난]', 'chat-stream-newer': '[이후]', 'chat-stream-room-boundary': '---', 'chat-stream-loading': '…' })[node.dataset.testid] || node.className);
          return { log: [...log.children].map(words), sole: log.dataset.solePartner || null, opened: log._egdOpenedAt || null, draws: this.draws, asked: this.asked };
        },
      };
    }, streamDrawSource());
    await run(page);
  });
}

test('answers of a talk without an Agent carry no name while one engine speaks in it, and every answer carries one where two do', async (t) => {
  const old = direct('r1', NOW - 3 * DAY), claude = direct('r2', NOW - 2 * DAY, { engineId: 'claude' }), last = direct('r3', NOW - DAY);
  const blank = { ...direct('r4', NOW - 1000), messages: [] };
  await inDrawnStream(t, async (page) => {
    const press = '(async () => { await window.stream.log._egdLoadOlderStream({ again: true }); return window.stream.now(); })()';
    await page('window.stream.open({ threads: args[0], activeId: "r3" })', [old, last]);
    assert.deepEqual(await page('window.stream.now()'), { log: ['[지난]', ':r3-u', ':r3-a'], sole: 'true', opened: null, draws: 1, asked: [] });
    let now = await page(press);
    assert.deepEqual([now.log, now.sole, now.draws], [[':r1-u', ':r1-a', '---', ':r3-u', ':r3-a'], 'true', 1], 'the same engine: put above without a new draw');

    await page('window.stream.open({ threads: args[0], activeId: "r3" })', [claude, last]);
    now = await page(press);
    assert.deepEqual([now.log, now.sole, now.draws], [['Claude:r2-u', 'Claude:r2-a', '---', ':r3-u', 'Codex:r3-a'].map(word => word.replace(/^Claude:r2-u$/, ':r2-u')), null, 2], 'another engine comes above: all is drawn again with names');

    // A new sheet under an old Codex talk, its engine changed to Claude before the first word: the head says Claude, the answers above are Codex's.
    await page('window.stream.open({ threads: args[0], activeId: "r4", recipient: "Codex" })', [last, blank]);
    now = await page(press);
    assert.deepEqual([now.sole, now.log], ['true', [':r3-u', ':r3-a', '---']], 'the line says where the new one begins');
    await page('window.stream.open({ threads: args[0], activeId: "r4", recipient: "Claude" })', [last, { ...blank, engineId: 'claude' }]);
    now = await page(press);
    assert.deepEqual([now.sole, now.log.find(word => word.endsWith('r3-a'))], [null, 'Codex:r3-a']);
  });
});

test('a room left by its Agent keeps its project to itself, and the names of who answered in it', async (t) => {
  const left = direct('r1', NOW - 2 * DAY, { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 3 * DAY } });
  left.messages[1].authorName = '지안';
  await inDrawnStream(t, async (page) => {
    await page('window.stream.open({ threads: args[0], activeId: "r2" })', [left, direct('r2', NOW - DAY, { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 3 * DAY } })]);
    await page('window.stream.log._egdLoadOlderStream({ again: true })');
    const tags = await page('window.stream.plan.entries.filter(entry => entry.kind === "turn").flatMap(entry => entry.messages).filter(item => item.showProjectTag || item.replyProject).length');
    assert.equal(tags, 0);
    assert.equal((await page('window.stream.now()')).sole, null, 'an answer of 지안 stands among those of Codex');
  });
});

test('an old talk of a long stream is drawn with what came next; the way on stands below and keeps the reading place', async (t) => {
  const threads = Array.from({ length: 30 }, (_, i) => direct(`r${i}`, NOW - (30 - i) * DAY));
  await inDrawnStream(t, async (page) => {
    await page('window.stream.open({ threads: args[0], activeId: "r3" })', threads);
    let now = await page('window.stream.now()');
    assert.equal(now.log[0], '[지난]');
    assert.equal(now.log.at(-1), '[이후]');
    assert.equal(now.log.filter(word => /^:r\d+-u$/.test(word)).length, 10);
    assert.deepEqual(now.opened, { id: 'r3-a', threadId: 'r3', end: true }, 'the talk that was opened is shown, not the end of the tenth one after it');
    const button = await page('(({ textContent, tagName }, box) => ({ textContent, tagName, wide: box.width >= 24, tall: box.height >= 24 }))(window.stream.log.querySelector("[data-testid=chat-stream-newer-btn]"), window.stream.log.querySelector("[data-testid=chat-stream-newer-btn]").getBoundingClientRect())');
    assert.deepEqual(button, { textContent: '이후 대화 더 보기', tagName: 'BUTTON', wide: true, tall: true });

    await page('(() => { window.stream.log.scrollTop = 40; window.stream.log.querySelector("[data-testid=chat-stream-newer-btn]").click(); })()');
    now = await page('window.stream.now()');
    assert.equal(now.log.filter(word => /^:r\d+-u$/.test(word)).length, 15);
    assert.equal(now.opened, null, 'nothing was opened: it does not go back there');
    const kept = await page('({ ...window.stream.pending, last: [window.stream.state.lastUserMessageId, window.stream.state.lastAnswerId] })');
    assert.deepEqual([kept.atBottom, kept.top, kept.threadId, kept.last], [false, 40, 'r3', ['r17-u', 'r17-a']], 'what was said long ago is no new answer, and nothing the person sent now');

    // The newest talk of the same stream: its own words, nothing missing below.
    await page('window.stream.open({ threads: args[0], activeId: "r29" })', threads);
    now = await page('window.stream.now()');
    assert.deepEqual([now.log, now.opened], [['[지난]', ':r29-u', ':r29-a'], null]);
  });
});

test('a room in the middle that is not read yet says so in its place, and one that could not be read stays asked for', async (t) => {
  const threads = [direct('r1', NOW - 4 * DAY), direct('r2', NOW - 3 * DAY, { messages: [], localConversationId: 'l2' }), direct('r3', NOW - 2 * DAY), direct('r4', NOW - DAY)];
  await inDrawnStream(t, async (page) => {
    await page('window.stream.open({ threads: args[0], activeId: "r1", bridge: { due: ["r2"] } })', threads);
    let now = await page('window.stream.now()');
    assert.deepEqual(now.log, [':r1-u', ':r1-a', '…', '---', ':r3-u', ':r3-a', '---', ':r4-u', ':r4-a']);
    assert.deepEqual(now.asked, [['behind', 'r2']]);

    // The last talk of all is read in after the others: its last words neither pull the log down nor are told as new.
    await page('window.stream.open({ threads: args[0], activeId: "r1", bridge: { due: ["r4"] } })', threads.map(thread => (thread.id === 'r4' ? { ...thread, messages: [], localConversationId: 'l4' } : thread)));
    await page('(() => { window.inside("state.codex").threads.find(thread => thread.id === "r4").messages = args[0]; window.stream.draw(); })()', threads[3].messages);
    assert.deepEqual(await page('({ user: window.stream.state.lastUserMessageId, answer: window.stream.state.lastAnswerId, last: window.stream.now().log.at(-1) })'), { user: 'r4-u', answer: 'r4-a', last: ':r4-a' });

    await page('window.stream.open({ threads: args[0], activeId: "r3", bridge: { fails: ["r2"] } })', [direct('r0', NOW - 5 * DAY), ...threads]);
    await page('window.stream.log._egdLoadOlderStream({ again: true })');
    now = await page('window.stream.now()');
    assert.deepEqual([now.log[0], now.asked], ['[지난]', [['press', 'r2']]]);
    const button = await page('(({ disabled, textContent }) => ({ disabled, textContent }))(window.stream.log.querySelector("[data-testid=chat-stream-older-btn]"))');
    assert.deepEqual(button, { disabled: false, textContent: '지난 대화 더 보기' });
    await page('window.stream.log._egdLoadOlderStream()');
    assert.equal((await page('window.stream.now()')).asked.length, 1, 'scrolling alone does not ask the store again and again');
    await page('window.stream.log._egdLoadOlderStream({ again: true })');
    now = await page('window.stream.now()');
    assert.ok(now.log.includes(':r1-u'), 'the talk before it can still be reached');
    await page('window.stream.log._egdLoadOlderStream()');
    now = await page('window.stream.now()');
    assert.ok(now.log.includes(':r0-u'), 'and from there scrolling goes on as before');

    // Nothing else is left: the one that could not be read is still to be had, and stands where it belongs when it comes.
    assert.deepEqual(now.log, ['[지난]', ':r0-u', ':r0-a', '---', ':r1-u', ':r1-a', '---', ':r3-u', ':r3-a', '---', ':r4-u', ':r4-a']);
    await page('window.stream.log._egdLoadOlderStream()');
    assert.equal((await page('window.stream.now()')).asked.length, 1, 'not by scrolling');
    await page('window.stream.log._egdLoadOlderStream({ again: true })');
    now = await page('window.stream.now()');
    assert.deepEqual([now.log[0], now.asked.length], ['[지난]', 2], 'it failed once more');
    await page('(() => { window.stream.fails = []; return window.stream.log._egdLoadOlderStream({ again: true }); })()');
    now = await page('window.stream.now()');
    assert.deepEqual(now.log, [':r0-u', ':r0-a', '---', ':r1-u', ':r1-a', '---', ':r2-u', '---', ':r3-u', ':r3-a', '---', ':r4-u', ':r4-a']);
  });
});

test('from an old talk straight to a newer one of the same stream: what was opened around the old one does not come back', async (t) => {
  const threads = Array.from({ length: 30 }, (_, i) => direct(`r${i}`, NOW - (30 - i) * DAY));
  const talks = log => [...new Set(log.map(word => word.match(/^:(r\d+)-/)?.[1]).filter(Boolean))];
  await inDrawnStream(t, async (page) => {
    await page('window.stream.open({ threads: args[0], activeId: "r5" })', threads);
    assert.deepEqual(talks((await page('window.stream.now()')).log), ids(threads.slice(5, 15)));
    for (let draw = 0; draw < 3; draw += 1) {
      await page('(() => { window.inside("state.codex").activeThreadId = "r25"; window.stream.draw(); })()');
      const { log } = await page('window.stream.now()');
      assert.deepEqual([talks(log), log.includes('[이후]')], [ids(threads.slice(25)), false]);
    }
    await page('window.stream.log._egdLoadOlderStream({ again: true })');
    await page('window.stream.draw()');
    assert.deepEqual(talks((await page('window.stream.now()')).log), ids(threads.slice(24)), 'what is opened up around this one stays');
  });
});

test('a new answer far below an old talk that is opened is drawn there, though the whole stream counts as read then', async (t) => {
  const threads = Array.from({ length: 30 }, (_, i) => direct(`r${i}`, NOW - (30 - i) * DAY));
  await inDrawnStream(t, async (page) => {
    await page('window.inside("noteAgentStreamNews")("r2", ["r25"])');
    await page('window.stream.open({ threads: args[0], activeId: "r2" })', threads);
    for (let draw = 0; draw < 2; draw += 1) {
      const { log } = await page('window.stream.now()');
      assert.deepEqual(log.filter(word => /-u$|이후/.test(word)), [...ids(threads.slice(2, 11)).map(id => `:${id}-u`), '[이후]', ':r25-u'], 'ten in all, that one among them');
      await page('window.stream.draw()');
    }
    // Another card shows its list meanwhile: here it stays. This card goes to its list and back: the talk stands with its own part of the stream.
    const talks = async () => (await page('window.stream.now()')).log.filter(word => /-u$|이후/.test(word));
    await page('(() => { window.inside("forgetAgentStreamRooms")(document.createElement("div")); window.stream.draw(); })()');
    assert.equal((await talks()).at(-1), ':r25-u');
    await page('(() => { window.inside("forgetAgentStreamRooms")(window.stream.body); window.stream.draw(); })()');
    assert.deepEqual(await talks(), [...ids(threads.slice(2, 12)).map(id => `:${id}-u`), '[이후]']);
  });
});

test('the account settings are one press away, and only once, whatever went wrong with the engine', async (t) => {
  const surface = surfaceSource(), from = surface.indexOf('      const troubleText = '), trouble = surface.slice(from, surface.indexOf('      const allowComposer =', from));
  assert.ok(from > 0 && trouble.length < 3000);
  await inDrawnStream(t, async (page) => {
    const both = given => page(`((row, trouble, given) => {
      const conversation = document.createElement('div');
      window.inside('(function ({ codex, codexBridge, spawnSettingsCard, conversation, streamPlan, hasConversation, activeThread, authCard, bindingHeld, runError, activeEngine, bridgeNotice, roomError, engineError }) { let streamAuthShowsAccount = false; ' + row + trouble + ' if (engineTrouble) conversation.append(engineTrouble); })')({
        codex: { connected: true, authStatus: { isLoggedIn: true } }, codexBridge: {}, spawnSettingsCard() {}, conversation, streamPlan: {}, hasConversation: true, activeThread: { id: 'r1', type: 'dm' }, authCard: null, bindingHeld: false, runError: null,
        activeEngine: { engineId: 'codex', ready: true, reason: null }, bridgeNotice: { state: 'online' }, roomError: null, engineError: null, ...given });
      return [...conversation.children].map(line => [line.dataset.testid, !!line.querySelector('span').textContent, ...[...line.querySelectorAll('button')].map(button => button.textContent)]);
    })(...args)`, engineRowSource(), trouble, given);
    const off = { engineId: 'codex', ready: false, reason: 'Codex 연결을 확인해 주세요', down: { text: 'Codex 연결을 확인해 주세요' } };
    assert.deepEqual(await both({ activeEngine: off, engineError: 'spawn codex ENOENT' }), [['chat-stream-auth-action', true, '계정 설정'], ['chat-engine-trouble', true]], 'both say what is wrong, one has the button');
    assert.deepEqual(await both({ engineError: 'spawn codex ENOENT' }), [['chat-engine-trouble', true, '계정 설정']]);
    assert.deepEqual(await both({ activeEngine: off, engineError: 'spawn codex ENOENT', streamPlan: null }), [['chat-engine-trouble', true, '계정 설정']], 'no stream (switch off): as before');
    // A failed answer has a sign-in button of its own for Codex only.
    for (const engineId of ['claude', 'antigravity']) {
      assert.deepEqual(await both({ activeEngine: { engineId, ready: false, reason: '로그인이 필요합니다' }, runError: { action: 'login' } }), [['chat-stream-auth-action', true, '계정 설정']], engineId);
    }
    assert.deepEqual(await both({ activeEngine: { engineId: 'codex', ready: false, reason: 'x' }, runError: { action: 'login' } }), []);
  });
});

// The lines of the source that say over the composer what keeps the engine from answering.
function engineRowSource() {
  const surface = surfaceSource(), from = surface.indexOf("        // A new talk under older ones has no empty sheet to say this on:"), to = surface.indexOf("        if (pending?.status === 'unconfirmed') conversation.appendChild(", from);
  assert.ok(from > 0 && to > from);
  return surface.slice(from, to);
}

test('a talk of the stream whose engine cannot answer yet says so over the composer, with the way there; while that is under way it is quiet', async (t) => {
  await inDrawnStream(t, async (page) => {
    const row = (given = {}) => page(`((code, given) => {
      const pressed = [], conversation = document.createElement('div'), noted = name => (...args) => pressed.push([name, ...args]);
      const all = { streamPlan: {}, hasConversation: true, activeThread: { id: 'r1', type: 'dm' }, authCard: null, bindingHeld: false, runError: null, connected: true, loggedIn: false, activeEngine: { engineId: 'codex', ready: false, reason: 'Codex 연결 후 전송할 수 있습니다' }, ...given };
      const codex = { connected: all.connected, authStatus: { isLoggedIn: all.loggedIn } };
      window.inside('(function ({ codex, codexBridge, spawnSettingsCard, conversation, streamPlan, hasConversation, activeThread, authCard, bindingHeld, runError, activeEngine }) {' + code + '})')({ ...all, codex, conversation,
        codexBridge: { startLogin: noted('login'), refreshAuthStatus: noted('refresh') }, spawnSettingsCard: noted('settings') });
      const found = conversation.querySelector('[data-testid="chat-stream-auth-action"]');
      if (!found) return conversation.childNodes.length ? 'something else' : null;
      const buttons = [...found.querySelectorAll('button')];
      buttons.forEach(button => button.click());
      return { role: found.getAttribute('role'), words: found.querySelector('span').textContent, buttons: buttons.map(button => button.textContent), pressed };
    })(...args)`, engineRowSource(), given);
    assert.deepEqual(await row(), { role: 'status', words: '로그인 후 대화를 시작하세요', buttons: ['로그인', '상태 새로고침'], pressed: [['login'], ['refresh']] });
    const settings = words => ({ role: 'status', words, buttons: ['계정 설정'], pressed: [['settings', { tab: 'account' }]] });
    assert.deepEqual(await row({ activeEngine: { engineId: 'claude', ready: false, reason: 'Claude 로그인이 필요합니다' } }), settings('Claude 로그인이 필요합니다'));
    assert.deepEqual(await row({ activeEngine: { engineId: 'antigravity', ready: false, reason: 'Antigravity 연결을 확인해 주세요' } }), settings('Antigravity 연결을 확인해 주세요'));
    assert.deepEqual(await row({ activeEngine: { engineId: 'codex', ready: false, reason: 'Codex 설치 필요', down: { text: 'Codex 설치 필요' } } }), settings('Codex 설치 필요'));
    assert.deepEqual(await row({ loggedIn: true }), settings('Codex 연결 후 전송할 수 있습니다'), 'another Codex account is the one that is signed out');
    for (const [why, given] of Object.entries({ 'the engine answers': { activeEngine: { engineId: 'codex', ready: true, reason: null } }, 'signing in is under way': { authCard: {} }, 'no stream (switch off)': { streamPlan: null },
      'an empty sheet says it itself': { hasConversation: false }, 'the bridge is away': { connected: false }, 'the binding is held': { bindingHeld: true }, 'the failed answer has the button': { runError: { action: 'login' } }, 'a room of several': { activeThread: { id: 'g', type: 'group' } } })) assert.equal(await row(given), null, why);
  });
});

test('back in the list the rooms opened up are let go, except where the reader was in the middle of them', async (t) => {
  await inDrawnStream(t, async (page) => {
    const left = await page(`(() => {
      const body = { _egdAgentStreamLoaded: new Map([['direct:', new Set(['r1', 'r2'])], ['p-jian', new Set(['r8', 'r9'])]]), _egdThreadScrollMemory: new Map([['r2', { atBottom: true }], ['r9', { atBottom: false }]]) };
      window.inside('forgetAgentStreamRooms')(body);
      window.inside('forgetAgentStreamRooms')({});
      return [...body._egdAgentStreamLoaded.keys()];
    })()`);
    assert.deepEqual(left, ['p-jian']);
  });
  const surface = surfaceSource();
  assert.match(surface, /if \(isHudListView && typeof forgetAgentStreamRooms === 'function'\) forgetAgentStreamRooms\(body\);/);
  assert.match(surface, /createRoomStreamRenderer = \(thread, \{ streamSolePartner = true \} = \{\}\) => \{/);
  assert.match(surface, /const solePartner = streamSolePartner && !otherWorkingRows\.length && codexSolePartner\(thread, roomProfile\?\.name \|\| roomEngineLabel\);/);
});

test('a talk of the stream without an Agent goes by the engine that answers now, at its head, on its card and on the tab; two presses there do not name a room', async (t) => {
  const codex = direct('r1', NOW - DAY, { title: 'Codex 3' }), claude = direct('r2', NOW - DAY, { title: '11월 발주', engineId: 'claude' });
  await inStreamPage(t, [], async (page, session) => {
    const listed = [{ id: 'codex', label: 'Codex', status: 'ready' }, { id: 'claude', label: 'Claude', status: 'ready' }];
    const called = async (thread, { on = true, projects = true, engines = listed } = {}) => {
      await page('window.projectScreen.show({ on: args[0], projects: args[1], threads: args[2], profiles: args[3], active: null })', on, projects, [thread], profiles);
      await page('void (window.inside("state.codex").engines = args[0])', engines);
      return session.call(pressTalkName, headSource(), thread);
    };
    const goesBy = name => ({ head: name, write: `메시지 입력: ${name}`, card: name, rename: null, large: 1 });
    const named = (title, recipient) => ({ head: title, write: `메시지 입력: ${title} · 받는 사람 ${recipient}`, card: '', rename: title, large: 0 });
    assert.deepEqual(await called(codex), goesBy('Codex'));
    assert.deepEqual(await called(claude), goesBy('Claude'));
    assert.deepEqual(await called(claude, { engines: null }), goesBy('Claude'), 'also before the engines are read');
    assert.deepEqual(await called({ ...codex, id: 'r3', messages: [], engineId: 'claude' }), goesBy('Claude'), 'changed before the first word');
    assert.deepEqual(await called({ ...codex, agentProfileId: 'p-jian', profileEnabled: true }), goesBy('지안'), 'an Agent stays the Agent');
    // Rooms that stand apart keep the names they have.
    assert.deepEqual(await called({ ...codex, title: '갈라진 대화', startStateless: true }), named('갈라진 대화', 'Codex'));
    assert.deepEqual(await called({ ...claude, forkedFrom: { conversationId: 'c1', runId: 'r1' } }), named('11월 발주', 'Claude'));
    // The switch off, alone or with the list of Agents.
    assert.deepEqual(await called(codex, { projects: false }), named('r1 질문', 'Codex'), 'a room nobody named goes by its first question');
    assert.deepEqual(await called(claude, { on: false, projects: false }), named('11월 발주', 'Claude'));
  });
});

test('talk stream modules avoid browser globals and CSS stays strictly scoped', () => {
  for (const file of ['EGDeskAgentTalkStream.sys.mjs', 'EGDeskAgentTalkStreamView.sys.mjs']) {
    assert.doesNotMatch(
      read(`../overlay/resources/${file}`).replace(/\/\/.*|\/\*[^]*?\*\//g, ''),
      /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch)\b/,
      file,
    );
  }
  const css = read('../overlay/CSS/eg-desk-surface.uc.css');
  const from = css.indexOf('/* ---- projects entrusted to an Agent');
  const to = css.indexOf('/* ---- the list of conversations as people');
  const block = css.slice(from, to);
  assert.match(block, /egd-codex-projects-stream-gap/);
  assert.match(block, /egd-codex-projects-reply-tag/);
  assert.match(block, /egd-codex-projects-reask/);
  const surface = surfaceSource();
  assert.match(surface, /streamPinnedRooms/);
  assert.match(surface, /chatCardVisiblyShowing/);
});
