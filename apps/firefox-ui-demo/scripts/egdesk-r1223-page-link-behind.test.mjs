// A page that opens a window while the person writes elsewhere, and a link pressed with Cmd: both become a card behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => { const i = source.indexOf(`  function ${name}(`); return i < 0 ? `function ${name}() {}` : source.slice(i, source.indexOf('\n  }\n', i) + 5); };

function popup({ keys = null, keysIn = null, fromPage = true, large = null }) {
  const did = [];
  const page = { id: 'egd-browser-card-1', dataset: {}, _xulBrowser: { browsingContext: { originAttributes: { userContextId: 0, privateBrowsingId: 0 } } }, contains: node => node === page._xulBrowser || (!!node && node === keys && keysIn === 'page card') };
  const env = {
    state: { cardFullscreen: large ? { cardId: large } : null }, document: { activeElement: keys === 'page' ? page._xulBrowser : keys }, window: { setTimeout() {} }, boardNotice() {}, reopenOpened: () => null,
    browserPopupSource: () => (fromPage ? page : null), browserPopupExternalAllowed: () => true, exitCardFullscreen: () => did.push('large view ends'),
    spawnBrowserCard: (url, options) => { did.push(options.background === true ? 'behind' : 'in front'); return { id: 'new' }; },
  };
  const open = new Function(...Object.keys(env), `${fn('isWritingPlace')}\n${fn('spawnBrowserPopup')}\nreturn spawnBrowserPopup`)(...Object.values(env));
  open({ spec: 'https://example.test/late' }, { hasValidUserGestureActivation: false });
  return did;
}
const field = { isConnected: true, isContentEditable: false, matches: list => list.includes('textarea') };
const button = { isConnected: true, isContentEditable: false, matches: () => false };

test('a window a page opens late waits behind while the person writes in another card', () => {
  assert.deepEqual(popup({ keys: field }), ['behind']);
  assert.deepEqual(popup({ keys: field, large: 'egd-browser-card-1' }), ['behind'], 'also beside the page shown large');
});

test('it is shown at once when the keys are in that page or its card, on a button, nowhere, or the link came from another app', () => {
  assert.deepEqual(popup({ keys: 'page' }), ['in front']);
  assert.deepEqual(popup({ keys: field, keysIn: 'page card' }), ['in front']);
  assert.deepEqual(popup({ keys: button }), ['in front']);
  assert.deepEqual(popup({}), ['in front']);
  assert.deepEqual(popup({ keys: field, fromPage: false }), ['in front']);
});

// Firefox's own click handler and openLinkIn, in a real window. Only the maker of cards is a stand-in.
const steps = async code => {
  const nap = ms => new Promise(done => setTimeout(done, ms));
  const win = Services.wm.getMostRecentWindow('navigator:browser');
  const card = win.document.createElement('div'), page = win.document.createXULElement('browser');
  card.className = 'egd-browser-card';
  page.setAttribute('type', 'content');
  page.setAttribute('remote', 'true');
  card.append(page);
  win.document.documentElement.append(card);
  await nap(500);
  const made = win.testMade = [], loads = win.testLoads = [];
  const box = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
  Cu.evalInSandbox(`const TAG = '';\nfunction spawnBrowserPopup(uri, info, params, options) { window.testMade.push([uri.spec, !!params.openerBrowser, options.behind === true, options.pressed === true]); return { _xulBrowser: { loadURI: (to, how) => window.testLoads.push([to.spec, how.triggeringPrincipal.isSystemPrincipal, !!how.referrerInfo]) } }; }\n${code}\nopenPageTabsAsCards();`, box);
  const { E10SUtils } = ChromeUtils.importESModule('resource://gre/modules/E10SUtils.sys.mjs');
  const referrer = Cc['@mozilla.org/referrer-info;1'].createInstance(Ci.nsIReferrerInfo);
  referrer.init(Ci.nsIReferrerInfo.EMPTY, true, null);
  const press = async keys => page.browsingContext.currentWindowGlobal.getActor('ClickHandler').receiveMessage({ name: 'Content:Click', data: { button: 0, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, href: 'http://example.test/new', title: null, policyContainer: null, referrerInfo: E10SUtils.serializeReferrerInfo(referrer), ...keys } });
  const before = win.gBrowser.tabs.length;
  const mac = Services.appinfo.OS === 'Darwin';
  await press(mac ? { metaKey: true } : { ctrlKey: true });
  await press({ button: 1 });
  await press({ ...(mac ? { metaKey: true } : { ctrlKey: true }), shiftKey: true });
  await press({});
  await nap(300);
  const hidden = win.gBrowser.tabs.length - before;
  win.openTrustedLinkIn('about:blank', 'tab');
  await nap(300);
  return { made, loads, hidden, own: win.gBrowser.tabs.length - before - hidden };
};

test('a link pressed with Cmd or the middle button becomes a card behind, with Shift in front, and no hidden tab is left', async () => {
  const seen = await withHeadlessGecko(async ({ send }) => {
    await send('Marionette:SetContext', { value: 'chrome' });
    const { value } = await send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [String(steps), fn('openPageTabsAsCards')], script: `const done = arguments[arguments.length - 1];
      const keep = Services.appShell.hiddenDOMWindow, box = keep.testBox = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: keep, wantXrays: false });
      Cu.evalInSandbox('(' + arguments[0] + ')', box)(arguments[1]).then(value => done({ value }), error => done({ error: String(error) + error.stack }));` });
    assert.equal(value.error, undefined);
    return value.value;
  }, { prefix: 'page-link-behind-', timeoutMs: 90000 });
  const url = 'http://example.test/new';
  assert.deepEqual(seen.made, [[url, true, true, true], [url, true, true, true], [url, true, false, true]]);
  assert.deepEqual(seen.loads, Array(3).fill([url, false, true]), 'the page asks for it, not the Desk');
  assert.equal(seen.hidden, 0);
  assert.equal(seen.own, 1, 'a tab Firefox opens itself is left alone');
});

test('the Desk installs it when it starts', () => assert.match(source, /\n {6}installPopupCapture\(\);\n {6}openPageTabsAsCards\(\);\n/));
