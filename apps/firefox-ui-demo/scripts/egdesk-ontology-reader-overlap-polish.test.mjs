import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { inflateSync } from 'node:zlib'
import { capabilityWorkspace } from '../helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs'
import { renderLocalMacSnapshot, renderWikiReaderDemo, renderWikiReaderSnapshot } from './egdesk-ontology-reader-export.mjs'

// Four places in the ontology reader where one thing stood on another: the
// clock of a measurement on the grip of a plan, the name over several siblings
// on the parts below it, a side time on the dial, and a workspace's Claude
// settings, which take the same shelf, grip and outline as the other two.
// Two devices in one section are held to the same: a column for each. So are
// the handles of other times, which rest clear of every name beside the scene.
// Two later times share an edge, the card of a part starts below a later time,
// and the guide of the practice page stays below the names of the times. Last,
// that card clears the parts beside it, a picked part the name above it, and
// the resting handles the dial. Three devices keep room for their ways and names.
// On the practice plan the card also clears the parts it is compared with, the
// names of the layers clear them too, and opening a part moves nothing above it.
// The names beside the scene, and those of its layers, stand out from whatever lies
// under them in both themes. On a narrow card, where the parts of another time
// have no room for theirs, the ones that are lit are still read in full.
const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
const reader = /\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//
const section = source.match(reader)[1]
const begin = section.indexOf('/* The grip of a plan and its caption take the corner beside the dial.')
const block = section.slice(begin, section.indexOf('/* A verdict stands under the name', begin))

// Flatten nested rules into { selector, width, lines }. The width is the
// narrowest limit of the reader's queries around a rule.
function flatten(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ''), rules = []
  let at = 0
  const walk = (parents, width) => {
    const lines = {}
    if (parents) for (const selector of parents) rules.push({ selector, width, lines })
    for (let start = at; at < text.length; at++) {
      const c = text[at]
      if (c !== ';' && c !== '}' && c !== '{') continue
      const head = text.slice(start, at++).trim().replace(/\s+/g, ' ')
      if (c === '{') {
        const limit = head.match(/^@container egd-reader \(max-width: (\d+)px\)$/)
        const own = head.split(/,\s*(?![^(]*\))/)
        if (head[0] === '@') walk(limit ? parents : null, limit ? Math.min(width, limit[1]) : width)
        else walk(parents ? own.flatMap(s => parents.map(p => s.replaceAll('&', p))) : own, width)
      } else if (head) lines[head.slice(0, head.indexOf(':'))] = head.slice(head.indexOf(':') + 1).trim()
      if (c === '}') return
      start = at--
    }
  }
  walk(null, Infinity)
  return rules
}
const rules = flatten(block), every = flatten(section)

// What a length comes to in a card of this width.
const pixels = (value, card) => Function('clamp', 'max', 'min', 'return ' + value.replaceAll('calc', '')
  .replace(/([\d.]+)(cqi|%|px)/g, (_, n, unit) => unit === 'px' ? n : n * card / 100))((a, b, c) => Math.max(a, Math.min(b, c)), Math.max, Math.min)
const last = (list, name, card) => list.filter(r => r.lines[name] && card <= r.width).at(-1)?.lines[name]
const cards = Array.from({ length: 620 - 280 + 1 }, (_, i) => 280 + i)

test('the rules reach the app sheet and the saved copy, from the palette and by the names of what they look for', () => {
  assert.match(source, /^@namespace url\("http:\/\/www\.w3\.org\/1999\/xhtml"\);$/m)
  assert.ok(begin > section.indexOf('/* The app\'s sheet declares XHTML as its default namespace.') && block.length > 1000)
  assert.ok(renderWikiReaderDemo('plan').includes(block), 'the saved page carries the same text')
  assert.ok(rules.length > 10)
  for (const { selector } of rules) assert.match(selector, /^:root\.egd-design-virtual \.egd-ontology-reader\.egd-reader-visual /)
  assert.doesNotMatch(block, /!important|#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i)
  // Under the app's namespace a nested & never stands for an SVG element.
  assert.doesNotMatch(block, /\*\||svg|path/)
  const looked = [...block.matchAll(/:has\(([^)]*)\)/g)].map(m => m[1])
  assert.ok(looked.length > 1)
  for (const inner of looked) assert.match(inner, /^(?:> )?\.egd-(?:reader-(?:grip|plane|trace-handle|piece-clock)|cut-(?:field|piece))\b/)
})

test('the clock of a measurement ends before the grip of its plan and leaves a narrow dial its own time', () => {
  const key = rules.filter(r => /:not\(\[data-plan-desk="true"\]\) > \.egd-reader-plan-key:not\(\[hidden\]\)$/.test(r.selector))
  for (const card of [...cards, 621, 700, 900, 1200]) {
    // The grip is 44px wide and 8px from the edge. Its caption is narrower.
    assert.ok(pixels(last(key, 'right', card), card) >= 60, card + 'px')
    // The dial ends at 67px. Its own time stands on the line above that.
    if (card <= 420) assert.ok(pixels(last(key, 'top', card), card) >= 67, card + 'px')
    else assert.equal(last(key, 'top', card), undefined, card + 'px')
  }
  // A resting handle for an earlier time stands on that line too, so they share it.
  const shared = rules.find(r => r.selector.endsWith(':has(> .egd-reader-grip[data-side]) > .egd-reader-plan-key:not([hidden])'))
  assert.deepEqual([shared.width, shared.lines.position, shared.lines.inset], [420, 'relative', '68px auto auto'])
})

test('a side time seen from the device clears the dial with its whole target when no grip makes room', () => {
  const lowered = rules.filter(r => r.lines['--table-top'] && r.selector.includes(':not(:has(> .egd-reader-grip[data-side]))'))
  assert.ok(lowered.length > 2)
  for (const { selector, width } of lowered) {
    assert.ok(selector.includes(':has(> .egd-reader-plane[data-pov="physical"])'), selector)
    assert.ok(width <= 620, selector)
  }
  // Before, for the ordinary table and for the plan beside its measurement.
  const old = { false: ['clamp(154px, calc(35cqi + 57px), 224px)', 'clamp(498px, calc(70cqi + 267px), 610px)'],
    true: ['clamp(160px, calc(31cqi + 62px), 227px)', 'clamp(388px, calc(63cqi + 178px), 510px)'] }
  for (const desk of [false, true]) {
    for (const line of old[desk]) assert.ok(section.includes(line), 'the rule that this one lowers: ' + line)
    const kinds = desk ? [/\[data-plan-parts="true"\]\[data-plan-desk="true"\]$/]
      : [/:not\(\[data-grouped="true"\]\)$/, /\[data-plan-parts="true"\](?::not\(\[data-plan-desk="true"\]\))?$/]
    for (const kind of kinds) for (const card of cards) {
      const mine = lowered.filter(r => kind.test(r.selector))
      const [top, height] = ['--table-top', '--table-height'].map(name => pixels(last(mine, name, card), card))
      const plane = desk ? Math.min(.91 * card, 478) : Math.min(card, 470)
      // The highest side time is centred 30 of the drawing's 540 units down, and
      // the drawing is centred on the table's top. The dial ends at 67px.
      const wing = y => y - plane * 270 / 800 + plane * 30 / 800 - 22
      assert.ok(wing(top) >= 67, [kind, card, wing(top)].join(' '))
      if (card === 320) assert.ok(wing(pixels(old[desk][0], card)) < 67, 'it stood on the dial before')
      // What is below the scene keeps its distance.
      assert.ok(Math.abs(height - pixels(old[desk][1], card) - top + pixels(old[desk][0], card)) < .01, [kind, card].join(' '))
    }
  }
})

// A scene that a later time can still follow.
const early = ':not([data-slice="future"])'

test('a side time seen from the device clears the dial below a grip for an earlier time, and on a wide plan', () => {
  const physical = ':has(> .egd-reader-plane[data-pov="physical"])'
  const moved = rules.filter(r => r.lines['--table-top'] && !r.selector.includes(':not(:has(> .egd-reader-grip[data-side]))') && !r.selector.includes(early))
  assert.ok(moved.every(r => r.selector.includes(physical)))
  const gripped = moved.filter(r => r.selector.includes(':has(> .egd-reader-grip[data-side])' + physical))
  assert.equal(gripped.length, 2)
  const old = ['clamp(166px, calc(24cqi + 108px), 224px)', 'clamp(498px, calc(70cqi + 267px), 610px)']
  for (const line of old) assert.ok(section.includes(line), 'the rule that this one lowers: ' + line)
  for (const { selector, width, lines } of gripped) {
    // A whole plan is lowered by its own rule. A grouped scene stands lower already.
    assert.ok(width === 620 && selector.includes(':not([data-plan-desk="true"])'), selector)
    assert.ok(selector.includes('[data-plan-parts="true"]') || selector.includes(':not([data-grouped="true"])'), selector)
    const wing = (y, card) => y - Math.min(card, 470) * 240 / 800 - 22
    for (const card of cards) {
      const [top, height, before, room] = [lines['--table-top'], lines['--table-height'], ...old].map(v => pixels(v, card))
      assert.ok(wing(top, card) >= 68, [card, wing(top, card)].join(' '))
      if (card >= 390) assert.ok(wing(before, card) < 67, 'it stood on the dial before')
      // The view from the device still comes down, and what is below keeps its distance.
      assert.ok(top - before < 12 && height - room > top - before - 3, card + 'px')
    }
  }
  // The two grips share a corner. The caption between them ends 72px down.
  const [grip, ...rest] = rules.filter(r => r.selector.endsWith('> .egd-reader-grip[data-side][data-active="false"]'))
  assert.deepEqual([grip.width, grip.lines, rest.length], [620, { 'inset-block-start': '74px' }, 0])
  assert.ok(grip.selector.includes('[data-plan-overlay]:not([data-plan-desk="true"])'))

  const [wide, ...more] = moved.filter(r => !gripped.includes(r))
  assert.equal(more.length, 0)
  assert.ok(wide.selector.includes('[data-plan-parts="true"][data-plan-desk="true"][data-dial="true"]'))
  assert.ok(block.includes('@container egd-reader (min-width: 621px) {'), 'a narrow card keeps its own rule')
  // The drawing keeps the size and the seat it had in a table of this height.
  const line = name => wide.lines[name].replace(/var\((--[\w-]+)\)/g, (_, inner) => '(' + line(inner) + ')')
  for (const name of ['--desk-height', '--table-plane']) {
    const was = wide.lines[name].replaceAll('--desk-height', '--table-height')
    assert.ok(section.includes(name.replace('desk', 'table') + ': ' + was + ';'), name)
  }
  for (const [card, height] of [[621, 460], [760, 460], [900, 460], [1000, 460], [1100, 495], [1200, 540]]) {
    const [desk, plane, top, table] = ['--desk-height', '--table-plane', '--table-top', '--table-height'].map(name => pixels(line(name), card))
    assert.equal(desk, height, card + 'px')
    // It never stands higher than the 53% it had, and follows a larger drawing down.
    assert.ok(top >= .53 * desk && (card < 700 || top > .53 * desk + 1), card + 'px')
    // The table grows by as much, so what is below the scene keeps its distance.
    assert.ok(Math.abs(table - desk - (top - .53 * desk)) < .01, card + 'px')
    // The shade under the device ends a quarter of the drawing below its centre.
    // The names of the times are 30px high, 5px above the edge of the table.
    const shade = top + .249 * plane
    assert.ok(shade <= table - 35 - 15, [card, shade, table].join(' '))
    if (card === 900) assert.ok(shade > desk - 35, 'it reached the names before')
  }
})

test('the name of a later time starts below the handles that rest over its side', () => {
  const resting = rules.filter(r => r.lines['--table-top'] && r.selector.includes(early + ':has(> .egd-reader-grip[data-side])'))
  // The row starts 64px down and is 44px high.
  assert.match(section, /\.egd-reader-grip\[data-active="false"\]\) \{\s*position: relative;\s*inset: 64px auto auto;[^}]*min-height: 44px;/)
  const one = ':not([data-grouped="true"])', physical = ':has(> .egd-reader-plane[data-pov="physical"])'
  // From the front a side time is centred 127 of the drawing's 540 units down, from the device 30.
  const kinds = [
    [one, 127, 'clamp(166px, calc(24cqi + 108px), 224px)', 'clamp(498px, calc(70cqi + 267px), 610px)'],
    [one + physical, 30, 'clamp(166px, calc(30cqi + 91px), 232px)', 'clamp(498px, calc(76cqi + 250px), 618px)'],
    ['[data-grouped="true"]' + physical, 30, 'clamp(214px, calc(24cqi + 141px), 254px)', 'clamp(555px, calc(70cqi + 325px), 655px)'],
  ]
  assert.deepEqual(resting.map(r => r.selector.split(early + ':has(> .egd-reader-grip[data-side])')[1]), kinds.map(k => k[0]))
  for (const [i, [kind, unit, ...old]] of kinds.entries()) {
    const { width, lines } = resting[i]
    assert.equal(width, 620)
    for (const line of old) assert.ok(section.includes(line), 'the rule that this one lowers: ' + line)
    for (const card of cards) {
      const [top, height, before, room] = [lines['--table-top'], lines['--table-height'], ...old].map(v => pixels(v, card)), where = [kind, card].join(' ')
      const start = y => y - Math.min(card, 470) * (270 - unit) / 800 - 22
      assert.ok(start(top) >= 109, where + ' ' + start(top))
      if (card === 320) assert.ok(start(before) < 108, where + ' was under the handles')
      // The scene only comes down, and what is below it keeps its distance.
      assert.ok(top >= before && height - room > top - before - 3, where)
    }
  }
})

test('on a card from 621px to 900px the handle of an earlier time rests beside the dial, above every name', () => {
  const corner = rules.filter(r => r.selector.includes('> .egd-reader-grip[data-side="start"][data-active="false"]'))
  assert.equal(corner.length, 3)
  const limit = block.lastIndexOf('@container', block.indexOf('> .egd-reader-grip[data-side="start"][data-active="false"]'))
  assert.ok(block.startsWith('@container egd-reader (620px < width < 901px) {', limit))
  const [{ lines }, pull, name] = corner
  const [top, , , left] = lines.inset.split(' ').map(parseFloat)
  // The arrow and two lines of a name, between the paddings.
  const [, line, size] = section.match(/& \.egd-reader-grip-name \{ line-height: ([\d.]+);[^}]*font-size: (\d+)px; \}/)
  const height = Math.max(parseFloat(lines['min-height']), 2 * parseFloat(lines['padding-block']) + parseFloat(pull.lines['font-size']) + 2 * size * line)
  assert.deepEqual([name.lines['word-break'], lines.transform], ['keep-all', 'none'])
  assert.ok(height >= 44 && parseFloat(lines.width) >= 44)
  for (let card = 621; card <= 900; card++) {
    // The dial leaves a tenth of the card free on this side.
    assert.ok(left + parseFloat(lines.width) <= card / 10, card + 'px')
    // The highest name belongs to a scene seen from the device.
    const table = Math.max(460, Math.min(.45 * card, 610)), plane = Math.min(.7 * card, (table - 112) * 1.5)
    assert.ok(.55 * table - plane * 240 / 800 - 22 >= top + height + 4, card + 'px')
  }
})

// A card from 621px up: the height of its table, and the drawing on it.
const desk = card => Math.max(460, Math.min(.45 * card, 610))
const drawing = card => Math.min(.7 * card, (desk(card) - 112) * 1.5)
const query = text => block.slice(block.lastIndexOf('@container', block.indexOf(text)))

test('two later times share the edge of a wide card, and each handle rests on a half of its own', () => {
  const [rest, near, far, ...more] = rules.filter(r => r.selector.includes('> .egd-reader-grip[data-side="end"][data-active="false"]'))
  assert.equal(more.length, 0)
  // One later time alone keeps the whole edge, and a pulled handle follows its sheet.
  assert.ok(rest.selector.includes('[data-slice="past"]:has(> .egd-reader-grip[data-slice="present"]):has(> .egd-reader-grip[data-slice="future"]) >'))
  assert.ok(near.selector.endsWith('[data-slice="present"]') && far.selector.endsWith('[data-slice="future"]'))
  assert.ok(query('> .egd-reader-grip[data-side="end"][data-active="false"]').startsWith('@container egd-reader (min-width: 621px) {'))
  const [, top, bottom, width] = section.match(/& \.egd-reader-grip \{\s*--reveal: 0%;[^}]*?top: (\d+%);\s*bottom: (\d+%);\s*width: ([^;]+);/)
  const beside = rules.find(r => r.selector.endsWith(':has(> .egd-reader-grip[data-side="end"]) > .egd-reader-ticket[data-reverse]'))
  assert.ok(query(':has(> .egd-reader-grip[data-side="end"]) > .egd-reader-ticket[data-reverse]').startsWith('@container egd-reader (min-width: 901px) {'))
  for (let card = 621; card <= 1300; card++) {
    const table = desk(card), y = value => pixels(value, table)
    const upper = [y(top), table - y(near.lines.bottom)], lower = [y(far.lines.top), table - y(bottom)]
    assert.ok(lower[0] - upper[1] >= 4, card + 'px')
    // The dial ends at 67px. The names of the times start 35px above the edge.
    assert.ok(upper[0] >= 67 + 8 && lower[1] <= table - 35 - 8, card + 'px')
    // An arrow, a name of two lines and the way to use it, 4px apart.
    for (const [from, to] of [upper, lower]) assert.ok(to - from >= 32 + 3 * 12 * 1.4 + 2 * parseFloat(rest.lines.gap), card + 'px')
    // The card that describes a part ends before the handles beside it.
    if (card > 900) assert.ok(pixels(beside.lines.right, card) - pixels(width, card) >= 4, card + 'px')
  }
  assert.ok(pixels('7.5%', 901) < pixels(width, 901), 'the handle reached the card before')
})

test('the card that describes a part starts below the later time beside the scene and ends above the names', () => {
  const own = '.egd-reader-table[data-dial="true"][data-shape="layers"]' + early + ' > .egd-reader-ticket[data-reverse]'
  const [{ lines }, ...more] = rules.filter(r => r.selector.endsWith(own))
  assert.equal(more.length, 0)
  assert.ok(query(own).startsWith('@container egd-reader (620px < width < 901px) {'))
  assert.equal(lines.transform, 'none')
  assert.match(section, /\.egd-reader-table\[data-dial="true"\] \{\s*--reader-phase: [\d.]+;\s*--table-top: 55%;/)
  for (let card = 621; card <= 900; card++) {
    const table = desk(card), centre = .55 * table, top = pixels(lines.top.replace('var(--table-top)', centre + 'px'), table)
    // From the front a side time is centred 127 of the drawing's 540 units down.
    const name = centre - drawing(card) * (270 - 127) / 800 + 22
    assert.ok(top - name >= 8, [card, top, name].join(' '))
    // The longest text of a card is 167px high here. A longer one scrolls.
    const room = pixels(lines['max-height'], table)
    assert.ok(room >= 167 + 16 && top + room <= table - 35, [card, top, room].join(' '))
  }
})

test('the card of a part changes its edge at once when the width of a wide card changes', () => {
  // The reader eases the offset of the card, and nothing else that places it.
  assert.match(section, /& \.egd-reader-ticket, & \.egd-reader-legend \{ transition: transform \.3s; \}/)
  const still = rules.filter(r => r.lines.transition && r.selector.includes('.egd-reader-ticket'))
  assert.deepEqual(still.map(r => [r.selector.split('.egd-reader-visual ')[1], r.lines]),
    [['.egd-reader-table[data-dial="true"][data-shape="layers"] > .egd-reader-ticket[data-reverse]', { transition: 'none' }]])
  // It holds on both sides of every width where the card takes another edge.
  assert.ok(block.slice(0, block.indexOf('transition: none;')).split('@container').at(-1).startsWith(' egd-reader (min-width: 621px) {'))
})

test('the card of a part stands between the scene and the edge of the table, or the handle that rests there', () => {
  const layers = '.egd-reader-table[data-dial="true"][data-shape="layers"]', card = ' > .egd-reader-ticket[data-reverse]'
  const own = rules.filter(r => r.selector.endsWith(layers + card) && r.lines.right), [free] = own
  const [wide, beside, ...more] = rules.filter(r => r.selector.endsWith(layers + ':has(> .egd-reader-grip[data-side="end"])' + card))
  assert.deepEqual([own.length, free.lines, more.length, Object.keys(wide.lines)], [1, { right: '2%' }, 0, ['right']])
  assert.ok(block.slice(0, block.indexOf('right: 2%;')).split('@container').at(-1).startsWith(' egd-reader (620px < width < 901px) {'))
  assert.ok(block.slice(0, block.indexOf('right: 66px;')).split('@container').at(-1).startsWith(' egd-reader (620px < width < 901px) {'))
  // The card is a quarter of the table, and the scene is centred left of the middle.
  assert.match(section, /--table-center: 37%;[\s\S]{0,900}?& \.egd-reader-table \.egd-reader-ticket \{ right: 10\.5%; width: 25%;/)
  const [, handle] = section.match(/& \.egd-reader-table \.egd-reader-grip \{ width: (\d+px); \}/)
  for (let width = 621; width <= 900; width++) {
    // The outermost sheet ends 6 of the drawing's 800 units before its edge.
    const scene = .37 * width + drawing(width) * (400 - 6) / 800, where = width + 'px'
    assert.ok(width - pixels(free.lines.right, width) - .25 * width >= scene + 2, where)
    const right = pixels(beside.lines.right, width)
    const size = pixels(beside.lines.width.replace('var(--table-center)', '37%').replace('var(--table-plane)', drawing(width) + 'px'), width)
    assert.ok(right - pixels(handle, width) >= 4, where + ' touches the handle')
    assert.ok(width - right - size >= scene + 2, [where, size].join(' '))
    // The longest text of this narrow card is 186px high. A longer one scrolls.
    assert.ok(size >= 108 && desk(width) - 245 >= 186 + 16, [where, size].join(' '))
  }
  assert.ok(621 * (1 - .105 - .25) < .37 * 621 + drawing(621) * 394 / 800, 'the card covered the last part before')
})

test('a picked part of several rises only into the free strip below the name of a side time', () => {
  const [{ selector, width, lines }, ...more] = rules.filter(r => r.lines['--ordinal-lift'])
  assert.deepEqual([more.length, width, selector.split('.egd-reader-visual ')[1]],
    [0, 420, '.egd-reader-table[data-grouped="true"]:not([data-plan-parts="true"]) > .egd-reader-plane[data-grouped="true"]'])
  // The name on the part and its drawn surface rise by the same length.
  assert.match(section, /&\[aria-pressed="true"\] \{ translate: 0 calc\(-1 \* var\(--ordinal-lift\)\); \}/)
  assert.match(section, /--surface-rise: calc\(800px \* tan\(atan2\(var\(--ordinal-lift\), 100cqi\)\)\);/)
  assert.match(section, /--ordinal-lift: 10px;/)
  // A side time and a row of parts are centred 127 and 251 of the drawing's 540
  // units down. Both have targets 44px high, and the drawing is as wide as the card.
  const strip = card => card * (251 - 127) / 800 - 44
  for (let card = 304; card <= 420; card++) {
    const lift = pixels(lines['--ordinal-lift'], card)
    assert.ok(lift >= 0 && lift <= 10 && strip(card) - lift >= 1.9, [card, strip(card), lift].join(' '))
  }
  assert.ok(strip(320) < 10 && pixels(lines['--ordinal-lift'], 420) === 10)
})

test('the dial of a narrow card ends above the handles that rest below it', () => {
  const [{ selector, width, lines }, ...more] = rules.filter(r => r.selector.endsWith(' > .egd-reader-dial'))
  assert.deepEqual([more.length, width, Object.keys(lines)], [0, 620, ['height']])
  assert.ok(selector.includes(':has(> .egd-reader-grip[data-side])') && selector.includes(':not([data-plan-parts="true"])'))
  const [, top, before, pad] = section.match(/& \.egd-reader-dial \{\s*box-sizing: border-box;\s*position: absolute;\s*inset: (\d+)px 10% auto;\s*height: (\d+)px;\s*padding: (\d+)px 14px 0;/).map(Number)
  const [, handles] = section.match(/\.egd-reader-grip\[data-active="false"\]\) \{\s*position: relative;\s*inset: (\d+)px auto auto;/).map(Number)
  const ends = top + parseFloat(lines.height)
  assert.ok(handles - ends >= 2 && handles - top - before < 0, [handles, ends].join(' '))
  // The track, and a line of the caption 15px below it, stay inside.
  assert.match(section, /& \.egd-reader-dial-caption \{ gap: 6px; font-size: 11px; \}/)
  assert.ok(top + pad + 2 + 15 + 11 * 1.45 <= ends)
})

test('the guide of the practice plan stays below the names of the times, and only the practice page has it', t => {
  const style = html => html.slice(html.indexOf('<style>'), html.indexOf('</style>'))
  const sheet = style(renderWikiReaderDemo('plan')).split('.practice{')[1]
  const own = [...sheet.matchAll(/([^{}]*\.practice-guide)\{([^}]*)\}/g)].map(([, selector, lines]) => ({ selector, lines }))
  // Opening a part leaves the desk. The guide keeps its height and its indent there.
  assert.deepEqual(own.filter(r => r.selector.includes('~ .practice-guide')), [{
    selector: 'main[data-practice-plan="true"] .egd-reader-spread > .egd-reader-table ~ .practice-guide', lines: 'min-height:44px;padding-inline:16px' }])
  for (const { selector, lines } of own) {
    // Nothing pulls it up over the table, where the names show on focus.
    assert.doesNotMatch(lines, /margin[\w-]*:[^;]*-\d|(?:^|;)(?:top|bottom|inset[\w-]*|translate|transform|position):/, selector)
  }
  const ordinary = style(snapshot(t, [['past', at(1), 1], ['present', at(4), 1]]))
  assert.ok(ordinary.includes(block) && !ordinary.includes('practice'))
})

// A plan with two parts on one device, beside its measurement or joined to it.
const onDesk = '.egd-reader-table[data-slice="future"][data-plan-overlay][data-plan-parts="true"][data-plan-desk="true"] > .egd-reader-ticket[data-reverse]'
const joinedCard = width => rules.filter(r => r.selector.endsWith(onDesk) && r.width === width)

test('the names of the layers stay beside a plan that slides onto its measurement, clear of its parts', () => {
  const [both, upper, ...more] = rules.filter(r => r.selector.includes('.egd-reader-strata > span'))
  assert.deepEqual([more.length, both.width, upper.width], [0, Infinity, Infinity])
  assert.ok(both.selector.endsWith('.egd-reader-table[data-plan-parts="true"] > .egd-reader-plane[data-spatial] > .egd-reader-strata > span'))
  assert.equal(upper.selector, both.selector + '.egd-reader-upper')
  // A plan rests 24px left of the centre and joins 24px right of it. The names keep the first.
  assert.match(section, /--plan-rest: 48px;\s*--plan-offset: calc\(24px - var\(--plan-slide, var\(--plan-rest\)\)\);/)
  assert.equal(both.lines.translate, '-24px 0')
  const down = upper.lines.translate.match(/^-24px (max\(.+\))$/)[1]
  for (const card of cards.filter(c => c >= 304)) {
    // At rest the upper name is centred 310 of the drawing's 540 units down, and
    // the parts above it 251. Those have targets 44px high, the name is 15px high.
    const unit = Math.min(.91 * card, 478) / 800
    assert.ok((310 - 251) * unit - 22 - 7.5 + pixels(down, card) >= 1.5, card + 'px at rest')
    // Joined, the first part starts 80 units in, and a name of two letters 78.
    assert.ok(80 * unit + 24 - (78 * unit - 24 + 22) >= 24, card + 'px joined')
    // The lower name is centred 441 units down.
    assert.ok((441 - 310) * unit - pixels(down, card) - 15 >= 8, card + 'px between the names')
  }
  assert.ok((310 - 251) * .91 * 390 / 800 - 22 - 7.5 < 0, 'the name stood on the target before')
})

test('the card of a part clears a joined plan at every width, beside it or below it', () => {
  assert.match(section, /&\[data-plan-parts="true"\]\[data-plan-desk="true"\] \{\s*--table-center: 40%;\s*--table-plane: min\(72%, calc\(\(var\(--table-height\) - 98px\) \* 1\.84\)\);/)
  assert.match(section, /@container egd-reader \(620px < width < 901px\) \{\s*& > \.egd-reader-ticket\[data-reverse\] \{ right: 2%; \}/)
  const [beside, ...others] = joinedCard(Infinity), [below, ...rest] = joinedCard(620)
  assert.deepEqual([others.length, rest.length, Object.keys(beside.lines), Object.keys(below.lines)], [0, 0, ['width'], ['margin-top', 'max-height']])
  assert.ok(block.slice(0, block.indexOf('width: ' + beside.lines.width)).split('@container').at(-1).startsWith(' egd-reader (620px < width < 760px) {'))
  for (let card = 621; card < 760; card++) {
    const plane = .72 * card, where = card + 'px'
    const width = pixels(beside.lines.width.replace('var(--table-center)', '40%').replace('var(--table-plane)', plane + 'px'), card)
    // The last part of a joined plan ends 358.5 of the drawing's 800 units right of its centre.
    const last = .4 * card + 24 + 358.5 * plane / 800
    assert.ok(.98 * card - width - last >= 8, [where, width, last].join(' '))
    // The longest unbroken words of a finding are eight letters of 13px, and the padding is 20px.
    assert.ok(width >= 8 * 13 + 20, [where, width].join(' '))
    assert.ok(.73 * card < last, 'the card covered the last part before')
  }
  for (const card of cards.filter(c => c >= 304)) {
    const plane = Math.min(.91 * card, 478), unit = plane / 800, where = card + 'px'
    const [top, height] = ['clamp(160px, calc(31cqi + 62px), 227px)', 'clamp(388px, calc(63cqi + 178px), 510px)'].map(line => {
      assert.ok(section.includes(line))
      return pixels(line, card)
    })
    const start = pixels(below.lines['margin-top'].replaceAll('var(--table-plane)', plane + 'px'), card)
    // The device is centred 201.5 units below the drawing's centre and settles 24
    // more. Its target is 44px high at least, its face 68.4 units and its side 9.
    const device = (201.5 + 24) * unit + Math.max(22, (34.2 + 9) * unit)
    assert.ok(start - device >= 2, [where, start, device].join(' '))
    // The longest text ends inside the table, and there is room for three lines and their padding.
    const [share, free] = below.lines['max-height'].match(/^min\((\d+)%, (calc\(.+\))\)$/).slice(1)
    const room = Math.min(share / 100 * height, pixels(free.replace('100%', height + 'px').replace('var(--table-top)', top + 'px'), card))
    assert.ok(room >= 81 && top + start + room <= height, [where, room, top + start + room, height].join(' '))
  }
})

test('the way back from a part of the practice plan shares a line that is already there', t => {
  const style = html => html.slice(html.indexOf('<style>'), html.indexOf('</style>'))
  const sheet = style(renderWikiReaderDemo('plan')).split('.practice{')[1]
  const shared = sheet.slice(sheet.indexOf('@container egd-reader (min-width:360px){'), sheet.indexOf('main .practice-facts{'))
  assert.match(shared, /^@container egd-reader \(min-width:360px\)\{:root\.egd-design-virtual main\[data-practice-plan="true"\] \.egd-reader-visual:has\(> \.egd-reader-trail\)\{/)
  assert.match(shared, /&>\.egd-reader-intro\{grid-area:1\/2\}&>\.egd-reader-trail\{grid-area:1\/1;/)
  // The way back is 44px high and the switch beside it 32px. What it is higher
  // stays in the gaps above and below, 4px and 10px, and it never takes a second line.
  assert.match(section, /\.egd-reader-trail > button\.egd-reader-home \{\s*flex: none;\s*min-width: 44px;\s*min-height: 44px;/)
  const [, above, under] = shared.match(/margin-block:-(\d+)px -(\d+)px;flex-wrap:nowrap;/).map(Number)
  assert.ok(44 - above - under === 32 && above <= 4 && under <= 10)
  // The dial already names the time of the plan.
  assert.match(sheet, /main\[data-practice-plan="true"\] \.egd-ontology-reader:has\(> \.egd-reader-trail\) \.egd-reader-summary\{display:none\}/)
  assert.ok(!style(snapshot(t, [['past', at(1), 1], ['present', at(4), 1]])).includes('min-width:360px'))
})

test('the clear button shows under the pointer beside a search field at rest', () => {
  const look = readCssRules(source.slice(source.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====')), { includeContainers: true })
  const [own, ...rest] = look.filter(r => r.selectors.some(s => /:not\(:focus-visible\) \+ \.egd-ontology-human-search-clear:hover$/.test(s)))
  assert.equal(rest.length, 0)
  const tone = Object.fromEntries(own.declarations).background
  for (const scheme of ['light', 'dark']) {
    const props = { ...readRootProperties(source, { scheme }) }
    for (const { selectors, media, declarations } of look) if (selectors.join() === ':root.egd-design-virtual' && !media.length)
      for (const [name, value] of declarations) if (name.startsWith('--')) props[name] = value
    const color = value => resolveColor(value, props), field = color('var(--egdv-onto-well)')
    assert.ok(contrastRatio(compositeOver(color(tone), field), field) > 1.08, scheme)
    assert.ok(contrastRatio(color('var(--egdv-onto-on-surface)'), color(tone), field) >= 4.5, scheme)
  }
})

// What an expression says in one theme.
function inScheme(value, scheme) {
  for (let from; (from = value.indexOf('light-dark(')) >= 0;) {
    const cuts = [from + 'light-dark'.length]
    for (let at = cuts[0], depth = 0; ; at++) {
      if (value[at] === '(') depth++
      if (value[at] === ',' && depth === 1) cuts.push(at)
      if (value[at] === ')' && !--depth) { cuts.push(at); break }
    }
    const [open, comma, close] = cuts
    value = value.slice(0, from) + (scheme === 'light' ? value.slice(open + 1, comma) : value.slice(comma + 1, close)).trim() + value.slice(close + 1)
  }
  return value
}

// 강제 색이 아닐 때의 규칙.
const calm = flatten(section.replace(/@media \(forced-colors: active\) \{(?:[^{}]|\{[^{}]*\})*\}/g, '')
  .replace(/@media \(forced-colors: none\) \{([^{}]*)\}/g, '$1'))
// 앱 화면이나 저장본이 한 테마에서 쓰는 색.
function palette(sheet, scheme) {
  const saved = Object.fromEntries([...renderWikiReaderDemo().match(/<style>:root\{([^}]*)\}/)[1].matchAll(/(--[\w-]+):([^;]+)/g)].map(m => m.slice(1)))
  // The app mixes a paler yellow of its own. Firefox measures that one below.
  const props = { ...(sheet === 'app' ? readRootProperties(source, { scheme }) : saved), '--egd-reader-yellow': saved['--egd-reader-yellow'] }
  if (sheet === 'saved') Object.assign(props, { '--egdv-onto-surface': scheme === 'light' ? '#fff' : '#121212', '--egdv-onto-on-surface': scheme === 'light' ? '#000' : '#fff' },
    { '--egdv-onto-surface-elevated': 'var(--egdv-onto-surface)' })
  else for (const { selectors, media, declarations } of readCssRules(source.slice(source.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='))))
    if (selectors.join() === ':root.egd-design-virtual' && !media.length) for (const [name, value] of declarations) if (name.startsWith('--')) props[name] = value
  for (const { selector, lines } of calm) if (/\.egd-ontology-reader(?:\.egd-reader-visual(?: \*\|svg\.egd-reader-perspective| \.egd-reader-table\.egd-reader-cutaway)?)?$/.test(selector))
    for (const [name, value] of Object.entries(lines)) if (/^--(?:reader|table|pov|cut)-/.test(name)) props[name] = value
  for (const name of Object.keys(props)) props[name] = inScheme(props[name], scheme)
  return (value, more) => {
    const found = resolveColor(inScheme(value, scheme), { ...props, ...more })
    assert.ok(found, [sheet, scheme, value].join(' '))
    return found
  }
}

const wingRule = ':is(.egd-reader-plane, .egd-cut-field)[data-spatial] > button.egd-reader-wing'
const drawnRule = name => '.egd-reader-visual *|svg.egd-reader-perspective' + (name && ' *|polygon.egd-reader-' + name)

test('the names beside and on the scene keep 4.5 to 1 on every surface that can lie under them, in both themes', () => {
  // The last word of the rules for exactly this element, outside the forced colours.
  const said = (end, name) => {
    const found = calm.filter(r => r.selector.endsWith(end) && r.lines[name]).map(r => r.lines[name])
    assert.equal(new Set(found).size, 1, end + ' ' + name + ' ' + found)
    return found[0]
  }
  const small = wingRule.replace('[data-spatial]', '[data-spatial][data-spatial="small"]') + ' > span'
  const looks = { text: said(wingRule, 'color'), ink: said(wingRule + '[data-bright="true"]', 'color'), under: said(wingRule + '[data-bright="true"] > span', 'background'),
    ground: said(small, 'background'), side: said(drawnRule('sheet'), 'fill'), middle: said(drawnRule('sheet[data-position="center"]'), 'fill'),
    layer: said(':not([data-plan-overlay]:not([data-plan-overlay="off"])) > .egd-reader-plane[data-spatial] > :is(.egd-reader-strata, .egd-reader-place-group)', 'color'),
    part: said(drawnRule('far-part'), 'fill'), lit: said(drawnRule('far-part[data-bright="true"]'), 'fill') }
  // A pointer or the focus alone changes no colour. The yellow piece and its ink come together.
  for (const { selector, lines } of calm) if (/> button\.egd-reader-wing[^ ]*:(?:is|hover|focus)/.test(selector)) assert.equal(lines.color, undefined, selector)
  assert.equal(looks.under, looks.lit)
  // The dark names of the layers end exactly where the planes below them are hidden.
  assert.ok(calm.some(r => r.selector.endsWith('[data-plan-overlay]:not([data-plan-overlay="off"]) .egd-reader-plane > *|svg.egd-reader-perspective') && r.lines.visibility === 'hidden'))
  assert.equal(said('.egd-reader-table .egd-reader-strata', 'color'), looks.text)

  for (const scheme of ['light', 'dark']) for (const sheet of ['app', 'saved']) {
    const color = palette(sheet, scheme)
    const reads = (letters, below, where) => {
      const ratio = contrastRatio(color(letters), below)
      assert.ok(ratio >= 4.5, [sheet, scheme, where, ratio].join(' '))
    }
    const lay = (fill, below, paint) => compositeOver(color(fill, { '--sheet-paint': 'var(--pov-' + (paint || 'ivory') + ')' }), below)
    for (const tone of ['--table-wall', '--table-shadow']) {
      const table = color('var(' + tone + ')'), one = lay(looks.side, table), device = lay(looks.side, table, 'slate')
      const middle = lay(looks.middle, table), sheets = { table, one, device, both: lay(looks.side, device), middle: lay(looks.ground, middle) }
      // A narrow card holds a name back over the middle, where it has a ground of its own.
      for (const [name, below] of Object.entries(sheets)) reads(looks.text, below, 'a time on ' + name + ' ' + tone)
      for (const below of [one, device, sheets.both]) reads(looks.text, lay(looks.part, below), 'a part ' + tone)
      // The front plane lies over the one behind it, and each holds the name of its layer.
      const back = lay(looks.middle, table, 'slate')
      for (const [name, below] of Object.entries({ front: middle, back, over: lay(looks.middle, back) })) reads(looks.layer, below, 'a layer on ' + name + ' ' + tone)
    }
    reads(looks.ink, color(looks.under), 'a lit part')
  }

  // With forced colours both surfaces still take the system's, by rules that come later and weigh no less.
  const forced = section.slice(section.lastIndexOf('@media (forced-colors: active) {', section.indexOf('polygon.egd-reader-far-part { fill: Canvas;')))
  for (const line of ['polygon.egd-reader-sheet[data-layer][data-position] { fill: Canvas; }', 'polygon.egd-reader-far-part { fill: Canvas; stroke: CanvasText; }',
    'polygon.egd-reader-far-part[data-bright="true"] { fill: HighlightText; stroke: Highlight; }']) assert.ok(forced.includes(line), line)
  for (const fill of [looks.side, looks.middle, looks.part, looks.lit]) assert.ok(!forced.replace(/\s+/g, ' ').includes('fill: ' + fill + ';'), fill)
})

test('the small words beside a grip keep well over 4.5 to 1 in a dark room, and stay as they were in a light one', () => {
  const cutaway = ':root.egd-design-virtual .egd-ontology-reader.egd-reader-visual .egd-reader-table.egd-reader-cutaway[data-presentation="workspace"]'
  const handle = ' .egd-reader-trace-handle', cue = ' > .egd-reader-trace-cue', undated = ':not([data-trace="source"]):not(:has(.egd-reader-piece-clock)) > .egd-reader-trace-handle' + cue
  const colors = match => calm.filter(r => r.lines.color && match(r.selector)).map(r => r.lines.color)
  // 앞의 것이 원래 규칙이고 마지막 것이 지금 쓰는 규칙이다.
  const host = colors(s => s === cutaway + handle + '[data-source="host"]' + cue), beside = colors(s => s === cutaway + handle + cue), key = colors(s => s === cutaway + handle + '::after')
  const codex = colors(s => s.endsWith('.egd-cut-piece[data-role="codex"]' + undated)), three = colors(s => s.includes('[data-role="claude"]') && s.endsWith(undated))
  assert.deepEqual([host, beside, key, codex, three].map(list => list.length), [2, 2, 2, 1, 1])
  const mixed = 'color-mix(in srgb, currentColor 80%, var(--cut-ink))'
  for (const [now, before] of [[host[1], host[0]], [beside[1], beside[0]], [key[1], key[0]], [codex[0], mixed], [three[0], mixed]]) assert.equal(inScheme(now, 'light'), before)
  // 가장 좁은 카드에서는 글자가 밝은 판 위로 나간다. 어두운 방에서만 바탕을 가져간다.
  const above = rules.find(r => r.width === 370 && r.selector.endsWith(undated) && r.lines.bottom)
  const [, ground] = block.match(/bottom: calc\(100% \+ 1px\);\s*padding-inline: 3px;[^{}]*@media \(forced-colors: none\) \{ background: ([^;]+); \}/)
  assert.deepEqual([above.lines.right, above.lines['padding-inline']], ['-1px', '3px'])
  assert.deepEqual([inScheme(ground, 'light'), inScheme(ground, 'dark')], ['transparent', 'var(--cut-paper)'])

  const told = {}
  for (const scheme of ['light', 'dark']) for (const sheet of ['app', 'saved']) {
    const color = palette(sheet, scheme), least = scheme === 'dark' ? 5.5 : 4.5
    const ratio = (ink, own, below) => contrastRatio(color(ink.replaceAll('currentColor', own)), color(below))
    const found = [ratio(host[1], 'var(--cut-ink)', 'var(--cut-slate)'), ratio(key[1], 'var(--table-pencil)', 'var(--cut-well)'),
      ...[beside[1], key[1], codex[0], three[0]].map(ink => ratio(ink, 'var(--table-pencil)', 'var(--cut-paper)'))]
    for (const one of found) assert.ok(one >= least, [sheet, scheme, found].join(' '))
    told[sheet + scheme] = found[0]
  }
  assert.ok(Math.abs(told.appdark - told.saveddark) < .5, [told.appdark, told.saveddark].join(' '))

  // 강제 색에서는 새 색이 하나도 걸리지 않는다.
  const forced = flatten(section.replace(/@media \(forced-colors: none\) \{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, ''))
  for (const { selector, lines } of forced) if (/egd-reader-trace-(?:cue|handle(?:\[[^\]]*\])*::after)$/.test(selector)) assert.doesNotMatch([lines.color, lines.background].join(), /light-dark/, selector)
})

test('the name over several siblings clears their targets, also when an unmatched one rises', () => {
  const names = rules.filter(r => r.selector.endsWith('.egd-reader-plane[data-grouped="true"] > .egd-reader-place-group'))
  assert.equal(names.length, 2)
  for (const { selector, lines } of names) {
    assert.match(selector, /\.egd-reader-table\[data-grouped="true"\]\[data-plan-parts="true"\]/)
    const [, lift] = lines.translate.match(/^var\(--plan-offset\) -(\d+)px$/)
    const joined = selector.includes('[data-plan-overlay="on"]')
    for (const card of cards) {
      // The name ends 34 units above a seat 68.4 units high, whose target is
      // 44px high at least. An unmatched part moves up by 1.25% of the plane.
      const plane = Math.min(.91 * card, 478)
      const gap = (34 + 34.2) * plane / 800 - 22 - (joined ? .0125 * plane : 0)
      assert.ok(gap + Number(lift) >= 4, [card, joined, gap].join(' '))
    }
  }
})

test('Claude settings take a place on the shelf beside Codex and Antigravity, on a narrow card too', () => {
  const piece = role => every.filter(r => r.selector.endsWith('.egd-reader-table.egd-reader-cutaway .egd-cut-field .egd-cut-piece[data-role="' + role + '"]'))
  const claude = piece('claude'), codex = piece('codex')
  assert.deepEqual(claude.map(r => r.width), [Infinity, 554])
  const seat = codex.find(r => r.lines['--cut-order'])
  assert.deepEqual(Object.keys(claude[0].lines).sort(), Object.keys(seat.lines).sort())
  for (const name of ['--y', '--h', '--cut-order']) assert.equal(claude[0].lines[name], seat.lines[name], name)
  // The other two and the hook list share one line for the narrow card.
  const [, narrow] = section.match(/&:is\(\[data-role="list"\],\[data-role="codex"\],[^{]*\{([^}]*)\}/)
  assert.deepEqual(Object.entries(claude[1].lines).map(([name, value]) => name + ': ' + value), narrow.trim().split(/;\s*/).filter(Boolean))
  // Two that meet, or that stand without the hook list, leave no room between them.
  const after = every.filter(r => /\[data-(?:joined|listed)=.*\[data-role="claude"\]$/.test(r.selector))
  assert.equal(after.length, 2)
  for (const { lines } of after) assert.match(lines['--x'], /^calc\(var\(--right-paper\) \+ var\(--paper-w\)/)
})

const cutaway = ':root.egd-design-virtual .egd-ontology-reader.egd-reader-visual .egd-reader-table.egd-reader-cutaway'
const claudeHere = ':has(> .egd-cut-piece[data-role="claude"])'
const checked = '[data-checks="true"]:not([data-preview="true"])'
// A stage of the cutaway, from its weakest rule to its strongest.
const stages = {
  checks: [checked, checked + ':not([data-joined="true"]):has(> .egd-cut-field > .egd-cut-piece[data-role="claude"])'],
  preview: [' > .egd-cut-preview[data-listed="true"]' + claudeHere],
  unlisted: [' .egd-cut-field[data-listed="false"]', ' > .egd-cut-field[data-listed="false"]' + claudeHere],
}
// Where each piece on the shelf starts and ends on a card this wide.
function shelf(stage, card, scopes = stages[stage]) {
  const own = {}
  const take = tail => Object.assign({}, ...every.filter(r => r.selector === cutaway + tail && card <= r.width).map(r => r.lines))
  for (const tail of ['', ...scopes]) Object.assign(own, take(tail))
  const roles = stage === 'unlisted' ? ['codex', 'antigravity', 'claude'] : ['list', 'codex', 'claude', 'antigravity']
  return roles.map(role => {
    const piece = '.egd-cut-piece[data-role="' + role + '"]'
    const lines = { ...own, ...take(' .egd-cut-field ' + piece), ...(stage === 'unlisted' ? take(' .egd-cut-field[data-listed="false"] ' + piece) : {}) }
    const value = name => lines[name].replace(/var\((--[\w-]+)\)/g, (_, inner) => '(' + value(inner) + ')')
    // The field is the card without its 1px border.
    const [left, width] = ['--x', '--w'].map(name => pixels(value(name), card - 2))
    return { role, left, width, right: left + width }
  })
}
const gaps = row => row.slice(1).map((piece, i) => piece.left - row[i].right)

test('three settings and the hook list stand beside each other at every width, whatever the checks above them do', () => {
  for (const stage of Object.keys(stages)) for (let card = 304; card <= 1200; card += card < 620 ? 1 : 20) {
    const row = shelf(stage, card), where = [stage, card, JSON.stringify(row)].join(' ')
    assert.ok(gaps(row).every(gap => gap > -.01), where)
    assert.ok(row[0].left >= 2 && row.at(-1).right <= card - 4, where)
    // 64px holds the longest name and a whole time at the size of a narrow slip.
    assert.ok(row.every(piece => piece.width >= 64 || (stage === 'preview' && piece.role === 'list' && piece.width >= 58)), where)
  }
  // Without its own share Claude lay on both neighbours, on each of these cards.
  for (const card of [320, 480, 554]) assert.ok(Math.min(...gaps(shelf('checks', card, stages.checks.slice(0, 1)))) < -4, card + 'px')
  for (const card of [320, 480, 554, 900]) {
    const row = shelf('checks', card)
    assert.ok(row.every(piece => Math.abs(piece.width - row[0].width) < .01), 'equal shares ' + card)
    assert.ok(gaps(row).every(gap => Math.abs(gap - 4) < .01), '4px apart ' + card)
  }
})

test('each of three settings shows the same outline before it joins and carries the same grip', () => {
  const joins = every.filter(r => r.selector.includes('[data-snap="true"] .egd-cut-piece') && r.lines.border)
  for (const role of ['codex', 'antigravity', 'claude']) {
    const own = joins.filter(r => r.selector.includes('[data-role="' + role + '"]'))
    assert.deepEqual(own.map(r => r.lines.border), ['2px solid var(--cut-key)'], role)
  }
  // Two settings keep the one grip they had. With a third, a rule about a grip is about all three.
  const three = '> .egd-cut-field[data-spatial]' + claudeHere
    + ' > .egd-cut-piece:is([data-role="codex"], [data-role="antigravity"], [data-role="claude"]):has(> .egd-reader-trace-handle)'
  const grips = rules.filter(r => r.selector.includes('.egd-reader-trace-'))
  assert.ok(grips.length > 4)
  for (const { selector } of grips) assert.ok(selector.includes(three), selector)
  const handle = grips.filter(r => r.selector.endsWith(three + ' > .egd-reader-trace-handle'))
  assert.deepEqual(handle.map(r => r.width), [Infinity, 700])
  assert.deepEqual([handle[1].lines.width, handle[1].lines.height], ['24px', '24px'])
  // The dots lie along the top edge and the name begins below them.
  const dots = grips.find(r => r.selector.endsWith(three + ' > .egd-reader-trace-handle::before'))
  const dated = grips.find(r => r.selector.endsWith(three + ':has(.egd-reader-piece-clock)'))
  assert.ok(parseFloat(handle[0].lines['padding-block-start']) + parseFloat(dots.lines.height) <= parseFloat(dated.lines['padding-block']))
})

const at = (day, clock = '05:06:07.123') => '2025-03-0' + day + 'T' + clock + 'Z'
// One device with systems on it. A plan names them. A later look may not find them.
// Each time stands alone, unless every one of them is told to go on from the one before.
function snapshot(t, frames, goOn = false) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-overlap-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'checkout'), profiles = path.join(dir, 'profiles'), profile = 'b'.repeat(64)
  const folder = path.join(profiles, profile), dbPath = path.join(folder, 'ontology.sqlite'), dataDir = path.join(dir, 'app')
  for (const name of [root, folder, dataDir]) mkdirSync(name, { recursive: true, mode: 0o700 })
  const store = openOntologyStore({ dbPath }), binding = { root }
  try {
    let before = null
    store.importGraph({ schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [],
      wikiWorkspaces: [capabilityWorkspace(root)] }, { sourceDocuments: [{ path: 'source.md', bytes: Buffer.from('fixture') }] })
    for (const [timeSlice, time, systems, state = 'yes'] of frames) {
      const planned = timeSlice === 'future'
      const proof = (feature, target, layer, state) => store.recordCapability({ expectedGraphHash: store.status().graphHash,
        record: { provider: 'apple', feature, target, layer, environment: 'device', aspect: 'presence', version: '14.2', state, timeSlice,
          kind: planned ? 'plan' : 'observation', source: planned ? 'roadmap' : 'device', at: time, sourceHash: 'a'.repeat(64) } }, binding).id
      const host = proof('computer', 'mac15-4', 'physical', 'yes'), os = proof('operating-system', 'macos', 'virtual', state)
      const made = store.recordCapabilitySnapshot({ subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice,
        ...(goOn && before ? { continuesFrom: before } : {}),
        parts: [{ key: 'host', evidenceId: host }, ...Array.from({ length: systems }, (_, i) => ({ key: 'os' + i, parentKey: 'host', evidenceId: os }))],
        expectedGraphHash: store.status().graphHash }, binding)
      before = made.snapshotId
    }
  } finally { store.close() }
  return renderWikiReaderSnapshot({ env: { EGDESK_DEV_WIKI_READER_ROOT: root, EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles,
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile, EGDESK_DATA_DIR: dataDir }, dataDir })
}

// The demo workspace with a Claude settings piece beside the other two.
function threeSettings(change = () => {}) {
  const html = renderWikiReaderDemo(), [, data] = html.match(/\)\(document,(\[.*?\]),\{"/)
  const topics = JSON.parse(data)
  for (const frame of topics[0].frames) {
    const { rows } = frame, codex = JSON.stringify(rows.find(r => r.proof?.role === 'codex'))
    rows.splice(rows.findIndex(r => r.proof?.role === 'antigravity') + 1, 0,
      JSON.parse(codex.replaceAll('Codex', 'Claude').replaceAll('codex', 'claude')))
    change(frame)
  }
  return html.replace(data, () => JSON.stringify(topics))
}

// The same workspace on several devices. The first ones also hold a hook list, with its checks or alone.
const devices = names => (listed, checked = listed) => threeSettings(frame => {
  const [root, ...rows] = frame.rows
  frame.rows = [root, ...names.flatMap((name, i) => rows
    .filter(({ proof: { role } }) => i < (role === 'list' ? listed : ['approval', 'activation'].includes(role) ? checked : names.length))
    .map(r => ({ ...r, itemKey: name + r.itemKey, parentKey: r.parentKey === root.itemKey ? r.parentKey : name + r.parentKey,
      label: r.proof.role === 'host' ? '연습용 기기 ' + name : r.label })))]
  // What went on from the time before belongs to the first device alone.
  for (const name of ['changes', 'continued']) frame[name] = frame[name]
    .map(c => ({ ...c, before: 'A' + c.before, after: 'A' + c.after })).filter(c => frame.rows.some(r => r.itemKey === c.after))
})
const twoDevices = devices(['A', 'B']), threeDevices = devices(['A', 'B', 'C'])

test('Firefox keeps the clock, the shared name and the side times of a plan clear of the grip, the parts and the dial', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-overlap-pages-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pages = {
    plan: renderWikiReaderDemo('plan'),
    missed: snapshot(t, [['future', at(4), 2], ['present', at(4, '05:06:07.456'), 1, 'no']]),
    between: snapshot(t, [['past', at(1), 1], ['future', at(2), 2], ['present', at(4), 1]]),
    history: snapshot(t, [['past', at(1), 1], ['present', at(4), 1]]),
    // A plan made from an observation has a handle for that earlier time.
    based: snapshot(t, [['present', at(1), 1], ['future', at(2), 3], ['present', at(4), 1]]),
    three: threeSettings(),
  }
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    const app = html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>')
    assert.ok(app.length > html.length + source.length / 2)
    writeFileSync(path.join(dir, name + '-app.html'), app)
  }
  const future = '[data-testid="ontology-reader-time"][data-reader-key="time:future"]', present = future.replace('future', 'present')
  const device = '.egd-reader-mark[data-layer="physical"]', second = '.egd-reader-mark[data-layer="virtual"] ~ .egd-reader-mark[data-layer="virtual"]'
  const grip = 'button.egd-reader-plan-handle', part = match => '.egd-reader-mark[data-plan-match="' + match + '"]'
  // What is pressed to reach each scene, then everything measured there.
  const scenes = [
    ['plan', [future], { desk: true, pov: 'virtual', group: true }],
    ['plan', [grip], { desk: true, group: true }],
    ['plan', [part('unknown')], { desk: true, group: true, risen: true }],
    ['missed', [future, grip, part('absent')], { desk: true, group: true, risen: true, verdict: true }],
    ['missed', [grip, second], { key: true, pov: 'virtual', group: true, verdict: true, wings: 1 }],
    ['missed', [grip, part('unknown')], { key: true, group: true, risen: true, verdict: true }],
    ['between', [future, device], { key: true, pov: 'physical', group: true, wings: 2 }],
    ['between', [grip, part('unknown')], { key: true, group: true, risen: true }],
    // The view from the device comes along to a plan that does not hold it.
    ['plan', [present, device, future], { desk: true, pov: 'physical', group: true, wings: 1, shade: true }],
    ['history', [device], { pov: 'physical', wings: 1 }],
    ['based', [future], { key: true, pov: 'virtual', group: true, grips: 1 }],
    ['based', [device], { key: true, pov: 'physical', group: true, grips: 1, wings: 2 }],
  ]
  // Three settings: spread over the planes, under two checks that overlap, and joined.
  const settings = [
    [[], { layered: 'false', joined: 'false' }],
    [['.egd-reader-part[data-role="activation"]'], { layered: 'true', joined: 'false' }],
    [['[data-testid="ontology-reader-match"]'], { layered: 'false', joined: 'true' }],
  ]
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const measure = () => run(() => {
        const table = document.querySelector('.egd-reader-table'), plane = table.querySelector(':scope > .egd-reader-plane')
        const shown = selector => Array.from(table.querySelectorAll(selector)).filter(n => n.getClientRects().length && window.getComputedStyle(n).visibility !== 'hidden')
        const box = (node, own = node) => {
          const { left, right, top, bottom, width, height } = own.getBoundingClientRect()
          return { name: (node.getAttribute('class') || node.tagName) + ' ' + node.textContent.slice(0, 24), left, right, top, bottom, width, height }
        }
        const words = node => { const range = document.createRange(); range.selectNodeContents(node); return box(node, range) }
        const all = selector => shown(selector).map(n => box(n)).filter(b => b.width && b.height)
        return { data: { ...table.dataset }, pov: plane.dataset.pov, table: box(table), dial: box(table.querySelector('.egd-reader-dial')),
          spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          key: all('.egd-reader-plan-key'), grip: all('button.egd-reader-plan-handle, .egd-reader-plan-caption'), grips: all('.egd-reader-grip'),
          time: shown('.egd-reader-dial .egd-reader-instant').map(words), stops: all('.egd-reader-dial :is(.egd-reader-stop, .egd-reader-sun)'),
          group: all('.egd-reader-plane > .egd-reader-place-group'), marks: all('.egd-reader-plane > .egd-reader-mark'),
          risen: shown('.egd-reader-mark[data-seated="unknown"]').length, verdicts: shown('.egd-reader-plane .egd-reader-verdict').length,
          faces: all('svg.egd-reader-art path.egd-reader-layer-face'),
          shade: all('.egd-reader-plan-imprint path'),
          names: shown('.egd-reader-times > .egd-reader-time > .egd-reader-time-name').map(words),
          wings: shown('button.egd-reader-wing[data-kind="time"]').map(wing => {
            wing.scrollIntoView({ block: 'center', behavior: 'instant' })
            const b = wing.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2
            const points = [[x, y], [x, b.top + 1], [x, b.bottom - 1], [b.left + 1, y], [b.right - 1, y]]
            return { ...box(wing), ranked: !!wing.dataset.rank, hit: points.every(p => wing.contains(document.elementFromPoint(...p))),
              dial: box(table.querySelector('.egd-reader-dial')) }
          }) }
      })
      const over = (a, b) => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)))
      const clear = (list, others, where) => { for (const a of list) for (const b of others) assert.equal(over(a, b), 0, where + ': ' + a.name + ' over ' + b.name) }
      const inside = (list, table, where) => { for (const b of list) assert.ok(b.left >= table.left - .5 && b.right <= table.right + .5 && b.top >= table.top && b.bottom <= table.bottom, where + ': ' + b.name) }
      // The saved page forbids eval, which the resize measures with. Resize before the first one opens.
      await session.setViewport(1000, 900)
      for (const sheet of ['saved', 'app']) {
        let open = null
        for (const [page, steps, expect] of scenes) {
          // A scene that starts with a time starts from a new page.
          if (page !== open || steps[0] === future || steps[0] === present) {
            await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
            await run(() => { document.body.style.margin = '0' })
            open = page
          }
          for (const step of steps) {
            assert.ok(await run(selector => {
              const node = document.querySelector(selector)
              node?.click()
              return Boolean(node)
            }, step), [sheet, page, step].join(' '))
            // A part eases into its seat in 190ms.
            await settle(250)
          }
          for (const card of [304, 320, 360, 390, 470, 500, 620, 900]) {
            await run(w => { document.body.style.width = w + 'px' }, card)
            // The reader measures its plane in a resize callback.
            await settle(80)
            const found = await measure(), where = [sheet, card, page, ...steps].join(' ')
            assert.ok(found.spill <= 0, where + ' scrolls sideways')
            assert.equal(found.data.planDesk === 'true', !!expect.desk, where)
            if (expect.pov) assert.equal(found.pov, expect.pov, where)
            assert.deepEqual([found.risen, found.verdicts > 0, found.grips.length], [expect.risen ? 1 : 0, !!expect.verdict, expect.grips || 0], where)
            if (expect.key) {
              assert.deepEqual([found.key.length, found.grip.length, found.time.length], [1, 2, 1], where)
              clear(found.key, [...found.grip, ...found.time, ...found.stops, ...found.grips, ...found.group, ...found.marks, ...found.wings], where)
              inside(found.key, found.table, where)
            }
            if (expect.group) {
              assert.equal(found.group.length, 1, where)
              assert.ok(found.marks.length > 2 && found.faces.length > 2, where)
              clear(found.group, [...found.marks, ...found.faces, found.dial, ...found.grips], where)
              inside(found.group, found.table, where)
            }
            // The grip for an earlier time starts below the plan's own grip and its caption.
            clear(found.grips, found.grip, where)
            // A whole plan grows with a wide card. Its far edge stays below the dial.
            if (expect.wings && expect.desk) for (const wing of found.wings) clear([wing], [wing.dial], where)
            // What the device was measured on ends above the names of the times.
            if (expect.shade && card > 620) {
              assert.ok(found.shade.length > 2 && found.names.length === 3, where)
              for (const shade of found.shade) for (const name of found.names) assert.ok(name.top - shade.bottom >= 8, where + ' ' + name.name)
            }
            // On a wider card the other times stand beside the dial, not below it.
            if (expect.wings && card <= 620) {
              assert.equal(found.wings.length, expect.wings, where)
              for (const wing of found.wings) {
                clear([wing], [wing.dial], where)
                // Two times on one side share the width. Each keeps the height.
                assert.ok(wing.height >= 43.5 && wing.width >= (wing.ranked ? 27.5 : 43.5) && wing.hit, where + ' ' + JSON.stringify(wing))
              }
            }
          }
        }
        for (const [steps, expect] of settings) {
          await session.navigate(pathToFileURL(path.join(dir, 'three-' + sheet + '.html')).href)
          await run(() => { document.body.style.margin = '0' })
          for (const step of steps) {
            assert.ok(await run(selector => {
              const node = document.querySelector(selector)
              node?.click()
              return Boolean(node)
            }, step), [sheet, 'three', step].join(' '))
            await settle(250)
          }
          for (const card of [320, 480, 554, 900]) {
            await run(w => { document.body.style.width = w + 'px' }, card)
            const where = [sheet, card, 'three', JSON.stringify(expect)].join(' ')
            const look = () => run(() => {
              const table = document.querySelector('.egd-reader-cutaway'), field = table.querySelector('.egd-cut-field:not(.egd-cut-preview)')
              const box = (name, own) => {
                const { left, right, top, bottom, width, height } = own.getBoundingClientRect()
                return { name, left, right, top, bottom, width, height }
              }
              const { layered, joined } = table.dataset
              return { data: { layered, joined }, field: box('field', field),
                spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                pieces: Array.from(field.querySelectorAll('.egd-cut-piece'), node => {
                  const words = Array.from(node.querySelectorAll('.egd-reader-piece-name, .egd-reader-piece-meta, .egd-reader-piece-clock'))
                    .filter(n => n.getClientRects().length).map(n => {
                      const range = document.createRange()
                      range.selectNodeContents(n)
                      return box(n.textContent, range)
                    })
                  return { ...box(node.dataset.role, node), words }
                }) }
            })
            const named = pieces => ['codex', 'antigravity', 'claude', 'list', 'approval', 'activation'].map(name => pieces.find(p => p.name === name)).filter(Boolean)
            // Pieces that meet can share an edge. The two checks lie on each other on purpose.
            const lying = roles => roles.flatMap((a, i) => roles.slice(i + 1).filter(b => over(a, b) > .5
              && !(a.name === 'approval' && b.name === 'activation' && (expect.layered === 'true' || expect.joined === 'true'))).map(b => a.name + ' over ' + b.name + ' ' + over(a, b)))
            // The pieces are seated once more after the first measurement, and on a busy computer that takes longer.
            let found
            for (let left = 12; left > 0; left--) {
              await settle(80)
              found = await look()
              if (!lying(named(found.pieces)).length) break
            }
            assert.ok(found.spill <= 0, where + ' scrolls sideways')
            assert.deepEqual(found.data, expect, where)
            const roles = named(found.pieces)
            assert.equal(roles.length, 6, where)
            assert.ok(!lying(roles).length, where + ': ' + lying(roles).join(', '))
            inside(roles, found.field, where)
            for (const piece of roles.slice(0, 4)) {
              assert.ok(piece.words.length > 1 && piece.width >= 58, where + ' ' + piece.name)
              inside(piece.words, { left: piece.left, right: piece.right, top: piece.top - .5, bottom: piece.bottom + .5 }, where + ' ' + piece.name)
            }
          }
        }
      }
    // One Firefox for every scene and width. It is stopped at this limit.
    }, { prefix: 'reader-overlap-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps the resting handles of other times clear of every side time from 320px to 900px', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-handles-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // A plan made from an observation leaves a handle for it at each later time.
  // A plan made after the saved time has a longer name on its handle.
  const pages = {
    based: snapshot(t, [['present', at(1), 1], ['future', at(2), 3], ['present', at(4), 1]]),
    grouped: snapshot(t, [['present', at(1), 2], ['future', at(2), 3], ['present', at(4), 2]]),
    late: snapshot(t, [['past', at(1), 1], ['present', at(2), 1], ['future', at(4), 2]]),
  }
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    writeFileSync(path.join(dir, name + '-app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  // Handles towards an earlier and a later time, for each time that is open.
  const handles = { based: { past: [0, 2], present: [1, 0], future: [1, 0] }, grouped: { past: [0, 2], present: [1, 0], future: [1, 0] },
    late: { present: [0, 1], future: [1, 0] } }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const measure = () => run(() => {
        const table = document.querySelector('.egd-reader-table'), plane = table.querySelector(':scope > .egd-reader-plane')
        table.scrollIntoView({ block: 'start', behavior: 'instant' })
        const all = selector => Array.from(table.querySelectorAll(selector))
          .filter(n => n.getClientRects().length && window.getComputedStyle(n).visibility !== 'hidden').map(n => {
            const { left, right, top, bottom, width, height } = n.getBoundingClientRect(), x = left + width / 2, y = top + height / 2
            const hit = [[x, y], [x, top + 2], [x, bottom - 2], [left + 2, y], [right - 2, y]].every(p => n.contains(document.elementFromPoint(...p)))
            return { name: n.textContent.trim(), side: n.dataset.side, left, right, top, bottom, width, height, hit }
          })
        const dial = document.createRange()
        dial.selectNodeContents(table.querySelector('.egd-reader-dial-caption'))
        return { slice: table.dataset.slice, pov: plane.dataset.pov, table: table.getBoundingClientRect().toJSON(),
          spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          grips: all('.egd-reader-grip'), wings: all('button.egd-reader-wing[data-kind="time"]'),
          marks: all('.egd-reader-plane > .egd-reader-mark'), layers: all('.egd-reader-strata > span'),
          dial: [...all('.egd-reader-dial :is(.egd-reader-stop, .egd-reader-sun)'), { name: 'caption', ...dial.getBoundingClientRect().toJSON() }] }
      })
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      await session.setViewport(1000, 900)
      for (const sheet of ['saved', 'app']) for (const [page, times] of Object.entries(handles)) for (const [time, [before, after]] of Object.entries(times)) {
        await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        for (const pov of ['physical', 'virtual']) {
          for (const step of ['[data-testid="ontology-reader-time"][data-reader-key="time:' + time + '"]', '.egd-reader-plane > .egd-reader-mark[data-layer="' + pov + '"]']) {
            assert.ok(await run(selector => {
              const node = document.querySelector(selector)
              node?.click()
              return Boolean(node)
            }, step), [sheet, page, time, step].join(' '))
            await settle(250)
          }
          for (const card of [320, 340, 390, 460, 540, 620, 621, 660, 700, 760, 820, 900]) {
            await run(w => { document.body.style.width = w + 'px' }, card)
            await settle(60)
            const found = await measure(), where = [sheet, page, time, pov, card].join(' ')
            assert.ok(found.spill <= 0, where + ' scrolls sideways')
            assert.deepEqual([found.slice, found.pov, found.wings.length], [time, pov, 2], where)
            assert.deepEqual(['start', 'end'].map(side => found.grips.filter(g => g.side === side).length), [before, after], where)
            for (const grip of found.grips) {
              assert.ok(grip.width >= 43.5 && grip.height >= 43.5, where + ' ' + JSON.stringify(grip))
              assert.ok(grip.left >= found.table.left && grip.right <= found.table.right + .5 && grip.top >= found.table.top, where)
              for (const other of [...found.wings, ...found.marks, ...found.layers, ...found.dial]) {
                assert.ok(over(grip, other) <= 0, [where, grip.name, 'over', other.name, over(grip, other)].join(' '))
              }
              if (card <= 620 || grip.side === 'start') assert.ok(grip.hit, where + ' ' + grip.name + ' is covered')
            }
          }
          // A pulled handle leaves the corner and follows its sheet. It comes back at zero.
          if (!before) continue
          const press = key => run(k => {
            const grip = document.querySelector('.egd-reader-grip[data-side="start"]')
            grip.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
            const { left, width } = grip.getBoundingClientRect(), table = grip.parentElement.getBoundingClientRect()
            return { active: grip.dataset.active, at: (left + width / 2 - table.left) / table.width, left: left - table.left }
          }, key)
          const pulled = await press('Enter'), rested = await press('Escape'), where = [sheet, page, time, pov].join(' ')
          assert.deepEqual([pulled.active, rested.active], ['true', 'false'], where)
          assert.ok(Math.abs(pulled.at - .5) < .06 && Math.abs(rested.left - 8) < 1, where + ' ' + JSON.stringify([pulled, rested]))
        }
      }
    // One Firefox for every scene and width. It is stopped at this limit.
    }, { prefix: 'reader-handles-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps two later handles, the names beside the scene and the card of a part apart from 621px to 1100px', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-later-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pages = {
    based: snapshot(t, [['present', at(1), 1], ['future', at(2), 3], ['present', at(4), 1]]),
    grouped: snapshot(t, [['present', at(1), 2], ['future', at(2), 3], ['present', at(4), 2]]),
    late: snapshot(t, [['past', at(1), 1], ['present', at(2), 1], ['future', at(4), 2]]),
    // One time beside the scene alone. Its card has the longest text.
    history: snapshot(t, [['past', at(1), 1], ['present', at(4), 1]]),
  }
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    writeFileSync(path.join(dir, name + '-app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  // Handles towards a later time, and later times beside the scene, for each time that is open.
  const scenes = { based: { past: [2, 2], present: [0, 1] }, grouped: { past: [2, 2], present: [0, 1] },
    late: { past: [0, 2], present: [1, 1] }, history: { past: [0, 1] } }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const fit = async card => {
        // What eases the card to its place at the new width. It takes the place at once.
        const easing = await run(w => {
          document.body.style.width = w + 'px'
          const node = document.querySelector('.egd-reader-table > .egd-reader-ticket')
          node.getBoundingClientRect()
          return node.getAnimations().map(a => a.transitionProperty).filter(Boolean)
        }, card)
        assert.deepEqual(easing, [], card + 'px')
        await settle(60)
      }
      const measure = () => run(() => {
        const table = document.querySelector('.egd-reader-table'), plane = table.querySelector(':scope > .egd-reader-plane')
        table.scrollIntoView({ block: 'start', behavior: 'instant' })
        const all = selector => Array.from(table.querySelectorAll(selector))
          .filter(n => n.getClientRects().length && window.getComputedStyle(n).visibility !== 'hidden').map(n => {
            const { left, right, top, bottom, width, height } = n.getBoundingClientRect(), x = left + width / 2, y = top + height / 2
            const hit = [[x, y], [x, top + 2], [x, bottom - 2], [left + 2, y], [right - 2, y]].every(p => n.contains(document.elementFromPoint(...p)))
            return { name: n.textContent.trim().slice(0, 24), side: n.dataset.side ?? n.dataset.position, slice: n.dataset.slice, active: n.dataset.active,
              spill: Math.max(n.scrollWidth - n.clientWidth, n.scrollHeight - n.clientHeight), left, right, top, bottom, width, height, hit }
          })
        return { slice: table.dataset.slice, pov: plane.dataset.pov, table: table.getBoundingClientRect().toJSON(),
          spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          grips: all('.egd-reader-grip'), wings: all('button.egd-reader-wing[data-kind="time"]'), card: all(':scope > .egd-reader-ticket'),
          scene: [...all('.egd-reader-plane > .egd-reader-mark'), ...all('.egd-reader-strata > span')],
          dial: all(':scope > .egd-reader-dial, .egd-reader-dial :is(.egd-reader-stop, .egd-reader-sun)'),
          names: all('.egd-reader-times > .egd-reader-time > .egd-reader-time-name') }
      })
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      const clear = (list, others, where) => {
        for (const a of list) for (const b of others) assert.ok(over(a, b) <= 0, [where, a.name, 'over', b.name, over(a, b)].join(' '))
      }
      const pointer = (...actions) => session.send('WebDriver:PerformActions', { actions: [
        { type: 'pointer', id: 'reader-mouse', parameters: { pointerType: 'mouse' }, actions }] })
      const move = (x, y, duration = 0) => ({ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration })
      const down = { type: 'pointerDown', button: 0 }, up = { type: 'pointerUp', button: 0 }
      await session.setViewport(1200, 900)
      for (const sheet of ['saved', 'app']) for (const [page, times] of Object.entries(scenes)) for (const [time, [handles, later]] of Object.entries(times)) {
        await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        for (const pov of [null, 'physical', 'virtual']) {
          const step = pov ? '.egd-reader-plane > .egd-reader-mark[data-layer="' + pov + '"]' : '[data-testid="ontology-reader-time"][data-reader-key="time:' + time + '"]'
          assert.ok(await run(selector => {
            const node = document.querySelector(selector)
            node?.click()
            return Boolean(node)
          }, step), [sheet, page, time, step].join(' '))
          await settle(250)
          for (const card of [621, 635, 650, 680, 760, 900, 901, 1000, 1100]) {
            await fit(card)
            const found = await measure(), where = [sheet, page, time, pov, card].join(' ')
            const ends = found.grips.filter(g => g.side === 'end'), beside = found.wings.filter(w => w.side === 'right')
            assert.ok(found.spill <= 0, where + ' scrolls sideways')
            assert.deepEqual([found.slice, ends.length, beside.length, found.card.length], [time, handles, later, 1], where)
            if (pov) assert.equal(found.pov, pov, where)
            // A later time beside the scene ends above the card, which stays above the names.
            clear(found.card, [...found.wings, ...found.dial, ...found.names], where)
            assert.ok(found.card[0].left >= found.table.left && found.card[0].right <= found.table.right && found.card[0].bottom <= found.table.bottom, where)
            for (const [i, grip] of ends.entries()) {
              clear([grip], [...ends.slice(i + 1), ...found.wings, ...found.dial, ...found.card, ...found.scene, ...found.names], where)
              assert.ok(grip.width >= 43.5 && grip.height >= 43.5 && grip.hit && grip.spill <= 0, where + ' ' + JSON.stringify(grip))
            }
          }
        }
        if (handles < 2) continue
        // Each of the two answers a click and a drag alone, and both are back at rest after it.
        const state = () => run(() => Object.fromEntries(Array.from(document.querySelectorAll('.egd-reader-grip[data-side="end"]'), grip => {
          const { left, top, bottom } = grip.getBoundingClientRect(), table = grip.parentElement.getBoundingClientRect()
          return [grip.dataset.slice, [grip.dataset.active, ...[left - table.left, top - table.top, bottom - table.top].map(Math.round)]]
        })))
        for (const card of [621, 900, 1100]) {
          await fit(card)
          for (const [slice, other] of [['present', 'future'], ['future', 'present']]) for (const way of ['click', 'drag']) {
            const where = [sheet, page, card, slice, way].join(' ')
            const own = (await measure()).grips.find(g => g.slice === slice), rest = await state()
            const x = own.left + own.width / 2, y = own.top + own.height / 2
            if (way === 'click') await pointer(move(x, y), down, up)
            else await pointer(move(x, y), down, move(x - 40, y, 60), move(x - card * .4, y, 90), up)
            await settle(60)
            const pulled = await state()
            assert.deepEqual([rest[slice][0], pulled[slice][0]], ['false', 'true'], where)
            assert.ok(pulled[slice][1] < rest[slice][1] - card * .2, where + ' ' + JSON.stringify(pulled))
            assert.deepEqual(pulled[other], rest[other], where)
            await run(name => {
              document.querySelector('.egd-reader-grip[data-slice="' + name + '"]')
                .dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
            }, slice)
            await settle(60)
            assert.deepEqual(await state(), rest, where)
          }
        }
      }
    // One Firefox for every scene and width. It is stopped at this limit.
    }, { prefix: 'reader-later-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps the guide of the practice plan clear of the names of the times from 320px to 1100px', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-guide-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const html = renderWikiReaderDemo('plan')
  writeFileSync(path.join(dir, 'saved.html'), html)
  writeFileSync(path.join(dir, 'app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  const grip = 'button.egd-reader-plan-handle'
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      await session.setViewport(1200, 900)
      for (const sheet of ['saved', 'app']) {
        await session.navigate(pathToFileURL(path.join(dir, sheet + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        // The plan as it opens, laid over its measurement, on a part, and lifted again.
        for (const step of [null, grip, '.egd-reader-mark[data-plan-match="unknown"]', grip]) {
          if (step) {
            assert.ok(await run(selector => {
              const node = document.querySelector(selector)
              node?.click()
              return Boolean(node)
            }, step), sheet + ' ' + step)
            await settle(250)
          }
          for (const card of [320, 390, 428, 429, 540, 620, 621, 700, 820, 900, 901, 1000, 1100]) {
            await run(w => { document.body.style.width = w + 'px' }, card)
            await settle(60)
            const where = [sheet, step, card].join(' ')
            const found = await run(() => {
              const table = document.querySelector('.egd-reader-table'), times = table.querySelector(':scope > .egd-reader-times'), guide = document.querySelector('.practice-guide')
              // A plan beside its measurement shows the names only while one of them has the focus.
              times.querySelector('button').focus({ preventScroll: true })
              const box = (node, own = node) => ({ name: node.textContent.trim(), ...own.getBoundingClientRect().toJSON() })
              const words = document.createRange()
              words.selectNodeContents(guide)
              guide.scrollIntoView({ block: 'center', behavior: 'instant' })
              const b = guide.getBoundingClientRect(), hit = guide.contains(document.elementFromPoint(b.left + 40, b.top + b.height / 2))
              return { desk: table.dataset.planDesk, clip: window.getComputedStyle(times).clipPath, hit, table: box(table), guide: box(guide), words: box(guide, words),
                spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                names: Array.from(times.querySelectorAll('.egd-reader-time > .egd-reader-time-name'), n => box(n)), marks: Array.from(table.querySelectorAll('.egd-reader-plane > .egd-reader-mark'), n => box(n)) }
            })
            assert.deepEqual([found.desk, found.clip, found.names.map(n => n.name)], ['true', 'none', ['과거', '저장 당시', '계획']], where)
            assert.ok(found.spill <= 0 && found.hit && found.guide.height >= 43.5 && found.words.height > 0, where + ' ' + JSON.stringify(found.guide))
            for (const own of [found.guide, found.words]) for (const other of [...found.names, ...found.marks]) {
              const over = Math.min(Math.min(own.right, other.right) - Math.max(own.left, other.left), Math.min(own.bottom, other.bottom) - Math.max(own.top, other.top))
              assert.ok(over <= 0, [where, own.name, 'over', other.name, over].join(' '))
            }
            assert.ok(found.guide.top >= found.table.bottom, where)
          }
        }
      }
    }, { prefix: 'reader-guide-', timeoutMs: 120000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('the longest name of a model stays on one line in the narrowest part of a column', () => {
  const [{ selector, lines }, ...more] = rules.filter(r => r.selector.startsWith(cutaway + '[data-hosts]') && r.selector.includes('"antigravity"'))
  assert.equal(more.length, 0)
  assert.ok(selector.endsWith('> .egd-cut-piece[data-role="antigravity"] .egd-reader-piece-name'))
  assert.deepEqual(lines, { 'margin-inline': '-1px', 'letter-spacing': '-.045em', 'white-space': 'nowrap' })
  assert.ok(block.slice(0, block.indexOf('letter-spacing: -.045em;')).split('@container').at(-1).startsWith(' egd-reader (min-width: 621px) {'))
})

test('several devices in one section get the height that the lines of their columns ask for', () => {
  const field = rules.filter(r => r.selector === cutaway + '[data-hosts]:has(> .egd-cut-field[data-spatial])')
  assert.deepEqual(field.map(r => r.width), [Infinity, 620])
  // The type of these parts: a name of two lines, a state, and a clock of two or three.
  assert.match(section, /font-size: 13px;\s*line-height: 1\.2;\s*padding: 1px 2px;\s*& > \.egd-reader-piece-face \{ gap: 1px;/)
  assert.match(section, /:is\(\.egd-reader-piece-meta, \.egd-reader-piece-clock\) \{ font-size: 11px; line-height: 1\.15; \}/)
  const words = (card, clock) => 2 * (card > 620 ? 13 : 12) * 1.2 + (1 + clock) * 11 * 1.15 + 2
  for (const card of [304, 390, 470, 620, 621, 640, 700, 760, 800, 840, 850, 900, 1000, 1200]) for (let rows = 2; rows <= 7; rows++) {
    const line = name => last(field, name, card).replace(/var\((--[\w-]+)[^)]*\)/g, (_, inner) => '(' + (inner === '--cut-rows' ? rows : line(inner)) + ')')
    const height = pixels(line('--cut-height'), card)
    // One device alone keeps the height it had.
    assert.ok(height >= pixels(card > 620 ? 'clamp(435px, 60cqi, 620px)' : '566px', card))
    // The lines share the virtual plane, 308 of the drawing's 540 units high or more.
    const step = (.875 - Math.min(.166, .35 / (rows - .6))) / (rows - 1)
    const part = Math.min(.8 * step, .28) * 308 / 540 * height, where = [card, rows, height, part].join(' ')
    assert.ok(part >= words(card, 2) + 2 * 6, where)
    // Few lines leave the parts narrow, where a whole time can take three.
    if (rows < 4 && (card <= 620 || card >= 840)) assert.ok(part >= words(card, 3) + 2 * 6, where)
  }
})

test('Firefox stands the parts of each device above that device alone, on a narrow and a wide card', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-devices-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Without checks the hook list stands beside the three settings: four parts
  // without children under one system, two on each line of a column.
  // With checks on one device alone, the other's list stands in one of five lines.
  const pages = [[0, 0], [1, 1], [2, 2], [2, 0], [2, 1]]
  for (const page of pages) {
    const html = twoDevices(...page)
    writeFileSync(path.join(dir, page.join('-') + '-saved.html'), html)
    writeFileSync(path.join(dir, page.join('-') + '-app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const measure = () => run(() => {
        const table = document.querySelector('.egd-reader-cutaway'), field = table.querySelector(':scope > .egd-cut-field')
        const box = own => { const { left, right, top, bottom, width, height } = own.getBoundingClientRect(); return { left, right, top, bottom, width, height } }
        field.scrollIntoView({ block: 'center', behavior: 'instant' })
        const svg = field.querySelector('svg.egd-reader-perspective'), at = svg.getScreenCTM()
        const name = node => node.dataset.readerKey.replace('part:', '')[0] + ' ' + node.dataset.role
        return { hosts: table.dataset.hosts, pov: field.dataset.pov, field: box(field),
          spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          pieces: Array.from(field.querySelectorAll('.egd-cut-piece'), node => ({ ...box(node), name: name(node), role: node.dataset.role,
            device: name(node)[0], picked: node.getAttribute('aria-pressed') === 'true',
            words: Array.from(node.querySelectorAll('.egd-reader-piece-face > span')).filter(n => n.getClientRects().length).map(n => {
              const range = document.createRange()
              range.selectNodeContents(n)
              return box(range)
            }) })),
          ways: Array.from(svg.querySelectorAll('path[data-testid="ontology-reader-joint-path"]:not([data-axis="time"])'), path => {
            // What a leaning piece really covers, not the upright box around it.
            const size = path.getTotalLength(), points = Array.from({ length: 81 }, (_, i) => path.getPointAtLength(size * i / 80))
              .map(({ x, y }) => [at.a * x + at.e, at.d * y + at.f])
            const met = new Set(points.flatMap(p => document.elementsFromPoint(...p).map(n => n.closest('.egd-cut-piece')).filter(Boolean)))
            return { axis: path.dataset.axis, ends: [points[0], points.at(-1)], met: Array.from(met, name) }
          }) }
      })
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      // The field with the most lines here is 925px high.
      await session.setViewport(1000, 960)
      for (const sheet of ['saved', 'app']) for (const [listed, checked] of pages) {
        await session.navigate(pathToFileURL(path.join(dir, [listed, checked, sheet].join('-') + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        for (const pick of [null, 'codex', 'host']) {
          if (pick) {
            assert.ok(await run(role => {
              const node = document.querySelector('.egd-cut-piece[data-role="' + role + '"][data-reader-key^="part:B"]')
              node?.click()
              return Boolean(node)
            }, pick), pick)
            await settle(250)
          }
          for (const card of [390, 621, 640, 760, 850, 900]) {
            await run(w => { document.body.style.width = w + 'px' }, card)
            // The field grows with its lines after the first measurement, and on a busy computer that takes longer.
            let found
            for (let left = 10; left > 0; left--) {
              await settle(120)
              found = await measure()
              if (!found.pieces.some((a, i) => found.pieces.slice(i + 1).some(b => over(a, b) > 0))) break
            }
            const where = [sheet, card, listed, checked, pick].join(' ')
            assert.ok(found.spill <= 0, where + ' scrolls sideways')
            assert.deepEqual([found.hosts, found.pov, found.pieces.length], ['2', pick === 'host' ? 'physical' : 'virtual', 10 + listed + 2 * checked], where)
            assert.deepEqual(found.pieces.filter(p => p.picked).map(p => p.name), pick ? ['B ' + pick] : [], where)
            for (const [i, a] of found.pieces.entries()) {
              assert.ok(a.width >= 44 && a.height >= 44, where + ' ' + JSON.stringify(a))
              assert.ok(a.left >= found.field.left && a.right <= found.field.right && a.top >= found.field.top && a.bottom <= found.field.bottom, where)
              for (const b of found.pieces.slice(i + 1)) assert.ok(over(a, b) <= 0, [where, a.name, 'over', b.name, over(a, b)].join(' '))
              assert.ok(a.words.length > 1 && a.words.every(w => w.left >= a.left - .5 && w.right <= a.right + .5), where + ' ' + a.name)
              // The words of several lines keep clear of the edges above and below them.
              const room = [Math.min(...a.words.map(w => w.top)) - a.top, a.bottom - Math.max(...a.words.map(w => w.bottom))]
              assert.ok(Math.min(...room) >= 2, [where, a.name, room].join(' '))
            }
            const of = (device, role) => found.pieces.find(p => p.device === device && p.role === role)
            for (const device of ['A', 'B']) {
              const host = of(device, 'host'), os = of(device, 'os')
              // The same share of both planes, so the system stands right above its device.
              for (const side of ['left', 'right']) assert.ok(Math.abs(host[side] - os[side]) <= 1, [where, device, side, host[side], os[side]].join(' '))
              assert.ok(os.bottom <= host.top, where)
            }
            // Wherever both devices have a part at one height, the first one's comes first.
            for (const a of found.pieces.filter(p => p.device === 'A')) for (const b of found.pieces.filter(p => p.device === 'B')) {
              if (Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)) assert.ok(a.right <= b.left, [where, a.name, b.name].join(' '))
            }
            // Each way starts and ends at parts of one device, and passes behind no other part.
            assert.equal(found.ways.length, found.pieces.length - 2, where)
            assert.equal(found.ways.filter(w => w.axis === 'layer').length, 2, where)
            for (const { ends, met } of found.ways) {
              const [from, to] = ends.map(([x, y]) => found.pieces
                .filter(p => x >= p.left - 8 && x <= p.right + 8 && y >= p.top - 8 && y <= p.bottom + 8)
                .sort((a, b) => Math.abs(y - (a.top + a.bottom) / 2) / a.height - Math.abs(y - (b.top + b.bottom) / 2) / b.height)[0])
              assert.ok(from && to && from !== to && from.device === to.device, where + ' ' + JSON.stringify([ends, from, to]))
              for (const name of met) assert.ok(name === from.name || name === to.name, [where, from.name, to.name, 'behind', name].join(' '))
            }
          }
        }
      }
    }, { prefix: 'reader-devices-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps the card of a part clear of every part beside it from 621px to 900px', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-beside-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pages = {
    // A row of four reaches further to both sides, and each part has a linked one beside the scene.
    four: snapshot(t, [['past', at(1), 4], ['present', at(2), 4], ['future', at(4), 4]]),
    grouped: snapshot(t, [['present', at(1), 2], ['future', at(2), 3], ['present', at(4), 2]]),
  }
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    writeFileSync(path.join(dir, name + '-app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  // Handles towards a later time, for each time that is open.
  const scenes = { four: { past: 0, present: 1, future: 0 }, grouped: { past: 2, present: 0, future: 0 } }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      // The new width and what stands on the table are read in one step, before
      // anything can ease to its place. Without a width it is read as it is.
      const measure = card => run(w => {
        if (w) document.body.style.width = w + 'px'
        const table = document.querySelector('.egd-reader-table')
        const all = selector => Array.from(table.querySelectorAll(selector)).filter(n => window.getComputedStyle(n).visibility !== 'hidden').map(n => {
          const { left, right, top, bottom, width, height } = n.getBoundingClientRect()
          return { name: n.dataset.readerKey || n.dataset.testid || n.getAttribute('class'), left, right, top, bottom, width, height }
        }).filter(b => b.width && b.height)
        const card = table.querySelector(':scope > .egd-reader-ticket')
        return { slice: table.dataset.slice, table: table.getBoundingClientRect().toJSON(), card: all(':scope > .egd-reader-ticket')[0],
          motion: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          easing: card.getAnimations().map(a => a.transitionProperty).filter(Boolean), cut: card.scrollWidth - card.clientWidth,
          scene: all('.egd-reader-plane > .egd-reader-mark, .egd-reader-plane .egd-reader-layer-face, .egd-reader-far-part, .egd-reader-port'),
          rest: all('.egd-reader-grip, button.egd-reader-wing[data-kind="time"], .egd-reader-dial, .egd-reader-times > .egd-reader-time > .egd-reader-time-name'),
          ends: table.querySelectorAll('.egd-reader-grip[data-side="end"]').length }
      }, card)
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      await session.setViewport(1200, 900)
      for (const sheet of ['saved', 'app']) for (const [page, times] of Object.entries(scenes)) for (const [time, handles] of Object.entries(times)) {
        await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        for (const pov of [null, 'physical', 'virtual']) {
          assert.ok(await run(selector => {
            const node = Array.from(document.querySelectorAll(selector)).at(-1)
            node?.click()
            return Boolean(node)
          }, pov ? '.egd-reader-plane > .egd-reader-mark[data-layer="' + pov + '"]' : '[data-testid="ontology-reader-time"][data-reader-key="time:' + time + '"]'))
          await settle(250)
          const check = (found, where) => {
            assert.deepEqual([found.slice, found.ends, found.motion, found.easing], [time, handles, true, []], where)
            assert.ok(found.scene.length >= 4, where)
            // A plan has no card until one of its parts is picked.
            if (!found.card) return assert.ok(page === 'grouped' && time === 'future' && !pov, where)
            for (const b of [...found.scene, ...found.rest]) assert.ok(over(found.card, b) <= 0, [where, 'over', b.name, over(found.card, b)].join(' '))
            assert.ok(found.card.left >= found.table.left && found.card.right <= found.table.right && found.card.bottom <= found.table.bottom && found.cut <= 0, where)
          }
          for (const card of [621, 650, 700, 760, 820, 900]) {
            const where = [sheet, page, time, pov, card].join(' ')
            check(await measure(card), where + ' at once')
            await settle(60)
            check(await measure(), where + ' after 60ms')
          }
          await settle(320)
          check(await measure(), [sheet, page, time, pov, 'at rest'].join(' '))
        }
      }
    }, { prefix: 'reader-beside-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps a picked part below the names beside the scene and the resting handles below the dial from 320px to 620px', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-narrow-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pages = {
    grouped: snapshot(t, [['present', at(1), 2], ['future', at(2), 3], ['present', at(4), 2]]),
    four: snapshot(t, [['past', at(1), 4], ['present', at(2), 4], ['future', at(4), 4]]),
  }
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    writeFileSync(path.join(dir, name + '-app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  // Handles that rest below the dial, for each time that is open.
  const scenes = { grouped: { past: 2, present: 1 }, four: { past: 0, present: 1, future: 1 } }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const measure = card => run(w => {
        if (w) document.body.style.width = w + 'px'
        const table = document.querySelector('.egd-reader-table')
        const box = (n, own = n) => {
          const { left, right, top, bottom, width, height } = own.getBoundingClientRect()
          return { name: n.textContent.trim().slice(0, 16) || n.getAttribute('class'), left, right, top, bottom, width, height }
        }
        const all = selector => Array.from(table.querySelectorAll(selector)).filter(n => window.getComputedStyle(n).visibility !== 'hidden')
        const words = document.createRange(), [dial] = all(':scope > .egd-reader-dial')
        words.selectNodeContents(dial.querySelector('.egd-reader-dial-caption'))
        const picked = table.querySelector('.egd-reader-mark[data-ordinal="true"][aria-pressed="true"]')
        const face = table.querySelector('[data-ordinal-picked="true"] .egd-reader-layer-face')
        return { slice: table.dataset.slice, motion: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          table: box(table), dial: box(dial), caption: box(dial, words), wings: all('button.egd-reader-wing[data-kind="time"]').map(n => box(n)),
          marks: all('.egd-reader-plane > .egd-reader-mark').map(n => box(n)), picked: picked && box(picked), face: face && box(face),
          grips: all('.egd-reader-grip[data-side][data-active="false"]').map(n => box(n)) }
      }, card)
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      await session.setViewport(1000, 900)
      for (const sheet of ['saved', 'app']) for (const [page, times] of Object.entries(scenes)) for (const [time, handles] of Object.entries(times)) {
        await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        await run(selector => document.querySelector(selector).click(), '[data-testid="ontology-reader-time"][data-reader-key="time:' + time + '"]')
        await settle(250)
        // Each end of the row stands below the names on its side.
        for (const end of [0, -1]) {
          assert.ok(await run(i => {
            const node = Array.from(document.querySelectorAll('.egd-reader-plane > .egd-reader-mark[data-ordinal="true"]')).at(i)
            node?.click()
            return Boolean(node)
          }, end))
          await settle(250)
          const check = (found, where, rest) => {
            assert.deepEqual([found.slice, found.motion, found.grips.length, found.wings.length], [time, true, handles, 2], where)
            for (const wing of found.wings) {
              assert.ok(wing.height >= 43.5 && wing.left >= found.table.left - .5 && wing.right <= found.table.right + .5, where + ' ' + JSON.stringify(wing))
              for (const mark of [...found.marks, found.face]) assert.ok(over(wing, mark) <= 0, [where, wing.name, 'over', mark.name, over(wing, mark)].join(' '))
            }
            // Its drawn surface follows the words of a picked part, and comes to rest around them.
            const middle = b => (b.top + b.bottom) / 2
            if (rest) assert.ok(Math.abs(middle(found.picked) - middle(found.face)) < 1, where + ' ' + JSON.stringify([found.picked, found.face]))
            for (const grip of found.grips) assert.ok(grip.top - found.dial.bottom >= 2 && grip.height >= 43.5, [where, grip.name, grip.top - found.dial.bottom].join(' '))
            assert.ok(found.caption.bottom <= found.dial.bottom && found.caption.top >= found.dial.top, where)
          }
          for (const card of [620, 520, 420, 390, 360, 340, 320]) {
            const where = [sheet, page, time, end, card].join(' ')
            check(await measure(card), where + ' at once')
            await settle(60)
            check(await measure(), where + ' after 60ms')
          }
          await settle(320)
          check(await measure(), [sheet, page, time, end, 'at rest'].join(' '), true)
        }
      }
    }, { prefix: 'reader-narrow-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps the card, the layer names and the guide of the practice plan clear of its parts from 390px to 1200px', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-plan-card-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const html = renderWikiReaderDemo('plan')
  writeFileSync(path.join(dir, 'saved.html'), html)
  writeFileSync(path.join(dir, 'app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  const grip = ['button.egd-reader-plan-handle', 0], part = i => ['.egd-reader-plane > .egd-reader-mark[data-layer="virtual"]', i]
  // Each part, before the plan is joined, after it, and first opened and then joined.
  const paths = [['off', part(0)], ['off', part(1)], ['on', grip, part(0)], ['on', grip, part(1)], ['on', part(1), grip]]
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      // A press and what stands on the page right after it are read in one step.
      const measure = press => run(press => {
        if (press) document.querySelectorAll(press[0])[press[1]].click()
        const table = document.querySelector('.egd-reader-table'), card = table.querySelector(':scope > .egd-reader-ticket')
        const all = (selector, root = table) => Array.from(root.querySelectorAll(selector))
          .filter(n => n.getClientRects().length && window.getComputedStyle(n).visibility !== 'hidden').map(n => {
            const { left, right, top, bottom, width, height } = n.getBoundingClientRect()
            return { name: n.getAttribute('class') + ' ' + n.textContent.trim().slice(0, 12), left, right, top, bottom, width, height }
          }).filter(b => b.width && b.height)
        return { data: { ...table.dataset }, motion: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          table: table.getBoundingClientRect().toJSON(), card: all(':scope > .egd-reader-ticket')[0],
          cut: Array.from([card, ...card.querySelectorAll('.egd-reader-plan-detail > *')], n => n.scrollWidth - n.clientWidth).filter(n => n > 1),
          layers: all('.egd-reader-strata > span'), parts: all('.egd-reader-plane > .egd-reader-mark, .egd-reader-plane .egd-reader-layer-face, .egd-reader-measure-face, .egd-reader-measure-edge'),
          rest: all('button.egd-reader-plan-handle, .egd-reader-plan-caption, .egd-reader-dial'),
          above: all('.egd-reader-subjects > button, .egd-reader-trail > *, .egd-reader-intro > *', document), guide: all('.practice-guide', document)[0] }
      }, press)
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      await session.setViewport(1240, 900)
      for (const sheet of ['saved', 'app']) for (const card of [390, 621, 660, 700, 760, 900, 1200]) for (const [mode, ...steps] of paths) {
        await session.navigate(pathToFileURL(path.join(dir, sheet + '.html')).href)
        await run(w => { document.body.style.margin = '0'; document.body.style.width = w + 'px' }, card)
        await settle(60)
        const before = await measure()
        assert.deepEqual([before.data.planDesk, before.data.planOverlay, before.table.width], ['true', 'off', card])
        const check = (found, where, picked) => {
          assert.deepEqual([found.motion, found.layers.length, found.spill <= 0], [true, 2, true], where)
          assert.ok(found.parts.length >= 6, where)
          assert.equal(Boolean(found.card), picked, where)
          for (const own of [...found.layers, ...(picked ? [found.card] : [])]) {
            for (const other of [...found.parts, ...found.rest]) assert.ok(over(own, other) <= 0, [where, own.name, 'over', other.name, over(own, other)].join(' '))
            assert.ok(own.left >= found.table.left - .5 && own.right <= found.table.right + .5 && own.top >= found.table.top && own.bottom <= found.table.bottom + .5, where + ' ' + own.name)
          }
          if (picked) for (const layer of found.layers) assert.ok(over(found.card, layer) <= 0, where)
          assert.deepEqual(found.cut, [], where)
          // Nothing above the scene gives way, and the guide keeps its height below it.
          assert.ok(Math.abs(found.table.top - before.table.top) <= .5, [where, found.table.top - before.table.top].join(' '))
          // A new scene gets it back before it is painted, one step after the press.
          if (found.guide) {
            assert.ok(Math.abs(found.guide.height - before.guide.height) <= .5 && found.guide.height >= 43.5, [where, found.guide.height].join(' '))
            assert.ok(found.guide.top >= found.table.bottom, where)
          } else assert.ok(where.endsWith(' at once'), where)
          for (const [i, a] of found.above.entries()) for (const b of [...found.above.slice(i + 1), found.table]) assert.ok(over(a, b) <= .5, [where, a.name, 'over', b.name].join(' '))
        }
        check(before, [sheet, card, 'before'].join(' '), false)
        for (const [i, step] of steps.entries()) {
          const where = [sheet, card, mode, steps.slice(0, i + 1).map(s => s[0].split('.').at(-1) + s[1]).join(' then ')].join(' ')
          const picked = i > 0 || step !== grip
          check(await measure(step), where + ' at once', picked)
          await settle(60)
          check(await measure(), where + ' after 60ms', picked)
          await settle(320)
          const found = await measure()
          check(found, where + ' at rest', picked)
          if (i === steps.length - 1) assert.equal(found.data.planOverlay, mode, where)
        }
      }
    }, { prefix: 'reader-plan-card-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox leaves room beside the last of three devices and keeps the name of each model whole', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-room-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // One time alone has a wider scene. Its columns are at their narrowest on other cards.
  const alone = html => {
    const [, data] = html.match(/\)\(document,(\[.*?\]),\{"/), topics = JSON.parse(data), [topic] = topics, frame = topic.frames.at(-1)
    topic.frames = [Object.assign(frame, { changes: [], continued: [], hasBasis: false, comparable: false, basis: null })]
    for (const column of topic.columns) column.keys = column.keys.filter(key => key === frame.key)
    return html.replace(data, () => JSON.stringify(topics))
  }
  const pages = {
    two: [twoDevices(0), [840, 850, 860, 870, 900]], twoAlone: [alone(twoDevices(0)), [710, 725, 735, 760]],
    three: [threeDevices(0), [900, 1050, 1200, 1300, 1320, 1340]], threeAlone: [alone(threeDevices(0)), [1100, 1115, 1125, 1200]],
    threeListed: [threeDevices(3, 0), [900, 1050, 1200]], threeChecked: [threeDevices(3), [900, 1200]],
  }
  for (const [name, [html]] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    writeFileSync(path.join(dir, name + '-app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const measure = () => run(() => {
        const table = document.querySelector('.egd-reader-cutaway'), field = table.querySelector(':scope > .egd-cut-field')
        const box = own => { const { left, right, top, bottom, width, height } = own.getBoundingClientRect(); return { left, right, top, bottom, width, height } }
        const svg = field.querySelector('svg.egd-reader-perspective'), at = svg.getScreenCTM(), range = document.createRange()
        const units = text => text.trim().split(/[\sL]+/).map(p => p.split(',').map(Number)).map(([x, y]) => [at.a * x + at.e, at.d * y + at.f])
        const pieces = Array.from(field.querySelectorAll('.egd-cut-piece'), node => {
          // Its own two edges, which lean with the plane, and an upright box around the same middle.
          const around = box(node), middle = (around.left + around.right) / 2, half = node.offsetWidth / 2
          const lean = Math.tan(parseFloat(window.getComputedStyle(node).getPropertyValue('--pov-skew')) || 0) * around.height / 2
          return { ...around, head: [middle - half - lean, middle + half - lean], feet: [middle - half + lean, middle + half + lean], name: node.dataset.readerKey.replace('part:', '')[0] + ' ' + node.dataset.role, role: node.dataset.role,
            upright: [middle - half, middle + half],
            words: Array.from(node.querySelectorAll('.egd-reader-piece-face > span')).filter(n => n.getClientRects().length).map(n => {
              range.selectNodeContents(n)
              return box(range)
            }),
            // How many lines the name of a model takes.
            lines: ['codex', 'antigravity', 'claude'].includes(node.dataset.role) ? (() => {
              range.selectNodeContents(node.querySelector('.egd-reader-piece-name'))
              return new Set(Array.from(range.getClientRects(), r => Math.round(r.top))).size
            })() : 1 }
        })
        return { hosts: table.dataset.hosts, motion: !window.matchMedia('(prefers-reduced-motion: reduce)').matches, field: box(field), pieces,
          spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          sheet: units(field.querySelector('.egd-reader-sheet[data-layer="virtual"][data-position="center"]').getAttribute('points')),
          ways: Array.from(svg.querySelectorAll('path[data-testid="ontology-reader-joint-path"]:not([data-axis="time"])'), path => units(path.getAttribute('d').slice(1))) }
      })
      const over = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      const across = (a, b, y) => a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
      const beside = new Set()
      await session.setViewport(1400, 1100)
      for (const sheet of ['saved', 'app']) for (const [page, [, widths]] of Object.entries(pages)) {
        await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
        await run(() => { document.body.style.margin = '0' })
        const check = (found, where) => {
          assert.deepEqual([found.hosts, found.motion], [page.startsWith('two') ? '2' : '3', true], where)
          assert.ok(found.spill <= 0, where + ' scrolls sideways')
          for (const [i, a] of found.pieces.entries()) {
            assert.equal(a.lines, 1, [where, a.name, 'breaks its name'].join(' '))
            assert.ok(found.field.right - a.right >= 8 && a.left - found.field.left >= 8, [where, a.name, found.field.right - a.right].join(' '))
            assert.ok(a.words.length > 1 && a.words.every(w => w.left >= a.left - .5 && w.right <= a.right + .5 && w.top >= a.top && w.bottom <= a.bottom), where + ' ' + a.name)
            for (const b of found.pieces.slice(i + 1)) {
              const [p, q] = a.left < b.left ? [a, b] : [b, a]
              // Two parts of one line lean alike, so their edges run beside each other.
              if (Math.abs(a.top - b.top) < 2) assert.ok(Math.min(q.head[0] - p.head[1], q.feet[0] - p.feet[1]) >= 4, [where, p.name, q.name, p.feet, q.feet].join(' '))
              else assert.ok(over(a, b) <= 0, [where, a.name, 'over', b.name, over(a, b)].join(' '))
            }
          }
          // Past the first line, the way to the system goes beside a column.
          if (found.hosts === '3') for (const [start, from, to] of found.ways.filter(w => w.length > 4)) {
            const [topLeft, topRight, right, left] = found.sheet
            for (const y of [from[1], to[1]]) {
              const x = across(from, to, y), edge = Math.min(x - across(topLeft, left, y), across(topRight, right, y) - x)
              assert.ok(edge >= 1, [where, 'edge', edge].join(' '))
            }
            for (const p of found.pieces.filter(p => p.bottom > from[1] && p.top < to[1] && (start[1] < p.top || start[1] > p.bottom))) for (const y of [p.top, p.bottom]) {
              const x = across(from, to, y), gap = Math.max(x - p.upright[1], p.upright[0] - x)
              assert.ok(gap >= 1.5, [where, p.name, gap].join(' '))
              beside.add([page, p.name[0]].join(' '))
            }
          }
        }
        for (const card of widths) {
          const where = [sheet, page, card].join(' ')
          // The columns are laid out anew in the frame that paints the new width.
          await run(w => {
            document.body.style.width = w + 'px'
            window.requestAnimationFrame(() => window.requestAnimationFrame(() => { document.body.dataset.painted = w }))
          }, card)
          while (!await run(w => document.body.dataset.painted === String(w), card)) await settle(4)
          check(await measure(), where + ' at once')
          await settle(60)
          check(await measure(), where + ' after 60ms')
        }
        await settle(320)
        check(await measure(), [sheet, page, 'at rest'].join(' '))
      }
      for (const page of ['three', 'threeListed']) for (const device of 'ABC') assert.ok(beside.has(page + ' ' + device), page + ' ' + device)
    }, { prefix: 'reader-room-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

// The pixels of a PNG with 8 bits a channel, as { width, height, at(x, y) }.
function readPng(bytes) {
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), size = { 2: 3, 6: 4 }[bytes[25]], parts = []
  assert.ok(size && bytes[24] === 8 && !bytes[28])
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)))
  }
  const rows = inflateSync(Buffer.concat(parts)), row = width * size, out = Buffer.alloc(row * height)
  for (let y = 0; y < height; y++) for (let x = 0, filter = rows[y * (row + 1)]; x < row; x++) {
    const a = x < size ? 0 : out[y * row + x - size], b = y ? out[(y - 1) * row + x] : 0
    let guess = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : 0
    if (filter === 4) {
      const c = x < size || !y ? 0 : out[(y - 1) * row + x - size], p = Math.abs(b - c), q = Math.abs(a - c), r = Math.abs(a + b - 2 * c)
      guess = p <= q && p <= r ? a : q <= r ? b : c
    }
    out[y * row + x] = rows[y * (row + 1) + 1 + x] + guess
  }
  return { width, height, at: (x, y) => { const i = y * row + x * size; return { r: out[i], g: out[i + 1], b: out[i + 2], a: 1 } } }
}

test('Firefox paints every name beside and on the scene 4.5 to 1 against the pixels under it, by day and by night', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-ink-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pages = { demo: renderWikiReaderDemo(), plan: renderWikiReaderDemo('plan'),
    mac: await renderLocalMacSnapshot({ root: dir, platform: 'darwin', run: file => file.endsWith('sysctl') ? 'Mac15,4\n' : '14.2\n' }),
    based: snapshot(t, [['present', at(1), 1], ['future', at(2), 3], ['present', at(4), 1]]),
    // 확인 시각이 기록 시각과 같은 설정 셋. 손잡이 옆 글자가 첫 화면부터 보인다.
    three: threeSettings(frame => { for (const { proof } of frame.rows) if (proof?.clock) proof.clock = frame.time }) }
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(dir, name + '-saved.html'), html)
    // The app has no yellow for the reader alone. It mixes one.
    writeFileSync(path.join(dir, name + '-app.html'), html.replace(section, '').replace(/--egd-reader-yellow:[^;]+;/, '')
      .replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  }
  // The first scene of the example, plain tables with one time or two on a side, a plan
  // on its measurement, layers that were pulled apart, and one capture of this computer.
  const past = '[data-reader-key="time:past"]', present = '[data-reader-key="time:present"]', future = '[data-reader-key="time:future"]'
  const scenes = [['demo', [], { cut: true, parts: 5, times: 1, cues: 1 }], ['demo', [past], { cut: true, parts: 5, times: 1, cues: 1 }],
    ['three', [], { cut: true, parts: 5, times: 1, cues: 2, narrow: 320 }],
    ['plan', [], { times: 1, layers: 2, groups: 1 }], ['plan', ['button.egd-reader-plan-handle'], { layers: 2, groups: 1 }],
    ['plan', [present], { times: 1, layers: 2 }], ['plan', [present, 'button.egd-reader-layers'], { times: 1, layers: 2 }],
    ['based', [past], { parts: 4, times: 2, layers: 2 }], ['based', [future], { parts: 2, times: 2, layers: 2, groups: 1 }],
    ['mac', [], { layers: 2 }], ['mac', ['.egd-reader-mark[data-layer="physical"]'], { layers: 2 }]]
  const written = 'button.egd-reader-wing, .egd-reader-plane > .egd-reader-strata > span, .egd-reader-plane > .egd-reader-place-group, .egd-reader-trace-cue'
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const shot = async () => {
        const got = await session.send('WebDriver:TakeScreenshot', { full: false, hash: false, scroll: false })
        return readPng(Buffer.from(got.value ?? got, 'base64'))
      }
      const names = () => run(written => Array.from(document.querySelectorAll(written)).flatMap((wing, i) => {
        const span = wing.querySelector('span') ?? wing, { left, top, right, bottom } = span.getBoundingClientRect()
        if (window.getComputedStyle(wing).visibility === 'hidden' || !wing.getClientRects().length) return []
        wing.style.transition = 'none'
        return [{ i, text: wing.textContent, kind: wing.dataset.kind ?? (wing.closest('.egd-reader-trace-handle') ? 'cue' : wing.closest('.egd-reader-strata') ? 'layer' : 'group'), bright: wing.dataset.bright === 'true', cut: !!wing.closest('.egd-reader-cutaway'),
          color: window.getComputedStyle(span).color, left, top, right, bottom, wide: window.innerWidth, high: window.innerHeight }]
      }), written)
      // A mixed colour is told in parts of one, an ordinary one in parts of 255.
      const read = color => {
        const [, kind, parts] = color.match(/^(rgba?\(|color\(srgb )([^)]+)\)$/) ?? assert.fail(color)
        const [r, g, b, a = 1] = parts.match(/[\d.]+(?:e-?\d+)?/g).map(Number), unit = kind[0] === 'r' ? 1 : 255
        return { r: r * unit, g: g * unit, b: b * unit, a }
      }
      // The names in magenta show where the letters are, and without any ink what lies under them.
      const dye = color => run((written, color) => { for (const name of document.querySelectorAll(written)) name.style.color = color }, written, color)
      const cues = new Map()
      const check = async (list, where) => {
        await dye('rgb(255, 0, 255)')
        const letters = await shot()
        await dye('transparent')
        const below = await shot()
        await dye('')
        for (const name of list) {
          const scale = below.width / name.wide, ink = read(name.color), ratios = []
          assert.ok(name.top >= 0 && name.bottom <= name.high && ink.a === 1, where + ' ' + name.text)
          const from = Math.max(0, Math.floor(name.left * scale)), to = Math.min(below.width, Math.ceil(name.right * scale))
          for (let y = Math.floor(name.top * scale); y < Math.ceil(name.bottom * scale); y++) for (let x = from; x < to; x++) {
            const off = p => 255 - p.r + p.g + 255 - p.b, under = below.at(x, y)
            if (off(letters.at(x, y)) < off(under) / 2) ratios.push(contrastRatio(ink, under))
          }
          ratios.sort((a, b) => a - b)
          // A connector or its port can cross the edge of a letter. The rest stands out.
          const told = [where, name.text, ratios.length, ratios[0], ratios[Math.floor(ratios.length / 20)], ratios[ratios.length >> 1]].join(' ')
          assert.ok(ratios.length > 20 && ratios[Math.floor(ratios.length / 20)] >= 4.5, told)
          if (name.kind === 'cue') cues.set([where, name.text].join(' '), ratios[ratios.length >> 1])
        }
      }
      const point = (x, y) => session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y), origin: 'viewport' }] }] })
      // The saved page forbids eval, which the resize measures with. Resize before the first one opens.
      await session.setViewport(1200, 1000)
      for (const sheet of ['saved', 'app']) for (const scheme of ['dark', 'light']) for (const [page, steps, expect] of scenes) for (const card of [1200, expect.narrow ?? 390]) {
        const where = [sheet, scheme, page, ...steps, card].join(' ')
        await point(1, 1)
        await session.navigate(pathToFileURL(path.join(dir, page + '-' + sheet + '.html')).href)
        await run((scheme, card) => {
          document.documentElement.dataset.egdTheme = scheme
          document.documentElement.style.colorScheme = scheme
          document.body.style.cssText = 'margin: 0; width: ' + card + 'px'
        }, scheme, card)
        await settle(120)
        for (const step of steps) {
          await run(step => document.querySelector(step).click(), step)
          await settle(300)
        }
        await run(() => { document.activeElement?.blur(); document.querySelector('.egd-reader-table').scrollIntoView({ block: 'center', behavior: 'instant' }) })
        const list = await names(), count = kind => list.filter(n => n.kind === kind).length
        // A narrow card has room for the names of the times alone.
        assert.deepEqual([count('part'), count('time'), count('layer'), count('group'), count('cue'), list.every(n => n.cut === !!expect.cut)],
          [card < 1200 ? 0 : expect.parts ?? 0, expect.times ?? 0, expect.layers ?? 0, expect.groups ?? 0, expect.cues ?? 0, true], where)
        await check(list, where)
        // Under the focus and under the pointer, on the wide first scenes.
        if (steps.length || card < 1200) continue
        for (const { i, text, kind } of list) if (['part', 'time'].includes(kind)) for (const state of ['focus', 'hover']) {
          if (state === 'focus') await run((written, i) => document.querySelectorAll(written)[i].focus({ preventScroll: true }), written, i)
          else {
            await run(() => document.activeElement?.blur())
            const { left, right, top, bottom } = list.find(n => n.i === i)
            await point((left + right) / 2, (top + bottom) / 2)
          }
          await settle(40)
          const now = (await names()).find(n => n.i === i)
          assert.ok(await run((written, i, state) => document.querySelectorAll(written)[i].matches(':' + state), written, i, state), [where, text, state].join(' '))
          assert.equal(now.bright, kind === 'part', [where, text, state].join(' '))
          await check([now], [where, state].join(' '))
        }
        // 시각이 적힌 설정은 손이나 초점이 닿을 때 그 위에 글자를 낸다.
        if (page === 'demo') {
          await run(() => document.querySelector('.egd-cut-piece[data-role="codex"]').focus({ preventScroll: true }))
          await settle(40)
          const now = (await names()).filter(n => n.kind === 'cue')
          assert.equal(now.length, 2, where)
          await check(now, where + ' setting')
        }
      }
      // 어두운 방에서는 여유가 있고, 앱과 저장본이 비슷하게 보인다.
      const dark = [...cues].filter(([where]) => where.startsWith('saved dark '))
      assert.ok(dark.length > 8)
      for (const [where, saved] of dark) {
        const app = cues.get(where.replace('saved', 'app'))
        assert.ok(Math.min(saved, app) >= 5.5 && Math.max(saved, app) / Math.min(saved, app) < 1.2, [where, saved, app].join(' '))
      }
    }, { prefix: 'reader-ink-', timeoutMs: 300000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox reads out the lit parts of another time on a narrow card, each in full and above what lies there', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-lit-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const html = snapshot(t, [['past', at(1), 1], ['present', at(4), 1]], true)
  writeFileSync(path.join(dir, 'saved.html'), html)
  writeFileSync(path.join(dir, 'app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const point = async (x, y) => {
        await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'reader-mouse', parameters: { pointerType: 'mouse' },
          actions: [{ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration: 0 }] }] })
        await settle(250)
      }
      const measure = () => run(() => {
        const table = document.querySelector('.egd-reader-table'), plane = table.querySelector(':scope > .egd-reader-plane')
        const middle = node => { const r = node.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] }
        const parts = Array.from(plane.querySelectorAll('button.egd-reader-wing[data-kind="part"]'), node => {
          const name = node.querySelector('span'), r = name.getBoundingClientRect()
          // The name is only read. It takes the pointer for a moment, to see what is on top there.
          name.style.pointerEvents = 'auto'
          const top = name.contains(document.elementFromPoint(...middle(name)))
          name.style.pointerEvents = ''
          return { name: name.textContent, lit: node.dataset.bright === 'true', word: node.dataset.wayWord ?? '', top, left: r.left, right: r.right,
            seen: window.getComputedStyle(name).visibility === 'visible', told: window.getComputedStyle(node, '::after').visibility === 'visible',
            size: parseFloat(window.getComputedStyle(name).fontSize), spill: name.scrollWidth - name.clientWidth }
        })
        const times = plane.querySelectorAll('button.egd-reader-wing[data-kind="time"]')
        // Where the shape of each part can be met, and the names and pieces that have lost the pointer in their middle.
        const shapes = Array.from(plane.querySelectorAll('.egd-reader-far-part'), shape => {
          const at = middle(shape)
          return { at, open: document.elementFromPoint(...at) === shape }
        })
        const robbed = Array.from(plane.querySelectorAll('button.egd-reader-mark, button.egd-reader-wing[data-kind="time"], .egd-reader-strata > span'))
          .filter(node => document.elementFromPoint(...middle(node))?.matches('.egd-reader-far-part')).map(node => node.textContent)
        return { tight: plane.dataset.spatial === 'small', slice: table.dataset.slice, table: table.getBoundingClientRect().toJSON(), parts, times: Array.from(times, middle), shapes, robbed }
      })
      await session.setViewport(1000, 900)
      for (const sheet of ['saved', 'app']) for (const time of ['past', 'present']) {
        await session.navigate(pathToFileURL(path.join(dir, sheet + '.html')).href)
        await run(name => {
          document.body.style.margin = '0'
          document.querySelector('[data-testid="ontology-reader-time"][data-reader-key="time:' + name + '"]').click()
        }, time)
        await settle(250)
        for (const card of [390, 520, 640, 760, 900]) {
          await run(w => {
            document.body.style.width = w + 'px'
            document.querySelector('.egd-reader-table').scrollIntoView({ block: 'start', behavior: 'instant' })
          }, card)
          await point(999, 899)
          const rest = await measure(), where = [sheet, time, card].join(' ')
          assert.deepEqual([rest.slice, rest.tight, rest.times.length], [time, true, 1], where)
          assert.ok(rest.parts.length > 1 && rest.parts.every(p => !p.lit && !p.seen && !p.told), where + ' ' + JSON.stringify(rest.parts))
          await point(...rest.times[0])
          const lit = (await measure()).parts.filter(p => p.lit)
          assert.ok(lit.length > 1, where + ' lights nothing')
          const reads = part => {
            const told = where + ' ' + JSON.stringify(part)
            assert.ok(part.seen && part.told && part.word && part.top, told)
            assert.ok(part.size >= 10 && part.spill <= 0 && part.left >= rest.table.left && part.right <= rest.table.right, told)
          }
          lit.forEach(reads)
          // Without a name beside it, the shape of a part answers for itself. It takes nothing from what lies above it.
          assert.deepEqual(rest.robbed, [], where)
          assert.equal(rest.shapes.length, rest.parts.length, where)
          assert.ok(rest.shapes.some(shape => shape.open), where + ' has no shape to point at')
          for (const [i, shape] of rest.shapes.entries()) if (shape.open) {
            await point(...shape.at)
            const { parts } = await measure()
            assert.deepEqual(parts.flatMap((part, n) => part.lit ? [n] : []), [i], where + ' ' + rest.parts[i].name)
            reads(parts[i])
          }
        }
      }
    // One Firefox for every scene and width. It is stopped at this limit.
    }, { prefix: 'reader-lit-', timeoutMs: 180000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps every name that steps back 4.5 to 1 against the pixels under it, by day and by night', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-back-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const html = snapshot(t, [['present', at(1), 3], ['future', at(4), 3]])
  writeFileSync(path.join(dir, 'saved.html'), html)
  writeFileSync(path.join(dir, 'app.html'), html.replace(section, '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>'))
  const behind = '.egd-reader-plane > button.egd-reader-mark:not([data-relate]) > .egd-reader-inscription, .egd-reader-plane > button.egd-reader-wing[data-kind="part"]:not([data-bright="true"]) > span, .egd-reader-strata > span, .egd-reader-plane > .egd-reader-place-group'
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      const shot = async () => {
        const got = await session.send('WebDriver:TakeScreenshot', { full: false, hash: false, scroll: false })
        return readPng(Buffer.from(got.value ?? got, 'base64'))
      }
      const dye = color => run((behind, color) => { for (const name of document.querySelectorAll(behind)) name.style.color = color }, behind, color)
      await session.setViewport(1200, 1000)
      for (const sheet of ['saved', 'app']) for (const scheme of ['light', 'dark']) for (const time of ['present', 'future']) {
        await session.navigate(pathToFileURL(path.join(dir, sheet + '.html')).href)
        await run((scheme, time) => {
          document.documentElement.dataset.egdTheme = scheme
          document.documentElement.style.colorScheme = scheme
          document.body.style.cssText = 'margin: 0; width: 1200px'
          document.querySelector('[data-testid="ontology-reader-time"][data-reader-key="time:' + time + '"]').click()
        }, scheme, time)
        await settle(300)
        // How much of what lies under it each sheet covers.
        const covers = () => run(() => Array.from(document.querySelectorAll('.egd-reader-sheet'), sheet => {
          const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
          paint.fillStyle = window.getComputedStyle(sheet).fill
          paint.fillRect(0, 0, 1, 1)
          return paint.getImageData(0, 0, 1, 1).data[3] / 255 * Number(window.getComputedStyle(sheet).fillOpacity)
        }))
        const whole = await covers()
        // One part of the other time is pointed at, first on the upper sheet, then on the lower one.
        // It lights its own pair, and the others step back on both planes and on the wing. The line to
        // that part runs on behind its neighbours, and the edge of the lower sheet behind the upper one.
        for (const layer of ['virtual', 'physical']) {
          const where = [sheet, scheme, time, layer].join(' ')
          const [x, y] = await run(first => {
            document.activeElement?.blur()
            document.querySelector('.egd-reader-table').scrollIntoView({ block: 'center', behavior: 'instant' })
            const { left, right, top, bottom } = Array.from(document.querySelectorAll('.egd-reader-plane > button.egd-reader-wing[data-kind="part"]')).at(first ? 0 : -1).getBoundingClientRect()
            return [(left + right) / 2, (top + bottom) / 2]
          }, layer === 'virtual')
          await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'reader-mouse', parameters: { pointerType: 'mouse' },
            actions: [{ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration: 0 }] }] })
          await settle(250)
          const names = await run(behind => Array.from(document.querySelectorAll(behind), name => {
            const { left, top, right, bottom } = name.getBoundingClientRect(), paint = document.createElement('canvas').getContext('2d')
            paint.fillStyle = window.getComputedStyle(name).color
            paint.fillRect(0, 0, 1, 1)
            return { text: name.textContent, on: name.closest('.egd-reader-wing') ? 'wing' : name.closest('.egd-reader-mark')?.dataset.layer || 'sheet', ink: Array.from(paint.getImageData(0, 0, 1, 1).data),
              opacity: Number(window.getComputedStyle(name.parentNode).opacity), left, top, right, bottom, wide: window.innerWidth }
          }), behind)
          const on = place => names.filter(name => name.on === place).length
          assert.ok(on('wing') > 1 && on(layer === 'virtual' ? 'physical' : 'virtual') && on('sheet') === 3 &&
            names.every(name => name.on === 'sheet' ? name.opacity === 1 : name.opacity < 1), where + ' ' + JSON.stringify(names))
          await dye('fuchsia')
          const letters = await shot()
          await dye('transparent')
          const below = await shot()
          await dye('')
          for (const { text, on: place, ink: [r, g, b], opacity, ...name } of names) {
            const scale = below.width / name.wide, ratios = [], off = p => 255 - p.r + p.g + 255 - p.b
            for (let y = Math.floor(name.top * scale); y < Math.ceil(name.bottom * scale); y++) for (let x = Math.floor(name.left * scale); x < Math.ceil(name.right * scale); x++) {
              const under = below.at(x, y)
              if (off(letters.at(x, y)) < off(under) / 2) ratios.push(contrastRatio(compositeOver({ r, g, b, a: opacity }, under), under))
            }
            ratios.sort((a, b) => a - b)
            assert.ok(ratios.length > 20 && ratios[Math.floor(ratios.length / 20)] >= 4.5, [where, place, text, ratios.length, ratios[Math.floor(ratios.length / 20)]].join(' '))
          }
          // The layer that both ends lie on is marked by its name and by the edge of its sheet. Only the upper sheet lies over another one.
          const seen = await covers()
          const told = await run(through => {
            const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
            const solid = color => {
              paint.clearRect(0, 0, 1, 1)
              paint.fillStyle = color
              paint.fillRect(0, 0, 1, 1)
              return paint.getImageData(0, 0, 1, 1).data[3] === 255
            }
            return { names: Array.from(document.querySelectorAll('.egd-reader-strata > span'), name => [name.matches('.egd-reader-upper') ? 'virtual' : 'physical', name.dataset.holds].join(' ')).sort(),
              sheets: [...new Set(Array.from(document.querySelectorAll('.egd-reader-sheet'), (sheet, i) =>
                [sheet.dataset.layer, sheet.dataset.holds, solid(window.getComputedStyle(sheet).stroke) ? 'edge' : 'faint', through[i] ? 'through' : 'whole'].join(' ')))].sort() }
          }, seen.map((cover, i) => cover < whole[i] * .7))
          assert.deepEqual(told, layer === 'virtual'
            ? { names: ['physical false', 'virtual true'], sheets: ['physical false faint whole', 'virtual true edge whole'] }
            : { names: ['physical true', 'virtual false'], sheets: ['physical true edge whole', 'virtual false faint through'] }, where)
        }
      }
    }, { prefix: 'reader-back-', timeoutMs: 120000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})
