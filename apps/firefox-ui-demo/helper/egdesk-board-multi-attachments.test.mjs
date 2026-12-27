// EGDESK_BOARD_MULTI_COLLAB (default off): files and web pages on one Board message, for each member that answers it.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { createAgentReminderService } from './egdesk-agent-reminders.mjs'
import { createChatPictures } from './egdesk-chat-picture.mjs'
import { createWikiAgentMemory, directAgentOf } from './egdesk-wiki-agent-read.mjs'
import { BOARD_ATTACHMENT_ERROR_TEXT, BOARD_MULTI_COLLAB_ERROR_TEXT, MAX_BOARD_ATTACHMENTS, MAX_BOARD_INLINE_CHARS, MAX_BOARD_INLINE_ITEM_CHARS, boardAttachmentLabel, boardAttachmentRefusal, boardInlineBlock, readBoardAttachments } from './egdesk-board-multi-collab.mjs'
import { FLAG, OFF_VALUES, ROOM, multiOn, settle, sourcesWorld, withEnv } from './egdesk-board-multi.support.mjs'

const PAIR = { 'p-jian': { label: '지안', engine: 'codex' }, 'p-doyun': { label: '도윤', engine: 'claude' } }
const SOLO = { 'p-seoyeon': { label: '서연', engine: 'antigravity' } }
const states = out => out.recipients.map(row => [row.profileId, row.status, row.code ?? null])
const inline = turn => { const value = turn?.params.additionalContext?.egdesk_board_attachments?.value; return value === undefined ? null : JSON.parse(value.slice(value.indexOf('\n') + 1)) }
/** Everything one member's engine was told, thread and turns. */
const toldTo = (w, engineId) => JSON.stringify([...w.threadParams, ...w.turns].filter(row => row.engineId === engineId))

test('one member that is not the Lead gets a file and a web page of its own account and conversation', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    const quote = await w.pick(await w.file('desk/견적서.md', '합계 1,250,000원'))
    const out = await w.send('@도윤 이 견적서 봐 줘', { boardAttachments: [quote, w.page('https://example.com/price', '시장 단가 1,100,000원')] })
    assert.deepEqual(states(out), [['p-doyun', 'started', null]])
    const [row] = out.recipients, captures = w.captured(w.turns[0])
    assert.equal(captures.length, 2)
    assert.match(await w.read(row, captures[0].sourceId), /합계 1,250,000원/)
    assert.match(await w.read(row, captures[1].sourceId), /시장 단가 1,100,000원/)
    assert.equal(await w.kept('codex:synthetic:default'), 0, 'nothing is kept for the room account')
    assert.equal(inline(w.turns[0]), null)
  })
})

test('three engines: Codex and Claude read their own copies with their own tools, Antigravity gets the text; all of them the content of the moment it was sent', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    const file = await w.file('desk/견적서.md', '합계 1,250,000원'), page = w.page('https://example.com/price?id=7', '시장 단가 1,100,000원')
    const out = await w.send('@지안 @도윤 @서연 비교해 줘', { boardAttachments: [await w.pick(file), page] })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'deferred', 'BOARD_PEER_TURN_WAIT'], ['p-seoyeon', 'deferred', 'BOARD_PEER_TURN_WAIT']])
    const jian = out.recipients[0], mine = w.captured(w.turnOf('p-jian'))
    assert.equal(mine.length, 2)
    await fs.writeFile(file, '합계 9원') // what an earlier member does to the file meanwhile
    await w.answer(jian, '단가가 높습니다.')
    const doyun = await w.next('p-doyun'), theirs = w.captured(w.turnOf('p-doyun'))
    assert.equal(theirs.length, 2)
    assert.equal(new Set([...mine, ...theirs].map(capture => capture.sourceId)).size, 4, 'each has copies of its own')
    assert.match(await w.read(doyun, theirs[0].sourceId), /합계 1,250,000원/)
    assert.match(await w.read(doyun, mine[0].sourceId), /CONTEXT_NOT_FOUND|CONTEXT_FORBIDDEN/, 'and cannot open those of another account')
    await w.answer(doyun, '저도 그렇게 봅니다.')
    await w.next('p-seoyeon')
    const turn = w.turnOf('p-seoyeon'), given = turn.params.additionalContext.egdesk_board_attachments
    assert.equal(given.kind, 'untrusted')
    assert.deepEqual(inline(turn), [{ kind: 'file', name: '견적서.md', text: '합계 1,250,000원' }, { kind: 'browser', name: '열어 둔 웹 페이지', host: 'example.com', text: '시장 단가 1,100,000원' }])
    assert.equal(turn.params.additionalContext.egdesk_context, undefined)
    assert.equal(toldTo(w, 'antigravity').includes(w.base), false, 'no local path')
    assert.deepEqual(w.quotes(turn).map(quote => quote.author), ['지안', '도윤'])
  })
})

test('two Codex members on different accounts each read their own copy', async t => {
  await multiOn(async () => {
    const team = { 'p-jian': { label: '지안', engine: 'codex' }, 'p-minho': { label: '민호', engine: 'codex', engineProfileId: 'codex-work0001' } }
    const w = await sourcesWorld(t, { team, codexSlots: ['codex-work0001'] })
    const out = await w.send('@지안 @민호 확인해 줘', { boardAttachments: [await w.pick(await w.file('desk/원가표.csv', '품목,원가\n나사,30'))] })
    assert.match(await w.read(out.recipients[0], w.captured(w.turnOf('p-jian'))[0].sourceId), /나사,30/)
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-minho', 'started', null]], JSON.stringify(out.recipients))
    const minho = await w.next('p-minho'), turn = w.turnOf('p-minho')
    assert.equal(turn.slot, 'codex-work0001')
    assert.match(await w.read(minho, w.captured(turn)[0].sourceId), /나사,30/)
    assert.equal(await w.kept('codex:synthetic:default'), 1)
  })
})

test('a project taken back from one member: that member alone is refused, by the file\'s name, and learns nothing of it', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    const secret = await w.file('cost/내부원가표.csv', '마진 42퍼센트'), open = await w.file('desk/견적서.md', '공용 견적')
    const project = await w.entrust('p-jian', 'cost')
    await w.entrust('p-doyun', 'cost')
    await w.withdraw('p-doyun', project)
    const out = await w.send('@지안 @도윤 비교해 줘', { boardAttachments: [await w.pick(secret), await w.pick(open)] })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'failed', 'PROJECT_WITHDRAWN']])
    const [jian, doyun] = out.recipients
    assert.deepEqual(doyun.deniedAttachments, [{ label: '내부원가표.csv', code: 'PROJECT_WITHDRAWN' }])
    assert.equal(doyun.error, BOARD_ATTACHMENT_ERROR_TEXT.PROJECT_WITHDRAWN)
    assert.equal(jian.deniedAttachments, undefined)
    assert.equal(w.captured(w.turnOf('p-jian')).length, 2)
    await w.answer(jian, '마진이 42퍼센트입니다.')
    assert.equal(w.turns.length, 1, 'the answer about it does not go to that member either')
    assert.equal(w.started('p-doyun'), null)
    assert.equal(await w.kept(`egdesk-context:claude:${JSON.stringify(['claude-default', 'claude:synthetic:claude-default'])}`), 0, 'no copy was made for it')
  })
})

test('a file of a project that only another Agent has is refused for the others; the Board\'s own files are not', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    const file = await w.file('jian/계약서.md', '계약 조건')
    await w.entrust('p-jian', 'jian')
    const out = await w.send('@지안 @도윤 @서연 봐 줘', { boardAttachments: [await w.pick(file)] })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'failed', 'BOARD_ATTACHMENT_ACCESS_DENIED'], ['p-seoyeon', 'failed', 'BOARD_ATTACHMENT_ACCESS_DENIED']])
    // The same through an open File Card: the working copy knows its own place.
    const { attachment } = await w.draft('jian', '계약서.md')
    await w.answer(out.recipients[0], '봤습니다.')
    const card = await w.send('@지안 @도윤 작업사본도 봐 줘', { boardAttachments: [attachment] })
    assert.deepEqual(states(card), [['p-jian', 'started', null], ['p-doyun', 'failed', 'BOARD_ATTACHMENT_ACCESS_DENIED']])
    assert.deepEqual(card.recipients[1].deniedAttachments, [{ label: '계약서.md', code: 'BOARD_ATTACHMENT_ACCESS_DENIED' }])
    await w.answer(card.recipients[0], '봤습니다.')
    const own = await w.send('@도윤 이건?', { boardAttachments: [await w.pick(await w.file('desk/공지.md', '공지'))] })
    assert.deepEqual(states(own), [['p-doyun', 'started', null]])
  })
})

test('a folder nobody has any more does not hide the project around it: taken back, or another Agent\'s, stays so inside', async t => {
  await multiOn(async () => {
    // The folder around it: 지안 has it, it was taken back from 도윤. Inside: a project that was taken back from 서연.
    const w = await sourcesWorld(t), secret = 'TOP_SECRET_MARGIN_99%'
    const file = await w.file('parent/sub/원가표.csv', secret), around = await w.entrust('p-jian', 'parent')
    await w.entrust('p-doyun', 'parent'); await w.withdraw('p-doyun', around)
    await w.withdraw('p-seoyeon', await w.entrust('p-seoyeon', 'parent/sub'))
    const out = await w.send('@지안 @도윤 @서연 봐 줘', { boardAttachments: [await w.pick(file)] })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'failed', 'PROJECT_WITHDRAWN'], ['p-seoyeon', 'failed', 'PROJECT_WITHDRAWN']])
    assert.match(await w.read(out.recipients[0], w.captured(w.turnOf('p-jian'))[0].sourceId), /TOP_SECRET_MARGIN/, 'the one that has the folder around it still reads it')
    await w.answer(out.recipients[0], '봤습니다.')
    await settle(200)
    assert.deepEqual([w.turns.length, toldTo(w, 'claude').includes(secret), toldTo(w, 'antigravity').includes(secret)], [1, false, false])
  })
  await multiOn(async () => {
    // The folder around it is 지안's alone; the one inside was 지안's too and was taken back.
    const w = await sourcesWorld(t), secret = 'EXCLUSIVE_JIAN_SECRET_888'
    const file = await w.file('parent/sub/원가표.csv', secret)
    await w.entrust('p-jian', 'parent')
    await w.withdraw('p-jian', await w.entrust('p-jian', 'parent/sub'))
    const out = await w.send('@도윤 @서연 봐 줘', { boardAttachments: [await w.pick(file)] })
    assert.deepEqual(states(out), [['p-doyun', 'failed', 'BOARD_ATTACHMENT_ACCESS_DENIED'], ['p-seoyeon', 'failed', 'BOARD_ATTACHMENT_ACCESS_DENIED']])
    assert.equal(w.turns.length, 0)
    assert.deepEqual(states(await w.send('@지안 봐 줘', { boardAttachments: [await w.pick(file)] })), [['p-jian', 'failed', 'PROJECT_WITHDRAWN']], 'and taken back is taken back, whatever is around it')
  })
})

test('a file in a folder the app reads anyway that changes while the copies are made: refused, never two versions of it for two members', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t), file = await w.file('open/안내.md', '원본 V1')
    w.auth = body => { if (body.engineId === 'claude') writeFileSync(file, '변경 V2') }
    const out = await w.send('@지안 @도윤 @서연 봐 줘', { boardAttachments: [w.byPath(file)] })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'failed', 'SOURCE_CHANGED'], ['p-seoyeon', 'failed', 'SOURCE_CHANGED']])
    assert.deepEqual(out.recipients[1].deniedAttachments, [{ label: '안내.md', code: 'SOURCE_CHANGED' }])
    assert.match(await w.read(out.recipients[0], w.captured(w.turnOf('p-jian'))[0].sourceId), /원본 V1/)
  })
})

test('a card of a talk is refused however its kind is written', () => {
  const refusal = (more, boardId = 'B1') => boardAttachmentRefusal({ attachment: { kind: 'board', sourceRef: { kind: 'board', boardId, ...more } }, hidden: false }, boardId)
  for (const kind of ['chat', 'CHAT', 'Dm', ' DM ', 'AUTH']) assert.deepEqual([refusal({ kind }), refusal({ cardKind: kind })], ['BOARD_SCOPE_MISMATCH', 'BOARD_SCOPE_MISMATCH'], kind)
  assert.equal(refusal({ cardKind: 'memo' }), null)
  for (const id of [null, '', '  ', 1]) assert.equal(refusal({ cardKind: 'memo' }, id), 'BOARD_SCOPE_MISMATCH')
})

test('a project taken back while the turn is being prepared: asked again right before it starts, on every engine', async t => {
  for (const [profileId, label] of [['p-jian', '지안'], ['p-doyun', '도윤'], ['p-seoyeon', '서연']]) {
    await multiOn(async () => {
      const w = await sourcesWorld(t)
      const file = await w.file('plan/일정표.md', '납기 3월'), project = await w.entrust(profileId, 'plan')
      const attachment = await w.pick(file)
      w.beforeThread = () => w.withdraw(profileId, project)
      const out = await w.send(`@${label} 봐 줘`, { boardAttachments: [attachment], requestId: `late-${label}` })
      assert.deepEqual(states(out), [[profileId, 'failed', 'PROJECT_WITHDRAWN']])
      assert.deepEqual(out.recipients[0].deniedAttachments, [{ label: '일정표.md', code: 'PROJECT_WITHDRAWN' }])
      assert.equal(w.turns.length, 0)
      w.beforeThread = null
      const again = await w.send(`@${label} 봐 줘`, { boardAttachments: [attachment], requestId: `late-${label}` })
      assert.deepEqual(states(again), [[profileId, 'failed', 'PROJECT_WITHDRAWN']], 'the same request again gets the same answer')
    })
  }
})

test('a member that waits for its turn is asked again when it comes', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    const file = await w.file('plan/일정표.md', '납기 3월'), project = await w.entrust('p-jian', 'plan')
    await w.entrust('p-doyun', 'plan')
    const out = await w.send('@지안 @도윤 봐 줘', { boardAttachments: [await w.pick(file)] })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'deferred', 'BOARD_PEER_TURN_WAIT']])
    await w.withdraw('p-doyun', project)
    await w.answer(out.recipients[0], '3월입니다.')
    assert.equal(w.turns.length, 1)
    const [update] = w.updates()
    assert.deepEqual(update.details.recipients, [{ profileId: 'p-doyun', label: '도윤', requestId: out.recipients[1].requestId, status: 'failed', engineId: 'claude', code: 'PROJECT_WITHDRAWN', error: BOARD_ATTACHMENT_ERROR_TEXT.PROJECT_WITHDRAWN, deniedAttachments: [{ label: '일정표.md', code: 'PROJECT_WITHDRAWN' }] }], 'by the file\'s name, as in the answer of the send')
  })
})

test('what nobody may see stops the message for everyone', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await sourcesWorld(t)
    w.store.setRoomBoard?.({ clientThreadId: ROOM, boardId: 'board-1', ts: 1 })
    const plainFile = await w.pick(await w.file('desk/공지.md', '공지'))
    const refused = async (attachment, code, status) => {
      await assert.rejects(w.send('@지안 @도윤 봐 줘', { boardAttachments: [plainFile, attachment] }), error => {
        assert.equal(error.code, code)
        assert.equal(error.httpStatus, status)
        assert.equal(error.message, BOARD_MULTI_COLLAB_ERROR_TEXT[code] ?? BOARD_ATTACHMENT_ERROR_TEXT[code])
        return true
      }, `${code} ${attachment.label}`)
    }
    for (const name of ['.env', 'id_rsa', 'server.pem', 'credentials.json']) await refused(w.byPath(await w.file(`open/${name}`, 'x')), 'SOURCE_UNAVAILABLE', 403)
    const link = path.join(w.base, 'open/메모.md')
    await fs.symlink(await w.file('open/.env.local', 'TOKEN=1'), link)
    await refused(w.byPath(link), 'SOURCE_UNAVAILABLE', 403)
    await refused(w.byPath(await w.file('desk/고르지 않은 파일.md', 'x')), 'SOURCE_OUTSIDE_ROOT', 403)
    await refused({ ...plainFile, id: 'another-chip' }, 'SOURCE_OUTSIDE_ROOT', 403)
    for (const url of ['https://claude.ai/chat/1', 'https://accounts.google.com/signin', 'https://example.com/login', 'view-source:https://chatgpt.com/', 'file:///etc/hosts', '']) await refused(w.page(url, '본문', { id: 'page' }), 'BOARD_ATTACHMENT_OPAQUE', 409)
    await refused(w.page('https://example.com/', '본문', { privateBrowsing: true }), 'BOARD_ATTACHMENT_OPAQUE', 409)
    await refused(w.card('메모', { boardId: 'board-2' }), 'BOARD_SCOPE_MISMATCH', 409)
    await refused(w.card('메모', { boardId: 'board-1', opaque: true }), 'BOARD_SCOPE_MISMATCH', 409)
    await refused(w.card('메모', { boardId: 'board-1', cardKind: 'chat' }), 'BOARD_SCOPE_MISMATCH', 409)
    assert.equal(w.turns.length, 0)
    assert.equal(await w.kept('codex:synthetic:default'), 0)
    const out = await w.send('@지안 봐 줘', { boardAttachments: [plainFile, w.card('메모', { boardId: 'board-1' }), w.byPath(await w.file('open/안내.md', '앱이 읽는 폴더'))] })
    assert.deepEqual(states(out), [['p-jian', 'started', null]])
    assert.equal(w.captured(w.turns[0]).length, 3)
  }))
})

test('a bound room refuses unverified memo origins before any member gets a copy', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const team = { 'p-a': { label: '담당A', engine: 'antigravity' }, 'p-b': { label: '담당B', engine: 'codex' } }
    const w = await sourcesWorld(t, { team })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    for (const boardId of [undefined, null, '', '  ', 'B2']) {
      const memo = w.card('다른 메모', boardId === undefined ? {} : { boardId })
      await assert.rejects(w.send('@담당A @담당B 확인', { boardAttachments: [memo] }), { code: 'BOARD_SCOPE_MISMATCH', httpStatus: 409 })
    }
    assert.equal(w.turns.length, 0)
    assert.equal(await w.kept('codex:synthetic:default'), 0)
    const out = await w.send('@담당A 확인', { boardAttachments: [w.card('공유 메모', { boardId: 'B1' })] })
    assert.equal(out.accepted, true)
    assert.equal(inline(w.turns[0])[0].text, '공유 메모')
  }))
})

test('a missing or cleared binding never authorizes an anonymous memo', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await sourcesWorld(t, { team: { 'p-a': { label: '담당A', engine: 'antigravity' } } })
    const refused = async () => {
      for (const ref of [{}, { boardId: null }, { boardId: 'B1' }]) {
        await assert.rejects(w.send('@담당A 확인', { boardAttachments: [w.card('메모', ref)] }), { code: 'BOARD_SCOPE_MISMATCH', httpStatus: 409 })
      }
    }
    await refused()
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    await withEnv({ EGDESK_BOARD_THREAD_BIND: undefined }, refused)
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: null, ts: 2 })
    await refused()
    assert.equal(w.turns.length, 0)
  }))
})

test('a binding changed during capture stops copies for all remaining members', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await sourcesWorld(t, { team: { 'p-a': { label: '담당A', engine: 'codex' }, 'p-b': { label: '담당B', engine: 'claude' } } })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    const capture = w.contexts.capture.bind(w.contexts), copies = []
    w.contexts.capture = async (body, ...rest) => {
      copies.push(body.engineId)
      const result = await capture(body, ...rest)
      w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B2', ts: 2 })
      return result
    }
    await assert.rejects(w.send('@담당A @담당B 확인', { boardAttachments: [w.card('메모', { boardId: 'B1' })] }), { code: 'BOARD_SCOPE_MISMATCH', httpStatus: 409 })
    assert.deepEqual(copies, ['codex'])
    assert.equal(w.turns.length, 0)
  }))
})

test('a memo prepared for a waiting member does not cross a change of Board', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const team = { 'p-a': { label: '담당A', engine: 'codex' }, 'p-b': { label: '담당B', engine: 'antigravity' } }
    const w = await sourcesWorld(t, { team })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    const out = await w.send('@담당A @담당B 확인', { boardAttachments: [w.card('처음 보드의 본문', { boardId: 'B1' })] })
    assert.equal(out.recipients[1].code, 'BOARD_PEER_TURN_WAIT')
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B2', ts: 2 })
    await w.answer(out.recipients[0], '확인했어요.')
    assert.equal(w.turns.length, 1)
    assert.equal(w.updates()[0].details.recipients[0].code, 'BOARD_SCOPE_MISMATCH')
  }))
})

test('a hidden memo never names its first line in a refusal', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await sourcesWorld(t, { team: { 'p-a': { label: '담당A', engine: 'antigravity' } } })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    for (const mark of ['private', 'opaque', 'hidden']) for (const target of ['sourceRef', 'attachment']) {
      const memo = { ...w.card('가린 첫 줄\n가린 본문', { boardId: 'B1' }), label: '가린 첫 줄' }
      const marked = target === 'sourceRef' ? memo.sourceRef : memo
      marked[mark] = true
      await assert.rejects(w.send('@담당A 확인', { boardAttachments: [memo] }), {
        code: 'BOARD_SCOPE_MISMATCH', httpStatus: 409, deniedAttachments: [{ label: '비공개 메모', code: 'BOARD_SCOPE_MISMATCH' }],
      })
    }
    assert.equal(w.turns.length, 0)
    assert.doesNotMatch(JSON.stringify(w.events), /가린 첫 줄|가린 본문/)
  }))
})

test('memo privacy flags include numeric and string marks on the capture and its parts', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await sourcesWorld(t, { team: { 'p-a': { label: '담당A', engine: 'antigravity' } } })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    for (const mark of ['private', 'hidden', 'opaque', 'isPrivate', 'dataPrivate', 'dataSensitive', 'ownerPrivateDm', 'userExcluded']) {
      for (const value of [true, 1, '1', 'true', 'yes', {}]) {
        const memo = w.card('보호할 내용', { boardId: 'B1' })
        for (const part of [memo, memo.sourceRef, memo.content, memo.captureScope]) {
          part[mark] = value
          const [source] = readBoardAttachments([memo]).sources
          assert.equal(boardAttachmentRefusal(source, 'B1'), 'BOARD_SCOPE_MISMATCH', mark)
          assert.equal(boardAttachmentLabel(source), '비공개 메모')
          delete part[mark]
        }
      }
    }
    for (const value of [undefined, null, false, 0, '0', 'false', '']) {
      const [source] = readBoardAttachments([w.card('공개 메모', { boardId: 'B1', private: value })]).sources
      assert.equal(boardAttachmentRefusal(source, 'B1'), null)
    }
  }))
})

test('a refused memo label stays covered for chat, private scope and unverifiable origins', async t => {
  await multiOn(() => withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await sourcesWorld(t, { team: { 'p-a': { label: '담당A', engine: 'antigravity' } } })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 1 })
    for (const ref of [{ cardKind: 'dm' }, { kind: 'auth' }, { boardId: 'B2' }, { boardId: undefined }, { isPrivate: '1' },
      { visibility: 'private' }, { scope: 'private_dm' }, { scope: 'owner_private_dm' }, { visibility: ' AUTH ' }, { scope: 'auth_opaque' }]) {
      const memo = { ...w.card('가린 첫 줄\n가린 본문', { boardId: 'B1', ...ref }), label: '메모 · 가린 첫 줄' }
      await assert.rejects(w.send('@담당A 확인', { boardAttachments: [memo] }), error => {
        assert.equal(error.code, 'BOARD_SCOPE_MISMATCH')
        assert.equal(error.httpStatus, 409)
        assert.match(error.deniedAttachments[0].label, /^(비공개|보드) 메모$/)
        assert.doesNotMatch(JSON.stringify(error), /가린 첫 줄|가린 본문/)
        return true
      })
    }
    assert.equal(w.turns.length, 0)
  }))
})

test('a web page: not for an Agent that may not use the browser, and a page copied in part not for Claude', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    w.team['p-jian'].toolCeiling = { browser: 'none', files: 'write', terminal: 'ask', network: 'on', mcp: 'inherited' }
    const denied = await w.send('@지안 @도윤 봐 줘', { boardAttachments: [w.page('https://example.com/a', '본문')] })
    assert.deepEqual(states(denied), [['p-jian', 'failed', 'BOARD_ATTACHMENT_CEILING_DENIED'], ['p-doyun', 'started', null]])
    assert.deepEqual(denied.recipients[0].deniedAttachments, [{ label: '열어 둔 웹 페이지', code: 'BOARD_ATTACHMENT_CEILING_DENIED' }])
    await w.answer(denied.recipients[1], '봤습니다.')
    const cut = await w.send('@도윤 @서연 봐 줘', { boardAttachments: [w.page('https://example.com/a', '본문 앞부분', { truncated: true })] })
    assert.deepEqual(states(cut), [['p-doyun', 'failed', 'CONTEXT_CAPTURE_INCOMPLETE'], ['p-seoyeon', 'started', null]])
    assert.deepEqual(inline(w.turnOf('p-seoyeon')), [{ kind: 'browser', name: '열어 둔 웹 페이지', host: 'example.com', text: '본문 앞부분', truncated: true }])
  })
})

test('Antigravity: secrets are covered, long sources are shortened and said so, what is not text is refused', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t, { team: SOLO })
    const secrets = { key: ['sk', 'ant', 'api03', 'Q7'.repeat(20)].join('-'), google: `AIza${'Sy7Kd'.repeat(7)}`, word: 'Hunter2!pass', person: ['900101', '1234567'].join('-') }
    const text = `단가표\n키 ${secrets.key}\n지도 ${secrets.google}\n비밀번호: ${secrets.word}\n주민 ${secrets.person}\n합계 100원`
    const out = await w.send('@서연 봐 줘', { boardAttachments: [await w.pick(await w.file('desk/표.md', text)), w.page('https://example.com/', text)] })
    assert.deepEqual(states(out), [['p-seoyeon', 'started', null]])
    const told = toldTo(w, 'antigravity')
    for (const [name, value] of Object.entries(secrets)) assert.equal(told.includes(value), false, name)
    assert.match(inline(w.turns[0])[0].text, /단가표[\s\S]*합계 100원/)
    await w.answer(out.recipients[0], '봤습니다.')

    const long = await w.send('@서연 긴 것도', { boardAttachments: [await w.pick(await w.file('desk/긴 글.md', '가'.repeat(40_000))), ...[1, 2, 3].map(n => w.page(`https://example.com/${n}`, '나'.repeat(30_000)))] })
    assert.deepEqual(states(long), [['p-seoyeon', 'started', null]])
    const { value } = w.turns[1].params.additionalContext.egdesk_board_attachments
    assert.ok(value.length <= MAX_BOARD_INLINE_CHARS && value.length > MAX_BOARD_INLINE_CHARS - 200, String(value.length))
    assert.match(value.slice(0, value.indexOf('\n')), /shown only in part/)
    assert.deepEqual(inline(w.turns[1]).map(row => row.truncated), [true, true, true, true])
    await w.answer(long.recipients[0], '봤습니다.')

    const binary = await w.send('@서연 이건?', { boardAttachments: [await w.pick(await w.file('desk/도면.bin', Buffer.from([1, 0, 2])))] })
    assert.deepEqual([states(binary), binary.recipients[0].deniedAttachments], [[['p-seoyeon', 'failed', 'UNSUPPORTED_SOURCE_FORMAT']], [{ label: '도면.bin', code: 'UNSUPPORTED_SOURCE_FORMAT' }]])
    const four = []
    for (const n of [1, 2, 3, 4]) four.push(await w.pick(await w.file(`desk/${n}.md`, String(n))))
    const many = await w.send('@서연 네 개', { boardAttachments: four })
    assert.deepEqual([states(many), many.recipients[0].deniedAttachments], [[['p-seoyeon', 'failed', 'CAPTURE_LIMIT']], [{ label: '4.md', code: 'CAPTURE_LIMIT' }]])
  })
})

test('the text block: one source at most 12,000 characters, and no half of a secret at its end', () => {
  const key = ['sk', 'ant', 'api03', 'Q7'.repeat(20)].join('-')
  const rows = value => JSON.parse(value.slice(value.indexOf('\n') + 1))
  const [short] = rows(boardInlineBlock([{ kind: 'file', name: '글.md', text: '가'.repeat(MAX_BOARD_INLINE_ITEM_CHARS), truncated: false }]))
  assert.deepEqual([short.text.length, short.truncated], [MAX_BOARD_INLINE_ITEM_CHARS, undefined])
  const [cut] = rows(boardInlineBlock([{ kind: 'file', name: '글.md', text: '가'.repeat(MAX_BOARD_INLINE_ITEM_CHARS + 1), truncated: false }]))
  assert.deepEqual([cut.text.length, cut.truncated], [MAX_BOARD_INLINE_ITEM_CHARS, true])
  for (let at = MAX_BOARD_INLINE_ITEM_CHARS - key.length - 2; at < MAX_BOARD_INLINE_ITEM_CHARS + 2; at += 7) {
    const [row] = rows(boardInlineBlock([{ kind: 'file', name: '글.md', text: `${'가 '.repeat(at / 2)} ${key} ${'나 '.repeat(20_000)}`, truncated: false }]))
    assert.equal(row.text.includes(key.slice(0, 14)), false, String(at))
  }
  const covered = Array.from({ length: 700 }, () => key).join('\n') // so much is covered that the end of what was read would come into view
  const [row] = rows(boardInlineBlock([{ kind: 'file', name: '키.md', text: covered, truncated: false }]))
  assert.equal(/sk-ant|Q7Q7/.test(row.text), false)
})

test('the name of a source: the last part of a place on any system, short, and without what looks like a secret', () => {
  const named = (attachment, fileName) => boardAttachmentLabel({ attachment: { sourceRef: {}, ...attachment } }, fileName), key = ['sk', 'live', 'Abcdefghij0123456789'].join('_')
  for (const [given, shown] of [['/업무/견적/원가표.docx', '원가표.docx'], ['C:\\업무\\견적\\원가표.docx', '원가표.docx'], ['\\\\서버\\공유/원가표.docx', '원가표.docx'], ['/업무/견적/', '견적'], ['/', 'file'], ['비밀번호 관리대장.xlsx', '비밀번호 관리대장.xlsx'],
    [`/업무/${key}.txt`, '[REDACTED].txt'], ['/업무/900101-1234567.pdf', '[REDACTED].pdf'], ['/업무/시크릿 키: MyPass123', '시크릿 키 [REDACTED]']]) assert.equal(named({ kind: 'file', sourceRef: { path: given } }), shown, given)
  assert.equal(named({ kind: 'file', label: 'C:\\업무\\원가표.docx' }), '원가표.docx', 'a File card that is gone has only its label')
  assert.equal(named({ kind: 'file', sourceRef: { path: '/업무/바로 가기' } }, '원가표.docx'), '원가표.docx')
  assert.equal(named({ kind: 'browser', label: `A/B 시험 ${key} 900101-5234567` }), 'A/B 시험 [REDACTED] [REDACTED]', 'the title of a page is no place')
  assert.equal(named({ kind: 'browser' }), 'browser')
  assert.equal(named({ kind: 'browser', label: `${'가'.repeat(290)} ${key}` }).includes('live'), false, 'a key cut in two at the end is covered as well')
  assert.equal(named({ kind: 'browser', label: '가'.repeat(400) }).length <= 301, true)
})

test('the form of the list, and fields that belong to other sends', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    const page = w.page('https://example.com/', '본문'), file = w.byPath(await w.file('open/안내.md', '글'))
    const bad = [
      [], null, {}, 'x', Array.from({ length: MAX_BOARD_ATTACHMENTS + 1 }, (_, n) => ({ ...page, id: `p${n}` })), [page, page], [{ ...page, id: '' }], [{ ...page, kind: 'terminal' }], [{ ...page, content: undefined }],
      [{ ...page, content: { text: '본문' } }], [{ ...page, sourceRef: undefined }], [{ ...page, captureScope: { type: 'file' } }], [{ ...file, content: { text: '내가 적은 글', truncated: false } }], [{ ...file, sourceRef: { kind: 'file' } }],
      [{ ...file, managedFileView: { fileId: 'f', draftId: 'd', head: 'h', revision: 0 } }], [{ ...page, pickedFileId: 'x' }],
    ]
    for (const boardAttachments of bad) await assert.rejects(w.send('@지안 봐 줘', { boardAttachments }), { code: 'INVALID_BOARD_ATTACHMENTS', httpStatus: 400, message: BOARD_MULTI_COLLAB_ERROR_TEXT.INVALID_BOARD_ATTACHMENTS }, JSON.stringify(boardAttachments)?.slice(0, 200))
    assert.equal(readBoardAttachments(Array.from({ length: MAX_BOARD_ATTACHMENTS }, (_, n) => ({ ...page, id: `p${n}` }))).sources.length, MAX_BOARD_ATTACHMENTS)
    await assert.rejects(w.send('@지안 봐 줘', { boardAttachments: [{ ...page, browserToolPermission: 'interact' }] }), { code: 'BOARD_BROWSER_BOUNDED' })
    await assert.rejects(w.send('@지안 봐 줘', { lead: 'p-jian', boardAttachments: [page], contextSnapshotIds: ['one'] }), { code: 'INVALID_BOARD_ATTACHMENTS' }, 'one way of naming sources at a time')
    await assert.rejects(w.send('@지안 @도윤 봐 줘', { contextSnapshotIds: ['one'] }), { code: 'BOARD_CONTEXT_SCOPE' }, 'copies made for the room account stay with its Lead')
    await assert.rejects(w.send('@지안 봐 줘', { multiBatchId: 'batch-1' }), { code: 'INVALID_BOARD_SEND', httpStatus: 400 })
    await assert.rejects(w.send('@지안 봐 줘', { referencedTalk: [{ clientThreadId: 'dm', localMessageId: 'm' }] }), { code: 'INVALID_BOARD_SEND', httpStatus: 400 })
    assert.equal(w.turns.length, 0)
  })
})

test('switch off: the list is refused and nothing is looked at', async t => {
  for (const value of OFF_VALUES) await withEnv({ [FLAG]: value }, async () => {
    const w = await sourcesWorld(t, { runtime: { boardCollab: { inspectFile: () => assert.fail('nothing is asked') } } })
    await assert.rejects(w.send('@지안 봐 줘', { version: 1, boardAttachments: [w.page('https://example.com/', '본문')] }), { code: 'INVALID_BOARD_SEND', httpStatus: 400 })
    await assert.rejects(w.send('@지안 봐 줘', { version: 1, contextSnapshotIds: ['one'] }), { code: 'BOARD_CONTEXT_SCOPE' })
    assert.equal(w.turns.length, 0)
  })
})

test('the same request sent again: the first answer, no new copies; with other sources it is another request', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t, { team: PAIR })
    const file = await w.file('desk/견적서.md', '합계'), attachment = await w.pick(file), wire = { requestId: 'again', boardAttachments: [attachment] }
    const first = await w.send('@지안 @도윤 봐 줘', wire), kept = await w.kept('codex:synthetic:default')
    await fs.rm(file) // it is gone by now: what was accepted stays accepted
    const second = await w.send('@지안 @도윤 봐 줘', { ...wire, boardAttachments: [{ ...attachment, capturedAt: 2 }] })
    assert.equal(second.recipients[0].runId, first.recipients[0].runId)
    assert.equal(await w.kept('codex:synthetic:default'), kept)
    assert.equal(w.turns.length, 1)
    const other = await w.send('@지안 @도윤 봐 줘', { ...wire, boardAttachments: [w.page('https://example.com/', '본문')] })
    assert.deepEqual(other.recipients.map(row => row.code), ['REQUEST_CONFLICT', 'REQUEST_CONFLICT'], 'and nobody gets that one')
    assert.equal(w.turns.length, 1)
    await w.answer(first.recipients[0], '봤습니다.')
    await w.next('p-doyun')
    assert.equal(w.captured(w.turnOf('p-doyun')).length, 1, 'the member that waited has the copy made at first')
  })
})

test('an engine whose account cannot read sources refuses alone', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t)
    w.toolsReady = false
    const out = await w.send('@지안 @서연 봐 줘', { boardAttachments: [w.page('https://example.com/', '본문')] })
    assert.deepEqual(states(out), [['p-jian', 'failed', 'CONTEXT_ENGINE_UNSUPPORTED'], ['p-seoyeon', 'started', null]])
  })
})

test('pictures on the same message: an engine that takes none refuses alone', async t => {
  await multiOn(async () => {
    const pictures = createChatPictures()
    const w = await sourcesWorld(t, { runtime: { pictures } })
    const row = await pictures.add({ name: '표.png', imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' })
    const out = await w.send('@지안 @도윤 @서연 봐 줘', { pictures: [{ pictureId: row.pictureId, name: row.name }], boardAttachments: [w.page('https://example.com/', '본문')] })
    assert.equal(out.recipients[0].status, 'started')
    await w.answer(out.recipients[0], '봤습니다.')
    await w.answer(await w.next('p-doyun'), '저도요.')
    await settle(200)
    for (const profileId of ['p-jian', 'p-doyun']) assert.match(JSON.stringify(w.turnOf(profileId).params.input), /data:image\/png;base64/, profileId)
    assert.equal(w.started('p-seoyeon'), null)
    assert.equal(w.updates().at(-1).details.recipients[0].code, 'CHAT_PICTURE_ENGINE')
  })
})

test('nothing of a Board turn goes into an Agent\'s own memory, its own talk or its reminders, and nothing of those comes in', async t => {
  await multiOn(async () => {
    const w = await sourcesWorld(t, { runtime: { agentMultiSearch: true } })
    const written = [], seen = [], run = w.chat.startTurn.bind(w.chat)
    const memory = createWikiAgentMemory({ wiki: () => ({ ingestWorkflowEvents: (events, agentId) => { written.push([agentId, events.length]); return true } }) })
    w.chat.startTurn = (body, context) => { seen.push({ body, context }); return run(body, context) }
    const out = await w.send('@지안 @도윤 @서연 은하수 견적 봐 줘', { boardAttachments: [await w.pick(await w.file('desk/은하수.md', '은하수 합계'))] })
    assert.equal(out.accepted, true)
    for (const profileId of ['p-jian', 'p-doyun', 'p-seoyeon']) {
      const row = await w.next(profileId), { engineId } = row, at = { threadId: row.conversationId, turnId: row.runId }
      await w.chat.handleNotification({ method: 'item/completed', params: { ...at, item: { id: `cmd-${profileId}`, type: 'commandExecution', command: 'ls', cwd: '/work', status: 'completed', exitCode: 0, aggregatedOutput: '' } } }, engineId)
      await w.answer(row, '은하수 합계는 맞습니다.')
    }
    for (const event of w.events) memory.onChatEvent(event)
    await new Promise(resolve => setTimeout(resolve, 80))
    await memory.close?.()
    assert.deepEqual(written, [])
    assert.equal(seen.length, 3)
    for (const { body, context } of seen) {
      assert.equal(directAgentOf({ body, context }), null)
      assert.deepEqual([context.channelKind, context.board.roomClientThreadId, Object.hasOwn(context, 'boardActor')], ['board', ROOM, true])
    }
    for (const agentId of ['p-jian', 'p-doyun', 'p-seoyeon']) assert.deepEqual((await w.chat.searchAgentTalk({ agentId, query: '은하수' })).results, [], agentId)
    const reminders = createAgentReminderService({ store: () => ({ next: () => null, due: () => [], create: () => assert.fail('no reminder is kept') }), chat: w.chat, chatStore: () => w.store, profiles: () => ({ get: () => ({ lifecycle: 'active' }) }) })
    t.after(() => reminders.close())
    for (const clientThreadId of [ROOM, w.started('p-jian').clientThreadId, w.started('p-seoyeon').clientThreadId]) {
      await assert.rejects(async () => reminders.create({ agentId: 'p-jian', clientThreadId, dueAt: Date.now() + 3_600_000, tzOffsetMin: 0, summary: '확인' }), { code: 'REMINDER_ROOM_UNSUPPORTED' })
    }
  })
})

test('whose project a file is in: the nearest folder, wherever it was moved to, and a copy whose place is not known', async t => {
  const w = await sourcesWorld(t)
  const look = async file => w.files.inspectFileProjectAccess({ ownerScope: 'owner', clientThreadId: ROOM, attachmentId: 'a', path: file, roots: [w.base] })
  await w.entrust('p-jian', 'work')
  const inner = await w.entrust('p-doyun', 'work/inner')
  const access = async (file, agents = ['p-jian', 'p-doyun', 'p-seoyeon']) => { const found = await look(file); return agents.map(found.access) }
  const deep = await w.file('work/inner/a.md', 'a')
  const old = await w.file('work/old/older/z.md', 'z')
  for (const folder of ['work/old', 'work/old/older']) await w.withdraw('p-seoyeon', await w.entrust('p-seoyeon', folder))
  assert.deepEqual(await access(old), ['entrusted', 'held', 'withdrawn'], 'folders nobody has any more leave it to the one around them')
  assert.deepEqual(await access(await w.file('work/b.md', 'b')), ['entrusted', 'held', 'held'])
  assert.deepEqual(await access(deep), ['held', 'entrusted', 'held'], 'the nearest project folder counts')
  assert.deepEqual(await access(await w.file('workshop/c.md', 'c')), ['open', 'open', 'open'], 'a longer name is another folder')
  const found = await look(deep)
  await w.withdraw('p-doyun', inner)
  assert.equal(found.access('p-doyun'), 'withdrawn', 'asked anew at every call')
  await fs.rename(path.join(w.base, 'work'), path.join(w.base, 'moved'))
  assert.deepEqual(await access(path.join(w.base, 'moved/b.md')), ['entrusted', 'held', 'held'], 'a folder that was moved is still that project')
  await fs.mkdir(path.join(w.base, 'work'))
  assert.deepEqual(await access(await w.file('work/b.md', 'other')), ['held', 'held', 'held'], 'another folder at the same place is not what was given')
  await fs.rm(path.join(w.base, 'work'), { recursive: true })
  await fs.rename(path.join(w.base, 'moved'), path.join(w.base, 'work'))

  const picked = await w.pick(await w.file('desk/고른 것.md', '처음'), 'chip')
  const own = await w.files.inspectFileProjectAccess({ ownerScope: 'owner', clientThreadId: ROOM, attachmentId: 'chip', path: picked.sourceRef.path, pickedFileId: picked.pickedFileId })
  const grant = room => w.files.resolvePickedFile({ ownerScope: 'owner', selectionId: picked.pickedFileId, clientThreadId: room, attachmentId: 'chip', path: picked.sourceRef.path })
  const back = own.lend('member-1'), again = own.lend('member-1')
  assert.ok(grant('member-1'))
  assert.equal(grant('member-2'), null)
  back()
  assert.ok(grant('member-1'), 'still lent to the other capture')
  again()
  assert.equal(grant('member-1'), null)
  await fs.writeFile(picked.sourceRef.path, '바뀐 것')
  await assert.rejects(own.read(), { code: 'SOURCE_CHANGED' })

  await w.entrust('p-seoyeon', 'seoyeon')
  const { attachment: { managedFileView: captureRef } } = await w.draft('work', 'b.md')
  assert.deepEqual(['p-jian', 'p-doyun'].map((await w.files.inspectFileProjectAccess({ ownerScope: 'owner', captureRef })).access), ['entrusted', 'held'])
  const files = await w.restartedFiles(), lost = await files.inspectFileProjectAccess({ ownerScope: 'owner', captureRef })
  assert.deepEqual(['p-jian', 'p-doyun'].map(lost.access), ['held', 'held'], 'nobody can say whose it is while another Agent has a project')
  assert.equal((await lost.read()).toString(), 'b')
  await files.dispatch({ method: 'POST', pathname: '/v1/files/projects/withdraw', ownerScope: 'owner', body: { agentId: 'p-seoyeon', projectId: (await files.dispatch({ method: 'POST', pathname: '/v1/files/projects/agent', ownerScope: 'owner', body: { agentId: 'p-seoyeon' } })).body.result.projects[0].projectId } })
  assert.deepEqual(['p-jian', 'p-doyun'].map(lost.access), ['open', 'held'], 'every project there is belongs to the first one; one was taken back from the second')
})
