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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave23-screenshots-'));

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

function buildHarnessHtml({ railMode = 'default', boardName = 'Wave 23 전체 위젯 갤러리' } = {}) {
  const vpcPillHtml = railMode === 'vpc'
    ? `<div class="egd-vpc-host-pill" role="group" aria-label="가상 PC 세션 전환" title="논리적 가상 PC 세션(같은 기기 내 데이터·대화·권한 분리; OS VM 격리 아님)">
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="pc:owner" aria-pressed="true">내 PC</button>
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="vpc:qa-record" aria-pressed="false">가상 PC (QA 기록)</button>
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="vpc:sandbox" aria-pressed="false">가상 PC (샌드박스)</button>
      </div>`
    : `<div class="egd-vpc-host-pill" role="group" aria-label="작업 호스트">
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="pc:owner" aria-pressed="true">내 PC</button>
        <button type="button" class="egd-vpc-host-pill-btn" data-vpc-host-id="vpc:qa-record" aria-pressed="false">가상 PC</button>
      </div>`;

  const rightChipsHtml = railMode === 'vpc'
    ? `<span id="egd-rail-live-provenance" class="egd-vpc-provenance-chip" data-vpc-provenance-status="active" data-origin-host="vpc:qa-record" data-resource-host="pc:owner"><span class="egd-vpc-provenance-origin">출처 vpc:qa-record</span><span class="egd-vpc-provenance-sep">·</span><span class="egd-vpc-provenance-resource">리소스 pc:owner</span></span>`
    : `<span id="egd-gallery-zoom-chip" class="egd-vpc-provenance-chip">100% · Wave 23</span>`;

  return `<!DOCTYPE html>
<html lang="ko" class="egd-design-virtual" data-egd-theme="light" data-egd-card-chrome-layer="1" data-egd-n3opt-d="1">
<head>
  <meta charset="utf-8" />
  <title>EG-Desk Wave 23 All-Widgets Headless Gecko Gallery &amp; Audit</title>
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
        <span class="egd-rail-agenda-name">${boardName}</span>
      </div>
      ${vpcPillHtml}
    </div>
    <div class="egd-rail-section egd-rail-center">
      <div class="egd-rail-search">
        <span style="font-size:12px;color:var(--egd-on-surface-variant);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">카드 · 위젯 · 온톨로지 검색</span>
        <span class="egd-rail-kbd">⌘K</span>
      </div>
    </div>
    <div class="egd-rail-section egd-rail-right">
      ${rightChipsHtml}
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
    import * as CardChromeLayer from '/overlay/resources/EGDeskCardChromeLayer.sys.mjs';

    window.__EGD__ = {
      VisualWidgets,
      CanvasLayout,
      VisualAudit,
      CardChromeLayer,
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

async function launchGalleryGecko({ prefix = 'wave23-gecko-', timeoutMs = 45000, harnessOptions = {} } = {}) {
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
        throw new Error('Timed out waiting for Wave 23 Gecko harness modules to load');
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
// Realistic Korean Widget Specs — All 11+ Supported Subtypes
// ============================================================================

function buildAllSixNonArtboardDiagramSpecs() {
  return [
    {
      subtypeKey: 'diagram:flow',
      cardId: 'w23-diag-flow',
      kindLabel: '도식 · 흐름',
      spec: {
        id: 'w23-spec-flow',
        widgetType: 'diagram',
        variant: 'flow',
        title: '주간 배포 파이프라인',
        subtitle: '기획 확정 → 구현 → 게코 시각 검증 → 실반영',
        nodes: [
          { id: 'plan', label: '기획 확정', sublabel: '요구사항 · 범위', tone: 'neutral' },
          { id: 'build', label: '코드 구현', sublabel: '레인 격리 작업', tone: 'primary' },
          { id: 'audit', label: '게코 시각 검증', sublabel: '겹침 · 글꼴 감사', tone: 'warn' },
          { id: 'ship', label: '실반영 완료', sublabel: '무중단 통합', tone: 'good' },
        ],
        edges: [
          { from: 'plan', to: 'build', label: '명세 전달' },
          { from: 'build', to: 'audit', label: '자동 감사' },
          { from: 'audit', to: 'ship', label: '승인 배포' },
        ],
      },
    },
    {
      subtypeKey: 'diagram:graph',
      cardId: 'w23-diag-graph',
      kindLabel: '도식 · 그래프',
      spec: {
        id: 'w23-spec-graph',
        widgetType: 'diagram',
        variant: 'graph',
        title: '서비스 양방향 동기화 그래프',
        subtitle: '양방향 엣지 + 순환 복귀 엣지 충돌 회피 검증',
        nodes: [
          { id: 'gateway', label: '로컬 게이트웨이', sublabel: 'HTTP · SSE 입구', tone: 'primary' },
          { id: 'auth', label: '권한 검증기', sublabel: '세션 · 스코프', tone: 'neutral' },
          { id: 'cache', label: '상태 캐시', sublabel: '실시간 스냅샷', tone: 'warn' },
          { id: 'worker', label: '비동기 작업 큐', sublabel: '에이전트 실행', tone: 'primary' },
          { id: 'store', label: '지식 저장소', sublabel: '온톨로지 영속화', tone: 'good' },
        ],
        edges: [
          { from: 'gateway', to: 'cache', label: '캐시 조회' },
          { from: 'cache', to: 'gateway', label: '스냅샷 응답' },
          { from: 'gateway', to: 'auth', label: '토큰 검증' },
          { from: 'auth', to: 'worker', label: '실행 위임' },
          { from: 'worker', to: 'store', label: '결과 기록' },
          { from: 'store', to: 'gateway', label: '상태 복귀' },
        ],
      },
    },
    {
      subtypeKey: 'diagram:layered',
      cardId: 'w23-diag-layered',
      kindLabel: '도식 · 계층흐름',
      spec: {
        id: 'w23-spec-layered',
        widgetType: 'diagram',
        variant: 'layered',
        title: 'EG-Desk 계층형 요청 흐름',
        subtitle: 'UI 계층 → 브리지 계층 → 영속·격리 계층',
        nodes: [
          { id: 'ui_canvas', label: '캔버스 오버레이', sublabel: '카드 · 크롬바', tone: 'primary' },
          { id: 'ui_dock', label: '하단 독 · 레일', sublabel: '탐색 · 전환', tone: 'primary' },
          { id: 'bridge_http', label: 'Desk HTTP 브리지', sublabel: '127.0.0.1 API', tone: 'neutral' },
          { id: 'bridge_mcp', label: 'MCP 도구 서버', sublabel: '표준 툴 호출', tone: 'neutral' },
          { id: 'db_onto', label: 'Membrain 온톨로지', sublabel: '관계 그래프', tone: 'good' },
          { id: 'vpc_sess', label: '가상 PC 세션', sublabel: '논리 격리', tone: 'warn' },
        ],
        edges: [
          { from: 'ui_canvas', to: 'bridge_http', label: '상태 요청' },
          { from: 'ui_dock', to: 'bridge_mcp', label: '도구 지시' },
          { from: 'bridge_http', to: 'db_onto', label: '맥락 저장' },
          { from: 'bridge_mcp', to: 'db_onto', label: '근거 조회' },
          { from: 'bridge_mcp', to: 'vpc_sess', label: '격리 실행' },
        ],
      },
    },
    {
      subtypeKey: 'diagram:sequence',
      cardId: 'w23-diag-sequence',
      kindLabel: '도식 · 시퀀스',
      spec: {
        id: 'w23-spec-sequence',
        widgetType: 'diagram',
        variant: 'sequence',
        title: '1인칭 실행 승인 시퀀스',
        subtitle: '초안 제안 → 가드 검사 → 승인 확정 → 복귀 알림',
        nodes: [
          { id: 'seq_draft', label: '에이전트 초안', sublabel: '작업 사양 생성', tone: 'neutral' },
          { id: 'seq_guard', label: '안전 가드', sublabel: '비가역 여부 판별', tone: 'warn' },
          { id: 'seq_approve', label: '사용자 승인', sublabel: '영수증 확인', tone: 'primary' },
          { id: 'seq_exec', label: '실행 완료', sublabel: '감사 로그 기록', tone: 'good' },
        ],
        edges: [
          { from: 'seq_draft', to: 'seq_guard', label: '사양 검증' },
          { from: 'seq_guard', to: 'seq_approve', label: '승인 요청' },
          { from: 'seq_approve', to: 'seq_exec', label: '확정 실행' },
          { from: 'seq_approve', to: 'seq_draft', label: '수정 반려' },
        ],
      },
    },
    {
      subtypeKey: 'diagram:timeline',
      cardId: 'w23-diag-timeline',
      kindLabel: '도식 · 타임라인',
      spec: {
        id: 'w23-spec-timeline',
        widgetType: 'diagram',
        variant: 'timeline',
        title: 'Wave 23 검증 마일스톤',
        subtitle: '완료 · 진행 중 · 예정 · 막힘 상태별 타임라인',
        items: [
          { id: 'tl-1', time: '09:30', title: '내부 공간 토큰 동결', detail: '11px 하한 · CJK 폭 메트릭 기준 확정', status: 'done', cardId: 'card-anchor-1' },
          { id: 'tl-2', time: '11:15', title: '11종 위젯 게코 실측', detail: '모든 도식·비교·차트·승인 위젯 기하 감사 실행 중', status: 'active' },
          { id: 'tl-3', time: '14:00', title: '다중 보드 격리 검증', detail: '숨김 보드 유령 충돌 0건 및 VPC 스위처 점검', status: 'pending' },
          { id: 'tl-4', time: '16:00', title: '외부 공유 최종 승인', detail: '오너 검토 전까지 외부 배포 대기', status: 'blocked' },
        ],
      },
    },
    {
      subtypeKey: 'diagram:layers',
      cardId: 'w23-diag-layers',
      kindLabel: '도식 · 계층스택',
      spec: {
        id: 'w23-spec-layers',
        widgetType: 'diagram',
        variant: 'layers',
        title: 'EG-Desk 4계층 아키텍처',
        subtitle: '표현 · 자기검증 · 배치 · 데이터 격리 스택',
        layers: [
          { id: 'l-surface', title: '1계층 · 데스크 캔버스 UI', tone: 'primary', items: ['디자인 토큰', '32px 크롬바', '공용 위젯 4종'] },
          { id: 'l-audit', title: '2계층 · 시각 자기검증', tone: 'good', items: ['요소 인벤토리', '기하 감사', '블라인드 비평'] },
          { id: 'l-layout', title: '3계층 · 전체 보드 배치', tone: 'neutral', items: ['토폴로지 분석', '빈 포켓 탐색', '제자리 갱신'] },
          { id: 'l-vpc', title: '4계층 · 호스트 · 출처 격리', tone: 'warn', items: ['내 PC 기본', '가상 PC 세션', 'P15 정리 배지'] },
        ],
      },
    },
  ];
}

function buildRemainingWidgetSubtypesSpecs() {
  return [
    {
      subtypeKey: 'compare:matrix',
      cardId: 'w23-cmp-matrix',
      kindLabel: '비교 · 매트릭스',
      spec: {
        id: 'w23-spec-matrix',
        widgetType: 'compare',
        variant: 'matrix',
        title: '배포 전략 비교 매트릭스',
        subtitle: '핵심 기준별 후보안 정량 비교',
        columns: ['반영 속도', '회귀 안전성', '운영 부담'],
        rows: [
          {
            label: '게코 실측 게이트',
            recommended: true,
            cells: [
              { text: '자동 30초', tone: 'good' },
              { text: '0px² 겹침 보증', tone: 'good' },
              { text: '낮음', tone: 'neutral' },
            ],
          },
          {
            label: '정적 유닛 단독',
            cells: [
              { text: '매우 빠름', tone: 'good' },
              { text: '렌더 오차 누락', tone: 'warn' },
              { text: '매우 낮음', tone: 'good' },
            ],
          },
          {
            label: '수동 육안 점검',
            cells: [
              { text: '느림 (20분+)', tone: 'bad' },
              { text: '편차 큼', tone: 'warn' },
              { text: '높음', tone: 'bad' },
            ],
          },
        ],
      },
    },
    {
      subtypeKey: 'compare:quadrant',
      cardId: 'w23-cmp-quadrant',
      kindLabel: '비교 · 사분면',
      spec: {
        id: 'w23-spec-quadrant',
        widgetType: 'compare',
        variant: 'quadrant',
        title: '작업 우선순위 2×2 사분면',
        subtitle: '사용자 체감 영향 대비 구현 용이성 분포',
        xLabel: '사용자 체감 영향',
        yLabel: '구현 용이성',
        quadrants: ['단기 보완', '즉시 실행', '보류 검토', '전략 투자'],
        points: [
          { id: 'q-edge', label: '엣지 충돌 회피', x: 84, y: 82, tone: 'good' },
          { id: 'q-font', label: '11px 글꼴 하한', x: 76, y: 74, tone: 'primary' },
          { id: 'q-vpc', label: '가상 PC 격리', x: 82, y: 28, tone: 'warn' },
          { id: 'q-board', label: '보드 유령 필터', x: 34, y: 78, tone: 'good' },
          { id: 'q-legacy', label: '구형 테마 유지', x: 22, y: 24, tone: 'bad' },
        ],
      },
    },
    {
      subtypeKey: 'compare:side-by-side',
      cardId: 'w23-cmp-sbs',
      kindLabel: '비교 · 대안',
      spec: {
        id: 'w23-spec-sbs',
        widgetType: 'compare',
        variant: 'side-by-side',
        title: '작업 호스트 운영안 비교',
        subtitle: '내 PC 기본 모드와 가상 PC 온디맨드 전환',
        left: {
          heading: '안 A · 내 PC 기본',
          badge: '추천',
          tone: 'good',
          summary: '일상 업무를 지연 없이 로컬 환경에서 즉시 실행',
          points: ['불필요한 시각 소음 없음', '로컬 파일·브라우저 즉시 접근'],
        },
        right: {
          heading: '안 B · 가상 PC 세션',
          badge: '격리',
          tone: 'primary',
          summary: 'QA 기록·샌드박스 실험만 논리적으로 분리',
          points: ['대화·권한·산출물 세션 격리', '정리 후 P15 출처 배지 보존'],
        },
        verdict: '기본은 내 PC로 차분하게 유지하고, 격리가 필요할 때만 가상 PC를 선택합니다.',
      },
    },
    {
      subtypeKey: 'chart:bar',
      cardId: 'w23-chart-bar',
      kindLabel: '차트 · 막대',
      spec: {
        id: 'w23-spec-bar',
        widgetType: 'chart',
        variant: 'bar',
        title: 'Wave 23 영역별 검증 통과율',
        subtitle: '실제 헤드리스 게코 기하 감사 기준',
        unit: '%',
        max: 100,
        items: [
          { label: '도식 6종 레이아웃', value: 100, tone: 'good', caption: '노드·엣지 라벨 0px² 겹침', cardId: 'card-jump-diag' },
          { label: '비교·매트릭스 보호', value: 96, tone: 'primary', caption: '최소 열 96px 및 스크롤' },
          { label: '승인 영수증 가독성', value: 92, tone: 'warn', caption: '대기·확정 상태 전이' },
          { label: '잔여 미세 결함 비중', value: 12, tone: 'bad', caption: '0% 달성 목표 추적 중' },
        ],
      },
    },
    {
      subtypeKey: 'chart:metrics',
      cardId: 'w23-chart-metrics',
      kindLabel: '차트 · 지표',
      spec: {
        id: 'w23-spec-metrics',
        widgetType: 'chart',
        variant: 'metrics',
        title: '실반영 핵심 KPI 지표',
        subtitle: '최근 게코 인증 사이클 측정치',
        items: [
          { label: '시각 감사 통과율', value: '100%', delta: '+4.2%p', tone: 'good' },
          { label: '평균 배치 지연', value: '18ms', delta: '-6ms 개선', tone: 'primary' },
          { label: '겹침 결함 건수', value: '0건', delta: '기준 충족', tone: 'good' },
          { label: '최소 글꼴 크기', value: '11px', delta: '하한 준수', tone: 'neutral' },
        ],
      },
    },
    {
      subtypeKey: 'approval:pending',
      cardId: 'w23-appr-pending',
      kindLabel: '승인 · 대기',
      spec: {
        id: 'w23-spec-appr-pending',
        widgetType: 'approval',
        title: '외부 메일 발송 확인',
        actionType: 'send-email',
        status: 'pending',
        headline: '주간 검증 리포트를 외부 파트너에게 발송합니다',
        targetLabel: 'partner-qa@example.invalid (참조 2명)',
        previewLines: [
          '제목: [EG-Desk] Wave 23 전체 위젯 게코 실측 요약',
          '첨부: wave23-audit-summary.pdf (민감정보 마스킹 완료)',
        ],
        consequence: '승인 즉시 외부 메일이 발송되며, 발송 이후 회수할 수 없습니다.',
        approveLabel: '승인하고 발송',
        cancelLabel: '취소',
      },
    },
    {
      subtypeKey: 'approval:decided',
      cardId: 'w23-appr-decided',
      kindLabel: '승인 · 완료',
      spec: {
        id: 'w23-spec-appr-decided',
        widgetType: 'approval',
        title: '공유 문서 저장 확인',
        actionType: 'shared-write',
        status: 'pending',
        headline: '팀 공용 아키텍처 문서를 최신 스냅샷으로 갱신합니다',
        targetLabel: '팀 위키 / EG-Desk-Architecture.md',
        previewLines: [
          '변경: 위젯 11종 실측 검증 결과 표 추가',
          '이력: 기존 버전 v14 자동 백업 유지',
        ],
        consequence: '승인하면 공용 문서가 즉시 덮어쓰기 저장됩니다.',
        approveLabel: '승인하고 저장',
        cancelLabel: '취소',
      },
    },
    {
      subtypeKey: 'diagram:artboard',
      cardId: 'w23-diag-artboard',
      kindLabel: '아트보드',
      chromeless: true,
      spec: {
        id: 'w23-spec-artboard-2p',
        widgetType: 'diagram',
        variant: 'artboard',
        title: '2패널 시각 자기검증 아트보드',
        subtitle: '정밀 DOM 기하 감사와 블라인드 시각 비평 루프',
        badge: 'Wave 23 · 2패널',
        panels: [
          {
            step: '1',
            eyebrow: 'LAYER A',
            title: '정밀 기하 감사',
            tone: 'primary',
            svg: {
              viewBox: '0 0 220 116',
              children: [
                { tag: 'rect', attrs: { x: '12', y: '16', width: '88', height: '42', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
                { tag: 'text', attrs: { x: '56', y: '41', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '요소 추출' },
                { tag: 'rect', attrs: { x: '120', y: '58', width: '88', height: '42', rx: '8', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-outline)' } },
                { tag: 'text', attrs: { x: '164', y: '83', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '0px² 겹침' },
              ],
            },
            rules: [{ key: '글꼴 하한', value: '11px 이상', tone: 'good' }],
          },
          {
            step: '2',
            eyebrow: 'LAYER B',
            title: '실측 PNG 비평',
            tone: 'good',
            svg: {
              viewBox: '0 0 220 116',
              children: [
                { tag: 'rect', attrs: { x: '14', y: '20', width: '86', height: '74', rx: '8', fill: 'var(--egd-success-bg)', stroke: 'var(--egd-success-ink)' } },
                { tag: 'text', attrs: { x: '57', y: '61', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '게코 캡처' },
                { tag: 'rect', attrs: { x: '120', y: '20', width: '86', height: '74', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
                { tag: 'text', attrs: { x: '163', y: '61', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '근본 패치' },
              ],
            },
            rules: [{ key: '크롬 충돌', value: '0건 통과', tone: 'good' }],
          },
        ],
        footer: '모든 공용 위젯은 11px 가독성 하한과 0px² 겹침 원칙을 충족해야 합니다',
      },
    },
  ];
}

function buildChartLineFallbackSpec() {
  return {
    id: 'w23-spec-chart-line-fallback',
    widgetType: 'chart',
    variant: 'line',
    title: '주간 응답 지연 추이 (line 정규화 검증)',
    subtitle: 'EGDeskVisualWidgets chart:line 입력 → bar 정규화 렌더 검증',
    unit: 'ms',
    max: 100,
    items: [
      { label: '1주차 평균', value: 64, tone: 'warn', caption: '초기 기준선' },
      { label: '2주차 평균', value: 42, tone: 'primary', caption: '배치 최적화' },
      { label: '3주차 평균', value: 24, tone: 'good', caption: '캐시 적용' },
      { label: '4주차 평균', value: 18, tone: 'good', caption: '목표 달성' },
    ],
  };
}

function buildCancelApprovalSpec() {
  return {
    id: 'w23-spec-appr-cancel',
    widgetType: 'approval',
    title: 'ERP 전표 반영 확인',
    actionType: 'erp-save',
    status: 'pending',
    headline: '12월 마감 전표 3건을 ERP에 일괄 반영합니다',
    targetLabel: '회계 ERP / 2026-12 마감 장부',
    previewLines: ['전표 #1204: 클라우드 인프라 정산', '전표 #1205: QA 라이선스 갱신'],
    consequence: '취소하면 ERP 기록은 변경되지 않고 그대로 유지됩니다.',
    approveLabel: '승인하고 반영',
    cancelLabel: '취소',
  };
}

// ============================================================================
// In-Gecko Shared Gallery Runtime (installed inside real Headless Firefox)
// ============================================================================

function installGalleryRuntime() {
  const { VisualWidgets, CanvasLayout, VisualAudit, CardChromeLayer } = window.__EGD__;
  const viewport = document.getElementById('egd-canvas-viewport');
  const canvasLayer = document.getElementById('egd-canvas-layer');
  const chromeLayer = document.getElementById('egd-card-chrome-layer');
  const zoomChip = document.getElementById('egd-gallery-zoom-chip');

  const state = {
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
    cards: new Map(),
    spotlightEvents: [],
    approvalDecisions: [],
  };

  function clearBoard() {
    canvasLayer.replaceChildren();
    chromeLayer.replaceChildren();
    state.cards.clear();
    state.spotlightEvents.length = 0;
    state.approvalDecisions.length = 0;
  }

  function makeChromeItem(rec) {
    if (rec.chromeless) return null;
    const item = document.createElement('div');
    item.className = 'egd-card-chrome-item';
    item.setAttribute('data-card-id', rec.id);
    if (rec.boardId) item.setAttribute('data-board-id', rec.boardId);
    if (rec.hidden) {
      item.hidden = true;
      item.style.display = 'none';
    }
    if (rec.active) item.setAttribute('data-active', '1');

    const bar = document.createElement('div');
    bar.className = 'egd-card-chrome-bar';
    const grip = document.createElement('span');
    grip.className = 'egd-card-chrome-grip';
    grip.textContent = '⋮⋮';
    const title = document.createElement('span');
    title.className = 'egd-card-chrome-title';
    title.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;';
    title.textContent = rec.title;
    const badge = document.createElement('span');
    badge.className = 'egd-card-chrome-kind-icon egd-widget-badge';
    badge.textContent = rec.kindLabel;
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
    if (rec.hidden) {
      el.hidden = true;
      el.style.display = 'none';
    } else {
      el.hidden = false;
      el.style.display = '';
    }
    if (rec.chromeEl) {
      if (rec.hidden) {
        rec.chromeEl.hidden = true;
        rec.chromeEl.style.display = 'none';
      } else {
        rec.chromeEl.hidden = false;
        rec.chromeEl.style.display = '';
      }
    }
  }

  function syncChromeLayer() {
    const { zoom } = state.camera;
    const vpRect = viewport.getBoundingClientRect();
    const lowZoomThreshold = CardChromeLayer?.CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD ?? 0.405;
    for (const rec of state.cards.values()) {
      if (!rec.chromeEl || rec.hidden) continue;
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
    if (zoomChip) zoomChip.textContent = `${Math.round(zoom * 100)}% · Wave 23`;
    syncChromeLayer();
  }

  function mountWidgetCard({
    id,
    subtypeKey = null,
    title,
    kindLabel,
    kind = 'widget',
    topic = null,
    anchorIds = [],
    boardId = 'board-a',
    hidden = false,
    rect,
    spec,
    chromeless = false,
    active = false,
    extraFooterEl = null,
  }) {
    const card = document.createElement('section');
    card.id = id;
    card.setAttribute('data-card-id', id);
    card.setAttribute('data-board-id', boardId);
    if (subtypeKey) card.setAttribute('data-subtype-key', subtypeKey);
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

    const rendered = VisualWidgets.renderVisualWidget(document, spec, {
      onSpotlightCard: (targetCardId) => state.spotlightEvents.push({ fromCardId: id, targetCardId }),
      onDecision: (payload) => state.approvalDecisions.push({ cardId: id, ...payload }),
    });
    if (!rendered.ok) throw new Error(`renderVisualWidget failed for ${id}: ${rendered.error}`);
    body.append(rendered.element);
    if (extraFooterEl) body.append(extraFooterEl);
    card.append(body);
    canvasLayer.append(card);

    const rec = {
      id,
      subtypeKey,
      boardId,
      hidden: Boolean(hidden),
      kind,
      kindLabel,
      title: title || spec.title,
      topic,
      anchorIds: [...anchorIds],
      rect: { ...rect },
      chromeless: Boolean(chromeless),
      active: Boolean(active),
      isArtifact: true,
      widgetType: rendered.widget.widgetType,
      variant: rendered.widget.variant,
      el: card,
      bodyEl: body,
      chromeEl: null,
    };
    applyCardWorldStyle(rec);
    rec.chromeEl = makeChromeItem(rec);
    state.cards.set(id, rec);
    return rec;
  }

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
    if (!rec.chromeless && rec.chromeEl && !rec.hidden) {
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

  function inspectSvgGeometry(cardEl) {
    const svgs = [...cardEl.querySelectorAll('svg')];
    if (!svgs.length) return { svgCount: 0, brokenViewBoxes: [], nodeNodeOverlap: 0, labelNodeOverlap: 0, labelLabelOverlap: 0, textOverflows: [], minSvgFontPx: null };

    const brokenViewBoxes = [];
    const textOverflows = [];
    let nodeNodeOverlap = 0;
    let labelNodeOverlap = 0;
    let labelLabelOverlap = 0;
    const fontSizes = [];

    for (const svg of svgs) {
      const vb = svg.getAttribute('viewBox') || '';
      const parts = vb.trim().split(/\s+/).map(Number);
      const sr = svg.getBoundingClientRect();
      const validVb = parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0;
      if (!validVb || sr.width <= 0 || sr.height <= 0) {
        brokenViewBoxes.push({ className: svg.getAttribute('class') || '', viewBox: vb, width: sr.width, height: sr.height });
      }

      // Check flow diagram nodes & edge labels if present
      const nodes = [...svg.querySelectorAll('[data-egd-va-role="diagram-node"]')].map(g => {
        const box = g.querySelector('.egd-widget-flow-box');
        const br = (box || g).getBoundingClientRect();
        for (const t of g.querySelectorAll('text')) {
          const tr = t.getBoundingClientRect();
          const fs = parseFloat(getComputedStyle(t).fontSize);
          if (Number.isFinite(fs)) fontSizes.push(fs);
          if (tr.left < br.left - 1.5 || tr.right > br.right + 1.5 || tr.top < br.top - 1.5 || tr.bottom > br.bottom + 1.5) {
            textOverflows.push({
              kind: 'diagram-node-text',
              nodeId: g.getAttribute('data-egd-va-id'),
              text: t.textContent,
              textRect: { left: Math.round(tr.left * 10) / 10, top: Math.round(tr.top * 10) / 10, right: Math.round(tr.right * 10) / 10, bottom: Math.round(tr.bottom * 10) / 10 },
              boxRect: { left: Math.round(br.left * 10) / 10, top: Math.round(br.top * 10) / 10, right: Math.round(br.right * 10) / 10, bottom: Math.round(br.bottom * 10) / 10 },
            });
          }
        }
        return { id: g.getAttribute('data-egd-va-id'), rect: { left: br.left, top: br.top, right: br.right, bottom: br.bottom } };
      });

      const edgeLabels = [...svg.querySelectorAll('[data-egd-va-role="diagram-edge-label"]')].map(g => {
        const pill = g.querySelector('.egd-widget-flow-edge-pill');
        const txt = g.querySelector('.egd-widget-flow-edge-label');
        const pr = (pill || g).getBoundingClientRect();
        if (txt) {
          const tr = txt.getBoundingClientRect();
          const fs = parseFloat(getComputedStyle(txt).fontSize);
          if (Number.isFinite(fs)) fontSizes.push(fs);
          if (tr.left < pr.left - 1.5 || tr.right > pr.right + 1.5 || tr.top < pr.top - 1.5 || tr.bottom > pr.bottom + 1.5) {
            textOverflows.push({
              kind: 'edge-label-text',
              edgeId: g.getAttribute('data-egd-va-id'),
              text: txt.textContent,
              textRect: { left: Math.round(tr.left * 10) / 10, top: Math.round(tr.top * 10) / 10, right: Math.round(tr.right * 10) / 10, bottom: Math.round(tr.bottom * 10) / 10 },
              pillRect: { left: Math.round(pr.left * 10) / 10, top: Math.round(pr.top * 10) / 10, right: Math.round(pr.right * 10) / 10, bottom: Math.round(pr.bottom * 10) / 10 },
            });
          }
        }
        return { id: g.getAttribute('data-egd-va-id'), rect: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom } };
      });

      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          nodeNodeOverlap += rectOverlapPx2(nodes[i].rect, nodes[j].rect);
        }
      }
      for (let i = 0; i < edgeLabels.length; i += 1) {
        for (const n of nodes) labelNodeOverlap += rectOverlapPx2(edgeLabels[i].rect, n.rect);
        for (let j = i + 1; j < edgeLabels.length; j += 1) {
          labelLabelOverlap += rectOverlapPx2(edgeLabels[i].rect, edgeLabels[j].rect);
        }
      }

      // Check all SVG <text> fonts & containment inside SVG bounds
      for (const t of svg.querySelectorAll('text')) {
        const fs = parseFloat(getComputedStyle(t).fontSize);
        if (Number.isFinite(fs)) fontSizes.push(fs);
        const tr = t.getBoundingClientRect();
        if (tr.width > 0 && tr.height > 0 && (tr.left < sr.left - 2 || tr.right > sr.right + 2 || tr.top < sr.top - 2 || tr.bottom > sr.bottom + 2)) {
          textOverflows.push({
            kind: 'svg-bounds-overflow',
            text: t.textContent,
            textRect: { left: Math.round(tr.left * 10) / 10, top: Math.round(tr.top * 10) / 10, right: Math.round(tr.right * 10) / 10, bottom: Math.round(tr.bottom * 10) / 10 },
            svgRect: { left: Math.round(sr.left * 10) / 10, top: Math.round(sr.top * 10) / 10, right: Math.round(sr.right * 10) / 10, bottom: Math.round(sr.bottom * 10) / 10 },
          });
        }
      }
    }

    return {
      svgCount: svgs.length,
      brokenViewBoxes,
      nodeNodeOverlap: Math.round(nodeNodeOverlap * 100) / 100,
      labelNodeOverlap: Math.round(labelNodeOverlap * 100) / 100,
      labelLabelOverlap: Math.round(labelLabelOverlap * 100) / 100,
      textOverflows,
      minSvgFontPx: fontSizes.length ? Math.min(...fontSizes) : null,
    };
  }

  // Strictly runs UNFILTERED real Gecko EGDeskVisualAudit.extractVisualElementInventory + auditVisualRegionGeometry
  function auditCardElement(cardEl, { cardId, cardRect = null, zoom = 1, neighborCardRects = [], hudRects = [], subtypeKey = null } = {}) {
    const r = cardEl.getBoundingClientRect();
    const ownRect = cardRect || { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    const inv = VisualAudit.extractVisualElementInventory(cardEl, {
      cardId,
      cardRect: ownRect,
      zoom,
    });
    const audit = VisualAudit.auditVisualRegionGeometry(inv, {
      neighborCardRects,
      hudRects,
    });

    const elById = new Map(audit.elements.map(e => [e.id, e]));
    const detailedDefects = audit.defects.map(d => {
      const e1 = d.elementId ? elById.get(d.elementId) : null;
      const e2 = d.otherElementId ? elById.get(d.otherElementId) : null;
      return {
        ...d,
        element: e1 ? { id: e1.id, role: e1.role, tag: e1.tag, text: e1.text.slice(0, 60), rect: e1.rect, fontSizePx: e1.fontSizePx, scrollW: e1.scrollWidth, clientW: e1.clientWidth, scrollH: e1.scrollHeight, clientH: e1.clientHeight } : null,
        other: e2 ? { id: e2.id, role: e2.role, tag: e2.tag, text: e2.text.slice(0, 60), rect: e2.rect, fontSizePx: e2.fontSizePx } : null,
      };
    });

    const body = cardEl.querySelector('.egd-widget-card-body, .egd-card-body');
    const bodyClipX = body ? Math.max(0, Math.round((body.scrollWidth - body.clientWidth) * 100) / 100) : 0;
    const bodyClipY = body ? Math.max(0, Math.round((body.scrollHeight - body.clientHeight) * 100) / 100) : 0;

    // Also measure minimum computed font size across ALL visible text-bearing elements inside card (even buttons/spans not in VisualAudit roles)
    let minVisibleFontPx = Infinity;
    let smallestFontSample = null;
    const walker = document.createTreeWalker(cardEl, NodeFilter.SHOW_TEXT);
    let tn;
    while ((tn = walker.nextNode())) {
      if (!tn.nodeValue || !tn.nodeValue.trim()) continue;
      const pe = tn.parentElement;
      if (!pe) continue;
      const cs = getComputedStyle(pe);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const pr = pe.getBoundingClientRect();
      if (pr.width <= 0 || pr.height <= 0) continue;
      const fs = parseFloat(cs.fontSize);
      if (Number.isFinite(fs) && fs < minVisibleFontPx) {
        minVisibleFontPx = fs;
        smallestFontSample = {
          tag: pe.tagName.toLowerCase(),
          className: typeof pe.className === 'string' ? pe.className : (pe.className?.baseVal || ''),
          text: tn.nodeValue.trim().slice(0, 40),
          fontSizePx: fs,
        };
      }
    }

    const svgGeom = inspectSvgGeometry(cardEl);

    return {
      cardId,
      subtypeKey,
      cardRect: {
        left: Math.round(ownRect.left * 10) / 10,
        top: Math.round(ownRect.top * 10) / 10,
        width: Math.round(ownRect.width * 10) / 10,
        height: Math.round(ownRect.height * 10) / 10,
      },
      elementCount: audit.elements.length,
      ok: audit.ok,
      defectCount: audit.defectCount,
      byCode: audit.summary.byCode,
      defects: detailedDefects,
      bodyClipX,
      bodyClipY,
      minVisibleFontPx: Number.isFinite(minVisibleFontPx) ? minVisibleFontPx : null,
      smallestFontSample,
      svgGeom,
    };
  }

  function auditCardById(cardId, { zoom = state.camera.zoom, includeNeighbors = true, includeHud = true } = {}) {
    const rec = state.cards.get(cardId);
    if (!rec) throw new Error(`auditCardById: unknown cardId ${cardId}`);
    const ownRect = measureCardOuterScreenRect(rec);
    const neighborCardRects = includeNeighbors
      ? [...state.cards.values()]
          .filter(c => c.id !== cardId && !c.hidden)
          .map(c => ({ id: c.id, rect: measureCardOuterScreenRect(c) }))
      : [];
    const hudRects = includeHud ? getHudRects() : [];
    return auditCardElement(rec.el, {
      cardId: rec.id,
      cardRect: ownRect,
      zoom,
      neighborCardRects,
      hudRects,
      subtypeKey: rec.subtypeKey,
    });
  }

  function focusCardInSafeViewport(cardId, { zoom = 1 } = {}) {
    const rec = state.cards.get(cardId);
    if (!rec) throw new Error(`focusCardInSafeViewport: unknown cardId ${cardId}`);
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

  function fitVisibleCardsInSafeViewport() {
    const hud = getHudRects();
    const rail = hud.find(h => h.id === 'egd-desk-rail')?.rect;
    const dock = hud.find(h => h.id === 'egd-dock')?.rect;
    const designBar = hud.find(h => h.id === 'egd-canvas-design-bar')?.rect;
    const safeLeft = 18;
    const safeTop = Math.ceil((rail?.bottom ?? 52) + 42);
    const safeRight = Math.floor((designBar?.left ?? window.innerWidth) - 18);
    const safeBottom = Math.floor((dock?.top ?? window.innerHeight) - 16);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const rec of state.cards.values()) {
      if (rec.hidden) continue;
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

  function checkVisibleOuterPairsAndHud() {
    const hudRects = getHudRects();
    const visibleRecs = [...state.cards.values()].filter(r => !r.hidden);
    const outerRects = visibleRecs.map(r => ({ id: r.id, rect: measureCardOuterScreenRect(r) }));
    const cardCollisions = [];
    for (let i = 0; i < outerRects.length; i += 1) {
      for (let j = i + 1; j < outerRects.length; j += 1) {
        const ov = rectOverlapPx2(outerRects[i].rect, outerRects[j].rect);
        if (ov > 0) cardCollisions.push({ a: outerRects[i].id, b: outerRects[j].id, overlapPx2: ov });
      }
    }
    const hudOcclusions = [];
    for (const item of outerRects) {
      for (const hud of hudRects) {
        const ov = rectOverlapPx2(item.rect, hud.rect);
        if (ov > 0) hudOcclusions.push({ cardId: item.id, hudId: hud.id, overlapPx2: ov, cardRect: item.rect, hudRect: hud.rect });
      }
    }
    return { cardCollisions, hudOcclusions, visibleCount: visibleRecs.length, hudRects };
  }

  function layoutGridPositions(items, { cols = 3, gapX = 56, gapY = 88, startX = 24, startY = 96 } = {}) {
    const rows = [];
    for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));
    const positions = new Map();
    let curY = startY;
    for (const row of rows) {
      let curX = startX;
      let maxH = 0;
      for (const item of row) {
        positions.set(item.cardId, { x: curX, y: curY, width: item.width, height: item.height });
        curX += item.width + gapX;
        if (item.height > maxH) maxH = item.height;
      }
      curY += maxH + gapY;
    }
    return positions;
  }

  window.__W23__ = {
    state,
    clearBoard,
    mountWidgetCard,
    applyCardWorldStyle,
    syncChromeLayer,
    setCamera,
    getHudRects,
    measureCardOuterScreenRect,
    rectOverlapPx2,
    inspectSvgGeometry,
    auditCardElement,
    auditCardById,
    focusCardInSafeViewport,
    fitVisibleCardsInSafeViewport,
    checkVisibleOuterPairsAndHud,
    layoutGridPositions,
  };
  return true;
}

function summarizeReportForDiagnostic(report) {
  return {
    subtype: report.subtypeKey,
    cardId: report.cardId,
    cardRect: report.cardRect,
    elements: report.elementCount,
    ok: report.ok,
    defectCount: report.defectCount,
    byCode: report.byCode,
    bodyClipX: report.bodyClipX,
    bodyClipY: report.bodyClipY,
    minVisibleFontPx: report.minVisibleFontPx,
    smallestFontSample: report.smallestFontSample,
    svgBrokenViewBoxes: report.svgGeom?.brokenViewBoxes?.length ?? 0,
    svgOverflows: report.svgGeom?.textOverflows?.length ?? 0,
    defects: report.defects.slice(0, 6),
  };
}

// ============================================================================
// TEST 1 — All 6 Non-Artboard Diagram Variants (Recommended Size + 360px Narrow)
// ============================================================================

test('1. All 6 Non-Artboard Diagram Variants (flow, graph w/ bidir+return, layered, sequence, timeline, layers) in real Headless Gecko', async (t) => {
  let gecko;
  try {
    gecko = await launchGalleryGecko({
      prefix: 'wave23-t1-diagrams-',
      harnessOptions: { boardName: 'Wave 23 · 도식 6종 갤러리' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installGalleryRuntime);

  const diagramDefs = buildAllSixNonArtboardDiagramSpecs();

  const runResult = await gecko.call(async (defs) => {
    const w23 = window.__W23__;
    const { VisualWidgets } = window.__EGD__;
    w23.clearBoard();

    // Compute recommended sizes for all 6 diagram variants
    const sizedDefs = defs.map(def => {
      const rec = VisualWidgets.computeWidgetRecommendedSize(def.spec);
      const staticAudit = VisualWidgets.auditWidgetInnerSpecGeometry(def.spec);
      return { ...def, rec, staticAudit, width: rec.width, height: rec.height };
    });

    const positions = w23.layoutGridPositions(sizedDefs, { cols: 3, gapX: 60, gapY: 96, startX: 24, startY: 96 });
    for (const item of sizedDefs) {
      w23.mountWidgetCard({
        id: item.cardId,
        subtypeKey: item.subtypeKey,
        title: item.spec.title,
        kindLabel: item.kindLabel,
        rect: positions.get(item.cardId),
        spec: item.spec,
        active: item.subtypeKey === 'diagram:graph',
      });
    }

    // 1) Audit every single one of the 6 variants at 1.0x native zoom (focused in safe viewport)
    const recommendedAudits = {};
    for (const item of sizedDefs) {
      w23.focusCardInSafeViewport(item.cardId, { zoom: 1 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      // Pass neighborCardRects (all spaced with >=60px gaps) and hudRects = [] for 1x focused inner geometry audit
      // (outer gallery HUD occlusion is checked on the full gallery layout right after!)
      recommendedAudits[item.subtypeKey] = {
        recSize: item.rec,
        staticAuditOk: item.staticAudit.ok,
        staticAuditDefects: item.staticAudit.defects,
        ...w23.auditCardById(item.cardId, { zoom: 1, includeNeighbors: true, includeHud: false }),
      };
    }

    // Verify timeline jump button click fires onSpotlightCard cleanly
    const jumpBtn = document.querySelector('#w23-diag-timeline .egd-widget-jump-btn');
    if (jumpBtn) jumpBtn.click();
    const timelineSpotlightEvents = [...w23.state.spotlightEvents];

    // 2) Narrow 360px resilience audit for ALL 6 diagram variants (standalone 360px card probes)
    const narrow360Audits = {};
    for (const item of sizedDefs) {
      const probe = document.createElement('section');
      probe.id = `${item.cardId}-360`;
      probe.setAttribute('data-card-id', probe.id);
      probe.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-diagram';
      // Give generous vertical room for reflowed timeline/layers at 360px while testing exact 360px width
      const narrowH = (item.spec.variant === 'timeline' || item.spec.variant === 'layers')
        ? Math.max(item.rec.height + 90, 320)
        : Math.max(item.rec.height, 210);
      probe.style.cssText = `position:fixed;left:40px;top:96px;width:360px;height:${narrowH}px;z-index:9999;`;
      const body = document.createElement('div');
      body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
      const rendered = VisualWidgets.renderVisualWidget(document, item.spec);
      body.append(rendered.element);
      probe.append(body);
      document.body.append(probe);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      const audit360 = w23.auditCardElement(probe, {
        cardId: probe.id,
        zoom: 1,
        neighborCardRects: [],
        hudRects: [],
        subtypeKey: `${item.subtypeKey}@360px`,
      });
      const outerRect = probe.getBoundingClientRect();
      narrow360Audits[item.subtypeKey] = {
        ...audit360,
        renderedWidthPx: Math.round(outerRect.width * 10) / 10,
      };
      probe.remove();
    }

    // 3) Negative control on a standalone clone of diagram:graph:
    // Inject edge-label overlap onto node + sub-11px font -> must be caught by real Gecko VisualAudit!
    const negProbe = document.createElement('section');
    negProbe.id = 'w23-neg-diag-probe';
    negProbe.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-diagram';
    const graphDef = sizedDefs.find(d => d.subtypeKey === 'diagram:graph');
    negProbe.style.cssText = `position:fixed;left:40px;top:96px;width:${graphDef.rec.width}px;height:${graphDef.rec.height}px;z-index:9999;`;
    const negBody = document.createElement('div');
    negBody.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    negBody.append(VisualWidgets.renderVisualWidget(document, graphDef.spec).element);
    negProbe.append(negBody);
    document.body.append(negProbe);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const firstNodeBox = negProbe.querySelector('[data-egd-va-role="diagram-node"] .egd-widget-flow-box');
    const firstEdgeG = negProbe.querySelector('[data-egd-va-role="diagram-edge-label"]');
    const firstPill = firstEdgeG?.querySelector('.egd-widget-flow-edge-pill');
    if (firstNodeBox && firstEdgeG && firstPill) {
      const dx = Math.round(parseFloat(firstNodeBox.getAttribute('x')) - parseFloat(firstPill.getAttribute('x')) + 6);
      const dy = Math.round(parseFloat(firstNodeBox.getAttribute('y')) - parseFloat(firstPill.getAttribute('y')) + 6);
      firstEdgeG.setAttribute('transform', `translate(${dx}, ${dy})`);
    }
    const negSub = negProbe.querySelector('.egd-widget-subtitle');
    if (negSub) negSub.style.fontSize = '9px';
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const negControl = w23.auditCardElement(negProbe, { cardId: negProbe.id, zoom: 1, subtypeKey: 'negative-control' });
    negProbe.remove();

    // 4) Fit all 6 diagram cards cleanly into 1440x900 safe viewport for PNG gallery capture
    const galleryFit = w23.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const galleryOuter = w23.checkVisibleOuterPairsAndHud();

    return {
      recommendedAudits,
      narrow360Audits,
      timelineSpotlightEvents,
      negControl,
      galleryFit,
      galleryOuter,
    };
  }, diagramDefs);

  // Always capture w23-01-diagrams-gallery.png BEFORE assertions so visual evidence is preserved!
  const shot01 = await gecko.takeScreenshot('w23-01-diagrams-gallery.png');

  t.diagnostic(`Wave 23 Test 1 Gallery PNG: ${shot01.path} (${shot01.width}x${shot01.height}, ${shot01.bytes}B, fitZoom=${runResult.galleryFit.zoom})`);
  for (const def of diagramDefs) {
    t.diagnostic(`  [1.0x rec] ${JSON.stringify(summarizeReportForDiagnostic(runResult.recommendedAudits[def.subtypeKey]))}`);
    t.diagnostic(`  [360px   ] ${JSON.stringify(summarizeReportForDiagnostic(runResult.narrow360Audits[def.subtypeKey]))}`);
  }

  await t.test('1a. Gallery PNG valid (>10KB) & 0px² outer card/HUD overlap across all 6 diagram variants', () => {
    assert.ok(shot01.bytes > 10240, `w23-01-diagrams-gallery.png too small (${shot01.bytes}B)`);
    assert.equal(shot01.width, 1440);
    assert.equal(shot01.height, 900);
    assert.deepEqual(runResult.galleryOuter.cardCollisions, [], `Gallery card collisions: ${JSON.stringify(runResult.galleryOuter.cardCollisions)}`);
    assert.deepEqual(runResult.galleryOuter.hudOcclusions, [], `Gallery HUD occlusions: ${JSON.stringify(runResult.galleryOuter.hudOcclusions)}`);
    assert.equal(runResult.timelineSpotlightEvents.length, 1, 'timeline jump button must trigger onSpotlightCard');
    assert.equal(runResult.timelineSpotlightEvents[0].targetCardId, 'card-anchor-1');
  });

  for (const def of diagramDefs) {
    await t.test(`1b. ${def.subtypeKey} at recommended size (1.0x): 0 VisualAudit defects, >=11px font, valid SVG/DOM`, () => {
      const rep = runResult.recommendedAudits[def.subtypeKey];
      assert.equal(rep.staticAuditOk, true, `${def.subtypeKey} static inner spec audit failed: ${JSON.stringify(rep.staticAuditDefects)}`);
      assert.equal(rep.byCode.inner_element_overlap || 0, 0, `${def.subtypeKey} inner_element_overlap: ${JSON.stringify(rep.defects.filter(d => d.code === 'inner_element_overlap'))}`);
      assert.equal(rep.byCode.text_overflow_parent || 0, 0, `${def.subtypeKey} text_overflow_parent: ${JSON.stringify(rep.defects.filter(d => d.code === 'text_overflow_parent'))}`);
      assert.equal(rep.byCode.text_clipping || 0, 0, `${def.subtypeKey} text_clipping: ${JSON.stringify(rep.defects.filter(d => d.code === 'text_clipping'))}`);
      assert.equal(rep.byCode.unreadable_font || 0, 0, `${def.subtypeKey} unreadable_font: ${JSON.stringify(rep.defects.filter(d => d.code === 'unreadable_font'))}`);
      assert.equal(rep.byCode.empty_placeholder || 0, 0, `${def.subtypeKey} empty_placeholder: ${JSON.stringify(rep.defects.filter(d => d.code === 'empty_placeholder'))}`);
      assert.equal(rep.ok, true, `${def.subtypeKey} UNFILTERED Gecko VisualAudit failed (${rep.defectCount}): ${JSON.stringify(rep.defects)}`);
      assert.ok((rep.minVisibleFontPx ?? 0) >= 11, `${def.subtypeKey} smallest visible font < 11px: ${JSON.stringify(rep.smallestFontSample)}`);
      assert.equal(rep.bodyClipX, 0, `${def.subtypeKey} card body horizontal clip: +${rep.bodyClipX}px`);
      assert.equal(rep.bodyClipY, 0, `${def.subtypeKey} card body vertical clip: +${rep.bodyClipY}px`);
      assert.deepEqual(rep.svgGeom.brokenViewBoxes, [], `${def.subtypeKey} broken SVG viewBox: ${JSON.stringify(rep.svgGeom.brokenViewBoxes)}`);
      assert.equal(rep.svgGeom.nodeNodeOverlap, 0, `${def.subtypeKey} SVG node-node overlap: ${rep.svgGeom.nodeNodeOverlap}px²`);
      assert.equal(rep.svgGeom.labelNodeOverlap, 0, `${def.subtypeKey} SVG edge-label vs node overlap: ${rep.svgGeom.labelNodeOverlap}px²`);
      assert.equal(rep.svgGeom.labelLabelOverlap, 0, `${def.subtypeKey} SVG edge-label vs edge-label overlap: ${rep.svgGeom.labelLabelOverlap}px²`);
      assert.deepEqual(rep.svgGeom.textOverflows, [], `${def.subtypeKey} SVG text overflows: ${JSON.stringify(rep.svgGeom.textOverflows)}`);
    });

    await t.test(`1c. ${def.subtypeKey} narrow 360px resilience: 0 overlaps, 0 parent overflow, 0 clipping, >=11px font`, () => {
      const rep360 = runResult.narrow360Audits[def.subtypeKey];
      assert.equal(rep360.renderedWidthPx, 360, `${def.subtypeKey} narrow card outer width must be 360px`);
      assert.equal(rep360.byCode.inner_element_overlap || 0, 0, `${def.subtypeKey}@360px inner_element_overlap: ${JSON.stringify(rep360.defects.filter(d => d.code === 'inner_element_overlap'))}`);
      assert.equal(rep360.byCode.text_overflow_parent || 0, 0, `${def.subtypeKey}@360px text_overflow_parent: ${JSON.stringify(rep360.defects.filter(d => d.code === 'text_overflow_parent'))}`);
      assert.equal(rep360.byCode.text_clipping || 0, 0, `${def.subtypeKey}@360px text_clipping: ${JSON.stringify(rep360.defects.filter(d => d.code === 'text_clipping'))}`);
      assert.equal(rep360.byCode.unreadable_font || 0, 0, `${def.subtypeKey}@360px unreadable_font: ${JSON.stringify(rep360.defects.filter(d => d.code === 'unreadable_font'))}`);
      assert.equal(rep360.byCode.empty_placeholder || 0, 0, `${def.subtypeKey}@360px empty_placeholder: ${JSON.stringify(rep360.defects.filter(d => d.code === 'empty_placeholder'))}`);
      assert.equal(rep360.ok, true, `${def.subtypeKey}@360px UNFILTERED VisualAudit failed (${rep360.defectCount}): ${JSON.stringify(rep360.defects)}`);
      assert.equal(rep360.bodyClipX, 0, `${def.subtypeKey}@360px horizontal clip: +${rep360.bodyClipX}px`);
      assert.deepEqual(rep360.svgGeom.brokenViewBoxes, [], `${def.subtypeKey}@360px broken SVG viewBox: ${JSON.stringify(rep360.svgGeom.brokenViewBoxes)}`);
      assert.deepEqual(rep360.svgGeom.textOverflows, [], `${def.subtypeKey}@360px SVG text overflow: ${JSON.stringify(rep360.svgGeom.textOverflows)}`);
    });
  }

  await t.test('1d. Negative control: injected SVG edge-label collision + 9px font detected deterministically', () => {
    assert.equal(runResult.negControl.ok, false, 'Negative control probe must FAIL VisualAudit');
    assert.ok((runResult.negControl.byCode.inner_element_overlap || 0) >= 1, `Expected inner_element_overlap in negative control: ${JSON.stringify(runResult.negControl.byCode)}`);
    assert.ok((runResult.negControl.byCode.unreadable_font || 0) >= 1, `Expected unreadable_font in negative control: ${JSON.stringify(runResult.negControl.byCode)}`);
  });
});

// ============================================================================
// TEST 2 — All Remaining Widget Subtypes (compare x3, chart x2 + line norm, approval pending+decided, artboard 2-panel)
// ============================================================================

test('2. All Remaining Widget Subtypes (compare: matrix/quadrant/side-by-side, chart: bar/line->bar/metrics, approval pending+decided, diagram: artboard 2-panel) in real Headless Gecko', async (t) => {
  let gecko;
  try {
    gecko = await launchGalleryGecko({
      prefix: 'wave23-t2-remaining-',
      harnessOptions: { boardName: 'Wave 23 · 비교·차트·승인·아트보드' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installGalleryRuntime);

  const widgetDefs = buildRemainingWidgetSubtypesSpecs();
  const chartLineSpec = buildChartLineFallbackSpec();
  const cancelApprovalSpec = buildCancelApprovalSpec();

  const runResult = await gecko.call(async (defs, lineSpec, cancelSpec) => {
    const w23 = window.__W23__;
    const { VisualWidgets } = window.__EGD__;
    w23.clearBoard();

    const sizedDefs = defs.map(def => {
      const rec = VisualWidgets.computeWidgetRecommendedSize(def.spec);
      const staticAudit = VisualWidgets.auditWidgetInnerSpecGeometry(def.spec);
      return { ...def, rec, staticAudit, width: rec.width, height: rec.height };
    });

    const positions = w23.layoutGridPositions(sizedDefs, { cols: 4, gapX: 56, gapY: 92, startX: 24, startY: 96 });
    for (const item of sizedDefs) {
      w23.mountWidgetCard({
        id: item.cardId,
        subtypeKey: item.subtypeKey,
        title: item.spec.title,
        kindLabel: item.kindLabel,
        kind: item.chromeless ? 'artboard' : 'widget',
        rect: positions.get(item.cardId),
        spec: item.spec,
        chromeless: Boolean(item.chromeless),
        active: item.subtypeKey === 'compare:quadrant',
      });
    }

    // 1) Audit approval:decided card BEFORE click (pending state), then CLICK approve button, then re-audit AFTER click!
    w23.focusCardInSafeViewport('w23-appr-decided', { zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const decidedCardEl = document.getElementById('w23-appr-decided');
    const approveStatusBefore = decidedCardEl.querySelector('[data-testid="wgt-approval-status"]')?.textContent?.trim();
    const approveBtn = decidedCardEl.querySelector('[data-testid="wgt-approval-approve"]');
    const cancelBtn = decidedCardEl.querySelector('[data-testid="wgt-approval-cancel"]');
    const approveAuditBefore = w23.auditCardById('w23-appr-decided', { zoom: 1, includeNeighbors: true, includeHud: false });

    approveBtn.click();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const approveAfterClick = {
      statusBefore: approveStatusBefore,
      statusAfter: decidedCardEl.querySelector('[data-testid="wgt-approval-status"]')?.textContent?.trim(),
      dataStatus: decidedCardEl.querySelector('[data-testid="wgt-approval-receipt"]')?.getAttribute('data-status'),
      consequenceAfter: decidedCardEl.querySelector('[data-testid="wgt-approval-consequence"]')?.textContent?.trim(),
      approveDisabled: approveBtn.disabled,
      approveText: approveBtn.textContent.trim(),
      approveChosen: approveBtn.getAttribute('data-chosen'),
      cancelHidden: cancelBtn.hidden,
      approveBtnFontPx: parseFloat(getComputedStyle(approveBtn).fontSize),
      statusBadgeFontPx: parseFloat(getComputedStyle(decidedCardEl.querySelector('[data-testid="wgt-approval-status"]')).fontSize),
      auditBefore: approveAuditBefore,
    };

    // 2) Audit EVERY ONE of the 8 gallery cards at 1.0x native zoom (note w23-appr-decided is now in approved state, w23-appr-pending stays pending!)
    const subtypeAudits = {};
    for (const item of sizedDefs) {
      w23.focusCardInSafeViewport(item.cardId, { zoom: 1 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      subtypeAudits[item.subtypeKey] = {
        recSize: item.rec,
        staticAuditOk: item.staticAudit.ok,
        staticAuditDefects: item.staticAudit.defects,
        ...w23.auditCardById(item.cardId, { zoom: 1, includeNeighbors: true, includeHud: false }),
      };
    }

    // Check bar chart clickable item triggers onSpotlightCard
    const clickableBar = document.querySelector('#w23-chart-bar .egd-widget-bar-row[data-clickable="true"]');
    if (clickableBar) clickableBar.click();
    const barSpotlightEvents = [...w23.state.spotlightEvents];

    // 3) Standalone probe for chart:line schema normalization (validates -> normalizes to variant 'bar' in EGDeskVisualWidgets.sys.mjs:2102)
    const lineValidated = VisualWidgets.validateVisualWidgetSpec(lineSpec);
    const lineRec = VisualWidgets.computeWidgetRecommendedSize(lineSpec);
    const lineProbe = document.createElement('section');
    lineProbe.id = 'w23-probe-chart-line';
    lineProbe.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-chart';
    lineProbe.style.cssText = `position:fixed;left:40px;top:96px;width:${lineRec.width}px;height:${lineRec.height}px;z-index:9999;`;
    const lineBody = document.createElement('div');
    lineBody.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    const lineRendered = VisualWidgets.renderVisualWidget(document, lineSpec);
    lineBody.append(lineRendered.element);
    lineProbe.append(lineBody);
    document.body.append(lineProbe);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const chartLineAudit = {
      requestedVariant: lineSpec.variant,
      normalizedVariant: lineValidated.ok ? lineValidated.widget.variant : null,
      ...w23.auditCardElement(lineProbe, { cardId: lineProbe.id, zoom: 1, subtypeKey: 'chart:line(->bar)' }),
    };
    lineProbe.remove();

    // 4) Standalone probe for approval:cancelled flow (click Cancel button -> verify cancelled copy + VisualAudit)
    const cancelRec = VisualWidgets.computeWidgetRecommendedSize(cancelSpec);
    const cancelProbe = document.createElement('section');
    cancelProbe.id = 'w23-probe-appr-cancel';
    cancelProbe.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-approval';
    cancelProbe.style.cssText = `position:fixed;left:40px;top:96px;width:${cancelRec.width}px;height:${cancelRec.height}px;z-index:9999;`;
    const cancelBody = document.createElement('div');
    cancelBody.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    const cancelDecisions = [];
    cancelBody.append(VisualWidgets.renderVisualWidget(document, cancelSpec, {
      onDecision: (payload) => cancelDecisions.push(payload),
    }).element);
    cancelProbe.append(cancelBody);
    document.body.append(cancelProbe);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const cBtn = cancelProbe.querySelector('[data-testid="wgt-approval-cancel"]');
    const aBtn = cancelProbe.querySelector('[data-testid="wgt-approval-approve"]');
    cBtn.click();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const approvalCancelResult = {
      decisions: cancelDecisions,
      statusText: cancelProbe.querySelector('[data-testid="wgt-approval-status"]')?.textContent?.trim(),
      dataStatus: cancelProbe.querySelector('[data-testid="wgt-approval-receipt"]')?.getAttribute('data-status'),
      consequenceText: cancelProbe.querySelector('[data-testid="wgt-approval-consequence"]')?.textContent?.trim(),
      approveHidden: aBtn.hidden,
      cancelDisabled: cBtn.disabled,
      cancelChosen: cBtn.getAttribute('data-chosen'),
      cancelBtnFontPx: parseFloat(getComputedStyle(cBtn).fontSize),
      audit: w23.auditCardElement(cancelProbe, { cardId: cancelProbe.id, zoom: 1, subtypeKey: 'approval:cancelled' }),
    };
    cancelProbe.remove();

    // 5) Negative control: inject placeholder text "TODO" into an approval probe -> must trigger empty_placeholder!
    const negProbe = document.createElement('section');
    negProbe.id = 'w23-neg-appr-probe';
    negProbe.className = 'egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-approval';
    negProbe.style.cssText = `position:fixed;left:40px;top:96px;width:${cancelRec.width}px;height:${cancelRec.height}px;z-index:9999;`;
    const negBody = document.createElement('div');
    negBody.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
    negBody.append(VisualWidgets.renderVisualWidget(document, cancelSpec).element);
    negProbe.append(negBody);
    document.body.append(negProbe);
    const hl = negProbe.querySelector('.egd-widget-approval-headline');
    if (hl) hl.textContent = 'TODO';
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const negControl = w23.auditCardElement(negProbe, { cardId: negProbe.id, zoom: 1, subtypeKey: 'negative-control-placeholder' });
    negProbe.remove();

    // 6) Fit all 8 gallery cards into 1440x900 safe viewport for PNG capture
    const galleryFit = w23.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const galleryOuter = w23.checkVisibleOuterPairsAndHud();

    return {
      subtypeAudits,
      approveAfterClick,
      approvalDecisions: [...w23.state.approvalDecisions],
      approvalCancelResult,
      chartLineAudit,
      barSpotlightEvents,
      negControl,
      galleryFit,
      galleryOuter,
    };
  }, widgetDefs, chartLineSpec, cancelApprovalSpec);

  // Always capture w23-02-compare-chart-approval-gallery.png BEFORE assertions!
  const shot02 = await gecko.takeScreenshot('w23-02-compare-chart-approval-gallery.png');

  t.diagnostic(`Wave 23 Test 2 Gallery PNG: ${shot02.path} (${shot02.width}x${shot02.height}, ${shot02.bytes}B, fitZoom=${runResult.galleryFit.zoom})`);
  for (const def of widgetDefs) {
    t.diagnostic(`  [1.0x rec] ${JSON.stringify(summarizeReportForDiagnostic(runResult.subtypeAudits[def.subtypeKey]))}`);
  }
  t.diagnostic(`  [chart:line norm] requested=${runResult.chartLineAudit.requestedVariant} -> normalized=${runResult.chartLineAudit.normalizedVariant} ${JSON.stringify(summarizeReportForDiagnostic(runResult.chartLineAudit))}`);
  t.diagnostic(`  [approval:cancelled] ${JSON.stringify(summarizeReportForDiagnostic(runResult.approvalCancelResult.audit))}`);

  await t.test('2a. Gallery PNG valid (>10KB) & 0px² outer card/HUD overlap across all 8 gallery cards', () => {
    assert.ok(shot02.bytes > 10240, `w23-02-compare-chart-approval-gallery.png too small (${shot02.bytes}B)`);
    assert.equal(shot02.width, 1440);
    assert.equal(shot02.height, 900);
    assert.deepEqual(runResult.galleryOuter.cardCollisions, [], `Gallery card collisions: ${JSON.stringify(runResult.galleryOuter.cardCollisions)}`);
    assert.deepEqual(runResult.galleryOuter.hudOcclusions, [], `Gallery HUD occlusions: ${JSON.stringify(runResult.galleryOuter.hudOcclusions)}`);
    assert.equal(runResult.barSpotlightEvents.length, 1);
    assert.equal(runResult.barSpotlightEvents[0].targetCardId, 'card-jump-diag');
  });

  for (const def of widgetDefs) {
    await t.test(`2b. ${def.subtypeKey} UNFILTERED real Gecko VisualAudit (0 defects, >=11px font, 0 body clip)`, () => {
      const rep = runResult.subtypeAudits[def.subtypeKey];
      assert.equal(rep.staticAuditOk, true, `${def.subtypeKey} static inner spec audit failed: ${JSON.stringify(rep.staticAuditDefects)}`);
      assert.equal(rep.byCode.inner_element_overlap || 0, 0, `${def.subtypeKey} inner_element_overlap: ${JSON.stringify(rep.defects.filter(d => d.code === 'inner_element_overlap'))}`);
      assert.equal(rep.byCode.text_overflow_parent || 0, 0, `${def.subtypeKey} text_overflow_parent: ${JSON.stringify(rep.defects.filter(d => d.code === 'text_overflow_parent'))}`);
      assert.equal(rep.byCode.text_clipping || 0, 0, `${def.subtypeKey} text_clipping: ${JSON.stringify(rep.defects.filter(d => d.code === 'text_clipping'))}`);
      assert.equal(rep.byCode.unreadable_font || 0, 0, `${def.subtypeKey} unreadable_font: ${JSON.stringify(rep.defects.filter(d => d.code === 'unreadable_font'))}`);
      assert.equal(rep.byCode.empty_placeholder || 0, 0, `${def.subtypeKey} empty_placeholder: ${JSON.stringify(rep.defects.filter(d => d.code === 'empty_placeholder'))}`);
      assert.equal(rep.ok, true, `${def.subtypeKey} UNFILTERED Gecko VisualAudit failed (${rep.defectCount}): ${JSON.stringify(rep.defects)}`);
      assert.ok((rep.minVisibleFontPx ?? 0) >= 11, `${def.subtypeKey} smallest visible font < 11px: ${JSON.stringify(rep.smallestFontSample)}`);
      assert.equal(rep.bodyClipX, 0, `${def.subtypeKey} card body horizontal clip: +${rep.bodyClipX}px`);
      assert.equal(rep.bodyClipY, 0, `${def.subtypeKey} card body vertical clip: +${rep.bodyClipY}px`);
      assert.deepEqual(rep.svgGeom.brokenViewBoxes, [], `${def.subtypeKey} broken SVG viewBox: ${JSON.stringify(rep.svgGeom.brokenViewBoxes)}`);
      assert.deepEqual(rep.svgGeom.textOverflows, [], `${def.subtypeKey} SVG text overflow: ${JSON.stringify(rep.svgGeom.textOverflows)}`);
    });
  }

  await t.test('2c. chart:line schema normalization (normalizes cleanly to bar in EGDeskVisualWidgets:2102) & 0 VisualAudit defects', () => {
    const rep = runResult.chartLineAudit;
    assert.equal(rep.normalizedVariant, 'bar', 'EGDeskVisualWidgets.sys.mjs normalizes chart variant "line" to "bar"');
    assert.equal(rep.ok, true, `chart:line(->bar) VisualAudit defects: ${JSON.stringify(rep.defects)}`);
    assert.ok((rep.minVisibleFontPx ?? 0) >= 11, `chart:line smallest font < 11px: ${JSON.stringify(rep.smallestFontSample)}`);
    assert.equal(rep.bodyClipX, 0);
    assert.equal(rep.bodyClipY, 0);
  });

  await t.test('2d. approval interactive click state transitions (pending -> approved & pending -> cancelled): 0 overflow, >=11px fonts', () => {
    const ap = runResult.approveAfterClick;
    assert.equal(ap.statusBefore, '승인 대기');
    assert.equal(ap.statusAfter, '승인 완료');
    assert.equal(ap.dataStatus, 'approved');
    assert.equal(ap.approveDisabled, true);
    assert.equal(ap.approveText, '✓ 승인 완료됨');
    assert.equal(ap.approveChosen, 'true');
    assert.equal(ap.cancelHidden, true);
    assert.ok(ap.approveBtnFontPx >= 11, `approve button font < 11px: ${ap.approveBtnFontPx}px`);
    assert.ok(ap.statusBadgeFontPx >= 11, `approval status badge font < 11px: ${ap.statusBadgeFontPx}px`);
    assert.equal(ap.auditBefore.ok, true, `approval before-click audit failed: ${JSON.stringify(ap.auditBefore.defects)}`);
    assert.equal(runResult.approvalDecisions.length, 1);
    assert.equal(runResult.approvalDecisions[0].status, 'approved');

    const cn = runResult.approvalCancelResult;
    assert.equal(cn.decisions.length, 1);
    assert.equal(cn.decisions[0].status, 'cancelled');
    assert.equal(cn.statusText, '실행 취소됨');
    assert.equal(cn.dataStatus, 'cancelled');
    assert.match(cn.consequenceText, /ERP 기록은 그대로 유지/);
    assert.equal(cn.approveHidden, true);
    assert.equal(cn.cancelDisabled, true);
    assert.equal(cn.cancelChosen, 'true');
    assert.ok(cn.cancelBtnFontPx >= 11, `cancel button font < 11px: ${cn.cancelBtnFontPx}px`);
    assert.equal(cn.audit.ok, true, `approval:cancelled VisualAudit failed: ${JSON.stringify(cn.audit.defects)}`);
    assert.equal(cn.audit.bodyClipX, 0);
    assert.equal(cn.audit.bodyClipY, 0);
  });

  await t.test('2e. Negative control: injected placeholder "TODO" detected deterministically by real Gecko VisualAudit', () => {
    assert.equal(runResult.negControl.ok, false);
    assert.ok((runResult.negControl.byCode.empty_placeholder || 0) >= 1, `Expected empty_placeholder, got ${JSON.stringify(runResult.negControl.byCode)}`);
  });
});

// ============================================================================
// TEST 3 — Multi-Board Isolation + Calm VPC Host Pill Switcher + P15 Live vs Purged Provenance Badges (1440x900 & 640x720)
// ============================================================================

test('3. Multi-Board Isolation (Board A active + Board B hidden overlapping) + Calm VPC Host Switcher + P15 Live/Purged Provenance across 1440x900 & 640x720', async (t) => {
  let gecko;
  try {
    gecko = await launchGalleryGecko({
      prefix: 'wave23-t3-multiboard-vpc-',
      harnessOptions: { railMode: 'vpc', boardName: 'Board A · 실반영' },
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.openHarness();
  await gecko.setViewport(1440, 900);
  await gecko.call(installGalleryRuntime);

  const run1440 = await gecko.call(async () => {
    const w23 = window.__W23__;
    const { VisualWidgets, CanvasLayout, VisualAudit } = window.__EGD__;
    w23.clearBoard();

    // Wire real VPC host switcher button toggling (mirrors eg-desk-surface.uc.js:48776-48795)
    const vpcBtns = [...document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn')];
    let activeHostId = 'pc:owner';
    const hostSwitchLog = [];
    for (const btn of vpcBtns) {
      btn.addEventListener('click', () => {
        activeHostId = btn.getAttribute('data-vpc-host-id') || 'pc:owner';
        document.documentElement.dataset.egdVpcHost = activeHostId;
        for (const b of vpcBtns) {
          b.setAttribute('aria-pressed', b.getAttribute('data-vpc-host-id') === activeHostId ? 'true' : 'false');
        }
        hostSwitchLog.push(activeHostId);
      });
    }

    // Helper: create live & purged P15 provenance badges matching eg-desk-surface.uc.js:48717-48750
    const buildLiveBadge = (originHost, resourceHost) => {
      const chip = document.createElement('span');
      chip.className = 'egd-vpc-provenance-chip';
      chip.setAttribute('data-vpc-provenance-status', 'active');
      chip.setAttribute('data-origin-host', originHost);
      chip.setAttribute('data-resource-host', resourceHost);
      const o = document.createElement('span');
      o.className = 'egd-vpc-provenance-origin';
      o.textContent = `출처 ${originHost}`;
      const sep = document.createElement('span');
      sep.className = 'egd-vpc-provenance-sep';
      sep.textContent = '·';
      const r = document.createElement('span');
      r.className = 'egd-vpc-provenance-resource';
      r.textContent = `리소스 ${resourceHost}`;
      chip.append(o, sep, r);
      return chip;
    };

    const buildPurgedBadge = () => {
      const chip = document.createElement('span');
      chip.className = 'egd-vpc-provenance-chip egd-vpc-purged-notice';
      chip.setAttribute('data-vpc-provenance-status', 'purged');
      chip.textContent = '출처 가상 PC 기록이 정리됨';
      return chip;
    };

    // Build Board A (4 visible cards)
    const ontoSpec = {
      id: 'w23-board-a-onto-spec',
      widgetType: 'diagram',
      variant: 'flow',
      title: 'Board A 온톨로지 · VPC 출처 맵',
      subtitle: '활성 보드 A 노드와 P15 출처 배지 격리 표시',
      nodes: [
        { id: 'owner_pc', label: '내 PC 작업공간', sublabel: 'pc:owner 기본', tone: 'primary' },
        { id: 'qa_vpc', label: '가상 PC (QA 기록)', sublabel: 'vpc:qa-record', tone: 'warn' },
        { id: 'onto_mem', label: '온톨로지 지식 카드', sublabel: 'P15 출처 보존', tone: 'good' },
      ],
      edges: [
        { from: 'owner_pc', to: 'qa_vpc', label: '세션 전환' },
        { from: 'qa_vpc', to: 'onto_mem', label: '근거 승격' },
      ],
    };
    const ontoRec = VisualWidgets.computeWidgetRecommendedSize(ontoSpec);

    const provenanceFooter = document.createElement('div');
    provenanceFooter.id = 'w23-onto-provenance-bar';
    provenanceFooter.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid var(--egd-outline-variant);';
    provenanceFooter.append(
      buildLiveBadge('vpc:qa-record', 'pc:owner'),
      buildPurgedBadge(),
    );

    const ontoCardRect = { x: 24, y: 100, width: Math.max(ontoRec.width, 540), height: ontoRec.height + 54 };
    w23.mountWidgetCard({
      id: 'board-a-ontology',
      subtypeKey: 'board-a:ontology',
      boardId: 'board-a',
      title: ontoSpec.title,
      kindLabel: '도식',
      rect: ontoCardRect,
      spec: ontoSpec,
      active: true,
      extraFooterEl: provenanceFooter,
    });

    const metricsSpec = {
      id: 'w23-board-a-metrics-spec',
      widgetType: 'chart',
      variant: 'metrics',
      title: 'Board A 다중 보드 격리 지표',
      subtitle: '숨김 Board B 유령 충돌 0건 검증',
      items: [
        { label: '활성 보드 카드', value: '4개', delta: 'Board A', tone: 'primary' },
        { label: '숨김 보드 카드', value: '3개', delta: 'Board B 격리', tone: 'neutral' },
        { label: '유령 충돌 면적', value: '0px²', delta: '완전 무시', tone: 'good' },
        { label: 'P15 출처 배지', value: '정상', delta: '활성 · 정리', tone: 'good' },
      ],
    };
    const metricsRec = VisualWidgets.computeWidgetRecommendedSize(metricsSpec);
    const metricsCardRect = { x: 24, y: ontoCardRect.y + ontoCardRect.height + 84, width: Math.max(metricsRec.width, 460), height: metricsRec.height };
    w23.mountWidgetCard({
      id: 'board-a-metrics',
      subtypeKey: 'board-a:metrics',
      boardId: 'board-a',
      title: metricsSpec.title,
      kindLabel: '지표',
      rect: metricsCardRect,
      spec: metricsSpec,
    });

    const compareSpec = {
      id: 'w23-board-a-compare-spec',
      widgetType: 'compare',
      variant: 'side-by-side',
      title: 'Board A · 호스트 격리 정책',
      subtitle: '내 PC 기본 + 온디맨드 가상 PC 전환',
      left: {
        heading: '내 PC (pc:owner)',
        badge: '기본',
        tone: 'good',
        points: ['기본 진입 시 차분한 단일 데스크', '로컬 워크스페이스 직접 접근'],
      },
      right: {
        heading: '가상 PC 세션',
        badge: 'P15',
        tone: 'primary',
        points: ['QA 기록 · 샌드박스 분리 운영', '세션 정리 후에도 출처 표시 유지'],
      },
    };
    const compareRec = VisualWidgets.computeWidgetRecommendedSize(compareSpec);
    const compareCardRect = { x: ontoCardRect.x + ontoCardRect.width + 56, y: 100, width: Math.min(compareRec.width, 470), height: compareRec.height };
    w23.mountWidgetCard({
      id: 'board-a-compare',
      subtypeKey: 'board-a:compare',
      boardId: 'board-a',
      title: compareSpec.title,
      kindLabel: '비교',
      rect: compareCardRect,
      spec: compareSpec,
    });

    const timelineSpec = {
      id: 'w23-board-a-timeline-spec',
      widgetType: 'diagram',
      variant: 'timeline',
      title: 'Board A · VPC 세션 이력',
      subtitle: 'QA 기록 승격 및 샌드박스 정리 로그',
      items: [
        { id: 'vtl-1', time: '10:05', title: 'QA 기록 세션 시작', detail: 'vpc:qa-record 격리 컨텍스트 생성', status: 'done' },
        { id: 'vtl-2', time: '10:22', title: '온톨로지 근거 승격', detail: 'Board A 카드로 출처 메타데이터 보존', status: 'active' },
        { id: 'vtl-3', time: '10:40', title: '구형 샌드박스 정리', detail: 'P15 정리 배지로 안전 안내 전환', status: 'done' },
      ],
    };
    const timelineRec = VisualWidgets.computeWidgetRecommendedSize(timelineSpec);
    const timelineCardRect = { x: compareCardRect.x, y: compareCardRect.y + compareCardRect.height + 84, width: Math.min(timelineRec.width, 470), height: timelineRec.height };
    w23.mountWidgetCard({
      id: 'board-a-timeline',
      subtypeKey: 'board-a:timeline',
      boardId: 'board-a',
      title: timelineSpec.title,
      kindLabel: '이력',
      rect: timelineCardRect,
      spec: timelineSpec,
    });

    // Build Hidden Board B (3 hidden cards whose coordinates DIRECTLY OVERLAP Board A cards & the open placement pocket!)
    const ghostSpec = {
      id: 'w23-board-b-ghost-spec',
      widgetType: 'chart',
      variant: 'metrics',
      title: '숨김 Board B 유령 카드',
      items: [{ label: '숨김 상태', value: 'HIDDEN', tone: 'warn' }],
    };
    // Place hidden Board B card #3 squarely in the open Board A pocket between board-a-metrics (right=484)
    // and board-a-timeline (left=748), cleanly inside 1440x900 HUD-safe bounds (0px² Board A & HUD overlap).
    const openPocketTargetRect = {
      x: metricsCardRect.x + metricsCardRect.width + 36,
      y: metricsCardRect.y,
      width: 196,
      height: 220,
    };

    w23.mountWidgetCard({
      id: 'board-b-hidden-1',
      subtypeKey: 'board-b:hidden',
      boardId: 'board-b',
      hidden: true,
      title: 'Board B 숨김 카드 1 (온톨로지 겹침 좌표)',
      kindLabel: '숨김',
      rect: { ...ontoCardRect },
      spec: { ...ghostSpec, id: 'ghost-1' },
    });
    w23.mountWidgetCard({
      id: 'board-b-hidden-2',
      subtypeKey: 'board-b:hidden',
      boardId: 'board-b',
      hidden: true,
      title: 'Board B 숨김 카드 2 (비교 카드 겹침 좌표)',
      kindLabel: '숨김',
      rect: { ...compareCardRect },
      spec: { ...ghostSpec, id: 'ghost-2' },
    });
    w23.mountWidgetCard({
      id: 'board-b-hidden-3',
      subtypeKey: 'board-b:hidden',
      boardId: 'board-b',
      hidden: true,
      title: 'Board B 숨김 카드 3 (오픈 포켓 점유 좌표)',
      kindLabel: '숨김',
      rect: { ...openPocketTargetRect },
      spec: { ...ghostSpec, id: 'ghost-3' },
    });

    w23.setCamera({ pan: { x: 0, y: 0 }, zoom: 1 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const buildAllCardsTopoInput = () => {
      const hud = w23.getHudRects();
      const rail = hud.find(h => h.id === 'egd-desk-rail')?.rect;
      const dock = hud.find(h => h.id === 'egd-dock')?.rect;
      const designBar = hud.find(h => h.id === 'egd-canvas-design-bar')?.rect;
      return {
        cards: [...w23.state.cards.values()].map(c => ({
          id: c.id,
          kind: c.kind,
          title: c.title,
          boardId: c.boardId,
          visible: !c.hidden,
          hidden: c.hidden,
          chromeless: c.chromeless,
          isArtifact: c.isArtifact,
          active: c.active,
          rect: { ...c.rect },
        })),
        connectors: [
          { id: 'conn-a1', from: 'board-a-ontology', to: 'board-a-compare', kind: 'flow' },
        ],
        viewport: { width: window.innerWidth, height: window.innerHeight },
        camera: { pan: { ...w23.state.camera.pan }, zoom: w23.state.camera.zoom },
        hudInsets: {
          top: Math.ceil((rail?.bottom ?? 52) + 8),
          left: 20,
          right: Math.ceil((window.innerWidth - (designBar?.left ?? window.innerWidth)) + 14),
          bottom: Math.ceil((window.innerHeight - (dock?.top ?? window.innerHeight)) + 10),
        },
      };
    };

    // 1) Multi-Board Topography & Contextual Placement Isolation Check
    const topoIsolated = CanvasLayout.computeBoardTopography(buildAllCardsTopoInput());
    const placementOnHiddenSpot = CanvasLayout.resolveContextualPlacement(topoIsolated, {
      anchorIds: ['board-a-metrics'],
      relation: 'explain-beside',
      preferredSide: 'right',
      minGap: 24,
      size: { width: openPocketTargetRect.width, height: openPocketTargetRect.height },
      preferViewportVisible: true,
    });
    const explicitOnHiddenSpotVal = CanvasLayout.validateExplicitGeometry(topoIsolated, openPocketTargetRect, { chromeless: false });
    const placedBox = {
      left: placementOnHiddenSpot.geometry.x,
      top: placementOnHiddenSpot.geometry.y,
      right: placementOnHiddenSpot.geometry.x + placementOnHiddenSpot.geometry.width,
      bottom: placementOnHiddenSpot.geometry.y + placementOnHiddenSpot.geometry.height,
    };
    const hidden3Box = {
      left: openPocketTargetRect.x,
      top: openPocketTargetRect.y,
      right: openPocketTargetRect.x + openPocketTargetRect.width,
      bottom: openPocketTargetRect.y + openPocketTargetRect.height,
    };
    const placedOverlapWithHiddenBoardB3Px2 = w23.rectOverlapPx2(placedBox, hidden3Box);

    // 2) VisualAudit over the entire canvas-layer DOM (which contains BOTH Board A visible cards AND Board B hidden DOM cards!)
    const canvasLayerEl = document.getElementById('egd-canvas-layer');
    const wholeLayerInv = VisualAudit.extractVisualElementInventory(canvasLayerEl, { zoom: 1 });
    const hiddenDomElementsLeak = wholeLayerInv.elements.filter(e => String(e.cardId || '').startsWith('board-b-'));

    // Audit each of the 4 Board A cards individually at 1.0x
    const boardAAudits = {};
    for (const id of ['board-a-ontology', 'board-a-metrics', 'board-a-compare', 'board-a-timeline']) {
      w23.focusCardInSafeViewport(id, { zoom: 1 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      boardAAudits[id] = w23.auditCardById(id, { zoom: 1, includeNeighbors: true, includeHud: false });
    }

    // 3) Negative Control: unhide Board B cards temporarily -> verify topography & validateExplicitGeometry IMMEDIATELY detect real overlaps!
    for (const bid of ['board-b-hidden-1', 'board-b-hidden-2', 'board-b-hidden-3']) {
      const rec = w23.state.cards.get(bid);
      rec.hidden = false;
      w23.applyCardWorldStyle(rec);
    }
    const topoUnhidden = CanvasLayout.computeBoardTopography(buildAllCardsTopoInput());
    const explicitUnhiddenVal = CanvasLayout.validateExplicitGeometry(topoUnhidden, openPocketTargetRect, { chromeless: false });
    // Restore Board B cards back to hidden
    for (const bid of ['board-b-hidden-1', 'board-b-hidden-2', 'board-b-hidden-3']) {
      const rec = w23.state.cards.get(bid);
      rec.hidden = true;
      w23.applyCardWorldStyle(rec);
    }

    // 4) Interactive VPC Host Pill Switching test
    const btnOwner = document.querySelector('.egd-vpc-host-pill-btn[data-vpc-host-id="pc:owner"]');
    const btnQa = document.querySelector('.egd-vpc-host-pill-btn[data-vpc-host-id="vpc:qa-record"]');
    const btnSandbox = document.querySelector('.egd-vpc-host-pill-btn[data-vpc-host-id="vpc:sandbox"]');
    btnQa.click();
    const afterClickQa = { activeHostId, pressed: vpcBtns.map(b => [b.textContent.trim(), b.getAttribute('aria-pressed')]) };
    btnSandbox.click();
    const afterClickSandbox = { activeHostId, pressed: vpcBtns.map(b => [b.textContent.trim(), b.getAttribute('aria-pressed')]) };
    btnQa.click(); // leave QA 기록 active for clean screenshot matching live provenance chip!

    // Helper: inspect all VPC pills & provenance badges in #egd-desk-rail and inside #board-a-ontology
    const inspectVpcAndProvenance = () => {
      const rail = document.getElementById('egd-desk-rail');
      const railRect = rail.getBoundingClientRect();
      const targets = [
        ...document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn'),
        ...document.querySelectorAll('#egd-desk-rail .egd-vpc-provenance-chip'),
        ...document.querySelectorAll('#board-a-ontology .egd-vpc-provenance-chip'),
      ];
      const items = targets.map(el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const fontSizePx = parseFloat(cs.fontSize) || 0;
        const lineH = parseFloat(cs.lineHeight) || (fontSizePx * 1.25);
        const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
        const contentH = Math.round((r.height - padV) * 100) / 100;
        const inRail = Boolean(el.closest('#egd-desk-rail'));
        return {
          inRail,
          className: el.className,
          text: el.textContent.trim(),
          status: el.getAttribute('data-vpc-provenance-status') || el.getAttribute('data-vpc-host-id') || '',
          fontSizePx,
          whiteSpace: cs.whiteSpace,
          bgColor: cs.backgroundColor,
          rect: { left: Math.round(r.left * 10) / 10, top: Math.round(r.top * 10) / 10, right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 },
          contentH,
          lineH: Math.round(lineH * 100) / 100,
          wrappedToMultipleLines: contentH > lineH * 1.5,
          clippedX: el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1,
          clippedY: el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1,
          overflowsRailRight: inRail && r.right > railRect.right + 1,
          overflowsViewportRight: r.right > window.innerWidth + 1,
        };
      });

      // Check pairwise overlap among rail sections/controls
      const railSections = ['#egd-desk-rail .egd-rail-left', '#egd-desk-rail .egd-rail-center', '#egd-desk-rail .egd-rail-right']
        .map(sel => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { sel, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } };
        }).filter(Boolean);
      const railSectionOverlaps = [];
      for (let i = 0; i < railSections.length; i += 1) {
        for (let j = i + 1; j < railSections.length; j += 1) {
          const ov = w23.rectOverlapPx2(railSections[i].rect, railSections[j].rect);
          if (ov > 0) railSectionOverlaps.push({ a: railSections[i].sel, b: railSections[j].sel, overlapPx2: ov });
        }
      }

      const railDeskNameEl = document.querySelector('#egd-desk-rail .egd-rail-desk-name');
      const railDeskNameInfo = railDeskNameEl ? (() => {
        const dr = railDeskNameEl.getBoundingClientRect();
        const dcs = getComputedStyle(railDeskNameEl);
        const dfs = parseFloat(dcs.fontSize) || 12;
        const dlh = parseFloat(dcs.lineHeight) || (dfs * 1.25);
        return {
          text: railDeskNameEl.textContent.trim(),
          height: Math.round(dr.height * 10) / 10,
          lineH: Math.round(dlh * 10) / 10,
          whiteSpace: dcs.whiteSpace,
          wrappedToMultipleLines: dr.height > dlh * 1.5,
        };
      })() : null;

      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        railRect: { left: Math.round(railRect.left * 10) / 10, right: Math.round(railRect.right * 10) / 10, width: Math.round(railRect.width * 10) / 10, height: Math.round(railRect.height * 10) / 10 },
        railScrollWidth: rail.scrollWidth,
        railClientWidth: rail.clientWidth,
        railSectionOverlaps,
        railDeskNameInfo,
        items,
      };
    };

    window.__W23_INSPECT_VPC__ = inspectVpcAndProvenance;

    // Fit Board A's 4 cards cleanly into 1440x900 safe viewport
    const fit1440 = w23.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const outer1440 = w23.checkVisibleOuterPairsAndHud();
    const vpc1440 = inspectVpcAndProvenance();

    return {
      topoIsolatedCardIds: topoIsolated.cards.map(c => c.id),
      topoUnhiddenCardIds: topoUnhidden.cards.map(c => c.id),
      placementOnHiddenSpot,
      placedOverlapWithHiddenBoardB3Px2,
      explicitOnHiddenSpotVal,
      explicitUnhiddenVal,
      hiddenDomElementsLeakCount: hiddenDomElementsLeak.length,
      boardAAudits,
      afterClickQa,
      afterClickSandbox,
      hostSwitchLog,
      fit1440,
      outer1440,
      vpc1440,
    };
  });

  // Always capture w23-03-multiboard-vpc-provenance.png at 1440x900 BEFORE assertions!
  const shot03 = await gecko.takeScreenshot('w23-03-multiboard-vpc-provenance.png');

  // Now resize to 640x720 and re-measure VPC rail pills, provenance badges, Board A fit, & HUD/card overlap!
  await gecko.setViewport(640, 720);
  const run640 = await gecko.call(async () => {
    const w23 = window.__W23__;
    const fit640 = w23.fitVisibleCardsInSafeViewport();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const outer640 = w23.checkVisibleOuterPairsAndHud();
    const vpc640 = window.__W23_INSPECT_VPC__();
    return { fit640, outer640, vpc640 };
  });

  t.diagnostic(`Wave 23 Test 3 PNG: ${shot03.path} (${shot03.width}x${shot03.height}, ${shot03.bytes}B, fit1440Zoom=${run1440.fit1440.zoom}, fit640Zoom=${run640.fit640.zoom})`);
  t.diagnostic(`  [multi-board] isolatedCards=${JSON.stringify(run1440.topoIsolatedCardIds)} unhiddenCards=${JSON.stringify(run1440.topoUnhiddenCardIds)} hiddenDomLeak=${run1440.hiddenDomElementsLeakCount} placedOverlapWithHiddenBoardB3Px2=${run1440.placedOverlapWithHiddenBoardB3Px2}`);
  t.diagnostic(`  [vpc 1440] railW=${run1440.vpc1440.railClientWidth}/${run1440.vpc1440.railScrollWidth} deskName=${JSON.stringify(run1440.vpc1440.railDeskNameInfo)} sectionOverlaps=${JSON.stringify(run1440.vpc1440.railSectionOverlaps)} items=${JSON.stringify(run1440.vpc1440.items.map(i => ({ text: i.text, fs: i.fontSizePx, wrap: i.wrappedToMultipleLines, clipX: i.clippedX, overRail: i.overflowsRailRight, r: i.rect })))}`);
  t.diagnostic(`  [vpc 640 ] railW=${run640.vpc640.railClientWidth}/${run640.vpc640.railScrollWidth} deskName=${JSON.stringify(run640.vpc640.railDeskNameInfo)} sectionOverlaps=${JSON.stringify(run640.vpc640.railSectionOverlaps)} items=${JSON.stringify(run640.vpc640.items.map(i => ({ text: i.text, fs: i.fontSizePx, wrap: i.wrappedToMultipleLines, clipX: i.clippedX, overRail: i.overflowsRailRight, r: i.rect })))}`);
  for (const id of ['board-a-ontology', 'board-a-metrics', 'board-a-compare', 'board-a-timeline']) {
    t.diagnostic(`  [Board A ${id}] ${JSON.stringify(summarizeReportForDiagnostic(run1440.boardAAudits[id]))}`);
  }

  await t.test('3a. Multi-Board Isolation: computeBoardTopography, resolveContextualPlacement & VisualAudit ignore all 3 hidden Board B cards (with unhidden negative control)', () => {
    assert.deepEqual(
      run1440.topoIsolatedCardIds.slice().sort(),
      ['board-a-compare', 'board-a-metrics', 'board-a-ontology', 'board-a-timeline'],
      'computeBoardTopography must include ONLY the 4 visible Board A cards',
    );
    assert.equal(run1440.placementOnHiddenSpot.action, 'place');
    assert.equal(run1440.placementOnHiddenSpot.overlapPx2, 0, 'Contextual placement must have 0 phantom collisions with hidden Board B');
    assert.ok(
      run1440.placedOverlapWithHiddenBoardB3Px2 > 0,
      `resolveContextualPlacement should freely use the open pocket occupied by hidden board-b-hidden-3 (overlap=${run1440.placedOverlapWithHiddenBoardB3Px2}px², geom=${JSON.stringify(run1440.placementOnHiddenSpot.geometry)})`,
    );
    assert.equal(run1440.explicitOnHiddenSpotVal.ok, true, `validateExplicitGeometry should ignore hidden Board B card at open pocket: ${JSON.stringify(run1440.explicitOnHiddenSpotVal.collisions)}`);
    assert.equal(run1440.hiddenDomElementsLeakCount, 0, 'VisualAudit must extract 0 elements from hidden Board B DOM cards');

    // Negative control: when Board B is unhidden, topography includes all 7 cards and catches collision with board-b-hidden-3!
    assert.equal(run1440.topoUnhiddenCardIds.length, 7);
    assert.equal(run1440.explicitUnhiddenVal.ok, false, 'Negative control: unhidden Board B card must trigger real collision');
    assert.ok(
      run1440.explicitUnhiddenVal.collisions.some(c => c.cardId === 'board-b-hidden-3'),
      `Expected collision against board-b-hidden-3 when unhidden, got: ${JSON.stringify(run1440.explicitUnhiddenVal.collisions)}`,
    );
  });

  await t.test('3b. All 4 Board A cards (including ontology card with live + P15 purged badges) pass UNFILTERED real Gecko VisualAudit', () => {
    assert.ok(shot03.bytes > 10240, `w23-03-multiboard-vpc-provenance.png too small (${shot03.bytes}B)`);
    assert.equal(shot03.width, 1440);
    assert.equal(shot03.height, 900);
    for (const id of ['board-a-ontology', 'board-a-metrics', 'board-a-compare', 'board-a-timeline']) {
      const rep = run1440.boardAAudits[id];
      assert.equal(rep.ok, true, `${id} VisualAudit failed: ${JSON.stringify(rep.defects)}`);
      assert.ok((rep.minVisibleFontPx ?? 0) >= 11, `${id} font < 11px: ${JSON.stringify(rep.smallestFontSample)}`);
      assert.equal(rep.bodyClipX, 0, `${id} horizontal clip: +${rep.bodyClipX}px`);
      assert.equal(rep.bodyClipY, 0, `${id} vertical clip: +${rep.bodyClipY}px`);
    }
  });

  await t.test('3c. Calm VPC Host Switcher switching + P15 live/purged badges: single-line, >=11px, 0 clipping, 0px² HUD/card overlap at 1440x900', () => {
    assert.deepEqual(run1440.hostSwitchLog, ['vpc:qa-record', 'vpc:sandbox', 'vpc:qa-record']);
    assert.deepEqual(run1440.afterClickQa.pressed, [
      ['내 PC', 'false'],
      ['가상 PC (QA 기록)', 'true'],
      ['가상 PC (샌드박스)', 'false'],
    ]);
    assert.deepEqual(run1440.afterClickSandbox.pressed, [
      ['내 PC', 'false'],
      ['가상 PC (QA 기록)', 'false'],
      ['가상 PC (샌드박스)', 'true'],
    ]);

    const purgedItem = run1440.vpc1440.items.find(i => i.status === 'purged');
    assert.ok(purgedItem, 'P15 purged provenance badge must be mounted');
    assert.equal(purgedItem.text, '출처 가상 PC 기록이 정리됨');
    assert.notEqual(purgedItem.bgColor, 'rgba(0, 0, 0, 0)', 'P15 purged badge must resolve solid token background');

    const wrapped1440 = run1440.vpc1440.items.filter(i => i.wrappedToMultipleLines);
    const smallFont1440 = run1440.vpc1440.items.filter(i => i.fontSizePx < 11);
    const clipped1440 = run1440.vpc1440.items.filter(i => i.clippedX || i.clippedY || i.overflowsRailRight || i.overflowsViewportRight);
    assert.deepEqual(wrapped1440, [], `1440x900 wrapped VPC pills/badges: ${JSON.stringify(wrapped1440)}`);
    assert.deepEqual(smallFont1440, [], `1440x900 <11px VPC pills/badges: ${JSON.stringify(smallFont1440)}`);
    assert.deepEqual(clipped1440, [], `1440x900 clipped/overflowing VPC pills/badges: ${JSON.stringify(clipped1440)}`);
    assert.deepEqual(run1440.vpc1440.railSectionOverlaps, [], `1440x900 top-rail section overlaps: ${JSON.stringify(run1440.vpc1440.railSectionOverlaps)}`);
    assert.deepEqual(run1440.outer1440.cardCollisions, [], `1440x900 Board A card collisions: ${JSON.stringify(run1440.outer1440.cardCollisions)}`);
    assert.deepEqual(run1440.outer1440.hudOcclusions, [], `1440x900 Board A HUD occlusions: ${JSON.stringify(run1440.outer1440.hudOcclusions)}`);
  });

  await t.test('3d. Narrow 640x720 viewport: single-line VPC pills/badges, >=11px fonts, 0 clipping/rail overflow, 0px² HUD/card overlap', () => {
    const wrapped640 = run640.vpc640.items.filter(i => i.wrappedToMultipleLines);
    const smallFont640 = run640.vpc640.items.filter(i => i.fontSizePx < 11);
    const clipped640 = run640.vpc640.items.filter(i => i.clippedX || i.clippedY || i.overflowsRailRight || i.overflowsViewportRight);
    assert.deepEqual(wrapped640, [], `640x720 wrapped VPC pills/badges: ${JSON.stringify(wrapped640)}`);
    assert.deepEqual(smallFont640, [], `640x720 <11px VPC pills/badges: ${JSON.stringify(smallFont640)}`);
    assert.deepEqual(
      clipped640,
      [],
      `640x720 clipped/overflowing VPC pills/badges (rail=${run640.vpc640.railClientWidth}px, scroll=${run640.vpc640.railScrollWidth}px): ${JSON.stringify(clipped640)}`,
    );
    assert.deepEqual(run640.vpc640.railSectionOverlaps, [], `640x720 top-rail section overlaps: ${JSON.stringify(run640.vpc640.railSectionOverlaps)}`);
    assert.deepEqual(run640.outer640.cardCollisions, [], `640x720 Board A card collisions: ${JSON.stringify(run640.outer640.cardCollisions)}`);
    assert.deepEqual(run640.outer640.hudOcclusions, [], `640x720 Board A HUD occlusions: ${JSON.stringify(run640.outer640.hudOcclusions)}`);
  });

  await t.test('3e. Top rail brand label (.egd-rail-desk-name "EG-Desk") stays single-line when 3-button VPC switcher is mounted at 1440x900', () => {
    assert.equal(
      run1440.vpc1440.railDeskNameInfo?.wrappedToMultipleLines,
      false,
      `#egd-desk-rail .egd-rail-desk-name wrapped onto multiple lines under 3-button VPC switcher at 1440x900 (eg-desk-surface.uc.css:3281 missing white-space:nowrap / :3488 .egd-rail-left max-width: calc(50% - 224px)): ${JSON.stringify(run1440.vpc1440.railDeskNameInfo)}`,
    );
  });
});

// ============================================================================
// TEST 4 — Verify All 3 High-Res Marionette PNG Screenshots (>10KB, valid PNG)
// ============================================================================

test('4. Verify all 3 Wave 23 PNG screenshots exist and are valid non-empty PNGs (>10KB)', (t) => {
  const expected = [
    'w23-01-diagrams-gallery.png',
    'w23-02-compare-chart-approval-gallery.png',
    'w23-03-multiboard-vpc-provenance.png',
  ];
  const metaList = [];
  for (const name of expected) {
    const fullPath = path.join(SCREENSHOT_DIR, name);
    assert.equal(fs.existsSync(fullPath), true, `Missing screenshot: ${fullPath}`);
    const buf = fs.readFileSync(fullPath);
    const meta = parsePngDimensions(buf);
    assert.ok(meta.bytes > 10240, `${name} must be > 10KB, got ${meta.bytes}B`);
    assert.equal(meta.width, 1440, `${name} width expected 1440, got ${meta.width}`);
    assert.equal(meta.height, 900, `${name} height expected 900, got ${meta.height}`);
    metaList.push({ name, path: fullPath, width: meta.width, height: meta.height, bytes: meta.bytes });
  }
  t.diagnostic(`All 3 Wave 23 screenshots verified: ${JSON.stringify(metaList)}`);
});
