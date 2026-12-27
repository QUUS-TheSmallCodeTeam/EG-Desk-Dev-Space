// Back and forward after a restart: a web card keeps the addresses and titles of its last few pages, in order, and nothing that was sent, typed or signs someone in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const source = read('overlay/JS/eg-desk-surface.uc.js');
const Recent = await import('../overlay/resources/EGDeskBrowserRecentPages.sys.mjs');
const fn = name => { const i = source.indexOf(`  function ${name}(`); assert.ok(i > 0, name); return source.slice(i, source.indexOf('\n  }\n', i) + 5); };
const cut = (from, to) => { const i = source.indexOf(from); assert.ok(i > 0, from); const j = source.indexOf(to, i); assert.ok(j > i, to); return source.slice(i, j); };
const page = n => `https://example.test/${n}`;
const history = (entries, index, requestedIndex = -1) => ({ count: entries.length, index, requestedIndex, getEntryAtIndex: i => ({ title: `쪽 ${i}`, ...entries[i], URI: { spec: entries[i].uri } }) });
const uris = got => got?.pages.map(it => it.uri);

test('the record holds the pages around the one in view, ten at most: address, title and order, nothing else', () => {
  const got = Recent.collectRecentPages(history(Array.from({ length: 30 }, (_, i) => ({ uri: page(i), scroll: 9, formdata: 'x' })), 20), { current: page(20) });
  assert.equal(got.pages.length, 10);
  assert.deepEqual(got.pages[got.at], { uri: page(20), title: '쪽 20' });
  assert.equal(got.pages.at(-1).uri, page(22));
  for (const it of got.pages) assert.deepEqual(Object.keys(it), ['uri', 'title']);
  assert.equal(Recent.collectRecentPages(history([{ uri: page(1) }], 0), { current: page(1) }), null, 'one page needs nothing');
});

test('saved while a page is on its way, the list already says where the person is going', () => {
  const three = [{ uri: page(1) }, { uri: page(2) }, { uri: page(3) }];
  assert.deepEqual([Recent.collectRecentPages(history(three, 2, 0), { current: page(1) }).at, uris(Recent.collectRecentPages(history(three, 2, 0), { current: page(1) }))], [0, [page(1), page(2), page(3)]], 'back, twice');
  const typed = Recent.collectRecentPages(history(three, 1), { current: page('new') });
  assert.deepEqual([typed.at, uris(typed)], [2, [page(1), page(2), page('new')]], 'a new address');
});

test('an address that signs someone in is never saved, and never opened from a record', () => {
  const secret = ['https://app.test/cb?code=4/0AX4XfWh&state=xyz', 'https://app.test/oauth/callback?code=123456', 'https://app.test/?code=0123456789abcdef01', 'https://app.test/#access_token=abc&token_type=bearer',
    'https://app.test/?id_token=a.b.c', 'https://app.test/?refresh_token=r', 'https://app.test/#/done?token=t', 'https://app.test/?authToken=t', 'https://app.test/?ticket=ST-1-abc', 'https://app.test/acs?SAMLResponse=PHNhbWw',
    'https://app.test/?oauth_verifier=v', 'https://app.test/form?user=me&password=pw', 'https://app.test/reset/9f8e7d6c5b4a39281706', 'https://id.test/authorize?client_id=a&redirect_uri=https%3A%2F%2Fapp.test',
    'https://id.test/login?next=https%3A%2F%2Fapp.test%2Fcb%3Fcode%3D1%26state%3D2', 'https://id.test/go?to=%2Fcb%3Ftoken%3Dt', 'https://me:pw\x40app.test/'];
  for (const uri of secret) {
    const got = Recent.collectRecentPages(history([{ uri: page(1) }, { uri }, { uri: page(2) }], 2), { current: page(2) });
    assert.deepEqual(uris(got), [page(1), page(2)], uri);
    assert.equal(Recent.collectRecentPages(history([{ uri: page(1) }, { uri }], 1), { current: uri }), null, `in view: ${uri}`);
    const back = Recent.readRecentPages({ at: 2, pages: [{ uri: page(1), title: '' }, { uri, title: '' }, { uri: page(2), title: '' }] }, { current: page(2) });
    assert.ok(!JSON.stringify(back).includes(uri), `from a record: ${uri}`);
  }
  for (const uri of ['https://finance.test/item?code=005930', 'https://shop.test/?q=state+of+code', 'https://news.test/section?sid=101', 'https://app.test/login', 'https://blog.test/oauth-explained?page=2', 'https://a.test/list?next=/b?c=1']) assert.equal(Recent.oneTimeAddress(uri), false, uri);
});

test('the answer to a sent form is left out with what was sent, and so is a page this Desk must not save', () => {
  const got = Recent.collectRecentPages(history([{ uri: page(1) }, { uri: page('sent'), hasPostData: true, postData: 'typed words' }, { uri: 'about:config' }, { uri: page('no') }, { uri: page(2) }], 4), { current: page(2), allowed: uri => !uri.endsWith('no') });
  assert.deepEqual(uris(got), [page(1), page(2)]);
  assert.equal(JSON.stringify(got).includes('typed'), false);
});

function record(card) {
  const env = { RecentPages: Recent, SurfaceState: { restorableBrowserUri: uri => uri }, signinGuardOn: () => false, cloneJson: value => JSON.parse(JSON.stringify(value)), normalizeBrowserNavigationUri: uri => uri };
  return new Function(...Object.keys(env), `${['recentPageAllowed', 'recentPagesOf', 'runtimeStateForCard'].map(fn).join('\n')}\nreturn runtimeStateForCard;`)(...Object.values(env))(card, 'browser');
}
const cardAt = (context, extra) => ({ _browserState: { uri: page(2), title: '둘' }, _xulBrowser: { browsingContext: { originAttributes: { privateBrowsingId: 0 }, sessionHistory: history([{ uri: page(1) }, { uri: page(2) }], 1), ...context } }, ...extra });

test('a private card saves no pages, and a card still waiting to load keeps the ones it came with', () => {
  assert.deepEqual(uris(record(cardAt()).recentPages), [page(1), page(2)]);
  assert.equal('recentPages' in record(cardAt({ usePrivateBrowsing: true })), false);
  assert.equal('recentPages' in record(cardAt({ originAttributes: { privateBrowsingId: 1 } })), false);
  const waiting = { at: 1, pages: [{ uri: page(1), title: '하나' }, { uri: page(2), title: '둘' }] };
  assert.deepEqual(record(cardAt({ sessionHistory: { count: 0 } }, { _recentPages: waiting })).recentPages, waiting);
  const { recentPages, ...rest } = record(cardAt());
  assert.deepEqual(Object.keys(rest).sort(), ['firstUseBrowser', 'fixedLogicalHeight', 'title', 'uri'], 'an older EG-Desk reads these alone');
});

test('a broken or too long list is not used: the card opens its one address', () => {
  const pages = [{ uri: page(1), title: '하나' }, { uri: page(2), title: '둘' }], long = n => ({ uri: page('x'.repeat(n)), title: '' });
  assert.deepEqual(Recent.readRecentPages({ at: 1, pages }, { current: page(2) }), { at: 1, pages });
  const bad = [null, [], 'x', { at: 5, pages }, { at: 0, pages }, { at: '1', pages }, { at: 1, pages: 'x' }, { at: 1, pages: [{ uri: 'file:///etc/passwd', title: '' }, pages[1]] }, { at: 1, pages: [null, pages[1]] },
    { at: 1, pages: [{ uri: page(1) }, pages[1]] }, { at: 1, pages: [long(3000), pages[1]] }, { at: 10, pages: [...Array(10).fill(pages[0]), pages[1]] }, { at: 5, pages: [...Array(5).fill(long(2000)), pages[1]] }];
  for (const saved of bad) assert.equal(Recent.readRecentPages(saved, { current: page(2) }), null, JSON.stringify(saved)?.slice(0, 80));
});

test('ten pages with long names add little to the record, and very long addresses have a limit', () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({ uri: page(`articles/2026/12/${i}?from=search&q=${'가'.repeat(12)}`), title: '업체별 견적 비교와 납기 확인' }));
  const got = Recent.collectRecentPages(history(entries, 9), { current: entries[9].uri });
  assert.equal(got.pages.length, 10);
  assert.ok(Buffer.byteLength(JSON.stringify(got)) < 2500);
  const huge = Array.from({ length: 10 }, (_, i) => ({ uri: page(`${i}${'x'.repeat(1900)}`) })), cutDown = Recent.collectRecentPages(history(huge, 9), { current: huge[9].uri });
  assert.equal(cutDown.pages[cutDown.at].uri, huge[9].uri);
  assert.ok(JSON.stringify(cutDown).length < 9000);
  assert.deepEqual(Recent.readRecentPages(cutDown, { current: huge[9].uri }), cutDown, 'what is saved can be read');
});

test('a card with pages to come back is made without the empty page every <browser> opens by itself; any other card is as before', () => {
  const line = cut("      if (options.recentPages) xulBrowser.setAttribute('nodefaultsrc'", '\n');
  const made = options => { const set = []; new Function('options', 'xulBrowser', line)(options, { setAttribute: (...it) => set.push(it) }); return set; };
  assert.deepEqual([made({ recentPages: {} }), made({})], [[['nodefaultsrc', 'true']], []]);
  assert.ok(source.indexOf(line) < source.indexOf('      wrap.appendChild(xulBrowser);'), 'before it is put in place');
});

test('the pages come back once: at the load of the card, or at the page asked for when back is pressed before it', () => {
  const block = cut("    if (recentPages && xulBrowser?.localName === 'browser') {", '    if (staggerLoad && xulBrowser)');
  const saved = { at: 2, pages: [page(1), page(2), page(1)].map(uri => ({ uri, title: '' })) };
  const card = ({ staggerLoad, taken = true }) => {
    const did = [], it = {};
    const xulBrowser = { localName: 'browser', getAttribute: () => null, setAttribute: (key, value) => did.push([key, value]) };
    new Function('recentPages', 'xulBrowser', 'card', 'staggerLoad', 'normalizedUrl', 'RecentPages', block)(saved, xulBrowser, it, staggerLoad, page(1), { restoreRecentPages: (_, { at }) => { did.push(['pages', at]); return taken; } });
    return { did, open: it._openRecentPages };
  };
  assert.deepEqual(card({ staggerLoad: false }).did, [['pages', 2]]);
  assert.deepEqual(card({ staggerLoad: false, taken: false }).did, [['pages', 2], ['src', page(1)]], 'Firefox did not take them: the one address');
  const waiting = card({ staggerLoad: true });
  assert.deepEqual(waiting.did, []);
  assert.equal(waiting.open(1, page(2)), true);
  assert.equal(waiting.open(), true, 'its turn in the queue changes nothing any more');
  assert.deepEqual(waiting.did, [['pages', 1]]);
});

test('pages of a card are not a person\'s edit, and they stay on this computer when a Desk or a Board is exported', async () => {
  assert.match(read('overlay/resources/EGDeskRecoveryState.sys.mjs'), /browser: \[[^\]]*'recentPages'/);
  assert.match(read('helper/egdesk-portable-service.mjs'), /const LOCAL_KEYS = new Set\(\[[^\]]*'recentpages'/);
  const { boardToJsonCanvas, jsonCanvasToBoard } = await import('../helper/egdesk-json-canvas.mjs');
  const recentPages = { at: 1, pages: [{ uri: page('gone-before'), title: '' }, { uri: page(2), title: '' }] };
  const body = { cards: [{ id: 'w', type: 'browser', geometry: { x: 0, y: 0, width: 400, height: 300, zIndex: 1 }, sourceRef: null, runtimeState: { uri: page(2), title: '둘', recentPages } }] };
  const sent = JSON.stringify(boardToJsonCanvas(body));
  assert.ok(sent.includes(page(2)), 'the card itself is there');
  assert.equal(sent.includes('gone-before'), false);
  const taken = JSON.parse(sent), state = JSON.stringify(taken).replace('"title":"둘"', `"title":"둘","recentPages":${JSON.stringify(recentPages)}`);
  assert.ok(state.includes('gone-before'));
  const canvas = JSON.parse(state);
  assert.equal(JSON.stringify(jsonCanvasToBoard(canvas.canvas || canvas)).includes('gone-before'), false, 'nor does a file bring any in');
});


test('in Firefox: the kept pages come back into a new <browser> after a restart, also asleep, and a sent form is not among them', { timeout: 60000 }, async t => {
  const code = read('overlay/resources/EGDeskBrowserRecentPages.sys.mjs').replace(/^export /gm, '');
  const server = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>${req.url}</title><form method="post" action="/sent"><input name="word" value="typed"></form>${req.url === '/form' ? '<script>addEventListener("load",()=>setTimeout(()=>document.forms[0].submit(),300))</script>' : ''}`); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address(), at = path => `http://127.0.0.1:${port}/${path}`;
  let seen;
  try {
    seen = await withHeadlessGecko(async ({ send }) => {
      await send('Marionette:SetContext', { value: 'chrome' });
      const { value } = await send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [[at('one'), at('two'), at('three')], at('form'), at('sent')], script: `const [urls, form, sent, done] = arguments;
${code}
        (async () => { const win = Services.wm.getMostRecentWindow('navigator:browser'), doc = win.document;
          const make = () => { const browser = doc.createXULElement('browser');
            for (const [name, value] of [['type', 'content'], ['remote', 'true'], ['maychangeremoteness', 'true'], ['disableglobalhistory', 'true'], ['nodefaultsrc', 'true']]) browser.setAttribute(name, value);
            browser.style.cssText = 'width:400px;height:300px'; doc.documentElement.append(browser); return browser; };
          const where = browser => browser.browsingContext?.currentWindowGlobal?.documentURI?.spec;
          const on = async (browser, url) => { for (let i = 0; i < 80 && !(where(browser) === url && browser.browsingContext.sessionHistory.requestedIndex < 0 && !browser.webProgress?.isLoadingDocument); i += 1) await new Promise(next => win.setTimeout(next, 100));
            return [where(browser), browser.currentURI?.spec].join(' ').replaceAll('http://127.0.0.1:${port}/', ''); };
          const list = (browser, current) => { const got = collectRecentPages(browser.browsingContext.sessionHistory, { current }); return got && [got.at, ...got.pages.map(it => it.uri.split('/').at(-1))].join(' '); };
          const first = make(), out = {};
          out.took = restoreRecentPages(first, { at: 1, pages: urls.map(uri => ({ uri, title: 'x' })) });
          out.opened = await on(first, urls[1]);
          out.can = [first.canGoBack, first.canGoForward].join(' ');
          first.docShellIsActive = false; first.renderLayers = false; await new Promise(next => win.setTimeout(next, 300)); first.renderLayers = true; first.docShellIsActive = true;
          out.woken = list(first, urls[1]);
          first.gotoIndex(0); out.back = await on(first, urls[0]);
          first.gotoIndex(2); out.forward = await on(first, urls[2]);
          first.setAttribute('src', form); out.sent = await on(first, sent);
          first.setAttribute('src', urls[0]); out.after = await on(first, urls[0]);
          const saved = collectRecentPages(first.browsingContext.sessionHistory, { current: urls[0] });
          out.saved = list(first, urls[0]); out.words = JSON.stringify(saved).includes('typed') || JSON.stringify(saved).includes('sent');
          first.remove();
          const second = make(); restoreRecentPages(second, saved); out.again = await on(second, urls[0]); second.gotoIndex(saved.at - 1); out.againBack = await on(second, form); second.remove();
          return out;
        })().then(done, error => done({ error: String(error) + error?.stack }));` });
      return value;
    }, { prefix: 'recent-pages-', timeoutMs: 55000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); return; } finally { server.closeAllConnections(); server.close(); }
  t.diagnostic(JSON.stringify(seen));
  assert.deepEqual({ ...seen, again: null, againBack: null }, { took: true, opened: 'two two', can: 'true true', woken: '1 one two three', back: 'one one', forward: 'three three', sent: 'sent sent', after: 'one one', saved: '4 one two three form one', words: false, again: null, againBack: null });
  assert.equal(seen.again, 'one one');
});

test('a saved Board has nothing of the pages before and after: no search words, no signed address', () => {
  const start = source.indexOf('  function safeLocalBoardSnapshot('), code = source.slice(start, source.indexOf('  function serializeAgendaSnapshot(', start));
  const save = new Function('RecoveryState', 'state', 'boardStoredChatRuntime', `${code}\nreturn safeLocalBoardSnapshot;`)({ storeSafeCopy: value => JSON.parse(JSON.stringify(value)) }, {}, () => ({}));
  const [one, two] = [page('find?q=private-words'), page('file?X-Amz-Signature=private-sign#private-place')];
  const saved = save({ agenda: { id: 'agenda-a', memberCardIds: ['w'] }, cards: [{ id: 'w', type: 'browser', sourceRef: { uri: two }, runtimeState: { uri: two, title: '둘', recentPages: { at: 1, pages: [{ uri: one, title: '하나' }, { uri: two, title: '둘' }] } } }], shapes: [] });
  assert.equal(saved.cards[0].runtimeState.uri, page('file'));
  assert.equal(JSON.stringify(saved).includes('private-'), false);
  assert.equal('recentPages' in saved.cards[0].runtimeState, false);
});

const kept = [ // an ordinary address stays letter for letter
  'https://finance.test/item?code=005930', 'https://finance.test/item?code=005930&state=open', 'https://shop.test/?country=KR&code=KR&state=seoul', 'https://post.test/zip?state=CA&code=90210', 'https://erp.test/orders?state=done&code=PO-2024-118&page=2', 'https://shop.test/find?state=CA&code=AB1234', 'https://shop.test/?q=state+of+code&code=',
  'https://search.test/?q=access_token%20%EB%A7%8C%EB%A3%8C&hl=ko', 'https://blog.test/how-to-reset-iphone-15-pro', 'https://blog.test/oauth-explained?page=2#id_token', 'https://a.test/list?a=1&&b=%2F+x#s=1&t', 'https://app.test/reset/9f8e7d6c5b4a39281706?lang=ko',
  'https://app.test/#/list?sort=code', 'file:///\x55sers/me/a.html?access_token=a', 'about:blank', 'not an address', '',
];
const dropped = [ // what signs someone in goes; the path and the rest stay
  ['https://app.test/cb?code=4/0AX4XfWh&state=xyz', 'https://app.test/cb'], ['https://app.test/how-to-reset-iphone-15-pro?lang=ko&code=abc123def&state=s1&a=%2F+x#top', 'https://app.test/how-to-reset-iphone-15-pro?lang=ko&a=%2F+x#top'],
  ['https://app.test/#access_token=abc&token_type=bearer', 'https://app.test/#token_type=bearer'], ['https://app.test/?id_token=a.b.c', 'https://app.test/'], ['https://app.test/a?x=1#/done?accessToken=t&y=2', 'https://app.test/a?x=1#/done?y=2'],
  ['https://app.test/#/access_token=t&back=/a?b', 'https://app.test/#back=/a?b'], ['https://app.test/#state=s&session_state=q&code=0a1b2c3d-1', 'https://app.test/'], ['https://app.test/cb?oauth_token=t&oauth_verifier=v&lang=ko', 'https://app.test/cb?lang=ko'],
  ['https://app.test/acs?SAMLResponse=PHNhbWw%3D&RelayState=home', 'https://app.test/acs?RelayState=home'],
];

test('the page in view is kept without the values that sign someone in; an ordinary address is not touched', () => {
  for (const uri of kept) assert.equal(Recent.withoutSigninValues(uri), uri, uri);
  for (const [uri, left] of dropped) {
    assert.equal(Recent.withoutSigninValues(uri), left, uri);
    assert.equal(Recent.withoutSigninValues(left), left, 'once is enough');
    assert.equal(Recent.oneTimeAddress(uri), true, `and no list of pages is kept with it: ${uri}`);
  }
});

test('the Desk record of a web card, which its earlier versions copy, says the cleaned address in both places', () => {
  const code = `${['cleanSourceRef', 'serializeCardState'].map(fn).join('\n')}\nreturn serializeCardState;`;
  const save = uri => {
    const env = { RecentPages: Recent, persistentEntityGeometry: () => ({}), runtimeStateForCard: () => ({ uri, title: '' }), SurfaceState: { scrubBrowserRecord: it => it }, cardKindForPersistence: () => 'browser' };
    const card = { id: 'w', isConnected: true, dataset: {}, _sourceRef: { key: 'k', uri } };
    const record = new Function(...Object.keys(env), code)(...Object.values(env))(card);
    assert.equal(card._sourceRef.uri, uri, 'the open card itself keeps its address');
    return [record.runtimeState.uri, record.sourceRef.uri];
  };
  for (const [uri, left] of dropped) assert.deepEqual(save(uri), [left, left]);
  for (const uri of kept.slice(0, 11)) assert.deepEqual(save(uri), [uri, uri]);
});

test('an article with a long title is a page to go back to; a key in the path is not', () => {
  for (const path of ['how-to-reset-iphone-15-pro', 'blog/login/how-to-verify-your-account-in-2026', 'auth/Sign-In-Problems-On-iPhone-15-Pro-Max', 'reset/how-to-reset-your-password-5f3c2a1b9d8e', '2026/12/24/covid19_vaccine_invite_letters_sent_again']) {
    assert.equal(Recent.oneTimeAddress(page(path)), false, path);
    assert.deepEqual(uris(Recent.collectRecentPages(history([{ uri: page(1) }, { uri: page(path) }], 1), { current: page(path) })), [page(1), page(path)], 'back still works after a restart');
  }
  for (const path of ['reset/9f8e7d6c5b4a39281706', 'verify/550e8400-e29b-41d4-a716-446655440000', 'magic-link/aB3-xY9_kLmN0pQ-rS7tUv', 'invite/x-reset-your-password-now-9f8e7d6c5b4a392817060000', 'login/eyJhbGciOi1NiJ9-abc_DEF-123']) assert.equal(Recent.oneTimeAddress(page(path)), true, path);
});
