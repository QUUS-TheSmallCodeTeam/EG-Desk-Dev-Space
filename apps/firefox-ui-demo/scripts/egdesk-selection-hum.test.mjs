import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Selection hum (pref egdesk.selectionHum, default off): while the selected card takes input that would otherwise move the board, or a locked card
// refuses input, its halo keeps blinking; it stops shortly after the last input event.
const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')

test('css: a small blink (8px to 10px, mostly colour) that loops while the class is on; reduced motion is left to the shared rule', () => {
  assert.match(css, /--egd-card-hum-ring: color-mix\(in srgb, var\(--egd-primary\) 50%, transparent\);/)
  assert.match(css, /--egd-card-hum-ring: Highlight;/, 'forced colours keep a visible ring')
  const frames = css.match(/@keyframes egd-card-hum \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(frames, /0%, 100% \{ box-shadow: 0 0 0 calc\(8px \/ var\(--egd-camera-zoom, 1\)\) var\(--egd-card-active-ring\)/)
  assert.match(frames, /50% \{ box-shadow: 0 0 0 calc\(10px \/ var\(--egd-camera-zoom, 1\)\) var\(--egd-card-hum-ring\)/)
  assert.match(css, /\.egd-canvas-card\.egd-card-hum:not\(\.egd-card-fullscreen\) \{ animation: egd-card-hum 450ms ease-in-out infinite; \}/)
  const firstMotion = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(firstMotion, /\[class\*="egd-"\]/, 'the first reduced-motion block is still the shared one')
  assert.doesNotMatch(firstMotion, /egd-card-hum/)
})

const humSource = () => {
  const m = js.match(/  const HUM_IDLE_MS = 350;\n[\s\S]*?\n  function humCard\(card\) \{[\s\S]*?\n  \}\n/)
  assert.ok(m, 'hum helper found')
  return m[0]
}

test('humCard: off by default; on, every input keeps it blinking and it stops HUM_IDLE_MS after the last one', () => {
  let pref = null
  let nextId = 0
  const timers = new Map()
  const cleared = []
  const fakeWindow = {
    setTimeout: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, ms }); return id },
    clearTimeout: (id) => { cleared.push(id); timers.delete(id) },
  }
  const make = new Function('readSurfacePref', 'window', `${humSource()}; return { humCard, selectionHumOn }`)
  const { humCard, selectionHumOn } = make(key => (key === 'egdesk.selectionHum' ? pref : null), fakeWindow)
  const classes = new Set(['egd-canvas-card'])
  const card = { isConnected: true, classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) } }
  assert.equal(selectionHumOn(), false)
  assert.equal(humCard(card), false, 'pref unset: nothing')
  pref = 'off'
  assert.equal(humCard(card), false)
  pref = 'on'
  assert.equal(humCard(card), true)
  assert.ok(classes.has('egd-card-hum'))
  const [first] = [...timers.keys()]
  assert.equal(timers.get(first).ms, 350)
  assert.equal(humCard(card), true, 'the next input event keeps it on')
  assert.deepEqual(cleared, [first], 'and pushes the stop out')
  assert.equal(timers.size, 1)
  const [last] = [...timers.values()]
  last.fn()
  assert.ok(!classes.has('egd-card-hum'), 'stops after the idle time')
  assert.equal(humCard({ ...card, isConnected: false }), false, 'a detached card never blinks')
  assert.equal(humCard({ ...card, classList: { contains: () => false, add() {}, remove() {} } }), false, 'only canvas cards blink')
})

test('wiring: every wheel into the selected card, every move of a drag inside it, and input on a locked page call the hum', () => {
  assert.ok(js.includes('state.humCard = humCard;'), 'exposed on state for harness-extracted callers')
  assert.ok(js.includes('    state.panCanvasByWheel = panCanvasByWheel;\n    installSelectionHum();'), 'wired once by the canvas setup, next to the wheel routing')
  assert.ok(!js.includes('try { installSelectionHum(); }'), 'not in the startup tail (only the zone installer runs there)')
  const install = js.match(/  function installSelectionHum\(\) \{[\s\S]*?\n  \}\n/)?.[0] || ''
  assert.ok(install.includes('state.humCard = humCard;') && install.includes("window.addEventListener('mousedown'"), 'nothing runs at definition time')
  assert.match(js, /if \(sessionEntityActive && shouldAllowActiveEntityScroll\(ev\.target\)\) \{\n\s+\/\/ selection hum[^\n]*\n\s+state\.humCard\?\.\(document\.getElementById\(wheelSession\.entityId\)\);\n\s+return false;/)
  assert.ok(!/sessionStarted/.test(js), 'no gesture-start gate: every wheel event of the scroll keeps it blinking')
  assert.ok(js.includes("shield.addEventListener('mousedown', () => { state.humCard?.(card); });"))
  assert.ok(js.includes("shield.addEventListener('mousemove', (event) => { if (event.buttons & 1) state.humCard?.(card); });"))
  assert.match(install, /ev\.button !== 0 \|\| ev\.shiftKey \|\| ev\.metaKey \|\| ev\.ctrlKey \|\| ev\.altKey \|\| state\.panModifier/, 'pan gestures with a modifier are not a capture')
  assert.match(install, /egdActiveTool === 'hand' \|\| !selectionHumOn\(\)/, 'the hand tool pans; flag off watches nothing')
  assert.match(install, /if \(!humDrag\.moved && Math\.hypot\(ev\.clientX - humDrag\.x, ev\.clientY - humDrag\.y\) < 6\) return;\n\s+humDrag\.moved = true;\n\s+humCard\(humDrag\.card\);/)
})
