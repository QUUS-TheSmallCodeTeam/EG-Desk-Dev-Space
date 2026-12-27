// The flow of a brief in the side panel: the words stay readable, and the desk and the show keep the diagram they had.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import { computeFlowLayout } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs'

const PANEL = 378 // the room for a flow in the side panel at the width it opens with
const box = (label, group, sublabel) => ({ id: label, label, group, sublabel })
const link = (from, to, label) => ({ from, to, label })
const flow = (nodes, edges, more = {}) => ({ id: 'f', type: 'flow', direction: 'horizontal', nodes, edges, ...more })

const LANES = flow(
  [box('AGY / Claude', 'External', '외부 에이전트'), box('MCP / CLI', 'External', 'egdesk-brief'), box('로컬 브리지', 'EG-Desk', '127.0.0.1'), box('Visual Brief', 'EG-Desk', '사이드패널 · 캔버스')],
  [link('AGY / Claude', 'MCP / CLI', 'JSON-RPC'), link('MCP / CLI', '로컬 브리지', 'HTTP'), link('로컬 브리지', 'Visual Brief', 'SSE')])
const SHORT = flow([box('견적'), box('비교'), box('발주')], [link('견적', '비교'), link('비교', '발주')])
const CHOICE = flow([box('검토'), box('승인'), box('반려'), box('기록')], [link('검토', '승인', '예'), link('검토', '반려', '아니오'), link('승인', '기록'), link('반려', '기록')])
const fan = (...names) => flow([box('접수'), ...names.map(name => box(name)), box('마감')], names.flatMap(name => [link('접수', name), link(name, '마감')]))
const BACK = flow([box('초안'), box('팀장'), box('대표'), box('발송')], [link('초안', '팀장'), link('팀장', '대표'), link('대표', '발송'), link('팀장', '초안', '고칠 것'), link('대표', '팀장', '다시 확인'), link('대표', '초안', '처음부터 다시')])
const ROUND = flow([box('요청', '고객'), box('접수', '영업'), box('견적', '영업'), box('승인', '대표'), box('발주', '영업'), box('납품', '고객')],
  [link('요청', '접수', '전화'), link('접수', '견적'), link('견적', '승인', '보고'), link('승인', '발주', '승인'), link('발주', '납품'), link('승인', '견적', '반려')])

const meet = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const holds = (outer, inner) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height

test('In the side panel the steps go from top to bottom and fit its width, whatever the shape of the flow', () => {
  const onward = { LANES, SHORT, CHOICE, three: fan('가', '나', '다'), four: fan('가', '나', '다', '라'), down: { ...LANES, direction: 'vertical' } }
  for (const [name, block] of Object.entries({ ...onward, BACK, ROUND })) {
    const layout = computeFlowLayout(block, { compact: true })
    assert.ok(layout.width <= PANEL, `${name}: ${layout.width}px`)
    assert.equal(layout.nodes.length, block.nodes.length)
    assert.equal(layout.edges.length, block.edges.length)
    const at = new Map(layout.nodes.map(node => [node.id, node]))
    if (name in onward) for (const { from, to } of block.edges) assert.ok(at.get(to).y >= at.get(from).y + at.get(from).height, `${name}: ${to} under ${from}`)
    layout.nodes.forEach((node, i) => layout.nodes.slice(i + 1).forEach(other => assert.equal(meet(node, other), false, `${name}: ${node.id}, ${other.id}`)))
    for (const edge of layout.edges) if (edge.label) assert.ok(layout.nodes.every(node => !meet(node, { x: edge.midX - 8, y: edge.midY - 8, width: 16, height: 16 })), `${name}: the word on ${edge.from}`)
    assert.ok(layout.nodes.every(node => holds({ x: 0, y: 0, width: layout.width, height: layout.height }, node)))
  }
})

test('Lanes stand one under another there, each round its own steps', () => {
  const { lanes, nodes } = computeFlowLayout(LANES, { compact: true })
  assert.deepEqual(lanes.map(lane => lane.label), ['External', 'EG-Desk'])
  assert.ok(lanes[1].y >= lanes[0].y + lanes[0].height)
  assert.deepEqual([lanes[1].x, lanes[1].width], [lanes[0].x, lanes[0].width])
  for (const node of nodes) for (const lane of lanes) assert.equal(holds(lane, node), node.group === lane.label, `${node.id} in ${lane.label}`)
})

test('The two answers of a question stay side by side', () => {
  const at = new Map(computeFlowLayout(CHOICE, { compact: true }).nodes.map(node => [node.id, node]))
  assert.equal(at.get('승인').y, at.get('반려').y)
})

test('On the desk and in the show the diagram is laid out as before', () => {
  const wide = computeFlowLayout(LANES)
  assert.deepEqual([wide.width, wide.height, wide.direction], [990, 274, 'horizontal'])
  assert.deepEqual(wide.nodes.map(({ x, y, width }) => [x, y, width]), [[38, 50, 164], [288, 50, 164], [538, 172, 164], [788, 172, 164]])
  const down = computeFlowLayout({ ...LANES, direction: 'vertical' })
  assert.equal(down.lanes[0].y, down.lanes[1].y)
})

test('A flow in the side panel is drawn at its own size, and no word in it is under 11px, the smallest in the other cards', () => {
  const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const code = fs.readFileSync(new URL('../overlay/resources/EGDeskBriefRenderer.sys.mjs', import.meta.url), 'utf8')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({ selectors: selectors.split(',').map(one => one.trim()), body }))
  // the last word of the stylesheet about one class in the side panel
  const said = (name, pattern) => rules.filter(({ selectors }) => selectors.some(one => one.endsWith(` *|*.${name}`)
    && (one === `:root.egd-design-virtual *|*.${name}` || one.includes('.egd-vbrief[data-egd-brief-host="side-dock"]')))).map(({ body }) => pattern.exec(body)?.[1]).filter(Boolean).at(-1)
  assert.equal(said('egd-vbrief-flow-svg', /max-width:\s*([^;]+)/), 'none')
  const words = new Set([...code.matchAll(/createSvgEl\(doc, 'text', \{[^}]*?class: '(egd-vbrief-flow-[a-z-]+)'/g)].map(match => match[1]))
  assert.ok(words.size >= 6, [...words].join(' '))
  for (const name of words) assert.ok(parseFloat(said(name, /font(?:-size)?:[^;]*?([\d.]+px)/)) >= 11, name)
})
