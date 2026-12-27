// With the look off the desk is the old one: no bar at the top beside the buttons every card already has, and card heads of the old shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const install = cut('  var edgeContextBarModule = null;', '  function screenLabelsGadgetSync(');
const start = cut('      ensureOption1EdgeContextBar();\n', '    } catch (err) {\n      console.warn(TAG, \'option1 edge context bar init failed\'');

const page = `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}body{margin:0;contain:paint}#egd-canvas-viewport{position:fixed;inset:0}#egd-canvas-layer{position:absolute;inset:0}</style></head><body>
<script type="module">${read('resources/EGDeskEdgeContextBar.sys.mjs')}
window.barModule = { createEdgeContextBar };</script>
<script type="module">${read('resources/EGDeskDesignVirtual.sys.mjs')}
window.watchDesignVirtual = watchDesignVirtual;</script>
<script>window.source = ${JSON.stringify(`${install}\n${start}\nreturn state;`).replaceAll('<', '\\u003c')};</script></body></html>`;

test('switching the look off takes the top bar and the new card heads away, and on brings them back', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-look-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(async () => {
        const root = document.documentElement;
        const make = (id, parent, cls = '', html = '') => { const n = document.createElement('div'); n.id = id; n.className = cls; n.innerHTML = html; parent.appendChild(n); return n; };
        const layer = make('egd-canvas-layer', make('egd-canvas-viewport', root));
        make('egd-desk-rail', root);
        const card = make('chart-a', layer, 'egd-canvas-card egd-entity-active egd-entity-selected', '<div class="egd-card-header"><div class="egd-desk-window-titlebar"><strong class="egd-card-title">업체별 견적</strong></div></div><div class="egd-card-body"></div>');
        Object.assign(card.style, { position: 'absolute', left: '500px', top: '300px', width: '320px', height: '220px' });
        const calls = { redraw: 0, links: 0, sizes: [] };
        const state = { activeEntityId: card.id, zoom: 1, _lastAppliedBoardLabel: { scale: 1 }, canvasConnectors: { scheduleSyncAll() { calls.links += 1; } } };
        const pref = { name: '', observer: null, value: true, getBoolPref: () => pref.value, addObserver: (name, observer) => Object.assign(pref, { name, observer }), removeObserver() {} };
        const watch = window.watchDesignVirtual({ prefs: pref, rootEl: root });
        new Function('state', 'ChromeUtils', 'designVirtualWatch', 'apply', 'window', window.source)(state, { importESModule: () => window.barModule }, watch,
          () => { calls.redraw += 1; calls.sizes.push(state._lastAppliedBoardLabel); }, window);
        const look = () => {
          const bar = document.getElementById('egd-edge-context-bar'), head = getComputedStyle(card.querySelector('.egd-card-header'));
          return { marked: ['data-egd-edge-context-bar', 'data-egd-world-fixed-canvas'].map(name => root.getAttribute(name)), bar: !!bar && getComputedStyle(bar).display !== 'none',
            head: [head.minHeight, head.borderBottomWidth], ring: getComputedStyle(card).outlineStyle };
        };
        const turn = async on => { pref.value = on; pref.observer.observe(null, 'nsPref:changed', pref.name); await new Promise(requestAnimationFrame); return look(); };
        const on = look();
        root.classList.add('egd-some-other-class'); await turn(true);
        const idle = { ...calls };
        const off = await turn(false), after = { ...calls, sizes: [...calls.sizes] };
        const again = await turn(true);
        // The same window as if the stylesheet had never had the look: what a card head is without it.
        for (const name of ['data-egd-edge-context-bar', 'data-egd-world-fixed-canvas']) root.removeAttribute(name);
        root.classList.remove('egd-design-virtual');
        const old = look().head;
        return { on, idle, off, after, again, old };
      });
    }, { prefix: 'egdesk-look-off-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual(seen.on.marked, ['1', '1']);
  assert.equal(seen.on.bar, true, 'with the look on the selected card has its bar');
  assert.equal(seen.idle.redraw, 0, 'another class on the window, or the look set to what it is, redraws nothing');
  assert.deepEqual(seen.off.marked, [null, null], 'with the look off the window carries neither mark');
  assert.equal(seen.off.bar, false, 'no bar repeats the buttons of the card');
  assert.deepEqual(seen.off.head, seen.old, 'the card head is the old one');
  assert.notDeepEqual(seen.on.head, seen.old, 'the head of the look differs, so the line above can fail');
  assert.deepEqual([seen.after.redraw, seen.after.links, seen.after.sizes], [1, 1, [null]], 'names and links are drawn once more, at a size read anew');
  assert.deepEqual(seen.again, seen.on, 'switched on again, everything is back');
});

test('without the look nothing is marked at the start either, and a mark the person turned off stays off', () => {
  const run = (attrs, on) => {
    const map = new Map(Object.entries(attrs));
    const root = { hasAttribute: k => map.has(k), getAttribute: k => map.get(k) ?? null, setAttribute: (k, v) => map.set(k, v), removeAttribute: k => map.delete(k) };
    const made = [], state = { _lastAppliedBoardLabel: { scale: 2 } };
    new Function('document', 'state', 'ChromeUtils', 'CSS', 'designVirtualWatch', `${install}; return ensureOption1EdgeContextBar;`)(
      { documentElement: root, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] }, state,
      { importESModule: () => ({ createEdgeContextBar: () => { made.push(1); return { sync() {}, getElement: () => ({ isConnected: true }) }; } }) }, { escape: s => s }, { isOn: () => on })();
    return { marks: Object.fromEntries(map), made: made.length, size: state._lastAppliedBoardLabel?.scale ?? 'anew' };
  };
  assert.deepEqual(run({}, false).marks, {});
  assert.equal(run({}, false).made, 0);
  const marks = { 'data-egd-world-fixed-canvas': '1', 'data-egd-edge-context-bar': '1' };
  assert.deepEqual(run({}, true), { marks, made: 1, size: 'anew' }, 'names were measured before the mark: the next frame measures them again');
  assert.equal(run(marks, true).size, 2, 'a window already marked keeps its measure');
  assert.equal(run(marks, false).size, 'anew');
  assert.deepEqual(run({ 'data-egd-edge-context-bar': '0' }, false).marks, { 'data-egd-edge-context-bar': '0' });
});
