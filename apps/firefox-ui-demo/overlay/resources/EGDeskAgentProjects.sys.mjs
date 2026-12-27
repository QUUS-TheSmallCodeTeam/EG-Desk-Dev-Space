// Projects entrusted to an Agent. Flag EGDESK_AGENT_PROJECTS (default off, and only with EGDESK_AGENT_CHAT_LIST): who has which, what can be entrusted and in what
// order, and the steps of entrusting and taking back. The bridge keeps the record (/v1/files/projects/entrust, withdraw, rename, agent, list); nothing is stored here
// and nothing here touches a screen: what is drawn from it is EGDeskAgentProjectsView.sys.mjs. Being entrusted with a project opens no folder and allows nothing.

export const AGENT_PROJECTS_FLAG = 'EGDESK_AGENT_PROJECTS';
// The bridge lists capabilities.agentProjects = true while both switches are on; an older bridge, or either one off, never does.
export function agentProjectsEnabled(bridgeState) { return bridgeState?.capabilities?.agentProjects === true; }

// The words of this, in one place. Folderless projects are enforced read-only / no-terminal in the bridge runtime (design 3.2, 3.4).
export const AGENT_PROJECTS_TEXT = Object.freeze({
  entrust: '프로젝트 맡기기', withdraw: '거두기', pick: '폴더 선택', reconnect: '프로젝트 폴더를 다시 선택', cancel: '취소', save: '저장',
  entrusted: '맡긴 프로젝트', entrustedTo: name => `${name}에게 맡긴 프로젝트`, toEntrust: name => `${name}에게 맡길 프로젝트`, toEntrustNote: '누르면 바로 맡깁니다.', theirs: '맡은 프로젝트',
  name: '프로젝트 이름', nameNote: '폴더 없이 이름만 적어도 됩니다. 그때는 이야기하고 붙이신 자료를 읽는 일까지입니다.', rename: '이름 변경',
  noFolder: '폴더 없음', gone: '폴더를 찾을 수 없음', changed: '다른 폴더로 바뀌어 있음', unknown: '폴더 확인 안 됨',
  busy: '지금 하는 일이 있습니다', stop: '멈추고 거두기', finish: '끝내고 거두기', leaving: '일이 끝나면 거둡니다', stopping: '멈추는 대로 거둡니다', keep: '거두지 않기',
  loading: '프로젝트를 불러오는 중입니다.', failed: '맡긴 프로젝트를 읽지 못했습니다.', again: '다시 확인',
  nothing: '프로젝트 이름을 적거나 폴더를 선택해 주세요.', several: '이름이 같은 프로젝트가 여럿 있습니다. 위 목록에서 눌러 맡겨 주세요.', kept: '나눈 이야기와 파일은 그대로 있습니다.',
});

const ERRORS = Object.freeze({
  PICKER_GRANT_EXPIRED: '폴더를 고른 뒤 시간이 지났습니다. 폴더를 다시 선택해 주세요.',
  PICKER_CHANNEL_EXPIRED: '폴더를 고른 뒤 시간이 지났습니다. 폴더를 다시 선택해 주세요.',
  PICKER_PREPARATION_USED: '폴더를 다시 선택해 주세요.',
  ROOT_UNAVAILABLE: '고른 폴더를 열 수 없습니다. 폴더가 있는지 확인한 뒤 다시 선택해 주세요.',
  ROOT_CHANGED: '고른 폴더가 그 사이에 바뀌었습니다. 폴더를 다시 선택해 주세요.',
  INVALID_ROOT: '이 폴더는 프로젝트 폴더로 쓸 수 없습니다. 다른 폴더를 선택해 주세요.',
  DISK_NOT_ANSWERING: '폴더가 있는 디스크가 답하지 않습니다. 연결을 확인한 뒤 다시 해 주세요.',
  UNKNOWN_PROJECT: '그 사이에 없어진 프로젝트입니다.',
  INVALID_PROJECT_REQUEST: '프로젝트 이름은 120자까지, 한 줄로 적어 주세요.',
  STOP_FAILED: '일을 멈추지 못해 거두지 않았습니다.',
});
// What the person reads when a step fails. The bridge's own words are for a programmer; what it said is never shown as if it were this app's.
export function agentProjectError(error, fallback = '끝내지 못했습니다. 잠시 뒤 다시 해 주세요.') {
  return Object.hasOwn(ERRORS, error?.code || '') ? ERRORS[error.code] : /[가-힣]/.test(error?.message || '') ? error.message : fallback;
}

// The Mac hands over a Korean folder name with every syllable taken apart, and a name typed or kept is put together. They look the same and are not: read one way here.
const together = value => String(value ?? '').normalize('NFC');
const has = (list, agentId) => (list || []).find(item => item?.agentId === agentId);

/** What an Agent has, the first entrusted first. `projects`: listProjects of the bridge. */
export function entrustedTo(projects, agentId) {
  return (projects || []).filter(project => has(project.agents, agentId)).sort((a, b) => has(a.agents, agentId).entrustedAt - has(b.agents, agentId).entrustedAt);
}

/** Projects previously entrusted to `agentId` and since withdrawn (not currently re-entrusted), newest withdrawn first. */
export function withdrawnFrom(projects, agentId) {
  return (projects || [])
    .filter(project => !has(project.agents, agentId) && has(project.withdrawn, agentId))
    .sort((a, b) => (has(b.withdrawn, agentId).withdrawnAt || 0) - (has(a.withdrawn, agentId).withdrawnAt || 0));
}

// Taken back from one Agent to be given to another: that is done soon after. What nobody has any more would otherwise stand in every Agent's list for good.
const HANDED_ON = 24 * 60 * 60 * 1000;
/**
 * What can be entrusted with one press: the folders its talks already work in, then the projects of the Boards it stands on, then those of other Boards, then the rest
 * (another Agent has them, or it had them before). One that only somebody else once had is brought up for a day after it was taken back, not longer.
 */
export function entrustable(projects, agentId, { rooms = new Set(), boards = new Set(), now = Date.now() } = {}) {
  const near = project => ((project.roomIds || []).some(id => rooms.has(id)) ? 0 : (project.boardIds || []).some(id => boards.has(id)) ? 1 : project.boardIds?.length ? 2 : 3);
  return (projects || []).filter(project => !has(project.agents, agentId) && (project.boardIds?.length || project.roomIds?.length || project.agents?.length || has(project.withdrawn, agentId) || project.withdrawn?.some(({ withdrawnAt }) => now - withdrawnAt < HANDED_ON)))
    .map(project => ({ project, at: near(project) })).sort((a, b) => a.at - b.at || a.project.title.localeCompare(b.project.title, 'ko')).map(item => item.project);
}

/**
 * The project a name written by hand means when there is one called so: the one the Agent has, else one it can be entrusted with, else one that was taken back long ago
 * (the last of them). null: there is none, and a new one is made. 'several': it cannot be told which.
 */
export function calledSo(projects, agentId, title, near = {}) {
  const same = (projects || []).filter(project => project.title === title), offered = entrustable(same, agentId, near), last = project => Math.max(0, ...(project.withdrawn || []).map(row => row.withdrawnAt || 0));
  return same.find(project => has(project.agents, agentId)) || (offered.length > 1 ? 'several' : offered[0]) || same.sort((a, b) => last(b) - last(a))[0] || null;
}

/** The folder of a project, said only where its name alone does not tell: another name than its folder, or another project of the same name. */
export function folderWords(project, projects = []) {
  if (!project?.name) return '';
  const twins = projects.filter(other => other.projectId !== project.projectId && other.title === project.title);
  if (twins.some(other => other.name === project.name)) return together(project.displayPath || project.name).split(/[\\/]/).filter(Boolean).slice(-2).join('/');
  return twins.length || project.name !== project.title ? project.name : '';
}

/** Names in one line; what does not fit in it is counted. `holds`: while something is looked for, the names that hold it stand first and are not among the counted. */
export function namesLine(projects, limit = 3, holds = () => false) {
  const names = (projects || []).map(project => project.title).sort((a, b) => holds(b) - holds(a));
  return names.length > limit ? `${names.slice(0, limit).join(', ')} 외 ${names.length - limit}개` : names.join(', ');
}

/** The Agents that have the project of a Board, the first entrusted first. `placed`: they stand on the Board already. `known`: can they be spoken to. */
export function entrustedOnBoard(projects, boardId, { placed = new Set(), known = () => true } = {}) {
  const seen = new Map();
  for (const project of projects || []) if (boardId && project.boardIds?.includes(boardId)) for (const { agentId, entrustedAt } of project.agents || []) if (!placed.has(agentId) && known(agentId)) seen.set(agentId, Math.min(entrustedAt, seen.get(agentId) ?? Infinity));
  return [...seen].sort((a, b) => a[1] - b[1]).map(([agentId]) => agentId);
}

/**
 * The work that would go on under a project that is taken back: every talk of the Agent at work, but one that is known to work in another project.
 * `rooms`: the talks at work, [{ threadId, name, word, projectId }]; projectId undefined or null: it is not known, or it works in none.
 */
export function workOn(rooms, projectId) { return (rooms || []).filter(room => !room.projectId || room.projectId === projectId); }

/**
 * The steps, and what the screen draws of them. `service()`: the calls to the bridge; `prepareFolder(agentId)`: the folder window, null when it was shut, else
 * { displayPath, consume({ title | projectId }), cancel() }; `work(agentId)`: the Agent's talks at work; `stop(threadId)`: true when the stop was taken; `changed()`: draw
 * again; `tell(words, failed)`: said where nothing of this is open any more; `open()`: is the window of this open.
 */
export function createAgentProjects({ service, prepareFolder, work = () => [], stop = async () => false, changed = () => {}, tell = () => {}, open = () => true, now = () => Date.now() }) {
  const text = AGENT_PROJECTS_TEXT;
  let projects = null, status = 'idle', failedAt = 0, reading = null, stale = false, form = null;
  const folders = new Map(); // agentId → Map(projectId → what the bridge saw of the folder)
  const leaving = new Map(); // agentId + projectId → { agentId, projectId, title, stopped }: taken back once the work is over
  const key = (agentId, projectId) => `${agentId}\n${projectId}`;
  const nearOf = at => ({ ...at?.near, now: now() });
  const titleOf = projectId => projects?.find(project => project.projectId === projectId)?.title || '';

  async function readOnce() {
    try {
      const rows = (await service().listProjects({}))?.projects;
      if (!Array.isArray(rows)) throw new Error('');
      const next = rows.map(project => ({ ...project, title: together(project.title), ...(project.name ? { name: together(project.name) } : {}) }));
      const same = status === 'ready' && JSON.stringify(next) === JSON.stringify(projects);
      projects = next;
      status = 'ready';
      if (!same) changed();
    } catch {
      failedAt = now();
      if (status !== 'failed') { status = projects ? 'ready' : 'failed'; changed(); }
    }
  }
  // Asked for while it is being read, it is read once more: what came in between is not missed.
  function read() {
    if (reading) { stale = true; return reading; }
    if (!projects) status = 'loading';
    return reading = (async () => { do { stale = false; await readOnce(); } while (stale); reading = null; })();
  }
  async function look(agentId) {
    try {
      const rows = (await service().listAgentProjects({ agentId }))?.projects;
      const next = new Map((Array.isArray(rows) ? rows : []).map(row => [row.projectId, row]));
      const same = JSON.stringify([...next]) === JSON.stringify([...(folders.get(agentId) || [])]);
      folders.set(agentId, next);
      if (!same) changed();
    } catch { /* the names stand without a word about their folders */ }
  }

  const drop = at => { at?.picked?.handle.cancel?.(); if (at) at.picked = null; };
  // One step at a time. It is done whether or not the window stays open; only what is said of it depends on that.
  async function step(run) {
    const at = form;
    if (!at || at.busy) return false;
    Object.assign(at, { busy: true, error: '', said: '' });
    changed();
    let words = '', failed = false;
    try { words = await run(at) || ''; } catch (error) { failed = true; words = agentProjectError(error); }
    await read();
    at.busy = false;
    if (at === form && open()) at[failed ? 'error' : 'said'] = words; else if (words) tell(words, failed);
    changed();
    if (!failed) void look(at.agentId);
    return !failed;
  }
  async function takeBack({ agentId, projectId }) { await service().withdrawProject({ agentId, projectId }); }

  const api = {
    /** Read when it was not yet; after a failure no sooner than ten seconds later. */
    need() { if (status === 'idle' || status === 'failed' && !reading && now() - failedAt > 10000) void read(); return api; },
    read,
    projects: () => projects || [],
    status: () => status,
    form: () => form,
    /** The window opens for an Agent, always from the start. `near`: the talks and the Boards of that Agent (entrustable). */
    begin(agentId, near = {}) { drop(form); form = { agentId, near, back: new Set(), name: '', filled: '', picked: null, busy: false, asking: null, naming: null, error: '', said: '', scroll: 0 }; void read(); void look(agentId); return form; },
    /** What the window shows of an Agent's projects. `away`: the Agent was put away. It is entrusted with nothing more, only with what was taken back in this very window. */
    view(agentId, { away = false } = {}) {
      const all = projects || [], seen = folders.get(agentId), mine = form?.agentId === agentId ? form : null;
      return { status, away, form: mine,
        entrusted: entrustedTo(all, agentId).map(project => {
          const row = seen?.get(project.projectId), folder = folderWords(project, all);
          return { projectId: project.projectId, title: project.title, folder, path: project.displayPath || '', leaving: leaving.get(key(agentId, project.projectId)) || null,
            state: project.name ? row?.status === 'no-folder' ? null : row?.status || null : 'no-folder', reason: row?.reason || '' };
        }),
        entrustable: entrustable(all, agentId, nearOf(mine)).filter(project => !away || mine?.back.has(project.projectId)).map(project => ({ projectId: project.projectId, title: project.title, folder: folderWords(project, all), path: project.displayPath || '' })) };
    },
    entrust: projectId => step(async ({ agentId }) => { const made = await service().entrustProject({ agentId, projectId }); return `맡겼습니다: ${made.title}`; }),
    typed(value) { if (form) form.name = value; },
    /** The folder window: for a new project, or for one the Agent has (projectId). */
    pick: (projectId = null) => step(async (at) => {
      const handle = await prepareFolder(at.agentId);
      if (!handle) return '';
      if (projectId) { const made = await handle.consume({ projectId }); return `폴더를 이었습니다: ${made.title}`; }
      drop(at);
      at.picked = { handle, path: handle.displayPath, name: together(handle.displayPath).split(/[\\/]/).filter(Boolean).at(-1) || '' };
      if (!at.name.trim() || at.name === at.filled) at.name = at.filled = at.picked.name.slice(0, 120); // a name written by hand stays
      return '';
    }),
    unpick() { if (form && !form.busy) { if (form.name === form.filled) form.name = ''; form.filled = ''; drop(form); changed(); } },
    /** What is written and picked becomes a project of the Agent. */
    entrustNew: () => step(async (at) => {
      const title = together(at.name).replace(/\s+/g, ' ').trim(), picked = at.picked;
      if (!title && !picked) throw new Error(text.nothing);
      // A name of a project there is means that project: another of the same name could not be told from it. Nothing is made for one the Agent has.
      const there = picked ? null : calledSo(projects, at.agentId, title, nearOf(at));
      if (there === 'several') throw new Error(text.several);
      if (there && has(there.agents, at.agentId)) return `이미 맡긴 프로젝트입니다: ${title}`;
      let made;
      if (picked) { at.picked = null; made = await picked.handle.consume(title ? { title } : {}); } // a picked folder is used once
      else made = await service().entrustProject(there ? { agentId: at.agentId, projectId: there.projectId } : { agentId: at.agentId, title });
      if (made?.cancelled) return '';
      Object.assign(at, { name: '', filled: '' });
      if (there) return `이미 있는 프로젝트로 맡겼습니다: ${title}${there.name ? ` (폴더 ${there.name})` : ''}`;
      return title && together(made.title) !== title ? `이 폴더는 이미 ‘${made.title}’ 프로젝트입니다. 그 이름으로 맡겼습니다.` : `맡겼습니다: ${made.title}`;
    }),
    /** Another name for a project the Agent has; null leaves it as it is. */
    naming(projectId = null) { if (form && !form.busy) { form.naming = projectId ? { projectId, title: titleOf(projectId) } : null; form.asking = null; changed(); } },
    rename: () => step(async (at) => {
      const { projectId, title } = at.naming || {}, wanted = together(title).replace(/\s+/g, ' ').trim();
      if (projectId && wanted && wanted !== titleOf(projectId)) await service().renameProject({ projectId, title: wanted });
      at.naming = null;
      return '';
    }),
    /** Taken back at once; with work going on, it is asked first (form.asking) and answered with stop, finish or nothing. */
    withdraw(projectId) {
      const at = form;
      if (!at || at.busy) return false;
      const rooms = workOn(work(at.agentId), projectId);
      if (rooms.length) { Object.assign(at, { asking: { projectId, rooms }, naming: null, error: '', said: '' }); changed(); return false; }
      return step(async ({ agentId }) => { const title = titleOf(projectId); await takeBack({ agentId, projectId }); at.back.add(projectId); return `거뒀습니다: ${title}. ${text.kept}`; });
    },
    async answer(how = null) {
      const at = form, asked = at?.asking;
      if (!asked || at.busy) return false;
      at.asking = null;
      if (!how) { changed(); return false; }
      const gone = { agentId: at.agentId, projectId: asked.projectId, title: titleOf(asked.projectId), stopped: how === 'stop' };
      if (how === 'stop' && !await step(async () => {
        // The talks as they are now: one may have ended, or begun, while the question stood there.
        for (const room of workOn(work(at.agentId), asked.projectId)) if (!await stop(room.threadId)) throw Object.assign(new Error(''), { code: 'STOP_FAILED' });
        return '';
      })) return false;
      leaving.set(key(gone.agentId, gone.projectId), gone);
      changed();
      await api.settle();
      return true;
    },
    keep(projectId) { if (form && leaving.delete(key(form.agentId, projectId))) changed(); },
    /** Called when a run ends: what waited for it is taken back now. */
    async settle() {
      for (const [id, gone] of [...leaving]) {
        if (gone.going || workOn(work(gone.agentId), gone.projectId).length) continue;
        gone.going = true;
        let words = `거뒀습니다: ${gone.title}. ${text.kept}`, failed = false;
        try { await takeBack(gone); if (form?.agentId === gone.agentId) form.back.add(gone.projectId); } catch (error) { failed = true; words = `거두지 못했습니다: ${gone.title}. ${agentProjectError(error, '')}`.trim(); }
        leaving.delete(id);
        await read();
        if (form?.agentId === gone.agentId && open()) Object.assign(form, { said: failed ? '' : words, error: failed ? words : '' }); else tell(words, failed);
        changed();
      }
    },
    waiting: () => leaving.size > 0,
  };
  return api;
}
