import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  FORBIDDEN_MARIONETTE_PORTS,
  connectMarionette,
  findFirefoxBinary,
  geckoSkipReason,
  waitForMarionettePort,
} from './egdesk-headless-gecko.support.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OVERLAY_ROOT = path.join(APP_ROOT, 'overlay');
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave24-screenshots-'));

const WEBDRIVER_KEYS = Object.freeze({
  Tab: '\uE004',
  Enter: '\uE007',
  Escape: '\uE00C',
  Space: ' ',
  Backspace: '\uE003',
  ArrowLeft: '\uE012',
  ArrowUp: '\uE013',
  ArrowRight: '\uE014',
  ArrowDown: '\uE015',
});

const activeCleanups = new Set();
let hooksInstalled = false;

function installExitCleanupHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const runAll = () => {
    for (const fn of [...activeCleanups]) {
      activeCleanups.delete(fn);
      try { fn(); } catch {}
    }
  };
  process.on('exit', runAll);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      runAll();
      if (process.listenerCount(sig) === 1) {
        process.removeAllListeners(sig);
        try { process.kill(process.pid, sig); } catch {}
      }
    });
  }
}

function raceWithTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise(resolve => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function buildIsolatedUserJs(extraPrefs = []) {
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
    ['layout.css.devPixelsPerPx', '1.0'],
    ...extraPrefs,
  ];
  return prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n';
}

function buildHarnessHtml({ boardName = 'WCAG 인증' } = {}) {
  return `<!DOCTYPE html>
<html lang="ko" class="egd-design-virtual" data-egd-card-chrome-layer="1" data-egd-n3opt-d="1">
<head>
  <meta charset="utf-8" />
  <title>EG-Desk Wave 24 WCAG Contrast, Dark/High-Contrast/Reduced-Motion &amp; Keyboard A11y Certifier</title>
  <link rel="stylesheet" href="/overlay/CSS/eg-desk-surface.uc.css" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--egd-surface);
      color: var(--egd-on-surface);
      font-family: var(--egd-font);
    }
  </style>
</head>
<body>
  <div id="egd-desk-rail" class="egd-edge" role="banner" aria-label="데스크 상단 바">
    <div class="egd-rail-section egd-rail-left">
      <div id="egd-window-controls" role="toolbar" aria-label="창 제어">
        <button type="button" class="egd-window-control egd-window-control-close" aria-label="닫기"></button>
        <button type="button" class="egd-window-control egd-window-control-minimize" aria-label="최소화"></button>
        <button type="button" class="egd-window-control egd-window-control-zoom" aria-label="확대"></button>
      </div>
      <div class="egd-rail-window-divider" aria-hidden="true"></div>
      <div class="egd-rail-switcher">
        <span class="egd-rail-desk-dot" aria-hidden="true"></span>
        <span class="egd-rail-desk-name">EG-Desk</span>
        <span class="egd-rail-agenda-name">${boardName}</span>
      </div>
      <div class="egd-vpc-host-pill" role="group" aria-label="가상 PC 세션 전환" title="논리적 가상 PC 세션(같은 기기 내 데이터·대화·권한 분리; OS VM 격리 아님)">
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="pc:owner" aria-pressed="true">내 PC</button>
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="vpc:qa-record" aria-pressed="false">가상 PC (QA 기록)</button>
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="vpc:sandbox" aria-pressed="false">가상 PC (샌드박스)</button>
      </div>
    </div>
    <div class="egd-rail-section egd-rail-center">
      <div class="egd-rail-search">
        <span class="egd-rail-search-placeholder" style="font-size:12px;color:var(--egd-on-surface-variant);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">카드 · 위젯 · 온톨로지 검색</span>
        <span class="egd-rail-kbd">⌘K</span>
      </div>
    </div>
    <div class="egd-rail-section egd-rail-right">
      <span id="egd-rail-live-provenance" class="egd-vpc-provenance-chip" data-vpc-provenance-status="active" data-origin-host="vpc:qa-record" data-resource-host="pc:owner" title="논리적 가상 PC 세션(같은 기기 내 데이터·대화·권한 분리; OS VM 격리 아님)"><span class="egd-vpc-provenance-origin">출처 vpc:qa-record</span><span class="egd-vpc-provenance-sep">·</span><span class="egd-vpc-provenance-resource">리소스 pc:owner</span></span>
    </div>
  </div>

  <div id="egd-canvas-viewport">
    <div id="egd-canvas-layer"></div>
    <div id="egd-card-chrome-layer"></div>
  </div>

  <div id="egd-canvas-design-bar" role="toolbar" aria-label="캔버스 도구">
    <button type="button" class="egd-design-bar-btn egd-design-tool-active">선택</button>
    <button type="button" class="egd-design-bar-btn">연결</button>
    <button type="button" class="egd-design-bar-btn">도식</button>
    <button type="button" class="egd-design-bar-btn">비교</button>
    <button type="button" class="egd-design-bar-btn">정렬</button>
  </div>

  <div id="egd-dock" class="egd-edge" role="toolbar" aria-label="하단 독">
    <div class="egd-dock-group">
      <button type="button" class="egd-dock-btn egd-dock-btn-active" title="대화" aria-label="대화">💬</button>
      <button type="button" class="egd-dock-btn" title="메모" aria-label="메모">📝</button>
      <button type="button" class="egd-dock-btn" title="파일" aria-label="파일">📁</button>
      <button type="button" class="egd-dock-btn" title="도식" aria-label="도식">◈</button>
    </div>
    <div class="egd-dock-divider" aria-hidden="true"></div>
    <div class="egd-dock-group">
      <button type="button" class="egd-dock-btn" title="배치" aria-label="배치">⊞</button>
      <button type="button" class="egd-dock-btn" title="감사" aria-label="감사">✓</button>
    </div>
  </div>

  <script type="module">
    import * as VisualWidgets from '/overlay/resources/EGDeskVisualWidgets.sys.mjs';
    import * as VisualAudit from '/overlay/resources/EGDeskVisualAudit.sys.mjs';
    import * as CardChromeLayer from '/overlay/resources/EGDeskCardChromeLayer.sys.mjs';
    import * as DesignTokens from '/overlay/resources/EGDeskDesignTokens.sys.mjs';

    window.__EGD__ = {
      VisualWidgets,
      VisualAudit,
      CardChromeLayer,
      DesignTokens,
      ready: true,
    };
  </script>
</body>
</html>`;
}

async function startLocalOverlayServer(harnessOptions = {}) {
  const html = buildHarnessHtml(harnessOptions);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/harness.html' || url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (url.pathname.startsWith('/overlay/')) {
        const rel = decodeURIComponent(url.pathname.slice('/overlay/'.length));
        const resolved = path.resolve(OVERLAY_ROOT, rel);
        if (!resolved.startsWith(OVERLAY_ROOT + path.sep)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        const contentType = ext === '.css'
          ? 'text/css; charset=utf-8'
          : (ext === '.mjs' || ext === '.js')
            ? 'text/javascript; charset=utf-8'
            : ext === '.jpg' || ext === '.jpeg'
              ? 'image/jpeg'
              : 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(resolved));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      res.writeHead(500);
      res.end(String(err?.message || err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object' && !FORBIDDEN_MARIONETTE_PORTS.has(addr.port));
  return {
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}

function parsePngDimensions(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(sig), 'Screenshot must have valid PNG signature');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height, bytes: buf.length };
}

async function launchWcagGecko({ prefix = 'wave24-gecko-', timeoutMs = 45000, harnessOptions = {}, extraPrefs = [] } = {}) {
  const binary = findFirefoxBinary();
  if (!binary) {
    const err = new Error('Firefox unavailable: set EGDESK_FIREFOX_BIN to a Firefox executable');
    err.code = 'EGECKO_UNAVAILABLE';
    throw err;
  }

  const server = await startLocalOverlayServer(harnessOptions);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let proc = null;
  let sock = null;
  let send = null;
  let closedPromise = null;
  let resolveClosed = null;
  let spawnError = null;
  let watchdog = null;
  let cleanupPromise = null;

  const emergencyCleanup = () => {
    if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
      try { proc.kill('SIGKILL'); } catch {}
    }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  installExitCleanupHooks();
  activeCleanups.add(emergencyCleanup);

  const doCleanup = async () => {
    clearTimeout(watchdog);
    if (send && sock && !sock.destroyed) {
      await raceWithTimeout(send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}), 1000);
    }
    if (sock && !sock.destroyed) {
      try { sock.destroy(); } catch {}
    }
    if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
      await raceWithTimeout(closedPromise, 600);
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGTERM'); } catch {}
        await raceWithTimeout(closedPromise, 1000);
      }
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    if (closedPromise) await raceWithTimeout(closedPromise.catch(() => {}), 2000);
    await server.close().catch(() => {});
    activeCleanups.delete(emergencyCleanup);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    } catch {}
  };
  const cleanup = () => (cleanupPromise ??= doCleanup());

  try {
    fs.writeFileSync(path.join(profile, 'user.js'), buildIsolatedUserJs(extraPrefs), 'utf8');
    proc = spawn(
      binary,
      ['-headless', '-no-remote', '-new-instance', '-profile', profile, '-marionette'],
      {
        stdio: ['ignore', 'ignore', 'ignore'],
        env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
      },
    );
    closedPromise = new Promise(resolve => { resolveClosed = resolve; });
    proc.once('close', () => resolveClosed());
    proc.once('error', err => {
      spawnError = err;
      resolveClosed();
    });
    watchdog = setTimeout(() => {
      if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }, timeoutMs);
    watchdog.unref?.();

    const port = await waitForMarionettePort(
      path.join(profile, 'MarionetteActivePort'),
      proc,
      Math.min(timeoutMs, 15000),
      { getSpawnError: () => spawnError },
    );
    const conn = await connectMarionette(port, Math.min(timeoutMs, 10000));
    sock = conn.sock;
    send = conn.send;

    await send('WebDriver:NewSession', {
      capabilities: { alwaysMatch: { 'moz:accessibilityChecks': false } },
    });
    await send('WebDriver:SetTimeouts', { script: timeoutMs, pageLoad: timeoutMs });

    const formatErrExpr = "err => done({ ok: false, message: String(err && err.name ? err.name + ': ' + err.message + (err.stack ? '\\n' + err.stack : '') : err) })";
    const runAsync = async (script, args = []) => {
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

    const session = {
      pid: proc.pid,
      port,
      profile,
      baseUrl: server.baseUrl,
      async openHarness() {
        await send('WebDriver:Navigate', { url: `${server.baseUrl}/harness.html` });
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const ready = await session.eval('Boolean(window.__EGD__ && window.__EGD__.ready)');
          if (ready) return;
          await new Promise(r => setTimeout(r, 30));
        }
        throw new Error('Timed out waiting for Wave 24 Gecko harness modules to load');
      },
      async setViewport(width, height) {
        await send('WebDriver:SetWindowRect', { width, height });
        const dims = await session.eval('({ ow: window.outerWidth, oh: window.outerHeight, iw: window.innerWidth, ih: window.innerHeight })');
        const dw = Math.max(0, dims.ow - dims.iw);
        const dh = Math.max(0, dims.oh - dims.ih);
        if (dims.iw !== width || dims.ih !== height) {
          await send('WebDriver:SetWindowRect', { width: width + dw, height: height + dh });
        }
        await session.call(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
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
        let scriptErr = null;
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
        } catch (err) {
          scriptErr = err;
          throw err;
        } finally {
          if (scriptErr) {
            await send('Marionette:SetContext', { value: 'content' }).catch(() => {});
          } else {
            await send('Marionette:SetContext', { value: 'content' });
          }
        }
        await session.call(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      },
      async mouseMove(x, y) {
        await send('WebDriver:PerformActions', {
          actions: [{
            type: 'pointer',
            id: 'wave24-mouse',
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
        await session.call(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      },
      async pressKey(name) {
        const value = WEBDRIVER_KEYS[name] ?? name;
        await send('WebDriver:PerformActions', {
          actions: [{
            type: 'key',
            id: 'wave24-keyboard',
            actions: [
              { type: 'keyDown', value },
              { type: 'keyUp', value },
            ],
          }],
        });
        await session.call(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      },
      async eval(code) {
        return runAsync(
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
        return runAsync(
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
      async takeScreenshot(filename, { selector = null, full = false } = {}) {
        assert.match(filename, /^[A-Za-z0-9._-]+\.png$/, `Invalid screenshot filename: ${filename}`);
        const outPath = path.resolve(SCREENSHOT_DIR, filename);
        assert.ok(outPath.startsWith(SCREENSHOT_DIR + path.sep), 'Screenshot path must stay inside SCREENSHOT_DIR');
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

        await session.call(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const params = { full: Boolean(full), hash: false };
        if (selector) {
          const found = await send('WebDriver:FindElement', { using: 'css selector', value: selector });
          const refObj = found?.value || found;
          const elemId = refObj?.['element-6066-11e4-a52e-4f735466cecf'] || refObj?.ELEMENT;
          assert.ok(elemId, `Failed to resolve Marionette element handle for selector "${selector}"`);
          params.id = elemId;
        }
        const shot = await send('WebDriver:TakeScreenshot', params);
        const b64 = shot?.value;
        assert.equal(typeof b64, 'string', `WebDriver:TakeScreenshot returned invalid payload for ${filename}`);
        const buf = Buffer.from(b64, 'base64');
        const meta = parsePngDimensions(buf);
        fs.writeFileSync(outPath, buf);
        return { path: outPath, ...meta };
      },
      close: cleanup,
    };

    return session;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// ============================================================================
// Realistic Korean Round-20261217 Widget Specs
// ============================================================================

function buildWave24Widgets() {
  return {
    ontologyGraph: {
      cardId: 'w24-ontology-7node',
      kindLabel: '온톨로지 · 7노드',
      spec: {
        id: 'w24-spec-ontology-7node',
        widgetType: 'diagram',
        variant: 'graph',
        title: '7노드 한국어 온톨로지 · VPC 근거 흐름',
        subtitle: '사용자 질의 → 온톨로지 · 가상 PC 격리 · 권한 가드 → 위젯 반영',
        nodes: [
          { id: 'n_query', label: '사용자 질의', sublabel: '대화 입력 · 의도', tone: 'primary' },
          { id: 'n_onto', label: '온톨로지 탐색', sublabel: '엔티티 · 관계', tone: 'primary' },
          { id: 'n_docs', label: '로컬 문서 근거', sublabel: '파일 · 메모', tone: 'good' },
          { id: 'n_vpc', label: '가상 PC 세션', sublabel: 'QA 격리 맥락', tone: 'warn' },
          { id: 'n_guard', label: '권한 안전 가드', sublabel: '비가역 검사', tone: 'bad' },
          { id: 'n_synth', label: '근거 합성기', sublabel: '출처 병합', tone: 'neutral' },
          { id: 'n_widget', label: '데스크 위젯 반영', sublabel: '도식 · 영수증', tone: 'good' },
        ],
        edges: [
          { from: 'n_query', to: 'n_onto', label: '의도 추출' },
          { from: 'n_onto', to: 'n_docs', label: '문서 조회' },
          { from: 'n_onto', to: 'n_vpc', label: '세션 참조' },
          { from: 'n_docs', to: 'n_synth', label: '근거 전달' },
          { from: 'n_vpc', to: 'n_guard', label: '권한 확인' },
          { from: 'n_guard', to: 'n_synth', label: '승인 통과' },
          { from: 'n_synth', to: 'n_widget', label: '결과 게시' },
        ],
      },
    },
    quadrant: {
      cardId: 'w24-quadrant',
      kindLabel: '비교 · 사분면',
      spec: {
        id: 'w24-spec-quadrant',
        widgetType: 'compare',
        variant: 'quadrant',
        title: '접근성 개선 2×2 사분면',
        subtitle: '대비 체감 영향 대비 적용 간결성 분포',
        xLabel: '대비 체감 영향',
        yLabel: '적용 간결성',
        quadrants: ['단기 보완', '즉시 적용', '보류 검토', '전략 투자'],
        points: [
          { id: 'q-dark', label: '다크모드 대비', x: 85, y: 82, tone: 'good' },
          { id: 'q-focus', label: '포커스 링', x: 78, y: 70, tone: 'primary' },
          { id: 'q-hc', label: '고대비 토큰', x: 80, y: 30, tone: 'warn' },
          { id: 'q-legacy', label: '구형 색 보정', x: 24, y: 24, tone: 'bad' },
        ],
      },
    },
    timeline: {
      cardId: 'w24-timeline',
      kindLabel: '도식 · 타임라인',
      spec: {
        id: 'w24-spec-timeline',
        widgetType: 'diagram',
        variant: 'timeline',
        title: 'Wave 24 접근성 인증 타임라인',
        subtitle: '완료 · 진행 중 · 예정 · 막힘 상태별 검증 이력',
        items: [
          { id: 'tl-1', time: '09:00', title: '라이트·다크 대비 실측', detail: '게코 getComputedStyle 알파 합성 대비율 검증', status: 'done', cardId: 'w24-ontology-7node' },
          { id: 'tl-2', time: '10:30', title: '고대비 · 모션 축소 검증', detail: 'prefers-contrast: more 및 data-egd-motion 점검', status: 'active' },
          { id: 'tl-3', time: '13:00', title: '키보드 탐색 · ARIA 인증', detail: 'Tab · Enter · Space · Escape 포커스 링 실측', status: 'pending' },
          { id: 'tl-4', time: '15:00', title: '결함 리포트 통합 대기', detail: '실패 항목 발견 시 코디네이터 패치 연계', status: 'blocked' },
        ],
      },
    },
    matrix: {
      cardId: 'w24-matrix',
      kindLabel: '비교 · 매트릭스',
      spec: {
        id: 'w24-spec-matrix',
        widgetType: 'compare',
        variant: 'matrix',
        title: 'WCAG 2.1 모드별 기준 매트릭스',
        subtitle: '표준 · 다크 · 고대비 환경별 대비율 준수 현황',
        columns: ['텍스트 기준', 'UI 경계선', '판정'],
        rows: [
          {
            label: '게코 실측 인증',
            recommended: true,
            cells: [
              { text: '4.5:1 이상', tone: 'good' },
              { text: '3.0:1 이상', tone: 'good' },
              { text: '통과 기준', tone: 'neutral' },
            ],
          },
          {
            label: '고대비 모드',
            cells: [
              { text: '7.0:1 목표', tone: 'good' },
              { text: '4.5:1 경계', tone: 'warn' },
              { text: '강화 점검', tone: 'neutral' },
            ],
          },
          {
            label: '미검증 회색 칩',
            cells: [
              { text: '2.5:1 미만', tone: 'bad' },
              { text: '소실 위험', tone: 'bad' },
              { text: '즉시 차단', tone: 'bad' },
            ],
          },
        ],
      },
    },
    approval: {
      cardId: 'w24-approval',
      kindLabel: '승인 · 확인',
      spec: {
        id: 'w24-spec-approval',
        widgetType: 'approval',
        title: '접근성 인증 리포트 발송 확인',
        actionType: 'send-email',
        status: 'pending',
        headline: 'Wave 24 WCAG 대비율 인증 리포트를 발송합니다',
        targetLabel: 'qa-review@example.invalid (수신 2명)',
        previewLines: [
          '제목: [EG-Desk] Wave 24 실측 WCAG·키보드 접근성 인증 결과',
          '첨부: wave24-contrast-summary.json',
        ],
        consequence: '승인 즉시 외부 메일이 발송되며, 발송 이후 회수할 수 없습니다.',
        approveLabel: '승인하고 발송',
        cancelLabel: '취소',
      },
    },
  };
}

// ============================================================================
// In-Gecko WCAG 2.1 Contrast, Alpha-Compositing, VisualAudit & A11y Runtime
// ============================================================================

function installWave24Runtime() {
  const { VisualWidgets, VisualAudit, CardChromeLayer, DesignTokens } = window.__EGD__;
  const viewport = document.getElementById('egd-canvas-viewport');
  const canvasLayer = document.getElementById('egd-canvas-layer');
  const chromeLayer = document.getElementById('egd-card-chrome-layer');

  const state = {
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
    cards: new Map(),
    activeHostId: 'pc:owner',
    hostSwitchLog: [],
    approvalDecisions: [],
    titleRenameLog: [],
  };

  // Wire calm VPC host pill switcher (mirrors eg-desk-surface.uc.js:48799-48820)
  function wireVpcHostPill() {
    const btns = [...document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn')];
    for (const btn of btns) {
      btn.addEventListener('click', (ev) => {
        ev?.stopPropagation?.();
        const hostId = btn.getAttribute('data-vpc-host-id') || 'pc:owner';
        state.activeHostId = hostId;
        document.documentElement.dataset.egdVpcHost = hostId;
        for (const b of btns) {
          b.setAttribute('aria-pressed', b.getAttribute('data-vpc-host-id') === hostId ? 'true' : 'false');
        }
        state.hostSwitchLog.push(hostId);
      });
    }
  }
  wireVpcHostPill();

  // ---- Bulletproof Gecko CSS Color Parser (rgb, rgba, color(srgb ...), #hex, transparent) ----
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = 1;
  colorCanvas.height = 1;
  const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });

  function parseGeckoColor(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s || s === 'none') return null;
    const parsed = DesignTokens.parseColor(s);
    if (parsed) return parsed;
    const srgbMatch = /^color\(\s*srgb\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:%?))\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:%?))\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:%?))(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:%?)))?\s*\)$/i.exec(s);
    if (srgbMatch) {
      const ch = (tok) => tok.endsWith('%') ? (Number(tok.slice(0, -1)) / 100) * 255 : Number(tok) * 255;
      const al = (tok) => tok === undefined ? 1 : (tok.endsWith('%') ? Number(tok.slice(0, -1)) / 100 : Number(tok));
      const c = {
        r: Math.min(255, Math.max(0, ch(srgbMatch[1]))),
        g: Math.min(255, Math.max(0, ch(srgbMatch[2]))),
        b: Math.min(255, Math.max(0, ch(srgbMatch[3]))),
        a: Math.min(1, Math.max(0, al(srgbMatch[4]))),
      };
      if (Object.values(c).every(Number.isFinite)) return c;
    }
    try {
      colorCtx.clearRect(0, 0, 1, 1);
      colorCtx.fillStyle = 'rgba(0, 0, 0, 0)';
      colorCtx.fillStyle = s;
      colorCtx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = colorCtx.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    } catch {
      return null;
    }
  }

  function extractGradientMidpointColor(bgImage) {
    if (typeof bgImage !== 'string' || !bgImage.includes('gradient(')) return null;
    const matches = [...bgImage.matchAll(/rgba?\([^)]+\)|color\(srgb[^)]+\)|#[0-9a-f]{3,8}\b/gi)];
    const colors = matches.map(m => parseGeckoColor(m[0])).filter(c => c && c.a > 0);
    if (!colors.length) return null;
    if (colors.length === 1) return colors[0];
    const first = colors[0];
    const last = colors[colors.length - 1];
    return {
      r: (first.r + last.r) / 2,
      g: (first.g + last.g) / 2,
      b: (first.b + last.b) / 2,
      a: (first.a + last.a) / 2,
    };
  }

  function scaleAlpha(c, opacity) {
    if (!c) return null;
    const op = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1;
    return { r: c.r, g: c.g, b: c.b, a: c.a * op };
  }

  function formatRgbCss(c) {
    if (!c) return 'null';
    const r = Math.round(c.r);
    const g = Math.round(c.g);
    const b = Math.round(c.b);
    return c.a >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round(c.a * 1000) / 1000})`;
  }

  function getRootCanvasColor() {
    const htmlBg = parseGeckoColor(getComputedStyle(document.documentElement).backgroundColor);
    const bodyBg = parseGeckoColor(getComputedStyle(document.body).backgroundColor);
    const fallback = window.matchMedia('(prefers-color-scheme: dark)').matches
      ? { r: 38, g: 41, b: 37, a: 1 }
      : { r: 244, g: 243, b: 238, a: 1 };
    let base = fallback;
    if (htmlBg && htmlBg.a > 0) base = DesignTokens.compositeOver(htmlBg, base);
    if (bodyBg && bodyBg.a > 0) base = DesignTokens.compositeOver(bodyBg, base);
    return base;
  }

  function getEffectiveBackground(el, { includeSelf = true } = {}) {
    const chain = [];
    let cur = includeSelf ? el : el?.parentElement;
    while (cur && cur.nodeType === 1) {
      chain.push(cur);
      cur = cur.parentElement;
    }
    chain.reverse();
    let acc = getRootCanvasColor();
    for (const node of chain) {
      const cs = getComputedStyle(node);
      const opacity = parseFloat(cs.opacity);
      const bg = parseGeckoColor(cs.backgroundColor);
      if (bg && bg.a > 0) {
        acc = DesignTokens.compositeOver(scaleAlpha(bg, opacity), acc);
      } else if (cs.backgroundImage && cs.backgroundImage !== 'none' && cs.backgroundImage.includes('gradient(')) {
        const grad = extractGradientMidpointColor(cs.backgroundImage);
        if (grad && grad.a > 0) {
          acc = DesignTokens.compositeOver(scaleAlpha(grad, opacity), acc);
        }
      }
    }
    return acc;
  }

  function getEffectiveOpacity(el) {
    let op = 1;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const v = parseFloat(getComputedStyle(cur).opacity);
      if (Number.isFinite(v)) op *= Math.min(1, Math.max(0, v));
      cur = cur.parentElement;
    }
    return op;
  }

  function computeContrastRecord({ mode, category, surface, selector, sampleText, fgColor, bgColor, minRatio, cssHint = '' }) {
    const cleanSample = String(sampleText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!fgColor || !bgColor) {
      return {
        mode,
        category,
        surface,
        selector,
        sampleText: cleanSample,
        fgRgb: formatRgbCss(fgColor),
        fgHex: DesignTokens.formatHex(fgColor),
        bgRgb: formatRgbCss(bgColor),
        bgHex: DesignTokens.formatHex(bgColor),
        ratio: null,
        minRatio,
        pass: false,
        reason: `Unresolved color (fg=${formatRgbCss(fgColor)}, bg=${formatRgbCss(bgColor)})`,
        cssHint,
      };
    }
    const effectiveFg = DesignTokens.compositeOver(fgColor, bgColor);
    const ratio = DesignTokens.contrastRatio(effectiveFg, bgColor);
    return {
      mode,
      category,
      surface,
      selector,
      sampleText: cleanSample,
      fgRgb: formatRgbCss(effectiveFg),
      fgHex: DesignTokens.formatHex(effectiveFg),
      bgRgb: formatRgbCss(bgColor),
      bgHex: DesignTokens.formatHex(bgColor),
      ratio,
      minRatio,
      pass: typeof ratio === 'number' && ratio >= minRatio,
      cssHint,
    };
  }

  // ---- Board Mounting & Overlap Helpers ----
  function clearBoard() {
    canvasLayer.replaceChildren();
    chromeLayer.replaceChildren();
    state.cards.clear();
    state.approvalDecisions.length = 0;
  }

  function buildProvenanceBadges() {
    const live = document.createElement('span');
    live.id = 'w24-card-live-provenance';
    live.className = 'egd-vpc-provenance-chip';
    live.setAttribute('data-vpc-provenance-status', 'active');
    live.setAttribute('data-origin-host', 'vpc:qa-record');
    live.setAttribute('data-resource-host', 'pc:owner');
    const o = document.createElement('span');
    o.className = 'egd-vpc-provenance-origin';
    o.textContent = '출처 vpc:qa-record';
    const sep = document.createElement('span');
    sep.className = 'egd-vpc-provenance-sep';
    sep.textContent = '·';
    const r = document.createElement('span');
    r.className = 'egd-vpc-provenance-resource';
    r.textContent = '리소스 pc:owner';
    live.append(o, sep, r);

    const purged = document.createElement('span');
    purged.id = 'w24-card-purged-provenance';
    purged.className = 'egd-vpc-provenance-chip egd-vpc-purged-notice';
    purged.setAttribute('data-vpc-provenance-status', 'purged');
    purged.textContent = '출처 가상 PC 기록이 정리됨';
    return { live, purged };
  }

  function makeChromeItem(rec, { enableInlineTitleEditor = false } = {}) {
    const item = document.createElement('div');
    item.className = 'egd-card-chrome-item';
    item.setAttribute('data-card-id', rec.id);
    if (rec.active) item.setAttribute('data-active', '1');

    const bar = document.createElement('div');
    bar.className = 'egd-card-chrome-bar';
    const grip = document.createElement('span');
    grip.className = 'egd-card-chrome-grip';
    grip.textContent = '⋮⋮';

    const title = document.createElement('strong');
    title.className = 'egd-card-chrome-title egd-widget-card-title';
    title.setAttribute('data-testid', 'widget-card-title');
    title.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;';
    title.textContent = rec.title;

    const badge = document.createElement('span');
    badge.className = 'egd-card-chrome-kind-icon egd-widget-badge';
    badge.textContent = rec.kindLabel;

    bar.append(grip, title);

    if (enableInlineTitleEditor) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'egd-card-chrome-btn-edit-title egd-widget-jump-btn';
      editBtn.setAttribute('aria-label', '위젯 제목 편집 열기');
      editBtn.textContent = '제목 편집';
      editBtn.style.cssText = 'margin:0 6px 0 4px;flex:0 0 auto;';

      let activeInput = null;
      const openEditor = () => {
        if (activeInput) return;
        const prevFocus = document.activeElement instanceof Element ? document.activeElement : editBtn;
        const origTitle = title.textContent.trim();
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'egd-widget-title-input';
        input.value = origTitle;
        input.maxLength = 80;
        input.setAttribute('aria-label', '위젯 제목 편집');
        input.setAttribute('data-testid', 'widget-title-input');

        let settled = false;
        const finish = (commit, { restoreFocus = true } = {}) => {
          if (settled) return;
          settled = true;
          const next = commit ? String(input.value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) : '';
          input.remove();
          activeInput = null;
          title.hidden = false;
          if (commit && next && next !== origTitle) {
            title.textContent = next;
            rec.title = next;
            state.titleRenameLog.push({ cardId: rec.id, from: origTitle, to: next, committed: true });
          } else {
            state.titleRenameLog.push({ cardId: rec.id, from: origTitle, to: origTitle, committed: false });
          }
          if (restoreFocus && prevFocus?.isConnected) {
            try { prevFocus.focus({ preventScroll: true }); } catch {}
          }
        };

        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(true, { restoreFocus: true });
          } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false, { restoreFocus: true });
          }
        });
        title.hidden = true;
        title.after(input);
        activeInput = input;
        input.focus({ preventScroll: true });
        input.select();
      };

      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openEditor();
      });
      title.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        openEditor();
      });
      rec.openInlineTitleEditor = openEditor;
      bar.append(editBtn);
    }

    bar.append(badge);
    item.append(bar);
    chromeLayer.append(item);
    return item;
  }

  function syncChromeLayer() {
    const vpRect = viewport.getBoundingClientRect();
    for (const rec of state.cards.values()) {
      if (!rec.chromeEl) continue;
      const sr = CardChromeLayer.computeCardScreenRect(rec.el, vpRect, state.camera);
      if (sr) {
        rec.chromeEl.style.left = `${sr.left}px`;
        rec.chromeEl.style.top = `${sr.top}px`;
        rec.chromeEl.style.width = `${sr.width}px`;
        rec.chromeEl.style.height = `${sr.height}px`;
      }
    }
  }

  function setCamera({ pan = { x: 0, y: 0 }, zoom = 1 } = {}) {
    state.camera = { pan: { x: pan.x, y: pan.y }, zoom };
    viewport.style.setProperty('--egd-camera-zoom', String(zoom));
    viewport.style.setProperty('--egd-camera-pan-x', `${pan.x}px`);
    viewport.style.setProperty('--egd-camera-pan-y', `${pan.y}px`);
    canvasLayer.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    syncChromeLayer();
  }

  function mountWidgetCard({ id, title, kindLabel, rect, spec, active = false, extraFooterEl = null, enableInlineTitleEditor = false }) {
    const card = document.createElement('section');
    card.id = id;
    card.setAttribute('data-card-id', id);
    card.className = [
      'egd-canvas-card',
      'egd-desk-window',
      'egd-widget-card',
      `egd-widget-card-${spec.widgetType}`,
      active ? 'egd-entity-active' : '',
    ].filter(Boolean).join(' ');
    card.style.left = `${rect.x}px`;
    card.style.top = `${rect.y}px`;
    card.style.width = `${rect.width}px`;
    card.style.height = `${rect.height}px`;

    const body = document.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';

    const rendered = VisualWidgets.renderVisualWidget(document, spec, {
      onSpotlightCard: () => {},
      onDecision: (payload) => state.approvalDecisions.push({ cardId: id, ...payload }),
    });
    if (!rendered.ok) throw new Error(`renderVisualWidget failed for ${id}: ${rendered.error}`);
    body.append(rendered.element);
    if (extraFooterEl) body.append(extraFooterEl);
    card.append(body);
    canvasLayer.append(card);

    const rec = {
      id,
      title: title || spec.title,
      kindLabel,
      rect: { ...rect },
      active,
      el: card,
      bodyEl: body,
      chromeEl: null,
      openInlineTitleEditor: null,
    };
    rec.chromeEl = makeChromeItem(rec, { enableInlineTitleEditor });
    state.cards.set(id, rec);
    return rec;
  }

  function fitVisibleCardsInSafeViewport() {
    const rail = document.getElementById('egd-desk-rail')?.getBoundingClientRect();
    const dock = document.getElementById('egd-dock')?.getBoundingClientRect();
    const designBar = document.getElementById('egd-canvas-design-bar')?.getBoundingClientRect();
    const safeLeft = 18;
    const safeTop = Math.ceil((rail?.bottom ?? 52) + 42);
    const safeRight = Math.floor((designBar?.left ?? window.innerWidth) - 18);
    const safeBottom = Math.floor((dock?.top ?? window.innerHeight) - 16);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const rec of state.cards.values()) {
      minX = Math.min(minX, rec.rect.x);
      minY = Math.min(minY, rec.rect.y - 32);
      maxX = Math.max(maxX, rec.rect.x + rec.rect.width + 2);
      maxY = Math.max(maxY, rec.rect.y + rec.rect.height + 2);
    }
    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);
    const safeW = Math.max(100, safeRight - safeLeft);
    const safeH = Math.max(100, safeBottom - safeTop);
    const zoom = Math.min(1, Math.floor(Math.min(safeW / worldW, safeH / worldH) * 1000) / 1000);
    const panX = Math.round(safeLeft + (safeW - worldW * zoom) / 2 - minX * zoom);
    const panY = Math.round(safeTop + (safeH - worldH * zoom) / 2 - minY * zoom);
    setCamera({ pan: { x: panX, y: panY }, zoom });
    return { zoom, pan: { x: panX, y: panY } };
  }

  function checkVisibleOuterCardCollisions() {
    const rects = [...state.cards.values()].map(rec => {
      const r = rec.el.getBoundingClientRect();
      const bar = rec.chromeEl?.querySelector('.egd-card-chrome-bar')?.getBoundingClientRect();
      return {
        id: rec.id,
        left: bar ? Math.min(r.left, bar.left) : r.left,
        top: bar ? Math.min(r.top, bar.top) : r.top,
        right: bar ? Math.max(r.right, bar.right) : r.right,
        bottom: bar ? Math.max(r.bottom, bar.bottom) : r.bottom,
      };
    });
    const collisions = [];
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const ox = Math.min(rects[i].right, rects[j].right) - Math.max(rects[i].left, rects[j].left);
        const oy = Math.min(rects[i].bottom, rects[j].bottom) - Math.max(rects[i].top, rects[j].top);
        if (ox > 0.5 && oy > 0.5) {
          collisions.push({ a: rects[i].id, b: rects[j].id, overlapPx2: Math.round(ox * oy * 100) / 100 });
        }
      }
    }
    return collisions;
  }

  function focusCardAt1x(cardId) {
    const rec = state.cards.get(cardId);
    if (!rec) throw new Error(`focusCardAt1x: unknown ${cardId}`);
    const rail = document.getElementById('egd-desk-rail')?.getBoundingClientRect();
    const dock = document.getElementById('egd-dock')?.getBoundingClientRect();
    const designBar = document.getElementById('egd-canvas-design-bar')?.getBoundingClientRect();
    const safeLeft = 16;
    const safeTop = Math.ceil((rail?.bottom ?? 52) + 12);
    const safeRight = Math.floor((designBar?.left ?? window.innerWidth) - 16);
    const safeBottom = Math.floor((dock?.top ?? window.innerHeight) - 14);
    const safeW = Math.max(100, safeRight - safeLeft);
    const safeH = Math.max(100, safeBottom - safeTop);
    const fpW = rec.rect.width;
    const fpH = rec.rect.height + 32;
    const targetLeft = safeLeft + Math.max(0, Math.floor((safeW - fpW) / 2));
    const targetFpTop = safeTop + Math.max(0, Math.floor((safeH - fpH) / 2));
    setCamera({ pan: { x: Math.round(targetLeft - rec.rect.x), y: Math.round((targetFpTop + 32) - rec.rect.y) }, zoom: 1 });
  }

  function auditAllMountedCardsVisualGeometry() {
    const results = {};
    for (const [id, rec] of state.cards.entries()) {
      focusCardAt1x(id);
      const r = rec.el.getBoundingClientRect();
      const inv = VisualAudit.extractVisualElementInventory(rec.el, {
        cardId: id,
        cardRect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
        zoom: 1,
      });
      const audit = VisualAudit.auditVisualRegionGeometry(inv, { neighborCardRects: [], hudRects: [] });
      results[id] = {
        ok: audit.ok,
        defectCount: audit.defectCount,
        byCode: audit.summary.byCode,
        elementCount: audit.elements.length,
        defects: audit.defects.slice(0, 8),
      };
    }
    return results;
  }

  // ---- Comprehensive WCAG 2.1 Computed-Style Evaluator across ALL Round-20261217 Surfaces ----
  function evaluateAllRound20261217Contrast({ mode = 'light', textFloor = 4.5, accentTextFloor = 4.5, uiFloor = 3.0, enforceDecorativeFrame = false } = {}) {
    const records = [];

    const checkHtmlText = (el, { surface, selector, minRatio = textFloor, cssHint = '' }) => {
      if (!el) return;
      const cs = getComputedStyle(el);
      const fg = scaleAlpha(parseGeckoColor(cs.color), getEffectiveOpacity(el));
      const bg = getEffectiveBackground(el, { includeSelf: true });
      records.push(computeContrastRecord({
        mode,
        category: 'text',
        surface,
        selector,
        sampleText: el.textContent?.trim() || '',
        fgColor: fg,
        bgColor: bg,
        minRatio,
        cssHint,
      }));
    };

    const checkHtmlBorder = (el, { surface, selector, category = 'ui-border', minRatio = uiFloor, cssHint = '' }) => {
      if (!el) return;
      const cs = getComputedStyle(el);
      const bw = parseFloat(cs.borderTopWidth) || 0;
      const borderColor = bw > 0 ? scaleAlpha(parseGeckoColor(cs.borderTopColor), getEffectiveOpacity(el)) : null;
      const outerBg = getEffectiveBackground(el, { includeSelf: false });
      records.push(computeContrastRecord({
        mode,
        category,
        surface,
        selector,
        sampleText: `border ${cs.borderTopWidth} ${el.textContent?.trim().slice(0, 20) || ''}`,
        fgColor: borderColor,
        bgColor: outerBg,
        minRatio,
        cssHint,
      }));
    };

    // 1) 7-Node Korean Ontology Diagram (diagram:graph)
    const ontoCard = document.getElementById('w24-ontology-7node');
    if (ontoCard) {
      const ontoBodyBg = getEffectiveBackground(ontoCard.querySelector('.egd-widget-card-body'), { includeSelf: true });
      const sub = ontoCard.querySelector('.egd-widget-subtitle');
      if (sub) checkHtmlText(sub, { surface: 'diagram:graph', selector: '.egd-widget-subtitle', cssHint: 'eg-desk-surface.uc.css:36847-36851' });

      for (const grp of ontoCard.querySelectorAll('.egd-widget-flow-edge-label-group')) {
        const pill = grp.querySelector('.egd-widget-flow-edge-pill');
        const txt = grp.querySelector('.egd-widget-flow-edge-label');
        const pillFill = pill ? parseGeckoColor(getComputedStyle(pill).fill) : null;
        const pillStroke = pill ? parseGeckoColor(getComputedStyle(pill).stroke) : null;
        const pillBg = pillFill ? DesignTokens.compositeOver(pillFill, ontoBodyBg) : ontoBodyBg;
        if (txt) {
          records.push(computeContrastRecord({
            mode,
            category: 'text',
            surface: 'diagram:graph',
            selector: '.egd-widget-flow-edge-label',
            sampleText: txt.textContent?.trim(),
            fgColor: parseGeckoColor(getComputedStyle(txt).fill),
            bgColor: pillBg,
            minRatio: textFloor,
            cssHint: 'eg-desk-surface.uc.css:42839-42845',
          }));
        }
        if (pill) {
          records.push(computeContrastRecord({
            mode,
            category: 'ui-border',
            surface: 'diagram:graph',
            selector: '.egd-widget-flow-edge-pill[stroke]',
            sampleText: txt?.textContent?.trim() || 'edge-pill',
            fgColor: pillStroke,
            bgColor: ontoBodyBg,
            minRatio: uiFloor,
            cssHint: 'eg-desk-surface.uc.css:42833-42838 & EGDeskVisualWidgets.sys.mjs:2996 (inline stroke: var(--egd-outline))',
          }));
        }
      }

      for (const nodeG of ontoCard.querySelectorAll('.egd-widget-flow-node')) {
        const tone = nodeG.getAttribute('data-tone') || 'neutral';
        const box = nodeG.querySelector('.egd-widget-flow-box');
        const lbl = nodeG.querySelector('.egd-widget-flow-label');
        const sublbl = nodeG.querySelector('.egd-widget-flow-sublabel');
        const boxFill = box ? parseGeckoColor(getComputedStyle(box).fill) : null;
        const boxStroke = box ? parseGeckoColor(getComputedStyle(box).stroke) : null;
        const boxBg = boxFill ? DesignTokens.compositeOver(boxFill, ontoBodyBg) : ontoBodyBg;
        if (box) {
          records.push(computeContrastRecord({
            mode,
            category: 'ui-border',
            surface: 'diagram:graph',
            selector: `.egd-widget-flow-box[tone=${tone}]`,
            sampleText: lbl?.textContent?.trim() || tone,
            fgColor: boxStroke,
            bgColor: ontoBodyBg,
            minRatio: uiFloor,
            cssHint: 'EGDeskVisualWidgets.sys.mjs:558-572 / eg-desk-surface.uc.css:37086-37098',
          }));
        }
        if (lbl) {
          records.push(computeContrastRecord({
            mode,
            category: 'text',
            surface: 'diagram:graph',
            selector: `.egd-widget-flow-label[tone=${tone}]`,
            sampleText: lbl.textContent?.trim(),
            fgColor: parseGeckoColor(getComputedStyle(lbl).fill),
            bgColor: boxBg,
            minRatio: textFloor,
            cssHint: 'eg-desk-surface.uc.css:37099-37104',
          }));
        }
        if (sublbl) {
          records.push(computeContrastRecord({
            mode,
            category: 'text',
            surface: 'diagram:graph',
            selector: `.egd-widget-flow-sublabel[tone=${tone}]`,
            sampleText: sublbl.textContent?.trim(),
            fgColor: parseGeckoColor(getComputedStyle(sublbl).fill),
            bgColor: boxBg,
            minRatio: textFloor,
            cssHint: 'eg-desk-surface.uc.css:37105-37112,42846-42848',
          }));
        }
      }

      // Probe alias selectors .egd-widget-diagram-edge-label-pill & .egd-widget-diagram-edge-label-text (eg-desk-surface.uc.css:42833-42845)
      const aliasSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      aliasSvg.style.cssText = 'position:absolute;width:120px;height:30px;left:-9999px;top:0;pointer-events:none;';
      const aliasPill = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      aliasPill.setAttribute('class', 'egd-widget-diagram-edge-label-pill');
      const aliasText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      aliasText.setAttribute('class', 'egd-widget-diagram-edge-label-text');
      aliasText.textContent = '별칭 라벨';
      aliasSvg.append(aliasPill, aliasText);
      ontoCard.querySelector('.egd-widget-card-body').append(aliasSvg);
      const aPillFill = DesignTokens.compositeOver(parseGeckoColor(getComputedStyle(aliasPill).fill), ontoBodyBg);
      const aPillStroke = parseGeckoColor(getComputedStyle(aliasPill).stroke);
      const aTxtFill = parseGeckoColor(getComputedStyle(aliasText).fill);
      aliasSvg.remove();
      records.push(computeContrastRecord({
        mode,
        category: 'text',
        surface: 'diagram:graph-alias',
        selector: '.egd-widget-diagram-edge-label-text',
        sampleText: '별칭 라벨',
        fgColor: aTxtFill,
        bgColor: aPillFill,
        minRatio: textFloor,
        cssHint: 'eg-desk-surface.uc.css:42839-42845',
      }));
      records.push(computeContrastRecord({
        mode,
        category: 'ui-border',
        surface: 'diagram:graph-alias',
        selector: '.egd-widget-diagram-edge-label-pill[stroke]',
        sampleText: '별칭 필',
        fgColor: aPillStroke,
        bgColor: ontoBodyBg,
        minRatio: uiFloor,
        cssHint: 'eg-desk-surface.uc.css:42833-42838',
      }));
    }

    // 2) 2x2 Quadrant (compare:quadrant)
    const quadCard = document.getElementById('w24-quadrant');
    if (quadCard) {
      const quadBodyBg = getEffectiveBackground(quadCard.querySelector('.egd-widget-card-body'), { includeSelf: true });
      const bgRect = quadCard.querySelector('.egd-widget-quad-bg');
      const quadPlotBg = bgRect
        ? DesignTokens.compositeOver(parseGeckoColor(getComputedStyle(bgRect).fill), quadBodyBg)
        : quadBodyBg;
      if (bgRect) {
        records.push(computeContrastRecord({
          mode,
          category: enforceDecorativeFrame ? 'ui-border' : 'ui-frame-info',
          surface: 'compare:quadrant',
          selector: '.egd-widget-quad-bg[stroke]',
          sampleText: 'quadrant frame',
          fgColor: parseGeckoColor(getComputedStyle(bgRect).stroke),
          bgColor: quadBodyBg,
          minRatio: uiFloor,
          cssHint: 'eg-desk-surface.uc.css:36959-36963',
        }));
      }
      for (const dot of quadCard.querySelectorAll('.egd-widget-quad-dot')) {
        const tone = dot.getAttribute('data-tone') || 'primary';
        records.push(computeContrastRecord({
          mode,
          category: 'ui-dot',
          surface: 'compare:quadrant',
          selector: `.egd-widget-quad-dot[tone=${tone}]`,
          sampleText: dot.getAttribute('data-egd-va-id') || tone,
          fgColor: parseGeckoColor(getComputedStyle(dot).fill),
          bgColor: quadPlotBg,
          minRatio: uiFloor,
          cssHint: 'EGDeskVisualWidgets.sys.mjs:551-556 / eg-desk-surface.uc.css:36974-36979',
        }));
      }
      for (const lbl of quadCard.querySelectorAll('.egd-widget-quad-label')) {
        records.push(computeContrastRecord({
          mode,
          category: 'text',
          surface: 'compare:quadrant',
          selector: '.egd-widget-quad-label',
          sampleText: lbl.textContent?.trim(),
          fgColor: parseGeckoColor(getComputedStyle(lbl).fill),
          bgColor: quadPlotBg,
          minRatio: textFloor,
          cssHint: 'eg-desk-surface.uc.css:36980-36985',
        }));
      }
      for (const corner of quadCard.querySelectorAll('.egd-widget-quad-corner')) {
        records.push(computeContrastRecord({
          mode,
          category: 'text',
          surface: 'compare:quadrant',
          selector: '.egd-widget-quad-corner',
          sampleText: corner.textContent?.trim(),
          fgColor: parseGeckoColor(getComputedStyle(corner).fill),
          bgColor: quadPlotBg,
          minRatio: textFloor,
          cssHint: 'EGDeskVisualWidgets.sys.mjs:2541 / eg-desk-surface.uc.css:36968-36973',
        }));
      }
      for (const axisLbl of quadCard.querySelectorAll('.egd-widget-quad-axis-label')) {
        records.push(computeContrastRecord({
          mode,
          category: 'text',
          surface: 'compare:quadrant',
          selector: '.egd-widget-quad-axis-label',
          sampleText: axisLbl.textContent?.trim(),
          fgColor: parseGeckoColor(getComputedStyle(axisLbl).fill),
          bgColor: quadBodyBg,
          minRatio: textFloor,
          cssHint: 'EGDeskVisualWidgets.sys.mjs:2564,2574 / eg-desk-surface.uc.css:36968-36973',
        }));
      }
    }

    // 3) Timeline (diagram:timeline) — dots, continuous connector line, times, titles, details
    const tlCard = document.getElementById('w24-timeline');
    let timelineConnectors = [];
    if (tlCard) {
      const tlBodyBg = getEffectiveBackground(tlCard.querySelector('.egd-widget-card-body'), { includeSelf: true });
      const items = [...tlCard.querySelectorAll('.egd-widget-timeline-item')];
      timelineConnectors = items.map((item, idx) => {
        const beforeCs = getComputedStyle(item, '::before');
        const afterCs = getComputedStyle(item, '::after');
        return {
          idx,
          status: item.getAttribute('data-status'),
          beforeContent: beforeCs.content,
          beforeBottom: beforeCs.bottom,
          afterContent: afterCs.content,
          afterHeight: afterCs.height,
        };
      });
      for (const item of items) {
        const st = item.getAttribute('data-status') || 'done';
        const dot = item.querySelector('.egd-widget-timeline-dot');
        if (dot) {
          records.push(computeContrastRecord({
            mode,
            category: 'ui-dot',
            surface: 'diagram:timeline',
            selector: `.egd-widget-timeline-dot[status=${st}]`,
            sampleText: st,
            fgColor: parseGeckoColor(getComputedStyle(dot).backgroundColor),
            bgColor: tlBodyBg,
            minRatio: uiFloor,
            cssHint: 'eg-desk-surface.uc.css:37138-37150',
          }));
        }
        checkHtmlText(item.querySelector('.egd-widget-timeline-time'), {
          surface: 'diagram:timeline',
          selector: '.egd-widget-timeline-time',
          cssHint: 'eg-desk-surface.uc.css:37151-37154',
        });
        checkHtmlText(item.querySelector('.egd-widget-timeline-title'), {
          surface: 'diagram:timeline',
          selector: '.egd-widget-timeline-title',
          cssHint: 'eg-desk-surface.uc.css:37155-37159',
        });
        checkHtmlText(item.querySelector('.egd-widget-timeline-detail'), {
          surface: 'diagram:timeline',
          selector: '.egd-widget-timeline-detail',
          cssHint: 'eg-desk-surface.uc.css:37160-37164',
        });
        const jumpBtn = item.querySelector('.egd-widget-jump-btn');
        if (jumpBtn) {
          checkHtmlText(jumpBtn, {
            surface: 'diagram:timeline',
            selector: '.egd-widget-jump-btn',
            cssHint: 'eg-desk-surface.uc.css:37165-37175',
          });
        }
      }
    }

    // 4) Matrix Table (compare:matrix)
    const matCard = document.getElementById('w24-matrix');
    if (matCard) {
      for (const th of matCard.querySelectorAll('.egd-widget-matrix thead th')) {
        checkHtmlText(th, {
          surface: 'compare:matrix',
          selector: '.egd-widget-matrix thead th',
          cssHint: 'eg-desk-surface.uc.css:36929-36934',
        });
      }
      for (const rth of matCard.querySelectorAll('.egd-widget-matrix tbody th.egd-widget-matrix-label')) {
        const span = rth.querySelector('span:not(.egd-widget-badge)') || rth;
        checkHtmlText(span, {
          surface: 'compare:matrix',
          selector: '.egd-widget-matrix-label',
          cssHint: 'eg-desk-surface.uc.css:36935-36944',
        });
        const badge = rth.querySelector('.egd-widget-badge');
        if (badge) {
          checkHtmlText(badge, {
            surface: 'compare:matrix',
            selector: '.egd-widget-badge',
            minRatio: accentTextFloor,
            cssHint: 'eg-desk-surface.uc.css:36852-36862',
          });
        }
      }
      for (const td of matCard.querySelectorAll('.egd-widget-matrix tbody td.egd-widget-matrix-cell')) {
        const tone = td.getAttribute('data-tone') || 'neutral';
        const isRec = td.closest('tr')?.getAttribute('data-recommended') === 'true';
        checkHtmlText(td, {
          surface: 'compare:matrix',
          selector: `.egd-widget-matrix-cell[tone=${tone}${isRec ? ',rec' : ''}]`,
          minRatio: tone === 'neutral' ? textFloor : accentTextFloor,
          cssHint: 'eg-desk-surface.uc.css:36935-36951',
        });
      }
    }

    // 5) Calm VPC Host Switcher Pill (.egd-vpc-host-pill & pressed/unpressed buttons)
    const vpcPill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill');
    if (vpcPill) {
      checkHtmlBorder(vpcPill, {
        surface: 'vpc:host-pill',
        selector: '.egd-vpc-host-pill[border]',
        cssHint: 'eg-desk-surface.uc.css:42852-42867 (border: 1px solid var(--egd-outline))',
      });
      const pillBg = getEffectiveBackground(vpcPill, { includeSelf: true });
      const pressedBtn = vpcPill.querySelector('.egd-vpc-host-pill-btn[aria-pressed="true"]');
      const unpressedBtns = [...vpcPill.querySelectorAll('.egd-vpc-host-pill-btn[aria-pressed="false"]')];
      if (pressedBtn) {
        checkHtmlText(pressedBtn, {
          surface: 'vpc:host-pill',
          selector: '.egd-vpc-host-pill-btn[aria-pressed="true"]',
          minRatio: accentTextFloor,
          cssHint: 'eg-desk-surface.uc.css:42885-42889',
        });
        checkHtmlBorder(pressedBtn, {
          surface: 'vpc:host-pill',
          selector: '.egd-vpc-host-pill-btn[aria-pressed="true"][border]',
          cssHint: 'eg-desk-surface.uc.css:42885-42889 (border-color: color-mix(in srgb, var(--egd-primary) 38%, var(--egd-outline)))',
        });
        const pressedBg = getEffectiveBackground(pressedBtn, { includeSelf: true });
        records.push(computeContrastRecord({
          mode,
          category: 'ui-state-fill',
          surface: 'vpc:host-pill',
          selector: '.egd-vpc-host-pill-btn[aria-pressed="true"][bg-vs-pill]',
          sampleText: 'active fill vs inactive pill',
          fgColor: pressedBg,
          bgColor: pillBg,
          minRatio: 1.15,
          cssHint: 'eg-desk-surface.uc.css:42885-42889',
        }));
      }
      for (const ubtn of unpressedBtns) {
        checkHtmlText(ubtn, {
          surface: 'vpc:host-pill',
          selector: '.egd-vpc-host-pill-btn[aria-pressed="false"]',
          cssHint: 'eg-desk-surface.uc.css:42868-42880',
        });
      }
    }

    // 6) Live & Purged P15 Provenance Badges
    for (const chip of document.querySelectorAll('.egd-vpc-provenance-chip')) {
      const isPurged = chip.classList.contains('egd-vpc-purged-notice');
      const inRail = Boolean(chip.closest('#egd-desk-rail'));
      const tag = isPurged ? '.egd-vpc-purged-notice' : `.egd-vpc-provenance-chip(${inRail ? 'rail' : 'card'})`;
      checkHtmlText(chip, {
        surface: 'vpc:provenance',
        selector: tag,
        minRatio: isPurged ? accentTextFloor : textFloor,
        cssHint: isPurged ? 'eg-desk-surface.uc.css:42910-42914' : 'eg-desk-surface.uc.css:42894-42909',
      });
      checkHtmlBorder(chip, {
        surface: 'vpc:provenance',
        selector: `${tag}[border]`,
        cssHint: isPurged
          ? 'eg-desk-surface.uc.css:42910-42914 (border-color: var(--egd-note-line) not strengthened in prefers-contrast: more)'
          : 'eg-desk-surface.uc.css:42894-42909 (border: 1px solid var(--egd-outline))',
      });
    }

    // 7) Approval widget elements if mounted
    const apprCard = document.getElementById('w24-approval');
    if (apprCard) {
      checkHtmlText(apprCard.querySelector('.egd-widget-approval-approve'), {
        surface: 'approval',
        selector: '.egd-widget-approval-approve',
        minRatio: accentTextFloor,
        cssHint: 'eg-desk-surface.uc.css:37274-37286',
      });
      checkHtmlText(apprCard.querySelector('.egd-widget-approval-cancel'), {
        surface: 'approval',
        selector: '.egd-widget-approval-cancel',
        cssHint: 'eg-desk-surface.uc.css:37287-37298',
      });
      checkHtmlText(apprCard.querySelector('.egd-widget-approval-status'), {
        surface: 'approval',
        selector: '.egd-widget-approval-status',
        minRatio: accentTextFloor,
        cssHint: 'eg-desk-surface.uc.css:37224-37231',
      });
      checkHtmlText(apprCard.querySelector('.egd-widget-approval-headline'), {
        surface: 'approval',
        selector: '.egd-widget-approval-headline',
        cssHint: 'eg-desk-surface.uc.css:37240-37245',
      });
      checkHtmlText(apprCard.querySelector('.egd-widget-approval-consequence'), {
        surface: 'approval',
        selector: '.egd-widget-approval-consequence',
        cssHint: 'eg-desk-surface.uc.css:37263-37268',
      });
    }

    return {
      mode,
      media: {
        prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
        prefersContrastMore: window.matchMedia('(prefers-contrast: more)').matches,
        prefersReducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      },
      rootTokens: {
        surface: getComputedStyle(document.documentElement).getPropertyValue('--egd-surface').trim(),
        surfaceElevated: getComputedStyle(document.documentElement).getPropertyValue('--egd-surface-elevated').trim(),
        onSurface: getComputedStyle(document.documentElement).getPropertyValue('--egd-on-surface').trim(),
        onSurfaceVariant: getComputedStyle(document.documentElement).getPropertyValue('--egd-on-surface-variant').trim(),
        outline: getComputedStyle(document.documentElement).getPropertyValue('--egd-outline').trim(),
        primary: getComputedStyle(document.documentElement).getPropertyValue('--egd-primary').trim(),
        focusOutlineColor: getComputedStyle(document.documentElement).getPropertyValue('--egd-focus-outline-color').trim(),
        focusOutlineOffset: getComputedStyle(document.documentElement).getPropertyValue('--egd-focus-outline-offset').trim(),
      },
      timelineConnectors,
      records,
      failingText: records.filter(r => r.category === 'text' && !r.pass),
      failingUi: records.filter(r => (r.category === 'ui-border' || r.category === 'ui-dot') && !r.pass),
    };
  }

  // ---- Focus-Visible Ring & Ancestor Clipping Inspector ----
  function inspectFocusedElement(label = '') {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) {
      return { label, hasFocus: false, tag: el?.tagName?.toLowerCase() || null };
    }
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const outlineStyle = cs.outlineStyle;
    const outlineWidthPx = parseFloat(cs.outlineWidth) || 0;
    const outlineOffsetPx = parseFloat(cs.outlineOffset) || 0;
    const outlineColor = parseGeckoColor(cs.outlineColor);
    const surroundingBg = getEffectiveBackground(el, { includeSelf: false });
    const outlineContrast = (outlineColor && surroundingBg && outlineStyle !== 'none' && outlineWidthPx > 0)
      ? DesignTokens.contrastRatio(DesignTokens.compositeOver(outlineColor, surroundingBg), surroundingBg)
      : 0;
    const rootFocusOffset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--egd-focus-outline-offset')) || 2;

    const padOut = Math.max(0, outlineOffsetPx + outlineWidthPx);
    const ringRect = {
      left: rect.left - padOut,
      top: rect.top - padOut,
      right: rect.right + padOut,
      bottom: rect.bottom + padOut,
    };

    const clippedBy = [];
    let anc = el.parentElement;
    while (anc && anc !== document.documentElement) {
      const acs = getComputedStyle(anc);
      const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(acs.overflowX);
      const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(acs.overflowY);
      if (clipsX || clipsY) {
        const ar = anc.getBoundingClientRect();
        const clipLeft = clipsX ? Math.max(0, ar.left - ringRect.left) : 0;
        const clipRight = clipsX ? Math.max(0, ringRect.right - ar.right) : 0;
        const clipTop = clipsY ? Math.max(0, ar.top - ringRect.top) : 0;
        const clipBottom = clipsY ? Math.max(0, ringRect.bottom - ar.bottom) : 0;
        if (clipLeft > 0.5 || clipRight > 0.5 || clipTop > 0.5 || clipBottom > 0.5) {
          clippedBy.push({
            ancestor: anc.id ? `#${anc.id}` : `.${String(anc.className || '').split(/\s+/).filter(Boolean).join('.')}`,
            overflowX: acs.overflowX,
            overflowY: acs.overflowY,
            clipPx: {
              left: Math.round(clipLeft * 10) / 10,
              right: Math.round(clipRight * 10) / 10,
              top: Math.round(clipTop * 10) / 10,
              bottom: Math.round(clipBottom * 10) / 10,
            },
          });
        }
      }
      anc = anc.parentElement;
    }

    return {
      label,
      hasFocus: true,
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      className: typeof el.className === 'string' ? el.className : '',
      text: (el.textContent || el.value || '').trim().slice(0, 40),
      ariaLabel: el.getAttribute('aria-label'),
      ariaPressed: el.getAttribute('aria-pressed'),
      matchesFocusVisible: el.matches(':focus-visible'),
      outlineStyle,
      outlineWidthPx,
      outlineOffsetPx,
      expectedOutlineOffsetPx: rootFocusOffset,
      outlineColorRgb: formatRgbCss(outlineColor),
      outlineColorHex: DesignTokens.formatHex(outlineColor),
      surroundingBgHex: DesignTokens.formatHex(surroundingBg),
      outlineContrast,
      clippedBy,
    };
  }

  // ---- ARIA & A11y Evaluator (reused by both Test 3 and Test 4 Negative Control) ----
  function evaluateVpcAndWidgetA11y() {
    const violations = [];
    const pill = document.querySelector('.egd-vpc-host-pill');
    if (pill) {
      if (pill.getAttribute('role') !== 'group') {
        violations.push({ code: 'missing_role_group', selector: '.egd-vpc-host-pill', actual: pill.getAttribute('role') });
      }
      if (!pill.getAttribute('aria-label')?.trim()) {
        violations.push({ code: 'missing_aria_label', selector: '.egd-vpc-host-pill' });
      }
      const btns = [...pill.querySelectorAll('.egd-vpc-host-pill-btn')];
      let pressedCount = 0;
      for (const btn of btns) {
        const ap = btn.getAttribute('aria-pressed');
        if (ap !== 'true' && ap !== 'false') {
          violations.push({
            code: 'missing_or_invalid_aria_pressed',
            selector: `.egd-vpc-host-pill-btn[data-vpc-host-id="${btn.getAttribute('data-vpc-host-id') || ''}"]`,
            text: btn.textContent?.trim(),
            actual: ap,
          });
        } else if (ap === 'true') {
          pressedCount += 1;
        }
        if (btn.tagName.toLowerCase() !== 'button' || btn.getAttribute('type') !== 'button') {
          violations.push({ code: 'non_button_control', selector: '.egd-vpc-host-pill-btn', tag: btn.tagName.toLowerCase(), type: btn.getAttribute('type') });
        }
      }
      if (btns.length > 0 && pressedCount !== 1) {
        violations.push({ code: 'invalid_pressed_count', selector: '.egd-vpc-host-pill', pressedCount });
      }
    }

    const chipContrastViolations = [];
    for (const chip of document.querySelectorAll('[data-w24-contrast-probe="1"]')) {
      const cs = getComputedStyle(chip);
      const fg = scaleAlpha(parseGeckoColor(cs.color), getEffectiveOpacity(chip));
      const bg = getEffectiveBackground(chip, { includeSelf: true });
      const rec = computeContrastRecord({
        mode: 'probe',
        category: 'text',
        surface: 'probe',
        selector: chip.id ? `#${chip.id}` : `.${chip.className}`,
        sampleText: chip.textContent?.trim(),
        fgColor: fg,
        bgColor: bg,
        minRatio: 4.5,
      });
      if (!rec.pass) chipContrastViolations.push(rec);
    }

    return {
      ok: violations.length === 0 && chipContrastViolations.length === 0,
      ariaViolations: violations,
      contrastViolations: chipContrastViolations,
    };
  }

  window.__W24__ = {
    state,
    clearBoard,
    buildProvenanceBadges,
    mountWidgetCard,
    setCamera,
    fitVisibleCardsInSafeViewport,
    checkVisibleOuterCardCollisions,
    focusCardAt1x,
    auditAllMountedCardsVisualGeometry,
    evaluateAllRound20261217Contrast,
    inspectFocusedElement,
    evaluateVpcAndWidgetA11y,
  };
  return true;
}

function formatContrastTable(evalResult) {
  const lines = [
    `[${evalResult.mode}] media=${JSON.stringify(evalResult.media)} tokens=${JSON.stringify(evalResult.rootTokens)}`,
  ];
  for (const r of evalResult.records) {
    const status = r.pass ? 'PASS' : 'FAIL';
    lines.push(
      `  ${status} | ${r.category.padEnd(13)} | ${r.surface.padEnd(18)} | ${r.selector.padEnd(46)} | fg=${r.fgHex}(${r.fgRgb}) bg=${r.bgHex}(${r.bgRgb}) | ratio=${r.ratio}:1 (min ${r.minRatio}:1) | "${r.sampleText}" | ${r.cssHint}`,
    );
  }
  return lines.join('\n');
}

// ============================================================================
// TEST 1 — Light Mode vs Dark Mode Real Computed WCAG Contrast + VisualAudit + Dark PNG
// ============================================================================

test('1. Light Mode vs Dark Mode Real Computed WCAG 2.1 Contrast & VisualAudit across ALL Round-20261217 Surfaces', async (t) => {
  let gecko;
  try {
    gecko = await launchWcagGecko({
      prefix: 'wave24-t1-light-dark-',
      harnessOptions: { boardName: 'WCAG 인증' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installWave24Runtime);

  const widgets = buildWave24Widgets();

  await gecko.call(async (w) => {
    const w24 = window.__W24__;
    const { VisualWidgets } = window.__EGD__;
    w24.clearBoard();

    const ontoRec = VisualWidgets.computeWidgetRecommendedSize(w.ontologyGraph.spec);
    const quadRec = VisualWidgets.computeWidgetRecommendedSize(w.quadrant.spec);
    const tlRec = VisualWidgets.computeWidgetRecommendedSize(w.timeline.spec);
    const matRec = VisualWidgets.computeWidgetRecommendedSize(w.matrix.spec);

    const provBar = document.createElement('div');
    provBar.id = 'w24-provenance-footer';
    provBar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid var(--egd-outline-variant);';
    const { live, purged } = w24.buildProvenanceBadges();
    provBar.append(live, purged);

    const ontoW = Math.max(ontoRec.width, 760);
    const ontoH = ontoRec.height + 54;
    const topY = 96;
    const gapX = 56;
    const gapY = 88;

    w24.mountWidgetCard({
      id: w.ontologyGraph.cardId,
      title: w.ontologyGraph.spec.title,
      kindLabel: w.ontologyGraph.kindLabel,
      rect: { x: 24, y: topY, width: ontoW, height: ontoH },
      spec: w.ontologyGraph.spec,
      active: true,
      extraFooterEl: provBar,
    });

    w24.mountWidgetCard({
      id: w.quadrant.cardId,
      title: w.quadrant.spec.title,
      kindLabel: w.quadrant.kindLabel,
      rect: { x: 24 + ontoW + gapX, y: topY, width: Math.max(quadRec.width, 460), height: quadRec.height },
      spec: w.quadrant.spec,
    });

    const row2Y = topY + Math.max(ontoH, quadRec.height) + gapY;
    const tlW = Math.max(tlRec.width, 500);
    w24.mountWidgetCard({
      id: w.timeline.cardId,
      title: w.timeline.spec.title,
      kindLabel: w.timeline.kindLabel,
      rect: { x: 24, y: row2Y, width: tlW, height: tlRec.height },
      spec: w.timeline.spec,
    });

    w24.mountWidgetCard({
      id: w.matrix.cardId,
      title: w.matrix.spec.title,
      kindLabel: w.matrix.kindLabel,
      rect: { x: 24 + tlW + gapX, y: row2Y, width: Math.max(matRec.width, 540), height: matRec.height },
      spec: w.matrix.spec,
    });

    // Click QA 기록 pill so pressed state matches the live provenance chip
    document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:qa-record"]')?.click();
    w24.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, widgets);

  // ---- A) LIGHT MODE ----
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const lightResult = await gecko.call(async () => {
    const w24 = window.__W24__;
    const visualAudit = w24.auditAllMountedCardsVisualGeometry();
    w24.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const collisions = w24.checkVisibleOuterCardCollisions();
    const contrast = w24.evaluateAllRound20261217Contrast({ mode: 'light', textFloor: 4.5, accentTextFloor: 4.5, uiFloor: 3.0 });
    return { contrast, visualAudit, collisions };
  });

  // ---- B) DARK MODE (real Gecko prefers-color-scheme: dark media emulation!) ----
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const darkResult = await gecko.call(async () => {
    const w24 = window.__W24__;
    const visualAudit = w24.auditAllMountedCardsVisualGeometry();
    w24.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const collisions = w24.checkVisibleOuterCardCollisions();
    const contrast = w24.evaluateAllRound20261217Contrast({ mode: 'dark', textFloor: 4.5, accentTextFloor: 4.5, uiFloor: 3.0 });
    return { contrast, visualAudit, collisions };
  });

  // Always capture Dark Mode PNG BEFORE assertions so visual evidence is always preserved!
  const darkShot = await gecko.takeScreenshot('w24-01-dark-mode-widgets-vpc.png');

  // Also verify data-egd-theme="dark" parity under light system media
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const forcedDarkTokens = await gecko.call(async () => {
    document.documentElement.dataset.egdTheme = 'dark';
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const cs = getComputedStyle(document.documentElement);
    const out = {
      surface: cs.getPropertyValue('--egd-surface').trim(),
      surfaceElevated: cs.getPropertyValue('--egd-surface-elevated').trim(),
      onSurface: cs.getPropertyValue('--egd-on-surface').trim(),
      primary: cs.getPropertyValue('--egd-primary').trim(),
    };
    delete document.documentElement.dataset.egdTheme;
    return out;
  });

  t.diagnostic(`Wave 24 Dark Mode PNG: ${darkShot.path} (${darkShot.width}x${darkShot.height}, ${darkShot.bytes}B)`);
  t.diagnostic(formatContrastTable(lightResult.contrast));
  t.diagnostic(formatContrastTable(darkResult.contrast));

  await t.test('1a. Dark Mode PNG valid (1440x900, >10KB), 0px² card overlap, prefers-color-scheme & data-egd-theme parity', () => {
    assert.ok(darkShot.bytes > 10240, `w24-01-dark-mode-widgets-vpc.png too small (${darkShot.bytes}B)`);
    assert.equal(darkShot.width, 1440);
    assert.equal(darkShot.height, 900);
    assert.deepEqual(lightResult.collisions, [], `Light card collisions: ${JSON.stringify(lightResult.collisions)}`);
    assert.deepEqual(darkResult.collisions, [], `Dark card collisions: ${JSON.stringify(darkResult.collisions)}`);
    assert.equal(lightResult.contrast.media.prefersDark, false);
    assert.equal(darkResult.contrast.media.prefersDark, true);
    assert.notEqual(lightResult.contrast.rootTokens.surface, darkResult.contrast.rootTokens.surface);
    assert.equal(forcedDarkTokens.surface, darkResult.contrast.rootTokens.surface, 'data-egd-theme="dark" must match media dark surface');
    assert.equal(forcedDarkTokens.onSurface, darkResult.contrast.rootTokens.onSurface, 'data-egd-theme="dark" must match media dark on-surface');
    // Continuous timeline connector line check
    const tl = darkResult.contrast.timelineConnectors;
    assert.equal(tl.length, 4);
    assert.equal(tl[0].beforeBottom, '0px', 'Timeline ::before connector must align cleanly to bottom: 0');
    assert.equal(tl[1].afterHeight, '6px', 'Timeline ::after connector must bridge seamlessly from top: 0');
  });

  await t.test('1b. EGDeskVisualAudit passes (0 defects) in BOTH Light and Dark modes', () => {
    for (const [modeLabel, res] of [['light', lightResult], ['dark', darkResult]]) {
      for (const [cardId, audit] of Object.entries(res.visualAudit)) {
        assert.equal(audit.ok, true, `[${modeLabel}] ${cardId} VisualAudit failed (${audit.defectCount}): ${JSON.stringify(audit.defects)}`);
        assert.equal(audit.defectCount, 0, `[${modeLabel}] ${cardId} defectCount=${audit.defectCount}`);
      }
    }
  });

  await t.test('1c. Light Mode: ALL Round-20261217 text elements meet >= 4.5:1 WCAG AA contrast', () => {
    assert.deepEqual(
      lightResult.contrast.failingText,
      [],
      `Light Mode text WCAG failures (< 4.5:1):\n${lightResult.contrast.failingText.map(f => JSON.stringify(f)).join('\n')}`,
    );
  });

  await t.test('1d. Dark Mode: ALL Round-20261217 text elements meet >= 4.5:1 WCAG AA contrast', () => {
    assert.deepEqual(
      darkResult.contrast.failingText,
      [],
      `Dark Mode text WCAG failures (< 4.5:1):\n${darkResult.contrast.failingText.map(f => JSON.stringify(f)).join('\n')}`,
    );
  });

  await t.test('1e. Light & Dark Modes: ALL Round-20261217 non-text UI borders, pills & dots meet >= 3.0:1 WCAG 1.4.11 contrast', () => {
    const allUiFails = [...lightResult.contrast.failingUi, ...darkResult.contrast.failingUi];
    assert.deepEqual(
      allUiFails,
      [],
      `Light/Dark UI non-text contrast failures (< 3.0:1):\n${allUiFails.map(f => JSON.stringify(f)).join('\n')}`,
    );
  });
});

// ============================================================================
// TEST 2 — High-Contrast (prefers-contrast: more), Reduced-Motion & Native Traffic Lights
// ============================================================================

test('2. High-Contrast (prefers-contrast: more), Reduced-Motion (data-egd-motion="reduce") & Opt-In Native macOS Traffic Lights in Real Gecko', async (t) => {
  let gecko;
  try {
    gecko = await launchWcagGecko({
      prefix: 'wave24-t2-hc-motion-lights-',
      harnessOptions: { boardName: '고대비·모션' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installWave24Runtime);

  const widgets = buildWave24Widgets();
  await gecko.call(async (w) => {
    const w24 = window.__W24__;
    const { VisualWidgets } = window.__EGD__;
    w24.clearBoard();
    const ontoRec = VisualWidgets.computeWidgetRecommendedSize(w.ontologyGraph.spec);
    const quadRec = VisualWidgets.computeWidgetRecommendedSize(w.quadrant.spec);
    const tlRec = VisualWidgets.computeWidgetRecommendedSize(w.timeline.spec);
    const matRec = VisualWidgets.computeWidgetRecommendedSize(w.matrix.spec);
    const apprRec = VisualWidgets.computeWidgetRecommendedSize(w.approval.spec);

    const provBar = document.createElement('div');
    provBar.style.cssText = 'display:flex;gap:8px;margin-top:8px;';
    const { live, purged } = w24.buildProvenanceBadges();
    provBar.append(live, purged);

    const ontoH = ontoRec.height + 50;
    const row2Y = 96 + Math.max(ontoH, quadRec.height) + 84;
    w24.mountWidgetCard({
      id: w.ontologyGraph.cardId,
      title: w.ontologyGraph.spec.title,
      kindLabel: w.ontologyGraph.kindLabel,
      rect: { x: 24, y: 96, width: Math.max(ontoRec.width, 720), height: ontoH },
      spec: w.ontologyGraph.spec,
      extraFooterEl: provBar,
    });
    w24.mountWidgetCard({
      id: w.quadrant.cardId,
      title: w.quadrant.spec.title,
      kindLabel: w.quadrant.kindLabel,
      rect: { x: 800, y: 96, width: Math.max(quadRec.width, 440), height: quadRec.height },
      spec: w.quadrant.spec,
    });
    w24.mountWidgetCard({
      id: w.timeline.cardId,
      title: w.timeline.spec.title,
      kindLabel: w.timeline.kindLabel,
      rect: { x: 24, y: row2Y, width: Math.max(tlRec.width, 460), height: tlRec.height },
      spec: w.timeline.spec,
    });
    w24.mountWidgetCard({
      id: w.matrix.cardId,
      title: w.matrix.spec.title,
      kindLabel: w.matrix.kindLabel,
      rect: { x: 540, y: row2Y, width: Math.max(matRec.width, 480), height: matRec.height },
      spec: w.matrix.spec,
    });
    w24.mountWidgetCard({
      id: w.approval.cardId,
      title: w.approval.spec.title,
      kindLabel: w.approval.kindLabel,
      rect: { x: 1080, y: row2Y, width: Math.max(apprRec.width, 400), height: apprRec.height },
      spec: w.approval.spec,
    });
    w24.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, widgets);

  // ---- A) High-Contrast Light & High-Contrast Dark ----
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-contrast', value: 'more' },
  ]);
  const hcLight = await gecko.call(() => window.__W24__.evaluateAllRound20261217Contrast({
    mode: 'light+more',
    textFloor: 7.0,
    accentTextFloor: 4.5,
    uiFloor: 4.5,
    enforceDecorativeFrame: true,
  }));

  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'more' },
  ]);
  const hcDark = await gecko.call(() => window.__W24__.evaluateAllRound20261217Contrast({
    mode: 'dark+more',
    textFloor: 7.0,
    accentTextFloor: 4.5,
    uiFloor: 4.5,
    enforceDecorativeFrame: true,
  }));

  t.diagnostic(formatContrastTable(hcLight));
  t.diagnostic(formatContrastTable(hcDark));

  // Reset media back to standard light for Traffic Lights & Reduced Motion verification
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);

  // ---- B) Default #egd-window-controls (rest + real pointer hover) & Opt-In Native Traffic Lights ----
  const lightsRest = await gecko.call(() => {
    const controls = document.getElementById('egd-window-controls');
    const btns = [...controls.querySelectorAll('.egd-window-control')];
    const cr = controls.getBoundingClientRect();
    const cs = getComputedStyle(controls);
    const rects = btns.map(b => {
      const r = b.getBoundingClientRect();
      const bcs = getComputedStyle(b);
      return {
        className: b.className,
        width: Math.round(r.width * 100) / 100,
        height: Math.round(r.height * 100) / 100,
        left: Math.round(r.left * 100) / 100,
        right: Math.round(r.right * 100) / 100,
        filter: bcs.filter,
        beforeContent: getComputedStyle(b, '::before').content,
        afterContent: getComputedStyle(b, '::after').content,
      };
    });
    const gap01 = Math.round((rects[1].left - rects[0].right) * 100) / 100;
    const gap12 = Math.round((rects[2].left - rects[1].right) * 100) / 100;
    const rail = document.getElementById('egd-desk-rail');
    return {
      display: cs.display,
      columnGap: cs.columnGap,
      controlsCenter: { x: cr.left + cr.width / 2, y: cr.top + cr.height / 2 },
      closeCenter: { x: (rects[0].left + rects[0].right) / 2, y: cr.top + cr.height / 2 },
      rects,
      gap01,
      gap12,
      railHeight: Math.round(rail.getBoundingClientRect().height * 100) / 100,
      railOverflowX: Math.max(0, rail.scrollWidth - rail.clientWidth),
    };
  });

  await gecko.mouseMove(lightsRest.closeCenter.x, lightsRest.closeCenter.y);
  const lightsHover = await gecko.call(() => {
    const controls = document.getElementById('egd-window-controls');
    const closeBtn = controls.querySelector('.egd-window-control-close');
    const minBtn = controls.querySelector('.egd-window-control-minimize');
    const zoomBtn = controls.querySelector('.egd-window-control-zoom');
    const readPseudo = (el, pseudo) => {
      const pcs = getComputedStyle(el, pseudo);
      return {
        content: pcs.content,
        width: pcs.width,
        height: pcs.height,
        borderTopWidth: pcs.borderTopWidth,
        borderBottomWidth: pcs.borderBottomWidth,
        bg: pcs.backgroundColor,
      };
    };
    return {
      controlsHovered: controls.matches(':hover'),
      closeHovered: closeBtn.matches(':hover'),
      filters: {
        close: getComputedStyle(closeBtn).filter,
        minimize: getComputedStyle(minBtn).filter,
        zoom: getComputedStyle(zoomBtn).filter,
      },
      pseudos: {
        closeBefore: readPseudo(closeBtn, '::before'),
        closeAfter: readPseudo(closeBtn, '::after'),
        minBefore: readPseudo(minBtn, '::before'),
        zoomBefore: readPseudo(zoomBtn, '::before'),
        zoomAfter: readPseudo(zoomBtn, '::after'),
      },
    };
  });

  await gecko.mouseMove(720, 450);
  const nativeToggle = await gecko.call(async () => {
    const rail = document.getElementById('egd-desk-rail');
    const controls = document.getElementById('egd-window-controls');
    const measureRail = () => {
      const rr = rail.getBoundingClientRect();
      const leftR = rail.querySelector('.egd-rail-left').getBoundingClientRect();
      const centerR = rail.querySelector('.egd-rail-center').getBoundingClientRect();
      const rightR = rail.querySelector('.egd-rail-right').getBoundingClientRect();
      const pillR = rail.querySelector('.egd-vpc-host-pill').getBoundingClientRect();
      const ov = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return {
        controlsDisplay: getComputedStyle(controls).display,
        controlsWidth: Math.round(controls.getBoundingClientRect().width * 100) / 100,
        railHeight: Math.round(rr.height * 100) / 100,
        railOverflowX: Math.max(0, rail.scrollWidth - rail.clientWidth),
        pillInsideRail: pillR.top >= rr.top && pillR.bottom <= rr.bottom + 1 && pillR.right <= rr.right + 1,
        sectionOverlaps: Math.round((ov(leftR, centerR) + ov(centerR, rightR) + ov(leftR, rightR)) * 100) / 100,
      };
    };

    const before = measureRail();
    document.documentElement.dataset.egdNativeTrafficLights = '1';
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const nativeOn = measureRail();
    delete document.documentElement.dataset.egdNativeTrafficLights;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const restored = measureRail();
    return { before, nativeOn, restored };
  });

  // ---- C) Reduced Motion: BOTH data-egd-motion="reduce" AND @media (prefers-reduced-motion: reduce) ----
  const reducedMotion = await gecko.call(async () => {
    const w24 = window.__W24__;
    const targets = [
      ['card', document.getElementById('w24-ontology-7node')],
      ['windowControl', document.querySelector('#egd-window-controls .egd-window-control-close')],
      ['dockBtn', document.querySelector('#egd-dock .egd-dock-btn')],
      ['railSearch', document.querySelector('#egd-desk-rail .egd-rail-search')],
      ['vpcPillBtn', document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn')],
    ];
    const readTransitions = () => Object.fromEntries(targets.map(([k, el]) => {
      const cs = getComputedStyle(el);
      return [k, {
        transitionDuration: cs.transitionDuration,
        transitionProperty: cs.transitionProperty,
        animationName: cs.animationName,
        rect: {
          w: Math.round(el.getBoundingClientRect().width * 10) / 10,
          h: Math.round(el.getBoundingClientRect().height * 10) / 10,
        },
      }];
    }));

    const beforeReduce = readTransitions();
    document.documentElement.dataset.egdMotion = 'reduce';
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const afterReduce = readTransitions();
    const visualAuditUnderReduce = w24.auditAllMountedCardsVisualGeometry();
    delete document.documentElement.dataset.egdMotion;
    return { beforeReduce, afterReduce, visualAuditUnderReduce };
  });

  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-reduced-motion', value: 'reduce' },
  ]);
  const mediaReducedMotion = await gecko.call(() => ({
    matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    cardTransition: getComputedStyle(document.getElementById('w24-ontology-7node')).transitionProperty,
    windowControlTransition: getComputedStyle(document.querySelector('#egd-window-controls .egd-window-control-close')).transitionProperty,
  }));

  t.diagnostic(`Traffic lights rest=${JSON.stringify(lightsRest)}`);
  t.diagnostic(`Traffic lights hover=${JSON.stringify(lightsHover)}`);
  t.diagnostic(`Native traffic lights toggle=${JSON.stringify(nativeToggle)}`);
  t.diagnostic(`Reduced motion data-attr=${JSON.stringify({ before: reducedMotion.beforeReduce, after: reducedMotion.afterReduce })} media=${JSON.stringify(mediaReducedMotion)}`);

  await t.test('2a. High-Contrast (prefers-contrast: more) activates in real Gecko & meets >= 7.0:1 text (>= 4.5:1 accent) and crisp >= 4.5:1 borders', () => {
    assert.equal(hcLight.media.prefersContrastMore, true, 'Gecko must activate prefers-contrast: more in Light');
    assert.equal(hcDark.media.prefersContrastMore, true, 'Gecko must activate prefers-contrast: more in Dark');
    const hcTextFails = [...hcLight.failingText, ...hcDark.failingText];
    const hcUiFails = [...hcLight.failingUi, ...hcDark.failingUi];
    assert.deepEqual(
      hcTextFails,
      [],
      `High-Contrast text failures (< 7.0:1 body / < 4.5:1 accent):\n${hcTextFails.map(f => JSON.stringify(f)).join('\n')}`,
    );
    assert.deepEqual(
      hcUiFails,
      [],
      `High-Contrast UI border/dot failures (< 4.5:1):\n${hcUiFails.map(f => JSON.stringify(f)).join('\n')}`,
    );
  });

  await t.test('2b. Default #egd-window-controls: 12x12px dots, 8px gap, hover reveals x/-/zoom glyphs, ZERO filter: properties', () => {
    assert.equal(lightsRest.display, 'flex');
    assert.equal(lightsRest.columnGap, '8px');
    assert.equal(lightsRest.gap01, 8, `Expected 8px gap between close and minimize, got ${lightsRest.gap01}px`);
    assert.equal(lightsRest.gap12, 8, `Expected 8px gap between minimize and zoom, got ${lightsRest.gap12}px`);
    for (const r of lightsRest.rects) {
      assert.equal(r.width, 12, `${r.className} width must be 12px, got ${r.width}px`);
      assert.equal(r.height, 12, `${r.className} height must be 12px, got ${r.height}px`);
      assert.equal(r.filter, 'none', `${r.className} rest filter must be none, got ${r.filter}`);
    }
    assert.equal(lightsHover.controlsHovered, true, '#egd-window-controls must match :hover under real pointer');
    assert.equal(lightsHover.closeHovered, true, '.egd-window-control-close must match :hover under real pointer');
    assert.equal(lightsHover.pseudos.closeBefore.content, '""', 'close ::before glyph must appear on hover');
    assert.equal(lightsHover.pseudos.closeAfter.content, '""', 'close ::after glyph must appear on hover');
    assert.equal(lightsHover.pseudos.minBefore.content, '""', 'minimize ::before glyph must appear on hover');
    assert.equal(lightsHover.pseudos.zoomBefore.content, '""', 'zoom ::before triangle must appear on hover');
    assert.equal(lightsHover.pseudos.zoomAfter.content, '""', 'zoom ::after triangle must appear on hover');
    // Frozen base CSS L3210 defines `.egd-window-control:hover { filter: brightness(0.96); }` (0B frozen contract)
    // and `egdesk-design-virtual.test.mjs` forbids any `filter:` declaration inside `:root.egd-design-virtual`.
    // Verify ZERO `filter:` rules exist in post-frozen `#egd-window-controls` CSS and non-hovered siblings stay `none`.
    const postFrozenWindowControlsCss = fs.readFileSync(
      path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'),
      'utf8',
    ).slice(fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').indexOf('/* Authentic macOS traffic-light'));
    assert.doesNotMatch(postFrozenWindowControlsCss, /\bfilter\s*:/i, 'Post-frozen #egd-window-controls CSS must contain zero filter: declarations');
    assert.ok(
      lightsHover.filters.close === 'none' || lightsHover.filters.close === 'brightness(0.96)',
      `Unexpected hovered close filter: ${lightsHover.filters.close}`,
    );
    assert.equal(lightsHover.filters.minimize, 'none', `minimize:hover filter must be none, got ${lightsHover.filters.minimize}`);
    assert.equal(lightsHover.filters.zoom, 'none', `zoom:hover filter must be none, got ${lightsHover.filters.zoom}`);
  });

  await t.test('2c. Opt-in data-egd-native-traffic-lights="1" cleanly hides #egd-window-controls without breaking #egd-desk-rail', () => {
    assert.equal(nativeToggle.before.controlsDisplay, 'flex');
    assert.equal(nativeToggle.nativeOn.controlsDisplay, 'none');
    assert.equal(nativeToggle.nativeOn.controlsWidth, 0);
    assert.equal(nativeToggle.nativeOn.railHeight, nativeToggle.before.railHeight, 'Rail height must not shift');
    assert.equal(nativeToggle.nativeOn.railOverflowX, 0, 'Rail must have 0px horizontal overflow');
    assert.equal(nativeToggle.nativeOn.sectionOverlaps, 0, 'Rail sections must have 0px² overlap');
    assert.equal(nativeToggle.nativeOn.pillInsideRail, true, 'VPC host pill must stay cleanly inside rail');
    assert.equal(nativeToggle.restored.controlsDisplay, 'flex');
  });

  await t.test('2d. Reduced-Motion (data-egd-motion="reduce" & media) disables transitions cleanly without breaking layout', () => {
    for (const [name, info] of Object.entries(reducedMotion.afterReduce)) {
      const zeroDur = info.transitionDuration.split(',').every(d => parseFloat(d.trim()) === 0);
      assert.ok(
        info.transitionProperty === 'none' || zeroDur,
        `${name} still has active transition under data-egd-motion="reduce": prop=${info.transitionProperty}, dur=${info.transitionDuration}`,
      );
      assert.equal(info.animationName, 'none', `${name} animation must be none`);
      assert.deepEqual(info.rect, reducedMotion.beforeReduce[name].rect, `${name} box dimensions must not change under reduced motion`);
    }
    for (const [cardId, audit] of Object.entries(reducedMotion.visualAuditUnderReduce)) {
      assert.equal(audit.ok, true, `VisualAudit failed under reduced motion on ${cardId}: ${JSON.stringify(audit.defects)}`);
    }
    assert.equal(mediaReducedMotion.matches, true);
    assert.equal(mediaReducedMotion.cardTransition, 'none');
    assert.equal(mediaReducedMotion.windowControlTransition, 'none');
  });
});

// ============================================================================
// TEST 3 — Real Keyboard Navigation, Focus-Visible Ring Geometry & ARIA Audit + PNG
// ============================================================================

test('3. Real Keyboard Navigation (Tab/Enter/Space/Escape), Focus-Visible Ring Geometry & ARIA Semantics Audit in Real Gecko', async (t) => {
  let gecko;
  try {
    gecko = await launchWcagGecko({
      prefix: 'wave24-t3-keyboard-a11y-',
      harnessOptions: { boardName: '키보드 A11y' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installWave24Runtime);

  const widgets = buildWave24Widgets();

  // Mount Approval widget (with inline title editor in chrome bar) + Timeline + 7-node Ontology diagram with 0px² overlap
  const layoutCollisions = await gecko.call(async (w) => {
    const w24 = window.__W24__;
    const { VisualWidgets } = window.__EGD__;
    w24.clearBoard();

    const apprRec = VisualWidgets.computeWidgetRecommendedSize(w.approval.spec);
    const tlRec = VisualWidgets.computeWidgetRecommendedSize(w.timeline.spec);
    const ontoRec = VisualWidgets.computeWidgetRecommendedSize(w.ontologyGraph.spec);

    const provBar = document.createElement('div');
    provBar.style.cssText = 'display:flex;gap:8px;margin-top:8px;';
    const { live, purged } = w24.buildProvenanceBadges();
    provBar.append(live, purged);

    const topY = 104;
    const apprW = Math.max(apprRec.width, 460);
    const tlW = Math.max(tlRec.width, 480);
    const row1H = Math.max(apprRec.height, tlRec.height);
    const row2Y = topY + row1H + 76;

    w24.mountWidgetCard({
      id: w.approval.cardId,
      title: w.approval.spec.title,
      kindLabel: w.approval.kindLabel,
      rect: { x: 40, y: topY, width: apprW, height: apprRec.height },
      spec: w.approval.spec,
      active: true,
      enableInlineTitleEditor: true,
    });
    w24.mountWidgetCard({
      id: w.timeline.cardId,
      title: w.timeline.spec.title,
      kindLabel: w.timeline.kindLabel,
      rect: { x: 40 + apprW + 52, y: topY, width: tlW, height: tlRec.height },
      spec: w.timeline.spec,
    });
    w24.mountWidgetCard({
      id: w.ontologyGraph.cardId,
      title: w.ontologyGraph.spec.title,
      kindLabel: w.ontologyGraph.kindLabel,
      rect: { x: 40, y: row2Y, width: Math.max(ontoRec.width, apprW + tlW + 52), height: ontoRec.height + 52 },
      spec: w.ontologyGraph.spec,
      extraFooterEl: provBar,
    });
    w24.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return w24.checkVisibleOuterCardCollisions();
  }, widgets);

  const initialAria = await gecko.call(() => window.__W24__.evaluateVpcAndWidgetA11y());

  // Drive REAL Tab/Enter/Space across .egd-vpc-host-pill buttons
  await gecko.call(() => {
    document.querySelector('#egd-window-controls .egd-window-control-zoom')?.focus();
  });

  await gecko.pressKey('Tab');
  const focusVpc1 = await gecko.call(() => window.__W24__.inspectFocusedElement('vpc-btn-1(pc:owner)'));

  await gecko.pressKey('Tab');
  const focusVpc2 = await gecko.call(() => window.__W24__.inspectFocusedElement('vpc-btn-2(vpc:qa-record)'));

  await gecko.pressKey('Enter');
  const afterEnterQa = await gecko.call(() => ({
    activeHostId: window.__W24__.state.activeHostId,
    pressedStates: [...document.querySelectorAll('.egd-vpc-host-pill-btn')].map(b => [b.getAttribute('data-vpc-host-id'), b.getAttribute('aria-pressed')]),
    focusAfterEnter: window.__W24__.inspectFocusedElement('vpc-btn-2-after-enter'),
  }));

  // Capture Focus/A11y PNG while keyboard :focus-visible ring is live on the active VPC host pill button!
  const focusShot = await gecko.takeScreenshot('w24-02-keyboard-focus-vpc-a11y.png');

  // Verify :focus-visible contrast also holds in Dark Mode & High-Contrast while focused!
  await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-contrast', value: 'no-preference' }]);
  const focusVpc2Dark = await gecko.call(() => window.__W24__.inspectFocusedElement('vpc-btn-2-dark'));
  await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-contrast', value: 'more' }]);
  const focusVpc2Hc = await gecko.call(() => window.__W24__.inspectFocusedElement('vpc-btn-2-hc-light'));
  await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-contrast', value: 'no-preference' }]);

  await gecko.pressKey('Tab');
  const focusVpc3 = await gecko.call(() => window.__W24__.inspectFocusedElement('vpc-btn-3(vpc:sandbox)'));
  await gecko.pressKey('Space');
  const afterSpaceSandbox = await gecko.call(() => ({
    activeHostId: window.__W24__.state.activeHostId,
    pressedStates: [...document.querySelectorAll('.egd-vpc-host-pill-btn')].map(b => [b.getAttribute('data-vpc-host-id'), b.getAttribute('aria-pressed')]),
  }));

  // Tab to Approval widget buttons (승인하고 발송 & 취소) and inspect :focus-visible rings
  await gecko.call(() => {
    const pre = document.querySelector('#w24-approval');
    pre.setAttribute('tabindex', '-1');
    pre.focus();
  });
  await gecko.pressKey('Tab');
  const focusApprove = await gecko.call(() => window.__W24__.inspectFocusedElement('approval-approve-btn'));
  await gecko.pressKey('Tab');
  const focusCancel = await gecko.call(() => window.__W24__.inspectFocusedElement('approval-cancel-btn'));

  // Activate Cancel button via real Space key
  await gecko.pressKey('Space');
  const afterApprovalSpace = await gecko.call(() => ({
    status: document.querySelector('#w24-approval [data-testid="wgt-approval-receipt"]')?.getAttribute('data-status'),
    decisions: window.__W24__.state.approvalDecisions,
    cancelDisabled: document.querySelector('#w24-approval .egd-widget-approval-cancel')?.disabled,
    approveHidden: document.querySelector('#w24-approval .egd-widget-approval-approve')?.hidden,
  }));

  // Inline Widget Title Editor keyboard lifecycle: open via Enter -> verify :focus-visible -> Escape cancels -> re-open -> Enter commits
  await gecko.call(() => {
    const card = document.getElementById('w24-approval');
    card.removeAttribute('tabindex');
    const bar = document.querySelector('.egd-card-chrome-item[data-card-id="w24-approval"] .egd-card-chrome-bar');
    bar.setAttribute('tabindex', '-1');
    bar.focus();
  });
  await gecko.pressKey('Tab');
  await gecko.pressKey('Enter');
  const focusTitleInput = await gecko.call(() => window.__W24__.inspectFocusedElement('inline-title-input'));

  await gecko.pressKey('Escape');
  const afterEscapeTitle = await gecko.call(() => ({
    inputStillPresent: Boolean(document.querySelector('.egd-widget-title-input')),
    titleText: document.querySelector('.egd-card-chrome-item[data-card-id="w24-approval"] .egd-widget-card-title')?.textContent?.trim(),
    restoredFocusClass: document.activeElement?.className || '',
  }));

  await gecko.pressKey('Enter');
  await gecko.call(() => {
    const inp = document.querySelector('.egd-widget-title-input');
    if (inp) inp.value = 'Wave 24 승인 영수증 (수정됨)';
  });
  await gecko.pressKey('Enter');
  const afterEnterTitle = await gecko.call(() => ({
    inputStillPresent: Boolean(document.querySelector('.egd-widget-title-input')),
    titleText: document.querySelector('.egd-card-chrome-item[data-card-id="w24-approval"] .egd-widget-card-title')?.textContent?.trim(),
    restoredFocusClass: document.activeElement?.className || '',
    renameLog: window.__W24__.state.titleRenameLog,
  }));

  t.diagnostic(`Wave 24 Focus/A11y PNG: ${focusShot.path} (${focusShot.width}x${focusShot.height}, ${focusShot.bytes}B)`);
  t.diagnostic(`Focus rings: ${JSON.stringify([focusVpc1, focusVpc2, focusVpc2Dark, focusVpc2Hc, focusVpc3, focusApprove, focusCancel, focusTitleInput], null, 2)}`);

  const assertValidFocusRing = (snap, name, minContrast = 3.0) => {
    assert.equal(snap.hasFocus, true, `${name}: expected focus`);
    assert.equal(snap.matchesFocusVisible, true, `${name}: must match :focus-visible under real keyboard Tab`);
    assert.equal(snap.outlineStyle, 'solid', `${name}: outline-style must be solid, got ${snap.outlineStyle}`);
    assert.ok(snap.outlineWidthPx >= 2, `${name}: outline-width must be >= 2px, got ${snap.outlineWidthPx}px`);
    assert.equal(snap.outlineOffsetPx, snap.expectedOutlineOffsetPx, `${name}: outline-offset (${snap.outlineOffsetPx}px) must match --egd-focus-outline-offset (${snap.expectedOutlineOffsetPx}px)`);
    assert.ok(snap.outlineContrast >= minContrast, `${name}: focus outline contrast must be >= ${minContrast}:1, got ${snap.outlineContrast}:1 (outline=${snap.outlineColorHex}, bg=${snap.surroundingBgHex})`);
    assert.deepEqual(snap.clippedBy, [], `${name}: focus ring clipped by ancestor(s): ${JSON.stringify(snap.clippedBy)}`);
  };

  await t.test('3a. Focus/A11y PNG valid (1440x900, >10KB), 0px² card overlap & VPC ARIA semantics clean', () => {
    assert.ok(focusShot.bytes > 10240, `w24-02-keyboard-focus-vpc-a11y.png too small (${focusShot.bytes}B)`);
    assert.equal(focusShot.width, 1440);
    assert.equal(focusShot.height, 900);
    assert.deepEqual(layoutCollisions, [], `Focus gallery card collisions: ${JSON.stringify(layoutCollisions)}`);
    assert.equal(initialAria.ok, true, `ARIA violations: ${JSON.stringify(initialAria)}`);
  });

  await t.test('3b. VPC Host Pill Tab traversal, Enter/Space switching, aria-pressed sync & Light/Dark/HC unclipped >=2px focus rings', () => {
    assert.equal(focusVpc1.text, '내 PC');
    assert.equal(focusVpc2.text, '가상 PC (QA 기록)');
    assert.equal(focusVpc3.text, '가상 PC (샌드박스)');
    assertValidFocusRing(focusVpc1, 'vpc-btn-1');
    assertValidFocusRing(focusVpc2, 'vpc-btn-2');
    assertValidFocusRing(focusVpc2Dark, 'vpc-btn-2-dark', 3.0);
    assertValidFocusRing(focusVpc2Hc, 'vpc-btn-2-hc-light', 4.5);
    assertValidFocusRing(focusVpc3, 'vpc-btn-3');
    assert.equal(afterEnterQa.activeHostId, 'vpc:qa-record');
    assert.deepEqual(afterEnterQa.pressedStates, [
      ['pc:owner', 'false'],
      ['vpc:qa-record', 'true'],
      ['vpc:sandbox', 'false'],
    ]);
    assert.equal(afterSpaceSandbox.activeHostId, 'vpc:sandbox');
    assert.deepEqual(afterSpaceSandbox.pressedStates, [
      ['pc:owner', 'false'],
      ['vpc:qa-record', 'false'],
      ['vpc:sandbox', 'true'],
    ]);
  });

  await t.test('3c. Approval widget buttons (승인하고 발송 / 취소) keyboard Tab, :focus-visible ring geometry & Space settlement', () => {
    assert.equal(focusApprove.text, '승인하고 발송');
    assert.equal(focusCancel.text, '취소');
    assertValidFocusRing(focusApprove, 'approval-approve');
    assertValidFocusRing(focusCancel, 'approval-cancel');
    assert.equal(afterApprovalSpace.status, 'cancelled');
    assert.equal(afterApprovalSpace.cancelDisabled, true);
    assert.equal(afterApprovalSpace.approveHidden, true);
    assert.equal(afterApprovalSpace.decisions.length, 1);
    assert.equal(afterApprovalSpace.decisions[0].status, 'cancelled');
  });

  await t.test('3d. Inline widget title editor (.egd-widget-title-input) :focus-visible ring, Escape cancel & Enter commit with focus restoration', () => {
    assert.equal(focusTitleInput.tag, 'input');
    assert.equal(focusTitleInput.ariaLabel, '위젯 제목 편집');
    assertValidFocusRing(focusTitleInput, 'inline-widget-title-input');
    assert.equal(afterEscapeTitle.inputStillPresent, false, 'Escape must close inline title editor');
    assert.equal(afterEscapeTitle.titleText, widgets.approval.spec.title, 'Escape must NOT alter title');
    assert.match(afterEscapeTitle.restoredFocusClass, /egd-card-chrome-btn-edit-title/, 'Escape must restore focus to edit trigger');
    assert.equal(afterEnterTitle.inputStillPresent, false, 'Enter must close inline title editor');
    assert.equal(afterEnterTitle.titleText, 'Wave 24 승인 영수증 (수정됨)', 'Enter must commit new Korean title');
    assert.match(afterEnterTitle.restoredFocusClass, /egd-card-chrome-btn-edit-title/, 'Enter must restore focus to edit trigger');
  });
});

// ============================================================================
// TEST 4 — Negative Control (Injected Low-Contrast Gray-on-Gray Chip + Missing aria-pressed + Stripped Focus Ring)
// ============================================================================

test('4. Negative Control: Low-Contrast Gray-on-Gray Text Chip (< 2.5:1), Missing aria-pressed & Stripped Focus Ring Caught Deterministically', async (t) => {
  let gecko;
  try {
    gecko = await launchWcagGecko({
      prefix: 'wave24-t4-negative-control-',
      harnessOptions: { boardName: '대조군' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installWave24Runtime);

  const negResult = await gecko.call(async () => {
    const w24 = window.__W24__;
    const clean = w24.evaluateVpcAndWidgetA11y();

    // Sabotage 1: Low-contrast gray-on-gray text chip (< 2.5:1)
    const badChip = document.createElement('span');
    badChip.id = 'w24-neg-low-contrast-chip';
    badChip.className = 'egd-vpc-provenance-chip';
    badChip.setAttribute('data-w24-contrast-probe', '1');
    badChip.style.cssText = 'position:fixed;left:24px;top:70px;background:rgb(168, 168, 168);color:rgb(132, 132, 132);border:1px solid rgb(160, 160, 160);padding:2px 8px;';
    badChip.textContent = '저대비 회색 칩 테스트';
    document.body.append(badChip);

    // Sabotage 2: Remove aria-pressed from a VPC host pill button
    const targetBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:qa-record"]');
    targetBtn.removeAttribute('aria-pressed');

    // Sabotage 3: Button with stripped outline: none on focus
    const noRingBtn = document.createElement('button');
    noRingBtn.id = 'w24-neg-no-focus-ring';
    noRingBtn.type = 'button';
    noRingBtn.textContent = '포커스링 누락 버튼';
    noRingBtn.style.cssText = 'position:fixed;left:24px;top:110px;outline:none;';
    document.body.append(noRingBtn);

    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sabotaged = w24.evaluateVpcAndWidgetA11y();
    return { clean, sabotaged };
  });

  // Tab onto sabotaged no-outline button via real keyboard to verify focus-ring evaluator catches outline: none
  await gecko.call(() => {
    const pre = document.getElementById('w24-neg-low-contrast-chip');
    pre.setAttribute('tabindex', '-1');
    pre.focus();
  });
  await gecko.pressKey('Tab');
  const sabotagedFocus = await gecko.call(() => {
    const snap = window.__W24__.inspectFocusedElement('sabotaged-no-ring');
    document.getElementById('w24-neg-low-contrast-chip')?.remove();
    document.getElementById('w24-neg-no-focus-ring')?.remove();
    document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:qa-record"]')?.setAttribute('aria-pressed', 'false');
    return snap;
  });

  t.diagnostic(`Negative Control clean=${JSON.stringify(negResult.clean)} sabotaged=${JSON.stringify(negResult.sabotaged)} sabotagedFocus=${JSON.stringify(sabotagedFocus)}`);

  assert.equal(negResult.clean.ok, true, 'Baseline before negative-control injection must be clean');
  assert.equal(negResult.sabotaged.ok, false, 'Evaluator MUST fail on sabotaged DOM');
  assert.equal(negResult.sabotaged.contrastViolations.length, 1, 'Must detect exact low-contrast gray-on-gray chip');
  assert.equal(negResult.sabotaged.contrastViolations[0].selector, '#w24-neg-low-contrast-chip');
  assert.ok(
    negResult.sabotaged.contrastViolations[0].ratio < 2.5,
    `Expected sabotaged chip ratio < 2.5:1, got ${negResult.sabotaged.contrastViolations[0].ratio}:1`,
  );
  assert.ok(
    negResult.sabotaged.ariaViolations.some(v => v.code === 'missing_or_invalid_aria_pressed'),
    `Must catch missing aria-pressed deterministically, got ${JSON.stringify(negResult.sabotaged.ariaViolations)}`,
  );
  assert.equal(sabotagedFocus.id, 'w24-neg-no-focus-ring');
  assert.equal(sabotagedFocus.outlineStyle, 'none', 'Focus-ring inspector must catch outline: none deterministically');
  assert.equal(sabotagedFocus.outlineContrast, 0);
});
