// Round 20261215 EXITFIX (임시 이름: this file name, EGDESK_GRACEFUL_EXIT, gracefulExitOn, endStdioProcessGracefully; default off).
// With EGDESK_GRACEFUL_EXIT=on, a stdio MCP process that is told to stop no longer calls process.exit() (Node 24.22.1 can deadlock
// inside it, report EXITREPRO 3.4): it stops reading stdin so the pipe no longer holds the event loop, sets process.exitCode and
// lets the loop empty (pending stdout writes still flush). An unref'd watchdog calls process.exit only if something still holds
// the loop after watchdogMs, and first writes what it was to stderr. Flag off: callers keep their old process.exit path.
import { writeSync } from 'node:fs'

export const gracefulExitOn = (env = process.env) => env?.EGDESK_GRACEFUL_EXIT === 'on'

export function endStdioProcessGracefully({ input = process.stdin, code = 0, watchdogMs = 2000, proc = process, label = 'egdesk-mcp-stdio', setTimer = setTimeout } = {}) {
  try { input?.pause?.() } catch {}
  try { input?.unref?.() } catch {}
  proc.exitCode = code
  const timer = setTimer(() => {
    let active = []
    try { active = proc.getActiveResourcesInfo() } catch {}
    try { writeSync(2, `[${label}] graceful exit: event loop still busy after ${watchdogMs}ms; active=${JSON.stringify(active)}\n`) } catch {}
    proc.exit(code)
  }, watchdogMs)
  timer?.unref?.()
  return timer
}
