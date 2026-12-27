// The bridge of the reminder tests (flag EGDESK_AGENT_REMINDERS) and a page for them without a browser. Every name and sentence is invented.
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { multiRig, temporary } from '../helper/egdesk-agent-multi.support.mjs'
import { createAgentReminderHttpHandler } from '../helper/egdesk-agent-reminder-http.mjs'
import { createAgentReminderService } from '../helper/egdesk-agent-reminders.mjs'
import { openWorkflowStore } from '../helper/egdesk-workflow-store.mjs'

/** The real service behind its real routes on a port of this machine. The clock moves only when told to; `heard` holds the events as the screen reads them. */
export async function openReminderBridge(t, { now, onEvent = () => {} }) {
  const rig = await multiRig(t), store = openWorkflowStore({ directory: path.join(await temporary(t, 'reminders'), 'store') }), heard = [], calls = []
  let at = now, timer = null, port = 0
  const service = createAgentReminderService({
    store: () => store.reminders, chat: rig.chat, chatStore: () => rig.store, profiles: () => rig.profiles, projectState: args => rig.files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
    broadcast(event) { heard.push(JSON.parse(JSON.stringify({ v: 2, provider: 'codex', ...event, ts: at }))); onEvent(heard.at(-1)) }, now: () => at, setTimer: (run, delay) => (timer = { run, at: at + delay }), clearTimer: () => { timer = null }, log() {},
  })
  const handle = createAgentReminderHttpHandler({ service, port: () => port })
  const server = http.createServer(async (req, res) => { if (!await handle(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.statusCode = 404; res.end('{}') } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await service.close(); store.close() })
  await service.start()
  return {
    rig, heard, calls, clock: () => at,
    /** As the screen's fetchJson: the body, or an error with the code. */
    async ask(method, pathname, body) {
      calls.push(`${method} ${pathname}`)
      const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }), answer = await res.json()
      if (!res.ok) throw Object.assign(new Error(answer.error), { status: res.status, code: answer.code })
      return answer
    },
    async until(time) { while (timer && timer.at <= time) { const { run } = timer; at = Math.max(at, timer.at); timer = null; await run() } at = time },
  }
}

// ---- a page, as small as the screen's own el() and the views need it

const kebab = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
const escaped = words => words.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
/** `a.b[c="d"]:not([e]), .f > .g .h` as far as the surface asks for: names, classes, ids, attributes, :not(), :is() and the way down. */
function one(node, part) {
  const pieces = part.match(/:(?:not|is)\((?:[^()]|\([^()]*\))*\)|\[[^\]]+\]|[.#]?[\w-]+|\*/g)
  assert.equal(pieces?.join(''), part, `a selector this page does not read: ${part}`)
  return pieces.every(piece => {
    if (piece === '*') return true
    if (piece[0] === '.') return node.classList.contains(piece.slice(1))
    if (piece[0] === '#') return node.getAttribute('id') === piece.slice(1)
    if (piece[0] === ':') { const list = piece.slice(piece.indexOf('(') + 1, -1); return node.matches(list) === piece.startsWith(':is') }
    if (piece[0] !== '[') return node.tagName === piece.toUpperCase()
    const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(piece)
    return value === undefined ? node.getAttribute(name) !== null : node.getAttribute(name) === value
  })
}
const split = (list, mark) => { const out = ['']; let depth = 0; for (const ch of list) { if ('(['.includes(ch)) depth += 1; if (')]'.includes(ch)) depth -= 1; if (ch === mark && !depth) out.push(''); else out[out.length - 1] += ch } return out.map(part => part.trim()).filter(Boolean) }
function fits(node, steps) {
  const own = steps.at(-1), up = steps.slice(0, -1)
  if (!one(node, own)) return false
  if (!up.length) return true
  if (up.at(-1) === '>') return node.parentElement !== null && fits(node.parentElement, up.slice(0, -1))
  for (let at = node.parentElement; at; at = at.parentElement) if (fits(at, up)) return true
  return false
}

export function paperPage() {
  const document = { activeElement: null, focused: [] }
  class Node {
    constructor() { this.parentElement = null }
    get parentNode() { return this.parentElement }
    get isConnected() { return this === document.documentElement || Boolean(this.parentElement?.isConnected) }
    remove() {
      const up = this.parentElement
      if (!up) return
      if (this.contains?.(document.activeElement)) document.activeElement = document.body // as a page does
      up.childNodes.splice(up.childNodes.indexOf(this), 1)
      this.parentElement = null
    }
    after(node) { this.parentElement.insertBefore(node, this.parentElement.childNodes[this.parentElement.childNodes.indexOf(this) + 1] ?? null) }
    get nextElementSibling() { const row = this.parentElement?.children ?? []; return row[row.indexOf(this) + 1] ?? null }
  }
  class Text extends Node { constructor(words) { super(); this.textContent = words } get html() { return escaped(this.textContent) } }
  class Element extends Node {
    constructor(tag) {
      super()
      const self = this, names = () => (self.getAttribute('class') ?? '').split(/\s+/).filter(Boolean), keep = list => (list.length ? self.setAttribute('class', list.join(' ')) : self.removeAttribute('class'))
      Object.assign(this, { tagName: tag.toUpperCase(), childNodes: [], attributes: new Map(), style: {}, listeners: [], value: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0, offsetTop: 0, offsetParent: null })
      this.classList = { contains: name => names().includes(name), add: (...more) => keep([...new Set([...names(), ...more])]), remove: (...less) => keep(names().filter(name => !less.includes(name))),
        toggle(name, on = !names().includes(name)) { this[on ? 'add' : 'remove'](name); return on } }
      this.dataset = new Proxy({}, { get: (_, name) => (typeof name === 'string' ? self.getAttribute(`data-${kebab(name)}`) ?? undefined : undefined), set: (_, name, value) => { self.setAttribute(`data-${kebab(name)}`, value); return true } })
    }
    set innerHTML(_) { assert.fail('words are put in as text') }
    set outerHTML(_) { assert.fail('words are put in as text') }
    insertAdjacentHTML() { assert.fail('words are put in as text') }
    setAttribute(name, value) { assert.doesNotMatch(name, /^on/i, 'no code in an attribute'); this.attributes.set(name, String(value)) }
    getAttribute(name) { return this.attributes.get(name) ?? null }
    removeAttribute(name) { this.attributes.delete(name) }
    get className() { return this.getAttribute('class') ?? '' }
    set className(value) { this.setAttribute('class', value) }
    get id() { return this.getAttribute('id') ?? '' }
    get disabled() { return this.getAttribute('disabled') !== null }
    get children() { return this.childNodes.filter(node => node instanceof Element) }
    get firstChild() { return this.childNodes[0] ?? null }
    get lastChild() { return this.childNodes.at(-1) ?? null }
    get textContent() { return this.childNodes.map(node => node.textContent).join('') }
    set textContent(words) { this.replaceChildren(...(words === '' ? [] : [String(words)])) }
    insertBefore(node, before) {
      const child = typeof node === 'string' ? new Text(node) : node
      assert.ok(child instanceof Node, `${this.tagName} was given ${String(child)}`)
      child.remove()
      const at = before ? this.childNodes.indexOf(before) : this.childNodes.length
      this.childNodes.splice(at, 0, child)
      child.parentElement = this
      return child
    }
    appendChild(node) { return this.insertBefore(node, null) }
    append(...nodes) { for (const node of nodes) this.appendChild(node) }
    prepend(...nodes) { for (const node of nodes.reverse()) this.insertBefore(node, this.firstChild) }
    replaceChildren(...nodes) { for (const node of [...this.childNodes]) node.remove(); this.append(...nodes) }
    contains(node) { for (let at = node; at; at = at.parentElement) if (at === this) return true; return false }
    matches(list) { return split(list, ',').some(way => fits(this, split(way.replace(/\s*>\s*/g, ' > '), ' '))) }
    closest(list) { for (let at = this; at; at = at.parentElement) if (at.matches(list)) return at; return null }
    querySelectorAll(list) { return this.children.flatMap(node => [...(node.matches(list) ? [node] : []), ...node.querySelectorAll(list)]) }
    querySelector(list) { return this.querySelectorAll(list)[0] ?? null }
    addEventListener(type, run) { this.listeners.push([type, run]) }
    removeEventListener(type, run) { this.listeners = this.listeners.filter(([name, other]) => name !== type || other !== run) }
    focus() { if (this.disabled || !this.isConnected) return; document.activeElement = this; document.focused.push(this) }
    setSelectionRange(start, end) { Object.assign(this, { selectionStart: start, selectionEnd: end }) }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 } }
    scrollIntoView() { assert.fail('nothing here moves the page') }
    get html() { return `<${this.tagName.toLowerCase()}${[...this.attributes].map(([name, value]) => ` ${name}="${escaped(value)}"`).join('')}>${this.childNodes.map(node => node.html).join('')}</>` }
  }
  Object.assign(document, { Element, createElement: tag => new Element(tag), createTextNode: words => new Text(words), documentElement: new Element('html'), body: new Element('body') })
  document.documentElement.append(document.body)
  document.activeElement = document.body
  document.querySelectorAll = list => document.documentElement.querySelectorAll(list)
  document.querySelector = list => document.documentElement.querySelector(list)
  document.getElementById = id => document.querySelector(`#${id}`)
  return document
}

/** An event on its way up, as the page sends it; a disabled button gets no press. Gives back what was done with it. */
export function send(node, type, more = {}) {
  const done = { prevented: false, stopped: false }
  if (type === 'click' && node.disabled) return done
  const event = { type, target: node, isComposing: false, keyCode: 0, button: 0, detail: 1, preventDefault() { done.prevented = true }, stopPropagation() { done.stopped = true }, ...more }
  for (let at = node; at && !done.stopped; at = at.parentElement) for (const [name, run] of [...(at.listeners ?? [])]) if (name === type) run({ ...event, currentTarget: at })
  return done
}
