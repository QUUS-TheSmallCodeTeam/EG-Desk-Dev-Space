// A small offline world for the switch EGDESK_CONTEXT_TOPIC_TWO_PASS: the real CodexChatRuntime.send, chat store and topic store; the decision model,
// the answering engine and every record are synthetic. No network, no key, no person's files.
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { DECISION_CONTEXT_KEY } from './egdesk-context-setup.mjs'

const OWNER = 'codex:synthetic:topic', AGENT = 'sol'
export const DM = 'dm-topic', RECIPIENT = 'a3'.repeat(32)
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export const choice = (value, confidence = 0.96) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }] })
export const predicate = probability => ({ type: 'predicate', probability })
const plainText = input => (typeof input === 'string' ? input : input.map(m => (typeof m.content === 'string' ? m.content : m.content.map(p => p.text ?? '').join('\n'))).join('\n'))
/** The catalog lines of a first request: [{ index, line, title }]. */
export const catalogOf = request => plainText(request.input).split('\n').filter(line => /^#\d+ \| /.test(line))
  .map(line => ({ index: Number(line.match(/^#(\d+)/)[1]), line, title: line.split(' | ')[3] }))

/**
 * answerFrom({ rel, second, route, needs }) → (request) => answers
 * rel: { title: probability } of the first request, second: { title: probability } of the second one (rel2_*), route: 'continue_p0' …, needs: [pair index].
 */
export function answerFrom({ rel = {}, second = {}, route = 'separate', needs = [] } = {}) {
  return request => {
    const titles = new Map(catalogOf(request).map(row => [`rel_${row.index}`, row.title]))
    for (const m of plainText(request.input).matchAll(/^Candidate #(\d+) \| ([^|\n]+?)(?: \||$)/gm)) titles.set(`rel2_${m[1]}`, m[2].trim())
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'topic_route') answers[q.name] = choice(route)
      else if (q.name.startsWith('topic_need_')) answers[q.name] = predicate(needs.includes(Number(q.name.slice(11))) ? 0.98 : 0.02)
      else if (q.name === 'answer_type') answers[q.name] = choice('answer')
      else if (q.name === 'time_intent') answers[q.name] = choice('not_time_specific')
      else if (q.name.startsWith('rel2_')) answers[q.name] = predicate(second[titles.get(q.name)] ?? 0.02)
      else answers[q.name] = predicate(rel[titles.get(q.name)] ?? 0.02)
    }
    return answers
  }
}

export async function topicWorld(t, { switchOn = true, pruneHeld = false, setup = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egd-topic-')); await chmod(dir, 0o700)
  const w = { asks: [], turns: [], items: [], hooks: {}, conversationId: null, recipient: RECIPIENT, clock: 1_000_000, plan: () => answerFrom(), requestN: 0, threads: 0, turnN: 0, results: [] }
  const boot = () => {
    w.captures = new ImmutableContextStore({ dataDir: path.join(dir, 'state'), allowedRoots: [dir], now: () => w.clock })
    w.evidence = new MemoryEvidenceStore({ dataDir: path.join(dir, 'state'), captures: w.captures, now: () => w.clock })
    w.store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-topic' })
    const chat = new CodexChatRuntime({
      now: () => w.clock, store: w.store, requireStore: true, getOwnerKey: () => OWNER, profiles, resolveProjectWorkspace: async () => null,
      request: async (method, params) => {
        await w.hooks.onNative?.(method, params)
        if (method === 'thread/start') return { thread: { id: `thread-${++w.threads}` }, cwd: '/work', model: 'synthetic' }
        if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
        if (method === 'config/read') return { config: { developer_instructions: null } }
        if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
        if (method !== 'turn/start') return {}
        const id = `turn-${++w.turnN}`, timing = { threadId: params.threadId, turnId: id }, failed = w.hooks.failNext === true ? 'failed' : w.hooks.failNext || null // or 'interrupted'
        w.hooks.failNext = false
        w.turns.push({ packet: params.additionalContext?.[DECISION_CONTEXT_KEY]?.value ?? null, params, at: performance.now() })
        w.done = new Promise(resolve => setImmediate(async () => {
          const n = (m, p) => chat.handleNotification({ method: m, params: p })
          await w.hooks.during?.() // the turn was accepted and has not ended
          if (!failed) {
            await n('item/started', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: '' } })
            await n('item/completed', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: `답 ${id}` } })
          }
          await n('turn/completed', { threadId: params.threadId, turn: { id, status: failed || 'completed', items: [] } })
          resolve()
        }))
        return { turn: { id, status: 'inProgress', items: [] } }
      },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null,
      decisionContext: {
        mode: () => 'on', configured: () => true, settingsGeneration: () => 0, budgetMs: 5000, memoryEvidence: w.evidence, topicRecipient: () => w.recipient,
        ...(switchOn ? { topicTwoPass: () => true } : {}), ...(pruneHeld ? { turnMemory: { mode: () => 'off', pruneHeld: true } } : {}), ...setup,
        client: { model: 'synthetic-decision', async decide(request) {
          const ask = { request, names: request.questions.map(q => q.name), text: plainText(request.input), at: performance.now(), aborted: false }
          w.asks.push(ask)
          if (request.questions.some(q => /^topic_/.test(q.name)) && request.authorizeDispatch?.(w.recipient) !== true) throw new DecisionError('evidence_unavailable', 'denied')
          const wait = w.hooks.delay?.(ask) ?? 0
          if (wait) await Promise.race([sleep(wait), new Promise((_, reject) => request.signal?.addEventListener('abort', () => { ask.aborted = true; setTimeout(() => reject(new DecisionError('aborted', 'cancelled')), 5) }, { once: true }))])
          return { answers: await w.plan(request, ask)(request), model: 'synthetic-decision', usage: { inputTokens: 1 }, latencyMs: wait }
        } },
        collect: async () => w.items.map(item => ({ kind: 'document', timeSlice: 'present', ...item })),
      },
    })
    const prepare = chat.prepareDecisionContext.bind(chat)
    chat.prepareDecisionContext = async (...args) => { const started = performance.now(); const out = await prepare(...args); w.results.push({ ...out, tookMs: performance.now() - started, returned: structuredClone({ latencyMs: out?.result?.latencyMs, receipt: out?.result?.receipt }) }); return out }
    chat.setConnection(true); w.chat = chat
  }
  boot()
  w.scope = () => ({ ownerKey: OWNER, agentId: AGENT, clientThreadId: DM })
  w.restart = () => { w.store.close(); w.evidence.close(); boot() }
  /** Sends one message with the decision model answering from `says`; returns the engine turn { packet, params }. */
  w.say = async (message, says = {}) => {
    w.plan = () => answerFrom(says)
    const before = w.turns.length
    const sent = await w.chat.send({ message, clientThreadId: DM, requestId: `r-${++w.requestN}`, ...(w.conversationId ? { conversationId: w.conversationId } : {}), profileId: AGENT, replyDestination: 'direct' })
    w.conversationId ??= sent.conversationId
    if (w.turns.length === before) throw new Error('the engine got no turn')
    await w.done
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve))
    return w.turns.at(-1)
  }
  w.enableTopic = () => w.evidence.enableTopic(w.scope(), w.conversationId, w.recipient, w.store.topicBoundary(DM))
  w.topics = () => w.evidence.topicState(w.scope())?.turns ?? null
  w.result = () => w.results.at(-1)?.result ?? null
  t.after(async () => { try { w.chat.setConnection(false) } catch {} try { w.store.close() } catch {} try { w.evidence.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return w
}
/** The item ids of a packet, in order. */
export const itemsIn = packet => [...String(packet ?? '').matchAll(/^\[item id=(\S+) /gm)].map(m => m[1])
