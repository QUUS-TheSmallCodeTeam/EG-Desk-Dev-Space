// Explicitly live offline replay: local seed/store, no Firefox/bridge, external fixtures and output only.
// Usage: EGDESK_CODEX_BIN=... EGDESK_GEMINI_DECISION_KEY_FILE=... node membrain-dream-eval.mjs INPUT.json OUTDIR
// Optional: EGDESK_CODEX_MODEL, EGDESK_CODEX_EFFORT, DREAM_EVAL_SEGMENTS (comma-separated IDs), DREAM_EVAL_STOP (file).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createInternalTurns } from '../../helper/codex-internal-turn.mjs'
import { normalizeRateLimits } from '../../helper/codex-account-usage.mjs'
import { AppServerRpc } from '../../helper/codex-app-server-rpc.mjs'
import { pureEngineThreadOverrides } from '../../helper/egdesk-command-executor.mjs'
import { createDream } from '../../helper/egdesk-membrain-dream.mjs'
import { createDreamGate } from '../../helper/egdesk-membrain-dream-gate.mjs'
import { createDecisionClient } from '../../helper/egdesk-decision-client.mjs'
import { openOntologyStore } from '../../helper/egdesk-ontology-store.mjs'

const root = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const inside = (p) => p === root || p.startsWith(root + path.sep)
export async function evaluateFile(input, output, env = process.env) {
  const file = fs.realpathSync(input),
    parent = fs.realpathSync(path.dirname(path.resolve(output))),
    out = path.join(parent, path.basename(output))
  if (inside(file) || inside(out)) throw Error('fixtures and outputs must stay outside repo')
  const segments = JSON.parse(fs.readFileSync(file, 'utf8')).filter(
    (s) => !env.DREAM_EVAL_SEGMENTS || env.DREAM_EVAL_SEGMENTS.split(',').includes(s.id),
  )
  if (!segments.length || segments.some((s) => !/^[-a-z0-9]+$/.test(s.id) || !s.turns?.length))
    throw Error('bad segments')
  fs.mkdirSync(out, { mode: 0o700 })
  const home = fs.mkdtempSync(path.join(out, 'codex-home-'))
  const empty = fs.mkdtempSync(path.join(out, 'empty-'))
  const bin = env.EGDESK_CODEX_BIN
  if (!path.isAbsolute(bin || '')) throw Error('absolute Codex executable required')
  let child,
    rpc,
    closed = false
  const ids = [],
    rates = []
  let stopping = false
  function stopRequested() {
    return stopping || (env.DREAM_EVAL_STOP && fs.existsSync(env.DREAM_EVAL_STOP))
  }
  function rate(r) {
    const limits = normalizeRateLimits(r)
    const v = [limits?.primary, limits?.secondary].find((v) => v?.windowMinutes === 10080)
    if (v?.windowMinutes === 10080 && Number.isFinite(v.usedPercent)) {
      rates.push(v.usedPercent)
      if (v.usedPercent >= 70) stopping = true
      return true
    }
    return false
  }
  function cleanup() {
    if (closed) return
    closed = true
    rpc?.close()
    child?.kill()
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(empty, { recursive: true, force: true })
  }
  const abort = () => {
    stopping = true
    cleanup()
    process.exitCode = 1
  }
  process.once('SIGTERM', abort)
  process.once('SIGINT', abort)
  process.once('exit', cleanup)
  try {
    const auth = path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')
    if (JSON.parse(fs.readFileSync(auth, 'utf8')).auth_mode !== 'chatgpt') throw Error('subscription login required')
    fs.copyFileSync(auth, path.join(home, 'auth.json'))
    fs.chmodSync(path.join(home, 'auth.json'), 0o600)
    child = spawn(bin, ['app-server', '--listen', 'stdio://'], {
      cwd: empty,
      env: { PATH: env.PATH, HOME: home, CODEX_HOME: home, TMPDIR: env.TMPDIR || os.tmpdir() },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const internals = createInternalTurns()
    rpc = new AppServerRpc({
      send: (s) => child.stdin.write(s + '\n'),
      experimentalApi: true,
      onNotification: (m) => {
        internals.feed(m)
        if (m.method === 'account/rateLimits/updated') rate(m.params)
      },
      onRequest: (m) => rpc.respond(m.id, null, { code: -32601, message: 'No tools permitted.' }),
    })
    child.once('exit', () => rpc.close())
    child.once('error', () => rpc.close())
    createInterface({ input: child.stdout }).on('line', (line) => rpc.receive(line))
    await rpc.initialize()
    const limits = await rpc.request('account/rateLimits/read', { excludeResetCreditDetails: true })
    if (!rate(limits) || stopRequested()) {
      console.log('usage', JSON.stringify(normalizeRateLimits(limits)), Object.keys(limits))
      throw Error('weekly usage unavailable or stopped')
    }
    const keyFile = env.EGDESK_GEMINI_DECISION_KEY_FILE
    if (!keyFile) throw Error('Gemini key file required')
    const key = fs
      .readFileSync(keyFile, 'utf8')
      .trim()
      .replace(/^GEMINI_API_KEY\s*=\s*/, '')
      .replace(/^['"]|['"]$/g, '')
    const client = createDecisionClient({ provider: 'gemini', getApiKey: () => key })
    const gate = createDreamGate({ client })
    const seed = JSON.parse(fs.readFileSync(new URL('../../overlay/resources/ontology/graph.json', import.meta.url)))
    const adapter = {
      startThread: async (body) => {
        if (!rate(await rpc.request('account/rateLimits/read', { excludeResetCreditDetails: true }))) stopping = true
        if (body.ephemeral !== true || stopRequested()) throw Error('refused non-private or stopped start')
        const r = await rpc.request('thread/start', body)
        ids.push(r.thread.id)
        return r
      },
      startTurn: (params) => {
        if (stopRequested()) throw Error('stopped')
        return rpc.request('turn/start', params)
      },
      releaseThread: (id) => rpc.request('thread/unsubscribe', { threadId: id }),
    }
    let index = 0
    const worker = async () => {
      while (index < segments.length && !stopRequested()) {
        const s = segments[index++],
          db = openOntologyStore({ dbPath: ':memory:' })
        try {
          db.importGraph(seed)
          const checks = fs
            .readFileSync(path.join(path.dirname(file), 'expect-' + s.id + '.md'), 'utf8')
            .split('\n')
            .filter((l) => /^\d+\./.test(l))
          if (checks.length !== s.turns.length) throw Error('expectation count differs')
          let row
          const dream = createDream({
            store: () => db,
            gate: async (args) => {
              if (stopRequested()) throw Error('stopped')
              return gate(args)
            },
            engine: async (_run, prompt) => {
              if (stopRequested()) throw Error('stopped')
              row.writerCalls++
              try {
                const result = await internals.run({
                  engine: adapter,
                  parentThreadId: 'not-a-saved-thread',
                  freshOnly: true,
                  requireEphemeral: true,
                  text: prompt,
                  timeoutMs: 80000,
                  fresh: {
                    model: env.EGDESK_CODEX_MODEL,
                    effort: env.EGDESK_CODEX_EFFORT,
                    overrides: () => ({
                      ...pureEngineThreadOverrides(),
                      cwd: empty,
                      ...(env.EGDESK_CODEX_MODEL ? { model: env.EGDESK_CODEX_MODEL } : {}),
                    }),
                  },
                })
                row.response = result.text
                return result.text
              } catch (e) {
                row.writerError = e?.code || 'engine_failed'
                throw e
              }
            },
          })
          for (const [i, t] of s.turns.entries()) {
            if (stopRequested()) break
            row = { segment: s.id, turn: i + 1, expected: checks[i], writerCalls: 0 }
            const id = s.id + ':' + (i + 1),
              before = db.changeLog().length
            dream.enqueue(s.id, {
              id,
              text: t.text,
              answer: typeof t.answer === 'string' ? t.answer : '',
              answerId: id,
            })
            await dream.flush(s.id)
            try {
              row.changeSet = JSON.parse(row.response)
            } catch {
              row.changeSet = null
            }
            const rows = db.changeLog().slice(before)
            row.gate = rows.find((r) => r.kind === 'dream_gate') ?? null
            row.validator = rows
              .filter((r) => r.kind !== 'dream_gate')
              .map((r) => ({
                kind: r.kind,
                reason: r.reason,
                subjectId: r.subjectId,
                snapshotId: r.snapshotId,
                added: r.added
                  ?.filter((x) => x.collection === 'nodes')
                  .map((x) => ({ type: x.record.type, label: x.record.label, value: x.record.value })),
              }))
            fs.appendFileSync(path.join(out, 'turns.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 })
            fs.appendFileSync(
              path.join(out, 'compare.md'),
              `### ${s.id} / ${i + 1}\n\n기대: ${checks[i]}\n\n실제: ${row.validator.map((v) => [v.kind, v.reason, v.added?.map((n) => n.label).join(', ')].filter(Boolean).join(': ')).join('; ') || row.gate?.reason}\n\n`,
              { mode: 0o600 },
            )
            console.log(s.id, i + 1, row.gate?.reason, row.writerCalls, row.validator.map((v) => v.kind).join(','))
          }
        } finally {
          db.close()
        }
      }
    }
    await Promise.all([worker(), worker()])
    const listed = (await rpc.request('thread/list', { limit: 100, sourceKinds: [] })).data
    const files = fs.readdirSync(home, { recursive: true })
    const history = {}
    for (const [dbName, table, column] of [
      ['state_5.sqlite', 'threads', 'id'],
      ['thread_history_1.sqlite', 'thread_turns', 'thread_id'],
      ['thread_history_1.sqlite', 'thread_items', 'thread_id'],
    ]) {
      if (!fs.existsSync(path.join(home, dbName))) {
        history[table] = null
        continue
      }
      const db = new DatabaseSync(path.join(home, dbName), { readOnly: true })
      try {
        const count = db.prepare('select count(*) n from ' + table + ' where ' + column + '=?')
        history[table] = ids.reduce((n, id) => n + count.get(id).n, 0)
      } catch {
        history[table] = null
      } finally {
        db.close()
      }
    }
    const summary = {
      history,
      threads: ids.length,
      listed: listed.filter((x) => ids.includes(x.id)).length,
      rollouts: files.filter((x) => x.includes('rollout') && ids.some((id) => x.includes(id))).length,
      weeklyStart: rates[0],
      weeklyLast: rates.at(-1),
      model: env.EGDESK_CODEX_MODEL ?? 'engine-default',
      effort: env.EGDESK_CODEX_EFFORT ?? 'engine-default',
      stopped: !!stopRequested(),
    }
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2), { mode: 0o600 })
    return summary
  } finally {
    cleanup()
    process.off('SIGTERM', abort)
    process.off('SIGINT', abort)
    process.off('exit', cleanup)
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  evaluateFile(process.argv[2], process.argv[3])
    .then((v) => console.log(v))
    .catch((e) => {
      console.error('Evaluation stopped:', String(e?.message ?? 'unknown').slice(0, 160))
      process.exitCode = 1
    })
}
