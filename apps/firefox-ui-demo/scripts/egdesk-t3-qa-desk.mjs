// Start this with a private TMPDIR and leave stdin open. Send one JSON object
// per line with action "inspect", "capture" or "shutdown". Only PNGs requested
// by the caller remain under TMPDIR after a clean exit.
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { bootRealTwoProcessStack } from './egdesk-real-firefox-bridge.support.mjs'

function readyInfo({ bridge, firefox, bridgePort, profileId, dataDir, bootState, modulesCheck }) {
  const { health } = bridge
  if (!health.ok || health.port !== bridgePort || health.process?.pid !== bridge.pid ||
      !health.ontology?.ready || health.ontology.profileId !== profileId || !health.deskTools ||
      bridge.baseUrl !== 'http://127.0.0.1:' + bridgePort || bootState.bridgePortPref !== bridgePort ||
      modulesCheck.explicitPort !== bridgePort || !bootState.sseReady?.sourceReady ||
      !bootState.hasDeskTools || !bootState.hasCanvasLayer || modulesCheck.initialBrowserFocus ||
      modulesCheck.remainingCards !== 0) throw new Error('Fixture readiness check failed')
  return {
    bridgeUrl: bridge.baseUrl, bridgePort, appServerPort: bridge.appServerPort,
    dataDir, profile: firefox.profile, profileId,
    bridgePid: bridge.pid, firefoxPid: firefox.pid,
    status: { sseReady: true, deskReady: true, ontologyReady: true, viewport: modulesCheck.viewportRect },
  }
}

// Executes only this fixed function in browser chrome. Never accept a script,
// URL, selector or output filename from the controlling client.
async function inspectDesk(bridgePort) {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const egd = window.__egdesk
  const layer = document.getElementById('egd-canvas-layer')
  const browsers = Array.from(window.gBrowser.browsers)
  const cards = Array.from(layer.querySelectorAll(':scope > .egd-canvas-card, :scope > .egd-canvas-shape'))
  const productViews = new Map()
  for (const card of cards) {
    if (!card.matches('.egd-ontology-card')) continue
    const view = card._ontologyProductFocus?.()
    const panel = card.querySelector('[data-testid="ontology-visual-graph"][data-product-view="true"]')
    if (!view || !panel || panel.dataset.selectedNodeId !== view.subjectId ||
        panel.dataset.searchActive !== 'false' || card.hidden || card.inert || card._ontologyReloading) {
      throw new Error('Outside the public product map')
    }
    productViews.set(card, view)
  }
  if (document.documentURI !== 'chrome://browser/content/browser.xhtml' ||
      Services.prefs.getIntPref('egdesk.bridge.port', 0) !== bridgePort ||
      !egd.browserAgentTools.rootSseReady()?.sourceReady || egd.state.surface.initialBrowserFocus ||
      browsers.some(tab => !['about:blank', 'about:newtab'].includes(tab.currentURI?.spec)) ||
      cards.some(card => !productViews.has(card) && !card.matches('.egd-widget-card, .egd-memo-card, .egd-visual-brief-card, .egd-canvas-shape'))) {
    throw new Error('Outside the isolated QA desk')
  }
  return {
    zoom: egd.state.zoom, count: cards.length,
    cards: cards.slice(0, 50).map(card => {
      const { x, y, width, height } = card.getBoundingClientRect()
      if (productViews.has(card)) return { id: card.id, ontology: productViews.get(card), rect: { x, y, width, height } }
      const title = card.querySelector('.egd-widget-card-title, .egd-desk-window-title, .egd-memo-title')
      const body = card.querySelector('.egd-widget-card-body, .egd-memo-card-body, .egd-visual-brief-card-body, .egd-canvas-shape-label-text')
      const memo = card.matches('.egd-memo-card') ? body?.querySelector('textarea') : null
      return {
        id: card.id, widgetType: card.dataset.widgetType, variant: card.dataset.widgetVariant,
        title: title?.textContent?.trim().slice(0, 100) ?? '',
        text: (memo?.value ?? body?.innerText ?? body?.textContent ?? '').trim().slice(0, 300),
        rect: { x, y, width, height },
      }
    }),
  }
}

function saveScreenshot(dir, index, encoded) {
  const bytes = Buffer.from(encoded, 'base64')
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      fs.realpathSync.native(dir) !== dir) throw new Error('Invalid capture')
  const filename = 'desk-' + String(index).padStart(3, '0') + '.png'
  const file = path.join(dir, filename)
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  return { filename, path: file }
}

export async function serveQaDesk({
  input = process.stdin, output = process.stdout, events = process,
  boot = bootRealTwoProcessStack, timeoutMs = 30 * 60 * 1000,
} = {}) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const stop = reason => lifetime.abort(reason)
  const onInputError = () => stop('input_error')
  const onDisconnect = () => { if (!input.readableEnded) stop('eof') }
  const onOutputError = () => stop('output_error')
  const onChildExit = () => stop('child_exit')
  const onInterrupt = () => stop('signal')
  const signals = ['SIGINT', 'SIGHUP', 'SIGTERM']
  for (const name of signals) events.on(name, onInterrupt)
  input.on('close', onDisconnect)
  output.on('error', onOutputError)
  const lines = createInterface({ input, terminal: false, crlfDelay: Infinity, signal })
  lines.on('error', onInputError)
  const commands = lines[Symbol.asyncIterator]()
  // Preserve commands already in a pipe when its writer exits, but interrupt
  // a boot or a stuck Marionette operation if its controller goes away.
  let pending = 0
  lines.on('line', () => { pending++ })
  lines.once('close', () => { if (!pending) stop('eof') })
  const timer = setTimeout(() => stop('timeout'), timeoutMs)
  const emit = message => {
    if (output.writable && !output.destroyed) output.write(JSON.stringify(message) + '\n')
  }
  let stack, captureDir
  let captures = 0
  let failed = false
  try {
    stack = await boot({ resetCameraToUnity: true, signal })
    if (!signal.aborted) {
      stack.bridge.child.once('exit', onChildExit)
      stack.firefox.proc.once('exit', onChildExit)
      emit({ ok: true, event: 'ready', ...readyInfo(stack), timeoutMs })
    }
    const stopped = new Promise(resolve => {
      if (signal.aborted) resolve()
      else signal.addEventListener('abort', () => resolve(), { once: true })
    })
    while (!signal.aborted) {
      const { value, done } = await commands.next()
      if (done || signal.aborted) break
      pending--
      let request
      try { if (value.length <= 1024) request = JSON.parse(value) } catch {}
      if (!request || Object.keys(request).length !== 1 ||
          !['inspect', 'capture', 'shutdown'].includes(request.action)) {
        emit({ ok: false, error: 'invalid_request' })
        continue
      }
      const event = request.action
      if (event === 'shutdown') {
        stop('request')
        break
      }
      const deadline = setTimeout(() => stop('command_timeout'), 25000)
      try {
        const state = await Promise.race([stack.firefox.callChrome(inspectDesk, stack.bridgePort), stopped])
        if (signal.aborted) break
        if (event === 'inspect') {
          emit({ ok: true, event, ...state })
        } else {
          const shot = await Promise.race([stack.firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false }), stopped])
          if (signal.aborted) break
          captureDir ??= createPrivateQaTempDirectory('egdesk-t3-captures-')
          emit({ ok: true, event, ...saveScreenshot(captureDir, ++captures, shot.value) })
        }
      } catch {
        if (!signal.aborted) emit({ ok: false, event, error: 'desk_unavailable' })
      } finally {
        clearTimeout(deadline)
      }
    }
    stop('eof')
  } catch {
    // Never put child stderr, stack traces, a session token or screenshot bytes
    // on the JSON channel, even when booting fails.
    if (!signal.aborted) stop(stack ? 'desk_error' : 'startup_error')
  } finally {
    clearTimeout(timer)
    lines.close()
    input.off('close', onDisconnect)
    stack?.bridge.child.off('exit', onChildExit)
    stack?.firefox.proc.off('exit', onChildExit)
    try { await stack?.teardown() } catch { failed = true }
    const ok = !failed && ['eof', 'request', 'signal'].includes(signal.reason)
    const result = { ok, event: 'shutdown', reason: failed ? 'cleanup_error' : signal.reason }
    if (output.writable && !output.destroyed) {
      await new Promise(resolve => output.write(JSON.stringify(result) + '\n', resolve))
    }
    for (const name of signals) events.off(name, onInterrupt)
    output.off('error', onOutputError)
    failed = !ok
  }
  return failed ? 1 : 0
}

if (import.meta.main) process.exitCode = await serveQaDesk()
