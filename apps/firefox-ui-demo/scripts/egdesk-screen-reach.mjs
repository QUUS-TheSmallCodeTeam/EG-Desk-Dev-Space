#!/usr/bin/env node
// Reachability of an evaluation set in a screen map, no model (round m, lane L202).
// For each case and each right-answer file (code[].file): is it a code candidate (a) under a right-answer AREA, (b) under a right-answer ELEMENT,
// (c) under ANY element of the map? "Under" = the files of codeAndDataFor(element): the drawing functions' file, endpoint handlers, and the map's file links.
// Right-answer elements are found in the map by what the case names (#ids, .classes, quoted labels in elements[], identifiers in code[].symbol that
// a drawing function chain carries in the same file); the right-answer area is the area(s) (file::outermost function) holding them.
// Usage: node scripts/egdesk-screen-reach.mjs --eval <jsonl> --map <json> [--json] [--limit-files <n>]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { codeAndDataFor, screenIndexOf, SCREEN_CONTEXT_LIMITS } from '../helper/egdesk-screen-context.mjs'

const NO_LIMIT = { ...SCREEN_CONTEXT_LIMITS, codeCandidates: Infinity, dataCandidates: Infinity }
const relFile = (f, root) => String(f).replace(/^apps\/firefox-ui-demo\//, '')
const lower = v => String(v ?? '').toLowerCase()

export function goldTokens(c) {
  const ids = new Set(), words = new Set()
  for (const e of c.elements ?? []) {
    for (const m of String(e).matchAll(/#([A-Za-z][\w-]{2,})/g)) ids.add(m[1])
    for (const m of String(e).matchAll(/\.([A-Za-z][\w-]{3,})/g)) ids.add(m[1])
    for (const m of String(e).matchAll(/['"“‘]([^'"”’]{2,40})['"”’]/g)) words.add(m[1].trim())
  }
  const syms = new Set()
  for (const k of c.code ?? []) for (const m of String(k.symbol ?? '').replace(/\(\d+\)/g, '').matchAll(/[A-Za-z_$][\w$-]{3,}/g)) syms.add(m[0])
  return { ids, words, syms }
}

export function measure({ cases, map }) {
  const index = screenIndexOf(map)
  const reachOf = new Map()
  const filesOf = el => { let r = reachOf.get(el.id); if (!r) { r = new Set(codeAndDataFor(el, index, NO_LIMIT).code.map(c => c.file)); reachOf.set(el.id, r) } return r }
  const areaFiles = new Map(), areaCands = new Map()
  for (const a of index.areas.values()) {
    const fs_ = new Set(), cs = new Set()
    for (const el of a.elements) { for (const c of codeAndDataFor(el, index, NO_LIMIT).code) { fs_.add(c.file); cs.add(`${c.file}#${c.symbol}`) } }
    areaFiles.set(a.key, fs_); areaCands.set(a.key, cs.size)
  }
  const anyFiles = new Set(); for (const el of index.elementsById.values()) for (const f of filesOf(el)) anyFiles.add(f)
  const rows = []
  for (const c of cases) {
    const { ids, words, syms } = goldTokens(c)
    const goldFiles = [...new Set((c.code ?? []).map(k => relFile(k.file)))]
    const gold = []
    for (const el of index.elementsById.values()) {
      const fields = [el.testid, el.domId, ...String(el.class ?? '').split(/\s+/)].filter(Boolean).map(String)
      const texts = [el.ariaLabel, el.title, el.text].filter(Boolean).map(lower)
      const byTok = fields.some(f => ids.has(f)) || [...words].some(w => texts.some(t => t.includes(lower(w))))
      const bySym = goldFiles.includes(el.file) && (el.fnChain ?? [el.fn]).some(f => f && syms.has(f))
      if (byTok || bySym) gold.push(el)
    }
    const areaKeys = new Set(gold.map(el => `${el.file}::${(el.fnChain?.length ? el.fnChain[el.fnChain.length - 1] : null) || el.fn || '(top level)'}`))
    const row = { id: c.id, goldElements: gold.length, goldAreas: areaKeys.size, files: [] }
    for (const f of goldFiles) {
      row.files.push({ file: f,
        a: [...areaKeys].some(k => areaFiles.get(k)?.has(f)),
        b: gold.some(el => filesOf(el).has(f)),
        c: anyFiles.has(f) })
    }
    rows.push(row)
  }
  const sum = key => rows.reduce((n, r) => n + r.files.filter(x => x[key]).length, 0)
  const nFiles = rows.reduce((n, r) => n + r.files.length, 0)
  const anyCase = key => rows.filter(r => r.files.some(x => x[key])).length
  const allCase = key => rows.filter(r => r.files.length && r.files.every(x => x[key])).length
  const sizes = [...areaCands.values()].sort((a, b) => a - b)
  const q = p => sizes[Math.min(sizes.length - 1, Math.floor(sizes.length * p))] ?? 0
  const perEl = [...index.elementsById.values()].map(el => codeAndDataFor(el, index, NO_LIMIT).code.length).sort((a, b) => a - b)
  const qe = p => perEl[Math.min(perEl.length - 1, Math.floor(perEl.length * p))] ?? 0
  const packet = [...index.elementsById.values()].reduce((n, el) => n + Math.max(...[0, ...(el.links ?? []).map(l => (l.file + l.symbol + l.via).length)]), 0)
  return {
    cases: rows.length, goldFiles: nFiles, casesWithGoldElement: rows.filter(r => r.goldElements).length,
    fileLevel: { a: `${sum('a')}/${nFiles}`, b: `${sum('b')}/${nFiles}`, c: `${sum('c')}/${nFiles}` },
    caseAny: { a: anyCase('a'), b: anyCase('b'), c: anyCase('c') }, caseAll: { a: allCase('a'), b: allCase('b'), c: allCase('c') },
    candidatesPerArea: { areas: sizes.length, mean: +(sizes.reduce((s, v) => s + v, 0) / (sizes.length || 1)).toFixed(2), p50: q(0.5), p90: q(0.9), max: sizes[sizes.length - 1] ?? 0 },
    candidatesPerElement: { elements: perEl.length, mean: +(perEl.reduce((s, v) => s + v, 0) / (perEl.length || 1)).toFixed(2), p90: qe(0.9), max: perEl[perEl.length - 1] ?? 0 },
    linkedElements: [...index.elementsById.values()].filter(el => el.links?.length).length,
    rows,
  }
}

function main(argv) {
  const o = { json: false }
  for (let i = 0; i < argv.length; i++) { if (argv[i] === '--eval') o.eval = argv[++i]; else if (argv[i] === '--map') o.map = argv[++i]; else if (argv[i] === '--json') o.json = true; else { console.error(`unknown argument: ${argv[i]}`); process.exitCode = 2; return } }
  if (!o.eval || !o.map) { console.error('usage: egdesk-screen-reach.mjs --eval <jsonl> --map <json> [--json]'); process.exitCode = 2; return }
  const cases = fs.readFileSync(path.resolve(o.eval), 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l))
  const map = JSON.parse(fs.readFileSync(path.resolve(o.map), 'utf8'))
  const r = measure({ cases, map })
  if (o.json) { console.log(JSON.stringify(r, null, 2)); return }
  const { rows, ...rest } = r
  console.log(JSON.stringify(rest))
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
