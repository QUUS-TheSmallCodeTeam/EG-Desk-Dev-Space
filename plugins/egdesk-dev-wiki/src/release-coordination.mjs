// 별도 조율 서버의 전용 DB. 여기서 정한 차례는 작업 권한을 주지 않는다.
// 기기와 대화는 서버가 확인한 값만 쓴다. 보낸 글은 받는 대화의 read가 전체를, news가 첫 줄만 내보낸다.
import { createHash } from 'node:crypto'
import { cleanText, containsSecret } from './sanitizer.mjs'
import { transaction } from './schema.mjs'

const HOUR = 3_600_000
const DAY = 24 * HOUR
// 답을 바라지 않는 알림은 처음 온 것이 이만큼 기다리는 동안 모인 것까지 함께 전한다.
const GATHER = 10 * 60_000
const RESOURCES = ['main', 'db']
const FIELDS = {
  begin_command: ['resource', 'commandId', 'kind', 'ttlSeconds', 'about'],
  running_command: ['resource', 'commandId'],
  end_command: ['resource', 'commandId', 'successful', 'note', 'quiet'],
  completed: ['commandId', 'kind', 'about', 'note'],
  claim: ['resource', 'ttlSeconds', 'what', 'about'],
  takeover: ['resource', 'fence', 'ttlSeconds', 'reason'],
  renew: ['resource', 'ttlSeconds', 'fence'],
  release: ['resource', 'fence', 'delaySeconds'],
  validate: ['resource', 'fence', 'about'],
  send: ['to', 'body', 'ask', 'wake', 'autoWake', 'about', 'replyTo'],
  read: ['id', 'before', 'limit', 'unreadOnly'],
  ack: ['id'],
  check: ['active', 'notify', 'register'], news: ['turn'],
  wake_peek: ['watch'], wake_accept: ['id', 'watch'], wait_status: [], view: [],
}
const fail = (code, message) => ({ ok: false, code, message })
const invalid = () => fail('invalid_request', '요청한 일과 입력값을 확인해 주세요.')
const stale = () => fail('stale_fence', '현재 이 대화가 쥔 차례와 번호가 맞지 않거나 시간이 지났어요.')
const missing = () => fail('not_found', '이 대화에서 볼 수 있는 알림을 찾지 못했어요.')
const record = item => !!item && typeof item === 'object' && !Array.isArray(item) &&
  (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)
const identifier = item => typeof item === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(item)
const integer = (n, min = 1, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max
const optional = (item, valid) => item === undefined || valid(item)
function text(item, max) {
  if (typeof item !== 'string' || item.length > max * 2 || !item.isWellFormed() || [...item].length > max) return false
  const cleaned = cleanText(item, max * 2)
  return !!cleaned && [...cleaned].length <= max
}
const pr = item => typeof item === 'string' && /^#[1-9][0-9]{0,11}$/.test(item)
const same = (a, b) => a.device === b.device && a.session === b.session

function validateInput(actor, request) {
  if (!record(actor) || !identifier(actor.device) || !identifier(actor.session) ||
      !record(request) || typeof request.action !== 'string' || !Object.hasOwn(FIELDS, request.action)) return invalid()
  const { action, resource, requestId, to, about, ask, replyTo } = request
  if (Object.keys(request).some(key => !['action', 'requestId', ...FIELDS[action]].includes(key)) ||
      !optional(requestId, identifier) || (['send', 'takeover'].includes(action) && !requestId)) return invalid()
  if (FIELDS[action].includes('resource') && !RESOURCES.includes(resource)) return invalid()
  if (FIELDS[action].includes('commandId')) {
    if (!identifier(request.commandId) || !/^job:[0-9a-f]{12}:[0-9a-f]{12}$/u.test(request.commandId) || requestId) return invalid()
    if (action === 'completed' && !['pr-open', 'pr-ready', 'merge', 'deploy', 'database'].includes(request.kind)) return invalid()
    if (action === 'begin_command' && !(resource === 'db' ? request.kind === 'database'
      : ['merge', 'deploy'].includes(request.kind))) return invalid()
  }
  if (FIELDS[action].includes('fence') && !integer(request.fence)) return invalid()
  if (!optional(request.ttlSeconds, n => integer(n, 1, 900)) ||
      !optional(request.delaySeconds, n => integer(n, 0, 120)) ||
      !optional(request.what, value => text(value, 160)) || !optional(request.note, value => text(value, 200)) ||
      !optional(about, value => pr(value) || (action === 'send' && value === 'done')) ||
      ![ask, request.wake, request.autoWake, request.active, request.notify, request.unreadOnly, request.register, request.successful, request.watch, request.turn, request.quiet].every(value => optional(value, v => typeof v === 'boolean'))) return invalid()
  if (action === 'takeover' && !text(request.reason, 160)) return invalid()
  if (action === 'send') {
    if (!text(request.body, 1500) || !optional(replyTo, integer) ||
        (about === 'done' && (ask || replyTo)) || (!to && !replyTo)) return invalid()
    if (to !== undefined && (!record(to) || Object.keys(to).some(k => k !== 'device' && k !== 'session') ||
        !identifier(to.device) || (to.session != null && !identifier(to.session)))) return invalid()
  }
  if ((['ack', 'wake_accept'].includes(action) && !integer(request.id)) || !optional(request.id, integer) ||
      !optional(request.before, integer) || !optional(request.limit, n => integer(n, 1, 20))) return invalid()
  if (containsSecret([actor.device, actor.session, request, cleanText(request.body, 3000), cleanText(request.what, 320, { singleLine: true }), cleanText(request.note, 400, { singleLine: true }), cleanText(request.reason, 320)])) {
    return fail('secret_blocked', '비밀값처럼 보이는 글을 빼고 다시 보내 주세요.')
  }
  return null
}

// 소유자가 없어져도 각 차례의 마지막 번호는 지우지 않는다.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS release_coord_leases (
    resource TEXT PRIMARY KEY, fence INTEGER NOT NULL DEFAULT 0,
    device TEXT, session TEXT, what TEXT, about TEXT, since INTEGER, until INTEGER
  ) STRICT;
  INSERT OR IGNORE INTO release_coord_leases (resource) VALUES ('main'), ('db');
  CREATE TABLE IF NOT EXISTS release_coord_waiters (
    device TEXT, session TEXT, resource TEXT, expires INTEGER NOT NULL, ready INTEGER,
    PRIMARY KEY (device, session, resource)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS release_coord_active (
    device TEXT PRIMARY KEY, session TEXT NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS release_coord_peers (
    device TEXT NOT NULL, session TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY(device, session)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS release_coord_completed (
    device TEXT NOT NULL, session TEXT NOT NULL, command_id TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY(device,session,command_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS release_coord_wakes (
    device TEXT, session TEXT, through_id INTEGER NOT NULL, turns INTEGER NOT NULL,
    started INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(device, session)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS release_coord_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
    sender TEXT NOT NULL, origin TEXT NOT NULL, recipient TEXT NOT NULL, target TEXT,
    ask INTEGER NOT NULL, wake INTEGER NOT NULL, about TEXT, reply_to INTEGER UNIQUE,
    body TEXT NOT NULL, seen INTEGER, reminded INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS release_coord_inbox ON release_coord_messages(recipient, target, id);
  CREATE INDEX IF NOT EXISTS release_coord_outbox ON release_coord_messages(sender, origin, ask);
  CREATE INDEX IF NOT EXISTS release_coord_age ON release_coord_messages(at);
  CREATE TABLE IF NOT EXISTS release_coord_told (id INTEGER PRIMARY KEY, at INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS release_coord_receipts (
    device TEXT, session TEXT, request_id TEXT, at INTEGER NOT NULL,
    signature TEXT NOT NULL, result TEXT NOT NULL,
    PRIMARY KEY (device, session, request_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS release_coord_receipt_age ON release_coord_receipts(at);
  CREATE TABLE IF NOT EXISTS release_coord_commands (
    device TEXT, session TEXT, command_id TEXT, resource TEXT NOT NULL, fence INTEGER NOT NULL,
    at INTEGER NOT NULL, done INTEGER, keep_until INTEGER, managed INTEGER NOT NULL,
    PRIMARY KEY(device, session, command_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS release_coord_commands_active ON release_coord_commands(resource, fence, managed, done);
`

function expire(db, at) {
  db.prepare('DELETE FROM release_coord_commands WHERE at <= ?').run(at - 7 * DAY)
  db.prepare('DELETE FROM release_coord_receipts WHERE at <= ?').run(at - 7 * DAY)
  db.prepare('DELETE FROM release_coord_active WHERE at <= ?').run(at - 7 * DAY)
  db.prepare('DELETE FROM release_coord_peers WHERE at <= ?').run(at - 7 * DAY)
  db.prepare('DELETE FROM release_coord_completed WHERE at <= ?').run(at - DAY)
  db.prepare('DELETE FROM release_coord_wakes WHERE last <= ?').run(at - 7 * DAY)
  db.prepare('DELETE FROM release_coord_told WHERE at <= ?').run(at - 7 * DAY)
  db.prepare("DELETE FROM release_coord_messages WHERE at <= ? OR (about = 'done' AND at <= ?)").run(at - 7 * DAY, at - DAY)
  for (const row of db.prepare('SELECT resource, until FROM release_coord_leases WHERE until <= ?').all(at)) {
    db.prepare(`UPDATE release_coord_leases SET device=NULL, session=NULL, what=NULL, about=NULL, since=NULL, until=NULL
      WHERE resource=?`).run(row.resource)
    db.prepare('UPDATE release_coord_waiters SET ready=? WHERE resource=? AND ready IS NULL').run(row.until, row.resource)
  }
  db.prepare('DELETE FROM release_coord_waiters WHERE expires <= ? OR ready <= ?').run(at, at - 2 * HOUR)
}

function leaseResult(db, lease, about) {
  const result = { lease, fence: lease.fence, until: lease.until }
  if ((lease.about || about) && db.prepare(`SELECT 1 FROM release_coord_messages
    WHERE recipient=? AND target=? AND seen IS NULL AND about IN (?, ?) LIMIT 1`)
    .get(lease.device, lease.session, lease.about, about ?? null)) {
    return { ...fail('unread', '이 작업과 관련된 알림을 먼저 읽고 읽음으로 표시해 주세요. 차례는 유지돼요.'), ...result }
  }
  return { ok: true, ...result }
}

function coordinateLease(db, actor, request, at, replay) {
  const { action, resource, fence, ttlSeconds = resource === 'db' ? 900 : 300, delaySeconds = 0 } = request
  const { device, session } = actor
  const get = () => ({ ...db.prepare('SELECT * FROM release_coord_leases WHERE resource=?').get(resource) })
  const current = get()
  if (replay) {
    if (action === 'release') return replay
    if (current.fence !== replay.fence || !same(current, actor)) return stale()
    return leaseResult(db, current, request.about)
  }
  if (action === 'takeover') {
    if (!current.device || current.fence !== fence || same(current, actor)) return stale()
    db.prepare(`UPDATE release_coord_leases SET fence=fence+1,device=?,session=?,what=?,about=NULL,since=?,until=? WHERE resource=?`)
      .run(device, session, '긴급 인계', at, at + ttlSeconds * 1000, resource)
    db.prepare('DELETE FROM release_coord_waiters WHERE device=? AND session=? AND resource=?').run(device, session, resource)
    db.prepare('UPDATE release_coord_waiters SET ready=NULL WHERE resource=?').run(resource)
    send(db, actor, { to: { device: current.device, session: current.session }, wake: true,
      body: '사용자가 직접 긴급 인계를 요청해 ' + resource + ' 차례를 넘겨받았습니다. 사유는 “' + request.reason + '”입니다.' }, at)
    return leaseResult(db, get())
  }
  if (action === 'claim') {
    if (current.device && !same(current, actor)) {
      db.prepare(`INSERT INTO release_coord_waiters(device,session,resource,expires) VALUES(?,?,?,?)
        ON CONFLICT(device,session,resource) DO UPDATE SET ready=NULL`).run(device, session, resource, at + 3 * HOUR)
      return { ...fail('busy', '다른 대화가 차례를 쥐고 있어요.'), lease: current, at }
    }
    if (!current.device) {
      db.prepare(`UPDATE release_coord_leases SET fence=fence+1,device=?,session=?,what=?,about=?,since=?,until=?
        WHERE resource=?`).run(device, session, cleanText(request.what, 320, { singleLine: true }), request.about ?? null,
        at, at + ttlSeconds * 1000, resource)
      db.prepare('DELETE FROM release_coord_waiters WHERE device=? AND session=? AND resource=?').run(device, session, resource)
      db.prepare('UPDATE release_coord_waiters SET ready=NULL WHERE resource=?').run(resource)
    } else if (!current.about && request.about) {
      // 차례를 잡은 다음에 PR이 정해져도 이후 번호 확인에서 미확인 알림을 놓치지 않는다.
      db.prepare('UPDATE release_coord_leases SET about=? WHERE resource=?').run(request.about, resource)
    }
    // 같은 주인이 다시 잡아도 만료 시각은 유지한다. 늘리려면 현재 번호로 renew를 부른다.
    return leaseResult(db, get(), request.about)
  }
  if (!same(current, actor) || current.fence !== fence) return stale()
  if (action === 'release') {
    const until = Math.min(current.until, at + delaySeconds * 1000)
    db.prepare('UPDATE release_coord_leases SET until=? WHERE resource=?').run(until, resource)
    if (until === at) expire(db, at)
    return { ok: true, resource, fence, until }
  }
  if (action === 'renew') {
    db.prepare('UPDATE release_coord_leases SET until=? WHERE resource=?').run(Math.max(current.until, at + ttlSeconds * 1000), resource)
  }
  return leaseResult(db, get(), request.about)
}

// The server pairs the tool's start and its terminal result in one transaction.
// Only the original actor and fence can release a command. A later explicit
// claim or renewal takes ownership away from automatic cleanup.
function coordinateCommand(db, actor, request, at) {
  const { device, session } = actor
  const { resource, commandId, kind } = request
  const prior = db.prepare('SELECT * FROM release_coord_commands WHERE device=? AND session=? AND command_id=?')
    .get(device, session, commandId)
  const current = db.prepare('SELECT * FROM release_coord_leases WHERE resource=?').get(resource)
  if (prior && prior.resource !== resource) return invalid()
  if (request.action === 'running_command') {
    if (!prior || prior.done != null || prior.fence !== current.fence || !same(actor, current)) return stale()
    const until = Math.max(current.until, prior.at + 900_000)
    if (prior.managed && until > current.until) db.prepare('UPDATE release_coord_leases SET until=? WHERE resource=?').run(until, resource)
    return { ok: true, resource, until: prior.managed ? until : current.until }
  }
  if (request.action === 'end_command') {
    if (!prior) {
      // 남이 쥔 동안에도 명령은 돌 수 있다. 그 일이 끝났으면 더 기다릴 까닭이 없다.
      if (request.successful) db.prepare('DELETE FROM release_coord_waiters WHERE device=? AND session=? AND resource=?').run(device, session, resource)
      return stale()
    }
    if (prior.done != null) return { ok: true, duplicate: true, released: false }
    if (prior.fence !== current.fence || !same(actor, current)) {
      // 이 명령이 도는 사이 시간이 지나 다른 대화의 명령이 차례를 이어 잡았으면 두 일이 겹쳤을 수 있다.
      const taken = prior.managed && db.prepare(`SELECT 1 FROM release_coord_commands
        WHERE resource=? AND fence>? AND NOT (device=? AND session=?) LIMIT 1`).get(resource, prior.fence, device, session)
      return { ...stale(), ...(taken && { taken: true }) }
    }
    const keep = prior.keep_until === null || request.successful === false ? at : at + 120_000
    db.prepare('UPDATE release_coord_commands SET done=?,keep_until=? WHERE device=? AND session=? AND command_id=?')
      .run(at, keep, device, session, commandId)
    const group = db.prepare('SELECT sum(done IS NULL) AS pending, max(keep_until) AS keep FROM release_coord_commands WHERE resource=? AND fence=?')
      .get(resource, prior.fence)
    // quiet는 명령은 끝났지만 무엇이 됐는지 확실하지 않다는 뜻이다. 차례만 돌려주고 끝난 일로 알리지 않는다.
    if (request.successful && !request.quiet) completed(db, actor, {
      commandId, kind: prior.keep_until !== null ? 'deploy' : resource === 'db' ? 'database' : 'merge',
      about: current.about, note: request.note,
    }, at)
    if (!prior.managed || group.pending) return { ok: true, released: false }
    const delaySeconds = Math.max(0, Math.min(120, Math.ceil((group.keep - at) / 1000)))
    const result = coordinateLease(db, actor, { action: 'release', resource, fence: prior.fence, delaySeconds }, at)
    return { ...result, released: result.ok && !delaySeconds }
  }
  if (prior) {
    if (prior.done != null || prior.fence !== current.fence || !same(actor, current)) return stale()
    return { ...leaseResult(db, current, request.about), managed: !!prior.managed, duplicate: true }
  }
  const managed = !current.device || Boolean(db.prepare('SELECT 1 FROM release_coord_commands WHERE resource=? AND fence=? AND managed=1 LIMIT 1')
    .get(resource, current.fence))
  const ttlSeconds = request.ttlSeconds ?? (kind === 'merge' ? 300 : 900)
  const what = { merge: '병합', deploy: '배포', database: '데이터베이스 변경' }[kind]
  // 이어 쥔 차례도 지금 하는 일로 보인다. 직접 잡으며 적은 이름은 지킨다.
  if (managed && same(current, actor)) db.prepare('UPDATE release_coord_leases SET what=?,about=? WHERE resource=?').run(what, request.about ?? null, resource)
  let result = coordinateLease(db, actor, { action: 'claim', resource, ttlSeconds, about: request.about, what }, at)
  if (!result.ok && result.code !== 'unread') return result
  if (managed && current.device && result.until < at + ttlSeconds * 1000) {
    result = coordinateLease(db, actor, { action: 'renew', resource, fence: current.fence, about: request.about, ttlSeconds }, at)
  }
  db.prepare('INSERT INTO release_coord_commands(device,session,command_id,resource,fence,at,keep_until,managed) VALUES(?,?,?,?,?,?,?,?)')
    .run(device, session, commandId, resource, result.fence, at, kind === 'deploy' ? 0 : null, Number(managed))
  return { ...result, managed, at }
}

function send(db, actor, request, at) {
  const { replyTo, ask = false } = request
  let { to, about = null } = request
  if (replyTo) {
    const question = db.prepare(`SELECT sender AS device, origin AS session, about FROM release_coord_messages
      WHERE id=? AND recipient=? AND target=? AND ask=1`).get(replyTo, actor.device, actor.session)
    if (!question || (to && !same(to, question)) || (about && question.about !== about)) return missing()
    if (db.prepare('SELECT 1 FROM release_coord_messages WHERE reply_to=?').get(replyTo)) {
      return fail('answered', '이미 답한 물음이에요.')
    }
    to = question
    about = question.about
    db.prepare('UPDATE release_coord_messages SET seen=coalesce(seen,?) WHERE id=?').run(at, replyTo)
  }
  const target = to.session ?? db.prepare('SELECT session FROM release_coord_active WHERE device=?').get(to.device)?.session ?? null
  const wake = !!(ask || replyTo || request.wake)
  const { lastInsertRowid: id } = db.prepare(`INSERT INTO release_coord_messages
    (at,sender,origin,recipient,target,ask,wake,about,reply_to,body) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(at, actor.device, actor.session, to.device, target, Number(ask), Number(wake), about, replyTo ?? null, cleanText(request.body, 3000))
  if (about === 'done') trimCompleted(db, to.device, target)
  return { ok: true, id, wake }
}

// 한 일은 명령을 돌린 쪽이 note로 적어 보낸다. 그런 칸이 없던 때의 기기가 보낸 것만 여기서 이름을 붙인다.
const FINISHED = {
  merge: 'main 병합을 마쳤습니다', deploy: '배포를 마쳤습니다', database: '데이터베이스 변경을 마쳤습니다',
  'pr-open': 'PR을 열었습니다', 'pr-ready': 'PR을 검토 준비 상태로 바꿨습니다',
}

function completed(db, actor, { commandId, kind, about, note }, at) {
  const recorded = db.prepare('INSERT OR IGNORE INTO release_coord_completed VALUES(?,?,?,?)')
    .run(actor.device, actor.session, commandId, at)
  if (!recorded.changes) return { ok: true, duplicate: true }
  const body = note ?? (about ? FINISHED[kind] + '(' + about + ')' : FINISHED[kind])
  const recipients = db.prepare(`SELECT device,session FROM (
    SELECT device,session,at FROM release_coord_active
    UNION ALL SELECT device,session,at FROM release_coord_peers WHERE device=?
  ) WHERE device<>? OR session<>? GROUP BY device,session ORDER BY max(at) DESC LIMIT 100`)
    .all(actor.device, actor.device, actor.session)
  for (const to of recipients) send(db, actor, { to, body, about: 'done' }, at)
  return { ok: true, sent: recipients.length }
}

function trimCompleted(db, device, session) {
  db.prepare(`DELETE FROM release_coord_messages WHERE id IN (
    SELECT id FROM release_coord_messages WHERE recipient=? AND target IS ? AND about='done'
    ORDER BY id DESC LIMIT -1 OFFSET 30)`).run(device, session)
}

// 이미 전한 알림. 도구 결과, 다음 말, 깨우기, read 가운데 어느 길로 갔든 한 번만 적어 다른 길이 되풀이하지 않는다.
function tell(db, rows, at) {
  const save = db.prepare('INSERT OR IGNORE INTO release_coord_told(id,at) VALUES(?,?)')
  for (const { id } of rows) save.run(id, at)
}
const untold = alias => 'NOT EXISTS (SELECT 1 FROM release_coord_told AS told WHERE told.id=' + alias + '.id)'

// 급한지 가릴 첫 줄만 준다. 전체 글은 받는 대화가 read로 읽는다.
function opening(body) {
  const lines = body.split('\n').map(line => line.trim()).filter(Boolean)
  const line = cleanText(lines[0], 140, { singleLine: true })
  return { text: line, more: lines.length > 1 || line.length < cleanText(lines[0], 3000, { singleLine: true }).length }
}

// 일하는 중인 대화가 도구를 쓸 때마다 묻는다. 답을 바라거나 깨우기로 보낸 것은 바로, 나머지는 모아서 준다.
// turn은 새 차례가 시작될 때라 모으지 않고 다 준다. nextAt은 신호가 없어도 다시 물을 시각이다.
function news(db, { device, session }, { turn = false }, at) {
  const rows = db.prepare(`SELECT * FROM release_coord_messages AS m WHERE recipient=? AND target=? AND seen IS NULL
    AND ${untold('m')} ORDER BY id LIMIT 100`).all(device, session)
  const now = rows.filter(row => row.ask || row.wake)
  const later = rows.filter(row => !row.ask && !row.wake)
  const due = later.length > 0 && (turn || later[0].at + GATHER <= at)
  const told = due ? rows : now
  tell(db, told, at)
  const ready = db.prepare(`DELETE FROM release_coord_waiters WHERE device=? AND session=? AND ready IS NOT NULL
    RETURNING resource`).all(device, session).map(row => row.resource).sort()
  const waiting = db.prepare(`SELECT min(l.until) AS until FROM release_coord_waiters AS w JOIN release_coord_leases AS l USING(resource)
    WHERE w.device=? AND w.session=? AND w.ready IS NULL`).get(device, session).until
  const nextAt = Math.min(waiting ?? Infinity, later.length && !due ? later[0].at + GATHER : Infinity)
  return { ok: true, at, ready, nextAt: Number.isFinite(nextAt) ? nextAt : null, notices: told.map(row => ({
    id: row.id, at: row.at, device: row.sender, session: row.origin, ask: !!row.ask, wake: !!row.wake,
    about: row.about, replyTo: row.reply_to, ...opening(row.body),
  })) }
}

function read(db, actor, { id = null, before = null, limit = 20, unreadOnly = false }, at) {
  const rows = db.prepare(`SELECT * FROM release_coord_messages WHERE recipient=? AND target=?
    AND (? IS NULL OR id=?) AND (? IS NULL OR id<?) AND (?=0 OR seen IS NULL)
    ORDER BY id DESC LIMIT ?`).all(actor.device, actor.session, id, id, before, before, Number(unreadOnly), limit)
  if (id && !rows.length) return missing()
  tell(db, rows, at)
  const messages = rows.map(row => ({
    id: row.id, at: row.at, from: { device: row.sender, session: row.origin },
    to: { device: row.recipient, session: row.target }, ask: !!row.ask, wake: !!row.wake,
    about: row.about, replyTo: row.reply_to, seenAt: row.seen, body: row.body,
  }))
  return { ok: true, messages }
}

function ack(db, actor, { id }, at) {
  const changed = db.prepare(`UPDATE release_coord_messages SET seen=coalesce(seen,?)
    WHERE id=? AND recipient=? AND target=? RETURNING seen`).get(at, id, actor.device, actor.session)
  return changed ? { ok: true, id, seenAt: changed.seen } : missing()
}

// 신호를 받은 쪽이 명시적으로 물을 때만 새 알림을 센다. 실제로 대화를 열거나 실행하지 않는다.
function notification(db, device, session, active, at) {
  const save = db.prepare(`INSERT OR REPLACE INTO release_coord_wakes
    (device,session,through_id,turns,started,last) VALUES(?,?,?,?,?,?)`)
  const quiet = { count: 0, stop: false, nextAt: null }
  if (active) {
    const { newest } = db.prepare(`SELECT coalesce(max(id),0) AS newest FROM release_coord_messages
      WHERE recipient=? AND target=?`).get(device, session)
    save.run(device, session, newest, 0, at, at)
    return quiet
  }
  const prev = db.prepare('SELECT * FROM release_coord_wakes WHERE device=? AND session=?').get(device, session)
  // 마지막 사용자 대화가 바뀐 뒤에도 하루 동안은 원래 물었던 대화가 그 답을 기다릴 수 있다.
  const pending = db.prepare(`SELECT count(*) AS count,max(id) AS newest FROM release_coord_messages AS m
    WHERE recipient=? AND target=? AND id>? AND wake=1 AND seen IS NULL AND ${untold('m')} AND (
      EXISTS (SELECT 1 FROM release_coord_active WHERE device=m.recipient AND session=m.target)
      OR EXISTS (SELECT 1 FROM release_coord_messages AS q WHERE q.id=m.reply_to AND q.at>?))`)
    .get(device, session, prev?.through_id ?? 0, at - DAY)
  if (!pending.count) return quiet
  if (prev?.turns >= 6 && prev.last + HOUR > at) return { ...quiet, stop: true, nextAt: prev.last + HOUR }
  const reset = !prev?.turns || (prev.turns < 6 && prev.started + HOUR <= at)
  const turns = reset ? 1 : Math.min(6, prev.turns + 1)
  save.run(device, session, pending.newest, turns, reset ? at : prev.started, at)
  return { count: pending.count, stop: turns === 6, nextAt: turns === 6 ? at + HOUR : null }
}

function wakePeek(db, { device, session }, at, watch) {
  const previous = db.prepare('SELECT * FROM release_coord_wakes WHERE device=? AND session=?').get(device, session)
  const unrestricted = !watch || !!db.prepare('SELECT 1 FROM release_coord_active WHERE device=? AND session=?').get(device, session)
  const pending = db.prepare(`SELECT m.id,m.at,m.sender AS device,m.origin AS session,q.at AS asked
    FROM release_coord_messages AS m LEFT JOIN release_coord_messages AS q ON q.id=m.reply_to
    WHERE m.recipient=? AND m.target=? AND m.id>? AND m.wake=1 AND m.seen IS NULL AND ${untold('m')} AND (? OR q.at>?) ORDER BY m.id LIMIT 1`)
    .get(device, session, previous?.through_id ?? 0, Number(unrestricted), at - DAY)
  const result = { ok: true, pending: null, at }
  if (watch) {
    const asked = unrestricted ? null : db.prepare(`SELECT max(q.at) AS latest FROM release_coord_messages AS q
      WHERE q.sender=? AND q.origin=? AND q.ask=1 AND q.at>?
      AND NOT EXISTS (SELECT 1 FROM release_coord_messages AS reply WHERE reply.reply_to=q.id)`)
      .get(device, session, at - DAY).latest
    const until = Math.max(asked ?? -1, pending?.asked ?? -1)
    Object.assign(result, { watching: unrestricted || until >= 0, until: unrestricted || until < 0 ? null : until + DAY })
  }
  if (!pending) return result
  if (previous?.turns >= 6 && previous.last + HOUR > at) {
    return { ...result, nextAt: previous.last + HOUR }
  }
  const turns = !previous?.turns || (previous.turns < 6 && previous.started + HOUR <= at) ? 1 : Math.min(6, previous.turns + 1)
  const { id, at: sentAt, device: sender, session: origin } = pending
  return { ...result, pending: { id, sentAt, device: sender, session: origin, stop: turns === 6 }, turns }
}

function wakeAccept(db, actor, { id, watch }, at) {
  // A human prompt may have already seen the notice while the transport was sending.
  const { pending, turns } = wakePeek(db, actor, at, watch)
  if (pending?.id !== id) return { ok: true, recorded: false }
  db.prepare(`INSERT INTO release_coord_wakes(device,session,through_id,turns,started,last) VALUES(?,?,?,?,?,?)
    ON CONFLICT(device,session) DO UPDATE SET through_id=excluded.through_id,turns=excluded.turns,
    started=CASE WHEN excluded.turns=1 THEN excluded.started ELSE release_coord_wakes.started END,last=excluded.last`)
    .run(actor.device, actor.session, id, turns, at, at)
  tell(db, [pending], at)
  return { ok: true, recorded: true }
}

function waitStatus(db, { device, session }, at) {
  const rows = db.prepare(`SELECT w.resource,w.ready,w.expires,l.until FROM release_coord_waiters AS w
    JOIN release_coord_leases AS l USING(resource) WHERE w.device=? AND w.session=? ORDER BY w.resource`).all(device, session)
  return { ok: true, at, rows: rows.map(row => ({ ...row })) }
}

function view(db, { device, session }) {
  const leases = db.prepare('SELECT * FROM release_coord_leases WHERE device IS NOT NULL ORDER BY resource').all()
  // Only the conversation's own inbox and outbox are visible; use read for text.
  const messages = db.prepare(`SELECT id,at,sender AS fromDevice,origin AS fromSession,recipient AS toDevice,
    target AS toSession,ask,wake,about,reply_to AS replyTo,seen AS seenAt
    FROM release_coord_messages WHERE (sender=? AND origin=?) OR (recipient=? AND target=?)
    ORDER BY id DESC LIMIT 20`).all(device, session, device, session)
  return { ok: true, leases, messages }
}

function check(db, { device, session }, { active, notify, register }, at) {
  if (active || register) db.prepare(`INSERT INTO release_coord_peers VALUES(?,?,?)
    ON CONFLICT(device,session) DO UPDATE SET at=excluded.at`).run(device, session, at)
  if (active) {
    // 사람이 마지막으로 말을 건 대화만 기기 앞으로 온 알림을 받는다. 이미 배달된 알림은 옮기지 않는다.
    db.prepare(`INSERT INTO release_coord_active(device,session,at) VALUES(?,?,?)
      ON CONFLICT(device) DO UPDATE SET session=excluded.session, at=excluded.at`).run(device, session, at)
    db.prepare('UPDATE release_coord_messages SET target=? WHERE recipient=? AND target IS NULL').run(session, device)
    trimCompleted(db, device, session)
  }
  const leases = db.prepare('SELECT * FROM release_coord_leases WHERE device IS NOT NULL ORDER BY resource').all().map(row => ({ ...row }))
  const available = RESOURCES.filter(resource => !leases.some(row => row.resource === resource))
  const ready = db.prepare('DELETE FROM release_coord_waiters WHERE device=? AND session=? AND ready IS NOT NULL RETURNING resource')
    .all(device, session).map(row => row.resource).sort()
  const senders = db.prepare(`SELECT sender AS device, origin AS session, count(*) AS count, sum(wake) AS wake
    FROM release_coord_messages WHERE recipient=? AND target=? AND seen IS NULL
    GROUP BY sender,origin ORDER BY max(id) DESC`).all(device, session).map(row => ({ ...row }))
  const unread = senders.reduce((n, row) => n + row.count, 0)
  const completed = db.prepare(`SELECT id,at,sender AS device,origin AS session FROM release_coord_messages
    WHERE recipient=? AND target=? AND about='done' AND seen IS NULL ORDER BY id DESC LIMIT 30`)
    .all(device, session).map(row => ({ ...row }))
  const unanswered = db.prepare(`SELECT id,at,recipient AS device,target AS session,about,at<=? AS overdue
    FROM release_coord_messages AS q WHERE sender=? AND origin=? AND ask=1
    AND NOT EXISTS (SELECT 1 FROM release_coord_messages WHERE reply_to=q.id)
    ORDER BY id DESC LIMIT 20`).all(at - DAY, device, session).map(row => ({ ...row, overdue: !!row.overdue }))
  // 첫 줄을 전한 물음은 read로 열지 않았어도 받은 것이다. 답이 없으면 두 시간마다 다시 알린다.
  const reminders = db.prepare(`UPDATE release_coord_messages SET reminded=? WHERE id IN (
    SELECT q.id FROM release_coord_messages AS q LEFT JOIN release_coord_told AS told ON told.id=q.id
    WHERE q.recipient=? AND q.target=? AND q.ask=1 AND q.at>? AND coalesce(q.reminded,q.seen,told.at)<=?
    AND NOT EXISTS (SELECT 1 FROM release_coord_messages WHERE reply_to=q.id) ORDER BY q.id LIMIT 20)
    RETURNING id, at, sender AS device, origin AS session, about`)
    .all(at, device, session, at - DAY, at - 2 * HOUR).map(row => ({ ...row }))
  const redirected = db.prepare(`SELECT q.id,q.sender AS device,q.origin AS session FROM release_coord_messages AS q
    JOIN release_coord_active AS a ON a.device=q.recipient AND a.session=?
    WHERE q.recipient=? AND q.target<>a.session AND q.ask=1 AND q.seen IS NULL AND q.at<=?
    ORDER BY q.id DESC LIMIT 20`).all(session, device, at - 30 * 60 * 1000).map(row => ({ ...row }))
  const olderQuestions = db.prepare(`SELECT q.id,q.recipient AS device,q.origin AS session FROM release_coord_messages AS q
    JOIN release_coord_active AS a ON a.device=q.sender AND a.session=?
    WHERE q.sender=? AND q.origin<>a.session AND q.ask=1 AND q.at<=?
    AND NOT EXISTS (SELECT 1 FROM release_coord_messages AS reply WHERE reply.reply_to=q.id)
    ORDER BY q.id DESC LIMIT 20`).all(session, device, at - 2 * DAY).map(row => ({ ...row }))
  const newestUnread = unread && db.prepare('SELECT max(id) AS last FROM release_coord_messages WHERE recipient=? AND target=? AND seen IS NULL')
    .get(device, session).last
  const peers = db.prepare(`SELECT device,session,at FROM release_coord_peers
    ORDER BY at DESC LIMIT 50`).all().map(row => ({ ...row }))
  const result = { ok: true, leases, available, ready, unread, newestUnread, senders, completed, unanswered, reminders, redirected, olderQuestions, peers }
  if (active || notify) result.notice = notification(db, device, session, active, at)
  return result
}

// 요청 장부에는 본문이나 작업 설명을 복사하지 않는다.
function fingerprint({ autoWake: _, ...request }) {
  return createHash('sha256').update(JSON.stringify(request, [...Object.keys(request), 'device', 'session'].sort())).digest('hex')
}

export function createReleaseCoordination(db, { now = Date.now } = {}) {
  // 두 프로세스가 겹치면 transaction이 잠깐씩 다시 시도하므로 전용 연결의 한 번 대기를 짧게 둔다.
  db.exec('PRAGMA busy_timeout=75; PRAGMA secure_delete=ON;')
  transaction(db, () => db.exec(SCHEMA), 3)
  return function coordinate(actor, request, { directTakeover = false } = {}) {
    const error = validateInput(actor, request)
    if (error) return error
    if (request.action === 'takeover' && !directTakeover) return fail('direct_input_required', '이 맥의 현재 T3 대화에서 직접 하신 긴급 인계 요청을 확인할 수 없어요.')
    const { device, session } = actor
    const { action, requestId } = request
    const signature = requestId && !['check', 'read', 'validate'].includes(action) ? fingerprint(request) : null
    try {
      return transaction(db, () => {
        // 잠금을 얻은 뒤에 시각을 잰다. 줄을 서 있는 동안 만료된 번호는 통과하지 않는다.
        const at = now()
        if (!integer(at, 0, Number.MAX_SAFE_INTEGER - DAY)) return fail('clock', '서버 시각을 확인할 수 없어요.')
        expire(db, at)
        let replay
        if (signature) {
          const receipt = db.prepare(`SELECT signature,result FROM release_coord_receipts
            WHERE device=? AND session=? AND request_id=?`).get(device, session, requestId)
          if (receipt) {
            if (receipt.signature !== signature) return fail('request_conflict', '같은 요청 번호로 다른 내용을 보낼 수 없어요.')
            replay = JSON.parse(receipt.result)
            if (action === 'send' || action === 'ack') return replay
          }
        }
        let result
        switch (action) {
          case 'begin_command':
          case 'running_command':
          case 'end_command': return coordinateCommand(db, actor, request, at)
          case 'completed': return completed(db, actor, request, at)
          case 'wake_peek': return wakePeek(db, actor, at, request.watch)
          case 'wake_accept': return wakeAccept(db, actor, request, at)
          case 'wait_status': return waitStatus(db, actor, at)
          case 'view': return view(db, actor)
          case 'send': result = send(db, actor, { ...request, wake: request.wake ?? request.autoWake }, at); break
          case 'ack': result = ack(db, actor, request, at); break
          case 'read': return read(db, actor, request, at)
          case 'news': return news(db, actor, request, at)
          case 'check': return check(db, actor, request, at)
          default: result = coordinateLease(db, actor, request, at, replay)
        }
        if (!replay && (action === 'claim' || action === 'renew') && result.fence) {
          db.prepare('UPDATE release_coord_commands SET managed=0 WHERE resource=? AND fence=? AND managed=1')
            .run(request.resource, result.fence)
        }
        if (signature && !replay && (result.ok || result.code === 'unread')) {
          const receipt = result.lease ? { fence: result.fence } : result
          db.prepare(`INSERT INTO release_coord_receipts(device,session,request_id,at,signature,result)
            VALUES(?,?,?,?,?,?)`).run(device, session, requestId, at, signature, JSON.stringify(receipt))
        }
        return result
      }, 3)
    } catch {
      return fail('storage', '조율 기록을 안전하게 처리하지 못했어요. 작업 전에 다시 확인해 주세요.')
    }
  }
}
