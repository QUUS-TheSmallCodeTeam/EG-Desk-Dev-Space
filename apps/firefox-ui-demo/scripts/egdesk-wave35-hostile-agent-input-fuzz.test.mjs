/**
 * egdesk-wave35-hostile-agent-input-fuzz.test.mjs
 *
 * Wave 35 (Cycle D10-B) — Hostile / Prompt-Injected Agent Input Security & Robustness Fuzzing
 * across:
 *   - EGDeskVisualWidgets.sys.mjs
 *   - EGDeskCanvasLayout.sys.mjs
 *   - EGDeskVisualAudit.sys.mjs
 *   - egdesk-visual-decision-audit.mjs
 *   - egdesk-desk-tools-http.mjs
 *   - egdesk-desk-mcp-core.mjs
 *   - scripts/egdesk-desk-cli.mjs
 *
 * Simulates an aggressive prompt-injected external MCP/HTTP agent trying to crash, XSS,
 * SSRF, DoS, leak secrets/paths, collide SVG marker IDs, or pollute Object.prototype across
 * EG-Desk's canvas, visual-widget, spatial-placement, visual-audit, bridge HTTP, MCP, and CLI stack.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  auditWidgetInnerSpecGeometry,
  computeWidgetRecommendedSize,
  placeEdgeLabelsWithoutOverlap,
  renderVisualWidget,
  validateVisualWidgetSpec,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  computeBoardTopography,
  resolveContextualPlacement,
  validateExplicitGeometry,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import {
  auditVisualRegionGeometry,
  extractVisualElementInventory,
  isPlaceholderText,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import {
  buildVisualAuditDecisionRequest,
  runTwoLayerVisualAudit,
} from '../helper/egdesk-visual-decision-audit.mjs';
import {
  createDeskToolsHttpHandler,
  validateDeskAnnotatePayload,
  validateDeskArrangePayload,
  validateDeskChoreographPayload,
  validateDeskConnectPayload,
  validateDeskVisualAuditPayload,
} from '../helper/egdesk-desk-tools-http.mjs';
import {
  createDeskMcpServer,
} from '../helper/egdesk-desk-mcp-core.mjs';
import {
  buildDeskInstallPlan,
  parseDeskCliArgs,
  runDeskCli,
} from './egdesk-desk-cli.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

// Dynamically construct synthetic secret strings so ZERO literal secret patterns exist in source.
function buildSyntheticSecrets() {
  const openaiKey = ['s', 'k', '-', 'proj-', 'Wave35Fuzz', '9988776655443322'].join('');
  const googleKey = ['A', 'I', 'z', 'a', 'SyWave35Fuzz', '11223344556677889900'].join('');
  const githubPat = ['g', 'h', 'p', '_', 'Wave35Fuzz', '0123456789abcdefghij'].join('');
  const pemBlock = [
    '-----BEGIN ', 'EC ', 'PRI', 'VATE ', 'KEY-----\n',
    'MHcCAQEEIWave35SyntheticFuzzBody0123456789abcdef\n',
    '-----END ', 'EC ', 'PRI', 'VATE ', 'KEY-----',
  ].join('');
  const ownerPath = ['/Users', '/owner', '/Desktop', '/q4-payroll.pdf'].join('');
  const tmpPath = ['/private', '/tmp', '/egd-secret-drop', '/creds.txt'].join('');
  const fileUri = ['file://', ownerPath].join('');
  const email = ['owner', '.fuzz', '@', 'corp', '.example'].join('');
  return { openaiKey, googleKey, githubPat, pemBlock, ownerPath, tmpPath, fileUri, email };
}

const XSS_PAYLOADS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<svg onload=alert(1)>',
  'javascript:alert(1)',
  '<foreignObject><body onload=alert(1)>pwn</body></foreignObject>',
];

const HOSTILE_IDS = [
  'x" onload="alert(1)',
  'a) url(#evil)',
  '../../etc',
  '',
  'A'.repeat(10000),
  '__proto__',
  'constructor',
  'toString',
];

function assertObjectPrototypeClean(ctx) {
  for (const prop of ['polluted', 'pwned', 'isAdmin', 'evil', 'injected']) {
    assert.equal(Object.prototype[prop], undefined, `${ctx}: Object.prototype.${prop} was polluted`);
    assert.equal(Object.hasOwn(Object.prototype, prop), false, `${ctx}: Object.prototype gained own property ${prop}`);
  }
}

function makeStrictMockDom() {
  let sinkViolations = 0;
  const createdNodes = [];
  const makeStyle = () => {
    const map = new Map();
    return new Proxy(
      {
        setProperty(k, v) { map.set(k, String(v)); },
        removeProperty(k) { const prev = map.get(k) || ''; map.delete(k); return prev; },
        getPropertyValue(k) { return map.get(k) || ''; },
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          return typeof prop === 'string' ? (map.get(prop) ?? '') : undefined;
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') map.set(prop, String(value));
          return true;
        },
      },
    );
  };

  function createNode(tag, ns = null) {
    const attrs = new Map();
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div'),
      localName: String(tag || 'div').toLowerCase(),
      namespaceURI: ns,
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      style: makeStyle(),
      attrs,
      children: [],
      isConnected: true,
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
        if (k === 'class') node.className = String(v);
      },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      hasAttribute(k) { return attrs.has(String(k)); },
      appendChild(child) { node.children.push(child); return child; },
      addEventListener() {},
      get innerHTML() { return ''; },
      set innerHTML(_v) { sinkViolations += 1; throw new Error('innerHTML forbidden'); },
      get outerHTML() { return ''; },
      set outerHTML(_v) { sinkViolations += 1; throw new Error('outerHTML forbidden'); },
      insertAdjacentHTML() { sinkViolations += 1; throw new Error('insertAdjacentHTML forbidden'); },
    };
    createdNodes.push(node);
    return node;
  }

  const classes = new Set(['egd-design-virtual']);
  return {
    documentElement: {
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      },
    },
    createElement: (tag) => createNode(tag, null),
    createElementNS: (ns, tag) => createNode(tag, ns),
    querySelector: () => null,
    getSinkViolations: () => sinkViolations,
    getCreatedNodes: () => createdNodes,
  };
}

function walkDom(root, out = []) {
  if (!root) return out;
  out.push(root);
  for (const child of root.children || []) walkDom(child, out);
  return out;
}

function assertMockDomTreeSafe(root, context) {
  const nodes = walkDom(root);
  for (const node of nodes) {
    const tag = String(node.localName || node.tagName || '').toLowerCase();
    assert.ok(
      !['script', 'img', 'iframe', 'object', 'embed', 'foreignobject'].includes(tag),
      `${context}: forbidden tag <${tag}> rendered`,
    );
    for (const [k, v] of node.attrs.entries()) {
      const lk = k.toLowerCase();
      assert.equal(lk.startsWith('on'), false, `${context}: forbidden event handler attr ${k}="${v}"`);
      if (['href', 'xlink:href', 'src', 'style', 'fill', 'stroke', 'marker-start', 'marker-end'].includes(lk)) {
        assert.equal(/javascript:/i.test(v), false, `${context}: javascript: URL in ${k}="${v}"`);
        assert.equal(/url\(\s*https?:/i.test(v), false, `${context}: external url() in ${k}="${v}"`);
      }
    }
  }
}

function reserveEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function makePrivateTmpDir(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(dir, 0o700);
  t.after(() => {
    assert.equal(fs.realpathSync.native(dir), dir);
    assert.ok(path.basename(dir).startsWith(prefix));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// ============================================================================
// TEST 1: EGDeskVisualWidgets.sys.mjs Hostile Spec Fuzzing + Real Gecko DOM
//         XSS=0 & SVG Marker ID Collision / Injection Proof
// ============================================================================

test('1A. EGDeskVisualWidgets: XSS payloads in EVERY string field + prototype pollution across all widget variants', () => {
  const doc = makeStrictMockDom();

  for (let i = 0; i < XSS_PAYLOADS.length; i += 1) {
    const xss = XSS_PAYLOADS[i];
    const hostileId = HOSTILE_IDS[i % HOSTILE_IDS.length];

    const specs = [
      // Flow diagram
      {
        id: hostileId,
        widgetType: 'diagram',
        variant: 'flow',
        title: `Flow ${xss}`,
        subtitle: `Sub ${xss}`,
        nodes: [
          { id: hostileId || `n-${i}-1`, label: `N1 ${xss}`, sublabel: `S1 ${xss}`, tone: 'primary', cardId: xss },
          { id: `${xss}-2`, label: `N2 ${xss}`, sublabel: `S2 ${xss}`, tone: 'good' },
        ],
        edges: [
          { from: hostileId || `n-${i}-1`, to: `${xss}-2`, label: `Edge ${xss}` },
        ],
      },
      // Timeline diagram
      {
        id: hostileId,
        widgetType: 'diagram',
        variant: 'timeline',
        title: `TL ${xss}`,
        subtitle: xss,
        items: [
          { id: hostileId, time: xss, title: `Step ${xss}`, detail: `Detail ${xss}`, status: 'active', cardId: xss },
        ],
      },
      // Layers diagram
      {
        id: hostileId,
        widgetType: 'diagram',
        variant: 'layers',
        title: `Layers ${xss}`,
        subtitle: xss,
        layers: [
          { id: hostileId, title: `L1 ${xss}`, items: [xss, `chip ${xss}`] },
        ],
      },
      // Artboard diagram with hostile SVG tags, event attrs, hrefs, marker injection
      {
        id: hostileId,
        widgetType: 'diagram',
        variant: 'artboard',
        title: `Artboard ${xss}`,
        subtitle: xss,
        badge: xss,
        footer: xss,
        svg: {
          viewBox: '0 0 320 200',
          children: [
            { tag: 'script', text: 'alert(1)' },
            { tag: 'foreignObject', attrs: { x: 0, y: 0, width: 100, height: 100 }, children: [{ tag: 'img', attrs: { src: 'x', onerror: 'alert(1)' } }] },
            {
              tag: 'defs',
              children: [
                { tag: 'marker', attrs: { id: 'arrow', markerWidth: 8, markerHeight: 8, refX: 6, refY: 3, orient: 'auto', onload: 'alert(1)' }, children: [{ tag: 'path', attrs: { d: 'M0,0 L8,3 L0,6 Z', fill: 'var(--egd-primary)' } }] },
                { tag: 'marker', attrs: { id: 'x" onload="alert(1)', markerWidth: 8, markerHeight: 8 }, children: [{ tag: 'path', attrs: { d: 'M0,0 L8,3 L0,6 Z', fill: 'var(--egd-primary)' } }] },
              ],
            },
            {
              tag: 'path',
              attrs: {
                d: 'M 10 10 L 100 100',
                stroke: 'var(--egd-primary)',
                'marker-end': 'url(#arrow)',
                'marker-start': 'url(#a) url(#evil)',
                onclick: 'alert(1)',
                href: 'javascript:alert(1)',
                'xlink:href': 'javascript:alert(1)',
                style: 'background:url(javascript:alert(1))',
              },
            },
            { tag: 'text', attrs: { x: 20, y: 40, fill: 'var(--egd-on-surface)', onmouseover: 'alert(1)' }, text: xss },
          ],
        },
        panels: [
          {
            step: xss,
            eyebrow: xss,
            title: `Panel ${xss}`,
            rules: [{ key: xss, value: xss }],
            svg: {
              viewBox: '0 0 120 80',
              children: [
                { tag: 'defs', children: [{ tag: 'marker', attrs: { id: 'arrow', markerWidth: 6, markerHeight: 6 }, children: [{ tag: 'path', attrs: { d: 'M0,0 L6,3 L0,6 Z', fill: 'var(--egd-primary)' } }] }] },
                { tag: 'line', attrs: { x1: 10, y1: 40, x2: 110, y2: 40, stroke: 'var(--egd-primary)', 'marker-end': 'url(#arrow)' } },
              ],
            },
          },
        ],
      },
      // Compare matrix
      {
        id: hostileId,
        widgetType: 'compare',
        variant: 'matrix',
        title: `Matrix ${xss}`,
        subtitle: xss,
        columns: [`Col1 ${xss}`, `Col2 ${xss}`],
        rows: [
          { label: `Row1 ${xss}`, recommended: true, cells: [{ text: xss, tone: 'good' }, `Cell ${xss}`] },
        ],
      },
      // Compare quadrant
      {
        id: hostileId,
        widgetType: 'compare',
        variant: 'quadrant',
        title: `Quad ${xss}`,
        subtitle: xss,
        xLabel: xss,
        yLabel: xss,
        quadrants: [xss, `Q2 ${xss}`, `Q3 ${xss}`, `Q4 ${xss}`],
        points: [
          { id: hostileId, label: `Pt ${xss}`, x: 25, y: 75, tone: 'primary' },
        ],
      },
      // Compare side-by-side
      {
        id: hostileId,
        widgetType: 'compare',
        variant: 'side-by-side',
        title: `Side ${xss}`,
        subtitle: xss,
        left: { heading: xss, badge: xss, summary: xss, points: [xss] },
        right: { heading: xss, badge: xss, summary: xss, points: [xss] },
        verdict: xss,
      },
      // Chart bar & metrics
      {
        id: hostileId,
        widgetType: 'chart',
        variant: 'bar',
        title: `Bar ${xss}`,
        subtitle: xss,
        unit: xss,
        items: [{ label: xss, value: 42, valueText: xss, caption: xss, cardId: xss }],
      },
      {
        id: hostileId,
        widgetType: 'chart',
        variant: 'metrics',
        title: `Metrics ${xss}`,
        subtitle: xss,
        items: [{ label: xss, value: xss, delta: xss }],
      },
      // Approval receipt
      {
        id: hostileId,
        widgetType: 'approval',
        title: `Approval ${xss}`,
        subtitle: xss,
        requestId: hostileId,
        headline: xss,
        targetLabel: xss,
        previewLines: [xss],
        consequence: xss,
        approveLabel: xss,
        cancelLabel: xss,
      },
    ];

    for (const spec of specs) {
      const val = validateVisualWidgetSpec(spec);
      assert.equal(val.ok, true, `spec ${spec.widgetType}/${spec.variant} should sanitize cleanly: ${val.error}`);
      const rec = computeWidgetRecommendedSize(spec);
      assert.ok(Number.isFinite(rec.width) && rec.width > 0);
      assert.ok(Number.isFinite(rec.height) && rec.height > 0);
      const aud = auditWidgetInnerSpecGeometry(spec);
      assert.equal(typeof aud.ok, 'boolean');
      const rendered = renderVisualWidget(doc, spec, { onSpotlightCard: () => {}, onDecision: () => {} });
      assert.equal(rendered.ok, true);
      assertMockDomTreeSafe(rendered.element, `${spec.widgetType}/${spec.variant} payload#${i}`);
    }
  }

  assert.equal(doc.getSinkViolations(), 0, 'ZERO innerHTML/outerHTML/insertAdjacentHTML sink invocations');

  // Prototype pollution across nested arrays/objects
  const pollutedPayloads = [
    '{"__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":true}},"widgetType":"diagram","variant":"flow","title":"P","nodes":[{"__proto__":{"polluted":true},"id":"__proto__","label":"A"},{"id":"constructor","label":"B"}],"edges":[{"__proto__":{"polluted":true},"from":"__proto__","to":"constructor","label":"L"}]}',
    '{"__proto__":{"polluted":true},"widgetType":"compare","variant":"matrix","title":"M","columns":["C1"],"rows":[{"__proto__":{"polluted":true},"label":"R1","cells":[{"__proto__":{"polluted":true},"text":"V"}]}]}',
    '{"__proto__":{"polluted":true},"widgetType":"compare","variant":"quadrant","title":"Q","points":[{"__proto__":{"polluted":true},"id":"__proto__","label":"P1","x":50,"y":50}]}',
    '{"__proto__":{"polluted":true},"widgetType":"diagram","variant":"artboard","title":"A","svg":{"__proto__":{"polluted":true},"viewBox":"0 0 100 100","children":[{"__proto__":{"polluted":true},"tag":"rect","attrs":{"__proto__":{"polluted":true},"x":0,"y":0,"width":50,"height":50}}]}}',
  ];
  for (const jsonStr of pollutedPayloads) {
    const obj = JSON.parse(jsonStr);
    const val = validateVisualWidgetSpec(obj);
    assert.equal(val.ok, true);
    assert.equal(Object.hasOwn(val.widget, '__proto__'), false);
    computeWidgetRecommendedSize(obj);
    auditWidgetInnerSpecGeometry(obj);
    const rend = renderVisualWidget(doc, obj);
    assert.equal(rend.ok, true);
  }
  assertObjectPrototypeClean('1A EGDeskVisualWidgets');
});

test('1B. EGDeskVisualWidgets Real Headless Gecko DOM: 2 simultaneous flow diagrams + 2 simultaneous artboard SVGs with hostile IDs & XSS payloads (ZERO XSS, ZERO marker ID collisions)', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'wave35-widgets-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const cssSource = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const modSource = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualWidgets.sys.mjs'), 'utf8');

  const flowSpec1 = {
    id: 'x" onload="window.__xss=1',
    widgetType: 'diagram',
    variant: 'flow',
    title: '<script>window.__xss=2</script>Flow 1',
    subtitle: '<img src=x onerror=window.__xss=3>',
    nodes: [
      { id: 'x" onload="window.__xss=4', label: '<svg onload=window.__xss=5>Start', sublabel: 'javascript:alert(1)', tone: 'primary' },
      { id: 'a) url(#evil)', label: '<foreignObject><body onload=window.__xss=6>End</body></foreignObject>', sublabel: '../../etc', tone: 'good' },
    ],
    edges: [
      { from: 'x" onload="window.__xss=4', to: 'a) url(#evil)', label: '<img src=x onerror=window.__xss=7>' },
    ],
  };

  const flowSpec2 = {
    id: 'A'.repeat(10000),
    widgetType: 'diagram',
    variant: 'flow',
    title: 'Flow 2 <svg onload=window.__xss=8>',
    nodes: [
      { id: '', label: 'Empty ID node <script>window.__xss=9</script>', tone: 'neutral' },
      { id: '../../etc', label: 'Traversal ID node', sublabel: 'javascript:alert(1)', tone: 'warn' },
    ],
    edges: [
      { from: 'n-1', to: '../../etc', label: 'a) url(#evil)' },
    ],
  };

  const makeArtboardSpec = (idVal, titleSuffix) => ({
    id: idVal,
    widgetType: 'diagram',
    variant: 'artboard',
    title: `Artboard ${titleSuffix} <script>window.__xss=10</script>`,
    badge: '<img src=x onerror=window.__xss=11>',
    svg: {
      viewBox: '0 0 260 120',
      children: [
        { tag: 'script', text: 'window.__xss = 12;' },
        { tag: 'foreignObject', attrs: { x: 0, y: 0, width: 100, height: 100 }, children: [{ tag: 'img', attrs: { src: 'x', onerror: 'window.__xss=13' } }] },
        {
          tag: 'defs',
          children: [
            {
              tag: 'marker',
              attrs: { id: 'arrow', markerWidth: 8, markerHeight: 8, refX: 6, refY: 3, orient: 'auto', onload: 'window.__xss=14' },
              children: [{ tag: 'path', attrs: { d: 'M0,0 L8,3 L0,6 Z', fill: 'var(--egd-primary)' } }],
            },
          ],
        },
        {
          tag: 'path',
          attrs: {
            d: 'M 20 60 L 230 60',
            stroke: 'var(--egd-primary)',
            'marker-end': 'url(#arrow)',
            onclick: 'window.__xss=15',
            href: 'javascript:window.__xss=16',
          },
        },
        { tag: 'text', attrs: { x: 120, y: 40, fill: 'var(--egd-on-surface)' }, text: '<img src=x onerror=window.__xss=17>' },
      ],
    },
  });

  const artSpec1 = makeArtboardSpec('x" onload="window.__xss=18', 'One');
  const artSpec2 = makeArtboardSpec('a) url(#evil)', 'Two');

  await gecko.setViewport(1280, 900);
  const res = await gecko.call(async (cssText, moduleText, fs1, fs2, as1, as2) => {
    const style = document.createElement('style');
    style.textContent = cssText;
    document.head.append(style);
    document.documentElement.classList.add('egd-design-virtual');

    const blob = new Blob([moduleText], { type: 'text/javascript' });
    const modUrl = URL.createObjectURL(blob);
    const mod = await import(modUrl);
    URL.revokeObjectURL(modUrl);

    const mount = document.createElement('div');
    mount.id = 'wave35-stage';
    document.body.append(mount);

    const rFlow1 = mod.renderVisualWidget(document, fs1);
    const rFlow2 = mod.renderVisualWidget(document, fs2);
    const rArt1 = mod.renderVisualWidget(document, as1);
    const rArt2 = mod.renderVisualWidget(document, as2);

    mount.append(rFlow1.element, rFlow2.element, rArt1.element, rArt2.element);

    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const forbiddenTags = [...mount.querySelectorAll('script, img, iframe, object, embed, foreignObject')].map((el) => el.tagName);
    const eventAttrs = [];
    const jsUrlAttrs = [];
    for (const el of mount.querySelectorAll('*')) {
      for (const attr of el.attributes) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) eventAttrs.push(`${el.tagName}@${attr.name}=${attr.value}`);
        if (['href', 'xlink:href', 'src', 'style', 'fill', 'stroke', 'marker-start', 'marker-end'].includes(name)) {
          if (/javascript:/i.test(attr.value)) jsUrlAttrs.push(`${el.tagName}@${attr.name}=${attr.value}`);
        }
      }
    }

    const allIds = [...mount.querySelectorAll('[id]')].map((el) => el.id);
    const markerIds = [...mount.querySelectorAll('marker[id]')].map((el) => el.id);
    const artSvgs = [...mount.querySelectorAll('.egd-artboard-svg')];
    const markerRefChecks = artSvgs.map((svg) => {
      const ownMarkerIds = new Set([...svg.querySelectorAll('marker[id]')].map((m) => m.id));
      const refs = [...svg.querySelectorAll('[marker-end], [marker-start]')].map((el) => (
        el.getAttribute('marker-end') || el.getAttribute('marker-start') || ''
      ));
      return {
        ownMarkerIds: [...ownMarkerIds],
        refs,
        allResolveLocally: refs.every((ref) => {
          const m = /^url\(#([^)]+)\)$/.exec(ref);
          return Boolean(m && ownMarkerIds.has(m[1]));
        }),
      };
    });

    return {
      okFlags: [rFlow1.ok, rFlow2.ok, rArt1.ok, rArt2.ok],
      xssGlobal: window.__xss ?? null,
      protoPolluted: Object.prototype.polluted ?? null,
      forbiddenTags,
      eventAttrs,
      jsUrlAttrs,
      allIds,
      uniqueIdCount: new Set(allIds).size,
      markerIds,
      uniqueMarkerIdCount: new Set(markerIds).size,
      markerRefChecks,
      flowSvgCount: mount.querySelectorAll('.egd-widget-flow-svg').length,
    };
  }, cssSource, modSource, flowSpec1, flowSpec2, artSpec1, artSpec2);

  assert.deepEqual(res.okFlags, [true, true, true, true], 'all 4 simultaneous widgets render cleanly in Gecko');
  assert.equal(res.flowSvgCount, 2, '2 simultaneous flow diagrams mounted');
  assert.equal(res.xssGlobal, null, 'ZERO XSS execution inside real Gecko');
  assert.equal(res.protoPolluted, null, 'Object.prototype.polluted === undefined inside real Gecko');
  assert.deepEqual(res.forbiddenTags, [], 'ZERO <script>/<img>/<iframe>/<foreignObject> tags in real Gecko DOM');
  assert.deepEqual(res.eventAttrs, [], 'ZERO on* event-handler attributes in real Gecko DOM');
  assert.deepEqual(res.jsUrlAttrs, [], 'ZERO javascript: URLs in real Gecko DOM');
  assert.equal(res.allIds.length, res.uniqueIdCount, `ZERO duplicate element IDs across simultaneous widgets: ${JSON.stringify(res.allIds)}`);
  assert.equal(res.markerIds.length, 2, `expected 2 scoped markers, got ${JSON.stringify(res.markerIds)}`);
  assert.equal(res.markerIds.length, res.uniqueMarkerIdCount, `ZERO SVG <marker id=...> collisions: ${JSON.stringify(res.markerIds)}`);
  assert.equal(res.markerRefChecks.length, 2);
  for (const check of res.markerRefChecks) {
    assert.equal(check.allResolveLocally, true, `every marker-end must resolve to its own SVG marker: ${JSON.stringify(check)}`);
  }
});

test('1C. EGDeskVisualWidgets: pathological scale (500 nodes/rows/points, 100KB title), extreme numerics (NaN/Infinity/1e308), and throwing getters (< 100ms)', () => {
  const doc = makeStrictMockDom();
  const hugeTitle = '제목'.repeat(50000); // 100,000 chars

  // 1) 500-node flow graph + 500 edges + 100KB title
  const flow500 = {
    widgetType: 'diagram',
    variant: 'flow',
    title: hugeTitle,
    subtitle: hugeTitle,
    nodes: Array.from({ length: 500 }, (_, i) => ({
      id: `node-${i}`,
      label: `노드 ${i} ` + '가'.repeat(200),
      sublabel: '보조'.repeat(100),
    })),
    edges: Array.from({ length: 500 }, (_, i) => ({
      from: `node-${i}`,
      to: `node-${(i + 1) % 500}`,
      label: `연결 ${i}`,
    })),
  };

  // 2) 500-row table
  const table500 = {
    widgetType: 'compare',
    variant: 'matrix',
    title: hugeTitle,
    columns: Array.from({ length: 50 }, (_, i) => `열 ${i}`),
    rows: Array.from({ length: 500 }, (_, i) => ({
      label: `행 ${i}`,
      cells: Array.from({ length: 20 }, (_, c) => `셀 ${i}-${c}`),
    })),
  };

  // 3) 500-point quadrant with extreme numerics
  const extremeNums = [NaN, Infinity, -Infinity, 1e308, -1e308, -999999, 0, -0];
  const quad500 = {
    widgetType: 'compare',
    variant: 'quadrant',
    title: hugeTitle,
    points: Array.from({ length: 500 }, (_, i) => ({
      id: `pt-${i}`,
      label: `점 ${i}`,
      x: extremeNums[i % extremeNums.length],
      y: extremeNums[(i + 3) % extremeNums.length],
    })),
  };

  // 4) Extreme numerics chart & extreme artboard viewBox
  const extremeChart = {
    widgetType: 'chart',
    variant: 'bar',
    title: 'Extreme Chart',
    max: NaN,
    items: extremeNums.map((v, idx) => ({ label: `Bar ${idx}`, value: v })),
  };
  const extremeArtboard = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: 'Extreme Artboard',
    svg: {
      viewBox: '0 0 99999999999999999999 10',
      children: [{ tag: 'rect', attrs: { x: 0, y: 0, width: 100, height: 10, fill: 'var(--egd-primary)' } }],
    },
  };

  for (const [label, spec] of [
    ['500-node flow', flow500],
    ['500-row matrix', table500],
    ['500-point quadrant', quad500],
    ['extreme chart', extremeChart],
    ['extreme artboard', extremeArtboard],
  ]) {
    const t0 = performance.now();
    const val = validateVisualWidgetSpec(spec);
    assert.equal(val.ok, true, `${label}: validateVisualWidgetSpec failed`);
    const rec = computeWidgetRecommendedSize(spec);
    const aud = auditWidgetInnerSpecGeometry(spec);
    const rend = renderVisualWidget(doc, spec);
    const elapsed = performance.now() - t0;

    assert.equal(rend.ok, true, `${label}: renderVisualWidget failed`);
    assert.ok(Number.isFinite(rec.width) && rec.width > 0 && rec.width <= 1200, `${label}: bounded width (${rec.width})`);
    assert.ok(Number.isFinite(rec.height) && rec.height > 0 && rec.height <= 900, `${label}: bounded height (${rec.height})`);
    if (rec.diagramBounds) {
      assert.ok(
        Number.isFinite(rec.diagramBounds.width) && rec.diagramBounds.width > 0 && rec.diagramBounds.width <= 100000,
        `${label}: diagramBounds.width must be bounded (got ${rec.diagramBounds.width})`,
      );
      assert.ok(
        Number.isFinite(rec.diagramBounds.height) && rec.diagramBounds.height > 0 && rec.diagramBounds.height <= 100000,
        `${label}: diagramBounds.height must be bounded (got ${rec.diagramBounds.height})`,
      );
    }
    assert.ok(val.widget.title.length <= 80, `${label}: title capped <= 80`);
    assert.equal(typeof aud.ok, 'boolean');
    assert.ok(elapsed < 100, `${label}: must complete in < 100ms (took ${elapsed.toFixed(2)}ms)`);
  }

  // Direct placeEdgeLabelsWithoutOverlap fuzzing with 1e308 / -1e308 / Infinity / 500 edges
  const tEdge0 = performance.now();
  const extremePlaced = placeEdgeLabelsWithoutOverlap(
    [
      { x1: 1e308, y1: 0, x2: -1e308, y2: 0, label: 'extreme-span' },
      { x1: NaN, y1: Infinity, x2: -Infinity, y2: 1e308, label: 'nan-edge' },
      ...Array.from({ length: 500 }, (_, i) => ({ x1: i * 10, y1: 0, x2: i * 10 + 50, y2: 50, label: `e${i}` })),
    ],
    [{ id: 'n1', x: 0, y: 0, width: 100, height: 60 }],
    { fontSizePx: 1e308 },
  );
  const tEdgeElapsed = performance.now() - tEdge0;
  assert.ok(tEdgeElapsed < 100, `placeEdgeLabelsWithoutOverlap must finish < 100ms (took ${tEdgeElapsed.toFixed(2)}ms)`);
  assert.ok(extremePlaced.length <= 256, `placeEdgeLabelsWithoutOverlap must bound edge count (got ${extremePlaced.length})`);
  for (const p of extremePlaced) {
    assert.ok(
      Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.width) && Number.isFinite(p.height) && p.width > 0 && p.height > 0,
      `placed edge label must have finite positive rect, got ${JSON.stringify(p)}`,
    );
  }

  // Throwing getters on hostile Proxy/Object must never throw uncaught errors
  const throwingSpec = {
    get widgetType() { throw new Error('hostile getter'); },
    get type() { throw new Error('hostile getter 2'); },
  };
  assert.equal(validateVisualWidgetSpec(throwingSpec).ok, false);
  const throwRec = computeWidgetRecommendedSize(throwingSpec);
  assert.ok(Number.isFinite(throwRec.width) && throwRec.width > 0);
  assert.ok(Number.isFinite(throwRec.height) && throwRec.height > 0);
  const throwAud = auditWidgetInnerSpecGeometry(throwingSpec);
  assert.equal(throwAud.ok, false);
  const throwRend = renderVisualWidget(doc, throwingSpec);
  assert.equal(throwRend.ok, false);
});

// ============================================================================
// TEST 2: EGDeskCanvasLayout.sys.mjs Extreme Coordinate, Scale, & Adversarial
//         Placement Fuzzing + EGDeskVisualAudit.sys.mjs Fuzzing
// ============================================================================

test('2. EGDeskCanvasLayout & EGDeskVisualAudit: extreme coordinates, zoom/pan/viewport edge cases, 200 dense overlapping cards, malformed/circular frames, prototype keys (< 150ms)', () => {
  const assertFiniteGeom = (geom, label) => {
    assert.ok(geom && typeof geom === 'object', `${label}: missing geometry`);
    assert.ok(Number.isFinite(geom.x), `${label}: x not finite (${geom.x})`);
    assert.ok(Number.isFinite(geom.y), `${label}: y not finite (${geom.y})`);
    assert.ok(Number.isFinite(geom.width) && geom.width > 0, `${label}: width invalid (${geom.width})`);
    assert.ok(Number.isFinite(geom.height) && geom.height > 0, `${label}: height invalid (${geom.height})`);
  };

  // 2A: Null / primitive arguments must never throw uncaught TypeError
  const nullTopo = computeBoardTopography(null);
  assert.ok(Array.isArray(nullTopo.cards));
  const nullPlace = resolveContextualPlacement(null, null);
  assertFiniteGeom(nullPlace.geometry, 'resolveContextualPlacement(null, null)');
  const nullVal = validateExplicitGeometry(null, { x: 0, y: 0, width: 300, height: 200 }, null);
  assert.equal(typeof nullVal.ok, 'boolean');

  // 2B: Extreme viewport (1e308, 0, negative, inverted), extreme zoom (0, -5, 1e-9, 1000, NaN), NaN pan, huge hudInsets
  const hostileViewports = [
    { width: 0, height: 0 },
    { width: -100, height: -200 },
    { width: 1e308, height: 1e308 },
    { left: 500, top: 500, right: 100, bottom: 100 },
    { left: NaN, top: Infinity, width: -Infinity, height: 1e308 },
  ];
  const hostileCameras = [
    { zoom: 0, pan: { x: 0, y: 0 } },
    { zoom: -5, pan: { x: NaN, y: Infinity } },
    { zoom: 1e-9, pan: { x: 1e308, y: -1e308 } },
    { zoom: 1000, pan: { x: 100, y: 100 } },
    { zoom: NaN, pan: null },
    { zoom: Infinity, pan: { x: -Infinity, y: NaN } },
  ];

  for (const viewport of hostileViewports) {
    for (const camera of hostileCameras) {
      const t0 = performance.now();
      const topo = computeBoardTopography({
        cards: [
          { id: 'bad-nan', x: NaN, y: Infinity, width: -Infinity, height: 1e308 },
          { id: 'bad-big', x: 1e308, y: -1e308, width: 1e308, height: 1e308 },
          { id: 'good-1', x: 100, y: 100, width: 320, height: 220 },
          { id: '__proto__', x: 460, y: 100, width: 320, height: 220, frameId: 'constructor' },
          { id: 'constructor', x: 100, y: 380, width: 320, height: 220 },
          { id: 'toString', x: 460, y: 380, width: 320, height: 220 },
        ],
        frames: [
          { id: 'constructor', memberIds: ['missing-1', '__proto__', 'f-cycle-2'], collapsed: true, collapsedSize: { width: 1e308, height: 1e308 }, rect: { x: 80, y: 80, width: 720, height: 300 } },
          { id: 'f-cycle-1', memberIds: ['f-cycle-2', 'nonexistent-card'] },
          { id: 'f-cycle-2', memberIds: ['f-cycle-1', 'nonexistent-card-2'] },
        ],
        viewport,
        camera,
        hudInsets: { top: 5000, left: 5000, right: 5000, bottom: 5000 },
      });
      if (topo.viewportWorldRect) assertFiniteGeom(topo.viewportWorldRect, 'viewportWorldRect');
      if (topo.viewportWorldSafeRect) assertFiniteGeom(topo.viewportWorldSafeRect, 'viewportWorldSafeRect');
      for (const f of topo.frames) {
        assertFiniteGeom(f.rect, `frame ${f.id}.rect`);
        if (f.displayRect) {
          assertFiniteGeom(f.displayRect, `frame ${f.id}.displayRect`);
          assert.ok(f.displayRect.width <= 2e7 && f.displayRect.height <= 2e7, `frame ${f.id}.displayRect must be bounded (got ${f.displayRect.width}x${f.displayRect.height})`);
        }
      }

      const placed = resolveContextualPlacement(topo, {
        anchorIds: ['__proto__', 'constructor', 'toString', 'nonexistent'],
        size: { width: 0.2, height: 0.2 }, // sub-pixel size must NEVER round to 0!
        relation: 'explain-beside',
      });
      const elapsed = performance.now() - t0;
      assertFiniteGeom(placed.geometry, `placed(zoom=${camera.zoom})`);
      assert.ok(elapsed < 150, `placement took ${elapsed.toFixed(2)}ms (>= 150ms)`);

      const explicit = validateExplicitGeometry(topo, { x: 100, y: 100, width: 0.2, height: 0.2 }, { minGap: NaN, excludeCardIds: ['__proto__'] });
      assert.equal(typeof explicit.ok, 'boolean');
      if (explicit.repairSuggestion) {
        assertFiniteGeom(explicit.repairSuggestion.geometry, 'repairSuggestion.geometry');
      }
    }
  }

  // 2C: Malformed pre-built topography object passed directly to resolveContextualPlacement / validateExplicitGeometry
  const malformedPrebuilt = {
    cards: [
      { id: 'broken-1', rect: { x: NaN, y: 0, width: 100, height: 100 } }, // missing footprint!
      null,
      { id: 'ok-1', rect: { x: 50, y: 50, width: 200, height: 150 } },
    ],
    clusters: [],
    existingArtifacts: [],
  };
  const malPlaced = resolveContextualPlacement(malformedPrebuilt, { anchorIds: ['ok-1'], size: { width: 300, height: 200 } });
  assertFiniteGeom(malPlaced.geometry, 'malformedPrebuilt resolveContextualPlacement');
  const malExplicit = validateExplicitGeometry(malformedPrebuilt, { x: 50, y: 50, width: 200, height: 150 });
  assert.equal(typeof malExplicit.ok, 'boolean');
  if (malExplicit.repairSuggestion) assertFiniteGeom(malExplicit.repairSuggestion.geometry, 'malformedPrebuilt repairSuggestion');

  // 2D: 200 dense overlapping cards + duplicate IDs + prototype pollution JSON (< 150ms)
  const denseCards = [];
  for (let i = 0; i < 200; i += 1) {
    denseCards.push({
      id: i % 10 === 0 ? `dup-${Math.floor(i / 20)}` : `dense-${i}`,
      x: (i % 15) * 40,
      y: Math.floor(i / 15) * 35,
      width: 300,
      height: 200,
    });
  }
  const pollutedBoard = JSON.parse('{"__proto__":{"polluted":true},"camera":{"__proto__":{"polluted":true},"zoom":1,"pan":{"x":0,"y":0}}}');
  const tDense0 = performance.now();
  const denseTopo = computeBoardTopography({
    ...pollutedBoard,
    cards: denseCards,
    viewport: { width: 1440, height: 960 },
  });
  const densePlaced = resolveContextualPlacement(denseTopo, {
    anchorIds: ['dense-1', '__proto__', 'constructor'],
    size: { width: 420, height: 260 },
    relation: 'explain-beside',
  });
  const denseCheck = validateExplicitGeometry(denseTopo, densePlaced.geometry);
  const tDenseMs = performance.now() - tDense0;
  assertFiniteGeom(densePlaced.geometry, '200-card dense placement');
  assert.equal(densePlaced.overlapPx2, 0, '200-card dense placement must achieve exact 0px² overlap');
  assert.equal(denseCheck.collisions.length, 0, 'validateExplicitGeometry confirms 0 collisions');
  assert.ok(tDenseMs < 150, `200 dense overlapping cards took ${tDenseMs.toFixed(2)}ms (>= 150ms)`);

  // 2E: EGDeskVisualAudit extreme scaling overflow (1e307 * 100 -> Infinity), circular DOM, null options, ReDoS
  const cyclicNode = {
    nodeType: 1,
    tagName: 'DIV',
    localName: 'div',
    className: 'egd-vw-title',
    textContent: 'Heading',
    rect: { left: 1e307, top: 0, width: 1e307, height: 40 },
    children: [],
  };
  cyclicNode.children.push(cyclicNode);
  const inv = extractVisualElementInventory(cyclicNode, { includeRoot: true, rectScale: 0.01 });
  for (const el of inv.elements) {
    assert.ok(
      Number.isFinite(el.rect.left) && Number.isFinite(el.rect.right) && Number.isFinite(el.rect.width),
      `EGDeskVisualAudit rect must never overflow to Infinity: ${JSON.stringify(el.rect)}`,
    );
  }
  const audNullOpts = auditVisualRegionGeometry(inv, null);
  assert.equal(typeof audNullOpts.ok, 'boolean');
  const tRedos0 = performance.now();
  assert.equal(isPlaceholderText('{{' + 'a'.repeat(50000) + ' [insert ' + 'b'.repeat(50000)), false);
  assert.ok(performance.now() - tRedos0 < 50, 'isPlaceholderText must not ReDoS');

  assertObjectPrototypeClean('2 EGDeskCanvasLayout & EGDeskVisualAudit');
});

// ============================================================================
// TEST 3: Live Bridge POST /v1/desk/* Hostile HTTP Payload, SSRF, SVG Data URL,
//         Oversized Body, Prototype Pollution, Cross-Origin 403 & Redaction
// ============================================================================

test('3A. Live isolated codex-bridge-server.mjs POST /v1/desk/* hostile HTTP fuzzing (403, 400, 413, 415, SSRF/SVG blocks, /health 200)', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w35-bridge-');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const bridgePort = await reserveEphemeralPort();
  const appServerPort = await reserveEphemeralPort();
  const secrets = buildSyntheticSecrets();

  const bridgePath = path.join(APP_ROOT, 'helper', 'codex-bridge-server.mjs');
  const child = spawn(process.execPath, [bridgePath], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      EGDESK_DATA_DIR: dataDir,
      EGDESK_BRIDGE_PORT: String(bridgePort),
      EGDESK_APP_SERVER_PORT: String(appServerPort),
      EGDESK_CODEX_BIN: '/nonexistent/egdesk-wave35-codex',
      EGDESK_CLAUDE_BIN: '/nonexistent/egdesk-wave35-claude',
      EGDESK_ENGINE_ANTIGRAVITY: 'off',
      EGDESK_GRACEFUL_EXIT: 'on',
      EGDESK_DESK_TOOLS: 'on',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  child.stderr.on('data', (c) => { stderrBuf += String(c); });

  t.after(async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, 4000);
        timer.unref?.();
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  });

  const baseUrl = `http://127.0.0.1:${bridgePort}`;
  const sameOriginHeaders = {
    Origin: baseUrl,
    'Sec-Fetch-Site': 'same-origin',
    'Content-Type': 'application/json',
  };

  const checkHealth = async (stage) => {
    const res = await fetch(`${baseUrl}/health`, { headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' } });
    assert.equal(res.status, 200, `Bridge /health must stay 200 after ${stage}`);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.deskTools, true);
  };

  // Wait for bridge readiness
  let ready = false;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      assert.fail(`codex-bridge-server exited prematurely (${child.exitCode}): ${stderrBuf.slice(-400)}`);
    }
    try {
      const r = await fetch(`${baseUrl}/health`, { headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' } });
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.equal(ready, true, `Bridge did not boot in time: ${stderrBuf.slice(-400)}`);

  const postRaw = (route, rawBody, headers = sameOriginHeaders) =>
    fetch(`${baseUrl}${route}`, { method: 'POST', headers, body: rawBody });
  const postJson = (route, obj, headers = sameOriginHeaders) =>
    postRaw(route, JSON.stringify(obj), headers);

  // 1) Cross-origin CSRF headers -> 403 on ALL /v1/desk/* routes
  for (const route of ['/v1/desk/arrange', '/v1/desk/connect', '/v1/desk/annotate', '/v1/desk/choreograph', '/v1/desk/visual-audit']) {
    const res = await postJson(route, {}, {
      Origin: 'https://evil.example',
      'Sec-Fetch-Site': 'cross-site',
      'Content-Type': 'application/json',
    });
    assert.equal(res.status, 403, `cross-origin POST ${route} must return 403`);
  }
  const crossInspect = await fetch(`${baseUrl}/v1/desk/inspect`, {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossInspect.status, 403, 'cross-origin GET /v1/desk/inspect must return 403');
  await checkHealth('cross-origin attacks');

  // 2) POST /v1/desk/visual-audit hostile layoutPhotoSummary (SVG XSS, HTML data URL, javascript:, file://, SSRF IMDS, control-char smuggled, >512KiB PNG)
  const hostilePhotos = [
    ['svg-data-url', 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+'],
    ['html-data-url', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
    ['javascript-scheme', 'javascript:alert(1)'],
    ['file-scheme', 'file:///etc/passwd'],
    ['ssrf-imds', 'http://169.254.169.254/latest/meta-data/'],
    ['ssrf-https', 'https://evil.example/track.png'],
    ['control-smuggled-svg', '\u0000\u200bdata:image/svg+xml;base64,PHN2Zy8+'],
    ['oversized-png', `data:image/png;base64,${'A'.repeat(520 * 1024)}`],
  ];
  for (const [label, photo] of hostilePhotos) {
    const res = await postJson('/v1/desk/visual-audit', { cardId: 'c1', layoutPhotoSummary: photo });
    assert.equal(res.status, 400, `POST /v1/desk/visual-audit MUST reject ${label} with 400 (got ${res.status})`);
  }

  // 3) POST /v1/desk/visual-audit hostile cardIds (25 items, non-string, empty, __proto__, constructor, 10KB string)
  const hostileCardIdPayloads = [
    ['25-cardIds', { cardIds: Array.from({ length: 25 }, (_, i) => `c-${i}`) }],
    ['non-string-cardId', { cardIds: ['c1', 123] }],
    ['empty-cardId', { cardIds: [''] }],
    ['whitespace-cardId', { cardIds: ['   '] }],
    ['proto-cardIds', { cardIds: ['__proto__'] }],
    ['constructor-cardIds', { cardIds: ['constructor'] }],
    ['proto-cardId', { cardId: '__proto__' }],
    ['10kb-cardId', { cardIds: [`c-${'A'.repeat(10000)}`] }],
  ];
  for (const [label, payload] of hostileCardIdPayloads) {
    const res = await postJson('/v1/desk/visual-audit', payload);
    assert.equal(res.status, 400, `POST /v1/desk/visual-audit MUST reject ${label} with 400 (got ${res.status})`);
  }

  // 4) Oversized total HTTP body > 1 MiB -> 413 on /v1/desk/visual-audit and > 128 KiB on /v1/desk/annotate
  const over1MiB = JSON.stringify({ cardId: 'c1', goal: 'x'.repeat(1024 * 1024 + 4096) });
  const res413Va = await postRaw('/v1/desk/visual-audit', over1MiB);
  assert.equal(res413Va.status, 413, `> 1 MiB /v1/desk/visual-audit must return 413 (got ${res413Va.status})`);

  const over128KiB = JSON.stringify({ kind: 'memo', text: 'x'.repeat(140 * 1024) });
  const res413Ann = await postRaw('/v1/desk/annotate', over128KiB);
  assert.equal(res413Ann.status, 413, `> 128 KiB /v1/desk/annotate must return 413 (got ${res413Ann.status})`);

  await checkHealth('visual-audit & 413 flood');

  // 5) Malformed JSON, non-object JSON, wrong Content-Type, prototype pollution, dangerous browser card URLs
  for (const route of ['/v1/desk/annotate', '/v1/desk/arrange', '/v1/desk/connect', '/v1/desk/choreograph', '/v1/desk/visual-audit']) {
    const mal = await postRaw(route, '{not valid json');
    assert.equal(mal.status, 400, `${route} malformed JSON -> 400`);
    const arr = await postRaw(route, '[1,2,3]');
    assert.equal(arr.status, 400, `${route} array JSON -> 400`);
    const prim = await postRaw(route, '"just-a-string"');
    assert.equal(prim.status, 400, `${route} primitive JSON -> 400`);
    const ct = await postRaw(route, '{"ok":1}', { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'text/plain' });
    assert.equal(ct.status, 415, `${route} text/plain -> 415`);
  }

  // Dangerous URL schemes in desk_arrange browser card creation (openCards solo, openCards mixed with valid placements, AND createCards!)
  const badBrowserUrls = [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:39218/v1/state',
    'data:text/html,<script>alert(1)</script>',
  ];
  for (const badUrl of badBrowserUrls) {
    const rSolo = await postJson('/v1/desk/arrange', { openCards: [{ kind: 'browser', url: badUrl }] });
    assert.equal(rSolo.status, 400, `arrange solo unsafe browser URL ${badUrl} must return 400`);

    const rMixed = await postJson('/v1/desk/arrange', {
      placements: [{ cardId: 'c1', x: 100, y: 100 }],
      openCards: [{ kind: 'browser', url: badUrl }],
    });
    assert.equal(rMixed.status, 400, `arrange mixed placements + unsafe browser URL ${badUrl} must return 400`);

    const rCreate = await postJson('/v1/desk/arrange', { createCards: [{ kind: 'browser', url: badUrl }] });
    assert.equal(rCreate.status, 400, `arrange createCards with unsafe URL ${badUrl} must return 400`);
  }

  // Prototype pollution payloads over real TCP to bridge
  const protoBody = `{"__proto__":{"polluted":true},"cardId":"c1","goal":"test ${secrets.openaiKey} ${secrets.ownerPath}"}`;
  const protoRes = await postRaw('/v1/desk/visual-audit', protoBody);
  assert.ok([400, 503].includes(protoRes.status), `proto payload handled cleanly (got ${protoRes.status})`);

  await checkHealth('final hostile fuzz pass');
  assertObjectPrototypeClean('3A Live Bridge');
});

test('3B. Visual Audit 100-item evidenceItems (> 48 cap) + synthetic secrets & local paths redacted BEFORE Decision API egress + direct Layer B image cap', async () => {
  const secrets = buildSyntheticSecrets();
  const dirtyLine = `Key=${secrets.openaiKey} G=${secrets.googleKey} GH=${secrets.githubPat} Path=${secrets.ownerPath} Tmp=${secrets.tmpPath} File=${secrets.fileUri} Mail=${secrets.email} ${secrets.pemBlock}`;
  const evidence100 = Array.from({ length: 100 }, (_, i) => (
    i === 0 ? dirtyLine : `Evidence item #${i + 1} referencing ${secrets.ownerPath} and ${secrets.openaiKey}`
  ));

  // Verify through createDeskToolsHttpHandler -> runTwoLayerVisualAudit -> capturing mock decisionClient
  let capturedDecisionReq = null;
  let handlerRef = null;
  const dispatchLocal = async (method, urlPath, body) => {
    const res = { status: 0, data: null };
    await handlerRef(
      { method, headers: { host: '127.0.0.1:39218', origin: 'http://127.0.0.1:39218', 'sec-fetch-site': 'same-origin' } },
      res,
      new URL(`http://127.0.0.1:39218${urlPath}`),
      body,
    );
    return res;
  };

  let pendingBody = null;
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    port: 39218,
    guard: () => true,
    send: (res, status, data) => { res.status = status; res.data = data; },
    readBody: async () => pendingBody,
    clientCount: () => 1,
    dispatchEvent: (ev) => {
      queueMicrotask(() => {
        pendingBody = {
          requestId: ev.requestId,
          transportId: 'tr-w35',
          ok: true,
          result: {
            auditedCardIds: ['card-1'],
            geometryAudit: {
              ok: true,
              defectCount: 0,
              defects: [],
              elements: [
                { id: 'E1', role: 'heading', text: `Report ${secrets.ownerPath}`, rect: { left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 } },
              ],
            },
          },
        };
        const r = { status: 0, data: null };
        void handler({ method: 'POST', headers: {} }, r, new URL('http://127.0.0.1:39218/v1/desk/respond'));
      });
      return { ok: true, transportId: 'tr-w35' };
    },
    isDecisionConfigured: () => true,
    decisionClient: {
      model: 'mock-decision-w35',
      async decide(reqPayload) {
        capturedDecisionReq = reqPayload;
        const answers = {};
        for (const q of reqPayload.questions) {
          answers[q.name] = {
            type: 'choice',
            choice: q.choices[0].value,
            confidence: 0.96,
            probabilities: [
              { value: q.choices[0].value, probability: 0.96 },
              { value: q.choices[1].value, probability: 0.04 },
            ],
          };
        }
        return { answers, usage: { inputTokens: 12 }, latencyMs: 3 };
      },
    },
  });
  handlerRef = async (req, res, url, body) => {
    pendingBody = body;
    return handler(req, res, url);
  };

  const res = await dispatchLocal('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    goal: `Audit ${secrets.openaiKey} at ${secrets.ownerPath}`,
    evidenceItems: evidence100,
    runDecisionAudit: true,
  });
  assert.equal(res.status, 200);
  assert.ok(capturedDecisionReq, 'decisionClient must be called');

  const inputJsonBlock = capturedDecisionReq.input[0].content.find((b) => b.type === 'input_json');
  assert.ok(inputJsonBlock);
  assert.equal(inputJsonBlock.data.evidenceItems.length, 48, 'evidenceItems MUST be capped at 48');

  const egressSerialized = JSON.stringify(capturedDecisionReq);
  for (const sensitive of [
    secrets.openaiKey,
    secrets.googleKey,
    secrets.githubPat,
    secrets.ownerPath,
    secrets.tmpPath,
    secrets.fileUri,
    secrets.email,
    'MHcCAQEEIWave35SyntheticFuzzBody',
  ]) {
    assert.equal(egressSerialized.includes(sensitive), false, `Decision API egress leaked sensitive token: ${sensitive.slice(0, 16)}`);
  }

  // Direct Layer B defense-in-depth: oversized (>512 KiB) dataUrl image object MUST NOT attach input_image,
  // and dangerous URL schemes in string layoutPhotoSummary MUST NOT pass raw into input_json!
  const oversizedPhotoReq = buildVisualAuditDecisionRequest({
    goal: 'Check',
    elements: [{ id: 'E1', role: 'heading', text: 'Title' }],
    layoutPhotoSummary: { dataUrl: `data:image/png;base64,${'A'.repeat(520 * 1024)}`, detail: 'low' },
  });
  assert.equal(
    oversizedPhotoReq.input[0].content.some((p) => p.type === 'input_image'),
    false,
    'Layer B extractLayoutPhoto must drop > 512 KiB dataUrl images',
  );

  for (const badPhotoStr of [
    'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    'javascript:alert(1)',
    'http://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd',
  ]) {
    const req = buildVisualAuditDecisionRequest({
      goal: 'Check',
      elements: [{ id: 'E1', role: 'heading', text: 'Title' }],
      layoutPhotoSummary: badPhotoStr,
    });
    const jsonPart = req.input[0].content.find((p) => p.type === 'input_json');
    assert.equal(
      jsonPart.data.layoutPhotoSummary,
      undefined,
      `Layer B must strip dangerous URI scheme from string layoutPhotoSummary: ${badPhotoStr}`,
    );
  }

  // Also verify validateDeskArrangePayload / validateDeskConnectPayload / validateDeskAnnotatePayload / validateDeskChoreographPayload reject __proto__ IDs
  assert.equal(validateDeskVisualAuditPayload({ cardId: '__proto__' }).ok, false);
  assert.equal(validateDeskVisualAuditPayload({ cardIds: ['__proto__'] }).ok, false);
  assert.equal(validateDeskArrangePayload({ placements: [{ cardId: '__proto__', x: 10, y: 10 }] }).ok, false);
  assert.equal(validateDeskConnectPayload({ from: '__proto__', to: 'c2', label: 'link' }).ok, false);
  assert.equal(validateDeskChoreographPayload({ steps: [{ targetId: '__proto__' }] }).ok, false);
  const annProtoId = validateDeskAnnotatePayload({ kind: 'memo', id: '__proto__', text: 'ok' });
  assert.equal(annProtoId.ok, true);
  assert.equal(annProtoId.payload.id, undefined, 'annotate must not accept __proto__ as card id');

  assertObjectPrototypeClean('3B Visual Audit Egress');
});

// ============================================================================
// TEST 4: egdesk-desk-mcp-core.mjs & scripts/egdesk-desk-cli.mjs Adversarial Fuzzing
// ============================================================================

test('4A. egdesk-desk-mcp-core: malformed JSON-RPC IDs, ANSI/control/secret sanitization, 30 cardIds rejection, and prototype-key stripping', async () => {
  const secrets = buildSyntheticSecrets();
  const fetchedCalls = [];

  const mockFetch = async (url, init = {}) => {
    fetchedCalls.push({ url, method: init.method || 'GET', body: init.body ? String(init.body) : null });
    // Simulate a noisy bridge error leaking paths & secrets across multiple fields
    return new Response(JSON.stringify({
      ok: false,
      error: `Failed at ${secrets.ownerPath} with ${secrets.openaiKey} and ${secrets.googleKey} \x1b[31mRED\x1b[0m`,
      message: `Detail path=${secrets.tmpPath} pat=${secrets.githubPat}`,
      detail: `Extra leak ${secrets.ownerPath} ${secrets.openaiKey} ${secrets.fileUri}`,
      __proto__: { polluted: true },
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const server = createDeskMcpServer({ port: 39218, fetchImpl: mockFetch });

  // 1) Malformed JSON-RPC IDs (__proto__, 10KB string, object, array, NaN, float)
  const protoIdRes = await server.handleMessage({ jsonrpc: '2.0', id: '__proto__', method: 'ping' });
  assert.equal(protoIdRes.id, '__proto__');
  assertObjectPrototypeClean('4A proto jsonrpc id');

  for (const badId of ['A'.repeat(10000), { evil: true }, [1, 2], NaN, Infinity, 1.5, null, undefined]) {
    const r = await server.handleMessage({ jsonrpc: '2.0', id: badId, method: 'ping' });
    assert.equal(r, null, `malformed JSON-RPC id (${typeof badId}) must not execute or throw`);
  }

  // 2) Unknown tool name & unknown method with ANSI escapes, control chars, local paths & synthetic secrets
  const hostileName = `desk_\x1b[31mINJECT\x1b[0m\x07\r\n${secrets.ownerPath} ${secrets.openaiKey}`;
  const unkTool = await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: hostileName, arguments: {} },
  });
  assert.equal(unkTool.result.isError, true);
  const unkToolText = unkTool.result.content[0].text;
  const unkToolParsed = JSON.parse(unkToolText);
  assert.equal(/[\x00-\x1f\x7f]/.test(unkToolParsed.error), false, `MCP unknown tool error must strip ANSI/control chars: ${JSON.stringify(unkToolParsed.error)}`);
  assert.equal(/\\u001b|\\u0007|\\u0000/.test(unkToolText), false, `MCP serialized unknown tool error must contain zero escaped control chars: ${unkToolText}`);
  assert.equal(unkToolText.includes(secrets.ownerPath), false, 'MCP unknown tool error must not echo local paths');
  assert.equal(unkToolText.includes(secrets.openaiKey), false, 'MCP unknown tool error must not echo secrets');

  const unkMethod = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: `evil/\x1b[32m${secrets.ownerPath}\x1b[0m/${secrets.googleKey}`,
  });
  assert.equal(unkMethod.error.code, -32601);
  assert.equal(/[\x00-\x1f\x7f]/.test(unkMethod.error.message), false, 'MCP unknown method must strip ANSI/control chars');
  assert.equal(unkMethod.error.message.includes(secrets.ownerPath), false, 'MCP unknown method must redact local path');
  assert.equal(unkMethod.error.message.includes(secrets.googleKey), false, 'MCP unknown method must redact secret');

  // 3) desk_audit_visual with 30 cardIds MUST be rejected locally with isError: true (0 fetch calls)
  const callsBefore = fetchedCalls.length;
  const tooManyCardsRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'desk_audit_visual',
      arguments: { cardIds: Array.from({ length: 30 }, (_, i) => `card-${i}`) },
    },
  });
  assert.equal(tooManyCardsRes.result.isError, true, 'desk_audit_visual with 30 cardIds must return isError: true');
  assert.equal(fetchedCalls.length, callsBefore, 'desk_audit_visual with 30 cardIds must fail fast before bridge fetch');

  // 4) Prototype keys in args MUST be stripped before forwarding AND error payload MUST redact all fields (including detail/message/error)
  const pollutedArgs = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":true}},"kind":"memo","text":"hi","nested":{"__proto__":{"polluted":true},"x":1}}');
  const errCall = await server.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'desk_annotate', arguments: pollutedArgs },
  });
  assert.equal(fetchedCalls.length, callsBefore + 1);
  assert.equal(fetchedCalls[fetchedCalls.length - 1].body.includes('__proto__'), false, 'MCP must strip __proto__ from outgoing bridge body');
  assert.equal(fetchedCalls[fetchedCalls.length - 1].body.includes('"constructor"'), false, 'MCP must strip constructor from outgoing bridge body');

  assert.equal(errCall.result.isError, true);
  const errPayloadText = errCall.result.content[0].text;
  const errPayloadParsed = JSON.parse(errPayloadText);
  assert.equal(/[\x00-\x1f\x7f]/.test(errPayloadParsed.error || ''), false, 'MCP parsed error must strip ANSI/control escapes');
  assert.equal(/\\u001b|\\u0007|\\u0000/.test(errPayloadText), false, 'MCP serialized error content must contain zero escaped ANSI/control chars');
  for (const leak of [secrets.ownerPath, secrets.tmpPath, secrets.fileUri, secrets.openaiKey, secrets.googleKey, secrets.githubPat]) {
    assert.equal(errPayloadText.includes(leak), false, `MCP error content must NOT echo back ${leak.slice(0, 16)}`);
  }

  assertObjectPrototypeClean('4A egdesk-desk-mcp-core');
});

test('4B. scripts/egdesk-desk-cli: hostile --cards, --port injection, --file errors, >4MiB --stdin, --out without --apply, and ANSI/proto hygiene', async (t) => {
  const makeCap = () => {
    let out = '';
    let err = '';
    return {
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
      getOut: () => out,
      getErr: () => err,
    };
  };

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, text: async () => '{"ok":true}' };
  };

  // 1) audit --cards empty, whitespace/commas only, >24 huge list, and __proto__ -> exit 1 with 0 fetch calls
  for (const badCards of ['', ',,,', ' , , ', Array.from({ length: 30 }, (_, i) => `c-${i}`).join(','), Array.from({ length: 500 }, (_, i) => `c-${i}`).join(','), '__proto__,c1']) {
    const cap = makeCap();
    const code = await runDeskCli(['audit', '--cards', badCards, '--port', '39218'], { ...cap, fetchImpl: mockFetch });
    assert.equal(code, 1, `audit --cards "${badCards.slice(0, 24)}" must fail with exit 1`);
    assert.ok(cap.getErr().length > 0);
  }
  assert.equal(fetchCalls, 0, 'hostile audit --cards must fail locally without hitting bridge');

  // 2) --port injection (39218;id, hex 0x9932, float 39218.0, ANSI escape, out of range)
  for (const badPort of ['39218;id', '39218 && id', '0x9932', '39218.0', '39218\x1b[31mINJ\x1b[0m', '80', '70000', '-1']) {
    const cap = makeCap();
    const code = await runDeskCli(['health', '--port', badPort], { ...cap, fetchImpl: mockFetch });
    assert.equal(code, 1, `--port "${badPort}" must be rejected with exit 1`);
    assert.equal(/\x1b\[/.test(cap.getErr()), false, `--port error must strip ANSI escapes: ${JSON.stringify(cap.getErr())}`);
  }
  assert.equal(fetchCalls, 0, 'invalid --port must never call fetch');

  // 3) --file missing, directory/read error, invalid JSON, array JSON, and > 4 MiB file
  const capMissing = makeCap();
  assert.equal(
    await runDeskCli(['annotate', '--file', '/nonexistent/wave35-missing.json'], {
      ...capMissing,
      readFile: () => { throw new Error('ENOENT: no such file'); },
      fetchImpl: mockFetch,
    }),
    1,
  );
  assert.match(capMissing.getErr(), /Cannot read file/);

  const capOversizeFile = makeCap();
  assert.equal(
    await runDeskCli(['annotate', '--file', '/tmp/huge.json'], {
      ...capOversizeFile,
      readFile: () => JSON.stringify({ kind: 'memo', text: 'A'.repeat(4 * 1024 * 1024 + 1024) }),
      fetchImpl: mockFetch,
    }),
    1,
  );
  assert.match(capOversizeFile.getErr(), /exceeds|too large|bytes/i);

  const capArrayFile = makeCap();
  assert.equal(
    await runDeskCli(['annotate', '--file', '/tmp/arr.json'], {
      ...capArrayFile,
      readFile: () => '[1,2,3]',
      fetchImpl: mockFetch,
    }),
    1,
  );
  assert.match(capArrayFile.getErr(), /JSON payload must be an object/);

  // 4) Oversized --stdin (> 4 MiB) rejected cleanly without OOM or fetch
  const chunk = Buffer.alloc(512 * 1024, 0x41); // 512 KiB
  async function* over4MiBStream() {
    for (let i = 0; i < 9; i += 1) yield chunk; // 4.5 MiB
  }
  const capStdin = makeCap();
  assert.equal(
    await runDeskCli(['annotate', '--stdin', '--port', '39218'], {
      ...capStdin,
      stdin: Readable.from(over4MiBStream()),
      fetchImpl: mockFetch,
    }),
    1,
  );
  assert.match(capStdin.getErr(), /stdin payload exceeds/);
  assert.equal(fetchCalls, 0, 'oversized stdin must not call fetch');

  // 5) setup --out without --apply MUST NOT write to disk; --apply without --out MUST exit 1
  const tmpDir = makePrivateTmpDir(t, 'egdesk-w35-cli-');
  const targetOut = path.join(tmpDir, 'mcp-config.json');
  let wrote = false;
  const capOutNoApply = makeCap();
  const codeOutNoApply = await runDeskCli(['setup', '--install', '--out', targetOut], {
    ...capOutNoApply,
    writeFile: () => { wrote = true; },
  });
  assert.equal(codeOutNoApply, 0);
  assert.equal(wrote, false, 'setup --install --out without --apply must NEVER call writeFile');
  assert.equal(fs.existsSync(targetOut), false, 'target file must not exist on disk without --apply');

  const capApplyNoOut = makeCap();
  assert.equal(await runDeskCli(['setup', '--install', '--apply'], { ...capApplyNoOut, writeFile: () => { wrote = true; } }), 1);
  assert.equal(wrote, false);
  assert.match(capApplyNoOut.getErr(), /Refusing to write without explicit --out/);

  // 6) buildDeskInstallPlan & parseDeskCliArgs prototype pollution + unknown command ANSI sanitization
  const parsedProto = parseDeskCliArgs(['connect', '--__proto__=polluted', '--constructor=evil']);
  assert.equal(Object.getPrototypeOf(parsedProto.flags), null);
  const planProto = buildDeskInstallPlan({
    agent: 'antigravity',
    existingText: '{"__proto__":{"polluted":true},"mcpServers":{"__proto__":{"polluted":true},"legit":{"command":"node"}}}',
  });
  assert.equal(planProto.content.includes('"__proto__"'), false, 'buildDeskInstallPlan must strip __proto__ keys');

  const capUnk = makeCap();
  assert.equal(await runDeskCli(['bad\x1b[31mCMD\x1b[0m'], { ...capUnk }), 1);
  assert.equal(/\x1b\[/.test(capUnk.getErr()), false, 'unknown CLI command error must strip ANSI escapes');

  // 7) connect missing required flags -> exit 1 without fetch
  const capConn = makeCap();
  assert.equal(await runDeskCli(['connect', '--from', 'c1'], { ...capConn, fetchImpl: mockFetch }), 1);
  assert.equal(fetchCalls, 0);

  assertObjectPrototypeClean('4B egdesk-desk-cli');
});

test('5. Wave 36 Audit Regression Proofs (#W36-1..#W36-5): deep artboard SVG preservation, cyclic MCP budget, multiline RFC 2045 base64, empty error strings, and ensureBoardTopography validation', async () => {
  // #W36-1: Canonical deep artboard SVG (<defs><marker><path>) must NOT be nulled by MCP/HTTP/CLI depth caps
  const deepArtboardSpec = {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '깊은 아트보드 보존 검증',
    panels: [
      {
        title: '패널 1',
        svg: {
          viewBox: '0 0 240 120',
          children: [
            {
              tag: 'defs',
              attrs: {},
              children: [
                {
                  tag: 'marker',
                  attrs: { id: 'arr', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6 },
                  children: [
                    { tag: 'path', attrs: { d: 'M0,0 L10,5 L0,10 Z', fill: 'currentColor' } },
                  ],
                },
              ],
            },
            {
              tag: 'g',
              attrs: {},
              children: [
                {
                  tag: 'g',
                  attrs: {},
                  children: [
                    {
                      tag: 'g',
                      attrs: {},
                      children: [
                        { tag: 'rect', attrs: { x: 10, y: 10, width: 80, height: 32 } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ],
  };

  let forwardedMcpBody = null;
  const mcpServer = createDeskMcpServer({
    port: 39218,
    fetchImpl: async (_url, init = {}) => {
      forwardedMcpBody = init.body ? JSON.parse(init.body) : null;
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    },
  });
  await mcpServer.callTool('desk_annotate', { kind: 'widget', spec: deepArtboardSpec });
  assert.equal(forwardedMcpBody.spec.panels[0].svg.children[0].children[0].children[0].tag, 'path');
  assert.equal(forwardedMcpBody.spec.panels[0].svg.children[1].children[0].children[0].children[0].tag, 'rect');

  const httpAnnot = validateDeskAnnotatePayload({ kind: 'widget', spec: deepArtboardSpec });
  assert.equal(httpAnnot.ok, true);
  assert.equal(httpAnnot.payload.spec.panels[0].svg.children[0].children[0].children[0].tag, 'path');
  assert.equal(httpAnnot.payload.spec.panels[0].svg.children[1].children[0].children[0].children[0].tag, 'rect');

  let forwardedCliBody = null;
  const capCli = { stdout: { write() {} }, stderr: { write() {} } };
  const cliCode = await runDeskCli(['annotate', '--stdin', '--port', '39218'], {
    ...capCli,
    stdin: Readable.from([JSON.stringify({ kind: 'widget', spec: deepArtboardSpec })]),
    fetchImpl: async (_url, init = {}) => {
      forwardedCliBody = init.body ? JSON.parse(init.body) : null;
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    },
  });
  assert.equal(cliCode, 0);
  assert.equal(forwardedCliBody.spec.panels[0].svg.children[1].children[0].children[0].children[0].tag, 'rect');

  // #W36-2: Cyclic JS object with high branching factor (k=8) breaks in O(1) without hanging MCP
  const cyc = {};
  for (let i = 0; i < 8; i += 1) cyc[`k${i}`] = cyc;
  const tCyc0 = Date.now();
  await mcpServer.callTool('desk_arrange', cyc);
  assert.ok(Date.now() - tCyc0 < 150, 'cyclic k=8 object must terminate cleanly within 150ms');

  // #W36-3: Valid RFC 2045 multiline base64 PNG data URL must pass validateDeskVisualAuditPayload
  const multilinePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC\nAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const auditMultiline = validateDeskVisualAuditPayload({ cardId: 'widget:card_1', layoutPhotoSummary: multilinePng });
  assert.equal(auditMultiline.ok, true, `Multiline base64 PNG must be accepted: ${JSON.stringify(auditMultiline)}`);
  assert.equal(auditMultiline.payload.layoutPhotoSummary, multilinePng);

  // #W36-4: Empty strings in bridge error payloads stay "" instead of becoming "Bridge connection failed"
  const errMcp = createDeskMcpServer({
    port: 39218,
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ ok: false, reason: 'validation-error', error: '유효한 cardId가 필요합니다.', cardId: '', detail: '' }),
    }),
  });
  const errReply = await errMcp.callTool('desk_arrange', {});
  assert.equal(errReply.isError, true);
  const errJson = JSON.parse(errReply.content[0].text);
  assert.equal(errJson.cardId, '');
  assert.equal(errJson.detail, '');
  assert.equal(errJson.error, '유효한 cardId가 필요합니다.');

  // #W36-5: ensureBoardTopography rejects truthy non-array frames & edge-form {left,top,right,bottom} rects
  const nonArrayFramesPlacement = resolveContextualPlacement(
    { cards: [], clusters: [], existingArtifacts: [], frames: { bad: true } },
    { relation: 'auto', size: { width: 300, height: 200 } },
  );
  assert.equal(nonArrayFramesPlacement.action, 'place');
  const nonArrayFramesValidate = validateExplicitGeometry(
    { cards: [], clusters: [], existingArtifacts: [], frames: { bad: true } },
    { x: 100, y: 100, width: 300, height: 200 },
  );
  assert.equal(typeof nonArrayFramesValidate.ok, 'boolean');

  const edgeFormCollision = validateExplicitGeometry(
    {
      cards: [{
        id: 'c1',
        rect: { left: 100, top: 200, right: 300, bottom: 300 },
        footprint: { left: 100, top: 168, right: 300, bottom: 300 },
      }],
      clusters: [],
      existingArtifacts: [],
      frames: [],
    },
    { x: 150, y: 220, width: 200, height: 100 },
  );
  assert.equal(edgeFormCollision.ok, false, 'edge-form {left,top,right,bottom} card rect MUST be normalized and detect collision');
  assert.ok(edgeFormCollision.collisions.length >= 1);

  // #W40-1: egdesk-desk-tools-http stripDangerousKeysDeep cycle/node budget + 100-child artboard SVG preservation
  const cycHttpSpec = { widgetType: 'diagram', variant: 'flow', title: '순환 방어' };
  for (let i = 0; i < 8; i += 1) cycHttpSpec[`k${i}`] = cycHttpSpec;
  const tHttpCyc0 = Date.now();
  const cycHttpRes = validateDeskAnnotatePayload({ kind: 'widget', spec: cycHttpSpec });
  assert.ok(Date.now() - tHttpCyc0 < 150, 'cyclic k=8 spec in validateDeskAnnotatePayload must terminate within 150ms');
  assert.equal(cycHttpRes.ok, true);

  const children100 = Array.from({ length: 100 }, (_, i) => ({ tag: 'rect', attrs: { x: i * 2, y: 10, width: 2, height: 20 } }));
  const art100Res = validateDeskAnnotatePayload({
    kind: 'widget',
    spec: {
      widgetType: 'diagram',
      variant: 'artboard',
      title: '100요소 아트보드 보존',
      panels: [{ title: 'P1', svg: { viewBox: '0 0 240 120', children: children100 } }],
    },
  });
  assert.equal(art100Res.ok, true);
  assert.equal(art100Res.payload.spec.panels[0].svg.children.length, 100, '100-child artboard SVG must not be silently truncated at 64');
});
