// The address field of a web card shows Korean as Korean. Only the letters shown change: going there, editing and copying keep the real address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = path => readFileSync(new URL(`../overlay/${path}`, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js');
const AddressDecode = await import('../overlay/resources/EGDeskFirefoxAddressDecode.sys.mjs').catch(() => ({ losslessDecodeDisplaySpec: text => text }));
const fn = name => { const i = source.indexOf(`  function ${name}(`); return i < 0 ? '' : source.slice(i, source.indexOf('\n  }\n', i) + 5); };
const START = 'chrome://userchrome/content/egdesk-start.html';
const { shown, real, normal } = new Function('AddressDecode', 'EGDESK_START_URI', `${['normalizeBrowserUri', 'browserVisibleAddress', 'browserRealAddress'].map(fn).join('\n')}
return { shown: browserVisibleAddress, normal: url => normalizeBrowserUri(url, { preserveFragment: true }), real: typeof browserRealAddress === 'function' ? browserRealAddress : text => text };`)(AddressDecode, START);

const HOST = 'https://ko.wikipedia.org';
const KOREAN = `${HOST}/wiki/%EA%B5%AD%EC%96%B4?q=%ED%95%9C%EA%B8%80#%EB%81%9D`;

test('Korean in the path, the query and the anchor is shown as Korean', () => {
  assert.equal(shown(KOREAN), `${HOST}/wiki/국어?q=한글#끝`);
  assert.equal(shown(START), '');
  assert.equal(shown('about:blank'), 'about:blank');
});

test('letters that cannot be seen or turn the reading direction stay encoded', () => {
  for (const code of [0x00ad, 0x061c, 0x202e, 0x200b, 0x2066, 0x3000]) {
    const hidden = encodeURIComponent(String.fromCodePoint(code));
    assert.equal(shown(`${HOST}/%EA%B0%80${hidden}%EB%82%98`), `${HOST}/가${hidden}나`, code.toString(16));
  }
});

test('an address in another encoding, or with an encoded separator, is not broken', () => {
  for (const url of [`${HOST}/%C7%D1%B1%DB`, `${HOST}/a%2Fb%3Fc`, `${HOST}/%252F`, `${HOST}/100%25`]) assert.equal(real(shown(url), url), url);
  assert.equal(shown(`${HOST}/%C7%D1%B1%DB`), `${HOST}/%C7%D1%B1%DB`);
});

// The field with its own listeners, over a small stand-in of an input.
function field(uri) {
  const from = source.indexOf("    urlInput.addEventListener('keydown', (ev) => {"), to = source.indexOf('    // Real resize establishes the page viewport', from);
  assert.ok(from > 0 && to > from);
  const on = {}, went = [];
  const urlInput = { value: shown(uri), selectionStart: 0, selectionEnd: 0, blur() {}, addEventListener: (type, handler) => { on[type] = handler; } };
  const env = { urlInput, card: {}, browserState: { uri }, browserVisibleAddress: shown, browserRealAddress: real, navigateBrowser: url => { went.push(url); return {}; },
    document: { execCommand: name => { if (name === 'delete') urlInput.value = urlInput.value.slice(0, urlInput.selectionStart) + urlInput.value.slice(urlInput.selectionEnd); } } };
  new Function(...Object.keys(env), source.slice(from, to))(...Object.values(env));
  const ev = extra => ({ preventDefault() { this.stopped = true; }, stopPropagation() {}, ...extra });
  return { urlInput, enter: () => { on.keydown(ev({ key: 'Enter' })); return went.at(-1); },
    copy: (type = 'copy', start = 0, end = urlInput.value.length) => {
      Object.assign(urlInput, { selectionStart: start, selectionEnd: end });
      let text = null;
      const copying = ev({ type, clipboardData: { setData: (kind, value) => { text = value; } } });
      on[type]?.(copying);
      return copying.stopped ? text : urlInput.value.slice(start, end); // left alone, the field copies the letters it shows
    } };
}

test('Enter on the address as it stands goes to the very same address', () => {
  for (const url of [KOREAN, `${HOST}/%ea%b0%80`, `${HOST}/a%20b`]) assert.equal(field(url).enter(), url);
});

test('after an edit Enter goes to the address that was meant, encoded as before', () => {
  const it = field(`${HOST}/wiki/%EA%B5%AD%EC%96%B4%20%EC%82%AC%EC%A0%84`);
  assert.equal(it.urlInput.value, `${HOST}/wiki/국어 사전`);
  it.urlInput.value += '2';
  assert.equal(normal(it.enter()), `${HOST}/wiki/%EA%B5%AD%EC%96%B4%20%EC%82%AC%EC%A0%842`);
  it.urlInput.value = '국어 사전';
  assert.equal(it.enter(), '국어 사전', 'words are still words to search for');
});

test('copying the address gives the real one, whole or from its start; a word inside it is copied as it reads', () => {
  const it = field(KOREAN);
  assert.equal(it.copy(), KOREAN);
  assert.equal(it.copy('copy', 0, `${HOST}/wiki/국`.length), `${HOST}/wiki/%EA%B5%AD`);
  const at = it.urlInput.value.indexOf('한글');
  assert.equal(it.copy('copy', at, at + 2), '한글');
  assert.equal(it.copy('cut'), KOREAN);
  assert.equal(it.urlInput.value, '', 'and a cut takes it out');
  const typed = field(KOREAN);
  typed.urlInput.value = '국어 사전';
  assert.equal(typed.copy(), '국어 사전');
});

test('the copied function is the one in this Firefox, letter for letter', { timeout: 60000 }, async t => {
  const ours = read('resources/EGDeskFirefoxAddressDecode.sys.mjs').match(/\nfunction losslessDecodeDisplaySpec[\s\S]*?\n\}\n/)[0];
  assert.match(read('resources/EGDeskFirefoxAddressDecode.sys.mjs'), /Mozilla Public\n \* License, v\. 2\.0/);
  try {
    const { value } = await withHeadlessGecko(async ({ send }) => {
      await send('Marionette:SetContext', { value: 'chrome' });
      return send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [], script: `const done = arguments[arguments.length - 1];
        fetch('chrome://browser/content/urlbar/UrlbarInputBase.mjs').then(it => it.text()).then(text => done([Services.appinfo.version, text]), error => done(['', String(error)]));` });
    }, { prefix: 'korean-address-', timeoutMs: 50000 });
    const [version, text] = value;
    if (parseInt(version, 10) !== 161) return t.skip(`Firefox ${version}: copy the function again`);
    assert.ok(text.includes(ours));
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});
