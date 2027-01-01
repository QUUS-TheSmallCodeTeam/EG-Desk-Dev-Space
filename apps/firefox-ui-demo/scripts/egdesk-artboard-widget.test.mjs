import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ARTBOARD_LOOK_CLASS,
  computeWidgetRecommendedSize,
  isArtboardLookOn,
  renderVisualWidget,
  sanitizeArtboardSvg,
  validateVisualWidgetSpec,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

function makeMockDocument() {
  const mk = (tag, ns = null) => {
    const attrs = new Map();
    const children = [];
    const node = {
      tagName: tag,
      namespaceURI: ns,
      className: '',
      textContent: '',
      style: { setProperty(k, v) { this[k] = v; } },
      children,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) { children.push(child); return child; },
      addEventListener() {},
    };
    return node;
  };
  return {
    createElement: (tag) => mk(tag),
    createElementNS: (ns, tag) => mk(tag, ns),
  };
}

test('artboard diagram validates and renders multi-panel Figma-style vector artboard cleanly', () => {
  const doc = makeMockDocument();
  const spec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '시안 A+B · 3단계 동작 도식',
    badge: '실제 반영 완료',
    badgeTone: 'primary',
    panels: [
      {
        step: '1',
        eyebrow: '평소 (비활성)',
        title: '레일 숨김 · 캔버스 활공',
        tone: 'neutral',
        svg: {
          viewBox: '0 0 360 240',
          children: [
            { tag: 'rect', attrs: { x: '60', y: '30', width: '200', height: '180', rx: '16', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-on-surface-variant)', 'stroke-width': '3' } },
            { tag: 'path', attrs: { d: 'M160 110 L160 150', stroke: 'var(--egd-primary)', 'stroke-width': '4', 'stroke-linecap': 'round' } },
            { tag: 'text', attrs: { x: '160', y: '200', 'text-anchor': 'middle', fill: 'var(--egd-primary)', 'font-size': '16', 'font-weight': '800' }, text: '숨김' },
          ],
        },
        rules: [
          { key: '우측 레일', value: '완전 숨김' },
          { key: '휠 · 트랙패드', value: '캔버스 이동' },
        ],
      },
      {
        step: '2',
        eyebrow: '클릭 (활성화)',
        title: '레일 등장 · 호버 휠/드래그',
        tone: 'primary',
        svg: {
          viewBox: '0 0 360 240',
          children: [
            { tag: 'rect', attrs: { x: '48', y: '30', width: '200', height: '180', rx: '16', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-primary)', 'stroke-width': '4' } },
            { tag: 'rect', attrs: { x: '264', y: '30', width: '18', height: '180', rx: '9', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)', 'stroke-width': '2' } },
          ],
        },
        rules: [
          { key: '본문 휠', value: '캔버스 이동' },
          { key: '레일 호버 휠', value: '카드 스크롤' },
        ],
      },
    ],
    footer: '오른쪽 카드를 클릭해 실제 레일과 호버 트랙패드를 체험해 보세요',
  };

  const validated = validateVisualWidgetSpec(spec);
  assert.equal(validated.ok, true);
  assert.equal(validated.widget.variant, 'artboard');
  assert.equal(validated.widget.panels.length, 2);

  const rendered = renderVisualWidget(doc, spec);
  assert.equal(rendered.ok, true);
  assert.equal(rendered.element.getAttribute('data-widget-variant'), 'artboard');
  assert.ok(rendered.element.children.length >= 1);
});

test('artboard SVG sanitizer blocks XSS vectors, dangerous tags, remote URLs, and DoS floods', () => {
  const malicious = {
    viewBox: '0 0 300 200; alert(1)',
    children: [
      { tag: 'script', attrs: {}, text: 'alert(1)' },
      { tag: 'foreignObject', attrs: { x: '0', y: '0', width: '100', height: '100' }, children: [{ tag: 'rect', attrs: {} }] },
      { tag: 'image', attrs: { href: 'https://evil.example/x.png', 'xlink:href': 'javascript:alert(1)' } },
      { tag: 'use', attrs: { href: '#payload' } },
      { tag: 'style', attrs: {}, text: 'body{background:red}' },
      {
        tag: 'rect',
        attrs: {
          x: '10',
          y: '10',
          width: '80',
          height: '40',
          fill: 'url(https://evil.example/a#b)',
          stroke: 'javascript:alert(1)',
          onclick: 'alert(1)',
          onload: 'alert(2)',
          style: 'background:url(https://evil.example)',
          transform: 'translate(10, 20) expression(alert(1))',
        },
      },
      {
        tag: 'path',
        attrs: {
          d: 'M0 0 L10 10; alert(1)',
          fill: 'var(--egd-primary)',
          'marker-end': 'url(#arrow)',
        },
      },
    ],
  };

  const clean = sanitizeArtboardSvg(malicious);
  assert.ok(clean);
  assert.equal(clean.viewBox, '0 0 360 240', 'invalid viewBox falls back cleanly');
  assert.equal(clean.children.length, 2, 'drops script, foreignObject, image, use, style');
  const rect = clean.children[0];
  assert.equal(rect.tag, 'rect');
  assert.equal(rect.attrs.fill, undefined, 'external url() fill stripped');
  assert.equal(rect.attrs.stroke, undefined, 'javascript: stroke stripped');
  assert.equal(rect.attrs.onclick, undefined, 'event handler stripped');
  assert.equal(rect.attrs.onload, undefined, 'onload stripped');
  assert.equal(rect.attrs.style, undefined, 'inline style stripped');
  assert.equal(rect.attrs.transform, undefined, 'malicious transform stripped');
  assert.equal(rect.attrs.width, '80');

  const pathNode = clean.children[1];
  assert.equal(pathNode.attrs.d, undefined, 'malicious path d rejected');
  assert.equal(pathNode.attrs.fill, 'var(--egd-primary)', 'semantic token fill allowed');
  assert.equal(pathNode.attrs['marker-end'], 'url(#arrow)', 'local marker ref allowed');

  // Node budget DoS test (500 nodes -> capped at 240)
  const flood = {
    viewBox: '0 0 400 200',
    children: Array.from({ length: 500 }, (_, i) => ({ tag: 'circle', attrs: { cx: String(i), cy: '10', r: '2' } })),
  };
  const capped = sanitizeArtboardSvg(flood);
  assert.equal(capped.children.length, 240, 'caps SVG node count to prevent DoS');

  // Empty/invalid artboard rejected
  const rejected = validateVisualWidgetSpec({
    widgetType: 'diagram',
    variant: 'artboard',
    title: '빈 아트보드',
    panels: [],
  });
  assert.equal(rejected.ok, false);
});

// ---------------------------------------------------------------------------
// Several artboards open at once: id isolation, token-only colors, warnings.
// A small document model with real-DOM id lookup (first element in document order wins) lets the tests
// follow every url(#id) the way Gecko does, and drop a widget the way closing a card does.
// ---------------------------------------------------------------------------

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REF_ATTRS = ['fill', 'stroke', 'stop-color', 'marker-start', 'marker-end'];

function makeInspectableDocument(chromeIds = []) {
  const mk = (tag, ns = null) => {
    const attrs = new Map();
    const node = {
      tagName: tag,
      namespaceURI: ns,
      className: '',
      textContent: '',
      attrs,
      style: { setProperty(k, v) { this[k] = v; } },
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) { node.children.push(child); return child; },
      addEventListener() {},
    };
    return node;
  };
  const root = mk('html');
  const chromeNodes = chromeIds.map((id) => {
    const node = mk('div');
    node.setAttribute('id', id);
    root.appendChild(node);
    return node;
  });
  const findById = (node, id) => {
    if (node.attrs.get('id') === id) return node;
    for (const child of node.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  };
  return {
    createElement: (tag) => mk(tag),
    createElementNS: (ns, tag) => mk(tag, ns),
    root,
    chromeNodes,
    mount(widgetRoot) { root.appendChild(widgetRoot); return widgetRoot; },
    unmount(widgetRoot) { root.children.splice(root.children.indexOf(widgetRoot), 1); },
    getElementById: (id) => findById(root, id),
  };
}

function allNodes(node, out = []) {
  out.push(node);
  for (const child of node.children || []) allNodes(child, out);
  return out;
}

function idsIn(node) {
  return allNodes(node).map(n => n.attrs?.get('id')).filter(Boolean);
}

function refTarget(value) {
  const hit = /^url\(#([^)]+)\)$/.exec(value || '');
  return hit ? hit[1] : null;
}

function markerArtboardSpec(title, { markerId = 'arrow', markerFill = 'var(--egd-primary)' } = {}) {
  return {
    widgetType: 'diagram',
    variant: 'artboard',
    title,
    panels: [{
      step: '1',
      title: `${title} 화살표`,
      svg: {
        viewBox: '0 0 200 100',
        children: [
          {
            tag: 'defs',
            children: [{
              tag: 'marker',
              attrs: { id: markerId, refX: '6', refY: '3', markerWidth: '6', markerHeight: '6', orient: 'auto' },
              children: [{ tag: 'path', attrs: { d: 'M0 0 L6 3 L0 6 Z', fill: markerFill } }],
            }],
          },
          {
            tag: 'line',
            attrs: { x1: '10', y1: '50', x2: '180', y2: '50', stroke: 'var(--egd-primary)', 'stroke-width': '3', 'marker-end': `url(#${markerId})` },
          },
        ],
      },
    }],
  };
}

const markerIn = (rendered) => allNodes(rendered.element).find(n => n.tagName === 'marker');
const lineIn = (rendered) => allNodes(rendered.element).find(n => n.tagName === 'line');

test('two artboards that use the same marker id each point at their own marker', () => {
  const doc = makeInspectableDocument();
  const a = renderVisualWidget(doc, markerArtboardSpec('안 A', { markerFill: 'var(--egd-primary)' }));
  const b = renderVisualWidget(doc, markerArtboardSpec('안 B', { markerFill: 'var(--egd-success)' }));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  doc.mount(a.element);
  doc.mount(b.element);

  const markerA = markerIn(a);
  const markerB = markerIn(b);
  assert.ok(markerA.getAttribute('id') && markerB.getAttribute('id'), 'markers keep an id');
  assert.notEqual(markerA.getAttribute('id'), markerB.getAttribute('id'), 'same authored id becomes two different document ids');
  assert.notEqual(markerA.getAttribute('id'), 'arrow', 'the authored id never reaches the document as-is');
  assert.notEqual(markerB.getAttribute('id'), 'arrow');
  assert.equal(doc.getElementById('arrow'), null, 'nothing in the document answers to the authored id');

  // Following each marker-end through the document, the way Gecko resolves url(#id), lands on the marker of its own artboard.
  assert.equal(doc.getElementById(refTarget(lineIn(a).getAttribute('marker-end'))), markerA);
  assert.equal(doc.getElementById(refTarget(lineIn(b).getAttribute('marker-end'))), markerB);
  assert.equal(allNodes(markerA).find(n => n.tagName === 'path').getAttribute('fill'), 'var(--egd-primary)');
  assert.equal(allNodes(markerB).find(n => n.tagName === 'path').getAttribute('fill'), 'var(--egd-success)');

  const ids = [...idsIn(a.element), ...idsIn(b.element)];
  assert.equal(new Set(ids).size, ids.length, 'every id in the document is unique');
});

test('rendering the same artboard twice (a duplicated card) never reuses an id', () => {
  const doc = makeInspectableDocument();
  const spec = markerArtboardSpec('복제');
  const first = renderVisualWidget(doc, spec);
  const second = renderVisualWidget(doc, spec);
  const firstIds = new Set(idsIn(first.element));
  assert.ok(firstIds.size >= 1);
  for (const id of idsIn(second.element)) assert.equal(firstIds.has(id), false, `${id} is already used by the first render`);
});

test('removing the earlier artboard keeps the later artboard references intact', () => {
  const doc = makeInspectableDocument(['egd-desk-rail']);
  const first = renderVisualWidget(doc, markerArtboardSpec('먼저', { markerFill: 'var(--egd-primary)' }));
  const second = renderVisualWidget(doc, markerArtboardSpec('나중', { markerFill: 'var(--egd-success)' }));
  doc.mount(first.element);
  doc.mount(second.element);

  const laterLine = lineIn(second);
  const refBefore = laterLine.getAttribute('marker-end');
  const targetBefore = doc.getElementById(refTarget(refBefore));
  assert.equal(targetBefore, markerIn(second), 'with both open, the later reference resolves to its own marker');

  doc.unmount(first.element);
  assert.equal(laterLine.getAttribute('marker-end'), refBefore, 'the later reference text does not change when an earlier widget goes away');
  const targetAfter = doc.getElementById(refTarget(laterLine.getAttribute('marker-end')));
  assert.equal(targetAfter, targetBefore, 'and it still resolves to the same marker');
  assert.equal(targetAfter.children[0].getAttribute('fill'), 'var(--egd-success)', 'with the same look');

  // A widget drawn after the removal does not take over any id of the removed or the remaining widget.
  const used = new Set([...idsIn(first.element), ...idsIn(second.element)]);
  const third = renderVisualWidget(doc, markerArtboardSpec('세 번째'));
  for (const id of idsIn(third.element)) assert.equal(used.has(id), false);
});

test('a document that already holds ids with the next prefix is skipped', () => {
  const probe = makeInspectableDocument();
  const sample = renderVisualWidget(probe, markerArtboardSpec('표본'));
  const sampleId = idsIn(sample.element)[0];
  const scopeOf = (id) => /^(egdab[0-9a-z]+)-s\d+-/.exec(id)?.[1];
  const sampleScope = scopeOf(sampleId);
  assert.ok(sampleScope, `unexpected id shape: ${sampleId}`);
  const nextScope = `egdab${(parseInt(sampleScope.slice(5), 36) + 1).toString(36)}`;

  const crowded = makeInspectableDocument();
  const asked = [];
  crowded.querySelector = (selector) => {
    asked.push(selector);
    return selector.includes(`"${nextScope}-"`) ? { id: `${nextScope}-s1-arrow` } : null;
  };
  const rendered = renderVisualWidget(crowded, markerArtboardSpec('붐비는 문서'));
  const scope = scopeOf(idsIn(rendered.element)[0]);
  assert.ok(asked.length >= 2, 'the document was asked about the candidate prefix and then the following one');
  assert.notEqual(scope, nextScope, 'a prefix already present in the document is not used again');
  assert.notEqual(scope, sampleScope);
});

test('panels of one artboard never share ids, and a reference into another panel is dropped with a warning', () => {
  const gradientSvg = (extra = []) => ({
    viewBox: '0 0 100 100',
    children: [
      { tag: 'defs', children: [{ tag: 'linearGradient', attrs: { id: 'glow', x1: '0', y1: '0', x2: '1', y2: '0' }, children: [{ tag: 'stop', attrs: { offset: '0', 'stop-color': 'var(--egd-primary)' } }] }] },
      { tag: 'rect', attrs: { x: '10', y: '10', width: '80', height: '40', fill: 'url(#glow)' } },
      ...extra,
    ],
  });
  const spec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '패널 셋',
    svg: gradientSvg(),
    panels: [
      { title: '첫째', svg: gradientSvg([{ tag: 'linearGradient', attrs: { id: 'only-first' } }]) },
      { title: '둘째', svg: gradientSvg([{ tag: 'circle', attrs: { cx: '5', cy: '5', r: '2', fill: 'url(#only-first)' } }]) },
    ],
  };

  const validated = validateVisualWidgetSpec(spec);
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.warnings.map(w => [w.code, w.where, w.attr, w.value]), [['unresolved-ref', 'panels[1].svg', 'fill', 'url(#only-first)']]);

  const doc = makeInspectableDocument();
  const rendered = renderVisualWidget(doc, spec);
  doc.mount(rendered.element);
  const svgs = allNodes(rendered.element).filter(n => n.tagName === 'svg');
  assert.equal(svgs.length, 3, 'one svg for the full-canvas drawing and one per panel');

  const gradientIds = svgs.map(svg => allNodes(svg).find(n => n.tagName === 'linearGradient' && n.getAttribute('id').endsWith('-glow')).getAttribute('id'));
  assert.equal(new Set(gradientIds).size, 3, 'the same authored id is a different id in every svg of the widget');
  svgs.forEach((svg, index) => {
    const rect = allNodes(svg).find(n => n.tagName === 'rect');
    assert.equal(rect.getAttribute('fill'), `url(#${gradientIds[index]})`, 'each fill points at the gradient of its own svg');
    assert.ok(allNodes(svg).includes(doc.getElementById(refTarget(rect.getAttribute('fill')))), 'and the document agrees');
  });
  const circle = allNodes(svgs[2]).find(n => n.tagName === 'circle');
  assert.equal(circle.hasAttribute('fill'), false, 'the reference into the first panel is not kept');
  assert.equal(allNodes(rendered.element).filter(n => n.tagName === 'linearGradient').length, 4);
});

test('ids that match chrome ids never reach the document as-is, and references to chrome ids are dropped', () => {
  const chromeIds = ['egd-desk-rail', 'egd-canvas-layer', 'egd-toolbar'];
  const doc = makeInspectableDocument(chromeIds);
  const spec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '크롬 id 와 같은 id',
    panels: [{
      title: '충돌',
      svg: {
        viewBox: '0 0 100 100',
        children: [
          {
            tag: 'defs',
            children: [
              { tag: 'linearGradient', attrs: { id: 'egd-canvas-layer' }, children: [{ tag: 'stop', attrs: { offset: '0', 'stop-color': 'var(--egd-primary)' } }] },
              { tag: 'marker', attrs: { id: 'egd-toolbar', markerWidth: '4', markerHeight: '4' }, children: [{ tag: 'circle', attrs: { cx: '2', cy: '2', r: '2', fill: 'var(--egd-primary)' } }] },
            ],
          },
          { tag: 'rect', attrs: { x: '1', y: '1', width: '50', height: '20', fill: 'url(#egd-canvas-layer)', stroke: 'url(#egd-desk-rail)' } },
          { tag: 'line', attrs: { x1: '0', y1: '0', x2: '9', y2: '9', stroke: 'var(--egd-primary)', 'marker-start': 'url(#egd-toolbar)', 'marker-end': 'url(#egd-desk-rail)' } },
        ],
      },
    }],
  };

  const validated = validateVisualWidgetSpec(spec);
  assert.equal(validated.ok, true);
  assert.deepEqual(
    validated.warnings.map(w => [w.code, w.attr, w.value]),
    [['unresolved-ref', 'stroke', 'url(#egd-desk-rail)'], ['unresolved-ref', 'marker-end', 'url(#egd-desk-rail)']],
    'only the references with no definition in the svg are refused (egd-desk-rail lives in the chrome document, not here)',
  );

  const rendered = renderVisualWidget(doc, spec);
  doc.mount(rendered.element);
  const nodes = allNodes(rendered.element);
  for (const node of nodes) {
    const id = node.attrs.get('id');
    if (id) assert.equal(chromeIds.includes(id), false, `${id} is a chrome id`);
  }
  chromeIds.forEach((id, index) => assert.equal(doc.getElementById(id), doc.chromeNodes[index], `${id} still belongs to the chrome`));

  // Every reference left in the artboard resolves, through the whole document, to an element of the artboard itself.
  let refs = 0;
  for (const node of nodes) {
    for (const attr of REF_ATTRS) {
      const target = refTarget(node.getAttribute(attr));
      if (!target) continue;
      refs += 1;
      const hit = doc.getElementById(target);
      assert.ok(hit && nodes.includes(hit), `${attr}=url(#${target}) must resolve inside the artboard`);
    }
  }
  assert.equal(refs, 2, 'the gradient fill and the marker-start stay; the two dangling ones are gone');
  const rect = nodes.find(n => n.tagName === 'rect');
  const line = nodes.find(n => n.tagName === 'line');
  assert.equal(rect.hasAttribute('stroke'), false, 'url(#egd-desk-rail) without a definition in the svg is removed');
  assert.equal(line.hasAttribute('marker-end'), false);
  assert.match(rect.getAttribute('fill'), /^url\(#egdab[0-9a-z]+-s1-egd-canvas-layer\)$/);
  assert.match(line.getAttribute('marker-start'), /^url\(#egdab[0-9a-z]+-s1-egd-toolbar\)$/);
});

test('a repeated id inside one svg keeps the first definition and drops the later one with a warning', () => {
  const spec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '겹친 id',
    svg: {
      viewBox: '0 0 100 100',
      children: [
        { tag: 'marker', attrs: { id: 'dup', markerWidth: '4', markerHeight: '4' } },
        { tag: 'marker', attrs: { id: 'dup', markerWidth: '9', markerHeight: '9' } },
        { tag: 'line', attrs: { x1: '0', y1: '0', x2: '9', y2: '9', stroke: 'var(--egd-primary)', 'marker-end': 'url(#dup)' } },
      ],
    },
  };
  const validated = validateVisualWidgetSpec(spec);
  assert.deepEqual(validated.warnings.map(w => [w.code, w.where, w.value]), [['duplicate-id', 'svg', 'dup']]);
  const [first, second] = validated.widget.svg.children;
  assert.equal(first.attrs.id, 'dup');
  assert.equal(second.attrs.id, undefined);

  const doc = makeInspectableDocument();
  const rendered = renderVisualWidget(doc, spec);
  doc.mount(rendered.element);
  const markers = allNodes(rendered.element).filter(n => n.tagName === 'marker');
  assert.equal(markers.filter(m => m.hasAttribute('id')).length, 1);
  assert.equal(doc.getElementById(refTarget(lineIn(rendered).getAttribute('marker-end'))), markers[0]);
});

test('raw #hex and other non-token colors are refused with warnings; tokens, keywords and same-svg references stay', () => {
  const box = (attrs) => ({ tag: 'rect', attrs: { x: '0', y: '0', width: '10', height: '10', ...attrs } });
  const spec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '색 규칙',
    svg: {
      viewBox: '0 0 100 100',
      children: [
        {
          tag: 'defs',
          children: [{
            tag: 'linearGradient',
            attrs: { id: 'g1' },
            children: [
              { tag: 'stop', attrs: { offset: '0', 'stop-color': '#00ff00' } },
              { tag: 'stop', attrs: { offset: '1', 'stop-color': 'var(--egd-primary)' } },
            ],
          }],
        },
        box({ fill: '#ff0000', stroke: '#abc' }),
        box({ fill: '#FF000080', stroke: 'red' }),
        box({ fill: 'rgb(1, 2, 3)', stroke: 'var(--egd-primary)' }),
        box({ fill: 'none', stroke: 'currentColor' }),
        box({ fill: 'transparent', stroke: 'var(--egdv-well)' }),
        box({ fill: 'url(#g1)' }),
      ],
    },
  };

  const validated = validateVisualWidgetSpec(spec);
  assert.equal(validated.ok, true);
  assert.deepEqual(
    validated.warnings.map(w => [w.code, w.tag, w.attr, w.value]),
    [
      ['raw-hex-color', 'stop', 'stop-color', '#00ff00'],
      ['raw-hex-color', 'rect', 'fill', '#ff0000'],
      ['raw-hex-color', 'rect', 'stroke', '#abc'],
      ['raw-hex-color', 'rect', 'fill', '#FF000080'],
      ['non-token-color', 'rect', 'stroke', 'red'],
      ['non-token-color', 'rect', 'fill', 'rgb(1, 2, 3)'],
    ],
  );
  for (const w of validated.warnings) {
    assert.equal(w.where, 'svg');
    assert.ok(w.message.includes(w.attr) && w.message.includes(w.value), w.message);
  }
  const hexWarning = validated.warnings.find(w => w.code === 'raw-hex-color');
  assert.match(hexWarning.message, /var\(--egd-\*\)/, 'the message names the way out');

  const kids = validated.widget.svg.children;
  const [stopHex, stopToken] = kids[0].children[0].children;
  assert.equal(stopHex.attrs['stop-color'], undefined, 'raw #hex stop-color is removed (the stop inherits)');
  assert.equal(stopToken.attrs['stop-color'], 'var(--egd-primary)');
  assert.equal(kids[1].attrs.fill, undefined);
  assert.equal(kids[1].attrs.stroke, undefined);
  assert.equal(kids[1].attrs.width, '10', 'only the refused attributes go; the shape stays');
  assert.equal(kids[2].attrs.fill, undefined);
  assert.equal(kids[2].attrs.stroke, undefined);
  assert.equal(kids[3].attrs.fill, undefined);
  assert.equal(kids[3].attrs.stroke, 'var(--egd-primary)');
  assert.deepEqual([kids[4].attrs.fill, kids[4].attrs.stroke], ['none', 'currentColor']);
  assert.deepEqual([kids[5].attrs.fill, kids[5].attrs.stroke], ['transparent', 'var(--egdv-well)']);
  assert.equal(kids[6].attrs.fill, 'url(#g1)');

  const doc = makeInspectableDocument();
  const rendered = renderVisualWidget(doc, spec);
  assert.equal(rendered.ok, true);
  assert.deepEqual(rendered.warnings, validated.warnings, 'the render result reports the same refusals');
  for (const node of allNodes(rendered.element)) {
    for (const attr of ['fill', 'stroke', 'stop-color']) {
      const value = node.getAttribute(attr);
      if (value === null) continue;
      assert.doesNotMatch(value, /^#/, `${attr}=${value}`);
      assert.match(value, /^(?:none|transparent|currentColor|var\(--egdv?-[a-z0-9-]+\)|url\(#egdab[0-9a-z]+-s0-g1\))$/, `${attr}=${value}`);
    }
  }
});

test('refused-color warnings are capped and say how many more were left out', () => {
  const spec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '경고 많음',
    svg: {
      viewBox: '0 0 100 100',
      children: Array.from({ length: 40 }, (_, i) => ({ tag: 'rect', attrs: { x: String(i), y: '0', width: '2', height: '2', fill: '#123456' } })),
    },
  };
  const validated = validateVisualWidgetSpec(spec);
  assert.equal(validated.ok, true);
  assert.equal(validated.warnings.length, 25, '24 detailed warnings plus one summary line');
  const summary = validated.warnings.at(-1);
  assert.equal(summary.code, 'more');
  assert.match(summary.message, /16/);
  assert.equal(validated.widget.svg.children.length, 40, 'the shapes themselves are all kept');
});

test('a clean artboard has no warnings key, and validating an already validated artboard changes nothing', () => {
  const clean = validateVisualWidgetSpec(markerArtboardSpec('깨끗'), { now: 1 });
  assert.equal(clean.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'warnings'), false, 'response shape is unchanged when nothing was refused');
  const again = validateVisualWidgetSpec(clean.widget, { now: 1 });
  assert.equal(Object.prototype.hasOwnProperty.call(again, 'warnings'), false);
  assert.deepEqual(again.widget, clean.widget);

  const dirty = validateVisualWidgetSpec({
    ...markerArtboardSpec('지저분'),
    svg: { viewBox: '0 0 10 10', children: [{ tag: 'rect', attrs: { x: '0', y: '0', width: '3', height: '3', fill: '#ff0000', stroke: 'url(#egd-desk-rail)' } }] },
  }, { now: 1 });
  assert.ok(dirty.warnings.length >= 2);
  const settled = validateVisualWidgetSpec(dirty.widget, { now: 1 });
  assert.equal(Object.prototype.hasOwnProperty.call(settled, 'warnings'), false, 'what was refused once is not refused again');
  assert.deepEqual(settled.widget, dirty.widget);
});

test('node cap (240) and depth cap (8) belong to one artboard, so several full artboards open side by side', () => {
  const flat = (n) => Array.from({ length: n }, (_, i) => ({ tag: 'rect', attrs: { id: `n${i}`, x: String(i), y: '0', width: '2', height: '2', fill: 'var(--egd-primary)' } }));
  const fullSpec = (title) => ({
    widgetType: 'diagram',
    variant: 'artboard',
    title,
    svg: { viewBox: '0 0 400 100', children: flat(80) },
    panels: [
      { title: 'P1', svg: { viewBox: '0 0 400 100', children: flat(80) } },
      { title: 'P2', svg: { viewBox: '0 0 400 100', children: flat(80) } },
    ],
  });

  // A flooded artboard first: it is cut at 240 and leaves nothing behind for the next one.
  const flood = validateVisualWidgetSpec({
    widgetType: 'diagram', variant: 'artboard', title: '범람', svg: { viewBox: '0 0 400 100', children: flat(500).map(n => ({ ...n, attrs: { ...n.attrs, id: undefined } })) },
  });
  assert.equal(flood.widget.svg.children.length, 240);

  const doc = makeInspectableDocument();
  const rendered = ['첫째', '둘째', '셋째'].map(title => doc.mount(renderVisualWidget(doc, fullSpec(title)).element));
  for (const root of rendered) {
    const svgs = allNodes(root).filter(n => n.tagName === 'svg');
    assert.deepEqual(svgs.map(svg => svg.children.length), [80, 80, 80], 'all 240 nodes of every artboard are drawn');
  }
  const ids = rendered.flatMap(idsIn);
  assert.equal(ids.length, 720);
  assert.equal(new Set(ids).size, 720, 'three artboards at the node cap share no id');
  assert.equal(doc.getElementById('n5'), null);

  // One node over the cap is cut for that artboard only.
  const over = validateVisualWidgetSpec({ ...fullSpec('초과'), panels: [{ title: 'P1', svg: { viewBox: '0 0 400 100', children: flat(80) } }, { title: 'P2', svg: { viewBox: '0 0 400 100', children: flat(81) } }] });
  assert.deepEqual([over.widget.svg.children.length, ...over.widget.panels.map(p => p.svg.children.length)], [80, 80, 80]);
  const stillFull = validateVisualWidgetSpec(fullSpec('다시'));
  assert.deepEqual([stillFull.widget.svg.children.length, ...stillFull.widget.panels.map(p => p.svg.children.length)], [80, 80, 80]);

  // Depth: level 8 is kept, level 9 is cut, independently for each artboard.
  const nest = (levels) => {
    let node = { tag: 'rect', attrs: { id: 'leaf', x: '0', y: '0', width: '2', height: '2' } };
    for (let level = levels - 1; level >= 1; level -= 1) node = { tag: 'g', attrs: { id: `lv${level}` }, children: [node] };
    return node;
  };
  const depthSpec = (levels) => ({ widgetType: 'diagram', variant: 'artboard', title: `깊이 ${levels}`, svg: { viewBox: '0 0 10 10', children: [nest(levels)] } });
  const depths = [8, 9, 8].map(levels => renderVisualWidget(doc, depthSpec(levels)));
  const leafCount = (r) => allNodes(r.element).filter(n => n.tagName === 'rect').length;
  assert.deepEqual(depths.map(leafCount), [1, 0, 1], 'a nine-level nest loses its deepest node, and its neighbours are untouched');
  const sets = depths.map(r => idsIn(r.element));
  assert.equal(new Set(sets.flat()).size, sets.flat().length, 'nested ids stay unique across the three artboards');
});

test('the briefing skill artboard examples validate with no refused color or reference, and carry no raw #hex', () => {
  const md = fs.readFileSync(path.join(APP_ROOT, 'docs/skills/egdesk-desk-briefing/SKILL.md'), 'utf8');
  const drawable = [];
  for (const [, text] of md.matchAll(/```json\n([\s\S]*?)```/g)) {
    if (!/"variant"\s*:\s*"artboard"/.test(text)) continue;
    // Every artboard example in the skill stays token-only, whether or not the fence is plain JSON.
    assert.doesNotMatch(text, /"#[0-9a-fA-F]{3,8}"/);
    let parsed;
    try { parsed = JSON.parse(text); } catch { continue; } // a fence that holds several calls or // comments is not one JSON value
    const spec = parsed?.spec ?? parsed?.args?.spec;
    if (spec?.variant !== 'artboard') continue;
    if (!(Array.isArray(spec.panels) && spec.panels.length) && !spec.svg) continue; // call-shape skeleton, nothing to draw
    drawable.push(spec);
  }
  assert.ok(drawable.length >= 1, 'the skill keeps at least one drawable artboard example');
  for (const spec of drawable) {
    const checked = validateVisualWidgetSpec(spec);
    assert.equal(checked.ok, true);
    assert.equal(checked.warnings, undefined, JSON.stringify(checked.warnings));
  }
});

test('the annotate answer adds warnings only when the artboard check refused something', () => {
  const src = fs.readFileSync(path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(src, /if \(Array\.isArray\(validated\.warnings\)\) widgetWarnings = validated\.warnings;/);
  assert.match(src, /kind: payload\.kind, createdId, \.\.\.\(widgetWarnings\.length \? \{ warnings: widgetWarnings \} : \{\}\)/);
});

// ---------------------------------------------------------------------------
// Lane ABLOFF: look-off structural inline fallback, runtime look toggle,
// negative control, and real Headless Gecko computed layout verification.
// ---------------------------------------------------------------------------

function makeLookObservableDocument({ lookOn = false } = {}) {
  const classes = new Set(lookOn ? [ARTBOARD_LOOK_CLASS] : []);
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  const notifyClassChange = () => {
    for (const obs of [...observers]) {
      if (!obs.disconnected && obs.target === documentElement) {
        obs._cb([{ type: 'attributes', attributeName: 'class', target: documentElement }], obs);
      }
    }
  };
  const makeStyle = () => {
    const map = new Map();
    return {
      _map: map,
      setProperty(k, v) { map.set(k, String(v)); },
      removeProperty(k) { const prev = map.get(k) ?? ''; map.delete(k); return prev; },
      getPropertyValue(k) { return map.get(k) ?? ''; },
      keys() { return [...map.keys()]; },
    };
  };
  const mk = (tag, ns = null) => {
    const attrs = new Map();
    const style = makeStyle();
    const node = {
      tagName: tag,
      namespaceURI: ns,
      className: '',
      textContent: '',
      isConnected: false,
      attrs,
      style,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) { node.children.push(child); return child; },
      addEventListener() {},
    };
    return node;
  };
  const documentElement = {
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => { classes.add(c); notifyClassChange(); },
      remove: (c) => { classes.delete(c); notifyClassChange(); },
    },
  };
  return {
    documentElement,
    defaultView: { MutationObserver: FakeMutationObserver },
    observers,
    createElement: (tag) => mk(tag),
    createElementNS: (ns, tag) => mk(tag, ns),
  };
}

function threePanelArtboardSpec() {
  const panelSvg = (label) => ({
    viewBox: '0 0 260 216',
    children: [
      { tag: 'rect', attrs: { x: '16', y: '12', width: '228', height: '188', rx: '10', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-primary)', 'stroke-width': '2' } },
      { tag: 'text', attrs: { x: '130', y: '110', 'text-anchor': 'middle', fill: 'var(--egd-on-surface)', 'font-size': '12', 'font-weight': '700' }, text: label },
    ],
  });
  return {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '룩 꺼짐 구조 시험',
    subtitle: '3열 격자 구조 확인',
    badge: '3패널',
    badgeTone: 'primary',
    panels: [
      { step: '1', eyebrow: '첫째', title: '패널 1', tone: 'neutral', svg: panelSvg('패널 1'), rules: [{ key: '항목 A', value: '값 1', tone: 'primary' }] },
      { step: '2', eyebrow: '둘째', title: '패널 2', tone: 'primary', svg: panelSvg('패널 2'), rules: [{ key: '항목 B', value: '값 2', tone: 'good' }] },
      { step: '3', eyebrow: '셋째', title: '패널 3', tone: 'good', svg: panelSvg('패널 3'), rules: [{ key: '항목 C', value: '값 3', tone: 'warn' }] },
    ],
    footer: '꼬리 안내 문구',
    footerTone: 'primary',
  };
}

const FORBIDDEN_APPEARANCE_PROPS = new Set([
  'color', 'background', 'background-color', 'border', 'border-color', 'border-width',
  'border-style', 'border-radius', 'box-shadow', 'font', 'font-family', 'font-size',
  'font-weight', 'letter-spacing', 'outline',
]);

test('a low, wide drawing gets a card as low as it needs, and is never squeezed until its words are too small', () => {
  const words = (x, y, text) => ({ tag: 'text', attrs: { x, y, 'font-size': 13, fill: 'var(--egd-on-surface)' }, text });
  const drawing = viewBox => ({ widgetType: 'diagram', variant: 'artboard', title: '이번 주 할 일', svg: { viewBox, children: [words(28, 30, '월'), words(28, 80, '견적 받기')] } });
  const width = 780, height = 130, low = computeWidgetRecommendedSize(drawing(`0 0 ${width} ${height}`));
  assert.ok(low.height < 240 && low.height >= 200, `no empty band above and below it: ${low.height}`);
  assert.ok(low.minHeight <= 200, `fits under a page where 200 px are left: ${low.minHeight}`);
  // Around the drawing: the head and the padding of the card (62 x 30), the padding and the edge of the sheet (22).
  const scale = Math.min((low.minWidth - 30 - 22) / width, (low.minHeight - 62 - 22) / height);
  assert.ok(13 * scale >= 10.5, `its words at the smallest size: ${(13 * scale).toFixed(1)} px`);
  const find = node => (node.className === 'egd-artboard-canvas-stage' ? node : node.children.map(find).find(Boolean));
  const stage = find(renderVisualWidget(makeMockDocument(), drawing(`0 0 ${width} ${height}`)).element);
  assert.equal(stage.style['box-sizing'], 'border-box');
  assert.ok(Number.parseInt(stage.style['min-height'], 10) + 62 <= low.minHeight, 'the sheet stays inside the smallest card');
  const usual = computeWidgetRecommendedSize(drawing('0 0 360 240'));
  assert.deepEqual([usual.width, usual.height, usual.minWidth, usual.minHeight], [540, 367, 420, 287], 'an ordinary drawing keeps its size');
});

test('ABLOFF: look-off applies structure-only inline styles; look-on strips them and preserves --egd-artboard-cols', () => {
  const docOff = makeLookObservableDocument({ lookOn: false });
  assert.equal(isArtboardLookOn(docOff), false);
  const off = renderVisualWidget(docOff, threePanelArtboardSpec());
  assert.equal(off.ok, true);

  const htmlNodesOff = allNodes(off.element).filter(n => !n.namespaceURI);
  const gridOff = htmlNodesOff.find(n => n.className === 'egd-artboard-grid');
  const panelsOff = htmlNodesOff.filter(n => n.className === 'egd-artboard-panel');
  assert.ok(gridOff);
  assert.equal(panelsOff.length, 3);
  assert.equal(gridOff.style.getPropertyValue('--egd-artboard-cols'), '3');
  assert.equal(gridOff.style.getPropertyValue('display'), 'grid');
  assert.equal(gridOff.style.getPropertyValue('grid-template-columns'), 'repeat(3, minmax(0, 1fr))');
  assert.equal(gridOff.style.getPropertyValue('gap'), '10px');
  assert.equal(off.element.style.getPropertyValue('overflow'), 'auto');
  for (const panel of panelsOff) {
    assert.equal(panel.style.getPropertyValue('display'), 'flex');
    assert.equal(panel.style.getPropertyValue('min-width'), '0');
    assert.equal(panel.style.getPropertyValue('overflow'), 'hidden');
  }
  // Structure ONLY: no HTML node receives appearance properties (colors, borders, fonts, shadows).
  for (const node of htmlNodesOff) {
    for (const prop of node.style.keys()) {
      assert.equal(FORBIDDEN_APPEARANCE_PROPS.has(prop), false, `unexpected appearance prop "${prop}" on .${node.className}`);
    }
  }

  // Look ON: zero structural inline styles on any HTML/SVG container; only --egd-artboard-cols stays on grid.
  const docOn = makeLookObservableDocument({ lookOn: true });
  assert.equal(isArtboardLookOn(docOn), true);
  const on = renderVisualWidget(docOn, threePanelArtboardSpec());
  assert.equal(on.ok, true);
  const htmlNodesOn = allNodes(on.element).filter(n => !n.namespaceURI);
  const gridOn = htmlNodesOn.find(n => n.className === 'egd-artboard-grid');
  assert.deepEqual(gridOn.style.keys(), ['--egd-artboard-cols'], 'only --egd-artboard-cols stays when look is on');
  assert.equal(gridOn.style.getPropertyValue('--egd-artboard-cols'), '3');
  for (const node of htmlNodesOn) {
    if (node === gridOn) continue;
    assert.deepEqual(node.style.keys(), [], `expected no inline styles on .${node.className} when look is on`);
  }
});

test('ABLOFF: runtime root class toggle adds/removes structural inline styles and prunes disconnected artboards', () => {
  const doc = makeLookObservableDocument({ lookOn: true });
  const first = renderVisualWidget(doc, threePanelArtboardSpec());
  const second = renderVisualWidget(doc, threePanelArtboardSpec());
  first.element.isConnected = true;
  second.element.isConnected = true;

  // Negative control: non-artboard widget is never given artboard structural inline styles even when look turns off.
  const compare = renderVisualWidget(doc, {
    widgetType: 'compare',
    title: '비교',
    left: { heading: 'A', points: ['p1'] },
    right: { heading: 'B', points: ['p2'] },
  });
  assert.equal(compare.ok, true);
  assert.equal(doc.observers.length, 1, 'multiple artboards share one document MutationObserver');

  const grid1 = allNodes(first.element).find(n => n.className === 'egd-artboard-grid');
  const grid2 = allNodes(second.element).find(n => n.className === 'egd-artboard-grid');
  assert.equal(grid1.style.getPropertyValue('display'), '');
  assert.equal(grid2.style.getPropertyValue('display'), '');

  // Toggle ON -> OFF: both artboards gain inline structural styles; compare widget stays untouched.
  doc.documentElement.classList.remove(ARTBOARD_LOOK_CLASS);
  assert.equal(grid1.style.getPropertyValue('display'), 'grid');
  assert.equal(grid1.style.getPropertyValue('grid-template-columns'), 'repeat(3, minmax(0, 1fr))');
  assert.equal(grid2.style.getPropertyValue('display'), 'grid');
  assert.deepEqual(compare.element.style.keys(), [], 'non-artboard widget receives no artboard fallback');

  // Toggle OFF -> ON: both artboards strip inline structural styles while keeping --egd-artboard-cols.
  doc.documentElement.classList.add(ARTBOARD_LOOK_CLASS);
  assert.deepEqual(grid1.style.keys(), ['--egd-artboard-cols']);
  assert.deepEqual(grid2.style.keys(), ['--egd-artboard-cols']);
  assert.deepEqual(first.element.style.keys(), []);
  assert.deepEqual(second.element.style.keys(), []);

  // Unmount both artboards -> next root class change prunes them and disconnects the shared observer.
  first.element.isConnected = false;
  second.element.isConnected = false;
  doc.documentElement.classList.remove(ARTBOARD_LOOK_CLASS);
  assert.equal(doc.observers[0].disconnected, true, 'observer disconnects once all artboards are removed');
  assert.deepEqual(grid1.style.keys(), ['--egd-artboard-cols'], 'disconnected artboard is no longer mutated');
});

test('ABLOFF headless Gecko: look-off 3-col layout fits inside card, runtime toggle hands off cleanly to CSS, and negative control proves failure without fallback', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'abloff-artboard-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const cssSource = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const modSource = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualWidgets.sys.mjs'), 'utf8');
  const spec = threePanelArtboardSpec();

  await gecko.setViewport(1280, 720);
  const result = await gecko.call(async (cssText, moduleText, artboardSpec) => {
    const style = document.createElement('style');
    style.textContent = cssText;
    document.head.append(style);

    // Start with look OFF (no egd-design-virtual class on :root).
    document.documentElement.classList.remove('egd-design-virtual');
    document.body.style.margin = '0';

    const card = document.createElement('div');
    card.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-diagram egd-widget-card-artboard';
    card.style.cssText = 'position: fixed; left: 100px; top: 60px; width: 860px; height: 540px;';
    const header = document.createElement('div');
    header.className = 'egd-card-header egd-desk-window-header';
    header.style.height = '34px';
    const body = document.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    card.append(header, body);
    document.body.append(card);

    const blob = new Blob([moduleText], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    const mod = await import(url);
    URL.revokeObjectURL(url);

    const rendered = mod.renderVisualWidget(document, artboardSpec);
    if (!rendered.ok) throw new Error(rendered.error || 'render failed');
    body.append(rendered.element);

    const measure = () => {
      const cardRect = card.getBoundingClientRect();
      const grid = card.querySelector('.egd-artboard-grid');
      const footer = card.querySelector('.egd-artboard-footer');
      const panels = [...card.querySelectorAll('.egd-artboard-panel')];
      const gridCS = getComputedStyle(grid);
      const cols = gridCS.gridTemplateColumns && gridCS.gridTemplateColumns !== 'none'
        ? gridCS.gridTemplateColumns.trim().split(/\s+/).filter(Boolean)
        : [];
      const panelRects = panels.map(p => {
        const r = p.getBoundingClientRect();
        const cs = getComputedStyle(p);
        return {
          left: Math.round(r.left * 100) / 100,
          top: Math.round(r.top * 100) / 100,
          right: Math.round(r.right * 100) / 100,
          bottom: Math.round(r.bottom * 100) / 100,
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          backgroundColor: cs.backgroundColor,
          borderTopWidth: cs.borderTopWidth,
          borderRadius: cs.borderRadius,
          inlineStyle: p.getAttribute('style') || '',
        };
      });
      const footerRect = footer.getBoundingClientRect();
      const maxPanelBottom = Math.max(...panelRects.map(r => r.bottom));
      return {
        rootHasLook: document.documentElement.classList.contains('egd-design-virtual'),
        cardBottom: Math.round(cardRect.bottom * 100) / 100,
        cardRight: Math.round(cardRect.right * 100) / 100,
        gridDisplay: gridCS.display,
        gridTemplateColumns: gridCS.gridTemplateColumns,
        columnCount: cols.length,
        gridGap: gridCS.gap,
        gridInlineStyle: grid.getAttribute('style') || '',
        widgetBodyInlineStyle: rendered.element.getAttribute('style') || '',
        artboardInlineStyle: card.querySelector('.egd-artboard').getAttribute('style') || '',
        panelsHorizontal: panelRects.length === 3 && panelRects.every((r, i) => (
          Math.abs(r.top - panelRects[0].top) <= 2 && (i === 0 || r.left > panelRects[i - 1].right - 1)
        )),
        allPanelsFitCard: panelRects.every(r => r.bottom <= cardRect.bottom + 1.5 && r.right <= cardRect.right + 1.5),
        footerFitsCard: footerRect.bottom <= cardRect.bottom + 1.5,
        footerOverlapsPanel: maxPanelBottom > footerRect.top + 1.5,
        panelRects,
      };
    };

    const waitTick = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    await waitTick();
    const lookOffInitial = measure();

    // Runtime toggle OFF -> ON
    document.documentElement.classList.add('egd-design-virtual');
    await waitTick();
    const lookOnAfterToggle = measure();

    // Runtime toggle ON -> OFF
    document.documentElement.classList.remove('egd-design-virtual');
    await waitTick();
    const lookOffAfterToggle = measure();

    // Negative control: strip inline structural fallback from grid while look is OFF
    const grid = card.querySelector('.egd-artboard-grid');
    grid.style.removeProperty('display');
    grid.style.removeProperty('grid-template-columns');
    grid.style.removeProperty('grid-auto-rows');
    grid.style.removeProperty('gap');
    await waitTick();
    const gridCS = getComputedStyle(grid);
    const negRects = [...card.querySelectorAll('.egd-artboard-panel')].map(p => p.getBoundingClientRect());
    const negCardRect = card.getBoundingClientRect();
    const negativeControl = {
      rootHasLook: document.documentElement.classList.contains('egd-design-virtual'),
      gridDisplay: gridCS.display,
      gridTemplateColumns: gridCS.gridTemplateColumns,
      panelsStacked: negRects.length === 3 && negRects[1].top > negRects[0].top + 20 && negRects[2].top > negRects[1].top + 20,
      overflowsCardBottomPx: Math.round((Math.max(...negRects.map(r => r.bottom)) - negCardRect.bottom) * 100) / 100,
    };

    return { lookOffInitial, lookOnAfterToggle, lookOffAfterToggle, negativeControl };
  }, cssSource, modSource, spec);

  // 1) Look OFF initial: 3 columns, horizontal, fits inside card, no footer overlap, look-off default appearance.
  assert.equal(result.lookOffInitial.rootHasLook, false);
  assert.equal(result.lookOffInitial.gridDisplay, 'grid');
  assert.equal(result.lookOffInitial.columnCount, 3);
  assert.equal(result.lookOffInitial.gridGap, '10px');
  assert.equal(result.lookOffInitial.panelsHorizontal, true);
  assert.equal(result.lookOffInitial.allPanelsFitCard, true);
  assert.equal(result.lookOffInitial.footerFitsCard, true);
  assert.equal(result.lookOffInitial.footerOverlapsPanel, false);
  assert.equal(result.lookOffInitial.panelRects[0].backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.equal(result.lookOffInitial.panelRects[0].borderTopWidth, '0px');
  assert.equal(result.lookOffInitial.panelRects[0].borderRadius, '0px');

  // 2) Toggle OFF -> ON: inline structural styles removed, CSS wins (border/radius/bg restored, still 3-col inside card).
  assert.equal(result.lookOnAfterToggle.rootHasLook, true);
  assert.equal(result.lookOnAfterToggle.gridDisplay, 'grid');
  assert.equal(result.lookOnAfterToggle.columnCount, 3);
  assert.equal(result.lookOnAfterToggle.gridInlineStyle, '--egd-artboard-cols: 3;');
  assert.equal(result.lookOnAfterToggle.widgetBodyInlineStyle, '');
  assert.equal(result.lookOnAfterToggle.artboardInlineStyle, '');
  assert.equal(result.lookOnAfterToggle.panelRects[0].inlineStyle, '');
  assert.equal(result.lookOnAfterToggle.panelsHorizontal, true);
  assert.equal(result.lookOnAfterToggle.allPanelsFitCard, true);
  assert.equal(result.lookOnAfterToggle.footerFitsCard, true);
  assert.equal(result.lookOnAfterToggle.footerOverlapsPanel, false);
  assert.equal(result.lookOnAfterToggle.panelRects[0].borderRadius, '12px');
  assert.notEqual(result.lookOnAfterToggle.panelRects[0].borderTopWidth, '0px');

  // 3) Toggle ON -> OFF: inline structural styles return cleanly, 3-col inside card, default appearance returns.
  assert.equal(result.lookOffAfterToggle.rootHasLook, false);
  assert.equal(result.lookOffAfterToggle.gridDisplay, 'grid');
  assert.equal(result.lookOffAfterToggle.columnCount, 3);
  assert.equal(result.lookOffAfterToggle.panelsHorizontal, true);
  assert.equal(result.lookOffAfterToggle.allPanelsFitCard, true);
  assert.equal(result.lookOffAfterToggle.footerFitsCard, true);
  assert.equal(result.lookOffAfterToggle.footerOverlapsPanel, false);
  assert.equal(result.lookOffAfterToggle.panelRects[0].borderRadius, '0px');

  // 4) Negative control: without inline structural fallback in look-off, grid collapses to 1-col block and overflows card.
  assert.equal(result.negativeControl.rootHasLook, false);
  assert.equal(result.negativeControl.gridDisplay, 'block');
  assert.equal(result.negativeControl.gridTemplateColumns, 'none');
  assert.equal(result.negativeControl.panelsStacked, true);
  assert.ok(result.negativeControl.overflowsCardBottomPx > 0, `expected bottom overflow without fallback, got ${result.negativeControl.overflowsCardBottomPx}`);
});
