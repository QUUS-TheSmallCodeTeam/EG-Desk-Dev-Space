// Cmd+N, the menu and the Dock icon bring the open Desk to the front instead of making a second one. In Firefox itself, with its own windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = surface.indexOf('  function bringDeskForNewWindow(');
const code = start < 0 ? 'function bringDeskForNewWindow() {}' : surface.slice(start, surface.indexOf('\n  }\n', start) + 5);

const steps = async code => {
  const nap = ms => new Promise(done => setTimeout(done, ms));
  const all = () => [...Services.wm.getEnumerator('navigator:browser')];
  // What the Desk does when a window starts.
  const desk = win => {
    win.document.documentElement.append(Object.assign(win.document.createElement('div'), { id: 'egd-desk-rail' }));
    win.testBox = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
    Cu.evalInSandbox(code + '\nbringDeskForNewWindow();', win.testBox);
  };
  const hidden = Services.appShell.hiddenDOMWindow;
  const ways = {
    menu: win => win.document.getElementById('cmd_newNavigator').doCommand(),
    dock: () => hidden.document.getElementById('macDockMenuNewWindow').doCommand(),
    link: win => win.openTrustedLinkIn('about:blank#link', 'window'),
    private: win => win.document.getElementById('Tools:PrivateBrowsing').doCommand(),
    tab: win => win.duplicateTabIn(win.gBrowser.selectedTab, 'window'),
  };
  // [windows made, the window in front afterwards]
  const go = async (way, from) => {
    const before = all();
    ways[way](from);
    for (let i = 0; i < 60 && all().length === before.length; i++) await nap(25);
    await nap(700);
    const made = all().filter(win => !before.includes(win));
    return { made, front: Services.focus.activeWindow };
  };
  const shut = async wins => { for (const win of wins) win.close(); await nap(500); };
  // The window that runs these steps has no Desk and stays to the end.
  all()[0].OpenBrowserWindow();
  await nap(1500);
  const first = all()[1], seen = {};
  desk(first);
  first.focus();
  for (const way of ['menu', 'dock']) {
    const { made, front } = await go(way, first);
    seen[way] = [made.length, front === first];
    await shut(made);
  }
  for (const way of ['link', 'private', 'tab']) {
    const { made } = await go(way, first);
    seen[way] = made.length;
    if (way === 'private') {
      desk(made[0]);
      const again = await go('menu', made[0]);
      seen.fromPrivate = [again.made.length, again.front === first];
      await shut(again.made);
    }
    await shut(made);
  }
  // The Desk in front is the one that stays, and the Dock follows when the first window goes.
  const { made: [second] } = await go('link', first);
  desk(second);
  seen.two = await go('menu', second).then(({ made, front }) => [made.length, front === second]);
  await shut([first]);
  seen.firstGone = await go('dock').then(({ made, front }) => [made.length, front === second]);
  await shut([second]);
  seen.noneLeft = await go('dock').then(({ made }) => made.length);
  return seen;
};

test('a new window is not a second Desk: Cmd+N, the menu and the Dock bring the open one, the other ways still open theirs', { timeout: 120000 }, async t => {
  try {
    await withHeadlessGecko(async ({ send }) => {
      await send('Marionette:SetContext', { value: 'chrome' });
      const { value } = await send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [String(steps), code], script: `const done = arguments[arguments.length - 1];
        const keep = Services.appShell.hiddenDOMWindow, box = keep.testBox = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: keep, wantXrays: false });
        Cu.evalInSandbox('(' + arguments[0] + ')', box)(arguments[1]).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
      assert.equal(value.error, undefined);
      assert.deepEqual(value.value, { menu: [0, true], dock: [0, true], link: 1, private: 1, fromPrivate: [0, true], tab: 1, two: [0, true], firstGone: [0, true], noneLeft: 1 });
    }, { prefix: 'new-window-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});
