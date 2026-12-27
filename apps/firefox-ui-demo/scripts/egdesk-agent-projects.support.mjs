// The list of Agents drawn by the production source (egdesk-agent-chat-list.support.mjs) with a bridge that keeps projects as the real one answers them.

/** Runs in the page, after openListPage. `projects`: what the bridge has. window.projectScreen draws again and says what stands there. */
export function setUpProjects(projects) {
  const state = window.inside('state'), calls = window.calls, asked = window.projectAsked = [];
  let made = 0, folder = null, busy = [];
  const row = id => projects.find(item => item.projectId === id), named = name => name ? { name, displayPath: `/일/${name}` } : {};
  const seen = item => ({ projectId: item.projectId, title: item.title, status: item.name ? item.state || 'connected' : 'no-folder', reason: item.reason });
  const entrust = ({ agentId, projectId, title, name }) => {
    let item = projectId ? row(projectId) : projects.find(one => (name ? one.name === name : one.title === title));
    if (!item) projects.push(item = { projectId: `new-${made += 1}`, title: title || name, boardIds: [], roomIds: [], agents: [], withdrawn: [] });
    if (name) Object.assign(item, named(name), { state: 'connected' });
    if (!item.agents.some(one => one.agentId === agentId)) item.agents.push({ agentId, entrustedAt: 1000 + (made += 1) });
    return seen(item);
  };
  const call = (name, act) => async (body) => { asked.push([name, body]); return structuredClone(act(body)); };
  const service = {
    listProjects: async () => structuredClone({ projects }), listAgentProjects: async ({ agentId }) => ({ agentId, projects: projects.filter(item => item.agents.some(one => one.agentId === agentId)).map(seen) }),
    entrustProject: call('entrust', entrust), renameProject: call('rename', ({ projectId, title }) => { row(projectId).title = title; return {}; }),
    withdrawProject: call('withdraw', ({ agentId, projectId }) => { const item = row(projectId); item.agents = item.agents.filter(one => one.agentId !== agentId); item.withdrawn.push({ agentId, withdrawnAt: 1 }); return { withdrawn: true }; }),
  };
  window.projectFiles = { service, fileModule: { createEGDeskNativeFilePickers: ({ pickDirectory }) => ({ prepareAgentProjectFolder: async ({ agentId }) => {
    await pickDirectory();
    const name = folder;
    return name && { displayPath: `/일/${name}`, cancel() {}, consume: call('folder', fields => entrust({ agentId, ...fields, name })) };
  } }) } };
  let input = {};
  const draw = () => {
    const { threadMenu } = state.codex, rail = window.drawList({ ...input, again: true, codex: { ...input.codex, threadMenu, agentProjectsUi: input.projects !== false && input.on === true } });
    window.projectLine?.remove();
    const thread = input.talk && state.codex.threads.find(item => item.id === input.talk), line = thread && window.inside('agentProjectsLine')(thread);
    window.projectLine = null;
    const menu = state.codex.threadMenu;
    if (line || thread && menu?.mode === 'projects') {
      const pane = window.projectLine = document.createElement('div');
      Object.assign(pane.style, { position: 'absolute', left: '20px', top: '0', width: `${input.width || 420}px` });
      pane.className = 'egd-codex-conversation-pane egd-canvas-card';
      pane.id = 'card-1';
      if (line) pane.append(line);
      if (menu?.mode === 'projects') pane.append(window.inside('agentProjectsWindow')(thread, { left: '20px', top: '40px' }, node => node));
      document.body.append(pane);
    }
    return rail;
  };
  state.boards = { projections: {} };
  state.codexBridge = { redrawForRunProjectTalk: draw, roomComposerState: id => ({ isSending: busy.includes(id) }), interrupt: async (id) => { asked.push(['stop', id]); return { accepted: true, stopRequested: true }; },
    toggleThreadMenu(threadId, anchor) { state.codex.threadMenu = { threadId, left: 40, top: 60 }; draw(); const { left, right } = anchor.getBoundingClientRect(); window.projectAnchor = { left, wide: right - left, card: anchor.closest('.egd-canvas-card')?.id }; }, closeThreadMenu() { state.codex.threadMenu = null; draw(); }, setThreadMenuMode(mode) { state.codex.threadMenu = { ...state.codex.threadMenu, mode }; draw(); } };
  window.projectScreen = {
    async show(more) { Object.assign(input, more); state.codex.threadMenu = more.menu || null; draw(); await this.rest(); },
    rest: () => new Promise(done => setTimeout(done, 30)),
    folder(name) { folder = name; },
    busy(ids) { busy = ids; },
    async press(words, within = '.egd-codex-projects, .egd-codex-agent-projects, .egd-codex-thread-menu') {
      const node = [...document.querySelectorAll(within)].flatMap(part => [...part.querySelectorAll('button')]).find(item => (item.getAttribute('aria-label') || item.textContent) === words || item.textContent === words);
      if (!node) throw new Error(`no button ${words}`);
      node.click();
      await this.rest();
      return this.now();
    },
    async type(words, key = 'new') { const node = document.querySelector(`.egd-codex-projects [data-focus-key="projects-${key}"]`); node.value = words; node.dispatchEvent(new Event('input')); await this.rest(); },
    now() {
      const pane = document.querySelector('.egd-codex-projects'), text = node => (node.childElementCount ? [...node.childNodes].map(text).filter(Boolean).join('|') : node.textContent);
      return { line: document.querySelector('.egd-codex-agent-projects')?.textContent ?? null, window: pane && { rows: [...pane.querySelectorAll('.egd-codex-projects-row')].map(text), add: [...pane.querySelectorAll('.egd-codex-projects-add')].map(text), field: pane.querySelector('[data-focus-key="projects-new"]')?.value ?? null, said: pane.querySelector('.egd-codex-projects-said').textContent } };
    },
    asked: () => asked.splice(0),
  };
}
