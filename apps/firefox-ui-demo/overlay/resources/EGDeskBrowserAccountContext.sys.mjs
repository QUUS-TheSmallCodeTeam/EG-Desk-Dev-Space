// BRW-02: which account context a Browser card runs in, and the remembered
// per-site default ("이 사이트는 항상 이 계정으로"). Pure view model and store
// rules only. A context is a Firefox container; its name never proves a site
// login, and nothing here copies cookies, secrets or credentials.

export const SITE_DEFAULTS_PREF = 'egdesk.browser.site-account-defaults.v1';
export const SITE_DEFAULT_MODES = Object.freeze(['ask', 'always']);
export const MAX_SITE_DEFAULTS = 500;
export const DEFAULT_CONTEXT_LABEL = '기본 환경';
export const BROWSER_ENVIRONMENT_NOTE = '분리 환경 이름입니다. 사이트 로그인 여부는 별도로 확인해야 합니다.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE_KEY = /^(?=.{1,253}$)[a-z0-9.\-[\]:]+$/;
const HOST_LABEL_SITE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function isValidSiteKey(site) {
  if (typeof site !== 'string' || !SITE_KEY.test(site)) return false;
  if (site.startsWith('[')) {
    if (!site.endsWith(']')) return false;
    try {
      const parsed = new URL(`http://${site}`);
      return parsed.hostname.startsWith('[') && !parsed.port;
    } catch {
      return false;
    }
  }
  return HOST_LABEL_SITE.test(site);
}

function setOwnSite(sites, site, entry) {
  Object.defineProperty(sites, site, { value: entry, enumerable: true, writable: true, configurable: true });
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toKeyLookup(usableKeys) {
  if (Object.prototype.toString.call(usableKeys) === '[object Set]' || Array.isArray(usableKeys)) {
    return new Set(usableKeys);
  }
  return typeof usableKeys?.has === 'function' ? usableKeys : new Set();
}

function validUserContextId(value) {
  return Number.isSafeInteger(value) && value >= 0 && value < 0xffffffff;
}

function cleanName(value, fallback) {
  const name = typeof value === 'string'
    ? value.toWellFormed()
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g, ' ')
      .trim().slice(0, 100).toWellFormed().trim()
    : '';
  return name || fallback;
}

/**
 * The site a default applies to: the registrable domain (eTLD+1) of an
 * http(s) URL. `baseDomain(host)` is Services.eTLD.getBaseDomainFromHost in
 * Firefox; when it throws (IP address, single label) the host itself is used.
 */
export function siteKeyForUrl(url, baseDomain = null) {
  if (typeof url !== 'string' || url.length > 4096 || /[\u0000-\u0020\u007f]/.test(url)) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || !isValidSiteKey(host)) return null;
  let site = host;
  if (typeof baseDomain === 'function') {
    try {
      const base = baseDomain(host);
      const lower = typeof base === 'string' ? base.toLowerCase() : '';
      if (lower && isValidSiteKey(lower) && (host === lower || host.endsWith(`.${lower}`))) site = lower;
    } catch { /* IP address or a host without a public suffix keeps its host */ }
  }
  return isValidSiteKey(site) ? site : null;
}

function validContextRef(value) {
  if (value?.kind === 'default') return { kind: 'default' };
  if (value?.kind === 'container' && UUID.test(value.browserIdentityKey || '')) {
    return { kind: 'container', browserIdentityKey: value.browserIdentityKey.toLowerCase() };
  }
  return null;
}

/**
 * Validate a stored map. Only 'always' entries are kept: a missing site means
 * 'ask'. A map from another profile scope is dropped as a whole, because a
 * browserIdentityKey only means something in the profile that minted it.
 */
export function normalizeSiteDefaults(raw, options = {}) {
  const { profileScopeId } = isPlainObject(options) ? options : {};
  const scope = UUID.test(profileScopeId || '') ? profileScopeId.toLowerCase() : null;
  const empty = { version: 1, profileScopeId: scope, sites: {} };
  let value = raw;
  if (typeof value === 'string') {
    if (!value || value.length > 256 * 1024) return empty;
    try { value = JSON.parse(value); } catch { return empty; }
  }
  if (!scope || !isPlainObject(value) || value.version !== 1 ||
      String(value.profileScopeId || '').toLowerCase() !== scope ||
      !isPlainObject(value.sites)) return empty;
  const sites = {};
  for (const [site, entry] of Object.entries(value.sites)) {
    if (Object.keys(sites).length >= MAX_SITE_DEFAULTS) break;
    if (!isValidSiteKey(site) || entry?.mode !== 'always') continue;
    const context = validContextRef(entry.context);
    if (context) setOwnSite(sites, site, { mode: 'always', context });
  }
  return { version: 1, profileScopeId: scope, sites };
}

/** Return a new store with the choice for one site; 'ask' removes the entry. */
export function setSiteDefault(store, siteKey, choice) {
  if (typeof store?.profileScopeId !== 'string' || !store.profileScopeId || !isValidSiteKey(siteKey)) {
    throw new TypeError('A valid site and store are required');
  }
  const sites = {};
  if (isPlainObject(store.sites)) {
    for (const [site, entry] of Object.entries(store.sites)) {
      if (!isValidSiteKey(site) || entry?.mode !== 'always') continue;
      const ctx = validContextRef(entry.context);
      if (ctx) setOwnSite(sites, site, { mode: 'always', context: ctx });
    }
  }
  if (choice?.mode === 'ask') delete sites[siteKey];
  else if (choice?.mode === 'always') {
    const context = validContextRef(choice.context);
    if (!context) throw new TypeError('A valid account context is required');
    if (!Object.hasOwn(sites, siteKey) && Object.keys(sites).length >= MAX_SITE_DEFAULTS) {
      throw new RangeError('Too many remembered sites');
    }
    setOwnSite(sites, siteKey, { mode: 'always', context });
  } else throw new TypeError('Unknown site default mode');
  return { version: 1, profileScopeId: store.profileScopeId, sites };
}

/** Drop entries that point to a context which no longer exists. */
export function pruneSiteDefaults(store, usableKeys) {
  const keys = toKeyLookup(usableKeys);
  const sites = {};
  if (isPlainObject(store?.sites)) {
    for (const [site, entry] of Object.entries(store.sites)) {
      if (!isValidSiteKey(site) || entry?.mode !== 'always') continue;
      const context = validContextRef(entry.context);
      if (!context) continue;
      if (context.kind === 'default' || keys.has(context.browserIdentityKey)) {
        setOwnSite(sites, site, { mode: 'always', context });
      }
    }
  }
  return { version: 1, profileScopeId: typeof store?.profileScopeId === 'string' ? store.profileScopeId : null, sites };
}

/**
 * What to open a site with. {mode:'ask'} keeps today's behavior (the default
 * context, switchable on the card). A remembered container that is gone is
 * reported, never silently swapped for a different container.
 */
export function resolveSiteDefault(store, url, options = {}) {
  const { baseDomain = null, usableKeys = new Set() } = isPlainObject(options) ? options : {};
  const site = siteKeyForUrl(url, baseDomain);
  const storeSites = store?.sites;
  const entry = site && isPlainObject(storeSites) && Object.hasOwn(storeSites, site)
    ? storeSites[site] : null;
  const context = entry?.mode === 'always' ? validContextRef(entry.context) : null;
  if (!context) return { mode: 'ask', site };
  if (context.kind === 'default') return { mode: 'always', site, context: { kind: 'default' } };
  const keys = toKeyLookup(usableKeys);
  if (!keys.has(context.browserIdentityKey)) {
    return { mode: 'ask', site, reason: 'context-unavailable' };
  }
  return { mode: 'always', site, context: { kind: 'container', browserIdentityKey: context.browserIdentityKey } };
}

/**
 * Picker rows for one card. `contexts` are what the card may switch to:
 * [{kind:'default'} | {kind:'container', userContextId, browserIdentityKey?, name}].
 */
export function accountPickerModel(options = {}) {
  const { currentUserContextId = 0, contexts = [], url = '', baseDomain = null, store = null } = isPlainObject(options) ? options : {};
  const rows = [{ id: 'context:0', kind: 'default', userContextId: 0, label: DEFAULT_CONTEXT_LABEL,
    browserIdentityKey: null }];
  const seen = new Set([0]);
  for (const item of Array.isArray(contexts) ? contexts : []) {
    if (item?.kind !== 'container' || !validUserContextId(item.userContextId) || item.userContextId === 0 ||
        seen.has(item.userContextId)) continue;
    seen.add(item.userContextId);
    rows.push({ id: `context:${item.userContextId}`, kind: 'container', userContextId: item.userContextId,
      label: cleanName(item.name, `분리 환경 ${item.userContextId}`),
      browserIdentityKey: UUID.test(item.browserIdentityKey || '') ? item.browserIdentityKey.toLowerCase() : null });
  }
  const current = rows.find(row => row.userContextId === currentUserContextId) || null;
  const site = siteKeyForUrl(url, baseDomain);
  const storeSites = store?.sites;
  const rawEntry = site && isPlainObject(storeSites) && Object.hasOwn(storeSites, site)
    ? storeSites[site] : null;
  const entryContext = rawEntry?.mode === 'always' ? validContextRef(rawEntry.context) : null;
  const entry = entryContext ? { mode: 'always', context: entryContext } : null;
  const remembered = entry
    ? rows.find(row => entry.context.kind === 'default' ? row.kind === 'default'
      : row.browserIdentityKey === entry.context.browserIdentityKey) || null
    : null;
  const items = rows.map(row => ({ ...row, checked: row === current, remembered: row === remembered }));
  const currentLabel = current ? current.label : '확인할 수 없는 환경';
  const rememberable = !!site && !!current && (current.kind === 'default' || !!current.browserIdentityKey);
  return {
    currentLabel,
    summary: current?.kind === 'default' ? '분리 환경: 기본' : `분리 환경: ${currentLabel}`,
    note: BROWSER_ENVIRONMENT_NOTE,
    site,
    items,
    siteDefault: entry ? 'always' : 'ask',
    rememberedLabel: remembered?.label || null,
    remember: rememberable ? {
      checked: !!entry && remembered === current,
      label: `${site}은(는) 항상 '${currentLabel}'로 열기`,
    } : null,
  };
}

/**
 * Decide how a switch proceeds. The card is reopened in place (same frame,
 * same Board membership, current URL). An unknown or entered form asks first.
 */
export function planAccountSwitch(options = {}) {
  const { currentUserContextId, targetUserContextId, url, formState } = isPlainObject(options) ? options : {};
  if (!validUserContextId(targetUserContextId) || !validUserContextId(currentUserContextId)) {
    return { action: 'blocked', reason: 'invalid-context' };
  }
  if (currentUserContextId === targetUserContextId) return { action: 'unchanged' };
  if (siteKeyForUrl(url) === null) return { action: 'blocked', reason: 'unsupported-url',
    message: '웹 페이지(http/https)에서만 분리 환경을 바꿀 수 있습니다.' };
  if (formState === 'clean') return { action: 'reopen' };
  return {
    action: 'confirm',
    reason: formState === 'entered' ? 'entered-form' : 'form-unknown',
    message: formState === 'entered'
      ? '이 페이지에 저장하지 않은 입력이 있습니다. 다른 분리 환경으로 다시 열면 입력한 내용이 사라집니다. 계속할까요?'
      : '이 페이지에 입력한 내용이 있다면 다른 분리 환경으로 다시 열 때 사라집니다. 계속할까요?',
  };
}
