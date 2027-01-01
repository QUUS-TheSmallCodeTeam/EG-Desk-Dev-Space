// Run with --artifacts NEW_DIRECTORY. Read commands on stdin and print PNG
// paths on stdout. Keep this process open between commands.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { clickableRegion, CONTROLS, hitMap, keystrokes, measureActions, targetSpacing, visibleControls } from './egdesk-agent-uiux-metrics.mjs'
import { bootRealTwoProcessStack } from './egdesk-real-firefox-bridge.support.mjs'
import { BLIND_DESKS, seedBlindDesk } from './egdesk-blind-desk-fixtures.mjs'
import { closedDesk, deskNow, keepDesk, whatChanged } from './egdesk-tryout-again.mjs'
import { createSpaceLog } from './egdesk-tryout-space.mjs'
import { readPlace, readShortcut, typeThrough } from './egdesk-tryout-steps.mjs'
import { readVersion } from './egdesk-tryout-version.mjs'

const kinds = { click: 'click', 'double-click': 'click', drag: 'drag', wheel: 'scroll', key: 'key', type: 'key' }
const names = {
  Backspace: '\uE003', Tab: '\uE004', Enter: '\uE007', Escape: '\uE00C', Space: '\uE00D',
  PageUp: '\uE00E', PageDown: '\uE00F', End: '\uE010', Home: '\uE011',
  Left: '\uE012', Up: '\uE013', Right: '\uE014', Down: '\uE015', Delete: '\uE017',
  Shift: '\uE008', Ctrl: '\uE009', Alt: '\uE00A', Meta: '\uE03D', Cmd: '\uE03D',
}
// 화면은 바뀐 것을 잠깐 모았다가 저장한다.
const SAVE_SETTLE_MS = 1800
const own = (obj, key) => Object.hasOwn(obj, key)
const nums = values => values.map(Number)

const goodSize = (width, height) => [width, height].every(Number.isInteger) && width >= 960 && width <= 1600 && height >= 640 && height <= 1200

export function readBlindDeskCommand(line) {
  const [raw, note] = line.trim().split(/\s+\|\s+(?=\{)/u, 2)
  const [action, ...args] = raw.trim().split(/\s+/u)
  const metadata = note === undefined ? {} : JSON.parse(note)
  if (!metadata || Array.isArray(metadata) || typeof metadata !== 'object') throw new Error('동작 기록은 JSON 객체여야 합니다.')
  const allowed = action === 'look' ? ['actual', 'match', 'missed', 'back', 'kept', 'lost', 'returnSteps', 'covered'] : ['expect', 'candidates', 'stuck']
  if (Object.keys(metadata).some(key => !allowed.includes(key)) ||
      own(metadata, 'match') && !['same', 'different', 'unknown'].includes(metadata.match) ||
      ['missed', 'back', 'covered'].some(key => own(metadata, key) && typeof metadata[key] !== 'boolean') ||
      ['actual', 'expect', 'stuck'].some(key => own(metadata, key) && metadata[key] !== null && typeof metadata[key] !== 'string') ||
      ['candidates', 'kept', 'lost'].some(key => own(metadata, key) &&
        (!Array.isArray(metadata[key]) || metadata[key].some(item => typeof item !== 'string'))) ||
      own(metadata, 'returnSteps') && (!Number.isInteger(metadata.returnSteps) || metadata.returnSteps < 0)) {
    throw new Error('동작 기록의 항목을 확인하세요.')
  }
  if (action === 'start') {
    const [scene, w = '1440', h = '900'] = args
    const [width, height] = nums([w, h])
    if (args.length > 3 || !BLIND_DESKS.includes(scene) || !goodSize(width, height)) throw new Error('시작 상태와 화면 크기를 확인하세요.')
    return { action, scene, width, height }
  }
  // 앞서 닫은 책상을 다음 날 아침에 켠 것처럼 연다. 크기를 적지 않으면 닫을 때의 크기다.
  if (action === 'again') {
    const [, quoted, w, h] = /^again\s+("(?:[^"\\]|\\.)*")(?:\s+(\d+)\s+(\d+))?$/u.exec(raw.trim()) ?? []
    const run = quoted && JSON.parse(quoted), [width, height] = w ? nums([w, h]) : [null, null]
    if (!run || !path.isAbsolute(run) || w && !goodSize(width, height)) throw new Error('닫은 책상의 폴더와 화면 크기를 확인하세요.')
    return { action, run, width, height }
  }
  if (['look', 'stop'].includes(action) && args.length === 0) return { action, metadata }
  if (action === 'type') {
    const body = raw.slice(action.length).trimStart()
    const value = body.startsWith('"') ? JSON.parse(body) : body
    if (typeof value !== 'string' || !value || [...value].length > 1024) throw new Error('입력할 문장을 확인하세요.')
    return { action, value, metadata }
  }
  if (action === 'key' && args.length === 1) {
    const keys = args[0].split('+').map(name => own(names, name) ? names[name] : ([...name].length === 1 ? name : null))
    if (keys.some(key => key == null) || keys.length > 5) throw new Error('누를 키를 확인하세요.')
    return { action, keys, name: args[0], metadata }
  }
  const count = { click: 2, 'double-click': 2, drag: 4, wheel: 4 }[action]
  const values = nums(args)
  if (count && values.length === count && values.every(n => Number.isInteger(n) && Math.abs(n) <= 4000)) {
    return { action, values, metadata }
  }
  throw new Error('명령과 인자를 확인하세요.')
}

const move = (x, y, duration = 0) => ({ type: 'pointerMove', origin: 'viewport', x, y, duration })
const down = { type: 'pointerDown', button: 0 }
const up = { type: 'pointerUp', button: 0 }

export function blindDeskInput(command) {
  const { action, values = [] } = command
  const [x, y, a, b] = values
  if (action === 'wheel') return { type: 'wheel', id: 'wheel', actions: [
    { type: 'scroll', origin: 'viewport', x, y, deltaX: a, deltaY: b, duration: 120 },
  ] }
  if (action === 'type' || action === 'key') {
    const press = (type, value) => ({ type, value: value === '\n' ? names.Enter : value })
    const actions = action === 'type'
      ? [...command.value].flatMap(value => [press('keyDown', value), press('keyUp', value)])
      : [...command.keys.map(value => press('keyDown', value)), ...[...command.keys].reverse().map(value => press('keyUp', value))]
    return { type: 'key', id: 'keyboard', actions }
  }
  const actions = [move(x, y), down]
  if (action === 'drag') actions.push(move(a, b, 200))
  actions.push(up)
  if (action === 'double-click') actions.push(down, up)
  return { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }
}

function privateArtifacts(target) {
  const dir = path.resolve(target)
  if (!path.isAbsolute(target) || fs.realpathSync.native(path.dirname(dir)) !== path.dirname(dir)) {
    throw new Error('실제 폴더 아래에 새 절대 경로를 지정하세요.')
  }
  fs.mkdirSync(dir, { mode: 0o700 })
  for (const name of ['screens', 'observations']) fs.mkdirSync(path.join(dir, name), { mode: 0o700 })
  return dir
}

function readScale() {
  const { innerWidth: vw, innerHeight: vh } = window
  const { zoom, pan } = window.__egdesk.state
  return { vw, vh, zoom, pan: { x: pan.x, y: pan.y },
    browserZoom: window.browsingContext?.fullZoom ?? window.docShell?.browsingContext?.fullZoom ?? null }
}

function focusedControl() {
  const input = document.activeElement?.closest('input, textarea, [contenteditable], button')
  if (!input) return null
  const { x, y, width: w, height: h } = input.getBoundingClientRect()
  return { x, y, w, h, target: input.getAttribute('aria-label') || input.localName }
}

async function waitForPaint() {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return true
}

// WebDriver가 뜨는 그림에는 글을 쓰는 자리를 알리는 커서가 빠진다. 사람이 보는 그대로 그 자리만 덧그린다. 커서가 없으면 null이다.
export async function drawCaret(png) {
  const input = document.activeElement
  if (!input?.matches('input, textarea, [contenteditable]')) return null
  const ratio = window.devicePixelRatio, field = input.getBoundingClientRect()
  const x = Math.floor(field.left * ratio), y = Math.floor(field.top * ratio)
  const w = Math.ceil(field.width * ratio), h = Math.ceil(field.height * ratio)
  if (!w || !h) return null
  const canvas = (width, height) => Object.assign(document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas'), { width, height })
  const paint = caret => {
    const context = canvas(w, h).getContext('2d')
    context.scale(ratio, ratio)
    context.drawWindow(window, x / ratio, y / ratio, w / ratio, h / ratio, 'white', caret ? context.DRAWWINDOW_DRAW_CARET : 0)
    return context.getImageData(0, 0, w, h)
  }
  // 커서는 깜빡인다. 켜진 때를 만날 때까지 한 번 깜빡일 동안만 다시 본다.
  for (let i = 0; i < 8; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 120))
    const without = new Uint32Array(paint(false).data.buffer), drawn = paint(true), pixels = new Uint32Array(drawn.data.buffer)
    let left = w, top = h, right = -1, bottom = -1
    for (let at = 0; at < pixels.length; at++) {
      if (pixels[at] === without[at]) continue
      const px = at % w, py = (at - px) / w
      left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py)
    }
    // 가는 세로줄이 아니면 그사이 움직인 다른 것이다.
    if (right < 0 || right - left >= 6 * ratio || bottom - top < 6 * ratio) continue
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), byte => byte.charCodeAt(0))]))
    const whole = canvas(image.width, image.height), context = whole.getContext('2d')
    context.drawImage(image, 0, 0)
    context.putImageData(drawn, x, y, left, top, right - left + 1, bottom - top + 1)
    return whole.toDataURL('image/png').split(',')[1]
  }
  return null
}

export async function serveBlindDesk({ input = process.stdin, output = process.stdout, errors = process.stderr,
  events = process, artifacts, boot = bootRealTwoProcessStack, seed = seedBlindDesk, oneMinuteLoad = () => os.loadavg()[0], version = readVersion,
  switches = [], timeoutMs = 30 * 60 * 1000 } = {}) {
  const controller = new AbortController()
  const { signal } = controller
  const interrupt = () => controller.abort('interrupted')
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const name of signals) events.on(name, interrupt)
  input.on('error', interrupt)
  output.on('error', interrupt)
  const timer = setTimeout(interrupt, timeoutMs)
  const lines = createInterface({ input, terminal: false, crlfDelay: Infinity, signal })
  let stack, stopFixture, midway, about, ended = false, dir, scene, lastShot, imageIndex = 0, seq = 0
  let device = 'mouse'
  const records = [], space = createSpaceLog()
  const write = file => new Promise((resolve, reject) => output.write(file + '\n', error => error ? reject(error) : resolve()))
  const evidence = (file, content) => fs.writeFileSync(path.join(dir, 'observations', file), content, { mode: 0o600 })
  // 과제가 끝난 뒤 저장본을 성공 기준과 대조할 수 있게 한다. 화면을 쓰는 쪽에는 알리지 않는다.
  const keepSavedDesk = async file => {
    const origin = stack.bridge?.baseUrl
    if (!origin) return
    let saved = null
    try {
      await sleep(SAVE_SETTLE_MS)
      const reply = await fetch(origin + '/v1/desk/current', {
        headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }, redirect: 'error', signal: AbortSignal.timeout(3000),
      })
      if (reply.ok) saved = (await reply.json()).state
    } catch { /* 저장본을 못 읽으면 null로 남겨 "못 잼"으로 판정하게 한다. */ }
    evidence(file, JSON.stringify(saved, null, 2) + '\n')
  }
  const log = () => evidence('actions.jsonl', records.map(row => JSON.stringify(row)).join('\n') + (records.length ? '\n' : ''))
  const snap = async () => {
    await stack.firefox.callChrome(waitForPaint)
    const { value } = await stack.firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false })
    const png = Buffer.from(await stack.firefox.callChrome(drawCaret, value) ?? value, 'base64')
    if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('그림을 받지 못했습니다.')
    const file = path.join(dir, 'screens', String(++imageIndex).padStart(3, '0') + '.png')
    fs.writeFileSync(file, png, { mode: 0o600, flag: 'wx' })
    await space.look(stack.firefox, path.basename(file))
    return file
  }
  const observe = async command => {
    const f = stack.firefox
    const { pan, ...scale } = await f.callChrome(readScale)
    const row = { screen: scene, task: scene, agent: 'blind', run: 1, ...scale,
      seq: ++seq, kind: kinds[command.action], target: null,
      x: null, y: null, w: null, h: null, keys: 0, hand: 0, nearBox: null, nearCenter: null,
      candidates: null, expect: null, actual: null, match: null, missed: null, back: null, ...command.metadata }
    if (row.kind === 'key') {
      Object.assign(row, await f.callChrome(focusedControl))
      row.keys = command.keys?.length ?? keystrokes(command.value)
      row.hand = Number(device !== 'keyboard')
      device = 'keyboard'
      if (command.action === 'type') row.input = 'webdriver-text'
      else row.shortcut = await f.callChrome(readShortcut, command.name)
    } else {
      row.hand = Number(device !== 'mouse')
      device = 'mouse'
    }
    if (command.values) {
      const [x, y, a, b] = command.values
      const points = command.action === 'drag' ? [[x, y], [a, b]] : [[x, y]]
      if (points.some(([px, py]) => px < 0 || py < 0 || px >= row.vw || py >= row.vh)) throw new Error('그림 안의 좌표를 지정하세요.')
      if (row.kind === 'click' || row.kind === 'drag') {
        Object.assign(row, { atX: x, atY: y, visible: await f.callChrome(visibleControls, CONTROLS) })
        const measured = await f.callChrome(hitMap, null, { x, y }, CONTROLS)
        const box = clickableRegion(measured)?.box
        const neighbors = measured?.neighbors?.map(mask => clickableRegion(mask)?.box ?? null)
        if (box) Object.assign(row, box, targetSpacing(box, neighbors), { target: measured.label })
        if (row.kind === 'drag') Object.assign(row, { toX: a, toY: b })
      }
      if (row.kind === 'scroll') Object.assign(row, { deltaX: a, deltaY: b })
    }
    const perform = async part => {
      try { await f.send('WebDriver:PerformActions', { actions: [blindDeskInput(part)] }) }
      finally { await f.send('WebDriver:ReleaseActions', {}) }
    }
    // 끼어드는 책상에서는 첫 문장을 반쯤 쳤을 때 한 번 끼어든다. 커서가 없으면 쓰던 글도 없으니 다음 문장을 기다린다.
    if (midway && command.action === 'type' && [...command.value].length > 1 && (await f.callChrome(readPlace)).field) {
      const cut = midway
      midway = null
      row.cut = await typeThrough(command.value, cut, { type: value => perform({ action: 'type', value }), place: () => f.callChrome(readPlace) })
    } else await perform(command)
    if (command.action === 'double-click') row.clicks = 2
    if (command.action === 'wheel' && pan) {
      await f.callChrome(waitForPaint)
      const next = await f.callChrome(readScale)
      if (Math.abs(next.zoom - scale.zoom) > 0.001) row.kind = 'zoom'
      else if (Math.hypot(next.pan.x - pan.x, next.pan.y - pan.y) > 0.5) row.kind = 'pan'
    }
    return row
  }
  let exitCode = 0
  try {
    for await (const line of lines) {
      if (signal.aborted || !line.trim()) continue
      let command
      try { command = line.length <= 8192 ? readBlindDeskCommand(line) : null }
      catch { errors.write('명령과 인자를 확인하세요.\n'); continue }
      if (!command) { errors.write('명령이 너무 깁니다.\n'); continue }
      const opening = ['start', 'again'].includes(command.action)
      if (!stack && !opening) { errors.write('start로 책상을 여세요.\n'); continue }
      if (opening) {
        if (stack) { errors.write('책상이 이미 열려 있습니다.\n'); continue }
        let closed = null
        try { closed = command.run ? closedDesk(command.run) : null }
        catch (error) { errors.write(error.message + '\n'); break }
        scene = closed?.scene ?? command.scene
        const size = { width: command.width ?? closed.width, height: command.height ?? closed.height }
        // 어제 켜 둔 화면 스위치는 다시 적지 않아도 그대로 켠다.
        const on = switches.length ? switches : closed?.switches ?? []
        dir = privateArtifacts(artifacts)
        // 바쁜 컴퓨터라고 열기를 거절하지 않는다. 얼마나 바빴는지 남겨 결과를 읽는 쪽이 판단한다.
        evidence('run.json', JSON.stringify({ scene, ...size, ...(closed && { again: command.run }), load: oneMinuteLoad(), version: version(), ...(on.length ? { switches: on } : {}) }) + '\n')
        stopFixture = closed?.stop
        const fixtureAccount = scene === 'boards' || scene === 'interrupted'
        stack = await boot({ ...size, resetCameraToUnity: !closed, entry: 'project', signal, switches: on, closed, fixtureAccount })
        stack.firefox.proc?.once('exit', interrupt)
        stack.bridge?.child?.once('exit', interrupt)
        const seeded = closed ?? await seed(stack, scene, size.width, size.height)
        stopFixture = seeded.stop
        midway = seeded.midway ?? null
        about = { scene, ...size, switches: on, web: seeded.web ?? null }
        await keepSavedDesk('desk-start.json')
        // 닫을 때 놓여 있던 것이 다시 켠 화면에도 그대로 있는지 저절로 적는다.
        if (closed) evidence('again.json', JSON.stringify(whatChanged(closed.saved, await stack.firefox.callChrome(deskNow).catch(() => null)), null, 2) + '\n')
      }
      let row
      if (own(kinds, command.action)) row = await observe(command)
      const file = await snap()
      const interrupted = more => records.push({ screen: scene, task: scene, agent: 'blind', run: 1, seq: ++seq, kind: 'interrupt', ...more, shot: path.basename(file) })
      if (row) {
        const { cut, ...step } = row
        records.push({ ...step, shot: lastShot, afterShot: path.basename(file) })
        if (cut) interrupted(cut)
      }
      lastShot = path.basename(file)
      if (command.action === 'look') {
        const { kept, lost, returnSteps, covered, ...outcome } = command.metadata
        const lastAction = records.findLast(item => item.kind !== 'interrupt')
        if (lastAction) Object.assign(lastAction, outcome)
        if ([kept, lost, returnSteps, covered].some(value => value !== undefined)) interrupted({ kept, lost, returnSteps, covered })
      }
      log()
      await write(file)
      if (command.action === 'stop') {
        await keepSavedDesk('desk-end.json')
        ended = true
        break
      }
    }
  } catch (error) {
    if (dir) evidence('failure.json', JSON.stringify({ message: error.message }) + '\n')
    errors.write('책상에서 명령을 마치지 못했습니다.\n')
    exitCode = 1
  } finally {
    lines.close()
    clearTimeout(timer)
    for (const name of signals) events.off(name, interrupt)
    input.off('error', interrupt)
    output.off('error', interrupt)
    stack?.firefox.proc?.off('exit', interrupt)
    stack?.bridge?.child?.off('exit', interrupt)
    try {
      if (dir) {
        const measured = records.length ? measureActions(records) : null
        evidence('metrics.json', JSON.stringify(measured, null, 2) + '\n')
        evidence('space.json', JSON.stringify(space.result(), null, 2) + '\n')
      }
    } finally {
      try { await stopFixture?.() }
      finally { await stack?.teardown(ended ? at => keepDesk(dir, at, about) : undefined) }
    }
  }
  return dir ? exitCode : 1
}

if (import.meta.main) {
  const [option, artifacts, ...rest] = process.argv.slice(2)
  // 화면 스위치는 적어 준 이름만 켠다. 사람이 매일 보는 화면으로 써 보려면 그 사람이 켜 둔 이름을 적는다.
  const switches = (process.env.EGDESK_TRY_SWITCHES ?? '').split(/[\s,]+/).filter(Boolean)
  if (option !== '--artifacts' || !artifacts || rest.length || !switches.every(name => /^EGDESK_[A-Z0-9_]+$/.test(name))) {
    process.stderr.write('egdesk-blind-desk.mjs --artifacts <새 절대 경로>. EGDESK_TRY_SWITCHES에는 켤 화면 스위치의 이름만 적습니다.\n')
    process.exitCode = 2
  } else {
    process.exitCode = await serveBlindDesk({ artifacts, switches })
  }
}
