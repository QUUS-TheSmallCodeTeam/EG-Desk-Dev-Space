#!/usr/bin/env node
// Prints the first-run checklist for EG-Desk's own tools and checks preconditions (helper/egdesk-own-tools-first-run.mjs).
// It runs nothing: no process, no network, no install, no login, and it never looks inside ~/.codex.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { firstRunChecks, formatFirstRun } from '../helper/egdesk-own-tools-first-run.mjs'

const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b/g
const redactSecrets = text => String(text ?? '').replace(SECRET_TOKEN_RE, '[REDACTED]')

export function main(
  argv = process.argv.slice(2),
  { print = line => console.log(line), printError = line => console.error(line), checks = () => firstRunChecks() } = {},
) {
  if (argv.length > 0) {
    printError(redactSecrets(`usage: egdesk-own-tools-first-run.mjs (takes no arguments; unexpected: ${argv[0]})`))
    return 2
  }
  print(redactSecrets(formatFirstRun(checks())))
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
