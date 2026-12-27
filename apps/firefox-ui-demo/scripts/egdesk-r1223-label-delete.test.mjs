// Words in a text mark can be taken out, written over and walked with the arrows. Firefox's editor does none of it outside <body>, where the desk stands, so they are typed in a field.
// In Firefox itself, with real keys, on an element that stands where the desk stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = surface.indexOf('  function beginCanvasLabelEdit(');
const code = surface.slice(start, surface.indexOf('\n  }\n', start) + 5);

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const look = /\.egd-canvas-shape\[data-editing="true"\] > textarea\.egd-canvas-shape-label-input\.egd-canvas-shape-label-input \{([^}]*)\}/.exec(css)[1];

const setUp = () => {
  const layer = document.documentElement.appendChild(document.createElementNS('http://www.w3.org/1999/xhtml', 'div'));
  layer.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#ddd';
  const T = window.T = { nap: ms => new Promise(done => setTimeout(done, ms)), inBody: document.body?.contains(layer) === true };
  const begin = ((state, SurfaceState, markAgendaDirty, setActiveEntity, el) => {
    /* the function of the desk */
    return beginCanvasLabelEdit;
  })({}, { normalizeCanvasLabelText: value => String(value || '').trim() }, () => {}, () => {}, (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/1999/xhtml', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  });
  T.open = (words, type = 'label') => {
    layer.replaceChildren();
    const shape = T.shape = layer.appendChild(document.createElementNS('http://www.w3.org/1999/xhtml', 'div'));
    shape.dataset.shapeType = type; shape._labelText = words; shape.style.cssText = 'position:absolute;left:20px;top:20px;width:max-content;font:16px sans-serif';
    const text = T.text = shape.appendChild(document.createElementNS('http://www.w3.org/1999/xhtml', 'span'));
    text.className = 'egd-canvas-shape-label-text'; text.style.cssText = 'white-space:pre-wrap;display:inline-block;min-width:9px;font:16px sans-serif'; text.textContent = words;
    begin(shape);
    T.field = shape.querySelector('textarea');
    T.field.style.cssText += `/* the look of the desk */`;
  };
  const typing = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
  T.key = (key, keyCode = 0) => {
    typing.beginInputTransactionForTests(window);
    const event = new KeyboardEvent('', { key, code: '', keyCode });
    typing.keydown(event); typing.keyup(event);
  };
  T.back = () => T.key('Backspace', 8);
  T.write = words => { for (const letter of words) T.key(letter); };
  // The way a Korean input source writes: a part of a syllable, then the syllable.
  T.compose = (...steps) => {
    typing.beginInputTransactionForTests(window);
    for (const step of steps) { typing.setPendingCompositionString(step); typing.appendClauseToPendingComposition(step.length, typing.ATTR_RAW_CLAUSE); typing.setCaretInPendingComposition(step.length); typing.flushPendingComposition(); }
    typing.commitComposition();
  };
  T.command = name => goDoCommand(name);
  window.focus();
};

test('a text mark being written: letters, words and chosen words can be taken out and written over', { timeout: 120000 }, async t => {
  try {
    await withHeadlessGecko(async session => {
      await session.send('WebDriver:SetWindowRect', { width: 1000, height: 700 });
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const run = async fn => {
        const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [String(fn)], script: `const done = arguments[arguments.length - 1];
          const win = Services.wm.getMostRecentWindow('navigator:browser');
          const box = win.testBox ||= new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
          Promise.resolve().then(() => Cu.evalInSandbox('(' + arguments[0] + ')', box)()).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
        assert.equal(value.error, undefined);
        return value.value;
      };
      await run(String(setUp).replace('/* the function of the desk */', () => code).replace('/* the look of the desk */', () => look));
      assert.equal(await run(() => T.inBody), false, 'the test stands where the desk stands: beside <body>');

      assert.deepEqual(await run(() => {
        const seen = [], look = () => seen.push(T.text.textContent);
        T.open('오타가'); T.back(); look(); T.write('b'); look(); T.back(); T.back(); T.back(); look(); T.back(); look(); T.write('c'); look();
        return seen;
      }), ['오타', '오타b', '', '', 'c'], 'Backspace, one letter each; at an empty text it does nothing');
      assert.deepEqual(await run(() => {
        T.open('하나 둘 셋'); T.command('cmd_deleteWordBackward'); const word = T.text.textContent;
        T.open('하나 둘 셋'); T.command('cmd_deleteToBeginningOfLine'); const line = T.text.textContent;
        T.open('하나'); T.key('Delete', 46); const atEnd = T.text.textContent;
        T.field.setSelectionRange(0, 0); T.key('Delete', 46); const ahead = T.text.textContent;
        return [word.trimEnd(), line, atEnd, ahead];
      }), ['하나 둘', '', '하나', '나'], 'a word back, the whole line, nothing past the end, a letter ahead');
      assert.deepEqual(await run(() => {
        T.open('틀린 이름'); T.command('cmd_selectAll'); T.write('ab'); const typed = T.text.textContent;
        T.open('틀린 이름'); T.command('cmd_selectAll'); T.compose('ㅎ', '하', '한'); const composed = T.text.textContent;
        T.open('틀린 이름'); T.command('cmd_selectAll'); T.back(); const taken = T.text.textContent;
        T.open('틀린 이름'); T.compose('ㅎ', '하'); const added = T.text.textContent;
        return [typed, composed, taken, added];
      }), ['ab', '한', '', '틀린 이름하'], 'all chosen: writing takes its place, in Korean too; with nothing chosen it is added');
      assert.deepEqual(await run(async () => {
        T.open('원래 글'); T.back(); T.back(); T.key('Escape', 27); const left = [T.text.textContent, T.shape._labelText];
        T.open('원래 글'); T.back(); T.back(); T.key('Enter', 13);
        return [left, [T.text.textContent, T.shape._labelText], !!T.shape.querySelector('textarea')];
      }), [['원래 글', '원래 글'], ['원래', '원래'], false], 'Escape keeps the words as they were, Enter keeps what is left');
      assert.deepEqual(await run(async () => {
        T.open('가나다'); T.key('ArrowLeft', 37); T.key('ArrowLeft', 37); await T.nap(30); T.write('b'); const seen = [T.text.textContent, document.activeElement === T.field];
        T.command('cmd_beginLine'); T.write('a'); T.command('cmd_endLine'); T.write('z'); seen.push(T.text.textContent);
        T.key('ArrowRight', 39); T.key('ArrowDown', 40); await T.nap(30); return [...seen, T.shape.dataset.editing];
      }), ['가b나다', true, 'a가b나다z', 'true'], 'the arrows and the ends of a line move the caret and the writing goes on');
      assert.deepEqual(await run(async () => {
        const kept = [];
        for (const type of ['label', 'highlight']) { T.open('글', type); T.back(); T.key('Enter', 13); kept.push(T.shape.isConnected); }
        return kept;
      }), [false, true], 'emptied, a label goes and a highlight stays');
      assert.deepEqual(await run(async () => {
        const wide = () => T.text.getBoundingClientRect(), same = () => { const a = wide(), b = T.field.getBoundingClientRect(); return Math.abs(a.width - b.width) < 0.6 && Math.abs(a.height - b.height) < 0.6; };
        T.open('ab'); const from = wide(); T.write('cdef'); const grown = wide(), typed = same();
        T.field.setRangeText('\n', 6, 6, 'end'); T.field.dispatchEvent(new Event('input')); const broken = wide(), line = same();
        T.back(); const back = wide(); T.field.blur(); await T.nap(30);
        return [grown.width > from.width, typed, broken.height > grown.height * 1.5, line, back.height === grown.height, T.shape._labelText, T.shape.querySelector('textarea')];
      }), [true, true, true, true, true, 'abcdef', null], 'the mark grows with the words and with an empty last line; leaving it keeps them');
    }, { prefix: 'label-delete-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});
