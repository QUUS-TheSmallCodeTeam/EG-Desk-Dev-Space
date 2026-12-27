import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'

// The owner's Desk had 131 rooms and 130 of them read "Codex": the list, ⌘K and the head of a chat could not tell one from another.
const room = (title, ...said) => ({ id: 'r', type: 'dm', title, messages: said.map((content, i) => ({ id: `m${i}`, role: 'user', content })) })
const shown = (title, ...said) => ChatState.roomShownName(room(title, ...said))

test('a room nobody named goes by the first thing the person wrote in it', () => {
  assert.equal(shown('Codex', '견적 봐 줘', '납기도'), '견적 봐 줘')
  for (const title of ['Codex 12', 'Claude', 'Claude 3', 'Antigravity 7', '새 대화', '']) assert.equal(shown(title, '견적 봐 줘'), '견적 봐 줘', title)
  assert.equal(ChatState.roomShownName({ type: 'dm', title: 'Codex', messages: [{ role: 'assistant', content: '무엇을 도울까요?' }, { role: 'user', content: '납기 확인' }] }), '납기 확인')
})

test('a name the person gave, a group and a room with no words yet keep their own name', () => {
  for (const title of ['개발 채팅', 'Codex 회의', 'Claude 3 (분기)', '리서처']) assert.equal(shown(title, '견적 봐 줘'), title)
  assert.equal(ChatState.roomShownName({ ...room('Codex', '견적 봐 줘'), type: 'group' }), 'Codex')
  assert.equal(shown('Codex 4'), 'Codex 4')
  assert.equal(shown('Codex 4', '', '   ', '***'), 'Codex 4')
  for (const odd of [null, undefined, {}, { type: 'dm' }, { type: 'dm', title: 'Codex', messages: 'x' }]) assert.equal(typeof ChatState.roomShownName(odd), 'string')
})

test('the name is one short plain line', () => {
  assert.equal(shown('Codex', '## **견적** 정리\n- 품목'), '견적 정리')
  assert.equal(shown('Codex', '\n\n1. 납기 확인\n2. 단가'), '납기 확인')
  assert.equal(shown('Codex', '@Codex @Claude 표 좀 봐줘'), '표 좀 봐줘')
  assert.equal(shown('Codex', 'https://www.example.com/a 요약해줘'), 'example.com/a 요약해줘')
  assert.equal(shown('Codex', '[계약서](https://example.com/x) 읽어줘'), '계약서 읽어줘')
  const long = shown('Codex', '가'.repeat(90)); assert.equal(long, `${'가'.repeat(39)}…`)
  assert.equal(shown('Codex', `${'가'.repeat(38)}😀😀`), `${'가'.repeat(38)}…`, 'a character is never cut in half')
  assert.ok(!shown('Codex', '비밀번호: hunter2hunter2 로 들어가줘').includes('hunter2'), 'a password typed in the first line does not become the name')
  for (const said of ['**비밀번호**: hunter2hunter2', '`password`: hunter2hunter2', '-----BEGIN RSA PRIVATE KEY-----\nhunter2hunter2\n-----END RSA PRIVATE KEY-----\n확인해줘']) assert.ok(!shown('Codex', said).includes('hunter2'), said)
})

test('every place that shows a room goes through that name, and what is stored does not', () => {
  const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const body = name => { const at = js.indexOf(name); assert.ok(at > 0, name); return js.slice(at, at + 1800) }
  for (const name of ['function chatConversationIdentity(', 'function codexThreadRowLabel(', 'function codexThreadMatchesQuery(', 'function buildRailSearchThreadResults(', 'function ontologyHumanRoomName(', 'renameThread(threadId) {', 'deleteThread(threadId) {']) assert.match(body(name), /ChatState\.roomShownName\?\.\(thread\)/, name)
  assert.match(js, /'egd-codex-thread-title' \}, roomName\)/)
  assert.match(js, /'aria-label': `\$\{roomName\} 대화방 메뉴`/)
  assert.match(js, /'egd-codex-thread-active-title' \}, ChatState\.roomShownName\?\.\(activeThread\)/)
  assert.equal((js.match(/`[^`\n]*\$\{(?:thread|activeThread)\.title\}[^`\n]*[가-힣][^`\n]*`/g) || []).join('\n'), '', 'no sentence on screen uses the stored title directly')
  assert.match(js, /: thread\.title;\s*\n\s*return \{\s*\n\s*\.\.\.normalizeChatRequestProjectDraft\(thread\),/, 'the saved room keeps its own title')
})

// The Desk an Agent reads and the cards a Brief lists carry card titles. A room's first question must not travel there under the name of a title.
test('what an Agent and a Brief are told a chat card is called stays the stored name', () => {
  const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const cut = name => { const at = js.indexOf(`  function ${name}(`), end = js.indexOf('\n  }\n', at); assert.ok(at > 0 && end > at, name); return js.slice(at, end + 4) }
  const chat = { id: 'chat-1', hidden: false, _chatStoredTitle: 'Codex', dataset: {}, classList: { contains: c => c === 'egd-chat-card' }, getAttribute: () => null,
    querySelector: sel => (sel.includes('.egd-chat-card-title') ? { textContent: '한빛전기 견적 봐 줘' } : null), querySelectorAll: () => [] }
  const layer = { querySelectorAll: sel => (sel.includes('entity-frame') ? [] : [chat]) }
  const document = { querySelectorAll: () => [chat], querySelector: () => layer, getElementById: () => layer }
  const base = { document, persistentEntityGeometry: () => ({ x: 0, y: 0, width: 10, height: 10 }), cardKindForPersistence: () => 'chat', sanitizeInspectText: x => x, state: {}, liveCanvasCardWorldRect: () => ({ x: 0, y: 0, width: 10, height: 10 }), visualBriefCardGeometry: () => null }
  const brief = new Function(...Object.keys(base), `${cut('collectOpenCardsForSpatialBrief')}; return collectOpenCardsForSpatialBrief()`)(...Object.values(base))
  assert.equal(brief.find(x => x.id === 'chat-1')?.title, 'Codex')
  const topo = cut('collectLiveDeskTopographyState'), loop = topo.slice(topo.indexOf('const cards = [];'), topo.indexOf('const frames ='))
  const cards = new Function(...Object.keys(base), `${loop}; return cards`)(...Object.values(base))
  assert.deepEqual(cards.map(x => x.title), ['Codex'])
})
