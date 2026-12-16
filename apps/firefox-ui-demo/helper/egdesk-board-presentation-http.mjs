import { createHmac, randomBytes } from 'node:crypto'
import { createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { performance } from 'node:perf_hooks'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { createDecisionClient, DECISION_PROVIDERS, FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { DEFAULT_DECISION_THRESHOLDS } from './egdesk-decision-questions.mjs'
import { normalizeBoardPresentationScene, prepareBoardPresentation, readBoardPresentation } from './egdesk-board-presentation-plan.mjs'
import { canvasCheckCalibrationEntry, prepareCanvasDesignCheck, readCanvasDesignCheck } from './egdesk-canvas-design-check.mjs'
import { completeBriefingArgs, continuedBriefingOutput, runBriefingFlow, briefingCheckCalibrationEntry, briefingReuseCalibrationEntry, placementCalibrationEntry, prepareBriefingCheck, prepareBriefingPlacement, prepareBriefingReuse, readBriefingCheck, readBriefingPlacement, readBriefingReuse } from './egdesk-briefing-flow.mjs'
import { runSkeletonFlow, SKELETON_JUDGE } from './egdesk-briefing-skeleton.mjs'
import { cachingFill, createPrefillStore } from './egdesk-briefing-prefill.mjs'
import { attachBoardVisual, MAX_BOARD_VISUAL_IMAGE_CHARS, validateBoardVisual } from './egdesk-board-visual-packet.mjs'

const ROOT = '/decision/board-presentation'
const ACTIONS = new Map(['prepare', 'run', 'cancel'].map(action => [`${ROOT}/${action}`, action]))
// Canvas design check (the Decision model as a system-level judge over runtime-enumerated items): same authority, budget, ticket and deadline rules.
// Typed judges (the Decision model answers closed questions about items the runtime enumerated): canvas layout check, Answer Briefing placement
// (chat bubble or board) and Answer Briefing flow check. Each has its own closed DTO, reader and content-free calibration entry.
const JUDGES = Object.freeze({
  '/decision/canvas-check': { prepare: prepareCanvasDesignCheck, read: readCanvasDesignCheck, entry: canvasCheckCalibrationEntry },
  '/decision/briefing-placement': { prepare: prepareBriefingPlacement, read: readBriefingPlacement, entry: placementCalibrationEntry },
  '/decision/briefing-check': { prepare: prepareBriefingCheck, read: readBriefingCheck, entry: briefingCheckCalibrationEntry },
  '/decision/briefing-reuse': { prepare: prepareBriefingReuse, read: readBriefingReuse, entry: briefingReuseCalibrationEntry },
  // Skeleton-first order (cycle 13): one closed request shape for every stage of the design-guide decision (place, parts, order, repair, fill check, re-choose).
  '/decision/briefing-skeleton': SKELETON_JUDGE,
})
const OBSERVE_PATH = '/decision/briefing-observe'
const OBSERVE_MAX_BODY_BYTES = 65536
const JUDGE_ROUTES = new Map(Object.entries(JUDGES).flatMap(([root, judge]) => ['prepare', 'run', 'cancel'].map(action => [`${root}/${action}`, { action, judge }])))
const CHECK_MAX_BODY_BYTES = 16384
const KINDS = new Set(['업무 전표', '메모', '자료', '상태표'])
const MODES = new Set(['advisory', 'on'])
const TTL_MS = 60_000
const MAX_PENDING = 32
const MAX_BODY_BYTES = 4096
const MAX_VISUAL_PREPARE_BYTES = MAX_BODY_BYTES + MAX_BOARD_VISUAL_IMAGE_CHARS
const MAX_PACKET_BYTES = MAX_BOARD_VISUAL_IMAGE_CHARS + 8192
const MAX_RETAINED_PACKET_BYTES = 8 * 1024 * 1024
const MANUAL = Object.freeze({ status: 'manual' })
const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const ticketValid = ticket => typeof ticket === 'string' && /^[a-f0-9]{48}$/.test(ticket)

// Count original request bytes (including whitespace, duplicate fields, escapes,
// etc.), not a reserialized DTO. Reserve the extra room only for the image.
async function readPrepareBody(req) {
  let bytes = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > MAX_VISUAL_PREPARE_BYTES) {
      req.resume()
      return { bytes, body: null }
    }
    chunks.push(chunk)
  }
  try { return { bytes, body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))) } }
  catch { return { bytes, body: null } }
}

function normalizePrepare(body) {
  const hasVisual = body != null && Object.hasOwn(body, 'visual')
  if (!exactKeys(body, hasVisual ? ['cue', 'items', 'wide', 'tall', 'visual'] : ['cue', 'items', 'wide', 'tall']) || typeof body.cue !== 'string' ||
      typeof body.wide !== 'boolean' || typeof body.tall !== 'boolean' ||
      !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 12) return null
  // The returned canonical cue, not the raw request, is the required review surface.
  const rawCue = body.cue.normalize('NFC').trim()
  if (!rawCue || rawCue.length > 280 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(rawCue)) return null
  const cue = publicText(rawCue, 280).trim()
  if (!cue || cue.length > 280 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(cue)) return null
  const items = []
  const hasScene = body.items.some(item => item != null && Object.hasOwn(item, 'scene'))
  const itemKeys = hasScene ? ['kind', 'focus', 'movable', 'scene'] : ['kind', 'focus', 'movable']
  let focusCount = 0
  for (const item of body.items) {
    if (!exactKeys(item, itemKeys) || !KINDS.has(item.kind) ||
        typeof item.focus !== 'boolean' || typeof item.movable !== 'boolean' ||
        (item.focus && ++focusCount > 1)) return null
    const scene = hasScene ? normalizeBoardPresentationScene(item.scene) : null
    if (hasScene && !scene) return null
    items.push({ kind: item.kind, focus: item.focus, movable: item.movable, ...(scene ? { scene } : {}) })
  }
  const visual = hasVisual ? validateBoardVisual(body.visual) : null
  if (hasVisual && !visual) return null
  return { cue, items, wide: body.wide, tall: body.tall, hasScene, visual }
}

/**
 * Local Board layout choice only. This route has no Board/store handle, no write
 * operation and no reasoning client. The trusted chrome caller must offer only
 * shareable descriptors and show the canonical preview before a fresh click.
 * Optional visual candidates must be feasible in current chrome state. PNG
 * validation bounds the wire only; it cannot establish pixel-release authority.
 * `credentials` is the isolated Decisions store (not Codex/Claude/env auth).
 * `budget` is the existing shared Decisions budget. `invalidate()` must be called
 * synchronously on successful key/mode changes to revoke pending and active work.
 * `fetchImpl` and `now` support offline fixtures; production uses fixed defaults.
 */
export function createBoardPresentationHttpHandler({ credentials, getMode, budget, port = 39218, provider = 'openai',
  fetchImpl, now = () => performance.now(), calibrationLog = null, briefing = null, briefingBindings: persistedBindings = null } = {}) {
  if (typeof credentials?.getApiKey !== 'function' || typeof credentials?.savedAt !== 'function' ||
      typeof getMode !== 'function' || typeof budget?.canSpend !== 'function' ||
      typeof budget?.record !== 'function' || typeof now !== 'function') throw new TypeError('Board Decisions dependencies are required')

  // Process-local, Board-scoped identity. The same callback signs the actual
  // credential the Decisions client chose, at the last synchronous dispatch gate.
  let bindingKey = randomBytes(32)
  let epoch = 0
  const recipientForKey = (key, endpoint, model) => {
    const revision = credentials.savedAt()
    if (typeof key !== 'string' || !key.trim() || !Number.isSafeInteger(revision) || revision < 0) return null
    return createHmac('sha256', bindingKey).update(JSON.stringify([
      'egdesk:board-presentation:v1', endpoint, model, revision, key,
    ])).digest('hex')
  }
  const client = createDecisionClient({ getApiKey: () => credentials.getApiKey(), budget, recipientForKey, fetchImpl, provider })
  const pending = new Map()
  let pendingBytes = 0
  let active = null

  function authority({ checkBudget = true } = {}) {
    const mode = getMode()
    if (!MODES.has(mode)) return { mode: 'off', reason: 'mode-off' }
    const binding = recipientForKey(credentials.getApiKey(), DECISION_PROVIDERS[provider].endpoint, DECISION_PROVIDERS[provider].model)
    if (!binding) return { mode, reason: 'not-configured' }
    if (checkBudget && budget.canSpend() !== true) return { mode, reason: 'budget-exceeded' }
    return { mode, binding }
  }

  // Content-free calibration record (canon 5.3, egdesk-decision-calibration-log.mjs): the two top probabilities, the bar that
  // applied and what it would have done. No option names, slots, cue, ids, geometry or image. Never throws, never changes the reply.
  const FAILURES = new Set(['timeout', 'unreachable', 'bad_response', 'no_credit', 'rate_limited', 'budget_exceeded', 'spend_limit_reached',
    'invalid_key', 'server_error', 'model_unavailable'])
  function calibrate(prepared, answers, result, fallback = null) {
    try {
      if (typeof calibrationLog?.record !== 'function') return
      const a = answers?.board_view, rows = Array.isArray(a?.probabilities) ? a.probabilities : []
      const accepted = result?.status === 'preview' || result?.status === 'advisory-only'
      calibrationLog.record({ feature: 'board_arrangement', mode: prepared.mode, candidates: prepared.options.length,
        ...(fallback ? { fallback, judgments: [] } : {
          attached: prepared.mode === 'on' && result?.status === 'preview',
          judgments: [{ q: 'choice', would: accepted ? 'accept' : 'reject', top: rows[0]?.probability, second: rows[1]?.probability,
            p: a?.confidence, confidence: a?.confidence, options: prepared.options.length,
            margin: Number.isFinite(rows[0]?.probability) && Number.isFinite(rows[1]?.probability) ? rows[0].probability - rows[1].probability : undefined,
            threshold: DEFAULT_DECISION_THRESHOLDS.choice, minMargin: DEFAULT_DECISION_THRESHOLDS.margin }] }) })
    } catch { /* recording must never affect the reply */ }
  }

  function calibrateCheck(judge, prepared, answers, result) {
    try { calibrationLog?.record?.(judge.entry(prepared, answers, result)) } catch { /* recording must never affect the reply */ }
  }
  // What each mode may return from a canvas check. Advisory records the verdict kind and returns no findings; off never reaches here.
  function checkReply(prepared, result) {
    if (result.status === 'manual') return MANUAL
    if (prepared.mode === 'advisory') return { status: 'advisory-only', verdict: result.verdict }
    return result.reply ?? { status: result.status, understandable: result.understandable, findings: result.findings, where: result.where }
  }

  function discard(ticket) {
    const entry = pending.get(ticket)
    if (!entry) return null
    pending.delete(ticket)
    pendingBytes -= entry.packetBytes
    clearTimeout(entry.timer)
    return entry
  }

  async function run(ticket, res) {
    // Consume even if a new authority/budget check denies this valid confirmation.
    // This happens before the first async step, so duplicate runs cannot dispatch.
    const entry = discard(ticket)
    if (!entry || active || res.destroyed || now() >= entry.expiresAt) return MANUAL
    const { prepared, outbound, expiresAt, packetBytes, judge } = entry
    const isCheck = !!judge
    const matches = state => state.mode === prepared.mode && state.binding === prepared.binding
    const gate = authority()
    // Name the one refusal the user can act on (the local monthly cap); every other mismatch stays a plain manual.
    if (!matches(gate)) return gate.mode === prepared.mode && gate.reason === 'budget-exceeded' ? { status: 'manual', reason: 'budget_exceeded' } : MANUAL

    const controller = new AbortController()
    const abort = () => controller.abort()
    active = { ticket, abort, packetBytes }
    res.once('close', abort)
    const timer = setTimeout(abort, Math.max(1, expiresAt - now()))
    timer.unref()
    let authorized = false
    try {
      const { answers } = await client.decide({ ...outbound, signal: controller.signal, timeoutMs: FOREGROUND_DECISION_TIMEOUT_MS,
        authorizeDispatch(recipient) {
          if (authorized || recipient !== prepared.binding || controller.signal.aborted || res.destroyed || now() >= expiresAt) return false
          authorized = matches(authority())
          return authorized
        },
      })
      // Usage was already recorded by the client: do not reject a valid answer
      // merely because this very call reached the cap. Revocation still wins.
      if (!authorized || controller.signal.aborted || res.destroyed || now() >= expiresAt) {
        if (authorized && !controller.signal.aborted && !res.destroyed) calibrate(prepared, null, null, 'timeout')
        return MANUAL
      }
      const current = authority({ checkBudget: false })
      if (!matches(current)) { calibrate(prepared, null, null, 'mode_changed'); return MANUAL }
      if (isCheck) {
        const checked = judge.read(prepared, answers, current.binding)
        calibrateCheck(judge, prepared, answers, checked)
        return checkReply(prepared, checked)
      }
      const result = readBoardPresentation(prepared, answers, current.binding)
      calibrate(prepared, answers, result)
      if (result.status === 'preview') return { status: 'preview', preview: result.preview }
      if (result.status === 'advisory-only') return { status: 'advisory-only', suggestion: result.suggestion }
      return MANUAL
    } catch (error) {
      // Do not echo provider errors, details, answers, or credentials. No retry.
      if (authorized && FAILURES.has(error?.code)) calibrate(prepared, null, null, error.code)
      // A closed reason word only (never provider text): the screen can say what happened, as the DM chooser does.
      const reason = FAILURES.has(error?.code) ? (error.code === 'timeout' && error.dispatched === false ? 'timeout_unsent' : error.code) : null
      return reason ? { status: 'manual', reason } : MANUAL
    } finally {
      clearTimeout(timer)
      res.off('close', abort)
      active = null
    }
  }

  // One judgment prepared: the closed DTO is validated by the judge itself, the outbound packet is kept with a single-use ticket.
  function prepareJudge(judge, body) {
    const { mode, binding, reason } = authority()
    if (!binding) return { code: 200, body: { status: 'disabled', mode, reason } }
    const time = now()
    for (const [token, entry] of pending) if (time >= entry.expiresAt) discard(token)
    if (pending.size >= MAX_PENDING) return { code: 200, body: { status: 'disabled', mode, reason: 'busy' } }
    const prepared = judge.prepare({ mode, binding, dto: body })
    if (prepared.status !== 'prepared') return { code: 400, body: { status: 'manual', reason: 'invalid-request' } }
    const outbound = { model: client.model, ...prepared.packet }
    const packetBytes = Buffer.byteLength(JSON.stringify(outbound))
    if (packetBytes > MAX_PACKET_BYTES || pendingBytes + (active?.packetBytes ?? 0) + packetBytes > MAX_RETAINED_PACKET_BYTES) return { code: 200, body: { status: 'disabled', mode, reason: 'busy' } }
    const ticket = randomBytes(24).toString('hex')
    const expiresAt = now() + TTL_MS
    const timer = setTimeout(() => discard(ticket), TTL_MS)
    timer.unref()
    pendingBytes += packetBytes
    pending.set(ticket, { prepared, outbound, packetBytes, timer, expiresAt, judge })
    return { code: 200, body: { status: 'prepared', ticket, mode, expiresInMs: TTL_MS, preview: { cue: prepared.dto.purpose ?? '', items: prepared.dto.items ?? [], packet: outbound } } }
  }

  // Briefing flow, observe only (cycle 8): when the Decisions mode is advisory and the chrome's flag is on, a finished answer's placement and reuse/retrieve judgments
  // are asked and RECORDED (calibration), nothing else: no design request, no publish, no change anywhere. Any other mode does nothing at all.
  const OWNER_WORDS = new Set(['agent', 'user', 'shared']), VIS_WORDS = new Set(['visible', 'collapsed', 'offscreen']), KIND_WORDS = new Set(['source', 'artifact', 'output'])
  // The only refs the chrome may name: a published output id (and its own card id as a hint). The bridge binds it itself from its output store.
  const observeRef = ref => ref && typeof ref === 'object' && typeof ref.outputId === 'string' && /^[\da-f-]{36}$/i.test(ref.outputId)
    ? { outputId: ref.outputId, ...(typeof ref.viewId === 'string' && ref.viewId && ref.viewId.length <= 256 ? { viewId: ref.viewId } : {}) } : {}
  function observeCandidates(list, boardId = null) {
    if (!Array.isArray(list)) return []
    const text = (v, max) => typeof v === 'string' && v.length <= max ? v : undefined
    const safeRect = r => r && typeof r === 'object' && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0
      ? { x: r.x, y: r.y, width: r.width, height: r.height } : undefined
    return list.slice(0, 12).flatMap(c => {
      if (!c || typeof c !== 'object' || typeof c.id !== 'string' || c.id.length > 256 || !KIND_WORDS.has(c.kind) || typeof c.label !== 'string' || c.label.length > 200 || !c.ref || typeof c.ref !== 'object') return []
      if (typeof boardId === 'string' && boardId && typeof c.boardId === 'string' && c.boardId && c.boardId !== boardId) return []
      const rect = safeRect(c.rect)
      return [{ id: c.id, ...(typeof c.boardId === 'string' && c.boardId.length <= 256 ? { boardId: c.boardId } : {}), ref: observeRef(c.ref), kind: c.kind, label: c.label, ...(text(c.gist, 400) ? { gist: c.gist } : {}), onBoard: c.onBoard === true, maySend: c.maySend === true,
        ...(rect ? { rect } : {}), owner: OWNER_WORDS.has(c.owner) ? c.owner : undefined, createdForAnswer: text(c.createdForAnswer, 256) ?? null, superseded: c.superseded === true, stale: c.stale === true,
        visibility: VIS_WORDS.has(c.visibility) ? c.visibility : 'visible' }]
    })
  }
  const briefingFlows = new Set() // answers whose `on` flow has started (bounded)
  // What each card this flow published was built from: outputId -> { keys (opaque material keys), trait, component, outputKey, conversationId, version, hash }.
  // It lets a later answer recognise "this card already shows these materials" by the card's provenance instead of by its title, and continue the version chain.
  // Cycle 23: the bridge passes a persisted Map (egdesk-briefing-bindings.mjs, its own data dir, ids/keys/hashes only); without it, in memory as before.
  const briefingBindings = persistedBindings instanceof Map ? persistedBindings : new Map()
  // Cycle 45: prefill entries by answer (egdesk-briefing-prefill.mjs), and the last board the chrome showed per conversation (cards and viewport), which a prefill uses because it starts
  // before the chrome asks. A prefill whose view was not the real one is a miss, never a different board.
  const safeSlice = (v, max) => {
    if (typeof v !== 'string' || !Number.isFinite(max) || max <= 0) return ''
    if (v.length <= max) return v
    let end = Math.floor(max)
    if (end > 0 && end < v.length && v.charCodeAt(end - 1) >= 0xd800 && v.charCodeAt(end - 1) <= 0xdbff && v.charCodeAt(end) >= 0xdc00 && v.charCodeAt(end) <= 0xdfff) end--
    return v.slice(0, end)
  }
  const prefills = createPrefillStore(), lastViews = new Map()
  async function observe(body) {
    const mode = getMode(), want = body?.flow === 'on' ? 'on' : 'advisory'
    if (!['advisory', 'on'].includes(mode) || want !== mode) return { status: 'skipped', reason: 'mode' }
    if (!body || typeof body.report !== 'string' || !body.report.trim() || body.report.length > 20000) return { status: 'skipped', reason: 'invalid' }
    const live = mode === 'on'
    // Skeleton-first also for the advisory recording (cycle 14): the same place and parts judgments the `on` path would ask, recorded only. It needs the answer's run
    // (for the turn's materials), not the subjective model. Without the bridge's dependency factory (or with the earlier order) the earlier recording stays.
    const skeleton = briefing?.order === 'skeleton' && typeof briefing?.runFor === 'function'
    // The full flow needs the subjective model, the run of that answer and the publish path. Without all three nothing runs at all (never a half flow).
    if (live && !((typeof briefing?.engine === 'function' || typeof briefing?.engineFor === 'function') && typeof briefing?.runFor === 'function' && typeof briefing?.propose === 'function')) return { status: 'skipped', reason: 'no-engine' }
    const ids = { conversationId: body.conversationId, runId: body.runId, answerId: body.currentAnswerId }
    const answerRun = live || skeleton ? briefing.runFor(ids) : null
    if ((live || skeleton) && !answerRun) return { status: 'skipped', reason: 'run-gone' }
    if (answerRun && (
      (typeof body.conversationId === 'string' && body.conversationId && typeof answerRun.conversationId === 'string' && answerRun.conversationId && body.conversationId !== answerRun.conversationId) ||
      (typeof body.currentAnswerId === 'string' && body.currentAnswerId && typeof answerRun.answerId === 'string' && answerRun.answerId && body.currentAnswerId !== answerRun.answerId)
    )) return { status: 'skipped', reason: 'run-mismatch' }
    // Completed messages only (D1): the briefing is proposed for an answer that is already posted in full. A run that is still working, failed or was stopped gets none.
    if ((live || skeleton) && answerRun.status !== 'completed') return { status: 'skipped', reason: 'run-not-completed' }
    const canonicalConvId = answerRun?.conversationId ?? ids.conversationId
    const canonicalAnswerId = answerRun?.answerId ?? ids.answerId
    const boardId = typeof answerRun?.boardId === 'string' && answerRun.boardId ? answerRun.boardId : (typeof body.boardId === 'string' && body.boardId ? body.boardId : null)
    // One flow per answer, whatever asks again.
    const flowKey = live ? `${canonicalConvId}/${canonicalAnswerId}` : null
    if (live && briefingFlows.has(flowKey)) return { status: 'skipped', reason: 'already' }
    // The same model that wrote the answer, on a private fork (egdesk-briefing-engine.mjs); null when it is switched off or that engine cannot fork.
    const engine = !live ? null : typeof briefing.engineFor === 'function' ? briefing.engineFor(answerRun, { report: body.report }) : briefing.engine
    if (live && typeof engine !== 'function') return { status: 'skipped', reason: 'no-engine' }
    if (live) { briefingFlows.add(flowKey); if (briefingFlows.size > 200) briefingFlows.delete(briefingFlows.values().next().value) }
    const claimed = live && briefing.prefill === 'on' ? prefills.claim(`${canonicalConvId}/${canonicalAnswerId}`) : null // c45: what a prefill already asked of the engine for this answer
    if (claimed) await claimed.idle() // its Decision requests (a few seconds at the start of the turn) are over before this flow asks its own
    const sink = { destroyed: false, writableEnded: false, once() {}, off() {} }
    const route = judge => ({ prepare: async dto => prepareJudge(judge, dto).body, run: ticket => run(ticket, sink), cancel: async ticket => { discard(ticket) } })
    const list = observeCandidates(body.candidates, boardId)
    if (typeof canonicalConvId === 'string' && briefing?.prefill === 'on') { lastViews.delete(canonicalConvId); lastViews.set(canonicalConvId, { list, viewport: body.viewport ?? null }); while (lastViews.size > 50) lastViews.delete(lastViews.keys().next().value) }
    // ONE egress mechanism (D2): the Decision model follows the same data-sharing permissions as the other models, through the shared gate. There is no separate consent here:
    // every judgment request of the flow (placement, reuse/retrieve, flow check) is asked of the gate by runBriefingFlow before it is sent.
    // Skeleton-first (default of the `on` path since cycle 13; briefing.order, set by the bridge's dependency factory): the Decision model decides the design guide from the
    // component catalog, the turn's materials and the cards already on the board; the subjective model only fills the slots. The request text and the materials are data
    // the run's own model already had (run / memory classes of the same gate); card labels as before (canvas).
    const materials = skeleton && typeof briefing.materialsFor === 'function' ? briefing.materialsFor(answerRun) : []
    const view = body.viewport, viewport = view && [view.x, view.y, view.width, view.height].every(Number.isFinite) && view.width > 0 && view.height > 0 ? { x: view.x, y: view.y, width: view.width, height: view.height } : null
    const gate = createEgressGate(modelDataPermissions({ canvasMaySend: list.some(c => c.maySend === true), ...(skeleton ? { runActive: true, memoryScope: Array.isArray(materials) && materials.length ? { attachedThisTurn: materials.length } : null } : {}) }))
    const out = skeleton ? await runSkeletonFlow({ request: typeof body.request === 'string' ? safeSlice(body.request, 2000) : '', answer: body.report, materials, candidates: list, boardId, egress: gate, viewport,
      currentAnswerId: typeof canonicalAnswerId === 'string' ? canonicalAnswerId.slice(0, 256) : null, judge: route(JUDGES['/decision/briefing-skeleton']), fill: claimed ? cachingFill(engine, claimed) : engine, observeOnly: !live, bindings: briefingBindings, fillCheck: briefing.fillCheck, coverageCheck: briefing.coverage, layers: briefing.layers === 'on', allow: async () => true })
      : await runBriefingFlow({ report: body.report, candidates: list, boardId, egress: gate, currentAnswerId: typeof canonicalAnswerId === 'string' ? canonicalAnswerId.slice(0, 256) : null,
      decide: { placement: route(JUDGES['/decision/briefing-placement']), reuse: route(JUDGES['/decision/briefing-reuse']), ...(live ? { check: route(JUDGES['/decision/briefing-check']) } : {}) },
      engine, observeOnly: !live, allow: async () => true })
    const summary = { status: 'observed', stages: out.stages ?? [], outcome: out.status, judgeRequests: out.stats?.judgeRequests ?? 0, ...(out.reason ? { reason: out.reason } : {}), ...(skeleton ? { order: 'skeleton', fillTurns: out.stats?.fillTurns ?? 0 } : {}), ...(claimed ? { prefill: { ...claimed.counts } } : {}) }
    if (!live || out.status !== 'presented') return summary
    // Passed the flow check: create the (0..n) allowed new components, then propose through the same validation as the tool. Any failure leaves chat only.
    try {
      // Every new component's text is written first; only when all of them exist is anything published (no half-made set).
      const drafts = []
      for (const component of out.newComponents) {
        // Skeleton-first: the card text was already built by code from validated slot data. Design-first: the model writes it on one more private turn.
        const drafted = typeof component.markdown === 'string' ? { markdown: component.markdown } : await engine({ kind: 'briefing_component', part: component.part, title: component.title, summary: component.summary })
        if (typeof drafted?.markdown !== 'string' || !drafted.markdown.trim() || typeof briefing.publishOutput !== 'function') throw new Error('component')
        drafts.push({ component, markdown: drafted.markdown })
      }
      const created = Object.create(null), used = new Set(), replaced = new Set()
      for (const { component, markdown } of drafts) {
        // Cycle 22: the same part of the same matter continues its earlier output (next version, same outputKey); anything else is a new output as before.
        const earlier = continuedBriefingOutput(briefingBindings, component, answerRun.conversationId, used)
        const published = await briefing.publishOutput(answerRun, { title: component.title, markdown, outputKey: earlier?.outputKey ?? `briefing-${randomBytes(5).toString('hex')}` })
        created[component.alias] = { outputId: published.output.id }
        used.add(published.output.outputKey)
        if (earlier && published.output.outputKey === earlier.outputKey && published.output.previousId) replaced.add(published.output.previousId)
        // Cycle 23: the output a remembered binding names is gone from the store (nothing to continue): that binding goes too.
        if (earlier && published.output.outputKey === earlier.outputKey && !published.output.previousId) briefingBindings.delete(earlier.outputId)
        if (Array.isArray(component.materialKeys) && component.materialKeys.length) {
          briefingBindings.set(published.output.id, { keys: [...component.materialKeys], trait: component.trait, component: component.component, outputKey: published.output.outputKey, conversationId: answerRun.conversationId,
            ...(Number.isSafeInteger(published.output.version) ? { version: published.output.version } : {}), ...(typeof published.output.hash === 'string' ? { hash: published.output.hash } : {}) })
          if (briefingBindings.size > 500) briefingBindings.delete(briefingBindings.keys().next().value)
        }
      }
      const args = completeBriefingArgs(out, created)
      if (!args) throw new Error('args')
      const proposed = await briefing.propose(answerRun, args)
      // The card on the board that still shows a replaced version is the Agent's own stale output: offered for folding in this same reply (only a proposal the person
      // applies on their own screen), unless the briefing points at it, it is folded already, or it is not the Agent's own.
      const pointed = new Set(args.steps.flatMap(step => step.targets.map(target => target.viewId).filter(Boolean)))
      const stale = list.filter(c => replaced.has(c.ref?.outputId) && c.owner === 'agent' && c.onBoard && c.visibility !== 'collapsed' && !pointed.has(c.id)).map(c => c.id)
      const retrievals = [...new Set([...out.retrievals.map(r => r.id), ...stale])].map(viewId => ({ viewId }))
      return { ...summary, outcome: 'presented', briefingId: proposed.id, steps: proposed.steps.length, newComponents: out.newComponents.length, retrievals }
    } catch { return { ...summary, outcome: 'fallback-chat', reason: 'publish-failed' } }
  }
  // Cycle 45 (EGDESK_BRIEFING_PREFILL=on, default off): called by the runtime when a turn is accepted (decisionContext.briefingPrefill), while the answer is still being written. It runs the same flow
  // as observe up to the first fill with NO answer text (the earlier placement path) and sends that fill turn at once; nothing is published or proposed, no flow is marked started. The route after
  // the answer claims the entry and uses a reply whose request is identical (egdesk-briefing-prefill.mjs); a different request is a miss. Never throws, never delays the turn.
  async function prefill({ run: answerRun, request, candidates, viewport: given } = {}) {
    try {
      if (briefing?.prefill !== 'on' || getMode() !== 'on') return { status: 'skipped', reason: 'off' }
      const text = typeof request === 'string' ? safeSlice(request.trim(), 2000) : ''
      if (!text || !answerRun || typeof answerRun.conversationId !== 'string' || typeof answerRun.answerId !== 'string') return { status: 'skipped', reason: 'invalid' }
      if (briefing.order !== 'skeleton' || typeof briefing.engineFor !== 'function' || typeof briefing.materialsFor !== 'function') return { status: 'skipped', reason: 'no-engine' }
      const key = `${answerRun.conversationId}/${answerRun.answerId}`
      if (briefingFlows.has(key) || prefills.has(key)) return { status: 'skipped', reason: 'already' }
      const materials = briefing.materialsFor(answerRun)
      if (!Array.isArray(materials) || !materials.length) return { status: 'skipped', reason: 'no-materials' }
      const engine = briefing.engineFor(answerRun, { report: '' })
      if (typeof engine !== 'function') return { status: 'skipped', reason: 'no-engine' }
      const entry = prefills.begin(key)
      if (!entry) return { status: 'skipped', reason: 'already' }
      let out
      try {
        // the board the chrome showed: given with the call when the caller has it, else the last one this conversation's briefing saw (none yet = an empty board; the request after the answer
        // is then different when the board has cards, which is a miss, never a different board)
        const startEpoch = epoch
        const boardId = typeof answerRun.boardId === 'string' && answerRun.boardId ? answerRun.boardId : null
        const last = lastViews.get(answerRun.conversationId) ?? { list: [], viewport: null }
        const view = Array.isArray(candidates) ? { list: observeCandidates(candidates, boardId), viewport: given ?? last.viewport } : given ? { list: last.list, viewport: given } : last, vp = view.viewport
        const viewport = vp && [vp.x, vp.y, vp.width, vp.height].every(Number.isFinite) && vp.width > 0 && vp.height > 0 ? { x: vp.x, y: vp.y, width: vp.width, height: vp.height } : null
        const gate = createEgressGate(modelDataPermissions({ canvasMaySend: view.list.some(c => c.maySend === true), runActive: true, memoryScope: { attachedThisTurn: materials.length } }))
        const sink = { destroyed: false, writableEnded: false, once() {}, off() {} }
        // one Decision request at a time in this handler: wait (bounded) for a request in flight rather than be answered 'manual'
        const route = judge => ({ prepare: async dto => prepareJudge(judge, dto).body, cancel: async ticket => { discard(ticket) },
          run: async ticket => { for (let i = 0; i < 60 && active && epoch === startEpoch; i++) await new Promise(resolve => { const t = setTimeout(resolve, 50); t.unref?.() }); if (epoch !== startEpoch) return MANUAL; entry.judging(1); try { return await run(ticket, sink) } finally { entry.judging(-1) } } })
        const fill = want => entry.speculate(engine, want)
        fill.lastFailure = () => (typeof engine.lastFailure === 'function' ? engine.lastFailure() : null)
        out = await runSkeletonFlow({ request: text, answer: '', materials, candidates: view.list, boardId, egress: gate, viewport, currentAnswerId: answerRun.answerId, judge: route(JUDGES['/decision/briefing-skeleton']), fill,
          observeOnly: false, bindings: briefingBindings, fillCheck: briefing.fillCheck, coverageCheck: briefing.coverage, layers: briefing.layers === 'on', prefill: true, allow: async () => true })
      } finally { entry.judgesFinished() }
      return { status: 'prefilled', outcome: out.status, ...(out.reason ? { reason: out.reason } : {}), ...entry.counts }
    } catch { return { status: 'skipped', reason: 'unavailable' } }
  }
  async function observeRoute(req, res, url) {
    const canWrite = () => !res.destroyed && !res.writableEnded && !res.headersSent
    const reply = (code, body) => { if (canWrite()) sendJson(res, code, body); return true }
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'manual', reason: 'loopback-required' })
    if (req.method !== 'POST') { if (canWrite()) res.setHeader('Allow', 'POST'); return reply(405, { status: 'manual', reason: 'post-required' }) }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reply(415, { status: 'manual', reason: 'json-required' })
    if (url.search) return reply(400, { status: 'manual', reason: 'invalid-request' })
    let body
    try { body = await readJsonBody(req, { maxBytes: OBSERVE_MAX_BODY_BYTES }) } catch (error) { return reply(error?.httpStatus === 413 ? 413 : 400, { status: 'manual', reason: 'invalid-request' }) }
    try { return reply(200, await observe(body)) } catch { return reply(200, { status: 'skipped', reason: 'unavailable' }) }
  }

  const handle = async (req, res, parsedUrl) => {
    let url = parsedUrl
    if (!url) {
      try { url = new URL(req.url, `http://127.0.0.1:${port}`) } catch { return false }
    }
    if (url.pathname === OBSERVE_PATH) return observeRoute(req, res, url)
    const route = JUDGE_ROUTES.get(url.pathname)
    const action = ACTIONS.get(url.pathname) ?? route?.action
    if (!action) return false
    const isCheck = !!route
    const canWrite = () => !res.destroyed && !res.writableEnded && !res.headersSent
    const reply = (code, body) => { if (canWrite()) sendJson(res, code, body); return true }
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'manual', reason: 'loopback-required' })
    if (req.method !== 'POST') {
      if (canWrite()) res.setHeader('Allow', 'POST')
      return reply(405, { status: 'manual', reason: 'post-required' })
    }
    // Reject bodyless/simple requests before reading; query parameters are not a DTO.
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reply(415, { status: 'manual', reason: 'json-required' })
    if (url.search) return reply(400, { status: 'manual', reason: 'invalid-request' })
    const limit = isCheck ? CHECK_MAX_BODY_BYTES : action === 'prepare' ? MAX_VISUAL_PREPARE_BYTES : MAX_BODY_BYTES
    if (Number(req.headers['content-length']) > limit) return reply(413, { status: 'manual', reason: 'invalid-request' })
    let body, bytes = 0
    try {
      if (action === 'prepare' && !isCheck) ({ body, bytes } = await readPrepareBody(req))
      else body = await readJsonBody(req, { maxBytes: isCheck ? CHECK_MAX_BODY_BYTES : MAX_BODY_BYTES })
    } catch (error) { return reply(error?.httpStatus === 413 ? 413 : 400, { status: 'manual', reason: 'invalid-request' }) }
    if (res.destroyed || res.writableEnded) return true
    try {
      if (isCheck && action === 'prepare') { const out = prepareJudge(route.judge, body); return reply(out.code, out.body) }
      if (action === 'prepare') {
        // Reject oversized text, malformed JSON, or non-image padding before PNG work.
        const imageChars = typeof body?.visual?.image === 'string' ? body.visual.image.length : 0
        if (bytes > MAX_VISUAL_PREPARE_BYTES || (bytes > MAX_BODY_BYTES &&
            (imageChars > MAX_BOARD_VISUAL_IMAGE_CHARS || bytes - imageChars > MAX_BODY_BYTES))) {
          return reply(413, { status: 'manual', reason: 'invalid-request' })
        }
        const dto = normalizePrepare(body)
        if (!dto) return reply(bytes > MAX_BODY_BYTES ? 413 : 400, { status: 'manual', reason: 'invalid-request' })
        const { mode, binding, reason } = authority()
        if (!binding) return reply(200, { status: 'disabled', mode, reason })
        const time = now()
        for (const [token, entry] of pending) if (time >= entry.expiresAt) discard(token)
        if (pending.size >= MAX_PENDING) return reply(200, { status: 'disabled', mode, reason: 'busy' })

        const items = dto.items.map((item, i) => ({ slot: String.fromCharCode(65 + i), ...item }))
        let prepared = prepareBoardPresentation({ mode, binding, requestText: dto.cue,
          selection: items.map(item => ({ id: item.slot, approvedKind: item.kind, movable: item.movable,
            renderable: true, canRead: true, maySendDescriptor: true, ...(dto.hasScene ? { scene: item.scene } : {}) })),
          focusId: items.find(item => item.focus)?.slot,
          // Threshold markers for the existing planning contract, never real geometry.
          viewport: { width: dto.wide ? 664 : 0, height: dto.tall ? 200 : 0 },
          // Build the transfer candidate locally; only /run can make this dispatchable.
          authority: { approved: true, revision: binding, reviewedCue: dto.cue },
        })
        if (prepared.status !== 'prepared') return reply(200, { status: 'disabled', mode, reason: 'no-choice' })
        if (dto.visual) prepared = attachBoardVisual(prepared, dto.visual)
        if (!prepared) return reply(200, { status: 'disabled', mode, reason: 'no-choice' })
        // The client uses this fixed model and serializes these exact input/questions.
        // Keep the outbound snapshot with the one-use ticket; /run accepts no replacements.
        const outbound = { model: client.model, ...prepared.packet }
        const packetBytes = Buffer.byteLength(JSON.stringify(outbound))
        if (packetBytes > MAX_PACKET_BYTES || pendingBytes + (active?.packetBytes ?? 0) + packetBytes > MAX_RETAINED_PACKET_BYTES) {
          return reply(200, { status: 'disabled', mode, reason: 'busy' })
        }
        const ticket = randomBytes(24).toString('hex')
        const expiresAt = now() + TTL_MS
        const timer = setTimeout(() => discard(ticket), TTL_MS)
        timer.unref()
        pendingBytes += packetBytes
        pending.set(ticket, { prepared, outbound, packetBytes, timer, expiresAt })
        return reply(200, { status: 'prepared', ticket, mode, expiresInMs: TTL_MS,
          preview: { cue: dto.cue, items, options: prepared.options, wide: dto.wide, tall: dto.tall,
            ...((dto.hasScene || dto.visual) ? { packet: outbound } : {}) } })
      }
      if (action === 'cancel') {
        if (!exactKeys(body, ['ticket']) || !ticketValid(body.ticket)) return reply(400, { status: 'manual', reason: 'invalid-request' })
        discard(body.ticket)
        if (active?.ticket === body.ticket) active.abort()
        return reply(200, { status: 'cancelled' })
      }
      if (!exactKeys(body, ['ticket', 'confirm']) || !ticketValid(body.ticket) || body.confirm !== true) {
        return reply(400, { status: 'manual', reason: 'confirmation-required' })
      }
      return reply(200, await run(body.ticket, res))
    } catch {
      return reply(200, action === 'prepare' ? { status: 'disabled', reason: 'unavailable' } : MANUAL)
    }
  }

  // Public authority epoch; never expose the credential binding or its secret.
  handle.prefill = prefill
  handle.forgetConversation = conversationId => {
    if (typeof conversationId !== 'string' || !conversationId) return 0
    let dropped = prefills.forgetConversation(conversationId)
    if (lastViews.delete(conversationId)) dropped += 1
    const prefix = `${conversationId}/`
    for (const key of [...briefingFlows]) {
      if (key === conversationId || key.startsWith(prefix)) { briefingFlows.delete(key); dropped += 1 }
    }
    return dropped
  }
  handle.settingsRevision = () => createHmac('sha256', bindingKey).update('egdesk:board-settings:v1').digest('hex')
  handle.invalidate = () => {
    epoch += 1
    bindingKey = randomBytes(32)
    for (const ticket of pending.keys()) discard(ticket)
    active?.abort()
  }
  return handle
}
