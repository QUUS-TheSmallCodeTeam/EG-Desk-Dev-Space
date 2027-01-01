// The list of conversations drawn by the production source itself (its helpers, the list part of the Chat's render, the stylesheet) in a page of a headless Firefox.
// Only what lies outside the list is stood in for: a name nobody gives here reads as undefined.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const overlay = new URL('../overlay/', import.meta.url);
const read = file => fs.readFileSync(new URL(file, overlay), 'utf8');
export const surfaceSource = () => read('JS/eg-desk-surface.uc.js');

// Each module and what it imports, by name, so the page can load them without a server.
const MODULES = { ChatState: 'EGDeskChatState', RailSearchView: 'EGDeskRailSearchView', ThreadRouting: 'EGDeskThreadRouting', ThreadMembers: 'EGDeskThreadMembers', ChatHistoryView: 'EGDeskChatHistoryView',
  BoardThread: 'EGDeskBoardThread', BoardAgents: 'EGDeskBoardAgents', AgentIdentityView: 'EGDeskAgentIdentityView', AgentChatList: 'EGDeskAgentChatList', SurfaceAttention: 'surface/EGDeskSurfaceAttention.mjs', AgentProjects: 'EGDeskAgentProjects', AgentProjectsView: 'EGDeskAgentProjectsView', AgentProjectRoute: 'EGDeskAgentProjectRoute', AgentProjectRouteView: 'EGDeskAgentProjectRouteView', AgentTalkStream: 'EGDeskAgentTalkStream', AgentTalkStreamView: 'EGDeskAgentTalkStreamView',
  AgentTalkSearch: 'EGDeskAgentTalkSearch', AgentTalkSearchView: 'EGDeskAgentTalkSearchView' };
const fileOf = name => `resources/${name.endsWith('.mjs') ? name : `${name}.sys.mjs`}`;
const IMPORT = /(from\s*|import\s*\(?\s*)(['"])((?:\.\.?\/|chrome:\/\/userchrome\/content\/)[^'"]+)\2/g;
function modules() {
  const files = {}, want = Object.values(MODULES).map(fileOf);
  while (want.length) {
    const file = want.pop();
    if (files[file]) continue;
    const needs = [], text = read(file).replace(IMPORT, (all, head, quote, spec) => {
      const target = spec.startsWith('chrome:') ? `resources/${spec.slice('chrome://userchrome/content/'.length)}` : path.posix.join(path.posix.dirname(file), spec);
      needs.push(target);
      return `${head}${quote}module:${target}${quote}`;
    });
    files[file] = { text, needs };
    want.push(...needs);
  }
  return { files, names: Object.fromEntries(Object.entries(MODULES).map(([name, file]) => [name, fileOf(file)])) };
}

function parts(surface) {
  const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
  const fn = name => { const found = surface.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, 'm')); assert.ok(found, name); return found[0]; };
  return {
    helpers: [cut("  const SELF_MEMBER = '나';", '  function buildCodexNewMessageButton('), cut('  const DESK_ICON_SHAPES = {', '  function normalizeSourcePart('), cut('  let attentionModel = ', '  registerEscapeLayer({ id: \'attention-notice\''), ...['revealRequestedMessage', 'el', 'svgEl', 'chatRoomUnsaid', 'formatRelativeTime', 'codexRuns', 'memoAskShownText', 'stepsWaiting'].map(fn)].join('\n'),
    keys: cut('    const openRoomFromKeyboard = ', '    const closeFloatingMenus = '),
    list: cut("      const query = (codex.threadQuery || '')", '      const hasConversation = Boolean(activeThread && ('),
  };
}

const page = css => `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="egd-canvas-viewport" tabindex="-1"><div id="egd-canvas-layer">
  <div class="egd-canvas-card egd-chat-card" style="position:absolute;left:20px;top:20px;width:420px;height:640px"><div class="egd-chat-card-body" id="body"></div></div></div></div></body></html>`;

// Runs in the page. window.drawList({ threads, profiles, on, query, mode, … }) draws the list into #body.
async function setUp({ files, names }, { helpers, keys, list }) {
  const urls = {};
  const urlOf = file => (urls[file] ||= URL.createObjectURL(new Blob([files[file].needs.reduce((text, need) => text.replaceAll(`module:${need}`, urlOf(need)), files[file].text)], { type: 'text/javascript' })));
  const given = Object.create(null);
  for (const [name, file] of Object.entries(names)) given[name] = await import(urlOf(file));
  const body = document.getElementById('body'), calls = window.calls = [];
  const bridge = new Proxy({ forkAvailability: () => ({ available: true }) }, { get: (own, name) => own[name] || ((...args) => { calls.push([String(name), ...args.filter(arg => typeof arg !== 'object')]); }) });
  Object.assign(given, { body, document, codexBridge: bridge, chatRoomProjectState: () => null, chatRequestProjectSelection: () => ({}), stripMarkdown: value => String(value || '').replace(/\*\*/g, ''), sanitizeInspectText: value => String(value || ''),
    codexThreadSessionKey: () => 'fresh', codexThreadSessionLabel: () => '', drawerReuseOn: () => false, designVirtualWatch: { isOn: () => true }, placeNavBoardTitles: () => ({}), compositionInProgress: false, deferredCodex: null, focusOpenedRoom: false,
    userInputDrafts: new Map(), userInputDraftKey: () => '', prefersReducedMotion: () => true, choice: { selectListRoom: id => calls.push(['choice', id]) }, holdAnswer: node => { node.dataset.held = 'true'; },
    chatCardShowing: () => null, openCodexThreadFromRailSearch: id => { calls.push(['open talk', id]); }, toggleHUD: (...args) => { calls.push(['toggleHUD', ...args.slice(0, 2)]); }, membrainLastCodex: true, render: () => { calls.push(['render']); }, syncAllBoardRegionMarks() {}, installBoardAgentDrop() {}, buildBoardAgentRailStrip: () => null, boardAgentsOn: () => false, buildCodexSessionBadge: () => null,
    projectFolderService: () => window.projectFiles, pickNativeRoomProjectDirectory: async title => { calls.push(['pick', title]); return null; }, coerceAgendaStore: () => ({ agendas: {} }), resolveFloatingMenuPlacement: () => ({ left: 40, top: 60 }), boardNotice: words => calls.push(['notice', words]), boardDoneNotice: words => calls.push(['done', words]),
    boardAgentProfile: id => given.boardAgents?.(id) || null });
  window.give = more => Object.assign(given, more);
  const native = name => (typeof window[name] === 'function' && !/^[A-Z]/.test(name) ? window[name].bind(window) : window[name]);
  const scope = new Proxy(given, { has: (_, name) => typeof name === 'string' && !['arguments', 'eval', 'undefined'].includes(name), get: (all, name) => (name === Symbol.unscopables ? undefined : name in all ? all[name] : native(name)) });
  const made = new Function('scope', `with (scope) { ${helpers}
    const mount = () => { const codex = state.codex; ${keys}
      return ({ mode, isHudListView, activeThread }) => { const codex = state.codex, threadsList = codex.threads; ${list}\nreturn threadRail; }; };
    return { state, mount, catalog: value => { codexProfileCatalog = value; }, inside: words => eval(words) }; }`)(scope);
  let draw = null;
  window.inside = made.inside; // a word of the source, as it is known there
  window.drawList = ({ threads, profiles = [], ready = true, on = false, query = '', mode = 'canvas', active = null, runs = [], again = false, codex = {} }) => {
    Object.assign(made.state.codex, { connected: true, threads, threadQuery: query, threadFilter: 'all', threadDrafts: {}, threadMenu: null, hudView: 'list', activeThreadId: active, agentListUi: on, boardAgentsUi: false, planProposals: null,
      chatProtocol: { runs: Object.fromEntries(runs.map(run => [run.runId, run])), streams: {}, requests: {} }, ...codex });
    made.catalog({ status: ready ? 'ready' : 'loading', profiles });
    if (!again || !draw) draw = made.mount();
    const rail = draw({ mode, isHudListView: true, activeThread: threads.find(thread => thread.id === active) || null });
    body.replaceChildren(rail);
    return rail;
  };
  window.rows = () => [...document.querySelectorAll('.egd-codex-thread-item')].map(row => {
    const words = name => row.querySelector(`.egd-codex-${name}`)?.textContent ?? null;
    return { room: row.dataset.focusKey, name: words('thread-title'), role: words('person-role'), words: words('thread-preview'), unread: words('thread-unread'), note: words('person-note'), label: row.getAttribute('aria-label') };
  });
}

/** The lines of the source that say what an open talk is called at its head. */
export function headSource() {
  const surface = surfaceSource(), from = surface.indexOf('      const activeIdentity = activeThread ? chatConversationIdentity(activeThread,'), to = surface.indexOf('      const showConversation = Boolean(activeThread);', from);
  assert.ok(from > 0 && to > from);
  return surface.slice(from, to);
}

/** Runs in the page: how an open talk is called at its head, on its card and on the panel's tab, and what two presses on the name at the head do. */
export function pressTalkName(source, thread) {
  const large = [];
  window.give({ toggleCardFocusView: card => large.push(card.id), contextBarShowsCard: () => false });
  const identity = window.inside(`(function (activeThread) { const engineContext = state.codex, streamAgentId = typeof agentStreamActiveFor === 'function' ? agentStreamActiveFor(activeThread) : null; ${source} return activeIdentity; })`)(thread);
  const card = document.createElement('div');
  Object.assign(card, { id: 'talk', className: 'egd-canvas-card egd-chat-card', _deskWindowShell: {}, innerHTML: '<div class="egd-chat-card-body"><div class="egd-codex-conversation-hud-head"><h2 class="egd-codex-conversation-hud-title"></h2></div></div>' });
  Object.assign(card.style, { position: 'absolute', left: '0', top: '0', width: '420px', height: '300px' });
  const head = card.querySelector('.egd-codex-conversation-hud-head'), title = head.firstElementChild;
  title.textContent = identity.title;
  document.body.append(card);
  window.inside('bindChatHeadGestures')(head, thread, {});
  const at = title.getBoundingClientRect();
  title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: at.x + 4, clientY: at.y + 4 }));
  const field = card.querySelector('.egd-codex-room-name-input')?.value ?? null;
  card.remove();
  return { head: identity.title, write: identity.composerLabel, card: window.inside('agentTalkName')(thread), rename: field, large: large.length };
}

/** Opens the page and readies window.drawList. `surface`, `css`: another version of the source to draw with. */
export async function openListPage(session, dir, { surface = surfaceSource(), css = read('CSS/eg-desk-surface.uc.css'), width = 480, height = 700 } = {}) {
  const file = path.join(dir, 'list.html');
  fs.writeFileSync(file, page(css));
  await session.setViewport(width, height);
  await session.navigate(pathToFileURL(file).href);
  await session.call(setUp, modules(), parts(surface));
}
