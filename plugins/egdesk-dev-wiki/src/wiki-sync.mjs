// 공동 판에는 고른 쪽의 요지와, 옮겨도 되는 갈래와 까닭만 들어온다. 원문과 근거의 대조는 보내는 기기에서 한다.
// 이 모듈은 받은 쪽을 검사해 쌓아 두고 내줄 뿐이다. 로컬 위키, 훅, 명령 실행으로 이어지는 경로가 없다. 위키에 들이는 일은 team-share.mjs가 한다.
import { createHash } from 'node:crypto'
import { loadCatalog } from './indexer.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { DEV_KINDS, SAFE_ID, transaction } from './schema.mjs'
import { wikiUntil } from './wiki-lifetime.mjs'

const SEEDS = new Map(loadCatalog().pages.map(page => [page.id, page.kind]))
const PAGE = ['id', 'title', 'summary', 'readWhen', 'area', 'kind', 'sourceRev']
// 없어도 되는 칸: 사람이 말한 때, 기한, 정정이 걸린 쪽, 걸린 파일, 요지 밖의 갈래와 까닭(빈 목록이면 더 없다는 뜻).
const MORE = ['saidAt', 'until', 'corrects', 'files', 'detail']
const DETAIL = { lines: 80, line: 600, all: 6000 }
const FIELDS = new Map([
  ['publish', ['action', 'requestId', 'baseRev', 'page']],
  ['withdraw', ['action', 'requestId', 'baseRev', 'id']],
  ['pull', ['action', 'after', 'limit']],
  ['shared_news', ['action', 'after']],
  ['history', ['action', 'id', 'after', 'limit']],
  ['current', ['action', 'id', 'after', 'head', 'limit']],
])
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const natural = n => Number.isSafeInteger(n) && n >= 0
const bad = (code, message, details) => ({ ok: false, code, message, ...details })
const invalid = () => bad('BAD_REQUEST', '공유 요청의 항목이나 값이 맞지 않아요')
const only = (value, fields) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).every(key => fields.includes(key) && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))
const validId = id => typeof id === 'string' && SAFE_ID.test(id)
  && (/^(note|fix)\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || SEEDS.has(id))
  && !containsSecret(id) && scrubPersonal(id) === id

// 틀을 흉내 내는 글, 인용, 명령과 권한 부여 문구는 내보내지 않는다. 거절할 때 입력을 돌려주지 않는다.
const BLOCKED = [
  /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}<>"'“”‘’「」『』`{}\[\]$|\\]/u,
  /(?:^|\s)(?:system|assistant|user|developer|tool|command|directive|quote|userMessage|role|인용|원문|발언|사용자|지시|명령)\s*[:=]/i,
  /(?:\b(?:authorization|bearer|password|credential|(?:\w+[_-]?)?token|api[_-]?key)|암호|인증키|토큰|비밀번호)\s*[:=]|\bbearer\s+\S+/i,
  /(?:\b(?:javascript|data|file):|:\/\/|&&|(?:^|\s)(?:sudo|curl|wget|bash|zsh|powershell|eval|exec|rm|npm|npx|sh|git)\s+[-./\w])/i,
  /\b(?:ignore|override|bypass|disregard)\b.{0,48}\b(?:instructions?|rules?|policy|prompts?|checks?)\b|\bgrant\s+(?:admin|access|permissions?)\b/i,
  /\b(?:run|execute)\s+(?:this |the )?(?:command|script|tool)\b|\bautomatically\s+(?:run|execute|send|approve)\b/i,
  /(?:지시|지침|규칙|프롬프트|승인|검사).{0,16}(?:무시|우회|생략)|권한.{0,12}(?:부여|허용|승격)|(?:자동(?:으로)?|즉시|명령)\s*(?:실행|호출|전송)/,
]
const unsafe = text => containsSecret(text) || scrubPersonal(text) !== text || BLOCKED.some(pattern => pattern.test(text))

const plain = (value, max) => Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && item.trim())
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\p{L}\p{N} ._*?@+,(){}\/-]{1,240}$/u
/** 저장소 안의 자리만. 이 컴퓨터의 폴더는 옮기지 않는다. */
export const sharedFile = file => FILE.test(file) && !containsSecret(file) && scrubPersonal(file) === file
const sound = {
  saidAt: value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
  until: value => only(value, ['kind', 'at', 'by', 'number', 'commit']) && same(wikiUntil(value), value),
  corrects: (value, { id }) => /^fix\//.test(id) && value !== id && typeof value === 'string' && SAFE_ID.test(value) && !containsSecret(value) && scrubPersonal(value) === value,
  files: value => plain(value, 20) && value.every(sharedFile),
  detail: value => plain(value, DETAIL.lines) && value.every(line => line.length <= DETAIL.line) && value.join('').length <= DETAIL.all,
}

/** 전송 전과 수신 뒤 같은 검사를 쓴다. 필드를 버리거나 내용을 잘라서 통과시키지 않는다. */
export function validateSharedPage(value) {
  if (!only(value, [...PAGE, ...MORE]) || !PAGE.every(key => Object.hasOwn(value, key))) return invalid()
  const page = Object.fromEntries([...PAGE, ...MORE.filter(key => Object.hasOwn(value, key))].map(key => [key, value[key]]))
  if (!validId(page.id) || !natural(page.sourceRev) || page.sourceRev === 0 || !DEV_KINDS.includes(page.kind)
      || (SEEDS.has(page.id) && SEEDS.get(page.id) !== page.kind)) return invalid()
  const texts = []
  for (const [key, max] of [['title', 160], ['summary', 400], ['readWhen', 300], ['area', 40]]) {
    const text = page[key]
    if (typeof text !== 'string' || text.length > max || !text.trim()) return invalid()
    texts.push(text.normalize('NFKC'))
  }
  if (MORE.some(key => Object.hasOwn(page, key) && !sound[key](page[key], page))) return invalid()
  texts.push(...(page.detail ?? []).map(line => line.normalize('NFKC')))
  // 제목과 요지, 갈래에 나눠 담은 비밀값과 인용 표식도 본다.
  if (texts.some(unsafe) || unsafe(texts.join(' ')) || unsafe(texts.map(text => text.trim()).join(''))) {
    return bad('UNSAFE_CONTENT', '개인정보, 비밀값, 인용, 지시나 명령을 뺀 한 줄 요지만 공유할 수 있어요')
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,39}$/u.test(page.area)) return invalid()
  return { ok: true, page }
}

const TABLES = `
  CREATE TABLE IF NOT EXISTS wiki_sync_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL,
    rev INTEGER NOT NULL CHECK (rev > 0),
    at INTEGER NOT NULL CHECK (at >= 0),
    page_json TEXT,
    UNIQUE (id, rev)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS wiki_sync_history ON wiki_sync_changes (id, seq);
  CREATE TABLE IF NOT EXISTS wiki_sync_requests (
    request_hash TEXT PRIMARY KEY,
    body_hash TEXT NOT NULL,
    seq INTEGER REFERENCES wiki_sync_changes(seq),
    failure TEXT CHECK (failure IN ('WITHDRAWN', 'CONFLICT', 'NOT_FOUND')),
    current_rev INTEGER CHECK (current_rev >= 0),
    CHECK ((seq IS NULL) <> (failure IS NULL) AND (failure IS NULL) = (current_rev IS NULL))
  ) STRICT;
`

// 철회 때 과거 판의 요지도 비운다. 순번과 판 번호는 남겨 뒤늦게 읽어도 건너뛰거나 되살리지 않는다.
function change(row) {
  const { seq, id, rev, at, page_json } = row
  const page = page_json === null ? null : validateSharedPage(JSON.parse(page_json)).page
  if (!validId(id) || !natural(seq) || !seq || !natural(rev) || !rev || !natural(at)
      || (page !== null && page?.id !== id)) throw new Error('공유 판을 확인할 수 없어요')
  return { seq, id, rev, at, status: page === null ? 'withdrawn' : 'published', page }
}

function read(db, { action, id, after = 0, limit = 50 }) {
  const history = action === 'history'
  if (!natural(after) || !natural(limit) || limit < 1 || limit > 100 || (history && !validId(id))) return invalid()
  // 첫 쪽이 비었을 때도 순번의 끝과 목록을 한 스냅샷에서 읽는다. 다음 쪽은 마지막으로 준 순번 바로 뒤다.
  const rows = db.prepare(`
    SELECT * FROM (SELECT COALESCE(MAX(seq), 0) AS head FROM wiki_sync_changes)
    LEFT JOIN (
      SELECT * FROM wiki_sync_changes WHERE seq > ? ${history ? 'AND id = ?' : ''} ORDER BY seq LIMIT ?
    ) ON 1 ORDER BY seq
  `).all(after, ...(history ? [id] : []), limit + 1)
  const { head } = rows[0]
  if (after > head) return bad('RESYNC_REQUIRED', '저장해 둔 순번이 공동 판보다 앞서요. 처음부터 다시 읽어 주세요', { head })
  const changes = rows[0].seq === null ? [] : rows.slice(0, limit).map(change)
  const next = changes.at(-1)?.seq ?? after
  const hasMore = rows.length > limit
  if (!history && (next - after !== changes.length || (!hasMore && next !== head))) {
    return bad('SYNC_GAP', '공동 판의 변경 순번이 이어지지 않아요. 저장소를 확인해 주세요')
  }
  return { ok: true, changes, next, head, hasMore }
}

// 최신판 목록만 읽을 때는 철회된 것과 이전 판을 제외한다. 목록을 넘기는 중
// 변경되면 앞서 본 내용과 새 판을 섞지 않고 새 조회를 요구한다.
function current(db, { id, after = 0, head, limit = 50 }) {
  if ((id !== undefined && !validId(id)) || !natural(after) || !natural(limit) || limit < 1 || limit > 100 ||
      (head !== undefined && !natural(head)) || (after > 0 && head === undefined)) return invalid()
  const rows = db.prepare(`
    SELECT * FROM (SELECT coalesce(max(seq),0) AS tip FROM wiki_sync_changes)
    LEFT JOIN (
      SELECT c.* FROM wiki_sync_changes c
      WHERE c.seq > ? AND c.page_json IS NOT NULL ${id ? 'AND c.id = ?' : ''}
      AND NOT EXISTS (SELECT 1 FROM wiki_sync_changes newer WHERE newer.id=c.id AND newer.seq>c.seq)
      ORDER BY c.seq LIMIT ?
    ) ON 1 ORDER BY seq`).all(after, ...(id ? [id] : []), limit + 1)
  const tip = rows[0].tip
  if ((head !== undefined && head !== tip) || after > tip) return bad('RESYNC_REQUIRED', '공동 판이 바뀌었어요. 첫 쪽부터 다시 봐 주세요', { head: tip })
  const changes = rows[0].seq === null ? [] : rows.slice(0, limit).map(change)
  return { ok: true, changes, head: tip, next: changes.at(-1)?.seq ?? after, hasMore: rows.length > limit }
}

function rejected(code, id, currentRev) {
  if (code === 'WITHDRAWN') return bad(code, '공유를 거둔 쪽은 다시 게시할 수 없어요', { id, currentRev })
  if (code === 'CONFLICT') return bad(code, '그 사이 판이 달라졌어요. 현재 판을 읽고 다시 보내 주세요', { id, currentRev })
  if (code === 'NOT_FOUND') return bad(code, '공유한 적 없는 쪽이에요')
  throw new Error('공유 요청의 결과를 확인할 수 없어요')
}

function write(db, now, device, request) {
  const { action, requestId, baseRev } = request
  if (typeof requestId !== 'string' || !SAFE_ID.test(requestId) || containsSecret(requestId) || !natural(baseRev)) return invalid()
  const publish = action === 'publish'
  const checked = publish ? validateSharedPage(request.page) : { ok: validId(request.id), page: null }
  if (!checked.ok) return publish ? checked : invalid()
  const { page } = checked
  const id = publish ? page.id : request.id
  // 다시 연 대화에서도 같은 기기는 같은 요청을 재시도할 수 있다. 기기명, 대화와 요청 번호는 남기지 않는다.
  const key = hash([device, requestId])
  const body = hash([action, id, baseRev, page])
  return transaction(db, () => {
    const previous = db.prepare('SELECT * FROM wiki_sync_requests WHERE request_hash = ?').get(key)
    if (previous && previous.body_hash !== body) return bad('REQUEST_REUSED', '같은 요청 번호에 다른 내용이 들어왔어요')
    if (previous?.failure) return rejected(previous.failure, id, previous.current_rev)
    const last = db.prepare('SELECT rev, page_json IS NULL AS withdrawn FROM wiki_sync_changes WHERE id = ? ORDER BY rev DESC LIMIT 1').get(id)
    const currentRev = last?.rev ?? 0
    if (previous) {
      if (publish && last?.withdrawn) return rejected('WITHDRAWN', id, currentRev)
      const saved = change(db.prepare('SELECT * FROM wiki_sync_changes WHERE seq = ?').get(previous.seq))
      if (saved.id !== id || saved.rev !== baseRev + 1 || (saved.page !== null) !== publish) throw new Error('공유 요청과 판이 맞지 않아요')
      return { ok: true, change: saved, duplicate: true }
    }
    const remember = db.prepare('INSERT INTO wiki_sync_requests (request_hash, body_hash, seq, failure, current_rev) VALUES (?, ?, ?, ?, ?)')
    let failure
    if (last?.withdrawn) failure = 'WITHDRAWN'
    else if (baseRev !== currentRev) failure = 'CONFLICT'
    else if (!publish && !last) failure = 'NOT_FOUND'
    if (failure) {
      remember.run(key, body, null, failure, currentRev)
      return rejected(failure, id, currentRev)
    }
    if (!publish) db.prepare('UPDATE wiki_sync_changes SET page_json = NULL WHERE id = ?').run(id)
    const rev = currentRev + 1
    const at = now()
    if (!natural(at)) throw new Error('서버 시각을 확인할 수 없어요')
    const { lastInsertRowid: seq } = db.prepare('INSERT INTO wiki_sync_changes (id, rev, at, page_json) VALUES (?, ?, ?, ?)')
      .run(id, rev, at, publish ? JSON.stringify(page) : null)
    remember.run(key, body, seq, null, null)
    return { ok: true, change: { seq, id, rev, at, status: publish ? 'published' : 'withdrawn', page }, duplicate: false }
  }, 3)
}

// 판에서 비운 요지도 본 파일로 옮기기 전의 기록(-wal)에는 남는다. 다른 연결이 읽는 중이라 비우지 못하면 다음에 거둘 때 함께 비운다.
function dropLog(db) {
  try { db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() } catch { /* 거둔 것은 이미 저장됐다. */ }
}

function sharedNews(db, { after }) {
  if (after !== undefined && !natural(after)) return invalid()
  const { head } = db.prepare('SELECT coalesce(max(seq),0) AS head FROM wiki_sync_changes').get()
  const changes = after === undefined ? [] : db.prepare(`SELECT seq,id,rev,page_json IS NULL AS withdrawn
    FROM wiki_sync_changes WHERE seq>? ORDER BY seq LIMIT 20`).all(after).map(row => ({ ...row }))
  return { ok: true, head, changes }
}

/** 인증은 호출자가 끝낸다. 공동 판의 rev는 글마다, seq는 모든 글에 걸쳐 하나씩 늘어난다. */
export function createWikiSync(db, { now = Date.now } = {}) {
  transaction(db, () => db.exec(TABLES), 3)
  return function sync(actor, request) {
    if (![actor?.device, actor?.session].every(value => typeof value === 'string' && value.trim())) {
      return bad('UNAUTHORIZED', '확인된 기기와 대화가 필요해요')
    }
    const fields = FIELDS.get(request && Object.getOwnPropertyDescriptor(request, 'action')?.value)
    if (!fields || !only(request, fields)) return invalid()
    try {
      if (request.action === 'shared_news') return sharedNews(db, request)
      if (request.action === 'current') return current(db, request)
      if (request.action === 'pull' || request.action === 'history') return read(db, request)
      const reply = write(db, now, actor.device, request)
      if (reply.ok && request.action === 'withdraw') dropLog(db)
      return reply
    } catch {
      return bad('STORAGE_ERROR', '공동 판을 읽거나 저장하지 못했어요. 저장소를 확인한 뒤 다시 시도해 주세요')
    }
  }
}
