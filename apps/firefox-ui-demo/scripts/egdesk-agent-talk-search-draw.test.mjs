// The search through everything said with an Agent and the past words put on the next message (flag EGDESK_AGENT_MULTI_SEARCH, design 4.5) as the person sees them:
// the head of a talk, the open search, what was found, the way to it and the chips over the composer, drawn by the production source and its stylesheet in headless Firefox.
// The bridge is stood in for: what it finds, when it answers and which rooms it reads. Every name and sentence is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { openListPage, surfaceSource } from './egdesk-agent-chat-list.support.mjs';
import { setUpProjects } from './egdesk-agent-projects.support.mjs';

const source = surfaceSource();
const section = (from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`);
  return source.slice(i, j);
};
/** What the screen itself does, cut out of it: closing on a press elsewhere, holding a redraw while a syllable is written, which rooms the stream shows, the head, the end of a draw, and the way to a found message. */
const parts = () => ({
  closing: section('    const closeFloatingMenus = (', '    // SUB-14 account access chip.'),
  presses: section('    const onDocumentMouseDown = (ev) => {', "    document.addEventListener('mousedown', onDocumentMouseDown, true);"),
  holding: section('    const holdWhileComposing = (field) => {', '    const render = (codex) => {'),
  stream: section('      const streamAgentId = isHudConversationView', '      const streamRoomsById = '),
  head: section("          conversation.appendChild(el('div', { class: 'egd-codex-conversation-hud-head', data: { kind: activeThread.type } },", "          if (typeof bindChatHeadGestures === 'function') bindChatHeadGestures("),
  settling: section("      if (typeof settleAgentTalkSearch === 'function')", '\n'),
  bridge: section('      async searchAgentTalk({', '      async loadOlderRoomHistory('),
});

const NOW = Date.now(), DAY = 86400000;
const profiles = [{ id: 'p-jian', name: '지안', role: '견적·발주', lifecycle: 'active', origin: 'user', activeRevision: 1, headRevision: 1, avatar: null }];
const project = (projectId, title) => ({ projectId, title, name: title, displayPath: `/일/${title}`, boardIds: [], roomIds: [], agents: [{ agentId: 'p-jian', entrustedAt: 1 }], withdrawn: [] });
const sky = project('p-sky', '하늘테크 제어반'), sea = project('p-sea', '바다산업 배선');
const msg = (id, role, content, createdAt, more = {}) => ({ id, localMessageId: id, role, content, createdAt, status: 'complete', ...more });
const talk = (id, about, messages = [], more = {}) => ({ id, type: 'dm', title: `지안 · ${about.title}`, participants: ['나', 'Codex'], participantRoles: {}, profileEnabled: true, agentProfileId: 'p-jian', conversationId: `c-${id}`,
  createdAt: NOW - 90000, updatedAt: NOW - 1000, unreadCount: 0, pinned: false, messages, inputSources: [], project: { projectId: about.projectId, title: about.title, setAt: 1 }, ...more });
const chat = (from, count) => Array.from({ length: count }, (_, i) => msg(`${from}-${i}`, i % 2 ? 'assistant' : 'user', i % 2 ? '네, 확인했어요. 바뀐 내용을 견적서에 옮겨 적고 합계도 다시 맞춰 두었어요.' : `견적 ${i}번 줄을 확인해 줘`, NOW - DAY + i * 1000));
const stored = (clientThreadId, localMessageId, snippet, words, more = {}) => ({ clientThreadId, localMessageId, role: 'user', snippet, match: { start: snippet.indexOf(words), end: snippet.indexOf(words) + words.length }, ts: NOW - 40 * DAY,
  project: { projectId: 'p-sky', title: sky.title }, agentId: 'p-jian', attachable: true, heldBack: null, ...more });

/** Runs in the page: a talk on the Desk with its head, its log and its composer. */
function setUpTalk(people, cut) {
  const notices = window.notices = [], state = window.inside('state');
  window.give({ getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id) || null, getActiveCodexThread: codex => codex.threads.find(thread => thread.id === codex.activeThreadId) || null, codexAgentProfile: () => people[0],
    boardNotice: words => notices.push(words), roomEngineName: () => 'Codex' });
  const asks = [];
  window.answers = { asks, stored: [], hasMore: false, async take(page) { return new Promise((resolve, reject) => { asks.push({ page, answer: rows => resolve({ results: rows, hasMore: this.hasMore, nextCursor: this.hasMore ? 'older' : null }), fail: () => reject(new Error('away')) }); }); } };
  const mount = window.inside(`(function ({ body, codexBridge, fetchJson, draw }) {
    let compositionInProgress = false, deferredCodex = null;
    const onMessageScrollGesture = () => {}, revealChatAnswer = {}, mode = 'canvas', quietMemory = true, choice = {}, activeEngine = {}, engineContext = {}, roomMenuOpen = false, threadMenuOpen = false, renderThreadMenu = () => null;
    const renderBoardBindChip = () => null, renderHudMemberRow = () => null, buildCodexThreadKindBadge = () => null, buildCodexSessionBadge = () => null, openNewRoom = () => {}, directTalk = false;
    const codexHeadFace = (avatar, name) => el('span', { class: 'egd-codex-message-avatar' }, name.slice(0, 1));
    const renderEngineChip = () => el('button', { type: 'button', class: 'egd-codex-engine-chip' }, 'Codex · GPT');
    const chatHeadUsageRing = () => (window.talk.meter ? el('span', { class: 'egd-usage-meter egd-usage-warn' }, el('span', { class: 'egd-usage-ring' }), el('span', { class: 'egd-usage-text' }, '88%')) : null);
    ${cut.closing}
    ${cut.presses}
    ${cut.holding}
    const render = (codex) => {
      if (compositionInProgress) { deferredCodex = codex; return; }
      const activeThread = getActiveCodexThread(codex), isHudConversationView = codex.hudView === 'conversation';
      const focusState = chatFocusSnapshot(body, document.activeElement), old = body.querySelector('.egd-codex-messages'), seen = old && { top: old.scrollTop, end: old.scrollTop + old.clientHeight >= old.scrollHeight - 1 };
      body.textContent = '';
      ${cut.stream}
      const conversation = el('div', { class: 'egd-codex-conversation-pane' }), activeIdentity = { recipient: '지안', title: '지안', showRecipient: true };
      ${cut.head}
      draw({ activeThread, conversation, streamPlan, seen, listed: !isHudConversationView });
      ${cut.settling}
      restoreChatFocus(body, focusState);
      const log = body.querySelector('.egd-codex-messages');
      if (log && state.codex.revealMessage) requestAnimationFrame(() => revealRequestedMessage(log));
    };
    document.addEventListener('mousedown', onDocumentMouseDown, true);
    document.addEventListener('wheel', onViewportMutate, { capture: true, passive: true });
    const emit = () => render(state.codex);
    const bridge = { ${cut.bridge} };
    return { render, bridge, waits: () => [compositionInProgress, !!deferredCodex], gone() { document.removeEventListener('mousedown', onDocumentMouseDown, true); document.removeEventListener('wheel', onViewportMutate, true); closeAgentTalkSearch(body); } };
  })`);
  const el = window.inside('el');
  window.talk = {
    meter: false,
    async show({ threads, active, on = true, width = 420, height = 560, dark = false, words = {}, connected = true }) {
      document.documentElement.dataset.egdTheme = dark ? 'dark' : 'light';
      document.getElementById('body').parentElement.style.display = 'none'; // the list has a card of its own
      this.mounted?.gone();
      document.getElementById('talk-card')?.remove();
      state.codex.agentMultiSearchUi = on;
      await window.projectScreen.show({ on: true, threads, profiles: people, active, codex: { hudView: 'conversation' } });
      Object.assign(state.codex, { agentMultiSearchUi: on, hudView: 'conversation', connected, revealMessage: null });
      await window.inside('agentProjects')().read();
      Object.assign(window.answers, { stored: words, hasMore: false });
      window.answers.asks.length = notices.length = 0;
      const body = this.body = el('div', { class: 'egd-chat-card-body egd-codex-chat-shell egd-codex-chat-shell-canvas' });
      const card = this.card = el('div', { class: 'egd-canvas-card egd-chat-card', id: 'talk-card' }, body);
      Object.assign(card.style, { position: 'absolute', left: '20px', top: '20px', width: `${width}px`, height: `${height}px` });
      document.getElementById('egd-canvas-layer').append(card);
      const nothing = () => {}, calls = { closeMemberMenu: nothing, closeThreadMenu: nothing, closeEngineMenu: nothing };
      this.mounted = mount({ body, codexBridge: calls, fetchJson: address => window.answers.take(Object.fromEntries(new URL(address, 'http://x').searchParams)), draw: part => this.draw(part) });
      // Reading a room takes a moment, as it does over the bridge.
      Object.assign(state.codexBridge, this.mounted.bridge, { loadOlderRoomHistory: async id => { await new Promise(done => setTimeout(done, 20)); if (!window.answers.stored[id]) return false;
        state.codex.threads = state.codex.threads.map(thread => (thread.id === id ? { ...thread, messages: window.answers.stored[id] } : thread)); return true; } });
      this.redraw();
    },
    redraw() { this.mounted.render(state.codex); },
    draw({ activeThread, conversation, streamPlan, seen, listed }) {
      const log = this.log = el('div', { class: 'egd-codex-messages', data: { threadId: activeThread.id } }), input = this.input = el('textarea', { class: 'egd-codex-input', rows: '1', data: { threadId: activeThread.id, focusKey: 'composer' } });
      this.sized = 0;
      input._egdHand = () => { this.sized += 1; return true; };
      if (listed) { this.body.append(el('div', { class: 'egd-codex-thread-rail' })); return; }
      log._egdStreamThreadIds = new Set(streamPlan ? streamPlan.loadedRooms.map(room => room.id) : [activeThread.id]);
      for (const entry of streamPlan?.entries.filter(item => item.kind === 'turn') || []) for (const { message } of entry.messages) {
        log.append(el('div', { class: `egd-codex-message-row egd-codex-message-row-${message.role}`, data: { testid: 'chat-message', messageId: message.id, threadId: entry.threadId } },
          el('div', { class: 'egd-codex-message-stack' }, el('div', { class: `egd-codex-bubble egd-codex-bubble-${message.role}` }, message.content))));
      }
      conversation.append(log);
      this.body.append(el('div', { class: 'egd-codex-chat-main egd-codex-chat-main-conversation', data: { kind: 'dm' } }, conversation,
        el('div', { class: 'egd-codex-footer' }, window.inside('mountAgentQuotes')(activeThread), el('div', { class: 'egd-codex-input-row' }, input))));
      log.scrollTop = !seen || seen.end ? log.scrollHeight : seen.top;
    },
    rest: (ms = 0) => new Promise(done => setTimeout(done, ms)),
    find: (testid, within = document) => [...within.querySelectorAll(`[data-testid="${testid}"]`)],
    words: testid => window.talk.find(testid).map(node => node.textContent),
    get field() { return this.find('chat-talk-search-input')[0]; },
    async open() { this.find('chat-talk-search-toggle')[0].click(); await this.rest(); },
    async type(words, { composing = false } = {}) { this.field.value = words; this.field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: composing })); await this.rest(); },
    /** The hand rests: the bridge is asked now, and answers with these rows. */
    async found(words, rows) { await this.type(words); await this.asked(); window.answers.asks.at(-1).answer(rows); await this.rest(); },
    async asked() { for (let i = 0, n = window.answers.asks.length; i < 100 && window.answers.asks.length === n; i += 1) await this.rest(10); return window.answers.asks.at(-1)?.page || null; },
    press(node, type = 'mousedown') { node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 })); },
    key(key, more = {}) { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })); },
    wheel(node, more = {}) { node.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40, ...more })); },
    rows: () => window.talk.find('chat-talk-search-row').map(row => ({ words: row.querySelector('.egd-codex-talk-search-snippet').textContent, project: row.querySelector('.egd-codex-talk-search-project')?.textContent ?? null, mark: row.querySelector('mark')?.textContent ?? null,
      act: row.querySelector('.egd-codex-talk-search-quote, .egd-codex-talk-search-held').textContent })),
    /** Where a line of the talk stands on the screen now. */
    at: id => Math.round(window.talk.log.querySelector(`[data-message-id="${id}"]`).getBoundingClientRect().top),
    inSight(id) { const row = this.log.querySelector(`[data-message-id="${id}"]`)?.getBoundingClientRect(), log = this.log.getBoundingClientRect(); return !!row && row.top >= log.top - 1 && row.bottom <= log.bottom + 1; },
    // Buttons too small to press, words cut or standing outside the card, one thing over another.
    wrong(...roots) {
      const out = [], card = this.card.getBoundingClientRect(), cuts = '.egd-chat-sr-only, .egd-codex-talk-search-chip-from, .egd-codex-talk-search-chip-words, .egd-codex-talk-search-results, input, .egd-codex-conversation-recipient, .egd-codex-conversation-hud-title, .egd-codex-head-face-name';
      for (const root of roots) {
        const part = document.querySelector(root);
        if (!part) { out.push(['missing', root]); continue; }
        for (const node of [part, ...part.querySelectorAll('*')]) {
          const at = node.getBoundingClientRect(), style = getComputedStyle(node);
          if (!at.width || !at.height) continue;
          if (at.left < card.left - 1 || at.right > card.right + 1) out.push(['outside', String(node.className), node.textContent]);
          if (style.display !== 'inline' && node.scrollWidth > node.clientWidth + 1 && node.clientWidth && !node.matches(cuts)) out.push(['cut', String(node.className), node.textContent]);
          if (node.matches('button') && (at.width < 24 || at.height < 24)) out.push(['small', node.className, at.width, at.height]);
        }
      }
      return out;
    },
    /** The contrast of the words of a node with what is under them. */
    contrast(node) {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), read = colours => { canvas.clearRect(0, 0, 1, 1); for (const colour of colours) { canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); } return canvas.getImageData(0, 0, 1, 1).data; };
      const under = []; for (let at = node; at; at = at.parentElement) under.unshift(getComputedStyle(at).backgroundColor);
      const light = ([r, g, b]) => [r, g, b].map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const [one, two] = [light(read(['white', ...under])), light(read(['white', ...under, getComputedStyle(node).color]))].sort((a, b) => b - a);
      return Math.round((one + 0.05) / (two + 0.05) * 10) / 10;
    },
  };
}
async function onTheDesk(t, run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-talk-search-draw-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  try {
    await withHeadlessGecko(async session => {
      await openListPage(session, dir, { width: 520, height: 760 });
      await session.call(setUpProjects, [sky, sea]);
      await session.call(setUpTalk, profiles, parts());
      await run((code, ...args) => session.call(new Function('...args', `const { talk, answers, notices } = window; return (async () => (${code}))();`), ...args), session);
    }, { prefix: 'egdesk-talk-search-draw-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (!reason) throw error;
    t.skip(reason);
  }
}
const open = () => talk('r-sky', sky, chat('m', 30));
const HEAD = '.egd-codex-conversation-hud-head', PANEL = '.egd-codex-talk-search-panel', CHIPS = '.egd-codex-talk-search-quotes';

test('the way into the search stands before the menu of a talk with one Agent, in every width, and nowhere while it is switched off', async t => {
  await onTheDesk(t, async page => {
    for (const dark of [false, true]) for (const width of [320, 420]) for (const meter of [false, true]) {
      await page('(talk.meter = args[0])', meter);
      await page('talk.show(args[0])', { threads: [open()], active: 'r-sky', width, dark });
      const at = `${width} ${dark} ${meter}`;
      assert.deepEqual(await page(`(() => { const toggle = talk.find("chat-talk-search-toggle")[0], next = toggle.nextElementSibling; return [toggle.textContent, toggle.getAttribute("aria-label"), toggle.getAttribute("aria-expanded"), next.matches(".egd-codex-conversation-menu-trigger")]; })()`), ['찾기', '나눈 말에서 찾기', 'false', true], at);
      assert.deepEqual(await page('talk.wrong(args[0])', HEAD), [], at);
      // One row: everything beside the name in the middle of it; the meter goes under it in a narrow card, as ever.
      assert.deepEqual(await page(`(() => { const at = node => node.getBoundingClientRect(), y = node => at(node).top + at(node).height / 2, seen = [...document.querySelector(args[0]).children].filter(node => at(node).width), [back, center] = seen;
        const row = seen.filter(node => Math.abs(y(node) - y(back)) < 1.5), under = seen.filter(node => !row.includes(node));
        return [under.map(node => node.className.split(" ")[0]), row.every((node, i) => !i || at(node).left >= at(row[i - 1]).right - 1), at(center).width > 60]; })()`, HEAD), [meter && width === 320 ? ['egd-usage-meter'] : [], true, true], at);
      assert.ok(await page('talk.contrast(talk.find("chat-talk-search-toggle")[0])') >= 4.5, at);
    }
    await page('talk.show(args[0])', { threads: [open()], active: 'r-sky', on: false });
    assert.deepEqual(await page('[talk.find("chat-talk-search-toggle").length, document.querySelectorAll("[class*=egd-codex-talk-search]").length]'), [0, 0]);
    await page('talk.show(args[0])', { threads: [{ ...open(), type: 'group' }], active: 'r-sky' });
    assert.equal(await page('talk.find("chat-talk-search-toggle").length'), 0, 'nor in a talk of several');
  });
});

test('loaded words stand there at once, then what the bridge finds joins them; the talk below stays where it is being read', async t => {
  await onTheDesk(t, async page => {
    const long = '구름상사 2026년 상반기 덕트 교체 공사와 전기 안전 점검';
    for (const dark of [false, true]) for (const width of [320, 420]) {
      const at = `${width} ${dark}`;
      await page('talk.show(args[0])', { threads: [open(), talk('r-sea', sea, [msg('s-1', 'user', '제어반 도장 견적은 언제 와?', NOW - 2 * DAY)])], active: 'r-sky', width, dark });
      const place = await page('talk.at("m-29")');
      await page('talk.open()');
      assert.deepEqual(await page('[document.activeElement === talk.field, talk.find("chat-talk-search-toggle")[0].getAttribute("aria-expanded"), talk.find("chat-talk-search-results").length, talk.sized > 0]'), [true, 'true', 0, true], at);
      assert.equal(await page('talk.at("m-29")'), place, 'the end of the talk stays the end');
      // On the first line the icon, attachment filter and way out still lie on the field. The date fits below it.
      assert.deepEqual(await page(`(() => { const box = node => node.getBoundingClientRect(), bar = talk.find("chat-talk-search")[0], field = box(talk.field), ring = getComputedStyle(talk.field);
        const date = box(talk.find("chat-talk-search-date")[0]), line = [...bar.children].filter(node => box(node).top < field.bottom);
        return [line.length, line.every(node => { const at = box(node); return Math.abs((at.top + at.bottom) / 2 - (field.top + field.bottom) / 2) < 1 && at.left >= field.left && at.right <= field.right; }),
          Math.round(box(bar).width - field.width), ring.outlineStyle, parseFloat(ring.outlineWidth) >= 1, date.top >= field.bottom && date.left >= field.left && date.right <= field.right]; })()`), [4, true, 0, 'solid', true, true], at);
      await page('talk.type("도장 견적")');
      assert.deepEqual(await page('[talk.rows(), talk.words("chat-talk-search-state"), answers.asks.length]'), [[{ words: '제어반 도장 견적은 언제 와?', project: sea.title, mark: '도장 견적', act: '이번 말에 붙이기' }], ['찾는 중…'], 0], at);
      assert.deepEqual(await page('talk.asked()'), { agentId: 'p-jian', q: '도장 견적', limit: '30' });
      await page('(answers.asks[0].answer(args[0]), talk.rest())', [stored('r-sea', 's-1', '제어반 도장 견적은 언제 와?', '도장 견적', { ts: NOW - 2 * DAY, project: { projectId: 'p-sea', title: sea.title } }),
        stored('r-old', 'o-1', '작년에 받은 도장 견적은 삼백만 원이었고 부가세는 따로라고 하셨어요. 올해도 같은 업체에 맡기실 건지 알려 주세요', '도장 견적', { project: { projectId: 'p-cloud', title: long } }),
        stored('r-old', 'o-2', '도장 견적 비밀 단가', '도장 견적', { attachable: false, heldBack: 'forgotten', project: null, ts: NOW - 50 * DAY })]);
      assert.deepEqual((await page('talk.rows()')).map(row => [row.project, row.mark, row.act]), [[sea.title, '도장 견적', '이번 말에 붙이기'], [long, '도장 견적', '이번 말에 붙이기'], [null, '도장 견적', '잊어 달라고 하신 말이라 붙일 수 없습니다']], at);
      assert.deepEqual(await page('talk.words("chat-talk-search-state")'), ['3개를 찾았습니다']);
      assert.deepEqual(await page('talk.wrong(args[0])', PANEL), [], at);
      assert.equal(await page('talk.at("m-29")'), place, 'more lines over the talk do not move it');
      assert.deepEqual(await page(`(() => { const panel = document.querySelector(args[0]).getBoundingClientRect(), log = talk.log.getBoundingClientRect(), pane = talk.log.parentElement.getBoundingClientRect(), line = document.querySelector(".egd-codex-agent-projects").getBoundingClientRect();
        return [panel.top >= line.bottom - 1, log.top >= panel.bottom - 1, panel.height <= pane.height * 0.49, log.height >= 80]; })()`, PANEL), [true, true, true, true], `${at}: under the projects, over nothing, and the talk is still read`);
      for (const part of ['.egd-codex-talk-search-mark', '.egd-codex-talk-search-when', '.egd-codex-talk-search-snippet', '.egd-codex-talk-search-quote', '.egd-codex-talk-search-held', '.egd-codex-talk-search-state']) assert.ok(await page('talk.contrast(document.querySelector(args[0]))', part) >= 4.5, `${at} ${part}`);
      // Further up in the talk, closing gives the lines back without moving what is read.
      await page('(talk.log.scrollTop = Math.round(talk.log.scrollHeight / 2), talk.rest())');
      const middle = await page('talk.at("m-14")');
      await page('(document.activeElement === talk.field, talk.key("Escape"), talk.rest())');
      assert.deepEqual(await page('[talk.at("m-14"), document.querySelectorAll(args[0]).length, document.activeElement.dataset.testid, document.activeElement.getAttribute("aria-expanded")]', PANEL), [middle, 0, 'chat-talk-search-toggle', 'false'], at);
    }
  });
});

test('speaker controls fit below the date at 320px, keep keyboard focus and narrow the same saved search', async t => {
  await onTheDesk(t, async page => {
    const room = open(), speaker = role => `talk.find("chat-talk-search-speaker-${role}")[0]`;
    const ids = 'talk.find("chat-talk-search-row").map(node => node.dataset.messageId)';
    for (const dark of [false, true]) {
      await page('talk.show(args[0])', { threads: [room], active: room.id, width: 320, dark });
      await page('talk.open()');
      await page(`(${speaker('assistant')}.focus(), ${speaker('assistant')}.click(), talk.rest())`);
      assert.deepEqual(await page(`[document.activeElement === ${speaker('assistant')}, ${speaker('assistant')}.getAttribute("aria-pressed"),
        ${speaker('all')}.getAttribute("aria-pressed"), ${ids}.length, answers.asks.length, talk.wrong(args[0])]`, PANEL), [true, 'true', 'false', 15, 0, []]);
      assert.equal(await page(`(() => {
        const date = talk.find("chat-talk-search-date")[0].getBoundingClientRect(), field = talk.field.getBoundingClientRect();
        const boxes = [...document.querySelectorAll(".egd-codex-talk-search-speaker")].map(node => node.getBoundingClientRect());
        return boxes.length === 3 && boxes.every((box, i) => box.top >= date.bottom && box.left >= (i ? boxes[i-1].right : field.left) && box.right <= field.right);
      })()`), true);
      await page('talk.found("과거기록", args[0])', [stored('unloaded', 'mine', '과거기록', '과거기록'), stored('unloaded', 'reply', '과거기록', '과거기록', { role: 'assistant' })]);
      assert.deepEqual(await page(ids), ['reply']);
      await page(`(${speaker('user')}.focus(), ${speaker('user')}.click(), talk.rest())`);
      assert.deepEqual(await page(`[${ids}, talk.field.value, answers.asks.length, talk.wrong(args[0])]`, PANEL), [['mine'], '과거기록', 1, []]);
      await page('(talk.key("Escape"), talk.rest())');
      assert.deepEqual(await page('[talk.field == null, document.activeElement.dataset.testid]'), [true, 'chat-talk-search-toggle']);
    }
  });
});

test('a date alone, a picture on that date, and clearing the date while keeping the name on a narrow card', async t => {
  await onTheDesk(t, async page => {
    const room = open(), date = 'talk.find("chat-talk-search-date")[0]', rows = 'talk.find("chat-talk-search-row").map(node => node.dataset.messageId)';
    room.messages[0].createdAt = NOW - 3 * DAY;
    for (const i of [0, 8]) room.messages[i].pictures = [{ pictureId: `p${i}`, name: '조립 사진.png' }];
    await page('talk.show(args[0])', { threads: [room], active: room.id, width: 320 });
    await page('talk.open()');
    const day = await page('window.inside("ChatHistoryView").dayKey(args[0])', room.messages[0].createdAt);
    await page(`(${date}.value = args[0], ${date}.dispatchEvent(new Event("change", { bubbles: true })), talk.rest())`, day);
    assert.deepEqual(await page(`[talk.field.value, ${rows}, answers.asks.length]`), ['', ['m-0'], 0]);
    assert.deepEqual(await page(`(() => { const clear = talk.find("chat-talk-search-date-clear")[0].getBoundingClientRect();
      return [${date}.getBoundingClientRect().right <= clear.left, clear.width >= 24, clear.right <= talk.field.getBoundingClientRect().right]; })()`), [true, true, true]);
    await page('(talk.find("chat-talk-search-attachments")[0].click(), talk.type("조립사진"))');
    assert.deepEqual(await page(`[${date}.value, ${rows}, talk.wrong(args[0])]`, PANEL), [day, ['m-0'], []]);
    await page('(talk.find("chat-talk-search-speaker-assistant")[0].click(), talk.rest())');
    assert.deepEqual(await page(`[${date}.value, talk.field.value, ${rows}, answers.asks.length, talk.wrong(args[0])]`, PANEL), [day, '조립사진', [], 0, []]);
    await page('(talk.find("chat-talk-search-speaker-user")[0].click(), talk.rest())');
    await page('(talk.find("chat-talk-search-open")[0].click(), talk.rest(220))');
    assert.deepEqual(await page(`[talk.inSight("m-0"), ${date}.value, talk.field.value]`), [true, day, '조립사진']);
    await page('(talk.find("chat-talk-search-date-clear")[0].click(), talk.rest())');
    assert.deepEqual(await page(`[${date}.value, document.activeElement === talk.field, talk.field.value, ${rows}, answers.asks.length]`), ['', true, '조립사진', ['m-8', 'm-0'], 0]);
  });
});

test('attachment search lists loaded messages, narrows by name and reveals the original without quoting or asking the bridge', async t => {
  await onTheDesk(t, async page => {
    const room = open();
    room.messages[2].inputReferences = [{ localSource: { label: '제어반 도면.pdf' } }];
    room.messages[8].pictures = [{ pictureId: 'p', name: '조립 사진.png' }];
    for (const dark of [false, true]) {
      await page('talk.show(args[0])', { threads: [room], active: room.id, width: 320, dark });
      await page('talk.open()');
      const filter = 'talk.find("chat-talk-search-attachments")[0]';
      await page(`(${filter}.click(), talk.rest())`);
      assert.deepEqual(await page(`[document.activeElement === talk.field, ${filter}.getAttribute("aria-pressed"), talk.find("chat-talk-search-row").map(node => node.dataset.messageId)]`), [true, 'true', ['m-8', 'm-2']]);
      assert.deepEqual(await page(`(() => { const at = node => node.getBoundingClientRect(), box = at(${filter}), field = at(talk.field);
        return [field.right - parseFloat(getComputedStyle(talk.field).paddingRight) <= box.left, box.right <= at(talk.find("chat-talk-search-close")[0]).left, talk.contrast(${filter}) >= 4.5]; })()`), [true, true, true]);
      await page('talk.type("제어반도면")');
      assert.deepEqual(await page('[talk.find("chat-talk-search-row").length, talk.find("chat-talk-search-open")[0].querySelector("mark").textContent, talk.find("chat-talk-search-quote").length]'), [1, '제어반 도면', 0]);
      assert.deepEqual(await page('talk.wrong(args[0])', PANEL), []);
      await page('(talk.find("chat-talk-search-open")[0].click(), talk.rest(220))');
      assert.deepEqual(await page(`[talk.inSight("m-2"), ${filter}.getAttribute("aria-pressed"), talk.field.value, answers.asks.length, talk.find("chat-quoted-talk-chip").length]`), [true, 'true', '제어반도면', 0, 0]);
      await page(`(${filter}.click(), talk.rest())`);
      assert.deepEqual(await page(`[${filter}.getAttribute("aria-pressed"), talk.field.value, talk.field.placeholder, talk.find("chat-talk-search-row").length]`), ['false', '제어반도면', '나눈 말에서 찾기', 0]);
      await page('(talk.key("Escape"), talk.rest())');
      assert.equal(await page('talk.find("chat-talk-search").length'), 0);
    }
  });
});

test('a press on a result leads to where it was said, in the open talk, also into a room that was not read yet', async t => {
  await onTheDesk(t, async page => {
    const old = [msg('o-0', 'user', '작년 일인데', NOW - 40 * DAY), msg('o-1', 'user', '작년 도장 견적은 삼백만 원', NOW - 40 * DAY + 1000), msg('o-2', 'assistant', '적어 두었어요.', NOW - 40 * DAY + 2000)];
    const far = Array.from({ length: 12 }, (_, i) => talk(`r-${i}`, sea, [msg(`f-${i}`, 'user', `배선 ${i}번`, NOW - (30 - i) * DAY)], { createdAt: NOW - (30 - i) * DAY, updatedAt: NOW - (30 - i) * DAY }));
    const unread = talk('r-old', sky, [], { localConversationId: 'l-old', createdAt: NOW - 40 * DAY, updatedAt: NOW - 40 * DAY });
    await page('talk.show(args[0])', { threads: [open(), ...far, unread], active: 'r-sky', words: { 'r-old': old } });
    await page('talk.open()');
    await page('talk.found(args[0], args[1])', '도장 견적', [stored('r-old', 'o-1', '작년 도장 견적은 삼백만 원', '도장 견적')]);
    assert.equal(await page('talk.log.querySelectorAll("[data-message-id=o-1]").length'), 0);
    await page('(talk.find("chat-talk-search-open")[0].focus(), talk.find("chat-talk-search-open")[0].click(), talk.rest(120))');
    assert.deepEqual(await page('[talk.inSight("o-1"), talk.log.querySelector("[data-message-id=o-1]").classList.contains("egd-codex-message-row-revealed"), window.inside("state").codex.revealMessage, window.inside("state").codex.activeThreadId, notices]'), [true, true, null, 'r-sky', []]);
    assert.deepEqual(await page('[talk.field.value, talk.rows().length, document.activeElement.dataset.testid]'), ['도장 견적', 1, 'chat-talk-search-open'], 'the search stays open for the next one, and the keys where they were');
    // One already on the screen is only brought into view.
    await page('talk.found("견적 4번", [])');
    await page('(talk.find("chat-talk-search-open")[0].click(), talk.rest(60))');
    assert.equal(await page('talk.inSight("m-4")'), true);
    // One that cannot be read says so.
    await page('talk.found(args[0], args[1])', '사라진 말', [stored('r-gone', 'g-1', '사라진 말', '사라진 말')]);
    await page('(talk.find("chat-talk-search-open")[0].click(), talk.rest(60))');
    assert.equal((await page('notices')).length, 1);
  });
});

test('a syllable on its way is not lost to a redraw, the Enter that ends it asks nothing twice, and closing lets everything go on', async t => {
  await onTheDesk(t, async page => {
    const compose = type => page('(talk.field.dispatchEvent(new CompositionEvent(args[0], { bubbles: true })), talk.rest())', type);
    await page('talk.show(args[0])', { threads: [open()], active: 'r-sky' });
    await page('talk.open()');
    await compose('compositionstart');
    await page('talk.type("견ㅈ", { composing: true })');
    await page('(window.field = talk.field, talk.redraw(), talk.rest())');
    assert.deepEqual(await page('[window.field === talk.field && window.field.isConnected, document.activeElement === talk.field, talk.mounted.waits()]'), [true, true, [true, true]], 'what came in waits');
    await page('(talk.key("Enter", { isComposing: true, keyCode: 229 }), talk.key("Escape", { isComposing: true, keyCode: 229 }), talk.rest())');
    assert.equal(await page('document.querySelectorAll(args[0]).length', PANEL), 1);
    await page('(talk.field.value = "견적", 0)');
    await compose('compositionend');
    assert.deepEqual(await page('[talk.mounted.waits(), talk.field.value, document.activeElement === talk.field, talk.rows().length > 0]'), [[false, false], '견적', true, true], 'then it is drawn, with the field as it was');
    await page('talk.asked()');
    assert.deepEqual(await page('answers.asks.map(ask => ask.page.q)'), ['견적']);
    // A redraw keeps what was found, as far down as it was, and the keys in it.
    await page('(answers.asks[0].answer([]), talk.rest())');
    assert.ok(await page('(() => { const list = talk.find("chat-talk-search-results")[0]; list.scrollTop = 90; return list.scrollTop; })()') > 40);
    await page('talk.rest(60)');
    await page('(talk.find("chat-talk-search-open")[3].focus({ preventScroll: true }), window.kept = [talk.find("chat-talk-search-results")[0].scrollTop, document.activeElement.dataset.focusKey], talk.redraw(), talk.rest())');
    assert.deepEqual(await page('[talk.find("chat-talk-search-results")[0].scrollTop, document.activeElement.dataset.focusKey]'), await page('window.kept'));
    // Taken away in the middle of a syllable, it holds nothing back.
    await page('talk.field.focus()');
    await compose('compositionstart');
    await page('(talk.redraw(), talk.press(talk.input), talk.rest())');
    assert.deepEqual(await page('[document.querySelectorAll(args[0]).length, talk.mounted.waits()]', PANEL), [0, [false, false]]);
  });
});

test('it closes on a press elsewhere and with the talk, and stays while what was found is read on', async t => {
  await onTheDesk(t, async page => {
    const panels = () => page('document.querySelectorAll(args[0]).length', PANEL);
    await page('talk.show(args[0])', { threads: [open()], active: 'r-sky' });
    for (const [what, act, left] of [['the field', 'talk.press(talk.field)', 1], ['its toggle', 'talk.press(talk.find("chat-talk-search-toggle")[0])', 1], ['the wheel over the talk', 'talk.wheel(talk.log)', 1], ['the wheel over the results', 'talk.wheel(document.querySelector(".egd-codex-talk-search"))', 1],
      ['a pinch', 'talk.wheel(talk.log, { ctrlKey: true })', 0], ['the wheel over the Desk', 'talk.wheel(document.getElementById("egd-canvas-viewport"))', 0], ['the composer', 'talk.press(talk.input)', 0], ['the Desk', 'talk.press(document.getElementById("egd-canvas-viewport"))', 0],
      ['the toggle once more', 'talk.find("chat-talk-search-toggle")[0].click()', 0], ['its own button', 'talk.find("chat-talk-search-close")[0].click()', 0], ['back in the list', '(window.inside("state").codex.hudView = "list", talk.redraw())', 0]]) {
      await page('(window.inside("state").codex.hudView = "conversation", talk.redraw())');
      if (!await panels()) await page('talk.open()');
      assert.equal(await panels(), 1, what);
      await page(`(${act}, talk.rest())`);
      assert.equal(await panels(), left, what);
    }
  });
});

test('away from the bridge the loaded words stand in and say so; asked once more it finds the rest, and older ones page by page', async t => {
  await onTheDesk(t, async page => {
    await page('talk.show(args[0])', { threads: [open()], active: 'r-sky' });
    await page('talk.open()');
    await page('talk.type("견적 4번")');
    await page('talk.asked()');
    await page('(answers.asks[0].fail(), talk.rest())');
    assert.deepEqual(await page('[talk.rows().length, talk.words("chat-talk-search-state"), talk.words("chat-talk-search-retry")]'), [1, ['지금은 이 화면에 불러온 말에서만 찾았습니다'], ['다시 찾기']]);
    assert.deepEqual(await page('talk.wrong(args[0])', PANEL), []);
    await page('(answers.hasMore = true, talk.find("chat-talk-search-retry")[0].focus(), talk.find("chat-talk-search-retry")[0].click(), talk.rest())');
    await page('(answers.asks[1].answer(args[0]), talk.rest())', [stored('r-sky', 'm-4', '견적 4번 줄을 확인해 줘', '견적 4번', { ts: NOW - DAY + 4000 })]);
    assert.deepEqual(await page('[talk.words("chat-talk-search-state"), talk.words("chat-talk-search-more"), document.activeElement === talk.field]'), [['1개를 찾았습니다'], ['더 이전 말에서 찾기'], true], 'the button that was pressed is gone: the keys are back in the field');
    await page('(answers.hasMore = false, talk.find("chat-talk-search-more")[0].click(), talk.rest())');
    assert.deepEqual(await page('[answers.asks[2].page.cursor, talk.words("chat-talk-search-more")]'), ['older', ['찾는 중…']]);
    await page('(answers.asks[2].answer(args[0]), talk.rest())', [stored('r-old', 'o-1', '작년 견적 4번', '견적 4번')]);
    assert.deepEqual(await page('[talk.rows().length, talk.find("chat-talk-search-more").length]'), [2, 0]);
    await page('talk.show(args[0])', { threads: [open()], active: 'r-sky', connected: false });
    await page('talk.open()');
    await page('talk.type("견적 4번")');
    await page('talk.rest(260)');
    assert.deepEqual(await page('[answers.asks.length, talk.rows().length, talk.find("chat-talk-search-retry").length]'), [0, 1, 1]);
  });
});

test('past words put on the next message stand over the composer of that talk, up to three, and come off one by one', async t => {
  await onTheDesk(t, async page => {
    const rows = [1, 2, 3, 4].map(n => stored('r-old', `o-${n}`, `도장 견적 ${n}차: 구름상사 상반기 덕트 교체 공사에 들어가는 도장까지 모두 넣어서 삼백만 원`, '도장 견적', { ts: NOW - (40 + n) * DAY }));
    for (const dark of [false, true]) for (const width of [320, 420]) {
      const at = `${width} ${dark}`;
      await page('talk.show(args[0])', { threads: [open(), talk('r-sea', sea, [msg('s-1', 'user', '배선', NOW - 2 * DAY)])], active: 'r-sky', width, dark });
      await page('(window.inside("agentQuotedTalk")().clear("r-sky"), talk.redraw())');
      assert.equal(await page('document.querySelector(args[0]).getBoundingClientRect().height', CHIPS), 0, 'nothing put on it takes no room');
      await page('talk.open()');
      await page('talk.found("도장 견적", args[0])', rows);
      for (const n of [0, 1, 2]) await page('(talk.find("chat-talk-search-quote")[args[0]].focus(), talk.find("chat-talk-search-quote")[args[0]].click(), talk.rest())', n);
      assert.deepEqual(await page('[talk.find("chat-talk-search-quote").map(node => [node.textContent, node.getAttribute("aria-disabled")]), talk.find("chat-quoted-talk-chip").length, document.activeElement.dataset.testid, talk.sized > 0]'),
        [[['붙였습니다', 'true'], ['붙였습니다', 'true'], ['붙였습니다', 'true'], ['이번 말에 붙이기', 'true']], 3, 'chat-talk-search-quote', true], at);
      await page('(talk.find("chat-talk-search-quote")[3].click(), talk.rest())');
      assert.equal(await page('talk.find("chat-quoted-talk-chip").length'), 3, 'no more than the bridge takes');
      assert.deepEqual(await page('talk.wrong(args[0], args[1])', CHIPS, PANEL), [], at);
      assert.ok(await page('talk.find("chat-quoted-talk-chip").every(chip => talk.contrast(chip.querySelector(".egd-codex-talk-search-chip-from")) >= 4.5 && talk.contrast(chip.querySelector(".egd-codex-talk-search-chip-words")) >= 4.5)'), at);
      await page('(talk.press(talk.find("chat-quoted-talk-remove")[0]), talk.find("chat-quoted-talk-remove")[0].click(), talk.rest())');
      assert.deepEqual(await page('[talk.find("chat-quoted-talk-chip").length, document.activeElement === talk.input, talk.words("chat-talk-search-quote")]'), [2, true, ['이번 말에 붙이기', '붙였습니다', '붙였습니다', '이번 말에 붙이기']], `${at}: the open search knows`);
      // They belong to the talk they were put on, and stay through a redraw.
      await page('(window.inside("state").codex.activeThreadId = "r-sea", talk.redraw())');
      assert.equal(await page('talk.find("chat-quoted-talk-chip").length'), 0);
      assert.deepEqual(await page('[...new Set(talk.words("chat-talk-search-quote"))]'), ['이번 말에 붙이기']);
      await page('(window.inside("state").codex.activeThreadId = "r-sky", talk.redraw())');
      assert.equal(await page('talk.find("chat-quoted-talk-chip").length'), 2);
    }
  });
});
