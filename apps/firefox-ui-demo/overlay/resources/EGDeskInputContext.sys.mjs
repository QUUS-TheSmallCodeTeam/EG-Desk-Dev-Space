// Local source selection/capture. Wire serialization belongs to the bridge
// contract, not to this module. Captured content never becomes instructions,
// credentials, cwd, or a grant to act on the source.
const CONTROL_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키'];
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|redacted|REDACTED)\\])\\S+`,
  'g',
);
const SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
  ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
  ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
  ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*(?:[A-Za-z0-9_.-]+=[^\s;"']*(?:;[ \t]*[A-Za-z0-9_.-]+=[^\s;"']*)*|[^\s;"'\r\n]+)/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
];
const safeStr = value => {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  try { return String(value); } catch { return ''; }
};
const sanitizeMetaText = value => safeStr(value).replace(CONTROL_BIDI_RE, '').replace(/[\uD800-\uDFFF]/gu, '');
const redactErrorText = value => {
  let out = safeStr(value)
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(CONTROL_BIDI_RE, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of SECRET_PATTERNS) out = out.replace(re, mark);
  return out.trim();
};
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
};
const clone = (value, seen = new WeakSet(), depth = 0) => {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'number') return Number.isFinite(value) ? value : null;
  if (t !== 'object') return undefined;
  if (depth > 32 || seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i++) {
      let item;
      try { item = value[i]; } catch { item = undefined; }
      const c = clone(item, seen, depth + 1);
      out.push(c === undefined ? null : c);
    }
    seen.delete(value);
    return out;
  }
  const out = {};
  let keys;
  try { keys = Object.keys(value); } catch { seen.delete(value); return out; }
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    let v;
    try { v = value[key]; } catch { continue; }
    const c = clone(v, seen, depth + 1);
    if (c !== undefined) out[key] = c;
  }
  seen.delete(value);
  return out;
};
const freeze = (value, seen = new WeakSet()) => {
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value)) freeze(child, seen);
    Object.freeze(value);
  }
  return value;
};
const clipSurrogateSafe = (value, maxChars) => {
  if (value.length <= maxChars) return value;
  let cut = maxChars;
  if (cut > 0) {
    const last = value.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  }
  return value.slice(0, cut);
};

// A document read in a File card (EGDESK_MULTIMODAL_DOCS, default off) has no working copy: it is known by the bytes that were read
// and, when only part of it goes, by its pages or sheets.
const isDocumentSource = source => safeProp(source, 'kind') === 'file' && safeProp(safeProp(source, 'sourceRef'), 'documentMode') === true;
// The part as one word, '' for the whole document, null for what is not a part.
const documentPart = range => {
  if (range == null) return '';
  if (typeof range !== 'object' || Array.isArray(range)) return null;
  const [unit, ...more] = Object.keys(range), numbers = range[unit];
  if (more.length || !['pages', 'sheets'].includes(unit) || !Array.isArray(numbers) || !numbers.length || numbers.length > 100) return null;
  // One by one: every() steps over a hole in the list.
  for (let at = 0; at < numbers.length; at++) if (!Object.hasOwn(numbers, at) || !Number.isSafeInteger(numbers[at]) || numbers[at] <= 0) return null;
  return `${unit}:${numbers.join(',')}`;
};
const isDocumentCapture = (ref, captured) => typeof captured === 'object' && !Array.isArray(captured) && captured.mode === 'document'
  && [ref.viewId, ref.fileId, captured.fileId, captured.sha256].every(word => typeof word === 'string' && word) && !ref.draftId && !ref.path && !ref.uri && !ref.url
  && captured.fileId === ref.fileId && /^[0-9a-f]{64}$/.test(captured.sha256) && captured.sha256 === ref.sha256
  && typeof captured.diskRevision === 'string' && Boolean(captured.diskRevision) && captured.diskRevision === ref.diskRevision
  && captured.range !== null && documentPart(captured.range) !== null && documentPart(captured.range) === documentPart(ref.range)
  && Object.keys(captured).every(key => ['fileId', 'mode', 'sha256', 'diskRevision', 'range'].includes(key));

export function inputSourceKey(source) {
  const ref = safeProp(source, 'sourceRef') || {};
  // A picture is what is in it: put on again from another place it is the same one.
  if (safeProp(source, 'kind') === 'picture') return JSON.stringify(['picture', safeProp(ref, 'fileId') || null]);
  return JSON.stringify([safeProp(source, 'kind'), safeProp(ref, 'viewId') || null, safeProp(ref, 'path') || null, safeProp(ref, 'uri') || null,
    safeProp(ref, 'boardId') || null, safeProp(ref, 'fileId') || null, safeProp(ref, 'draftId') || null,
    ...(isDocumentSource(source) ? [documentPart(safeProp(ref, 'range'))] : [])]);
}

export function addInputSources(current = [], sources = []) {
  const next = (Array.isArray(current) ? current : []).filter(item => item && typeof item === 'object').map(item => clone(item));
  const keys = new Set(next.map(inputSourceKey));
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || typeof source !== 'object') continue;
    const id = safeProp(source, 'id');
    const kind = safeProp(source, 'kind');
    const sourceRef = safeProp(source, 'sourceRef');
    if (!id || !['browser', 'file', 'board-element', 'picture'].includes(kind) || !sourceRef || typeof sourceRef !== 'object') continue;
    const key = inputSourceKey(source);
    if (!keys.has(key)) { next.push(clone(source)); keys.add(key); }
    else if (isDocumentSource(source)) {
      // The document was read again since: a chip of the old bytes could never be sent, so the new one stands in its place.
      const at = next.findIndex(item => inputSourceKey(item) === key);
      if (['sha256', 'diskRevision'].some(name => safeProp(next[at].sourceRef, name) !== safeProp(sourceRef, name))) next[at] = clone(source);
    }
  }
  return next;
}

export const removeInputSource = (sources, id) => (Array.isArray(sources) ? sources : [])
  .filter(source => source && typeof source === 'object' && safeProp(source, 'id') !== id)
  .map(item => clone(item));

export function captureAttachment(source, snapshot = null, capturedAt = Date.now(), managedFileView = null) {
  if (!source || typeof source !== 'object' || !source.sourceRef || typeof source.sourceRef !== 'object') {
    throw new Error('선택한 자료의 실제 캡처가 필요합니다.');
  }
  const ref = source.sourceRef;
  const kind = source.kind === 'board-element' ? 'board' : source.kind;
  if (kind === 'file' && ref.draftId && !managedFileView) {
    throw new Error('작업사본의 현재 내용을 확인한 뒤 첨부해 주세요.');
  }
  const isDocument = isDocumentSource(source);
  if (isDocument && !managedFileView) throw new Error('문서의 현재 내용을 확인한 뒤 첨부해 주세요.');
  if (isDocument && !isDocumentCapture(ref, managedFileView)) throw new Error('첨부한 문서가 바뀌었거나 확인되지 않습니다. 첨부를 빼고 다시 첨부해 주세요.');
  if (!isDocument && managedFileView && (kind !== 'file' || !ref.viewId || ref.path || ref.uri || ref.url
      || managedFileView.fileId !== ref.fileId || managedFileView.draftId !== ref.draftId
      || typeof managedFileView.head !== 'string' || !managedFileView.head
      || !Number.isSafeInteger(managedFileView.revision) || managedFileView.revision < 0
      || Object.keys(managedFileView).some(key => !['fileId', 'draftId', 'head', 'revision'].includes(key)))) {
    throw new Error('선택한 작업사본의 고정 캡처를 확인하지 못했습니다. 다시 첨부해 주세요.');
  }
  const attachment = { id: source.id, kind, label: source.label, capturedAt: snapshot?.capturedAt || capturedAt,
    sourceRef: { kind, resourceId: managedFileView?.fileId || ref.path || ref.uri || ref.viewId,
      ...(ref.path ? { path: ref.path } : {}), ...(ref.uri ? { url: ref.uri } : {}),
      ...(kind === 'browser' && ref.profileId ? { browserProfileId: ref.profileId } : {}),
      ...(kind === 'browser' && ref.accountId ? { siteAccount: ref.accountId } : {}),
      ...(ref.viewId ? { viewId: ref.viewId } : {}) },
    captureScope: { type: kind === 'file' ? 'file' : kind === 'browser' ? 'document-text' : 'board-selection' },
  };
  if (managedFileView) attachment.managedFileView = clone(managedFileView);
  if (source.kind !== 'file') {
    if (!snapshot?.content || snapshot.sourceId !== source.id) throw new Error('선택한 자료의 실제 캡처가 필요합니다.');
    attachment.content = { text: snapshot.content.text, mime: snapshot.content.mime, truncated: snapshot.content.truncated };
    attachment.captureScope.locator = snapshot.content.boundary;
  }
  return attachment;
}

export function assertInputContextScope(reference, scope) {
  if (reference?.contextScope && ['engineId', 'engineProfileId', 'clientThreadId'].some(key => reference.contextScope[key] !== scope?.[key])) {
    throw new Error('이 고정 캡처는 다른 엔진 또는 대화에 속해 있습니다. 원래 대화에서 확인해 주세요.');
  }
}

// Snapshot the read boundary, never remap a client ID or grant permission.
// Restored rooms now use the same stable pair for reads, resume and new
// captures. The helper still verifies its durable binding/account/profile.
export function inputReadContext(reference, currentScope, opts = {}) {
  const { thread, accountKey = null, cachedAccountKey = null } = opts && typeof opts === 'object' ? opts : {};
  const origin = reference?.contextScope, retained = thread?.retainedNativeBinding;
  assertInputContextScope(reference, currentScope);
  const restored = currentScope?.engineId === 'codex' && !!retained?.conversationId;
  if (restored) {
    if (origin?.engineId !== 'codex'
        || !currentScope.engineProfileId || origin.engineProfileId !== currentScope.engineProfileId
        || !currentScope.conversationId || thread?.conversationId !== currentScope.conversationId
        || retained?.conversationId !== currentScope.conversationId
        || !origin.clientThreadId || retained.clientThreadId !== origin.clientThreadId || currentScope.clientThreadId !== origin.clientThreadId
        || origin.conversationId && origin.conversationId !== currentScope.conversationId
        || !accountKey || thread.bindingState !== 'verified' || thread.bindingAccountKey !== accountKey
        || retained.accountKey !== accountKey || cachedAccountKey && cachedAccountKey !== accountKey
        || !reference.sourceId || reference.snapshotId !== reference.sourceId || !reference.hash) {
      throw new Error('복원된 대화와 고정 캡처의 원래 연결을 확인하지 못했습니다.');
    }
  }
  // Freeze copies of both current and retained scopes. Recomputing this value
  // after an await detects mutation without rewriting the persisted reference.
  const scopeCopy = currentScope === undefined ? null : clone(currentScope);
  return freeze({ scope: scopeCopy, restored, fence: {
    threadId: thread?.id || null, currentScope: scopeCopy === null ? null : clone(currentScope), accountKey, cachedAccountKey,
    bindingAccountKey: thread?.bindingAccountKey || null, bindingState: thread?.bindingState || null,
    retained: clone(retained || null), reference: clone({ sourceId: reference?.sourceId, snapshotId: reference?.snapshotId,
      hash: reference?.hash, contextScope: origin || null }),
  } });
}

export function assertRestoredInputCapture(snapshot, capture, reference, context) {
  if (!context.restored) return;
  const scope = context.scope, deliveredConversation = snapshot.delivered?.binding?.conversationId;
  if (snapshot.id !== reference.sourceId || snapshot.id !== reference.snapshotId || snapshot.hash !== reference.hash
      || capture?.sourceId !== snapshot.id || capture.hash !== snapshot.hash || capture.clientThreadId !== scope.clientThreadId
      || capture.engine?.engineId !== scope.engineId || capture.engine?.engineProfileId !== scope.engineProfileId
      || snapshot.delivered && deliveredConversation !== scope.conversationId
      || !(deliveredConversation === scope.conversationId || snapshot.bindings?.some(binding => binding?.conversationId === scope.conversationId))) {
    throw new Error('복원된 대화와 고정 캡처의 원래 연결을 확인하지 못했습니다.');
  }
}

export function capturedInputReference(source, receipt, contextScope = null) {
  if (!receipt?.sourceId || receipt.snapshotId !== receipt.sourceId || !receipt.hash || !receipt.sourceRef
      || receipt.id !== source.id) throw new Error('캡처 저장 확인이 올바르지 않습니다.');
  if (contextScope) assertInputContextScope(receipt, contextScope);
  if (contextScope?.engineId === 'claude' && receipt.truncated === true) throw new Error('선택한 자료가 일부만 캡처되어 보내지 않았습니다. 초안과 선택 자료는 유지됩니다.');
  return freeze({ ...clone(receipt), localSource: clone(source), ...(contextScope ? { contextScope: clone(contextScope) } : {}) });
}

// A named, bounded rendered-text capture, not a raw DOM dump or whole-page
// coverage claim. Text-node bytes/whitespace are retained; form/editable values
// and hidden/script/style content are deliberately outside this boundary.
export function captureDocumentText(doc, opts = {}) {
  const maxChars = opts && typeof opts === 'object' && opts.maxChars !== undefined ? opts.maxChars : Infinity;
  const limit = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : Infinity;
  let win = null, root = null, filter = null;
  try {
    win = doc?.defaultView || null;
    root = doc?.body || doc?.documentElement || null;
    filter = win?.NodeFilter || null;
  } catch {
    throw new Error('페이지 본문을 읽을 수 없습니다.');
  }
  if (!root || !win || !filter || typeof doc?.createTreeWalker !== 'function') throw new Error('페이지 본문을 읽을 수 없습니다.');
  const visibility = new WeakMap();
  const visiting = new WeakSet();
  const visible = node => {
    if (!node || typeof node !== 'object') return true;
    if (visibility.has(node)) return visibility.get(node);
    if (visiting.has(node)) return true;
    visiting.add(node);
    let result = false;
    try {
      const tagName = typeof node.tagName === 'string' ? node.tagName : '';
      const excluded = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|INPUT|TEXTAREA|SELECT|OPTION)$/i.test(tagName)
        || Boolean(node.isContentEditable) || Boolean(node.hidden) || node.getAttribute?.('aria-hidden') === 'true';
      if (!excluded) {
        const style = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(node) : null;
        if (style) {
          result = style.display !== 'none' && style.visibility !== 'hidden'
            && style.visibility !== 'collapse' && Number(style.opacity) !== 0 && visible(node.parentElement);
        }
      }
    } catch {
      result = false;
    } finally {
      visiting.delete(node);
    }
    visibility.set(node, result);
    return result;
  };
  let walker;
  try {
    walker = doc.createTreeWalker(root, filter.SHOW_TEXT, {
      acceptNode: node => {
        try {
          return node?.nodeValue?.trim() && visible(node.parentElement) ? filter.FILTER_ACCEPT : filter.FILTER_REJECT;
        } catch {
          return filter.FILTER_REJECT;
        }
      },
    });
  } catch {
    throw new Error('페이지 본문을 읽을 수 없습니다.');
  }
  let text = '', truncated = false, nodes = 0;
  while (true) {
    let node;
    try { node = walker.nextNode(); } catch { break; }
    if (!node) break;
    const rawVal = typeof node.nodeValue === 'string' ? node.nodeValue : '';
    const value = `${nodes ? '\n' : ''}${rawVal}`;
    if (text.length + value.length > limit) {
      text += clipSurrogateSafe(value, limit - text.length); truncated = true; break;
    }
    text += value; nodes++;
  }
  let url = '', title = '';
  try { url = typeof win.location?.href === 'string' ? win.location.href : ''; } catch {}
  try { title = typeof doc.title === 'string' ? doc.title : ''; } catch {}
  return {
    text, mime: 'text/plain', truncated, capturedAt: Date.now(),
    url, title,
    boundary: `loaded DOM visible text nodes; excludes form/editable/hidden content, child frames and not-loaded content${truncated ? `; partial prefix ${text.length} characters; remaining text not captured` : '; all text within this boundary'}`,
    capturedChars: text.length,
    coverage: { scope: 'loaded-dom-visible-text', completeDocument: false, completeWithinBoundary: !truncated,
      excluded: ['form-values', 'editable-content', 'hidden-content', 'child-frames', 'not-loaded-content'] },
  };
}

export function inputSnapshot(source, captured, opts = {}) {
  const { id, capturedAt = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  if (!source || typeof source !== 'object' || !source.sourceRef || typeof source.sourceRef !== 'object') {
    throw new Error('실제 캡처 본문이 없습니다.');
  }
  if (typeof captured?.text !== 'string') throw new Error('실제 캡처 본문이 없습니다.');
  if (source.kind === 'browser' && source.sourceRef.uri !== captured.url) {
    throw new Error('첨부 후 페이지 주소가 바뀌었습니다. 현재 페이지를 다시 첨부해 주세요.');
  }
  const text = captured.text;
  return freeze({
    id, sourceId: source.id, kind: source.kind, label: source.label,
    sourceRef: clone(source.sourceRef), capturedAt: captured.capturedAt || capturedAt,
    content: { mime: captured.mime || 'text/plain', text,
      truncated: captured.truncated === true || captured.text.length > text.length,
      boundary: captured.boundary || 'selected-source-text', capturedChars: text.length,
      coverage: { ...clone(captured.coverage || { scope: 'selected-source-text', completeDocument: false }),
        completeWithinBoundary: captured.truncated !== true && captured.text.length === text.length },
      ...(Number.isFinite(captured.totalBytes) ? { totalBytes: captured.totalBytes } : {}),
    },
    // Spatial context is a separate relevance signal, never canonical content.
    executionContext: captured.executionContext ? clone(captured.executionContext) : null,
  });
}

export async function captureInputSources(sources, adapters, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const result = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || typeof source !== 'object') continue;
    const capture = adapters && typeof adapters === 'object' && Object.hasOwn(adapters, source.kind) ? adapters[source.kind] : null;
    const label = sanitizeMetaText(source.label || source.kind || '자료');
    if (typeof capture !== 'function') throw new Error(`지원하지 않는 첨부: ${label}`);
    try {
      const captured = await capture(clone(source));
      const nextId = typeof opts.nextId === 'function' ? opts.nextId() : undefined;
      result.push(inputSnapshot(source, captured, { id: nextId, capturedAt: typeof opts.now === 'function' ? opts.now() : undefined }));
    } catch (error) {
      const rawMsg = safeProp(error, 'message') ?? (typeof error === 'string' ? error : '');
      const cleanMsg = redactErrorText(rawMsg) || '실제 캡처 본문이 없습니다.';
      throw Object.assign(new Error(`${label}: ${cleanMsg}`), { sourceId: source.id });
    }
  }
  return freeze(result);
}

export function inputSourceLocation(source) {
  if (source?.kind === 'file' && source?.sourceRef?.draftId) return '파일 카드 · 현재 작업사본';
  if (isDocumentSource(source)) return '파일 카드 · 읽기 전용 문서';
  // A Canvas element has no address of its own, and the desk's number for it says nothing to a person.
  return source?.sourceRef?.path || source?.sourceRef?.uri || source?.sourceRef?.url || '';
}

export const INPUT_CONTEXT_COPY = Object.freeze({
  deliveryRecordUnavailable: '전달된 자료 기록을 확인할 수 없습니다.',
  binaryBoundary: (byteLength) => `보관된 바이너리 원문 · ${byteLength}바이트 · 텍스트 미리보기 없음`,
  deliveredTextAria: '실제로 전달된 원문',
  captureChecksum: (hash) => `캡처 확인값: ${String(hash).slice(0, 12)}`,
  rangeChecksum: (hash) => `표시 범위 확인값: ${String(hash).slice(0, 12)}`,
  techSummary: '기술 정보',
  captureHashFull: (hash) => `캡처 전체 해시: ${hash}`,
  rangeHashFull: (hash) => `표시 범위 전체 해시: ${hash}`,
});

export function storedSnapshotForView(stored, reference = null) {
  const capture = stored?.capture;
  const source = stored?.source;
  const binary = source?.text === null && source.range === null && source.rangeHash === null;
  if (!capture?.sourceId || !capture.hash || source?.role !== 'source' || source.hash !== capture.hash
      || (!binary && (!source.rangeHash || typeof source.text !== 'string'
        || !Number.isInteger(source.range?.startLine) || !Number.isInteger(source.range?.endLine)))) throw new Error('저장된 원문 응답을 읽을 수 없습니다.');
  if (reference && (reference.sourceId !== capture.sourceId || reference.hash !== capture.hash)) throw new Error('요청한 고정 캡처와 다른 응답입니다.');
  const delivered = stored.delivered;
  if (delivered != null && (delivered.role !== 'agent_input' || !delivered.packetId || !delivered.hash
      || typeof delivered.text !== 'string' || delivered.deliveryStatus !== 'sent-to-app-server')) throw new Error(INPUT_CONTEXT_COPY.deliveryRecordUnavailable);
  return freeze({ id: capture.sourceId, hash: capture.hash, rangeHash: source.rangeHash, label: reference?.localSource?.label || '저장된 입력',
    sourceRef: clone(capture.sourceRef || {}), capturedAt: capture.capturedAt,
    storedRole: 'source', binary, range: source.range ? clone(source.range) : null, nextLine: source.nextLine ?? null,
    delivered: delivered == null ? null : clone(delivered), bindings: clone(stored.bindings || []),
    content: { text: source.text, mime: source.mime, truncated: capture.truncated === true,
      boundary: binary ? INPUT_CONTEXT_COPY.binaryBoundary(source.byteLength)
        : `${capture.captureScope?.type || 'capture'} · 원문 ${source.range.startLine}–${source.range.endLine} / ${source.range.totalLines ?? '?'}행${capture.captureScope?.locator ? ` · ${capture.captureScope.locator}` : ''}`,
      coverage: { completeDocument: false, scope: 'stored-source-page' } },
  });
}

export function projectionRange(range = {}) {
  if (!range || typeof range !== 'object' || Array.isArray(range)) {
    throw new Error('지원하지 않는 캡처 행 범위입니다. 한 페이지는 최대 500행입니다.');
  }
  const startLine = range.startLine ?? 1;
  const endLine = range.endLine ?? startLine + 199;
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine || endLine - startLine >= 500
      || Object.keys(range).some(key => !['startLine', 'endLine'].includes(key))) throw new Error('지원하지 않는 캡처 행 범위입니다. 한 페이지는 최대 500행입니다.');
  return { startLine, endLine };
}
export function inputEvidenceSnapshot(stored, reference) {
  if (!reference || typeof reference !== 'object') throw new Error('저장된 근거의 요청 행 범위와 응답이 달라 로드하지 않았습니다.');
  const snapshot = storedSnapshotForView(stored, reference);
  if (snapshot.binary) throw new Error('이 원문은 텍스트 근거로 표시할 수 없습니다.');
  const requested = reference.presentationRange || {};
  const { startLine, endLine } = projectionRange(requested);
  if (snapshot.range.startLine !== startLine || (requested.endLine !== undefined && snapshot.range.endLine !== endLine)) {
    throw new Error('저장된 근거의 요청 행 범위와 응답이 달라 로드하지 않았습니다.');
  }
  return snapshot;
}
export const inputEvidenceKey = reference => {
  if (!reference || typeof reference !== 'object') throw new Error('지원하지 않는 캡처 행 범위입니다. 한 페이지는 최대 500행입니다.');
  const requested = reference.presentationRange;
  const range = projectionRange(requested === undefined ? {} : requested);
  // An omitted end can be clipped to the capture length, while an explicitly
  // requested end must be returned exactly. Keep explicit keys unchanged,
  // including a present null end, which the reader normalizes as explicit.
  const endKey = requested?.endLine === undefined ? null : range.endLine;
  return JSON.stringify([reference.sourceId, reference.hash, range.startLine, endKey]);
};

// Tracking is separate from the immutable capture. Absence is not freshness,
// and an active entry only describes the helper's declared tracking boundary.
export function inputSourceTrackingConversation(snapshot, capture, referenceScope, scope) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const conversationId = scope?.conversationId;
  if (scope?.engineId !== 'codex' || !conversationId || capture?.sourceId !== snapshot.id || capture.hash !== snapshot.hash) return null;
  const claims = [capture.engine, referenceScope].filter(Boolean);
  if (!claims.length || claims.some(claim => claim.engineId !== scope.engineId || claim.engineProfileId !== scope.engineProfileId
      || claim.clientThreadId && claim.clientThreadId !== scope.clientThreadId || claim.conversationId && claim.conversationId !== conversationId)) return null;
  if (capture.clientThreadId && capture.clientThreadId !== scope.clientThreadId) return null;
  const deliveredConversation = snapshot.delivered?.binding?.conversationId;
  // One capture can be bound to A and B with different tracking states. Never
  // label B's historical payload using A's state, even when the source matches.
  if (snapshot.delivered && deliveredConversation !== conversationId) return null;
  return deliveredConversation === conversationId || snapshot.bindings?.some(binding => binding?.conversationId === conversationId)
    ? conversationId : null;
}

export function inputSourceChangeState(response, opts = {}) {
  const { conversationId, sourceId } = opts && typeof opts === 'object' ? opts : {};
  if (!conversationId || !sourceId || response?.conversationId !== conversationId || !Array.isArray(response.sources)) {
    throw new Error('Source tracking response does not match this conversation');
  }
  const matches = response.sources.filter(source => source?.sourceId === sourceId);
  if (!matches.length) return Object.freeze({ state: 'missing', conversationId, sourceId });
  if (matches.length !== 1 || !['active', 'stale'].includes(matches[0].state)) throw new Error('Invalid source tracking state');
  const source = matches[0];
  const changedAt = source.state === 'stale' && Number.isFinite(source.changedAt) && source.changedAt >= 0
    && Number.isFinite(new Date(source.changedAt).getTime()) ? source.changedAt : null;
  return Object.freeze({ state: source.state, conversationId, sourceId, changedAt,
    reason: source.state === 'stale' ? ['fileChanged', 'navigated'].includes(source.reason) ? source.reason : 'unknown' : null });
}

export function updateInputSourceChange(node, value, scrollBody = null) {
  if (!node || typeof node.setAttribute !== 'function' || !value || typeof value !== 'object') return;
  const messages = {
    loading: '원본 변경 정보 확인 중', active: '추적 범위에서 감지된 변경 없음',
    missing: '변경 추적 기록 없음 · 최신 여부 미확인', failed: '원본 변경 정보를 확인하지 못했습니다',
  };
  const staleReasons = { fileChanged: '캡처 후 파일 변경 감지', navigated: '캡처 후 브라우저 페이지 이동 감지' };
  const state = typeof value.state === 'string' ? value.state : 'failed';
  const reason = typeof value.reason === 'string' ? value.reason : '';
  const text = state === 'stale'
    ? (Object.hasOwn(staleReasons, reason) ? staleReasons[reason] : '캡처 후 원본 변경 감지')
    : (Object.hasOwn(messages, state) ? messages[state] : messages.failed);
  let before = null, top = 0, left = 0, scale = NaN, anchor = null, offset = null;
  if (scrollBody) {
    try {
      before = scrollBody.getBoundingClientRect?.() || null;
      top = scrollBody.scrollTop;
      left = scrollBody.scrollLeft;
      scale = before?.height / scrollBody.offsetHeight;
      anchor = top > 0 && Number.isFinite(scale) && scale > 0
        ? [...(scrollBody.querySelectorAll?.('[data-testid="chat-input-delivery"], [data-testid="chat-input-source-details"], pre') || [])]
          .find(part => part.getBoundingClientRect().bottom > before.top)
        : null;
      offset = anchor ? anchor.getBoundingClientRect().top - before.top : null;
    } catch {
      before = null; anchor = null; offset = null; scale = NaN;
    }
  }
  node.setAttribute('data-state', state);
  node.setAttribute('data-source-id', typeof value.sourceId === 'string' ? value.sourceId : '');
  node.setAttribute('data-conversation-id', typeof value.conversationId === 'string' ? value.conversationId : '');
  node.setAttribute('data-reason', state === 'stale' ? reason : '');
  // Only this line changes. The source, delivery, selection and focused input
  // nodes are never replaced or focused by a tracking response.
  node.textContent = text;
  if (state === 'stale' && Number.isFinite(value.changedAt) && Number.isFinite(new Date(value.changedAt).getTime()) && node.ownerDocument?.createElement) {
    const time = node.ownerDocument.createElement('time');
    time.setAttribute('data-testid', 'chat-input-change-detected-at');
    time.setAttribute('datetime', new Date(value.changedAt).toISOString());
    time.textContent = new Date(value.changedAt).toLocaleString();
    node.appendChild(node.ownerDocument.createTextNode(' · 감지 시각 ')); node.appendChild(time);
  }
  if (scrollBody) {
    try {
      const next = anchor ? scrollBody.scrollTop + (anchor.getBoundingClientRect().top - scrollBody.getBoundingClientRect().top - offset) / scale : top;
      if (Number.isFinite(next) && scrollBody.scrollTop !== next) scrollBody.scrollTop = next;
      if (Number.isFinite(left) && scrollBody.scrollLeft !== left) scrollBody.scrollLeft = left;
    } catch {}
  }
}

// Small DOM projections shared by the draft preview and historical inspector.
export function inputSnapshotView(doc, snapshot, opts = {}) {
  const { includeDelivered = true, sourceChange = null } = opts && typeof opts === 'object' ? opts : {};
  const make = (tag, value, attributes = {}) => {
    const node = doc.createElement(tag);
    for (const [key, val] of Object.entries(attributes)) node.setAttribute(key, String(val));
    if (value != null) node.appendChild(doc.createTextNode(String(value)));
    return node;
  };
  const root = make('article', null, { class: 'egd-input-snapshot', 'data-testid': 'chat-input-snapshot', 'data-snapshot-id': sanitizeMetaText(snapshot?.id) });
  root.appendChild(make('h4', sanitizeMetaText(snapshot?.label)));
  const range = snapshot?.range ? ` · ${snapshot.range.startLine}–${snapshot.range.endLine} / ${snapshot.range.totalLines ?? '?'}행` : '';
  root.appendChild(make('p', `원문 캡처${range}${snapshot?.content?.truncated ? ' · 일부 캡처' : ''}${snapshot?.binary ? ' · 텍스트 보기 없음' : ''}`,
    { role: 'status', class: 'egd-input-snapshot-status', 'data-testid': 'chat-input-source-label' }));
  if (sourceChange) {
    const change = make('p', null, { role: 'status', class: 'egd-input-snapshot-status', 'data-testid': 'chat-input-source-change' });
    updateInputSourceChange(change, sourceChange);
    root.appendChild(change);
  }
  if (includeDelivered && snapshot?.storedRole === 'source') {
    if (!snapshot.delivered) root.appendChild(make('p', '전달 기록 없음', { class: 'egd-input-snapshot-status', 'data-testid': 'chat-input-delivery-status' }));
    else {
      const delivery = snapshot.delivered;
      const details = make('details', null, { 'data-testid': 'chat-input-delivery', 'data-packet-id': sanitizeMetaText(delivery.packetId) });
      details.appendChild(make('summary', '전달된 입력 보기'));
      const metadata = make('details', null, { class: 'egd-input-snapshot-metadata', 'data-testid': 'chat-input-delivery-details' });
      metadata.appendChild(make('summary', '전달 정보'));
      metadata.appendChild(make('p', 'App Server 전달 기록입니다. 모델의 수신·완독·작업 완료를 뜻하지 않습니다.'));
      metadata.appendChild(make('p', `${sanitizeMetaText(delivery.mode) || '입력'} · packet ${sanitizeMetaText(delivery.packetId)} · hash ${sanitizeMetaText(delivery.hash)}`));
      metadata.appendChild(make('p', `Answer: ${sanitizeMetaText(delivery.binding?.answerId) || '미확인'} · Run: ${sanitizeMetaText(delivery.binding?.runId) || '미확인'}`));
      details.appendChild(metadata);
      details.appendChild(make('pre', delivery.text, { tabindex: '0', 'aria-label': INPUT_CONTEXT_COPY.deliveredTextAria }));
      root.appendChild(details);
    }
  }
  const metadata = make('details', null, { class: 'egd-input-snapshot-metadata', 'data-testid': 'chat-input-source-details' });
  metadata.appendChild(make('summary', '출처 및 캡처 정보'));
  const capturedDate = Number.isFinite(snapshot?.capturedAt) && Number.isFinite(new Date(snapshot.capturedAt).getTime())
    ? new Date(snapshot.capturedAt).toLocaleString()
    : '';
  metadata.appendChild(make('p', capturedDate));
  if (inputSourceLocation(snapshot)) metadata.appendChild(make('p', sanitizeMetaText(inputSourceLocation(snapshot)), { class: 'egd-input-source-location' }));
  metadata.appendChild(make('p', sanitizeMetaText(snapshot?.content?.boundary)));
  if (snapshot?.hash) metadata.appendChild(make('p', INPUT_CONTEXT_COPY.captureChecksum(sanitizeMetaText(snapshot.hash))));
  if (snapshot?.rangeHash) metadata.appendChild(make('p', INPUT_CONTEXT_COPY.rangeChecksum(sanitizeMetaText(snapshot.rangeHash))));
  if (snapshot?.hash || snapshot?.rangeHash) {
    const tech = make('details', null, { class: 'egd-input-snapshot-tech', 'data-testid': 'chat-input-source-tech' });
    tech.appendChild(make('summary', INPUT_CONTEXT_COPY.techSummary));
    if (snapshot.hash) tech.appendChild(make('p', INPUT_CONTEXT_COPY.captureHashFull(sanitizeMetaText(snapshot.hash))));
    if (snapshot.rangeHash) tech.appendChild(make('p', INPUT_CONTEXT_COPY.rangeHashFull(sanitizeMetaText(snapshot.rangeHash))));
    metadata.appendChild(tech);
  }
  metadata.appendChild(make('p', '명시된 원문 캡처 범위입니다. 전달된 입력과 모델의 완독 여부는 별개입니다.'));
  root.appendChild(metadata);
  if (snapshot?.content?.text != null) root.appendChild(make('pre', snapshot.content.text, { tabindex: '0', 'aria-label': '당시 캡처 본문' }));
  return root;
}

// ── CTX-04: what changed since it was sent, and this send's scope ──
// GET /context/sources lists, for one conversation, the sources the Agent
// already received (ids, kinds, card ids, states, reason codes; never paths
// or URLs). Read per card: a composer attachment of a card whose earlier
// capture went stale shows '바뀜'; a stale card not attached again is named
// in the pre-send preview, where it can be attached again. Absence is not
// freshness: no entry means "not tracked", never "unchanged".
const CHANGE_REASON_TEXT = Object.freeze({ fileChanged: '보낸 뒤 파일이 바뀜', navigated: '보낸 뒤 페이지가 바뀜' });
export const SEND_SCOPE_TEXT = Object.freeze({
  title: '이번에 Agent가 볼 자료',
  none: '붙인 자료 없음 · 메시지만 보냅니다',
  boundary: '고른 자료만 보냅니다. 보이는 화면이나 책상 전체는 보내지 않습니다.',
  changedNote: '바뀌었다는 사실만 알립니다(내용 없음). 다시 붙이면 지금 내용을 보냅니다.',
  attachedChanged: '이전에 보낸 뒤 바뀜 · 이번에 지금 내용을 다시 캡처해 보냅니다',
});

export function sourceChangeIndex(response, conversationId) {
  if (!conversationId || response?.conversationId !== conversationId || !Array.isArray(response.sources)) return null;
  const byView = new Map();
  for (const source of response.sources.slice(0, 256)) {
    if (!source || typeof source.viewId !== 'string' || !source.viewId || source.viewId.length > 300
        || !['active', 'stale'].includes(source.state) || !['browser', 'file'].includes(source.kind)) continue;
    const changedAt = source.state === 'stale' && Number.isFinite(source.changedAt) && source.changedAt >= 0
      && Number.isFinite(new Date(source.changedAt).getTime()) ? source.changedAt : null;
    const entry = Object.freeze({ viewId: source.viewId, kind: source.kind, state: source.state, changedAt,
      reason: source.state === 'stale' ? (typeof source.reason === 'string' && Object.hasOwn(CHANGE_REASON_TEXT, source.reason) ? source.reason : 'unknown') : null });
    const previous = byView.get(source.viewId);
    // One card can have several earlier captures: any stale one marks it, newest first.
    if (!previous || (entry.state === 'stale' && (previous.state !== 'stale' || (entry.changedAt ?? 0) > (previous.changedAt ?? 0)))) byView.set(source.viewId, entry);
  }
  return Object.freeze({ conversationId, byView });
}

// When to read GET /context/sources again for one room: at most once per
// CONTEXT_SOURCE_REFRESH_MS. A draw asks plainly (skipped inside the window);
// a run event that can change sources (a tool result, a context read, a
// change notice, the end of the run) asks with signal: inside the window it
// leaves one trailing read for when the window ends, so the change is still
// picked up without a second read inside the window.
export const CONTEXT_SOURCE_REFRESH_MS = 15000;
export const CONTEXT_SOURCE_REFRESH_EVENTS = Object.freeze(['activity.completed', 'context.read.completed', 'context.sources.changed', 'run.completed']);
export const contextSourceRefreshSignal = eventName => CONTEXT_SOURCE_REFRESH_EVENTS.includes(eventName);
export function contextSourceRefreshPlan(opts = {}) {
  const { cached = null, key, now, signal = false, trailing = false, intervalMs = CONTEXT_SOURCE_REFRESH_MS } = opts && typeof opts === 'object' ? opts : {};
  if (!cached || cached.key !== key) return { read: true, delayMs: null };
  const safeInterval = Number.isFinite(intervalMs) && intervalMs >= 0 ? intervalMs : CONTEXT_SOURCE_REFRESH_MS;
  const elapsed = now - cached.at;
  if (!cached.loading && (!Number.isFinite(elapsed) || elapsed >= safeInterval || elapsed < 0)) return { read: true, delayMs: null };
  if (!signal || trailing) return { read: false, delayMs: null };
  return { read: false, delayMs: Number.isFinite(elapsed) ? Math.max(0, safeInterval - Math.max(0, elapsed)) : safeInterval };
}

// Stable comparison key: redraw only when what the chips show changes.
export const sourceChangeIndexKey = index => index && typeof index.byView?.values === 'function'
  ? JSON.stringify([index.conversationId, [...index.byView.values()].filter(entry => entry?.state === 'stale').map(entry => [entry.viewId, entry.reason, entry.changedAt]).sort()])
  : null;

export function sourceChangeText(entry) {
  return entry?.state === 'stale' ? (typeof entry.reason === 'string' && Object.hasOwn(CHANGE_REASON_TEXT, entry.reason) ? CHANGE_REASON_TEXT[entry.reason] : '보낸 뒤 원본이 바뀜') : '';
}

// '바뀜' for one composer attachment, or null.
export function attachmentChange(source, index) {
  const viewId = source?.sourceRef?.viewId;
  const entry = viewId ? index?.byView?.get(viewId) : null;
  if (entry?.state !== 'stale') return null;
  return Object.freeze({ label: '바뀜', title: `${sourceChangeText(entry)} · ${SEND_SCOPE_TEXT.attachedChanged}`, reason: entry.reason, changedAt: entry.changedAt });
}

/**
 * The pre-send preview: every attached source and briefing input (each can
 * be removed) and every changed earlier source not attached now (each can be
 * attached again while its card is on screen). labelFor(viewId) names a card;
 * canAttach(viewId) says whether the screen can capture it now.
 */
export function sendScopePreview(opts = {}) {
  const { inputSources = [], briefingInputs = [], changeIndex = null, labelFor = () => null, canAttach = () => false } = opts && typeof opts === 'object' ? opts : {};
  const items = [];
  const attachedViews = new Set();
  for (const source of Array.isArray(inputSources) ? inputSources : []) {
    const id = safeProp(source, 'id');
    if (!id) continue;
    const viewId = safeProp(safeProp(source, 'sourceRef'), 'viewId') || null;
    if (viewId) attachedViews.add(viewId);
    const changed = attachmentChange(source, changeIndex);
    const label = sanitizeMetaText(safeProp(source, 'label')) || '자료';
    items.push(Object.freeze({ key: `source:${id}`, origin: 'attached', kind: safeProp(source, 'kind') || null, label,
      note: changed ? SEND_SCOPE_TEXT.attachedChanged : '', changed: !!changed, action: 'remove', sourceId: id }));
  }
  for (const reference of Array.isArray(briefingInputs) ? briefingInputs : []) {
    const sourceId = safeProp(reference, 'sourceId');
    if (!sourceId) continue;
    items.push(Object.freeze({ key: `briefing:${sourceId}`, origin: 'briefing', kind: 'briefing', label: '브리핑 근거',
      note: '', changed: false, action: 'remove', sourceId }));
  }
  const changed = [];
  for (const entry of changeIndex?.byView?.values?.() || []) {
    if (!entry || entry.state !== 'stale' || attachedViews.has(entry.viewId)) continue;
    let available = false;
    try { available = canAttach(entry.viewId) === true; } catch {}
    let label = null;
    try { const rawLabel = labelFor(entry.viewId); label = typeof rawLabel === 'string' ? sanitizeMetaText(rawLabel) : null; } catch {}
    changed.push(Object.freeze({ key: `changed:${entry.viewId}`, origin: 'changed', kind: entry.kind,
      label: label || (entry.kind === 'browser' ? '브라우저' : '파일'), note: sourceChangeText(entry), changed: true,
      action: available ? 'add' : null, viewId: entry.viewId, changedAt: entry.changedAt }));
  }
  changed.sort((a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0) || (a.viewId < b.viewId ? -1 : 1));
  const sent = items.length;
  return Object.freeze({
    items: Object.freeze([...items, ...changed]),
    sentCount: sent, changedCount: changed.length,
    summary: sent ? `${SEND_SCOPE_TEXT.title} ${sent}개${changed.length ? ` · 보낸 뒤 바뀐 자료 ${changed.length}개` : ''}`
      : changed.length ? `${SEND_SCOPE_TEXT.none} · 보낸 뒤 바뀐 자료 ${changed.length}개` : SEND_SCOPE_TEXT.none,
    boundary: SEND_SCOPE_TEXT.boundary,
    changedNote: changed.length ? SEND_SCOPE_TEXT.changedNote : '',
  });
}
