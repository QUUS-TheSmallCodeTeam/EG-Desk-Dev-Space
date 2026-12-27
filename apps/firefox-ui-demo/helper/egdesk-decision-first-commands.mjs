// c32 (owner direction U13, "끼릭끼릭 탁탁"): the decision model takes over what it can; the engine only writes. The COMMAND path, a prototype behind EGDESK_DECISION_FIRST=on (default off):
// when the person asks to run something ("테스트 돌려줘", "빌드해 봐", "git 상태 봐줘"), CODE builds the options from the folder (package.json script names, a test folder, git), the Decision
// model picks one with one choice question (a "none of these" value is part of it: a request to write or change something, or a question, is the engine's), and below the choice threshold
// the engine is called exactly as today. EG-Desk's own runner then executes the picked command under the existing approval rules (rule floor first; the gate inside the executor again),
// and the run-conditions arbiter reads the result. A healthy result ends the turn with no engine call; a failure, a command that needs the person, or a result nobody can read goes to the
// engine WITH the result as context, so it explains or fixes without a tool call.
// Only fixed command forms are ever offered (never a command the person typed, never a script body): npm test / npm run <name>, node --test, git status, git diff --stat, git log --oneline -n 10,
// and (c35) git merge <branch> for an existing local branch the person's message names (the executor's gate still decides whether the person must approve it first).
import path from 'node:path'
import fs from 'node:fs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'
import { endedPartwayNote } from './egdesk-command-executor.mjs'
import { OBSERVE_PICK_CACHE_KEY, OBSERVE_RULES } from './egdesk-observe-first.mjs' // u5: read-only computer viewing joins the same pick when its candidates are offered

export const DECISION_FIRST_PICK = 'df_pick'
export const DECISION_FIRST_LIMITS = Object.freeze({ options: 12, merges: 4, branches: 64, messageChars: 600, timeoutMs: 2500, scriptNameChars: 40 })
// script names that are a finite check or build (never a server or a watcher: those do not end)
const SAFE_SCRIPTS = Object.freeze(['test', 'build', 'lint', 'typecheck', 'check', 'format:check', 'test:unit', 'test:ci', 'compile'])
const SCRIPT_NAME = /^[a-z][a-z0-9:_-]{0,39}$/

// c35: a branch name is offered in a command only in the plain form git itself uses for most branches (no leading dash, no "..", no spaces or shell characters)
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,60}$/
const safeBranch = name => typeof name === 'string' && BRANCH_NAME.test(name) && !name.includes('..') && !name.includes('//') && !name.includes('/.') && !name.includes('.lock/') && !name.endsWith('/') && !name.endsWith('.lock') && !name.endsWith('.')
const MAX_READ_BYTES = 512 * 1024
const MAX_GIT_HEAD_BYTES = 4096
const safeText = value => (typeof value === 'string' ? value : (typeof value === 'number' || typeof value === 'boolean') ? String(value) : '')
const statNoFollow = (fsApi, target) => (typeof fsApi?.lstatSync === 'function' ? fsApi.lstatSync(target) : fsApi.statSync(target))
const readRegularFile = (fsApi, target, maxBytes = MAX_READ_BYTES) => {
  try {
    const st = statNoFollow(fsApi, target)
    if (st.isSymbolicLink?.() || !st.isFile() || (typeof st.size === 'number' && st.size > maxBytes)) return null
    return fsApi.readFileSync(target, 'utf8')
  } catch { return null }
}

/** The repo state from the files only (no process): { branch (current or null), branches (local, sorted), merging (a merge is in progress) } or null when the folder has no plain .git directory (a worktree's .git file is not read). */
export function readGitState(root, options = {}) {
  const { fsApi = fs } = options && typeof options === 'object' ? options : {}
  if (typeof root !== 'string' || !root || root.includes('\0')) return null
  const cleanRoot = path.resolve(root)
  try {
    const rootSt = statNoFollow(fsApi, cleanRoot)
    if (rootSt.isSymbolicLink?.() || !rootSt.isDirectory()) return null
  } catch { return null }
  const git = path.join(cleanRoot, '.git')
  try {
    const st = statNoFollow(fsApi, git)
    if (st.isSymbolicLink?.() || !st.isDirectory()) return null
  } catch { return null }
  const read = (p, maxBytes) => readRegularFile(fsApi, path.join(git, p), maxBytes)
  const head = (read('HEAD', MAX_GIT_HEAD_BYTES) ?? '').trim(), branch = head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : null
  const names = new Set(), walk = (rel, depth) => {
    let entries = []
    try { entries = fsApi.readdirSync(path.join(git, rel), { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (names.size >= DECISION_FIRST_LIMITS.branches) return
      if (e.isSymbolicLink?.()) continue
      if (e.isDirectory()) { if (depth < 3) walk(path.join(rel, e.name), depth + 1) }
      else if (e.isFile() && !e.name.endsWith('.lock')) {
        const candidate = path.join(rel, e.name).slice('refs/heads/'.length).split(path.sep).join('/')
        if (safeBranch(candidate)) names.add(candidate)
      }
    }
  }
  walk(path.join('refs', 'heads'), 0)
  for (const line of (read('packed-refs', MAX_READ_BYTES) ?? '').split('\n')) {
    const m = /^[0-9a-f]{40,64} refs\/heads\/(.+)$/.exec(line.trim())
    if (m && safeBranch(m[1]) && names.size < DECISION_FIRST_LIMITS.branches) names.add(m[1])
  }
  const branches = [...names].sort()
  let merging = false
  try {
    const st = statNoFollow(fsApi, path.join(git, 'MERGE_HEAD'))
    merging = !st.isSymbolicLink?.()
  } catch { merging = false }
  return { branch: branch && safeBranch(branch) ? branch : null, branches, merging }
}

/** Does the person's message name this branch? The name stands alone (not inside a longer word of the same characters); a Korean particle after it is fine. */
export function namesBranch(message, name) {
  if (typeof message !== 'string' || typeof name !== 'string' || !name) return false
  const text = message.normalize('NFC').toLowerCase(), needle = name.normalize('NFC').toLowerCase(), word = /[a-z0-9._/-]/
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    if ((at === 0 || !word.test(text[at - 1])) && (at + needle.length >= text.length || !word.test(text[at + needle.length]))) return true
  }
  return false
}

/**
 * The options for a folder, from files only (no process): [{ id, kind, command, what }]; `what` is a closed English description for the Decision model.
 * c35: with a git repo, `git merge <branch>` is offered for the existing LOCAL branches (not the current one) that the person's message names, never while a merge is already in progress.
 */
export function buildCommandOptions(root, optionsArg = {}) {
  const { fsApi = fs, message = '' } = optionsArg && typeof optionsArg === 'object' ? optionsArg : {}
  if (typeof root !== 'string' || !root || root.includes('\0')) return []
  const cleanRoot = path.resolve(root)
  try {
    const rootSt = statNoFollow(fsApi, cleanRoot)
    if (rootSt.isSymbolicLink?.() || !rootSt.isDirectory()) return []
  } catch { return [] }
  const options = [], add = (kind, command, what) => { if (kind === 'git-merge' || options.length < DECISION_FIRST_LIMITS.options) options.push({ id: `o${options.length + 1}`, kind, command, what }) }
  const read = p => readRegularFile(fsApi, path.join(cleanRoot, p), MAX_READ_BYTES)
  const exists = p => { try { return !statNoFollow(fsApi, path.join(cleanRoot, p)).isSymbolicLink?.() } catch { return false } }
  let scripts = {}
  try { const pkg = JSON.parse(read('package.json') ?? 'null'); if (pkg && pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) scripts = pkg.scripts } catch { /* no package.json */ }
  const names = SAFE_SCRIPTS.filter(n => Object.hasOwn(scripts, n) && typeof scripts[n] === 'string' && SCRIPT_NAME.test(n))
  for (const name of names) add('script', name === 'test' ? 'npm test' : `npm run ${name}`, name === 'test' ? 'run the project\'s tests (npm test)' : `run the project's "${name}" script (npm run ${name})`)
  if (!names.includes('test') && (exists('test') || exists('tests'))) add('test', 'node --test', 'run the tests of the project (node --test)')
  if (exists('.git')) {
    add('git', 'git status', 'show the git status of the project (git status)'); add('git', 'git diff --stat', 'show which files changed, with line counts (git diff --stat)'); add('git', 'git log --oneline -n 10', 'show the last ten commits (git log)')
    const state = readGitState(cleanRoot, { fsApi })
    if (state && !state.merging) for (const name of state.branches.filter(b => b !== state.branch && namesBranch(message, b)).slice(0, DECISION_FIRST_LIMITS.merges)) add('git-merge', `git merge ${name}`, `merge the local branch "${name}" into the current branch${state.branch ? ` "${state.branch}"` : ''} (git merge ${name})`)
  }
  return options
}

const RULES = 'You choose which of a short list of fixed actions a person asked an assistant to run now. Answer from the person\'s message only. Choose "none" when the message asks for anything else: to write, change, fix, explain or plan something, a question about whether or how to do an action, a request about something not on the list, or when it is unclear. A listed action may change the repository (a merge): choose it only when the person asks for exactly that action to be done now.'
const validPickOptions = options => (Array.isArray(options) ? options.filter(o => o && typeof o === 'object' && typeof o.id === 'string' && o.id && o.id !== 'none' && typeof o.what === 'string') : [])
/** The request for the Decision model: one choice question over the options and "none". */
export function pickRequest(message, options) {
  const valid = validPickOptions(options)
  const text = safeText(message).replace(/\s+/g, ' ').trim().slice(0, DECISION_FIRST_LIMITS.messageChars)
  const choices = [...valid.map(o => ({ value: o.id, description: o.what })), { value: 'none', description: 'the person does not ask to run any of the listed actions now' }]
  return { input: [{ role: 'developer', content: valid.some(o => o.kind === 'observe') ? `${RULES} ${OBSERVE_RULES}` : RULES }, { role: 'user', content: `The person wrote:\n"""\n${text}\n"""` }],
    questions: [choiceQuestion(DECISION_FIRST_PICK, 'Which action does the person ask to run now?', choices)] }
}

/** → { status: 'picked', option, confidence, margin } | { status: 'engine', reason: 'no_options' | 'unreachable' | 'none' | 'below_threshold' } */
export async function decidePick(params = {}) {
  const { client, message, options, thresholds, timeoutMs = DECISION_FIRST_LIMITS.timeoutMs, signal } = params && typeof params === 'object' ? params : {}
  const valid = validPickOptions(options)
  if (!valid.length) return { status: 'engine', reason: 'no_options' }
  if (!client || typeof client.decide !== 'function' || typeof message !== 'string' || !message.trim()) return { status: 'engine', reason: 'unreachable' }
  const t = decisionThresholds(thresholds)
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(Math.floor(timeoutMs), 60_000) : DECISION_FIRST_LIMITS.timeoutMs
  let result
  try { result = await client.decide({ ...pickRequest(message, valid), timeoutMs: effectiveTimeout, signal, promptCacheKey: valid.some(o => o.kind === 'observe') ? OBSERVE_PICK_CACHE_KEY : 'decision-first-commands' }) } catch { return { status: 'engine', reason: 'unreachable' } }
  const read = readChoice(result?.answers, DECISION_FIRST_PICK, { minConfidence: t.choice, minMargin: t.margin })
  if (read.state !== 'accepted') return { status: 'engine', reason: 'below_threshold', confidence: read.confidence, margin: read.margin }
  if (read.value === 'none') return { status: 'engine', reason: 'none', confidence: read.confidence, margin: read.margin }
  const option = valid.find(o => o.id === read.value)
  return option ? { status: 'picked', option, confidence: read.confidence, margin: read.margin } : { status: 'engine', reason: 'below_threshold' }
}

/** The result as context for the engine when it must explain or fix (facts only, no instruction beyond what it needs to know). */
export const COMMAND_RESULT_KEY = 'egdesk_command_result'
export function commandResultBlock(params = {}) {
  const { command, status, stopped = false, exitCode = null, durationMs = null, health = null, tests = null, worktree = null, tail = '' } = params && typeof params === 'object' ? params : {}
  const cleanCommand = safeText(command).replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').slice(0, 300)
  const cut = status === 'ran' && stopped === true, lost = status === 'ran' && !cut && !Number.isSafeInteger(exitCode) // ended by its time limit; or nothing told how it ended
  const lines = [cut || lost ? 'EG-Desk tried to run this command for the person\'s message, with its own runner, before your turn; what came of it is below.' : 'EG-Desk already ran this command for the person\'s message, with its own runner, before your turn; its result is below, so you need no tool call to see it.', `Command: \`${cleanCommand}\``]
  if (status === 'needs_person') lines.push('It was NOT run: it needs the person\'s approval first.')
  else if (status === 'stopped') lines.push('It was stopped before it finished.')
  else if (status === 'not_started') lines.push('It was NOT run: it could not be started. Most often its folder was renamed, moved or deleted.')
  else {
    if (cut) lines.push('It ran past its time limit and was ended partway: it did not finish, and what it changes may be half done. Check what it did before you run it again.')
    else if (lost) lines.push('It ended with no exit code: it may never have started, or may have ended partway. Check what it did before you run it again.')
    else lines.push(`It finished${Number.isFinite(durationMs) && durationMs >= 0 ? ` in ${(durationMs / 1000).toFixed(1)} s` : ''} with exit code ${exitCode ?? 'unknown'}${health ? `; EG-Desk's reading of the result: ${health}` : ''}.`)
    if (!cut && !lost && endedPartwayNote(exitCode)) lines.push(endedPartwayNote(exitCode))
    if (tests && Number.isSafeInteger(tests.passed) && Number.isSafeInteger(tests.failed)) lines.push(`Its test runner counted ${tests.passed} passed, ${tests.failed} failed${Number.isSafeInteger(tests.total) ? `, ${tests.total} in total` : ''}.`)
    if (worktree?.state === 'conflict') lines.push(`Git status reports files in conflict${Array.isArray(worktree.files) && worktree.files.length ? `: ${worktree.files.join(', ')}` : ''}.`)
    else if (/^\s*git\s/.test(cleanCommand) && (worktree?.state === 'clean' || worktree?.state === 'uncommitted_work')) lines.push(worktree.state === 'clean' ? 'Git status after the command: the working tree is clean.' : `Git status after the command: ${Number.isSafeInteger(worktree.uncommitted) ? worktree.uncommitted : 'some'} changed tracked files, ${Number.isSafeInteger(worktree.untracked) ? worktree.untracked : 'some'} untracked files.`)
    const t = safeText(tail).replace(/\r/g, '').trimEnd()
    if (t) lines.push('Last lines of its output:', t.length > 1200 ? `…${t.slice(-1200)}` : t)
  }
  return lines.join('\n')
}
