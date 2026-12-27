// Composer project routing line and chooser drawn by the production source:
// banner visibility, '바꾸기', '프로젝트 없이', Korean IME composition stability, narrow 320/420px, light/dark, >=24px targets, and switch-off parity.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { openListPage, surfaceSource } from './egdesk-agent-chat-list.support.mjs';
import { setUpProjects } from './egdesk-agent-projects.support.mjs';
import { projectRouteChooser } from '../overlay/resources/EGDeskAgentProjectRouteView.sys.mjs';
import { replyProjectReaskMenu } from '../overlay/resources/EGDeskAgentTalkStreamView.sys.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const NOW = Date.now();
const agent = (id, name, role) => ({ id, name, role, lifecycle: 'active', origin: 'user', activeRevision: 1, headRevision: 1, avatar: null });
const profiles = [agent('p-jian', '지안', '견적·발주')];
const room = (id, title, more = {}) => ({
  id, type: 'dm', title, participants: ['나', 'Codex'], participantRoles: {},
  profileEnabled: true, agentProfileId: 'p-jian', updatedAt: NOW - 1000, createdAt: NOW - 1000,
  unreadCount: 0, pinned: false, messages: [], inputSources: [], ...more,
});
const project = (projectId, title, more = {}) => ({
  projectId, title, name: title, displayPath: `/일/${title}`, boardIds: [], roomIds: [],
  agents: [{ agentId: 'p-jian', entrustedAt: 1 }], withdrawn: [], ...more,
});

async function inComposerPage(t, projects, run, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-agent-route-draw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try {
    return await withHeadlessGecko(async (session) => {
      await openListPage(session, dir, { width: 520, height: 800, ...options });
      await session.call(setUpProjects, projects);
      await session.call((profs) => {
        window.routeScreen = {
          async mount({ thread, threads = [thread], on = true, projectsOn = true, width = 420, dark = false }) {
            const root = document.documentElement;
            root.classList.toggle('egd-theme-dark', dark);
            root.style.colorScheme = dark ? 'dark' : 'light';
            await window.projectScreen.show({ on, projects: projectsOn, threads, profiles: profs });
            const state = window.inside('state');
            state.codex.agentListUi = on;
            state.codex.agentProjectsUi = projectsOn && on;
            state.codex.threads = threads;
            state.codex.activeThreadId = thread.id;
            if (on && projectsOn) await window.inside('agentProjects')().read();
            window.routeHost?.remove();
            const host = window.routeHost = document.createElement('div');
            host.className = 'egd-codex-chat-shell egd-codex-chat-shell-canvas';
            Object.assign(host.style, { position: 'absolute', left: '20px', top: '340px', width: `${width}px`, display: 'flex', flexDirection: 'column' });
            const main = document.createElement('div');
            main.className = 'egd-codex-chat-main egd-codex-chat-main-conversation';
            main.dataset.kind = thread.type;
            const footer = document.createElement('div');
            footer.className = 'egd-codex-footer';
            const row = document.createElement('div');
            row.className = 'egd-codex-input-row';
            const input = document.createElement('textarea');
            input.className = 'egd-codex-input';
            input.rows = 1;
            input.dataset.threadId = thread.id;
            input.value = '';
            row.append(input);
            window.routePicks = [];
            let composing = false;
            const route = window.inside('mountAgentProjectRoute')(thread, input, {
              onPickSend: picked => window.routePicks.push(picked),
              resizeComposer: () => {},
            });
            if (route?.node) footer.append(route.node);
            footer.append(row);
            main.append(footer);
            host.append(main);
            document.body.append(host);
            route?.attachFooter(footer);
            input.addEventListener('compositionstart', () => { composing = true; input._egdComposing = true; });
            input.addEventListener('input', ev => {
              if (route && !ev.isComposing && !composing && !input._egdComposing) route.paint(input.value);
            });
            input.addEventListener('compositionend', () => {
              composing = false; input._egdComposing = false;
              route?.paint(input.value);
            });
            input.addEventListener('keydown', ev => {
              if (route?.isChooserOpen?.() && ev.key === 'Escape' && !ev.isComposing && !composing && ev.keyCode !== 229) {
                ev.preventDefault(); ev.stopPropagation(); route.closeChooser({ returnFocus: true });
              }
            });
            window.routeApi = { host, footer, input, route };
          },
          rest: () => new Promise(done => setTimeout(done, 40)),
          snapshot() {
            const bar = document.querySelector('[data-testid="chat-agent-project-route"]');
            const chooser = document.querySelector('[data-testid="chat-agent-project-chooser"]');
            return {
              bar: bar ? bar.querySelector('.egd-codex-projects-send-text')?.textContent ?? null : null,
              hasChange: Boolean(bar?.querySelector('[data-testid="chat-agent-project-change"]')),
              chooserMode: chooser?.dataset.mode ?? null,
              options: chooser ? [...chooser.querySelectorAll('button')].map(b => b.querySelector('.egd-codex-projects-pick-name')?.textContent ?? b.textContent) : [],
              lastOptionTestId: chooser ? [...chooser.querySelectorAll('button')].at(-1)?.dataset.testid ?? null : null,
            };
          },
        };
      }, profiles);
      const page = (code, ...args) => session.call(new Function('...args', `const rs = window.routeScreen; return (async () => (${code}))();`), ...args);
      await run(page, session);
      return true;
    }, { prefix: 'egdesk-agent-route-draw-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return false; }
    throw error;
  }
}

// Rows whose keyboard ring is cut by a box that hides what goes over its edge: the first and the last row of the list at its ends, and '프로젝트 없이'.
const ringsCut = chooser => `(() => {
  const root = document.querySelector('[data-testid="${chooser}"]'), list = root.querySelector('.egd-codex-projects-pick-list'), rows = [...list.querySelectorAll('button')], cut = [];
  for (const [row, top] of [[rows[0], 0], [rows.at(-1), list.scrollHeight], [[...root.querySelectorAll('button')].at(-1), 0]]) {
    row.focus({ preventScroll: true });
    list.scrollTop = top;
    const name = row.dataset.focusKey, style = getComputedStyle(row), ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset), at = row.getBoundingClientRect();
    if (!row.matches(':focus-visible') || style.outlineStyle === 'none' || !(ring > 0)) { cut.push([name, 'no ring']); continue; }
    for (let box = row.parentElement; box; box = box === root ? null : box.parentElement) {
      if (getComputedStyle(box).overflowY === 'visible') continue;
      const edge = box.getBoundingClientRect(), left = edge.left + box.clientLeft, up = edge.top + box.clientTop;
      for (const [side, over] of [['top', up - (at.top - ring)], ['left', left - (at.left - ring)], ['right', at.right + ring - left - box.clientWidth], ['bottom', at.bottom + ring - up - box.clientHeight]]) if (over > 0.5) cut.push([name, side, Math.round(over)]);
    }
  }
  return cut;
})()`;

test('switch off: nothing of project routing is drawn above the composer', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반', { boardIds: ['b-sky'] });
  const sea = project('p-sea', '바다산업 배선', { boardIds: ['b-sea'] });
  await inComposerPage(t, [sky, sea], async (page) => {
    for (const flags of [{ on: false, projectsOn: false }, { on: true, projectsOn: false }]) {
      const th = room('r1', '지안', { inputSources: [{ id: 's1', kind: 'browser', label: '견적서', sourceRef: { boardId: 'b-sea' } }] });
      await page('rs.mount({ thread: args[0], ...args[1] })', th, flags);
      const html = await page('window.routeApi.footer.innerHTML');
      assert.equal(await page('window.routeApi.route'), null);
      assert.doesNotMatch(html, /egd-codex-projects-route|egd-codex-projects-send|egd-codex-projects-pick|일로 보내요|바꾸기|프로젝트 없이/);
    }
  });
});

test('banner shows only for text, card, or manual pick; quiet for continuation; 바꾸기 and send chooser float without moving textarea', async (t) => {
  const sky = project('p-sky', '하늘테크 제어반', { boardIds: ['b-sky'] });
  const sea = project('p-sea', '바다산업 배선', { boardIds: ['b-sea'], name: 'bada-2026' });
  const dec = project('p-dec', '12월 마감', { name: undefined, displayPath: undefined });
  await inComposerPage(t, [sky, sea, dec], async (page) => {
    const prevSea = room('r-sea', '지안 · 바다산업 배선', { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 5000 } });
    await page('rs.mount({ thread: args[0] })', prevSea);
    await page('window.routeApi.route.paint("설치비 포함이야?")');

    // Step 5 continuation -> nothing shown above composer.
    assert.deepEqual(await page('rs.snapshot()'), { bar: null, hasChange: false, chooserMode: null, options: [], lastOptionTestId: null });

    // Step 3 text match -> '하늘테크 제어반 일로 보내요' + '바꾸기'.
    await page('(window.routeApi.input.value = "하늘테크는 언제까지?", window.routeApi.input.dispatchEvent(new Event("input")))');
    assert.deepEqual(await page('rs.snapshot()'), { bar: '하늘테크 제어반 일로 보내요', hasChange: true, chooserMode: null, options: [], lastOptionTestId: null });

    // Clicking '바꾸기' opens floating chooser with '프로젝트 없이' at the very bottom, without shifting textarea top!
    const topBefore = await page('window.routeApi.input.getBoundingClientRect().top');
    await page('document.querySelector("[data-testid=chat-agent-project-change]").click()');
    const afterOpen = await page('({ snap: rs.snapshot(), top: window.routeApi.input.getBoundingClientRect().top, footerPos: getComputedStyle(window.routeApi.footer).position })');
    assert.equal(afterOpen.snap.chooserMode, 'change');
    assert.deepEqual(afterOpen.snap.options, ['하늘테크 제어반', '바다산업 배선', '12월 마감', '프로젝트 없이']);
    assert.equal(afterOpen.snap.lastOptionTestId, 'chat-agent-project-option-none');
    assert.equal(afterOpen.footerPos, 'relative', ':has(> .egd-codex-projects-pick) anchors the chooser');
    assert.ok(Math.abs(afterOpen.top - topBefore) < 0.5, 'opening floating chooser never moves textarea');

    // ArrowDown moves focus through options; Escape closes and restores focus to textarea.
    const moved = await page(`(() => {
      const chooser = document.querySelector('[data-testid="chat-agent-project-chooser"]');
      const first = document.activeElement.dataset.focusKey;
      chooser.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      const second = document.activeElement.dataset.focusKey;
      chooser.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return [first, second, document.activeElement === window.routeApi.input, rs.snapshot().chooserMode];
    })()`);
    assert.deepEqual(moved, ['agent-project-opt-0', 'agent-project-opt-1', true, null]);

    // Picking '프로젝트 없이' switches banner to '프로젝트 없이 보내요'.
    await page('document.querySelector("[data-testid=chat-agent-project-change]").click()');
    await page('document.querySelector("[data-testid=chat-agent-project-option-none]").click()');
    assert.deepEqual(await page('rs.snapshot()'), { bar: '프로젝트 없이 보내요', hasChange: true, chooserMode: null, options: [], lastOptionTestId: null });

    // Step 4 attached card on entrusted Board shows banner immediately.
    await page('window.inside("clearAgentProjectRouteDraft")("r-sea")');
    const withCard = room('r-card', '지안', { inputSources: [{ id: 'c1', kind: 'browser', label: '견적서', sourceRef: { boardId: 'b-sea' } }] });
    await page('rs.mount({ thread: args[0] })', withCard);
    await page('window.routeApi.route.paint("")');
    assert.deepEqual(await page('rs.snapshot()'), { bar: '바다산업 배선 일로 보내요', hasChange: true, chooserMode: null, options: [], lastOptionTestId: null });

    // Send-time chooser ('send' mode): picking triggers onPickSend; typing a project name resolves & closes chooser.
    const firstRoom = room('r-first', '지안');
    await page('rs.mount({ thread: args[0] })', firstRoom);
    await page('(window.routeApi.input.value = "납기 알려 줘", window.inside("openAgentProjectSendChooser")("r-first", args[0]))', [sky, sea]);
    assert.equal((await page('rs.snapshot()')).chooserMode, 'send');
    assert.equal((await page('rs.snapshot()')).lastOptionTestId, 'chat-agent-project-option-none');
    // Typing a project name dismisses the send chooser automatically (design 3.3).
    await page('(window.routeApi.input.value = "하늘테크 납기 알려 줘", window.routeApi.input.dispatchEvent(new Event("input")))');
    assert.deepEqual(await page('rs.snapshot()'), { bar: '하늘테크 제어반 일로 보내요', hasChange: true, chooserMode: null, options: [], lastOptionTestId: null });
    // Re-open send chooser and click an option -> focuses composer before calling onPickSend!
    await page('(window.routeApi.input.value = "납기 알려 줘", window.routeApi.input.dispatchEvent(new Event("input")), window.inside("openAgentProjectSendChooser")("r-first", args[0]))', [sky, sea]);
    await page('document.querySelector("[data-testid=chat-agent-project-option][data-project-id=p-sea]").click()');
    assert.deepEqual(await page('window.routePicks'), [{ kind: 'project', projectId: 'p-sea' }]);
    assert.equal(await page('document.activeElement === window.routeApi.input'), true, 'picking from send chooser returns focus to composer textarea');
  });
});

test('withdrawn project named in composer shows withdrawn banner with 바꾸기 and never silently routes to remaining project', async (t) => {
  const skyGone = project('p-sky', '하늘테크 제어반', { agents: [], withdrawn: [{ agentId: 'p-jian', withdrawnAt: NOW - 100 }] });
  const sea = project('p-sea', '바다산업 배선');
  await inComposerPage(t, [skyGone, sea], async (page) => {
    const seaRoom = room('r-sea', '지안 · 바다산업 배선', { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 5000 } });
    await page('rs.mount({ thread: args[0] })', seaRoom);
    await page('(window.routeApi.input.value = "하늘테크 제어반 견적서 수정해 줘", window.routeApi.input.dispatchEvent(new Event("input")))');
    const bar = await page('(() => { const b = document.querySelector("[data-testid=chat-agent-project-route]"); return { status: b?.dataset.status ?? null, text: b?.querySelector(".egd-codex-projects-send-text")?.textContent ?? null, hasChange: Boolean(b?.querySelector("[data-testid=chat-agent-project-change]")) }; })()');
    assert.equal(bar.status, 'withdrawn');
    assert.match(bar.text || '', /거둔 프로젝트.*하늘테크 제어반/);
    assert.equal(bar.hasChange, true);
    // The line says it once. A press that goes nowhere says under the composer only that; the whole sentence waits on the line and on the button.
    const said = await page(`(() => {
      const words = window.routeApi.input.value, why = window.inside('agentProjectRouteFor')(args[0], words).blockText, pressed = window.inside('agentProjectPressedText');
      return { why, title: document.querySelector('.egd-codex-projects-send-text').title, under: pressed(args[0], words, why), other: pressed(args[0], words, '답이 끝난 뒤 보낼 수 있습니다.'), plain: pressed(args[0], '설치비는?', '답이 끝난 뒤 보낼 수 있습니다.') };
    })()`, seaRoom);
    assert.match(said.why, /거둔 프로젝트\(하늘테크 제어반\)에는 새로 보낼 수 없습니다/);
    assert.equal(said.title, said.why);
    assert.equal(said.under, '아직 보낼 수 없습니다.');
    assert.deepEqual([said.other, said.plain], ['답이 끝난 뒤 보낼 수 있습니다.', '답이 끝난 뒤 보낼 수 있습니다.'], 'any other reason is said as it is');
    // Clicking 바꾸기 lets the user explicitly choose 바다산업 배선 or 프로젝트 없이.
    await page('document.querySelector("[data-testid=chat-agent-project-change]").click()');
    const snap = await page('rs.snapshot()');
    assert.equal(snap.chooserMode, 'change');
    assert.deepEqual(snap.options, ['바다산업 배선', '프로젝트 없이']);
  });
});

test('under the composer the reason of a press is short where the line above says it, also after the composer is drawn again', () => {
  const source = surfaceSource(), cut = (from, to) => { const at = source.indexOf(from); assert.ok(at > 0, from); return source.slice(at, source.indexOf(to, at)); };
  const LONG = '거둔 프로젝트(하늘테크 제어반)에는 새로 보낼 수 없습니다.', SHORT = '아직 보낼 수 없습니다.';
  const run = (title, pressedText) => {
    const blockedSend = { textContent: '' }, body = {}, input = { value: '견적 고쳐 줘' }, sendButton = { title, disabled: true }, thread = { id: 'r-sky' }, state = { isRunBusy: () => false };
    new Function('input', 'sendButton', 'blockedSend', 'body', 'run', 'activeThread', 'ChatState', 'resizeComposer', 'agentProjectPressedText',
      `${cut('            const sayWhyNotSent = () => {', "            input.addEventListener('keyup', (ev) => {")}; sayWhyNotSent();`)(input, sendButton, blockedSend, body, null, thread, state, () => {}, pressedText);
    const pressed = blockedSend.textContent, again = { textContent: '' };
    new Function('input', 'sendButton', 'blockedSend', 'body', 'run', 'activeThread', 'ChatState', 'agentProjectPressedText',
      cut("              const blocked = typeof body !== 'undefined' && body?._blockedSend;", '\n            };\n            choice.attach('))(input, sendButton, again, body, null, thread, state, pressedText);
    return [pressed, again.textContent];
  };
  assert.deepEqual(run(LONG, (thread, words, why) => (why === LONG ? SHORT : why)), [SHORT, SHORT]);
  assert.deepEqual(run('답이 끝난 뒤 보낼 수 있습니다.', (thread, words, why) => (why === LONG ? SHORT : why)), ['답이 끝난 뒤 보낼 수 있습니다.', '답이 끝난 뒤 보낼 수 있습니다.']);
  assert.deepEqual(run('답이 끝난 뒤 보낼 수 있습니다.', undefined), ['답이 끝난 뒤 보낼 수 있습니다.', '답이 끝난 뒤 보낼 수 있습니다.']);
});

test('switch off: the reason of a press is what it was', async (t) => {
  await inComposerPage(t, [project('p-sky', '하늘테크 제어반', { agents: [], withdrawn: [{ agentId: 'p-jian', withdrawnAt: NOW - 100 }] })], async (page) => {
    const th = room('r-off', '지안');
    await page('rs.mount({ thread: args[0], projectsOn: false })', th);
    const why = '거둔 프로젝트(하늘테크 제어반)에는 새로 보낼 수 없습니다. 프로젝트 맡기기에서 다시 맡기거나 다른 프로젝트를 골라 주세요.';
    assert.equal(await page('window.inside("agentProjectPressedText")(args[0], "하늘테크 제어반 견적", args[1])', th, why), why);
  });
});

test('Korean IME composition stability: text and textarea geometry never change while composing', async (t) => {
  const sea = project('p-sea', '바다산업 배선');
  const sky = project('p-sky', '하늘테크 제어반');
  await inComposerPage(t, [sky, sea], async (page) => {
    const firstRoom = room('r-ime', '지안');
    await page('rs.mount({ thread: args[0] })', firstRoom);
    await page('window.routeApi.route.paint("")');

    const before = await page('({ top: window.routeApi.input.getBoundingClientRect().top, height: window.routeApi.input.getBoundingClientRect().height })');
    const during = await page(`(() => {
      const input = window.routeApi.input;
      input.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
      input.value = '바다산업';
      input.dispatchEvent(new InputEvent('input', { isComposing: true, data: '업' }));
      const box = input.getBoundingClientRect();
      return { value: input.value, top: box.top, height: box.height, bar: rs.snapshot().bar };
    })()`);
    assert.equal(during.value, '바다산업', 'text untouched during composition');
    assert.equal(during.bar, null, 'banner must not appear during composition');
    assert.ok(Math.abs(during.top - before.top) < 0.5 && Math.abs(during.height - before.height) < 0.5, 'textarea must not shift during composition');

    // After compositionend, banner appears cleanly and text stays intact.
    const after = await page(`(() => {
      const input = window.routeApi.input;
      input.dispatchEvent(new CompositionEvent('compositionend', { data: '바다산업' }));
      return { value: input.value, snap: rs.snapshot() };
    })()`);
    assert.equal(after.value, '바다산업');
    assert.equal(after.snap.bar, '바다산업 배선 일로 보내요');
  });
});

test('nothing is clipped and every button is >= 24x24px at widths 320 and 420, in both light and dark themes', async (t) => {
  const long = '하늘테크산업개발 2026년 상반기 제어반 교체 공사와 전기 안전 점검';
  const projects = [
    project('p-long', long, { name: 'haneultech-2026-control-panel-replacement' }),
    project('p-dec', '12월 마감', { name: undefined, displayPath: undefined }),
    project('p-sea', '바다산업 배선'),
  ];
  await inComposerPage(t, projects, async (page) => {
    const th = room('r-fit', '지안');
    for (const dark of [false, true]) {
      for (const width of [320, 420]) {
        await page('window.inside("clearAgentProjectRouteDraft")("r-fit")');
        await page('rs.mount({ thread: args[0], width: args[1], dark: args[2] })', th, width, dark);
        await page('(window.routeApi.input.value = args[0], window.routeApi.input.dispatchEvent(new Event("input")))', long);
        await page('document.querySelector("[data-testid=chat-agent-project-change]").click()');
        const bad = await page(`(() => {
          const out = [];
          const parts = [
            document.querySelector('[data-testid="chat-agent-project-route"]'),
            document.querySelector('[data-testid="chat-agent-project-chooser"]'),
          ];
          for (const part of parts) {
            if (!part) { out.push(['missing']); continue; }
            const box = part.getBoundingClientRect();
            for (const node of part.querySelectorAll('button, p, span')) {
              const at = node.getBoundingClientRect();
              if (!at.width) continue;
              if (at.left < box.left - 1 || at.right > box.right + 1 || (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline')) {
                out.push(['clip', node.className, node.textContent]);
              }
              if (node.matches('button') && (at.width < 24 || at.height < 24)) {
                out.push(['small', node.className, node.textContent, at.width, at.height]);
              }
            }
          }
          return out;
        })()`);
        assert.deepEqual(bad, [], `width=${width} dark=${dark}`);
      }
    }
  });
});

test("'폴더 없음' tells one project from another in both choosers, and is not said where no project has a folder", () => {
  const el = (tag, props, ...kids) => ({ tag, ...props, kids: kids.flat().filter(Boolean) });
  const all = node => (node?.kids ? [node, ...node.kids.flatMap(all)] : []), words = node => (typeof node === 'string' ? node : node.kids.map(words).join(''));
  const sky = project('p-sky', '하늘테크 제어반'), sea = project('p-sea', '바다산업 배선', { name: 'bada-2026' });
  const dec = project('p-dec', '12월 마감', { name: undefined, displayPath: undefined }), tax = project('p-tax', '세금 자료', { name: undefined, displayPath: undefined });
  for (const [draw, option] of [[projectRouteChooser, 'chat-agent-project-option'], [replyProjectReaskMenu, 'chat-reply-project-option']]) {
    const notes = (...candidates) => all(draw({ el }, { candidates, allProjects: [sky, sea, dec, tax], onPick() {}, onClose() {} }))
      .filter(node => node.data?.testid === option).map(row => all(row).filter(node => node.class === 'egd-codex-projects-pick-meta').map(words).join());
    assert.deepEqual(notes(dec, tax), ['', '']);
    assert.deepEqual(notes(dec), ['']);
    assert.deepEqual(notes(sky, dec, sea, tax), ['', '폴더 없음', 'bada-2026', '폴더 없음']);
    assert.deepEqual(notes(sky, sea), ['', 'bada-2026']);
  }
});

test('the keyboard ring stands whole around every row of the chooser, in a short list and in one that scrolls', async (t) => {
  const some = count => Array.from({ length: count }, (_, at) => project(`p-${at}`, `현장 ${at + 1}호`));
  for (const count of [2, 12]) {
    await inComposerPage(t, some(count), async (page) => {
      await page('rs.mount({ thread: args[0], width: 320 })', room('r-ring', '지안'));
      await page('window.inside("openAgentProjectSendChooser")("r-ring", args[0])', some(count));
      assert.equal(await page('(() => { const list = document.querySelector(".egd-codex-projects-pick-list"); return list.scrollHeight > list.clientHeight; })()'), count > 2);
      assert.deepEqual(await page(ringsCut('chat-agent-project-chooser')), [], `${count} projects`);
    });
  }
});

test('route modules avoid browser globals and CSS uses :has inside the agent-projects block', () => {
  for (const file of ['EGDeskAgentProjectRoute.sys.mjs', 'EGDeskAgentProjectRouteView.sys.mjs']) {
    assert.doesNotMatch(
      read(`../overlay/resources/${file}`).replace(/\/\/.*|\/\*[^]*?\*\//g, ''),
      /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch)\b/,
      file,
    );
  }
  const css = read('../overlay/CSS/eg-desk-surface.uc.css');
  const from = css.indexOf('/* ---- projects entrusted to an Agent');
  const to = css.indexOf('/* ---- the list of conversations as people');
  const block = css.slice(from, to);
  assert.match(block, /:root\.egd-design-virtual \.egd-codex-footer:has\(> \.egd-codex-projects-pick\)/);
});
