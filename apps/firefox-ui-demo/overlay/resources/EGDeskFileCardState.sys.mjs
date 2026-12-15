// Outer File Card lifecycle. Opaque service IDs are retained for revalidation;
// neither a saved path nor a restored Card grants new filesystem permission.
import { extractErrorCode, extractErrorText } from './EGDeskErrorText.sys.mjs';
export { extractErrorCode, extractErrorText };

const string = value => typeof value === 'string' && value ? value : null;
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
// 임시 이름 (TLOBJ3 / R4-L9): 파일 서비스 기본 실패 코드 건너뛰기 옵션.
const FILE_ERROR_TEXT_OPTIONS = Object.freeze({ ignoreErrorCodes: Object.freeze(['FILE_REQUEST_FAILED']) });

export function fileCardRecord(root, view = {}, project = null) {
  const safeView = view && typeof view === 'object' ? view : {};
  const projectId = string(project?.projectId), boardId = string(project?.boardId);
  const projectRef = projectId && boardId && [projectId, boardId].every(id => id.length <= 512 && !id.includes('\0'))
    ? { projectId, boardId } : null;
  const rootId = string(root?.rootId), directoryId = string(root?.directoryId);
  return {
    version: 1,
    root: rootId && directoryId ? { rootId, directoryId, name: string(root.name) || '연결된 폴더' } : null,
    fileId: string(safeView.fileId), draftId: string(safeView.draftId),
    sourceRevision: copy(safeView.sourceRevision || null),
    bufferRevision: Number.isInteger(safeView.bufferRevision) ? safeView.bufferRevision : null,
    savedRevision: Number.isInteger(safeView.savedRevision) ? safeView.savedRevision : null,
    // Scroll can be restored, never caret, selection or input activation.
    scrollTop: Number.isFinite(safeView.scrollTop) ? Math.max(0, safeView.scrollTop) : 0,
    // This is an association reference, not filesystem or execution authority.
    ...(projectRef ? { project: projectRef } : {}),
  };
}

export async function restoreFileCard(view, record = {}) {
  const safeRecord = record && typeof record === 'object' ? record : {};
  const result = { rootRestored: false, draftRestored: false, fileRestored: false, errors: [] };
  if (string(safeRecord.root?.rootId) && string(safeRecord.root?.directoryId)) {
    try { await view.openRoot(copy(safeRecord.root)); result.rootRestored = true; }
    catch (error) { result.errors.push({ scope: 'root', message: extractErrorText(error, FILE_ERROR_TEXT_OPTIONS), code: typeof error?.code === 'string' ? error.code : undefined }); }
  }
  // A persistent managed draft can remain readable when its old source handle
  // has expired. The factory revalidates the draft/file binding itself.
  if (string(safeRecord.draftId)) {
    try { await view.restoreDraft({ draftId: safeRecord.draftId }); result.draftRestored = true; }
    catch (error) { result.errors.push({ scope: 'draft', message: extractErrorText(error, FILE_ERROR_TEXT_OPTIONS), code: typeof error?.code === 'string' ? error.code : undefined }); }
  } else if (string(safeRecord.fileId) && result.rootRestored) {
    try { await view.openFile(safeRecord.fileId, null, { focus: false }); result.fileRestored = true; }
    catch (error) { result.errors.push({ scope: 'file', message: extractErrorText(error, FILE_ERROR_TEXT_OPTIONS), code: typeof error?.code === 'string' ? error.code : undefined }); }
  }
  return result;
}

export function createFileCloseGate({ dispose, onState = () => {} }) {
  let pending = null, closed = false;
  return {
    requestClose() {
      if (closed) return Promise.resolve(true);
      if (pending) return pending;
      onState({ status: 'closing', message: '편집 내용을 기록하고 있습니다…' });
      pending = Promise.resolve().then(async () => {
        try {
          if (await dispose() !== true) {
            onState({ status: 'blocked', message: '파일 카드를 닫지 못했습니다. 입력·저장 상태를 확인한 뒤 다시 닫아 주세요.' });
            return false;
          }
          closed = true;
          onState({ status: 'closed', message: '' });
          return true;
        } catch (error) {
          const detail = extractErrorText(error, FILE_ERROR_TEXT_OPTIONS);
          onState({ status: 'blocked', message: detail ? `파일 카드를 유지했습니다: ${detail}` : '파일 카드를 유지했습니다.' });
          return false;
        } finally { pending = null; }
      });
      return pending;
    },
  };
}
