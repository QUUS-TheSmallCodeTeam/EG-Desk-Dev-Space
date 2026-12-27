// What a web card's page brings up by itself must not take the keys of a person who is writing elsewhere. In Firefox itself, with its own windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = path => fs.readFileSync(new URL(`../overlay/${path}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js'), css = read('CSS/eg-desk-surface.uc.css');
const cut = name => {
  const start = surface.indexOf(`  function ${name}(`);
  return start < 0 ? `function ${name}() {}` : surface.slice(start, surface.indexOf('\n  }\n', start) + 5);
};
const code = ['activeBrowserCard', 'routePermissionPromptsToCards', 'routeDownloadsPanelToCards', 'guardPageQuestionFocus', 'syncBrowserPermissionPrompts'].map(cut).join('\n');

// Two web cards and a box to write in, on a real browser window.
const setUp = async (css, port) => {
  // Whether the list opens is the desk's to say: this Firefox runs as the app does, with the settings of a test run.
  Services.prefs.getDefaultBranch('').setBoolPref('browser.download.alwaysOpenPanel', false);
  for (const [name, value] of [['browser.download.useDownloadDir', true], ['geo.prompt.testing', false]]) Services.prefs.setBoolPref(name, value);
  Services.prefs.setIntPref('browser.download.folderList', 2);
  Services.prefs.setStringPref('browser.download.dir', PathUtils.profileDir);
  const T = window.T = { state: { activeEntityId: null }, nap: ms => new Promise(done => setTimeout(done, ms)) };
  document.documentElement.append(Object.assign(document.createElement('style'), { textContent: css }));
  document.documentElement.classList.add('egd-design-virtual');
  const desk = document.createElement('div');
  desk.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#ddd';
  document.body.append(desk);
  T.desk = ((state, TAG) => {
    /* the functions of the desk */
    return { route() { routePermissionPromptsToCards(); routeDownloadsPanelToCards(); guardPageQuestionFocus(); }, sync: syncBrowserPermissionPrompts };
  })(T.state, 'test');
  for (const [id, host, left] of [['A', '127.0.0.1', 10], ['B', 'localhost', 390]]) {
    const card = Object.assign(document.createElement('div'), { id, className: 'egd-canvas-card egd-browser-card' });
    card.style.cssText = `position:absolute;left:${left}px;top:20px;width:360px;height:400px`;
    const body = Object.assign(document.createElement('div'), { className: 'sidebar-browser-stack' });
    body.style.cssText = 'position:absolute;inset:30px 0 0 0';
    const page = card._xulBrowser = document.createXULElement('browser');
    for (const [name, value] of [['type', 'content'], ['remote', 'true'], ['maychangeremoteness', 'true'], ['disableglobalhistory', 'true']]) page.setAttribute(name, value);
    page.style.cssText = 'width:100%;height:100%;display:block';
    const place = page.popupnotificationanchor = document.createXULElement('box');
    body.append(page, place); card.append(body); desk.append(card);
    T[id] = card;
    page.fixupAndLoadURIString(`http://${host}:${port}/`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    while (!page.currentURI?.spec.startsWith('http') || page.webProgress?.isLoadingDocument) await T.nap(30);
  }
  T.desk.route();
  T.chat = document.createElement('textarea');
  T.chat.style.cssText = 'position:absolute;left:10px;top:500px;width:300px;height:60px';
  desk.append(T.chat);
  T.run = (card, js) => card._xulBrowser.messageManager.loadFrameScript(`data:,${encodeURIComponent(`content.wrappedJSObject.eval(${JSON.stringify(js)})`)}`, false);
  T.read = (card, js) => new Promise(done => {
    const name = `t${Math.random()}`, mm = card._xulBrowser.messageManager;
    const got = message => { mm.removeMessageListener(name, got); done(message.data); };
    mm.addMessageListener(name, got);
    mm.loadFrameScript(`data:,${encodeURIComponent(`sendAsyncMessage(${JSON.stringify(name)}, String(content.wrappedJSObject.eval(${JSON.stringify(js)})))`)}`, false);
  });
  const typing = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
  T.key = letter => {
    typing.beginInputTransactionForTests(window);
    const key = letter === '\n' ? new KeyboardEvent('', { key: 'Enter', code: 'Enter', keyCode: 13 }) : new KeyboardEvent('', { key: letter, code: 'KeyA', keyCode: 65 });
    typing.keydown(key); typing.keyup(key);
  };
  T.until = async seen => { for (const end = Date.now() + 15000; Date.now() < end; await T.nap(20)) if (await seen()) return true; return false; };
  T.asked = async (card, ms = 1200) => { await T.until(() => T.question(card)); await T.nap(ms); }; // the question is up, and has been for a while
  T.answered = card => T.until(async () => await T.read(card, 'answer') !== 'none');
  // A key every few ms, every fifth one Enter, until the time is over and enough was written: on a busy computer a page is slow to ask.
  T.write = async (ms, during, enough = () => true) => { let keys = 0; const start = Date.now(); for (; Date.now() < start + ms || (!enough() && Date.now() < start + 20000); await T.nap(8)) { T.key(keys % 5 === 4 ? '\n' : 'a'); keys += 1; during?.(keys); } return keys; };
  T.question = card => card._xulBrowser.tabDialogBox?._contentDialogManager?._dialogs[0];
  T.ask = "window.answer = 'none'; setTimeout(() => { answer = confirm('delete?') ? 'yes' : 'no'; }, 40)";
  window.focus();
};
async function onDesk(steps) {
  const server = http.createServer((request, response) => {
    if (request.url === '/file') response.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename=a.txt' });
    else response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>page</title><input id="field">');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try {
    return await withHeadlessGecko(async session => {
      await session.send('WebDriver:SetWindowRect', { width: 1200, height: 800 });
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const run = async (fn, ...args) => {
        const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [String(fn), JSON.stringify(args)], script: `const done = arguments[arguments.length - 1];
          const win = Services.wm.getMostRecentWindow('navigator:browser');
          const box = win.testBox ||= new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
          Promise.resolve().then(() => Cu.evalInSandbox('(' + arguments[0] + ')', box)(...JSON.parse(arguments[1]))).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
        assert.equal(value.error, undefined);
        return value.value;
      };
      await run(String(setUp).replace('/* the functions of the desk */', () => code), css, server.address().port);
      return await steps(run);
    }, { prefix: 'web-card-focus-', timeoutMs: 60000 });
  } finally { server.closeAllConnections?.(); server.close(); }
}
const real = (name, steps) => test(name, { timeout: 120000 }, async t => {
  try { await onDesk(steps); } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});

real('a page question leaves the keys with the text written elsewhere, from the first moment, and takes them on its own page', async run => {
  assert.deepEqual(await run(async () => {
    T.chat.focus(); T.run(T.B, T.ask);
    let under = 0;
    const keys = await T.write(1800, () => { if (T.question(T.B)) under += 1; }, () => under > 20);
    return { all: T.chat.value.length === keys, under: under > 20, asked: !!T.question(T.B), focus: document.activeElement === T.chat, held: !!T.question(T.B)?._frame.contentWindow.Dialog.delayHelper };
  }), { all: true, under: true, asked: true, focus: true, held: false }, 'every key, Enter too, is in the text; the question waits');
  assert.deepEqual(await run(async () => {
    T.question(T.B)._frame.focus(); await T.nap(100); T.key('\n'); await T.answered(T.B); await T.until(() => document.activeElement === T.chat);
    return [await T.read(T.B, 'answer'), document.activeElement === T.chat];
  }), ['yes', true], 'pressed, it is answered by key, and the text has the focus again');
  assert.deepEqual(await run(async () => {
    T.B._xulBrowser.focus(); T.run(T.B, `document.getElementById('field').focus(); ${T.ask}`);
    let under = 0;
    await T.write(900, () => { if (T.question(T.B)) under += 1; }, () => under > 20);
    const waits = under > 20 && !!T.question(T.B);
    await T.nap(1200); T.key('\n'); await T.answered(T.B);
    return [waits, await T.read(T.B, 'answer')];
  }), [true, 'yes'], 'written on that page: the running text does not answer, a key after a pause does');
  assert.deepEqual(await run(async () => {
    window.dispatchEvent(new MouseEvent('mousedown')); T.B._xulBrowser.focus(); T.run(T.B, T.ask);
    while (!T.question(T.B)?._frame.contentDocument?.querySelector('dialog')) await T.nap(10);
    await T.nap(300); T.key('\n'); await T.answered(T.B);
    return T.read(T.B, 'answer');
  }), 'yes', 'pressed with the mouse on the page: Enter answers at once');
  assert.deepEqual(await run(async () => {
    T.chat.value = ''; T.chat.focus(); T.run(T.B, "setTimeout(function next(n = 0) { alert(n); if (n < 3) setTimeout(next, 0, n + 1); }, 20)");
    let closed = 0;
    const keys = await T.write(2400, key => { if (key % 40 === 0 && T.question(T.B)) { closed += 1; T.question(T.B)._frame.contentDocument.querySelector('dialog').acceptDialog(); } }, () => closed > 1);
    return [closed > 1, T.chat.value.length === keys];
  }), [true, true], 'one alert after another does not break the text');
  assert.equal(await run(async () => {
    while (T.question(T.B)) { T.question(T.B).close(); await T.nap(200); }
    T.chat.focus(); T.run(T.B, 'setTimeout(() => window.print(), 20)');
    const windows = () => T.B._xulBrowser.tabDialogBox._tabDialogManager._dialogs.length;
    await T.until(windows);
    await T.nap(1500);
    return windows() === 1 && document.activeElement === T.chat;
  }), true, 'nor does a print window the page opens');
});

real('a file that arrives shows the list at the card that received it, and leaves the keys with the text', async run => {
  assert.deepEqual(await run(async () => {
    T.state.activeEntityId = 'A';
    let opened = 0;
    window.goDoCommand = name => { opened += 1; };
    const panel = document.getElementById('downloadsPanel');
    T.chat.focus(); T.run(T.B, "location.href = '/file'");
    const before = window.egdBeeps, keys = await T.write(4000); // longer than Firefox's delay, after which it gives the focus again
    return { list: panel.state, at: panel.anchorNode?.closest('.egd-browser-card')?.id, all: T.chat.value.length === keys, opened, focus: document.activeElement === T.chat, beeps: window.egdBeeps - before };
  }), { list: 'open', at: 'B', all: true, opened: 0, focus: true, beeps: 0 });
  assert.deepEqual(await run(async () => {
    const panel = document.getElementById('downloadsPanel'), rows = DownloadsView.richListBox;
    DownloadsPanel.hidePanel(); await T.nap(400);
    DownloadsPanel.showPanel(); await T.until(() => rows.hasAttribute('disabled'));
    const beeps = event => { const before = window.egdBeeps; DownloadsPanel._lastBeepTime = 0; rows.dispatchEvent(event); return window.egdBeeps - before; };
    return { press: beeps(new MouseEvent('mousedown', { bubbles: true, button: 0 })), key: beeps(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })), held: rows.hasAttribute('disabled') };
  }), { press: 1, key: 1, held: true }, 'a press or an Enter on the list itself, before it is ready, is held back as before, and says so');
  assert.equal(await run(async () => {
    DownloadsPanel.hidePanel(); await T.nap(400);
    DownloadsPanel.showPanel(true); await T.nap(1500);
    return document.getElementById('downloadsPanel').contains(document.activeElement);
  }), true, 'opened by hand, the list takes the keys');
  assert.equal(await run(() => Services.prefs.prefHasUserValue('browser.download.alwaysOpenPanel')), false, 'nothing is written over what the person chose');
});

real('a place question goes with the page it came from, and is asked again after the person reloads', async run => {
  // The very lines the card runs when its page moves on and when the person reloads.
  const moved = surface.match(/try \{ if \(!\(arguments\[3\] & Ci\.nsIWebProgressListener\.LOCATION_CHANGE_SAME_DOCUMENT\)\) (state\..*?;) \} catch/)?.[1] || '';
  const again = surface.match(/const reloadByPerson = \(\) => \{\n\s*try (\{.*clearTemporaryBlockPermissions.*?\}) catch/)?.[1] || '';
  assert.match(surface, /historyAction === 'forward' \? goBrowserForward\(\) : reloadBrowser\(\);/, "an Agent's reload does not undo a refusal");
  assert.match(surface, /\n      reload: reloadByPerson,\n/);
  const got = await run(String(async () => {
    const xulBrowser = T.B._xulBrowser, state = T.state, panel = PopupNotifications.panel, seen = {};
    state.activeEntityId = 'B'; T.desk.sync(); xulBrowser.focus();
    const ask = async () => { T.run(T.B, "window.place = 'none'; navigator.geolocation.getCurrentPosition(() => { place = 'ok'; }, error => { place = 'refused'; })"); await T.nap(1200); return panel.state === 'open'; };
    const reload = async () => { xulBrowser.reload(); await T.nap(900); };
    seen.asked = await ask();
    xulBrowser.fixupAndLoadURIString(xulBrowser.currentURI.spec.replace('localhost', '127.0.0.1'), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    await T.nap(900);
    /* moved */
    await T.nap(400);
    seen.left = PopupNotifications.getNotification('geolocation', xulBrowser) === null && panel.state !== 'open';
    seen.askedThere = await ask();
    panel.firstElementChild?.secondaryButton?.click(); await T.nap(400);
    await reload(); /* moved */ seen.byAgent = await ask();
    /* again */ await reload(); /* moved */ seen.byPerson = await ask();
    return seen;
  }).replaceAll('/* moved */', () => moved).replace('/* again */', () => again));
  assert.deepEqual(got, { asked: true, left: true, askedThere: true, byAgent: false, byPerson: true });
});

real('a question asked while the card is folded or on another board is there to read when the card comes back', async run => {
  const got = await run(async () => {
    const card = T.B, body = card.querySelector('.sidebar-browser-stack'), seen = {};
    const size = () => { const r = T.question(card)._frame.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    const answer = async () => { T.question(card)._frame.contentDocument.querySelector('dialog').cancelDialog(); await T.nap(500); };
    T.chat.focus(); T.run(card, T.ask); await T.asked(card); seen.usual = size(); await answer();
    for (const [name, node] of [['folded', body], ['elsewhere', card]]) {
      node.style.display = 'none'; T.run(card, T.ask); await T.asked(card);
      const before = size();
      T.question(card).focus();
      const kept = document.activeElement === T.chat;
      node.style.display = ''; await T.nap(700);
      seen[name] = [before, kept, size(), document.activeElement === T.chat];
      await answer();
    }
    return seen;
  });
  assert.ok(got.usual[0] > 200 && got.usual[1] > 60, String(got.usual));
  for (const name of ['folded', 'elsewhere']) assert.deepEqual(got[name], [[0, 0], true, got.usual, true], `${name}: its usual size, and the text keeps the focus`);
});

real('a press on the words of a question gives it the keys, and its buttons still answer at the first press', async run => {
  assert.deepEqual(await run(async () => {
    const press = (x, y) => { for (const kind of ['mousemove', 'mousedown', 'mouseup']) (window.synthesizeMouseEvent ? window : window.windowUtils).synthesizeMouseEvent(kind, x, y, { identifier: 0, button: 0, clickCount: kind === 'mousemove' ? 0 : 1, buttons: kind === 'mousedown' ? 1 : 0, pressure: 0, inputSource: 1 }, {}); };
    const at = node => { const f = T.question(T.B)._frame.getBoundingClientRect(), r = node.getBoundingClientRect(); return [f.left + r.left + 12, f.top + r.top + r.height / 2]; };
    const inside = name => T.question(T.B)._frame.contentDocument.getElementById(name), seen = [];
    for (const name of ['infoBody', 'titleText', 'accept']) {
      T.chat.focus(); T.run(T.B, T.ask); await T.asked(T.B);
      const node = name === 'accept' ? T.question(T.B)._frame.contentDocument.querySelector('dialog').getButton('accept') : inside(name);
      press(...at(node)); await T.nap(300);
      if (name !== 'accept') { seen.push(document.activeElement === T.question(T.B)._frame); T.key('\n'); }
      await T.answered(T.B); await T.nap(200);
      seen.push(await T.read(T.B, 'answer'));
    }
    return [seen, T.chat.value];
  }), [[true, 'yes', true, 'yes', 'yes'], '']);
});

real('a question of a page that has the focus while its card is out of sight is not answered until the card is back and pressed', async run => {
  const got = await run(async () => {
    const card = T.B, home = card.style.left, seen = {};
    const press = (x, y) => { for (const kind of ['mousemove', 'mousedown', 'mouseup']) (window.synthesizeMouseEvent ? window : window.windowUtils).synthesizeMouseEvent(kind, x, y, { identifier: 0, button: 0, clickCount: kind === 'mousemove' ? 0 : 1, buttons: kind === 'mousedown' ? 1 : 0, pressure: 0, inputSource: 1 }, {}); };
    const cover = Object.assign(document.createElement('div'), { className: 'egd-canvas-card' });
    cover.style.cssText = 'position:absolute;left:380px;top:10px;width:380px;height:430px;background:#fff;z-index:99';
    for (const [name, hide, show] of [['outside', () => { card.style.left = '4000px'; }, () => { card.style.left = home; }], ['covered', () => card.parentNode.append(cover), () => cover.remove()]]) {
      window.dispatchEvent(new MouseEvent('mousedown')); card._xulBrowser.focus(); hide();
      T.run(card, T.ask); await T.asked(card, 1500);
      const taken = document.activeElement === T.question(card)?._frame;
      T.key('\n'); await T.nap(500);
      const waits = !!T.question(card);
      show(); await T.nap(300);
      if (waits) { const r = card.getBoundingClientRect(); press(r.left + 20, r.bottom - 20); await T.nap(300); T.key('\n'); await T.answered(card); }
      seen[name] = [taken, waits, await T.read(card, 'answer')];
    }
    return seen;
  });
  assert.deepEqual(got, { outside: [false, true, 'yes'], covered: [false, true, 'yes'] });
});
