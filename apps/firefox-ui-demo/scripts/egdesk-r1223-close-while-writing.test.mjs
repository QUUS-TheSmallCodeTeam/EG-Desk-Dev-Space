// Closing the window while a label or a name is being written: the words are in the save the window makes as it goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = name => { const start = surface.indexOf(`  function ${name}(`); return surface.slice(start, surface.indexOf('\n  }\n', start) + 5); };
// Every line the desk hangs on the closing window from there to its save, in their order.
const from = surface.indexOf('  function restoreSurfaceEntry('), saves = "window.addEventListener('unload', persistDeskSession";
const onClose = surface.slice(from, surface.indexOf(saves, from) + 200).match(/^ *window\.addEventListener\('unload', .*$/gm).join('\n');
const code = ['beginCanvasLabelEdit', 'finishCanvasLabelEdits'].map(cut).join('\n');

const steps = async (code, onClose) => {
  const out = {};
  for (const kind of ['new label', 'label', 'name of a line']) {
    const win = window.openDialog('chrome://browser/content/browser.xhtml', '_blank', 'chrome,all,dialog=no', 'about:blank');
    await new Promise(done => win.addEventListener('load', done, { once: true }));
    await new Promise(done => setTimeout(done, 600));
    const doc = win.document, html = (tag, props) => Object.assign(doc.createElementNS('http://www.w3.org/1999/xhtml', tag), props);
    const layer = doc.documentElement.appendChild(html('div'));
    const el = (tag, attrs) => { const node = html(tag); for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value); return node; };
    const shape = layer.appendChild(html('div', { className: 'egd-canvas-shape egd-canvas-shape-label', id: 's1' }));
    shape.dataset.shapeType = 'label'; shape._labelText = kind === 'new label' ? '' : 'first';
    shape.append(html('span', { className: 'egd-canvas-shape-label-text', textContent: shape._labelText }));
    let line = 'first', saved = null;
    const box = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
    const gone = new Promise(done => { shape._saved = () => { saved = kind === 'name of a line' ? line : shape._labelText; done(); }; });
    const made = Cu.evalInSandbox(`(function(document, window, state, SurfaceState, markAgendaDirty, setActiveEntity, serializeShapeState, el, persistDeskSession) { ${code}\n${onClose}\nreturn beginCanvasLabelEdit; })`, box)(
      doc, win, {}, { normalizeCanvasLabelText: text => String(text || '').trim() }, () => {}, () => {}, () => null, el, () => shape._saved());
    win.focus();
    if (kind === 'name of a line') { // as the fields for the name of a line, a frame or a widget do
      const field = layer.appendChild(html('input', { value: line }));
      field.addEventListener('blur', () => { line = field.value; }); field.focus(); field.setSelectionRange(9, 9);
    } else made(shape, { created: kind === 'new label' });
    const typing = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
    typing.beginInputTransactionForTests(win);
    for (const key of ' typed') { const press = new win.KeyboardEvent('', { key }); typing.keydown(press); typing.keyup(press); }
    win.close(); await gone;
    out[kind] = saved;
  }
  return out;
};

test('what is being written when the window closes is saved', { timeout: 110000 }, async t => {
  try {
    const got = await withHeadlessGecko(async session => {
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [code, onClose], script: `const done = arguments[arguments.length - 1];
        const window = Services.wm.getMostRecentWindow('navigator:browser'), setTimeout = window.setTimeout.bind(window);
        (${steps})(arguments[0], arguments[1]).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
      assert.equal(value.error, undefined);
      return value.value;
    }, { prefix: 'close-while-writing-', timeoutMs: 90000 });
    assert.deepEqual(got, { 'new label': 'typed', label: 'first typed', 'name of a line': 'first typed' });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});
