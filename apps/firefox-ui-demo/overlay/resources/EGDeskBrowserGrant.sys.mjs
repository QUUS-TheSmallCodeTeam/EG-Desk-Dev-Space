// BRW-11 (D-B3), BRW-05 (D-B1) and BRW-07 (D-B2): the standing interaction grant
// one Browser Card holds for one conversation, the sites that conversation may
// open, and the rule every Agent navigation (tool argument, link, redirect,
// history move, new Card) is judged by. Pure: no Services and no DOM. The
// caller passes siteForHost (Services.eTLD.getBaseDomainFromHost) and a clock.
// Mirrors helper/egdesk-browser-url-policy.mjs for the helper's copy of the
// rule; the helper's policy object is produced here by browserNavigationPolicy.

// D-B3 says "idle" without a number; 30 minutes without a run using the grant.
export const BROWSER_GRANT_IDLE_MS = 30 * 60 * 1000;
export const BROWSER_GRANT_REASONS = Object.freeze(['valid', 'card-changed', 'account-changed', 'site-changed',
  'idle', 'revoked', 'card-closed', 'held']);
export const BROWSER_GRANT_NAVIGATION_REASONS = Object.freeze(['same-site', 'allowed-site', 'outside-site',
  'insecure-downgrade', 'scheme-not-web', 'credentials-in-url', 'invalid-url', 'no-base']);
const CARD_FIELDS = Object.freeze(['cardEpoch', 'profileId', 'userContextId']);
const ACCOUNT_FIELDS = Object.freeze(['accountId', 'engineAccountKey', 'authorityEpoch']);
const WEB = new Set(['http:', 'https:']);
const VALID_HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function webUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\u0000- \u007f]/.test(value)) return null;
  try { const url = new URL(value); return WEB.has(url.protocol) ? url : null; } catch { return null; }
}
function canonicalHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/\.$/, '');
}
function isValidHost(host) {
  if (typeof host !== 'string' || !host || host.length > 253 || /[\u0000- \u007f*/\\]/.test(host)) return false;
  if (host.startsWith('[')) {
    if (!host.endsWith(']')) return false;
    try {
      const parsed = new URL(`http://${host}`);
      return parsed.hostname.startsWith('[') && !parsed.port;
    } catch {
      return false;
    }
  }
  return VALID_HOST_RE.test(host);
}
// L6 a1 (D25): the Card's set of a conversation's allowed sites is made in the browser window, another
// global than this module (ChromeUtils.importESModule gives it its own), where `instanceof Set` is false
// (EGDeskViewportExtras.sys.mjs has the same note for a Map): every allowed site used to read as none.
// A Set from any global, or an array, is read by its entries; anything else is no sites.
function siteSet(sites) {
  if (Array.isArray(sites) || Object.prototype.toString.call(sites) === '[object Set]') return new Set(sites);
  return new Set();
}
// An allowed address without a registrable domain may be kept with the number the question showed ('192.168.0.7:5000'): -> its host, or null.
const isExactHost = host => isValidHost(host) && (host.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(host) || !host.includes('.'));
function hostOfNumbered(site) {
  const [, host] = /^(\[[^\]]+\]|[^:]+):\d{1,5}$/.exec(String(site).toLowerCase()) || [];
  return host && isExactHost(host) ? host : null;
}
// Registrable domain of a host, or null for an IP, single-label or unknown
// host (then the exact origin is the site). A failing lookup means null.
function siteWith(siteForHost, hostname) {
  const host = canonicalHost(hostname);
  if (!isValidHost(host) || host.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(host) || !host.includes('.')) return null;
  if (typeof siteForHost !== 'function') return null;
  try {
    const site = siteForHost(host);
    if (typeof site !== 'string' || !site) return null;
    const lower = site.toLowerCase();
    if (!isValidHost(lower) || !lower.includes('.')) return null;
    return host === lower || host.endsWith(`.${lower}`) ? lower : null;
  } catch { return null; }
}

// The "site" of a page for grant and allow-list purposes: its registrable
// domain, else its exact origin. null when the address is not http(s).
export function browserGrantSite(url, siteForHost) {
  const parsed = webUrl(url);
  if (!parsed || parsed.username || parsed.password) return null;
  const host = canonicalHost(parsed.hostname);
  if (!isValidHost(host)) return null;
  return siteWith(siteForHost, host) || parsed.origin;
}

// A site is a registrable domain whatever the port, and another port may be another program (on the person's own computer it usually is one).
export function browserGrantSamePort(left, right) {
  const one = webUrl(left), other = webUrl(right);
  return !!one && !!other && one.port === other.port;
}
// An address a grant was made for, where the page itself cannot be read.
export function browserGrantAddress(grant) {
  const site = String(grant?.site || '');
  return /^https?:\/\//.test(site) ? site : `http${grant?.secure ? 's' : ''}://${site}${grant?.port ? `:${grant.port}` : ''}`;
}

// Allow patterns the helper's url policy understands for one allowed site.
export function browserSitePatterns(site) {
  if (typeof site !== 'string' || !site || site.length > 2048 || /[\u0000- \u007f]/.test(site)) return [];
  if (/^https?:\/\//i.test(site)) {
    const parsed = webUrl(site);
    if (!parsed || parsed.username || parsed.password) return [];
    const host = canonicalHost(parsed.hostname);
    return isValidHost(host) ? [host] : [];
  }
  const host = hostOfNumbered(site) || canonicalHost(site);
  if (!isValidHost(host)) return [];
  // An IP or single-label host is one exact host; a domain covers its subdomains.
  return isExactHost(host) ? [host] : [host, `*.${host}`];
}

// The helper's navigation policy for one conversation (D-B1: same site plus
// the sites the person allowed in this conversation).
export function browserNavigationPolicy(sites) {
  const allow = [];
  for (const site of siteSet(sites)) {
    for (const pattern of browserSitePatterns(site)) if (!allow.includes(pattern)) allow.push(pattern);
  }
  return { scope: 'same-site', allow, block: [], allowDowngrade: false };
}

// One rule for every layer: is toUrl reachable from fromUrl in a conversation
// that allowed `sites`? Fail closed: anything unreadable is blocked.
// -> { allowed, reason, host }
export function browserGrantNavigation(toUrl, fromUrl, sites, siteForHost) {
  const decide = (allowed, reason, host = null) => ({ allowed, reason, host });
  if (typeof toUrl !== 'string' || !toUrl) return decide(false, 'invalid-url');
  let scheme = null;
  try { scheme = new URL(toUrl).protocol; } catch { return decide(false, 'invalid-url'); }
  if (!WEB.has(scheme)) return decide(false, 'scheme-not-web');
  const to = webUrl(toUrl);
  if (!to) return decide(false, 'invalid-url');
  const host = canonicalHost(to.hostname);
  if (to.username || to.password) return decide(false, 'credentials-in-url', host);
  const from = webUrl(fromUrl);
  if (from && from.protocol === 'https:' && to.protocol === 'http:') return decide(false, 'insecure-downgrade', host);
  const toSite = siteWith(siteForHost, to.hostname);
  if (from) {
    const fromSite = siteWith(siteForHost, from.hostname);
    const same = fromSite && toSite ? fromSite === toSite : from.origin === to.origin;
    if (same) return decide(true, 'same-site', host);
  }
  const allowed = siteSet(sites);
  if (allowed.has(toSite || to.origin) || allowed.has(host) || (!toSite && to.port && allowed.has(`${host}:${to.port}`))) return decide(true, 'allowed-site', host);
  return decide(false, from ? 'outside-site' : 'no-base', host);
}

// Whether a Card's standing grant still holds against the Card's live binding
// (D-B3: Card, account or site change, pause/hold, revocation, idle end it).
// `current` is the Card's toolBinding() with its live url; null means closed.
// -> { valid, reason }
export function browserGrantState(grant, current, options = {}) {
  try {
    const { now = Date.now(), idleMs = BROWSER_GRANT_IDLE_MS, sites = null, siteForHost = null, held = false } =
      options && typeof options === 'object' ? options : {};
    if (!grant || typeof grant !== 'object' || Array.isArray(grant)) return { valid: false, reason: 'revoked' };
    if (grant.revoked) return { valid: false, reason: 'revoked' };
    if (!current || typeof current !== 'object' || Array.isArray(current)) return { valid: false, reason: 'card-closed' };
    if (held) return { valid: false, reason: 'held' };
    if (CARD_FIELDS.some(field => !Object.hasOwn(grant, field) || grant[field] === undefined || !Object.hasOwn(current, field) || grant[field] !== current[field])) {
      return { valid: false, reason: 'card-changed' };
    }
    if (ACCOUNT_FIELDS.some(field => !Object.hasOwn(grant, field) || grant[field] === undefined || !Object.hasOwn(current, field) || grant[field] !== current[field])) {
      return { valid: false, reason: 'account-changed' };
    }
    const lastUsedAt = grant.lastUsedAt !== undefined ? grant.lastUsedAt : grant.grantedAt;
    const elapsed = now - lastUsedAt;
    if (!Number.isFinite(now) || now < 0 || !Number.isFinite(idleMs) || idleMs < 0 ||
        !Number.isFinite(lastUsedAt) || lastUsedAt < 0 || !Number.isFinite(elapsed) ||
        elapsed > idleMs || -elapsed > idleMs) {
      return { valid: false, reason: 'idle' };
    }
    // The Card may sit on its granted site or on a site this conversation allowed;
    // a person steering it elsewhere ends the grant (D-B3 site change). So does http after a grant made on https, on any site, and another port:
    // the question about an allowed site names no port, so its yes is for the usual one. An address without a registrable domain (in the company, on this
    // computer) is asked with its number, and its yes is for that very address.
    if (typeof grant.site !== 'string' || !grant.site) return { valid: false, reason: 'site-changed' };
    const site = browserGrantSite(current.url, siteForHost), url = webUrl(current.url);
    const exact = site === url?.origin;
    const home = site === grant.site && (exact || url.port === (grant.port || ''));
    const allowed = siteSet(sites), host = exact && canonicalHost(url.hostname);
    if (!site || (!home && !(allowed.has(site) && (exact || !url.port)) && !(exact && allowed.has(url.port ? `${host}:${url.port}` : host))) || (grant.secure && url.protocol === 'http:')) return { valid: false, reason: 'site-changed' };
    return { valid: true, reason: 'valid' };
  } catch {
    return { valid: false, reason: 'revoked' };
  }
}

// The record kept per (conversation, Card) when a person grants interaction, or
// when the Agent opens a Card inside the grant (D-B2 inheritance, same run).
export function browserGrantRecord(options = {}) {
  try {
    const { clientThreadId, localThreadId, cardId, current, permission = 'interact',
      now = Date.now(), siteForHost = null, openedByAgent = false, openedFrom = null, sourceId = null } =
      options && typeof options === 'object' ? options : {};
    if (typeof clientThreadId !== 'string' || !clientThreadId || typeof cardId !== 'string' || !cardId ||
        !current || typeof current !== 'object' || Array.isArray(current) ||
        !['observe', 'interact'].includes(permission) || !Number.isFinite(now) || now < 0) return null;
    if (CARD_FIELDS.some(field => current[field] === undefined) || ACCOUNT_FIELDS.some(field => current[field] === undefined)) {
      return null;
    }
    const site = browserGrantSite(current.url, siteForHost);
    if (!site) return null;
    const { protocol, port } = webUrl(current.url);
    return {
      clientThreadId, localThreadId: localThreadId ?? null, cardId, permission, site, secure: protocol === 'https:', port,
      cardEpoch: current.cardEpoch, profileId: current.profileId, userContextId: current.userContextId,
      accountId: current.accountId, engineAccountKey: current.engineAccountKey, authorityEpoch: current.authorityEpoch,
      grantedAt: now, lastUsedAt: now, revoked: false,
      openedByAgent: openedByAgent === true, openedFrom: typeof openedFrom === 'string' ? openedFrom : null,
      sourceId: typeof sourceId === 'string' ? sourceId : null,
    };
  } catch {
    return null;
  }
}
