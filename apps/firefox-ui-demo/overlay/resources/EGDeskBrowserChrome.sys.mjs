// BRW-01 · UX-03: what the Browser window's own bar says and which keys it
// takes. Pure view model — the surface (eg-desk-surface.uc.js) owns the DOM.
//
// The security *kind* is a stable key ('secure' | 'insecure' | 'local' |
// 'internal' | 'site'); the Korean text and the icon are looked up from it, so
// no code compares display text.

import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';

export const BROWSER_LOADING_LABEL = COMMON_STATUS_COPY.loading;

const SECURITY_LABELS = Object.freeze({
  secure: '보안 연결',
  insecure: '보안되지 않음',
  local: '이 컴퓨터',
  internal: 'Firefox',
  site: '사이트',
});

const SECURITY_ICONS = Object.freeze({ secure: 'lock', insecure: 'alert', local: 'file', internal: 'browser', site: 'browser' });

/**
 * 'secure' | 'insecure' | 'local' | 'internal' | 'site' for an address. documentUrl: what the window shows, when known.
 * Firefox's own page about a failed load or a certificate it does not trust keeps the address: no connection was made to speak of.
 */
export function browserSecurityKind(url, documentUrl = '') {
  if (/^about:(?:neterror|certerror|httpsonlyerror|blocked)(?:[?#]|$)/i.test(String(documentUrl || ''))) return 'site';
  let protocol = '', hostname = '';
  try { ({ protocol, hostname } = new URL(String(url || ''))); } catch { return 'site'; }
  if (protocol === 'https:') return 'secure';
  // Like Firefox itself: nothing leaves this computer, so there is nothing to warn about.
  if (protocol === 'http:') return /^(?:127(?:\.\d+){3}|\[::1\]|(?:.+\.)?localhost)$/.test(hostname) ? 'local' : 'insecure';
  if (protocol === 'file:') return 'local';
  if (protocol === 'about:') return 'internal';
  return 'site';
}

export function browserSecurityLabel(kind) {
  return SECURITY_LABELS[kind] || SECURITY_LABELS.site;
}

export function browserSecurityIconName(kind) {
  return SECURITY_ICONS[kind] || SECURITY_ICONS.site;
}

/** The short status beside the page title. */
export function browserStatusText({ loading = false, security = 'site' } = {}) {
  return loading ? BROWSER_LOADING_LABEL : browserSecurityLabel(security);
}

/**
 * Name (aria-label), tooltip and off state of one toolbar button. A turned-off
 * button says why in its tooltip; its name stays the same.
 */
export function browserNavButtonState(action, { canGoBack = false, canGoForward = false, loading = false } = {}) {
  switch (action) {
    case 'back': return { label: '뒤로', title: canGoBack ? '뒤로' : '뒤로 갈 페이지 없음', disabled: !canGoBack };
    case 'forward': return { label: '앞으로', title: canGoForward ? '앞으로' : '앞으로 갈 페이지 없음', disabled: !canGoForward };
    case 'reload': return loading ? { label: '중지', title: '중지', disabled: false } : { label: '새로고침', title: '새로고침', disabled: false };
    case 'home': return { label: '홈', title: '홈', disabled: false };
    case 'duplicate': return { label: '복제', title: '복제', disabled: false };
    case 'menu': return { label: '더보기', title: '더보기', disabled: false };
    default: return null;
  }
}

/**
 * Name, tooltip and aria-keyshortcuts of the address field. The tooltip is the
 * one place the bar says which key reaches it (⌘L on macOS, Ctrl+L elsewhere).
 */
export function browserAddressFieldState({ isMac = false } = {}) {
  const label = '주소 또는 검색어';
  return {
    label,
    title: `${label} (${isMac ? '⌘L' : 'Ctrl+L'})`,
    ariaKeyShortcuts: isMac ? 'Meta+L' : 'Control+L',
  };
}

/**
 * 'focus-address' (⌘/Ctrl+L) | 'new-browser' (⌘/Ctrl+T) | null.
 * Only the platform accelerator alone counts, and only while the active Desk
 * window is a Browser that holds the focus — every other case leaves the key
 * to whoever had it (a terminal's Ctrl+L, a text field, Firefox itself).
 * A held key (event.repeat) is still claimed: the caller keeps the repeats from
 * Firefox and acts only on the first press.
 */
export function browserShortcutIntent(event, {
  isMac = false, activeIsBrowser = false, focusInActiveBrowser = false, canOpenWindow = true,
} = {}) {
  if (!event || !activeIsBrowser || !focusInActiveBrowser) return null;
  const accelerator = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!accelerator || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229) return null;
  const letter = String(event.key || '').toLowerCase();
  if (event.code === 'KeyL' || letter === 'l') return 'focus-address';
  // A maximized window covers the Desk: a new window would open unseen behind it.
  if (event.code === 'KeyT' || letter === 't') return canOpenWindow ? 'new-browser' : null;
  return null;
}
