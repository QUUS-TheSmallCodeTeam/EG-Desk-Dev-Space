// The list of conversations drawn by the production source: off, it is the list it always was, to the letter; on, a row is an Agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { headSource, openListPage, pressTalkName, surfaceSource } from './egdesk-agent-chat-list.support.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const NOW = Date.now(), MINUTE = 60000;
const room = (id, title, minutes, words, more = {}) => ({ id, type: 'dm', title, participants: ['나', 'Codex'], participantRoles: {}, profileEnabled: !!more.agentProfileId, agentProfileId: null, updatedAt: NOW - minutes * MINUTE, createdAt: NOW - minutes * MINUTE,
  unreadCount: 0, pinned: false, messages: words ? [{ id: `${id}-1`, role: 'assistant', content: words, createdAt: NOW - minutes * MINUTE - 5000 }] : [], ...more });
const agent = (id, name, role, more = {}) => ({ id, name, role, lifecycle: 'active', origin: 'user', activeRevision: 1, headRevision: 1, avatar: null, ...more });
const jian = agent('p-jian', '지안', '견적·발주'), doyun = agent('p-doyun', '도윤', '현장 일정');
const asks = (threadId, approval = {}) => ({ runId: `run-${threadId}`, conversationId: `c-${threadId}`, localThreadId: threadId, status: 'running', pendingApprovals: [{ approvalId: `ask-${threadId}`, status: 'pending', ...approval }] });

/** One page for the whole test; draw(input, act): draws the list and returns what act(rail) says of it. */
async function inPage(t, run, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-agent-list-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try {
    return await withHeadlessGecko(async (session) => {
      await openListPage(session, dir, options);
      await run((input, act = 'rows()') => session.call(new Function('input', `const rail = window.drawList(input), calls = window.calls; calls.length = 0; return (${act});`), input), session);
      return true;
    }, { prefix: 'egdesk-agent-list-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return false; }
    throw error;
  }
}
const seen = (rows, ...keys) => rows.map(row => keys.map(key => row[key]));

test('with the switch off the list is the one it was, to the letter', async (t) => {
  // Drawn by the source before the switch was added (f9954edd8). A change meant for the list everyone sees is written here too.
  const was = JSON.parse(read('./egdesk-agent-chat-list.off.json')).map(lines => lines.join(''));
  const threads = [room('a', 'Codex', 9000, '', { pinned: true }), room('b', '바다산업 견적', 5, '바다산업이 130만 원 싸요.', { agentProfileId: 'p-jian', unreadCount: 2 }), room('c', '11월 발주', 90, '표로 정리했습니다.', { agentProfileId: 'p-jian' }),
    room('g', '하늘테크 제어반', 1500, '설치는 1월 8일 오전이에요.', { type: 'group', participants: ['나', 'Codex', '지안'], participantAgents: { 지안: { profileId: 'p-jian' } } })];
  const drawings = [{ threads, profiles: [jian], runs: [asks('c')], active: 'b' }, { threads, profiles: [jian], query: '견적' }, { threads, profiles: [jian], mode: 'hud' }];
  await inPage(t, async (draw) => {
    for (const [index, input] of drawings.entries()) {
      const html = await draw(input, "rail.outerHTML.replace(/<svg[^]*?<\\/svg>/g, '<svg>')");
      assert.equal(html.replaceAll('><', '>\n<'), was[index].replaceAll('><', '>\n<'));
    }
  });
  // The styles of the new list touch nothing that is drawn without it.
  const css = read('../overlay/CSS/eg-desk-surface.uc.css'), from = css.indexOf('/* ---- the list of conversations as people'), to = css.indexOf('/* ---- what an answer was given from', from), rules = css.slice(from, to).replace(/\/\*[^]*?\*\//g, '');
  const selectors = [...rules.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map(match => match[1]);
  assert.ok(from > 0 && to > from && css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */') > to && selectors.length > 10);
  for (const selector of selectors) assert.match(selector, /^:root\.egd-design-virtual[^,]*\.egd-codex-(?:people|person|agent-intro|past)/, selector);
  assert.doesNotMatch(was.join(''), /egd-codex-(?:people|person|agent-intro|past)/);
});

test('the new conversation button fits one line below a short HUD list and stays a plus in a long list header', async t => {
  const threads = Array.from({ length: 9 }, (_, i) => room('r' + i, '대화 ' + i, i, '견적'));
  await inPage(t, async draw => {
    const button = `(() => {
      rail.style.width = '220px';
      const add = rail.querySelector('.egd-codex-thread-home-new'), label = add.querySelector('.egd-codex-thread-home-new-words');
      const text = document.createRange(); text.selectNodeContents(label);
      const lines = new Set([...text.getClientRects()].map(rect => Math.round(rect.top))).size;
      return [add.parentElement === rail ? 'rail' : add.parentElement.className, add.getAttribute('aria-label'), lines,
        label.scrollWidth <= label.clientWidth + 1 && add.getBoundingClientRect().right <= rail.getBoundingClientRect().right + 1];
    })()`;
    assert.deepEqual(await draw({ mode: 'hud', threads: threads.slice(0, 8) }, button), ['rail', '새 대화', 1, true]);
    assert.deepEqual(await draw({ mode: 'hud', threads }, button), ['egd-codex-thread-home-title-row', '새 대화', 0, true]);
    assert.deepEqual(await draw({ mode: 'canvas', threads: threads.slice(0, 4) }, button), ['egd-codex-thread-home-foot', '새 대화', 1, true]);
  });
});

test('the switch: the bridge lists it only when asked to, and the screen reads nothing else', () => {
  const surface = surfaceSource(), bridge = read('../helper/codex-bridge-server.mjs');
  assert.match(bridge, /process\.env\.EGDESK_AGENT_CHAT_LIST === 'on' \? \{ agentChatList: true \}/);
  assert.match(read('../helper/egdesk-real-engine-check.mjs'), /'EGDESK_AGENT_CHAT_LIST',/);
  assert.match(surface, /function agentListOn\(\) \{ return state\.codex\?\.agentListUi === true; \}/);
  assert.equal(surface.match(/bridgeAgentListField\(bridgeState\) : \{\}/g).length, 2);
});

test('a row is an Agent: its face, name, what it does and the last words; three rooms are one row and their unread counts one number', async (t) => {
  const threads = [room('codex', '평수', 9, '약 40평입니다.'), room('a', 'Codex 2', 60, '표로 정리했습니다.', { agentProfileId: 'p-jian', unreadCount: 2 }), room('b', '바다산업 견적', 5, '바다산업이 130만 원 싸요.', { agentProfileId: 'p-jian', unreadCount: 1 }),
    room('c', 'Codex 3', 600, '옛 이야기', { agentProfileId: 'p-jian' }), room('d', 'Codex 4', 30, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun' }),
    room('g', '하늘테크 제어반', 1500, '설치 일정', { type: 'group', participants: ['나', '지안', '도윤'], participantAgents: { 지안: { profileId: 'p-jian' }, 도윤: { profileId: 'p-doyun' } } })];
  await inPage(t, async (draw) => {
    const input = { on: true, threads, profiles: [jian, doyun] };
    const rows = await draw(input);
    assert.deepEqual(seen(rows, 'room', 'name', 'role', 'words', 'unread'), [['room-b', '지안', '견적·발주', '바다산업이 130만 원 싸요.', '3'], ['room-d', '도윤', '현장 일정', '1월 8일 오전이에요.', null],
      ['room-codex', 'Codex', null, '약 40평입니다.', null], ['room-g', '하늘테크 제어반', '지안, 도윤', '설치 일정', null]]);
    assert.equal(rows[0].label, '지안 · 견적·발주 · 안 읽은 메시지 3개 · 바다산업이 130만 원 싸요.');
    assert.equal(await draw(input, "[...rail.querySelectorAll('.egd-codex-thread-section-head')].map(head => head.textContent).join('|')"), '바로 묻기|보드 대화그 보드의 여럿과 함께');
    // The row is the room it opens: pressed, or by Enter, that room opens as it always did.
    assert.deepEqual(await draw(input, "(rail.querySelector('.egd-codex-thread-item').click(), calls)"), [['choice', 'b'], ['selectThread', 'b']]);
    // Every face is seen, and nothing pushes a name out of its row.
    const faces = await draw(input, "[...rail.querySelectorAll('.egd-codex-person-face')].map(face => Math.round(face.getBoundingClientRect().width))");
    assert.deepEqual(faces, [32, 32, 32, 32]);
    assert.equal(await draw(input, "rail.querySelectorAll('.egd-board-agent-strip, .egd-codex-thread-filter-row').length"), 0);
    // The \u22ef of every row is big enough to press all over, and a row is as high with it as without.
    for (const mode of ['canvas', 'hud']) assert.deepEqual(await draw({ ...input, mode }, `[...rail.querySelectorAll('.egd-codex-thread-menu-trigger')].map(button => {
      const row = button.closest('.egd-codex-thread-item'), rest = row.offsetHeight; row.focus();
      const box = button.getBoundingClientRect(), corners = [[2, 12], [22, 12], [12, 2], [12, 22]].every(([x, y]) => button.contains(document.elementFromPoint(box.left + x, box.top + y)));
      return [box.width, box.height, corners, row.offsetHeight - rest];
    })`), Array(3).fill([24, 24, true, 0]), mode);
  });
});

test('looking for something finds the Agents called so, then the talks that hold the words', async (t) => {
  const threads = [room('a', '바다산업 견적', 60, '표로 정리했습니다.', { agentProfileId: 'p-jian' }), room('b', 'Codex 5', 5, '하늘테크 선반', { agentProfileId: 'p-jian' }), room('d', '설치 날짜', 30, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun' })];
  await inPage(t, async (draw) => {
    const find = async query => seen(await draw({ on: true, threads, profiles: [jian, doyun], query }), 'name', 'role');
    assert.deepEqual(await find('지안'), [['지안', '견적·발주']]);
    assert.deepEqual(await find('현장'), [['도윤', '현장 일정']]);
    assert.deepEqual(await find('견적'), [['지안', '견적·발주'], ['바다산업 견적', '지안']]);
    assert.deepEqual(await find('오전'), [['설치 날짜', '도윤']]);
    assert.equal(await draw({ on: true, threads, profiles: [jian], query: '없는 말' }, "rail.querySelector('.egd-codex-thread-empty').textContent"), '검색 결과가 없습니다');
    // Said long before the last words, or far into a long answer: the talk is found and its row shows where.
    const line = (id, role, content) => ({ id, role, content, createdAt: NOW });
    const deep = [{ ...threads[0], messages: [line('1', 'user', '견적 유효기간은?'), line('2', 'assistant', `${'조건을 하나씩 견주었습니다. '.repeat(9)}\n\n| 업체 | 유효**기간** |\n|---|---|\n| 바다산업 | 1월 20일 |`), line('3', 'user', '고마워')] }, threads[2],
      room('g', '하늘테크 제어반', 1500, '', { type: 'group', participants: ['나', '지안'], participantAgents: { 지안: { profileId: 'p-jian' } }, messages: [line('4', 'assistant', '안전율은 1.5입니다.'), line('5', 'assistant', '설치 일정')] })];
    const said = async (query, on = true) => seen(await draw({ on, threads: deep, profiles: [jian, doyun], query }), 'name', 'words');
    assert.deepEqual(await said('유효기간'), [['바다산업 견적', '…업체 · 유효기간 바다산업 · 1월 20일']]);
    assert.deepEqual(await said('견적 유효'), [['바다산업 견적', '나: 견적 유효기간은?']]);
    assert.deepEqual(await said('안전율'), [['하늘테크 제어반', '안전율은 1.5입니다.']]);
    assert.deepEqual(await said('안전율', false), [], 'with the switch off it looks where it always looked');
    // The row that is narrowest still shows the words looked for.
    assert.equal(await draw({ on: true, threads: deep, profiles: [jian, doyun], query: '1월 20일' }, `(() => {
      document.querySelector('.egd-chat-card').style.width = '320px';
      const last = rail.querySelector('.egd-codex-thread-preview'), text = last.firstChild, at = text.data.indexOf('1월 20일'), words = document.createRange(), row = last.getBoundingClientRect();
      words.setStart(text, at); words.setEnd(text, at + 6);
      const box = words.getBoundingClientRect();
      return at > 0 && box.right <= row.right && box.bottom <= row.bottom + 1;
    })()`), true);
  });
});

test('an Agent nobody has spoken to stands in the list, and what a press opens is a room only on the screen until something is written', async (t) => {
  const threads = [room('codex', 'Codex', 9000, '', { pinned: true }), room('a', 'Codex 2', 60, '표로 정리했습니다.', { agentProfileId: 'p-jian' })];
  await inPage(t, async (draw, session) => {
    const rows = await draw({ on: true, threads, profiles: [jian, doyun] });
    assert.deepEqual(seen(rows, 'name', 'role', 'words'), [['지안', '견적·발주', '표로 정리했습니다.'], ['도윤', '현장 일정', null], ['Codex', null, null]]);
    assert.equal(await session.eval("document.querySelectorAll('.egd-codex-thread-menu-trigger').length"), 1, 'nothing of a talk to manage before there is one');
    const told = await session.call(() => {
      const codex = window.inside('state.codex'), ids = () => codex.threads.map(thread => thread.agentProfileId || thread.id), out = {};
      const press = () => { calls.length = 0; [...document.querySelectorAll('.egd-codex-thread-item')].find(row => row.textContent.includes('도윤')).click(); return calls.at(-1); };
      const [name, id] = press();
      const seat = window.inside('seatAgentFirstRoom'), leaveOut = window.inside('leaveOutAgentFirstRooms');
      const saved = () => { const chat = { threads: codex.threads.map(thread => ({ ...thread })), threadDrafts: { ...codex.threadDrafts }, activeThreadId: id, hudView: 'conversation' }; leaveOut(chat); return [chat.threads.length, chat.activeThreadId === id, chat.hudView, id in chat.threadDrafts]; };
      out.pressed = [name, ids().length];
      seat(id); out.seated = ids(); const made = codex.threads.at(-1);
      out.room = [made.id === id, made.type, made.title, made.profileEnabled, made.messages.length, made.participants];
      codex.threadDrafts = { [id]: '' }; out.empty = saved();
      codex.threadDrafts = { [id]: '쓰다 만 말' }; out.written = saved();
      seat('a'); out.keptWithWords = ids().length;
      codex.threadDrafts = {}; seat('a'); out.left = ids();
      seat('nowhere'); out.unknown = ids().length;
      return out;
    });
    assert.deepEqual(told.pressed, ['selectThread', 2], 'the press asks for a room; the list itself makes none');
    assert.deepEqual(told.seated, ['codex', 'p-jian', 'p-doyun']);
    assert.deepEqual(told.room, [true, 'dm', 'Codex 3', true, 0, ['나', 'Codex']]);
    assert.deepEqual(told.empty, [2, false, 'list', false], 'empty, it is not saved, and the list is what is come back to');
    assert.deepEqual(told.written, [3, true, 'conversation', true], 'words not sent yet are kept');
    assert.deepEqual([told.keptWithWords, told.left, told.unknown], [3, ['codex', 'p-jian'], 2]);
  });
});

test('before the first words the screen shows who the Agent is: face, name, what it does, how it speaks', async (t) => {
  await inPage(t, async (draw, session) => {
    const thread = room('d', 'Codex 3', 1, '', { agentProfileId: 'p-doyun' });
    const intro = (detail, more = {}) => session.call((thread, detail, more) => {
      Object.assign(window.inside('state.codex'), { agentListUi: true, ...more });
      const node = window.inside('agentIntro')(thread, { agentProfileDetail: (id, revision) => (id === 'p-doyun' && revision === 1 ? detail : null) });
      return node && [node.getAttribute('aria-label'), node.querySelectorAll('.egd-profile-avatar').length, ...[...node.querySelectorAll('h3, p')].map(line => line.textContent)];
    }, thread, detail, more);
    await draw({ on: true, threads: [thread], profiles: [doyun] });
    assert.deepEqual(await intro({ status: 'ready', detail: { active: { body: { name: '도윤', role: '현장 일정', personality: { tone: 'warm', traits: ['꼼꼼함'] } } } } }), ['도윤 소개', 1, '도윤', '현장 일정', '말투 따뜻 · 꼼꼼함']);
    assert.deepEqual(await intro({ status: 'loading', detail: null }), ['도윤 소개', 1, '도윤', '현장 일정'], 'nothing is made up while its settings are read');
    assert.equal(await intro(null, { agentListUi: false }), null);
  });
  const surface = surfaceSource();
  assert.match(surface, /if \(typeof leaveOutAgentFirstRooms === 'function'\) leaveOutAgentFirstRooms\(snapshot\.chat\);/);
  assert.match(surface, /selectThread\(threadId, options = \{\}\) \{\n        if \(!threadId\) return;\n        if \(typeof seatAgentFirstRoom === 'function'\) seatAgentFirstRoom\(threadId\);/);
});

test('what is asked without an Agent is one row that says when to use it, with the new talk in it; the talks of several stand under it', async (t) => {
  const threads = [room('old', 'Codex', 9000, '약 40평입니다.', { pinned: true }), room('new', '영어로 바꾸기', 9, '이렇게 쓰시면 됩니다.'), room('a', 'Codex 2', 60, '표로 정리했습니다.', { agentProfileId: 'p-jian' }),
    room('g', '하늘테크 제어반', 1500, '설치 일정', { type: 'group', participants: ['나', '지안'], participantAgents: { 지안: { profileId: 'p-jian' } } })];
  await inPage(t, async (draw) => {
    const input = { on: true, threads, profiles: [jian] };
    assert.deepEqual(seen(await draw(input), 'room', 'name', 'words', 'note'), [['room-a', '지안', '표로 정리했습니다.', null], ['room-new', 'Codex', '이렇게 쓰시면 됩니다.', '단위 계산, 번역처럼 맡긴 일과 상관없는 물음'], ['room-g', '하늘테크 제어반', '설치 일정', null]]);
    const fresh = "rail.querySelector('[data-focus-key=\"room-new\"] .egd-codex-thread-home-new')";
    assert.deepEqual(await draw(input, `(${fresh}.click(), calls)`), [['createThread', 'dm']], 'the row it stands in is not pressed with it');
    assert.deepEqual(await draw(input, "[...rail.querySelectorAll('.egd-codex-person-new button, .egd-codex-people-create')].map(button => { const box = button.getBoundingClientRect(); return [button.textContent, box.width >= 24 && box.height >= 24]; })"),
      [['+새 대화', true], ['+Agent 만들기', true]]);
    assert.deepEqual(await draw(input, "[...rail.querySelectorAll('.egd-codex-thread-home-foot > button')].map(button => button.textContent)"), ['+Agent 만들기', '+여러 Agent와 함께 쓰는 대화']);
    assert.deepEqual(await draw(input, "[...rail.querySelectorAll('.egd-codex-people-create > *')].map(part => getComputedStyle(part).opacity)"), ['1', '1'], 'it is there without the hand over the card');
    // The panel without a foot has the same ways on, and finding something leaves them where they were.
    assert.deepEqual(await draw({ ...input, mode: 'hud' }, `[!!${fresh}, rail.lastElementChild.textContent]`), [true, '+Agent 만들기']);
    assert.deepEqual(await draw({ ...input, query: '정리' }, "[...rail.querySelectorAll('.egd-codex-thread-home-foot > button')].map(button => button.textContent)"), ['+새 대화']);
  });
});

test('with no Agent there is Codex and the way to make one, and nothing else', async (t) => {
  const example = agent('default-coder', 'Coder', '코드 작성', { origin: 'builtin' });
  await inPage(t, async (draw, session) => {
    const all = "[...rail.querySelectorAll('.egd-codex-thread-section-head, .egd-codex-thread-item, .egd-codex-thread-home-foot > button')].map(node => node.textContent)";
    const only = ['바로 묻기', 'CCodex단위 계산, 번역처럼 맡긴 일과 상관없는 물음+새 대화', '+Agent 만들기'];
    for (const threads of [[], [room('codex', 'Codex', 9000, '', { pinned: true })]]) assert.deepEqual(await draw({ on: true, threads }, all), only);
    const examples = await session.call(() => window.inside('CODEX_AGENT_PROFILE_DEFS').map(({ id, name, summary }) => ({ id, name, summary })));
    assert.deepEqual(await draw({ on: true, threads: [], profiles: examples.map(item => ({ ...example, ...item, role: item.summary })) }, all), only, 'the examples that came with the app are not Agents the person made');
    assert.equal((await draw({ on: true, threads: [], profiles: examples.map(item => ({ ...example, ...item, role: '우리 회사 견적' })) })).length, examples.length + 1, 'given work of their own, they are');
  });
  // The button opens the empty form; one being written in is not thrown away.
  const surface = surfaceSource(), steps = [];
  const openAgentCreate = new Function('spawnSettingsCard', 'keyboardIntoSettings', `${surface.match(/^  function openAgentCreate\([^]*?^  \}/m)[0]} return openAgentCreate;`)(
    options => { steps.push(options); return { _settingsCreateAgent: () => steps.push('form') }; }, () => steps.push('keys'));
  openAgentCreate({ detail: 0 });
  assert.deepEqual(steps, [{ tab: 'agents' }, 'form', 'keys']);
  const create = surface.slice(surface.indexOf('card._settingsCreateAgent = '), surface.indexOf('card._settingsOpenProfile = '));
  const opened = (mode, status) => { let forms = 0; const card = { _settingsShowTab() {} }; new Function('card', 'agents', 'bridge', 'startEdit', create)(card, { mode }, () => ({ profileCatalog: () => ({ status }) }), () => { forms += 1; }); card._settingsCreateAgent(); return forms; };
  assert.deepEqual([opened('list', 'ready'), opened('edit', 'ready'), opened('list', 'loading')], [1, 0, 0]);
});

test('the Agent that waits for an answer is first, and its row says in yellow what is asked', async (t) => {
  const threads = [room('a', '바다산업 견적', 60, '표로 정리했습니다.', { agentProfileId: 'p-jian' }), room('b', 'Codex 5', 5, '하늘테크 선반', { agentProfileId: 'p-jian' }), room('d', '설치 날짜', 30, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun', unreadCount: 1 }),
    room('g', '하늘테크 제어반', 1500, '설치 일정', { type: 'group', participants: ['나', '지안'], participantAgents: { 지안: { profileId: 'p-jian' } } })].map(thread => ({ ...thread, conversationId: `c-${thread.id}` }));
  const input = { on: true, threads, profiles: [jian, doyun] };
  await inPage(t, async (draw) => {
    const said = async runs => seen(await draw({ ...input, runs }), 'room', 'name', 'words');
    assert.deepEqual((await said([asks('a', { command: 'open 세금계산서' })]))[0], ['room-a', '지안', '승인 대기: open 세금계산서'], 'a press opens the talk it waits in');
    assert.equal((await said([asks('a', { kind: 'commandExecution', command: 'open 1월_급여표.xlsx', reason: '1월 급여표를 열어 서식을 확인해도 될까요?' })]))[0][2], '승인 대기: 1월 급여표를 열어 서식을 확인해도 될까요?', 'its own words come before the command');
    const line = "(() => { const waits = rail.querySelector('.egd-codex-person-waits'), row = waits.closest('.egd-codex-thread-item'), probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--egd-warning-ink)'; const yellow = getComputedStyle(probe).color; probe.remove(); return [getComputedStyle(waits).color === yellow, getComputedStyle(row.querySelector('.egd-codex-thread-title')).color === yellow, row.querySelector('.egd-codex-thread-title').getBoundingClientRect().bottom <= waits.getBoundingClientRect().top + 1]; })()";
    assert.deepEqual(await draw({ ...input, runs: [asks('a')] }, line), [true, false, true], 'it stands under the name and does not push it away');
    const question = { runId: 'run-b', conversationId: 'c-b', localThreadId: 'b', status: 'running', pendingUserInputs: [{ userInputId: 'q', status: 'pending', questions: [{ questionId: 'q1', question: '부가세를 넣을까요?' }] }] };
    assert.deepEqual((await said([question]))[0], ['room-b', '지안', '답변 대기: 부가세를 넣을까요?']);
    assert.deepEqual(await said([{ runId: 'run-a', conversationId: 'c-a', localThreadId: 'a', status: 'running' }]), [['room-d', '도윤', '1월 8일 오전이에요.'], ['room-b', '지안', '지난 대화에서 답변 작성 중 · 하늘테크 선반'], (await said([]))[2], ['room-g', '하늘테크 제어반', '설치 일정']]);
    // Which talk it works in is marked where the past talks are; one press opens it.
    const writes = { runId: 'run-a', conversationId: 'c-a', localThreadId: 'a', status: 'running' }, menu = { codex: { threadMenu: { threadId: 'b', left: 40, top: 40 } } };
    assert.deepEqual(await draw({ ...input, ...menu, runs: [writes] }, "[...rail.querySelectorAll('.egd-codex-past-talk')].map(line => [...line.children].slice(1).map(part => part.textContent))"), [['바다산업 견적', '답변 작성 중']]);
    assert.deepEqual((await said([{ ...writes, runId: 'run-b', conversationId: 'c-b', localThreadId: 'b' }]))[1], ['room-b', '지안', '답변 작성 중 · 하늘테크 선반']);
    assert.deepEqual((await said([asks('g', { command: '표 붙이기' })])).at(-1), ['room-g', '하늘테크 제어반', '승인 대기: 표 붙이기']);
  });
});

test('the notice over the Desk is called after the Agent that waits and says what it asks, and 보기 goes to the question in that talk; off, it is a press on the notice that goes there', async (t) => {
  const threads = [room('a', '12월 급여', 60, '정리했습니다.', { agentProfileId: 'p-jian' }), room('d', '설치 날짜', 30, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun' }), room('x', '평수', 9, '약 40평입니다.')].map(thread => ({ ...thread, conversationId: `c-${thread.id}` }));
  await inPage(t, async (draw, session) => {
    const walk = async (on) => {
      await draw({ on, threads, profiles: [jian, doyun] });
      return session.call((runs) => {
        const state = window.inside('state'), calls = window.calls, look = () => document.getElementById('egd-attention-notice'), said = () => look() && look().innerHTML;
        calls.length = 0;
        state.codex.revealMessage = null;
        for (const run of runs) state.noteChatAttention({ event: 'approval.required', runId: run.runId, details: {} }, run);
        const first = [said(), look().tabIndex, look().getAttribute('aria-label')], button = look().querySelector('button'), box = button?.getBoundingClientRect();
        const press = button || look(), size = box ? [box.width >= 24, box.height >= 24, box.right <= look().getBoundingClientRect().right] : null;
        press.click();
        const after = [said(), button ? look().querySelector('button') === button : null, structuredClone(state.codex.revealMessage || null)];
        look()?.click();
        const out = { first, size, after, calls: [...calls], left: !!look() };
        look()?.remove();
        return out;
      }, [asks('a'), asks('x'), asks('d', { command: 'open 세금계산서' })]);
    };
    const on = await walk(true), off = await walk(false);
    assert.equal(on.first[0], '<strong class="egd-attention-notice-agent">도윤</strong><span class="egd-attention-notice-line">승인 대기: open 세금계산서 외 2건</span><button type="button" class="egd-attention-notice-look">보기</button>');
    assert.deepEqual([on.first[1], on.first[2], on.size], [-1, '도윤: 승인 대기: open 세금계산서 외 2건 대화 열기', [true, true, true]]);
    assert.match(on.after[0], /agent">Codex<.*외 1건/, 'asked without an Agent, it is Codex; what else waits keeps its line');
    assert.deepEqual(on.after.slice(1), [true, { threadId: 'd', runId: 'run-d', asks: true }]);
    assert.deepEqual([on.calls, on.left], [[['open talk', 'd'], ['open talk', 'x']], true]);
    assert.deepEqual(off, { first: ['<strong class="egd-attention-notice-agent">Codex</strong><span class="egd-attention-notice-line">승인 대기: open 세금계산서 외 2건</span>', 0, 'Codex: 승인 대기: open 세금계산서 외 2건 대화 열기'], size: null,
      after: ['<strong class="egd-attention-notice-agent">Codex</strong><span class="egd-attention-notice-line">승인을 기다리고 있습니다. 외 1건</span>', null, { threadId: 'd', runId: 'run-d', asks: true }], calls: [['open talk', 'd'], ['open talk', 'x']], left: true });
    // A long question goes on in a second line, whole; a short one stays on the one it has.
    const shape = run => session.call((run) => {
      window.inside('state').noteChatAttention({ event: 'approval.required', runId: run.runId, details: {} }, run);
      const notice = document.getElementById('egd-attention-notice'), line = notice.querySelector('.egd-attention-notice-line'), words = document.createRange(), box = notice.getBoundingClientRect();
      words.selectNodeContents(line);
      const out = [new Set([...words.getClientRects()].map(rect => Math.round(rect.top))).size, line.scrollWidth <= line.clientWidth, box.left >= 0 && box.right <= innerWidth];
      window.inside('dismissAttentionNotice')();
      return out;
    }, run);
    assert.deepEqual(await shape(asks('d', { reason: '방문 견적을 부탁하는 메일을 하늘테크와 바다산업 두 곳에 함께 보내려고 합니다.' })), [2, true, true]);
    assert.deepEqual(await shape(asks('d', { reason: '메일을 보낼까요?' })), [1, true, true]);
    // It answers the hand: a press on it goes to the question.
    const under = async (x, y) => { await session.mouseMove(x, y); return session.call(() => { const notice = document.getElementById('egd-attention-notice'), box = notice.getBoundingClientRect(); return [getComputedStyle(notice).backgroundColor, box.left + box.width / 2, box.top + box.height / 2]; }); };
    await session.call((run) => { window.inside('state').noteChatAttention({ event: 'approval.required', runId: run.runId, details: {} }, run); }, asks('d', { reason: '메일을 보낼까요?' }));
    const [rest, x, y] = await under(2, 600), [pointed] = await under(x, y);
    assert.notEqual(pointed, rest);
    await session.call(() => { window.inside('dismissAttentionNotice')(); });
    // In the talk, the question itself is what comes into view, once.
    const reveal = runId => session.call((runId) => {
      const log = document.createElement('div'), state = window.inside('state');
      Object.assign(log.style, { position: 'absolute', left: '0', top: '0', width: '300px', height: '200px', overflow: 'auto' });
      log.dataset.threadId = 'd';
      log.innerHTML = '<div style="height:600px"></div><section class="egd-codex-approval-ask" data-run-id="run-d" style="height:80px"></section><div style="height:600px"></div>';
      document.body.append(log);
      state.codex.revealMessage = { threadId: 'd', runId, asks: true };
      const found = window.inside('revealRequestedMessage')(log), out = [found, Math.round(log.scrollTop), state.codex.revealMessage];
      log.remove();
      return out;
    }, runId);
    assert.deepEqual([await reveal('run-d'), await reveal('answered')], [[true, 584, null], [false, 0, null]]);
  });
});

test('words written and not sent are seen in the list and among the past talks', async (t) => {
  const threads = [room('a', '11월 발주', 3000, '표로 정리했습니다.', { agentProfileId: 'p-jian' }), room('b', '바다산업 견적', 5, '바다산업이 130만 원 싸요.', { agentProfileId: 'p-jian' }), room('d', '설치 날짜', 30, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun' }),
    room('g', '하늘테크 제어반', 1500, '설치 일정', { type: 'group', participants: ['나', '지안'], participantAgents: { 지안: { profileId: 'p-jian' } } })];
  await inPage(t, async (draw) => {
    const said = async (threadDrafts, more = {}) => seen(await draw({ on: true, threads, profiles: [jian, doyun], ...more, codex: { threadDrafts, ...more.codex } }), 'name', 'words').filter(([name]) => name !== 'Codex');
    const drafts = { a: '12월 것도 정리해 줘', d: '1월 월급 자료\n정리해 줘', g: ' ' };
    assert.deepEqual(await said(drafts), [['지안', '지난 대화에 초안 · 바다산업이 130만 원 싸요.'], ['도윤', '초안: 1월 월급 자료 정리해 줘'], ['하늘테크 제어반', '설치 일정']]);
    assert.deepEqual((await said(drafts, { threads: threads.map(thread => (thread.id === 'd' ? { ...thread, unreadCount: 1 } : thread)) }))[0], ['도윤', '1월 8일 오전이에요.'], 'a new answer is seen first; the words are there when it is opened');
    assert.deepEqual(await draw({ on: true, threads, profiles: [jian, doyun], codex: { threadDrafts: drafts, threadMenu: { threadId: 'b', left: 40, top: 40 } } }, "[...rail.querySelectorAll('.egd-codex-past-talk')].map(line => [...line.children].slice(1).map(part => part.textContent))"), [['11월 발주', '초안']]);
    assert.deepEqual((await said(drafts, { on: false }))[1], ['설치 날짜', '1월 8일 오전이에요.'], 'with the switch off the list says what it always said');
  });
});

test('while the pointer is over the list its rows do not change places', async (t) => {
  const threads = [room('a', 'Codex 2', 5, '표로 정리했습니다.', { agentProfileId: 'p-jian' }), room('d', 'Codex 3', 60, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun' })].map(thread => ({ ...thread, conversationId: `c-${thread.id}` }));
  const input = { on: true, threads, profiles: [jian, doyun], again: true }, order = async more => (await draw({ ...input, ...more })).map(row => row.name).slice(0, 2);
  let draw = null;
  await inPage(t, async (drawing, session) => {
    draw = drawing;
    const point = (type, buttons = 0) => session.call((type, buttons) => { calls.length = 0; document.getElementById('body').dispatchEvent(new PointerEvent(type, { buttons })); return calls.length; }, type, buttons);
    assert.deepEqual(await order(), ['지안', '도윤']);
    await point('pointerenter');
    const rows = await draw({ ...input, runs: [asks('d', { command: 'ls' })] });
    assert.deepEqual(seen(rows, 'name', 'words').slice(0, 2), [['지안', '표로 정리했습니다.'], ['도윤', '승인 대기: ls']], 'what it says is new, where it stands is not');
    assert.equal(await point('pointerleave', 1), 0, 'a row being carried off is not drawn anew under the hand');
    await point('pointerenter');
    assert.equal(await point('pointerleave'), 1, 'gone, the list is drawn once more');
    assert.deepEqual(await order({ runs: [asks('d')] }), ['도윤', '지안']);
    assert.equal(await point('pointerleave'), 0, 'nothing was held back');
  });
});

test("the other talks with an Agent are in the \u22ef of its row and of the talk itself, by their day, and one press opens one", async (t) => {
  const threads = [room('a', '11월 발주', 3 * 1440, '표로 정리했습니다.', { agentProfileId: 'p-jian', pinned: true }), room('b', '바다산업 견적', 5, '바다산업이 130만 원 싸요.', { agentProfileId: 'p-jian' }), room('c', '하늘테크 선반', 1440, '찾았습니다.', { agentProfileId: 'p-jian', unreadCount: 2 }),
    room('d', '설치 날짜', 30, '1월 8일 오전이에요.', { agentProfileId: 'p-doyun' }), room('x', '평수', 9, '약 40평입니다.'), room('y', '영어로', 90, '이렇게 쓰시면 됩니다.')];
  const dayOf = (mins) => {
    const today = new Date(NOW), at = new Date(NOW - mins * MINUTE);
    const diff = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(at.getFullYear(), at.getMonth(), at.getDate())) / 86400000);
    if (diff === 0) return '오늘';
    if (diff === 1) return '어제';
    return `${at.getFullYear() === today.getFullYear() ? '' : `${at.getFullYear()}년 `}${at.getMonth() + 1}월 ${at.getDate()}일`;
  };
  const day = dayOf(3 * 1440), dayB = dayOf(5), dayY = dayOf(90);
  await inPage(t, async (draw, session) => {
    const open = (threadId, more = {}) => ({ on: true, threads, profiles: [jian, doyun], ...more, codex: { threadMenu: { threadId, left: 40, top: 40 } } });
    const menu = "[...rail.querySelectorAll('.egd-codex-thread-menu')].map(menu => [...menu.querySelectorAll('.egd-codex-thread-menu-label, button')].map(line => [...line.childNodes].map(part => part.textContent).join('|')))";
    // The row opens what is new ('c'); its menu is about the Agent and says nothing of what the room is called or how it is thrown away.
    assert.deepEqual(await draw(open('c'), menu), [['지난 대화', `${dayB}|바다산업 견적`, `${day}|11월 발주`, '고정 해제', 'Agent 설정 열기']]);
    assert.deepEqual(await draw(open('c'), "(rail.querySelector('.egd-codex-past-talk').click(), calls)"), [['choice', 'b'], ['selectThread', 'b']]);
    assert.deepEqual(await draw(open('c'), "[...rail.querySelectorAll('.egd-codex-past-talk')].map(line => line.getBoundingClientRect().height >= 24)"), [true, true]);
    assert.deepEqual(await draw(open('d'), menu), [['고정', 'Agent 설정 열기']], 'one talk only: nothing to look back to');
    assert.deepEqual(await draw(open('x'), menu), [['지난 대화', `${dayY}|영어로`]].map(lines => [lines[0], lines[1]]));
    assert.deepEqual(await draw({ on: true, threads: threads.slice(0, 5), profiles: [jian, doyun] }, "rail.querySelector('[data-focus-key=\"room-x\"] .egd-codex-thread-menu-trigger')"), null, 'nothing would be in it');
    // The room's own menu has them on top of what it always had; with the switch off it has only that.
    const own = "[...rail.querySelector('.egd-codex-thread-menu').querySelectorAll('button')].slice(0, 3).map(line => line.textContent)";
    assert.deepEqual((await draw(open('b', { query: '바다산업' }), own)).slice(1), [`${day}11월 발주`, '대화방 고정']);
    assert.equal((await draw({ ...open('b'), on: false }, own))[0], '대화방 고정');
    // One that waits says so there too.
    const waits = { ...open('c'), threads: threads.map(thread => ({ ...thread, conversationId: `c-${thread.id}` })), runs: [asks('b')] };
    assert.deepEqual(seen(await draw(waits), 'room', 'name')[0], ['room-b', '지안']);
    assert.deepEqual(await draw({ ...waits, codex: open('b').codex }, "[...rail.querySelectorAll('.egd-codex-past-talk')].map(line => line.lastChild.textContent)"), ['2', '11월 발주']);
  });
  // The name over such a talk is the Agent's: two presses on it do not rename the room.
  // The card and the side panel's tab go by the same name as the head of the talk.
  await inPage(t, async (draw, session) => {
    const names = async (on, catalog = [jian]) => { await draw({ on, threads, profiles: catalog }); return session.call(threads => threads.map(thread => window.inside('agentTalkName')(thread)), [threads[0], threads[3], threads[4], { ...threads[0], type: 'group' }, null]); };
    assert.deepEqual([await names(true), await names(false)], [['지안', '', '', '', ''], ['', '', '', '', '']]);
    // A talk without an Agent keeps the room's own name, and two presses on it write there. Only where talks go on as streams (EGDESK_AGENT_PROJECTS) is it otherwise.
    const own = { head: '평수', write: '메시지 입력: 평수 · 받는 사람 Codex', card: '', rename: '평수', large: 0 }, plain = threads.find(thread => thread.id === 'x');
    for (const on of [true, false]) { await draw({ on, threads, profiles: [jian], codex: { agentProjectsUi: false } }); assert.deepEqual(await session.call(pressTalkName, headSource(), plain), own, `the list of Agents ${on ? 'on' : 'off'}`); }
  });
  assert.match(surfaceSource(), /title: \(typeof agentTalkName === 'function' && agentTalkName\(open\)\) \|\| \(ChatState\.roomShownName\?\.\(open\) \?\? open\.title\) \}/);
  assert.match(surfaceSource(), /const headedByAgent = [^\n]*AgentChatList\.agentIdOf\(thread\);[^\n]*\n\s*if \(ev\.clientX <= at\.right \+ 6 && !headedByAgent\) editRoomNameInPlace/);
});

test('a talk shorter than its card stands by the place it is written in; a longer one is read to its first word', async (t) => {
  await inPage(t, async (draw, session) => {
    await draw({ on: true, threads: [room('d', 'Codex 3', 1, '', { agentProfileId: 'p-doyun' })], profiles: [doyun] });
    const look = (rows, on, first = '<div class="egd-codex-message-row" data-testid="chat-message"><p style="margin:0;height:40px">말</p></div>') => session.call((rows, on, first) => {
      const pane = document.createElement('div'), log = document.createElement('div');
      Object.assign(pane.style, { position: 'absolute', left: '0', top: '0', width: '400px', height: '500px', display: 'flex', flexDirection: 'column' });
      pane.className = 'egd-codex-conversation-pane'; log.className = 'egd-codex-messages'; log.innerHTML = first.repeat(rows);
      if (on) window.inside('readyTalkForWords')(log, window.inside('state.codex').threads[0], {});
      pane.append(log); document.body.append(pane);
      const box = log.getBoundingClientRect(), top = log.firstElementChild.getBoundingClientRect().top - box.top, foot = box.bottom - log.lastElementChild.getBoundingClientRect().bottom;
      log.scrollTop = 0;
      const out = [top < 60, foot < 60, log.scrollHeight > log.clientHeight, log.firstElementChild.getBoundingClientRect().top >= box.top, log.firstElementChild.className];
      pane.remove();
      return out;
    }, rows, on, first);
    assert.deepEqual((await look(2, false)).slice(0, 3), [true, false, false], 'with the switch off it hangs from the top, as it did');
    assert.deepEqual((await look(2, true)).slice(0, 3), [false, true, false]);
    assert.deepEqual((await look(30, true)).slice(2, 4), [true, true], 'nothing of a long one is out of reach');
    const blank = mark => `<div class="egd-codex-empty-state egd-codex-empty-state-dm" data-testid="chat-dm-empty"${mark}><h3 class="egd-codex-empty-title">첫 메시지를 보내세요</h3></div>`;
    assert.equal((await look(1, true, blank(' data-egd-show="true"'))).at(-1), 'egd-codex-agent-intro');
    assert.equal((await look(1, true, blank(''))).at(-1), 'egd-codex-empty-state egd-codex-empty-state-dm', 'one that has something to say says it');
  });
  assert.match(surfaceSource(), /if \(typeof agentListOn === 'function' && agentListOn\(\)\) readyTalkForWords\(messages, activeThread, codexBridge\);[^\n]*\n\s*conversation\.appendChild\(messages\);/);
});

test("what was said with an Agent that was put away is read in '보관함', at the end of the list", async (t) => {
  const threads = [room('a', 'Codex 2', 60, '표로 정리했습니다.', { agentProfileId: 'p-jian' }), room('b', '11월 마감', 300, '마감을 끝냈습니다.', { agentProfileId: 'p-old', unreadCount: 2, pinned: true }), room('c', '10월 마감', 900, '정리했습니다.', { agentProfileId: 'p-old' }),
    room('e', '배송 문의', 600, '내일 도착합니다.', { agentProfileId: 'p-gone' }), room('g', '하늘테크 제어반', 1500, '설치 일정', { type: 'group', participants: ['나', '지안'], participantAgents: { 지안: { profileId: 'p-jian' } } })];
  const old = agent('p-old', '서연', '경리', { lifecycle: 'archived' }), input = { on: true, threads, profiles: [jian, old], again: true };
  const shelf = "[...rail.querySelectorAll('.egd-codex-people-away-open')].map(line => [line.textContent, line.getAttribute('aria-expanded'), line.getBoundingClientRect().height >= 24])";
  await inPage(t, async (draw) => {
    assert.deepEqual(seen(await draw(input), 'name'), [['지안'], ['Codex'], ['하늘테크 제어반']], 'shut, it is one line');
    assert.deepEqual(await draw(input, shelf), [['보관함 (2)2', 'false', true]], 'what is new in there is said on it');
    assert.equal(await draw(input, "rail.querySelector('.egd-codex-people').lastElementChild.className"), 'egd-codex-people-away');
    assert.deepEqual(await draw(input, "(rail.querySelector('.egd-codex-people-away-open').click(), calls)"), [['render']]);
    assert.deepEqual(await draw(input, shelf), [['보관함 (2)', 'true', true]]);
    assert.deepEqual(seen(await draw(input), 'room', 'name', 'role', 'words').slice(3), [['room-b', '서연', '경리', '마감을 끝냈습니다.'], ['room-e', '찾을 수 없는 Agent', '배송 문의', '내일 도착합니다.']]);
    assert.deepEqual(await draw(input, "([...rail.querySelectorAll('.egd-codex-thread-item')].at(-1).click(), calls)"), [['choice', 'e'], ['selectThread', 'e']]);
    const menu = threadId => draw({ ...input, codex: { threadMenu: { threadId, left: 40, top: 40 } } }, "[...rail.querySelectorAll('.egd-codex-thread-menu button')].map(line => line.lastChild.textContent)");
    assert.deepEqual([await menu('b'), await menu('e')], [['10월 마감', 'Agent 설정 열기'], []], 'its settings are where it is taken out again');
    assert.deepEqual(seen(await draw({ ...input, query: '마감' }), 'name', 'role'), [['11월 마감', '서연'], ['10월 마감', '서연']], 'found like any other talk');
    assert.deepEqual(await draw({ ...input, profiles: [jian] , threads: threads.slice(0, 1) }, shelf), [], 'nobody was put away: no line');
  });
});
