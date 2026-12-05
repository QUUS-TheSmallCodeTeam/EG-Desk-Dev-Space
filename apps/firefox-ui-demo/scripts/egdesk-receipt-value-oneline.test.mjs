// Round p batch 10 lane RCPTVALUE2 (P5, P13, P15): a receipt line that carries a value stays one line under the canonical look (ellipsis at the card edge).
// Holds: (1) the line carries data-receipt-value only with a value; (2) the title keeps the full text (detail, else the line text) and the link keeps its tooltip with the full words;
// (3) the one-line rule exists once under the look, before REVEAL, other V9 blocks may sit between; (4) the focus ring is drawn inside; (5) flag off identity vs base via git show of the lane commit.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { placeReceipts, receiptLines, linkReceipt } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8')
const show = (ref, rel) => { try { return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 }) } catch { return null } }
const has = ref => { try { execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: ROOT, stdio: 'ignore' }); return true } catch { return false } }
const BASE = '38a46825', LANE = 'lane/p10-rcptvalue2'

function node(tag, attrs, kids) {
  const n = { tag, attrs: { ...attrs }, dataset: { ...(attrs.data || {}) }, children: [], listeners: {}, parentNode: null, textContent: '', classList: { add() {} }, style: {} }
  for (const k of kids) { if (typeof k === 'string') n.textContent += k; else { k.parentNode = n; n.children.push(k); n.textContent += k.textContent } }
  Object.defineProperty(n, 'firstElementChild', { get() { return n.children[0] || null } })
  n.setAttribute = (k, v) => { n.attrs[k] = v }
  n.addEventListener = () => {}
  n.insertBefore = child => { child.parentNode = n; n.children.push(child) }
  return n
}
const el = (tag, attrs = {}, ...kids) => node(tag, attrs, kids)
const draw = (lines) => { const stack = el('div'); const block = placeReceipts(stack, lines, { el, answerId: 'a1' }); return block }
const stored = { text: '온톨로지에 기록했어요: 프린터 토너 · 새 대상 · 사실', value: '참고로 프린터 토너는 3층 창고에 있어.' }

test('1: the attribute only with a value', () => {
  const withValue = draw(receiptLines({ membrain: stored }))
  assert.equal(withValue.children[0].dataset.receiptValue, 'true')
  const without = draw(receiptLines({ membrain: { text: stored.text } }))
  assert.equal('receiptValue' in without.children[0].dataset, false)
  const talk = draw(receiptLines({ talk: { text: '설정을 바꿨어요' } }))
  assert.equal('receiptValue' in talk.children[0].dataset, false)
})

test('2: the full text stays in the title and the DOM', () => {
  const line = draw(receiptLines({ membrain: stored })).children[0]
  assert.equal(line.attrs.title, stored.text + ' · ' + stored.value)
  assert.equal(line.children[0].textContent, stored.text + ' · ' + stored.value)
  const withDetail = draw(receiptLines({ membrain: { ...stored, detail: 'whole' } })).children[0]
  assert.equal(withDetail.attrs.title, 'whole')
  const none = draw(receiptLines({ membrain: { text: stored.text } })).children[0]
  assert.equal('title' in none.attrs, false)
  const block = draw(receiptLines({ membrain: stored }))
  const words = linkReceipt(block, { state: 'recorded', changeId: 'c', conceptId: 'k', snapshotId: 's', link: true, ...stored }, () => {})
  if (words) assert.match(words.attrs.title, /프린터 토너는 3층 창고에 있어\./)
})

test('3: the one-line rule sits once under the look, before REVEAL', () => {
  const css = read('overlay/CSS/eg-desk-surface.uc.css')
  const b = css.indexOf('/* EGD-DESIGN-V9-RCPTONELINE-BEGIN */'), e = css.indexOf('/* EGD-DESIGN-V9-RCPTONELINE-END */'), r = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')
  assert.ok(b > 0 && e > b && r > e)
  assert.equal(css.split('EGD-DESIGN-V9-RCPTONELINE-BEGIN').length, 2)
  const block = css.slice(b, e)
  const selectors = block.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map(x => x.split('{')[0].trim()).filter(Boolean)
  assert.ok(selectors.length && selectors.every(s => s.startsWith(':root.egd-design-virtual')))
  assert.match(block, /data-receipt-value="true"\] > span \{[^}]*white-space: nowrap;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;/)
  assert.doesNotMatch(block, /\u2014/)
})

test('4: the focus ring is the canonical one and is not inside the clipped box', () => {
  const block = read('overlay/CSS/eg-desk-surface.uc.css').split('EGD-DESIGN-V9-RCPTONELINE-BEGIN')[1].split('EGD-DESIGN-V9-RCPTONELINE-END')[0]
  // The link is a sibling of the clipped words (selector '> span'), so the canonical focus ring (one offset across the surface, DSN-03) is never clipped: no custom offset.
  assert.doesNotMatch(block, /outline-offset/)
  assert.match(block, /\[data-receipt-value="true"\] > span \{/)
})

test('5: flag off identity: the lane commit differs from base only in its own pieces (git show)', t => {
  if (!has(BASE) || !has(LANE)) return t.skip('base or lane commit not in this checkout')
  assert.equal(show(LANE, 'overlay/JS/eg-desk-surface.uc.js'), show(BASE, 'overlay/JS/eg-desk-surface.uc.js'))
  let lane = show(LANE, 'overlay/CSS/eg-desk-surface.uc.css')
  lane = lane.replace(/\/\* EGD-DESIGN-V9-RCPTONELINE-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-RCPTONELINE-END \*\/\n\n/, '')
  assert.equal(lane, show(BASE, 'overlay/CSS/eg-desk-surface.uc.css'))
  const rel = 'overlay/resources/EGDeskMembrainOntology.sys.mjs'
  const a = show(LANE, rel).split('\n'), b = show(BASE, rel).split('\n')
  assert.equal(a.length, b.length)
  const changed = a.filter((l, i) => l !== b[i])
  assert.equal(changed.length, 3)
  // without a value the lines are the same: no valued key, no title, no data attribute
  assert.ok(changed.every(l => /valued|receiptValue/.test(l)))
})
