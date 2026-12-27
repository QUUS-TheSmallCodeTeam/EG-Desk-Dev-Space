// 2026-12-24: the Codex on the person's Mac was newer than the builds EG-Desk knows. Its conversations went on without one EG-Desk tool and nothing said so; a web card
// was refused in English. What cannot be done, and what works instead, is one Korean line where the person writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (start, end) => { const i = source.indexOf(start), j = source.indexOf(end, i); assert.ok(i >= 0 && j > i, start); return source.slice(i, j); };
const codexRow = (extra = {}) => ({ id: 'codex', label: 'Codex', status: 'ready', installed: true, version: '0.181.0', versionSupported: false, versionStatus: 'untested', isDefault: true, ...extra });
const claudeRow = (status = 'ready') => ({ id: 'claude', label: 'Claude', status, installed: status !== 'notInstalled', profiles: [] });
const codex = (engines, extra = {}) => ({ connected: true, authStatus: { isLoggedIn: true }, engines, ...extra });
const room = (extra = {}) => ({ id: 'room', type: 'dm', messages: [], ...extra });
const CANNOT = '지금 설치된 Codex로는 카드를 읽거나 만들 수 없습니다.';
const WITH_CLAUDE = `${CANNOT} 카드로 할 일은 새 대화에서 Claude로 보내 주세요.`;

test('a Codex whose tools EG-Desk cannot open is said in one line, with the step that works on this computer', () => {
  const say = (engines, thread = room(), extra) => ChatState.codexCardToolsNotice(thread, codex(engines, extra));
  assert.equal(say([codexRow(), claudeRow()]), WITH_CLAUDE);
  assert.equal(say([codexRow(), claudeRow()], room({ conversationId: 'c1', engineId: 'codex' })), WITH_CLAUDE, 'a conversation already going too');
  assert.equal(say([codexRow(), claudeRow('notInstalled')]), CANNOT, 'no Claude here: nothing is promised');
  assert.equal(say([codexRow()]), CANNOT);
  assert.equal(say([codexRow({ versionStatus: 'unsupported', version: '0.130.0' })]), `${CANNOT} Codex를 업데이트한 뒤 다시 확인해 주세요.`, 'only an old build is helped by an update');
});

test('nothing is said where it is not so, or not known', () => {
  const quiet = (engines, thread = room(), extra) => assert.equal(ChatState.codexCardToolsNotice(thread, codex(engines, extra)), null);
  quiet([codexRow({ versionSupported: true }), claudeRow()]);
  quiet([codexRow({ versionSupported: null, version: null }), claudeRow()]); // the version is still being read
  quiet([codexRow({ status: 'starting' }), claudeRow()]);
  quiet([codexRow({ status: 'loginRequired' }), claudeRow()]); // the login line comes first
  quiet([codexRow(), claudeRow()], room({ engineId: 'claude' }));
  quiet([codexRow(), claudeRow()], room({ engineProfileId: 'codex-work' })); // another account runs its own Codex, and nothing is known of it
  quiet([codexRow(), claudeRow()], room(), { connected: false });
  quiet(null);
  assert.equal(ChatState.codexCardToolsNotice(null, codex([codexRow()])), null);
  assert.equal(ChatState.codexCardToolsNotice(room(), null), null);
});

test('a conversation on an added account says it too, as far as its own Codex is known', () => {
  const say = (version, extra = {}, engines = []) => ChatState.codexCardToolsNotice(room({ engineProfileId: 'codex-work' }),
    codex([codexRow({ profiles: [{ id: 'codex-default' }, { id: 'codex-work', owned: true, auth: { status: 'signedIn' }, version }], ...extra }), ...engines]));
  assert.equal(say('0.181.0'), CANNOT);
  assert.equal(say('0.181.0', {}, [claudeRow()]), WITH_CLAUDE);
  assert.equal(say('0.181.0', { status: 'loginRequired' }), CANNOT, 'the default account being signed out does not matter here');
  assert.equal(say('0.180.0'), null, 'another build: whether its tools open is not known here');
  assert.equal(say(null), null, 'signed out or not running yet');
  assert.equal(say(null, { version: null }), null, 'two unknown builds are not the same build');
  assert.equal(say('0.181.0', { versionSupported: true }), null);
});

test('a Codex that could not be checked is not called one that cannot: the line says so, and the message goes as with closed tools', () => {
  const unread = codexRow({ version: '0.180.0', versionSupported: null, versionStatus: 'untested' }), asked = { ...unread, versionCheck: 'unfinished' };
  const say = (row, thread = room()) => ChatState.codexCardToolsNotice(thread, codex([row, claudeRow()]));
  assert.equal(say(unread), null, 'it is asked again first');
  assert.equal(say(asked), 'Codex를 확인하지 못해 지금은 카드를 읽거나 만들 수 없습니다. 계속 그러면 EG-Desk를 껐다 켜 주세요.');
  assert.equal(say({ ...asked, status: 'loginRequired' }), null);
  assert.equal(say(asked, room({ engineProfileId: 'codex-work' })), null, "an added account's Codex is another one");
  // What was known of the Codex before (open) does not stand for this one.
  const auth = { isLoggedIn: true, authMode: 'chatgpt', accountEmail: 'fixture\x40example.test', identityStatus: 'known' };
  const state = row => codex([row], { authStatus: auth, nativeSchemaMatch: true, contextCapabilities: ['native-dynamic-tools'] });
  assert.equal(ChatState.contextCapabilitiesForRequest({}, auth, [], state(unread)), null);
  assert.equal(ChatState.contextCapabilitiesForRequest({}, auth, [], state(codexRow({ versionSupported: true })))?.read, true);
  // Picked material is refused with a cause that is so.
  const withheld = { code: 'NATIVE_SCHEMA_MISMATCH', message: 'withheld' };
  assert.equal(ChatState.bridgeErrorDisplayText(withheld, codex([unread])), 'Codex를 아직 확인하지 못해 첨부를 함께 보낼 수 없습니다. 잠시 뒤 다시 보내거나, 첨부를 빼고 보내 주세요.');
  assert.match(ChatState.bridgeErrorDisplayText(withheld, codex([codexRow()])), /^지금 설치된 Codex로는/);
});

// The check ends, or a new EG-Desk knows the build: new conversations take the tools, and one that began before goes on without them, whatever is asked of it.
test('a conversation that began while the tools were closed says so when they are open again, and that a new one has them', () => {
  const WITHOUT = '이 대화는 카드를 읽거나 만드는 도구 없이 시작되었습니다. 카드로 할 일은 새 대화에서 보내 주세요.';
  const auth = { isLoggedIn: true, authMode: 'chatgpt', accountEmail: 'fixture\x40example.test', identityStatus: 'known' };
  const open = codexRow({ version: '0.180.0', versionSupported: true, versionStatus: 'supported' });
  const state = (row = open, extra = {}) => codex([row, claudeRow()], { authStatus: auth, ...extra });
  const said = [{ role: 'user', content: '안녕', status: 'complete' }, { role: 'assistant', content: '네', status: 'complete', runId: 'r1' }];
  const begun = (extra = {}) => room({ conversationId: 'c1', engineId: 'codex', messages: said, ...extra });
  const say = (thread, given = state()) => ChatState.codexCardToolsNotice(thread, given);
  assert.equal(say(begun()), WITHOUT);
  assert.equal(say(begun(), state({ ...open, versionSupported: null })), null, 'not while the check goes on');
  assert.equal(say(begun(), state({ ...open, versionSupported: null, versionCheck: 'unfinished' })), 'Codex를 확인하지 못해 지금은 카드를 읽거나 만들 수 없습니다. 계속 그러면 EG-Desk를 껐다 켜 주세요.');
  // A healthy new conversation gets its number first and the mark a moment later: nothing is said before its first answer is whole.
  assert.equal(say(room()), null);
  assert.equal(say(begun({ messages: [said[0]] })), null);
  assert.equal(say(begun({ messages: [said[0], { ...said[1], status: 'streaming' }] })), null);
  assert.equal(say(begun({ contextToolsAvailable: true })), null);
  assert.equal(say(begun({ messages: [said[0], { ...said[1], boardMemberProfileId: 'agent-1' }] })), null, "a called Agent's answer has its own conversation");
  // A branch is not where the conversation began; and where a new conversation would not have the tools either, none is promised.
  assert.equal(say(begun({ forkedFrom: { conversationId: 'c0' } })), null);
  assert.equal(say(begun(), state(open, { authStatus: { isLoggedIn: false } })), null);
  assert.equal(say(begun({ engineId: 'claude' })), null);
  // An added account's Codex: as far as it is known to be the same build.
  const added = version => state({ ...open, profiles: [{ id: 'codex-default' }, { id: 'codex-work', owned: true, auth: { status: 'signedIn', account: 'work\x40example.test' }, version }] }, { roomAccountMode: 'on' });
  assert.equal(say(begun({ engineProfileId: 'codex-work' }), added('0.180.0')), WITHOUT);
  assert.equal(say(begun({ engineProfileId: 'codex-work' }), added('0.181.0')), null);
  assert.equal(say(begun({ engineProfileId: 'codex-work' }), added(null)), null);
});

test('the line stands in the talk, quiet, and steps aside for trouble of Codex itself', () => {
  const block = between('        const cardToolsText = ', '        if (lifecyclePatch) {');
  const el = (tag, props = {}, ...children) => ({ tag, props, children });
  const draw = state => { const added = []; new Function('codex', 'activeThread', 'ChatState', 'el', 'conversation', block)(state, room(), ChatState, el, { appendChild: node => added.push(node) }); return added; };
  const [line, ...more] = draw(codex([codexRow(), claudeRow()]));
  assert.deepEqual([line.props.role, line.props.data.testid, line.props.class, line.children[0].children[0], more.length], ['status', 'chat-codex-card-tools', 'egd-codex-run-status', WITH_CLAUDE, 0]);
  assert.deepEqual(draw(codex([codexRow({ versionSupported: true }), claudeRow()])), []);
  assert.deepEqual(draw(codex([codexRow(), claudeRow()], { error: 'fetch failed' })), []);
});

test('what was refused because of that Codex is said in Korean, with what to do; Claude is named only where it can take it', () => {
  const web = 'Bounded execution requires a verified native policy contract';
  const withheld = { code: 'NATIVE_SCHEMA_MISMATCH', message: 'Context access was rejected or unavailable; its raw diagnostic was withheld.' };
  const has = codex([codexRow(), claudeRow()], { chatCapabilities: ['send', 'claude-browser'] });
  const WEB = '지금 설치된 Codex로는 웹 카드를 함께 보낼 수 없습니다. 붙인 웹 카드를 떼고 보내', FILE = '지금 설치된 Codex로는 첨부를 함께 보낼 수 없습니다. 첨부를 빼고 보내';
  assert.deepEqual(ChatState.chatOperationalNotice(web, { codex: has }), { text: `${WEB}거나, 새 대화에서 Claude로 보내 주세요.`, detail: web });
  const text = ChatState.bridgeErrorDisplayText(withheld, has); // the bridge withholds the words of a context refusal; its code says it
  assert.equal(text, `${FILE}거나, 새 대화에서 Claude로 보내 주세요.`);
  assert.deepEqual(ChatState.chatOperationalNotice(text), { text, detail: null });
  // No Claude to choose here, signed out or not known: the step that works stands alone.
  for (const none of [codex([codexRow(), claudeRow('notInstalled')]), codex([codexRow(), claudeRow('loginRequired')]), codex([codexRow()]), codex(null), null, undefined]) {
    assert.equal(ChatState.chatOperationalNotice(web, { codex: none }).text, `${WEB} 주세요.`);
    assert.equal(ChatState.bridgeErrorDisplayText(withheld, none), `${FILE} 주세요.`);
  }
  // Claude is here but this EG-Desk does not hand it web cards: sent there, the card would be refused again.
  const noCards = codex([codexRow(), claudeRow()], { chatCapabilities: ['send'] });
  assert.equal(ChatState.chatOperationalNotice(web, { codex: noCards }).text, `${WEB} 주세요.`);
  assert.match(ChatState.bridgeErrorDisplayText(withheld, noCards), /Claude로 보내 주세요/);
});

test('the refusal under the composer is said with what this computer has', () => {
  assert.match(source, /ChatState\.chatOperationalNotice\(activeThread\.sendError \|\| operateBlocked, \{ codex \}\)/);
  const block = between('        const operateBlocked = activeThread.sendError', '        const memoSendNotice = ');
  const el = (tag, props = {}, ...children) => ({ tag, props, children });
  const shown = state => { const added = []; new Function('codex', 'activeThread', 'ChatState', 'el', 'conversation', 'codexBridge', 'sendNoticeDetailsThreadId', block)(
    state, room({ sendError: 'Bounded execution requires a verified native policy contract' }), ChatState, el, { appendChild: node => added.push(node) }, {}, null); return added[0].children[0].children[0]; };
  assert.doesNotMatch(shown(codex([codexRow(), claudeRow('notInstalled')], { chatCapabilities: ['claude-browser'] })), /Claude/);
  assert.match(shown(codex([codexRow(), claudeRow()], { chatCapabilities: ['claude-browser'] })), /Claude로 보내 주세요/);
  assert.match(source, /ChatState\.bridgeErrorDisplayText\(error, state\.codex\) : null; if \(bridgeText\)/, 'the send itself too');
});

// Codex takes its tools only when a conversation starts, so one begun on a build EG-Desk could not open stays without them after that is mended.
// The same refusal meets a conversation that did read material before, with the tools of an older EG-Desk: the words do not say how it began.
test('a conversation whose tools are not the ones of now says that a new one can take the material', () => {
  const text = ChatState.claudeContextSendErrorText('CONTEXT_TOOLS_UNAVAILABLE', 'codex');
  assert.match(text, /지금의 자료 읽기 도구를 쓸 수 없어 보내지 않았습니다\. 새 대화에서 자료를 붙여 보내 주세요\./);
  assert.doesNotMatch(text, /시작/);
  // Its plain words still go: the screen asks for the tools only where the conversation has them.
  const known = codex([codexRow({ versionSupported: true })], { native: { schemaMatch: true }, authStatus: { isLoggedIn: true, accountKey: 'a' } });
  assert.equal(ChatState.contextCapabilitiesForRequest({ conversationId: 'c1' }, known.authStatus, [], known), null);
});
