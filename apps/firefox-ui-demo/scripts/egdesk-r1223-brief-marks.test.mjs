import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { markdownToVisualBrief } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';

function makeDoc() {
  const doc = {};
  class Node {
    constructor(tag, ns = null, text = '') { Object.assign(this, { tagName: tag, namespaceURI: ns, ownerDocument: doc, childNodes: [], parentNode: null, attrs: new Map(), dataset: {}, listeners: new Map(), hidden: false, _text: text }); this.style = { setProperty() {}, removeProperty() {} };
      const names = () => new Set(this.className.split(/\s+/).filter(Boolean)); const put = set => { this.className = [...set].join(' '); };
      this.classList = { add: (...c) => put(new Set([...names(), ...c])), remove: (...c) => put([...names()].filter(x => !c.includes(x))), contains: c => names().has(c), toggle: (c, on = !names().has(c)) => { const s = names(); if (on) s.add(c); else s.delete(c); put(s); return on; } }; }
    get className() { return this.attrs.get('class') || ''; } set className(v) { this.attrs.set('class', String(v)); }
    get children() { return this.childNodes.filter(n => n.tagName !== '#text'); } get firstChild() { return this.childNodes[0] || null; } get isConnected() { return true; }
    get textContent() { return this._text + this.childNodes.map(n => n.textContent).join(''); } set textContent(v) { this.childNodes = []; this._text = String(v); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); } getAttribute(k) { return this.attrs.get(k) ?? null; } hasAttribute(k) { return this.attrs.has(k); } removeAttribute(k) { this.attrs.delete(k); }
    appendChild(n) { n.parentNode = this; this.childNodes.push(n); return n; } append(...n) { n.forEach(x => this.appendChild(x)); } insertBefore(n) { return this.appendChild(n); } replaceChildren(...n) { this.textContent = ''; this.append(...n); }
    removeChild(n) { this.childNodes = this.childNodes.filter(x => x !== n); return n; } remove() { this.parentNode?.removeChild(this); }
    addEventListener() {} removeEventListener() {} dispatchEvent() { return true; } contains(n) { return n === this || this.childNodes.some(c => c.contains(n)); } focus() {} closest() { return null; }
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 }; }
    all() { return this.childNodes.flatMap(n => [n, ...n.all()]); }
    querySelectorAll(sel) { const t = /^\[data-testid="([^"]+)"\]$/.exec(sel); return this.all().filter(n => t ? n.dataset.testid === t[1] : sel[0] === '.' ? n.classList.contains(sel.slice(1)) : n.tagName === sel); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  Object.assign(doc, { createElement: t => new Node(t), createElementNS: (ns, t) => new Node(t, ns), createTextNode: t => new Node('#text', null, String(t)), addEventListener() {}, removeEventListener() {} });
  doc.body = new Node('body'); doc.documentElement = doc.body;
  return doc;
}
const build = markdown => { const built = markdownToVisualBrief(markdown, { title: 'Codex', autoSteps: false }); assert.ok(built.ok, JSON.stringify(built.errors)); return built.brief; };
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => { const at = surface.indexOf(`\n  function ${name}(`); return surface.slice(at, surface.indexOf('\n  }\n', at) + 5); };
const renderBlockNode = new Function(`${fn('createSpatialHtmlEl')}${fn('renderSpatialBriefBlockNode')}return renderSpatialBriefBlockNode;`)();
const panel = brief => createVisualBriefView({ document: makeDoc(), brief, hostMode: 'side-dock' }).element;
const desk = extra => brief => { const doc = makeDoc(); createSpatialBriefController({ doc, worldLayer: doc.body, ...extra }).expand(brief); return doc.body; };
const places = [['panel', panel, '.egd-vbrief-hero-lead', '.egd-vbrief-callout-body'], ['desk', desk({ renderBlockNode }), '.egd-brief-spatial-node-summary', '.egd-brief-spatial-node-summary'],
  ['desk, plain card', desk({}), '.egd-brief-spatial-node-summary', '.egd-brief-spatial-node-summary']];
const answer = '두 견적을 비교했어요. **바다산업이 130만 원 낮아요.** *이번 주* 안에 `견적.xlsx`와 [견적서](https://example.com/quote)를 보세요.';

for (const [name, show, lead, body] of places) {
  test(`an answer opened as a brief shows its marks drawn, not spelled out (${name})`, () => {
    const brief = build(answer);
    const kept = JSON.stringify(brief);
    const p = show(brief).querySelector(lead);
    assert.equal(p.textContent, '두 견적을 비교했어요. 바다산업이 130만 원 낮아요. 이번 주 안에 견적.xlsx와 견적서를 보세요.');
    assert.equal(p.querySelector('strong').textContent, '바다산업이 130만 원 낮아요.');
    assert.equal(p.querySelector('em').textContent, '이번 주');
    assert.equal(p.querySelector('code').textContent, '견적.xlsx');
    assert.equal(p.querySelector('span').getAttribute('title'), 'https://example.com/quote');
    assert.equal(JSON.stringify(brief), kept);
    assert.equal(brief.blocks[0].lead, answer);
  });

  test(`a paragraph after the first is drawn the same way (${name})`, () => {
    const brief = build('먼저 볼 글\n\n유효기간은 **12월 31일**까지예요.');
    assert.ok(show(brief).querySelectorAll(body).some(p => p.textContent === '유효기간은 12월 31일까지예요.' && p.querySelector('strong')));
  });

  test(`a star that belongs to a sum or a file name stays (${name})`, () => {
    for (const text of ['2 ** 3 는 8이에요', '2**3 그리고 4**5', '5*가로 그리고 3*세로', 'src/*.js, lib/*.css', 'a*.mjs 와 b*.mjs', 'src/**/*.mjs 와 lib/**/x', '__init__.py 와 my_file_name', '**끝이 없는 글']) {
      const p = show(build(text)).querySelector(lead);
      assert.equal(p.textContent, text);
      assert.equal(p.children.length, 0, text);
    }
  });

  test(`a memo a person wrote on the brief is left as typed (${name})`, () => {
    const brief = build('먼저 볼 글');
    brief.blocks.push({ id: 'user-note-1', type: 'callout', tone: 'tip', title: '메모', body: '**직접 쓴 글**' });
    assert.ok(show(brief).querySelectorAll(body).some(p => p.textContent === '**직접 쓴 글**'));
  });
}

test('two bold words joined by a slash are two bold words; a path with stars stays as it was written', async () => {
  const { inlineMarkdown } = await import('../overlay/resources/EGDeskMarkdown.sys.mjs');
  const shape = text => inlineMarkdown(text, true, true).map(token => token.children ? `<${token.children.map(child => child.value).join('')}>` : token.value ?? '').join('');
  assert.equal(shape('**찬성**/**반대** 의견'), '<찬성>/<반대> 의견');
  assert.equal(shape('**Yes**/**No**'), '<Yes>/<No>');
  assert.equal(shape('**10%**/**20%**'), '<10%>/<20%>');
  assert.equal(shape('**(가)**/**(나)**와 **"예"**/**"아니오"**'), '<(가)>/<(나)>와 <"예">/<"아니오">');
  assert.equal(shape('**`a`**/**`b`**'), '<a>/<b>');
  assert.equal(shape('**10%**/둘, 하나/**(나)**'), '<10%>/둘, 하나/<(나)>');
  for (const path of ['src/**/*.js와 lib/**/*.js', '**/*.test.mjs, **/*.mjs', 'foo**/bar and baz**/qux', 'src/**foo and lib/**bar', 'src/**.js와 lib/**.js', 'src/**, lib/foo**', 'src/**와 lib/**', 'src/*.js, lib/*.js', 'src/__tests__/a.mjs와 lib/__tests__/b.mjs', '2**3/4**5']) assert.equal(shape(path), path);
});
