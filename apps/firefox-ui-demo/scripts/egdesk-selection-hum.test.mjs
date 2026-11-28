import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Selection hum (pref egdesk.selectionHum, default off): the selected card's halo pulses when it takes a gesture that would otherwise move the
// board, or when a locked card refuses a click.
const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')

test('css: the hum pulses the active halo with tokens only; reduced motion is left to the shared rule', () => {
  assert.match(css, /--egd-card-hum-ring: color-mix\(in srgb, var\(--egd-primary\) 50%, transparent\);/)
  assert.match(css, /--egd-card-hum-ring: Highlight;/, 'forced colours keep a visible ring')
  const frames = css.match(/@keyframes egd-card-hum \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(frames, /0%, 100% \{ box-shadow: 0 0 0 calc\(8px \/ var\(--egd-camera-zoom, 1\)\) var\(--egd-card-active-ring\)/)
  assert.match(frames, /50% \{ box-shadow: 0 0 0 calc\(18px \/ var\(--egd-camera-zoom, 1\)\) var\(--egd-card-hum-ring\)/)
  assert.match(css, /\.egd-canvas-card\.egd-card-hum:not\(\.egd-card-fullscreen\) \{ animation: egd-card-hum 240ms ease-in-out 3; \}/)
  const firstMotion = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(firstMotion, /\[class\*="egd-"\]/, 'the first reduced-motion block is still the shared one')
  assert.doesNotMatch(firstMotion, /egd-card-hum/)
})

const humSource = () => {
  const m = js.match(/  const HUM_GAP_MS = 3000;\n[\s\S]*?\n  function humCard\(card, now = Date\.now\(\)\) \{[\s\S]*?\n  \}\n/)
  assert.ok(m, 'hum helper found')
  return m[0]
}

test('humCard: off by default, pulses once when on, at most once per 3 s per card', () => {
  let pref = null
  const timers = []
  const fakeWindow = { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length } }
  const make = new Function('readSurfacePref', 'window', `${humSource()}; return { humCard, selectionHumOn }`)
  const { humCard, selectionHumOn } = make(key => (key === 'egdesk.selectionHum' ? pref : null), fakeWindow)
  const listeners = []
  const classes = new Set(['egd-canvas-card'])
  const card = {
    isConnected: true, offsetWidth: 100,
    classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
    addEventListener: (type, fn) => listeners.push({ type, fn }),
  }
  assert.equal(selectionHumOn(), false)
  assert.equal(humCard(card, 10000), false, 'pref unset: nothing')
  pref = 'off'
  assert.equal(humCard(card, 10000), false)
  pref = 'on'
  assert.equal(humCard(card, 10000), true)
  assert.ok(classes.has('egd-card-hum'))
  assert.equal(listeners.at(-1).type, 'animationend')
  listeners.at(-1).fn()
  assert.ok(!classes.has('egd-card-hum'), 'animationend clears the class')
  assert.equal(humCard(card, 11000), false, 'within 3 s: no second pulse')
  assert.equal(humCard(card, 13000), true, 'after 3 s: pulses again')
  assert.ok(timers.some(t => t.ms === 1500), 'a fallback timer clears the class even without animationend')
  assert.equal(humCard({ ...card, isConnected: false }, 20000), false, 'a detached card never hums')
  const other = { ...card, classList: { contains: () => false, add() {}, remove() {} } }
  assert.equal(humCard(other, 30000), false, 'only canvas cards hum')
})

test('wiring: wheel gesture start into the selected card, a drag inside it, and a refused locked click call the hum', () => {
  assert.ok(js.includes('state.humCard = humCard;'), 'exposed on state for harness-extracted callers')
  assert.ok(js.includes('    state.panCanvasByWheel = panCanvasByWheel;\n    installSelectionHum();'), 'wired once by the canvas setup, next to the wheel routing')
  assert.ok(!js.includes('try { installSelectionHum(); }'), 'not in the startup tail (only the zone installer runs there)')
  const install = js.match(/  function installSelectionHum\(\) \{[\s\S]*?\n  \}\n/)?.[0] || ''
  assert.ok(install.includes('state.humCard = humCard;') && install.includes("window.addEventListener('mousedown'"), 'nothing runs at definition time')
  assert.match(js, /let sessionStarted = false;\n\s+if \(sessionExpired \|\| \(wheelSession\.nativeActive && !wheelSession\.owner\)\) \{\n\s+resolveWheelSessionOwner\(ev\.target\);\n\s+sessionStarted = true;/)
  assert.match(js, /if \(sessionEntityActive && shouldAllowActiveEntityScroll\(ev\.target\)\) \{\n\s+\/\/ selection hum[^\n]*\n\s+if \(sessionStarted\) state\.humCard\?\.\(document\.getElementById\(wheelSession\.entityId\)\);\n\s+return false;/)
  assert.ok(js.includes("shield.addEventListener('mousedown', () => { state.humCard?.(card); });"), 'a refused click on a locked page hums')
  const drag = js.match(/  let humDrag = null;\n[\s\S]*?window\.addEventListener\('mouseup', \(\) => \{ humDrag = null; \}, true\);/)?.[0] || ''
  assert.ok(drag, 'drag watcher present')
  assert.match(drag, /ev\.button !== 0 \|\| ev\.shiftKey \|\| ev\.metaKey \|\| ev\.ctrlKey \|\| ev\.altKey \|\| state\.panModifier/, 'pan gestures with a modifier are not a capture')
  assert.match(drag, /egdActiveTool === 'hand' \|\| !selectionHumOn\(\)/, 'the hand tool pans; flag off watches nothing')
  assert.match(drag, /target\.closest\('\.egd-card-body'\)/)
  assert.match(drag, /Math\.hypot\(ev\.clientX - humDrag\.x, ev\.clientY - humDrag\.y\) < 6/)
})
