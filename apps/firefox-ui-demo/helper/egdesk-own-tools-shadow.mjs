import fs from 'node:fs'
import path from 'node:path'
import { classifyCommand } from './egdesk-terminal-command-gate.mjs'
import { executorAssess } from './egdesk-command-executor.mjs'
import { resolveTarget } from './egdesk-file-tools.mjs'

// SHADOW of EG-Desk's own tools (c20; developer flag EGDESK_OWN_TOOLS=shadow, default off). Codex keeps its own shell and file
// changes exactly as today; for every command and file change it starts, EG-Desk only works out what its own command tool and file
// rules WOULD have done, and records that in closed words (calibration log feature own_tools_shadow). Nothing is answered, blocked,
// shown or sent to the engine; no command text, path or content is written. It measures the first real use before switching.
//   would_run     the own tools would have run it without asking
//   would_ask     they would have asked the person first (rule floor, predicates, unjudged change, a whole-file delete of a kept file)
//   would_refuse  they would have refused it (outside the run folder, a protected path, a link that leads out)
export const SHADOW_WOULD = Object.freeze(['would_run', 'would_ask', 'would_refuse'])
const FILE_CODES = Object.freeze({ FILE_OUTSIDE_FOLDER: 'outside_folder', FILE_PROTECTED: 'protected_path', FILE_SYMLINK_ESCAPE: 'symlink_escape', FILE_SYMLINK: 'symlink',
  FILE_PATH_INVALID: 'invalid_path', FILE_UNREADABLE: 'invalid_path' })
export const SHADOW_REASONS = Object.freeze(['no_folder', 'outside_folder', 'protected_path', 'symlink_escape', 'symlink', 'invalid_path', 'kept_file_delete'])
const inside = (root, target) => {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

/** What the command tool would do with a command Codex ran (assess: the runtime's predicate judgement, or null). */
export async function shadowCommand(options) {
  const { command, cwd = null, root, home, assess = null, conversationId = null, turnId = null } = options && typeof options === 'object' ? options : {}
  if (typeof root !== 'string' || !root || root.includes('\0') || !path.isAbsolute(root)) return { subject: 'command', would: 'would_refuse', reasons: ['no_folder'] }
  const normRoot = path.resolve(root)
  let where = normRoot
  if (cwd !== null && cwd !== undefined) {
    if (typeof cwd !== 'string' || !cwd || cwd.includes('\0')) return { subject: 'command', would: 'would_refuse', reasons: ['invalid_path'] }
    where = path.resolve(normRoot, cwd)
  }
  if (!inside(normRoot, where)) return { subject: 'command', would: 'would_refuse', reasons: ['outside_folder'] }
  let realRoot = null
  try { realRoot = fs.realpathSync.native(normRoot) } catch { realRoot = null }
  if (realRoot !== null) {
    let cur = normRoot
    const rel = path.relative(normRoot, where)
    const parts = rel ? rel.split(path.sep).filter(Boolean) : []
    for (const part of parts) {
      cur = path.join(cur, part)
      let st
      try { st = fs.lstatSync(cur) } catch (err) {
        if (err?.code === 'ENOENT') break
        return { subject: 'command', would: 'would_refuse', reasons: ['symlink_escape'] }
      }
      if (st.isSymbolicLink()) {
        let resolved = null
        try { resolved = fs.realpathSync.native(cur) } catch {
          try { resolved = path.resolve(path.dirname(cur), fs.readlinkSync(cur)) } catch { resolved = null }
        }
        if (!resolved || !inside(realRoot, resolved)) {
          return { subject: 'command', would: 'would_refuse', reasons: ['symlink_escape'] }
        }
      }
    }
    try {
      const realWhere = fs.realpathSync.native(where)
      if (!inside(realRoot, realWhere)) return { subject: 'command', would: 'would_refuse', reasons: ['symlink_escape'] }
      where = realWhere
    } catch { /* non-existent subpath inside verified root */ }
  }
  const floor = classifyCommand(command, { cwd: where, home }).floor
  if (floor.length) return { subject: 'command', would: 'would_ask', reasons: floor }
  let assessed = null
  try { assessed = await executorAssess(assess, { home })({ command, cwd: where, conversationId, turnId }) }
  catch { assessed = { approval: true, reasons: ['risk_unsure'] } }
  return assessed?.approval === true ? { subject: 'command', would: 'would_ask', reasons: assessed.reasons ?? ['risk_unsure'] } : { subject: 'command', would: 'would_run', reasons: [] }
}

/** What the file rules would do with one change Codex made (kind add | update | delete). */
export async function shadowFileChange(options) {
  const { filePath, kind, root, inspect = null } = options && typeof options === 'object' ? options : {}
  if (typeof root !== 'string' || !root || root.includes('\0') || !path.isAbsolute(root)) return { subject: 'file_change', fileKind: kind, would: 'would_refuse', reasons: ['no_folder'] }
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) return { subject: 'file_change', fileKind: kind, would: 'would_refuse', reasons: ['invalid_path'] }
  const normRoot = path.resolve(root)
  const relative = path.isAbsolute(filePath) ? path.relative(normRoot, filePath) : filePath
  let r
  try { r = await resolveTarget(normRoot, relative || '', { write: true }) } catch { r = { error: 'FILE_PATH_INVALID' } }
  if (r.error) return { subject: 'file_change', fileKind: kind, would: 'would_refuse', reasons: [Object.hasOwn(FILE_CODES, r.error) ? FILE_CODES[r.error] : 'invalid_path'] }
  if (kind !== 'delete') return { subject: 'file_change', fileKind: kind, would: 'would_run', reasons: [] } // a create or a diff: shown and undoable
  let generated = false
  try {
    const inspected = typeof inspect === 'function' ? await inspect({ cwd: r.root, paths: [r.target] }) : null
    const targets = inspected?.targets
    const t = targets && typeof targets === 'object' && Object.hasOwn(targets, r.target) ? targets[r.target] : null
    generated = t?.ignored === true && t?.trackedFiles === 0
  } catch { generated = false }
  return generated ? { subject: 'file_change', fileKind: kind, would: 'would_run', reasons: [] } : { subject: 'file_change', fileKind: kind, would: 'would_ask', reasons: ['kept_file_delete'] }
}
