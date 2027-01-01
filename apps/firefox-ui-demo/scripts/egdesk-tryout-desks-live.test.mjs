// 써 보기에 쓰는 책상을 실제 Firefox로 하나씩 열어 본다. 화면 코드가 바뀐 뒤 써 보기를 시작하기 전에 돌린다.
import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { serveBlindDesk } from './egdesk-blind-desk.mjs'
import { bootRealTwoProcessStack, waitUntil } from './egdesk-real-firefox-bridge.support.mjs'

/** 도구를 그대로 띄워 명령을 하나씩 준다. 그림마다 그때의 화면에 물어볼 수 있다. */
async function openDesk(t, scene, command = `start ${scene} 1440 900`) {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'desks-live-'))), artifacts = path.join(parent, 'run')
  const input = new PassThrough(), output = new PassThrough(), errors = new PassThrough().resume()
  let stack
  const boot = async options => (stack = await bootRealTwoProcessStack(options))
  const over = serveBlindDesk({ input, output, errors, artifacts, boot, events: new EventEmitter() })
  const shots = createInterface({ input: output })
  const say = async line => {
    const next = once(shots, 'line')
    input.write(line + '\n')
    const shot = await Promise.race([next.then(([file]) => file), over.then(() => { throw new Error(scene + ': 책상이 열리지 않았습니다.') })])
    return fs.readFileSync(shot)
  }
  t.after(async () => { input.end(); await over; fs.rmSync(parent, { recursive: true, force: true }) })
  await say(command)
  const note = name => fs.readFileSync(path.join(artifacts, 'observations', name), 'utf8'), read = name => JSON.parse(note(name))
  return { artifacts, say, read, steps: () => note('actions.jsonl').trim().split('\n').map(line => JSON.parse(line)), ask: (fn, ...args) => stack.firefox.callChrome(fn, ...args), async close() { await say('stop'); input.end(); assert.equal(await over, 0) } }
}

const boardsNow = () => window.__egdesk.agenda.list({ filter: 'all', query: '' }).map(board => board.title).sort()
const textsOf = saved => saved.cards.map(card => card.runtimeState?.text ?? card.runtimeState?.title ?? null).filter(Boolean)

// 실제로 누를 수 있는 지점에서만 마우스를 보낸다. 로딩 중이거나 다른 카드에 가려진 항목은 기다린다.
const pointAt = (desk, selector, label) => waitUntil(() => desk.ask((query, name) => {
  for (const item of document.querySelectorAll(query)) {
    if (name && !(item.getAttribute('aria-label') || item.textContent).trim().startsWith(name)) continue
    // Only map nodes use a circle as the hit target. A dock button may
    // contain a hidden icon when its thumbnail is visible.
    const target = item.dataset.testid === 'ontology-graph-node' ? item.querySelector('circle') : null
    const box = (target ?? item).getBoundingClientRect()
    const x = Math.round(box.left + box.width / 2), y = Math.round(box.top + box.height / 2)
    if (box.width && box.height && item.contains(document.elementFromPoint(x, y))) return [x, y]
  }
  return null
}, selector, label), { label: label || selector, timeoutMs: 5000 })

test('책상 2에서 보드의 아래쪽 관계를 읽을 때 지도와 책상은 그 자리에 있다', async t => {
  const desk = await openDesk(t, 'review')
  const origins = await desk.ask(() => [...document.querySelectorAll('.egd-card-origin, .egd-card-chrome-origin')].filter(el => el.getClientRects().length).map(el => {
    const title = el.parentNode.querySelector('.egd-card-chrome-title, .egd-widget-card-title, .egd-ontology-title')
    const box = el.getBoundingClientRect()
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    const close = el.parentNode.querySelector('.egd-card-head-close, .egd-card-chrome-btn-close').getBoundingClientRect()
    return [title.textContent.trim(), el.textContent, !!box.height && el.scrollWidth <= el.clientWidth &&
      title.getBoundingClientRect().right <= box.left + 1 && box.right <= close.left + 1 && el.parentNode.contains(at)]
  }).sort())
  assert.deepEqual(origins, [['기억 지도', 'AI가 놓음', true], ['표본 기록 확인', 'AI가 놓음', true]])
  const board = await pointAt(desk, '[data-testid="ontology-graph-node"]', '보드')
  await desk.say(`click ${board.join(' ')}`)
  const read = () => desk.ask(() => {
    const list = document.querySelector('[data-testid="ontology-graph-node-card-scroll"]')
    if (!list || document.querySelector('[data-testid="ontology-graph-node-card-title"]')?.textContent !== '보드') return null
    const { pan, zoom } = window.__egdesk.state
    const { x, y } = list.getBoundingClientRect()
    return { x, y, pan: [pan.x, pan.y], zoom, top: list.scrollTop, end: list.scrollHeight - list.clientHeight }
  })
  const before = await waitUntil(read, { label: '보드의 관계 목록' })
  assert.ok(before.end > 0, '책상에 처음부터 다 보이지 않는 관계가 있다')
  const summary = await desk.ask(() => {
    const card = document.querySelector('[data-testid="ontology-graph-node-card-scroll"]').parentElement
    return { rows: card.querySelectorAll('[data-testid="ontology-graph-relation"]').length,
      counts: card.querySelector('[data-testid="ontology-graph-node-card-counts"]')?.textContent,
      list: card.querySelector('[data-testid="ontology-graph-open-list"]')?.textContent }
  })
  assert.equal(summary.counts, `연결 대상 9개 · 관계 ${summary.rows}개`)
  assert.equal(summary.list, '목록으로 보기')
  const pages = '[data-testid="ontology-graph-relations-page"]'
  const next = await pointAt(desk, pages, '아래')
  const more = await desk.ask(() => {
    const list = document.querySelector('[data-testid="ontology-graph-node-card-scroll"]')
    const button = document.querySelector('[data-testid="ontology-graph-relations-page"]')
    const hidden = [...list.querySelectorAll('[data-testid="ontology-graph-relation"]')].filter(row =>
      row.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom + 0.5)
    return { hidden: hidden.length, text: button.textContent, fits: button.scrollWidth <= button.clientWidth }
  })
  assert.ok(more.hidden > 0 && more.fits)
  assert.equal(more.text, `아래 ${more.hidden}개 ↓`)
  await desk.say(`click ${next.join(' ')}`)
  const up = await pointAt(desk, pages, '처음으로')
  assert.ok((await read()).top > 0)
  await desk.say(`click ${up.join(' ')}`)
  await pointAt(desk, pages, '아래')
  assert.deepEqual(await read(), before, '목록을 넘겨도 지도와 책상의 위치는 그대로다')
  const at = await pointAt(desk, '[data-testid="ontology-graph-node-card-scroll"]')
  const down = () => desk.say(`wheel ${at.join(' ')} 0 900`)
  await down()
  const last = await waitUntil(async () => {
    const now = await read()
    return now?.top > 0 && Math.abs(now.top - now.end) < 1 && now
  }, { label: '관계 목록 끝', timeoutMs: 2500 })
  assert.deepEqual(last, { ...before, top: last.top })
  await down()
  assert.deepEqual(await read(), last, '목록 끝에서 더 굴려도 책상으로 넘어가지 않는다')
  await desk.say(`wheel ${at.join(' ')} 0 -900`)
  await waitUntil(async () => (await read())?.top === 0, { label: '관계 목록 처음', timeoutMs: 2500 })
  assert.deepEqual(await read(), before)
  await desk.close()
  assert.deepEqual(desk.steps().map(step => step.kind), ['click', 'click', 'click', 'scroll', 'scroll', 'scroll'])
})

test('좁은 책상에서 짧은 표를 읽은 뒤 지도로 가도 카드 자리는 같고 첫 관계부터 넘길 수 있다', async t => {
  const desk = await openDesk(t, 'review', 'start review 1000 680')
  const positions = () => desk.ask(() => [...document.querySelectorAll('.egd-canvas-card')].map(card =>
    [card.id, card.style.left, card.style.top, card.style.width, card.style.height]))
  const before = await positions()
  const status = await desk.ask(() => {
    const table = document.querySelector('.egd-widget-matrix-wrap')
    const edge = table.closest('.egd-widget-card').getBoundingClientRect()
    return [...table.querySelectorAll('td:last-child')].map(cell => {
      const box = cell.getBoundingClientRect()
      return [cell.textContent.trim(), table.scrollWidth <= table.clientWidth && box.right <= edge.right &&
        box.bottom <= edge.bottom && cell.contains(document.elementFromPoint(box.x + 5, box.y + 5))]
    })
  })
  assert.deepEqual(status, [['확인 완료', true], ['연결 확인', true]])
  const show = await pointAt(desk, '[data-testid="agent-desk-show"]', '보기')
  await desk.say(`click ${show.join(' ')}`)
  await waitUntil(() => desk.ask(() => {
    const card = document.querySelector('.egd-ontology-card')
    const r = card.getBoundingClientRect()
    return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight
  }), { label: '지도 한 장 전체를 보여 주기', timeoutMs: 2500 })
  await desk.ask(() => { document.querySelector('.egd-ontology-card')._ontologyRender() })
  const page = await pointAt(desk, '[data-testid="ontology-graph-relations-page"]', '아래')
  await desk.say(`click ${page.join(' ')}`)
  assert.ok(await desk.ask(() => document.querySelector('[data-testid="ontology-graph-node-card-scroll"]').scrollTop > 0))
  assert.deepEqual(await positions(), before)
  await desk.close()
})

test('직접 고른 카드에 붙일 메모는 미리 알리고, 쓴 자리에서 떼도 글과 위치를 보존한다', async t => {
  const desk = await openDesk(t, 'review')
  const click = async (selector, label) => desk.say(`click ${(await pointAt(desk, selector, label)).join(' ')}`)
  const button = '#egd-dock button[data-id="memo"]'
  const hint = () => desk.ask(selector => {
    const node = document.querySelector(selector)
    const icon = node.querySelector('.egd-dock-icon')
    return [node.getAttribute('aria-label'), node.title, node.getBoundingClientRect().width, node.getAttribute('aria-description'),
      node.hasAttribute('data-memo-attach'), icon.querySelector('path').getAttribute('d'), icon.getBoundingClientRect().width]
  }, button)
  const note = () => desk.ask(() => {
    const card = document.querySelector('.egd-memo-card'), input = card.querySelector('.egd-memo-text')
    return { id: card.id, left: card.offsetLeft, top: card.offsetTop, text: input.value ?? input.textContent, anchor: card.dataset.memoAnchor }
  })
  await click('button', '열린 창 전체 보기')
  const initial = await hint()
  assert.equal(initial[0], '새 메모')
  assert.equal(initial[4], false)
  await click('button', '원본 참조')
  const selected = await hint()
  assert.equal(selected[0], initial[0])
  assert.match(selected[1], /새 메모.*기억 지도에 붙이기.*빈 책상을 두 번/)
  assert.match(selected[3], /기억 지도에 붙이기/)
  assert.equal(selected[2], initial[2])
  assert.equal(selected[4], true)
  assert.notEqual(selected[5], initial[5], '마우스를 올리기 전에도 붙일 메모임을 보여 준다')
  assert.equal(selected[6], initial[6])
  await click(button)
  assert.deepEqual((await hint()).slice(4), initial.slice(4), '메모를 쓰기 시작하면 원래 아이콘으로 돌아온다')
  await desk.say('type "확인 완료"')
  const tied = await note()
  assert.equal(tied.text, '확인 완료')
  assert.equal(tied.anchor, 'attached')
  assert.deepEqual(await hint(), initial)
  assert.equal(await desk.ask(() => {
    const link = document.querySelector('.egd-memo-links')
    const rect = link.getBoundingClientRect()
    return rect.width > 20 && rect.height >= 16 && link.clientWidth >= link.scrollWidth &&
      rect.left >= document.querySelector('.egd-memo-anchor').getBoundingClientRect().right &&
      rect.right <= document.querySelector('.egd-memo-card').getBoundingClientRect().right
  }), true)
  await click('button.egd-memo-links', '떼기')
  await click('[data-testid="memo-unlink"]', '기억 지도에서 떼기')
  assert.deepEqual(await note(), { ...tied, anchor: 'free' })
  await desk.close()
})

test('좁은 책상에서 창 전체를 맞추고 메모를 열어도 이미 보이는 지도를 화면 밖이라고 알리지 않는다', async t => {
  const desk = await openDesk(t, 'review', 'start review 1000 680')
  const click = async label => desk.say(`click ${(await pointAt(desk, 'button', label)).join(' ')}`)
  assert.equal(await desk.ask(() => Boolean(document.querySelector('[data-testid="agent-desk-show"]'))), true)
  await click('열린 창 전체 보기')
  await click('원본 참조')
  await click('새 메모')
  await waitUntil(() => desk.ask(() => {
    const rect = document.querySelector('.egd-ontology-card').getBoundingClientRect()
    return rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight &&
      !!document.querySelector('.egd-memo-card') && !document.querySelector('[data-testid="agent-desk-show"]')
  }),
    { label: '화면 안으로 들어온 기억 지도 알림이 사라진다', timeoutMs: 2500 })
  await desk.close()
})

test('책상 3은 보드 여섯 가운데 하나는 일이 돌고 하나는 사람의 답을 기다린다', async t => {
  const desk = await openDesk(t, 'boards')
  assert.deepEqual(await desk.ask(boardsNow), ['12월 정산', '공방 방문', '새로 시작할 일', '지난달 회의', '창고 이전 견적', '채용 면접'])
  const waiting = await desk.ask(() => Object.values(window.__egdesk.state.codex.chatProtocol.runs).map(run => [window.__egdesk.state.codex.threads.find(room => room.id === run.localThreadId).boardId, !!run.pendingUserInputs]))
  const titleOf = id => desk.ask(board => window.__egdesk.agenda.list({ filter: 'all', query: '' }).find(row => row.id === board).title, id)
  assert.deepEqual(await Promise.all(waiting.map(async ([id, asks]) => [await titleOf(id), asks])), [['창고 이전 견적', false], ['12월 정산', true]])
  const signs = await desk.ask(() => [...document.querySelectorAll('#egd-bag-boards .egd-bag-work')].map(sign => {
    const chip = sign.closest('button')
    const name = chip.querySelector('.egd-bag-label')
    const box = sign.getBoundingClientRect()
    return [name.textContent, sign.textContent, box.height > 0 && box.top >= name.getBoundingClientRect().bottom &&
      box.bottom <= chip.getBoundingClientRect().bottom && sign.scrollWidth <= sign.clientWidth]
  }))
  assert.deepEqual(signs, [['12월 정산', '답변 대기', true], ['창고 이전 견적', '작업 중', true]])
  const chat = await pointAt(desk, 'button', '대화')
  await desk.say(`click ${chat.join(' ')}`)
  const add = await pointAt(desk, '.egd-codex-thread-rail button.egd-codex-thread-home-new', '새 대화')
  const list = await desk.ask(([x, y]) => {
    const button = document.elementFromPoint(x, y).closest('button.egd-codex-thread-home-new')
    const rail = button.closest('.egd-codex-thread-rail')
    const words = button.querySelector('.egd-codex-thread-home-new-words')
    const range = document.createRange()
    range.selectNodeContents(words)
    const working = rail.querySelector('[data-room-state="working"]')
    const status = working.querySelector('.egd-codex-thread-said')
    return { lines: range.getClientRects().length, fits: words.scrollWidth <= words.clientWidth,
      working: status.getBoundingClientRect().width > 1 && getComputedStyle(status).clipPath === 'none' && status.textContent,
      waiting: rail.querySelector('[data-room-state="mine"] .egd-codex-thread-waits')?.textContent }
  }, add)
  assert.deepEqual(list, { lines: 1, fits: true, working: '답변 작성 중 · ', waiting: '답변 대기' })
  // Re-read the actual isolated bridge, as the account panel does. A staged
  // conversation should be backed by the same fixture before and after this.
  const account = await desk.ask(async () => {
    const { codexBridge, state } = window.__egdesk
    await codexBridge.refreshAuthStatus()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const codex = state.codex
    const engine = codex.engines.find(entry => entry.id === 'codex')
    return {
      signedIn: codex.authStatus.isLoggedIn, installed: engine?.installed, status: engine?.status,
      warning: document.querySelector('.egd-codex-chrome-status')?.textContent ?? '',
      runs: Object.keys(codex.chatProtocol.runs).length,
    }
  })
  assert.deepEqual(account, { signedIn: true, installed: true, status: 'ready', warning: '', runs: 2 })
  await desk.close()
})

test('책상 4는 AI가 놓은 넷과 이음 둘이 있고, 글을 쓰는 자리의 커서가 그림에 찍힌다', async t => {
  const desk = await openDesk(t, 'laid')
  const at = await desk.ask(() => { const r = [...document.querySelectorAll('.egd-memo-text')].find(text => text.value.startsWith('엘리베이터')).getBoundingClientRect(); return [r.x + 80, r.y + 60].map(Math.round) })
  await desk.say(`click ${at.join(' ')}`)
  // 도구가 준 그림과, 커서가 빠진 채 바로 뜬 그림의 다른 곳을 찾는다. 가는 세로줄 하나여야 한다.
  const shot = (await desk.say('look')).toString('base64')
  const line = await desk.ask(async mine => {
    const read = async image => { const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas'); Object.assign(canvas, { width: image.width, height: image.height }); const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); return context.getImageData(0, 0, image.width, image.height).data }
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(mine), byte => byte.charCodeAt(0))]))
    const plain = await window.browsingContext.currentWindowGlobal.drawSnapshot(new DOMRect(0, 0, innerWidth, innerHeight), devicePixelRatio, 'rgb(255,255,255)')
    const [a, b] = [await read(picture), await read(plain)], field = document.activeElement.getBoundingClientRect(), found = []
    // WebDriver screenshot과 drawSnapshot 사이의 반투명 1비트 반올림 차이는 빼고 실제 바뀐 점만 센다.
    for (let p = 0; p < a.length; p += 4) {
      if (Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2])) <= 2) continue
      const i = p / 4
      found.push([i % picture.width, Math.floor(i / picture.width)])
    }
    const span = n => [Math.min(...found.map(p => p[n])), Math.max(...found.map(p => p[n]))]
    return found.length ? { x: span(0), y: span(1), within: found.every(([x, y]) => x >= field.left && x <= field.right && y >= field.top && y <= field.bottom) } : null
  }, shot)
  assert.ok(line?.within && line.x[1] - line.x[0] < 4 && line.y[1] - line.y[0] >= 10, JSON.stringify(line))
  await desk.close()
  const { places, skipped } = desk.read('space.json')
  assert.deepEqual(places.map(place => place.name).sort(), ['AI가 펼친 카드 4장', '보험을 넣으면 나래 이사가 더 쌈', '엘리베이터 예약', '이사 업체 세 곳', '한 달 보관료'])
  assert.ok(places.every(place => place.horizontal <= 1), JSON.stringify(places))
  assert.deepEqual(skipped.map(item => item.why), ['사람이 놓았다', '사람이 놓았다'])
  assert.equal(desk.read('desk-end.json').cards.length, 6)
})

test('책상 5는 어제 펼쳤던 넷이 접혀 있고 오늘의 메모 하나만 놓여 있다', async t => {
  const desk = await openDesk(t, 'yesterday')
  assert.equal(await desk.ask(() => document.querySelectorAll('.egd-card-origin, .egd-card-chrome-origin').length), 0, '사람이 놓은 메모는 출처가 바뀌지 않는다')
  assert.deepEqual(await desk.ask(boardsNow), ['창고 이전 견적'])
  await desk.close()
  assert.deepEqual(textsOf(desk.read('desk-start.json')), ['오늘 할 일\n견본 상자 포장하기'])
})

test('책상 6은 글을 반쯤 쳤을 때 AI가 표를 놓고 허락을 묻고, 그 뒤에 남은 것이 기록에 적힌다', async t => {
  const desk = await openDesk(t, 'interrupted')
  const at = await desk.ask(() => { const r = [...document.querySelectorAll('.egd-memo-text')].find(text => text.value.startsWith('오늘 할 일')).getBoundingClientRect(); return [r.right - 30, r.bottom - 20].map(Math.round) })
  await desk.say(`click ${at.join(' ')}`)
  await desk.say('key Enter')
  await desk.say('type "앞치마는 공방에서 빌린다"')
  assert.deepEqual(await desk.ask(() => Object.values(window.__egdesk.state.codex.chatProtocol.runs).flatMap(run => run.pendingApprovals.map(({ status, reason }) => [status, reason]))),
    [['pending', '나래 이사에 방문 견적을 부탁하는 메일을 보내려고 합니다.']])
  await desk.say('key Cmd+z')
  const notice = await desk.ask(() => { const r = document.getElementById('egd-attention-notice').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2].map(Math.round) })
  await desk.say(`click ${notice.join(' ')}`)
  await desk.close()
  assert.deepEqual([desk.read('desk-start.json'), desk.read('desk-end.json')].map(saved => saved.cards.length), [3, 4])
  // 무엇이 남고 사라졌는지는 화면의 일이라 여기서 가리지 않는다. 여섯 가지를 빠짐없이 견주었는지만 본다.
  const steps = desk.steps(), cut = steps.filter(step => step.kind === 'interrupt')
  assert.deepEqual(cut.map(({ by, kept, lost, covered }) => [by, [...kept, ...lost].length, typeof covered]), [['AI가 표를 놓고 승인을 물음', 6, 'boolean']])
  t.diagnostic(`그대로: ${cut[0].kept.join(', ') || '없음'} / 사라짐: ${cut[0].lost.join(', ') || '없음'}`)
  assert.deepEqual(steps.filter(step => 'shortcut' in step).map(step => step.shortcut?.keys ?? null), [null, 'Cmd+z'])
  assert.match(steps.at(-1).target ?? '', /승인/, '허락을 묻는 알림을 누르면 그 이름으로 적힌다')
})

test('저녁에 닫은 책상을 다시 켜면 옮긴 카드, 고친 글, 웹 페이지가 그대로 있고, 파일 카드는 폴더가 끊겼으면 끊겼다고 알린다', async t => {
  const day = await openDesk(t, 'messy')
  await day.say('drag 300 170 400 110')
  await day.say('click 640 294')
  await day.say('type "금요일 오후 2시"')
  await day.close()
  const written = textsOf(day.read('desk-end.json'))
  assert.ok(written.some(text => text.startsWith('일정 메모') && text.includes('금요일 오후 2시')), written.join(' / '))

  const next = await openDesk(t, 'messy', 'again ' + JSON.stringify(day.artifacts))
  const { apart, ...changed } = next.read('again.json')
  assert.deepEqual(changed, { cards: 4, missing: [], added: [], moved: [], rewritten: [], view: null })
  // 저장본만 같은 것이 아니라 페이지도 실제로 열린다. 폴더를 잇는 것은 앱의 일이라, 이었는지가 아니라 카드의 말과 기록이 맞는지를 본다.
  const [page, listed, asks] = await next.ask(async () => {
    const [web, folder] = ['browser', 'file'].map(kind => document.querySelector(`#egd-canvas-layer > .egd-${kind}-card`)), says = text => folder.textContent.includes(text)
    for (let i = 0; i < 100 && !web._xulBrowser?.contentTitle; i++) await new Promise(resolve => setTimeout(resolve, 100))
    return [web._xulBrowser.contentTitle, says('방문 준비.txt'), says('폴더를 다시 연결해 주세요')]
  })
  assert.deepEqual([page, listed], ['공방 방문 안내', !asks])
  assert.deepEqual(apart, asks ? ['sample-documents'] : [])
  // 다시 연결하려고 눌러도 폴더를 고르는 창이 사람의 화면에 뜨지 않고 취소한 것으로 넘어간다.
  assert.equal(await next.ask(() => new Promise(resolve => {
    const picker = Cc['@mozilla.org/filepicker;1'].createInstance(Ci.nsIFilePicker)
    picker.init(window.browsingContext, '폴더', Ci.nsIFilePicker.modeGetFolder)
    picker.open(result => resolve(result === Ci.nsIFilePicker.returnCancel))
  })), true)
  // Reopening yesterday's desk also restores automatic activity records.
  // Their structured payload is private to the runtime, even in the detail.
  for (const selector of ['#egd-side-dock-toggle', '[data-testid="side-dock-quick-ontology"]', '[data-view-mode="wiki"]',
    '[data-testid="ontology-agent-wiki-inspect"][data-item-type="event"]']) {
    const point = await pointAt(next, selector)
    await next.say(`click ${point.join(' ')}`)
  }
  const detail = await waitUntil(() => next.ask(() =>
    document.querySelector('[data-testid="ontology-agent-wiki-detail"][data-state="ready"]')?.textContent || null
  ), { label: '어제 연 웹 페이지 기록', timeoutMs: 5000 })
  assert.match(detail, /웹 페이지를 (열었어요|불러왔어요)/)
  assert.doesNotMatch(detail, /"topic"|payload|cardId|egd-browser-|browser\.(loaded|navigated)/)
  await next.close()
})
