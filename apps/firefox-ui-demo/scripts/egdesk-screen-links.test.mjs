// L202: file links of the screen map, on made-up screen code (rules, limits, unchanged output without the option).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildScreenMap } from './egdesk-screen-map.mjs'
import { LINK_LIMITS, importBindings } from './egdesk-screen-links.mjs'
import { codeAndDataFor, screenIndexOf, SCREEN_CONTEXT_LIMITS } from '../helper/egdesk-screen-context.mjs'

function fixture(files) {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'l202-'))
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text) }
  fs.mkdirSync(path.join(root, 'helper'), { recursive: true })
  return root
}
const linksOf = (map, pred) => (map.elements.find(pred)?.links ?? [])

const SCREEN = `import { handleSaveClick } from '../resources/ZHandlers.sys.mjs'
import { drawBadge } from '../resources/ZBadge.sys.mjs'
const Labels = ChromeUtils.importESModule('chrome://userchrome/content/ZLabels.sys.mjs')
function drawPanel(host) {
  const save = el('button', { class: 'zq-save-button', id: 'zq-save', onclick: handleSaveClick, textContent: 'Save' })
  const note = el('span', { textContent: Labels.NOTE_TEXT })
  const badge = el('div', { class: 'zq-fancy-badge' })
  drawBadge(badge)
  host.append(save, note, badge)
}
`
const base = () => ({
  'overlay/JS/z-screen.uc.js': SCREEN,
  'overlay/resources/ZHandlers.sys.mjs': `import { persistSketch } from './ZStore.sys.mjs'\nexport function handleSaveClick(ev) {\n  persistSketch(ev)\n}\n`,
  'overlay/resources/ZStore.sys.mjs': `export function persistSketch(x) {\n  return x\n}\n`,
  'overlay/resources/ZLabels.sys.mjs': `export const NOTE_TEXT = 'Saved a moment ago'\n`,
  'overlay/resources/ZBadge.sys.mjs': `export function drawBadge(node) {\n  node.className = 'zq-fancy-badge'\n}\n`,
  'overlay/CSS/z.css': `.zq-fancy-badge { color: red }\n.zq-save-button { color: blue }\n`,
})
const viaOf = l => `${l.file}#${l.symbol}`

test('handler, constant, import, depth 2 and class-token links; own file never linked', () => {
  const root = fixture(base())
  const map = buildScreenMap({ root, fileLinks: true })
  const save = linksOf(map, e => e.class === 'zq-save-button')
  assert.ok(save.some(l => viaOf(l) === 'overlay/resources/ZHandlers.sys.mjs#handleSaveClick' && /handler/.test(l.via)), JSON.stringify(save))
  assert.ok(save.some(l => l.file === 'overlay/resources/ZStore.sys.mjs' && l.symbol === 'persistSketch' && /imported function/.test(l.via)), 'depth 2: the handler uses persistSketch')
  assert.ok(save.some(l => l.file === 'overlay/CSS/z.css' && /same class/.test(l.via)), 'css class')
  assert.ok(save.every(l => l.file !== 'overlay/JS/z-screen.uc.js'))
  const note = linksOf(map, e => e.kind === 'span')
  assert.ok(note.some(l => viaOf(l) === 'overlay/resources/ZLabels.sys.mjs#NOTE_TEXT' && /constant/.test(l.via)), JSON.stringify(note))
  const badge = linksOf(map, e => e.class === 'zq-fancy-badge')
  assert.ok(badge.some(l => l.file === 'overlay/resources/ZBadge.sys.mjs' && l.symbol === 'drawBadge'), 'import used by the drawing function: ' + JSON.stringify(badge))
  assert.ok(badge.some(l => l.file === 'overlay/CSS/z.css'))
  fs.rmSync(root, { recursive: true })
})

test('without the option the map has no links and is the same JSON as before; with it only links and the summary line are added', () => {
  const root = fixture(base())
  const off = buildScreenMap({ root })
  const on = buildScreenMap({ root, fileLinks: true })
  assert.ok(off.elements.every(e => !('links' in e)))
  assert.equal(off.summary.fileLinks, undefined)
  const strip = m => JSON.stringify({ ...m, summary: { ...m.summary, fileLinks: undefined }, elements: m.elements.map(({ links, ...e }) => e) })
  assert.equal(strip(on), strip(off))
  assert.deepEqual(Object.keys(on), Object.keys(off))
  assert.ok(on.summary.fileLinks.links > 0)
  fs.rmSync(root, { recursive: true })
})

test('the decision step lists links as code candidates with their reason; a map without links gives the old candidates', () => {
  const root = fixture(base())
  const on = buildScreenMap({ root, fileLinks: true }), off = buildScreenMap({ root })
  const pick = m => m.elements.find(e => e.class === 'zq-save-button')
  const withLinks = codeAndDataFor(pick(on), screenIndexOf(on), SCREEN_CONTEXT_LIMITS).code
  const without = codeAndDataFor(pick(off), screenIndexOf(off), SCREEN_CONTEXT_LIMITS).code
  assert.ok(without.every(c => c.via === 'draws this element'))
  assert.deepEqual(withLinks.filter(c => c.via === 'draws this element'), without)
  assert.ok(withLinks.some(c => c.file === 'overlay/resources/ZHandlers.sys.mjs' && c.symbol === 'handleSaveClick' && c.via === 'handler or helper this element calls'))
  fs.rmSync(root, { recursive: true })
})

test('limits: per element, per area files and per area candidates', () => {
  const files = {}
  const imports = [], calls = []
  for (let i = 0; i < 20; i++) {
    files[`overlay/resources/ZMod${i}.sys.mjs`] = `export function helper${i}() {\n  return ${i}\n}\n`
    imports.push(`import { helper${i} } from '../resources/ZMod${i}.sys.mjs'`)
    calls.push(`  el('button', { class: 'zq-btn-${i}', onclick: helper${i} })`)
  }
  files['overlay/JS/z-big.uc.js'] = `${imports.join('\n')}\nfunction drawBig() {\n${calls.join('\n')}\n}\n`
  const root = fixture(files)
  const map = buildScreenMap({ root, fileLinks: true })
  const linked = map.elements.filter(e => e.links)
  const linkFiles = new Set(linked.flatMap(e => e.links.map(l => l.file)))
  assert.ok(linkFiles.size <= LINK_LIMITS.perArea, `files ${linkFiles.size}`)
  assert.ok(linked.length > 0)
  const own = map.elements.find(e => e.class === 'zq-btn-19').links ?? []
  assert.ok(own.every(l => linkFiles.has(l.file)), 'an element never keeps a link to a file the area dropped')
  assert.ok(linked.every(e => e.links.length <= LINK_LIMITS.perElement))
  assert.ok(map.summary.fileLinks.areasCapped >= 1 && map.summary.fileLinks.dropped >= 8)
  // a second run gives the same links (deterministic)
  assert.deepEqual(buildScreenMap({ root, fileLinks: true }).elements.map(e => e.links ?? null), map.elements.map(e => e.links ?? null))
  fs.rmSync(root, { recursive: true })
})

test('candidate limit per area counts distinct file and symbol pairs', () => {
  const files = {}
  const body = []
  for (let i = 0; i < 12; i++) {
    files[`overlay/resources/ZLib${i}.sys.mjs`] = Array.from({ length: 5 }, (_, k) => `export const T${i}_${k} = 'x'`).join('\n') + '\n'
    body.push(`import * as Lib${i} from '../resources/ZLib${i}.sys.mjs'`)
  }
  const draws = []
  for (let i = 0; i < 12; i++) for (let k = 0; k < 5; k++) draws.push(`  el('p', { textContent: Lib${i}.T${i}_${k} })`)
  files['overlay/JS/z-text.uc.js'] = `${body.join('\n')}\nfunction drawText() {\n${draws.join('\n')}\n}\n`
  const root = fixture(files)
  const map = buildScreenMap({ root, fileLinks: true })
  const cands = new Set(map.elements.flatMap(e => (e.links ?? []).map(l => `${l.file}#${l.symbol}`)))
  assert.ok(cands.size <= LINK_LIMITS.perAreaCandidates, `candidates ${cands.size}`)
  assert.ok(cands.size > 0)
  fs.rmSync(root, { recursive: true })
})

test('importBindings reads ES imports, namespaces and ChromeUtils imports; unknown specifiers are ignored', () => {
  const resolve = (from, spec) => (/Known/.test(spec) ? 'overlay/Known.sys.mjs' : null)
  const text = `import { a, b as c } from './Known.mjs'\nimport * as NS from './Known.mjs'\nimport D from './Known.mjs'\nimport { z } from './Other.mjs'\nconst { q, r: s } = ChromeUtils.importESModule('chrome://x/content/Known.sys.mjs')\nconst W = ChromeUtils.importESModule('chrome://x/content/Known.sys.mjs')\n`
  const b = importBindings('overlay/x.js', text, resolve)
  assert.deepEqual([...b.keys()].sort(), ['D', 'NS', 'W', 'a', 'c', 'q', 's'])
  assert.equal(b.get('c').name, 'b')
  assert.equal(b.get('NS').name, '*')
  assert.equal(b.get('s').name, 'r')
})
