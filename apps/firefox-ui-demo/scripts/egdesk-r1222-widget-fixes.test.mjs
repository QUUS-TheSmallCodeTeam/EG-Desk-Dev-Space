import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');
const surface = read('../overlay/JS/eg-desk-surface.uc.js');
const extract = name => {
  const start = surface.indexOf(`  function ${name}(`);
  return surface.slice(start, surface.indexOf('\n  }', start) + 4);
};
const { buildStarterVisualWidget: starter, rewriteVisualWidgetText: rewrite, addVisualWidgetLine: addLine } = VisualWidgets;

test('a card a person places says nothing nobody wrote', () => {
  const words = widget => JSON.stringify([widget.title, widget.subtitle, widget.verdict, widget.sides, widget.items, widget.nodes]);
  for (const type of ['compare', 'chart', 'diagram']) {
    const widget = starter(type);
    assert.equal(widget.widgetType, type);
    assert.doesNotMatch(words(widget), /추천|검토|목표|완료|자동화|에이전트|직접|승인|%/, type);
    for (const item of widget.items || []) assert.equal(item.value, null, 'no figure');
    for (const side of widget.sides || []) assert.equal(side.badge + side.summary, '', 'no judgement');
  }
});

test('a figure is read the way it was written and keeps its words', () => {
  const chart = starter('chart');
  const bar = (text, widget = chart) => { const { value, valueText } = rewrite(widget, ['items', 0, 'value'], text).items[0]; return [value, valueText]; };
  assert.deepEqual(bar('84'), [84, '']);
  assert.deepEqual(bar('1,280만 원'), [12_800_000, '1,280만 원']);
  assert.deepEqual(bar('1억 2,000만 원'), [120_000_000, '1억 2,000만 원']);
  assert.deepEqual(bar('약 300'), [300, '약 300']);
  assert.deepEqual(bar('-3.5'), [-3.5, '']);
  assert.deepEqual(bar('미정'), [null, '미정'], 'words are not a figure');
  const inUnit = VisualWidgets.validateVisualWidgetSpec({ widgetType: 'chart', unit: '만 원', items: [{ label: '하늘', value: 1280 }, { label: '바다', value: 1150 }] }).widget;
  assert.deepEqual(bar('1,300만 원', inUnit), [1300, ''], 'the unit of the chart is not counted twice');
  assert.deepEqual(bar('1.2억 원', inUnit), [12_000, '1.2억 원'], 'another unit is drawn on the same scale');
});

test('lines are added under the last one and an emptied one goes, but never the last', () => {
  const compare = starter('compare');
  const added = addLine(compare, ['sides', 0, 'points', 0]);
  const two = rewrite(added.widget, added.path, '납기 2주');
  assert.deepEqual(two.sides.map(side => side.points), [['항목 1', '납기 2주'], ['항목 1']]);
  assert.deepEqual(rewrite(two, ['sides', 0, 'points', 0], '').sides[0].points, ['납기 2주']);
  assert.equal(rewrite(compare, ['sides', 0, 'points', 0], ''), null);
  assert.equal(addLine(two, ['sides', 0, 'points', 0]), null, 'only under the last line');
  const steps = addLine(starter('diagram'), ['nodes', 1, 'label']).widget;
  const joined = rewrite(steps, ['nodes', 1, 'label'], '');
  assert.deepEqual([joined.nodes.map(n => n.id), joined.edges.map(e => `${e.from}>${e.to}`)], [['n-1', 'n-3'], ['n-1>n-3']], 'the steps around a removed one stay joined');
});

test('every text of every kind is rewritten in the place it is shown', () => {
  const specs = [
    { widgetType: 'compare', subtitle: '연 비용', left: { heading: '하늘', badge: '추천', summary: '싸다', points: ['가', '나'] }, right: { heading: '바다', points: ['다'] }, verdict: '하늘로' },
    { widgetType: 'compare', variant: 'matrix', columns: ['가격', '납기'], rows: [{ label: '하늘', cells: ['1,280', '2주'] }, { label: '바다', cells: ['1,150', ''] }] },
    { widgetType: 'chart', items: [{ label: '하늘', valueText: '미정', caption: '설치 별도' }, { label: '바다' }] },
    { widgetType: 'chart', variant: 'metrics', items: [{ label: '매출', value: '3.2억', delta: '+4%', caption: '지난달보다' }, { label: '미수', value: '900만' }] },
    // The steps are drawn in the order of the work, not in the order they were written in.
    { widgetType: 'diagram', nodes: [{ id: 'c', label: '설치' }, { id: 'a', label: '견적', sublabel: '두 곳' }, { id: 'b', label: '발주' }], edges: [{ from: 'b', to: 'c', label: '대기' }, { from: 'a', to: 'b' }] },
    { widgetType: 'diagram', variant: 'timeline', items: [{ time: '10월', title: '견적', detail: '두 곳' }, { title: '발주' }] },
    { widgetType: 'diagram', variant: 'layers', layers: [{ title: '화면', items: ['책상', '카드'] }, { title: '저장', items: ['파일'] }] },
  ];
  const shown = specs.map(spec => {
    const { widget, texts } = VisualWidgets.renderVisualWidget(createStrictMockDom().doc, spec);
    const at = (path, from) => path.reduce((held, step) => held[step], from);
    for (const { path, text } of texts) {
      const slot = widget.variant === 'bar' && path.at(-1) === 'value' ? [...path.slice(0, -1), 'valueText'] : path;
      assert.equal(at(slot, widget), text, path.join('.'));
      assert.equal(at(slot, rewrite(widget, path, '고친 글')), '고친 글', path.join('.'));
    }
    return texts.length;
  });
  assert.deepEqual(shown, [9, 8, 5, 6, 5, 4, 5]);
});

test('in the window: rewriting in place, new lines, undo, the menu and a cancelled request', t => withHeadlessGecko(async gecko => {
  const seen = await gecko.call(async (css, moduleSource, parts) => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
    document.documentElement.classList.add('egd-design-virtual');
    const names = [...moduleSource.matchAll(/^export (?:const|function) (\w+)/gm)].map(m => m[1]);
    const VisualWidgets = Function(`${moduleSource.replace(/^export /gm, '')}\nreturn { ${names.join(', ')} };`)();
    const steps = [];
    const went = [];
    let saves = 0;
    const layer = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'egd-canvas-layer' }));
    const state = { recordAtomicUndoGroup: (id, step) => steps.push(JSON.parse(JSON.stringify(step))) };
    const scope = {
      VisualWidgets, state, boardNotice() {}, markAgendaDirty() {}, scheduleDeskSessionSave: () => { saves += 1; }, deskIcon: () => document.createElement('i'),
      isDeskCanvasCard: node => !!node, focusCanvasCard: node => went.push(node.id), revealOpenCanvasCard() {},
      revealPlacedCanvasCard() {}, persistentEntityGeometry: () => ({}), CanvasLayout: {}, safeViewportWorldRect: () => ({ left: 0, top: 0, right: 1400, bottom: 800 }),
      SurfaceState: { canvasViewSize: () => ({ width: 560, height: 560 }), placeCanvasView: ({ size }) => ({ x: 0, y: 0, width: size.width, height: size.height }) },
      spawnDeskWindowShell: ({ id, className, bodyClassName, style }) => {
        const root = document.createElement('section'), header = document.createElement('div'), identity = document.createElement('div'), content = document.createElement('div');
        Object.assign(root, { id, className: `egd-canvas-card ${className}` }); Object.assign(root.style, style, { position: 'absolute' });
        header.tabIndex = 0; content.className = `egd-desk-window-body ${bodyClassName}`;
        header.append(identity); root.append(header, content); layer.append(root);
        return { root, slots: { header, identity, content } };
      },
    };
    const { spawn, bar } = Function(...Object.keys(scope), `let cardSeq = 0, cardZ = 0;\n${parts}\nreturn { spawn: spawnVisualWidgetCard, bar: buildCanvasDesignBar };`)(...Object.values(scope));
    const input = () => document.querySelector('.egd-widget-text-input');
    const key = (name, more = {}) => input().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }));
    const twice = node => node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const out = {};

    const card = spawn({ widgetType: 'compare' });
    const points = () => card._widgetRecord.sides.map(side => side.points);
    out.size = [card.style.width, card.style.height];
    twice(card.querySelector('.egd-widget-compare-heading'));
    out.open = { value: input().value, focused: document.activeElement === input(), name: input().getAttribute('aria-label') };
    input().value = '하늘테크'; key('Tab');
    out.tab = [card._widgetRecord.sides[0].heading, input().value];
    input().dispatchEvent(new CompositionEvent('compositionstart')); input().value = '1,280만 원'; key('Enter', { isComposing: true });
    out.composing = points()[0];
    input().dispatchEvent(new CompositionEvent('compositionend')); key('Enter');
    out.committing = points()[0];
    input().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' })); key('Enter');
    out.newLine = { value: input().value, points: points()[0] };
    input().value = '납기 2주'; key('Enter'); key('Escape');
    out.lines = points()[0];
    out.closed = { input: !!input(), editing: !!card._egdInlineEditing, focusInBody: !!document.activeElement.closest('.egd-desk-window-body'), drawn: [...card.querySelectorAll('li')].map(li => li.textContent) };
    out.steps = steps.length; out.saves = saves;
    card._renderWidgetRecord(steps.at(-1).before.updatedWidgets[0].widget);
    out.undone = points()[0];
    twice(card.querySelector('.egd-widget-compare-heading')); input().value = '아님'; key('Escape');
    out.escaped = card._widgetRecord.sides[0].heading;
    const title = card.querySelector('.egd-widget-card-title');
    twice(title); Object.assign(card.querySelector('.egd-widget-title-input'), { value: '견적 비교' }).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    out.title = [steps.at(-1).before.updatedWidgets[0].widget.title, steps.at(-1).after.updatedWidgets[0].widget.title];

    // Every text on the three cards opens where it stands.
    out.places = ['compare', 'chart', 'diagram'].map(type => {
      const each = spawn({ widgetType: type });
      const texts = each.querySelectorAll('.egd-widget-text');
      twice(texts[0]);
      const box = input().getBoundingClientRect(), host = each.getBoundingClientRect();
      const own = getComputedStyle(input());
      return { type, texts: texts.length, cursor: getComputedStyle(texts[0]).cursor, align: own.textAlign, weight: own.fontWeight,
        inside: box.width > 40 && box.left >= host.left && box.right <= host.right && box.top >= host.top && box.bottom <= host.bottom };
    });

    // A card the Agent made keeps its own look.
    const made = spawn({ spec: { widgetType: 'compare', left: { heading: '하늘', badge: '추천', points: ['가'] }, right: { heading: '바다', points: ['나'] }, verdict: '하늘로 간다' } });
    const look = () => ['.egd-widget-badge', '.egd-widget-compare-verdict'].map(sel => { const own = getComputedStyle(made.querySelector(sel)); return own.borderRadius + own.backgroundColor; });
    const editable = look();
    for (const text of made.querySelectorAll('.egd-widget-text')) text.classList.remove('egd-widget-text');
    out.look = [editable, look()];

    // A request the Agent made: its words stay as asked, and the sentence does not say the cancel again.
    const asked = spawn({ spec: { widgetType: 'approval', headline: '하늘테크 발주', approveLabel: '발주' } });
    out.askedTexts = asked.querySelectorAll('.egd-widget-text').length;
    asked.querySelector('[data-testid="wgt-approval-cancel"]').click();
    await new Promise(done => setTimeout(done, 0));
    out.cancelled = asked.querySelector('.egd-widget-card-body').innerText;

    const tools = document.body.appendChild(bar());
    tools.querySelector('[data-testid="design-tool-widget"]').click();
    out.menu = [...tools.querySelectorAll('[role="menuitem"]')].map(item => item.dataset.widgetType);

    // A press while a text of the same card is open, step by step as the browser does it: the focus leaves on the way down, and only what is still
    // there when the button comes up gets the click.
    const press = async (held, text, words, pressed) => {
      twice(held.querySelector(text)); input().value = words;
      const node = held.querySelector(pressed), before = { went: went.length, steps: steps.length };
      const send = type => node.isConnected && node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      send('mousedown'); input().blur();
      const down = { open: !!input(), kept: JSON.stringify(held._widgetRecord.items).includes(words), steps: steps.length - before.steps };
      send('mouseup'); send('click');
      await new Promise(done => setTimeout(done, 20));
      return { down, went: went.length - before.went, open: !!input(), drawn: held.querySelector(text).textContent, same: node.isConnected };
    };
    const plan = spawn({ spec: { widgetType: 'diagram', variant: 'timeline', items: [{ title: '견적', cardId: card.id }, { title: '발주' }] } });
    const costs = spawn({ spec: { widgetType: 'chart', items: [{ label: '하늘', value: 3, cardId: card.id }, { label: '바다', value: 2 }] } });
    const planned = '.egd-widget-timeline-title', cost = '.egd-widget-bar-label.egd-widget-text';
    out.presses = [
      await press(plan, planned, '견적', '.egd-widget-jump-btn'),
      await press(plan, planned, '새 견적', '.egd-widget-jump-btn'),
      await press(costs, cost, '한빛', '.egd-desk-window-body [tabindex="0"]'),
      await press(plan, planned, '견적서', '.egd-widget-timeline-dot'),
    ];
    // Nothing was written: the picture is as it was.
    const drawing = spawn({ widgetType: 'diagram' }), picture = drawing.querySelector('svg');
    twice(drawing.querySelector('.egd-widget-text')); key('Escape');
    out.picture = [picture.isConnected, picture.getAttribute('role'), picture.querySelectorAll('foreignObject, [visibility]').length];
    return out;
  }, read('../overlay/CSS/eg-desk-surface.uc.css'), read('../overlay/resources/EGDeskVisualWidgets.sys.mjs'),
  ['el', 'cloneJson', 'resolveCanvasCardPlacement', 'spawnVisualWidgetCard', 'buildCanvasDesignBar'].map(extract).join('\n'));

  assert.deepEqual(seen.size, ['470px', '210px'], 'the card is placed at its own size');
  assert.deepEqual(seen.open, { value: '안 A', focused: true, name: '안 A' });
  assert.deepEqual(seen.tab, ['하늘테크', '항목 1'], 'Tab keeps the text and goes to the next one');
  assert.deepEqual([seen.composing, seen.committing], [['항목 1'], ['항목 1']], 'Enter of the Korean input method does not save');
  assert.deepEqual(seen.newLine, { value: '항목 2', points: ['1,280만 원'] }, 'the new line is drawn but not part of the card yet');
  assert.deepEqual(seen.lines, ['1,280만 원', '납기 2주']);
  assert.deepEqual(seen.closed, { input: false, editing: false, focusInBody: false, drawn: ['1,280만 원', '납기 2주', '항목 1'] });
  assert.equal(seen.steps, 3, 'one undo step for each kept text');
  assert.equal(seen.saves >= 3, true);
  assert.deepEqual(seen.undone, ['1,280만 원']);
  assert.equal(seen.escaped, '하늘테크');
  assert.deepEqual(seen.title, ['비교', '견적 비교'], 'the title is one undo step too');
  assert.deepEqual(seen.places, [
    { type: 'compare', texts: 4, cursor: 'text', align: 'start', weight: '600', inside: true },
    { type: 'chart', texts: 4, cursor: 'text', align: 'start', weight: '500', inside: true },
    { type: 'diagram', texts: 2, cursor: 'text', align: 'center', weight: '700', inside: true },
  ], 'each text opens where it stands, in its own type');
  assert.deepEqual(seen.look[0], seen.look[1]);
  assert.equal(seen.askedTexts, 0);
  // the stamp says it once; the sentence only names what stayed as it was
  assert.equal(seen.cancelled.match(/취소/g).length, 1, seen.cancelled);
  assert.deepEqual(seen.menu, ['compare', 'chart', 'diagram'], 'a person has no request to make to themselves');
  const [same, kept, row, elsewhere] = seen.presses;
  assert.deepEqual([same.went, kept.went, row.went], [1, 1, 1], 'the first press on a button of the card counts while a text of it is open');
  assert.deepEqual([same.same, same.drawn, same.open, same.down.steps], [true, '견적', false, 0], 'nothing written: only the input goes');
  assert.deepEqual([kept.down.kept, kept.down.steps, kept.drawn, kept.open], [true, 1, '새 견적', false], 'the text is kept on the way down and drawn after the click');
  assert.deepEqual([row.down.kept, row.down.steps, row.drawn, row.open], [true, 1, '한빛', false]);
  assert.deepEqual([elsewhere.down, elsewhere.went, elsewhere.drawn], [{ open: false, kept: true, steps: 1 }, 0, '견적서'], 'a press on no button is drawn at once');
  assert.deepEqual(seen.picture, [true, 'img', 0]);
}));
