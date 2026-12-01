// L219: offline, no model call. For each case of a screen evaluation set and a run's records (--run result.json): where does an expected code file drop out of the walk?
//   area-miss | element-none (area right, no element picked) | not-offered (picked elements' code options lack the file) | offered-not-picked | picked.
// usage: node scripts/egdesk-screen-code-reach.mjs --screen-eval cases.jsonl --screen-map map.json --run result.json [--area-code] [--json]
// --area-code (L219): count with the EGDESK_SCREEN_CODE_AREA options (the element's own few + the area's shared files; with no element picked the area's files).
// 'offered' = an expected file is among the code options of the picked elements (area-code: or of the picked area); the offline number of the L219 change.
import fs from 'node:fs'
import { areaCodeCandidates, askedCode, codeAndDataFor, screenIndexOf, SCREEN_CONTEXT_LIMITS } from '../helper/egdesk-screen-context.mjs'
const fileMatches = (expected, file) => typeof expected === 'string' && typeof file === 'string' && (expected === file || expected.endsWith(`/${file}`) || file.endsWith(`/${expected}`))
export function offeredFiles({ rec, index, limits = SCREEN_CONTEXT_LIMITS, areaCode = false }) {
  const picked = rec?.picked
  if (!picked) return []
  const els = picked.elements.map(e => index.elementsById.get(e.id)).filter(Boolean)
  if (!areaCode) return els.flatMap(el => askedCode(codeAndDataFor(el, index, limits).code, limits).map(c => c.file))
  const areas = picked.area.filter(a => a.type === 'area').map(a => index.areas.get(`${a.file}::${a.root}`)).filter(Boolean).map(area => ({ type: 'area', area }))
  const level = areaCodeCandidates(areas, index, limits)
  if (!els.length) return level.slice(0, limits.codeAsked).map(c => c.file)
  return els.flatMap((el, i) => { const own = askedCode(codeAndDataFor(el, index, limits).code, { ...limits, codeAsked: limits.ownCodeWithArea }); const have = new Set(own.map(c => c.file)); return [...own, ...(i === 0 ? level.filter(c => !have.has(c.file)).slice(0, Math.max(0, limits.codeAsked - own.length)) : [])].map(c => c.file) })
}
export function stageOf({ expFiles, rec, index, limits = SCREEN_CONTEXT_LIMITS, areaCode = false }) {
  if (!expFiles.length) return 'no-expected'
  const picked = rec?.picked
  if (!picked || !picked.area.length) return 'area-none'
  if (!rec.score.areaFile) return 'area-miss'
  if (!picked.elements.length && !areaCode) return 'element-none'
  const askedFiles = offeredFiles({ rec, index, limits, areaCode })
  const hit = expFiles.some(f => (picked.code ?? []).some(c => fileMatches(f, c.file)))
  if (hit) return 'picked'
  return expFiles.some(f => askedFiles.some(a => fileMatches(f, a))) ? (areaCode && !picked.elements.length ? 'area-offered-not-picked' : 'offered-not-picked') : 'not-offered'
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const a = process.argv.slice(2), get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null }
  const cases = fs.readFileSync(get('--screen-eval'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  const map = JSON.parse(fs.readFileSync(get('--screen-map'), 'utf8'))
  const records = JSON.parse(fs.readFileSync(get('--run'), 'utf8')).run.records
  const index = screenIndexOf(map), counts = {}
  for (const c of cases) {
    const expFiles = [...new Set((c.code ?? []).map(x => x?.file).filter(Boolean))]
    const rec = records.find(r => r.case === c.id), areaCode = a.includes('--area-code')
    const s = stageOf({ expFiles, rec, index, areaCode })
    counts[s] = (counts[s] ?? 0) + 1
    if (expFiles.length && rec?.score?.areaFile && offeredFiles({ rec, index, areaCode }).some(x => expFiles.some(e => fileMatches(e, x)))) counts.offered = (counts.offered ?? 0) + 1
    if (a.includes('--json')) console.log(JSON.stringify({ id: c.id, stage: s }))
  }
  console.log(JSON.stringify(counts))
}
