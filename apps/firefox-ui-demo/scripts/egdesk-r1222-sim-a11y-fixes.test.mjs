import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js');
function drag({ tool = 'highlight', connect = false, end = 380 } = {}) {
  const listeners = {};
  const on = (type, fn, capture) => (listeners[type] ||= []).push({ fn, capture });
  const state = { activeTool: tool, panTarget: { x: 0, y: 0 }, canvasConnectors: { isConnectMode: () => connect } };
  const card = { getBoundingClientRect: () => ({left: 100, top: 650, right: 350, bottom: 820}) };
  const body = { closest: s => s.includes('.egd-canvas-card') ? card : null };
  const shapes = [];
  const ctx = { state, viewport: { addEventListener: on }, window: { addEventListener: on },
    layer: { appendChild: s => shapes.push(s), contains: () => true },
    setActiveEntity() {}, finishCanvasLabelEdits() {}, shapeTypeForTool: () => tool,
    createCanvasShape: type => ({type, classList: { add() {}, remove() {} }, remove() { shapes.pop(); }}),
    updateCanvasShapeGeometry: (s, start, current) => Object.assign(s, {start, current}),
    viewportToCanvasPoint: (x, y) => ({x,y}), markAgendaDirty() {},
  };
  const start = source.indexOf('    const beginCanvasPan = (ev) => {');
  vm.runInNewContext(source.slice(start, source.indexOf('    // Global wheel capture:', start)), ctx);
  const event = { target: body, clientX: 120, clientY: 710, button: 0, buttons: 1,
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  for (const {fn,capture} of listeners.mousedown) if (capture) fn(event);
  if (!event.stopped) state.panTarget.y -= 69;
  for (const {fn} of listeners.mousemove) fn({ ...event, clientX: end, clientY: 750 });
  for (const {fn} of listeners.mouseup) fn({ ...event, clientX: end, clientY: 750, buttons: 0 });
  return { event, shapes, state };
}

test('a highlight drag can start on a card without invoking its focus and camera clearance', () => {
  const {event, shapes, state} = drag();
  assert.equal(event.stopped, true);
  assert.equal(event.prevented, true);
  assert.equal(state.panTarget.y, 0);
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].type, 'highlight');
  assert.deepEqual(shapes[0].start, {x:120, y:710});
  assert.deepEqual(shapes[0].current, {x:380, y:750});
  assert.equal(drag({end: 190}).state.panTarget.y, 0);
  assert.equal(drag({tool: 'select'}).event.stopped, undefined);
  assert.equal(drag({connect:true}).event.stopped, undefined);
});

test('the dark highlight keeps a quiet visible inner edge at half scale without painting light paper', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-mark-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, `<!doctype html><html class="egd-design-virtual" data-egd-theme="dark"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
    <div class="egd-canvas-shape egd-canvas-shape-highlight"></div></html>`);
  const result = await withHeadlessGecko(async session => {
    await session.navigate(`file://${file}`);
    return session.call(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      const lum = c => c.slice(0,3).reduce((s,v,i) => s + [0.2126,0.7152,0.0722][i] * ((v/255+.055)/1.055)**2.4,0);
      return ['dark','light'].map(theme => {
        document.documentElement.dataset.egdTheme = theme;
        const style = getComputedStyle(document.querySelector('.egd-canvas-shape-highlight'));
        const edge = style.boxShadow.match(/(?:oklch|rgba?|color)\([^)]+\)/)?.[0] || 'transparent';
        ctx.fillStyle = 'rgb(37,36,30)'; ctx.fillRect(0,0,2,1);
        ctx.fillStyle = style.backgroundColor; ctx.fillRect(0,0,2,1);
        ctx.fillStyle = edge; ctx.fillRect(0,0,1,1);
        const sample = x => [...ctx.getImageData(x,0,1,1).data];
        return {ratio:(lum(sample(0))+.05)/(lum([37,36,30])+.05), unchanged:sample(0).join()===sample(1).join()};
      });
    });
  });
  assert.ok(result[0].ratio >= 3 && result[0].ratio <= 4.5, JSON.stringify(result));
  assert.equal(result[1].unchanged, true);
});

test('an enclosed stroke frames the entire card with a visible margin in canvas units', () => {
  const { shapes, state } = drag({end: 190});
  assert.equal(state.panTarget.y, 0);
  assert.equal(shapes.length, 1);
  assert.deepEqual({...shapes[0].start}, {x:88, y:638});
  assert.deepEqual({...shapes[0].current}, {x:362, y:832});
});

test('only the first plain Tab after a pointer pick enters that card', () => {
  const handlers = {};
  const window = {addEventListener: (type, fn) => {handlers[type] = fn;}};
  const layer = {}, viewport = {}, document = {activeElement:viewport};
  const first = {tabIndex:0, getClientRects: () => [1], focus() {document.activeElement = first;} };
  const card = {id:'chart', parentNode:layer, isConnected:true, querySelector:()=>first};
  const state = {activeEntityId:card.id};
  const at = source.indexOf('    const cardOf = node => {', source.indexOf('  function installCanvasPlacementOps('));
  vm.runInNewContext(source.slice(at,source.indexOf('    const liveCards =',at)), {window,document,layer,viewport,state,HEADER_SELECTOR:'header',isCardFullscreen:()=>false});
  const pick = () => { document.activeElement=viewport;handlers.pointerdown?.({button:0,target:{closest:()=>card}}); };
  const tab = (extra={}) => {let used=false;handlers.keydown?.({key:'Tab',preventDefault(){used=true;},stopPropagation(){},...extra});return used;};
  pick(); assert.equal(tab(), true); assert.equal(document.activeElement, first);
  document.activeElement=viewport; assert.equal(tab(), false);
  pick(); assert.equal(tab({shiftKey:true}), false); assert.equal(tab(), false);
  pick(); state.cardFullscreen={cardId:'other'}; assert.equal(tab(), false);state.cardFullscreen=null;
  pick(); document.activeElement={};assert.equal(tab(),false);
  pick(); state.activeEntityId='another';assert.equal(tab(),false);
});

test('Escape leaves a memo body on its own title, but not during composition or an upper layer', () => {
  const start = source.indexOf('      onkeydown: (ev) => {', source.indexOf("class: 'egd-memo-text', placeholder:"));
  const end = source.indexOf('      onblur:',start);
  const document = {activeElement:null};
  const header = {tabIndex:0, getClientRects:()=>[1], focus(){ document.activeElement=header; }};
  const root = {id:'memo-a',querySelector:()=>header};
  const state = {};
  let composingMemoBody=false, upper=false;
  const run = (extra={}) => {
    document.activeElement=null;
    const fn = vm.runInNewContext(`({${source.slice(start,end)}}).onkeydown`, {root, state, document, composingMemoBody, escTopOnlyYields:()=>upper});
    const event = { key:'Escape', preventDefault(){this.defaultPrevented=true;},stopPropagation(){}, ...extra };
    fn(event);
    return document.activeElement===header && event.defaultPrevented;
  };
  assert.equal(run(),true);
  assert.equal(run({isComposing:true}),false);
  assert.equal(run({keyCode:229}),false);
  composingMemoBody=true; assert.equal(run(),false); composingMemoBody=false;
  upper=true; assert.equal(run(),false); upper=false;
  state.cardFullscreen={cardId:'memo-a'}; assert.equal(run(),false);
});
