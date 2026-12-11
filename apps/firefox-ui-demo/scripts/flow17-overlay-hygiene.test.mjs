import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');
const jsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');

function createMiniDom() {
  const docListeners = new Map();
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      id: '',
      className: '',
      dataset: {},
      style: {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      },
      hidden: false,
      disabled: false,
      textContent: '',
      children: [],
      parentNode: null,
      isConnected: true,
      classList: {
        _set: new Set(),
        add(...cls) { cls.forEach(c => this._set.add(c)); },
        remove(...cls) { cls.forEach(c => this._set.delete(c)); },
        contains(c) { return this._set.has(c); },
        toggle(c, f) {
          const on = f === undefined ? !this._set.has(c) : Boolean(f);
          if (on) this._set.add(c);
          else this._set.delete(c);
          return on;
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        if (child) child.parentNode = null;
        return child;
      },
      remove() {
        if (this.parentNode?.removeChild) this.parentNode.removeChild(this);
      },
      replaceChildren(...nodes) {
        this.children = [];
        for (const n of nodes) this.appendChild(n);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 240, height: 120, right: 240, bottom: 120 }; },
    };
    return node;
  };
  const doc = {
    documentElement: makeNode('html'),
    body: makeNode('body'),
    activeElement: null,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return { doc, makeNode };
}

test('Spatial Brief Tour suspendTour hides HUD, yields Escape while suspended, and resumeTour restores exact step', () => {
  const { doc, makeNode } = createMiniDom();
  const worldLayer = makeNode('div');
  const tourHudHost = makeNode('div');
  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer: worldLayer,
    tourHudHost,
    listOpenCanvasCards: () => [],
  });

  const brief = {
    id: 'brief-focus-ab',
    title: 'Focus A/B Tour Test',
    displayMode: 'spatial-canvas',
    blocks: [
      { id: 'b1', type: 'hero', headline: 'Step One', lead: 'Overview' },
      { id: 'b2', type: 'callout', title: 'Step Two', body: 'Details' },
    ],
  };

  const expanded = ctrl.expand(brief);
  assert.equal(expanded.ok, true);

  const started = ctrl.startTour(brief.id, { stepIndex: 1 });
  assert.equal(started.ok, true);
  assert.equal(started.active, true);
  assert.equal(started.suspended, false);
  assert.equal(started.stepIndex, 1);
  assert.equal(tourHudHost.children.length, 1);
  const hudEl = tourHudHost.children[0];
  assert.equal(hudEl.hidden, false);

  // Suspend for Focus / Focus Split (Option A)
  const suspended = ctrl.suspendTour(brief.id);
  assert.equal(suspended.ok, true);
  assert.equal(suspended.active, true);
  assert.equal(suspended.suspended, true);
  assert.equal(suspended.stepIndex, 1);
  assert.equal(hudEl.hidden, true);
  assert.equal(hudEl.getAttribute('data-tour-suspended'), 'true');

  // Escape while suspended must NOT be intercepted or stop the tour
  let escPrevented = false;
  let escStopped = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });
  assert.equal(escPrevented, false, 'Suspended Tour HUD must not consume Escape');
  assert.equal(escStopped, false, 'Suspended Tour HUD must not stop propagation of Escape');
  assert.equal(ctrl.getTourState(brief.id).active, true);
  assert.equal(ctrl.getTourState(brief.id).suspended, true);

  // Resume on Focus exit restores HUD at exact step
  const resumed = ctrl.resumeTour(brief.id);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.active, true);
  assert.equal(resumed.suspended, false);
  assert.equal(resumed.stepIndex, 1);
  assert.equal(hudEl.hidden, false);
  assert.equal(hudEl.getAttribute('data-tour-suspended'), null);

  // After resume, Escape once again stops the Tour cleanly
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });
  assert.equal(escPrevented, true);
  assert.equal(ctrl.getTourState(brief.id).active, false);
});

test('Flow 17 CSS overlay hygiene sits inside EGD-DESIGN-VIRTUAL before REVEAL with clean z-index hierarchy and Side-Dock clearance', () => {
  const css = fs.readFileSync(cssPath, 'utf8');
  const vBegin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const bStart = css.indexOf('/* EGD-DESIGN-V9-OVERLAYHYGIENE-BEGIN */');
  const bEnd = css.indexOf('/* EGD-DESIGN-V9-OVERLAYHYGIENE-END */');
  const rStart = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  assert.ok(vBegin >= 0 && bStart > vBegin && bEnd > bStart && rStart > bEnd, 'OVERLAYHYGIENE block must sit inside EGD-DESIGN-VIRTUAL before REVEAL');

  const block = css.slice(bStart, bEnd);
  assert.match(block, /#egd-rail-search-results\s*\{[^}]*z-index:\s*100135;/);
  assert.match(block, /#egd-agenda-switcher\s*\{[^}]*z-index:\s*100130;/);
  assert.match(block, /\.egd-side-dock-open:not\(\.egd-side-dock-collapsed,\s*\.egd-side-dock-left\)\s+\.egd-brief-spatial-tour-hud/);
  assert.match(block, /\.egd-side-dock-open\.egd-side-dock-left:not\(\.egd-side-dock-collapsed\)\s+\.egd-brief-spatial-tour-hud/);
  assert.match(block, /:is\(\.egd-card-focus-active,\s*\.egd-browser-fullscreen-active\)\s+\.egd-brief-spatial-tour-hud\s*\{[^}]*display:\s*none;/);
});

test('Surface JS wires transient popover mutual exclusion, rail search clamping, Focus tour suspend/resume, and bridge reconnect resource wake', () => {
  const js = fs.readFileSync(jsPath, 'utf8');
  assert.match(js, /function dismissTransientDeskPopovers\(/);
  assert.match(js, /sideDockSafeRight/);
  assert.match(js, /railRect \? Math\.round\(railRect\.bottom \+ 8\) : 0/);
  assert.match(js, /spatialBriefControllerInstance\.suspendTour\?\.\(\)/);
  assert.match(js, /spatialBriefControllerInstance\.resumeTour\?\.\(fullscreen\.suspendedTourBriefId,\s*\{\s*reframe:\s*true\s*\}\)/);
  assert.match(js, /wasPinnedInSideDock/);
  assert.match(js, /clearQuery:\s*true/);
  assert.match(js, /gadget\._wakeFromBridgeReconnect\s*=/);
  assert.match(js, /resourceGadget\?\._wakeFromBridgeReconnect\?\.\(\)/);
  assert.match(js, /snapshot\?\.network\?\.status === 'warming'/);
});
