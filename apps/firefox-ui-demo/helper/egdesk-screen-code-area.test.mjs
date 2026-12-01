// L219: EGDESK_SCREEN_CODE_AREA (code options from the picked screen area as a whole). Made-up map only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { areaCodeCandidates, planScreenContext, screenCodeAreaEnabled, screenIndexOf, SCREEN_CONTEXT_LIMITS, SCREEN_NONE } from './egdesk-screen-context.mjs'
import { dryScreenClient } from './egdesk-decision-compare.mjs'
import { stageOf } from '../scripts/egdesk-screen-code-reach.mjs'

const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }
const link = (file, symbol) => ({ file, symbol, via: 'constant this element reads' })
const tel = (line, fn, extra = {}) => ({ id: `overlay/zone.js:${line}`, file: 'overlay/zone.js', line, kind: 'button', fn, fnChain: [fn], testid: null, ariaLabel: null, title: null, role: null, text: null, calls: [], linked: false, links: [], ...extra })
const MAP = { elements: [
  tel(1, 'drawZone', { text: 'Open', links: [link('overlay/resources/ZoneState.sys.mjs', 'level'), link('overlay/resources/ZoneTheme.sys.mjs', 'tone')] }),
  tel(2, 'drawZone', { text: 'Close', links: [link('overlay/resources/ZoneState.sys.mjs', 'level'), link('overlay/resources/ZoneSizing.sys.mjs', 'size')] }),
  tel(3, 'drawZone', { text: 'Pin', links: [link('overlay/resources/ZoneState.sys.mjs', 'level'), link('overlay/resources/ZoneSizing.sys.mjs', 'size')] }),
  tel(4, 'drawOther', { text: 'Other', links: [link('overlay/resources/Unrelated.sys.mjs', 'x')] }),
], endpoints: [], modules: [], stores: [], tables: [], edges: [] }

function pick(choose, predicate = () => 0.05) {
  const seen = []
  return { seen, async decide(request) {
    seen.push(request)
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.type === 'predicate') { answers[q.name] = { type: 'predicate', probability: predicate(q) }; continue }
      const values = q.choices.map(c => c.value)
      const want = choose(q, values) ?? values[0]
      answers[q.name] = { type: 'choice', choice: want, confidence: 0.95, probabilities: [{ value: want, probability: 0.95 }, ...values.filter(v => v !== want).slice(0, 2).map(v => ({ value: v, probability: 0.02 }))] }
    }
    return { answers, model: 'x', usage: USAGE, latencyMs: 1 }
  } }
}
const zoneArea = () => screenIndexOf(MAP).areas.get('overlay/zone.js::drawZone')

test('L219: area-level candidates: the area drawing function first, then files by how many elements point at them (one per file)', () => {
  const c = areaCodeCandidates([{ type: 'area', area: zoneArea() }], screenIndexOf(MAP))
  assert.deepEqual(c.map(x => x.file), ['overlay/zone.js', 'overlay/resources/ZoneState.sys.mjs', 'overlay/resources/ZoneSizing.sys.mjs', 'overlay/resources/ZoneTheme.sys.mjs'])
  assert.equal(c[0].symbol, 'drawZone'); assert.equal(c[0].via, 'draws this element')
  assert.match(c[1].via, /^shared by 3 elements of this screen area; module zone state, level$/)
  assert.match(c[2].via, /shared by 2 elements/)
  assert.ok(!c.some(x => x.file.includes('Unrelated'))) // another area's file is not offered
})
test('L219: no element picked: the code step still runs on the area files (no extra request)', async () => {
  const noEl = (q, values) => q.name.startsWith('element_') ? values.find(v => v === SCREEN_NONE.element) : q.name === 'screen_area' ? values.find(v => v.includes('Open')) : values[0]
  const off = pick(noEl)
  const rOff = await planScreenContext({ message: 'open zone', map: MAP, client: off })
  assert.deepEqual(rOff.steps.map(s => s.step), ['area', 'element']); assert.equal(rOff.picked.code.length, 0)
  const on = pick(noEl, q => (q.instructions.includes('ZoneState') ? 0.95 : 0.05))
  const r = await planScreenContext({ message: 'open zone', map: MAP, client: on, areaCode: true })
  assert.deepEqual(r.steps.map(s => s.step), ['area', 'element', 'code_data'])
  assert.equal(on.seen.length, 3) // the walk's worst case (3) is unchanged
  assert.deepEqual(r.picked.code.map(c => c.file), ['overlay/resources/ZoneState.sys.mjs'])
  assert.equal(r.status, 'ready'); assert.match(on.seen[2].questions[0].instructions, /screen area as a whole/)
  assert.match(r.extraContext.egdesk_screen_context, /ZoneState\.sys\.mjs#level/); assert.ok(!/for #/.test(r.extraContext.egdesk_screen_context.split('[code, possibly related]')[1]))
})
test('L219: an element picked: its own few locations first, then the area files not already listed, at most 6', async () => {
  const c = pick((q, values) => q.name === 'screen_area' ? values.find(v => v.includes('Open')) : q.name.startsWith('element_') ? values.find(v => v.includes('Open')) : values[0], q => (q.instructions.includes('ZoneSizing') ? 0.95 : 0.05))
  const r = await planScreenContext({ message: 'open zone', map: MAP, client: c, areaCode: true })
  const codeQs = c.seen[2].questions.map(q => q.instructions)
  assert.ok(codeQs.length <= 6 && codeQs.some(t => t.includes('ZoneSizing')) && codeQs.some(t => t.includes('ZoneTheme')))
  assert.equal(new Set(codeQs.map(t => /Code: (\S+)#/.exec(t)[1])).size, codeQs.length) // one question per file
  assert.deepEqual(r.picked.code.map(x => x.file), ['overlay/resources/ZoneSizing.sys.mjs'])
  assert.equal(r.picked.code[0].element, 0)
})
test('L219: off (areaCode absent or false) is the same as before: same requests, same result; the flag reads only "on"', async () => {
  const run = async extra => { const log = []; const r = await planScreenContext({ message: 'open', map: MAP, client: dryScreenClient(log), ...extra }); return JSON.stringify([log, r.steps.map(s => [s.step, s.options]), r.picked, r.status]) }
  assert.equal(await run({}), await run({ areaCode: false }))
  assert.ok(screenCodeAreaEnabled({ EGDESK_SCREEN_CODE_AREA: 'on' }) && !screenCodeAreaEnabled({}) && !screenCodeAreaEnabled({ EGDESK_SCREEN_CODE_AREA: '1' }))
})
test('L219: stage counting: area right + no element + file offered only with the area-level rule', () => {
  const index = screenIndexOf(MAP)
  const rec = { picked: { area: [{ type: 'area', file: 'overlay/zone.js', root: 'drawZone' }], elements: [], code: [] }, score: { areaFile: true } }
  const exp = ['apps/x/overlay/resources/ZoneSizing.sys.mjs']
  assert.equal(stageOf({ expFiles: exp, rec, index }), 'element-none')
  assert.equal(stageOf({ expFiles: exp, rec, index, areaCode: true }), 'area-offered-not-picked')
  assert.equal(stageOf({ expFiles: ['apps/x/helper/never.mjs'], rec, index, areaCode: true }), 'not-offered')
  assert.equal(stageOf({ expFiles: exp, rec: { ...rec, picked: { ...rec.picked, code: [{ file: 'overlay/resources/ZoneSizing.sys.mjs' }] } }, index, areaCode: true }), 'picked')
})
