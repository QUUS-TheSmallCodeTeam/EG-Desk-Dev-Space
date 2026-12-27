// EGDESK_BOARD_MULTI_COLLAB (bridge capability boardMultiCollab, default off): what a Board Thread may tell its Agents about the cards open on its Board,
// and the small preview above the composer that says who answers with which engine and what goes along.
//
// filterBoardCardsForContext is the first of two checks (the bridge checks the summaries again). It leans to leaving a card out: only a card that is known to be
// on the bound Board, open, of a known kind and without any private mark passes, and what is left out is only counted, never named.
// Pure: the page is handed in as `doc`; nothing here reads a page, a timer, the network or a file by itself.
import { isSensitivePreviewUrl, SENSITIVE_PREVIEW_HOSTS } from './EGDeskScreenshotMask.sys.mjs';
import { extractSafeFileBaseName, maskExtendedSecrets, redactLocalPathsInSnippet, redactSensitiveText, safePublicHost, SENSITIVE_EMAIL_RE, SENSITIVE_URL_CREDENTIALS_RE } from './EGDeskTextSanitizer.sys.mjs';
import { BOARD_CARD_KINDS, BOARD_SHARED_CARD_LIMIT, boardCardIsFile, boardCardsForSend, boardEngineLabel, boardSendErrorText, boardTextHasSecret } from './EGDeskBoardThread.sys.mjs';

const CHAIN_MEMBER_LIMIT = 6;
const MAX_TITLE = 80;
const HIDDEN_WORD = '[가림]';

// New words people see (not approved yet): all of them live here.
export const BOARD_MULTI_COLLAB_TEXT = Object.freeze({
  region: '이번 메시지를 받는 Agent와 함께 보내는 자료',
  members: '답할 Agent',
  resources: '함께 보는 자료',
  toggle: '열린 카드 맥락 포함',
  toggleTitle: '이 보드에 열린 카드의 이름과 상태만 요약해 함께 보냅니다. 카드 속 내용은 보내지 않습니다',
  cards: '함께 보내는 열린 카드',
  noCards: '함께 보낼 수 있는 열린 카드가 없습니다.',
  roomOnly: '@로 Agent를 부르거나 대화방의 대표 Agent가 답할 때만 열린 카드가 함께 갑니다.',
  excluded: count => `가려 둔 카드, 로그인 화면, 다른 보드 카드 등 ${count}장은 이름도 보내지 않습니다.`,
  overLimit: count => `한 번에 ${BOARD_SHARED_CARD_LIMIT}장까지 보냅니다. ${count}장은 빠졌습니다.`,
});
const KIND_NAMES = ['웹페이지', '파일', '위젯', '메모', '터미널', '브리프', '결과', '문서']; // in the order of BOARD_CARD_KINDS
const kindName = kind => KIND_NAMES[BOARD_CARD_KINDS.indexOf(kind)] ?? '카드';

const isObject = value => !!value && typeof value === 'object';
const textOf = value => (typeof value === 'string' ? value.trim() : '');

// ── Protected files ──
// The names of helper/egdesk-protected-path.mjs, which reads the disk and so cannot be loaded here. The test compares the two.
const PROTECTED_NAMES = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass', 'key4.db', 'cookies.sqlite', 'logins.json', 'logins-backup.json', 'cert9.db', 'pkcs11.txt',
  'logins.json.bak', 'signedinuser.json', 'sessionstore-backups', 'sessionstore.jsonlz4', 'gemini-decision-key.txt']);
const PROTECTED_PATTERNS = [
  /^\.env(?:rc|[._-](?!(?:.*\.)?(?:example|sample|template)$).*)?$/,
  /^(?:.*[_-]|\.)?credentials(?!(?:\..*)?\.(?:md|markdown|rst|rtf|pdf|docx?|odt|pages|hwpx?|pptx?|html?|png|jpe?g|gif|webp|heic|svg|bmp|tiff?|mp4|mov)(?:\.(?:bak|backup|old|orig|save|tmp|\d+)|~)*$)(?:\..*)?~*$/,
  /^(?:.*[_-]|\.)?credentials(?:\d+|[ _(-].*)\.(?:json|jsonc|json5|ya?ml|ini|toml|csv|tsv|env|xlsx?|plist|enc)(?:\.(?:bak|backup|old|orig|save|tmp|\d+)|~)*$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:[._-](?!pub$).*)?$/,
  /\.(?:pem|p8|p12|pfx|ppk|kdbx|key|jks|keystore|keychain|keychain-db|binarycookies)$/,
];
const PROTECTED_PLACES = [['library', 'keychains'], ['.docker', 'config.json'], ['gh', 'hosts.yml'], ['github cli', 'hosts.yml']];
const PROTECTED_FILE_PATTERNS = [/^cookies$/, /^id_[^.]+$/, /^(?:login data(?: for account)?|web data|local state)$/];
const DATABASE_SIDE_FILE = /-(?:wal|shm|journal)$/;
const SIGN_IN_FILE = /^(?:mcp-)?auth\.json$/;
const either = (name, match) => match(name) || (DATABASE_SIDE_FILE.test(name) && match(name.replace(DATABASE_SIDE_FILE, '')));
const protectedSegment = name => !!name && either(name, item => PROTECTED_NAMES.has(item) || PROTECTED_PATTERNS.some(pattern => pattern.test(item)));
const signInPlace = folders => folders.slice(-2).some(name => /^\.[^.]/.test(name)) || [-3, -4].some(at => folders.at(at) === '.local' && ['share', 'state'].includes(folders.at(at + 1)))
  || folders.some((name, index) => ['application support', 'engine-homes'].includes(name) || (name === 'roaming' && folders[index - 1] === 'appdata'));
/** Is this file name or path one that is never read for an Agent (keys, saved logins, cookies, environment files)? */
export function isProtectedCardFile(value) {
  const parts = String(value || '').toLowerCase().split(/[\\/]+/).filter(Boolean);
  return parts.some((part, index) => protectedSegment(part) || PROTECTED_PLACES.some(([folder, name]) => part === name && parts[index - 1] === folder) || (SIGN_IN_FILE.test(part) && signInPlace(parts.slice(0, index))))
    || either(parts.at(-1) ?? '', item => PROTECTED_FILE_PATTERNS.some(pattern => pattern.test(item)));
}
// A card's title may carry more than the name ('.env · 작업사본', '편집 중 id_rsa'): every piece of it counts. The bare word 'credentials' in a sentence is no file.
const titleNamesProtectedFile = title => isProtectedCardFile(title) || title.split(' · ').some(isProtectedCardFile)
  || title.split(/\s+/).some(word => word.toLowerCase() !== 'credentials' && isProtectedCardFile(word));

// Characters that are not seen but can split a word a check looks for, or turn the order of a line around.
const UNSEEN = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

// ── Text that looks like a secret ──
// The signs of helper/egdesk-secret-text.mjs looksSecret, over this folder's own redactors, and everything the send itself refuses (boardTextHasSecret).
const SECRET_SIGNS = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{20,}/, /\bya29\.[A-Za-z0-9._-]{16,}/, /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}/, /\bsk-[A-Za-z0-9_-]+/, /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]+/, /\bxox[a-z]-[A-Za-z0-9-]+/,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/, /\bBearer[ \t]+\S+/i, /PRIVATE KEY/,
  /(?<![0-9](?:[kKmM]|만|천|백|억)?)(?:비밀번호|패스워드|비번|암호|인증번호|토큰|인증[ \t]?키|api[ \t]?키|(?<![A-Za-z])(?:password|passwd|passcode|pwd|pw|pin|otp|token|secret|api[_-]?key))[ \t]{0,4}[:=][ \t]{0,4}\S+/i,
  /(?<![0-9])\d{6}-?[1-8]\d{6}(?![0-9])/,
];
// A field named with one of these words anywhere ('password-hint: …', 'my_token=…'), as the bridge reads it.
const FIELD = /(?<![\w-])["']?([\w-]+)["']?\s*[:=]\s*[^\s,;}]/g, SECRET_FIELD_NAME = /password|passwd|secret|api[_-]?key|token|cookie|authorization/i;
function cardNumberIn(text) {
  for (const [run] of text.matchAll(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g)) {
    const digits = run.replace(/[ -]/g, '');
    let sum = 0;
    for (let index = 0; index < digits.length; index += 1) {
      const value = Number(digits[digits.length - 1 - index]) * (index % 2 ? 2 : 1);
      sum += value > 9 ? value - 9 : value;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}
function looksLikeSecret(value) {
  const text = value.normalize('NFC').toWellFormed().replace(UNSEEN, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  if (boardTextHasSecret(text) || SECRET_SIGNS.some(sign => sign.test(text)) || [...text.matchAll(FIELD)].some(([, name]) => SECRET_FIELD_NAME.test(name)) || cardNumberIn(text) || (text.match(/[A-Za-z0-9_+=-]{32,}/g) ?? []).some(run => /\d/.test(run) && /[A-Za-z]/.test(run))) return true;
  if (text.replace(SENSITIVE_URL_CREDENTIALS_RE, '') !== text) return true;
  const plain = text.replace(SENSITIVE_EMAIL_RE, ''); // an address of a person is masked below, it is no secret
  return maskExtendedSecrets(redactSensitiveText(plain, { includePii: false, strictBareKeyValues: true })) !== plain;
}

// ── Addresses ──
const WRAPPED_ADDRESS = /^(?:view-source|blob|jar):/i;
// '//host' and a socket address are judged as the web address of the same host.
const asWeb = address => address.replace(/^\/\//, 'https://').replace(/^ws(s?):/i, 'http$1:');
function sensitiveAddress(value) {
  let address = textOf(value);
  for (let depth = 0; WRAPPED_ADDRESS.test(address); depth += 1) {
    if (depth > 4) return true;
    address = address.replace(WRAPPED_ADDRESS, '');
  }
  return !!address && isSensitivePreviewUrl(asWeb(address));
}
const webAddress = value => { try { return /^https?:$/.test(new URL(value).protocol); } catch { return false; } };
const decodedWord = word => { try { return decodeURIComponent(word); } catch { return word; } };
/** Does a title name a private host? 'example.com/login' is an address without its scheme (not in a file's name, which is told without its folders). A bare name is not judged by its words: 'payment.pdf' is a file. */
function namesPrivateHost(title, isFile) {
  const text = title.split(' ').map(decodedWord).join(' ').normalize('NFKC');
  // Every name of the letters a host is made of, also inside an address, before a port or beside Korean words; the end of an e-mail address is none.
  return [...text.matchAll(/[a-z\d.-]+/gi)].some(({ 0: run, index }) => {
    const host = run.toLowerCase().replace(/^[.-]+|[.-]+$/g, '');
    if (!host.includes('.') || /[\w.%+-]@$/.test(text.slice(Math.max(0, index - 2), index))) return false;
    const path = isFile ? null : /^(?::\d{1,5})?\/[^\s"'<>]*/.exec(text.slice(index + run.length));
    return SENSITIVE_PREVIEW_HOSTS.some(item => host === item || host.endsWith(`.${item}`)) || (path && sensitiveAddress(`https://${host}${path[0]}`));
  });
}
// An address in a title: anything with '://', the schemes that need no slashes, and '//host'.
const ADDRESS_IN_TEXT = /(?:[a-z][a-z\d+.-]{0,30}:\/\/|(?<![\w+.-])(?:https?|wss?|file|filesystem|view-source|blob|jar|chrome|resource|moz-extension|javascript|about|data|mailto|ftp):(?!\s)|(?<![\w:/])\/\/(?=[^\s/]*[.:[]))[^\s"'<>]*/gi;
const BLANK_PAGE = /^about:(?:blank|newtab|home)$/i;
const LOCAL_HOST = /^(?:[^.]*|.*\.\..*|[\d.]+|.*\.(?:local|localhost|internal|lan|home|corp|intranet|test))$/;
// Only a name anyone may know: an address on this computer or in the office network, or no real one ('a..b'), is left off.
const publicHost = value => { const host = safePublicHost(value).replace(/\.+$/, ''); return LOCAL_HOST.test(host) || sensitiveAddress(`https://${host}/`) ? '' : host; };
// A host handed over by itself, with its port at most, as an address would write it. '' for anything else.
const plainHost = value => { try { return /[\s/\\@?#]/.test(value) ? '' : new URL(`https://${value}/`).host; } catch { return ''; } };

// ── Marks on a card ──
const MARKS = ['egd-opaque', 'egd-private', 'egd-auth-opaque', 'egd-private-dm', 'egd-excluded', 'egd-hidden', 'hidden', 'user-excluded', 'context-user-excluded', '_context-user-excluded', 'private', 'sensitive', 'joint-managed', 'close-state'];
const FLAGS = ['opaque', 'authOpaque', 'privateDm', 'isOwnerPrivateDm', 'ownerPrivateDm', 'private', 'isPrivate', 'dataPrivate', 'sensitive', 'dataSensitive', 'privateBrowsing', 'usePrivateBrowsing', 'authRole', 'loginOnly',
  'userExcluded', '_contextUserExcluded'];
const PRIVATE_SCOPES = new Set(['owner_private_dm', 'private_dm', 'browser_cookies', 'credentials', 'auth', 'auth_opaque', 'private']);
const PARTS = ['_sourceRef', 'sourceRef', '_browserState', 'browserState', '_browserIdentity', 'browserIdentity', '_widgetRecord', 'widgetRecord', '_memoRecord', '_fileRecord', 'meta', 'source', 'browser', 'widget'];
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const dataOf = (node, name) => node.dataset?.[camel(name)] ?? node.getAttribute?.(`data-${name}`) ?? null;
const markSet = value => value != null && !['0', 'false'].includes(String(value).toLowerCase());
const propMark = value => value != null && value !== false && value !== 0 && !['', '0', 'false'].includes(String(value).trim().toLowerCase());
const hasClass = (node, name) => node.classList?.contains?.(name) === true || (typeof node.className === 'string' && node.className.split(/\s+/).includes(name));
const privateOrigin = part => [part, part.originAttributes, part.browserIdentity, part.browsingContext?.originAttributes].some(item => Number(item?.privateBrowsingId) > 0);

// Kept in the side panel: it is beside the Board and not one of its open cards, but nobody covered it.
const isDocked = node => dataOf(node, 'side-dock-pinned') === 'true' || hasClass(node, 'egd-side-dock-card');

/**
 * Does a mark keep this card at home: covered, private, left out by the person, a sign-in, a chat, closing? One answer for the list of open cards and for a card that was
 * attached by hand. nodes: the card, and what names it (a summary, an attached source); a mark on any of them counts. Not a word of the card is read.
 */
export function boardCardMarkedPrivate(nodes, { authCardEntityId = null } = {}) {
  if (nodes.some(node => node.isConnected === false || MARKS.some(name => markSet(dataOf(node, name))) || dataOf(node, 'codex-role') === 'auth' || hasClass(node, 'egd-chat-card')
    || (authCardEntityId && [node.id, node.cardId].includes(authCardEntityId)))) return true;
  const records = nodes.flatMap(node => [node, ...PARTS.map(name => node[name])]).filter(isObject);
  if (records.some(record => propMark(record.hidden))) return true; // asked of the card and its records, not of the page element in it
  const parts = [...records, ...nodes.flatMap(node => [node._xulBrowser, node._xulBrowser?.browsingContext, node._xulBrowser?.loadContext, node._xulBrowser?.contentPrincipal]).filter(isObject)];
  return parts.some(part => FLAGS.some(flag => propMark(part[flag])) || privateOrigin(part)
    || [part.scope, part.kind, part.type, part.visibility].some(value => PRIVATE_SCOPES.has(textOf(value).toLowerCase())));
}

const KIND_CLASSES = [['egd-visual-brief-card', 'brief'], ['egd-browser-card', 'browser'], ['egd-terminal-card', 'terminal'], ['egd-result-card', 'result'], ['egd-memo-card', 'memo'], ['egd-file-card', 'file'], ['egd-widget-card', 'widget']];
const TITLE_PLACES = '.egd-card-page-title, .egd-card-title, .egd-widget-card-title, .egd-result-card-title, .egd-file-card-title, .egd-memo-title';
// A state is one of these words, never a sentence from the card.
const STATES = ['열림', '접힘', '읽기 전용', '수정 중', '실행 중', '완료', '멈춤', '불러오는 중'];
const first = (nodes, pick) => { for (const node of nodes) { const value = pick(node); if (value != null && value !== '') return value; } return null; };
const every = (nodes, pick) => nodes.flatMap(node => pick(node)).filter(value => typeof value === 'string' && value.trim());

function addressesOf(nodes) {
  return every(nodes, node => [node.url, node.uri, dataOf(node, 'url'), dataOf(node, 'uri'), node._browserUrl,
    ...['_browserState', 'browserState', '_sourceRef', 'sourceRef', 'source', 'browser', 'meta'].flatMap(name => [node[name]?.uri, node[name]?.url]),
    node._xulBrowser?.currentURI?.spec, node._xulBrowser?.documentURI?.spec, node._xulBrowser?.browsingContext?.currentWindowGlobal?.documentURI?.spec, node.querySelector?.('.egd-card-url')?.value]);
}
// What a live file card shows now. Its view names the open document; for any other file the name over it and its row in the folder say which one it is.
const openFile = node => node._fileView?.snapshot?.() ?? null;
const OPEN_FILE_ROW = '.egdesk-file-tree-item[aria-current="true"]';
const pathsOf = nodes => every(nodes, node => [node.path, node.filePath, node._filePath, node.relativePath, node.fileName, dataOf(node, 'path'), dataOf(node, 'file-path'),
  openFile(node)?.path, openFile(node)?.relativePath, openFile(node)?.document?.relativePath, node.querySelector?.('.egdesk-file-title')?.textContent, node.querySelector?.(OPEN_FILE_ROW)?.dataset?.relativePath, ...['_sourceRef', 'sourceRef', '_fileRecord', 'source', 'meta'].flatMap(name => [node[name]?.path, node[name]?.relativePath, node[name]?.name])]);

/** A title safe to send: one line of at most 80 characters without control characters, addresses, folders or contacts. null: the title itself keeps its card at home. */
function safeTitle(raw, kind) {
  if (kind === 'terminal') return kindName(kind);
  let title = String(raw ?? '').slice(0, 4096).toWellFormed().replace(UNSEEN, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  const isFile = boardCardIsFile(kind);
  if (looksLikeSecret(title) || namesPrivateHost(title, isFile)) return null;
  if (isFile) {
    if (titleNamesProtectedFile(title)) return null;
    title = extractSafeFileBaseName(title, { collapseAllSlashes: true });
  }
  let refused = false;
  title = title.replace(ADDRESS_IN_TEXT, written => {
    const address = asWeb(written);
    if (!webAddress(address) || sensitiveAddress(address)) { refused = true; return ''; }
    return publicHost(address) || HIDDEN_WORD;
  });
  if (refused) return null;
  title = redactLocalPathsInSnippet(redactSensitiveText(title, { placeholder: HIDDEN_WORD }), HIDDEN_WORD).replace(/\u2014/g, '-').replace(/\s+/g, ' ').trim();
  if (title.length > MAX_TITLE) title = `${title.slice(0, MAX_TITLE - 1).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
  // Covering a part can leave a name standing that was not to be read before.
  return namesPrivateHost(title, isFile) || (isFile && titleNamesProtectedFile(title)) ? null : title || kindName(kind);
}

function stateOf(nodes) {
  const said = first(nodes, node => textOf(node.status) || null);
  if (said && STATES.includes(said)) return said;
  if (said && looksLikeSecret(said)) return null;
  const is = (...flags) => nodes.some(node => flags.some(flag => node[flag] === true));
  if (is('collapsed', 'minimized') || nodes.some(node => hasClass(node, 'egd-card-collapsed'))) return '접힘';
  return is('running') ? '실행 중' : is('editing', 'dirty') ? '수정 중' : is('readOnly') ? '읽기 전용' : '열림';
}

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const tokenOf = value => (typeof value === 'string' && TOKEN.test(value) && !looksLikeSecret(value) ? value : null);

function summaryOf(entry, boundBoardId, authCardEntityId) {
  if (!isObject(entry)) return null;
  // `card`: the live card behind a summary the caller made. Both are looked at, and either one can keep the card at home.
  const nodes = isObject(entry.card) && entry.card !== entry ? [entry, entry.card] : [entry];
  const boards = nodes.flatMap(node => [node.cardBoardId, node.boardId, dataOf(node, 'board-id')]).filter(value => value != null && value !== '');
  if (!boards.length || boards.some(board => board !== boundBoardId) || nodes.some(isDocked) || boardCardMarkedPrivate(nodes, { authCardEntityId })) return null;
  const cardId = first(nodes, node => textOf(node.cardId) || textOf(node.id));
  const kind = first(nodes, node => textOf(node.kind) || KIND_CLASSES.find(([name]) => hasClass(node, name))?.[1]);
  if (!cardId || cardId.length > 512 || !BOARD_CARD_KINDS.includes(kind)) return null;
  const addresses = addressesOf(nodes), hosts = every(nodes, node => [node.host]).map(host => host.trim().replace(/\.+$/, ''));
  if (addresses.some(sensitiveAddress) || hosts.some(host => sensitiveAddress(host) || sensitiveAddress(`https://${host}/`))) return null;
  let host = '';
  if (kind === 'browser') {
    // A page whose address is not known could be a sign-in page, and so could one whose only host is no host.
    if (addresses.length ? addresses.some(address => !webAddress(address) && !BLANK_PAGE.test(address.trim())) : !hosts.length || !hosts.every(plainHost)) return null;
    host = publicHost(addresses.find(webAddress) ?? plainHost(hosts[0] ?? ''));
  }
  if (boardCardIsFile(kind) && pathsOf(nodes).some(titleNamesProtectedFile)) return null;
  if (kind === 'memo' && every(nodes, node => [node.text, node._memoRecord?.text]).some(looksLikeSecret)) return null;
  const title = safeTitle(first(nodes, node => (typeof node.title === 'string' && node.title.trim() ? node.title : null)
    ?? node._browserState?.title ?? node.querySelector?.(TITLE_PLACES)?.textContent), kind);
  const status = stateOf(nodes);
  if (!title || !status || looksLikeSecret(title)) return null;
  const widgetType = kind === 'widget' ? tokenOf(first(nodes, node => node.widgetType ?? node._widgetRecord?.widgetType ?? node.widgetRecord?.widgetType)) : null;
  // The bridge leaves this card out for an Agent whose project was withdrawn: a project that cannot be told whole keeps its card at home.
  const projectId = boardCardIsFile(kind) ? first(nodes, node => node.projectId ?? openFile(node)?.projectId ?? node._fileRecord?.project?.projectId) : null;
  if (projectId !== null && (!textOf(projectId) || projectId.length > 253 || /[\u0000-\u001f\u007f-\u009f]/.test(projectId))) return null;
  return { cardId, kind, title, status, ...(host && { host }), ...(widgetType && { widgetType }), ...(projectId && { projectId }) };
}

/**
 * The summaries of the cards open on the bound Board, as POST /chat/board/send takes them (boardCards). A card is a live card of the desk, or
 * { cardId, boardId, kind, title, status?, url?, widgetType?, projectId?, card? } with the live card as `card`.
 * excludedCount: cards left out for what they are. overLimitCount: cards past the twelfth. bindRequired: the room is bound to no Board, so no card is its own.
 */
export function filterBoardCardsForContext(cards, { boundBoardId = null, authCardEntityId = null, limit = BOARD_SHARED_CARD_LIMIT } = {}) {
  const list = Array.isArray(cards) ? cards : isObject(cards) && typeof cards[Symbol.iterator] === 'function' ? [...cards] : [];
  if (!textOf(boundBoardId)) return { cards: [], excludedCount: list.length, overLimitCount: 0, bindRequired: true };
  const max = Number.isSafeInteger(limit) && limit >= 0 ? Math.min(limit, BOARD_SHARED_CARD_LIMIT) : BOARD_SHARED_CARD_LIMIT;
  const seen = new Set(), shared = [];
  let excludedCount = 0;
  for (const entry of list) {
    let summary = null;
    try { summary = summaryOf(entry, boundBoardId, authCardEntityId); } catch {} // a card that cannot be read is not told about
    // What passes here is what the send takes: one card it would refuse must not stop the whole message.
    if (!summary || seen.has(summary.cardId) || !boardCardsForSend([summary])) { excludedCount += 1; continue; }
    seen.add(summary.cardId);
    shared.push(summary);
  }
  return { cards: shared.slice(0, max), excludedCount, overLimitCount: Math.max(0, shared.length - max), bindRequired: false };
}

const lineOf = value => (typeof value === 'string' ? value : '').toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160).toWellFormed();
const countOf = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);

/**
 * The preview of a Board Thread message: each Agent with its engine, the shared material, and the '열린 카드 맥락 포함' switch with what it adds.
 * model: { boardMultiCollab, recipients (boardDeliveryIntent), resources (its selectedResources), route, bound, includeCards, cards (filterBoardCardsForContext), onToggleCards(on) }.
 * null, and no element made, while the switch of the feature is off.
 */
export function renderBoardMultiCollabPreview(doc, model) {
  if (typeof doc?.createElement !== 'function' || model?.boardMultiCollab !== true) return null;
  const { recipients = [], resources = [], route = 'board', bound = false, includeCards = false, cards = null, onToggleCards = null } = model;
  const make = (tag, className, text = null, attributes = {}) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== null) node.textContent = text;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  };
  const listOf = (className, name, items) => { const list = make('ul', className, null, { 'aria-label': name }); list.append(...items); return list; };
  const root = make('section', 'egd-board-collab', null, { 'aria-label': BOARD_MULTI_COLLAB_TEXT.region, 'data-testid': 'board-collab-preview' });
  const notes = [];

  const members = (Array.isArray(recipients) ? recipients : []).filter(isObject).map(recipient => {
    const engine = boardEngineLabel(recipient.engine);
    const item = make('li', 'egd-board-collab-member', null, engine ? { 'data-engine': recipient.engine } : {});
    item.append(make('span', 'egd-board-collab-name', lineOf(recipient.label) || 'Agent'), ...(engine ? [make('span', 'egd-board-collab-engine', engine)] : []));
    return item;
  });
  if (members.length) root.append(listOf('egd-board-collab-members', BOARD_MULTI_COLLAB_TEXT.members, members));
  if (route === 'board' && members.length > CHAIN_MEMBER_LIMIT) notes.push(boardSendErrorText('BOARD_CHAIN_LIMIT'));

  const shared = (Array.isArray(resources) ? resources : []).map(resource => lineOf(resource?.label)).filter(Boolean).map(name => make('li', 'egd-board-collab-resource', name));
  if (shared.length) root.append(listOf('egd-board-collab-resources', BOARD_MULTI_COLLAB_TEXT.resources, shared));

  const on = bound === true && includeCards === true;
  const toggle = make('button', 'egd-board-collab-cards-toggle', BOARD_MULTI_COLLAB_TEXT.toggle, { 'aria-pressed': String(on), 'data-testid': 'board-collab-cards-toggle' });
  toggle.type = 'button';
  toggle.title = bound === true ? BOARD_MULTI_COLLAB_TEXT.toggleTitle : boardSendErrorText('BOARD_CARDS_BIND_REQUIRED');
  if (bound !== true) toggle.disabled = true;
  else if (typeof onToggleCards === 'function') toggle.addEventListener('click', () => onToggleCards(!on));
  root.append(toggle);

  if (bound !== true) notes.push(boardSendErrorText('BOARD_CARDS_BIND_REQUIRED'));
  else if (on && route !== 'board') notes.push(BOARD_MULTI_COLLAB_TEXT.roomOnly);
  else if (on) {
    const rows = (Array.isArray(cards?.cards) ? cards.cards : []).filter(isObject).map(card => {
      const item = make('li', 'egd-board-collab-card', null, BOARD_CARD_KINDS.includes(card.kind) ? { 'data-kind': card.kind } : {});
      item.append(make('span', 'egd-board-collab-card-title', lineOf(card.title) || kindName(card.kind)), make('span', 'egd-board-collab-card-state', [lineOf(card.host), lineOf(card.status)].filter(Boolean).join(' · ')));
      return item;
    });
    if (rows.length) root.append(listOf('egd-board-collab-cards', BOARD_MULTI_COLLAB_TEXT.cards, rows));
    else notes.push(BOARD_MULTI_COLLAB_TEXT.noCards);
    if (countOf(cards?.excludedCount)) notes.push(BOARD_MULTI_COLLAB_TEXT.excluded(cards.excludedCount));
    if (countOf(cards?.overLimitCount)) notes.push(BOARD_MULTI_COLLAB_TEXT.overLimit(cards.overLimitCount));
  }
  for (const note of notes) root.append(make('p', 'egd-board-collab-note', note, { role: 'status' }));
  return root;
}
