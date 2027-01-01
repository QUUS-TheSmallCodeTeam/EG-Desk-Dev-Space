// T3에서 이 대화가 맡긴 일이 어디까지 왔는지. T3의 말 검색은 맡긴 대화를 빼고 찾고, 요약된 대화의 AI는 무엇을 맡겼는지
// 잊는다. 그래서 물어보거나 요약된 바로 뒤에 T3의 기록에서 읽어 붙인다. 읽기만 하고 어디에도 적지 않는다.
import { asks, sentences } from './dev-space.mjs'
import { shorten } from './formatter.mjs'
import { cleanText, containsSecret } from './sanitizer.mjs'
import { t3Thread } from './team-connection.mjs'
import { hookConversation } from './team-conversation.mjs'
import { ACTIVE, readT3Team } from './team-direct-input.mjs'
import { clock } from './team-notice.mjs'
import { sinceAnswer } from './team-seen-commit.mjs'

// 작업자와 에이전트는 만드는 제품 이야기에도 나오므로, 지금 무엇을 하는지 묻는 말과 함께일 때만 본다.
const GAVE = /맡[긴겼]|위임한|위임했|(?:누구|어디|어느 ?\S+)(?:한테|에게|보고|더러|에다?) ?(?:시[키킨켰]|줬|보냈)|시[킨켰](?:더라|었지|던 ?(?:거|게|건))/
const WORKER = /작업자|에이전트|워커|하위 ?(?:작업|대화|세션|스레드|쓰레드)|시[킨켰]|(?<![가-힣])(?:(?:애|얘|걔|쟤|다)들|[얘걔쟤]네)|\b(?:sub-?)?agents?\b|\bworkers?\b/
const DOING = /돌[고아]|도는|도[냐나니](?![가-힣])|안 ?[돌도온왔끝된한했]|뭐 ?하|뭘 ?하|(?:뭐|뭘|무슨 ?일)[^.!?\n]{0,8}고 ?있|(?:잘|제대로|순조롭게) ?(?:하고|되고|돼)|어디까지|진척|마무리|마[쳤친]|막[힌혔]|밀[린렸]|실패|목록|어떻게 ?(?:됐|됬|되고|돼|되어|되가)|진행|상태|상황|현황|결과|끝[났나난]|[됐됬](?![가-힣]*면)|[되돼] ?가|남[았은아]|멈|죽었|기다리|보이|살아 ?있|몇 ?(?:개|명)|(?:자|트|커|업|화) ?(?:가|는|은|도)? ?(?:있|없)[어나니냐는]|\b(?:doing|running|done|finished|status)\b/
// 앞으로 어디까지 해야 하는지, 그럴 수 있는지, 그래도 되는지는 지금 상태를 묻는 말이 아니다.
const AHEAD = /야 ?(?:하|해|할|돼|되|될|겠)[가-힣]{0,2}[?？.!~]*$/
const COULD = new RegExp(String.raw`${AHEAD.source}|수 ?(?:있|없)|[면도] ?(?:돼|되|될)|까요?[?？.!~]*$`)
const NOTED = /(?:는데|네|잖아|냐고|[냐니])요?[.!~]*$/
/** 누가 하는지 묻는 말. "누구나", "누가 봐도"는 묻는 말이 아니다. */
const WHO = /누구(?![나든라도의])|누가(?! ?(?:봐|보(?! ?고 ?있)|누르|눌러|쓰|써))|어느 ?(?:대화|작업자|에이전트|워커|스레드|쓰레드|세션|모델|ai)/
// 임자 없이 묻는 말은 이 낱말뿐일 때만 본다. 다른 이름이 섞이면 그 이름을 묻는 말이다.
const PLAIN = /^(?:지금|현재|아직|이제|오늘|아까|방금|언제|얼마나|어디까지|아니|근데|그런데|그럼|그러면$|그래서|혹시|일단|도대체|대체|야|엥|좀|다|또|더|전부|모두|잘|거의|쯤|우리|너는?$|니가|네가|그거|그건|그것|이거|이건|저거|일|작업|거$|거[야예지니냐임]|건가|것|게$|건$|개$|개[는가나야]?$|전체|누가|뭐|뭘|뭔가|무슨|어떻게|어때|몇|진행|상황|현황|상태|결과|중[이인]|있|없|[됐됬되돼]|했|하[고는나냐니던]|해|한|끝|남|돌|도[는냐나니]|안$|된$|거랑$|(?:애|얘|걔|쟤)들|[얘걔쟤]네|나$|내가|맞[아나지]|제대로|손대|중간|실패|명[이은]?$|목록|리스트|진척|마무리|마[치쳤친]|막[힌혀혔]|멈[춘춰췄]|밀[린려렸]|병렬|동시에|순조|맡[고은긴]|시[킨켰]|부탁|벌[여인]|자는|동안|사람$|놀고|애[들가는]?$|줄로$|요약|사이에?$|훑|추려|뽑아|왔|나왔|나와|기다리|걸[려리릴]|멀었|완료|알려|보여|말|보고|정리|궁금|줘|주세요|봐|status|progress|done|how|is|it|going|what|are|you|doing|the|still|running|finished|yet)(?!.*(?<!려)면$)|^그러면$/
const PROGRESS = /어디까지|진행|진척|상황|현황|(?:작업|일) ?(?:목록|리스트)|남은 ?(?:일|작업|거|것|게|건)|(?<![가-힣])된 ?(?:거|것|게|건|일)|마무리|마[쳤친]|완료(?:된|됐|했|한)|막[힌혔]|멈[춘춰췄]|밀[린렸]|실패[한했]|(?:잘|제대로) ?(?:하고|되고|돼)|고 ?있는 ?(?:거|것|게|건|일)|(?:하는|한창) ?중|중이[야냐니]|(?<![가-힣])한 ?(?:일|거|것)|중간 ?(?:보고|점검|정리)|누가 ?(?:뭐|뭘|무슨)|끝[나났난낸냈]|어떻게 ?(?:됐|됬|돼 ?가|되어 ?가)|얼마나 ?(?:됐|됬|했|남|걸)|(?:다|거의) ?(?:됐|됬|했|돼|되)|[됐됬][어나니냐]|[되돼] ?가|뭐 ?하[고냐니나는]|뭐해|뭘 ?하[고냐니나는]|돌아가[고는]|돌리고|돌고|도는|도냐|기다리|결과.*(?:왔|나)|남았|멀었|\b(?:status|progress|done|going|doing|running|finished)\b/

// 맡긴 일의 제목에서 찾을 낱말이 아닌 것. PLAIN은 앞글자만 보므로, 남은 글자가 말끝일 때만 뺀다("일정"의 정, "다크"의 크는 말끝이 아니다).
const ENDING = /^[은는이가을를의에도만들어아았었났난날지고니냐나요야까네서면게려린리라세습된한할해하됐되돼됨될중있없줘봐던데건거걸겠왔갔든래렸졌져진함임인였예좀다]*$/
const NOT_NAME = /^(?:작업자|에이전트|워커|하위|서브|스레드|쓰레드|세션|대화|시[키킨켰]|맡|위임|누구|누가|어느|어디|쪽|관련|부분|갈래|건데|했더라|agents?|workers?|sub)/
const TAIL = /(?:으로|에서|한테|에게|까지|부터|처럼|이랑|하고|이나|보다|[은는이가을를의에로와과도만랑들])$/
const wordsOf = line => line.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
/** 붙은 토씨를 뗀 낱말. 두 글자까지만 뗀다. */
function stem(word) {
  while (word.length > 2 && TAIL.test(word)) {
    const cut = word.replace(TAIL, '')
    if (cut.length < 2) break
    word = cut
  }
  return word
}
const plain = word => { const head = PLAIN.exec(word)?.[0]; return head !== undefined && ENDING.test(word.slice(head.length)) }
// 어떤 모양으로 보여 달라는 대목: "카드로 정리해 줘", "표로 보여 줘". 이 저장소의 일은 제목에 카드, 보드가 흔해, 일의 이름으로 읽으면 다른 일이 목록에서 빠진다.
const SHOWN_AS = /(?<![가-힣])(?:(?:카드|표|보드|캔버스|책상|그림|목록|도표|차트|그래프)(?: ?(?:한|두) ?장)?|한 ?(?:장|눈|줄))(?:으?로|에다?) ?(?:(?:좀|한번|쭉|다|보기 ?좋게) ?)?(?=정리|보여|보이|올[려리]|띄[워우]|그[려리]|모아|만들|뽑|요약|깔아|놓|적어|볼)/g
const bare = text => text.replace(SHOWN_AS, ' ')
/** 묻는 말에서 무엇을 가리키는 낱말만. */
const namesIn = line => [...new Set(wordsOf(line).filter(word => !plain(word) && !NOT_NAME.test(word)).map(stem))]
// 다른 이름을 대고 물을 때는 그 일이 얼마나 됐는지를 묻는 말만 본다. "끝난 카드", "진행 단계", "왜 이렇게 됐어"는 만드는 것에 대한 말이다.
const HOW_FAR = /어디까지|진행 ?(?:상황|중|되|됐|돼)|진척|마무리 ?(?:됐|됬|했|돼|되|는|중)|아직이|(?:지금|현재) ?(?:상황|현황)|현황|끝(?:났|나 ?가|난 ?(?:거|건|것))|어떻게 ?(?:됐|됬|돼 ?가|되어 ?가|되고)|얼마나 ?(?:됐|됬|했|남|걸)|(?:다|거의|아직) ?(?:안 ?)?(?:됐|됬|했|돼 ?가|되어 ?가)|돌아가고|돌고 ?있|결과.*(?:왔|나왔)|남았|멀었|\b(?:status|progress|done|finished)\b/
const CAUSE = /왜(?! ?아직)|까닭|이유|적어 ?(?:줘|주)|(?:보여|알려) ?주는|표시해|만[든들]|(?:게|도록) ?(?:좀 ?)?(?:해|만들|바꿔|고쳐)/
// 묻는 글자가 없어도 "작업 현황표 줘", "어디 보자"처럼 보여 달라고 하면 묻는 말이다.
const WANTS = /(?:줘|줄래|주세요|보자|보여|봐|보고해|정리해)[.!~]*$/
// "끝나면"처럼 앞일을 거는 말. 화면, 장면의 면은 아니다.
const WHEN = /(?<![화측장도표국전수대])면(?=\s|$)/

function kindOf(line) {
  const asked = asks(line) || WHO.test(line), names = namesIn(line)
  if (GAVE.test(line)) return (asked || /더라/.test(line)) && { kind: 'handed', names, one: names.length > 0, gave: true }
  // "작업자도 안 보이는데"처럼 묻지 않고 짚기만 한 말도 지금 상태를 묻는 말이다.
  if (WORKER.test(line) && DOING.test(line) && !COULD.test(line) && (asked || NOTED.test(line))) return { kind: 'handed', names, one: names.length > 0 && /시[킨켰]/.test(line) }
  const words = wordsOf(line)
  if (words.length <= 9 && (asked || WANTS.test(line)) && PROGRESS.test(line) && !AHEAD.test(line) && words.every(word => PLAIN.test(word))) return { kind: 'progress', names }
  if (!asked || words.length > 16) return null
  return names.length > 0 && (HOW_FAR.test(line) || WHO.test(line)) && ![COULD, CAUSE, WHEN].some(other => other.test(line)) && { kind: 'named', names, one: true }
}

/** 맡긴 일을 묻는 말. handed는 맡긴 일을 묻는 것이 분명한 말, progress는 임자 없이 어디까지 됐는지만 묻는 말, named는 다른 이름을 대고
 * 어디까지 됐는지나 누가 하는지 묻는 말이라 그 이름이 맡긴 일의 제목에 있을 때만 맡긴 일이다. 아니면 null이다. */
function asking(text) {
  const kinds = sentences(bare(text)).map(kindOf).filter(Boolean)
  return ['handed', 'progress', 'named'].map(kind => kinds.find(found => found.kind === kind)).find(Boolean) ?? null
}
export const asksHandedWork = text => asking(text)?.kind ?? ''

const ENDED = { completed: '끝남', failed: '실패', interrupted: '끊김' }
const ENGINES = { claudeAgent: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
const TASKS = `SELECT subagent_id AS id, run_id AS run, child_thread_id AS child, status, started_at AS started, completed_at AS ended
  FROM orchestration_v2_projection_subagents WHERE thread_id = ?`
const TALK = `SELECT title, updated_at AS moved, deleted_at AS deleted,
    EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id AND r.status IN ${ACTIVE}) AS active,
    EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests q WHERE q.thread_id = t.thread_id AND q.status = 'pending') AS asking
  FROM orchestration_v2_projection_threads t WHERE t.thread_id = ?`
// 한 대화가 천 건 넘게 맡기기도 한다. 도는 것은 모두, 끝난 것은 최근에 맡긴 이만큼에서 찾고 나머지는 색인으로 세기만 한다.
// 실제로 1,369건을 맡긴 대화에서 방금 끝난 셋은 가장 멀어도 48번째 안에 있었다.
const LATEST = 60
/** 임자 없이 묻거나 요약된 바로 뒤에는 이만큼 안에 끝난 것만 본다. 며칠 전에 끝난 일은 지금 하는 일이 아니다. */
const RECENT_MS = 12 * 3600_000

const time = at => Date.parse(at ?? '') || 0

const FIELD = name => new RegExp(String.raw`(?:^|[\n.!?]\s*)[>*_# -]*${name}\b[*_]*[\s:：-]*`, 'i')
/** 마지막 답에서 무엇을 했는지 말하는 첫 줄. 맡은 일을 되풀이해 적은 칸(understood)으로 시작하면 한 일(done)부터 읽는다. */
function firstLine(answer, max) {
  let text = typeof answer === 'string' ? answer.trim() : ''
  if (/^[{[]/.test(text)) return '' // 표로 받은 답의 첫 줄은 말이 아니다.
  const done = FIELD('understood').exec(text)?.index === 0 && FIELD('done').exec(text)
  if (done) text = text.slice(done.index + done[0].length)
  // 브랜치 이름처럼 괄호로만 적은 줄은 한 일을 말하지 않는다.
  const line = text.split('\n').map(part => part.replace(/^[\s>#*_-]+|[*`]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\([^)]*\)[\s:.-]*/, '').trim()).find(part => /[\p{L}\p{N}]{2}/u.test(part))
  const said = shorten(cleanText(line, 400, { singleLine: true }), max)
  return containsSecret(said) ? '' : said
}

// 이 대화가 맡긴 줄만 색인으로 읽고, 제목은 하위 대화의 번호로 하나씩 찾는다.
const TITLES = `SELECT s.subagent_id AS id, s.run_id AS run, s.child_thread_id AS child, s.status, s.started_at AS started, s.completed_at AS ended, t.title
  FROM orchestration_v2_projection_subagents s CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id = s.child_thread_id
  WHERE s.thread_id = ? AND t.deleted_at IS NULL`
/** 말의 낱말이 제목에 가장 많이 든 일들. 하위 대화마다 몇 낱말이 맞았는지와 그 일들의 줄을 준다. 절반도 맞지 않으면 다른 일로 본다. */
function byTitle(db, thread, names) {
  const hits = new Map(), rows = []
  for (const row of names.length ? db.prepare(TITLES).iterate(thread) : []) {
    const title = String(row.title ?? '').normalize('NFC').toLowerCase()
    // 한 글자 낱말은 다른 낱말의 한 토막일 수 있어, 제목에 따로 선 것만 센다.
    const single = names.some(name => name.length < 2 || TAIL.test(name)) && new Set(wordsOf(title).flatMap(word => [word, word.replace(TAIL, '')]))
    const n = names.filter(name => name.length > 1 && title.includes(name) || single && (single.has(name) || name.length === 2 && single.has(name.replace(TAIL, '')))).length
    if (n * 2 < names.length) continue
    hits.set(row.child, n)
    rows.push(row)
  }
  const best = Math.max(0, ...hits.values())
  const close = row => hits.get(row.child) >= (best === names.length ? best : best - 1)
  return { hits: new Map(rows.filter(close).map(row => [row.child, hits.get(row.child)])), rows: rows.filter(close) }
}

/** 맡긴 일을 하위 대화마다 하나로 묶는다. 이어 시킨 것이 여럿이면 거두지 않은 마지막 것이 그 대화의 지금이다. */
function byTalk(db, thread, named) {
  // 되감은 차례에서 맡긴 것과 거둔 것은 T3 화면에서도 지난 일이 아니다.
  const undone = new Set(db.prepare("SELECT run_id AS id FROM orchestration_v2_projection_runs WHERE thread_id = ? AND status = 'rolled_back'").all(thread).map(row => row.id))
  const rows = new Map([...db.prepare(`${TASKS} AND status IN ${ACTIVE}`).all(thread),
    ...db.prepare(`${TASKS} ORDER BY started_at DESC, subagent_id DESC LIMIT ${LATEST}`).all(thread), ...named].map(row => [row.id, row]))
  const talks = new Map()
  let dropped = 0
  for (const row of [...rows.values()].sort((a, b) => time(a.started) - time(b.started))) {
    if (['cancelled', 'rolled_back'].includes(row.status)) continue
    if (undone.has(row.run)) { dropped += 1; continue }
    const live = !(row.status in ENDED)
    const before = talks.get(row.child ?? row.id)
    talks.set(row.child ?? row.id, { row, tasks: (before?.tasks ?? 0) + 1, since: (live && row.started) || before?.since, live: live || !!before?.live })
  }
  const all = db.prepare('SELECT status, count(*) AS n FROM orchestration_v2_projection_subagents WHERE thread_id = ? GROUP BY status').all(thread)
    .reduce((sum, { status, n }) => (['cancelled', 'rolled_back'].includes(status) ? sum : sum + n), 0)
  return { talks: [...talks.values()], total: all - dropped }
}

// 그 대화가 일하는 폴더. 따로 사본을 만들지 않았으면 프로젝트의 폴더다.
const FOLDER = `SELECT coalesce(json_extract(t.payload_json, '$.worktreePath'), (SELECT workspace_root FROM projection_projects p WHERE p.project_id = t.project_id)) AS folder
  FROM orchestration_v2_projection_threads t WHERE t.thread_id = ?`
const folderOf = (db, thread) => db.prepare(FOLDER).get(thread)?.folder

function describe(db, { row, live, since }, { now, max, short }) {
  const talk = row.child ? db.prepare(TALK).get(row.child) : null
  if (talk?.deleted) return null
  const running = live || talk?.active
  // 도는 일이 많으면 엔진과 마지막으로 움직인 때를 빼고 짧게 적는다. 제목은 하나도 빼지 않는다.
  const task = running && short && talk?.title ? {} : JSON.parse(db.prepare('SELECT payload_json AS body FROM orchestration_v2_projection_subagents WHERE subagent_id = ?').get(row.id).body)
  const engine = [ENGINES[task.driver] ?? task.driver, typeof task.model === 'string' && task.model.replace(/^claude-/, '')].filter(Boolean).join(' ')
  const title = cleanText(talk?.title || task.title || '', 60, { singleLine: true })
  const name = `「${title && !containsSecret(title) ? title : '제목 없는 일'}」${engine && ` (${cleanText(engine, 40, { singleLine: true })})`}`
  if (running) {
    const start = since ?? (live ? null : row.started)
    const state = talk?.asking ? '사람의 답을 기다림' : start || talk?.active ? '도는 중' : '시작 전'
    return { text: `- ${state}: ${name}${start ? ` ${clock(start, now)}에 맡김` : ''}${!short && start && time(talk?.moved) > time(start) ? `, ${clock(talk.moved, now)}까지 움직임` : ''}` }
  }
  const said = firstLine(task.result, max)
  return { text: `- ${ENDED[row.status]}: ${name} ${clock(row.ended ?? row.started, now)}${said && `. 답: ${said}`}`, ...(row.status === 'completed' && row.child && { folder: folderOf(db, row.child), at: time(row.ended) }) }
}

const FIND = '말 검색(t3_thread_search)은 맡긴 대화를 빼고 찾아요.'
/** 이 대화가 맡긴 것 가운데 없을 때. 다른 대화가 맡겼을 수 있으므로 찾는 길만 준다. */
function elsewhere(total, names) {
  const word = names.filter(name => !containsSecret(name)).toSorted((a, b) => b.length - a.length)[0]
  return `${total ? `이 대화가 맡긴 일 ${total.toLocaleString('en-US')}건의 제목에는 그 말이 없어요.` : 'T3 기록에 이 대화가 맡긴 일은 없어요.'} ${FIND} ` +
    `다른 대화가 맡긴 일까지 찾으려면 t3_thread_list에 includeSubagents와 titleContains${word ? `(“${word}”처럼 제목에 들었을 낱말 하나)` : ''}를 넣으세요.`
}

/** T3 기록에서 읽은 글. 묻지 않았거나 임자 없이 물었으면 지금 도는 것과 요즘 끝난 것이 있을 때만 준다. */
function render(db, thread, { kind, names, one, gave, lines, line, now }) {
  db.exec('PRAGMA query_only=ON')
  const { hits, rows } = byTitle(db, thread, names)
  if (kind === 'named' && !rows.length) return null
  const { talks, total } = byTalk(db, thread, rows)
  if (gave && (!total || (one && !rows.length))) return { lines: [{ text: elsewhere(total, names) }] }
  const hit = talk => hits.get(talk.row.child) ?? 0
  const at = talk => time(talk.live ? talk.since : talk.row.ended ?? talk.row.started)
  const latest = list => list.sort((a, b) => hit(b) - hit(a) || b.live - a.live || at(b) - at(a))
  const matched = latest(talks.filter(hit))
  // 무엇 하나를 짚어 물었으면 그 일만 적고 나머지는 수로 둔다.
  const others = one && matched.length ? [] : latest(talks.filter(talk => !hit(talk)))
  const live = others.filter(talk => talk.live)
  const ended = others.filter(talk => !talk.live && (kind === 'handed' || now - at(talk) < RECENT_MS))
  const shown = []
  const options = { now, max: line, short: talks.filter(talk => talk.live && (hit(talk) || others.includes(talk))).length > 7 }
  const take = (from, room = Infinity) => { for (const talk of from) { if (room < 1) break; const told = describe(db, talk, options); if (told) { shown.push({ talk, told }); room -= 1 } } }
  // 도는 일은 많아도 모두 적는다. 끝난 것은 맞는 일 여섯과, 방금 끝난 셋까지는 늘 적는다.
  let room = 6
  for (const talk of matched) { const before = shown.length; if (talk.live || room > 0) take([talk]); if (!talk.live) room -= shown.length - before }
  take(live)
  take(ended, Math.max(3, lines - shown.length))
  if (!shown.length) return null
  const told = new Set(shown.map(({ talk }) => talk))
  const running = talks.filter(talk => talk.live && !told.has(talk)).length
  const rest = total - shown.reduce((sum, { talk }) => sum + talk.tasks, 0) - running
  const more = [running > 0 && `도는 일 ${running}건`, rest > 0 && `끝나거나 멈춘 일 ${rest.toLocaleString('en-US')}건`].filter(Boolean).join(', ')
  return { here: folderOf(db, thread), lines: [{ text: `이 대화가 맡긴 일 (T3 기록, ${clock(now, now)} 기준)` }, ...shown.map(({ told }) => told), more && { text: `이 밖에 ${more}이 더 있어요.` },
    { text: `${FIND} 대화를 열거나 더 찾으려면 t3_thread_list에 includeSubagents와 titleContains를 넣으세요.` }].filter(Boolean) }
}

/** 이 대화가 맡긴 일이 하나라도 있는지. 이미 붙였거나 하위 작업자면 아니다. */
export function hasHandedWork({ env, delivery, channel }) {
  try {
    if (!delivery.sessionId || delivery.agentKey !== 'main' || delivery.toldHandedWork) return false
    const talk = hookConversation(env, delivery.sessionId, { codex: !channel }), thread = talk.own && t3Thread(talk.env)
    return Boolean(thread && readT3Team(env, db => db.prepare('SELECT 1 FROM orchestration_v2_projection_subagents WHERE thread_id = ? LIMIT 1').get(thread)))
  } catch { return false }
}

/** 훅이 온 대화가 맡긴 일. 묻지 않았거나, T3 대화가 아니거나, 맡긴 것이 없으면 빈 글이다. asked에는 사람의 말을, 요약된 바로 뒤면 compacted를, 결정 모델이 이 글을 골랐으면 picked를 준다. */
export async function handedWork({ env, delivery, channel }, { asked = '', picked = false, compacted = false, now = Date.now() } = {}) {
  try {
    const read = asking(asked)
    // 결정 모델이 골랐으면 낱말로 알아듣지 못한 말이나 제목에 없는 이름을 댄 말에도 맡긴 일을 모두 준다.
    const question = picked && (!read || read.kind === 'named') ? { names: sentences(bare(asked)).filter(line => asks(line)).flatMap(namesIn), ...read, kind: 'handed' } : read
    // 요약 직후의 글을 되살린 차례에 물어도 한 번만 붙인다.
    if (!(question || compacted) || !delivery.sessionId || delivery.agentKey !== 'main' || delivery.toldHandedWork) return ''
    const talk = hookConversation(env, delivery.sessionId, { codex: !channel })
    const thread = talk.own && t3Thread(talk.env)
    const found = thread && readT3Team(env, db => render(db, thread, { now, kind: '', names: [], ...question, ...(compacted ? { lines: 6, line: 60 } : { lines: 10, line: 120 }) }))
    if (!found) return ''
    delivery.toldHandedWork = true
    const later = sinceAnswer(found.here)
    return (await Promise.all(found.lines.map(async ({ text, folder, at }) => {
      const since = folder ? await later(folder, at) : ''
      return since ? `${text}${/[.!?。]$|\d$/.test(text) ? '' : '.'} (${since})` : text
    }))).join('\n')
  } catch { return '' }
}

const HANDING = /^mcp__t3_code(?:_direct)?__(?:delegate_task|t3_thread_send|create_threads|t3_thread_launch)$/
/**
 * 번호(clientRequestId)를 넣지 않으면 T3가 부를 때마다 새로 지어, 답이 끊겨 다시 맡긴 일이 하나 더 생긴다. 대화마다 한 번 알린다.
 * T3는 번호를 엔진이 이어진 동안만 알아보므로, 다시 켜진 뒤에는 번호가 같아도 새로 생긴다.
 */
export function handedWithoutId({ delivery }, tool, input) {
  const id = input?.clientRequestId
  if (!HANDING.test(tool) || (typeof id === 'string' && id.trim()) || !delivery.recording || !delivery.once('action:request-id')) return ''
  return 'clientRequestId 없이 맡겼어요. 답이 끊겨 다시 맡기면 같은 일이 둘 생길 수 있으니, 다시 맡기기 전에 t3_thread_list(includeSubagents)로 이미 생겼는지 보세요. ' +
    '다음부터 맡길 때마다 새 clientRequestId를 넣으면, 같은 번호로 다시 보낸 것은 새로 생기지 않아요(T3나 이 대화의 엔진이 다시 켜진 뒤는 빼고).'
}
