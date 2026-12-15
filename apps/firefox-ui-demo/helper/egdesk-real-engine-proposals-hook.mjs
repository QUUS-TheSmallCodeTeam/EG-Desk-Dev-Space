// c33: real-engine check hook for the proposal registry (flag EGDESK_PROPOSAL_REGISTRY). After each turn it waits for the registration to settle and records what the answer left
// open, as defined items. expect.proposals judges it: { kinds: ['proposal', ...] (exactly these, in order), stepsAtLeast, optionsAtLeast, none: true }.
export const PROPOSALS_EXPECT_SCHEMA = Object.freeze({ type: 'object', additionalProperties: false, minProperties: 1, properties: {
  kinds: { type: 'array', minItems: 1, maxItems: 4, items: { enum: ['proposal', 'person_request', 'waiting_action'] } },
  stepsAtLeast: { type: 'integer', minimum: 1, maximum: 8 }, optionsAtLeast: { type: 'integer', minimum: 2, maximum: 4 }, none: { const: true } } })

export function validateProposalsExpect(expect, { conv = {} } = {}, where = '$.expect.proposals') {
  const out = []
  if (conv.flags?.EGDESK_PROPOSAL_REGISTRY !== 'on') out.push(`${where}: needs flags.EGDESK_PROPOSAL_REGISTRY = "on" in this conversation`)
  if (expect?.none === true && Object.keys(expect).length > 1) out.push(`${where}: none excludes every other key`)
  return out
}

export function judgeProposals(expect, items) {
  const exp = expect && typeof expect === 'object' && !Array.isArray(expect) ? expect : {}
  const open = (Array.isArray(items) ? items : []).filter(i => i && typeof i === 'object')
  const check = (name, pass, observed) => ({ check: name, ok: pass === true, detail: observed })
  const out = []
  if (exp.none === true) out.push(check('proposals.none', open.length === 0, open.map(i => i.kind)))
  if (exp.kinds) out.push(check('proposals.kinds', JSON.stringify(open.map(i => i.kind)) === JSON.stringify(exp.kinds), open.map(i => i.kind)))
  if (exp.stepsAtLeast) out.push(check('proposals.stepsAtLeast', open.some(i => (Array.isArray(i.steps) ? i.steps : []).length >= exp.stepsAtLeast), open.map(i => (Array.isArray(i.steps) ? i.steps : []).length)))
  if (exp.optionsAtLeast) out.push(check('proposals.optionsAtLeast', open.some(i => (Array.isArray(i.options) ? i.options : []).length >= exp.optionsAtLeast), open.map(i => (Array.isArray(i.options) ? i.options : []).length)))
  return out
}

// afterTurn (async, after the answer is posted) is the member that may wait on the live runtime; finishTurn is synchronous and its result is read at once. c36: this hook was first
// written as an async finishTurn, so its record and its expectations were a Promise nobody read and a declared expect.proposals was never judged (check-31pr passed without it).
export function createProposalsHook(conversation = null) {
  let chat = null
  const on = conversation?.flags?.EGDESK_PROPOSAL_REGISTRY === 'on'
  return {
    attach: deps => { chat = deps?.chat ?? null },
    async afterTurn(ctx) {
      const want = ctx?.expect?.proposals, cid = ctx?.state?.()?.conversationId
      if (!on && !want) return null // a conversation without the registry says nothing
      if (!chat || !cid) return want ? { record: null, expectations: [{ check: 'proposals.evaluated', ok: false, detail: { why: !chat ? 'no runtime attached' : 'no conversation' } }] } : null
      await chat.proposalRegistryIdle?.()
      const raw = chat.openItemsFor?.(cid)
      const items = (Array.isArray(raw) ? raw : []).filter(i => i && typeof i === 'object' && i.provider === 'proposals')
      return { record: { items: items.map(i => ({ kind: i.kind, text: String(i.text ?? '').slice(0, 200), steps: (Array.isArray(i.steps) ? i.steps : []).map(s => s?.text), options: (Array.isArray(i.options) ? i.options : []).map(o => o?.text) })) },
        expectations: want ? judgeProposals(want, items) : [] }
    },
    dispose() { chat = null },
  }
}
