// How long the arguments of one tool call may be, counted in characters of their JSON. Only a file edit carries a whole file; it may be as
// large as the file tool itself writes (which checks the exact bytes), with room for JSON escaping.
import { FILE_TOOL_LIMITS, FILE_TOOL_NAMES } from './egdesk-file-tools.mjs'

const ARGUMENT_CHARS = 65536
const EDIT_ARGUMENT_CHARS = FILE_TOOL_LIMITS.editBytes * 2 + ARGUMENT_CHARS

/** null, or the reason the model reads. */
export function toolArgumentsTooLong(tool, chars) {
  const edit = tool === FILE_TOOL_NAMES.edit, limit = edit ? EDIT_ARGUMENT_CHARS : ARGUMENT_CHARS
  if (chars <= limit) return null
  return { code: 'TOOL_ARGUMENTS_TOO_LONG', message: `Nothing was done: this call carried ${chars} characters and one call takes at most ${limit}. ${edit
    ? `A file written here may be at most ${FILE_TOOL_LIMITS.editBytes} bytes: write several smaller files, or change only the part that differs (mode replace or diff).` : 'Send less in one call, or split the work into several calls.'}` }
}
