// 임시 이름 (Lane LOOKOFFCHROME, 대표님 결정 16번 대안 (나), 기본 꺼짐):
// EGDESK_CARD_CHROME_LOOKOFF / cardChromeLookOff flag verification:
//   1. Flag registration (default OFF, strictly === 'on') & surface wiring & resolveCardChromeLayerActive truth table
//   2. Look-OFF injected CSS token-only & selector-scope hygiene (zero color literals, zero --egdv-* tokens, zero outline:none)
//   3. Mock DOM lifecycle: Flag OFF negative control, Flag ON + Look OFF (chrome + ring kept, quickbar hidden),
//      Look ON invariance, mid-session Look flip ON<->OFF, and clean teardown on disable/destroy
//   4. Headless Gecko computed-style & interaction proof across 0.4x / 1.0x / 2.0x:
//      Look OFF + Flag OFF (negative control), Look OFF + Flag ON (chrome + ring + legacy hidden),
//      and Look ON invariance (Flag ON === Flag OFF)
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const surfaceJs = readFileSync(surfaceJsPath, 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const chromeLayerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
const chromeOverlaysModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8');
const timerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskSystemTimer.sys.mjs'), 'utf8');
const scrollRailModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8');

const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const chromeLayerDataUrl = toDataUrl(chromeLayerModuleSrc);
const chromeOverlaysDataUrl = toDataUrl(chromeOverlaysModuleSrc);
const scrollRailDataUrl = toDataUrl(scrollRailModuleSrc.replace("from './EGDeskSystemTimer.sys.mjs'", `from '${toDataUrl(timerModuleSrc)}'`));

function createMockDom() {
  const byId = new Map();
  class MockNode {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = { setProperty(k, v) { this[k] = String(v); } };
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this._offsetWidth = 0;
      this._offsetHeight = 0;
      this.listeners = new Map();
      const self = this;
      this.classList = {
        add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
    get parentElement() { return this.parentNode; }
    get isConnected() {
      for (let cur = this; cur; cur = cur.parentNode) if (cur === doc.documentElement) return true;
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return this._offsetWidth || parseFloat(this.style.width) || 0; }
    set offsetWidth(v) { this._offsetWidth = v; }
    get offsetHeight() { return this._offsetHeight || parseFloat(this.style.height) || 0; }
    set offsetHeight(v) { this._offsetHeight = v; }
    setAttribute(k, v) {
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) { return k === 'id' ? (this.id || null) : (this.attrs.has(k) ? this.attrs.get(k) : null); }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...kids) { for (const k of kids) this.appendChild(k); }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    matchesSimple(sel) {
      const s = sel.trim();
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.id === s.slice(1);
      const attr = s.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
      if (attr) {
        const val = this.getAttribute(attr[1]);
        return attr[2] === undefined ? val !== null : val === attr[2];
      }
      return this.localName === s.toLowerCase();
    }
    querySelectorAll(sel) {
      const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
      const directOnly = parts.every(p => p.startsWith(':scope > '));
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (parts.some(p => c.matchesSimple(p))) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type, init = {}) {
      const ev = {
        type,
        button: 0,
        target: this,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...init,
      };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      return ev;
    }
  }

  const root = new MockNode('html');
  const head = new MockNode('head');
  root.appendChild(head);
  const doc = {
    documentElement: root,
    head,
    createElement: (tag) => new MockNode(tag),
    createElementNS: (_ns, tag) => new MockNode(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win, root, head, viewport, layer };
}

test('1. Flag registration (default OFF): EGDESK_CARD_CHROME_LOOKOFF strictly gated on === "on" and wired in surface', () => {
  execFileSync(process.execPath, ['--check', surfaceJsPath], { encoding: 'utf8' });
  assert.equal(CardChromeLayer.CARD_CHROME_LOOKOFF_FLAG, 'EGDESK_CARD_CHROME_LOOKOFF');
  assert.equal(CardChromeLayer.CARD_CHROME_LOOKOFF_CAPABILITY, 'cardChromeLookOff');
  assert.equal(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR, 'data-egd-card-chrome-lookoff');
  assert.equal(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID, 'egd-card-chrome-lookoff-style');
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CARD_CHROME_LOOKOFF'),
    'EGDESK_CARD_CHROME_LOOKOFF registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  const capLine = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_CARD_CHROME_LOOKOFF') && l.includes('{ cardChromeLookOff: true }'));
  assert.ok(capLine, 'codex-bridge-server advertises cardChromeLookOff strictly when EGDESK_CARD_CHROME_LOOKOFF === "on"');
  const expr = capLine.replace(/^\.\.\./, '').replace(/,$/, '');
  const evalCap = (env) => Function('process', `return (${expr});`)({ env });
  for (const offVal of [undefined, '', 'off', '0', 'false', 'no', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap({ EGDESK_CARD_CHROME_LOOKOFF: offVal }), {}, `${String(offVal)} omits cardChromeLookOff`);
  }
  assert.deepEqual(evalCap({ EGDESK_CARD_CHROME_LOOKOFF: 'on' }), { cardChromeLookOff: true }, '=on enables cardChromeLookOff');

  // Capability helper & active resolver truth table
  assert.equal(CardChromeLayer.isCardChromeLookOffCapEnabled(null), false);
  assert.equal(CardChromeLayer.isCardChromeLookOffCapEnabled({}), false);
  assert.equal(CardChromeLayer.isCardChromeLookOffCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isCardChromeLookOffCapEnabled({ capabilities: { cardChromeLookOff: false } }), false);
  assert.equal(CardChromeLayer.isCardChromeLookOffCapEnabled({ capabilities: { cardChromeLookOff: 'on' } }), false);
  assert.equal(CardChromeLayer.isCardChromeLookOffCapEnabled({ capabilities: { cardChromeLookOff: true } }), true);

  // resolveCardChromeLayerActive: keepInLookOff defaults false (= baseline HEAD), only activates Look OFF when true
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: true }), true);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: false }), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: false, lookOn: true }), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: false, lookOn: false }), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: false, keepInLookOff: false }), false);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: false, keepInLookOff: true }), true);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: true, lookOn: true, keepInLookOff: true }), true);
  assert.equal(CardChromeLayer.resolveCardChromeLayerActive({ capEnabled: false, lookOn: false, keepInLookOff: true }), false);

  // Surface wiring + virtual class name stays out of surface JS
  assert.match(surfaceJs, /let cardChromeLookOffCapEnabled = false;/);
  assert.match(surfaceJs, /isCardChromeLookOffCapEnabled/);
  assert.match(surfaceJs, /setKeepInLookOff\?\.\(cardChromeLookOffCapEnabled\)/);
  assert.match(surfaceJs, /initialKeepInLookOff:/);
  assert.equal(surfaceJs.split('egd-design-virtual').length - 1, 0, 'surface JS keeps class literal inside module');
});

test('2. Look-OFF CSS hygiene: scoped strictly to :root:not(.egd-design-virtual), zero color literals, zero --egdv-* tokens, only existing base :root tokens, zero outline:none', () => {
  const lookOffCss = CardChromeLayer.buildCardChromeLookOffCss();
  const bare = lookOffCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero color literals in Look-OFF CSS');
  assert.doesNotMatch(bare, /--egdv-/i, 'zero Look-ON-only --egdv-* tokens in Look-OFF CSS');

  // Verify every referenced --egd-* token exists in base :root (lines 1..17856 before EGD-DESIGN-VIRTUAL-BEGIN)
  const lookBeginIdx = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(lookBeginIdx > 0);
  const baseCss = surfaceCss.slice(0, lookBeginIdx);
  const baseDefinedTokens = new Set([...baseCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map(m => m[1]));
  const usedTokens = [...new Set([...bare.matchAll(/var\((--[a-z0-9-]+)/gi)].map(m => m[1]))];
  assert.ok(usedTokens.length >= 12, `uses base --egd-* tokens (${usedTokens.length})`);
  for (const tok of usedTokens) {
    assert.ok(baseDefinedTokens.has(tok), `token ${tok} must be defined in base :root (Look OFF)`);
  }

  const rules = readCssRules(lookOffCss);
  assert.ok(rules.length >= 40, `Look-OFF CSS defines full chrome + ring rule set (${rules.length})`);
  const requiredPrefix = /^:root:not\(\.egd-design-virtual\)\[data-egd-card-chrome-layer="1"\]\[data-egd-card-chrome-lookoff="1"\]/;
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, requiredPrefix, `selector must be strictly scoped to Look OFF + flag ON: ${sel}`);
    }
    for (const [prop, rawVal] of rule.declarations) {
      const val = String(rawVal || '').trim();
      if (prop === 'outline' || prop === 'outline-width' || prop === 'outline-style') {
        assert.doesNotMatch(val, /^(?:none|0)\b/i, `must not strip focus outlines (${prop}: ${val})`);
      }
    }
  }
});

test('3. Mock DOM lifecycle: Flag OFF negative control, Flag ON + Look OFF (chrome + ring kept, quickbar hidden), Look ON invariance, mid-session flips, destroy cleanup', () => {
  const { doc, win, root, viewport, layer } = createMockDom();
  const camera = { pan: { x: 40, y: 68 }, zoom: 1 };
  const state = { activeEntityId: 'card-chat', zoom: 1, pan: camera.pan, cardFullscreen: null, surface: {} };

  const chatCard = doc.createElement('section');
  chatCard.id = 'card-chat';
  chatCard.className = 'egd-canvas-card egd-chat-card egd-entity-active';
  Object.assign(chatCard.style, { left: '80px', top: '80px', width: '420px', height: '420px', zIndex: '40010' });
  chatCard.offsetWidth = 420;
  chatCard.offsetHeight = 420;
  const header = doc.createElement('div');
  header.className = 'egd-chat-card-header';
  chatCard.appendChild(header);
  layer.appendChild(chatCard);

  const actions = [];
  let overlays = null;
  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    onActiveChange: (active) => { overlays?.setEnabled?.(active); },
    onLookChange: () => { overlays?.syncNow?.(); },
    initialEnabled: true,
    initialKeepInLookOff: false,
  });
  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer.host,
    state,
    getCamera: () => camera,
    enterFocusView: (c) => actions.push(`focus:${c.id}`),
    pinToSideDock: (c) => actions.push(`side-dock:${c.id}`),
    closeCard: (c) => actions.push(`close:${c.id}`),
    initialEnabled: chromeLayer.isEnabled(),
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
  });

  // (a) Negative control: Look OFF + Flag OFF -> exact baseline HEAD behavior
  assert.equal(chromeLayer.isEnabled(), false);
  assert.equal(chromeLayer.isLookOffFallbackActive(), false);
  assert.equal(chromeLayer.host.hidden, true);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), null);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR), null);
  assert.equal(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID), null);
  assert.equal(overlays.isEnabled(), false);
  assert.equal(overlays.getRingCount(), 0);
  assert.equal(overlays.quickbar.hidden, true);

  // (b) Turn Flag ON while Look is OFF -> chrome layer + selection ring active, Look-OFF <style> mounted, quickbar stays hidden
  chromeLayer.setKeepInLookOff(true);
  chromeLayer.syncNow();
  overlays.syncNow();
  assert.equal(chromeLayer.isEnabled(), true);
  assert.equal(chromeLayer.isLookOffFallbackActive(), true);
  assert.equal(chromeLayer.host.hidden, false);
  assert.equal(chromeLayer.getEntryCount(), 1);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), '1');
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR), '1');
  assert.ok(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID), 'Look-OFF <style> mounted');
  assert.equal(overlays.isEnabled(), true);
  assert.equal(overlays.getRingCount(), 1, 'selection ring rendered in Look OFF + Flag ON');
  assert.equal(overlays.quickbar.hidden, true, 'quickbar stays hidden in Look OFF');
  assert.equal(overlays.quickbar.getAttribute('aria-hidden'), 'true');
  for (const btn of overlays.quickbar.children) btn.dispatch('click');
  assert.deepEqual(actions, [], 'quickbar triggers zero clicks in Look OFF');

  // (c) Mid-session Look flip OFF -> ON while Flag stays ON -> Look-OFF <style> unmounted, quickbar activates (Look ON invariance)
  root.classList.add('egd-design-virtual');
  chromeLayer.refreshLook();
  chromeLayer.syncNow();
  overlays.syncNow();
  assert.equal(chromeLayer.isEnabled(), true);
  assert.equal(chromeLayer.isLookOffFallbackActive(), false, 'Look-OFF fallback unmounts when Look turns ON');
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR), null, 'Look-OFF attr removed when Look turns ON');
  assert.equal(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID), null, 'Look-OFF <style> removed when Look turns ON');
  assert.equal(overlays.getRingCount(), 1);
  assert.equal(overlays.quickbar.hidden, false, 'quickbar activates when Look turns ON');
  overlays.quickbar.querySelector('[data-action="focus"]').dispatch('click');
  assert.deepEqual(actions, ['focus:card-chat']);

  // (d) Mid-session Look flip ON -> OFF while Flag stays ON -> Look-OFF <style> remounts, quickbar hides again, ring stays
  actions.length = 0;
  root.classList.remove('egd-design-virtual');
  chromeLayer.refreshLook();
  chromeLayer.syncNow();
  overlays.syncNow();
  assert.equal(chromeLayer.isEnabled(), true);
  assert.equal(chromeLayer.isLookOffFallbackActive(), true);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR), '1');
  assert.ok(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID));
  assert.equal(overlays.getRingCount(), 1);
  assert.equal(overlays.quickbar.hidden, true);

  // (e) Flip Flag back OFF while Look is OFF -> returns cleanly to baseline HEAD state
  chromeLayer.setKeepInLookOff(false);
  assert.equal(chromeLayer.isEnabled(), false);
  assert.equal(chromeLayer.isLookOffFallbackActive(), false);
  assert.equal(chromeLayer.getEntryCount(), 0);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), null);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR), null);
  assert.equal(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID), null);
  assert.equal(overlays.isEnabled(), false);
  assert.equal(overlays.getRingCount(), 0);

  // (f) Re-enable then destroy -> leaves zero style/attr residue
  chromeLayer.setKeepInLookOff(true);
  assert.ok(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID));
  overlays.destroy();
  chromeLayer.destroy();
  assert.equal(doc.getElementById(CardChromeLayer.CARD_CHROME_LOOKOFF_STYLE_ID), null);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LOOKOFF_ROOT_ATTR), null);
  assert.equal(root.getAttribute(CardChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), null);
});

test('4. Headless Gecko proof across 0.4x / 1.0x / 2.0x: Look OFF Flag OFF vs ON (chrome bar 32px + 2px ring + hidden legacy chrome) and Look ON invariance', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-lookoff-flag-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';

    const layerMod = await import(${JSON.stringify(chromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(chromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(scrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:relative; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; inset:0; transform-origin:0 0; transform:translate(40px, 68px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const makeCard = ({ id, cls, headerHtml, left, top, width, height, z }) => {
      const card = document.createElement('section');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window ' + cls;
      card.style.cssText = 'position:absolute; left:' + left + 'px; top:' + top + 'px; width:' + width + 'px; height:' + height + 'px; z-index:' + z + ';';
      card.innerHTML = headerHtml
        + '<div class="egd-card-body"><div class="egd-codex-messages" style="height:260px; overflow-y:auto;"><div style="height:1200px; flex:none;">content</div></div></div>'
        + '<div class="egd-card-resize-hit egd-card-resize-hit-se"></div>';
      layer.appendChild(card);
      return card;
    };

    const chatCard = makeCard({
      id: 'card-chat',
      cls: 'egd-chat-card egd-entity-active',
      left: 80, top: 80, width: 420, height: 420, z: 40010,
      headerHtml:
        '<div class="egd-chat-card-head"><div class="egd-chat-card-header">'
        + '<span class="egd-card-dot egd-card-dot-close" role="button"></span>'
        + '<span class="egd-card-dot egd-card-dot-min" role="button"></span>'
        + '<span class="egd-card-dot egd-card-dot-max" role="button"></span>'
        + '<span class="egd-chat-card-title">대화 창</span>'
        + '</div></div>',
    });
    const browserCard = makeCard({
      id: 'card-browser',
      cls: 'egd-browser-card',
      left: 600, top: 80, width: 480, height: 420, z: 40009,
      headerHtml:
        '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">'
        + '<span class="egd-card-dot egd-card-dot-close" role="button"></span>'
        + '<span class="egd-card-dot egd-card-dot-min" role="button"></span>'
        + '<span class="egd-card-dot egd-card-dot-max" role="button"></span>'
        + '<strong class="egd-card-page-title">브라우저 창</strong>'
        + '</div><div class="egd-desk-window-toolbar">toolbar</div></div>',
    });

    const camera = { pan: { x: 40, y: 68 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-chat', cardFullscreen: null, surface: {} };
    let chromeLayer = null;
    let overlays = null;
    let rail = null;
    const isChromeOn = () => Boolean(chromeLayer?.isEnabled?.());

    const dotCounts = { max: 0, min: 0, close: 0 };
    browserCard.querySelector('.egd-card-dot-max').addEventListener('click', () => { dotCounts.max += 1; });
    browserCard.querySelector('.egd-card-dot-min').addEventListener('click', () => { dotCounts.min += 1; });
    browserCard.querySelector('.egd-card-dot-close').addEventListener('click', () => { dotCounts.close += 1; });

    const bindLegacyHeaderDrag = (card, headerSel) => {
      const header = card.querySelector(headerSel);
      let drag = null;
      header.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('.egd-card-dot')) return;
        if (isChromeOn()) return;
        drag = { sx: ev.clientX, sy: ev.clientY, left: parseFloat(card.style.left) || 0, top: parseFloat(card.style.top) || 0 };
        ev.preventDefault();
      });
      window.addEventListener('mousemove', (ev) => {
        if (!drag) return;
        card.style.left = (drag.left + (ev.clientX - drag.sx) / camera.zoom) + 'px';
        card.style.top = (drag.top + (ev.clientY - drag.sy) / camera.zoom) + 'px';
      });
      window.addEventListener('mouseup', () => { drag = null; });
    };
    bindLegacyHeaderDrag(chatCard, '.egd-chat-card-header');
    bindLegacyHeaderDrag(browserCard, '.egd-desk-window-titlebar');

    chromeLayer = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
      onActiveChange: (active) => {
        overlays?.setEnabled?.(active);
        rail?.syncGeometry?.();
        rail?.sync?.();
      },
      onLookChange: () => {
        overlays?.syncNow?.();
        rail?.syncGeometry?.();
        rail?.sync?.();
      },
      initialEnabled: true,
      initialKeepInLookOff: false,
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer, chromeLayerHost: chromeLayer.host, state,
      getCamera: () => camera,
      initialEnabled: chromeLayer.isEnabled(),
      isLookOn: () => layerMod.isCardChromeLookOn(document),
    });
    rail = railMod.createDeskCardScrollRailController({
      document, window, layer, state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
    });

    const frames = (n = 3) => new Promise(resolve => {
      const step = (k) => (k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)));
      step(n);
    });
    const setZoom = async (zoom, panX, panY) => {
      camera.zoom = zoom;
      camera.pan.x = panX;
      camera.pan.y = panY;
      state.zoom = zoom;
      viewport.style.setProperty('--egd-camera-zoom', String(zoom));
      layer.style.transform = 'translate(' + panX + 'px, ' + panY + 'px) scale(' + zoom + ')';
      chromeLayer.syncNow();
      overlays.syncNow();
      await rail.syncImmediate();
      await frames(2);
    };

    const testDrag = (node, card, dx, dy) => {
      const beforeL = parseFloat(card.style.left) || 0;
      const beforeT = parseFloat(card.style.top) || 0;
      const r = node.getBoundingClientRect();
      const sx = Math.round(r.left + r.width / 2);
      const sy = Math.round(r.top + r.height / 2);
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: sx, clientY: sy });
      node.dispatchEvent(down);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: sx + dx, clientY: sy + dy }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, buttons: 0, clientX: sx + dx, clientY: sy + dy }));
      const afterL = parseFloat(card.style.left) || 0;
      const afterT = parseFloat(card.style.top) || 0;
      card.style.left = beforeL + 'px';
      card.style.top = beforeT + 'px';
      return { dx: Math.round(afterL - beforeL), dy: Math.round(afterT - beforeT), downDefaultPrevented: down.defaultPrevented };
    };

    const measureZoom = async (zoom, panX, panY) => {
      await setZoom(zoom, panX, panY);
      const chatItem = chromeLayer.getItemForCard('card-chat');
      const chatBar = chatItem?.querySelector('.egd-card-chrome-bar') || null;
      const chatRing = overlays.getRingForCard('card-chat');
      const barCs = chatBar ? getComputedStyle(chatBar) : null;
      const ringCs = chatRing ? getComputedStyle(chatRing) : null;
      const cardCs = getComputedStyle(chatCard);
      const chatHeaderCs = getComputedStyle(chatCard.querySelector('.egd-chat-card-header'));
      const browserTitlebarCs = getComputedStyle(browserCard.querySelector('.egd-desk-window-titlebar'));
      const legacyDotCs = getComputedStyle(browserCard.querySelector('.egd-card-dot-max'));
      const legacyResizeCs = getComputedStyle(chatCard.querySelector('.egd-card-resize-hit-se'));
      const qbCs = getComputedStyle(overlays.quickbar);
      const railCs = getComputedStyle(rail.element);
      return {
        zoom,
        enabled: chromeLayer.isEnabled(),
        lookOffFallback: chromeLayer.isLookOffFallbackActive(),
        hasLookOffStyleEl: Boolean(document.getElementById(layerMod.CARD_CHROME_LOOKOFF_STYLE_ID)),
        lookOffRootAttr: document.documentElement.getAttribute(layerMod.CARD_CHROME_LOOKOFF_ROOT_ATTR),
        chromeItems: chromeLayer.getEntryCount(),
        ringCount: overlays.getRingCount(),
        barHeight: chatBar ? Math.round(chatBar.getBoundingClientRect().height) : 0,
        barBg: barCs?.backgroundColor || null,
        barColor: barCs?.color || null,
        barBorderTopColor: barCs?.borderTopColor || null,
        ringBorderWidth: ringCs?.borderTopWidth || null,
        ringBorderColor: ringCs?.borderTopColor || null,
        cardOutlineColor: cardCs.outlineColor,
        cardBorderTopColor: cardCs.borderTopColor,
        chatHeaderDisplay: chatHeaderCs.display,
        browserTitlebarDisplay: browserTitlebarCs.display,
        legacyDotDisplay: legacyDotCs.display,
        legacyResizeDisplay: legacyResizeCs.display,
        quickbarHidden: overlays.quickbar.hidden,
        quickbarDisplay: qbCs.display,
        quickbarWidth: Math.round(overlays.quickbar.getBoundingClientRect().width),
        railHidden: rail.element.hidden,
        railDisplay: railCs.display,
      };
    };

    const runInteraction = async () => {
      await setZoom(1.0, 40, 68);
      const beforeMax = dotCounts.max;
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      browserCard.querySelector('.egd-card-dot-max').dispatchEvent(ev);
      const legacyMaxDelta = dotCounts.max - beforeMax;
      const legacyChatDrag = testDrag(chatCard.querySelector('.egd-chat-card-header'), chatCard, 60, 40);
      let chromeMaxDelta = null;
      let chromeGripDrag = null;
      if (chromeLayer.isEnabled()) {
        const beforeChromeMax = dotCounts.max;
        chromeLayer.getItemForCard('card-browser')?.querySelector('.egd-card-chrome-btn-max')?.click();
        chromeMaxDelta = dotCounts.max - beforeChromeMax;
        const grip = chromeLayer.getItemForCard('card-chat')?.querySelector('.egd-card-chrome-grip');
        if (grip) chromeGripDrag = testDrag(grip, chatCard, 50, 30);
      }
      return { legacyMaxDelta, legacyMaxPrevented: ev.defaultPrevented, legacyChatDrag, chromeMaxDelta, chromeGripDrag };
    };

    // Phase A: Look OFF + Flag OFF (negative control)
    const offFlagOff = {
      z04: await measureZoom(0.4, 240, 180),
      z10: await measureZoom(1.0, 40, 68),
      z20: await measureZoom(2.0, -80, -40),
      interact: await runInteraction(),
    };

    // Phase B: Look OFF + Flag ON (Decision 16 option 나)
    chromeLayer.setKeepInLookOff(true);
    await frames(3);
    const offFlagOn = {
      z04: await measureZoom(0.4, 240, 180),
      z10: await measureZoom(1.0, 40, 68),
      z20: await measureZoom(2.0, -80, -40),
      interact: await runInteraction(),
    };

    // Phase C: Look ON + Flag ON
    document.documentElement.classList.add('egd-design-virtual');
    await frames(3);
    for (const anim of document.getAnimations?.() || []) { try { anim.finish(); } catch {} }
    await frames(2);
    const onFlagOn = {
      z04: await measureZoom(0.4, 240, 180),
      z10: await measureZoom(1.0, 40, 68),
    };

    // Phase D: Look ON + Flag OFF (invariance baseline)
    chromeLayer.setKeepInLookOff(false);
    await frames(3);
    for (const anim of document.getAnimations?.() || []) { try { anim.finish(); } catch {} }
    await frames(2);
    const onFlagOff = {
      z04: await measureZoom(0.4, 240, 180),
      z10: await measureZoom(1.0, 40, 68),
    };

    rail.dispose();
    overlays.destroy();
    chromeLayer.destroy();
    return { offFlagOff, offFlagOn, onFlagOn, onFlagOff };
  })()`);

  // Phase A assertions: Look OFF + Flag OFF matches baseline HEAD
  for (const z of [result.offFlagOff.z04, result.offFlagOff.z10, result.offFlagOff.z20]) {
    assert.equal(z.enabled, false, `off/off z=${z.zoom}: layer disabled`);
    assert.equal(z.hasLookOffStyleEl, false, `off/off z=${z.zoom}: no lookoff style`);
    assert.equal(z.lookOffRootAttr, null, `off/off z=${z.zoom}: no lookoff root attr`);
    assert.equal(z.chromeItems, 0, `off/off z=${z.zoom}: 0 chrome items`);
    assert.equal(z.ringCount, 0, `off/off z=${z.zoom}: 0 rings`);
    assert.notEqual(z.chatHeaderDisplay, 'none', `off/off z=${z.zoom}: legacy chat header visible`);
    assert.notEqual(z.browserTitlebarDisplay, 'none', `off/off z=${z.zoom}: legacy browser titlebar visible`);
    assert.notEqual(z.legacyDotDisplay, 'none', `off/off z=${z.zoom}: legacy dot visible`);
  }
  assert.equal(result.offFlagOff.interact.legacyMaxDelta, 1, 'off/off: legacy dot works');
  assert.deepEqual(
    { dx: result.offFlagOff.interact.legacyChatDrag.dx, dy: result.offFlagOff.interact.legacyChatDrag.dy },
    { dx: 60, dy: 40 },
    'off/off: legacy header drag works',
  );

  // Phase B assertions: Look OFF + Flag ON keeps 32px chrome bar + 2px ring and hides legacy chrome
  for (const z of [result.offFlagOn.z04, result.offFlagOn.z10, result.offFlagOn.z20]) {
    assert.equal(z.enabled, true, `off/on z=${z.zoom}: layer active`);
    assert.equal(z.lookOffFallback, true, `off/on z=${z.zoom}: fallback active`);
    assert.equal(z.hasLookOffStyleEl, true, `off/on z=${z.zoom}: lookoff style mounted`);
    assert.equal(z.lookOffRootAttr, '1', `off/on z=${z.zoom}: lookoff root attr set`);
    assert.equal(z.chromeItems, 2, `off/on z=${z.zoom}: 2 chrome items`);
    assert.equal(z.ringCount, 1, `off/on z=${z.zoom}: 1 active selection ring`);
    assert.equal(z.barHeight, 32, `off/on z=${z.zoom}: screen-fixed 32px chrome bar`);
    assert.notEqual(z.barBg, 'rgba(0, 0, 0, 0)', `off/on z=${z.zoom}: chrome bar background resolved (${z.barBg})`);
    assert.equal(z.ringBorderWidth, '2px', `off/on z=${z.zoom}: screen-fixed 2px selection ring`);
    assert.equal(z.cardOutlineColor, 'rgba(0, 0, 0, 0)', `off/on z=${z.zoom}: legacy in-canvas active outline suppressed`);
    assert.equal(z.chatHeaderDisplay, 'none', `off/on z=${z.zoom}: legacy chat header hidden`);
    assert.equal(z.browserTitlebarDisplay, 'none', `off/on z=${z.zoom}: legacy browser titlebar hidden`);
    assert.equal(z.legacyDotDisplay, 'none', `off/on z=${z.zoom}: legacy dot hidden`);
    assert.equal(z.legacyResizeDisplay, 'none', `off/on z=${z.zoom}: legacy resize hit hidden`);
    assert.equal(z.quickbarHidden, true, `off/on z=${z.zoom}: quickbar hidden in Look OFF`);
    assert.equal(z.quickbarDisplay, 'none', `off/on z=${z.zoom}: quickbar display none in Look OFF`);
    assert.equal(z.quickbarWidth, 0, `off/on z=${z.zoom}: quickbar 0px in Look OFF`);
    assert.equal(z.railHidden, true, `off/on z=${z.zoom}: scroll rail hidden in Look OFF`);
    assert.equal(z.railDisplay, 'none', `off/on z=${z.zoom}: scroll rail display none in Look OFF`);
  }
  assert.equal(result.offFlagOn.interact.legacyMaxDelta, 0, 'off/on: legacy dot blocked');
  assert.equal(result.offFlagOn.interact.legacyMaxPrevented, true, 'off/on: legacy dot defaultPrevented');
  assert.equal(result.offFlagOn.interact.legacyChatDrag.dx, 0, 'off/on: legacy header drag blocked');
  assert.equal(result.offFlagOn.interact.chromeMaxDelta, 1, 'off/on: Layer 2 chrome max button works');
  assert.deepEqual(
    { dx: result.offFlagOn.interact.chromeGripDrag?.dx, dy: result.offFlagOn.interact.chromeGripDrag?.dy },
    { dx: 50, dy: 30 },
    'off/on: Layer 2 chrome grip drag moves card',
  );

  // Phase C vs Phase D assertions: Look ON is strictly invariant to Flag ON vs OFF
  for (const key of ['z04', 'z10']) {
    const a = result.onFlagOn[key];
    const b = result.onFlagOff[key];
    assert.equal(a.hasLookOffStyleEl, false, `look-on ${key}: no lookoff style`);
    assert.equal(a.lookOffRootAttr, null, `look-on ${key}: no lookoff root attr`);
    assert.deepEqual(a, b, `look-on ${key}: Flag ON matches Flag OFF identically`);
  }
});
