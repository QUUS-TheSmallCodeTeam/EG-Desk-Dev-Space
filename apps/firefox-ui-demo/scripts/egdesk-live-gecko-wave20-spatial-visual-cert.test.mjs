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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave20-screenshots-'));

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
    ['layout.css.devPixelsPerPx', '1.0'],
  ];
  return prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n';
}

function buildHarnessHtml() {
  return `<!DOCTYPE html>
<html lang="ko" class="egd-design-virtual" data-egd-theme="light" data-egd-card-chrome-layer="1" data-egd-n3opt-d="1">
<head>
  <meta charset="utf-8" />
  <title>EG-Desk Wave 20 Live Headless Gecko Certification</title>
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
      <div id="egd-window-controls" aria-label="창 제어">
        <button type="button" class="egd-window-control egd-window-control-close" aria-label="닫기"></button>
        <button type="button" class="egd-window-control egd-window-control-minimize" aria-label="최소화"></button>
        <button type="button" class="egd-window-control egd-window-control-zoom" aria-label="확대"></button>
      </div>
      <div class="egd-rail-window-divider" aria-hidden="true"></div>
      <div class="egd-rail-switcher">
        <span class="egd-rail-desk-dot" aria-hidden="true"></span>
        <span class="egd-rail-desk-name">EG-Desk</span>
        <span class="egd-rail-agenda-name">Dev-Space 실반영 보드</span>
      </div>
      <div class="egd-vpc-host-pill" role="group" aria-label="작업 호스트">
        <button type="button" class="egd-vpc-host-pill-btn" aria-pressed="true">내 PC</button>
        <button type="button" class="egd-vpc-host-pill-btn" aria-pressed="false">가상 PC</button>
      </div>
    </div>
    <div class="egd-rail-section egd-rail-center">
      <div class="egd-rail-search" style="display:flex;align-items:center;gap:8px;padding:4px 12px;min-width:160px;max-width:340px;width:100%;">
        <span style="font-size:12px;color:var(--egd-on-surface-variant);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">카드 · 파일 · 온톨로지 검색</span>
        <span class="egd-rail-kbd" style="font-size:11px;padding:1px 6px;">⌘K</span>
      </div>
    </div>
    <div class="egd-rail-section egd-rail-right">
      <span id="egd-cert-zoom-chip" class="egd-vpc-provenance-chip">100% · Wave 20</span>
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
    import * as CanvasLayout from '/overlay/resources/EGDeskCanvasLayout.sys.mjs';
    import * as VisualAudit from '/overlay/resources/EGDeskVisualAudit.sys.mjs';
    import * as SurfaceState from '/overlay/resources/EGDeskSurfaceState.sys.mjs';
    import * as CardChromeLayer from '/overlay/resources/EGDeskCardChromeLayer.sys.mjs';

    window.__EGD__ = {
      VisualWidgets,
      CanvasLayout,
      VisualAudit,
      SurfaceState,
      CardChromeLayer,
      ready: true,
    };
  </script>
</body>
</html>`;
}

async function startLocalOverlayServer() {
  const html = buildHarnessHtml();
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

async function launchScreenshotGecko({ prefix = 'wave20-cert-gecko-', timeoutMs = 40000 } = {}) {
  const binary = findFirefoxBinary();
  if (!binary) {
    const err = new Error('Firefox unavailable: set EGDESK_FIREFOX_BIN to a Firefox executable');
    err.code = 'EGECKO_UNAVAILABLE';
    throw err;
  }

  const server = await startLocalOverlayServer();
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
    fs.writeFileSync(path.join(profile, 'user.js'), buildIsolatedUserJs(), 'utf8');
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
        throw new Error('Timed out waiting for Wave 20 Gecko harness modules to load');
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
// Exact CEO Dev-Space 6-Card Specs
// ============================================================================

function buildOntologyArchitectureSpec() {
  return {
    id: 'map.egdesk_dev_space_architecture',
    widgetType: 'diagram',
    variant: 'flow',
    title: '시딩된 실개발 온톨로지 구조',
    subtitle: 'map.egdesk_dev_space_architecture · 계층·통신·실개발 맥락',
    nodes: [
      { id: 'design_system', label: '디자인 시스템', sublabel: '토큰 · 접근성 규격', tone: 'primary' },
      { id: 'firefox_overlay', label: 'Firefox 오버레이', sublabel: 'eg-desk-surface.uc.js', tone: 'primary' },
      { id: 'desk_http', label: 'Desk HTTP 브리지', sublabel: '127.0.0.1 로컬 API', tone: 'neutral' },
      { id: 'mcp_stdio', label: 'MCP 도구 서버', sublabel: '에이전트 툴 라우터', tone: 'neutral' },
      { id: 'membrain', label: 'Membrain 온톨로지', sublabel: '실개발 지식 그래프', tone: 'good' },
      { id: 'agent_runtime', label: 'AI 코딩 에이전트', sublabel: '검증 · 자율 구현', tone: 'good' },
      { id: 'dev_workspace', label: '실개발 워크스페이스', sublabel: '코드 · 회귀 테스트', tone: 'warn' },
    ],
    edges: [
      { from: 'design_system', to: 'firefox_overlay', label: '반영' },
      { from: 'firefox_overlay', to: 'desk_http', label: '연결됨' },
      { from: 'desk_http', to: 'mcp_stdio', label: '의존' },
      { from: 'membrain', to: 'agent_runtime', label: '근거' },
      { from: 'mcp_stdio', to: 'agent_runtime', label: '연결됨' },
      { from: 'agent_runtime', to: 'dev_workspace', label: '반영' },
      { from: 'dev_workspace', to: 'membrain', label: '근거' },
      { from: 'firefox_overlay', to: 'membrain', label: '의존' },
    ],
  };
}

function buildLongLabelOntologyStressSpec() {
  return {
    id: 'map.egdesk_dev_space_architecture_long',
    widgetType: 'diagram',
    variant: 'flow',
    title: '시딩된 실개발 온톨로지 구조 (긴 엣지 라벨)',
    subtitle: 'EG-Desk-Dev-Space 계층·통신·실개발 맥락 아키텍처',
    nodes: [
      { id: 'design_system', label: 'EG-Desk 디자인 시스템', sublabel: '토큰 · 접근성 규격', tone: 'primary' },
      { id: 'firefox_overlay', label: 'Firefox 오버레이 캔버스', sublabel: 'eg-desk-surface.uc.js', tone: 'primary' },
      { id: 'desk_http', label: 'Desk HTTP 로컬 서버', sublabel: '127.0.0.1 브리지', tone: 'neutral' },
      { id: 'mcp_stdio', label: 'MCP Stdio 도구 서버', sublabel: '에이전트 툴 라우터', tone: 'neutral' },
      { id: 'membrain', label: 'Membrain 온톨로지 저장소', sublabel: '실개발 지식 그래프', tone: 'good' },
      { id: 'agent_runtime', label: 'AI 코딩 에이전트', sublabel: '검증 · 자율 구현', tone: 'good' },
      { id: 'dev_workspace', label: '실개발 워크스페이스', sublabel: '코드 · 회귀 테스트', tone: 'warn' },
    ],
    edges: [
      { from: 'design_system', to: 'firefox_overlay', label: 'UX·캔버스 원칙' },
      { from: 'firefox_overlay', to: 'desk_http', label: '실시간 SSE' },
      { from: 'desk_http', to: 'mcp_stdio', label: 'JSON-RPC' },
      { from: 'membrain', to: 'agent_runtime', label: '실개발 맥락 주입' },
      { from: 'mcp_stdio', to: 'agent_runtime', label: '도구 호출 응답' },
      { from: 'agent_runtime', to: 'dev_workspace', label: '패치 · 회귀 검증' },
      { from: 'dev_workspace', to: 'membrain', label: '구조 변경 동기화' },
      { from: 'firefox_overlay', to: 'membrain', label: '온톨로지 맥락 조회' },
    ],
  };
}

function buildStatusDashboardTableSpec() {
  return {
    id: 'wgt-03443a69-status-board',
    widgetType: 'compare',
    variant: 'matrix',
    title: '03443a69 실반영 관제판',
    subtitle: '실반영 커밋 03443a69 핵심 레인 검증 및 라이브 적용 현황',
    columns: ['반영 상태', '핵심 변경 범위', '자동 검증 결과'],
    rows: [
      {
        label: '내부 위젯 공간 설계',
        recommended: true,
        cells: [
          { text: '실반영 완료', tone: 'good' },
          { text: 'CJK 메트릭 · 엣지 충돌 회피', tone: 'neutral' },
          { text: 'PASS (0px² 겹침)', tone: 'good' },
        ],
      },
      {
        label: '전체 보드 맥락 배치',
        cells: [
          { text: '실반영 완료', tone: 'good' },
          { text: '토폴로지 · 32px 크롬바 보호', tone: 'neutral' },
          { text: 'PASS (26/26 통과)', tone: 'good' },
        ],
      },
      {
        label: '2계층 시각 자기검증',
        cells: [
          { text: '실반영 완료', tone: 'good' },
          { text: '요소 인벤토리 · 비평 루프', tone: 'neutral' },
          { text: 'PASS (28/28 통과)', tone: 'good' },
        ],
      },
      {
        label: '차분한 VPC 호스트',
        cells: [
          { text: '검증 진행 중', tone: 'warn' },
          { text: '기본 로컬 · 온디맨드 전환', tone: 'primary' },
          { text: 'PASS (19/19 통과)', tone: 'good' },
        ],
      },
    ],
  };
}

function buildThreePanelArtboardSpec() {
  return {
    id: 'wgt-devspace-artboard',
    widgetType: 'diagram',
    variant: 'artboard',
    title: '2계층 시각 자기검증 아키텍처',
    subtitle: '정적 기하 감사 → 블라인드 시각 비평 → 자동 보정 루프',
    badge: 'Wave 20 인증',
    panels: [
      {
        step: '1',
        eyebrow: 'LAYER A',
        title: '정밀 DOM 기하 감사',
        tone: 'primary',
        svg: {
          viewBox: '0 0 220 120',
          children: [
            { tag: 'rect', attrs: { x: '12', y: '16', width: '92', height: '42', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
            { tag: 'text', attrs: { x: '58', y: '41', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '노드 박스' },
            { tag: 'rect', attrs: { x: '116', y: '62', width: '92', height: '42', rx: '8', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-outline)' } },
            { tag: 'text', attrs: { x: '162', y: '87', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '0px² 겹침' },
          ],
        },
        rules: [{ key: '글꼴 하한', value: '11px 이상', tone: 'good' }],
      },
      {
        step: '2',
        eyebrow: 'PLACEMENT',
        title: '전체 보드 맥락 배치',
        tone: 'good',
        svg: {
          viewBox: '0 0 220 120',
          children: [
            { tag: 'rect', attrs: { x: '14', y: '18', width: '80', height: '80', rx: '8', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-outline)' } },
            { tag: 'text', attrs: { x: '54', y: '62', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '앵커' },
            { tag: 'rect', attrs: { x: '120', y: '18', width: '86', height: '80', rx: '8', fill: 'var(--egd-success-bg)', stroke: 'var(--egd-success-ink)' } },
            { tag: 'text', attrs: { x: '163', y: '62', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '빈 포켓' },
          ],
        },
        rules: [{ key: '최소 여백', value: '48px + 32px', tone: 'good' }],
      },
      {
        step: '3',
        eyebrow: 'VERIFY',
        title: '게코 실측 통과',
        tone: 'neutral',
        svg: {
          viewBox: '0 0 220 120',
          children: [
            { tag: 'circle', attrs: { cx: '110', cy: '60', r: '38', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
            { tag: 'text', attrs: { x: '110', y: '64', 'text-anchor': 'middle', 'font-size': '12', fill: 'var(--egd-on-surface)' }, text: 'PASS' },
          ],
        },
        rules: [{ key: '크롬 충돌', value: '0건', tone: 'good' }],
      },
    ],
    footer: '모든 위젯·아트보드·크롬바는 0px² 겹침 원칙을 준수합니다',
  };
}

function buildContextualVerificationWidgetSpec(version = 1) {
  return {
    id: 'wgt-contextual-live-verify',
    widgetType: 'chart',
    variant: 'bar',
    title: version === 1 ? '실반영 검증 지표' : '실반영 검증 지표 (v2 갱신)',
    subtitle: version === 1
      ? 'card-dev-files · card-dev-chat 앵커 맥락 배치'
      : '동일 주제 재요청 → 제자리 갱신 완료 (중복 0건)',
    unit: '%',
    max: 100,
    items: [
      { label: '위젯 공간 감사', value: 100, tone: 'good' },
      { label: '보드 배치 정밀도', value: 100, tone: 'primary' },
      { label: '게코 실측 통과율', value: version === 1 ? 96 : 100, tone: 'good' },
    ],
  };
}

// Executed inside real Headless Gecko to mount the live 6-card Dev-Space board
// using REAL EGDeskVisualWidgets, EGDeskCanvasLayout, EGDeskVisualAudit, and EGDeskCardChromeLayer rules.
function installDevSpaceBoardRuntime(ontoSpec, tableSpec, artboardSpec) {
  const { VisualWidgets, CanvasLayout, VisualAudit, CardChromeLayer } = window.__EGD__;
  const viewport = document.getElementById('egd-canvas-viewport');
  const canvasLayer = document.getElementById('egd-canvas-layer');
  const chromeLayer = document.getElementById('egd-card-chrome-layer');
  const zoomChip = document.getElementById('egd-cert-zoom-chip');

  canvasLayer.replaceChildren();
  chromeLayer.replaceChildren();

  const ontoRec = VisualWidgets.computeWidgetRecommendedSize(ontoSpec);
  const tableRec = VisualWidgets.computeWidgetRecommendedSize(tableSpec);
  const artboardRec = VisualWidgets.computeWidgetRecommendedSize(artboardSpec);

  const state = {
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
    cards: new Map(),
    connectors: [
      { id: 'conn-files-chat', from: { kind: 'card', id: 'card-dev-files' }, to: { kind: 'card', id: 'card-dev-chat' }, kind: 'reference' },
      { id: 'conn-onto-files', from: { kind: 'card', id: 'card-ontology-graph' }, to: { kind: 'card', id: 'card-dev-files' }, kind: 'flow' },
    ],
  };

  function makeChromeItem(cardRec) {
    if (cardRec.chromeless) return null;
    const item = document.createElement('div');
    item.className = 'egd-card-chrome-item';
    item.setAttribute('data-card-id', cardRec.id);
    if (cardRec.active) item.setAttribute('data-active', '1');

    const bar = document.createElement('div');
    bar.className = 'egd-card-chrome-bar';
    const grip = document.createElement('span');
    grip.className = 'egd-card-chrome-grip';
    grip.textContent = '⋮⋮';
    const title = document.createElement('span');
    title.className = 'egd-card-chrome-title';
    title.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;';
    title.textContent = cardRec.title;
    const badge = document.createElement('span');
    badge.className = 'egd-card-chrome-kind-icon egd-widget-badge';
    badge.textContent = cardRec.kindLabel;
    bar.append(grip, title, badge);
    item.append(bar);
    chromeLayer.append(item);
    return item;
  }

  function applyCardWorldStyle(rec) {
    const el = rec.el;
    el.style.left = `${rec.rect.x}px`;
    el.style.top = `${rec.rect.y}px`;
    el.style.width = `${rec.rect.width}px`;
    el.style.height = `${rec.rect.height}px`;
  }

  function syncChromeLayer() {
    const { zoom } = state.camera;
    const vpRect = viewport.getBoundingClientRect();
    const lowZoomThreshold = CardChromeLayer?.CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD ?? 0.405;
    for (const rec of state.cards.values()) {
      if (!rec.chromeEl) continue;
      // Mirror EGDeskCardChromeLayer.computeCardScreenRect: align chrome item to actual card gBCR.
      const sr = CardChromeLayer.computeCardScreenRect(rec.el, vpRect, state.camera);
      if (sr) {
        rec.chromeEl.style.left = `${sr.left}px`;
        rec.chromeEl.style.top = `${sr.top}px`;
        rec.chromeEl.style.width = `${sr.width}px`;
        rec.chromeEl.style.height = `${sr.height}px`;
      }
      if (zoom <= lowZoomThreshold) {
        rec.chromeEl.setAttribute('data-chrome-low-zoom', rec.active ? 'compact' : 'rail');
      } else {
        rec.chromeEl.removeAttribute('data-chrome-low-zoom');
      }
    }
  }

  function setCamera({ pan = { x: 0, y: 0 }, zoom = 1 } = {}) {
    state.camera = { pan: { x: pan.x, y: pan.y }, zoom };
    viewport.style.setProperty('--egd-camera-zoom', String(zoom));
    viewport.style.setProperty('--egd-camera-pan-x', `${pan.x}px`);
    viewport.style.setProperty('--egd-camera-pan-y', `${pan.y}px`);
    canvasLayer.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    if (zoomChip) zoomChip.textContent = `${Math.round(zoom * 100)}% · Wave 20`;
    syncChromeLayer();
  }

  function mountWidgetCard({ id, title, kindLabel, kind = 'widget', topic = null, anchorIds = [], rect, spec, chromeless = false, active = false }) {
    const card = document.createElement('section');
    card.id = id;
    card.setAttribute('data-card-id', id);
    if (chromeless) card.setAttribute('data-chromeless', 'true');
    card.className = [
      'egd-canvas-card',
      'egd-desk-window',
      'egd-widget-card',
      `egd-widget-card-${spec.widgetType}`,
      chromeless ? 'egd-widget-card-artboard egd-widget-chromeless' : '',
      active ? 'egd-entity-active' : '',
    ].filter(Boolean).join(' ');
    const body = document.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    const rendered = VisualWidgets.renderVisualWidget(document, spec);
    if (!rendered.ok) throw new Error(`renderVisualWidget failed for ${id}: ${rendered.error}`);
    body.append(rendered.element);
    card.append(body);
    canvasLayer.append(card);

    const rec = {
      id,
      kind,
      kindLabel,
      title,
      topic,
      anchorIds: [...anchorIds],
      rect: { ...rect },
      chromeless,
      active,
      isArtifact: true,
      widgetType: spec.widgetType,
      variant: spec.variant,
      el: card,
      bodyEl: body,
      chromeEl: null,
    };
    applyCardWorldStyle(rec);
    rec.chromeEl = makeChromeItem(rec);
    state.cards.set(id, rec);
    return rec;
  }

  function updateWidgetCardInPlace(id, nextSpec, { title, topic, anchorIds } = {}) {
    const rec = state.cards.get(id);
    if (!rec) throw new Error(`Unknown card for update: ${id}`);
    const rendered = VisualWidgets.renderVisualWidget(document, nextSpec);
    if (!rendered.ok) throw new Error(`renderVisualWidget update failed for ${id}: ${rendered.error}`);
    rec.bodyEl.replaceChildren(rendered.element);
    if (title) {
      rec.title = title;
      const titleNode = rec.chromeEl?.querySelector('.egd-card-chrome-title');
      if (titleNode) titleNode.textContent = title;
    }
    if (topic) rec.topic = topic;
    if (Array.isArray(anchorIds)) rec.anchorIds = [...anchorIds];
    return rec;
  }

  function mountFileCard({ id, title, rect }) {
    const card = document.createElement('section');
    card.id = id;
    card.setAttribute('data-card-id', id);
    card.className = 'egd-canvas-card egd-desk-window egd-file-card';

    const body = document.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body';
    body.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;padding:10px 12px;gap:8px;box-sizing:border-box;';

    const toolbar = document.createElement('div');
    toolbar.className = 'egdesk-file-toolbar';
    toolbar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:6px;border-bottom:1px solid var(--egd-outline-variant);';
    const pathHeading = document.createElement('h4');
    pathHeading.style.cssText = 'margin:0;font-size:12px;font-weight:700;color:var(--egd-on-surface);';
    pathHeading.textContent = 'overlay/resources/';
    const statusBadge = document.createElement('span');
    statusBadge.className = 'egd-widget-badge';
    statusBadge.textContent = '실반영 3개';
    toolbar.append(pathHeading, statusBadge);

    const list = document.createElement('ul');
    list.style.cssText = 'margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px;';
    for (const fname of [
      'EGDeskVisualWidgets.sys.mjs — 내부 공간·충돌 회피',
      'EGDeskCanvasLayout.sys.mjs — 전체 보드 맥락 배치',
      'EGDeskVisualAudit.sys.mjs — 2계층 기하 감사 엔진',
    ]) {
      const li = document.createElement('li');
      li.style.cssText = 'padding:6px 8px;border-radius:7px;background:var(--egd-window-alt);border:1px solid var(--egd-outline-variant);font-size:11.5px;line-height:1.35;color:var(--egd-on-surface);';
      li.textContent = fname;
      list.append(li);
    }

    body.append(toolbar, list);
    card.append(body);
    canvasLayer.append(card);

    const rec = {
      id,
      kind: 'file',
      kindLabel: '파일',
      title,
      topic: null,
      anchorIds: [],
      rect: { ...rect },
      chromeless: false,
      active: false,
      isArtifact: false,
      el: card,
      bodyEl: body,
      chromeEl: null,
    };
    applyCardWorldStyle(rec);
    rec.chromeEl = makeChromeItem(rec);
    state.cards.set(id, rec);
    return rec;
  }

  function mountChatCard({ id, title, rect, active = true }) {
    const card = document.createElement('section');
    card.id = id;
    card.setAttribute('data-card-id', id);
    card.className = `egd-canvas-card egd-desk-window egd-chat-card${active ? ' egd-entity-active' : ''}`;

    const body = document.createElement('div');
    body.className = 'egd-chat-card-body';
    body.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;padding:12px;gap:10px;box-sizing:border-box;overflow:hidden;';

    const userMsg = document.createElement('p');
    userMsg.className = 'egd-codex-bubble egd-codex-bubble-user';
    userMsg.style.cssText = 'margin:0;align-self:flex-end;max-width:88%;';
    userMsg.textContent = '03443a69 실반영 보드의 6개 카드 겹침·글자 잘림 여부를 게코 실측으로 검증해줘.';

    const assistantMsg = document.createElement('p');
    assistantMsg.className = 'egd-codex-bubble egd-codex-bubble-assistant';
    assistantMsg.style.cssText = 'margin:0;align-self:flex-start;max-width:92%;';
    assistantMsg.textContent = '내부 위젯 공간 설계와 전체 보드 맥락 배치 엔진을 연결했습니다. 32px 크롬바와 HUD 안전 영역까지 0px² 겹침을 실측 검증합니다.';

    const followupMsg = document.createElement('p');
    followupMsg.className = 'egd-codex-bubble egd-codex-bubble-assistant';
    followupMsg.style.cssText = 'margin:0;align-self:flex-start;max-width:92%;';
    followupMsg.textContent = '앵커 카드(파일·대화) 옆 빈 포켓에 실반영 검증 카드를 생성하고 동일 주제 재요청 시 제자리 갱신합니다.';

    const composer = document.createElement('div');
    composer.className = 'egd-codex-input-row';
    composer.style.cssText = 'margin-top:auto;display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border:1px solid var(--egd-outline-variant);';
    const promptHint = document.createElement('span');
    promptHint.style.cssText = 'font-size:12px;color:var(--egd-on-surface-variant);';
    promptHint.textContent = '에이전트에게 다음 검증 지시 입력';
    const sendChip = document.createElement('span');
    sendChip.className = 'egd-widget-badge';
    sendChip.textContent = '검증 실행';
    composer.append(promptHint, sendChip);

    body.append(userMsg, assistantMsg, followupMsg, composer);
    card.append(body);
    canvasLayer.append(card);

    const rec = {
      id,
      kind: 'chat',
      kindLabel: '대화',
      title,
      topic: null,
      anchorIds: [],
      rect: { ...rect },
      chromeless: false,
      active,
      isArtifact: false,
      el: card,
      bodyEl: body,
      chromeEl: null,
    };
    applyCardWorldStyle(rec);
    rec.chromeEl = makeChromeItem(rec);
    state.cards.set(id, rec);
    return rec;
  }

  function mountMemoCard({ id, title, rect }) {
    const card = document.createElement('section');
    card.id = id;
    card.setAttribute('data-card-id', id);
    card.className = 'egd-canvas-card egd-desk-window egd-memo-card';

    const body = document.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body';
    body.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;padding:12px 14px;gap:8px;box-sizing:border-box;overflow:hidden;';

    const h4 = document.createElement('h4');
    h4.style.cssText = 'margin:0;font-size:13px;font-weight:700;color:var(--egd-on-surface);';
    h4.textContent = 'Wave 20 게코 인증 체크리스트';

    const ul = document.createElement('ul');
    ul.style.cssText = 'margin:0;padding-left:18px;display:flex;flex-direction:column;gap:5px;font-size:12px;line-height:1.4;color:var(--egd-on-surface);';
    for (const itemText of [
      '7노드 한국어 온톨로지 엣지 라벨 0px² 겹침 확인',
      '320px 좁은 표 가로 스크롤 및 96px 열 보호 확인',
      '32px 크롬바·HUD 안전영역 충돌 0건 검증 완료',
    ]) {
      const li = document.createElement('li');
      li.textContent = itemText;
      ul.append(li);
    }

    body.append(h4, ul);
    card.append(body);
    canvasLayer.append(card);

    const rec = {
      id,
      kind: 'memo',
      kindLabel: '메모',
      title,
      topic: 'release-checklist',
      anchorIds: [],
      rect: { ...rect },
      chromeless: false,
      active: false,
      isArtifact: true,
      el: card,
      bodyEl: body,
      chromeEl: null,
    };
    applyCardWorldStyle(rec);
    rec.chromeEl = makeChromeItem(rec);
    state.cards.set(id, rec);
    return rec;
  }

  // Dynamically compute exact 6-card Dev-Space world layout from recommended sizes
  // with >= 48px world gaps + 32px chrome bar clearances (and defensive +2px border clearance).
  const GAP = 48;
  const CHROME = 32;
  const BORDER_GUARD = 2;

  const ontoX = 24;
  const ontoY = 92; // chrome bar spans 60..92 (>= 8px below 52px top rail)
  const rightColX = ontoX + ontoRec.width + BORDER_GUARD + GAP;
  const rightColW = 380; // rightColX (~957) + 380 + 2 = 1339, clear of #egd-canvas-design-bar at 1362
  const filesH = 250; // respects CSS .egd-canvas-card min-height: 250px
  const chatY = ontoY + filesH + BORDER_GUARD + GAP + CHROME;
  const chatH = 420; // respects CSS .egd-chat-card min-height: 420px; x: 957..1337 clear of centered #egd-dock
  const memoY = ontoY + ontoRec.height + BORDER_GUARD + GAP + CHROME;
  const memoH = 210;
  const row2Y = Math.max(chatY + chatH, memoY + memoH) + GAP + CHROME + 48;
  const artboardX = ontoX + tableRec.width + BORDER_GUARD + GAP;

  mountWidgetCard({
    id: 'card-ontology-graph',
    title: ontoSpec.title,
    kindLabel: '도식',
    topic: 'ontology-architecture',
    rect: { x: ontoX, y: ontoY, width: ontoRec.width, height: ontoRec.height },
    spec: ontoSpec,
  });

  mountFileCard({
    id: 'card-dev-files',
    title: 'EG-Desk 실개발 파일',
    rect: { x: rightColX, y: ontoY, width: rightColW, height: filesH },
  });

  mountChatCard({
    id: 'card-dev-chat',
    title: '이지데스크 개발 대화',
    rect: { x: rightColX, y: chatY, width: rightColW, height: chatH },
    active: true,
  });

  mountMemoCard({
    id: 'card-memo',
    title: '실반영 검증 메모',
    rect: { x: ontoX, y: memoY, width: 400, height: memoH },
  });

  mountWidgetCard({
    id: 'card-status-table',
    title: tableSpec.title,
    kindLabel: '비교',
    topic: 'status-dashboard',
    rect: { x: ontoX, y: row2Y, width: tableRec.width, height: tableRec.height },
    spec: tableSpec,
  });

  mountWidgetCard({
    id: 'card-artboard',
    title: artboardSpec.title,
    kindLabel: '아트보드',
    kind: 'artboard',
    topic: 'visual-audit-artboard',
    rect: { x: artboardX, y: row2Y - CHROME, width: artboardRec.width, height: artboardRec.height },
    spec: artboardSpec,
    chromeless: true,
  });

  setCamera({ pan: { x: 0, y: 0 }, zoom: 1 });

  function getHudRects() {
    const out = [];
    for (const id of ['egd-desk-rail', 'egd-dock', 'egd-canvas-design-bar']) {
      const el = document.getElementById(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        out.push({ id, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } });
      }
    }
    return out;
  }

  function measureCardOuterScreenRect(rec) {
    const r = rec.el.getBoundingClientRect();
    const rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    if (!rec.chromeless && rec.chromeEl) {
      const bar = rec.chromeEl.querySelector('.egd-card-chrome-bar');
      const br = bar ? bar.getBoundingClientRect() : null;
      if (br && br.height > 0) {
        const top = Math.min(rect.top, br.top);
        const bottom = Math.max(rect.bottom, br.bottom);
        return {
          left: Math.min(rect.left, br.left),
          top,
          right: Math.max(rect.right, br.right),
          bottom,
          width: Math.max(rect.right, br.right) - Math.min(rect.left, br.left),
          height: bottom - top,
          chromeBarHeight: Math.round(br.height * 100) / 100,
        };
      }
    }
    return { ...rect, chromeBarHeight: 0 };
  }

  function rectOverlapPx2(a, b) {
    const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    if (ox <= 0.5) return 0;
    const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (oy <= 0.5) return 0;
    return Math.round(ox * oy * 100) / 100;
  }

  // Strictly runs REAL, UNFILTERED EGDeskVisualAudit.extractVisualElementInventory
  // and auditVisualRegionGeometry — ZERO workarounds or element stripping.
  function auditCardInGecko(cardId, { zoom = state.camera.zoom, includeNeighbors = true, includeHud = true } = {}) {
    const rec = state.cards.get(cardId);
    if (!rec) throw new Error(`auditCardInGecko: unknown cardId ${cardId}`);
    const ownRect = measureCardOuterScreenRect(rec);
    const neighborCardRects = includeNeighbors
      ? [...state.cards.values()].filter(c => c.id !== cardId).map(c => ({ id: c.id, rect: measureCardOuterScreenRect(c) }))
      : [];
    const hudRects = includeHud ? getHudRects() : [];

    const inv = VisualAudit.extractVisualElementInventory(rec.el, {
      cardId: rec.id,
      cardRect: ownRect,
      zoom,
    });
    const audit = VisualAudit.auditVisualRegionGeometry(inv, {
      neighborCardRects,
      hudRects,
    });

    // Also compute diagnostic-only breakdown excluding <col> (does NOT change `ok` or `defects`!)
    const nonColInv = {
      ...inv,
      elements: inv.elements.filter(e => e.tag !== 'col' && e.role !== 'table-col'),
    };
    const nonColDiag = VisualAudit.auditVisualRegionGeometry(nonColInv, {
      neighborCardRects,
      hudRects,
    });

    const body = rec.bodyEl;
    const bodyClipX = body ? Math.max(0, Math.round((body.scrollWidth - body.clientWidth) * 100) / 100) : 0;
    const bodyClipY = body ? Math.max(0, Math.round((body.scrollHeight - body.clientHeight) * 100) / 100) : 0;

    return {
      cardId: rec.id,
      chromeless: rec.chromeless,
      chromeBarHeight: ownRect.chromeBarHeight,
      outerRect: ownRect,
      elementCount: audit.elements.length,
      colElementCount: inv.elements.filter(e => e.tag === 'col' || e.role === 'table-col').length,
      ok: audit.ok,
      defectCount: audit.defectCount,
      defects: audit.defects,
      byCode: audit.summary.byCode,
      nonColDiagnosticOk: nonColDiag.ok,
      nonColDiagnosticDefects: nonColDiag.defects,
      bodyClipX,
      bodyClipY,
    };
  }

  function focusCardInSafeViewport(cardId, { zoom = 1 } = {}) {
    const rec = state.cards.get(cardId);
    if (!rec) throw new Error(`Unknown card ${cardId}`);
    const hud = getHudRects();
    const rail = hud.find(h => h.id === 'egd-desk-rail')?.rect;
    const dock = hud.find(h => h.id === 'egd-dock')?.rect;
    const designBar = hud.find(h => h.id === 'egd-canvas-design-bar')?.rect;
    const safeLeft = 16;
    const safeTop = Math.ceil((rail?.bottom ?? 52) + 12);
    const safeRight = Math.floor((designBar?.left ?? window.innerWidth) - 16);
    const safeBottom = Math.floor((dock?.top ?? window.innerHeight) - 14);
    const safeW = Math.max(100, safeRight - safeLeft);
    const safeH = Math.max(100, safeBottom - safeTop);

    const chromeTop = rec.chromeless ? 0 : 32;
    const fpW = rec.rect.width * zoom;
    const fpH = rec.rect.height * zoom + chromeTop;
    const targetLeft = safeLeft + Math.max(0, Math.floor((safeW - fpW) / 2));
    const targetFpTop = safeTop + Math.max(0, Math.floor((safeH - fpH) / 2));
    const panX = Math.round(targetLeft - rec.rect.x * zoom);
    const panY = Math.round((targetFpTop + chromeTop) - rec.rect.y * zoom);
    setCamera({ pan: { x: panX, y: panY }, zoom });
  }

  function fitAllCardsInSafeViewport() {
    const hud = getHudRects();
    const rail = hud.find(h => h.id === 'egd-desk-rail')?.rect;
    const dock = hud.find(h => h.id === 'egd-dock')?.rect;
    const designBar = hud.find(h => h.id === 'egd-canvas-design-bar')?.rect;
    const safeLeft = 16;
    const safeTop = Math.ceil((rail?.bottom ?? 52) + 44); // room for top row chrome bar
    const safeRight = Math.floor((designBar?.left ?? window.innerWidth) - 16);
    const safeBottom = Math.floor((dock?.top ?? window.innerHeight) - 14);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const rec of state.cards.values()) {
      const chromeWorld = rec.chromeless ? 0 : 32;
      minX = Math.min(minX, rec.rect.x);
      minY = Math.min(minY, rec.rect.y - chromeWorld);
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
    return { zoom, pan: { x: panX, y: panY }, safeBox: { left: safeLeft, top: safeTop, right: safeRight, bottom: safeBottom } };
  }

  function checkAllOuterPairsAndHud({ onlyVisibleInViewport = false } = {}) {
    const hudRects = getHudRects();
    const recs = [...state.cards.values()];
    const outerRects = recs.map(r => ({ id: r.id, rect: measureCardOuterScreenRect(r) }));
    const cardCollisions = [];
    for (let i = 0; i < outerRects.length; i += 1) {
      for (let j = i + 1; j < outerRects.length; j += 1) {
        const ov = rectOverlapPx2(outerRects[i].rect, outerRects[j].rect);
        if (ov > 0) {
          cardCollisions.push({ a: outerRects[i].id, b: outerRects[j].id, overlapPx2: ov });
        }
      }
    }
    const hudOcclusions = [];
    const vpBox = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    for (const item of outerRects) {
      if (onlyVisibleInViewport && rectOverlapPx2(item.rect, vpBox) === 0) continue;
      for (const hud of hudRects) {
        const ov = rectOverlapPx2(item.rect, hud.rect);
        if (ov > 0) {
          hudOcclusions.push({ cardId: item.id, hudId: hud.id, overlapPx2: ov, cardRect: item.rect, hudRect: hud.rect });
        }
      }
    }
    return { cardCollisions, hudOcclusions, outerRects, hudRects };
  }

  function checkTopRailWrapping() {
    const items = [
      ...document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn'),
      ...document.querySelectorAll('#egd-desk-rail .egd-vpc-provenance-chip'),
    ];
    return items.map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const fontSize = parseFloat(cs.fontSize) || 11;
      const lineH = parseFloat(cs.lineHeight) || (fontSize * 1.25);
      const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      const contentH = Math.round((r.height - padV) * 100) / 100;
      return {
        className: el.className,
        text: el.textContent.trim(),
        whiteSpace: cs.whiteSpace,
        height: Math.round(r.height * 100) / 100,
        contentH,
        lineH: Math.round(lineH * 100) / 100,
        wrappedToMultipleLines: contentH > lineH * 1.5,
      };
    });
  }

  function buildTopographyInput({ hudInsets } = {}) {
    const hud = getHudRects();
    const rail = hud.find(h => h.id === 'egd-desk-rail')?.rect;
    const dock = hud.find(h => h.id === 'egd-dock')?.rect;
    const designBar = hud.find(h => h.id === 'egd-canvas-design-bar')?.rect;
    const measuredInsets = hudInsets || {
      top: Math.ceil((rail?.bottom ?? 52) + 8),
      left: 24,
      right: Math.ceil((window.innerWidth - (designBar?.left ?? window.innerWidth)) + 12),
      bottom: Math.ceil((window.innerHeight - (dock?.top ?? window.innerHeight)) + 10),
    };
    return {
      cards: [...state.cards.values()].map(c => ({
        id: c.id,
        kind: c.kind,
        title: c.title,
        topic: c.topic,
        anchorIds: c.anchorIds,
        chromeless: c.chromeless,
        isArtifact: c.isArtifact,
        active: c.active,
        rect: { ...c.rect },
      })),
      connectors: state.connectors,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      camera: { pan: { ...state.camera.pan }, zoom: state.camera.zoom },
      hudInsets: measuredInsets,
    };
  }

  window.__CERT__ = {
    state,
    ontoRec,
    tableRec,
    artboardRec,
    setCamera,
    syncChromeLayer,
    mountWidgetCard,
    updateWidgetCardInPlace,
    getHudRects,
    measureCardOuterScreenRect,
    rectOverlapPx2,
    auditCardInGecko,
    focusCardInSafeViewport,
    fitAllCardsInSafeViewport,
    checkAllOuterPairsAndHud,
    checkTopRailWrapping,
    buildTopographyInput,
  };

  return {
    cardCount: state.cards.size,
    ontoRec,
    tableRec,
    artboardRec,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
}

// ============================================================================
// Wave 20 Live Headless Gecko Spatial & Visual Certification Suite
// ============================================================================

test('1. Exact CEO Dev-Space 6-Card Scenario across 1440x900, 1024x768, 640x720 in real Headless Gecko', async (t) => {
  let gecko;
  try {
    gecko = await launchScreenshotGecko({ prefix: 'wave20-t1-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);

  const ontoSpec = buildOntologyArchitectureSpec();
  const longOntoSpec = buildLongLabelOntologyStressSpec();
  const tableSpec = buildStatusDashboardTableSpec();
  const artboardSpec = buildThreePanelArtboardSpec();

  const init = await gecko.call(installDevSpaceBoardRuntime, ontoSpec, tableSpec, artboardSpec);
  assert.equal(init.cardCount, 6);

  // Capture Screenshot 01 BEFORE running assertions so all visual evidence is always preserved
  const shot01 = await gecko.takeScreenshot('01-devspace-1440x900-1x.png');
  const initialCheck = await gecko.call(() => window.__CERT__.checkAllOuterPairsAndHud({ onlyVisibleInViewport: true }));

  // Audit EVERY ONE of the 6 cards at 1.0x zoom inside real Gecko
  const perCardAudits1440 = await gecko.call(async () => {
    const cert = window.__CERT__;
    const results = {};
    for (const cardId of ['card-ontology-graph', 'card-status-table', 'card-dev-files', 'card-dev-chat', 'card-artboard', 'card-memo']) {
      cert.focusCardInSafeViewport(cardId, { zoom: 1 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      results[cardId] = cert.auditCardInGecko(cardId, { zoom: 1 });
    }
    return results;
  });

  // Detailed SVG node & edge-label geometry check on card-ontology-graph in real Gecko
  const ontologyCloseupMetrics = await gecko.call(async () => {
    const cert = window.__CERT__;
    cert.focusCardInSafeViewport('card-ontology-graph', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const card = document.getElementById('card-ontology-graph');
    const nodes = [...card.querySelectorAll('[data-egd-va-role="diagram-node"]')].map(g => {
      const box = g.querySelector('.egd-widget-flow-box');
      const br = box.getBoundingClientRect();
      const texts = [...g.querySelectorAll('text')].map(t => {
        const tr = t.getBoundingClientRect();
        const cs = getComputedStyle(t);
        return {
          text: t.textContent,
          fontSizePx: parseFloat(cs.fontSize),
          overflow: tr.left < br.left - 1 || tr.right > br.right + 1 || tr.top < br.top - 1 || tr.bottom > br.bottom + 1,
        };
      });
      return { id: g.getAttribute('data-egd-va-id'), rect: { left: br.left, top: br.top, right: br.right, bottom: br.bottom }, texts };
    });

    const edgeLabels = [...card.querySelectorAll('[data-egd-va-role="diagram-edge-label"]')].map(g => {
      const pill = g.querySelector('.egd-widget-flow-edge-pill');
      const txt = g.querySelector('.egd-widget-flow-edge-label');
      const pr = pill.getBoundingClientRect();
      const tr = txt.getBoundingClientRect();
      const cs = getComputedStyle(txt);
      return {
        id: g.getAttribute('data-egd-va-id'),
        text: txt.textContent,
        fontSizePx: parseFloat(cs.fontSize),
        rect: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom },
        overflow: tr.left < pr.left - 1 || tr.right > pr.right + 1 || tr.top < pr.top - 1 || tr.bottom > pr.bottom + 1,
      };
    });

    let nodeNodeOverlap = 0;
    let labelNodeOverlap = 0;
    let labelLabelOverlap = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        nodeNodeOverlap += cert.rectOverlapPx2(nodes[i].rect, nodes[j].rect);
      }
    }
    for (let i = 0; i < edgeLabels.length; i += 1) {
      for (const n of nodes) labelNodeOverlap += cert.rectOverlapPx2(edgeLabels[i].rect, n.rect);
      for (let j = i + 1; j < edgeLabels.length; j += 1) {
        labelLabelOverlap += cert.rectOverlapPx2(edgeLabels[i].rect, edgeLabels[j].rect);
      }
    }

    const minFontPx = Math.min(
      ...nodes.flatMap(n => n.texts.map(t => t.fontSizePx)),
      ...edgeLabels.map(l => l.fontSizePx),
    );
    return {
      nodeCount: nodes.length,
      edgeLabelCount: edgeLabels.length,
      edgeLabelTexts: edgeLabels.map(l => l.text),
      nodeNodeOverlap,
      labelNodeOverlap,
      labelLabelOverlap,
      anyNodeTextOverflow: nodes.some(n => n.texts.some(t => t.overflow)),
      anyEdgeLabelOverflow: edgeLabels.some(l => l.overflow),
      minFontPx,
    };
  });

  // Capture Screenshot 02 (ontology graph closeup at 1.0x native resolution)
  const shot02 = await gecko.takeScreenshot('02-ontology-graph-closeup.png', { selector: '#card-ontology-graph' });

  // Also test the long Korean edge-label ontology stress variant in real Gecko
  const longOntoAudit = await gecko.call(async (spec) => {
    const { VisualWidgets, VisualAudit } = window.__EGD__;
    const rec = VisualWidgets.computeWidgetRecommendedSize(spec);
    const probe = document.createElement('section');
    probe.id = 'probe-long-ontology';
    probe.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-diagram';
    probe.style.cssText = `position:fixed;left:40px;top:96px;width:${rec.width}px;height:${rec.height}px;z-index:9999;`;
    const body = document.createElement('div');
    body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    const rendered = VisualWidgets.renderVisualWidget(document, spec);
    body.append(rendered.element);
    probe.append(body);
    document.body.append(probe);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const inv = VisualAudit.extractVisualElementInventory(probe, { cardId: probe.id, zoom: 1 });
    const audit = VisualAudit.auditVisualRegionGeometry(inv, { neighborCardRects: [], hudRects: [] });
    const clipX = Math.max(0, body.scrollWidth - body.clientWidth);
    const clipY = Math.max(0, body.scrollHeight - body.clientHeight);
    probe.remove();
    return { rec, ok: audit.ok, defectCount: audit.defectCount, defects: audit.defects, clipX, clipY, elementCount: inv.elementCount };
  }, longOntoSpec);

  // Measure 1024x768 viewport
  await gecko.setViewport(1024, 768);
  const check1024 = await gecko.call(async () => {
    const cert = window.__CERT__;
    const fit = cert.fitAllCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const overview = cert.checkAllOuterPairsAndHud();
    const railWrap = cert.checkTopRailWrapping();

    cert.focusCardInSafeViewport('card-ontology-graph', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const onto1x = cert.auditCardInGecko('card-ontology-graph', { zoom: 1 });

    cert.focusCardInSafeViewport('card-dev-files', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const files1x = cert.auditCardInGecko('card-dev-files', { zoom: 1 });

    return { fit, overview, railWrap, onto1x, files1x };
  });

  // Measure 640x720 narrow viewport & capture Screenshot 05
  await gecko.setViewport(640, 720);
  const check640 = await gecko.call(async () => {
    const cert = window.__CERT__;
    cert.focusCardInSafeViewport('card-dev-files', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const files1x = cert.auditCardInGecko('card-dev-files', { zoom: 1 });

    cert.focusCardInSafeViewport('card-memo', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const memo1x = cert.auditCardInGecko('card-memo', { zoom: 1 });

    const fit = cert.fitAllCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const overview = cert.checkAllOuterPairsAndHud();
    const railWrap = cert.checkTopRailWrapping();
    return { fit, overview, files1x, memo1x, railWrap };
  });
  const shot05 = await gecko.takeScreenshot('05-viewport-640x720-narrow.png');

  await t.test('1a. 1440x900 outer 6-card & 32px chrome-bar collisions = 0px², HUD occlusions = 0px², valid PNG captures', () => {
    assert.ok(shot01.bytes > 5000, `01-devspace-1440x900-1x.png too small (${shot01.bytes}B)`);
    assert.ok(shot02.bytes > 5000, `02-ontology-graph-closeup.png too small (${shot02.bytes}B)`);
    assert.ok(shot05.bytes > 5000, `05-viewport-640x720-narrow.png too small (${shot05.bytes}B)`);
    assert.deepEqual(initialCheck.cardCollisions, [], `1440x900 outer card/chrome collisions: ${JSON.stringify(initialCheck.cardCollisions)}`);
    assert.deepEqual(initialCheck.hudOcclusions, [], `1440x900 initial HUD occlusions: ${JSON.stringify(initialCheck.hudOcclusions)}`);
    for (const cardId of ['card-ontology-graph', 'card-status-table', 'card-dev-files', 'card-dev-chat', 'card-memo']) {
      assert.equal(perCardAudits1440[cardId].chromeBarHeight, 32, `${cardId} must have 32px Layer-2 chrome bar`);
    }
    assert.equal(perCardAudits1440['card-artboard'].chromeBarHeight, 0, 'card-artboard must remain chromeless');
  });

  await t.test('1b. 7-node Korean Ontology Graph (concise + long edge labels) real Gecko SVG geometry & VisualAudit PASS (0 defects)', () => {
    assert.equal(ontologyCloseupMetrics.nodeCount, 7);
    assert.equal(ontologyCloseupMetrics.edgeLabelCount, 8);
    assert.equal(ontologyCloseupMetrics.nodeNodeOverlap, 0, '0px² SVG node-node overlap');
    assert.equal(ontologyCloseupMetrics.labelNodeOverlap, 0, '0px² SVG edge-label vs node overlap');
    assert.equal(ontologyCloseupMetrics.labelLabelOverlap, 0, '0px² SVG edge-label vs edge-label overlap');
    assert.equal(ontologyCloseupMetrics.anyNodeTextOverflow, false, '0 node text overflowing parent rect');
    assert.equal(ontologyCloseupMetrics.anyEdgeLabelOverflow, false, '0 edge label text overflowing pill rect');
    assert.ok(ontologyCloseupMetrics.minFontPx >= 11, `SVG min font size must be >= 11px, got ${ontologyCloseupMetrics.minFontPx}px`);

    const ontoAudit = perCardAudits1440['card-ontology-graph'];
    assert.equal(ontoAudit.bodyClipX, 0, `card-ontology-graph horizontal clip: +${ontoAudit.bodyClipX}px`);
    assert.equal(ontoAudit.bodyClipY, 0, `card-ontology-graph vertical clip: +${ontoAudit.bodyClipY}px`);
    assert.equal(ontoAudit.ok, true, `card-ontology-graph real Gecko VisualAudit defects: ${JSON.stringify(ontoAudit.defects)}`);

    assert.equal(longOntoAudit.clipX, 0, `long-label ontology horizontal clip: +${longOntoAudit.clipX}px`);
    assert.equal(longOntoAudit.clipY, 0, `long-label ontology vertical clip: +${longOntoAudit.clipY}px`);
    assert.equal(longOntoAudit.ok, true, `long-label ontology real Gecko VisualAudit defects: ${JSON.stringify(longOntoAudit.defects)}`);
  });

  await t.test('1c. File, Chat, and Memo cards real Gecko VisualAudit PASS (0 defects, 0 clipping)', () => {
    for (const cardId of ['card-dev-files', 'card-dev-chat', 'card-memo']) {
      const report = perCardAudits1440[cardId];
      assert.equal(report.bodyClipX, 0, `${cardId} horizontal clip: +${report.bodyClipX}px`);
      assert.equal(report.bodyClipY, 0, `${cardId} vertical clip: +${report.bodyClipY}px`);
      assert.equal(report.ok, true, `${cardId} real Gecko VisualAudit defects (${report.defectCount}): ${JSON.stringify(report.defects)}`);
    }
  });

  await t.test('1d. 03443a69 실반영 관제판 4-column table UNFILTERED real Gecko VisualAudit (0 defects)', () => {
    const report = perCardAudits1440['card-status-table'];
    assert.equal(report.bodyClipX, 0, `card-status-table horizontal clip: +${report.bodyClipX}px`);
    assert.equal(report.bodyClipY, 0, `card-status-table vertical clip: +${report.bodyClipY}px`);
    assert.equal(
      report.ok,
      true,
      `card-status-table UNFILTERED VisualAudit failed with ${report.defectCount} defects ` +
      `(colElementCount=${report.colElementCount}, nonColDiagnosticOk=${report.nonColDiagnosticOk}): ` +
      `${JSON.stringify(report.defects.slice(0, 6))}`,
    );
  });

  await t.test('1e. Chromeless 3-Panel Artboard real Gecko VisualAudit (0 defects, all fonts >= 11px)', () => {
    const report = perCardAudits1440['card-artboard'];
    assert.equal(report.bodyClipX, 0, `card-artboard horizontal clip: +${report.bodyClipX}px`);
    assert.equal(report.bodyClipY, 0, `card-artboard vertical clip: +${report.bodyClipY}px`);
    assert.equal(
      report.ok,
      true,
      `card-artboard real Gecko VisualAudit failed with ${report.defectCount} defects: ${JSON.stringify(report.defects)}`,
    );
  });

  await t.test('1f. Responsive 1024x768 & 640x720 overview + 1.0x focused cards: 0 collisions & 0 HUD occlusions', () => {
    assert.deepEqual(check1024.overview.cardCollisions, [], `1024x768 overview card collisions: ${JSON.stringify(check1024.overview.cardCollisions)}`);
    assert.deepEqual(check1024.overview.hudOcclusions, [], `1024x768 overview HUD occlusions: ${JSON.stringify(check1024.overview.hudOcclusions)}`);
    assert.equal(check1024.onto1x.ok, true, `1024x768 1.0x ontology audit defects: ${JSON.stringify(check1024.onto1x.defects)}`);
    assert.equal(check1024.files1x.ok, true, `1024x768 1.0x files audit defects: ${JSON.stringify(check1024.files1x.defects)}`);

    assert.equal(check640.files1x.ok, true, `640x720 1.0x card-dev-files defects: ${JSON.stringify(check640.files1x.defects)}`);
    assert.equal(check640.memo1x.ok, true, `640x720 1.0x card-memo defects: ${JSON.stringify(check640.memo1x.defects)}`);
    assert.deepEqual(check640.overview.cardCollisions, [], `640x720 overview card collisions: ${JSON.stringify(check640.overview.cardCollisions)}`);
    assert.deepEqual(check640.overview.hudOcclusions, [], `640x720 overview HUD occlusions: ${JSON.stringify(check640.overview.hudOcclusions)}`);
  });

  await t.test('1g. Top rail VPC pill & provenance chip stay single-line across 1024x768 & 640x720 (no vertical wrapping)', () => {
    const wrapped1024 = check1024.railWrap.filter(b => b.wrappedToMultipleLines);
    const wrapped640 = check640.railWrap.filter(b => b.wrappedToMultipleLines);
    assert.deepEqual(
      { wrapped1024, wrapped640 },
      { wrapped1024: [], wrapped640: [] },
      `Top-rail VPC controls wrapped vertically into multiple lines (missing white-space: nowrap): 1024=${JSON.stringify(wrapped1024)}, 640=${JSON.stringify(wrapped640)}`,
    );
  });

  t.diagnostic(`Test 1 metrics: ontology 7 nodes/8 labels 0px² overlap minFont=${ontologyCloseupMetrics.minFontPx}px, longOnto ok=${longOntoAudit.ok}, table rawDefects=${perCardAudits1440['card-status-table'].defectCount} (nonColOk=${perCardAudits1440['card-status-table'].nonColDiagnosticOk}), artboard defects=${perCardAudits1440['card-artboard'].defectCount}, 1024 fitZoom=${check1024.fit.zoom}, 640 fitZoom=${check640.fit.zoom}`);
});

test('2. Narrow Card (320px) Table Shrink-Resilience & Scroll Containment in real Headless Gecko', async (t) => {
  let gecko;
  try {
    gecko = await launchScreenshotGecko({ prefix: 'wave20-t2-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1280, 720);

  const ontoSpec = buildOntologyArchitectureSpec();
  const tableSpec = buildStatusDashboardTableSpec();
  const artboardSpec = buildThreePanelArtboardSpec();
  await gecko.call(installDevSpaceBoardRuntime, ontoSpec, tableSpec, artboardSpec);

  const metrics = await gecko.call(async (tblSpec) => {
    const cert = window.__CERT__;
    const { VisualWidgets } = window.__EGD__;

    const canvasLayer = document.getElementById('egd-canvas-layer');
    const chromeLayer = document.getElementById('egd-card-chrome-layer');
    canvasLayer.replaceChildren();
    chromeLayer.replaceChildren();
    cert.state.cards.clear();

    const recSize = VisualWidgets.computeWidgetRecommendedSize(tblSpec);
    const shrunkRec = cert.mountWidgetCard({
      id: 'card-status-table-320',
      title: '03443a69 실반영 관제판 (320px 축소)',
      kindLabel: '비교',
      rect: { x: 40, y: 120, width: 320, height: recSize.height + 24 },
      spec: tblSpec,
      active: true,
    });
    const siblingRec = cert.mountWidgetCard({
      id: 'card-sibling-ref',
      title: '03443a69 실반영 관제판 (권장 너비 비교)',
      kindLabel: '비교',
      rect: { x: 40 + 320 + 48, y: 120, width: recSize.width, height: recSize.height + 24 },
      spec: tblSpec,
    });
    cert.setCamera({ pan: { x: 0, y: 0 }, zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const wrap = shrunkRec.el.querySelector('.egd-widget-matrix-wrap, .egd-widget-compare-table-wrap');
    const table = shrunkRec.el.querySelector('table.egd-widget-matrix');
    const ths = [...shrunkRec.el.querySelectorAll('thead th')];
    const cardRect = shrunkRec.el.getBoundingClientRect();
    const cardCS = getComputedStyle(shrunkRec.el);
    const wrapRect = wrap.getBoundingClientRect();
    const sibRect = siblingRec.el.getBoundingClientRect();
    const wrapCS = getComputedStyle(wrap);

    wrap.scrollLeft = 0;
    const beforeScroll = wrap.scrollLeft;
    wrap.scrollLeft = 120;
    const afterScroll = wrap.scrollLeft;
    wrap.scrollLeft = 0;

    // Verify CSS rules cover .egd-widget-compare-table-wrap as well
    const probeCompareWrap = document.createElement('div');
    probeCompareWrap.className = 'egd-widget-compare-table-wrap';
    document.body.append(probeCompareWrap);
    const compareWrapOverflowX = getComputedStyle(probeCompareWrap).overflowX;
    probeCompareWrap.remove();

    const outerCheck = cert.checkAllOuterPairsAndHud();
    const railWrap1280 = cert.checkTopRailWrapping();

    return {
      cardOuterWidth: Math.round(cardRect.width * 100) / 100,
      cardClientWidth: shrunkRec.el.clientWidth,
      cardBoxSizing: cardCS.boxSizing,
      cardBorderLeft: cardCS.borderLeftWidth,
      wrapClassName: wrap.className,
      wrapOverflowX: wrapCS.overflowX,
      wrapBoxSizing: wrapCS.boxSizing,
      compareWrapOverflowX,
      wrapClientWidth: wrap.clientWidth,
      wrapScrollWidth: wrap.scrollWidth,
      tableOffsetWidth: table.offsetWidth,
      colWidths: ths.map(th => Math.round(th.getBoundingClientRect().width)),
      wrapContainedInCard: wrapRect.left >= cardRect.left - 1 && wrapRect.right <= cardRect.right + 1,
      overlapWithSiblingPx2: cert.rectOverlapPx2(cardRect, sibRect),
      beforeScroll,
      afterScroll,
      cardCollisions: outerCheck.cardCollisions,
      hudOcclusions: outerCheck.hudOcclusions,
      railWrap1280,
    };
  }, tableSpec);

  // Capture Screenshot 03 BEFORE running assertions
  const shot03 = await gecko.takeScreenshot('03-status-table-320px-narrow.png');

  // Negative control inside real Gecko: strip inline min-widths and prove table WOULD crush columns < 96px
  const crushedCols = await gecko.call(async () => {
    const shrunkEl = document.getElementById('card-status-table-320');
    const tbl = shrunkEl.querySelector('table.egd-widget-matrix');
    tbl.style.removeProperty('min-width');
    tbl.style.removeProperty('table-layout');
    for (const n of shrunkEl.querySelectorAll('col, th, td')) {
      n.style.removeProperty('min-width');
      n.style.removeProperty('width');
      n.style.removeProperty('white-space');
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return [...shrunkEl.querySelectorAll('thead th')].map(th => Math.round(th.getBoundingClientRect().width));
  });

  await t.test('2a. 320px table holds columns >= 96px with horizontal scroll containment, 0px² sibling/HUD collision, and negative control', () => {
    assert.ok(shot03.bytes > 5000, `03-status-table-320px-narrow.png too small (${shot03.bytes}B)`);
    assert.equal(metrics.cardClientWidth, 318, 'shrunk 320px border-box table card inner clientWidth must be 318px (320px - 2px border)');
    assert.equal(metrics.wrapOverflowX, 'auto', 'matrix/compare table wrap must have overflow-x: auto');
    assert.equal(metrics.compareWrapOverflowX, 'auto', '.egd-widget-compare-table-wrap must also have overflow-x: auto');
    assert.ok(metrics.wrapScrollWidth > metrics.wrapClientWidth + 100, `table must scroll horizontally inside 320px card (scrollWidth=${metrics.wrapScrollWidth}, clientWidth=${metrics.wrapClientWidth})`);
    assert.ok(metrics.afterScroll > metrics.beforeScroll, `horizontal scrollLeft must advance cleanly (before=${metrics.beforeScroll}, after=${metrics.afterScroll})`);
    assert.equal(metrics.colWidths.length, 4);
    for (const [idx, w] of metrics.colWidths.entries()) {
      assert.ok(w >= 96, `column ${idx} width (${w}px) crushed below 96px minimum!`);
    }
    assert.equal(metrics.wrapContainedInCard, true, 'table wrap must stay contained within the 320px card border');
    assert.equal(metrics.overlapWithSiblingPx2, 0, 'shrunk 320px table card must have 0px² overlap with sibling card');
    assert.deepEqual(metrics.cardCollisions, []);
    assert.deepEqual(metrics.hudOcclusions, []);
    assert.ok(crushedCols.some(w => w < 85), `negative control: stripping min-width must crush columns < 85px, got ${JSON.stringify(crushedCols)}`);
  });

  await t.test('2b. .egd-canvas-card box-sizing fidelity: style.width=320px renders as exact 320px outer width (border-box)', () => {
    assert.equal(
      metrics.cardOuterWidth,
      320,
      `.egd-canvas-card rendered at ${metrics.cardOuterWidth}px instead of 320px (box-sizing=${metrics.cardBoxSizing}, border=${metrics.cardBorderLeft})`,
    );
  });

  await t.test('2c. Top rail .egd-vpc-host-pill-btn stays single-line at 1280x720 (no vertical wrapping)', () => {
    const wrapped1280 = metrics.railWrap1280.filter(b => b.wrappedToMultipleLines);
    assert.deepEqual(
      wrapped1280,
      [],
      `Top-rail VPC controls wrapped vertically at 1280x720 (missing white-space: nowrap): ${JSON.stringify(wrapped1280)}`,
    );
  });

  t.diagnostic(`Test 2 metrics: cardOuterW=${metrics.cardOuterWidth}px (boxSizing=${metrics.cardBoxSizing}), wrap clientW=${metrics.wrapClientWidth}px scrollW=${metrics.wrapScrollWidth}px, colWidths=${JSON.stringify(metrics.colWidths)}, negCrushed=${JSON.stringify(crushedCols)}`);
});

test('3. Whole-Board-Aware Contextual Placement + Update-in-Place + 32px Chrome Collision Repair + Multi-Zoom (0.5x, 1.0x, 1.5x)', async (t) => {
  let gecko;
  try {
    gecko = await launchScreenshotGecko({ prefix: 'wave20-t3-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);

  const ontoSpec = buildOntologyArchitectureSpec();
  const tableSpec = buildStatusDashboardTableSpec();
  const artboardSpec = buildThreePanelArtboardSpec();
  const v1Spec = buildContextualVerificationWidgetSpec(1);
  const v2Spec = buildContextualVerificationWidgetSpec(2);

  await gecko.call(installDevSpaceBoardRuntime, ontoSpec, tableSpec, artboardSpec);

  const placementResult = await gecko.call(async (specV1, specV2) => {
    const cert = window.__CERT__;
    const { CanvasLayout, VisualAudit, VisualWidgets } = window.__EGD__;

    const v1Rec = VisualWidgets.computeWidgetRecommendedSize(specV1);

    // 1) Compute live board topography on the 6-card Dev-Space board
    const topo1 = CanvasLayout.computeBoardTopography(cert.buildTopographyInput());

    // 2) Resolve contextual placement with placementIntent anchored to card-dev-files + card-dev-chat
    const intent = {
      anchorIds: ['card-dev-files', 'card-dev-chat'],
      relation: 'explain-anchor',
      topic: '실반영 검증',
      title: specV1.title,
      size: { width: v1Rec.width, height: v1Rec.height },
      preferViewportVisible: true,
    };
    const decision1 = CanvasLayout.resolveContextualPlacement(topo1, intent);

    // Also probe explain-beside to verify whether explain-anchor is honored or silently coerced to auto
    const decisionExplainBeside = CanvasLayout.resolveContextualPlacement(topo1, {
      ...intent,
      relation: 'explain-beside',
    });

    // Spawn the 7th widget right at decision1.geometry
    const spawned = cert.mountWidgetCard({
      id: 'card-contextual-verify',
      title: specV1.title,
      kindLabel: '차트',
      topic: '실반영 검증',
      anchorIds: ['card-dev-files', 'card-dev-chat'],
      rect: decision1.geometry,
      spec: specV1,
      active: true,
    });
    cert.setCamera({ pan: { x: 0, y: 0 }, zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const afterSpawnOuter = cert.checkAllOuterPairsAndHud({ onlyVisibleInViewport: true });
    const spawnAudit = cert.auditCardInGecko('card-contextual-verify', { zoom: 1 });

    // Distance from spawned card to anchor cluster (card-dev-files + card-dev-chat)
    const filesRect = cert.state.cards.get('card-dev-files').rect;
    const chatRect = cert.state.cards.get('card-dev-chat').rect;
    const anchorUnion = {
      x: Math.min(filesRect.x, chatRect.x),
      y: Math.min(filesRect.y, chatRect.y),
      right: Math.max(filesRect.x + filesRect.width, chatRect.x + chatRect.width),
      bottom: Math.max(filesRect.y + filesRect.height, chatRect.y + chatRect.height),
    };
    const dxAnchor = Math.max(0, spawned.rect.x - anchorUnion.right, anchorUnion.x - (spawned.rect.x + spawned.rect.width));
    const dyAnchor = Math.max(0, spawned.rect.y - anchorUnion.bottom, anchorUnion.y - (spawned.rect.y + spawned.rect.height));
    const edgeDistToAnchorCluster = Math.round(Math.hypot(dxAnchor, dyAnchor) * 100) / 100;

    // 3) Re-request same topic + anchor -> must return action === 'update-existing' targeting the 7th card
    const topo2 = CanvasLayout.computeBoardTopography(cert.buildTopographyInput());
    const decision2 = CanvasLayout.resolveContextualPlacement(topo2, {
      anchorIds: ['card-dev-files', 'card-dev-chat'],
      relation: 'explain-anchor',
      topic: '실반영 검증',
      title: specV2.title,
      size: { width: v1Rec.width, height: v1Rec.height },
    });

    if (decision2.action === 'update-existing' && decision2.updateExistingCandidate?.cardId) {
      cert.updateWidgetCardInPlace(decision2.updateExistingCandidate.cardId, specV2, {
        title: specV2.title,
        topic: '실반영 검증',
        anchorIds: ['card-dev-files', 'card-dev-chat'],
      });
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const totalCardsAfterUpdate = document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length;
    const updatedAudit = cert.auditCardInGecko('card-contextual-verify', { zoom: 1 });
    const afterUpdateOuter = cert.checkAllOuterPairsAndHud({ onlyVisibleInViewport: true });

    // 4) Pure 32px-chrome-bar-only collision test on validateExplicitGeometry:
    // Place test rect 12px BELOW card-status-table body (nothing sits below card-status-table) ->
    // bodies have 0px² overlap with ALL 7 cards; ONLY the test card's 32px chrome bar collides with
    // card-status-table bottom by 20px * 360px = 7200px²!
    const tableRect = cert.state.cards.get('card-status-table').rect;
    const chromeOnlyBadGeom = {
      x: tableRect.x,
      y: tableRect.y + tableRect.height + 12,
      width: 360,
      height: 180,
    };
    let maxBodyOverlapAnyCard = 0;
    const badBodyBox = {
      left: chromeOnlyBadGeom.x,
      top: chromeOnlyBadGeom.y,
      right: chromeOnlyBadGeom.x + chromeOnlyBadGeom.width,
      bottom: chromeOnlyBadGeom.y + chromeOnlyBadGeom.height,
    };
    for (const c of cert.state.cards.values()) {
      const ov = cert.rectOverlapPx2(badBodyBox, {
        left: c.rect.x,
        top: c.rect.y,
        right: c.rect.x + c.rect.width,
        bottom: c.rect.y + c.rect.height,
      });
      if (ov > maxBodyOverlapAnyCard) maxBodyOverlapAnyCard = ov;
    }
    const chromeValidation = CanvasLayout.validateExplicitGeometry(topo2, chromeOnlyBadGeom, { chromeless: false });
    const repairedValidation = chromeValidation.repairSuggestion
      ? CanvasLayout.validateExplicitGeometry(topo2, chromeValidation.repairSuggestion.geometry, { chromeless: false })
      : null;

    // 4a) Right-edge HUD-adjacent collision repair self-consistency check:
    // Collide with card-dev-files (near right viewport HUD band) and verify validateExplicitGeometry's
    // own repairSuggestion passes validateExplicitGeometry (0px² card overlap AND 0px² HUD overlap).
    const rightEdgeBadGeom = {
      x: filesRect.x,
      y: filesRect.y + filesRect.height + 12,
      width: 360,
      height: 180,
    };
    const rightEdgeVal = CanvasLayout.validateExplicitGeometry(topo2, rightEdgeBadGeom, { chromeless: false });
    const rightEdgeRepairedVal = rightEdgeVal.repairSuggestion
      ? CanvasLayout.validateExplicitGeometry(topo2, rightEdgeVal.repairSuggestion.geometry, { chromeless: false })
      : null;

    // 4b) Vertical anchor cluster parity check: helper/MCP sends relation='explain-anchor',
    // overlay EGDeskCanvasLayout expects 'explain-beside'. Compare on vertical 2-card anchor cluster
    // where right & below are both open.
    const vertTopo = CanvasLayout.computeBoardTopography({
      cards: [
        { id: 'card-dev-files', kind: 'file', title: 'Files', chromeless: false, isArtifact: false, rect: { x: 100, y: 100, width: 320, height: 220 } },
        { id: 'card-dev-chat', kind: 'chat', title: 'Chat', chromeless: false, isArtifact: false, active: true, rect: { x: 100, y: 400, width: 320, height: 180 } },
      ],
      connectors: [],
      viewport: { width: window.innerWidth, height: window.innerHeight },
      camera: { pan: { x: 0, y: 0 }, zoom: 1 },
      hudInsets: { top: 60, left: 24, right: 90, bottom: 68 },
    });
    const vertExplainAnchor = CanvasLayout.resolveContextualPlacement(vertTopo, {
      anchorIds: ['card-dev-files', 'card-dev-chat'],
      relation: 'explain-anchor',
      size: { width: 320, height: 180 },
    });
    const vertExplainBeside = CanvasLayout.resolveContextualPlacement(vertTopo, {
      anchorIds: ['card-dev-files', 'card-dev-chat'],
      relation: 'explain-beside',
      size: { width: 320, height: 180 },
    });

    // 5) Multi-zoom verification (0.5x, 1.0x, 1.5x): world projection, outer overlap, and zoom-scaled font awareness
    const zoomResults = {};
    for (const z of [0.5, 1.0, 1.5]) {
      cert.setCamera({ pan: { x: 0, y: 0 }, zoom: z });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const zTopo = CanvasLayout.computeBoardTopography(cert.buildTopographyInput());
      const zOuter = cert.checkAllOuterPairsAndHud({ onlyVisibleInViewport: false });
      const inv = VisualAudit.extractVisualElementInventory(spawned.el, {
        cardId: spawned.id,
        cardRect: cert.measureCardOuterScreenRect(spawned),
        zoom: z,
      });
      const zAudit = VisualAudit.auditVisualRegionGeometry(inv, { neighborCardRects: [], hudRects: [] });
      zoomResults[String(z)] = {
        zoom: z,
        viewportWorldSafeRect: zTopo.viewportWorldSafeRect,
        outerCardCollisions: zOuter.cardCollisions,
        unreadableFontCount: zAudit.summary.byCode.unreadable_font || 0,
        defectCount: zAudit.defectCount,
        byCode: zAudit.summary.byCode,
      };
    }

    // Restore 1.0x camera for clean Screenshot 04
    cert.setCamera({ pan: { x: 0, y: 0 }, zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    return {
      v1Rec,
      topo1Cards: topo1.cards.length,
      topo1Clusters: topo1.clusters.length,
      decision1,
      decisionExplainBesideTopScore: decisionExplainBeside.candidates?.[0]?.score ?? null,
      decisionExplainAnchorTopScore: decision1.candidates?.[0]?.score ?? null,
      decisionExplainBesideStrategy: decisionExplainBeside.strategy,
      edgeDistToAnchorCluster,
      afterSpawnOuter,
      afterUpdateOuter,
      spawnAudit,
      decision2,
      totalCardsAfterUpdate,
      updatedAudit,
      maxBodyOverlapAnyCard,
      chromeValidation,
      repairedValidation,
      rightEdgeVal,
      rightEdgeRepairedVal,
      vertExplainAnchor: { strategy: vertExplainAnchor.strategy, geometry: vertExplainAnchor.geometry, score: vertExplainAnchor.candidates?.[0]?.score ?? null },
      vertExplainBeside: { strategy: vertExplainBeside.strategy, geometry: vertExplainBeside.geometry, score: vertExplainBeside.candidates?.[0]?.score ?? null },
      zoomResults,
    };
  }, v1Spec, v2Spec);

  // Capture Screenshot 04 BEFORE running assertions
  const shot04 = await gecko.takeScreenshot('04-contextual-placement-and-update.png');

  await t.test('3a. Contextual placement spawns 7th widget near anchors with 0px² real Gecko collisions & 0px² HUD occlusion', () => {
    assert.ok(shot04.bytes > 5000, `04-contextual-placement-and-update.png too small (${shot04.bytes}B)`);
    assert.equal(placementResult.topo1Cards, 6);
    assert.equal(placementResult.decision1.action, 'place');
    assert.equal(placementResult.decision1.overlapPx2, 0);
    assert.deepEqual(placementResult.decision1.anchorIdsResolved, ['card-dev-files', 'card-dev-chat']);
    assert.ok(placementResult.edgeDistToAnchorCluster <= 120, `7th card should sit contextually near anchor cluster (dist=${placementResult.edgeDistToAnchorCluster}px)`);
    assert.deepEqual(placementResult.afterSpawnOuter.cardCollisions, [], `7th card collisions: ${JSON.stringify(placementResult.afterSpawnOuter.cardCollisions)}`);
    assert.deepEqual(placementResult.afterSpawnOuter.hudOcclusions, [], `7th card HUD occlusions: ${JSON.stringify(placementResult.afterSpawnOuter.hudOcclusions)}`);
  });

  await t.test('3b. Update-in-place re-targets 7th card with zero duplication (total count stays 7)', () => {
    assert.equal(placementResult.decision2.action, 'update-existing');
    assert.equal(placementResult.decision2.updateExistingCandidate?.cardId, 'card-contextual-verify');
    assert.equal(placementResult.totalCardsAfterUpdate, 7, 'total card count must stay 7 after update-in-place');
    assert.deepEqual(placementResult.afterUpdateOuter.cardCollisions, []);
    assert.deepEqual(placementResult.afterUpdateOuter.hudOcclusions, []);
  });

  await t.test('3c. validateExplicitGeometry catches pure 32px-chrome-bar-only collision and repairs to 0px² card + 0px² HUD overlap', () => {
    assert.equal(placementResult.maxBodyOverlapAnyCard, 0, 'test geometry bodies must not touch ANY of the 7 cards (pure chrome-bar-only collision)');
    assert.equal(placementResult.chromeValidation.ok, false, 'validateExplicitGeometry must catch 32px-chrome-bar-only collision');
    assert.equal(placementResult.chromeValidation.collisions.length, 1, 'exactly 1 card (card-status-table) should collide via 32px chrome bar');
    assert.equal(placementResult.chromeValidation.collisions[0].cardId, 'card-status-table');
    assert.equal(placementResult.chromeValidation.collisions[0].overlapPx2, 7200);
    assert.deepEqual(placementResult.repairedValidation?.collisions, [], 'repairSuggestion must resolve all card collisions to 0px²');
    assert.equal(
      placementResult.repairedValidation?.ok,
      true,
      `repairSuggestion failed self-validation in validateExplicitGeometry (collisions=${JSON.stringify(placementResult.repairedValidation?.collisions)}, hudOverlapPx2=${placementResult.repairedValidation?.hudOverlapPx2}, repairGeom=${JSON.stringify(placementResult.chromeValidation.repairSuggestion?.geometry)})`,
    );
  });

  await t.test('3d. Multi-zoom (0.5x, 1.0x, 1.5x) world safe rect projection, 0px² card collisions, and zoom-scaled font awareness', () => {
    const z05 = placementResult.zoomResults['0.5'];
    const z10 = placementResult.zoomResults['1'];
    const z15 = placementResult.zoomResults['1.5'];
    assert.ok(Math.abs(z05.viewportWorldSafeRect.width - z10.viewportWorldSafeRect.width * 2) <= 2, '0.5x world safe width must be 2x of 1.0x');
    assert.ok(Math.abs(z15.viewportWorldSafeRect.width - z10.viewportWorldSafeRect.width / 1.5) <= 2, '1.5x world safe width must be 1/1.5 of 1.0x');
    assert.deepEqual(z05.outerCardCollisions, [], `0.5x outer card collisions: ${JSON.stringify(z05.outerCardCollisions)}`);
    assert.deepEqual(z10.outerCardCollisions, [], `1.0x outer card collisions: ${JSON.stringify(z10.outerCardCollisions)}`);
    assert.deepEqual(z15.outerCardCollisions, [], `1.5x outer card collisions: ${JSON.stringify(z15.outerCardCollisions)}`);
    assert.equal(z10.unreadableFontCount, 0, '1.0x zoom must have 0 unreadable_font defects');
    assert.equal(z15.unreadableFontCount, 0, '1.5x zoom must have 0 unreadable_font defects');
    assert.ok(z05.unreadableFontCount > 0, '0.5x zoom must detect unreadable_font when scaled font < 11px');
  });

  await t.test('3e. Cross-layer placementIntent.relation parity: explain-anchor matches explain-beside strategy & scoring in EGDeskCanvasLayout', () => {
    assert.equal(
      placementResult.vertExplainAnchor.strategy,
      placementResult.vertExplainBeside.strategy,
      `Cross-layer enum mismatch: helper/MCP relation "explain-anchor" resolved to strategy="${placementResult.vertExplainAnchor.strategy}" (score=${placementResult.vertExplainAnchor.score}, silently coerced to "auto") instead of "${placementResult.vertExplainBeside.strategy}" (score=${placementResult.vertExplainBeside.score})`,
    );
  });

  await t.test('3f. Spawned & updated 7th bar-chart widget real Gecko VisualAudit (0 defects, 0 clipping)', () => {
    assert.equal(placementResult.spawnAudit.ok, true, `7th bar-chart spawn VisualAudit defects: ${JSON.stringify(placementResult.spawnAudit.defects)}`);
    assert.equal(placementResult.updatedAudit.ok, true, `7th bar-chart updated VisualAudit defects: ${JSON.stringify(placementResult.updatedAudit.defects)}`);
  });

  await t.test('3g. validateExplicitGeometry repairSuggestion near right HUD band passes self-validation (0px² card + 0px² HUD overlap)', () => {
    assert.equal(placementResult.rightEdgeVal.ok, false);
    assert.deepEqual(placementResult.rightEdgeRepairedVal?.collisions, [], 'repairSuggestion must resolve card collisions to 0px²');
    assert.equal(
      placementResult.rightEdgeRepairedVal?.ok,
      true,
      `Self-contradicting repairSuggestion from validateExplicitGeometry: repairGeom=${JSON.stringify(placementResult.rightEdgeVal.repairSuggestion?.geometry)} re-failed with hudOverlapPx2=${placementResult.rightEdgeRepairedVal?.hudOverlapPx2} (candidates included 0px²-HUD options)`,
    );
  });

  t.diagnostic(`Test 3 metrics: placed via ${placementResult.decision1.strategy} at (${placementResult.decision1.geometry.x},${placementResult.decision1.geometry.y}), anchorDist=${placementResult.edgeDistToAnchorCluster}px, update-in-place kept ${placementResult.totalCardsAfterUpdate} cards, chrome-only collision repaired to 0px², scores anchor=${placementResult.decisionExplainAnchorTopScore} vs beside=${placementResult.decisionExplainBesideTopScore}, barAuditDefects=${placementResult.spawnAudit.defectCount}`);
});

test('4. Negative Control in real Headless Gecko: catches inner_element_overlap, empty_placeholder, and hud_occlusion deterministically', async (t) => {
  let gecko;
  try {
    gecko = await launchScreenshotGecko({ prefix: 'wave20-t4-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);

  const ontoSpec = buildOntologyArchitectureSpec();
  const tableSpec = buildStatusDashboardTableSpec();
  const artboardSpec = buildThreePanelArtboardSpec();
  await gecko.call(installDevSpaceBoardRuntime, ontoSpec, tableSpec, artboardSpec);

  const neg = await gecko.call(async () => {
    const cert = window.__CERT__;
    const ontoRec = cert.state.cards.get('card-ontology-graph');

    // Baseline check before corruption: must be clean
    cert.focusCardInSafeViewport('card-ontology-graph', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const baseline = cert.auditCardInGecko('card-ontology-graph', { zoom: 1 });

    // Defect 1: Deliberately corrupt an SVG edge-label <g> transform directly onto the first diagram-node box
    const nodeG = ontoRec.el.querySelector('[data-egd-va-role="diagram-node"]');
    const nodeBox = nodeG.querySelector('.egd-widget-flow-box');
    const edgeLabelG = ontoRec.el.querySelector('[data-egd-va-role="diagram-edge-label"]');
    const pillRect = edgeLabelG.querySelector('.egd-widget-flow-edge-pill');
    const nodeX = parseFloat(nodeBox.getAttribute('x') || '0');
    const nodeY = parseFloat(nodeBox.getAttribute('y') || '0');
    const pillX = parseFloat(pillRect.getAttribute('x') || '0');
    const pillY = parseFloat(pillRect.getAttribute('y') || '0');
    edgeLabelG.setAttribute('transform', `translate(${Math.round(nodeX - pillX + 8)}, ${Math.round(nodeY - pillY + 8)})`);

    // Defect 2: Insert "TODO" placeholder text inside the widget
    const subtitle = ontoRec.el.querySelector('.egd-widget-subtitle');
    subtitle.textContent = 'TODO';

    // Defect 3: Push card directly underneath #egd-desk-rail (y = 10px, rail spans y = 0..52px)
    ontoRec.rect.y = 10;
    ontoRec.el.style.top = '10px';
    cert.setCamera({ pan: { x: 0, y: 0 }, zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const corrupted = cert.auditCardInGecko('card-ontology-graph', { zoom: 1 });
    return { baseline, corrupted };
  });

  assert.equal(neg.baseline.ok, true, `Baseline before negative control injection must pass, got: ${JSON.stringify(neg.baseline.defects)}`);
  assert.equal(neg.corrupted.ok, false, 'Corrupted card must FAIL VisualAudit');
  assert.ok((neg.corrupted.byCode.inner_element_overlap || 0) >= 1, `Expected inner_element_overlap, got: ${JSON.stringify(neg.corrupted.byCode)}`);
  assert.ok((neg.corrupted.byCode.empty_placeholder || 0) >= 1, `Expected empty_placeholder, got: ${JSON.stringify(neg.corrupted.byCode)}`);
  assert.ok((neg.corrupted.byCode.hud_occlusion || 0) >= 1, `Expected hud_occlusion, got: ${JSON.stringify(neg.corrupted.byCode)}`);

  t.diagnostic(`Test 4 PASS: Negative control detected all 3 defect classes: ${JSON.stringify(neg.corrupted.byCode)}`);
});

test('5. Verify all 5 Wave 20 PNG screenshots exist, are valid PNGs > 5KB, and report exact metrics', (t) => {
  const expectedFiles = [
    '01-devspace-1440x900-1x.png',
    '02-ontology-graph-closeup.png',
    '03-status-table-320px-narrow.png',
    '04-contextual-placement-and-update.png',
    '05-viewport-640x720-narrow.png',
  ];
  const summary = [];
  for (const name of expectedFiles) {
    const fullPath = path.join(SCREENSHOT_DIR, name);
    assert.equal(fs.existsSync(fullPath), true, `Missing screenshot: ${fullPath}`);
    const buf = fs.readFileSync(fullPath);
    const meta = parsePngDimensions(buf);
    assert.ok(meta.bytes > 5000, `${name} must be > 5KB, got ${meta.bytes}B`);
    assert.ok(meta.width >= 300 && meta.height >= 200, `${name} dimensions too small: ${meta.width}x${meta.height}`);
    summary.push({ name, path: fullPath, width: meta.width, height: meta.height, bytes: meta.bytes });
  }
  assert.equal(summary.length, 5);
  t.diagnostic(`Screenshots verified: ${JSON.stringify(summary)}`);
});
