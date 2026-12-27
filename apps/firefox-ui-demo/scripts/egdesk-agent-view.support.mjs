// Draws the view builders of the talk with an Agent without a browser: a stand-in for the screen's own el() (overlay/JS/eg-desk-surface.uc.js), as strict as it is, and the ways to look at what was drawn.
import assert from 'node:assert/strict'

/** The screen's el() takes null and undefined for nothing, words as a string and nodes. Anything else (false, a number, a list) breaks it there, so it breaks here. */
export function el(tag, props = {}, ...kids) {
  assert.equal(typeof tag, 'string')
  assert.ok(props && typeof props === 'object' && !Array.isArray(props))
  assert.equal(Object.hasOwn(props, 'innerHTML'), false, 'words are put in as text')
  for (const [name, value] of Object.entries(props.data ?? {})) assert.ok(['string', 'number', 'boolean'].includes(typeof value), `data-${name} would be written "${value}"`)
  const node = { tag, props, kids: [] }
  for (const kid of kids) {
    if (kid == null) continue
    assert.ok(typeof kid === 'string' || kid.tag, `${tag} was given ${JSON.stringify(kid)}`)
    node.kids.push(kid)
  }
  return node
}
export const icon = (name, className = '') => el('svg', { class: className, data: { icon: name } })

export const all = node => node && typeof node === 'object' ? [node, ...node.kids.flatMap(all)] : []
export const words = node => typeof node === 'string' ? node : node.kids.map(words).join('')
export const classes = node => String(node.props.class ?? '').split(/\s+/).filter(Boolean)
export const withClass = (root, name) => all(root).filter(node => classes(node).includes(name))
export const byTestId = (root, id) => all(root).filter(node => node.props.data?.testid === id)
export const buttons = root => all(root).filter(node => node.tag === 'button')
/** What a screen reader calls it. */
export const spoken = node => node.props['aria-label'] ?? words(node)

/** An event as the screen hands it on. `done` says what the builder did with it. */
export function event(more = {}) {
  const done = { prevented: false, stopped: false }
  return { done, isComposing: false, keyCode: 0, shiftKey: false, timeStamp: 0, preventDefault() { done.prevented = true }, stopPropagation() { done.stopped = true }, ...more }
}
export function press(node, more = {}) { const ev = event({ currentTarget: node, target: node, ...more }); node.props.onclick(ev); return ev }
/** A key in `root` while `at` (one of its buttons, or null) has the focus; `focused` is the button that got it. */
export function key(root, name, { at = null, ...more } = {}) {
  const list = buttons(root).filter(button => !button.props.disabled), result = { focused: null }
  const nodes = list.map(button => ({ button, focus() { result.focused = button } }))
  const ev = event({ key: name, ...more, currentTarget: { querySelectorAll: () => nodes, ownerDocument: { activeElement: nodes.find(node => node.button === at) ?? null } } })
  root.props.onkeydown(ev)
  return Object.assign(result, ev.done)
}

/** Everything to press is a button of its own, big enough for a finger, with a name, and none stands inside another. */
export function assertPressable(root, big = () => false) {
  for (const button of buttons(root)) {
    const name = spoken(button).trim()
    assert.equal(button.props.type, 'button', name)
    assert.match(name, /[가-힣A-Za-z0-9]/, 'a button without a name')
    assert.ok(big(button) || parseInt(button.props.style?.minWidth, 10) >= 24 && parseInt(button.props.style?.minHeight, 10) >= 24, `${name}: smaller than 24px`)
    assert.equal(all(button).filter(node => node.tag === 'button').length, 1, name)
  }
}
export const BROWSER_GLOBALS = /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch|localStorage|AbortController)\b/
export const codeOnly = source => source.replace(/\/\*[^]*?\*\/|\/\/.*/g, '')
