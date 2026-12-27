// The last few pages of a web card, kept with its record so that back and forward work after a restart: the addresses, the titles and their order.
// What was sent to a page or typed into it is never read here. Firefox's own session code makes the list again (SessionHistory.sys.mjs).

export const MAX_RECENT_PAGES = 10;
const PAGES_AHEAD = 2;            // of those, at most this many the person went back from
const MAX_ADDRESS = 2048;
const MAX_TITLE = 200;
const MAX_TOTAL = 8000;           // characters of one list: a Desk of many cards must stay easy to save

const SECRET_NAME = /(?:^|[_.-])(?:token|ticket|password|passwd|pwd|secret|otp|assertion|samlresponse|samlrequest|verifier|nonce|apikey|jwt)$|(?:Token|Ticket|Secret|Password)$|^(?:api_key|session_state|code_challenge)$/;
const SIGNIN_PATH = /(?:^|[/_.-])(?:oauth2?|openid|oidc|saml2?|sso|auth|authorize|login|log-in|signin|sign-in|callback|verify|confirm|activate|invite|reset|magic(?:-?link)?)(?:$|[/_.-])/i;

// A title written into an address: words with hyphens between them, at most one number of the article's own among them. A key is not made of words.
const isTitle = part => {
  const pieces = part.split(/[-_]+/).filter(Boolean), odd = pieces.filter(piece => !/^(?:[A-Za-z]{1,20}|\d{1,8}|[A-Za-z]+\d{1,4}|\d{1,4}[A-Za-z]{1,10})$/.test(piece));
  return pieces.filter(piece => /^[A-Z]?[a-z]+$/.test(piece)).length >= 3 && (!odd.length || odd.length === 1 && odd[0].length <= 12);
};

/** An address that signs someone in, once: an authorization answer, a token, a ticket. Such a page is not one to go back to. */
export function oneTimeAddress(value, base = undefined) {
  try {
    const url = new URL(value, base), hash = url.hash.slice(1), routes = hash.includes('?') ? [hash, hash.slice(hash.indexOf('?') + 1)] : [hash];
    const given = [...url.searchParams, ...routes.flatMap(route => [...new URLSearchParams(route)])].filter(([, text]) => text);
    const names = new Set(given.map(([name]) => name.toLowerCase()));
    const signin = SIGNIN_PATH.test(url.pathname + url.hash.split('?')[0]);
    if (given.some(([name]) => SECRET_NAME.test(name) || SECRET_NAME.test(name.toLowerCase()))) return true;
    if (names.has('redirect_uri') && (names.has('client_id') || names.has('response_type'))) return true;
    if (signin && url.pathname.split('/').some(part => /^[\w-]{20,}$/.test(part) && /\d/.test(part) && !isTitle(part))) return true;
    // "code" alone also names a stock or a product, so it counts with its "state", on a sign-in path or when it is as long as a real one.
    if (given.some(([name, text]) => name.toLowerCase() === 'code' && (names.has('state') || names.has('iss') || text.length >= 16 || signin))) return true;
    // An address inside this one (next=, continue=) counts as well.
    return base === undefined && given.some(([, text]) => /^(?:https?:\/)?\/.*[?#]/i.test(text) && oneTimeAddress(text, url));
  } catch { return true; }
}

const webAddress = value => {
  if (typeof value !== 'string' || !value || value.length > MAX_ADDRESS) return false;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
};
const size = page => page.uri.length + page.title.length;
const total = pages => pages.reduce((sum, page) => sum + size(page), 0);

/** kept: the nsISHistory of the card. current: the address the record holds. allowed(address): false for one that must not be saved. */
export function collectRecentPages(kept, { current = '', allowed = () => true } = {}) {
  try {
    const may = uri => webAddress(uri) && !oneTimeAddress(uri) && allowed(uri);
    if (!may(current) || !(kept?.count > 0)) return null;
    const list = [], inView = kept.requestedIndex >= 0 ? kept.requestedIndex : kept.index;
    let at = -1;
    for (let index = 0; index < kept.count; index += 1) {
      const entry = kept.getEntryAtIndex(index), uri = entry.URI.spec, here = index === inView;
      // The answer to a sent form is not the page at that address, so there is no way back to it.
      const stays = may(uri) && (here || !(entry.hasPostData === true || entry.postData));
      if (stays && list.at(-1)?.uri !== uri) list.push({ uri, title: String(entry.title || '').slice(0, MAX_TITLE).toWellFormed() });
      if (here) at = list.length - 1;
    }
    // Saved while the next page is still on its way: it comes after the one in view.
    if (list[at]?.uri !== current) { list.splice(at + 1, Infinity, { uri: current, title: '' }); at += 1; }
    const end = Math.min(list.length, Math.max(at + 1 + PAGES_AHEAD, MAX_RECENT_PAGES)), start = Math.max(0, end - MAX_RECENT_PAGES);
    const pages = list.slice(start, end);
    at -= start;
    while (total(pages) > MAX_TOTAL && pages.length > 1) { if (at > 0) { pages.shift(); at -= 1; } else pages.pop(); }
    return pages.length > 1 ? { at, pages } : null;
  } catch { return null; }
}

/** A saved list as it may be used, or null, and the card then opens its one address: a broken or too long list, or one for another page. */
export function readRecentPages(saved, { current = '', allowed = () => true } = {}) {
  try {
    if (!Array.isArray(saved?.pages) || saved.pages.length > MAX_RECENT_PAGES || !Number.isInteger(saved.at) || saved.pages[saved.at]?.uri !== current) return null;
    if (!saved.pages.every(page => webAddress(page?.uri) && typeof page.title === 'string' && page.title.length <= MAX_TITLE) || total(saved.pages) > MAX_TOTAL) return null;
    const pages = [];
    let at = -1;
    for (const [index, { uri, title }] of saved.pages.entries()) {
      if (oneTimeAddress(uri) || !allowed(uri)) continue;
      if (index === saved.at) at = pages.length;
      pages.push({ uri, title });
    }
    return at < 0 || pages.length < 2 ? null : { at, pages };
  } catch { return null; }
}

/** Puts the list into a <browser> that has loaded nothing yet (made with nodefaultsrc: its own empty page would take the place of the page after this one) and loads its current page. False when Firefox did not take it: the caller loads the address. */
export function restoreRecentPages(browser, { at, pages }, importModule = uri => ChromeUtils.importESModule(uri)) {
  try {
    const kept = browser.browsingContext?.sessionHistory;
    if (!kept) return false;
    const { SessionHistory } = importModule('resource://gre/modules/sessionstore/SessionHistory.sys.mjs');
    const { E10SUtils } = importModule('resource://gre/modules/E10SUtils.sys.mjs');
    // The same principal a card's own address is loaded with; only web addresses come this far.
    const entries = pages.map(({ uri, title }) => ({ url: uri, title, triggeringPrincipal_base64: E10SUtils.SERIALIZED_SYSTEMPRINCIPAL }));
    SessionHistory.restoreFromParent(kept, { entries, index: at + 1 });
    if (kept.count !== pages.length || kept.index !== at) { if (kept.count > 0) kept.purgeHistory(kept.count); return false; }
    kept.reloadCurrentEntry();
    return true;
  } catch { return false; }
}

const SIGNIN_VALUES = new Set(['accesstoken', 'idtoken', 'idtokenhint', 'refreshtoken', 'oauthverifier', 'samlresponse']);
const plainName = name => name.replace(/^\//, '').replace(/[_-]/g, '').toLowerCase();

/** PO-2024-118, AB1234: a few letters, then only digits. A sign-in code mixes the two all the way through. */
const THING_NUMBER = /^(?=.{1,15}$)[A-Za-z]{1,6}(?:[-_]?\d+)+$/;

/** The address of a page as a record keeps it: without the values after ? or # that surely sign someone in. The path and every other value stay letter for letter,
 *  and an address without such a value comes back as it was. "code" goes only with its "state", and not when it is a plain number, a word or an order or product number, which names a thing. */
export function withoutSigninValues(value) {
  try {
    if (!/^https?:$/.test(new URL(value).protocol)) return value;
    const clean = (text, mark) => {
      const pairs = text.split('&').map(pair => ({ pair, name: '', given: '', ...([...new URLSearchParams(pair)].map(([name, given]) => ({ name: plainName(name), given }))[0]) }));
      const has = name => pairs.some(it => it.name === name && it.given);
      const answer = has('state') && pairs.some(it => it.name === 'code' && it.given.length >= 6 && !/^\d+$/.test(it.given) && !/^[A-Za-z]{1,15}$/.test(it.given) && !THING_NUMBER.test(it.given));
      const kept = pairs.filter(it => !it.given || !SIGNIN_VALUES.has(it.name) && !(it.name === 'oauthtoken' && has('oauthverifier')) && !(answer && ['code', 'state', 'sessionstate'].includes(it.name)));
      return kept.length === pairs.length ? mark + text : kept.length ? mark + kept.map(it => it.pair).join('&') : '';
    };
    const at = value.indexOf('#'), page = at < 0 ? value : value.slice(0, at), hash = at < 0 ? null : value.slice(at + 1);
    const cleanFrom = (text, from) => (from < 0 ? text : text.slice(0, from) + clean(text.slice(from + 1), '?'));
    return cleanFrom(page, page.indexOf('?')) + (hash === null ? '' : /^[^=]*\?/.test(hash) ? `#${cleanFrom(hash, hash.indexOf('?'))}` : clean(hash, '#'));
  } catch { return value; }
}
