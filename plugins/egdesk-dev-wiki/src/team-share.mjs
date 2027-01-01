// 한 컴퓨터에서 사람의 말로 정한 결정과 규칙이 다른 컴퓨터의 위키에 저절로 닿게 한다.
// 공동 판으로 이어진 컴퓨터에서만 돈다(linkedTeam). 여기서 정한 글은 뒤에서 올리고, 다른 컴퓨터가 올린 글은 이 위키에 들인다.
// 들인 뒤에는 고르기, 찾기, 판, 정정과 거두기가 모두 이 컴퓨터의 글과 같다. 올리지 못해도 여기 적은 글은 그대로이고, 마지막으로 맞춘 것과 견주어 다음에 올린다.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { decidedHere, fromElsewhere, localPage, printOf, sharedId, sharedPage, spokenId, unseenElsewhere, UNSHARED } from './shared-page.mjs'
import { linkedTeam } from './team-connection.mjs'
import { teamRequest } from './team-service.mjs'
import { lockTeamWake } from './team-wake.mjs'
import { validateSharedPage } from './wiki-sync.mjs'

const WORKER = fileURLToPath(new URL('../bin/egdesk-dev-wiki.mjs', import.meta.url))
const FORMAT = 1 // 옮기는 글의 칸이 바뀌면 올린다. 앞 판이 모르던 글까지 처음부터 다시 받는다.
const QUIET_MS = 60_000 // 연결이 늦거나 끊겼으면 이만큼 쉰다. 말할 때마다 기다리게 하지 않는다.
const AGAIN_MS = 86_400_000 // 공동 판이 받지 않은 글은 하루 뒤에 다시 보낸다. 공동 판을 맡은 컴퓨터가 새 판으로 바뀌면 받을 수 있다.
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const instant = at => new Date(at).toISOString()

// ---- 어디까지 맞췄는지 ----

// 쪽마다 공동 판의 판(rev), 그때의 내용(print)과 보낸 쪽의 판(sourceRev)을 적는다. mine은 이 컴퓨터가 올린 것, gone은 거둔 것이다.
const boardOf = ({ dir, url, device }) => digest([FORMAT, url ?? dir, device]).slice(0, 32)
const memoFor = (link, memo) => memo?.board === boardOf(link) ? memo : { board: boardOf(link), head: 0, items: {} }
const memoOf = (store, link) => memoFor(link, store.sharedMemo())
const remember = (store, link, change) => store.sharedMemo(memo => { const now = memoFor(link, memo); change(now); return now })
const sharing = (store, env) => env.EGDESK_DEV_WIKI_TEAM_SHARE !== 'off' && store.teamSharing() !== 'off'

/** 공동 판의 이 순번까지 이 위키에 들였는지. */
export function caughtUp(store, env, head) {
  const link = linkedTeam(env)
  return Boolean(link) && memoOf(store, link).head >= head
}

// ---- 받기 ----

/** 받은 변경 하나씩의 마지막 모습만 들인다. 쪽, 그 쪽에 달린 정정, 닫힌 것의 차례라 정정이 본문에 합쳐질 때 빈틈이 없다. */
function take(store, items, changes) {
  const order = ({ id, page }) => page === null ? 2 : id.startsWith('fix/') ? 1 : 0
  const fresh = [...new Map(changes.map(change => [change.id, change])).values()]
    .filter(({ id, rev }) => !(items[id]?.rev >= rev)).sort((a, b) => order(a) - order(b))
  const mine = new Map(fresh.length ? store.listPages({ forUpkeep: true }).map(page => [sharedId(page.id), page]) : [])
  const noted = {}
  let count = 0
  for (const { id, rev, at, page } of fresh) {
    const own = mine.get(id), last = items[id]
    if (page === null) {
      // 받아 둔 글은 지운다. 여기서 적은 글은 함께 맞춘 적이 있을 때만 닫는다. 그 뒤에 사람이 다시 말했으면 그 말이 남는다.
      const kept = own && !fromElsewhere(own) && (!last || last.gone || own.saidAt > instant(at))
      if (own && !kept) { store.closeElsewhere(own.id, { remove: fromElsewhere(own) }); count += 1 }
      noted[id] = { rev, gone: true }
      continue
    }
    const checked = validateSharedPage(page)
    // 더 새 판이 올린 글은 이 컴퓨터의 플러그인이 그 판이 되면 처음부터 다시 받는다. 저장소의 쪽은 공동 판의 글로 덮지 않는다.
    if (!checked.ok || !spokenId(id)) { noted[id] = { rev, unknown: true }; continue }
    const got = checked.page, print = printOf(got), here = own && !fromElsewhere(own) && sharedPage(own)
    const mark = own && (fromElsewhere(own) ? own.provenance.print : here.ok ? printOf(here.page) : null)
    const closed = own ? null : store.closedHere(id)
    // 여기서 고친 뒤 맞춘 적이 없으면 사람이 나중에 한 말이 이긴다. 말한 때가 없는 글은 앞 판이 요지만 올린 것이라 여기 적은 글을 덮지 않는다.
    const wins = own ? mark !== print && (fromElsewhere(own) || last?.print === mark || Boolean(got.saidAt) && !(own.saidAt > got.saidAt))
      : closed.how !== 'hidden' && !(closed.at >= (got.saidAt ?? instant(at)))
    if (wins) {
      store.putElsewhere(localPage({ ...got, saidAt: got.saidAt ?? instant(at) }, print, unseenElsewhere(own, got)), { rev: got.sourceRev, seen: own ?? { id, rev: closed.rev } })
      count += 1
    }
    noted[id] = { rev, print, sourceRev: got.sourceRev, ...(here && mark === print && { mine: true }) }
  }
  return { noted, count }
}

/** 마지막으로 본 뒤에 다른 컴퓨터가 올린 것을 들인다. 들이다 멈추면 순번을 남기지 않아 다음에 같은 자리부터 다시 받는다. */
async function receive(store, link, timeoutMs) {
  let received = 0
  for (;;) {
    const memo = memoOf(store, link)
    const reply = await teamRequest(link, { action: 'pull', after: memo.head, limit: 50 }, timeoutMs)
    // 공동 판을 새로 만들었거나 앞 모습으로 되돌렸다. 처음부터 다시 견준다.
    if (reply.code === 'RESYNC_REQUIRED' && memo.head) { remember(store, link, now => Object.assign(now, { head: 0, items: {} })); continue }
    if (!reply.ok) {
      const at = Date.now()
      // 끊긴 채로 말할 때마다 같은 것을 다시 적지 않는다.
      if (reply.code === 'TEAM_TIMEOUT' || memo.trouble?.code !== reply.code) {
        remember(store, link, now => Object.assign(now, { trouble: { code: reply.code, at }, ...(reply.code === 'TEAM_TIMEOUT' && { quietUntil: at + QUIET_MS }) }))
      }
      return reply
    }
    const { noted, count } = take(store, memo.items, reply.changes)
    received += count
    if (reply.next > memo.head || memo.trouble) remember(store, link, now => {
      Object.assign(now.items, noted)
      now.head = Math.max(now.head, reply.next)
      delete now.trouble
      delete now.quietUntil
    })
    if (!reply.hasMore || reply.next <= memo.head) return { ok: true, received }
  }
}

/** 글을 고르기 전에 부른다. 이어지지 않았거나 늦으면 이 컴퓨터의 위키로 이어 간다. timeoutMs를 주는 쪽은 기다려도 되므로 끊긴 뒤에도 쉬지 않고 다시 묻는다. */
export async function receiveShared(store, env, timeoutMs) {
  const link = !store.readOnly && linkedTeam(env)
  if (!link || !timeoutMs && memoOf(store, link).quietUntil > Date.now()) return null
  return receive(store, link, timeoutMs ?? 650)
}

// ---- 올리기 ----

/** 공동 판에는 있고 여기서는 닫힌 쪽을 거둘지. 거두면 되돌릴 수 없으므로 사람이 닫은 것만 따라간다. 없어졌거나 뒤에서 치운 것은 거두지 않는다. */
function closes(store, id, item, live) {
  const { how, corrects } = store.closedHere(id)
  if (['withdrawn', 'hidden', 'rejected', 'forgotten'].includes(how)) return true
  if (how !== 'applied') return false
  const page = live.get(sharedId(corrects ?? ''))
  // 정한 글에 합쳤으면 그 글이 대신한다. 저장소의 쪽에 옮긴 것은 다른 컴퓨터의 쪽에는 없으므로, 저장소의 글이 새로 와 옮긴 판을 대신할 때까지 둔다.
  return Boolean(page) && (decidedHere(page) || Boolean(item.mine) && !page.appEdited)
}

/** 지금 올릴 것(send), 거둘 것(close), 올리지 않는 것과 까닭(held). retry면 공동 판이 받지 않은 글도 기다리지 않고 다시 보낸다. */
function outgoing(store, { items }, retry = false) {
  const pages = store.listPages({ forUpkeep: true })
  const live = new Map(pages.map(page => [sharedId(page.id), page]))
  const send = [], close = [], held = []
  for (const page of pages.filter(decidedHere)) {
    const { title } = page, id = sharedId(page.id), item = items[id]
    const keep = why => held.push({ id, title, why })
    if (item?.gone) { keep('gone'); continue }
    if (page.until && page.lifetimeState !== 'current') {
      // 날짜로 끝나는 것은 받은 컴퓨터도 스스로 뺀다. 거두면 기한을 늘려도 다시 올릴 수 없다.
      if (item?.mine && page.lifetimeState === 'expired' && page.until.kind !== 'date') close.push({ id, baseRev: item.rev })
      continue
    }
    const made = sharedPage(page)
    if (!made.ok) {
      // 이 컴퓨터가 올린 옛 글이 지금 정한 것인 양 남지 않게 한다.
      if (item?.mine) close.push({ id, baseRev: item.rev })
      keep(made.why)
      continue
    }
    const print = printOf(made.page)
    if (item?.unknown || item?.print === print) continue
    if (item?.refused === print && !retry && Date.now() - item.at < AGAIN_MS) { keep('refused'); continue }
    send.push({ id, print, baseRev: item?.rev ?? 0, page: { ...made.page, sourceRev: Math.max(page.rev, (item?.sourceRev ?? 0) + 1) } })
  }
  for (const [id, item] of Object.entries(items)) {
    if (!item.gone && !live.has(id) && closes(store, id, item, live)) close.push({ id, baseRev: item.rev })
  }
  send.sort((a, b) => a.page.saidAt < b.page.saidAt ? -1 : 1)
  return { send, close, held }
}

/** 하나를 올리거나 거두고 그 결과를 적는다. 그 사이 다른 컴퓨터가 고쳤으면 다시 받아 견주게 'again'을 준다. */
async function put(store, link, { id, print, baseRev, page }) {
  const request = page ? { action: 'publish', baseRev, page } : { action: 'withdraw', baseRev, id }
  const reply = await teamRequest(link, { ...request, requestId: 'share-' + digest(request).slice(0, 40) })
  const save = item => remember(store, link, now => { now.items[id] = item })
  if (reply.ok) save(page ? { rev: reply.change.rev, print, sourceRev: page.sourceRev, mine: true } : { rev: reply.change.rev, gone: true })
  else if (['CONFLICT', 'WITHDRAWN'].includes(reply.code)) return 'again'
  else if (['UNSAFE_CONTENT', 'BAD_REQUEST'].includes(reply.code)) remember(store, link, now => { now.items[id] = { ...now.items[id], refused: print, at: Date.now() } })
  else return reply
  return null
}

async function lockShare(link, waitMs) {
  for (const until = Date.now() + waitMs; ;) {
    const unlock = lockTeamWake(link, 'share')
    if (unlock || Date.now() >= until) return unlock
    await delay(300)
  }
}

/** 받고 올리기를 한 번에 맞춘다. 한 컴퓨터에서는 하나씩 돈다. 뒤에서 도는 프로세스와 명령이 부른다. retry는 사람이 부른 때다. */
export async function shareNow(store, env, { waitMs = 10_000, retry = false } = {}) {
  const link = !store.readOnly && linkedTeam(env)
  if (!link) return { ok: false, code: 'TEAM_DISABLED', message: '공동 판으로 이어진 다른 컴퓨터가 없어요.' }
  const unlock = await lockShare(link, waitMs)
  if (!unlock) return { ok: false, code: 'busy', message: '다른 프로세스가 맞추는 중이에요.' }
  const done = { sent: 0, closed: 0, received: 0 }
  const rest = reply => {
    remember(store, link, now => Object.assign(now, { trouble: { code: reply.code, at: Date.now() }, quietUntil: Date.now() + QUIET_MS }))
    return { ok: false, code: reply.code, message: reply.message, ...done }
  }
  try {
    for (let round = 0; round < 4; round += 1) {
      const got = await receive(store, link, 5000)
      if (!got.ok) return rest(got)
      done.received += got.received
      if (!sharing(store, env)) break
      const { send, close } = outgoing(store, memoOf(store, link), retry && round === 0)
      let again = false
      for (const job of [...send, ...close]) {
        const reply = await put(store, link, job)
        if (reply === 'again') again = true
        else if (reply) return rest(reply)
        else done[job.page ? 'sent' : 'closed'] += 1
      }
      if (!again) break
    }
    return { ok: true, ...done }
  } finally { unlock() }
}

/** 올리거나 거둘 것이 남아 있는지. 훅이 뒤에서 도는 프로세스를 띄울지 고른다. */
export function shareWaits(store, env) {
  const link = !store.readOnly && linkedTeam(env)
  if (!link || !sharing(store, env)) return false
  const memo = memoOf(store, link)
  if (memo.quietUntil > Date.now()) return false
  const { send, close } = outgoing(store, memo)
  return send.length + close.length > 0
}

/** 답을 기다리게 하지 않고 뒤에서 맞춘다. */
export function wakeSharing(env, root) {
  if (!linkedTeam(env)) return
  try {
    const job = spawn(process.execPath, ['--no-warnings', WORKER, 'team', 'share', '--background'], { cwd: root,
      env: { ...env, EGDESK_DEV_WIKI_ROOT: root }, stdio: 'ignore', detached: true })
    job.on('error', () => {})
    job.unref()
  } catch { /* 다음 대화에서 다시 올린다. */ }
}

/** 공유만 거둔 글. 이 컴퓨터에는 그대로 남고, 거둔 소식이 돌아와도 닫지 않는다. */
export function unshared(store, env, { id, rev }) {
  const link = !store.readOnly && linkedTeam(env)
  if (link) remember(store, link, now => { now.items[id] = { rev, gone: true } })
}

/** 사람이 보는 지금 상태. brief면 글의 목록 대신 수만 준다. */
export function shareStatus(store, env, { brief = false } = {}) {
  const link = linkedTeam(env)
  if (!link) return { linked: false, message: '공동 판으로 이어진 다른 컴퓨터가 없어 나누지 않아요.' }
  const memo = memoOf(store, link)
  const { send, close, held } = outgoing(store, memo)
  const { trouble } = memo
  return {
    linked: true, device: link.device, sharing: sharing(store, env) ? 'on' : 'off',
    shared: Object.values(memo.items).filter(item => item.mine).length,
    received: store.listPages().filter(fromElsewhere).length,
    ...(brief ? { waiting: send.length + close.length, notShared: held.length }
      : { waiting: [...send, ...close].map(job => job.id), notShared: held.map(({ id, title, why }) => ({ id, title, why: UNSHARED[why] })) }),
    ...(trouble && { trouble: { code: trouble.code, at: instant(trouble.at) } }),
  }
}
