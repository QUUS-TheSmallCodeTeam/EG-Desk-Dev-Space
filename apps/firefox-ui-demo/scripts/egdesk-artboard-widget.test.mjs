import assert from 'node:assert/strict';
import test from 'node:test';

import {
  renderVisualWidget,
  sanitizeArtboardSvg,
  validateVisualWidgetSpec,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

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
