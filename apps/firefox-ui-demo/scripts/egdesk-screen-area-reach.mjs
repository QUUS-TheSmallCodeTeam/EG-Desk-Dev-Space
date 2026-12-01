// L211: offline, no model call. For each case of a screen evaluation set: did the step-1 area options (the same code the decision model sees)
// hold an area with an expected code file? Optionally against a run's records (--run new.json): picked right / missed although offered / not offered.
// usage: node scripts/egdesk-screen-area-reach.mjs --screen-eval cases.jsonl --screen-map map.json [--snapshot snap.json] [--run result.json] [--json]
import fs from 'node:fs'
import { screenAreaOptions, screenIndexOf, SCREEN_CONTEXT_LIMITS } from '../helper/egdesk-screen-context.mjs'
const fileMatches = (expected, file) => typeof expected === 'string' && typeof file === 'string' && (expected === file || expected.endsWith(`/${file}`) || file.endsWith(`/${expected}`))
const words = text => [...new Set(String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 2))]
export function areaReach({ cases, map, snapshot = null, limits = SCREEN_CONTEXT_LIMITS }) {
  const index = screenIndexOf(map)
  return cases.map(c => {
    const expFiles = [...new Set((c.code ?? []).map(x => x?.file).filter(Boolean))]
    const options = screenAreaOptions({ snapshot, index, limits, messageWords: words(c.text) })
    const withFile = options.filter(o => o.item?.type === 'area' && o.item.area.elements.some(e => expFiles.some(f => fileMatches(f, e.file))))
    const allAreas = [...index.areas.values()].filter(a => a.elements.some(e => expFiles.some(f => fileMatches(f, e.file))))
    return { id: c.id, expected: expFiles.length, offered: options.length, offeredWithFile: withFile.length, existsInMap: allAreas.length, fileRecall: expFiles.length ? expFiles.filter(f => options.some(o => o.item?.type === 'area' && o.item.area.elements.some(e => fileMatches(f, e.file)))).length / expFiles.length : null, distinctFiles: new Set(options.filter(o => o.item?.type === 'area').map(o => o.item.area.file)).size, reach: expFiles.length ? withFile.length > 0 : null }
  })
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const a = process.argv.slice(2), get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null }
  const cases = fs.readFileSync(get('--screen-eval'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  const map = JSON.parse(fs.readFileSync(get('--screen-map'), 'utf8'))
  const snap = get('--snapshot') ? JSON.parse(fs.readFileSync(get('--snapshot'), 'utf8')) : null
  const rows = areaReach({ cases, map, snapshot: snap?.snapshot ?? snap })
  const run = get('--run') ? JSON.parse(fs.readFileSync(get('--run'), 'utf8')).run.records : null
  let offered = 0, ok = 0, missed = 0, absent = 0, notInMap = 0, judged = 0
  for (const r of rows) {
    if (r.reach === null) continue
    judged++
    const rec = run?.find(x => x.case === r.id)
    if (r.existsInMap === 0) notInMap++
    if (r.reach) { offered++; if (rec) { if (rec.score.areaFile) ok++; else missed++ } } else absent++
    if (a.includes('--json') || get('--verbose')) console.log(JSON.stringify({ ...r, picked: rec?.score?.areaFile }))
  }
  const mean = k => (rows.filter(r => r[k] !== null).reduce((n, r) => n + r[k], 0) / Math.max(1, rows.filter(r => r[k] !== null).length)).toFixed(3)
  console.log(`options: expected-file recall mean ${mean('fileRecall')}, distinct files mean ${mean('distinctFiles')}`)
  console.log(`cases with expected files ${judged}; offered in options ${offered}${run ? ` (picked right ${ok}, offered but missed ${missed})` : ''}; not offered ${absent} (of which no area in map has the file ${notInMap})`)
}
