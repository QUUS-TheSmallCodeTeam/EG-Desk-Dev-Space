// The find line of a web card says how many were found, or that nothing was, at every width of the card. In Firefox itself, with its own find line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = path => fs.readFileSync(new URL(`../overlay/${path}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js'), css = read('CSS/eg-desk-surface.uc.css');
const start = surface.indexOf('  function runBrowserCardCommand(');
const code = surface.slice(start, surface.indexOf('\n  }\n', start) + 5);

const steps = async (css, port) => {
  const nap = ms => new Promise(done => setTimeout(done, ms));
  document.documentElement.append(Object.assign(document.createElement('style'), { textContent: css }));
  document.documentElement.classList.add('egd-design-virtual');
  const card = Object.assign(document.createElement('div'), { className: 'egd-canvas-card egd-browser-card' });
  card.style.cssText = 'position:fixed;left:10px;top:20px;width:420px;height:400px;z-index:99999;background:#ddd';
  const body = Object.assign(document.createElement('div'), { className: 'sidebar-browser-stack' });
  body.style.cssText = 'position:absolute;inset:30px 0 0 0;overflow:hidden';
  const page = card._xulBrowser = document.createXULElement('browser');
  for (const [name, value] of [['type', 'content'], ['remote', 'true'], ['maychangeremoteness', 'true'], ['disableglobalhistory', 'true']]) page.setAttribute(name, value);
  page.style.cssText = 'width:100%;height:100%;display:block';
  body.append(page); card.append(body); document.body.append(card);
  page.fixupAndLoadURIString(`http://127.0.0.1:${port}/`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  while (!page.currentURI?.spec.startsWith('http') || page.webProgress?.isLoadingDocument) await nap(30);
  runBrowserCardCommand(card, 'find');
  await nap(500);
  const bar = card._findBar, part = name => bar.getElement(name), seen = {};
  for (const width of [420, 560, 760, 1100]) {
    card.style.width = `${width}px`;
    for (const [word, answer] of [['apple', 'found-matches'], ['pear', 'find-status']]) {
      bar._findField.value = word;
      bar._find();
      for (let i = 0; i < 60 && !(answer === 'find-status' ? part(answer).textContent : !part(answer).hidden && part(answer).value); i++) await nap(50);
      await nap(300);
      const line = bar.getBoundingClientRect();
      // Whole: inside the card, and not cut by its own box either.
      const whole = node => { const r = node.getBoundingClientRect(); return r.width > 5 && r.left >= line.left && r.right <= line.right + 0.5 && r.top >= line.top && r.bottom <= line.bottom + 0.5 && node.scrollWidth <= node.clientWidth + 1; };
      const names = [answer, 'findbar-textbox', 'find-previous', 'find-next', 'find-closebutton', 'highlight', 'find-case-sensitive', 'find-match-diacritics', 'find-entire-word'];
      seen[`${width} ${word}`] = { cut: names.filter(name => !whole(part(name))), field: part('findbar-textbox').getBoundingClientRect().width >= 100, height: Math.round(line.height) };
    }
  }
  return seen;
};

test('찾기: how many were found, or that nothing was, stands whole in a card of 420, 560 and 760', { timeout: 120000 }, async t => {
  const server = http.createServer((request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>page</title><p>apple apple apple'); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try {
    const seen = await withHeadlessGecko(async ({ send }) => {
      await send('WebDriver:SetWindowRect', { width: 1300, height: 800 });
      await send('Marionette:SetContext', { value: 'chrome' });
      const { value } = await send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [String(steps), css, code, server.address().port], script: `const done = arguments[arguments.length - 1];
        const win = Services.wm.getMostRecentWindow('navigator:browser');
        const box = win.testBox = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
        Cu.evalInSandbox(arguments[2], box);
        Cu.evalInSandbox('(' + arguments[0] + ')', box)(arguments[1], arguments[3]).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
      assert.equal(value.error, undefined);
      return value.value;
    }, { prefix: 'find-line-', timeoutMs: 60000 });
    t.diagnostic(JSON.stringify(seen));
    for (const [at, { cut, field }] of Object.entries(seen)) { assert.deepEqual(cut, [], at); assert.ok(field, `${at}: room to write`); }
    for (const width of [420, 560, 760, 1100]) assert.equal(seen[`${width} apple`].height, seen[`${width} pear`].height, 'the line does not jump with the answer');
    assert.ok(seen['1100 apple'].height < seen['760 apple'].height, 'one line where all of it fits');
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
  finally { server.closeAllConnections?.(); server.close(); }
});
