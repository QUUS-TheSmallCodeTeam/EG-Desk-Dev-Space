// 임시 이름 (TLOBJ3 / R4-L9): 오류 값(문자열·Error·응답 error 객체·null 등)에서
// '[object Object]' 없이 표시 가능한 문구·코드를 한 규칙으로 꺼내는 공유 모듈.

function cleanErrorString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== '[object Object]' ? trimmed : '';
}

/**
 * 임시 이름 (TLOBJ3 / R4-L9): 오류 값에서 표시 가능한 문자열을 꺼낸다.
 * - 문자열: trim 후 비어 있거나 '[object Object]'이면 '', 아니면 반환.
 * - 객체(Error 포함): message -> code 순서로 꺼내며, options.ignoreErrorCodes에 든 코드는
 *   Error 객체([object Error])의 code로만 붙어 있을 때 건너뛴다(예: FILE_REQUEST_FAILED).
 * - null/undefined/기타 원시값: options.coercePrimitive === true이고 null/undefined가 아니면
 *   String(value)를 정리해 반환하고, 기본은 ''.
 */
export function extractErrorText(value, options = null) {
  if (typeof value === 'string') return cleanErrorString(value);
  if (!value || typeof value !== 'object') {
    if (options?.coercePrimitive === true && value !== null && value !== undefined) {
      return cleanErrorString(String(value));
    }
    return '';
  }
  const message = cleanErrorString(value.message);
  if (message) return message;
  const code = cleanErrorString(value.code);
  if (code) {
    const ignored = options?.ignoreErrorCodes;
    if (
      Array.isArray(ignored) &&
      ignored.length > 0 &&
      Object.prototype.toString.call(value) === '[object Error]' &&
      ignored.includes(code)
    ) {
      return '';
    }
    return code;
  }
  return '';
}

/**
 * 임시 이름 (TLOBJ3 / R4-L9): 응답 패킷({ code, error })에서 오류 코드를 꺼낸다.
 */
export function extractErrorCode(packet) {
  if (!packet || typeof packet !== 'object') return '';
  const topCode = cleanErrorString(packet.code);
  if (topCode) return topCode;
  if (packet.error && typeof packet.error === 'object') {
    return cleanErrorString(packet.error.code);
  }
  return '';
}
