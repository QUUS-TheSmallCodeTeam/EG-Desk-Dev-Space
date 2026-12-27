// Pressing 최대화 or 집중 보기 종료 takes the keys off a running terminal: they come back, unless someone is writing elsewhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return surface.slice(a, b); };

test('도는 터미널은 집중 보기를 켜고 끈 뒤에도 바로 칠 수 있다', () => {
  const keys = new Function(`${cut('  function keysToRunningTerminal(', '  function enterCardFullscreen(')}\nreturn keysToRunningTerminal;`)();
  let given = 0;
  const own = {}, card = { contains: node => node === own, _focusRunningTerminal: () => { given += 1; return true; } };
  const writing = (name, isConnected = true) => ({ isConnected, matches: q => q.split(', ').includes(name) });
  assert.equal(keys(card, null), true);
  assert.equal(keys(card, writing('button')), true, 'the button that was pressed does not need the keys');
  assert.equal(keys(card, writing('textarea', false)), true, 'a field that is gone does not need them either');
  assert.equal(given, 3);
  assert.equal(keys(card, writing('textarea')), false, 'a chat or memo being written keeps them');
  assert.equal(keys({ contains: () => false }, null), false, 'other cards are left as they were');
  assert.equal(given, 3);
});

test('집중 보기에 들어갈 때와 나올 때 모두 터미널에 먼저 돌려준다', () => {
  const enter = cut('  function enterCardFullscreen(card) {', '\n  }\n');
  assert.match(enter, /keysToRunningTerminal\(card, previousActiveElement, document\.activeElement\);\s*$/);
  const exit = cut('    const restoreFocusAfterExit = () => {', '\n    };\n');
  assert.ok(exit.indexOf('keysToRunningTerminal(fullscreenCard, prevEl, writing)) return') > 0);
  assert.ok(exit.indexOf('keysToRunningTerminal') < exit.indexOf('prevEl.focus('));
});

test('카드 바나 가장자리를 끌고 놓으면 도는 터미널에 바로 이어서 친다', () => {
  const layer = fs.readFileSync(new URL('../overlay/resources/EGDeskCardChromeLayer.sys.mjs', import.meta.url), 'utf8');
  const body = layer.slice(layer.lastIndexOf('\n  const ', layer.indexOf('  const onWindowMouseUp = ') - 2), layer.indexOf('  const onWindowKeyDown = '));
  const run = (name, op) => new Function('op', `
    let activeDrag = op.drag || null, activeResize = op.resize || null;
    const endActivePointerOp = () => { op.log.push('end'); activeDrag = null; activeResize = null; };
    ${body}
    ${name}(); ${name}();`)(op);
  const card = log => ({ _focusRunningTerminal: () => log.push('keys') });
  for (const name of ['onWindowMouseUp', 'onWindowPointerUp']) {
    for (const kind of ['drag', 'resize']) {
      const log = [];
      run(name, { log, [kind]: { card: card(log) } });
      assert.deepEqual(log, ['end', 'keys'], `${name} ${kind}`);
    }
  }
  const other = [];
  run('onWindowMouseUp', { log: other, drag: { card: {} } });
  assert.deepEqual(other, ['end'], 'a card without a terminal is left as it was');
  const left = [];
  run('onWindowBlur', { log: left, resize: { card: card(left) } });
  assert.deepEqual(left, ['end'], 'leaving the window does not pull the keys back');
});

// The real enter and exit, a real terminal frame and real keys. Everything around them is a stand-in.
test('다른 곳에 글을 치는 중에 크게 보기가 끝나도, 이어서 친 글과 Enter가 터미널로 가지 않는다', { timeout: 90000 }, async t => {
  const terminal = fs.readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs', import.meta.url), 'utf8');
  const part = (source, from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return source.slice(a, b + to.length); };
  const code = cut('  function keysToRunningTerminal(', '  function enterCardFullscreen(') + part(surface, '  function enterCardFullscreen(card) {', '\n  }\n') + part(surface, '  function exitCardFullscreen(card = null', '\n  }\n');
  const focus = part(terminal, '    const focusTerminal = () => {', '\n    };\n') + part(terminal, '    card._focusRunningTerminal = () => {', '\n    };\n');
  const places = [['a chat in the side panel', '#chat'], ['a note', '#note'], ['a page in another card', '#page'], ['nowhere else', null]];
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(1200, 700);
      for (const how of [{ preserveCamera: true }, { immediate: true }]) for (const before of ['button', 'frame']) for (const [label, writing] of places) {
        await session.call((code, focus, before, writing, how) => {
          document.body.innerHTML = `<div id="egd-canvas-layer"><div id="t" class="egd-canvas-card" style="position:absolute;left:0;top:0;width:500px;height:300px"><button>최대화</button><iframe id="f" style="width:400px;height:200px"></iframe></div>
            <div id="other" class="egd-canvas-card" style="position:absolute;left:520px;top:0;width:500px;height:300px"><textarea id="chat"></textarea><div id="note" contenteditable="">&nbsp;</div><iframe id="page" style="width:200px;height:80px"></iframe></div></div>`;
          const inner = frame => { const d = frame.contentDocument; d.body.innerHTML = '<textarea></textarea>'; return d.querySelector('textarea'); };
          const card = document.getElementById('t'), termBrowser = document.getElementById('f'), x = inner(termBrowser), y = inner(document.getElementById('page')), enters = [];
          x.addEventListener('keydown', ev => { if (ev.key === 'Enter') enters.push(x.value); });
          termBrowser.contentWindow.terminalAPI = { focus: () => x.focus(), isConnected: () => true };
          const state = { surface: {}, zoom: 1, pan: { x: 0, y: 0 }, setCanvasViewportTarget() {} }, no = () => {};
          const api = new Function('state', 'card', 'termBrowser', 'no', `let cardZ = 1, terminalDisposed = false; const frameApi = () => termBrowser.contentWindow.terminalAPI, applyCardRect = no, getCardRect = () => ({}), setActiveEntity = no,
            restoreHudAfterCardFullscreen = no, setHudPresentationHidden = no, closeDeskMinimap = no, toggleDeskMinimap = no, syncCardFullscreenLayout = no, syncAllBrowserCardWheelLocks = no,
            syncViewportAgendaRail = no, persistentEntityGeometry = () => ({}), safeViewportRect = () => ({}), SurfaceState = {}, isCardFullscreen = node => state.cardFullscreen?.cardId === node.id;
            ${focus}\n${code}\nreturn { enterCardFullscreen, exitCardFullscreen };`)(state, card, termBrowser, no);
          if (before === 'frame') { termBrowser.focus(); x.focus(); } else card.querySelector('button').focus();
          api.enterCardFullscreen(card);
          if (writing === '#page') { document.getElementById('page').focus(); y.focus(); } else if (writing) document.querySelector(writing).focus();
          api.exitCardFullscreen(null, how);
          window.__read = () => ({ terminal: x.value, enters, chat: document.getElementById('chat').value.trim(), note: document.getElementById('note').textContent.trim(), page: y.value.trim() });
        }, code, focus, before, writing, how);
        for (const key of ['l', 's', 'Enter']) await session.pressKey(key);
        const got = await session.call(() => window.__read()), where = `${label}, ${before}, ${Object.keys(how)[0]}`;
        if (writing) {
          assert.deepEqual([got.terminal, got.enters], ['', []], `nothing reaches the terminal: ${where}`);
          assert.equal(got[writing.slice(1)], 'ls', `the words stay where they were being written: ${where}`);
        } else assert.deepEqual([got.terminal.trim(), got.enters], ['ls', ['ls']], `the running terminal has the keys back: ${where}`);
      }
    }, { prefix: 'r4-terminal-keys-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (reason) return t.skip(reason); throw error; }
});
