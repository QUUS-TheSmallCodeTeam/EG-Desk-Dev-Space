// Projects entrusted to an Agent, drawn by the production source: the line under its name, the window, the row in the list and the faces beside the name of a Board.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { openListPage, surfaceSource } from './egdesk-agent-chat-list.support.mjs';
import { setUpProjects } from './egdesk-agent-projects.support.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const NOW = Date.now();
const room = (id, title, agentProfileId, more = {}) => ({ id, type: 'dm', title, participants: ['나', 'Codex'], participantRoles: {}, profileEnabled: !!agentProfileId, agentProfileId, updatedAt: NOW - 1000, createdAt: NOW - 1000, unreadCount: 0, pinned: false,
  messages: [{ id: `${id}-1`, role: 'assistant', content: '정리했습니다.', createdAt: NOW - 5000 }], ...more });
const agent = (id, name, role, more = {}) => ({ id, name, role, lifecycle: 'active', origin: 'user', activeRevision: 1, headRevision: 1, avatar: null, ...more });
const profiles = [agent('p-jian', '지안', '견적·발주'), agent('p-doyun', '도윤', '현장 일정'), agent('p-old', '서연', '경리', { lifecycle: 'archived' })];
const threads = [room('a', '바다산업 견적', 'p-jian'), room('d', '설치 날짜', 'p-doyun'), room('x', '평수', null), room('o', '11월 마감', 'p-old')];
const project = (projectId, title, more = {}) => ({ projectId, title, name: title, displayPath: `/일/${title}`, boardIds: ['b1'], roomIds: [], agents: [], withdrawn: [], ...more });
const some = () => [project('sky', '하늘테크 제어반', { agents: [{ agentId: 'p-doyun', entrustedAt: 5 }] }), project('sea', '바다산업 배선', { name: 'bada-2026', boardIds: ['b2'] }), project('talk', '선반 단가', { boardIds: [], roomIds: ['a'] })];
const input = { on: true, threads, profiles };

async function inPage(t, projects, run, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-agent-projects-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try {
    return await withHeadlessGecko(async (session) => {
      await openListPage(session, dir, options);
      await session.call(setUpProjects, projects);
      const page = (code, ...args) => session.call(new Function('...args', `const screen = window.projectScreen; return (async () => (${code}))();`), ...args);
      await run(page, session);
      return true;
    }, { prefix: 'egdesk-agent-projects-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return false; }
    throw error;
  }
}
const show = (page, more = {}) => page('(await screen.show(args[0]), screen.now())', { ...input, ...more });
const press = (page, words) => page('screen.press(args[0])', words);
const asked = page => page('screen.asked()');

test('the switch: the bridge lists it only while both are on, and without it nothing of this is drawn or asked for', async (t) => {
  const surface = surfaceSource(), bridge = read('../helper/codex-bridge-server.mjs');
  assert.match(bridge, /EGDESK_AGENT_PROJECTS/);
  assert.match(surface, /function agentProjectsOn\(\) \{ return agentListOn\(\) && state\.codex\?\.agentProjectsUi === true; \}/);
  await inPage(t, some(), async (page) => {
    const html = "document.getElementById('body').innerHTML.replace(/<svg[^]*?<\\/svg>/g, '')";
    for (const off of [{ on: true, projects: false }, { on: false }]) {
      const now = await show(page, { ...off, talk: 'a', menu: { threadId: 'a', left: 40, top: 40 } });
      assert.deepEqual([now, await page(`/egd-codex-projects|agent-projects|프로젝트 맡기기|맡은 프로젝트/.test(${html})`)], [{ line: null, window: null }, false]);
    }
  });
});

test('under the name: the way to entrust, then what was; the window is where it is done, with one press', async (t) => {
  await inPage(t, some(), async (page) => {
    assert.equal((await show(page, { talk: 'a' })).line, '프로젝트 맡기기');
    const from = await page("document.querySelector('.egd-codex-agent-projects-open').getBoundingClientRect().left");
    const open = await press(page, '프로젝트 맡기기');
    assert.deepEqual(await page('[projectAnchor.left, projectAnchor.wide, projectAnchor.card]'), [from, 312, 'card-1'], 'it begins where its line begins, though the line was drawn anew');
    assert.deepEqual(open.window.rows, []);
    assert.deepEqual(open.window.add, ['+|선반 단가', '+|바다산업 배선|bada-2026', '+|하늘테크 제어반'], 'the folder its talk works in is first');
    const after = await press(page, '바다산업 배선 · bada-2026 · 프로젝트 맡기기');
    assert.deepEqual([after.line, after.window.rows, after.window.add.length, after.window.said], ['바다산업 배선', ['바다산업 배선|bada-2026|거두기'], 2, '맡겼습니다: 바다산업 배선']);
    assert.deepEqual(await asked(page), [['entrust', { agentId: 'p-jian', projectId: 'sea' }]]);
    assert.deepEqual(await page("[...document.querySelectorAll('.egd-codex-conversation-pane .egd-codex-projects h4')].map(head => head.firstChild.textContent)"), ['지안에게 맡긴 프로젝트', '지안에게 맡길 프로젝트']);
    assert.equal((await press(page, '하늘테크 제어반 · 프로젝트 맡기기')).line, '바다산업 배선, 하늘테크 제어반');
    const back = await press(page, '바다산업 배선 거두기');
    assert.deepEqual([back.line, back.window.said, back.window.add], ['하늘테크 제어반', '거뒀습니다: 바다산업 배선. 나눈 이야기와 파일은 그대로 있습니다.', ['+|선반 단가', '+|바다산업 배선|bada-2026']]);
    assert.equal(await page("(document.querySelector('.egd-codex-agent-projects-open').click(), screen.rest().then(() => screen.now().window))"), null, 'the line shuts what it opened');
    // Another Agent has its own; the one put away can only give back; a talk without an Agent has none of it.
    assert.equal((await show(page, { talk: 'd' })).line, '하늘테크 제어반');
    assert.deepEqual([(await show(page, { talk: 'o' })).line, (await show(page, { talk: 'x' })).line], [null, null]);
  });
});

test('a new one: a folder brings its name, a name alone is enough, and a folder is joined to it later', async (t) => {
  await inPage(t, [], async (page) => {
    await show(page, { talk: 'a' });
    await press(page, '프로젝트 맡기기');
    const before = await page("document.querySelector('.egd-codex-projects-note').textContent");
    await page("screen.folder('하늘테크 선반')");
    const picked = await press(page, '폴더 선택');
    assert.equal(picked.window.field, '하늘테크 선반');
    assert.equal(before, '폴더 없이 이름만 적어도 됩니다. 그때는 이야기하고 붙이신 자료를 읽는 일까지입니다.', 'folderless limit is enforced in the bridge runtime');
    assert.deepEqual(await page("window.calls.filter(call => call[0] === 'pick')"), [['pick', '지안에게 맡길 프로젝트 폴더']]);
    await page("screen.type('선반 단가')");
    const go = "document.querySelector('.egd-codex-projects-go').click()";
    await page(`(${go}, screen.rest())`);
    assert.deepEqual(await asked(page), [['folder', { title: '선반 단가' }]]);
    await page("screen.type('12월 마감')");
    await page("(document.querySelector('[data-focus-key=\"projects-new\"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 })), screen.rest())");
    assert.deepEqual(await asked(page), [], 'the last letter is still being made');
    await page("(document.querySelector('[data-focus-key=\"projects-new\"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })), screen.rest())");
    assert.deepEqual(await asked(page), [['entrust', { agentId: 'p-jian', title: '12월 마감' }]]);
    assert.deepEqual((await page('screen.now()')).window.rows, ['선반 단가|하늘테크 선반|거두기', '12월 마감|폴더 선택|거두기|폴더 없음']);
    await page("screen.folder('12월')");
    const joined = await press(page, '12월 마감 폴더 선택');
    assert.deepEqual([await asked(page), joined.window.rows[1], joined.window.said], [[['folder', { projectId: 'new-3' }]], '12월 마감|12월|거두기', '폴더를 이었습니다: 12월 마감']);
    assert.equal((await page(`(${go}, screen.rest().then(() => screen.now()))`)).window.said, '프로젝트 이름을 적거나 폴더를 선택해 주세요.');
  });
});

test('one that was put away only gives back: the window stays when the last one goes, says so, and offers nothing but what was just taken back', async (t) => {
  const hers = at => ({ agents: [{ agentId: 'p-old', entrustedAt: at }] });
  await inPage(t, [project('sky', '하늘테크 제어반', hers(1)), project('end', '11월 마감', { ...hers(2), name: undefined, displayPath: undefined }), project('sea', '바다산업 배선')], async (page) => {
    const parts = "[...document.querySelectorAll('.egd-codex-projects h4, .egd-codex-projects-new, .egd-codex-projects-field')].map(part => part.firstChild.textContent)";
    assert.equal((await show(page, { talk: 'o' })).line, '하늘테크 제어반, 11월 마감');
    const open = await page("(document.querySelector('.egd-codex-agent-projects-open').click(), screen.rest().then(() => screen.now().window))");
    assert.deepEqual([open.rows, open.add, open.field], [['하늘테크 제어반|거두기', '11월 마감|폴더 선택|거두기|폴더 없음'], [], null]);
    assert.equal((await page(parts)).length, 1, 'nothing new can be entrusted to it');
    const first = await press(page, '하늘테크 제어반 거두기');
    assert.deepEqual([first.window.rows.length, first.window.add, first.window.said], [1, ['+|하늘테크 제어반'], '거뒀습니다: 하늘테크 제어반. 나눈 이야기와 파일은 그대로 있습니다.']);
    const last = await press(page, '11월 마감 거두기');
    assert.deepEqual([last.line, last.window.rows, last.window.add, last.window.said], [null, [], ['+|11월 마감', '+|하늘테크 제어반'], '거뒀습니다: 11월 마감. 나눈 이야기와 파일은 그대로 있습니다.']);
    const back = await press(page, '11월 마감 · 프로젝트 맡기기');
    assert.deepEqual([back.line, back.window.rows.length], ['11월 마감', 1], 'pressed by mistake, it is given again');
    // The ⋯ of its row says what is there; once it has nothing there is no such line.
    assert.deepEqual([(await show(page, { talk: null, menu: { threadId: 'o', left: 40, top: 40 } })).window, await page("inside('agentProjectsMenuItem')(inside('state').codex.threads.find(item => item.id === 'o')).textContent")], [null, '맡긴 프로젝트']);
  });
});

test('with the keys: a step does not take them away, and when what they stood on is gone they go on from the window', async (t) => {
  await inPage(t, some(), async (page) => {
    await show(page, { talk: 'a' });
    await press(page, '프로젝트 맡기기');
    const on = "(document.activeElement.dataset?.focusKey || document.activeElement.dataset?.testid || document.activeElement.localName)";
    // As the chat does it: what has the same key has the keys again after the redraw.
    await page(`(() => { const bridge = window.inside('state').codexBridge, draw = bridge.redrawForRunProjectTalk; bridge.redrawForRunProjectTalk = () => { const key = document.activeElement.dataset?.focusKey; draw(); if (key) document.querySelector('[data-focus-key="' + key + '"]')?.focus(); }; })()`);
    await page("document.querySelector('.egd-codex-projects-go').focus()");
    await page("(document.querySelector('.egd-codex-projects-go').click(), screen.rest())");
    assert.equal(await page(on), 'projects-entrust');
    await page("document.querySelector('.egd-codex-projects-add').focus()");
    await page("(document.querySelector('.egd-codex-projects-add').click(), screen.rest())");
    assert.equal((await page('screen.now()')).window.rows.length, 1);
    assert.equal(await page(on), 'chat-agent-projects-window');
    // A press on a name writes it anew: the keys are there with the whole name marked, and go back to the name.
    const name = (await page("document.querySelector('.egd-codex-projects-title').textContent"));
    await page("(document.querySelector('.egd-codex-projects-title').click(), screen.rest())");
    assert.deepEqual(await page("[document.activeElement.dataset.focusKey, document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]"), ['projects-rename', name, 0, name.length]);
    await page("screen.type('1월 단가', 'rename')");
    await page("(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })), screen.rest())");
    assert.deepEqual([(await asked(page)).at(-1)[0], await page("document.activeElement.textContent")], ['rename', '1월 단가선반 단가']);
  });
});

test('a project whose id has quotes and brackets in it gets the keys back on its own name', async (t) => {
  const mine = { agents: [{ agentId: 'p-jian', entrustedAt: 1 }] }, odd = '1"], [data-focus-key="projects-name-sea';
  await inPage(t, [project('sea', '바다산업 배선', mine), project(odd, '하늘테크 제어반', mine), project('c\\"]', '선반 단가', mine)], async (page) => {
    const keys = "[document.activeElement.dataset.focusKey, document.activeElement.firstChild?.textContent]";
    await show(page, { talk: 'a' });
    await page("(document.querySelector('.egd-codex-agent-projects-open').click(), screen.rest())");
    for (const [id, title] of [[odd, '하늘테크 제어반'], ['c\\"]', '선반 단가']]) {
      await press(page, `${title} 이름 변경`);
      assert.equal(await page('document.activeElement.value'), title);
      await press(page, '취소');
      assert.deepEqual(await page(keys), [`projects-name-${id}`, title]);
    }
  });
});

test('a folder that is gone is said on its own row only, with the way to pick it again', async (t) => {
  const mine = { agents: [{ agentId: 'p-jian', entrustedAt: 1 }] };
  await inPage(t, [project('a', '하늘테크 제어반', { ...mine, state: 'reconnect-required', reason: 'missing' }), project('b', '바다산업 배선', { ...mine, state: 'reconnect-required', reason: 'identity-changed' }), project('c', '선반 단가', mine)], async (page) => {
    await show(page, { talk: 'a' });
    const { window: { rows } } = await page("screen.press(document.querySelector('.egd-codex-agent-projects-open').getAttribute('aria-label'))");
    assert.deepEqual(rows, ['하늘테크 제어반|거두기|폴더를 찾을 수 없음|프로젝트 폴더를 다시 선택', '바다산업 배선|거두기|다른 폴더로 바뀌어 있음|프로젝트 폴더를 다시 선택', '선반 단가|거두기']);
  });
});

test('with work going on it is asked first, on the row itself', async (t) => {
  await inPage(t, [project('a', '하늘테크 제어반', { agents: [{ agentId: 'p-jian', entrustedAt: 1 }] })], async (page) => {
    await show(page, { talk: 'a', runs: [{ runId: 'r', conversationId: 'c-a', localThreadId: 'a', status: 'running' }], threads: threads.map(thread => ({ ...thread, conversationId: `c-${thread.id}` })) });
    await page("screen.busy(['a'])");
    await page("document.querySelector('.egd-codex-agent-projects-open').click()");
    await page('screen.rest()');
    const ask = await press(page, '하늘테크 제어반 거두기');
    assert.equal(ask.window.rows[0], '하늘테크 제어반|거두기|지금 하는 일이 있습니다|바다산업 견적 · 답변 작성 중|멈추고 거두기|끝내고 거두기|취소');
    assert.deepEqual(await asked(page), []);
    assert.equal((await press(page, '취소')).window.rows[0], '하늘테크 제어반|거두기');
    await press(page, '하늘테크 제어반 거두기');
    assert.equal((await press(page, '끝내고 거두기')).window.rows[0], '하늘테크 제어반|거두지 않기|일이 끝나면 거둡니다');
    assert.deepEqual(await asked(page), []);
    // The run ends: it goes by itself, through the same door every event of a talk comes in by.
    await page("(screen.busy([]), window.inside('state').noteChatAttention({ event: 'run.completed', runId: 'r', details: {} }, { runId: 'r', localThreadId: 'a' }), screen.rest())");
    assert.deepEqual([await asked(page), (await page('screen.now()')).line], [[['withdraw', { agentId: 'p-jian', projectId: 'a' }]], '프로젝트 맡기기']);
    await page("(document.getElementById('egd-attention-notice')?.remove(), screen.busy(['a']))");
    await press(page, '하늘테크 제어반 · 프로젝트 맡기기');
    await press(page, '하늘테크 제어반 거두기');
    assert.equal((await press(page, '멈추고 거두기')).window.rows[0], '하늘테크 제어반|거두지 않기|멈추는 대로 거둡니다');
    assert.deepEqual((await asked(page)).slice(1), [['stop', 'a']]);
  });
});

test('the list says what each was entrusted with, and the ⋯ of a row opens the same window there', async (t) => {
  await inPage(t, some(), async (page) => {
    await show(page);
    assert.deepEqual(await page("rows().map(row => [row.name, row.note])"), [['도윤', '맡은 프로젝트: 하늘테크 제어반'], ['지안', null], ['Codex', '단위 계산, 번역처럼 맡긴 일과 상관없는 물음']].sort((a, b) => ['지안', '도윤', 'Codex'].indexOf(a[0]) - ['지안', '도윤', 'Codex'].indexOf(b[0])));
    assert.match((await page('rows()'))[1].label, /맡은 프로젝트: 하늘테크 제어반/);
    await show(page, { menu: { threadId: 'd', left: 40, top: 40 } });
    assert.deepEqual(await page("[...document.querySelectorAll('.egd-codex-thread-menu button')].map(item => item.textContent)"), ['고정', '프로젝트 맡기기', 'Agent 설정 열기']);
    const open = await press(page, '프로젝트 맡기기');
    assert.deepEqual(open.window.rows, ['하늘테크 제어반|거두기']);
    await page('window.calls.length = 0');
    await page("document.querySelector('.egd-codex-projects-field').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    await page("document.querySelector('.egd-codex-projects-said').click()");
    assert.deepEqual(await page('window.calls'), [], 'what is typed or pressed in it does not open the talk of the row');
  });
});

test('looking for a project finds the Agent that has it, and its name stands in the row though many were entrusted', async (t) => {
  const mine = (agentId, entrustedAt) => ({ agents: [{ agentId, entrustedAt }] });
  const many = ['남양 창고', '동해 설비', '백두 전기', '서진 산업', '태광 물류'].map((name, at) => project(`m${at}`, name, mine('p-jian', at + 1)));
  await inPage(t, [...many, project('k', '태광 창고', mine('p-old', 1))], async (page) => {
    const found = async (query, on = true) => { await page('screen.show(args[0])', { ...input, query, projects: on }); return page("[rows().map(row => [row.name, row.note]), [...document.querySelectorAll('.egd-codex-thread-section-head')].map(head => head.textContent), document.querySelector('.egd-codex-thread-empty')?.textContent ?? null]"); };
    assert.deepEqual(await found('태광'), [[['지안', '맡은 프로젝트: 태광 물류, 남양 창고, 동해 설비 외 2개'], ['서연', '맡은 프로젝트: 태광 창고']], ['보관함'], null]);
    assert.deepEqual((await found('동해'))[0], [['지안', '맡은 프로젝트: 동해 설비, 남양 창고, 백두 전기 외 2개']]);
    assert.deepEqual((await found('지안'))[0][0], ['지안', '맡은 프로젝트: 남양 창고, 동해 설비, 백두 전기 외 2개']);
    assert.deepEqual(await found('한라 정비'), [[], [], '검색 결과가 없습니다']);
    assert.deepEqual(await found('태광', false), [[], [], '검색 결과가 없습니다'], 'off: as it was');
  });
});

test('with many of them, whose they are is in view however far the list is read', async (t) => {
  const many = Array.from({ length: 14 }, (_, at) => project(`m${at}`, `일감 ${at}`, { agents: at < 11 ? [{ agentId: 'p-jian', entrustedAt: at }] : [] }));
  await inPage(t, many, async (page) => {
    await show(page, { talk: 'a' });
    await page("(document.querySelector('.egd-codex-agent-projects-open').click(), screen.rest())");
    const seen = await page(`(() => {
      const list = document.querySelector('.egd-codex-conversation-pane .egd-codex-projects-list'), box = list.getBoundingClientRect(), out = [];
      for (const at of [0, 120, 9999]) {
        list.scrollTop = at;
        const top = document.elementFromPoint(box.left + 20, box.top + 8), row = document.elementFromPoint(box.left + 20, box.top + 40);
        out.push([top.closest('h4')?.firstChild.textContent ?? top.className, !row.closest('h4'), getComputedStyle(top.closest('h4') || top).backgroundColor === getComputedStyle(list.parentNode).backgroundColor]);
      }
      return out;
    })()`);
    assert.deepEqual(seen.slice(0, 2), [['지안에게 맡긴 프로젝트', true, true], ['지안에게 맡긴 프로젝트', true, true]]);
    assert.match(seen[2][0], /^지안에게 맡[긴길] 프로젝트$/);
  });
});

test('beside the name of a Board: the faces of those who have its project; a press speaks to that Agent', async (t) => {
  await inPage(t, [project('sky', '하늘테크 제어반', { agents: [{ agentId: 'p-doyun', entrustedAt: 5 }, { agentId: 'p-jian', entrustedAt: 2 }, { agentId: 'p-old', entrustedAt: 1 }] })], async (page) => {
    await show(page);
    const faces = (source, on = true) => page(`(() => { give({ boardAgents: id => window.inside('codexAgentProfileChoices')().find(item => item.id === id) }); window.inside('state').codex.agentProjectsUi = args[1];
      const region = window.region ||= (() => { const node = document.createElement('section'); node.innerHTML = '<div class="egd-board-region-head"><button class="egd-board-region-title">하늘테크 제어반</button><button class="egd-board-region-menu-button"></button></div>'; document.body.append(node); return node; })();
      give({ boardAgentsOn: () => true });
      window.inside('syncBoardRegionEntrusted')(region, { boardId: 'b1', source: args[0] });
      return [...region.querySelector('.egd-board-region-head').children].map(node => node.className === 'egd-board-region-entrusted' ? [...node.children].map(face => [face.title, face.getBoundingClientRect().width >= 24, face.getBoundingClientRect().height >= 24]) : node.className); })()`, source, on);
    assert.deepEqual(await faces({ agenda: {} }), ['egd-board-region-title', [['지안에게 말하기', true, true], ['도윤에게 말하기', true, true]], 'egd-board-region-menu-button']);
    await page("(window.calls.length = 0, region.querySelector('.egd-board-region-entrusted-face').click())");
    assert.deepEqual(await page('window.calls'), [['open talk', 'a']]);
    assert.deepEqual((await faces({ agenda: { agents: [{ profileId: 'p-jian', scope: 'board' }] } }))[1], [['도윤에게 말하기', true, true]], 'one that stands on the Board is there already');
    assert.deepEqual(await faces({ agenda: {} }, false), ['egd-board-region-title', 'egd-board-region-menu-button']);
  });
});

test('nothing is cut and everything can be pressed, narrow and wide, light and dark', async (t) => {
  const mine = { agents: [{ agentId: 'p-jian', entrustedAt: 1 }] }, long = '하늘테크산업개발 2026년 상반기 제어반 교체 공사와 전기 안전 점검';
  await inPage(t, [project('a', long, { ...mine, name: 'haneultech-2026-control-panel-replacement', state: 'reconnect-required', reason: 'missing' }), project('b', '12월 마감', { ...mine, name: undefined, displayPath: undefined }), project('c', long, {}), project('d', '선반')], async (page) => {
    for (const width of [320, 420]) {
      await show(page, { talk: 'a', width });
      await page("document.querySelector('.egd-codex-agent-projects-open').click()");
      await page('screen.rest()');
      const bad = await page(`(() => {
        const pane = document.querySelector('.egd-codex-projects'), out = [];
        Object.assign(pane.style, { width: args[0] - 16 + 'px', minWidth: '0', maxWidth: 'none' });
        const all = [document.querySelector('.egd-codex-agent-projects'), pane];
        for (const part of all) {
          const box = part.getBoundingClientRect();
          for (const node of part.querySelectorAll('button, input, p, h4, span')) {
            const at = node.getBoundingClientRect();
            if (!at.width) continue;
            if (at.left < box.left - 1 || at.right > box.right + 1 || node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline') out.push([node.className, node.textContent]);
            if (node.matches('button, input') && (at.width < 24 || at.height < 24)) out.push(['small', node.className, node.textContent, at.width, at.height]);
          }
        }
        return out;
      })()`, width);
      assert.deepEqual(bad, [], `${width}`);
    }
  }, { width: 520, height: 900 });
});

test('the modules of the screen ask only for what a module of the app has: the chrome of the browser gives them no page to call on', () => {
  for (const file of ['EGDeskAgentProjects.sys.mjs', 'EGDeskAgentProjectsView.sys.mjs']) assert.doesNotMatch(read(`../overlay/resources/${file}`).replace(/\/\/.*|\/\*[^]*?\*\//g, ''), /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch)\b/, file);
});

test('the styles touch nothing that is drawn without it', () => {
  const css = read('../overlay/CSS/eg-desk-surface.uc.css'), from = css.indexOf('/* ---- projects entrusted to an Agent'), to = css.indexOf('/* ---- the list of conversations as people'), rules = css.slice(from, to).replace(/\/\*[^]*?\*\//g, '');
  assert.ok(from > css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN') && to > from && css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */') > to);
  const selectors = [...rules.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map(match => match[1]);
  assert.ok(selectors.length > 40);
  for (const selector of selectors) assert.match(selector, /^:root\.egd-design-virtual .*(?:egd-codex-agent-projects|egd-codex-projects|egd-board-region-entrusted)/, selector);
  const surface = surfaceSource();
  for (const guarded of ["typeof agentProjectsLine === 'function' ? agentProjectsLine(activeThread)", "typeof agentProjectsMenuItem === 'function' ? agentProjectsMenuItem(thread)", "typeof syncBoardRegionEntrusted === 'function') syncBoardRegionEntrusted(region, projection)"]) assert.ok(surface.includes(guarded), guarded);
});
