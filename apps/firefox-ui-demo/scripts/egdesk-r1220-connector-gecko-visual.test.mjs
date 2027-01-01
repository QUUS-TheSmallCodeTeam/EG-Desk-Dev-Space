import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  connectMarionette,
  findFirefoxBinary,
  geckoSkipReason,
  waitForMarionettePort,
} from './egdesk-headless-gecko.support.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const OVERLAY_ROOT = path.join(APP_ROOT, 'overlay');

function writeProfilePrefs(profileDir) {
  const prefs = [
    ['marionette.port', 0],
    ['marionette.log.level', 'Fatal'],
    ['browser.startup.page', 0],
    ['browser.startup.homepage', 'about:blank'],
    ['browser.shell.checkDefaultBrowser', false],
    ['browser.tabs.warnOnClose', false],
    ['browser.sessionstore.resume_from_crash', false],
    ['app.update.enabled', false],
    ['toolkit.telemetry.enabled', false],
    ['datareporting.healthreport.uploadEnabled', false],
    ['network.captive-portal-service.enabled', false],
    ['network.connectivity-service.enabled', false],
    ['layout.css.devPixelsPerPx', '1'],
  ];
  const lines = prefs.map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
  fs.writeFileSync(path.join(profileDir, 'user.js'), `${lines.join('\n')}\n`, 'utf8');
}

function startLocalAssetServer() {
  const mimeByExt = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
  };
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/scene.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html class="egd-design-virtual" data-egd-card-chrome-layer="1" data-egd-world-fixed-canvas="1" data-egd-edge-context-bar="1">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/overlay/CSS/eg-desk-surface.uc.css">
<style>
  html, body { margin: 0; padding: 0; width: 1280px; height: 720px; overflow: hidden; background: var(--egd-surface); color: var(--egd-on-surface); font-family: var(--egd-font, system-ui, sans-serif); }
  #egd-canvas-viewport { position: relative; width: 1280px; height: 720px; overflow: hidden; }
  #egd-canvas-layer { position: absolute; inset: 0; transform-origin: 0 0; }
  #egd-card-chrome-layer { position: absolute; inset: 0; pointer-events: none; z-index: 2; }
  .r1220-card-body { padding: 10px; font-size: 13px; line-height: 1.4; }
  .r1220-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; background: var(--egd-primary-container); color: var(--egd-on-surface); }
</style>
</head>
<body>
  <div id="egd-desk-rail" style="position:fixed;top:0;left:0;right:0;height:52px;z-index:100;background:var(--egd-topbar);border-bottom:1px solid var(--egd-outline);display:flex;align-items:center;padding:0 16px;font-weight:600;font-size:13px;">EG-Desk R1220 Headless Gecko Visual Verification (1280x720)</div>
  <div id="egd-canvas-viewport">
    <div id="egd-canvas-layer"></div>
  </div>
</body>
</html>`);
        return;
      }
      if (urlPath.startsWith('/overlay/')) {
        const rel = urlPath.slice('/overlay/'.length);
        const full = path.resolve(OVERLAY_ROOT, rel);
        if (!full.startsWith(OVERLAY_ROOT + path.sep) || !fs.existsSync(full)) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        const ext = path.extname(full);
        res.writeHead(200, { 'content-type': mimeByExt[ext] || 'application/octet-stream' });
        res.end(fs.readFileSync(full));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function withGeckoMarionette(fn) {
  const bin = findFirefoxBinary();
  if (!bin) {
    const err = new Error('Firefox binary not found');
    err.code = 'EGECKO_UNAVAILABLE';
    throw err;
  }
  const tmpBase = process.env.TMPDIR || os.tmpdir();
  const profileDir = fs.mkdtempSync(path.join(tmpBase, 'egd-r1220-gecko-'));
  writeProfilePrefs(profileDir);
  const proc = spawn(bin, ['-headless', '-no-remote', '-new-instance', '-profile', profileDir, '-marionette'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let sock = null;
  const cleanup = async () => {
    try { sock?.destroy(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
    await new Promise(r => setTimeout(r, 150));
    try { proc.kill('SIGKILL'); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  };
  try {
    const port = await waitForMarionettePort(path.join(profileDir, 'MarionetteActivePort'), proc, 25000);
    const conn = await connectMarionette(port, 15000);
    sock = conn.sock;
    const send = conn.send;
    await send('WebDriver:NewSession', { capabilities: {} });
    await send('WebDriver:SetWindowRect', { width: 1280, height: 720 });
    const evalJs = async (script, args = []) => {
      const res = await send('WebDriver:ExecuteAsyncScript', {
        script: `
          const done = arguments[arguments.length - 1];
          const args = Array.prototype.slice.call(arguments, 0, -1);
          Promise.resolve().then(() => (${script})(...args)).then(
            val => done({ ok: true, json: JSON.stringify(val ?? null) }),
            err => done({ ok: false, error: String(err && err.stack ? err.stack : err) })
          );
        `,
        args,
      });
      const payload = res?.value;
      if (!payload?.ok) throw new Error(payload?.error || 'Gecko eval failed');
      return JSON.parse(payload.json);
    };
    const dims = await evalJs('() => ({ ow: window.outerWidth, oh: window.outerHeight, iw: window.innerWidth, ih: window.innerHeight })');
    const dw = Math.max(0, dims.ow - dims.iw);
    const dh = Math.max(0, dims.oh - dims.ih);
    if (dims.iw !== 1280 || dims.ih !== 720) {
      await send('WebDriver:SetWindowRect', { width: 1280 + dw, height: 720 + dh });
    }
    const saveShot = async (filename) => {
      const dir = process.env.EGDESK_R1220_SHOT_DIR;
      if (!dir) return null;
      fs.mkdirSync(dir, { recursive: true });
      await evalJs('() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
      const shot = await send('WebDriver:TakeScreenshot', { full: false, hash: false });
      const buf = Buffer.from(shot.value, 'base64');
      const fullPath = path.join(dir, filename);
      fs.writeFileSync(fullPath, buf);
      return { path: fullPath, bytes: buf.length };
    };
    return await fn({ send, evalJs, saveShot });
  } finally {
    await cleanup();
  }
}

test('R1220 Headless Gecko (1280x720): Option 1 hit targets, connector edit + Korean matrix widget, and scaled chat scroll', async (t) => {
  const { server, baseUrl } = await startLocalAssetServer();
  try {
    await withGeckoMarionette(async ({ send, evalJs, saveShot }) => {
      // Scene 1: Option 1 resize hit alignment + collapsed semantic outline header pointer-events
      await send('WebDriver:Navigate', { url: `${baseUrl}/scene.html` });
      const scene1 = await evalJs(`async () => {
        const ChromeMod = await import('/overlay/resources/EGDeskCardChromeLayer.sys.mjs');
        const viewport = document.getElementById('egd-canvas-viewport');
        const layer = document.getElementById('egd-canvas-layer');

        const makeCard = (id, left, top, width, height, zIndex, titleText, extra = {}) => {
          const card = document.createElement('div');
          card.id = id;
          card.className = 'egd-canvas-card egd-widget-card';
          card.style.position = 'absolute';
          card.style.left = left + 'px';
          card.style.top = top + 'px';
          card.style.width = width + 'px';
          card.style.height = height + 'px';
          card.style.zIndex = String(zIndex);
          card.style.background = 'var(--egd-surface-elevated)';
          card.style.border = '1px solid var(--egd-outline)';
          card.style.borderRadius = '10px';
          if (extra.semanticLevel) card.setAttribute('data-egd-semantic-level', extra.semanticLevel);

          const header = document.createElement('div');
          header.className = 'egd-card-header';
          const titlebar = document.createElement('div');
          titlebar.className = 'egd-desk-window-titlebar';
          titlebar.textContent = titleText;
          header.appendChild(titlebar);
          card.appendChild(header);

          const body = document.createElement('div');
          body.className = 'r1220-card-body';
          body.textContent = extra.bodyText || '본문 영역';
          card.appendChild(body);

          const resizeHit = document.createElement('div');
          resizeHit.className = 'egd-card-resize-hit';
          card.appendChild(resizeHit);

          if (extra.proxyText) {
            const proxy = document.createElement('button');
            proxy.type = 'button';
            proxy.className = 'egd-semantic-proxy';
            proxy.style.inset = '0';
            proxy.style.width = '100%';
            proxy.style.height = '100%';
            proxy.textContent = extra.proxyText;
            card.appendChild(proxy);
          }
          layer.appendChild(card);
          return card;
        };

        makeCard('card-upper', 120, 100, 340, 160, 1, '상단 이웃 카드 (z=1)', {
          bodyText: '하단 카드의 윗변에서 16px 위에 위치한 이웃 카드입니다. y=241 클릭이 이 본문에 닿아야 합니다.',
        });
        const lower = makeCard('card-lower', 120, 276, 340, 180, 5, '하단 활성 카드 (z=5)', {
          bodyText: '1안에서 숨겨진 32px 크롬 바 대신 실제 윗변(y=276) 바로 위(y=272)에 북쪽 크기 조절 손잡이가 정렬됩니다.',
        });
        lower.classList.add('egd-entity-selected', 'egd-entity-active');

        makeCard('card-outline', 560, 140, 320, 140, 2, '숨겨진 실제 제목줄', {
          semanticLevel: 'outline',
          bodyText: '축약 상태에서 투명 처리된 본문',
          proxyText: '시맨틱 축약 프록시 (outline): 헤더 좌표 클릭이 프록시에 닿아야 함',
        });

        const ctrl = ChromeMod.createCardChromeLayerController({
          window,
          document,
          viewport,
          layer,
          state: { activeEntityId: 'card-lower' },
          getCamera: () => ({ zoom: 1, pan: { x: 0, y: 0 } }),
          initialEnabled: true,
          initialHudTopClamp: true,
        });
        ctrl.syncNow();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const hitNearLowerTop = document.elementFromPoint(290, 272);
        const hitInsideUpper = document.elementFromPoint(290, 241);
        const hitOutlineHeader = document.elementFromPoint(700, 152);
        const lowerItem = ctrl.getItemForCard('card-lower');
        const resizeN = lowerItem?.querySelector('.egd-card-chrome-resize-n');
        const resizeNRect = resizeN?.getBoundingClientRect();

        return {
          hitNearLowerTopClass: hitNearLowerTop?.className || '',
          hitInsideUpperId: hitInsideUpper?.closest?.('.egd-canvas-card')?.id || '',
          hitInsideUpperClass: hitInsideUpper?.className || '',
          hitOutlineHeaderClass: hitOutlineHeader?.className || '',
          resizeNTop: resizeNRect ? Math.round(resizeNRect.top) : null,
          resizeNBottom: resizeNRect ? Math.round(resizeNRect.bottom) : null,
        };
      }`);

      assert.match(scene1.hitNearLowerTopClass, /egd-card-chrome-resize-n/, 'y=272 right above lower card must hit north resize handle');
      assert.equal(scene1.hitInsideUpperId, 'card-upper', 'y=241 inside upper neighbor must hit upper card, NOT floating lower resize handle');
      assert.match(scene1.hitOutlineHeaderClass, /egd-semantic-proxy/, 'clicking over invisible outline header must hit semantic proxy');
      assert.ok(scene1.resizeNTop >= 266 && scene1.resizeNBottom <= 278, `north resize handle aligned to card top (got ${scene1.resizeNTop}..${scene1.resizeNBottom})`);
      await saveShot('01-option1-lowzoom-hits.png');

      // Scene 2: Connector crossing pills + inline label editor at z=0.4 AND Korean compare matrix + flow diagram widgets
      await send('WebDriver:Navigate', { url: `${baseUrl}/scene.html` });
      const scene2 = await evalJs(`async () => {
        const ConnMod = await import('/overlay/resources/EGDeskCanvasConnectors.sys.mjs');
        const WidgetMod = await import('/overlay/resources/EGDeskVisualWidgets.sys.mjs');
        const layer = document.getElementById('egd-canvas-layer');

        // Left half: connector showcase (scale 1 so readable in shot, then zoom=0.4 syncAll check)
        const connHost = document.createElement('div');
        connHost.style.position = 'absolute';
        connHost.style.left = '0px';
        connHost.style.top = '0px';
        connHost.style.width = '640px';
        connHost.style.height = '720px';
        layer.appendChild(connHost);

        const rects = new Map([
          ['n1', { x: 40, y: 120, width: 150, height: 90 }],
          ['n2', { x: 430, y: 310, width: 150, height: 90 }],
          ['n3', { x: 40, y: 310, width: 150, height: 90 }],
          ['n4', { x: 430, y: 120, width: 150, height: 90 }],
        ]);
        for (const [id, r] of rects) {
          const box = document.createElement('div');
          box.id = id;
          box.className = 'egd-canvas-card';
          box.style.cssText = 'position:absolute;background:var(--egd-surface-elevated);border:1px solid var(--egd-outline);border-radius:10px;padding:10px;box-sizing:border-box;font-size:12px;';
          box.style.left = r.x + 'px';
          box.style.top = r.y + 'px';
          box.style.width = r.width + 'px';
          box.style.height = r.height + 'px';
          box.textContent = '카드 ' + id;
          connHost.appendChild(box);
        }

        const store = ConnMod.createCanvasConnectorStore();
        store.addConnector({ id: 'conn-a', from: { kind: 'card', id: 'n1', side: 'right' }, to: { kind: 'card', id: 'n2', side: 'left' }, label: '' });
        store.addConnector({ id: 'conn-b', from: { kind: 'card', id: 'n3', side: 'right' }, to: { kind: 'card', id: 'n4', side: 'left' }, label: '' });

        let zoom = 1;
        let editForm = null;
        const ctrl = ConnMod.createCanvasConnectorController({
          document,
          window,
          canvasLayer: connHost,
          store,
          getZoom: () => zoom,
          getTargetRect: (_k, id) => rects.get(id) || null,
          listTargets: () => [...rects.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
          onLabelEdit: (conn) => {
            const pill = connHost.querySelector('.egd-desk-connector-pill[data-connector-id="' + conn.id + '"]');
            const form = document.createElement('div');
            form.className = 'egd-conn-inline-edit';
            form.setAttribute('data-connector-id', conn.id);
            form.style.left = pill.style.left;
            form.style.top = Math.round((parseFloat(pill.style.top) || 0) + 18) + 'px';
            const input = document.createElement('input');
            input.className = 'egd-conn-inline-input';
            input.value = '편집 중 라벨';
            form.appendChild(input);
            ctrl.ensureLayer().appendChild(form);
            editForm = form;
          },
        });
        ctrl.syncAll();
        const pillB = connHost.querySelector('.egd-desk-connector-pill[data-connector-id="conn-b"]');
        pillB.querySelector('.egd-desk-connector-label-btn').click();
        zoom = 0.4;
        ctrl.syncAll();

        // Right half: Korean matrix widget with empty header + numeric values + Korean flow diagram
        const rightCol = document.createElement('div');
        rightCol.style.cssText = 'position:absolute;left:640px;top:68px;width:610px;display:flex;flex-direction:column;gap:14px;';
        layer.appendChild(rightCol);

        const matrixCard = document.createElement('div');
        matrixCard.className = 'egd-canvas-card egd-widget-card';
        matrixCard.style.cssText = 'position:relative;width:580px;background:var(--egd-surface-elevated);border:1px solid var(--egd-outline);border-radius:10px;padding:10px;box-sizing:border-box;';
        const matrixRendered = WidgetMod.renderVisualWidget(document, {
          widgetType: 'compare',
          variant: 'matrix',
          title: '긴 한글 비교표 (빈 헤더 정렬·숫자 셀)',
          columns: ['가', '', '다', '장기 안정성 비교 기준 열', '운영 비용'],
          rows: [
            { label: '항목 1', recommended: true, cells: ['A', '버림', 'C', '높음 (무중단 유지)', 0] },
            { label: 0, cells: ['정상', '버림', '보존', '보통', { text: 7, tone: 'success' }] },
          ],
        });
        matrixCard.appendChild(matrixRendered.element);
        rightCol.appendChild(matrixCard);

        const flowCard = document.createElement('div');
        flowCard.className = 'egd-canvas-card egd-widget-card';
        flowCard.style.cssText = 'position:relative;width:580px;background:var(--egd-surface-elevated);border:1px solid var(--egd-outline);border-radius:10px;padding:10px;box-sizing:border-box;';
        const flowRendered = WidgetMod.renderVisualWidget(document, {
          widgetType: 'diagram',
          variant: 'sequence',
          title: '긴 한글 흐름 도식 (6단계)',
          nodes: [
            { id: 's1', label: '1. 요청 수신', sublabel: '검증 시작' },
            { id: 's2', label: '2. 헤더 정규화', sublabel: '원래 인덱스 유지' },
            { id: 's3', label: '3. 사본 재매핑', sublabel: 'cardId 격리' },
            { id: 's4', label: '4. 배치 검증', sublabel: '충돌 0 확인' },
            { id: 's5', label: '5. 화면 렌더', sublabel: 'Gecko 실측' },
            { id: 's6', label: '6. 최종 승인', sublabel: '보고 완료' },
          ],
          edges: [
            { from: 's1', to: 's2', label: '입력' },
            { from: 's2', to: 's3', label: '정규화' },
            { from: 's3', to: 's4', label: '매핑' },
            { from: 's4', to: 's5', label: '배치' },
            { from: 's5', to: 's6', label: '완료' },
          ],
        });
        flowCard.appendChild(flowRendered.element);
        rightCol.appendChild(flowCard);

        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const pillAEl = connHost.querySelector('.egd-desk-connector-pill[data-connector-id="conn-a"]');
        const rA = pillAEl.getBoundingClientRect();
        const rB = pillB.getBoundingClientRect();
        const rEdit = editForm.getBoundingClientRect();
        const overlapH = Math.max(0, Math.min(rA.right, rB.right) - Math.max(rA.left, rB.left));
        const overlapV = Math.max(0, Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top));

        const cellsRow0 = [...matrixCard.querySelectorAll('tbody tr:nth-child(1) td')].map(td => td.textContent);
        const cellsRow1 = [...matrixCard.querySelectorAll('tbody tr:nth-child(2) td')].map(td => td.textContent);
        const row1Label = matrixCard.querySelector('tbody tr:nth-child(2) th')?.textContent || '';
        const wrap = matrixCard.querySelector('.egd-widget-matrix-wrap');

        return {
          pillOverlapArea: Math.round(overlapH * overlapV),
          pillBTop: parseFloat(pillB.style.top),
          editTop: parseFloat(editForm.style.top),
          editGapPx: Math.round(rEdit.top - rB.top),
          cellsRow0,
          cellsRow1,
          row1Label,
          matrixScrollWidth: wrap.scrollWidth,
          matrixClientWidth: wrap.clientWidth,
        };
      }`);

      assert.equal(scene2.pillOverlapArea, 0, 'crossing connector pills must have 0px overlap during edit + zoom syncAll');
      assert.equal(scene2.editTop, Math.round(scene2.pillBTop + 18), 'inline editor must stay attached to its pill');
      assert.deepEqual(scene2.cellsRow0, ['A', 'C', '높음 (무중단 유지)', '0'], 'matrix row 0 keeps aligned C and numeric 0');
      assert.deepEqual(scene2.cellsRow1, ['정상', '보존', '보통', '7'], 'matrix row 1 keeps aligned 보존 and numeric 7');
      assert.equal(scene2.row1Label, '0', 'numeric row label 0 preserved');
      assert.ok(scene2.matrixScrollWidth >= scene2.matrixClientWidth, 'matrix wrapper allows horizontal scroll when wider');
      await saveShot('02-connector-and-matrix-widget.png');

      // Scene 2b: names of lines in gaps too low on room for the name and its two controls
      await send('WebDriver:Navigate', { url: `${baseUrl}/scene.html` });
      await evalJs(`async () => {
        const { createCanvasConnectorStore, createCanvasConnectorController } = await import('/overlay/resources/EGDeskCanvasConnectors.sys.mjs');
        const layer = document.getElementById('egd-canvas-layer'), rects = new Map(), store = createCanvasConnectorStore();
        const pair = (name, y, gap, label, state = 'idle') => {
          for (const [side, x] of [['left', 80], ['right', 320 + gap]]) {
            const card = Object.assign(document.createElement('div'), { id: name + '-' + side, className: 'egd-canvas-card', textContent: '카드' });
            const rect = { x, y, width: 240, height: 120 };
            card.style.cssText = 'position:absolute;z-index:9;background:var(--egd-surface-elevated);left:' + rect.x + 'px;top:' + rect.y + 'px;width:240px;height:120px;';
            rects.set(card.id, rect);
            layer.append(card);
          }
          store.addConnector({ id: name, from: { kind: 'card', id: name + '-left', side: 'right' }, to: { kind: 'card', id: name + '-right', side: 'left' }, label, state });
        };
        pair('narrow', 80, 78, '금액을 맞춰 봄');
        pair('medium', 230, 110, '금액을 다시 맞춰 봄');
        pair('done', 380, 78, '금액을 맞춰 봄', 'done');
        pair('short', 530, 78, '합계');
        createCanvasConnectorController({ document, window, canvasLayer: layer, store, getZoom: () => 1, getTargetRect: (_kind, id) => rects.get(id) || null, listTargets: () => [...rects].map(([id, rect]) => ({ kind: 'card', id, rect })) }).syncAll();
        window.names = () => Object.fromEntries([...document.querySelectorAll('.egd-desk-connector-pill')].map(pill => {
          const box = pill.getBoundingClientRect(), name = pill.querySelector('.egd-desk-connector-label-btn'), seen = node => node.getBoundingClientRect().width > 0 && getComputedStyle(node).clipPath === 'none';
          const under = document.elementFromPoint(box.left + 3, box.top + box.height / 2), words = document.createRange();
          words.selectNodeContents(name);
          return [pill.getAttribute('data-connector-id'), { inset: words.getBoundingClientRect().left - box.left, middle: box.left + box.width / 2, top: box.top, width: box.width, room: name.clientWidth, needs: name.scrollWidth, dot: seen(pill.querySelector('.egd-desk-connector-dot')), cross: seen(pill.querySelector('.egd-conn-remove-btn')), onTop: pill.contains(under) }];
        }));
      }`);
      const pointAt = (x, y) => send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0 }] }] });
      const names = () => evalJs('() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(window.names()))))');
      await pointAt(1200, 690);
      const rest = await names();
      await saveShot('02b-narrow-names-rest.png');
      assert.ok(rest.narrow.width <= 65 && rest.narrow.room >= 50, `at rest a name has the room of the controls that are out of sight: ${JSON.stringify(rest.narrow)}`);
      assert.ok(rest.narrow.inset >= 4, `and it begins clear of the round end: ${JSON.stringify(rest.narrow)}`);
      assert.ok(!rest.narrow.dot && !rest.narrow.cross && rest.done.dot && !rest.done.cross, 'an idle line shows no control, one with a state keeps its dot');
      assert.ok(rest.done.room >= 38 && rest.done.width <= 65, `beside the dot of its state a name still has the room of the other control: ${JSON.stringify(rest.done)}`);
      assert.ok(rest.medium.room >= rest.medium.needs, `with room for the name alone, all of it is read at rest: ${JSON.stringify(rest.medium)}`);
      for (const id of ['narrow', 'medium', 'done', 'short']) {
        await pointAt(rest[id].middle, rest[id].top + 12);
        const open = (await names())[id];
        if (id === 'narrow') await saveShot('02c-narrow-name-open.png');
        assert.ok(open.room >= open.needs && open.dot && open.cross, `${id}: pointed at, the whole name is there with both controls: ${JSON.stringify(open)}`);
        assert.ok(Math.abs(open.middle - rest[id].middle) < 1 && open.top === rest[id].top && open.onTop, `${id}: it opens around the same middle, over the cards beside it: ${JSON.stringify([rest[id], open])}`);
      }
      await pointAt(1200, 690);
      assert.deepEqual(await names(), rest, 'left alone, every name is as it was');
      await evalJs(`() => document.querySelector('.egd-desk-connector-pill[data-connector-id="narrow"] .egd-desk-connector-label-btn').focus({ focusVisible: true })`);
      const focused = (await names()).narrow;
      assert.ok(focused.room >= focused.needs && focused.dot && focused.cross, `reached with the keys it opens the same way: ${JSON.stringify(focused)}`);

      // Scene 3: Scaled canvas chat log (scale(0.55)) scroll anchor restoration in real Gecko
      await send('WebDriver:Navigate', { url: `${baseUrl}/scene.html` });
      const scene3 = await evalJs(`async () => {
        const layer = document.getElementById('egd-canvas-layer');
        layer.style.transform = 'translate(120px, 90px) scale(0.55)';

        const card = document.createElement('div');
        card.className = 'egd-canvas-card egd-chat-card';
        card.style.cssText = 'position:absolute;left:0;top:0;width:540px;height:460px;background:var(--egd-surface-elevated);border:1px solid var(--egd-outline);border-radius:12px;display:flex;flex-direction:column;overflow:hidden;';
        const title = document.createElement('div');
        title.style.cssText = 'padding:10px 14px;border-bottom:1px solid var(--egd-outline);font-weight:600;font-size:14px;';
        title.textContent = '0.55배 축소 캔버스 대화 로그 스크롤 복원 검증';
        card.appendChild(title);

        const buildLog = () => {
          const log = document.createElement('div');
          log.className = 'egd-codex-messages';
          log.style.cssText = 'flex:1;overflow-y:auto;padding:12px;box-sizing:border-box;height:360px;';
          for (let i = 1; i <= 24; i += 1) {
            const msg = document.createElement('div');
            msg.setAttribute('data-testid', 'chat-message');
            msg.dataset.messageId = 'msg-' + i;
            msg.style.cssText = 'padding:10px 12px;margin-bottom:10px;border-radius:8px;border:1px solid var(--egd-outline);background:var(--egd-surface);font-size:13px;line-height:1.45;';
            msg.textContent = '메시지 #' + i + ' - 배율 0.55 환경에서 재렌더 후에도 읽던 위치(400px)가 정확히 유지되는지 검증합니다.';
            log.appendChild(msg);
          }
          return log;
        };

        let log = buildLog();
        card.appendChild(log);
        layer.appendChild(card);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        log.scrollTop = 400;
        const beforeTop = log.scrollTop;
        const oldRect = log.getBoundingClientRect();
        const sampleScaleY = (log.offsetHeight > 0 && oldRect.height > 0) ? (oldRect.height / log.offsetHeight) : 1;
        const oldRow = [...log.querySelectorAll('[data-testid="chat-message"]')].find(item => item.getBoundingClientRect().bottom > oldRect.top);
        const anchor = { id: oldRow.dataset.messageId, offset: (oldRow.getBoundingClientRect().top - oldRect.top) / sampleScaleY };

        // Full DOM replacement of log (starts at scrollTop = 0)
        log.remove();
        log = buildLog();
        card.appendChild(log);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const newRow = [...log.querySelectorAll('[data-testid="chat-message"]')].find(item => item.dataset.messageId === anchor.id);
        const newRect = log.getBoundingClientRect();
        const restoreScaleY = (log.offsetHeight > 0 && newRect.height > 0) ? (newRect.height / log.offsetHeight) : 1;
        log.scrollTop = log.scrollTop + ((newRow.getBoundingClientRect().top - newRect.top) / restoreScaleY) - anchor.offset;

        return {
          beforeTop,
          afterTop: Math.round(log.scrollTop * 10) / 10,
          sampleScaleY: Math.round(sampleScaleY * 1000) / 1000,
          anchorId: anchor.id,
        };
      }`);

      assert.ok(Math.abs(scene3.sampleScaleY - 0.55) < 0.02, `expected real Gecko scaleY ~0.55, got ${scene3.sampleScaleY}`);
      assert.ok(Math.abs(scene3.afterTop - scene3.beforeTop) <= 1.5, `scaled Gecko chat log must restore ~${scene3.beforeTop}, got ${scene3.afterTop}`);
      await saveShot('03-scaled-chat-scroll.png');
    });
  } catch (err) {
    const reason = geckoSkipReason(err);
    if (reason) {
      t.skip(reason);
      return;
    }
    throw err;
  } finally {
    await new Promise(r => server.close(r));
  }
});
