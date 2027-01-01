// Outer File Card lifecycle. Opaque service IDs are retained for revalidation;
// neither a saved path nor a restored Card grants new filesystem permission.
import { extractErrorCode, extractErrorText } from './EGDeskErrorText.sys.mjs';
export { extractErrorCode, extractErrorText };

const MAX_ID_CHARS = 512;
const MAX_NAME_CHARS = 255;
const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:$|[\\/])/;
const CTRL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const NAME_UNSAFE_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;

const safeId = (value, maxLen = MAX_ID_CHARS) => (
  typeof value === 'string' && value.length > 0 && value.length <= maxLen && !CTRL_RE.test(value) && !PATH_TRAVERSAL_RE.test(value)
    ? value : null
);
const cleanName = value => (typeof value === 'string'
  ? value.toWellFormed().normalize('NFC').replace(NAME_UNSAFE_RE, '').trim().slice(0, MAX_NAME_CHARS).toWellFormed().trim()
  : '');
const copy = value => {
  if (value == null) return value;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
};
// 임시 이름 (TLOBJ3 / R4-L9): 파일 서비스 기본 실패 코드 건너뛰기 옵션.
const FILE_ERROR_TEXT_OPTIONS = Object.freeze({ ignoreErrorCodes: Object.freeze(['FILE_REQUEST_FAILED']) });

// Copies with typed text that are not the open one. Only where they are kept is
// saved, never the text: without this, typing in one file and leaving another
// open made the first text unreachable after a restart.
const MAX_COPIES = 200;
const cleanCopies = value => (Array.isArray(value) ? value : []).map(item => ({ id: safeId(item?.id), fileId: safeId(item?.fileId),
  name: cleanName(item?.name), ...(item?.gone === true ? { gone: true } : {}) })).filter(item => item.id && item.fileId && item.name).slice(-MAX_COPIES);

export function fileCardRecord(root, view = {}, project = null) {
  const safeView = view && typeof view === 'object' ? view : {};
  const projectId = safeId(project?.projectId), boardId = safeId(project?.boardId);
  const projectRef = projectId && boardId ? { projectId, boardId } : null;
  const rootId = safeId(root?.rootId), directoryId = safeId(root?.directoryId);
  const copies = cleanCopies(safeView.copies);
  const fileId = safeId(safeView.fileId), name = fileId ? cleanName(safeView.fileName) : '';
  return {
    version: 1,
    root: rootId && directoryId ? { rootId, directoryId, name: cleanName(root.name) || '연결된 폴더' } : null,
    fileId, draftId: safeId(safeView.draftId),
    // What the card is called: the file on it, also where only the saved Desk is read or the file cannot be opened.
    ...(name ? { name } : {}),
    sourceRevision: copy(safeView.sourceRevision || null),
    bufferRevision: Number.isSafeInteger(safeView.bufferRevision) && safeView.bufferRevision >= 0 ? safeView.bufferRevision : null,
    savedRevision: Number.isSafeInteger(safeView.savedRevision) && safeView.savedRevision >= 0 ? safeView.savedRevision : null,
    // Scroll can be restored, never caret, selection or input activation.
    scrollTop: Number.isFinite(safeView.scrollTop) ? Math.max(0, safeView.scrollTop) : 0,
    // This is an association reference, not filesystem or execution authority.
    ...(projectRef ? { project: projectRef } : {}),
    ...(copies.length ? { copies } : {}),
    // The open copy is this project's, though it was made under an earlier root.
    ...(projectRef && safeView.projectCopy === true ? { projectCopy: true } : {}),
  };
}

export async function restoreFileCard(view, record = {}) {
  const safeView = view && typeof view === 'object' ? view : null;
  const safeRecord = record && typeof record === 'object' ? record : {};
  const result = { rootRestored: false, draftRestored: false, fileRestored: false, errors: [] };
  if (!safeView) return result;
  const rootId = safeId(safeRecord.root?.rootId);
  const directoryId = safeId(safeRecord.root?.directoryId);
  if (rootId && directoryId && typeof safeView.openRoot === 'function') {
    const rootName = cleanName(safeRecord.root?.name);
    const cleanRoot = rootName ? { rootId, directoryId, name: rootName } : { rootId, directoryId };
    try { await safeView.openRoot(cleanRoot); result.rootRestored = true; }
    catch (error) { result.errors.push({ scope: 'root', message: extractErrorText(error, FILE_ERROR_TEXT_OPTIONS), code: extractErrorCode(error) || undefined }); }
  }
  // A persistent managed draft can remain readable when its old source handle
  // has expired. The factory revalidates the draft/file binding itself.
  const draftId = safeId(safeRecord.draftId);
  const fileId = safeId(safeRecord.fileId);
  if (draftId && typeof safeView.restoreDraft === 'function') {
    try { await safeView.restoreDraft({ draftId }); result.draftRestored = true; }
    catch (error) { result.errors.push({ scope: 'draft', message: extractErrorText(error, FILE_ERROR_TEXT_OPTIONS), code: extractErrorCode(error) || undefined }); }
  } else if (fileId && result.rootRestored && typeof safeView.openFile === 'function') {
    try { await safeView.openFile(fileId, null, { focus: false, asked: null }); result.fileRestored = true; }
    catch (error) { result.errors.push({ scope: 'file', message: extractErrorText(error, FILE_ERROR_TEXT_OPTIONS), code: extractErrorCode(error) || undefined }); }
  }
  const copies = cleanCopies(safeRecord.copies);
  if (copies.length) safeView.restoreCopies?.(copies);
  return result;
}

export const FILE_CARD_STAYS = '파일 카드를 닫지 못했습니다. 입력·저장 상태를 확인한 뒤 다시 닫아 주세요.';

export function createFileCloseGate(options = {}) {
  const { dispose, onState = () => {} } = options && typeof options === 'object' ? options : {};
  if (typeof dispose !== 'function') throw new TypeError('File close gate requires a dispose callback');
  const notify = state => { try { if (typeof onState === 'function') onState(state); } catch {} };
  let pending = null, closed = false;
  return {
    requestClose() {
      if (closed) return Promise.resolve(true);
      if (pending) return pending;
      notify({ status: 'closing', message: '편집 내용을 기록하고 있습니다…' });
      pending = Promise.resolve().then(async () => {
        try {
          if (await dispose() !== true) {
            notify({ status: 'blocked', message: FILE_CARD_STAYS });
            return false;
          }
          closed = true;
          notify({ status: 'closed', message: '' });
          return true;
        } catch (error) {
          const detail = extractErrorText(error, FILE_ERROR_TEXT_OPTIONS);
          notify({ status: 'blocked', message: detail ? `파일 카드를 유지했습니다: ${detail}` : '파일 카드를 유지했습니다.' });
          return false;
        } finally { pending = null; }
      });
      return pending;
    },
  };
}
