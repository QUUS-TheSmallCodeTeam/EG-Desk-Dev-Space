import { headlessGeckoBinary, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

// An isolated headless Firefox (Gecko) page, not a running Desk.
export const browser = headlessGeckoBinary;

export async function inspectCanvas(css, trace, on) {
  return withHeadlessGecko(
    session => session.call(fixture, css, trace, on),
    { prefix: 'camera-css-', timeoutMs: 30000 },
  );
}

async function fixture(css, trace, on) {
  const root = document.documentElement;
  const csp = document.createElement('meta');
  csp.httpEquiv = 'Content-Security-Policy'; csp.content = "default-src 'none'; style-src 'unsafe-inline'";
  document.head.append(csp);
  const sheet = document.createElement('style'); sheet.textContent = css; document.head.append(sheet);
  root.className = 'egd-design-virtual' + (on ? ' egd-perf-zoom-composite' : '');
  document.body.innerHTML = '<div id="egd-preset-bag" data-egd-zoom-rail-yield="yield"></div><div id="egd-canvas-viewport"><div id="egd-canvas-layer" data-egd-board-label="far"></div></div>';
  const viewport = document.querySelector('#egd-canvas-viewport'), layer = viewport.firstElementChild;
  const add = (parent, cls) => { const el = document.createElement('div'); el.className = cls; parent.append(el); return el; };
  const cards = Array.from({ length: 26 }, () => add(layer, 'egd-canvas-card egd-memo-card'));
  const card = cards[0], proxy = add(card, 'egd-semantic-proxy'), cluster = add(layer, 'egd-semantic-cluster');
  Object.assign(proxy.dataset, { lod: 'outline', egdLandmark: 'true', egdLandmarkMode: 'compact', egdCraftCompactBody: 'memo' });
  add(proxy, 'egd-landmark-shell');
  const extraProxies = [{ lod: 'outline' }, { lod: 'marker', egdLandmark: 'true', egdLandmarkMode: 'marker' },
    { lod: 'outline', egdLandmark: 'true', egdLandmarkMode: 'compact', egdCraftCompactBody: 'chat' }].map((data, i) => {
    const tile = add(cards[i + 1], 'egd-semantic-proxy'); Object.assign(tile.dataset, data); add(tile, 'egd-landmark-shell'); return tile;
  });
  const label = add(layer, 'egd-board-region-head'); label.dataset.egdFocusQuietLabelOffset = 'true';
  const raf = () => new Promise(requestAnimationFrame);
  await raf(); await raf();
  const transitions = new Set();
  const frames = new Map();
  for (const event of trace) {
    if (!frames.has(event.f)) frames.set(event.f, []);
    frames.get(event.f).push(event);
  }
  for (const events of frames.values()) {
    await raf();
    for (const e of events) {
      if (e.kind === 'class+') viewport.classList.add(e.name);
      if (e.kind === 'class-') viewport.classList.remove(e.name);
      if (e.kind === 'var') viewport.style.setProperty(e.name, e.value);
      if (e.kind === 'layer-var') layer.style.setProperty(e.name, e.value);
      if (e.kind === 'layer-transform') layer.style.transform = e.value;
    }
    for (const c of cards) for (const a of c.getAnimations()) {
      if (a instanceof CSSTransition && a.transitionProperty === 'box-shadow') transitions.add(a);
    }
  }
  // Sample the settled shadow, not the last refresh tick before a wall-clock timer.
  // getAnimations() flushes the final style change; only this card's shadow is read below.
  await Promise.all(card.getAnimations()
    .filter(a => a instanceof CSSTransition && a.transitionProperty === 'box-shadow')
    .map(a => a.finished));
  const shadow = getComputedStyle(card).boxShadow;
  const rules = [];
  function collect(list) {
    for (const r of list) {
      if (r.selectorText && r.style && Array.from(r.style).some(name => name.startsWith('transition'))) rules.push(r);
      if (r.cssRules) collect(r.cssRules);
    }
  }
  collect(sheet.sheet.cssRules);
  const flags = ['egd-zoom-content-landmarks', 'egd-zoom-tile-rail-craft', 'egd-zoom-rail-card-clearance', 'egd-focus-view-quiet-chrome'];
  root.dataset.egdZoomRailClearance = '1'; root.dataset.egdFocusQuietChrome = 'on'; root.classList.add('egd-card-focus-active');
  const failures = [], matched = new Set(), prop = el => getComputedStyle(el).transitionProperty;
  let modes = 0, landmarkRest = false;
  for (let mask = 0; mask < 16; mask++) {
    flags.forEach((flag, i) => root.classList.toggle(flag, !!(mask & (1 << i))));
    for (const kind of ['normal', 'glide', 'settling', 'dragging', 'fullscreen', 'briefing', 'reduced']) {
      root.classList.add('egd-desk-object-physics');
      root.dataset.egdChromeMode = kind === 'briefing' ? 'briefing' : 'desk';
      root.dataset.egdMotion = kind === 'reduced' ? 'reduce' : 'full';
      card.className = 'egd-canvas-card egd-memo-card' + (kind === 'glide' ? ' egd-glide' : ['settling','dragging','fullscreen'].includes(kind) ? ' egd-card-' + kind : '');
      viewport.classList.remove('egd-camera-moving');
      const targets = [card, proxy, ...extraProxies, cluster], before = targets.map(prop);
      if ((mask & 1) && kind === 'normal' && prop(proxy).includes('box-shadow') && getComputedStyle(proxy).transitionDuration.includes('0.16s')) landmarkRest = true;
      const external = [label, document.querySelector('#egd-preset-bag')].map(prop).join('|');
      viewport.classList.add('egd-camera-moving');
      for (const el of targets) {
        const applicable = rules.filter(r => el.matches(r.selectorText));
        applicable.forEach(r => matched.add(r.selectorText));
        if (failures.length < 12 && on && /(?:box-shadow|border-color|\ball\b)/.test(prop(el))) failures.push({ mask, kind, target: el.className, value: prop(el), selectors: applicable.map(r => r.selectorText) });
      }
      if ([label, document.querySelector('#egd-preset-bag')].map(prop).join('|') !== external) failures.push('outside canvas');
      viewport.classList.remove('egd-camera-moving');
      if (targets.map(prop).join('|') !== before.join('|')) failures.push('restoration');
      modes++;
    }
  }
  return { transitions: transitions.size, shadow, modes, landmarkRest, allRules: rules.length, matched: matched.size, failures };
}
