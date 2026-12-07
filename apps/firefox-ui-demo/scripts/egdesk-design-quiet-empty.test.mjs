// Flag EGDESK_DESIGN_QUIET_EMPTY (default off): head cells that hold no value rest unseen while their card rests.
// Checks: which cells are marked for which state (Board owner, terminal session, frame shell line, '절차' opener), that facts are never
// marked or hidden, that off writes nothing, that the stylesheet and terminal.html minus this flag's blocks equal the base, the bridge key,
// and that the way into a Board (the bar control with membershipMenuItems) is still there. No window, no bridge, no model.
import test from 'node:test'
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url'

const BASE_COMMIT = '277e998c' // round n (Main): the first int/n commit with every flagged CSS in EGD-FLAG blocks
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => undo180(fs.readFileSync(path.join(appDir, rel), 'utf8'))
const Q = await import(pathToFileURL(path.join(appDir, 'overlay/resources/EGDeskQuietEmpty.sys.mjs')))
const css = read('overlay/CSS/eg-desk-surface.uc.css')
const surface = read('overlay/JS/eg-desk-surface.uc.js')
const terminalZone = read('overlay/resources/surface/EGDeskSurfaceTerminal.mjs')
const terminalHtml = read('overlay/resources/terminal.html')
const bridge = read('helper/codex-bridge-server.mjs')

let repoRoot = null, skipReason = null
try {
  repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir, encoding: 'utf8' }).trim()
  execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], { cwd: repoRoot })
} catch (error) { skipReason = `git or base commit ${BASE_COMMIT} not available` }
const baseFile = rel => execGitSyncCached(['show', `${BASE_COMMIT}:${path.relative(repoRoot, path.join(appDir, rel))}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 })

// A node that records every write.
const fakeNode = (text = '', attrs = {}) => {
  const node = { textContent: text, writes: [], attrs: { ...attrs },
    hasAttribute: name => name in node.attrs,
    setAttribute: (name, value) => { node.writes.push(['set', name, value]); node.attrs[name] = value },
    removeAttribute: name => { node.writes.push(['remove', name]); delete node.attrs[name] } }
  return node
}
const fakeRoot = (classes = []) => {
  const set = new Set(classes); const writes = []
  return { writes, classList: { contains: c => set.has(c), add: c => { writes.push(['add', c]); set.add(c) }, remove: c => { writes.push(['remove', c]); set.delete(c) } } }
}
const fakeFrame = (labelText, classes = []) => {
  const label = fakeNode(labelText); const documentElement = fakeRoot(classes)
  return { label, documentElement, getElementById: id => id === 'terminal-shell-label' ? label : null }
}

test('names: one root class and one mark', () => {
  assert.equal(Q.QUIET_EMPTY_CLASS, 'egd-design-quiet-empty')
  assert.equal(Q.QUIET_EMPTY_ATTR, 'data-egd-empty')
})

test('root class: off on a clean root writes nothing; on adds once; off again removes once', () => {
  const root = fakeRoot()
  assert.equal(Q.applyQuietEmpty(root, false), false); assert.equal(Q.applyQuietEmpty(root, undefined), false)
  assert.deepEqual(root.writes, [])
  assert.equal(Q.applyQuietEmpty(root, true), true); assert.equal(Q.applyQuietEmpty(root, true), false)
  assert.deepEqual(root.writes, [['add', 'egd-design-quiet-empty']])
  assert.equal(Q.applyQuietEmpty(root, false), true)
  assert.deepEqual(root.writes, [['add', 'egd-design-quiet-empty'], ['remove', 'egd-design-quiet-empty']])
  assert.equal(Q.applyQuietEmpty(null, true), false)
})

test('mark: off never writes on an unmarked cell; on marks only an empty cell; a value or off takes the mark away', () => {
  const cell = fakeNode('세션 없음')
  for (const empty of [true, false]) for (const on of [false, undefined, null, 'on', 1]) assert.equal(Q.markEmpty(cell, empty, on), false)
  assert.deepEqual(cell.writes, [])
  assert.equal(Q.markEmpty(cell, true, true), true); assert.equal(Q.markEmpty(cell, true, true), true)
  assert.deepEqual(cell.writes, [['set', 'data-egd-empty', 'true']])
  assert.equal(Q.markEmpty(cell, false, true), false)
  assert.equal(Q.markEmpty(cell, true, true), true); assert.equal(Q.markEmpty(cell, true, false), false)
  assert.deepEqual(cell.writes.map(w => w[0]), ['set', 'remove', 'set', 'remove'])
  assert.equal(Q.markEmpty(null, true, true), false)
})

test('terminal session cell: only a never-connected "세션 없음" is empty; every connection state and failure is a fact', () => {
  assert.equal(Q.terminalSessionEmpty({ text: '세션 없음', everConnected: false }), true)
  assert.equal(Q.terminalSessionEmpty({ text: '세션 없음', everConnected: true }), false, 'a session that was up and is gone is a fact')
  for (const text of ['연결 중', '연결 실패', '연결 끊김', '종료됨', '실행 중', '재연결 · 실행 중', 'zsh', '', undefined])
    for (const everConnected of [false, true]) assert.equal(Q.terminalSessionEmpty({ text, everConnected }), false, `${text}/${everConnected}`)
  // every text the window writes into the cell is covered above
  const written = [...terminalZone.matchAll(/sessionText\.textContent = ([^;]+);/g)].flatMap(m => [...m[1].matchAll(/'([^']+)'/g)].map(s => s[1])).filter(s => /[가-힣]/.test(s))
  assert.deepEqual([...new Set(written)].sort(), ['세션 없음', '연결 끊김', '연결 실패', '연결 중', '실행 중', '재연결 · 실행 중', '종료됨'].sort())
})

test('frame shell line: empty only with its start text while the session cell is empty', () => {
  assert.equal(Q.terminalFrameLabelEmpty({ text: '연결 준비 중', sessionEmpty: true }), true)
  assert.equal(Q.terminalFrameLabelEmpty({ text: '연결 준비 중', sessionEmpty: false }), false, 'a terminal that is connecting says so')
  for (const text of ['연결 실패', 'zsh · pty', '', undefined]) assert.equal(Q.terminalFrameLabelEmpty({ text, sessionEmpty: true }), false, String(text))
  assert.match(terminalHtml, /<span id="terminal-shell-label" role="status">연결 준비 중<\/span>/)
})

test('procedure opener: empty until a list with a saved procedure was read', () => {
  for (const count of [null, undefined, 0, -1, '3', NaN]) assert.equal(Q.proceduresEmpty(count), true, String(count))
  for (const count of [1, 12]) assert.equal(Q.proceduresEmpty(count), false)
})

test('terminal window, connection states: marks follow the state; on puts the class into the frame; off after on cleans both', () => {
  const session = fakeNode('세션 없음'); const frame = fakeFrame('연결 준비 중')
  const run = (on, everConnected = false) => Q.syncTerminalQuietEmpty({ on, sessionEl: session, everConnected, frameDocument: () => frame })
  assert.deepEqual(run(true), { session: true, label: true })
  assert.deepEqual(frame.documentElement.writes, [['add', 'egd-design-quiet-empty']])
  session.textContent = '연결 중'; assert.deepEqual(run(true), { session: false, label: false })
  session.textContent = '연결 실패'; frame.label.textContent = '연결 실패'; assert.deepEqual(run(true), { session: false, label: false })
  session.textContent = '실행 중'; frame.label.textContent = 'zsh · pty'; assert.deepEqual(run(true, true), { session: false, label: false })
  session.textContent = '세션 없음'; assert.deepEqual(run(true, true), { session: false, label: false }, 'gone after it was up: shown')
  session.textContent = '세션 없음'; frame.label.textContent = '연결 준비 중'; assert.deepEqual(run(true, false), { session: true, label: true })
  assert.deepEqual(run(false), { session: false, label: false })
  assert.equal('data-egd-empty' in session.attrs, false); assert.equal('data-egd-empty' in frame.label.attrs, false)
  assert.equal(frame.documentElement.classList.contains('egd-design-quiet-empty'), false)
})

test('terminal window, off from the start: no write on the cell, the frame root or the shell line, in any state; a frame that throws is ignored', () => {
  for (const text of ['세션 없음', '연결 중', '연결 실패', '실행 중']) {
    const session = fakeNode(text); const frame = fakeFrame('연결 준비 중')
    for (const on of [false, undefined]) Q.syncTerminalQuietEmpty({ on, sessionEl: session, everConnected: false, frameDocument: () => frame })
    assert.deepEqual([session.writes, frame.label.writes, frame.documentElement.writes], [[], [], []])
  }
  const session = fakeNode('세션 없음')
  assert.deepEqual(Q.syncTerminalQuietEmpty({ on: true, sessionEl: session, everConnected: false, frameDocument: () => { throw new Error('dead frame') } }), { session: true, label: false })
  assert.deepEqual(Q.syncTerminalQuietEmpty({ on: true, sessionEl: session, everConnected: false, frameDocument: () => null }), { session: true, label: false })
})

// ---- stylesheet ----
// Rule (Main, 12-01): flag CSS outside the look sits inside EGD-FLAG-BEGIN / EGD-FLAG-END marker blocks, under its own root class.
const quietBlocks = text => [...text.matchAll(/[ \t]*\/\* EGD-FLAG-BEGIN EGDESK_DESIGN_QUIET_EMPTY \*\/\n[ \t]*\/\* Flag EGDESK_DESIGN_QUIET_EMPTY[\s\S]*?\*\/\n[ \t]*@media \(hover: hover\) and \(prefers-contrast: no-preference\) and \(forced-colors: none\) \{\n([\s\S]*?)\n[ \t]*\}\n[ \t]*\/\* EGD-FLAG-END EGDESK_DESIGN_QUIET_EMPTY \*\/\n/g)]
test('stylesheet: three blocks, all before the look, nothing after the look end marker', () => {
  const blocks = quietBlocks(css)
  assert.equal(blocks.length, 3)
  const begin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), endMark = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */'
  assert.ok(begin > 0)
  for (const block of blocks) assert.ok(block.index < begin, 'outside the look block')
  assert.equal(css.slice(css.indexOf(endMark) + endMark.length).trim(), '')
  // every mention of the class is inside one of the blocks
  const mentions = [...css.matchAll(/egd-design-quiet-empty/g)].map(m => m.index)
  assert.equal(mentions.length, 3)
  for (const mark of ['EGD-FLAG-BEGIN EGDESK_DESIGN_QUIET_EMPTY', 'EGD-FLAG-END EGDESK_DESIGN_QUIET_EMPTY']) assert.equal(css.split(`/* ${mark} */`).length - 1, 3, mark)
  for (const at of mentions) assert.ok(blocks.some(b => at > b.index && at < b.index + b[0].length))
})

test('stylesheet: each rule hides only a no-value mark, only on a resting card, and only by visibility', () => {
  const REST = ':root.egd-design-quiet-empty .egd-canvas-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) '
  const rules = quietBlocks(css).map(b => b[1].trim())
  assert.deepEqual(rules.map(rule => rule.slice(REST.length)).sort(), [
    '.egd-desk-window-board-menu[data-owned="none"]:not([aria-expanded="true"]) { visibility: hidden; }',
    '.egd-proc-toolbar[data-egd-empty="true"] { visibility: hidden; }',
    '.egd-terminal-session[data-egd-empty="true"] { visibility: hidden; }',
  ])
  for (const rule of rules) assert.ok(rule.startsWith(REST), rule)
  // membership: an owned Board ('owned') and an owner that needs a check ('unknown') are never targeted
  assert.doesNotMatch(rules.join('\n'), /data-owned="(owned|unknown)"|egd-desk-window-board[ ,{]|display:|opacity|pointer-events|tabindex/)
})

test('membership states: the bar control carries data-owned none / owned / unknown, so only "소속 없음" matches the rule', () => {
  assert.match(surface, /const kind = title \? 'owned' : view\.dataset\?\.projectionId \? 'unknown' : 'none';/)
  assert.match(surface, /const text = kind === 'none' \? '소속 없음' : '';/)
  assert.match(surface, /if \(control\.dataset\.owned !== kind\) control\.dataset\.owned = kind;/)
})

test('way into a Board stays: the bar control opens the menu built from membershipMenuItems (the right-click placement menu has no Board row)', () => {
  assert.equal((surface.match(/state\.toggleViewBoardMenu\?\.\((card|root), ev\.currentTarget\)/g) || []).length, 2)
  const menu = surface.slice(surface.indexOf('function toggleViewBoardMenu('), surface.indexOf('state.toggleViewBoardMenu = toggleViewBoardMenu;'))
  assert.match(menu, /BoardMembership\.membershipMenuItems\(/)
  const placement = surface.slice(surface.indexOf('const openPlacementMenu = '), surface.indexOf("viewport.addEventListener('contextmenu'"))
  assert.doesNotMatch(placement, /membershipMenuItems|addViewToBoard/, 'reported, not changed: no Board row in the right-click menu yet')
})

test('terminal frame: one rule, before the frame look block, only the marked shell line, revealed by pointing at or focusing the frame', () => {
  const blocks = quietBlocks(terminalHtml)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0][1].trim(), ':root.egd-design-quiet-empty:not(:hover, :focus-within) #terminal-shell-label[data-egd-empty="true"] { visibility: hidden; }')
  assert.ok(blocks[0].index < terminalHtml.indexOf(':root.egd-design-virtual'))
  assert.equal((terminalHtml.match(/egd-design-quiet-empty/g) || []).length, 1)
  // status lines that carry failures are other elements and are not mentioned
  assert.doesNotMatch(blocks[0][0], /status-overlay|terminal-operation-status/)
})

test('off is the base: stylesheet and terminal.html minus this flag\'s blocks are byte-identical to the base', { skip: skipReason ?? false }, () => {
  const strip = text => quietBlocks(text).reduceRight((out, b) => out.slice(0, b.index) + out.slice(b.index + b[0].length), text)
  // Round n (Main): other default-off flags keep their own EGD-FLAG blocks too; with every flag block removed on both sides, the rest is the base.
  const allBlocks = /^[ \t]*(?:\/\*|<!--) EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) (?:\*\/|-->)\n[\s\S]*?^[ \t]*(?:\/\*|<!--) EGD-FLAG-END \1 (?:\*\/|-->)\n?/gm
  // Round n: marked V9 design blocks (canonical look, after v8) are not this flag's business either; each goes with the blank line before it (same pattern as egdesk-design-v8.test.mjs).
  // Lane TERM: the frame page's V9 block is indented inside <style>, so leading spaces are allowed.
  const v9Blocks = /\n[ \t]*\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n/g
  const norm = text => text.replace(/\n{3,}/g, '\n\n')
  const stripAll = text => norm(strip(text).replace(allBlocks, '').replace(v9Blocks, ''))
  assert.equal(stripAll(css), norm(baseFile('overlay/CSS/eg-desk-surface.uc.css').replace(allBlocks, '')))
  assert.equal(
    stripAll(terminalHtml),
    norm(baseFile('overlay/resources/terminal.html').replace(allBlocks, '').replace('<title>EG-Desk Terminal</title>', '<title>EG-Desk 터미널</title>')),
  )
})

// ---- screen wiring ----
const fnSource = (text, name) => {
  const start = text.indexOf(`function ${name}(`); assert.ok(start > 0, name)
  let depth = 0, i = text.indexOf('{', text.indexOf(')', start))
  for (; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && --depth === 0) break }
  return text.slice(start, i + 1)
}
test('screen: capability off or missing touches nothing; on adds the class and re-marks terminal windows once; later off removes it', () => {
  const calls = []; const root = fakeRoot()
  const cards = [{ _quietEmptySync: () => calls.push('sync') }, {}]
  const document = { documentElement: root, querySelectorAll: sel => { calls.push(sel); return cards } }
  const field = new Function('QuietEmpty', 'document', `${fnSource(surface, 'bridgeQuietEmptyField')}; return bridgeQuietEmptyField`)(Q, document)
  for (const state of [undefined, null, {}, { capabilities: {} }, { capabilities: { designQuietEmpty: false } }, { capabilities: { designQuietEmpty: 'on' } }])
    assert.deepEqual(field(state), { quietEmptyUi: false })
  assert.deepEqual([root.writes, calls], [[], []])
  assert.deepEqual(field({ capabilities: { designQuietEmpty: true } }), { quietEmptyUi: true })
  assert.deepEqual(field({ capabilities: { designQuietEmpty: true } }), { quietEmptyUi: true })
  assert.deepEqual(calls, ['.egd-terminal-card', 'sync'], 'a capability that arrives late re-marks once')
  assert.deepEqual(field({ capabilities: {} }), { quietEmptyUi: false })
  assert.deepEqual(root.writes, [['add', 'egd-design-quiet-empty'], ['remove', 'egd-design-quiet-empty']])
  // a missing module (import failed) is harmless
  const bare = new Function('QuietEmpty', 'document', `${fnSource(surface, 'bridgeQuietEmptyField')}; return bridgeQuietEmptyField`)(null, document)
  assert.deepEqual(bare({ capabilities: { designQuietEmpty: true } }), { quietEmptyUi: true })
})

test('screen: both state reads pass through the field; the opener mark and the terminal sync are guarded for cut-out harnesses', () => {
  assert.equal((surface.match(/\.\.\.bridgeQuietEmptyField\(bridgeState\),/g) || []).length, 2)
  assert.match(surface, /if \(typeof QuietEmpty !== 'undefined' && QuietEmpty\) \{\n\s+const opener = actions\.querySelector\('\[data-testid="chat-procedures"\]'\);\n\s+if \(opener\) QuietEmpty\.markEmpty\(opener, QuietEmpty\.proceduresEmpty\(typeof quietEmptyProcedureCount === 'undefined' \? null : quietEmptyProcedureCount\), codex\.quietEmptyUi === true\);/)
  assert.match(terminalZone, /try \{ state\.quietEmpty\?\.syncTerminal\?\.\(\{ sessionEl: sessionText, everConnected, frameDocument: \(\) => termBrowser\.contentDocument \}\); \} catch \{\}/)
  // one guarded call at the end of the window's message handler (harnesses that cut the handler out do not define it)
  assert.match(terminalZone, /\n      if \(typeof syncQuietEmpty === 'function'\) syncQuietEmpty\(\);[^\n]*\n    \};\n    window\.addEventListener\('message', onTerminalReady\);/)
  assert.equal((terminalZone.match(/addEventListener\('message'/g) || []).length, 1)
  // declared before the first function that reads them (no temporal dead zone)
  assert.ok(surface.indexOf('let QuietEmpty = null;') < surface.indexOf('function bridgeQuietEmptyField('))
  assert.ok(surface.indexOf('let quietEmptyProcedureCount = null;') < surface.indexOf('quietEmptyProcedureCount = list.length;'))
})

test('procedure flag on/off: the opener exists only with capabilities.browserProcedures; the mark is put on the opener only', () => {
  assert.match(surface, /if \(codex\.proceduresUi === true && !existing\) \{/)
  assert.match(surface, /\} else if \(codex\.proceduresUi !== true && existing\) existing\.remove\(\);/)
  const opener = fakeNode('절차')
  Q.markEmpty(opener, Q.proceduresEmpty(null), false); assert.deepEqual(opener.writes, [])
  assert.equal(Q.markEmpty(opener, Q.proceduresEmpty(0), true), true)
  assert.equal(Q.markEmpty(opener, Q.proceduresEmpty(2), true), false)
  assert.equal('data-egd-empty' in opener.attrs, false)
})

test('bridge: the key sits behind its own condition and is absent unless the flag is exactly "on"', () => {
  const line = bridge.split('\n').map(l => l.trim()).find(l => l.includes('designQuietEmpty'))
  assert.equal(line, "...(process.env.EGDESK_DESIGN_QUIET_EMPTY === 'on' ? { designQuietEmpty: true } : {}),")
  const keys = value => { const process = { env: value === undefined ? {} : { EGDESK_DESIGN_QUIET_EMPTY: value } }; return Object.keys(eval(`({ ${line} })`)) }
  for (const value of [undefined, '', 'off', '1', 'true', 'ON']) assert.deepEqual(keys(value), [], String(value))
  assert.deepEqual(keys('on'), ['designQuietEmpty'])
  assert.match(read('helper/egdesk-real-engine-check.mjs'), /'EGDESK_DESIGN_QUIET_EMPTY', \/\//)
})

test('no new words: the module holds only the two existing texts it compares against', () => {
  const korean = [...read('overlay/resources/EGDeskQuietEmpty.sys.mjs').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n').matchAll(/'([^']*[가-힣][^']*)'/g)].map(m => m[1])
  assert.deepEqual([...new Set(korean)].sort(), ['세션 없음', '연결 준비 중'].sort())
})
