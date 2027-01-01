// EGDeskCardMinimize: Square Desktop Iconification metadata, lossless geometry
// snapshot, and lightweight DOM tile helper for collapsed canvas cards.
// Pure ES module: cross-realm safe, no innerHTML, no DOM globals required for pure helpers.

export const MINIMIZED_TILE_SIZE_PX = 96;
export const MINIMIZED_TILE_MAX_TITLE_CHARS = 34;
export const MINIMIZED_TILE_CLASS = 'egd-minimized-tile';
export const MINIMIZED_RESTORE_DATA_ATTR = 'data-egd-restore-geometry';

export const MINIMIZED_CARD_KINDS = Object.freeze({
  browser: Object.freeze({ iconName: 'browser', kindLabel: '웹 페이지', fallbackTitle: '웹 페이지' }),
  chat: Object.freeze({ iconName: 'chat', kindLabel: '대화', fallbackTitle: 'Agent 대화' }),
  file: Object.freeze({ iconName: 'file', kindLabel: '파일', fallbackTitle: '문서 파일' }),
  memo: Object.freeze({ iconName: 'note', kindLabel: '메모', fallbackTitle: '빠른 메모' }),
  terminal: Object.freeze({ iconName: 'terminal', kindLabel: '터미널', fallbackTitle: '터미널' }),
  ontology: Object.freeze({ iconName: 'ontology', kindLabel: '기억 지도', fallbackTitle: '기억 지도' }),
  brief: Object.freeze({ iconName: 'brief', kindLabel: '브리프', fallbackTitle: '비주얼 브리프' }),
  widget: Object.freeze({ iconName: 'square', kindLabel: '위젯', fallbackTitle: '시각 위젯' }),
  settings: Object.freeze({ iconName: 'settings', kindLabel: '설정', fallbackTitle: '환경 설정' }),
  result: Object.freeze({ iconName: 'result', kindLabel: '결과', fallbackTitle: '작업 결과' }),
  card: Object.freeze({ iconName: 'square', kindLabel: '카드', fallbackTitle: '작업 카드' }),
});

export const MINIMIZED_TILE_COPY = Object.freeze({
  protectedMemo: '보호된 메모',
  expandButton: '펼치기',
  closeButton: '닫기',
  expandHintSuffix: '펼치기 (더블클릭)',
});

const GENERIC_TITLES = new Set([
  '브라우저',
  '브라우저 카드',
  '웹 브라우저',
  '새 탭',
  '새 브라우저',
  'browser',
  'browser card',
  'new tab',
  'about:blank',
  'untitled',
  '파일 카드',
  '메모 카드',
  '터미널 카드',
  '대화 카드',
  '설정 카드',
  '카드',
]);

const SAFE_FAVICON_PROTOCOL_RE = /^(?:https?:|data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);|chrome:|moz-icon:|page-icon:)/i;
const PEM_PRIVATE_KEY_RE = /-----BEGIN[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE KEY-----/i;
const PEM_BLOCK_RE = /-----BEGIN[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE KEY-----[\s\S]*?(?:-----END[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE KEY-----|$)/gi;
const SECRET_KEY_NAME_RE = /(?:PASS(?:WORD|WD)?|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH)/i;
const SECRET_KEY_ASSIGN_RE = /\b([A-Za-z0-9_]+)([ \t]*[=:][ \t]*)/g;
const SECRET_VALUE_STICKY_RE = /"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]+/y;
const BEARER_TOKEN_RE = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const HIGH_ENTROPY_PREFIX_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])/gi;
const KO_SECRET_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀\s*번호|패스워드|비번|암호(?!화)|시크릿(?:\s*키)?|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|비밀\s*키|보안\s*키)([ \t]*[:=][ \t]*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;]+)/giu;
const MIN_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const MIN_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const NON_FINITE_CSS_NUM_RE = /^(?:[+-]?(?:NaN|Infinity))(?:px|em|rem|%|vh|vw)?$/i;

function safeMinStr(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
}

function redactSecretAssignments(raw) {
  if (!/[=:]/.test(raw)) return raw;
  SECRET_KEY_ASSIGN_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  for (let m = SECRET_KEY_ASSIGN_RE.exec(raw); m; m = SECRET_KEY_ASSIGN_RE.exec(raw)) {
    if (m.index < cursor) continue;
    if (!SECRET_KEY_NAME_RE.test(m[1])) continue;
    const valStart = m.index + m[0].length;
    SECRET_VALUE_STICKY_RE.lastIndex = valStart;
    const vm = SECRET_VALUE_STICKY_RE.exec(raw);
    if (!vm) continue;
    out += `${raw.slice(cursor, valStart)}***`;
    cursor = SECRET_VALUE_STICKY_RE.lastIndex;
    SECRET_KEY_ASSIGN_RE.lastIndex = cursor;
  }
  return cursor === 0 ? raw : out + raw.slice(cursor);
}

function cleanLine(value, maxChars = MINIMIZED_TILE_MAX_TITLE_CHARS) {
  const clean = safeMinStr(value)
    .replace(MIN_UNSAFE_CTRL_RE, ' ')
    .replace(MIN_LONE_SURROGATE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}\u2026`;
}

function isGenericTitle(value) {
  const normalized = safeMinStr(value).replace(/\s+/g, ' ').trim().toLowerCase();
  return !normalized || GENERIC_TITLES.has(normalized);
}

function sanitizeInlineSnippet(value, { isMemo = true } = {}) {
  const raw = safeMinStr(value).replace(MIN_UNSAFE_CTRL_RE, ' ').replace(MIN_LONE_SURROGATE_RE, '');
  if (!raw) return '';
  if (PEM_PRIVATE_KEY_RE.test(raw)) {
    return isMemo ? MINIMIZED_TILE_COPY.protectedMemo : raw.replace(PEM_BLOCK_RE, '***');
  }
  let out = redactSecretAssignments(raw)
    .replace(URL_CREDS_RE, '$1***@')
    .replace(BEARER_TOKEN_RE, '$1$2***')
    .replace(JWT_TOKEN_RE, '***')
    .replace(HIGH_ENTROPY_PREFIX_RE, '***');
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(KO_SECRET_KV_RE, '$1$2***');
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(KO_SECRET_KV_RE, '$1$2***');
  }
  return out;
}

function isSensitiveCard(card) {
  if (!card || typeof card !== 'object') return false;
  try {
    if (card.sensitive === true) return true;
    if (card.dataset?.sensitive === 'true' || card.dataset?.private === 'true') return true;
    if (card.dataset?.egdExcluded === 'true' || card.dataset?.egdLandmarkSensitive === 'true') return true;
    if (card.dataset?.codexRole === 'auth') return true;
    if (card._browserState?.privateBrowsing === true || card._browserState?.sensitive === true) return true;
    if (card._memoRecord?.sensitive === true || card._memoRecord?.protected === true) return true;
    return false;
  } catch {
    return true; // Fail closed when inspecting sensitivity flags throws.
  }
}

function sanitizeFaviconUrl(rawUrl, sensitive) {
  if (sensitive) return '';
  const url = safeMinStr(rawUrl).replace(MIN_UNSAFE_CTRL_RE, '').trim();
  if (!url || url.length > 4096) return '';
  if (!SAFE_FAVICON_PROTOCOL_RE.test(url)) return '';
  return url;
}

function extractUrlLabel(rawUrl) {
  const urlStr = String(rawUrl ?? '').trim();
  if (!urlStr || /^about:blank$/i.test(urlStr)) return '';
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'file:') {
      let decodedPath = parsed.pathname || '';
      try { decodedPath = decodeURIComponent(decodedPath); } catch {}
      const seg = decodedPath.split('/').filter(Boolean).pop() || '';
      return seg || '로컬 파일';
    }
    if (parsed.protocol === 'data:' || parsed.protocol === 'javascript:' || parsed.protocol === 'blob:') {
      return '';
    }
    const host = (parsed.hostname || '').replace(/^www\./i, '');
    const firstSegment = (parsed.pathname || '')
      .split('/')
      .map(part => part.trim())
      .filter(Boolean)[0] || '';
    if (host && firstSegment && host.length + firstSegment.length + 1 <= 28) {
      return `${host}/${firstSegment}`;
    }
    return host || urlStr;
  } catch {
    const stripped = urlStr.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[?#]/)[0] || '';
    const withoutCreds = stripped.replace(/^[^/]*@/, '');
    return withoutCreds.replace(/^www\./i, '') || '';
  }
}

function extractBasename(rawPath) {
  const str = String(rawPath ?? '').trim();
  if (!str) return '';
  const parts = str.split(/[/\\]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : str;
}

function queryText(card, selector) {
  try {
    const node = card?.querySelector?.(selector);
    if (!node) return '';
    if (typeof node.value === 'string' && node.value.trim()) return node.value.trim();
    return String(node.textContent ?? '').trim();
  } catch {
    return '';
  }
}

export function detectMinimizedCardKind(card) {
  if (!card || typeof card !== 'object') return 'card';
  const rawKind = String(card.kind || card.dataset?.deskWindowKind || card.dataset?.kind || '').trim().toLowerCase();
  if (rawKind && Object.prototype.hasOwnProperty.call(MINIMIZED_CARD_KINDS, rawKind)) {
    return rawKind;
  }
  if (rawKind === 'input-evidence') return 'file';
  const hasClass = name => card.classList?.contains?.(name) === true;
  if (hasClass('egd-browser-card')) return 'browser';
  if (hasClass('egd-chat-card')) return 'chat';
  if (hasClass('egd-file-card')) return 'file';
  if (hasClass('egd-memo-card')) return 'memo';
  if (hasClass('egd-terminal-card')) return 'terminal';
  if (hasClass('egd-ontology-card')) return 'ontology';
  if (hasClass('egd-brief-card') || hasClass('egd-vbrief-card')) return 'brief';
  if (hasClass('egd-widget-card')) return 'widget';
  if (hasClass('egd-settings-card')) return 'settings';
  if (hasClass('egd-result-card')) return 'result';
  return 'card';
}

function readStyleValue(card, prop, numericFallback) {
  try {
    const inline = card?.style?.[prop];
    if (typeof inline === 'string') {
      const trimmed = inline.trim();
      if (trimmed && !NON_FINITE_CSS_NUM_RE.test(trimmed)) return trimmed;
    }
  } catch {}
  if (Number.isFinite(numericFallback) && numericFallback > 0) {
    return `${Math.round(numericFallback)}px`;
  }
  return '';
}

function parseSavedGeometryAttr(card) {
  if (!card || typeof card !== 'object') return null;
  try {
    if (card._egdMinimizedRestoreGeometry && typeof card._egdMinimizedRestoreGeometry === 'object') {
      return { ...card._egdMinimizedRestoreGeometry };
    }
    const raw = card.dataset?.egdRestoreGeometry || card.getAttribute?.(MINIMIZED_RESTORE_DATA_ATTR);
    if (typeof raw === 'string' && raw.trim().startsWith('{')) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const cleanStyle = v => {
          const s = safeMinStr(v).trim();
          return s && !NON_FINITE_CSS_NUM_RE.test(s) ? s : '';
        };
        return {
          left: cleanStyle(parsed.left),
          top: cleanStyle(parsed.top),
          width: cleanStyle(parsed.width),
          height: cleanStyle(parsed.height),
          minWidth: cleanStyle(parsed.minWidth),
          minHeight: cleanStyle(parsed.minHeight),
          maxWidth: cleanStyle(parsed.maxWidth),
          maxHeight: cleanStyle(parsed.maxHeight),
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Captures a lossless pre-collapse geometry snapshot of a card. If the card is
 * already collapsed and carries an existing restore snapshot, returns that
 * original snapshot so repeated collapse calls never overwrite real dimensions
 * with 96x96.
 */
export function captureCardRestoreGeometry(card) {
  if (!card || typeof card !== 'object') {
    return { left: '', top: '', width: '', height: '', minWidth: '', minHeight: '', maxWidth: '', maxHeight: '' };
  }
  const existing = parseSavedGeometryAttr(card);
  if (existing && (existing.width || existing.height)) {
    return existing;
  }
  const safeNum = key => { try { return card[key]; } catch { return undefined; } };
  const safeStyle = key => {
    try {
      const s = safeMinStr(card.style?.[key]).trim();
      return s && !NON_FINITE_CSS_NUM_RE.test(s) ? s : '';
    } catch { return ''; }
  };
  return {
    left: readStyleValue(card, 'left', safeNum('offsetLeft')),
    top: readStyleValue(card, 'top', safeNum('offsetTop')),
    width: readStyleValue(card, 'width', safeNum('offsetWidth')),
    height: readStyleValue(card, 'height', safeNum('offsetHeight')),
    minWidth: safeStyle('minWidth'),
    minHeight: safeStyle('minHeight'),
    maxWidth: safeStyle('maxWidth'),
    maxHeight: safeStyle('maxHeight'),
  };
}

/**
 * Restores a card's pre-collapse width/height (and min/max constraints) cleanly.
 * By default keeps the card's current (left, top) so dragging a minimized icon
 * tile to a new spot on the canvas expands in place at the new spot.
 */
export function restoreCardGeometry(card, snapshot, opts) {
  const { restorePosition = false } = opts && typeof opts === 'object' ? opts : {};
  if (!card || !card.style) return false;
  const target = snapshot && typeof snapshot === 'object' ? snapshot : parseSavedGeometryAttr(card);
  if (!target) return false;
  const validStyle = val => typeof val === 'string' && !NON_FINITE_CSS_NUM_RE.test(val.trim());
  if (restorePosition) {
    if (Object.hasOwn(target, 'left') && validStyle(target.left) && target.left) card.style.left = target.left;
    if (Object.hasOwn(target, 'top') && validStyle(target.top) && target.top) card.style.top = target.top;
  }
  if (Object.hasOwn(target, 'width') && validStyle(target.width) && target.width) card.style.width = target.width;
  if (Object.hasOwn(target, 'height') && validStyle(target.height) && target.height) card.style.height = target.height;
  if (Object.hasOwn(target, 'minWidth') && validStyle(target.minWidth)) card.style.minWidth = target.minWidth;
  if (Object.hasOwn(target, 'minHeight') && validStyle(target.minHeight)) card.style.minHeight = target.minHeight;
  if (Object.hasOwn(target, 'maxWidth') && validStyle(target.maxWidth)) card.style.maxWidth = target.maxWidth;
  if (Object.hasOwn(target, 'maxHeight') && validStyle(target.maxHeight)) card.style.maxHeight = target.maxHeight;
  return true;
}

// 임시 이름: 접힌 카드의 논리 크기 변경(예: Undo/Redo) 시 펼침 복원 사본의 width/height를 동기화
const collapsedInlineSizes = new WeakMap();

function rememberCollapsedInlineSize(card) {
  collapsedInlineSizes.set(card, { width: card.style?.width, height: card.style?.height });
}

export function syncCollapsedCardRestoreSize(card, { width, height } = {}) {
  if (!card || typeof card !== 'object') return false;
  const saved = parseSavedGeometryAttr(card);
  if (!saved) return false;
  let updated = false;
  for (const [axis, value] of [['width', width], ['height', height]]) {
    if (!Number.isFinite(value) || value <= 0) continue;
    const px = Math.round(value);
    saved[axis] = px + 'px';
    // Preserve percentages and responsive limits. Only conflicting pixel limits clamp this axis.
    for (const bound of ['min', 'max']) {
      const key = bound + (axis === 'width' ? 'Width' : 'Height');
      if (!/^\d+(?:\.\d+)?px$/.test(saved[key])) continue;
      const limit = parseFloat(saved[key]);
      if (bound === 'min' ? limit > px : limit < px) saved[key] = saved[axis];
    }
    updated = true;
  }
  if (!updated) return false;
  if (collapsedInlineSizes.has(card)) rememberCollapsedInlineSize(card);
  try {
    card._egdMinimizedRestoreGeometry = saved;
    card.setAttribute?.(MINIMIZED_RESTORE_DATA_ATTR, JSON.stringify(saved));
  } catch {}
  return true;
}

function resolveCardTitleAndSubtitle(card, kind, sensitive) {
  const meta = MINIMIZED_CARD_KINDS[kind] || MINIMIZED_CARD_KINDS.card;

  if (kind === 'browser') {
    const rawUrl = String(
      card?._browserState?.url
      || card?._xulBrowser?.currentURI?.spec
      || queryText(card, '.egd-card-url')
      || card?._sourceRef?.uri
      || card?.dataset?.url
      || card?.url
      || '',
    ).trim();
    const hostLabel = sensitive ? '' : extractUrlLabel(rawUrl);
    const candidates = [
      card?._browserState?.title,
      card?.title,
      card?.dataset?.pageTitle,
      card?.dataset?.title,
      queryText(card, '.egd-browser-card-title, .egd-card-title, .egd-window-title, .egd-desk-window-title'),
      hostLabel,
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(sanitizeInlineSnippet(candidate, { isMemo: false }));
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle: hostLabel && hostLabel !== cleaned ? cleanLine(hostLabel, 36) : '' };
      }
    }
    return { title: meta.fallbackTitle, subtitle: hostLabel ? cleanLine(hostLabel, 36) : '' };
  }

  if (kind === 'file') {
    const rawPath = String(
      card?._fileRecord?.root?.name
      || card?._fileRecord?.root?.displayPath
      || card?._sourceRef?.path
      || card?.dataset?.filePath
      || card?.filePath
      || '',
    ).trim();
    const baseName = extractBasename(rawPath);
    const candidates = [
      card?._fileRecord?.name,
      baseName,
      card?.title,
      card?.dataset?.title,
      queryText(card, '.egd-file-card-title, .egd-card-title, .egd-window-title, .egd-desk-window-title'),
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(candidate);
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle: cleanLine(rawPath, 42) };
      }
    }
    return { title: meta.fallbackTitle, subtitle: '' };
  }

  if (kind === 'memo') {
    if (sensitive) {
      return { title: MINIMIZED_TILE_COPY.protectedMemo, subtitle: meta.kindLabel };
    }
    const rawBody = String(
      queryText(card, '.egd-memo-text')
      || card?._memoRecord?.text
      || card?.memoText
      || '',
    );
    const firstLine = rawBody
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => cleanLine(sanitizeInlineSnippet(line)))
      .find(Boolean) || '';
    const candidates = [
      card?._memoRecord?.title,
      queryText(card, '.egd-memo-title'),
      card?.title,
      card?.dataset?.title,
      firstLine,
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(sanitizeInlineSnippet(candidate));
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle: meta.kindLabel };
      }
    }
    return { title: meta.fallbackTitle, subtitle: meta.kindLabel };
  }

  if (kind === 'chat') {
    const candidates = [
      card?._chatTitle,
      card?.dataset?.threadTitle,
      card?.title,
      queryText(card, '.egd-chat-card-title, .egd-card-title'),
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(sanitizeInlineSnippet(candidate, { isMemo: false }));
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle: meta.kindLabel };
      }
    }
    return { title: meta.fallbackTitle, subtitle: meta.kindLabel };
  }

  if (kind === 'terminal') {
    const sessionEl = card?.querySelector?.('.egd-terminal-session') || null;
    const isEmptySession = sessionEl?.dataset?.egdEmpty === 'true'
      || sessionEl?.getAttribute?.('data-egd-empty') === 'true';
    const rawSession = isEmptySession ? '' : cleanLine(sanitizeInlineSnippet(sessionEl?.textContent || '', { isMemo: false }));
    const sessionName = rawSession && rawSession !== '세션 없음' ? rawSession : '';
    const candidates = [
      card?._terminalTitle,
      sessionName,
      queryText(card, '.egd-card-title, .egd-window-title'),
      card?.title,
      card?.dataset?.title,
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(sanitizeInlineSnippet(candidate, { isMemo: false }));
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle: meta.kindLabel };
      }
    }
    return { title: meta.fallbackTitle, subtitle: meta.kindLabel };
  }

  if (kind === 'brief') {
    const candidates = [
      card?._briefTitle,
      queryText(card, '.egd-vbrief-title, .egd-card-title, .egd-window-title, h1'),
      card?.title,
      card?.dataset?.title,
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(sanitizeInlineSnippet(candidate, { isMemo: false }));
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle: meta.kindLabel };
      }
    }
    return { title: meta.fallbackTitle, subtitle: meta.kindLabel };
  }

  if (kind === 'widget') {
    const widgetTypeMap = Object.assign(Object.create(null), {
      approval: '승인 위젯',
      compare: '비교 위젯',
      chart: '차트 위젯',
      diagram: '도식 위젯',
    });
    const wType = String(card?._widgetRecord?.widgetType || card?.dataset?.widgetType || '').trim().toLowerCase();
    const subtitle = Object.hasOwn(widgetTypeMap, wType) ? widgetTypeMap[wType] : meta.kindLabel;
    const candidates = [
      card?._widgetRecord?.title,
      queryText(card, '.egd-widget-card-title, .egd-card-title, .egd-window-title, .egd-desk-window-title'),
      card?.title,
      card?.dataset?.title,
    ];
    for (const candidate of candidates) {
      const cleaned = cleanLine(sanitizeInlineSnippet(candidate, { isMemo: false }));
      if (cleaned && !isGenericTitle(cleaned)) {
        return { title: cleaned, subtitle };
      }
    }
    return { title: meta.fallbackTitle, subtitle };
  }

  const fallbackCandidates = [
    card?.title,
    card?.dataset?.title,
    queryText(card, '.egd-card-title, .egd-window-title, .egd-desk-window-title, strong'),
  ];
  for (const candidate of fallbackCandidates) {
    const cleaned = cleanLine(sanitizeInlineSnippet(candidate, { isMemo: false }));
    if (cleaned && !isGenericTitle(cleaned)) {
      return { title: cleaned, subtitle: meta.kindLabel };
    }
  }
  return { title: meta.fallbackTitle, subtitle: meta.kindLabel };
}

/**
 * Pure metadata resolver for rendering a collapsed card as a crisp 96x96
 * macOS-style square desktop icon tile.
 */
export function resolveMinimizedCardTile(card) {
  const kind = detectMinimizedCardKind(card);
  const meta = MINIMIZED_CARD_KINDS[kind] || MINIMIZED_CARD_KINDS.card;
  const sensitive = isSensitiveCard(card);
  const { title, subtitle } = resolveCardTitleAndSubtitle(card, kind, sensitive);
  const rawFavicon = kind === 'browser'
    ? (card?._browserState?.faviconUrl || card?._xulBrowser?.mIconURL || card?.faviconUrl || card?.dataset?.faviconUrl || '')
    : '';
  const faviconUrl = sanitizeFaviconUrl(rawFavicon, sensitive);
  const restoreGeometry = captureCardRestoreGeometry(card);

  return {
    id: String(card?.id || ''),
    kind,
    kindLabel: meta.kindLabel,
    iconName: meta.iconName,
    faviconUrl,
    title,
    subtitle,
    sensitive,
    tileSizePx: MINIMIZED_TILE_SIZE_PX,
    restoreGeometry,
    ariaLabel: `${title} ${MINIMIZED_TILE_COPY.expandHintSuffix}`,
  };
}

/**
 * Synchronizes the `.egd-minimized-tile` square desktop icon DOM element inside
 * a card when toggled between collapsed and expanded states.
 */
export function syncMinimizedCardTileDom(card, doc, opts) {
  const {
    collapsed = false,
    onExpand = null,
    onClose = null,
    createKindGlyph = null,
  } = opts && typeof opts === 'object' ? opts : {};
  if (!card || typeof card !== 'object') return null;

  const existing = card.querySelector?.(`.${MINIMIZED_TILE_CLASS}`)
    || (card._egdChromeMinimizedTileNode?.classList?.contains?.(MINIMIZED_TILE_CLASS) ? card._egdChromeMinimizedTileNode : null);

  // Some geometry writers only change inline pixels. Compare with the inline value at
  // collapse (not the logical restore size), and never copy the icon tile itself.
  const previous = collapsedInlineSizes.get(card);
  if (previous) {
    const changed = {};
    for (const axis of ['width', 'height']) {
      const value = card.style?.[axis];
      if (value === previous[axis] || !/^\d+(?:\.\d+)?px$/.test(value)) continue;
      const px = parseFloat(value);
      if (px > 0 && px !== MINIMIZED_TILE_SIZE_PX) changed[axis] = px;
    }
    if (changed.width || changed.height) syncCollapsedCardRestoreSize(card, changed);
  }
  if (!collapsed) {
    collapsedInlineSizes.delete(card);
    if (existing) {
      existing._onExpand = null;
      existing._onClose = null;
      existing.hidden = true;
      existing.setAttribute?.('aria-hidden', 'true');
    }
    const saved = parseSavedGeometryAttr(card);
    if (saved) {
      restoreCardGeometry(card, saved, { restorePosition: false });
      try {
        delete card._egdMinimizedRestoreGeometry;
        card.removeAttribute?.(MINIMIZED_RESTORE_DATA_ATTR);
      } catch {}
    }
    return null;
  }

  const tile = resolveMinimizedCardTile(card);
  rememberCollapsedInlineSize(card);
  try {
    card._egdMinimizedRestoreGeometry = tile.restoreGeometry;
    card.setAttribute?.(MINIMIZED_RESTORE_DATA_ATTR, JSON.stringify(tile.restoreGeometry));
  } catch {}

  if (!doc || typeof doc.createElement !== 'function') return tile;

  let container = existing;
  if (!container) {
    container = doc.createElement('div');
    container.className = MINIMIZED_TILE_CLASS;
    container.setAttribute('data-testid', 'card-minimized-tile');
    container.setAttribute('role', 'group');
    container.setAttribute('tabindex', '0');

    const actions = doc.createElement('div');
    actions.className = 'egd-minimized-tile-actions';

    const expandBtn = doc.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'egd-minimized-tile-btn egd-minimized-tile-expand';
    expandBtn.setAttribute('data-testid', 'card-minimized-expand');
    expandBtn.setAttribute('data-no-window-drag', 'true');
    expandBtn.setAttribute('aria-label', MINIMIZED_TILE_COPY.expandButton);
    expandBtn.setAttribute('title', MINIMIZED_TILE_COPY.expandButton);
    expandBtn.textContent = '+';
    expandBtn.addEventListener?.('click', ev => {
      ev?.stopPropagation?.();
      if (typeof container._onExpand === 'function') container._onExpand(card);
    });

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'egd-minimized-tile-btn egd-minimized-tile-close';
    closeBtn.setAttribute('data-testid', 'card-minimized-close');
    closeBtn.setAttribute('data-no-window-drag', 'true');
    closeBtn.setAttribute('aria-label', MINIMIZED_TILE_COPY.closeButton);
    closeBtn.setAttribute('title', MINIMIZED_TILE_COPY.closeButton);
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener?.('click', ev => {
      ev?.stopPropagation?.();
      if (typeof container._onClose === 'function') container._onClose(card);
    });

    actions.appendChild(expandBtn);
    actions.appendChild(closeBtn);

    const iconWrap = doc.createElement('div');
    iconWrap.className = 'egd-minimized-tile-icon';
    iconWrap.setAttribute('aria-hidden', 'true');

    const titleEl = doc.createElement('div');
    titleEl.className = 'egd-minimized-tile-title';

    container.appendChild(actions);
    container.appendChild(iconWrap);
    container.appendChild(titleEl);

    container.addEventListener?.('dblclick', ev => {
      ev?.stopPropagation?.();
      if (typeof container._onExpand === 'function') container._onExpand(card);
    });
    container.addEventListener?.('keydown', ev => {
      if (!ev || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
      if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar') return;
      const target = ev.target;
      if (target && target !== container) {
        const tag = String(target.tagName || '').toLowerCase();
        if (tag === 'button' || target.closest?.('button, .egd-minimized-tile-btn')) return;
      }
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (typeof container._onExpand === 'function') container._onExpand(card);
    });

    card.appendChild?.(container);
  }

  container._onExpand = onExpand;
  container._onClose = onClose;
  container.hidden = false;
  container.setAttribute('tabindex', '0');
  container.setAttribute('aria-hidden', 'false');
  container.setAttribute('aria-label', tile.ariaLabel);
  container.setAttribute('data-kind', tile.kind);
  container.setAttribute('data-icon', tile.iconName);

  const appendKindFallback = (targetWrap) => {
    if (typeof createKindGlyph === 'function') {
      const customGlyph = createKindGlyph(tile.iconName, tile.kind);
      if (customGlyph) {
        targetWrap.appendChild(customGlyph);
        return;
      }
    }
    const badge = doc.createElement('span');
    badge.className = 'egd-minimized-tile-glyph';
    badge.setAttribute('data-icon', tile.iconName);
    badge.textContent = tile.kindLabel.slice(0, 2);
    targetWrap.appendChild(badge);
  };

  const iconWrap = container.querySelector?.('.egd-minimized-tile-icon');
  if (iconWrap) {
    while (iconWrap.firstChild) iconWrap.removeChild(iconWrap.firstChild);
    if (tile.faviconUrl) {
      const img = doc.createElement('img');
      img.className = 'egd-minimized-tile-favicon';
      img.setAttribute('alt', '');
      let fallbackApplied = false;
      const applyFaviconFallback = () => {
        if (fallbackApplied) return;
        fallbackApplied = true;
        if (img.parentNode !== iconWrap) return;
        try { iconWrap.removeChild(img); } catch {}
        if (!iconWrap.firstChild) appendKindFallback(iconWrap);
      };
      img.onerror = applyFaviconFallback;
      img.addEventListener?.('error', applyFaviconFallback);
      img.setAttribute('src', tile.faviconUrl);
      iconWrap.appendChild(img);
    } else {
      appendKindFallback(iconWrap);
    }
  }

  const titleEl = container.querySelector?.('.egd-minimized-tile-title');
  if (titleEl) {
    if (typeof doc.createTextNode === 'function' && typeof titleEl.appendChild === 'function' && /[-_/.]/.test(tile.title)) {
      while (titleEl.firstChild) titleEl.removeChild(titleEl.firstChild);
      const parts = tile.title.split(/([-_/.])/);
      for (const part of parts) {
        if (!part) continue;
        titleEl.appendChild(doc.createTextNode(part));
        if (/^[-_/.]$/.test(part)) {
          const wbr = typeof doc.createElementNS === 'function'
            ? doc.createElementNS('http://www.w3.org/1999/xhtml', 'wbr')
            : doc.createElement('wbr');
          titleEl.appendChild(wbr);
        }
      }
    } else {
      titleEl.textContent = tile.title;
    }
    titleEl.setAttribute?.('title', tile.subtitle ? `${tile.title} (${tile.subtitle})` : tile.title);
  }

  const closeBtn = container.querySelector?.('.egd-minimized-tile-close');
  if (closeBtn) {
    closeBtn.hidden = typeof onClose !== 'function';
  }

  return tile;
}
