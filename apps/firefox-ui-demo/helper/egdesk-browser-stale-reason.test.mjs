// L6 a1 (D25): every refusal before any input reached the helper as one code, BROWSER_OBSERVATION_STALE, and the Card's or the page actor's own words were
// dropped, so the real window could not tell a page that changed from a rule that always refuses (the Card's site rule) or a fact that keeps moving (16:17,
// httpbin form: every fill refused 18-21 ms after a fresh observation). The refusal now carries WHICH observed fact moved, in one closed word (staleBy), from
// the page actor and the Card through the helper to the tool result and the 'browser.tool.failed' record. Words only, never page content.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BROWSER_INPUT_DENIED_REASONS, BROWSER_STALE_REASONS, BROWSER_TARGET_REASONS, inputDeniedReasonOf, staleReasonOf, targetReasonOf } from './egdesk-browser-tool-runtime.mjs'
import { callTool, world } from './egdesk-claude-browser-world.fixture.mjs'

const actorSource = fs.readFileSync(new URL('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs', import.meta.url), 'utf8')
const surfaceSource = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')

test('staleBy: the Card\'s and the page actor\'s refusal words map to one closed word; anything else is other', () => {
  const cases = [
    ['Browser observation is stale [revision]; observe the current page again', 'revision'],
    ['Browser observation is stale [viewport]; observe the current page again', 'viewport'],
    ['Browser observation is stale [focus]; observe the current page again', 'focus'],
    ['Browser observation is stale [url]; observe the current page again', 'url'],
    ['Browser observation is stale [document]; observe the current page again', 'document'],
    ['Browser observation is stale [identity]; the document changed', 'identity'],
    ['Browser observation is stale [scroll]; the scroll position changed', 'scroll'],
    ['Browser navigation is outside the allowed sites [outside-site]', 'site-rule'],
    ['Browser frame is stale; observe the current page again', 'frame'],
    ['Browser target changed; observe again', 'target'],
    ['Browser target is unavailable; observe again', 'target'],
    ['Browser run binding is missing or changed', 'binding'],
    ['Browser Card, profile or account context changed', 'binding'],
    ['Browser request belongs to a different Card generation', 'card-generation'],
    ['Browser Card is already being operated', 'card-busy'],
    ['Browser action budget expired before dispatch', 'budget'],
    ['The user is operating this Browser Card directly; Agent requests are refused until the user allows control again from the Card', 'user-hold'],
    ['Browser action authority was revoked before input [ui-denied]', 'input-authority'],
    ['Browser action was reconciled as never sent; observe again', 'reply-lost'],
    ['Browser action lease is missing or expired', 'budget'],
    ['Browser observation is stale [made-up-word]; observe again', 'other'],
    ['Browser observation is stale; observe the current page again', 'other'],
    [undefined, 'other'], [{ toString: () => 'stale [revision]' }, 'other'],
  ]
  for (const [text, word] of cases) assert.equal(staleReasonOf(text), word, String(text))
  for (const word of new Set(cases.map(([, w]) => w))) assert.ok(BROWSER_STALE_REASONS.includes(word), word)
})

test('staleBy: every bracket word the page actor and the Card can write is a known word (no drift between the overlay and the helper)', () => {
  const written = new Set()
  for (const source of [actorSource, surfaceSource]) for (const match of source.matchAll(/stale \[([a-z-]+)\]/g)) written.add(match[1])
  // the guards' computed word (`stale [${moved}]`): every literal it can take
  for (const [source, anchor] of [[actorSource, 'const moved = guard.documentId'], [surfaceSource, "const moved = (Object.hasOwn(guard, 'innerWindowId')"]]) {
    const at = source.indexOf(anchor)
    assert.ok(at > 0, anchor)
    for (const match of source.slice(at, source.indexOf('if (moved)', at)).matchAll(/\? ["']([a-z-]+)["']/g)) written.add(match[1])
  }
  assert.deepEqual([...written].filter(word => !BROWSER_STALE_REASONS.includes(word)), [])
  for (const word of ['document', 'viewport', 'revision', 'focus', 'url', 'identity', 'scroll']) assert.ok(written.has(word), word)
  // the Card's last-moment input authorization: every deny word it can write is the helper's list, and the list has no word the Card never writes
  const authorizer = surfaceSource.slice(surfaceSource.indexOf('function browserToolAuthorizePhysicalAction('), surfaceSource.indexOf('function browserToolUserHoldRefusal('))
  const denied = [...new Set([...authorizer.matchAll(/deny\('([a-z-]+)'\)/g)].map(match => match[1]))].sort()
  const parentWords = ['missing-browsing-context', 'missing-embedder', 'missing-authorizer', 'ui-denied', 'parent-callback-error', 'deadline-expired-after-approval', 'unknown']
  assert.deepEqual([...denied, ...parentWords].sort(), [...BROWSER_INPUT_DENIED_REASONS].sort())
  for (const word of [...parentWords, 'arbitrary']) {
    assert.equal(inputDeniedReasonOf({ error: 'Browser action authority was revoked before input [' + word + ']' }), parentWords.includes(word) ? word : null)
  }
  assert.match(authorizer, /const deny = reason => \{ lease\.deniedBy = reason;/)
  assert.match(surfaceSource, /if \(typeof activityLease\?\.deniedBy === 'string'\) rejected\.inputDeniedBy = activityLease\.deniedBy;/)
})

test('targetBy (L6 a1b): the page actor\'s element refusal names which of its checks refused, in one closed word; the words cannot drift from the actor', () => {
  for (const [text, word] of [
    ['Browser target changed [value]; observe again', 'value'], ['Browser target changed [label]; observe again', 'label'], ['Browser target changed [candidate]; observe again', 'candidate'],
    ['Browser target is unavailable [hidden]; observe again', 'hidden'], ['Browser target is unavailable [disabled]; observe again', 'disabled'], ['Browser target is unavailable [gone]; observe again', 'gone'],
    ['Browser target is not an editable field [not-editable]; observe again', 'not-editable'], ['Browser action requires an observed element reference [reference]', 'reference'],
    ['Browser target changed; observe again', null], ['Browser target changed [made-up]; observe again', null], ['Browser observation is stale [revision]; observe again', null], [undefined, null],
  ]) assert.equal(targetReasonOf(text), word, String(text))
  assert.equal(staleReasonOf('Browser target is unavailable [hidden]; observe again'), 'target', 'still the staleBy word target')
  // every word the actor can write for its element checks is a known one
  const written = new Set()
  for (const match of actorSource.matchAll(/Browser (?:target (?:changed|is unavailable|is not an editable field)|action requires an observed element reference) \[([a-z-]+)\]/g)) written.add(match[1])
  const changed = actorSource.slice(actorSource.indexOf('assertSameTarget(target, ref, expected) {'), actorSource.indexOf('if (moved) throw new Error(`Browser target changed'))
  for (const match of changed.matchAll(/\? "([a-z-]+)"/g)) written.add(match[1])
  for (const match of changed.matchAll(/\[("role", "label", "href", "value", "tag")\]/g)) for (const key of JSON.parse(`[${match[1]}]`)) written.add(key)
  const unavailable = /Browser target is unavailable \[\$\{this\.isVisible\(target\) \? "([a-z-]+)" : "([a-z-]+)"\}\]/.exec(actorSource)
  assert.ok(unavailable); written.add(unavailable[1]); written.add(unavailable[2])
  assert.deepEqual([...written].filter(word => !BROWSER_TARGET_REASONS.includes(word)), [])
  assert.deepEqual([...BROWSER_TARGET_REASONS].filter(word => !written.has(word)), [], 'and no helper word the actor never writes')
})

test('staleBy end to end: a fill the Card refuses as not sent carries the word to the page tool\'s result and to the browser.tool.failed record', async t => {
  const w = world(t, { hold: true })
  const sent = await w.browserSend('상품 검색에 우산 넣어줘'); await w.drain()
  const send = w.pw.transport.sendToUi
  w.pw.transport.sendToUi = async request => (request.kind === 'act' && request.action.type === 'fill'
    ? { requestId: request.requestId, status: 'rejected', error: 'Browser observation is stale [viewport]; observe the current page again', dispatchPhase: 'not-dispatched', timing: {} }
    : send(request))
  await callTool(w, 'egdesk_card_read', { mode: 'structure' })
  const typed = await callTool(w, 'egdesk_card_type', { ref: 'q', text: '우산' })
  assert.deepEqual([typed.status, typed.code, typed.staleBy], ['not_done', 'BROWSER_OBSERVATION_STALE', 'viewport'], JSON.stringify(typed))
  await w.drain()
  const failed = w.events.filter(event => event?.event === 'browser.tool.failed' || event?.type === 'browser.tool.failed' || JSON.stringify(event).includes('"browser.tool.failed"'))
  assert.ok(JSON.stringify(failed).includes('"staleBy":"viewport"'), 'the record names it too')
  // the Card denies the input at the last moment (another run holds the Card's selection): 'input-authority', and which check, in the record
  w.pw.transport.sendToUi = async request => (request.kind === 'act' && request.action.type === 'fill'
    ? { requestId: request.requestId, status: 'rejected', error: 'Browser action authority was revoked before input [ui-denied]', dispatchPhase: 'not-dispatched', inputDeniedBy: 'selection-run-mismatch', timing: {} }
    : send(request))
  await callTool(w, 'egdesk_card_read', { mode: 'structure' })
  const denied = await callTool(w, 'egdesk_card_type', { ref: 'q', text: '우산' })
  assert.deepEqual([denied.status, denied.code, denied.staleBy], ['not_done', 'BROWSER_OBSERVATION_STALE', 'input-authority'], JSON.stringify(denied))
  await w.drain()
  assert.ok(JSON.stringify(w.events).includes('"inputDeniedBy":"selection-run-mismatch"'), 'the record names the denying check')
  // a word the Card never writes is not carried
  w.pw.transport.sendToUi = async request => (request.kind === 'act' && request.action.type === 'fill'
    ? { requestId: request.requestId, status: 'rejected', error: 'Browser action authority was revoked before input [ui-denied]', dispatchPhase: 'not-dispatched', inputDeniedBy: 'see https://x', timing: {} }
    : send(request))
  await callTool(w, 'egdesk_card_read', { mode: 'structure' })
  await callTool(w, 'egdesk_card_type', { ref: 'q', text: '우산' })
  await w.drain()
  assert.ok(!JSON.stringify(w.events).includes('see https://x'))
  w.pw.transport.sendToUi = send
  // the helper's own copy: an observation that is not the latest one is refused before anything is sent to the Card (named 'observation' in the record)
  const sentToCard = w.pw.state.acts.length
  const own = await callTool(w, 'egdesk_browser_fill', { cardId: 'card', observationId: 'not-the-latest', expectedRevision: 1, ref: 'q', text: '우산',
    expectedTarget: { ref: 'q', role: 'textbox', label: '상품 검색', href: '', value: '', tag: 'input' }, postcondition: { kind: 'target-value', value: '우산' } })
  assert.equal(own.error?.code, 'BROWSER_OBSERVATION_STALE', JSON.stringify(own))
  await w.drain()
  assert.ok(JSON.stringify(w.events).includes('"staleBy":"observation"'), 'the record says the helper refused it itself')
  assert.equal(w.pw.state.acts.length, sentToCard, 'nothing reached the Card')
  w.transports.at(-1).finish(); await w.settled(sent)
})

for (const first of ['observe', 'act']) test(`BRW-13: pause before ${first} is terminal for this Card binding and reaches the model and record`, async t => {
  const w = world(t, { hold: true })
  const sent = await w.browserSend('상품 검색에 우산 넣어줘'); await w.drain()
  const send = w.pw.transport.sendToUi, requests = []
  if (first === 'act') await callTool(w, 'egdesk_card_read', { mode: 'structure' })
  w.pw.transport.sendToUi = async request => {
    if (!['observe', 'act'].includes(request.kind)) return send(request)
    requests.push(request.kind)
    return { requestId: request.requestId, status: 'rejected', error: 'The user is operating this Browser Card directly; Agent requests are refused until the user allows control again from the Card',
      ...(request.kind === 'act' ? { dispatchPhase: 'not-dispatched' } : {}), timing: {} }
  }
  const type = () => callTool(w, 'egdesk_card_type', { ref: 'q', text: '우산' })
  const read = () => callTool(w, 'egdesk_card_read', { mode: 'structure' })
  for (const out of [await (first === 'observe' ? read() : type()), await read(), await type()]) {
    assert.deepEqual([out.status, out.code, out.staleBy], ['refused', 'BROWSER_OBSERVATION_STALE', 'user-hold'])
    assert.match(out.forYouOnly, /stop, and do not retry/)
  }
  const raw = await callTool(w, 'egdesk_browser_observe', { cardId: 'card' })
  assert.deepEqual([raw.error?.code, raw.error?.staleBy], ['BROWSER_OBSERVATION_STALE', 'user-hold'], 'the final native error sanitizer keeps the closed reason')
  assert.match(raw.error.message, /stop, and do not retry/)
  await w.drain()
  assert.deepEqual(requests, [first], 'no more requests reach this Card')
  assert.equal(w.pw.state.acts.length, 0)
  const failed = w.events.filter(e => JSON.stringify(e).includes('"browser.tool.failed"'))
  assert.ok(failed.length >= 3 && failed.every(e => JSON.stringify(e).includes('"staleBy":"user-hold"')))
  w.transports.at(-1).finish(); await w.settled(sent)
})

test('a missing observation without a hold stays unavailable and does not latch the Card', async t => {
  const w = world(t, { hold: true })
  const sent = await w.browserSend('상품 검색을 읽어줘'); await w.drain()
  const send = w.pw.transport.sendToUi
  w.pw.transport.sendToUi = async req => req.kind === 'observe' ? { requestId: req.requestId, status: 'rejected', error: 'Selected Browser Card is unavailable' } : send(req)
  const bad = await callTool(w, 'egdesk_browser_observe', { cardId: 'card' })
  assert.deepEqual([bad.error?.code, bad.error?.staleBy], ['BROWSER_OBSERVATION_UNAVAILABLE', undefined])
  w.pw.transport.sendToUi = send
  assert.equal((await callTool(w, 'egdesk_browser_observe', { cardId: 'card' })).status, 'observed')
  w.transports.at(-1).finish(); await w.settled(sent)
})

const OVER = word => `The person's permission to operate this Browser Card is over [${word}]; only the person can allow it again from the Card`
test('the person\'s permission ended: its own code and reason in the words the Card uses, never a page to look at again', async () => {
  const { operateOverOf } = await import('./egdesk-browser-tool-runtime.mjs')
  const { classifyPublicToolError } = await import('./codex-tool-errors.mjs')
  assert.deepEqual(['idle', 'site-changed', 'revoked', 'made-up'].map(word => operateOverOf({ status: 'rejected', error: OVER(word) })), ['idle', 'site-changed', 'revoked', null])
  assert.equal(operateOverOf({ status: 'rejected', error: `page says: ${OVER('idle')}` }), null)
  assert.ok(surfaceSource.includes(OVER('${authorized.over}')), 'the Card says these very words')
  const said = endedBy => classifyPublicToolError({ code: 'BROWSER_INTERACTION_NOT_GRANTED', endedBy }, { browser: true }).message
  assert.match(said('idle'), /30 minutes/)
  assert.match(said('site-changed'), /another site/)
  for (const by of ['idle', 'site-changed', 'revoked', undefined, 'made-up', 'constructor']) assert.match(said(by), /^[A-Z][^{}]*: say so, stop operating it, and do not retry\./, String(by))
})

test('the person\'s permission ended under a run: the operation is refused with that reason, the Card can still be read, and a press lets the same run go on', async t => {
  const w = world(t, { hold: true })
  const sent = await w.browserSend('상품 검색에 우산 넣어줘'); await w.drain()
  const send = w.pw.transport.sendToUi
  let over = 'idle'
  w.pw.transport.sendToUi = async request => (over && request.kind === 'act'
    ? { requestId: request.requestId, status: 'rejected', error: OVER(over), dispatchPhase: 'not-dispatched', timing: {} } : send(request))
  const read = () => callTool(w, 'egdesk_card_read', { mode: 'structure' })
  await read()
  const out = await callTool(w, 'egdesk_card_type', { ref: 'q', text: '우산' })
  assert.deepEqual([out.status, out.code], ['refused', 'BROWSER_INTERACTION_NOT_GRANTED'])
  assert.match(out.forYouOnly, /not used for 30 minutes: say so, stop operating it, and do not retry/)
  assert.equal(out.next, undefined, 'nothing asks it to look again and try')
  assert.equal(w.pw.state.acts.length, 0)
  assert.notEqual((await read()).status, 'refused')
  over = null
  await callTool(w, 'egdesk_card_type', { ref: 'q', text: '우산' })
  assert.equal(w.pw.state.acts.length, 1)
  await w.drain(); w.transports.at(-1).finish(); await w.settled(sent)
})
