// Shared headless Firefox (Gecko) Marionette harness for isolated CSS/layout/focus tests.
// Launches a dedicated ephemeral Firefox instance with `-headless -no-remote -new-instance
// -profile <temp> -marionette` on dynamic port 0 (read from MarionetteActivePort), with external
// network access disabled, and shuts down only the spawned child PID on close.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const FORBIDDEN_PORTS = new Set([2828, 39218, 39219, 39228, 39229]);

const WEBDRIVER_KEYS = Object.freeze({
  Tab: '\uE004',
  Enter: '\uE007',
  Escape: '\uE00C',
  ArrowLeft: '\uE012',
  ArrowUp: '\uE013',
  ArrowRight: '\uE014',
  ArrowDown: '\uE015',
});

export function isGuardError(error) {
  if (!error) return false;
  if (error.code === 'EGUARD') return true;
  const msg = String(error.message || '');
  return msg.includes('GUARD_BLOCKED') || msg.includes('EGUARD');
}

export function findFirefoxBinary() {
  const candidate = process.env.EGDESK_FIREFOX_BIN
    || path.join(os.homedir(), 'Applications', 'Firefox.app', 'Contents', 'MacOS', 'firefox');
  if (!candidate) return null;
  try {
    return fs.existsSync(candidate) ? candidate : null;
  } catch (error) {
    if (isGuardError(error)) return null;
    throw error;
  }
}

export const headlessGeckoBinary = findFirefoxBinary();

export function geckoSkipReason(error) {
  if (isGuardError(error)) return 'child_process blocked by test guard (EGUARD)';
  if (error?.code === 'EGECKO_UNAVAILABLE') return error.message;
  return null;
}

function buildIsolatedUserJs() {
  const prefs = [
    ['marionette.port', 0],
    ['marionette.log.level', 'Fatal'],
    ['browser.startup.page', 0],
    ['browser.startup.homepage', 'about:blank'],
    ['browser.startup.homepage_override.mstone', 'ignore'],
    ['browser.shell.checkDefaultBrowser', false],
    ['browser.tabs.warnOnClose', false],
    ['browser.sessionstore.resume_from_crash', false],
    ['browser.newtabpage.enabled', false],
    ['browser.newtabpage.activity-stream.feeds.telemetry', false],
    ['browser.newtabpage.activity-stream.telemetry', false],
    ['app.update.enabled', false],
    ['app.update.auto', false],
    ['extensions.update.enabled', false],
    ['extensions.getAddons.cache.enabled', false],
    ['extensions.blocklist.enabled', false],
    ['toolkit.telemetry.enabled', false],
    ['toolkit.telemetry.unified', false],
    ['toolkit.telemetry.server', ''],
    ['datareporting.healthreport.uploadEnabled', false],
    ['datareporting.policy.dataSubmissionEnabled', false],
    ['browser.safebrowsing.malware.enabled', false],
    ['browser.safebrowsing.phishing.enabled', false],
    ['browser.safebrowsing.downloads.enabled', false],
    ['network.captive-portal-service.enabled', false],
    ['network.connectivity-service.enabled', false],
    ['network.dns.disablePrefetch', true],
    ['network.prefetch-next', false],
    ['network.http.speculative-parallel-limit', 0],
    ['network.trr.mode', 5],
    ['network.proxy.type', 1],
    ['network.proxy.http', '127.0.0.1'],
    ['network.proxy.http_port', 1],
    ['network.proxy.ssl', '127.0.0.1'],
    ['network.proxy.ssl_port', 1],
    ['network.proxy.socks', '127.0.0.1'],
    ['network.proxy.socks_port', 1],
    ['network.proxy.no_proxies_on', 'localhost, 127.0.0.1'],
    ['browser.region.network.url', ''],
    ['services.settings.server', ''],
    ['security.fileuri.strict_origin_policy', false],
    ['accessibility.tabfocus', 7],
  ];
  return prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n';
}

async function waitForMarionettePort(portFile, proc, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`Headless Firefox exited before MarionetteActivePort appeared (code=${proc.exitCode}, signal=${proc.signalCode})`);
    }
    if (fs.existsSync(portFile)) {
      const raw = fs.readFileSync(portFile, 'utf8').trim();
      if (/^\d+$/.test(raw)) {
        const port = Number(raw);
        if (port > 0 && port < 65536) {
          if (FORBIDDEN_PORTS.has(port)) {
            throw new Error(`Refusing forbidden Marionette port ${port}`);
          }
          return port;
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for headless Firefox MarionetteActivePort');
}

function connectMarionette(port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let seq = 0;
    let settled = false;
    const waiters = new Map();

    const failAll = err => {
      for (const { reject: rej } of waiters.values()) rej(err);
      waiters.clear();
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    const connectTimer = setTimeout(() => {
      sock.destroy();
      failAll(new Error(`Timed out connecting to Marionette on port ${port}`));
    }, timeoutMs);

    sock.on('error', err => {
      clearTimeout(connectTimer);
      failAll(err);
    });
    sock.on('close', () => {
      clearTimeout(connectTimer);
      failAll(new Error('Marionette connection closed'));
    });
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const sep = buf.indexOf(':');
        if (sep < 0) return;
        const len = parseInt(buf.subarray(0, sep).toString('ascii'), 10);
        if (!Number.isFinite(len) || len < 0) {
          failAll(new Error('Malformed Marionette packet length'));
          return;
        }
        if (buf.length < sep + 1 + len) return;
        const payload = buf.subarray(sep + 1, sep + 1 + len).toString('utf8');
        buf = buf.subarray(sep + 1 + len);
        const msg = JSON.parse(payload);
        if (!Array.isArray(msg)) {
          if (!settled) {
            settled = true;
            clearTimeout(connectTimer);
            resolve({ sock, send });
          }
          continue;
        }
        const [, mid, err, res] = msg;
        const waiter = waiters.get(mid);
        if (!waiter) continue;
        waiters.delete(mid);
        if (err) {
          const message = typeof err === 'object' ? `${err.error || 'marionette error'}: ${err.message || JSON.stringify(err)}` : String(err);
          waiter.reject(new Error(message));
        } else {
          waiter.resolve(res);
        }
      }
    });

    function send(command, params = {}) {
      return new Promise((res, rej) => {
        const mid = ++seq;
        waiters.set(mid, { resolve: res, reject: rej });
        const wire = JSON.stringify([0, mid, command, params]);
        sock.write(`${Buffer.byteLength(wire)}:${wire}`);
      });
    }
  });
}

function createUnavailableError() {
  const err = new Error('Firefox unavailable: set EGDESK_FIREFOX_BIN to a Firefox executable');
  err.code = 'EGECKO_UNAVAILABLE';
  return err;
}

export async function launchHeadlessGecko({ prefix = 'egdesk-gecko-', timeoutMs = 30000 } = {}) {
  const binary = findFirefoxBinary();
  if (!binary) throw createUnavailableError();

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let proc = null;
  let sock = null;
  let send = null;
  let closedPromise = null;
  let watchdog = null;
  let isClosed = false;

  const cleanup = async () => {
    if (isClosed) return;
    isClosed = true;
    clearTimeout(watchdog);
    if (send && sock && !sock.destroyed) {
      await Promise.race([
        send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 1000)),
      ]);
    }
    if (sock && !sock.destroyed) {
      try { sock.destroy(); } catch {}
    }
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      await Promise.race([
        closedPromise,
        new Promise(resolve => setTimeout(resolve, 500)),
      ]);
      if (proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill('SIGTERM'); } catch {}
        await Promise.race([
          closedPromise,
          new Promise(resolve => setTimeout(resolve, 1000)),
        ]);
      }
      if (proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    if (closedPromise) await closedPromise.catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  };

  try {
    fs.writeFileSync(path.join(profile, 'user.js'), buildIsolatedUserJs(), 'utf8');
    proc = spawn(
      binary,
      ['-headless', '-no-remote', '-new-instance', '-profile', profile, '-marionette'],
      {
        stdio: ['ignore', 'ignore', 'ignore'],
        env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
      },
    );
    closedPromise = new Promise(resolve => proc.once('close', resolve));
    watchdog = setTimeout(() => {
      if (proc && proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }, timeoutMs);
    watchdog.unref?.();

    const port = await waitForMarionettePort(path.join(profile, 'MarionetteActivePort'), proc, Math.min(timeoutMs, 15000));
    const conn = await connectMarionette(port, Math.min(timeoutMs, 10000));
    sock = conn.sock;
    send = conn.send;

    await send('WebDriver:NewSession', {
      capabilities: {
        alwaysMatch: {
          'moz:accessibilityChecks': false,
        },
      },
    });
    await send('WebDriver:SetTimeouts', { script: timeoutMs, pageLoad: timeoutMs });
    await send('WebDriver:Navigate', { url: 'about:blank' });

    const runAsyncInContent = async (script, args = []) => {
      const res = await send('WebDriver:ExecuteAsyncScript', { script, args, sandbox: null });
      const payload = res?.value;
      if (!payload || typeof payload !== 'object') {
        throw new Error(`Unexpected Marionette evaluation payload: ${JSON.stringify(payload)}`);
      }
      if (!payload.ok) {
        throw new Error(payload.message || 'Gecko evaluation failed');
      }
      return payload.hasValue ? JSON.parse(payload.json) : undefined;
    };

    const formatErrExpr = "err => done({ ok: false, message: String(err && err.name ? err.name + ': ' + err.message + (err.stack ? '\\n' + err.stack : '') : err) })";

    const session = {
      pid: proc.pid,
      port,
      profile,
      async navigate(url) {
        await send('WebDriver:Navigate', { url });
      },
      async setViewport(width, height) {
        await send('WebDriver:SetWindowRect', { width, height });
        const dims = await session.eval('({ ow: window.outerWidth, oh: window.outerHeight, iw: window.innerWidth, ih: window.innerHeight })');
        const dw = Math.max(0, dims.ow - dims.iw);
        const dh = Math.max(0, dims.oh - dims.ih);
        if (dims.iw !== width || dims.ih !== height) {
          await send('WebDriver:SetWindowRect', { width: width + dw, height: height + dh });
        }
      },
      async exec(code) {
        await runAsyncInContent(
          `const done = arguments[arguments.length - 1];
           Promise.resolve().then(() => window.eval(arguments[0])).then(
             () => done({ ok: true, hasValue: false }),
             ${formatErrExpr}
           );`,
          [code],
        );
      },
      async eval(code) {
        return runAsyncInContent(
          `const done = arguments[arguments.length - 1];
           Promise.resolve().then(() => window.eval(arguments[0])).then(
             value => {
               if (value === undefined) done({ ok: true, hasValue: false });
               else done({ ok: true, hasValue: true, json: JSON.stringify(value) });
             },
             ${formatErrExpr}
           );`,
          [code],
        );
      },
      async call(fn, ...args) {
        return runAsyncInContent(
          `const done = arguments[arguments.length - 1];
           const fn = window.eval('(' + arguments[0] + ')');
           const callArgs = JSON.parse(arguments[1]);
           Promise.resolve().then(() => fn(...callArgs)).then(
             value => {
               if (value === undefined) done({ ok: true, hasValue: false });
               else done({ ok: true, hasValue: true, json: JSON.stringify(value) });
             },
             ${formatErrExpr}
           );`,
          [String(fn), JSON.stringify(args)],
        );
      },
      async setEmulatedMedia(features = []) {
        const map = new Map();
        for (const item of features) {
          if (item && item.name) map.set(item.name, item.value);
        }
        const colorScheme = map.get('prefers-color-scheme') || 'none';
        const reducedMotion = map.get('prefers-reduced-motion') || 'none';
        const forcedColors = map.get('forced-colors') || 'none';
        const contrast = map.get('prefers-contrast') || 'none';
        await send('Marionette:SetContext', { value: 'chrome' });
        try {
          await send('WebDriver:ExecuteScript', {
            script: `
              const bc = window.gBrowser.selectedBrowser.browsingContext;
              bc.prefersColorSchemeOverride = arguments[0];
              bc.prefersReducedMotionOverride = arguments[1];
              bc.forcedColorsOverride = arguments[2];
              bc.prefersContrastOverride = arguments[3];
            `,
            args: [colorScheme, reducedMotion, forcedColors, contrast],
            sandbox: 'system',
          });
        } finally {
          await send('Marionette:SetContext', { value: 'content' });
        }
      },
      async mouseMove(x, y) {
        await send('WebDriver:PerformActions', {
          actions: [{
            type: 'pointer',
            id: 'egdesk-mouse',
            parameters: { pointerType: 'mouse' },
            actions: [{
              type: 'pointerMove',
              origin: 'viewport',
              x: Math.round(x),
              y: Math.round(y),
              duration: 0,
            }],
          }],
        });
      },
      async pressKey(name) {
        const value = WEBDRIVER_KEYS[name] ?? name;
        await send('WebDriver:PerformActions', {
          actions: [{
            type: 'key',
            id: 'egdesk-keyboard',
            actions: [
              { type: 'keyDown', value },
              { type: 'keyUp', value },
            ],
          }],
        });
      },
      async loadFileOutput(filePath, { width, height, waitMs = 10000 } = {}) {
        if (width && height) await session.setViewport(width, height);
        await session.navigate(pathToFileURL(filePath).href);
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline) {
          const text = await session.eval("document.querySelector('output')?.textContent ?? ''");
          if (text && text.length > 0) return text;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error(`Timed out waiting for <output> text in ${path.basename(filePath)}`);
      },
      close: cleanup,
    };

    return session;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function withHeadlessGecko(fn, options = {}) {
  const session = await launchHeadlessGecko(options);
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}
