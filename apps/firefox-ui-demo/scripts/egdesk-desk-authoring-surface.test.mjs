// Top 4 A4 (EGDESK_DESK_AUTHORING_PLUS, default off): the Desk's own screen for changing the shape of a widget card, for a storyline made by hand and
// kept with its Board, for a word about a step, and for the resource and memory summaries as widget cards.
// The real functions of eg-desk-surface.uc.js run here over a small page, with the real modules under them. No Firefox, no network, no engine: how it looks
// in the window is not checked here. Every name and number is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as AgentDesk from '../overlay/resources/EGDeskAgentDesk.sys.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as NativeBriefBuilders from '../overlay/resources/EGDeskNativeBriefBuilders.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as SpatialTour from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import * as StorylineAuthor from '../overlay/resources/EGDeskStorylineAuthor.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createResourceUtilizationHttpHandler } from '../helper/resource-utilization.mjs';

const at = path => new URL(`../${path}`, import.meta.url);
const read = path => readFileSync(at(path), 'utf8');
const source = read('overlay/JS/eg-desk-surface.uc.js');
const ontology = read('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const css = read('overlay/CSS/eg-desk-surface.uc.css');
const clone = value => JSON.parse(JSON.stringify(value));
const between = (text, from, to) => { const i = text.indexOf(from), j = text.indexOf(to, i + from.length); assert.ok(i >= 0 && j > i, `missing: ${from}`); return text.slice(i, j); };
const fn = name => { const [head] = new RegExp(`^  (?:async )?function ${name}\\(`, 'm').exec(source) || assert.fail(`no ${name}`); return `${between(source, head, '\n  }\n')}\n  }\n`; };
const ZONE = between(source, '  // ============ Desk authoring (EGDESK_DESK_AUTHORING_PLUS, default off) ============', '  // ============ Surface zone modules');
const LONG_DASH = String.fromCharCode(0x2014);

// ---- a small page ----
const kebab = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const splitTop = (text, by) => { const out = ['']; let depth = 0; for (const ch of text) { if (ch === '(' || ch === '[') depth += 1; if (ch === ')' || ch === ']') depth -= 1; if (!depth && by.test(ch)) out.push(''); else out[out.length - 1] += ch; } return out.map(part => part.trim()).filter(Boolean); };
// Nodes hold each other, and a failing check writes out both of its values in full: with two nodes in it the whole page is written again and again until
// the memory of the machine is gone. So a node keeps what it holds out of sight, is written as one short name, and is compared by that name only.
const INSPECT = Symbol.for('nodejs.util.inspect.custom');
const nameOf = node => (node ? node._name : null), namesOf = nodes => nodes.map(nameOf);
const same = (node, other, words = 'the same node') => assert.equal(nameOf(node), nameOf(other), words);
let nodeCount = 0;
const holds = (node, name, fields) => {
  node._name = `${name}-${nodeCount += 1}`;
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(node, key, { value, writable: true, configurable: true, enumerable: false });
};
class Text { [INSPECT]() { return `<FakeText ${this._name}>`; } constructor(text) { holds(this, 'text', { nodeType: 3, textContent: String(text), parentNode: null }); } get isConnected() { return Boolean(this.parentNode?.isConnected); } }
class El {
  constructor(document, tag) {
    holds(this, tag, { nodeType: 1, ownerDocument: document, localName: tag, childNodes: [], parentNode: null, attributes: new Map(), listeners: [], box: null, _x: {}, dataset: null, style: null, classList: null });
    this.dataset = new Proxy({}, {
      get: (_, key) => this.attributes.get(`data-${kebab(String(key))}`), has: (_, key) => this.attributes.has(`data-${kebab(String(key))}`),
      set: (_, key, value) => { this.attributes.set(`data-${kebab(key)}`, String(value)); return true; }, deleteProperty: (_, key) => { this.attributes.delete(`data-${kebab(key)}`); return true; },
      ownKeys: () => [...this.attributes.keys()].filter(name => name.startsWith('data-')).map(name => camel(name.slice(5))),
      getOwnPropertyDescriptor: (_, key) => (this.attributes.has(`data-${kebab(String(key))}`) ? { value: this.attributes.get(`data-${kebab(String(key))}`), enumerable: true, configurable: true } : undefined),
    });
    this.style = { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; }, getPropertyValue(name) { return this[name] || ''; } };
    const names = () => this.className.split(/\s+/).filter(Boolean), write = list => { this.className = [...new Set(list)].join(' '); };
    this.classList = {
      contains: name => names().includes(name), add: (...more) => write([...names(), ...more]), remove: (...less) => write(names().filter(name => !less.includes(name))),
      toggle: (name, on = !names().includes(name)) => { write(on ? [...names(), name] : names().filter(each => each !== name)); return on; },
    };
  }
  [INSPECT]() { return `<FakeEl ${this._name}>`; }
  get tagName() { return this.localName.toUpperCase(); }
  get id() { return this.attributes.get('id') || ''; } set id(value) { this.attributes.set('id', String(value)); }
  get className() { return this.attributes.get('class') || ''; } set className(value) { this.attributes.set('class', String(value)); }
  get hidden() { return this.attributes.has('hidden'); } set hidden(on) { if (on) this.attributes.set('hidden', ''); else this.attributes.delete('hidden'); }
  get disabled() { return this.attributes.has('disabled'); } set disabled(on) { if (on) this.attributes.set('disabled', ''); else this.attributes.delete('disabled'); }
  get defaultValue() { return this.attributes.get('value') ?? ''; }
  get value() { return this._x.value ?? this.attributes.get('value') ?? ''; } set value(text) { this._x.value = String(text); }
  get isConnected() { return this === this.ownerDocument.documentElement || Boolean(this.parentNode?.isConnected); }
  get parentElement() { return this.parentNode; }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; } get firstElementChild() { return this.children[0] || null; } get lastElementChild() { return this.children.at(-1) || null; }
  get nextSibling() { const all = this.parentNode?.childNodes || []; return all[all.indexOf(this) + 1] || null; }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); } set textContent(text) { this.replaceChildren(...(text === '' ? [] : [new Text(text)])); }
  set innerHTML(_) { assert.fail('nothing is written as markup'); } set outerHTML(_) { assert.fail('nothing is written as markup'); } insertAdjacentHTML() { assert.fail('nothing is written as markup'); }
  insertBefore(node, before) { node.remove?.(); if (node.nodeType === 3 && node.parentNode) node.parentNode.childNodes.splice(node.parentNode.childNodes.indexOf(node), 1); node.parentNode = this; const i = before ? this.childNodes.indexOf(before) : -1; this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, node); return node; }
  appendChild(node) { return this.insertBefore(node, null); }
  after(node) { this.parentNode?.insertBefore(node, this.nextSibling); }
  append(...nodes) { for (const node of nodes) this.appendChild(typeof node === 'string' ? new Text(node) : node); }
  replaceChildren(...nodes) { for (const node of [...this.childNodes]) { if (node.remove) node.remove(); else { node.parentNode = null; this.childNodes.splice(this.childNodes.indexOf(node), 1); } } this.append(...nodes); }
  replaceWith(node) { const home = this.parentNode; home.insertBefore(node, this); this.remove(); }
  remove() {
    if (!this.parentNode) return;
    const { activeElement } = this.ownerDocument, home = this.parentNode;
    const left = this.contains(activeElement) ? activeElement : null;
    home.childNodes.splice(home.childNodes.indexOf(this), 1); this.parentNode = null;
    if (left) { this.ownerDocument.activeElement = this.ownerDocument.body; this.ownerDocument.fire(left, 'blur', { bubbles: false }); } // a window lets the place go with the node
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); } getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); } removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, on = !this.attributes.has(name)) { if (on) this.attributes.set(name, ''); else this.attributes.delete(name); return on; }
  contains(other) { for (let node = other; node; node = node.parentNode) if (node === this) return true; return false; }
  compound(part, scope) {
    return (part.match(/^[\w-]+|^\*|#[\w-]+|\.[\w-]+|\[[^\]]+\]|:[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?/g) || []).every(bit => {
      if (bit === '*') return true;
      if (bit[0] === '#') return this.id === bit.slice(1);
      if (bit[0] === '.') return this.classList.contains(bit.slice(1));
      if (bit[0] === '[') { const [, name, how, value] = /^\[([\w-]+)(?:([\^*]?=)"([^"]*)")?\]$/.exec(bit) || assert.fail(bit), held = this.getAttribute(name); return how ? held !== null && (how === '=' ? held === value : how === '^=' ? held.startsWith(value) : held.includes(value)) : held !== null; }
      const [, name, inner] = /^:([\w-]+)(?:\((.*)\))?$/.exec(bit) || [];
      if (name === 'scope') return this === scope;
      if (name === 'not') return !this.matches(inner); if (name === 'is' || name === 'where') return this.matches(inner);
      if (name === 'disabled') return this.disabled; if (name === 'hover' || name === 'focus-visible' || name === 'focus-within') return false;
      return this.localName === bit;
    });
  }
  matches(selector, scope = null) {
    return splitTop(selector, /,/).some(one => {
      const parts = splitTop(one.replace(/\s*>\s*/g, ' > '), /\s/);
      const from = (node, i) => { if (!node || !node.compound || !node.compound(parts[i], scope)) return false; if (!i) return true; if (parts[i - 1] === '>') return from(node.parentNode, i - 2); for (let up = node.parentNode; up; up = up.parentNode) if (from(up, i - 1)) return true; return false; };
      return from(this, parts.length - 1);
    });
  }
  closest(selector) { for (let node = this; node?.matches; node = node.parentNode) if (node.matches(selector)) return node; return null; }
  under() { return this.children.flatMap(node => [node, ...node.under()]); }
  querySelectorAll(selector) { return this.under().filter(node => node.matches(selector, this)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, run, how) { this.listeners.push({ type, run, capture: how === true || how?.capture === true, once: how?.once === true }); }
  removeEventListener(type, run, how) { const capture = how === true || how?.capture === true; this.listeners = this.listeners.filter(each => !(each.type === type && each.run === run && each.capture === capture)); }
  dispatchEvent(event) { return this.ownerDocument.send(this, event); }
  getBoundingClientRect() { const px = key => parseFloat(this.style[key]) || 0, b = this.box || { left: px('left'), top: px('top'), width: px('width'), height: px('height') }; return { ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height }; }
  get offsetHeight() { return this.box?.height ?? (parseFloat(this.style.height) || 0); } get offsetWidth() { return this.box?.width ?? (parseFloat(this.style.width) || 0); }
  focus() { const was = this.ownerDocument.activeElement; if (was === this || !this.isConnected) return; this.ownerDocument.activeElement = this; if (was) this.ownerDocument.fire(was, 'blur', { bubbles: false, relatedTarget: this }); }
  select() {} scrollIntoView() {} setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  /** What stands on the page, without the numbers a card is given as it comes. */
  outline(depth = 0) {
    const words = [...this.attributes].filter(([name]) => !['id', 'data-widget-id'].includes(name)).map(([name, value]) => `${name}=${value}`).sort().join(' ');
    return [`${' '.repeat(depth)}${this.localName} ${words}`, ...this.childNodes.flatMap(node => (node.nodeType === 3 ? [`${' '.repeat(depth + 1)}"${node.textContent}"`] : node.outline(depth + 1)))];
  }
}
function page() {
  const document = { nodeType: 9 }, make = (_ns, tag) => new El(document, String(tag).toLowerCase());
  const window = { listeners: [], innerWidth: 1600, innerHeight: 1000, document, addEventListener: El.prototype.addEventListener, removeEventListener: El.prototype.removeEventListener,
    setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id), requestAnimationFrame: run => { window.frames.push(run); return window.frames.length; }, cancelAnimationFrame() {}, frames: [],
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', getPropertyValue: () => '' }) };
  Object.assign(document, {
    defaultView: window, listeners: [], createElement: tag => make(null, tag), createElementNS: make, createTextNode: text => new Text(text),
    addEventListener: El.prototype.addEventListener, removeEventListener: El.prototype.removeEventListener,
    getElementById: id => document.documentElement.querySelectorAll('*').find(node => node.id === id) || null,
    querySelectorAll: selector => document.documentElement.querySelectorAll(selector), querySelector: selector => document.documentElement.querySelector(selector),
    /** As a window sends it: down through everything around the node, then up again. */
    send(target, event) {
      const path = []; for (let node = target; node; node = node.parentNode) path.push(node); path.push(document, window);
      let stopped = false, dead = false;
      Object.assign(event, { target, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = dead = true; } });
      const at = (node, capture) => { for (const each of [...node.listeners]) { if (dead) return; if (each.type !== event.type || each.capture !== capture || !node.listeners.includes(each)) continue; if (each.once) node.listeners.splice(node.listeners.indexOf(each), 1); event.currentTarget = node; each.run.call(node, event); } };
      for (const node of [...path].reverse()) if (!stopped) at(node, true);
      for (const node of event.bubbles === false ? path.slice(0, 1) : path) if (!stopped || node === target) at(node, false);
      return !event.defaultPrevented;
    },
    fire(node, type, more = {}) { const event = { type, bubbles: true, defaultPrevented: false, button: 0, detail: 0, ...more }; document.send(node, event); return event; },
  });
  document.documentElement = make(null, 'html'); document.body = document.activeElement = document.documentElement.appendChild(make(null, 'body'));
  return { document, window };
}

// ---- the Desk ----
const REAL = ['el', 'svgEl', 'deskIcon', 'cloneJson', 'persistentEntityGeometry', 'applyPersistentEntityGeometry', 'syncCollapsedEntityGeometry', 'isDeskCanvasCard', 'spawnVisualWidgetCard', 'openCardInFront', 'resolveCanvasCardPlacement',
  'buildCanvasDesignBar', 'installCanvasPlacementOps', 'markAgendaDirty', 'focusSwitcherCardTitle', 'canvasAnswerBriefingCardPrivateOrSensitive', 'installSpatialStoryline', 'snapW34', 'readSurfacePref', 'writeSurfacePref',
  'cardKindForPersistence', 'runtimeStateForCard', 'serializeCardState', 'canSaveLocalBoardView', 'serializeAgendaSnapshot', 'safeLocalBoardSnapshot', 'boardGroupsForMembers', 'boardConnectorsForMembers', 'boardEntityFramesForMembers', 'restoreBoardEntityFrames',
  'openBoardSnapshot', 'mountBoardMember', 'mountBoardMemberOrWidget', 'canRemapRestoredBoardMember', 'remapRestoredBoardMember', 'remapRestoredProjectionIds', 'allocateRestoredEntityId', 'retargetRestoredEntityId', 'bindViewToBoard', 'bindSavedBoardInPlace',
  'bindActiveBoardProjection', 'selectBoardProjection', 'saveCurrentAgendaState', 'finishAgendaClose', 'whoMayStayFirst', 'clearCanvasEntitiesForRestore', 'serializeDeskSnapshot', 'restoreDeskSession', 'activeBoardProjection',
  'getCodexThreadById', 'getActiveCodexThread', 'getCodexThreadDraft', 'toggleHUD', 'drawerFocusLock', 'openCodexThreadFromRailSearch', 'goToChatCard', 'onOpenVisualBrief', 'setResourceUtilizationBriefFeedback', 'openResourceUtilizationBrief', 'resolveResourceUtilizationUrl', 'resolveResourceUtilizationBriefUrl'];
const ICONS = between(source, '  const DESK_ICON_SHAPES = {', '  function deskIcon(');
const BRIEF_NAMES = between(source, '  const resourceUtilizationState = {', '  function resolveResourceUtilizationUrl(') + between(source, "  const RESOURCE_UTILIZATION_BRIEF_LABEL = '", '  function setResourceUtilizationBriefFeedback(');
const NATIVE_DOOR = between(source, '  onOpenVisualBrief.openNativeOntologyBrief = ', '  onOpenVisualBrief.openResourceBrief = ');
const CHOREOGRAPH = between(source, "    if (op === 'choreograph') {", "\n    return { ok: false, status: 400, error: `Unknown desk command op:");

const screens = new Map();
const screen = zone => screens.get(zone) || screens.set(zone, new Function('scope', `with (scope) { let cardSeq = 0, cardZ = 1, spatialStorylineInstance = null;\n${REAL.map(fn).join('\n')}\n${ICONS}\n${BRIEF_NAMES}\n${NATIVE_DOOR}\n${zone ? ZONE : ''}
    const command = (op, activeBoardId, safePayload) => { const enforceVpcBoardScope = () => null, stripProtoKeys = value => value;\n${CHOREOGRAPH}\n return null; };
    return { ${REAL.join(', ')}, command${zone ? `, bridgeDeskAuthoringPlusField, deskAuthoringPlusOn, storylineInsertStepFeedbackToChat, showBoardStoryline, presentNativeBriefWidgetBundle, openNativeOntologyBrief, storylineAuthorHoldsKeys, withoutNativeBriefMark, store: () => storylineStore` : ''} }; }`)).get(zone);

/** One Desk. on: what the bridge says (true, false, or null for nothing yet). zone: false leaves the new part out, as before it was there. */
function desk({ on = true, zone = true, prefs = new Map(), fetch = async () => assert.fail('no network') } = {}) {
  const { document, window } = page(), h = { document, window, prefs, notices: [], saves: 0, dirty: [], drafts: [], shown: [], camera: [], calls: [], warnings: [] };
  const layer = document.documentElement.appendChild(document.createElement('div')), viewport = document.documentElement.appendChild(document.createElement('div'));
  layer.id = 'egd-canvas-layer'; viewport.id = 'egd-canvas-viewport';
  const frames = new Map();
  const state = h.state = {
    boards: { projections: {}, activeProjectionId: null }, agenda: { activeAgendaId: 'agenda-default', activeTitle: '책상', dirtyReasons: [], dirtyRevision: 0 }, canvasGroups: [], surface: { mode: 'desk' }, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, zoom: 1, zoomTarget: 1,
    codex: { threads: [{ id: 'talk-1', messages: [] }], activeThreadId: 'talk-1', threadDrafts: {}, threadDraftRevisions: {}, chatProtocol: {} }, sourceRefs: { cardsByKey: {} },
    setCanvasPanTarget: pan => h.camera.push(pan), setCanvasViewportTarget: view => h.camera.push(view), visualBrief: { presentLocal: brief => { h.shown.push(brief); return { ok: true, legacy: true }; } },
    entityFrames: {
      listFrames: () => clone([...frames.values()]), getFrame: id => (frames.has(id) ? clone(frames.get(id)) : null), serialize: () => ({ version: 1, frames: clone([...frames.values()]) }), removeFrame: id => frames.delete(id), unbindCard() {}, syncAll() {},
      hydrate: saved => { frames.clear(); for (const frame of saved?.frames || []) frames.set(frame.frameId, clone(frame)); }, restoreFrame: frame => { frames.set(frame.frameId, clone(frame)); return { frame }; },
    },
  };
  state.codexBridge = { setDraft: (text, id) => { h.drafts.push([id, text]); state.codex.threadDrafts[id] = text; state.codex.threadDraftRevisions[id] = (state.codex.threadDraftRevisions[id] || 0) + 1; }, sendMessage: () => assert.fail('nothing is sent') };
  const own = {
    window, document, state, TAG: '[desk]', console: { ...console, warn: (...words) => h.warnings.push(words.join(' ')) }, Element: El, MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: undefined, Event: class { constructor(type, init) { Object.assign(this, { type }, init); } }, CustomEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } },
    BoardMembership, CanvasLayout, ChatState, NativeBriefBuilders, RecoveryState, SpatialTour, StorylineAuthor, SurfaceState, VisualWidgets, fetch: (url, how) => { h.calls.push(String(url).replace(/^http:\/\/[^/]+/, '')); return fetch(url, how); },
    jointDesk: null, bridgePortOverride: null, visualBriefHostInstance: { present: brief => { h.shown.push(brief); return { ok: true, legacy: true }; } },
    spawnDeskWindowShell(options) {
      const card = document.createElement('div'), part = (name, home) => { const node = home.appendChild(document.createElement('div')); node.className = name; return node; };
      card.id = options.id; card.className = `egd-canvas-card egd-desk-window ${options.className || ''}`; Object.assign(card.style, options.style);
      const header = part('egd-card-header egd-desk-window-titlebar', card), identity = part('egd-desk-window-identity', header), content = part(`egd-card-body egd-desk-window-body ${options.bodyClassName}`, card);
      layer.appendChild(card);
      return (card._deskWindowShell = { root: card, slots: { header, identity, content } });
    },
    boardNotice: text => { h.notices.push(text); }, boardDoneNotice: text => { h.notices.push(text); }, scheduleDeskSessionSave: () => { h.saves += 1; }, refreshDeskMinimap() {}, isCardFullscreen: card => state.cardFullscreen?.cardId === card?.id,
    safeViewportRect: () => ({ left: 0, top: 0, right: 1600, bottom: 1000, width: 1600, height: 1000 }), safeViewportWorldRect: () => ({ left: 0, top: 0, right: 1600, bottom: 1000 }), parsePxNumber: (value, other) => (Number.isFinite(parseFloat(value)) ? parseFloat(value) : other),
    revealPlacedCanvasCard() {}, syncDeskWindowState() {}, restoreCardHighlights() {}, revealOpenCanvasCard() {}, focusCanvasCard() {}, closeCanvasCard: card => { card.remove(); return true; }, setActiveEntity: card => { state.activeEntityId = card?.id || null; }, spawnMemoCard: () => assert.fail('no memo'), spawnCodexChatCard: () => { h.chatOpened = (h.chatOpened || 0) + 1; }, ZOOM_MIN: 0.1, ZOOM_MAX: 4,
    servicesRef: () => ({ prefs: { getStringPref: (key, other) => prefs.get(key) ?? other, setStringPref: (key, text) => prefs.set(key, text), prefHasUserValue: key => prefs.has(key), clearUserPref: key => prefs.delete(key) } }),
    refreshBoardRegion: projection => { const region = document.getElementById(projection.id) || layer.insertBefore(document.createElement('section'), layer.firstChild); region.id = region.dataset.projectionId = projection.id; return region; }, syncViewportAgendaRail() {}, syncDeskWindowBoardMetadata() {}, syncAllDeskWindowBoardMetadata() {}, syncRestoredMemoReferences() {}, memoCards: () => [], dismissBoardMembershipSuggestion() {}, applyBoardMembershipPatches() {}, markBoardMembershipDirty() {},
    unregisterSourceRefCard() {}, bindCardSourceRef() {}, registerSourceRefCard() {}, cleanSourceRef: value => value || null, restoreBoardGroups() {}, invalidateReviewContext() {}, syncBoardToStore: async () => null, currentViewportAgendaLabel: () => state.agenda.activeTitle, cardAnnotationField: () => ({}),
    coerceAgendaStore: () => (h.store ||= { agendas: {}, meta: {} }), writeAgendaStoreAndSync: store => { h.store = clone(store); return true; }, followBoardRename: () => false, markAgendaClosed: () => { state.agenda.dirty = false; }, markAgendaOpened() {}, closeAgendaCloseGuard() {}, currentBoardRestoreView: () => null, boardCloseRequests: new Set(), recentBoardProjectionIds: [],
    boardCloseActiveRevision: new WeakMap(), boardCloseSelectionRevision: new WeakMap(), boardCloseInFlight: new Map(), boardRestoreByClose: new WeakMap(), ErrorText: { extractErrorText: error => error?.stack || String(error) }, BoardLifecycle: { isBoardTrashed: () => false },
    canRestoreDeskSnapshotIdentity: () => true, normalizeChatRequestProjectDraft: thread => ({ ...thread }), chatBindingNonce: () => 1, MinimapLayout: { owningProjectionByView: () => new Map(), normalizeCollapsedIds: () => [] }, serializeShapeState: () => null, restoreShapeFromState: () => null, reopenClearChip() {},
    glideBegin: () => assert.fail('only the arranging actions let a card glide'),
    canvasAnswerBriefingModule: () => BriefingFlow, prefersReducedMotion: () => true, registerEscapeLayer() {}, applyPan() {}, zoomRailCardClearanceSync() {}, memoAnchorCandidates: () => [], cardLabelForViewportRail: card => card.id,
  };
  // What the Desk asks for and is not here is simply not there: `typeof` says so, and a call to it fails the test.
  const scope = new Proxy(own, { has: (_, key) => typeof key === 'string', get: (_, key) => (typeof key === 'symbol' ? undefined : key in own ? own[key] : globalThis[key]) });
  h.api = screen(zone)(scope);
  h.api.installCanvasPlacementOps(viewport, layer);
  document.documentElement.appendChild(h.api.buildCanvasDesignBar());
  h.api.installSpatialStoryline();
  h.bridge = value => h.api.bridgeDeskAuthoringPlusField?.({ capabilities: { deskAuthoringPlus: value } });
  if (on !== null) h.bridge(on);
  h.own = own;
  h.$ = id => document.querySelector(`[data-testid="${id}"]`); h.$$ = id => document.querySelectorAll(`[data-testid="${id}"]`);
  h.press = (node, detail = 1) => { assert.ok(node?.isConnected, 'it is on the page'); document.fire(node, 'pointerdown'); document.fire(node, 'mousedown', { detail }); if (node.localName === 'button' && !node.disabled) node.focus(); document.fire(node, 'mouseup'); if (node.isConnected && !node.disabled) document.fire(node, 'click', { detail }); };
  /** What the keyboard and a screen reader do: the place goes there, then one click that counts no press. */
  h.enter = node => { if (!node.disabled) node.focus(); document.fire(node, 'click'); };
  h.type = (node, text) => { node.focus(); node.value = text; document.fire(node, 'input'); };
  h.choose = (node, value) => { node.focus(); node.value = value; document.fire(node, 'change'); };
  h.key = (key, more = {}) => document.fire(document.activeElement, 'keydown', { key, ...more });
  h.widget = (spec, geometry) => { const card = h.api.spawnVisualWidgetCard({ ...(typeof spec === 'string' ? { widgetType: spec } : { spec }), ...(geometry ? { geometry } : {}) }); assert.ok(card, h.notices.at(-1)); return card; };
  h.bar = card => card.querySelector('[data-testid="widget-author-bar"]');
  h.control = (card, key) => h.bar(card).querySelector(`[data-author-key="${key}"]`) || assert.fail(`no ${key}`);
  h.open = card => { const more = h.bar(card).querySelector('[data-author-key="more"]'); if (more?.getAttribute('aria-expanded') === 'false') h.press(more); };
  h.size = card => [parseFloat(card.style.width), parseFloat(card.style.height)];
  h.frame = (frameId, cards, label = '묶음') => { frames.set(frameId, { frameId, subjectId: 'topic', label, cardIds: cards.map(card => card.id), bounds: { x: 0, y: 0, width: 400, height: 300 } }); };
  h.unfold = () => h.press(document.getElementById('egd-canvas-design-bar').lastElementChild);
  h.tools = () => document.getElementById('egd-canvas-design-bar').children.filter(node => node.localName === 'button' && !node.hidden).map(node => node.dataset.tool || 'toggle');
  h.steps = () => h.$$('storyline-author-step').map(node => node.querySelector('.egd-storyline-author-target').textContent);
  h.tour = () => state.spatialStoryline.getStoryline?.();
  h.save = (cards, id, title = id) => h.api.saveCurrentAgendaState({ memberIds: cards.map(card => card.id), agendaId: id, title });
  return h;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const COMPARE = { widgetType: 'compare', variant: 'side-by-side', title: '두 안 견주기', sides: [{ heading: '가 안', points: ['빠르다'] }, { heading: '나 안', points: ['싸다'] }] };
const ASK = { widgetType: 'approval', title: '메일 보내기', requestId: 'ask-1', actionType: 'send-email', summary: '세 명에게 보냅니다', status: 'pending' };
const storyOf = cards => ({ title: 'Agent 흐름', steps: cards.map(card => ({ targetId: card.id, zoom: 'micro' })) });

const FIVE = ['connector', 'highlight', 'frame', 'memo', 'widget'];
const SPOTS = [{ x: 60, y: 80, width: 420, height: 260 }, { x: 560, y: 80, width: 420, height: 260 }, { x: 60, y: 480, width: 420, height: 260 }];
const three = h => ['compare', 'chart', 'diagram'].map((type, i) => h.widget(type, SPOTS[i]));
const held = card => { const { updatedAt: _at, ...rest } = clone(card._widgetRecord); return rest; }; // without the time of the last drawing

// ---- off: nothing of it is there ----

test('off, and before the bridge has spoken, the Desk is the one without this part', async () => {
  const legacy = { ok: true, brief: { kind: 'resource-utilization', blocks: [] } };
  const run = async options => {
    const h = desk({ ...options, fetch: async () => ({ ok: true, json: async () => legacy }) });
    const cards = [...three(h), h.widget(ASK, { x: 560, y: 480, width: 420, height: 260 })];
    const bar = h.document.getElementById('egd-canvas-design-bar'), wide = h.tools();
    bar._setCompact(true);
    const folded = h.tools();
    h.unfold();
    const unfolded = h.tools();
    bar._setCompact(false);
    const choreographed = h.api.command('choreograph', 'agenda-default', { id: 'story-1', ...storyOf(cards.slice(0, 2)) });
    assert.equal(choreographed.ok, true);
    const board = h.save(cards.slice(0, 2), 'board-1'), again = (h.save([], 'none'), h.api.saveCurrentAgendaState({}));
    assert.deepEqual([board, again, h.api.serializeDeskSnapshot()].map(record => Object.hasOwn(record, 'storylines')), [false, false, false]);
    const brief = await h.api.openResourceUtilizationBrief();
    h.api.onOpenVisualBrief({ kind: 'concept-explain', blocks: [] });
    assert.equal(h.api.onOpenVisualBrief.openNativeOntologyBrief({ mode: 'overview', legacyBrief: () => assert.fail('the older way is the caller\'s') }).ok, false);
    return { wide, folded, unfolded, brief, calls: h.calls, shown: h.shown, cards: cards.flatMap(card => card.outline()), codex: Object.keys(h.state.codex), prefs: [...h.prefs.keys()], popover: nameOf(h.$('storyline-author-popover')), warnings: h.warnings, hud: h.document.getElementById('egd-storyline-hud')?.outline() };
  };
  const without = await run({ zone: false, on: null });
  assert.deepEqual(without.wide, FIVE);
  assert.deepEqual(without.folded, ['toggle']);
  assert.deepEqual(without.unfolded, [...FIVE, 'toggle']);
  assert.deepEqual(without.calls, ['/v1/resource-utilization/brief']);
  assert.deepEqual([without.prefs, without.popover, without.warnings], [[], null, []]);
  assert.deepEqual(await run({ on: null }), without);
  assert.deepEqual(await run({ on: false }), without);
});

test('the answer of the bridge may come late or change: open cards and tools follow, an approval never does', () => {
  const h = desk({ on: null }), cards = three(h), ask = h.widget(ASK, { x: 560, y: 480, width: 420, height: 260 });
  const plain = cards.flatMap(card => card.outline()), sizes = cards.map(h.size), keys = Object.keys(h.state.codex);
  assert.equal(h.$$('widget-author-bar').length, 0);
  assert.deepEqual(h.bridge(true), {}, 'nothing is added to the chat state');
  assert.equal(h.api.deskAuthoringPlusOn(), true);
  assert.equal(h.state.deskAuthoringPlusUi, true);
  assert.deepEqual(h.tools(), [...FIVE, 'storyline']);
  for (const card of cards) {
    const content = card._deskWindowShell.slots.content, bar = h.bar(card);
    same(content.firstChild, bar, 'above the drawing');
    assert.equal(bar.getAttribute('role'), 'toolbar');
    same(bar.closest('.egd-widget-body'), null, 'and not in it');
    assert.equal(content.children.length, 2);
  }
  same(h.bar(ask), null, 'an approval is answered, not rearranged');
  const bars = namesOf(h.$$('widget-author-bar'));
  h.bridge(true);
  assert.deepEqual(namesOf(h.$$('widget-author-bar')), bars, 'the same answer again draws nothing');
  h.api.bridgeDeskAuthoringPlusField({});
  assert.equal(h.api.deskAuthoringPlusOn(), true, 'a state without the answer says nothing');
  h.press(h.$('design-tool-storyline'));
  assert.ok(h.$('storyline-author-popover'));
  h.bridge(false);
  assert.deepEqual(cards.flatMap(card => card.outline()), plain);
  assert.deepEqual([namesOf(h.$$('widget-author-bar')), nameOf(h.$('storyline-author-popover')), h.tools(), Object.keys(h.state.codex)], [[], null, FIVE, keys]);
  assert.deepEqual(cards.map(h.size), sizes);
  assert.deepEqual([h.saves, h.state.agenda.dirtyReasons, h.warnings], [0, [], []], 'and nothing was changed by it');
});

test('a card shared with others has no bar, and a tool bar that is folded hides the storyline tool with the rest', () => {
  const h = desk(), [card] = three(h), bar = h.document.getElementById('egd-canvas-design-bar');
  card.dataset.jointManaged = 'true';
  card._syncWidgetAuthorBar();
  same(h.bar(card), null);
  bar._setCompact(true);
  assert.deepEqual(h.tools(), ['toggle']);
  h.unfold();
  assert.deepEqual(h.tools(), [...FIVE, 'storyline', 'toggle']);
  h.unfold();
  assert.deepEqual(h.tools(), ['toggle']);
  bar._setCompact(false);
  assert.deepEqual(h.tools(), [...FIVE, 'storyline']);
});

// ---- the shape of a widget card ----

test('every button and every shape: one press is one undo step that brings back the words and the size', () => {
  const pressed = new Set();
  for (const type of ['compare', 'chart', 'diagram']) {
    for (const { id: variant } of VisualWidgets.listVisualWidgetVariants(type)) {
      const h = desk(), card = h.widget(type, SPOTS[0]), select = h.control(card, 'variant');
      assert.equal(select.dataset.testid, 'widget-variant-select');
      assert.deepEqual(select.children.map(option => option.value), VisualWidgets.listVisualWidgetVariants(type).map(each => each.id));
      if (select.value !== variant) h.choose(select, variant);
      assert.equal(card._widgetRecord.variant, variant);
      h.open(card);
      const names = h.bar(card).querySelectorAll('button').map(button => button.dataset.authorKey).filter(name => name !== 'more');
      assert.ok(names.length >= 2, `${type} ${variant}`);
      const pressEach = () => {
        for (const name of names) {
          const button = h.control(card, name), was = held(card), size = h.size(card), last = h.state.canvasLayoutHistory.top()?.token;
          h.saves = 0;
          if (button.getAttribute('aria-disabled') === 'true') {
            assert.equal(button.disabled, false);
            assert.match(button.getAttribute('title'), /필요합니다|이미 있습니다|최대/);
            h.press(button);
            assert.deepEqual([held(card), h.size(card), h.saves, h.notices.at(-1), h.state.canvasLayoutHistory.top()?.token], [was, size, 0, h.control(card, name).getAttribute('title'), last], `${variant} ${name}: cannot, and says why`);
            continue;
          }
          h.press(button);
          pressed.add(name);
          const now = held(card), grown = h.size(card);
          assert.notDeepEqual(now, was, `${variant} ${name}`);
          assert.ok(VisualWidgets.validateVisualWidgetSpec(card._widgetRecord).ok);
          assert.ok(grown[0] >= size[0] && grown[1] >= size[1], 'never smaller');
          assert.ok(h.saves > 0);
          same(h.document.activeElement,h.bar(card).querySelector(`[data-author-key="${name}"]`) || h.control(card, 'variant'), `${name}: the keyboard stays there`);
          h.key('z', { metaKey: true });
          assert.deepEqual([held(card), h.size(card)], [was, size], `${variant} ${name}: one undo`);
          h.state.redoCanvasLayout();
          assert.deepEqual([held(card), h.size(card)], [now, grown], `${variant} ${name}: and again`);
          h.state.undoCanvasLayout();
          assert.deepEqual([held(card), h.size(card)], [was, size]);
        }
      };
      pressEach();
      for (const name of names.filter(each => each.startsWith('add-'))) h.press(h.control(card, name));
      pressEach();
      assert.deepEqual(h.warnings, []);
    }
  }
  assert.deepEqual([...pressed].sort(), ['add-chip', 'add-column', 'add-edge', 'add-item', 'add-layer', 'add-node', 'add-node-after', 'add-row', 'remove-chip', 'remove-column', 'remove-edge', 'remove-item', 'remove-layer', 'remove-node', 'remove-row', 'step-status']);
});

test('another shape: the words come along, what could not says so, and one undo brings the first shape back', () => {
  const h = desk(), card = h.widget(COMPARE, SPOTS[0]), was = held(card), size = h.size(card);
  h.choose(h.control(card, 'variant'), 'matrix');
  assert.equal(card._widgetRecord.variant, 'matrix');
  for (const word of ['가 안', '나 안', '빠르다', '싸다']) assert.ok(JSON.stringify(card._widgetRecord).includes(word), word);
  same(h.document.activeElement,h.control(card, 'variant'), 'the keyboard stays on the choice');
  h.key('z', { metaKey: true });
  assert.deepEqual([held(card), h.size(card)], [was, size]);
  const flow = h.widget({ widgetType: 'diagram', variant: 'flow', title: '배포', nodes: [{ id: 'a', label: '검토' }, { id: 'b', label: '배포' }, { id: 'c', label: '되돌림' }], edges: [{ from: 'a', to: 'b', label: '통과' }, { from: 'a', to: 'c', label: '실패' }] }, SPOTS[1]);
  h.choose(h.control(flow, 'variant'), 'timeline');
  assert.match(h.notices.at(-1), /옮기지 못한 내용/);
  h.key('z', { metaKey: true });
  assert.equal(flow._widgetRecord.edges.length, 2);
});

test('a card grows for a new shape and is never made smaller; folded, full screen and in the side panel it keeps its size', () => {
  const h = desk(), card = h.widget(COMPARE, { x: 60, y: 80, width: 320, height: 180 });
  h.press(h.control(card, 'add-column'));
  assert.ok(h.size(card)[0] > 320 && h.size(card)[1] > 180);
  const wide = h.widget(COMPARE, { x: 60, y: 480, width: 1400, height: 900 });
  h.press(h.control(wide, 'add-column'));
  h.choose(h.control(wide, 'variant'), 'quadrant');
  assert.deepEqual(h.size(wide), [1400, 900]);
  for (const mode of ['folded', 'full', 'side']) {
    const each = h.widget(COMPARE, { x: 60, y: 80, width: 320, height: 180 });
    if (mode === 'folded') each.classList.add('egd-card-collapsed');
    if (mode === 'full') h.state.cardFullscreen = { cardId: each.id };
    if (mode === 'side') { each.classList.add('egd-side-dock-card'); each._sideDockSnapshot = { x: 60 }; }
    h.press(h.control(each, 'add-column'));
    assert.deepEqual([each._widgetRecord.sides.length, h.size(each)], [3, [320, 180]], mode);
    h.state.cardFullscreen = null;
  }
});

test('the measured quadrant minimum follows the bar, drawing and width, never the previous minimum or saved height', () => {
  for (const width of [340, 480]) {
    const h = desk(), observing = new Set();
    h.own.ResizeObserver = class {
      constructor(run) { this.run = run; }
      observe() { observing.add(this); }
      disconnect() { observing.delete(this); }
    };
    const card = h.widget(COMPARE, { x: 70, y: 90, width: 480, height: 354 });
    const beside = h.widget('chart', SPOTS[1]);
    h.choose(h.control(card, 'variant'), 'quadrant');
    const { content } = card._deskWindowShell.slots;
    const cleanups = new Set();
    card._deskWindowShell.registerCleanup = run => { cleanups.add(run); return () => cleanups.delete(run); };
    const drawing = card.querySelector('.egd-widget-body'), svg = drawing.querySelector('.egd-widget-quadrant-svg');
    svg.viewBox = { baseVal: { width: 360 } };
    const labels = svg.querySelectorAll('text');
    assert.ok(labels.length >= 8);
    h.window.getComputedStyle = node => node === content ? { paddingTop: '11px', paddingBottom: '11px' } : { marginTop: '10px' };
    const minimum = () => parseFloat(card.style.getPropertyValue('--egdv-author-quadrant-min'));
    const measure = (barHeight, plotHeight) => {
      h.bar(card).box = { width: width - 30, height: barHeight };
      drawing.box = { width: width - 30, height: plotHeight };
      content.clientHeight = card.offsetHeight - 39;
      assert.equal(observing.size, 1);
      const before = h.window.frames.length;
      for (const watch of observing) watch.run();
      assert.equal(h.window.frames.length, before + 1);
      h.window.frames.pop()();
      const expected = 39 + 22 + barHeight + 10 + plotHeight;
      assert.equal(minimum(), expected);
      card.box = { width, height: Math.max(expected, parseFloat(card.style.height)) };
      assert.ok(labels.every(label => parseFloat(label.style.fontSize) * (width - 30) / 360 >= 11));
    };
    h.api.applyPersistentEntityGeometry(card, { width, height: 354 });
    const before = [card, beside].map(node => h.api.serializeCardState(node).geometry);
    const token = h.state.canvasLayoutHistory.top().token, saves = h.saves;
    for (let pass = 0; pass < 3; pass += 1) {
      h.open(card);
      const coords = h.control(card, 'point-x').parentElement.parentElement;
      assert.deepEqual(coords.children.map(node => node.textContent), ['가로', '세로', '- 항목']);
      same(h.control(card, 'point-y').parentElement.parentElement, coords);
      measure(width === 340 ? 94 : 64, width === 340 ? 190 : 275);
      measure(width === 340 ? 94 : 64, width === 340 ? 216 : 301); // e.g. a subtitle
      h.press(h.control(card, 'more'));
      measure(34, width === 340 ? 190 : 275);
      assert.deepEqual([card, beside].map(node => h.api.serializeCardState(node).geometry), before);
    }
    assert.deepEqual([h.saves, h.state.canvasLayoutHistory.top().token], [saves, token]);
    h.api.applyPersistentEntityGeometry(card, { height: 670 });
    h.open(card);
    measure(94, 278);
    assert.equal(h.api.serializeCardState(card).geometry.height, 670);
    const next = desk();
    assert.equal(next.api.restoreDeskSession(clone(h.api.serializeDeskSnapshot())), true);
    const restored = next.document.querySelector('[data-widget-variant="quadrant"]');
    assert.deepEqual(next.size(restored), [width, 670]);
    h.bridge(false);
    assert.deepEqual([card.hasAttribute('data-egd-author-quadrant'), Number.isNaN(minimum()), observing.size], [false, true, 0]);
    assert.ok(labels.every(label => label.style.fontSize === '11px'));
    assert.equal(cleanups.size, 0);
    h.bridge(true);
    assert.equal(cleanups.size, 1);
    for (const cleanup of cleanups) cleanup();
    assert.equal(observing.size, 0);
  }
});

test('quadrant resize notifications only schedule one frame, using the last drag width and skipping unchanged writes', () => {
  const h = desk(), card = h.widget(COMPARE, SPOTS[0]);
  h.choose(h.control(card, 'variant'), 'quadrant');
  const { content } = card._deskWindowShell.slots, drawing = content.querySelector('.egd-widget-body');
  const svg = drawing.querySelector('.egd-widget-quadrant-svg'), label = svg.querySelector('text');
  svg.viewBox = { baseVal: { width: 360 } };
  content.clientHeight = card.offsetHeight - 39;
  drawing.box = { width: 310, height: 190 };
  const frames = new Map(), cancelled = [];
  let id = 0, watch, reads = 0, writes = 0, font = label.style.fontSize;
  h.window.requestAnimationFrame = run => { frames.set(id, run); return id++; };
  h.window.cancelAnimationFrame = key => { cancelled.push(key); frames.delete(key); };
  h.own.ResizeObserver = class { constructor(run) { watch = run; } observe() {} disconnect() {} };
  h.window.getComputedStyle = node => {
    if (node === drawing) reads += 1;
    return node === content ? { paddingTop: '11px', paddingBottom: '11px' } : { marginTop: '10px' };
  };
  const key = '--egdv-author-quadrant-min', minimum = () => card.style.getPropertyValue(key);
  const set = card.style.setProperty.bind(card.style);
  card.style.setProperty = (name, value) => { if (name === key) writes += 1; set(name, value); };
  Object.defineProperty(label.style, 'fontSize', { get: () => font, set: value => { writes += 1; font = value; } });
  const height = (bar, plot) => `${39 + 22 + bar + 10 + plot}px`;
  card._syncWidgetAuthorBar();
  assert.deepEqual([minimum(), font, frames.size], [height(0, 190), '13px', 0], 'the first fit is synchronous even before notifications');
  h.bar(card).box = { width: 450, height: 64 };
  const flush = () => {
    assert.equal(frames.size, 1);
    const [run] = frames.values();
    frames.clear();
    run();
  };
  reads = writes = 0;
  for (const width of [320, 360, 400, 440]) {
    drawing.box = { width, height: Math.ceil(width * 220 / 360) };
    watch();
  }
  assert.deepEqual([reads, writes, frames.size], [0, 0, 1], 'nothing measured or changed during ResizeObserver delivery, even with frame id zero');
  drawing.box = { width: 450, height: 275 };
  flush();
  assert.deepEqual([reads, writes, minimum(), font], [1, 2, height(64, 275), '11px']);
  watch();
  flush();
  assert.deepEqual([reads, writes, frames.size], [2, 2, 0], 'a notification caused by the fit makes no further change');

  // Even if a cancelled frame was already handed to the browser, it cannot write
  // to the next toolbar or revive the old one after the feature goes away.
  for (const action of ['replace', 'off', 'cleanup']) {
    let cleanup;
    card._deskWindowShell.registerCleanup = fn => { cleanup = fn; return () => {}; };
    card._syncWidgetAuthorBar();
    const old = watch;
    old();
    const [[ticket, late]] = frames;
    if (action === 'replace') card._syncWidgetAuthorBar();
    else if (action === 'off') h.bridge(false);
    else cleanup();
    assert.equal(cancelled.at(-1), ticket, action);
    assert.equal(frames.has(ticket), false);
    const before = [reads, writes, minimum(), font, frames.size];
    drawing.box = { width: 300, height: drawing.box.height + 100 };
    old();
    late();
    assert.deepEqual([reads, writes, minimum(), font, frames.size], before, action);
    if (action !== 'replace') assert.deepEqual([minimum(), font], ['', '11px']);
    if (action === 'off') h.bridge(true);
  }
});

test('a line in the bar: Enter or leaving it keeps the words, Escape gives them back, a Korean letter is finished first', async () => {
  const h = desk(), card = h.widget('chart', SPOTS[0]);
  if (card._widgetRecord.variant !== 'bar') h.choose(h.control(card, 'variant'), 'bar');
  const unit = () => h.control(card, 'unit'), before = card._widgetRecord.unit || '';
  h.type(unit(), '건');
  h.document.fire(unit(), 'compositionstart');
  h.key('Enter', { isComposing: true, keyCode: 229 });
  assert.equal(card._widgetRecord.unit || '', before, 'still writing the letter');
  h.document.fire(unit(), 'compositionend');
  h.key('Enter');
  assert.equal(card._widgetRecord.unit || '', before, 'this Enter ended the letter');
  let outside = 0;
  h.window.addEventListener('keydown', () => { outside += 1; });
  h.key('z');
  h.key('Delete');
  assert.equal(outside, 0, 'what is typed here is not a shortcut of the Desk');
  h.key('z', { metaKey: true });
  assert.equal(unit().value, '건', 'a line being written has its own undo');
  await new Promise(resolve => setTimeout(resolve, 70));
  h.key('Enter');
  assert.equal(card._widgetRecord.unit, '건');
  same(h.document.activeElement,unit(), 'the drawing leaves the keyboard on the line');
  h.key('z', { metaKey: true });
  assert.equal(card._widgetRecord.unit || '', before);
  h.type(unit(), '명');
  h.key('Escape');
  assert.equal(unit().value, before);
  h.type(unit(), '원');
  h.document.body.focus();
  await settle();
  assert.equal(card._widgetRecord.unit, '원');
});

test('a press on a button right after writing keeps both, each as its own undo step', async () => {
  const h = desk(), card = h.widget({ widgetType: 'compare', variant: 'quadrant', title: '자리', points: [{ label: '하나', x: 20, y: 30 }, { label: '둘', x: 60, y: 70 }] }, SPOTS[0]);
  h.open(card);
  assert.equal(h.control(card, 'point').value, '1');
  h.type(h.control(card, 'point-label'), '두 번째');
  h.press(h.control(card, 'add-item'));
  await settle();
  assert.deepEqual(card._widgetRecord.points.map(point => point.label).slice(0, 2), ['하나', '두 번째']);
  assert.equal(card._widgetRecord.points.length, 3);
  h.state.undoCanvasLayout();
  h.state.undoCanvasLayout();
  assert.deepEqual(card._widgetRecord.points.map(point => point.label), ['하나', '둘']);
  h.type(h.control(card, 'point-x'), '140');
  h.key('Enter');
  const x = card._widgetRecord.points[1].x;
  assert.ok(x >= 0 && x <= 100);
  assert.equal(h.control(card, 'point-x').value, String(x), 'a number that was not taken as written shows what the card holds');
});

const POINTS = { widgetType: 'compare', variant: 'quadrant', title: '자리', points: [{ label: '하나', x: 10, y: 20 }, { label: '둘', x: 40, y: 50 }, { label: '셋', x: 70, y: 80 }] };
const pointsOf = card => card._widgetRecord.points.map(({ label, x, y }) => [label, x, y]);

test('a point taken away right after its line was written takes the line with it: the next one stays as it was', async () => {
  for (const [key, words] of [['point-label', '다른 이름'], ['point-x', '99'], ['point-y', '99']]) {
    for (const index of [0, 1, 2]) {
      const h = desk(), card = h.widget(POINTS, SPOTS[0]), was = pointsOf(card);
      h.open(card);
      h.choose(h.control(card, 'point'), String(index));
      h.type(h.control(card, key), words);
      h.press(h.control(card, 'remove-item'));
      await settle();
      assert.deepEqual([pointsOf(card), h.notices], [was.filter((_, i) => i !== index), []], `${key} of ${index}`);
      h.state.undoCanvasLayout();
      assert.deepEqual(pointsOf(card), was, 'one undo step');
    }
  }
  const h = desk(), card = h.widget({ ...POINTS, points: POINTS.points.slice(0, 1) }, SPOTS[0]);
  h.open(card);
  h.type(h.control(card, 'point-label'), '남은 하나');
  h.press(h.control(card, 'remove-item'));
  await settle();
  assert.deepEqual([pointsOf(card), h.notices.length], [[['남은 하나', 10, 20]], 1], 'the last one is not taken away, and then the words count');
});

test('a line is kept before another point or another shape is chosen, and the keyboard goes on to the next line', async () => {
  const h = desk(), card = h.widget(POINTS, SPOTS[0]), pick = (key, value) => { h.document.fire(h.control(card, key), 'mousedown'); h.choose(h.control(card, key), value); };
  h.open(card);
  h.type(h.control(card, 'point-label'), '셋 고침');
  h.control(card, 'point-x').focus();
  assert.deepEqual([pointsOf(card)[2][0], h.document.activeElement.dataset.authorKey], ['셋 고침', 'point-x']);
  h.type(h.control(card, 'point-x'), '71');
  pick('point', '0');
  h.document.fire(card, 'mouseup');
  await settle();
  assert.deepEqual([pointsOf(card).map(([, x]) => x), h.control(card, 'point').value], [[10, 40, 71], '0']);
  h.type(h.control(card, 'point-label'), '하나 고침');
  pick('variant', 'matrix');
  h.document.fire(card, 'mouseup');
  await settle();
  assert.equal(card._widgetRecord.variant, 'matrix');
  assert.ok(JSON.stringify(card._widgetRecord).includes('하나 고침'));
  h.state.undoCanvasLayout();
  assert.equal(pointsOf(card)[0][0], '하나 고침', 'the line and the shape are a step each');
  assert.deepEqual(h.warnings, []);
});

test('in the side panel a change is taken back and made again like on the Desk, and the card stays there with its size', async () => {
  let answer = await resources();
  const h = desk({ fetch: async () => ({ ok: true, json: async () => clone(answer) }) }), card = h.widget(COMPARE, SPOTS[0]);
  const pin = each => { each.classList.add('egd-side-dock-card'); each._sideDockSnapshot = { x: 60 }; };
  pin(card);
  const was = held(card), size = h.size(card);
  h.press(h.control(card, 'add-column'));
  const now = held(card);
  assert.equal(now.sides.length, 3);
  h.key('z', { metaKey: true });
  assert.deepEqual(held(card), was);
  h.state.redoCanvasLayout();
  assert.deepEqual([held(card), h.size(card), card.classList.contains('egd-side-dock-card'), Boolean(card._sideDockSnapshot)], [now, size, true, true]);

  await h.api.openResourceUtilizationBrief();
  const summary = cardsOf(h)[1], words = held(summary), place = rect(summary);
  pin(summary);
  answer = await resources({ cpuPct: 91, memUsedRatio: 0.95 });
  assert.equal((await h.api.openResourceUtilizationBrief()).created, 0);
  const renewed = held(summary);
  assert.notDeepEqual(renewed, words);
  h.state.undoCanvasLayout();
  assert.deepEqual([held(summary), rect(summary)], [words, place]);
  h.state.redoCanvasLayout();
  assert.deepEqual([held(summary), rect(summary), cardsOf(h).length], [renewed, place, 3]);
  cardsOf(h)[2].remove();
  answer = await resources();
  assert.equal((await h.api.openResourceUtilizationBrief()).created, 1);
  assert.ok(rect(cardsOf(h)[2]).x < 1600, 'its other half finds a spot on the Desk, not beside the panel');
});

test('branches of a flow: two steps are joined with a word, and only the chosen one is taken away', () => {
  const h = desk(), card = h.widget({ widgetType: 'diagram', variant: 'flow', title: '배포', nodes: [{ id: 'a', label: '검토' }, { id: 'b', label: '배포' }, { id: 'c', label: '되돌림' }], edges: [{ from: 'a', to: 'b', label: '통과' }] }, SPOTS[0]);
  h.open(card);
  h.choose(h.control(card, 'from'), 'a');
  h.choose(h.control(card, 'to'), 'c');
  h.choose(h.control(card, 'to'), 'b');
  assert.equal(h.control(card, 'add-edge').getAttribute('aria-disabled'), null, 'joined again without a word');
  h.type(h.control(card, 'edge-label'), '통과');
  assert.equal(h.control(card, 'add-edge').getAttribute('aria-disabled'), 'true', 'the button follows what is being written');
  h.choose(h.control(card, 'to'), 'c');
  h.type(h.control(card, 'edge-label'), '실패');
  h.press(h.control(card, 'add-edge'));
  assert.deepEqual(card._widgetRecord.edges.map(({ from, to, label }) => [from, to, label]), [['a', 'b', '통과'], ['a', 'c', '실패']]);
  assert.equal(h.control(card, 'edge-label').value, '', 'the word was used');
  h.type(h.control(card, 'edge-label'), '실패');
  h.press(h.control(card, 'add-edge'));
  assert.equal(card._widgetRecord.edges.length, 2, 'the same join a second time is refused');
  assert.match(h.notices.at(-1), /같은 연결/);
  h.choose(h.control(card, 'edge'), '0');
  h.press(h.control(card, 'remove-edge'));
  assert.deepEqual(card._widgetRecord.edges.map(edge => edge.label), ['실패']);
});

// ---- a storyline made by hand ----

function author(h) { h.press(h.$('design-tool-storyline')); return h.$('storyline-author-popover'); }
function make(h, targets, title) {
  if (!h.$('storyline-author-popover')) author(h);
  h.press(h.$('storyline-author-new'));
  h.press(h.$('storyline-author-pick'));
  for (const target of targets) h.press(target);
  h.key('Escape');
  h.type(h.$('storyline-author-title'), title);
  h.press(h.$('storyline-author-save'));
  assert.equal(h.$('storyline-author-status').textContent, '저장했습니다.');
}

test('cards and frames are picked on the Desk: private and sign-in cards are refused, and a press does nothing else to a card', () => {
  const h = desk(), [a, b, c] = three(h), reached = [];
  h.frame('frame-1', [a, b], '검토 묶음');
  const frames = h.document.documentElement.appendChild(h.document.createElement('div')), frame = frames.appendChild(h.document.createElement('div'));
  frames.id = 'egd-entity-frames-layer'; frame.className = 'egd-entity-frame'; frame.setAttribute('data-frame-id', 'frame-1');
  const popover = author(h);
  assert.equal(popover.id, 'egd-storyline-author-popover');
  assert.equal(h.$('design-tool-storyline').getAttribute('aria-pressed'), 'true');
  for (const card of [a, b, c]) for (const type of ['pointerdown', 'mousedown', 'click']) card.addEventListener(type, () => reached.push(type));
  b.dataset.private = 'true';
  c.dataset.codexRole = 'auth';
  const root = h.document.documentElement;
  assert.equal(root.hasAttribute('data-egd-storyline-pick'), false);
  h.press(h.$('storyline-author-pick'));
  assert.equal(root.hasAttribute('data-egd-storyline-pick'), true);
  assert.equal(h.api.storylineAuthorHoldsKeys(), true);
  h.press(b);
  assert.match(h.$('storyline-author-status').textContent, /비공개 카드와 로그인 카드/);
  h.press(c);
  h.press(frame);
  assert.match(h.$('storyline-author-status').textContent, /비공개 카드나 로그인 카드가 든 묶음/, 'a frame is as private as the cards in it');
  assert.deepEqual(h.steps(), []);
  h.frame('frame-1', [a], '검토 묶음');
  h.press(a.querySelector('.egd-widget-body'));
  h.press(frame);
  assert.deepEqual(h.steps(), ['두 안 견주기', '검토 묶음'].map((name, i) => (i ? name : a._widgetRecord.title)));
  assert.deepEqual(h.$$('storyline-author-step-zoom').map(select => select.value), ['micro', 'meso']);
  assert.deepEqual(reached, [], 'the cards were not selected, dragged or typed in');
  h.key('Escape');
  assert.equal(root.hasAttribute('data-egd-storyline-pick'), false);
  assert.ok(h.$('storyline-author-popover'), 'Escape ends the picking only');
  h.press(a);
  assert.deepEqual(reached, ['pointerdown', 'mousedown', 'click'], 'a press is a press again');
  h.$('storyline-author-pick').focus();
  h.key('Escape');
  same(h.$('storyline-author-popover'), null);
  same(h.document.activeElement,h.$('design-tool-storyline'));
  a.dataset.private = 'true';
  author(h);
  assert.deepEqual(h.steps(), ['비공개 카드', '비공개 묶음'], 'a card made private later is not named either');
  assert.deepEqual(h.warnings, []);
});

test('the window made smaller: the editor stays beside its tools, and no card, camera or saved state is touched by it', () => {
  const h = desk(), cards = three(h), watching = new Set();
  h.own.ResizeObserver = class { constructor(run) { this.run = run; this.nodes = []; } observe(node) { this.nodes.push(node); watching.add(this); } disconnect() { watching.delete(this); } };
  const listeners = h.window.listeners.filter(each => each.type === 'resize').length;
  author(h);
  const popover = h.$('storyline-author-popover'), before = [cards.map(h.size), cards.map(card => [card.style.left, card.style.top]), h.saves, h.camera.length, h.dirty.length];
  popover.box = { left: 0, top: 0, width: 400, height: 300 };
  h.document.getElementById('egd-canvas-design-bar').box = { left: 700, top: 500, width: 40, height: 260 };
  Object.assign(h.window, { innerWidth: 800, innerHeight: 800 });
  assert.equal(watching.size, 1);
  for (const each of watching) each.run();
  assert.deepEqual([popover.style.left, popover.style.top], ['290px', '460px']);
  assert.deepEqual([cards.map(h.size), cards.map(card => [card.style.left, card.style.top]), h.saves, h.camera.length, h.dirty.length], before);
  assert.equal(h.window.listeners.filter(each => each.type === 'resize').length, listeners);
  h.key('Escape');
  assert.equal(watching.size, 0, 'closed, it watches nothing');
});

test('editing hides a ready HUD and restores it, while all controls remain live beside the resized editor during play', () => {
  for (const title of ['2026년 4분기 동부항만 제어반 납품 일정 및 협력사 단가 협의 최종 검토', '긴 제목과 설명 '.repeat(8).trim()]) {
    const h = desk(), cards = three(h), steps = Array.from({ length: 12 }, (_, i) => ({ targetId: cards[i % 3].id }));
    let resize;
    h.own.ResizeObserver = class { constructor(run) { resize = run; } observe() {} disconnect() {} };
    assert.ok(h.api.command('choreograph', 'agenda-default', { title, steps }).ok);
    const hud = h.$('storyline-hud'), root = h.document.documentElement;
    assert.equal(hud.hidden, false);
    author(h);
    assert.equal(hud.hidden, true);
    assert.equal(h.$$('storyline-author-step').length, 12);
    for (const key of ['storyline-author-title', 'storyline-author-select']) {
      h.document.fire(h.$(key), 'mouseenter');
      assert.equal(h.document.querySelector('.egd-storyline-full-title').textContent, title);
      h.document.fire(h.$(key), 'mouseleave');
      same(h.document.querySelector('.egd-storyline-full-title'), null);
    }
    h.press(h.$('storyline-author-close'));
    assert.equal(hud.hidden, false);
    assert.ok(h.state.spatialStoryline.start(9));
    const editor = author(h);
    assert.equal(h.state.spatialStoryline.isPlaying(), true, 'even the pointer press on the opener keeps the tour running');
    h.press(h.$('storyline-author-title'));
    h.document.fire(h.$('storyline-author-steps'), 'wheel');
    editor.box = { width: 348, height: 560 };
    for (const [width, height] of [[1440, 900], [1280, 720], [1040, 690], [1280, 720]]) {
      Object.assign(h.window, { innerWidth: width, innerHeight: height });
      h.document.getElementById('egd-canvas-design-bar').box = { left: width - 387, top: height - 58, width: 373, height: 44 };
      resize();
      const center = parseFloat(root.style.getPropertyValue('--egdv-author-hud-center'));
      const room = parseFloat(root.style.getPropertyValue('--egdv-author-hud-room'));
      assert.ok(room >= 460 && center + room / 2 + 12 <= parseFloat(editor.style.left));
      assert.equal(hud.hidden, false);
      assert.deepEqual(hud.querySelectorAll('button').map(node => node.textContent), ['이전', '다음', '잠시 멈춤', '의견 남기기', '닫기']);
    }
    h.press(h.$('storyline-next'));
    assert.equal(h.state.spatialStoryline.getStepIndex(), 10);
    h.press(h.$('storyline-prev'));
    assert.equal(h.state.spatialStoryline.getStepIndex(), 9);
    h.press(h.$('storyline-stop'));
    assert.equal(hud.hidden, true);
    h.press(h.$('storyline-author-close'));
    assert.deepEqual([hud.hidden, root.hasAttribute('data-egd-storyline-editor'), root.style.getPropertyValue('--egdv-author-hud-room')], [false, false, '']);
    assert.equal(h.$('storyline-hud-caption').textContent, title);
  }
});

test('one press is one step, also the second of a double click; the keyboard chooses from a list, and another tool ends the picking', () => {
  const h = desk(), [a, b, c] = three(h), nowhere = h.document.documentElement;
  b.dataset.private = 'true';
  h.frame('frame-1', [a, c], '공개 묶음');
  h.frame('frame-2', [a, b], '비공개가 든 묶음');
  author(h);
  same(h.$('storyline-author-target'), null, 'the list is there only while one is being picked');
  h.enter(h.$('storyline-author-pick'));
  h.press(a);
  h.press(a, 2);
  assert.equal(h.steps().length, 1);
  h.document.fire(c, 'click');
  assert.deepEqual(h.steps(), [a, c].map(card => card._widgetRecord.title), 'a click without a press, as a screen reader sends it');
  const list = h.$('storyline-author-target');
  assert.deepEqual(list.children.map(option => option.textContent), ['묶음: 공개 묶음', a._widgetRecord.title, c._widgetRecord.title], 'what may not be a step is not in the list');
  h.choose(list, '0');
  h.enter(h.$('storyline-author-add-target'));
  assert.deepEqual([h.steps().length, h.steps()[2]], [3, '공개 묶음']);
  same(h.document.activeElement, h.$('storyline-author-add-target'), 'ready for the next one');
  h.key('Escape');
  same(h.$('storyline-author-target'), null);

  const picking = () => nowhere.hasAttribute('data-egd-storyline-pick');
  h.press(h.$('storyline-author-pick'));
  h.press(h.$('design-tool-connector'));
  assert.equal(picking(), false, 'another tool');
  h.press(h.$('storyline-author-pick'));
  h.state.activeTool = 'highlight';
  h.press(a);
  assert.deepEqual([picking(), h.steps().length], [false, 3], 'the tool that was taken up gets the press');
});

test('a step that is moved keeps the keyboard on its row, also at both ends', () => {
  const h = desk(), cards = three(h), at = () => h.document.activeElement.dataset.authorKey;
  make(h, cards, '셋');
  h.enter(h.$$('storyline-author-step-up')[2]);
  assert.equal(at(), 'up-1');
  h.enter(h.document.activeElement);
  assert.equal(at(), 'down-0');
  h.enter(h.document.activeElement);
  assert.equal(at(), 'down-1');
  h.enter(h.document.activeElement);
  assert.equal(at(), 'up-2');
  assert.deepEqual(h.steps(), cards.map(card => card._widgetRecord.title));
});

test('the full title clears the header or gets a row after both controls as the window shrinks', () => {
  const h = desk(), cards = three(h), title = '길'.repeat(72);
  let resize;
  h.own.ResizeObserver = class { constructor(run) { resize = run; } observe() {} disconnect() {} };
  const steps = Array.from({ length: 12 }, (_, i) => ({ targetId: cards[i % 3].id }));
  assert.ok(h.api.command('choreograph', 'agenda-default', { title, steps }).ok);
  const editor = author(h), input = h.$('storyline-author-title'), select = h.$('storyline-author-select');
  editor.box = { left: 0, top: 200, width: 348, height: 560 };
  h.document.fire(select, 'focus');
  h.document.fire(input, 'mouseenter');
  h.document.fire(select, 'blur');
  const hints = () => editor.querySelectorAll('.egd-storyline-full-title');
  assert.equal(hints().length, 1);
  const hint = hints()[0];
  assert.equal(hint.textContent, title);
  same(hint.parentElement, editor);
  same(input.parentElement.nextSibling, hint);
  same(hint.nextSibling, h.$('storyline-author-pick'));
  hint.box = { width: 322, height: 68 };
  for (const [width, height] of [[1440, 900], [1280, 720], [1440, 900]]) {
    Object.assign(h.window, { innerWidth: width, innerHeight: height });
    h.document.getElementById('egd-canvas-design-bar').box = { left: width - 387, top: height - 58, width: 373, height: 44 };
    resize();
    editor.box.top = parseFloat(editor.style.top);
    h.window.frames.splice(0).forEach(run => run());
    assert.equal(hint.hasAttribute('data-inline'), height === 720);
    assert.equal(h.$$('storyline-author-step').length, 12);
    assert.equal(hints().length, 1);
  }
  h.document.fire(input, 'mouseleave');
  assert.equal(hints().length, 0);
  h.document.fire(input, 'focus');
  assert.equal(hints()[0].textContent, title);
  h.type(input, '바뀐 제목');
  assert.equal(hints().length, 0);
});

test('a playing HUD and feedback clear the reopen button through a press, a dock change and a stop', () => {
  const h = desk(), cards = three(h);
  const dock = h.document.documentElement.appendChild(h.document.createElement('div'));
  dock.id = 'egd-dock';
  let changed, watched = false;
  h.own.MutationObserver = class {
    constructor(run) { changed = run; }
    observe(node, options) { if (node === dock && options.childList) watched = true; }
    disconnect() {}
  };
  h.api.command('choreograph', 'agenda-default', storyOf(cards));
  const hud = h.$('storyline-hud'), tour = h.state.spatialStoryline;
  const gap = () => hud.style.getPropertyValue('--egdv-author-reopen-bottom');
  const clear = () => assert.deepEqual([hud.hasAttribute('data-egd-above-reopen'), gap()], [false, '']);
  assert.ok(watched);
  assert.ok(tour.start(0));
  clear();
  const chip = dock.appendChild(h.document.createElement('button'));
  chip.className = 'egd-dock-btn egd-reopen-chip';
  h.press(h.$('storyline-feedback-toggle'));
  let presses = 0;
  chip.addEventListener('click', () => { presses += 1; });
  for (const [width, height, top] of [[1280, 720, 625], [1440, 900, 805], [1280, 720, 599]]) {
    Object.assign(h.window, { innerWidth: width, innerHeight: height });
    chip.box = { left: width / 2 - 100, top, width: 200, height: 32 };
    if (!presses) changed([{ type: 'childList', target: dock }]);
    else h.document.fire(h.window, 'resize');
    assert.ok(hud.hasAttribute('data-egd-above-reopen'));
    assert.equal(height - parseFloat(gap()), top - 12);
    h.press(chip);
    assert.ok(tour.isPlaying());
    assert.ok(hud.contains(h.$('storyline-feedback-input')));
    chip.classList.add('egd-reopen-chip-rest');
  }
  assert.equal(presses, 3);
  tour.stop();
  clear();
  assert.ok(tour.start(0));
  assert.ok(gap());
  chip.remove();
  changed([{ type: 'childList', target: dock }]);
  clear();
  dock.appendChild(chip);
  changed([{ type: 'childList', target: dock }]);
  assert.ok(gap());
  h.bridge(false);
  clear();
  assert.equal(h.window.listeners.some(item => item.type === 'resize' && item.run.name === 'syncStorylineReopenGap'), false);
  h.press(chip);
  assert.equal(tour.isPlaying(), false);
});

test('steps are told, ordered and dropped; saving offers it without moving the camera, following starts at the first step', () => {
  const h = desk(), [a, b, c] = three(h);
  author(h);
  h.press(h.$('storyline-author-save'));
  assert.match(h.$('storyline-author-status').textContent, /단계를 하나 이상/);
  h.press(h.$('storyline-author-pick'));
  for (const card of [a, b, c]) h.press(card);
  h.key('Escape');
  h.type(h.$('storyline-author-title'), '신입 안내');
  h.type(h.$$('storyline-author-step-caption')[2], '여기부터 봅니다');
  h.choose(h.$$('storyline-author-step-zoom')[2], 'macro');
  h.press(h.$$('storyline-author-step-up')[2]);
  h.press(h.$$('storyline-author-step-up')[1]);
  h.press(h.$$('storyline-author-step-drop')[1]);
  assert.deepEqual(h.steps(), [c, b].map(card => card._widgetRecord.title));
  assert.deepEqual([h.$$('storyline-author-step-up')[0].disabled, h.$$('storyline-author-step-down')[1].disabled], [true, true]);
  assert.equal(h.$('storyline-author-title').value, '신입 안내', 'the words written meanwhile stay');
  h.press(h.$('storyline-author-save'));
  const [kept] = h.api.store().list('agenda-default');
  assert.deepEqual([kept.title, kept.author, kept.steps.map(step => [step.targetId, step.zoom, step.caption])], ['신입 안내', 'human', [[c.id, 'macro', '여기부터 봅니다'], [b.id, 'micro', '']]]);
  assert.equal(h.tour().id, kept.id);
  assert.deepEqual([h.camera, h.state.spatialStoryline.isPlaying()], [[], false], 'saving moves nothing');
  h.press(h.$('storyline-author-save-play'));
  same(h.$('storyline-author-popover'), null);
  assert.equal(h.state.spatialStoryline.isPlaying(), true);
  assert.ok(h.camera.length > 0);
  assert.match(h.$('storyline-hud-caption').textContent, /여기부터 봅니다/);
  h.state.spatialStoryline.stop({ keepHud: true });
  c.remove();
  b.remove();
  author(h);
  assert.deepEqual(h.steps(), ['대상을 찾을 수 없음', '대상을 찾을 수 없음']);
  h.press(h.$('storyline-author-save-play'));
  assert.match(h.notices.at(-1), /지금 책상에 없습니다/);
});

test('a missing target is replaced in just that row, even at twelve steps, by pointer or keyboard, without losing the explanation', () => {
  for (const keyboard of [false, true]) {
    const h = desk(), [a, b, c] = three(h);
    const steps = Array.from({ length: 12 }, (_, index) => ({ targetId: index === 6 ? b.id : a.id, zoom: 'macro', caption: `보관할 설명 ${index + 1}` }));
    assert.equal(h.api.command('choreograph', 'agenda-default', { title: '검토', steps }).ok, true);
    b.remove();
    author(h);
    assert.equal(h.steps()[6], '대상을 찾을 수 없음');
    assert.equal(h.$$('storyline-author-step-zoom').length, 11);
    const replace = h.$('storyline-author-step-replace');
    assert.equal(replace.textContent, '다시 고르기');
    h.press(replace);
    h.key('Escape');
    assert.equal(h.steps()[6], '대상을 찾을 수 없음');
    h.press(replace);
    if (keyboard) {
      const choice = h.$('storyline-author-target');
      h.choose(choice, choice.children.find(option => option.textContent === c._widgetRecord.title).value);
      h.enter(h.$('storyline-author-add-target'));
    } else h.press(c);
    assert.equal(h.$$('storyline-author-step-replace').length, 0);
    assert.equal(h.$$('storyline-author-step-caption')[6].value, '보관할 설명 7');
    assert.equal(h.document.documentElement.hasAttribute('data-egd-storyline-pick'), false);
    h.press(h.$('storyline-author-save'));
    const saved = h.api.store().getActive('agenda-default');
    assert.deepEqual(saved.steps.map(({ targetId, zoom, caption }) => ({ targetId, zoom, caption })), steps.with(6, { ...steps[6], targetId: c.id }));
    const next = desk();
    assert.equal(next.api.restoreDeskSession(clone(h.api.serializeDeskSnapshot())), true);
    assert.deepEqual(next.tour().steps, h.tour().steps);
  }
});

test('a masked title survives saving and returns only after every missing target has been replaced', () => {
  const h = desk(), [a, b, c] = three(h), title = '보관한 흐름 이름';
  const steps = [a, b, c].map((card, i) => ({ targetId: card.id, caption: `설명 ${i + 1}` }));
  assert.ok(h.api.command('choreograph', 'agenda-default', { title, steps }).ok);
  b.remove();
  c.remove();
  const editor = author(h);
  for (const missing of [2, 1]) {
    assert.equal(h.$$('storyline-author-step-replace').length, missing);
    h.press(h.$('storyline-author-save'));
    assert.equal(h.api.store().getActive('agenda-default').title, title);
    const input = h.$('storyline-author-title');
    assert.equal(input.value, '');
    assert.equal(input.getAttribute('placeholder'), '제목 가림');
    assert.equal(h.$('storyline-author-select').firstElementChild.textContent, '제목 보관 중');
    h.document.fire(input, 'focus');
    assert.equal(editor.textContent.includes(title), false);
    same(editor.querySelector('.egd-storyline-full-title'), null);
    h.press(h.$('storyline-author-step-replace'));
    h.press(a);
  }
  assert.equal(h.$('storyline-author-title').value, title);
  assert.deepEqual(h.$$('storyline-author-step-caption').map(input => input.value), steps.map(step => step.caption));
  h.press(h.$('storyline-author-save'));
  h.press(h.$('storyline-author-close'));
  author(h);
  assert.equal(h.$('storyline-author-title').value, title);
});

test('a missing step never promises to hold a default title or one masked by a private step', () => {
  for (const title of ['', '비공개 정보']) {
    const h = desk(), [a, b] = three(h);
    h.api.command('choreograph', 'agenda-default', { ...storyOf([a, b]), title });
    b.remove();
    if (title) a.dataset.private = 'true';
    author(h);
    assert.equal(h.$('storyline-author-select').firstElementChild.textContent, '제목 가림');
    assert.equal(h.$('storyline-author-title').value, '');
  }
});

test('frame membership alone masks and restores an open editor, the playing HUD, their hints and the picker', () => {
  const h = desk(), [a, b] = three(h), name = '내부 검토', id = 'frame-1';
  const layer = h.document.getElementById('egd-canvas-layer');
  let notify;
  h.own.MutationObserver = class {
    constructor(run) { this.run = run; }
    observe(node, options) {
      if (node === layer) notify = oldValue => {
        const attributeName = 'data-egd-entity-frame-id';
        if (options.attributes && options.subtree && options.attributeFilter.includes(attributeName)) {
          this.run([{ type: 'attributes', target: b, attributeName, oldValue }]);
        }
      };
    }
    disconnect() {}
  };
  b.dataset.private = 'true';
  h.frame(id, [a], name);
  const steps = [{ targetKind: 'frame', targetId: id, caption: name + ' 설명' }];
  assert.ok(h.api.command('choreograph', 'agenda-default', { title: name + ' 제목', steps }).ok);
  assert.ok(h.state.spatialStoryline.start(0));
  const editor = author(h), hud = h.$('storyline-hud');
  h.press(h.$('storyline-author-pick'));
  for (const key of ['storyline-author-title', 'storyline-hud-caption']) h.document.fire(h.$(key), 'focus');
  assert.ok(editor.textContent.includes(name) && hud.textContent.includes(name));
  h.frame(id, [a, b], name);
  b.dataset.egdEntityFrameId = id;
  notify(null);
  assert.deepEqual(h.steps(), ['비공개 묶음']);
  for (const box of [editor, hud]) {
    for (const node of [box, ...box.under()]) {
      for (const key of ['textContent', 'value', 'title', 'aria-label', 'aria-description']) {
        assert.equal(String(node[key] || node.getAttribute(key) || '').includes(name), false, key);
      }
    }
  }
  assert.equal(h.$('storyline-author-title').getAttribute('placeholder'), '제목 가림');
  assert.equal(h.$('storyline-author-select').firstElementChild.textContent, '제목 가림');
  h.key('Escape');
  h.press(h.$('storyline-feedback-toggle'));
  h.type(h.$('storyline-feedback-input'), '다시 확인');
  h.press(h.$('storyline-feedback-submit'));
  assert.equal(h.drafts.length, 1);
  assert.equal(h.drafts[0][1].includes(name), false);
  h.frame(id, [a], name);
  delete b.dataset.egdEntityFrameId;
  notify(id);
  assert.deepEqual(h.steps(), [name]);
  assert.equal(h.$('storyline-author-title').value, name + ' 제목');
  assert.equal(h.$('storyline-author-step-caption').value, name + ' 설명');
  assert.equal(h.$('storyline-hud-caption').textContent, name + ' 설명');
});

test('a public target turning private, shared or missing leaves no name on the HUD, in the editor, its hints, picker, or feedback draft', () => {
  for (const change of ['private', 'jointManaged', 'gone']) {
    const h = desk(), secret = '보이지 않을 명칭', a = h.widget({ ...COMPARE, title: secret }, SPOTS[0]), b = h.widget('chart', SPOTS[1]);
    let update;
    h.own.MutationObserver = class { constructor(run) { update = run; } observe() {} disconnect() {} };
    const steps = [{ targetId: a.id, caption: `${secret} 확인` }, { targetId: b.id }];
    h.api.command('choreograph', 'agenda-default', { title: `${secret} 점검`, steps });
    const hud = h.$('storyline-hud'), popover = author(h);
    h.press(h.$('storyline-author-pick'));
    h.document.fire(h.$('storyline-author-title'), 'focus');
    assert.ok(popover.textContent.includes(secret));
    if (change === 'gone') a.remove(); else a.dataset[change] = 'true';
    update([{ type: 'attributes', target: a }]);
    const check = () => {
      for (const node of [hud, popover]) {
        for (const place of [node, ...node.under()]) {
          for (const name of ['textContent', 'value', 'title', 'aria-label', 'aria-description']) {
            assert.equal(String(place[name] || place.getAttribute(name) || '').includes(secret), false, `${change} ${place._name} ${name}`);
          }
        }
      }
    };
    for (const key of ['storyline-author-title', 'storyline-author-select', 'storyline-hud-caption']) {
      h.document.fire(h.$(key), 'focus');
      h.document.fire(h.$(key), 'mouseenter');
      check();
    }
    h.key('Escape');
    h.state.spatialStoryline.start(0);
    check();
    h.press(h.$('storyline-feedback-toggle'));
    h.type(h.$('storyline-feedback-input'), '확인 부탁합니다');
    h.press(h.$('storyline-feedback-submit'));
    assert.equal(h.drafts.length, 1);
    assert.equal(h.drafts[0][1].includes(secret), false);
    assert.match(h.drafts[0][1], /책상 흐름 보기/);
    check();
    const registered = h.api.command('choreograph', 'agenda-default', { title: `${secret} 점검`, steps });
    assert.equal(registered.result.entryChipLabel, '[제목 가림 · 흐름 따라가기 ▶]');
    check();
  }
});

test('saving during playback retires the old HUD and highlight if the last playable step was removed', () => {
  for (const action of ['save', 'save-play']) {
    const h = desk(), [a, b] = three(h), tour = h.state.spatialStoryline;
    h.api.command('choreograph', 'agenda-default', storyOf([a, b]));
    b.remove();
    assert.ok(tour.start(0));
    author(h);
    h.press(h.$$('storyline-author-step-drop')[0]);
    assert.deepEqual(h.steps(), ['대상을 찾을 수 없음']);
    assert.ok(tour.isPlaying() && a.classList.contains('egd-storyline-target-active'));
    h.press(h.$('storyline-author-' + action));
    assert.deepEqual([tour.isPlaying(), tour.isRegistered(), h.$('storyline-hud').hidden], [false, false, true]);
    assert.equal(a.classList.contains('egd-storyline-target-active') || a.hasAttribute('data-storyline-active'), false);
    assert.deepEqual(h.api.store().getActive('agenda-default').steps.map(step => step.targetId), [b.id]);
    if (action === 'save') assert.match(h.$('storyline-author-status').textContent, /하나도 없어/);
    else assert.match(h.notices.at(-1), /지금 책상에 없습니다/);
  }
});

test('a folded frame keeps its public card step through editing, automatic unfolding and restoration', () => {
  const h = desk(), [a] = three(h), frames = h.state.entityFrames;
  const id = 'folded', changes = [];
  let update;
  h.own.MutationObserver = class { constructor(run) { update = run; } observe() {} disconnect() {} };
  h.frame(id, [a]);
  const frame = frames.getFrame(id);
  frames.getFrame = key => key === id ? frame : null;
  frames.getFrameForCard = key => key === a.id ? frame : null;
  frames.toggleCollapse = (key, collapsed, { reason }) => {
    changes.push([key, collapsed, reason]);
    frame.collapsed = a.hidden = collapsed;
    if (collapsed) a.dataset.egdEntityFrameHidden = 'true';
    else delete a.dataset.egdEntityFrameHidden;
  };
  const refresh = () => update([{ type: 'attributes', target: a, attributeName: 'hidden' }]);
  const title = '접어 둔 단계', caption = '설명 유지';
  h.api.command('choreograph', 'agenda-default', { title, steps: [{ targetKind: 'card', targetId: a.id, caption }] });
  frames.toggleCollapse(id, true, { reason: 'user' });
  refresh();
  author(h);
  const check = () => {
    assert.deepEqual(h.steps(), [a._widgetRecord.title]);
    same(h.$('storyline-author-step-replace'), null);
    assert.equal(h.$('storyline-author-title').value, title);
    assert.equal(h.$('storyline-author-step-caption').value, caption);
  };
  check();
  h.press(h.$('storyline-author-save-play'));
  assert.ok(h.state.spatialStoryline.isPlaying() && !a.hidden);
  assert.equal(h.$('storyline-hud-caption').textContent, caption);
  h.press(h.$('storyline-stop'));
  assert.ok(a.hidden);
  assert.deepEqual(changes, [[id, true, 'user'], [id, false, 'storyline-auto-unfold'], [id, true, 'restore']]);
  author(h);
  check();
  a.dataset.private = 'true';
  refresh();
  assert.deepEqual(h.steps(), ['비공개 카드']);
  assert.equal(h.$('storyline-author-title').value, '');
  delete a.dataset.private;
  frame.collapsed = false;
  refresh();
  assert.deepEqual(h.steps(), ['대상을 찾을 수 없음'], 'a stale fold marker alone cannot disclose a hidden card');
  h.press(h.$('storyline-author-save'));
  assert.equal(h.state.spatialStoryline.isRegistered(), false);
});

test('a keyboard replacement follows the chosen target across a refresh, never a new occupant of its slot', () => {
  for (const revoked of [false, true]) {
    const h = desk(), [a, b, c] = three(h);
    let refresh;
    h.own.MutationObserver = class { constructor(run) { refresh = run; } observe() {} disconnect() {} };
    const caption = '옮겨 갈 설명';
    h.api.command('choreograph', 'agenda-default', { title: '교체', steps: [{ targetId: c.id, caption }] });
    c.remove();
    author(h);
    h.press(h.$('storyline-author-step-replace'));
    const picker = () => h.$('storyline-author-target'), add = () => h.$('storyline-author-add-target');
    h.choose(picker(), '1');
    const layer = h.document.getElementById('egd-canvas-layer'), extra = h.widget('diagram', SPOTS[2]);
    layer.insertBefore(extra, a);
    if (revoked) b.dataset.private = 'true';
    refresh([{ type: 'childList', target: layer, addedNodes: [extra], removedNodes: [] }]);
    same(h.document.activeElement, picker());
    if (revoked) {
      assert.ok(add().disabled);
      h.press(add());
      assert.deepEqual(h.steps(), ['대상을 찾을 수 없음']);
      assert.equal(picker().textContent.includes(b._widgetRecord.title), false);
      h.choose(picker(), picker().children.find(option => option.textContent === a._widgetRecord.title).value);
    }
    assert.equal(add().disabled, false);
    h.enter(add());
    h.press(h.$('storyline-author-save'));
    const [step] = h.api.store().getActive('agenda-default').steps;
    assert.deepEqual([step.targetId, step.targetKind, step.caption], [revoked ? a.id : b.id, 'card', caption]);
  }
});

test('one with nothing left on the Desk says so when it is saved and when it is played; with one step left it plays that one', async () => {
  const h = desk(), [a, b, c] = three(h), play = () => h.press(h.$('storyline-play'));
  make(h, [a, b], '둘');
  a.remove();
  play();
  await settle();
  assert.deepEqual([h.state.spatialStoryline.isPlaying(), h.notices], [true, []]);
  h.state.spatialStoryline.stop({ keepHud: true });
  b.remove();
  play();
  play();
  await settle();
  assert.deepEqual([h.state.spatialStoryline.isPlaying(), h.notices.length], [false, 1]);
  assert.match(h.notices[0], /지금 책상에 없습니다/);
  h.press(h.$('storyline-author-save'));
  assert.match(h.$('storyline-author-status').textContent, /^저장했습니다\. .*하나도 없어/);
  assert.equal(h.tour(), null, 'there is nothing to press');
  assert.equal(h.api.store().list('agenda-default').length, 1, 'and it is kept all the same');
  make(h, [c], '하나');
  assert.equal(h.tour().title, '하나');
});

test('what is not saved yet waits, and one that was removed can be brought back', () => {
  const h = desk(), [a, b, c] = three(h);
  make(h, [a], '첫째');
  make(h, [b, c], '둘째');
  const [first, second] = h.api.store().list('agenda-default'), select = () => h.$('storyline-author-select');
  assert.deepEqual([select().value, h.tour().title], [second.id, '둘째']);
  h.type(h.$('storyline-author-title'), '둘째 고침');
  h.press(h.$('storyline-author-close'));
  author(h);
  assert.match(select().children.find(option => option.value === second.id).textContent, /저장 안 됨/);
  assert.equal(h.$('storyline-author-title').value, '둘째 고침');
  h.choose(select(), first.id);
  assert.deepEqual([h.$('storyline-author-title').value, h.steps()], ['첫째', [a._widgetRecord.title]]);
  h.choose(select(), second.id);
  h.press(h.$('storyline-author-remove'));
  assert.deepEqual(h.api.store().list('agenda-default').map(each => each.title), ['첫째']);
  assert.equal(h.tour().title, '첫째', 'the one that is left is offered');
  h.press(h.$('storyline-author-undo-remove'));
  assert.deepEqual(h.api.store().list('agenda-default').map(each => each.title).sort(), ['둘째', '첫째']);
  assert.equal(select().value, second.id);
  assert.deepEqual([h.tour().id, h.api.store().getActive('agenda-default').id], [second.id, second.id], 'and it is the one offered again');
  h.state.spatialStoryline.start(0);
  h.choose(select(), first.id);
  h.enter(h.$('storyline-author-remove'));
  h.enter(h.$('storyline-author-undo-remove'));
  assert.deepEqual([h.state.spatialStoryline.isPlaying(), h.tour().id], [true, second.id], 'one that plays is not stopped by it');
  h.state.spatialStoryline.stop({ keepHud: true });
  h.camera = [];
  h.press(h.$('storyline-author-remove'));
  h.press(h.$('storyline-author-undo-remove'));
  assert.deepEqual(h.camera, []);
});

test('on an open Board only its own cards can be steps; on a shared one no storyline is made', () => {
  const h = desk(), [a, b, c] = three(h);
  h.save([a, b], 'board-1');
  author(h);
  h.press(h.$('storyline-author-pick'));
  h.press(c);
  assert.match(h.$('storyline-author-status').textContent, /이 보드에 든 카드와 묶음만/);
  h.press(a);
  assert.deepEqual(h.steps(), [a._widgetRecord.title]);
  h.key('Escape');
  h.press(h.$('storyline-author-close'));
  h.api.activeBoardProjection().jointAccess = { role: 'editor' };
  h.press(h.$('design-tool-storyline'));
  same(h.$('storyline-author-popover'), null);
  assert.match(h.notices.at(-1), /함께 쓰는 보드/);
  h.api.command('choreograph', 'board-1', storyOf([a]));
  assert.deepEqual(h.api.store().list('board-1'), [], 'an Agent does not keep one there either');
});

// ---- kept with the Board and the Desk ----

const saved = (h, id) => h.store.agendas[id];
const targets = storyline => storyline.steps.map(step => step.targetId);

test('a Board saved from cards takes the storylines that show only them; opened again they name the cards of that opening', async () => {
  const h = desk(), [a, b, c] = three(h);
  h.frame('frame-1', [a, b], '검토 묶음');
  make(h, [a, c], '책상 전체');
  assert.equal(h.api.command('choreograph', 'agenda-default', { title: 'Agent 흐름', steps: [{ targetId: 'frame-1', zoom: 'meso' }, { targetId: b.id, zoom: 'micro' }] }).ok, true);
  h.camera = [];
  const board = h.save([a, b], 'board-1');
  assert.deepEqual(board.storylines.map(each => [each.title, each.author, targets(each)]), [['Agent 흐름', 'agent', ['frame-1', b.id]]]);
  assert.deepEqual(h.api.store().list('agenda-default').map(each => each.title), ['책상 전체']);
  assert.equal(h.tour().title, 'Agent 흐름');
  assert.equal(await h.api.finishAgendaClose(), true);
  assert.equal(h.tour().title, '책상 전체', 'back on the free Desk its own one is offered');
  assert.deepEqual(h.camera, [], 'and the camera did not move');

  const projection = h.api.openBoardSnapshot(saved(h, 'board-1'), { focus: false });
  const now = Object.fromEntries(projection.members.map(member => [member.sourceId, member.viewId])), [live] = h.api.store().list('board-1');
  assert.notEqual(now[b.id], b.id);
  assert.equal(live.steps[1].targetId, now[b.id]);
  const frame = h.state.entityFrames.getFrame(live.steps[0].targetId);
  assert.deepEqual([frame.label, frame.cardIds], ['검토 묶음', [now[a.id], now[b.id]]], 'the frame of this opening');
  assert.deepEqual([h.tour().title, h.state.spatialStorylineBoardId, h.camera], ['Agent 흐름', 'board-1', []]);

  for (let round = 0; round < 3; round += 1) {
    assert.deepEqual(h.api.saveCurrentAgendaState({}).storylines.map(targets), [['frame-1', b.id]], 'saved by the names of the Board');
    await h.api.finishAgendaClose();
    h.api.openBoardSnapshot(saved(h, 'board-1'), { focus: false });
    assert.equal(h.api.store().list('board-1').length, 1, 'opening again never makes a second one');
  }
  assert.deepEqual([h.notices, h.warnings], [[], []]);
});

test('a Board without a storyline has no such key, also after its last one was removed', () => {
  const h = desk(), [a, b] = three(h);
  assert.equal(Object.hasOwn(h.save([a, b], 'board-1'), 'storylines'), false);
  make(h, [a], '잠깐');
  assert.equal(h.state.agenda.dirtyReasons.some(each => each.reason === 'storyline-author'), true, 'the Board has something to save');
  assert.equal(h.api.saveCurrentAgendaState({}).storylines.length, 1);
  h.press(h.$('storyline-author-remove'));
  const board = h.api.saveCurrentAgendaState({});
  assert.deepEqual([board, h.api.serializeAgendaSnapshot({})].map(each => Object.hasOwn(each, 'storylines')), [false, false]);
  assert.equal(Object.hasOwn(h.api.activeBoardProjection().source, 'storylines'), false);
  assert.equal(Object.hasOwn(h.api.serializeDeskSnapshot(), 'storylines'), false);
  for (const empty of [[], null, {}, [{ title: '빈 것', steps: [] }], [{ title: '없는 카드', steps: [{ targetId: 'gone', zoom: 'micro' }] }]]) {
    assert.equal(Object.hasOwn(h.api.safeLocalBoardSnapshot({ ...clone(board), storylines: empty }), 'storylines'), false, JSON.stringify(empty));
  }
});

test('going from Board to Board offers the storyline of the one the person is in, and the editor goes along', () => {
  const h = desk(), [a, b, c] = three(h);
  h.save([a], 'board-1');
  make(h, [a], '첫 보드');
  const first = h.state.boards.activeProjectionId;
  h.save([b, c], 'board-2');
  assert.equal(h.tour(), null, 'this one has none');
  assert.deepEqual(h.steps(), []);
  make(h, [c, b], '둘째 보드');
  const second = h.state.boards.activeProjectionId;
  h.camera = [];
  h.api.selectBoardProjection(first);
  assert.deepEqual([h.tour().title, h.state.spatialStorylineBoardId, h.$('storyline-author-title').value], ['첫 보드', 'board-1', '첫 보드']);
  h.api.selectBoardProjection(second);
  assert.deepEqual([h.tour().title, h.state.spatialStorylineBoardId, h.steps().length], ['둘째 보드', 'board-2', 2]);
  assert.deepEqual(h.camera, []);
  h.state.spatialStoryline.start(1);
  h.api.selectBoardProjection(second);
  assert.equal(h.state.spatialStoryline.isPlaying(), true, 'a press on the Board one is in stops nothing');
});

test('a storyline an Agent makes is kept beside those of the person, and the last one made is offered', () => {
  const h = desk(), [a, b] = three(h);
  make(h, [a], '사람 것');
  const answer = h.api.command('choreograph', 'agenda-default', storyOf([b, a]));
  assert.deepEqual([answer.ok, answer.result.cameraMoved, Object.keys(answer.result).sort()], [true, false, ['boardId', 'cameraMoved', 'entryChipLabel', 'storyline']]);
  assert.deepEqual(h.api.store().list('agenda-default').map(each => [each.title, each.author]), [['사람 것', 'human'], ['Agent 흐름', 'agent']]);
  assert.equal(h.api.store().getActive('agenda-default').title, 'Agent 흐름');
  assert.equal(h.$('storyline-author-title').value, '사람 것', 'the editor stays where the person is');
  assert.equal(h.$('storyline-author-select').children.length, 2);
  assert.equal(h.api.command('choreograph', 'agenda-default', { title: '빈 것', steps: [] }).ok, false);
  assert.deepEqual(h.camera, []);
});

test('an Agent that names cards which are not on the Desk is told so, and what the person has on offer stays', () => {
  for (const on of [true, false]) {
    const h = desk({ on }), [a, b, c] = three(h);
    h.frame('eframe:week', [c]);
    const offered = h.api.command('choreograph', 'agenda-default', { title: '먼저 것', steps: [{ targetId: a.id }] });
    assert.deepEqual([offered.ok, Object.hasOwn(offered.result, 'notFound')], [true, false], 'nothing to say when all of it is there');
    const gone = h.api.command('choreograph', 'agenda-default', { title: '없는 것', steps: [{ targetId: 'card-gone' }, { targetId: 'card-gone' }, { targetId: a.id, targetKind: 'frame' }] });
    assert.deepEqual([gone.ok, gone.status, gone.code, h.tour().title], [false, 404, 'DESK_TARGET_NOT_FOUND', '먼저 것'], `on: ${on}`);
    assert.ok(gone.error.includes(`card-gone, ${a.id}.`), gone.error);
    const part = h.api.command('choreograph', 'agenda-default', { title: '일부만', steps: [{ targetId: 'card-gone' }, { targetId: b.id }, { targetId: 'eframe:week' }] });
    assert.deepEqual([part.ok, part.result.notFound, h.tour().title], [true, ['card-gone'], '일부만']);
    assert.deepEqual(h.camera, []);
  }
});

test('what an Agent made is offered under the id it was kept by; not kept, the answer and the person are told', () => {
  const h = desk(), [a, b] = three(h);
  make(h, [a], '사람 것');
  const [mine] = h.api.store().list('agenda-default');
  const twin = h.api.command('choreograph', 'agenda-default', { ...storyOf([b]), id: mine.id }).result, [, kept] = h.api.store().list('agenda-default');
  assert.notEqual(kept.id, mine.id);
  assert.deepEqual([twin.storyline.id, h.tour().id, Object.hasOwn(twin, 'saved')], [kept.id, kept.id, false]);
  h.bridge(false);
  assert.equal(h.tour().id, kept.id, 'it is known to be of the Agent, so it stays when this is switched off');
  h.bridge(true);

  h.api.store().remove('agenda-default', kept.id);
  for (let n = 1; n < 8; n += 1) make(h, [a], `사람 것 ${n}`); // eight of the person: no room, and none of an Agent to make some
  const before = clone(h.api.store().list('agenda-default')), copy = h.prefs.get(PREF);
  const { ok, result } = h.api.command('choreograph', 'agenda-default', storyOf([b]));
  assert.deepEqual([ok, result.saved, h.tour().title, h.notices.length], [true, false, 'Agent 흐름', 1]);
  assert.match(result.notSavedReason, /8개까지/);
  assert.match(h.notices[0], /저장하지 못했습니다.*8개까지/);
  assert.deepEqual([clone(h.api.store().list('agenda-default')), h.prefs.get(PREF)], [before, copy], 'nothing of the person is lost for it');
  assert.deepEqual(h.camera, []);
});

test('after a restart the storylines are there again, also when a card comes back under another name', async () => {
  const h = desk(), [a, b, c] = three(h);
  make(h, [c, a], '책상 것');
  h.save([a, b], 'board-1');
  make(h, [b, a], '보드 것');
  const record = clone(h.api.serializeDeskSnapshot());
  assert.deepEqual(Object.keys(record.storylines.byBoard).sort(), ['agenda-default', 'board-1']);

  const next = desk({ prefs: new Map(h.prefs) }), other = next.document.documentElement.appendChild(next.document.createElement('div'));
  other.id = a.id; // something else has that name already
  next.camera = [];
  assert.equal(next.api.restoreDeskSession(clone(record)), true);
  const cards = Object.fromEntries(next.document.querySelectorAll('.egd-widget-card').map(card => [card._widgetRecord.title, card.id])), renamed = cards[a._widgetRecord.title];
  assert.notEqual(renamed, a.id);
  assert.deepEqual(next.api.store().list('board-1').map(targets), [[b.id, renamed]]);
  assert.deepEqual(next.api.store().list('agenda-default').map(targets), [[c.id, renamed]]);
  assert.deepEqual([next.tour().title, next.state.spatialStoryline.isPlaying()], ['보드 것', false]);
  assert.equal(next.camera.length, 1, 'the camera of the Desk itself, nothing more');
  assert.deepEqual(next.api.saveCurrentAgendaState({}).storylines.map(targets), [[b.id, a.id]], 'and the Board keeps its own names');
  assert.deepEqual([next.notices, next.warnings], [[], []]);
});

test('until the bridge has spoken they are carried along unseen; off, they wait in the copy beside the Desk', () => {
  const h = desk(), [a, b] = three(h);
  h.save([a, b], 'board-1');
  make(h, [a, b], '보드 것');
  h.api.saveCurrentAgendaState({});
  const record = clone(h.api.serializeDeskSnapshot()), copy = new Map(h.prefs);
  assert.deepEqual([...copy.keys()], ['egdesk.storylines.v1']);

  const early = desk({ on: null, prefs: new Map(copy) });
  early.api.restoreDeskSession(clone(record));
  assert.equal(early.tour(), null);
  assert.deepEqual(early.api.serializeDeskSnapshot().storylines, record.storylines, 'a save this early loses nothing');
  assert.equal(early.api.saveCurrentAgendaState({}).storylines.length, 1);
  early.bridge(true);
  assert.equal(early.tour().title, '보드 것');

  const off = desk({ on: false, prefs: new Map(copy) });
  off.api.restoreDeskSession(clone(record));
  const without = clone(off.api.serializeDeskSnapshot());
  assert.equal(off.tour(), null);
  assert.equal(JSON.stringify(without).includes('storylines'), false, 'no key of it in the Desk record or in the Boards in it');
  assert.deepEqual(off.prefs, copy, 'and the copy is left alone');

  const back = desk({ prefs: new Map(copy) });
  back.api.restoreDeskSession(without);
  assert.deepEqual([back.tour().title, back.api.store().list('board-1').length], ['보드 것', 1]);
});

const PREF = 'egdesk.storylines.v1';
/** Another window on the same computer: what was saved in the first one, nothing of what only its memory held. */
const later = (h, on, record = null) => {
  const next = desk({ on, prefs: new Map(h.prefs) });
  next.store = clone(h.store);
  if (record) assert.equal(next.api.restoreDeskSession(clone(record)), true);
  return next;
};
const boardNow = (h, id = 'board-1') => Object.values(h.state.boards.projections).find(each => each.boardId === id);
const openBoard = (h, id = 'board-1') => h.api.openBoardSnapshot(saved(h, id), { focus: false });
/** The steps of a storyline by the names its Board uses. */
const stepsOf = (h, storyline, id = 'board-1') => targets(storyline).map(target => boardNow(h, id).members.find(member => member.viewId === target)?.sourceId || StorylineAuthor.canonicalizeFrameIdForBoard(target));
/** A Board with a card and a frame as the two steps of one storyline, saved. */
function boardWithStory() {
  const h = desk(), [a, b, c] = three(h);
  h.frame('frame-1', [a, b], '검토 묶음');
  h.save([a, b], 'board-1');
  assert.equal(h.api.command('choreograph', 'board-1', { title: '보드 것', steps: [{ targetId: b.id, zoom: 'micro' }, { targetId: 'frame-1', zoom: 'meso' }] }).ok, true);
  h.api.saveCurrentAgendaState({});
  return Object.assign(h, { cards: [a, b, c], steps0: [b.id, 'frame-1'] });
}

test('a Board saved and closed while it is off has its storylines again, and the record made then has no key of them', async () => {
  for (const openedAgain of [false, true]) {
    for (const otherWindow of [false, true]) {
      let h = boardWithStory();
      const { steps0 } = h, words = `opened again ${openedAgain}, another window ${otherWindow}`;
      if (openedAgain) { await h.api.finishAgendaClose(); openBoard(h); }
      if (otherWindow) h = later(h, false, h.api.serializeDeskSnapshot()); else h.bridge(false);
      const copy = h.prefs.get(PREF);
      h.api.saveCurrentAgendaState({});
      assert.equal(JSON.stringify([h.store, h.api.serializeDeskSnapshot()]).includes('storylines'), false, words);
      await h.api.finishAgendaClose();
      openBoard(h);
      h.api.saveCurrentAgendaState({});
      await h.api.finishAgendaClose();
      assert.equal(h.prefs.get(PREF), copy, 'off, the copy is left alone');
      if (otherWindow) h = later(h, true); else h.bridge(true);
      openBoard(h);
      const [back, ...more] = h.api.store().list('board-1');
      assert.deepEqual([stepsOf(h, back), more, h.tour().title], [steps0, [], '보드 것'], words);
      assert.ok(targets(back).every(id => h.document.getElementById(id) || h.state.entityFrames.getFrame(id)), 'and they are the cards and frames of this opening');
      assert.deepEqual(h.api.saveCurrentAgendaState({}).storylines.map(targets), [steps0]);
      assert.deepEqual(h.warnings, []);
    }
  }
});

test('switched off and on with the Board left open, or opened while it was off, they are there without opening it again', async () => {
  const h = boardWithStory(), { steps0 } = h;
  h.bridge(false);
  h.api.saveCurrentAgendaState({});
  h.bridge(true);
  assert.deepEqual(h.api.store().list('board-1').map(each => stepsOf(h, each)), [steps0]);
  h.bridge(false);
  await h.api.finishAgendaClose();
  openBoard(h);
  h.bridge(true);
  assert.deepEqual(h.api.store().list('board-1').map(each => stepsOf(h, each)), [steps0]);
});

test('off, a card of the Desk comes back under another name: switched on, the storylines mean the card that is there', () => {
  const first = boardWithStory(), [, b] = first.cards;
  const off = desk({ on: false, prefs: new Map(first.prefs) }), other = off.document.documentElement.appendChild(off.document.createElement('div'));
  off.store = clone(first.store);
  other.id = b.id; // something else has that name already
  off.api.restoreDeskSession(clone(first.api.serializeDeskSnapshot()));
  off.api.saveCurrentAgendaState({});
  const on = later(off, true, off.api.serializeDeskSnapshot()), [back] = on.api.store().list('board-1');
  assert.deepEqual(stepsOf(on, back), first.steps0);
  assert.ok(on.document.getElementById(back.steps[0].targetId).classList.contains('egd-widget-card'));
});

test('on the free Desk too, also when the switch is turned on in the window where the card came back', () => {
  const first = desk(), [a, b] = three(first);
  make(first, [a, b], '책상 것');
  const record = clone(first.api.serializeDeskSnapshot());
  const h = desk({ on: false, prefs: new Map(first.prefs) }), other = h.document.documentElement.appendChild(h.document.createElement('div'));
  other.id = a.id;
  h.api.restoreDeskSession(record);
  h.bridge(true);
  const now = h.document.querySelectorAll('.egd-widget-card').find(card => card._widgetRecord.title === a._widgetRecord.title).id;
  assert.notEqual(now, a.id);
  assert.deepEqual(h.api.store().list('agenda-default').map(targets), [[now, b.id]]);
});

test('one the person took away does not come back; one not saved goes with a Board that is closed, and stays with one that is saved', async () => {
  const gone = boardWithStory();
  author(gone);
  gone.press(gone.$('storyline-author-remove'));
  gone.bridge(false);
  gone.api.saveCurrentAgendaState({}); // saved after it was taken away, with the switch off
  await gone.api.finishAgendaClose();
  gone.bridge(true);
  openBoard(gone);
  assert.deepEqual([gone.api.store().list('board-1'), gone.tour()], [[], null]);

  const saidSo = boardWithStory();
  author(saidSo);
  saidSo.press(saidSo.$('storyline-author-remove'));
  saidSo.api.saveCurrentAgendaState({});
  assert.equal(saidSo.prefs.has(PREF), false, 'nothing of it is left behind');
  saidSo.bridge(false);
  saidSo.api.saveCurrentAgendaState({});
  await saidSo.api.finishAgendaClose();
  saidSo.bridge(true);
  openBoard(saidSo);
  assert.deepEqual(saidSo.api.store().list('board-1'), []);

  for (const save of [false, true]) {
    const h = boardWithStory(), [a] = h.cards;
    make(h, [a], '새것');
    h.bridge(false);
    if (save) h.api.saveCurrentAgendaState({});
    await h.api.finishAgendaClose();
    openBoard(h);
    h.bridge(true);
    assert.deepEqual(h.api.store().list('board-1').map(each => each.title).sort(), save ? ['보드 것', '새것'] : ['보드 것'], `saved ${save}`);
  }
});

test('what a Board saved while it was off had by then is there at every opening after that: the first one, one more, and none', async () => {
  const plain = () => { const h = desk(), cards = three(h); h.save(cards.slice(0, 2), 'board-1'); return Object.assign(h, { cards }); };
  const add = h => make(h, [h.cards[0]], '새것'), drop = h => { author(h); h.press(h.$('storyline-author-remove')); };
  const titles = h => h.api.store().list('board-1').map(each => each.title).sort();
  for (const [name, begin, change, want] of [['0 to 1', plain, add, ['새것']], ['1 to 2', boardWithStory, add, ['보드 것', '새것']], ['1 to 0', boardWithStory, drop, []]]) {
    for (const back of ['opened', 'left open', 'another window']) {
      let h = begin();
      const words = `${name}, ${back}`;
      change(h);
      assert.deepEqual(titles(h), want, words);
      await settle(); // the record made now is of another moment
      if (back === 'another window') h = later(h, false, h.api.serializeDeskSnapshot()); else h.bridge(false);
      h.api.saveCurrentAgendaState({});
      const record = JSON.stringify(h.store.agendas['board-1']);
      assert.equal(record.includes('storylines'), false, words);
      if (back !== 'left open') await h.api.finishAgendaClose();
      if (back === 'another window') h = later(h, true); else h.bridge(true);
      if (back !== 'left open') openBoard(h);
      assert.deepEqual(titles(h), want, `${words}: the first time`);
      for (const time of ['second', 'third']) {
        await h.api.finishAgendaClose();
        assert.deepEqual(titles(h), []);
        openBoard(h);
        assert.deepEqual([titles(h), Boolean(h.tour())], [want, want.length > 0], `${words}: the ${time} time`);
      }
      assert.equal(JSON.stringify(h.store.agendas['board-1']), record, 'opening and closing writes no record');
      // From there on it is as with every saved Board: what is not saved goes, also after one more round with the switch off.
      h.bridge(false);
      await h.api.finishAgendaClose();
      h.bridge(true);
      openBoard(h);
      const card = h.document.getElementById(boardNow(h).members[0].viewId);
      make(h, [card], '저장 안 한 것');
      await h.api.finishAgendaClose();
      openBoard(h);
      assert.deepEqual(titles(h), want, `${words}: the one not saved is gone`);
      assert.deepEqual(h.warnings, []);
    }
  }
});

test('switched off while in use: a storyline of the person leaves the screen, one of an Agent stays as it always did', () => {
  const h = desk(), [a, b] = three(h);
  make(h, [a], '사람 것');
  h.bridge(false);
  assert.equal(h.tour(), null);
  assert.equal(Object.hasOwn(h.api.serializeDeskSnapshot(), 'storylines'), false);
  h.api.command('choreograph', 'agenda-default', storyOf([b]));
  assert.equal(h.tour().title, 'Agent 흐름');
  h.bridge(true);
  assert.equal(h.tour().title, 'Agent 흐름', 'what is offered now is not taken away');
  assert.deepEqual(h.api.store().list('agenda-default').map(each => each.title), ['사람 것'], 'and what was made is there again');
});

test('Boards added from a backup bring their storylines and leave those of this Desk', () => {
  const h = desk(), [a, b, c] = three(h);
  make(h, [c], '그 책상 것');
  h.save([a, b], 'board-1');
  make(h, [b, a], '보드 것');
  h.api.saveCurrentAgendaState({});
  const record = clone(h.api.serializeDeskSnapshot()), { storylines: _off, ...savedWhileOff } = record;
  for (const backup of [record, savedWhileOff]) {
    const next = desk(), mine = next.widget('chart', SPOTS[2]);
    mine.id = 'my-own-card';
    make(next, [mine], '이 책상 것');
    assert.equal(next.api.restoreDeskSession(clone(backup), { merge: true }), true);
    assert.deepEqual(next.api.store().list('agenda-default').map(each => each.title), ['이 책상 것']);
    assert.deepEqual(next.api.store().list('board-1').map(each => each.title), ['보드 것']);
    assert.equal(next.tour().title, '이 책상 것');
  }
});

test('a card of an open Board that comes back under another name is still the step it was', () => {
  const h = desk(), [a, b] = three(h);
  h.save([a, b], 'board-1');
  make(h, [b, a], '보드 것');
  h.api.saveCurrentAgendaState({});
  a.remove();
  h.state.boards.projections.other = { id: 'other', boardId: 'board-2', members: [{ sourceId: 'x', viewId: a.id, kind: 'card' }] }; // another Board has that name now
  h.api.store().upsert('board-2', storyOf([a]), { author: 'agent' });
  const projection = h.api.openBoardSnapshot(saved(h, 'board-1'), { focus: false }), now = projection.members.find(member => member.sourceId === a.id).viewId;
  assert.notEqual(now, a.id);
  assert.ok(h.document.getElementById(now).classList.contains('egd-widget-card'));
  assert.deepEqual([h.api.store().list('board-1').map(targets), targets(h.tour())], [[[b.id, now]], [b.id, now]]);
  assert.deepEqual(h.api.store().list('board-2').map(targets), [[a.id]], 'the other Board means its own card');
  assert.deepEqual(h.camera, []);
  assert.deepEqual(h.api.saveCurrentAgendaState({}).storylines.map(targets), [[b.id, a.id]]);
});

test('and the editor goes along: saved again, or opened again with words that were waiting, both steps are still there', () => {
  for (const [open, playing] of [[true, false], [false, false], [true, true]]) {
    const h = desk(), [a, b] = three(h);
    h.save([a, b], 'board-1');
    make(h, [b, a], '보드 것');
    h.api.saveCurrentAgendaState({});
    h.type(h.$('storyline-author-title'), '제목 고침');
    h.type(h.$$('storyline-author-step-caption')[1], '쓰던 말');
    const line = nameOf(h.document.activeElement);
    if (!open) h.press(h.$('storyline-author-close'));
    if (playing) h.state.spatialStoryline.start(0);
    a.remove();
    h.state.boards.projections.other = { id: 'other', boardId: 'board-2', members: [{ sourceId: 'x', viewId: a.id, kind: 'card' }] };
    h.api.store().upsert('board-2', storyOf([a]), { author: 'agent' });
    const now = openBoard(h).members.find(member => member.sourceId === a.id).viewId;
    assert.notEqual(now, a.id);
    assert.deepEqual([h.state.spatialStoryline.isPlaying(), targets(h.tour())], [playing, [b.id, now]], 'the one on screen as well');
    if (open) assert.equal(nameOf(h.document.activeElement), line, 'the line being written is left alone'); else author(h);
    assert.deepEqual(h.steps(), [b, a].map(card => card._widgetRecord.title));
    assert.deepEqual([h.$('storyline-author-title').value, h.$$('storyline-author-step-caption')[1].value], ['제목 고침', '쓰던 말']);
    h.enter(h.$('storyline-author-save'));
    const [kept] = h.api.store().list('board-1');
    assert.deepEqual([kept.title, targets(kept), h.steps().includes('대상을 찾을 수 없음')], ['제목 고침', [b.id, now], false]);
    assert.deepEqual(h.api.store().list('board-2').map(targets), [[a.id]]);
    assert.deepEqual(h.api.saveCurrentAgendaState({}).storylines.map(targets), [[b.id, a.id]]);
    assert.deepEqual(h.warnings, []);
  }
});

test('a frame of an open Board that is drawn again under the name of this opening is still the step it was', () => {
  const h = boardWithStory(), [a, b] = h.cards;
  author(h);
  a.remove(); b.remove();
  h.state.entityFrames.removeFrame('frame-1');
  openBoard(h);
  const [, frameId] = targets(h.api.store().list('board-1')[0]);
  assert.notEqual(frameId, 'frame-1');
  assert.ok(h.state.entityFrames.getFrame(frameId));
  assert.deepEqual([targets(h.tour())[1], h.steps()], [frameId, [b._widgetRecord.title, '검토 묶음']]);
  assert.deepEqual(h.api.saveCurrentAgendaState({}).storylines.map(targets), [h.steps0]);
});

test('a window that closes leaves them for its last save, and emptying the Desk takes them away', async () => {
  const h = desk(), [a] = three(h);
  make(h, [a], '책상 것');
  h.api.snapW34(h.window, () => {});
  for (const each of h.window.listeners.filter(listener => /unload|pagehide/.test(listener.type))) each.run({ type: each.type });
  assert.equal(h.state._unloadStorylinesSnapshot.byBoard['agenda-default'].length, 1);
  assert.equal(await h.api.clearCanvasEntitiesForRestore(), true);
  assert.deepEqual([h.api.store().list('agenda-default'), h.prefs.size, h.tour()], [[], 0, null]);
});

// ---- a word about the step on screen ----

function hud(h, cards, title = '검토') {
  const answer = h.api.command('choreograph', 'agenda-default', { title, steps: cards.map(card => ({ targetId: card.id, zoom: 'micro', caption: '' })) });
  assert.equal(answer.ok, true);
  h.state.spatialStoryline.start(0);
  h.press(h.$('storyline-feedback-toggle'));
  return text => { h.type(h.$('storyline-feedback-input'), text); h.press(h.$('storyline-feedback-submit')); h.window.frames.splice(0).forEach(run => run()); return h.$('storyline-feedback-status').textContent; };
}
function composer(h, text = '') {
  const input = h.document.documentElement.appendChild(h.document.createElement('textarea'));
  input.className = 'egd-codex-input'; input.dataset.threadId = 'talk-1'; input.value = text;
  return input;
}

test('a word about a step goes after what is in the chat draft already, and is not sent', () => {
  const h = desk(), [a, b] = three(h), input = composer(h, '먼저 쓰던 말');
  h.state.codex.threadDrafts['talk-1'] = '먼저 쓰던 말';
  const say = hud(h, [a, b]);
  assert.equal(say('숫자를 다시 확인해 주세요'), '채팅 입력칸에 넣었습니다. 확인한 뒤 보내 주세요.');
  assert.equal(h.drafts.length, 1);
  const [[thread, draft]] = h.drafts;
  assert.equal(thread, 'talk-1');
  assert.ok(draft.startsWith('먼저 쓰던 말\n') && draft.includes('숫자를 다시 확인해 주세요') && draft.includes(a._widgetRecord.title));
  assert.equal(input.value, draft);
  same(h.document.activeElement, h.$('storyline-feedback-submit'), 'insertion alone never takes the keyboard to Chat');
  assert.equal(h.chatOpened, undefined);
  assert.equal(h.$('storyline-feedback-input').value, '');
  assert.equal(h.$('storyline-feedback-view-chat').textContent, '채팅 보기');
  h.press(h.$('storyline-feedback-view-chat'));
  h.window.frames.splice(0).forEach(run => run());
  same(h.document.activeElement, input);
  assert.deepEqual([input.selectionEnd, h.drafts.length, h.chatOpened], [draft.length, 1, undefined]);
  h.press(h.$('storyline-next'));
  h.press(h.$('storyline-feedback-toggle'));
  h.type(h.$('storyline-feedback-input'), '이것도');
  h.press(h.$('storyline-feedback-submit'));
  assert.ok(h.drafts[1][1].startsWith(draft) && h.drafts[1][1].includes(b._widgetRecord.title));
});

test('feedback is specific to a step and stays through next, previous and a resize without going into the saved Desk', () => {
  const h = desk(), [a, b] = three(h);
  composer(h);
  hud(h, [a, b]);
  const line = () => h.$('storyline-feedback-input');
  h.type(line(), '첫 단계 초안');
  h.press(h.$('storyline-next'));
  same(line(), null);
  h.press(h.$('storyline-feedback-toggle'));
  assert.equal(line().value, '');
  h.type(line(), '둘째 단계 초안');
  h.press(h.$('storyline-prev'));
  assert.equal(line().value, '첫 단계 초안');
  h.press(h.$('storyline-next'));
  const kept = line();
  assert.equal(kept.value, '둘째 단계 초안');
  h.window.innerWidth = 1280;
  h.document.fire(h.window, 'resize');
  same(line(), kept);
  assert.equal(line().value, '둘째 단계 초안');
  assert.doesNotMatch(JSON.stringify(h.api.serializeDeskSnapshot()), /단계 초안/);
  h.press(h.$('storyline-feedback-submit'));
  assert.equal(h.drafts.length, 1);
  assert.match(h.drafts[0][1], /2\/2단계.*둘째 단계 초안/);
  assert.doesNotMatch(h.drafts[0][1], /첫 단계 초안/);
  h.press(h.$('storyline-prev'));
  assert.equal(line().value, '첫 단계 초안');
  h.press(h.$('storyline-next'));
  same(line(), null);
});

test('typing again clears success and its view action, and the same sentence is inserted only once, even after other words', () => {
  const h = desk(), [a] = three(h), input = composer(h, '먼저 쓴 내용');
  const card = h.document.getElementById('egd-canvas-layer').appendChild(h.document.createElement('div'));
  card.id = 'chat'; card.className = 'egd-chat-card'; card.appendChild(input);
  h.own.transitionFocusForTargetCard = () => false;
  const shown = [];
  h.own.revealOpenCanvasCard = node => shown.push(node.id);
  const say = hud(h, [a]);
  assert.match(say('확인 요청'), /넣었습니다/);
  const line = h.$('storyline-feedback-input'), first = input.value;
  const primary = action => h.$('storyline-feedback-' + action).classList.contains('egd-storyline-hud-btn-primary');
  assert.deepEqual([primary('submit'), primary('view-chat')], [false, true]);
  line.value = '이어서 쓰는 중';
  assert.match(h.$('storyline-feedback-status').textContent, /넣었습니다/);
  h.document.fire(line, 'input');
  assert.equal(h.$('storyline-feedback-status').textContent, '');
  same(h.$('storyline-feedback-view-chat'), null);
  assert.ok(primary('submit'));
  assert.deepEqual([input.value, shown, h.drafts.length], [first, [], 1]);
  input.value = h.state.codex.threadDrafts['talk-1'] = first + '\n\n더 쓴 내용';
  assert.match(say('확인 요청'), /이미/);
  assert.deepEqual([h.drafts.length, input.value, shown], [1, first + '\n\n더 쓴 내용', []]);
  input._egdComposing = true;
  h.press(h.$('storyline-feedback-view-chat'));
  assert.deepEqual(shown, []);
  input._egdComposing = false;
  h.press(h.$('storyline-feedback-view-chat'));
  h.window.frames.splice(0).forEach(run => run());
  assert.deepEqual([shown, h.drafts.length, input.selectionEnd], [['chat'], 1, first.length]);
  same(h.document.activeElement, input);
});

test('an old feedback line or view action cannot cross boards, conversations or a replacement with the same thread id', () => {
  for (const change of [
    h => { h.state.codex.threads.push({ id: 'talk-2', messages: [] }); h.state.codex.activeThreadId = 'talk-2'; },
    h => { h.state.codex.threads[0].clientBindingId = 'other'; },
    h => { h.state.boards.projections.next = { boardId: 'new' }; h.state.boards.activeProjectionId = 'next'; },
  ]) {
    const h = desk(), [a, b] = three(h), input = composer(h);
    const say = hud(h, [a, b]);
    h.type(h.$('storyline-feedback-input'), '첫 메모');
    h.press(h.$('storyline-next'));
    h.press(h.$('storyline-feedback-toggle'));
    assert.match(say('다른 메모'), /넣었습니다/);
    change(h);
    h.press(h.$('storyline-feedback-view-chat'));
    h.window.frames.splice(0).forEach(run => run());
    assert.notEqual(nameOf(h.document.activeElement), nameOf(input));
    assert.match(h.$('storyline-feedback-status').textContent, /바뀌었습니다/);
    assert.match(say('잘못된 위치'), /바뀌었습니다/);
    assert.equal(h.drafts.length, 1);
    h.press(h.$('storyline-prev'));
    same(h.$('storyline-feedback-input'), null);
    h.press(h.$('storyline-feedback-toggle'));
    assert.equal(h.$('storyline-feedback-input').value, '');
  }
});

test('no word of a private card goes into the draft, and a line being written in the chat is waited for', () => {
  const h = desk(), secret = '월급 표', card = h.widget({ ...COMPARE, title: secret }, SPOTS[0]), input = composer(h);
  const say = hud(h, [card], `${secret} 살펴보기`);
  card.dataset.private = 'true';
  say('여기 값이 이상합니다');
  assert.equal(h.drafts.length, 1);
  assert.equal(h.drafts[0][1].includes(secret), false);
  assert.ok(h.drafts[0][1].includes('여기 값이 이상합니다'));
  input._egdComposing = true;
  assert.match(say('하나 더'), /쓰던 글자를 마친 뒤/);
  assert.equal(h.drafts.length, 1);
  assert.equal(h.$('storyline-feedback-input').value, '하나 더', 'the word waits in its line');
  input._egdComposing = false;
  say('하나 더');
  assert.equal(h.drafts.length, 2);
});

test('no word of a frame with a private card, and none of a card that is gone or stands in another step', () => {
  const secret = '월급 표', told = h => h.drafts.at(-1)[1];
  const start = (h, steps) => {
    assert.equal(h.api.command('choreograph', 'agenda-default', { title: `${secret} 살펴보기`, steps }).ok, true);
    h.state.spatialStoryline.start(0);
    h.press(h.$('storyline-feedback-toggle'));
    return text => { h.type(h.$('storyline-feedback-input'), text); h.press(h.$('storyline-feedback-submit')); h.window.frames.splice(0).forEach(run => run()); };
  };
  const framed = desk(), [a, b] = three(framed);
  composer(framed);
  framed.frame('frame-1', [a, b], `${secret} 묶음`);
  const say = start(framed, [{ targetId: 'frame-1', zoom: 'meso', caption: `${secret}의 합계` }]);
  say('공개일 때');
  assert.ok(told(framed).includes(`${secret} 묶음`) && told(framed).includes('합계'));
  framed.state.codex.threadDrafts = {}; framed.document.querySelector('.egd-codex-input').value = '';
  b.dataset.codexRole = 'auth';
  say('여기 값이 이상합니다');
  assert.deepEqual([told(framed).includes(secret), told(framed).includes('합계'), told(framed).includes('여기 값이 이상합니다')], [false, false, true]);

  const left = desk(), card = left.widget({ ...COMPARE, title: secret }, SPOTS[0]);
  composer(left);
  const sayLeft = start(left, [{ targetId: card.id, zoom: 'micro', caption: `${secret}의 합계` }]);
  card.dataset.private = 'true';
  card.remove();
  sayLeft('여기 값이 이상합니다');
  assert.deepEqual([told(left).includes(secret), told(left).includes('합계')], [false, false]);
  assert.match(told(left), /지금 책상에 없는 대상/);

  const beside = desk(), open = beside.widget(COMPARE, SPOTS[0]), closed = beside.widget({ ...COMPARE, title: secret }, SPOTS[1]);
  composer(beside);
  closed.dataset.private = 'true';
  start(beside, [{ targetId: open.id, zoom: 'micro' }, { targetId: closed.id, zoom: 'micro' }])('이 카드는 괜찮습니다');
  assert.deepEqual([told(beside).includes(secret), told(beside).includes(COMPARE.title)], [false, true], 'the title of the whole may name the card of another step');
});

test('switched off, or in another conversation by the next frame, the line on the screen is not written in; two different texts are not mixed', () => {
  for (const change of [h => h.bridge(false), h => { h.state.codex.threads.push({ id: 'talk-2', messages: [] }); h.state.codex.activeThreadId = 'talk-2'; }]) {
    const h = desk(), [a] = three(h), input = composer(h, '쓰던 말');
    h.state.codex.threadDrafts['talk-1'] = '쓰던 말';
    hud(h, [a]);
    h.type(h.$('storyline-feedback-input'), '의견');
    h.press(h.$('storyline-feedback-submit'));
    change(h);
    const place = nameOf(h.document.activeElement);
    h.window.frames.splice(0).forEach(run => run());
    assert.deepEqual([input.value, nameOf(h.document.activeElement)], ['쓰던 말', place]);
  }
  const h = desk(), [a] = three(h), input = composer(h, '화면에만 있는 글');
  h.state.codex.threadDrafts['talk-1'] = '저장된 다른 글';
  const say = hud(h, [a]);
  assert.match(say('의견'), /아직 저장되지 않았습니다/);
  assert.deepEqual([h.drafts, input.value, h.state.codex.threadDrafts['talk-1'], h.$('storyline-feedback-input').value], [[], '화면에만 있는 글', '저장된 다른 글', '의견']);
  h.state.codex.threadDrafts['talk-1'] = '화면에만 있는 글';
  assert.match(say('의견'), /넣었습니다/);
  assert.ok(input.value.startsWith('화면에만 있는 글\n'));
});

test('view chat reopens a closed drawer even when its old composer is still mounted, with and without reuse', () => {
  for (const reuse of [false, true]) {
    const h = desk(), [a] = three(h), { state, document } = h;
    const panel = document.documentElement.appendChild(document.createElement('div'));
    panel.id = 'egd-hud';
    const body = panel.appendChild(document.createElement('div'));
    body.id = 'egd-hud-body';
    const threadId = state.codex.activeThreadId, bridge = state.codexBridge, selected = [];
    let mounts = 0, resumes = 0;
    const draw = () => body.replaceChildren(composer(h, state.codex.threadDrafts[threadId]));
    Object.assign(h.own, {
      drawerReuseOn: () => reuse, revealPresentationHiddenHud: () => false, syncMaximizeHudAfterToggle() {}, syncHudViewportFit() {},
      mountCodexHUD() {
        mounts += 1;
        if (reuse) {
          body._drawerBridge = bridge;
          body._drawerResume = () => { resumes += 1; draw(); };
        }
        draw();
      },
    });
    bridge.selectThread = (id, options) => { selected.push([id, options]); draw(); };
    state.codex.threadDrafts[threadId] = '먼저 쓰던 말';
    h.api.toggleHUD('chat', '대화');
    const old = body.querySelector('.egd-codex-input');
    h.api.toggleHUD(null);
    assert.ok(old.isConnected && panel.classList.contains('egd-hud-hidden'));
    const say = hud(h, [a]);
    assert.match(say('반영 요청'), /넣었습니다/);
    assert.equal(state.hudOpen, false);
    assert.equal(old.value, '먼저 쓰던 말');
    assert.deepEqual(selected, []);
    h.press(h.$('storyline-feedback-view-chat'));
    h.window.frames.splice(0).forEach(run => run());
    const input = body.querySelector('.egd-codex-input');
    assert.deepEqual([state.hudOpen, state.hudApp, panel.classList.contains('egd-hud-hidden'), !!panel.inert, !!body.inert], [true, 'chat', false, false, false]);
    assert.deepEqual([mounts, resumes], reuse ? [1, 1] : [2, 0]);
    assert.deepEqual(selected, [[threadId, { openConversation: true }]]);
    assert.equal(old.isConnected, false);
    same(document.activeElement, input);
    assert.equal(input.value, state.codex.threadDrafts[threadId]);
    assert.match(input.value, /^먼저 쓰던 말[\s\S]*반영 요청/);
    assert.equal(h.drafts.length, 1);
  }
});

test('a closed chat opens only on request, without a conversation it says so, and off there is no such line', () => {
  const h = desk(), [a] = three(h), say = hud(h, [a]);
  h.state.codex.chatDockMode = 'canvas';
  const selected = [];
  h.state.codexBridge.selectThread = (id, options) => selected.push([id, options]);
  assert.match(say('첫 의견'), /넣었습니다/);
  assert.deepEqual([h.chatOpened, selected], [undefined, []]);
  h.press(h.$('storyline-feedback-view-chat'));
  assert.equal(h.chatOpened, 1);
  assert.deepEqual(selected, [['talk-1', { openConversation: true }]]);
  h.press(h.$('storyline-feedback-toggle'));
  h.state.codex.threads = [];
  assert.match(say('둘째 의견'), /대화 창을 먼저/);
  assert.equal(h.drafts.length, 1);
  h.bridge(false);
  same(h.$('storyline-feedback-toggle'), null);
  assert.equal(h.api.storylineInsertStepFeedbackToChat({ storyline: {}, step: {}, stepIndex: 0, feedbackText: '말' }).ok, false);
});

// ---- the resource and memory summaries as widget cards ----

const HOUR = 3_600_000;
/** What GET /v1/resource-utilization answers, from the handler of the bridge itself. */
async function resources(telemetry = {}, quotas = 1) {
  let body;
  const now = Date.now(), handle = createResourceUtilizationHttpHandler({
    guard: () => true, send: (_res, _status, json) => { body = clone(json); }, now: () => now,
    telemetryOverride: { cpuPct: 12, memUsedRatio: 0.4, diskFreeGb: 90, batteryPct: 80, onAcPower: true, telemetryAvailable: true, ...telemetry },
    quotasOverride: ['주간 사용량', '월간 사용량'].slice(0, quotas).map((label, i) => ({ engineId: `engine-${i}`, label, usedRatio: 0.25, perishable: true, resetsAtMs: now + 5 * HOUR, windowStartMs: now - 100 * HOUR })),
    backlogOverride: { unresolvedConflicts: 4, openQuestions: 3, activeGoals: 0, nearDuplicateTopics: 2, pendingDreamTurns: 0 },
  });
  await handle({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1/v1/resource-utilization'));
  return body;
}
const rect = card => { const [width, height] = [parseFloat(card.style.width), parseFloat(card.style.height)], x = parseFloat(card.style.left), y = parseFloat(card.style.top); return { x, y, width, height, right: x + width, bottom: y + height }; };
const apart = (a, b) => a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;
const cardsOf = h => h.document.querySelectorAll('.egd-widget-card');

test('resources: two cards side by side on a free spot, one undo, renewed where they stand, and the storyline is left alone', async () => {
  let answer = await resources();
  const h = desk({ fetch: async () => ({ ok: true, json: async () => clone(answer) }) }), mine = three(h);
  h.api.command('choreograph', 'agenda-default', storyOf(mine));
  const story = h.tour(), kept = clone(h.api.store().list('agenda-default'));
  const button = h.document.documentElement.appendChild(h.document.createElement('button'));
  button.textContent = '현황 브리프';
  let closed = 0;
  const shown = await h.api.openResourceUtilizationBrief({ briefBtn: button, closePopover: () => { closed += 1; } });
  assert.deepEqual([shown.ok, shown.created, h.calls, h.shown, closed, button.textContent, button.disabled], [true, 2, ['/v1/resource-utilization'], [], 1, '현황 브리프', false]);
  const made = cardsOf(h).filter(card => !mine.includes(card)), [left, right] = made.map(rect);
  assert.equal(made.length, 2);
  assert.deepEqual([right.x - left.right, right.y], [24, left.y]);
  for (const card of made) for (const other of cardsOf(h)) if (other !== card) assert.ok(apart(rect(card), rect(other)), 'no card lies on another');
  assert.ok(made.every(card => h.bar(card)), 'they are widget cards like any other');
  assert.equal(h.tour(), story);
  assert.deepEqual(h.api.store().list('agenda-default'), kept);

  const spots = made.map(rect), words = made.map(held);
  const again = await h.api.openResourceUtilizationBrief();
  assert.deepEqual([again.created, cardsOf(h).length, made.map(rect)], [0, 5, spots], 'asked again there are not more cards');
  answer = await resources({ cpuPct: 91, memUsedRatio: 0.95 });
  const renewed = await h.api.openResourceUtilizationBrief();
  assert.deepEqual([renewed.created, renewed.updated > 0, cardsOf(h).length], [0, true, 5]);
  assert.notDeepEqual(made.map(held), words);
  h.state.undoCanvasLayout();
  assert.deepEqual([made.map(held), made.map(rect)], [words, spots], 'one undo brings back what they said');
  h.state.undoCanvasLayout();
  assert.deepEqual(namesOf(cardsOf(h)), namesOf(mine), 'and one more takes both away');
  h.state.redoCanvasLayout();
  assert.equal(cardsOf(h).length, 5);
  assert.equal(h.tour(), story);
  assert.deepEqual(h.warnings, []);
});

test('resources: with one of the two closed the other half comes back beside it, or on a free spot', async () => {
  const h = desk({ fetch: async () => ({ ok: true, json: () => resources() }) });
  await h.api.openResourceUtilizationBrief();
  const [first, second] = cardsOf(h), place = rect(second);
  second.remove();
  assert.equal((await h.api.openResourceUtilizationBrief()).created, 1);
  assert.deepEqual(rect(cardsOf(h)[1]), place);
  cardsOf(h)[1].remove();
  const wall = h.widget('chart', { x: place.x, y: place.y, width: 300, height: 300 });
  await h.api.openResourceUtilizationBrief();
  const [, , back] = cardsOf(h);
  assert.ok(apart(rect(back), rect(wall)) && apart(rect(back), rect(first)));
});

test('resources: a restart does not make a second pair, and a failed answer says so and draws nothing', async () => {
  const h = desk({ fetch: async () => ({ ok: true, json: () => resources() }) });
  await h.api.openResourceUtilizationBrief();
  const next = desk({ fetch: async () => ({ ok: true, json: () => resources({ cpuPct: 60 }) }) });
  next.api.restoreDeskSession(clone(h.api.serializeDeskSnapshot()));
  assert.equal((await next.api.openResourceUtilizationBrief()).created, 0);
  assert.equal(cardsOf(next).length, 2);
  for (const fetch of [async () => ({ ok: false }), async () => { throw new Error('away'); }, async () => ({ ok: true, json: async () => ({ ok: false }) })]) {
    const bad = desk({ fetch }), line = bad.document.documentElement.appendChild(bad.document.createElement('p'));
    assert.equal(await bad.api.openResourceUtilizationBrief({ feedbackEl: line }), null);
    assert.match(line.textContent, /[가-힣]/);
    assert.deepEqual([namesOf(cardsOf(bad)), bad.shown], [[], []]);
  }
});

test('resources: a card that only has the same id is not one of them: approvals and other widgets stay as they are, also after a restart', async () => {
  const fetch = async () => ({ ok: true, json: () => resources() }), first = desk({ fetch });
  await first.api.openResourceUtilizationBrief();
  const marks = cardsOf(first).map(card => card._widgetRecord.id);
  assert.equal(new Set(marks).size, 2);
  const h = desk({ fetch }), others = [
    ...['resource-utilization:metrics', marks[0], marks[1]].map((id, i) => h.widget({ ...ASK, id, requestId: `ask-${i}` }, SPOTS[i])),
    h.widget({ ...COMPARE, id: 'resource-utilization:metrics' }, { x: 560, y: 480, width: 420, height: 260 }),
  ];
  const was = others.map(held), bars = others.map(card => Boolean(h.bar(card)));
  const shown = await h.api.openResourceUtilizationBrief();
  assert.deepEqual([shown.created, shown.updated], [2, 0]);
  assert.deepEqual([others.map(held), others.map(card => Boolean(h.bar(card)))], [was, bars]);

  const next = desk({ fetch: async () => ({ ok: true, json: () => resources({ cpuPct: 60 }) }) });
  next.api.restoreDeskSession(clone(h.api.serializeDeskSnapshot()));
  const again = await next.api.openResourceUtilizationBrief();
  assert.deepEqual([again.created, again.updated > 0, cardsOf(next).length], [0, true, 6]);
  assert.deepEqual(others.map(({ id }) => held(next.document.getElementById(id))), was);

  // The mark itself is given by the Desk only: a widget that comes from an Agent does not keep it.
  const outside = h.api.withoutNativeBriefMark({ ...COMPARE, id: marks[0] });
  assert.equal(marks.some(mark => outside.id.startsWith(mark.split(':')[0])), false);
  assert.ok(VisualWidgets.validateVisualWidgetSpec(outside).ok);
  const plain = { ...COMPARE, id: 'my-own' };
  assert.equal(h.api.withoutNativeBriefMark(plain), plain);
  const command = between(source, "      if (safePayload.kind === 'widget') {", 'computeWidgetRecommendedSize(validated.widget)');
  assert.match(command, /validated\.widget = withoutNativeBriefMark\(validated\.widget\);/);
});

test('resources: a part the new answer does not have stays and says it is of an earlier one; one undo takes the whole change back', async () => {
  let answer = await resources();
  const h = desk({ fetch: async () => ({ ok: true, json: async () => clone(answer) }) });
  await h.api.openResourceUtilizationBrief();
  const [summary, tidy] = cardsOf(h), before = [summary, tidy].map(held), place = rect(tidy);
  answer = await resources({ cpuPct: 60 }, 2); // two quotas: their bars take the place of what there is to tidy up
  assert.equal((await h.api.openResourceUtilizationBrief()).created, 1);
  const [, , quotas] = cardsOf(h);
  assert.deepEqual([quotas._widgetRecord.title, tidy._widgetRecord.items.length], ['남은 할당량', before[1].items.length]);
  assert.match(tidy._widgetRecord.subtitle, /^지난 요약/);
  assert.equal(String(quotas._widgetRecord.subtitle).startsWith('지난 요약'), false);
  assert.ok(apart(rect(quotas), rect(tidy)) && apart(rect(quotas), rect(summary)));
  const marked = held(tidy);
  await h.api.openResourceUtilizationBrief();
  assert.deepEqual([held(tidy), cardsOf(h).length], [marked, 3], 'said once');
  h.state.undoCanvasLayout();
  assert.deepEqual([cardsOf(h).length, [summary, tidy].map(held), rect(tidy)], [2, before, place]);
  h.state.redoCanvasLayout();
  assert.deepEqual([cardsOf(h).length, held(tidy)], [3, marked]);
  answer = await resources();
  assert.equal((await h.api.openResourceUtilizationBrief()).created, 0, 'its part is back, so it is renewed where it stands');
  assert.deepEqual([held(tidy).subtitle || '', cardsOf(h)[2]._widgetRecord.subtitle.startsWith('지난 요약')], [before[1].subtitle || '', true]);
});

test('resources: the second half stays clear of shapes, Boards and frames as well', async () => {
  for (const kind of ['egd-canvas-shape', 'egd-board-region', 'frame', 'folded frame']) {
    const h = desk({ fetch: async () => ({ ok: true, json: () => resources() }) });
    await h.api.openResourceUtilizationBrief();
    const [first, second] = cardsOf(h), { x, y } = rect(second), box = { x, y, width: 320, height: 180, right: x + 320, bottom: y + 180 };
    second.remove();
    if (kind.endsWith('frame')) {
      const folded = kind !== 'frame';
      h.state.entityFrames.restoreFrame({ frameId: 'frame-1', label: '묶음', cardIds: [], bounds: { x, y, width: folded ? 4000 : 320, height: folded ? 4000 : 180 }, ...(folded ? { collapsed: true, collapsedSize: { width: 320, height: 180 } } : {}) });
    } else {
      const shape = h.document.getElementById('egd-canvas-layer').appendChild(h.document.createElement('div'));
      shape.className = kind;
      Object.assign(shape.style, { left: `${x}px`, top: `${y}px`, width: '320px', height: '180px' });
    }
    assert.equal((await h.api.openResourceUtilizationBrief()).created, 1, kind);
    const back = rect(cardsOf(h)[1]);
    assert.ok(apart(back, box) && apart(back, rect(first)), kind);
    if (kind === 'folded frame') assert.ok(back.x < 1600 && back.y < 1000, 'only the room it takes now counts');
  }
});

test('resources: an answer that comes when the person is elsewhere draws nothing; asked again there it is a new question', async () => {
  const waiting = [], fetch = () => new Promise(resolve => { waiting.push(async body => resolve({ ok: true, json: async () => body })); });
  const legacy = { ok: true, brief: { kind: 'resource-utilization', blocks: [] } };
  const line = h => h.document.documentElement.appendChild(h.document.createElement('p')), ask = (h, more = {}) => h.api.openResourceUtilizationBrief(more);
  {
    const h = desk({ fetch }), [a, b] = three(h);
    h.save([a], 'board-1');
    const first = h.state.boards.activeProjectionId;
    h.save([b], 'board-2');
    h.api.selectBoardProjection(first);
    h.camera = [];
    const button = h.document.documentElement.appendChild(h.document.createElement('button')), said = line(h);
    button.textContent = '현황 브리프';
    const old = ask(h, { briefBtn: button, feedbackEl: said });
    assert.equal(ask(h).constructor, Promise);
    assert.equal(h.calls.length, 1, 'asked twice in one place is one question');
    h.api.selectBoardProjection(boardNow(h, 'board-2').id);
    const fresh = ask(h, { briefBtn: button });
    assert.equal(h.calls.length, 2);
    await waiting.shift()(await resources());
    assert.equal(await old, null);
    assert.deepEqual([cardsOf(h).length, h.camera, said.textContent, button.disabled], [3, [], '', true], 'no card, no way of the camera, no word of a failure, and the button still waits for the new one');
    await waiting.shift()(await resources());
    assert.equal((await fresh).created, 2);
    assert.deepEqual([button.disabled, button.textContent, h.warnings], [false, '현황 브리프', []]);
  }
  for (const on of [true, false]) {
    const h = desk({ on, fetch }), said = line(h), old = ask(h, { feedbackEl: said });
    h.bridge(!on);
    const fresh = ask(h);
    assert.deepEqual(h.calls, on ? ['/v1/resource-utilization', '/v1/resource-utilization/brief'] : ['/v1/resource-utilization/brief', '/v1/resource-utilization'], 'each goes the way of its moment');
    await waiting.shift()(on ? await resources() : legacy);
    assert.equal(await old, null);
    assert.deepEqual([cardsOf(h).length, h.shown.length, said.textContent], [0, 0, '']);
    await waiting.shift()(on ? legacy : await resources());
    assert.equal((await fresh).ok, true);
    assert.deepEqual([cardsOf(h).length, h.shown.length], on ? [0, 1] : [2, 0]);
  }
});

test('resources: with the switch turned off and on again the older question is over: it is not taken for the new one, and its answer or failure is not heard', async () => {
  const legacy = title => ({ ok: true, brief: { kind: 'resource-utilization', title, blocks: [] } });
  const waiting = [], fetch = () => new Promise((resolve, reject) => { waiting.push({ answer: async body => resolve({ ok: true, json: async () => body }), fail: () => reject(new Error('cut off')) }); });
  const begin = on => {
    waiting.length = 0;
    const h = desk({ on, fetch }), said = h.document.documentElement.appendChild(h.document.createElement('p'));
    return Object.assign(h, { said, closed: 0, ask: () => h.api.openResourceUtilizationBrief({ feedbackEl: said, closePopover: () => { h.closed += 1; } }) });
  };
  const seen = h => JSON.stringify([cardsOf(h).map(card => [card.id, card._widgetRecord, card.style.left, card.style.top]), h.camera, h.notices, h.said.textContent, h.closed, h.shown.length]);
  const now = await resources({ cpuPct: 91 }), before = await resources({ cpuPct: 12 });
  assert.notDeepEqual(now, before);
  for (const late of ['answer', 'fail']) {
    const h = begin(true), old = h.ask();
    h.bridge(false);
    h.bridge(true);
    const fresh = h.ask();
    assert.equal(waiting.length, 2, 'asked again, although nothing was asked while it was off');
    await waiting[1].answer(now);
    assert.equal((await fresh).ok, true);
    const shown = seen(h);
    assert.ok(shown.includes('91') && h.closed === 1);
    await waiting[0][late](before);
    assert.equal(await old, null);
    assert.equal(seen(h), shown, `${late}: the newer cards stay as they are`);
  }
  for (const late of ['answer', 'fail']) { // the older one comes first
    const h = begin(true), empty = seen(h), old = h.ask();
    h.bridge(false);
    h.bridge(true);
    const fresh = h.ask();
    await waiting[0][late](before);
    assert.equal(await old, null);
    assert.equal(seen(h), empty, `${late}: nothing is drawn or said`);
    assert.equal(h.ask().constructor, Promise);
    assert.equal(waiting.length, 2, 'the new question is still the one that is waited for');
    await waiting[1].answer(now);
    assert.equal((await fresh).created, cardsOf(h).length);
  }
  { // the same the other way round, for the older summary
    const h = begin(false), old = h.ask();
    h.bridge(false);
    h.ask();
    assert.equal(waiting.length, 1, 'never turned: one question, as before');
    h.bridge(true);
    h.bridge(false);
    const fresh = h.ask();
    assert.equal(waiting.length, 2);
    await waiting[1].answer(legacy('새 요약'));
    assert.equal((await fresh).ok, true);
    await waiting[0].answer(legacy('옛 요약'));
    assert.equal(await old, null);
    assert.deepEqual([h.shown.map(brief => brief.title), h.said.textContent], [['새 요약'], '']);
  }
});

const node = (id, label, extra = {}) => ({ id, label, type: 'world_subject', layer: 'virtual', summary: label, aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: label, ...extra });
const fact = (id, about, value, extra = {}) => node(id, `${about} 사실`, { type: 'fact', about, subjectId: about, timeSlice: 'present', summary: value, value, body: value, ...extra });
const memory = () => ({
  schemaVersion: 3, windowLog: true, mapV2: true, snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [],
  nodes: [node('server', '회사 서버'), node('release', '배포'), fact('f-1', 'server', 'GPU는 두 장이다'), fact('f-2', 'server', '백업은 새벽 3시다'), fact('f-3', 'release', '배포는 목요일이다')],
  edges: [{ id: 'e-1', source: 'server', target: 'release', relation: 'related_to', kind: 'related_to' }],
});

test('memory: a topic and the whole become widget cards of their own, made from the view and the graph of the same moment', () => {
  const h = desk(), graph = memory(), hvm = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'server' }), open = h.api.onOpenVisualBrief.openNativeOntologyBrief;
  const never = () => assert.fail('there is enough for the cards');
  const topic = open({ mode: 'subject', subjectId: 'server', hvm, graph, legacyBrief: never });
  assert.equal(topic.ok, true);
  assert.match(cardsOf(h)[0]._widgetRecord.title, /회사 서버/);
  const whole = open({ mode: 'overview', hvm, graph, legacyBrief: never });
  assert.equal(whole.ok, true);
  assert.notEqual(whole.bundleKey, topic.bundleKey);
  assert.equal(cardsOf(h).length, topic.created + whole.created);
  assert.deepEqual([open({ mode: 'subject', subjectId: 'server', hvm, graph }).created, h.shown], [0, []]);
});

test('memory: a topic with a long name is known again after a restart, and two that start alike are not taken for one', () => {
  const ask = (h, graph, subjectId) => h.api.onOpenVisualBrief.openNativeOntologyBrief({ mode: 'subject', subjectId, hvm: MapV2.buildOntologyWorldLoopModel(graph, { subjectId }), graph, legacyBrief: () => assert.fail('there is enough for the cards') });
  for (const length of [10, 38, 39, 40, 46, 48, 60]) {
    const [id, twin] = ['a', 'b'].map(end => `${'topic-'.repeat(12).slice(0, length - 1)}${end}`);
    const graph = JSON.parse(JSON.stringify(memory()).replaceAll('"server"', JSON.stringify(id)).replaceAll('"release"', JSON.stringify(twin)));
    let h = desk();
    const made = ask(h, graph, id);
    assert.ok(made.ok && made.created > 0, String(length));
    assert.ok(cardsOf(h).every(card => card._widgetRecord.id.length <= 64));
    for (let round = 0; round < 2; round += 1) {
      const next = desk();
      next.api.restoreDeskSession(clone(h.api.serializeDeskSnapshot()));
      assert.deepEqual([ask(next, graph, id).created, cardsOf(next).length], [0, made.created], `${length}, restart ${round + 1}`);
      h = next;
    }
    const other = ask(h, graph, twin);
    assert.deepEqual([other.updated, cardsOf(h).length], [0, made.created + other.created], `${length}: a topic of its own`);
  }
});

test('memory: with too little for them the older summary comes as widget cards, and only then as it was', () => {
  const h = desk(), open = h.api.onOpenVisualBrief.openNativeOntologyBrief, empty = { mode: 'overview', hvm: { topics: [] }, graph: { nodes: [], edges: [] } };
  const older = { id: 'brief-1', kind: 'ontology-overview', title: '기억 요약', blocks: [{ type: 'metrics', items: [{ label: '주제', value: '3' }, { label: '충돌', value: '1' }] }] };
  const shown = open({ ...empty, legacyBrief: () => older });
  assert.deepEqual([shown.ok, shown.created > 0, h.shown], [true, true, []]);
  const nothing = { id: 'brief-2', kind: 'unknown', blocks: [] };
  assert.equal(open({ ...empty, legacyBrief: () => nothing }).legacy, true);
  assert.deepEqual(h.shown, [nothing]);
  assert.equal(open(empty).ok, false);
});

test('memory: the two buttons hand over the view with its graph when it is on, and the older summary when it is off', () => {
  const request = new Function('deps', 'onOpenVisualBrief', `${between(ontology, '  function ontologyBriefRequest(', '\n  }\n')}\n  }\n return ontologyBriefRequest;`);
  const open = Object.assign(() => 'older', { openNativeOntologyBrief: () => 'cards' }), older = () => 'brief', native = { mode: 'overview', hvm: {}, graph: {} };
  const on = request({ state: { deskAuthoringPlusUi: true } }, open)(native, older);
  assert.deepEqual([on.open, on.build()], [open.openNativeOntologyBrief, { ...native, legacyBrief: older }]);
  for (const [deps, handler] of [[{ state: {} }, open], [{}, open], [{ state: { deskAuthoringPlusUi: true } }, () => 'older']]) assert.deepEqual(request(deps, handler)(native, older), { build: older, open: null });
  assert.match(ontology, /ontologyBriefRequest\(\{ mode: 'overview', hvm, graph \}/);
  assert.match(ontology, /ontologyBriefRequest\(\{ mode: 'subject', subjectId: targetSubjectId, hvm: listModel, graph \}/);
  assert.equal(ontology.match(/request\.open \|\| openBriefHandler/g).length, 2);
});

// ---- a widget an Agent laid ----

test('a widget an Agent laid is still its own after the window was closed and opened, so it can take it back', () => {
  const h = desk(), next = desk();
  for (const { own, document, window, state, api } of [h, next]) own.agentDesk = AgentDesk.createAgentDesk({ document, window, state, el: api.el, clean: String, frames: () => [],
    isCard: api.isDeskCanvasCard, isLarge: () => false, kindOf: api.cardKindForPersistence, geometry: api.persistentEntityGeometry });
  const laid = [COMPARE, POINTS, 'chart', 'diagram', ASK].map((spec, i) => h.widget(spec, { x: 60 + i * 440, y: 80, width: 420, height: 260 })), person = h.widget('chart', SPOTS[2]);
  for (const card of laid) assert.ok(h.own.agentDesk.mark(card, { agent: { name: 'claude-code', run: 'aaaa1111' }, why: '견적 비교' }));
  assert.equal(next.api.restoreDeskSession(clone(h.api.serializeDeskSnapshot())), true);
  const back = card => next.document.getElementById(card.id) || assert.fail('it is back');
  for (const card of laid) assert.equal(back(card).querySelector('.egd-card-origin')?.textContent, 'AI가 놓음');
  assert.equal(back(person).querySelector('.egd-card-origin'), null);
  assert.deepEqual(laid.map(card => back(card)._agentMark), laid.map(card => card._agentMark));
  assert.deepEqual([...laid, person].map(card => next.own.agentDesk.touched(back(card))), [...laid.map(() => null), AgentDesk.KEPT.person], 'nothing says that the person changed it, and the card of the person stays theirs');
});

// ---- a card that will not go ----

test('a Board or a Desk that has to stay, because a card in it will not go, has lost none of its cards', async () => {
  const h = desk(), cards = three(h), here = () => cards.map(card => card.isConnected);
  h.save(cards, 'board-1');
  let written = false;
  cards[2]._beforeClose = async () => written; // a file card whose last words could not be written down: the local server is away
  assert.equal(await h.api.finishAgendaClose({ saveFirst: true }), false);
  assert.deepEqual([here(), h.notices.length], [[true, true, true], 1], 'the notice says that the Board was kept, and it was');
  assert.equal(await h.api.clearCanvasEntitiesForRestore(), false);
  assert.deepEqual(here(), [true, true, true], 'a point of the past that could not be drawn leaves the Desk as it is');
  written = true;
  assert.equal(await h.api.finishAgendaClose(), true);
  assert.deepEqual(here(), [false, false, false]);
});

test('two files and a terminal in one Board: when the last of them has to stay, none of them has gone', async () => {
  for (const close of ['finishAgendaClose', 'clearCanvasEntitiesForRestore']) {
    const h = desk(), cards = three(h), here = () => cards.map(card => card.isConnected), told = [], may = { second: false, terminal: true };
    h.save(cards, 'board-1');
    // A file closes for good when it is told to. Asked first, it writes its words down and stays in use.
    for (const [i, name] of ['first', 'second'].entries()) {
      cards[i]._fileView = { hasInput: () => true };
      cards[i]._mayClose = async () => { told.push(`${name}?`); return name === 'first' || may.second; };
      cards[i]._beforeClose = async () => { told.push(`${name} closes`); return true; };
    }
    cards[2]._closeOwnedRuntime = async () => { told.push('terminal ends'); return may.terminal; };
    assert.equal(await h.api[close](), false);
    assert.deepEqual([told, here()], [['first?', 'second?'], [true, true, true]], `${close}: no file is closed and no terminal ended for a Board that stays`);
    told.length = 0; may.second = true; may.terminal = false;
    assert.equal(await h.api[close](), false);
    assert.deepEqual([told, here()], [['first?', 'second?', 'terminal ends'], [true, true, true]], `${close}: a terminal that goes on running keeps the files, too`);
    told.length = 0; may.terminal = true;
    assert.notEqual(await h.api[close](), false);
    assert.deepEqual([told, here()], [['first?', 'second?', 'terminal ends', 'first closes', 'second closes'], [false, false, false]], close);
  }
});

// ---- the rules of the house ----

test('styles: one block at the end of the look, only with its own tokens, and nothing written as markup', () => {
  const [begin, end] = ['BEGIN', 'END'].map(edge => `/* EGD-DESIGN-V9-DESK-AUTHORING-PLUS-${edge} */`), block = between(css, begin, end);
  assert.deepEqual([css.split(begin).length, css.split(end).length], [2, 2]);
  assert.ok(css.indexOf('/* EGD-DESIGN-V9-PROCEDUREAUTO-END */') < css.indexOf(begin) && css.indexOf(end) < css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */'));
  const rules = block.replace(/\/\*[\s\S]*?\*\//g, ''), before = css.slice(0, css.indexOf(begin));
  for (const never of [/:has\(/, /#[0-9a-f]{3,8}\b(?![^{]*\{)/i, /\b(?:rgba?|hsla?|oklch)\(/, /outline:\s*none/, /backdrop-filter|[^-]filter:/, /prefers-color-scheme/, /data-egd-theme/, /!important/]) assert.doesNotMatch(rules, never);
  for (const selector of splitTop([...rules.matchAll(/([^{}]+)\{/g)].map(([, head]) => head.trim()).filter(head => !head.startsWith('@')).join(','), /,/)) assert.ok(selector.startsWith(':root.egd-design-virtual'), selector);
  for (const [, token] of rules.matchAll(/var\((--[\w-]+)/g)) assert.ok(before.includes(`${token}:`) || rules.includes(`${token}:`), `${token} is a token of the house`);
  const quadrant = rules.split('> .egd-widget-card[data-egd-author-quadrant]')[1]?.split('}')[0];
  for (const mode of ['.egd-side-dock-card', '.egd-card-collapsed', '.egd-card-fullscreen', '.egd-card-focus-framed', '.egd-card-focus-split-secondary']) assert.ok(quadrant?.includes(mode));
  assert.match(quadrant, /min-height:\s*var\(--egdv-author-quadrant-min\)/);
  assert.match(rules, /input\.egd-author-input\[type="number"\][^{]*\{[^}]*appearance:\s*textfield/);
  assert.match(rules, /#egd-storyline-hud\[data-playing="true"\]\s*\{[^}]*max-width:[^}]*--egdv-author-hud-room/);
  assert.match(rules, /\.egd-storyline-author-row[^{}]+\{[^}]*text-overflow: ellipsis/);
  assert.match(rules, /\.egd-storyline-author > \.egd-storyline-full-title \{[^}]*bottom: calc\(100% \+ 8px\)/);
  assert.match(rules, /\.egd-storyline-author > \.egd-storyline-full-title\[data-inline\] \{ position: static/);
  assert.match(rules, /#egd-storyline-hud\[data-egd-above-reopen\] \{[^}]*bottom: max\(84px, var\(--egdv-author-reopen-bottom\)\)/);
  assert.doesNotMatch(ZONE, /innerHTML|outerHTML|insertAdjacentHTML/);
  for (const text of [ZONE, block, readFileSync(new URL(import.meta.url), 'utf8')]) assert.equal(text.includes(LONG_DASH), false);
  assert.ok(existsSync(at('overlay/resources/EGDeskVisualBriefHost.sys.mjs')), 'the older summaries are still there to go back to');
});
