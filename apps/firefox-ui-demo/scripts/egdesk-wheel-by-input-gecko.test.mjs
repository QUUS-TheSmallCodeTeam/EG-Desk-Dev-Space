// 임시 이름 (레인 WHEELDEV, 2026-12-15): 실제 Gecko(헤드리스, 격리 프로필)에서 휠 deltaMode 읽는 순서와 페이지 액터 실측.
// 이 파일 이름과 도우미 이름은 임시 이름이다. 라이브 Firefox·프로필·브리지(39218)에는 닿지 않는다(임시 프로필, Marionette 포트 0).
//
// A. 크롬 문서(browser.xhtml): 시스템 코드 리스너가 deltaY 를 먼저 읽은 뒤 deltaMode 를 읽어도 LINE 이 LINE 으로 보이는지.
// B. 콘텐츠(file:// 페이지): 웹 리스너가 deltaY 를 먼저 읽은 뒤의 deltaMode(웹·시스템 호출자 각각), pref 값.
// C. 실제 카드 스크롤 액터(EGDeskCardScrollChild, 이 작업트리 파일 그대로): 잠금 + 줄 휠 통과 켬/끔에서 LINE/PIXEL 이
//    막히는지(defaultPrevented)와 페이지가 실제로 스크롤되는지.
// D. 크롬이 preventDefault 한 휠이 원격 페이지까지 가는지(라우터의 'consume' 의미 확인).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { findFirefoxBinary, geckoSkipReason } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN_PORTS = new Set([2828, 39218, 39219, 39228, 39229]);
const RESULT_FILE = process.env.EGDESK_WHEELDEV_GECKO_OUT || ''; // 임시 이름: 실측 JSON 을 남길 경로(선택)

function userJs() {
  const prefs = [
    ['marionette.port', 0], ['browser.startup.page', 0], ['browser.startup.homepage', 'about:blank'],
    ['browser.shell.checkDefaultBrowser', false], ['browser.sessionstore.resume_from_crash', false],
    ['app.update.enabled', false], ['toolkit.telemetry.enabled', false], ['datareporting.policy.dataSubmissionEnabled', false],
    ['network.proxy.type', 1], ['network.proxy.http', '127.0.0.1'], ['network.proxy.http_port', 1],
    ['network.proxy.ssl', '127.0.0.1'], ['network.proxy.ssl_port', 1], ['network.proxy.no_proxies_on', 'localhost, 127.0.0.1'],
    ['network.dns.disablePrefetch', true], ['network.prefetch-next', false], ['services.settings.server', ''],
    ['browser.newtabpage.enabled', false], ['extensions.update.enabled', false],
    // 측정을 결정적으로: 부드러운 스크롤을 끈다(휠 한 번 = 즉시 이동). 휠 deltaMode 관련 pref 는 건드리지 않는다.
    ['general.smoothScroll', false],
  ];
  return prefs.map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n';
}

async function launch() {
  const binary = findFirefoxBinary();
  if (!binary) { const e = new Error('Firefox unavailable'); e.code = 'EGECKO_UNAVAILABLE'; throw e; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wheeldev-gecko-'));
  fs.writeFileSync(path.join(profile, 'user.js'), userJs());
  // 카드 스크롤 액터 파일(이 작업트리 그대로)을 프로필 chrome 폴더로 복사: 콘텐츠 프로세스 샌드박스가 읽을 수 있는 자리.
  const modDir = path.join(profile, 'chrome', 'egdwheeldev');
  fs.mkdirSync(modDir, { recursive: true });
  for (const f of ['EGDeskCardScrollChild.sys.mjs', 'EGDeskCardScrollParent.sys.mjs', 'EGDeskCardScrollFrames.sys.mjs']) {
    fs.copyFileSync(path.join(appDir, 'overlay/resources', f), path.join(modDir, f));
  }
  const pageDir = path.join(profile, 'chrome', 'pages');
  fs.mkdirSync(pageDir, { recursive: true });
  fs.writeFileSync(path.join(pageDir, 'page.html'), `<!doctype html><meta charset="utf-8"><title>wheel lab</title>
<style>html,body{margin:0}#tall{height:6000px;background:linear-gradient(#fff,#ccd)}</style>
<div id="tall">tall</div>
<script>
  window.__seen = [];
  window.__resetSeen = () => { window.__seen = []; };
  window.__seenJson = () => JSON.stringify(window.__seen);
  // 웹 리스너 1(가장 먼저 등록, window 캡처): deltaY 를 먼저 읽고 deltaMode 를 읽는다.
  window.addEventListener('wheel', (ev) => { const dy = ev.deltaY; const mode = ev.deltaMode; window.__seen.push({ who: 'page-capture-dy-first', dy, mode }); }, { capture: true, passive: true });
  // 웹 리스너 2(window 버블): 같은 이벤트의 deltaMode 와 막힘 여부.
  window.addEventListener('wheel', (ev) => { window.__seen.push({ who: 'page-bubble', mode: ev.deltaMode, prevented: ev.defaultPrevented }); }, { passive: true });
</script>`);
  const proc = spawn(binary, ['-headless', '-no-remote', '-new-instance', '-profile', profile, '-marionette'], {
    stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  const closed = new Promise(r => proc.once('close', r));
  const portFile = path.join(profile, 'MarionetteActivePort');
  const deadline = Date.now() + 20000;
  let port = 0;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error('firefox exited early');
    if (fs.existsSync(portFile)) { const raw = fs.readFileSync(portFile, 'utf8').trim(); if (/^\d+$/.test(raw)) { port = Number(raw); break; } }
    await new Promise(r => setTimeout(r, 30));
  }
  if (!port || FORBIDDEN_PORTS.has(port)) throw new Error(`bad marionette port ${port}`);
  const sock = net.connect(port, '127.0.0.1');
  let buf = Buffer.alloc(0); let seq = 0; const waiters = new Map(); let ready;
  const readyP = new Promise(r => { ready = r; });
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const sep = buf.indexOf(':'); if (sep < 0) return;
      const len = parseInt(buf.subarray(0, sep).toString('ascii'), 10);
      if (buf.length < sep + 1 + len) return;
      const msg = JSON.parse(buf.subarray(sep + 1, sep + 1 + len).toString('utf8'));
      buf = buf.subarray(sep + 1 + len);
      if (!Array.isArray(msg)) { ready(); continue; }
      const [, id, err, res] = msg; const w = waiters.get(id); if (!w) continue; waiters.delete(id);
      if (err) w.reject(new Error(`${err.error}: ${err.message}`)); else w.resolve(res);
    }
  });
  await readyP;
  const send = (command, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; waiters.set(id, { resolve, reject });
    const wire = JSON.stringify([0, id, command, params]); sock.write(`${Buffer.byteLength(wire)}:${wire}`);
  });
  await send('WebDriver:NewSession', { capabilities: { alwaysMatch: { 'moz:accessibilityChecks': false } } });
  await send('WebDriver:SetTimeouts', { script: 30000, pageLoad: 30000 });
  await send('WebDriver:SetWindowRect', { width: 1280, height: 720 });
  let context = 'content';
  const setContext = async (value) => { if (context !== value) { await send('Marionette:SetContext', { value }); context = value; } };
  const chrome = async (fn, ...args) => {
    await setContext('chrome');
    const res = await send('WebDriver:ExecuteAsyncScript', { script: `const done = arguments[arguments.length - 1]; const fn = (${String(fn)}); Promise.resolve().then(() => fn(...JSON.parse(arguments[0]))).then(v => done(JSON.stringify(v ?? null)), e => done(JSON.stringify({ __error: String(e && e.stack || e) })));`, args: [JSON.stringify(args)], sandbox: 'system' });
    const v = JSON.parse(res.value); if (v && v.__error) throw new Error(v.__error); return v;
  };
  const content = async (fn, ...args) => {
    await setContext('content');
    const res = await send('WebDriver:ExecuteAsyncScript', { script: `const done = arguments[arguments.length - 1]; const fn = (${String(fn)}); Promise.resolve().then(() => fn(...JSON.parse(arguments[0]))).then(v => done(JSON.stringify(v ?? null)), e => done(JSON.stringify({ __error: String(e && e.stack || e) })));`, args: [JSON.stringify(args)], sandbox: 'system' });
    const v = JSON.parse(res.value); if (v && v.__error) throw new Error(v.__error); return v;
  };
  const navigate = async (url) => { await setContext('content'); await send('WebDriver:Navigate', { url }); };
  const close = async () => {
    try { await Promise.race([send('Marionette:Quit', { flags: ['eForceQuit'] }), new Promise(r => setTimeout(r, 1500))]); } catch {}
    try { sock.destroy(); } catch {}
    await Promise.race([closed, new Promise(r => setTimeout(r, 1500))]);
    if (proc.exitCode === null && proc.signalCode === null) { try { proc.kill('SIGTERM'); } catch {} await Promise.race([closed, new Promise(r => setTimeout(r, 1500))]); }
    if (proc.exitCode === null && proc.signalCode === null) { try { proc.kill('SIGKILL'); } catch {} }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  };
  return { chrome, content, navigate, close, pid: proc.pid, modUri: pathToFileURL(modDir + '/').href, pageUrl: pathToFileURL(path.join(pageDir, 'page.html')).href };
}

// 크롬 문서 측정(browser.xhtml 안에서 실행)
function chromeOrderProbe() {
  const doc = document;
  const box = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  box.id = 'wheeldev-probe';
  box.style.cssText = 'position:fixed;left:40px;top:200px;width:300px;height:200px;z-index:2147483647;background:#fd0;';
  doc.documentElement.appendChild(box);
  const seen = [];
  const capFirst = (ev) => { if (ev.target !== box) return; const dy = ev.deltaY; const mode = ev.deltaMode; seen.push({ who: 'chrome-capture-dy-first', dy, mode }); };
  const onBox = (ev) => { seen.push({ who: 'chrome-target-mode', mode: ev.deltaMode, dy: ev.deltaY }); };
  window.addEventListener('wheel', capFirst, { capture: true, passive: true });
  box.addEventListener('wheel', onBox, { passive: true });
  const r = box.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const wu = window.windowUtils;
  const out = { pref: Services.prefs.getBoolPref('dom.event.wheel-deltaMode-lines.disabled', null), rect: [r.left, r.top, r.width, r.height], cases: [] };
  for (const [name, mode, dy, opts] of [['LINE', WheelEvent.DOM_DELTA_LINE, 3, 0], ['PIXEL', WheelEvent.DOM_DELTA_PIXEL, 120, 0x0001 /* WHEEL_EVENT_CAUSED_BY_PIXEL_ONLY_DEVICE */]]) {
    seen.length = 0;
    wu.sendWheelEvent(x, y, 0, dy, 0, mode, 0, 0, mode === WheelEvent.DOM_DELTA_LINE ? dy : 0, opts);
    out.cases.push({ sent: name, seen: seen.slice() });
  }
  window.removeEventListener('wheel', capFirst, { capture: true });
  box.remove();
  return out;
}

const skipOr = (t, error) => { const reason = geckoSkipReason(error); if (reason) { t.skip(reason); return true; } return false; };

test('WHEELDEV Gecko: deltaMode read order in browser.xhtml and in a content page, the real card scroll actor with the line-pass flag, and chrome preventDefault vs the remote page', { timeout: 150000 }, async (t) => {
  let s;
  try { s = await launch(); } catch (error) { if (skipOr(t, error)) return; throw error; }
  const report = { firefox: null, chrome: null, content: [], actor: [], chromePrevent: null };
  try {
    report.firefox = await s.chrome(() => ({ version: Services.appinfo.version, apz: Services.prefs.getBoolPref('layers.async-pan-zoom.enabled', null), fission: Services.appinfo.fissionAutostart, deltaModeLinesDisabled: Services.prefs.getBoolPref('dom.event.wheel-deltaMode-lines.disabled', null) }));
    // A. 크롬 문서
    report.chrome = await s.chrome(chromeOrderProbe);
    for (const c of report.chrome.cases) {
      const want = c.sent === 'LINE' ? 1 : 0;
      for (const row of c.seen) assert.equal(row.mode, want, `browser.xhtml ${c.sent}: ${row.who} saw deltaMode ${row.mode}`);
      assert.ok(c.seen.length >= 2, `browser.xhtml ${c.sent}: both listeners ran (${JSON.stringify(c.seen)})`);
    }

    // 실제 액터 등록(이 작업트리의 EGDeskCardScrollChild/Parent/Frames, uc.js 의 ensureCardScrollActor 와 같은 옵션)
    await s.chrome((modUri) => {
      const rph = Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);
      rph.setSubstitution('egdwheeldev', Services.io.newURI(modUri));
      ChromeUtils.registerWindowActor('EGDeskCardScroll', {
        parent: { esModuleURI: 'resource://egdwheeldev/EGDeskCardScrollParent.sys.mjs' },
        child: { esModuleURI: 'resource://egdwheeldev/EGDeskCardScrollChild.sys.mjs', events: { DOMWindowCreated: {}, DOMDocElementInserted: { capture: true }, pageshow: { capture: true } } },
        allFrames: true, remoteTypes: ['web', 'file'], safeForUntrustedWebProcess: true,
      });
      return true;
    }, s.modUri);

    const runContentCase = async ({ name, lock, linePass, via, mode, dy, chromePrevent = false }) => {
      await s.navigate(s.pageUrl);
      // 시스템 샌드박스의 window 는 Xray 라서 페이지의 expando 는 wrappedJSObject 로만 보인다
      await s.content(() => { window.scrollTo(0, 0); window.wrappedJSObject.__resetSeen(); return true; });
      const setup = await s.chrome(({ lock: lk, linePass: lp, chromePrevent: cp }) => {
        const Frames = ChromeUtils.importESModule('resource://egdwheeldev/EGDeskCardScrollFrames.sys.mjs');
        const browser = gBrowser.selectedBrowser;
        Frames.publishWheelLinePass(lp === true);
        const lockResult = Frames.setBrowserWheelLock(browser, lk === true);
        if (window.__wheeldevPrevent) { window.removeEventListener('wheel', window.__wheeldevPrevent, true); window.__wheeldevPrevent = null; }
        if (cp) {
          window.__wheeldevPrevent = (ev) => { if (ev.target === browser) ev.preventDefault(); };
          window.addEventListener('wheel', window.__wheeldevPrevent, { capture: true, passive: false });
        }
        return { lockResult: { ok: lockResult.ok, locked: lockResult.locked, sent: lockResult.sent }, shared: Services.ppmm.sharedData.get(Frames.WHEEL_LINE_PASS_SHARED_KEY) };
      }, { lock, linePass, chromePrevent });
      await new Promise(r => setTimeout(r, 250)); // 잠금 메시지·공유 값이 콘텐츠에 닿을 시간
      // 시스템 권한 리스너(콘텐츠 프로세스, Marionette system 샌드박스): 웹 리스너 1 이 deltaY 를 먼저 읽은 뒤 deltaMode 를 읽는다.
      await s.content(() => {
        window.__sys = [];
        if (window.__sysListener) window.removeEventListener('wheel', window.__sysListener, true);
        window.__sysListener = (ev) => { window.__sys.push({ who: 'content-system-after-page', mode: ev.deltaMode, prevented: ev.defaultPrevented }); };
        window.addEventListener('wheel', window.__sysListener, { capture: true, passive: true });
        return true;
      });
      const deltaMode = mode === 'LINE' ? 1 : 0;
      if (via === 'content') {
        await s.content((dm, d) => {
          const wu = window.windowUtils;
          wu.sendWheelEvent(200, 200, 0, d, 0, dm, 0, 0, dm === 1 ? d : 0, dm === 0 ? 1 : 0);
          return true;
        }, deltaMode, dy);
      } else {
        await s.chrome((dm, d) => {
          const b = gBrowser.selectedBrowser.getBoundingClientRect();
          window.windowUtils.sendWheelEvent(b.left + 200, b.top + 200, 0, d, 0, dm, 0, 0, dm === 1 ? d : 0, dm === 0 ? 1 : 0);
          return true;
        }, deltaMode, dy);
      }
      await new Promise(r => setTimeout(r, 600));
      const after = await s.content(() => ({ scrollY: Math.round(window.scrollY), seen: JSON.parse(window.wrappedJSObject.__seenJson()), sys: (window.__sys || []).slice() }));
      return { name, lock, linePass, via, mode, chromePrevent, setup, ...after };
    };

    // B/C. 콘텐츠: 잠금 없음(기준) → 잠금 + 통과 끔(지금 동작) → 잠금 + 통과 켬(이 레인) × LINE/PIXEL × 콘텐츠 직접/크롬 경유
    const cases = [];
    for (const via of ['content', 'chrome']) {
      for (const [lock, linePass] of [[false, false], [true, false], [true, true]]) {
        for (const [mode, dy] of [['LINE', 3], ['PIXEL', 120]]) cases.push({ name: `${via} lock=${lock} linePass=${linePass} ${mode}`, lock, linePass, via, mode, dy });
      }
    }
    for (const c of cases) report.content.push(await runContentCase(c));
    // D. 크롬이 preventDefault 한 휠(잠금 없음)
    report.chromePrevent = [];
    for (const [mode, dy] of [['LINE', 3], ['PIXEL', 120]]) report.chromePrevent.push(await runContentCase({ name: `chrome-prevent ${mode}`, lock: false, linePass: false, via: 'chrome', mode, dy, chromePrevent: true }));
  } finally {
    if (RESULT_FILE) { try { fs.writeFileSync(RESULT_FILE, JSON.stringify(report, null, 2)); } catch {} }
    await s.close();
  }
  t.diagnostic(JSON.stringify({ firefox: report.firefox, chrome: report.chrome.cases }));
  for (const row of report.content) t.diagnostic(`${row.name}: scrollY=${row.scrollY} seen=${JSON.stringify(row.seen)} sys=${JSON.stringify(row.sys)}`);
  for (const row of report.chromePrevent) t.diagnostic(`${row.name}: scrollY=${row.scrollY} seen=${JSON.stringify(row.seen)}`);

  const pick = (via, lock, linePass, mode) => report.content.find(r => r.via === via && r.lock === lock && r.linePass === linePass && r.mode === mode);
  for (const via of ['content', 'chrome']) {
    // 웹 리스너가 deltaY 를 먼저 읽은 뒤의 시스템 호출자: LINE 은 LINE
    for (const lp of [[false, false], [true, false], [true, true]]) {
      const line = pick(via, lp[0], lp[1], 'LINE');
      assert.ok(line.sys.length >= 1, `${line.name}: the system listener ran`);
      assert.equal(line.sys[0].mode, 1, `${line.name}: a system caller sees LINE after a page listener read deltaY first`);
      const pageFirst = line.seen.find(x => x.who === 'page-capture-dy-first');
      assert.ok(pageFirst, `${line.name}: page capture listener ran`);
      report.webCallerLineAfterDy = report.webCallerLineAfterDy || []; report.webCallerLineAfterDy.push({ name: line.name, mode: pageFirst.mode, dy: pageFirst.dy });
    }
    // 실제 액터: 잠금 + 통과 끔 = LINE·PIXEL 모두 막힘(지금 동작), 잠금 + 통과 켬 = LINE 통과·PIXEL 막힘
    // 액터(시스템 코드)가 막은 휠은 웹 호출자에게 defaultPrevented=false 로 보인다. 판정은 액터 뒤에 도는 시스템 리스너로 한다.
    const prevented = (r) => r.sys[0]?.prevented;
    for (const r of report.content.filter(x => x.via === via)) assert.equal(r.seen.find(x => x.who === 'page-bubble')?.prevented, false, `${r.name}: web code never sees a system preventDefault`);
    assert.equal(prevented(pick(via, true, false, 'LINE')), true, `${via}: locked, line pass off: LINE refused (unchanged)`);
    assert.equal(prevented(pick(via, true, false, 'PIXEL')), true, `${via}: locked: PIXEL refused`);
    assert.equal(prevented(pick(via, true, true, 'LINE')), false, `${via}: locked, line pass on: LINE passes to the page`);
    assert.equal(prevented(pick(via, true, true, 'PIXEL')), true, `${via}: locked, line pass on: PIXEL still refused`);
    assert.equal(prevented(pick(via, false, false, 'LINE')), false, `${via}: unlocked: nothing refused`);
    // 페이지 실제 스크롤: 잠금 없음에서 스크롤된다면, 잠금 + 통과 켬의 LINE 도 스크롤되고 잠금의 PIXEL 은 안 된다
    const base = pick(via, false, false, 'LINE');
    if (base.scrollY > 0) {
      assert.ok(pick(via, true, true, 'LINE').scrollY > 0, `${via}: line pass on: the page scrolled`);
      assert.equal(pick(via, true, false, 'LINE').scrollY, 0, `${via}: line pass off: the page did not scroll`);
    }
    if (pick(via, false, false, 'PIXEL').scrollY > 0) assert.equal(pick(via, true, true, 'PIXEL').scrollY, 0, `${via}: locked PIXEL did not scroll`);
  }
  for (const row of report.chromePrevent) {
    assert.equal(row.scrollY, 0, `${row.name}: a wheel the chrome prevented does not scroll the remote page`);
    assert.equal(row.sys.length, 0, `${row.name}: a wheel the chrome prevented is not delivered to the content process at all`);
    assert.equal(row.seen.length, 0, `${row.name}: page listeners never ran`);
  }
  t.diagnostic(`web caller deltaMode after reading deltaY first: ${JSON.stringify(report.webCallerLineAfterDy)}`);
  if (RESULT_FILE) { try { fs.writeFileSync(RESULT_FILE, JSON.stringify(report, null, 2)); } catch {} }
});
