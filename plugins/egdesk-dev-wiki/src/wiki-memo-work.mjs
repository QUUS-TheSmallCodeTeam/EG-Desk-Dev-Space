// 새로 들어온 커밋에 파일 메모를 맞춘다. 메모 때문에 따로 묻지 않고, 커밋 묶음을 읽는 물음 하나에 함께 싣는다.
// 글이 맞는지는 정리 담당이 본다. 어느 메모를 실을지, 적힌 경로가 있는지, 사람이 적은 메모와 더 새 코드를 보고 쓴 메모를 지키는 일은 프로그램이 한다.
import path from 'node:path'
import { isMemoPath } from './file-memo-paths.mjs'
import { MEMO_CATALOG, age, memoSpace, mergedNotes, saveMemo, seedRows, writtenAt } from './file-memos.mjs'
import { clip } from './sanitizer.mjs'
import { messageHash } from './t3-decision-source.mjs'
import { searchItems } from './selector.mjs'
import { fileKind, fit, noise, share } from './wiki-commit-source.mjs'
import { editorLine, safeEditorText } from './wiki-editor-work.mjs'
import { wikiGit } from './wiki-upkeep.mjs'

const DAY = 24 * 60 * 60_000
// 한 물음에 싣는 양. 보통 묶음에는 메모가 있는 파일이 2~10개, 메모가 없는 새 파일이 1~3개다.
const LIMIT = { old: 16, new: 6, chars: 20_000, lines: 2000, near: 20, looked: 40 }
const CODE = /["'`/]([\w.@-]+\.(?:[cm]?js|jsx|tsx?|css|html|rs|py|sh|swift))["'`]/g
const LABELS = [['with', '함께 볼 코드'], ['tests', '짝 시험'], ['care', '주의'], ['broke', '회귀']]

export const memoPrompt = `

memos가 함께 왔습니다. 이 저장소의 파일을 여는 AI에게 붙는 메모이고, 그 AI는 이 몇 줄을 읽고 바로 고치기 시작합니다. path가 그 파일, text가 지금 붙는 글, files는 commits에서 그 파일이 바뀐 번호, changed는 메모를 쓴 뒤 바뀌었지만 commits에 실리지 않은 줄입니다. new가 true면 아직 메모가 없는 새 파일이고, near는 그 파일이 쓰거나 그 파일을 쓰는 코드와 시험입니다.
답하는 JSON에 memos를 더해 번호마다 하나씩 답하세요. changes가 비어 있어도 memos에는 답하고, 새 기능의 쪽을 만드는 기준은 메모에 쓰지 마세요.
- 바뀐 줄을 보아도 text의 문장이 모두 맞으면 {"n":1,"same":true}만 답하세요. 대부분 여기에 듭니다. 더 자세히 적을 수 있다거나 표현을 다듬고 싶다는 이유로 고치지 마세요.
- 바뀐 줄 때문에 틀려진 문장이 있거나, 모르고 고치면 다시 깨질 조건이 새로 들어왔으면 그 칸만 적으세요. 적지 않은 칸은 지금 글이 그대로 남습니다. 그 줄이 없어져야 하면 ""를 적으세요.
- new면 title과 does를 꼭 적고, 나머지는 자료에 보이는 것만 적으세요. 한 번 쓰고 마는 시험 자료나 실행 계획이면 {"n":1,"skip":true}만 답하세요.
칸은 이렇게 씁니다. 문장은 '~한다'로 끝나는 한 문장이고 100자까지입니다.
title: 그 파일이 맡은 일의 이름. 35자까지. 보기: 독과 새 카드 메뉴에서 할 일 고르기
does: 그 파일이 하는 일. 보기: 독에 늘 보이는 버튼과 새 카드 메뉴에 들어가는 종류를 정하고, 선택 상태와 방향키 이동을 계산한다.
with: 이 파일을 고칠 때 함께 볼 코드의 경로 1~2개. tests: 짝 시험의 경로 1개. commits와 near에 보이는 경로만 그대로 옮기세요.
care: 고칠 때 지킬 것. 보기: 오른쪽 끝의 닫기 버튼은 기존 호출 코드와 맞춰 ID를 trash로 유지한다.
broke: 전에 깨져서 고친 것. 이 묶음의 커밋이 이 파일의 잘못을 고쳤을 때만, 무엇이 어떻게 깨졌고 지금은 어떻게 하는지 적고 from에 그 번호를 적으세요. 이미 있는 것은 새것이 더 중요할 때만 바꾸세요.
line: 적은 내용을 가장 잘 보여 주는 줄. 그 파일의 changed에서 그대로 옮기세요.
코드에만 있는 이름은 그 이름을 모르면 고칠 수 없을 때만 쓰고, 고친 이야기나 커밋 제목은 옮기지 마세요.
{"changes":[…],"memos":[{"n":1,"same":true},{"n":2,"care":"…","line":"…"},{"n":3,"broke":"…","from":"3.1","line":"…"},{"n":4,"title":"…","does":"…","with":["…"],"tests":["…"],"line":"…"}]}`

const squash = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const readGit = root => (...args) => wikiGit(root, args, { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 })

/** 메모의 글에서 이름이 바뀐 경로는 새 이름으로 적고 없어진 경로는 뺀다. 나머지 글은 그대로다. */
const withLivingPaths = ({ blobs, moved }, text) => text.split('\n').flatMap(line => {
  const [, name, list] = /^(함께 볼 코드|짝 시험) · (.+)$/.exec(line) ?? []
  if (!name) return [line]
  const files = list.split(', ').map(file => (blobs.has(file) || !isMemoPath(file) ? file : moved.get(file))).filter(Boolean)
  return files.length ? [`${name} · ${files.join(', ')}`] : []
}).join('\n')

/** 메모를 칸으로 나눈다. 이름표가 없는 줄은 모두 하는 일이라, 자유롭게 쓴 메모도 고치지 않은 줄을 잃지 않는다. */
function partsOf(text) {
  const [title, ...lines] = text.split('\n')
  const parts = { title, does: [] }
  for (const line of lines) {
    const label = LABELS.find(([, name]) => line.startsWith(name + ' · '))
    if (label) (parts[label[0]] ??= []).push(line.slice(label[1].length + 3))
    else parts.does.push(line)
  }
  return { ...parts, does: parts.does.join('\n') }
}

const textOf = parts => [parts.title, parts.does, ...LABELS.flatMap(([key, name]) => (parts[key] ?? []).map(line => `${name} · ${line}`))].filter(Boolean).join('\n')

/**
 * 메모를 쓸 때 본 글. 이 커밋보다 새 코드나 아직 커밋하지 않은 글을 보고 쓴 메모면 null이다.
 * 옛 커밋을 연 폴더에서 정리 담당이 돌아도 새 메모를 옛 코드에 맞춰 되돌리지 않게 한다.
 */
function writtenFor(git, revision, { memo, path: file }) {
  const from = writtenAt(memo)
  const known = from && git('cat-file', '-t', from)?.trim() === 'commit'
  const paths = [...new Set([memo.path, file])]
  if (known && git('merge-base', '--is-ancestor', from, revision) !== null) {
    if (git('rev-list', '--count', `${from}..${revision}`, '--', ...paths)?.trim() === '0') return null
  } else if (known && !git('log', '-1', '--format=%H', '--find-object=' + memo.anchor_blob, revision, '--', ...paths)?.trim()) return null
  if (git('cat-file', '-t', memo.anchor_blob)?.trim() === 'blob') return memo.anchor_blob
  return known ? `${from}:${memo.path}` : null
}

/** 두 글의 다른 줄. 자리만 옮긴 줄, 빈 줄, 불러오는 줄은 뺀다. 읽지 못했으면 null이다. */
function linesBetween(git, from, to) {
  const patch = git('diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', from, to)
  if (patch === null) return null
  const start = patch.indexOf('\n@@ ')
  const lines = start < 0 ? [] : patch.slice(start + 1).split('\n').filter(line => /^[+-]/.test(line) && !noise(line.slice(1))).map(line => line.trimEnd())
  const seen = { '+': new Set(), '-': new Set() }
  for (const line of lines) seen[line[0]].add(line.slice(1).trim())
  return lines.filter(line => !seen[line[0] === '+' ? '-' : '+'].has(line.slice(1).trim()))
}

/** 메모가 말하는 것에 걸린 줄. 많이 바뀐 파일은 다 싣지 못하므로, 메모의 문장이 아직 맞는지 가를 줄부터 싣는다. */
const linesAbout = (text, lines) => new Set(searchItems(lines.map((line, i) => ({ id: String(i), title: line, readWhen: '', aliases: [], summary: '', body: '', rankTier: 4 })),
  text.split('\n').filter(line => !/^(함께 볼 코드|짝 시험) · /.test(line)).join('\n'), LIMIT.near).map(item => item.title))

/** from 뒤에 더해진 파일과 이름이 바뀐 파일. */
function arrived(git, from, revision) {
  const fields = git('diff', '--name-status', '-M', '--diff-filter=AR', '-z', from, revision)?.split('\0') ?? []
  const added = []
  const moved = new Map()
  for (let at = 0; at < fields.length - 1;) {
    if (fields[at][0] === 'R') moved.set(fields[at + 1], fields[at + 2])
    else added.push(fields[at + 1])
    at += fields[at][0] === 'R' ? 3 : 2
  }
  return { added, moved }
}

/** 새 파일이 쓰는 코드와 그 파일을 쓰는 코드. 짝 시험이 맨 앞이다. */
function neighbors(git, revision, blobs, files) {
  if (!files.length) return new Map()
  const names = new Map(files.map(file => [path.basename(file), file]))
  const near = new Map(files.map(file => [file, new Set()]))
  const found = git('grep', '-I', '-F', '-o', ...[...names.keys()].flatMap(name => ['-e', name]), revision, '--', ...new Set(files.map(file => path.dirname(file).split('/').slice(0, 2).join('/')))) ?? ''
  for (const line of found.split('\n')) {
    const [, user, name] = /^[a-f0-9]+:(.+):([^:]+)$/.exec(line) ?? []
    if (names.has(name) && user !== names.get(name) && isMemoPath(user)) near.get(names.get(name)).add(user)
  }
  const byName = Map.groupBy(blobs.keys(), file => path.basename(file))
  for (const file of files) {
    for (const [, name] of (git('show', `${revision}:${file}`) ?? '').matchAll(CODE)) {
      const [used, ...others] = byName.get(name) ?? []
      if (used && !others.length && used !== file) near.get(file).add(used)
    }
  }
  const test = file => (fileKind(file) === 'test' ? 0 : 1)
  return new Map([...near].map(([file, users]) => [file, [...users].sort((a, b) => test(a) - test(b)).slice(0, 8)]))
}

/**
 * 이번 물음에 실을 메모. files는 물음에 실린 파일의 번호다. 지금 코드와 아직 견주지 않은 것만 자주 여는 파일부터 싣고, 넘친 것은 다음 묶음에 다시 고른다.
 * 따로 적어 두는 목록이 없어 답을 받지 못했거나 건너뛴 묶음의 것도 저절로 다시 온다.
 */
export function memoWork(store, repo, env, { scope, base, revision, files }) {
  const queue = store.editorQueue
  const closed = messageHash(JSON.stringify(['memo-store', scope]))
  if (queue.upkeepSeen(closed)) return null
  const git = readGit(repo.root)
  const tree = git('ls-tree', '-r', '-z', revision)
  if (!tree) return null
  const blobs = new Map(tree.split('\0').filter(Boolean).map(row => [row.slice(row.indexOf('\t') + 1), row.slice(0, row.indexOf('\t')).split(' ')[2]]))
  const { byId, local, seeds } = mergedNotes(env, repo, seedRows(git('show', `${revision}:${MEMO_CATALOG}`) ?? ''))
  // 저장소의 메모를 마지막으로 고칠 때 이미 있던 파일은 메모를 두지 않기로 한 것이다. 그 뒤에 들어온 파일만 새 파일로 본다.
  const chosenAt = git('log', '-1', '--format=%H', revision, '--', MEMO_CATALOG)?.trim()
  const { added, moved } = arrived(git, (chosenAt && git('merge-base', chosenAt, base)?.trim()) || base, revision)
  const numbers = Map.groupBy(files.keys(), n => files.get(n).path)
  const readers = queue.memoReaders(memoSpace(repo))
  const work = { git, revision, blobs, moved, local, files, closed, repo, env, items: [], ready: [], left: 0 }
  const changed = [...byId.values()].filter(memo => memo.author === 'agent' && memo.kind === 'note' && memo.anchor_blob && !memo.path.includes('#'))
    .map(memo => ({ memo, path: blobs.has(memo.path) ? memo.path : moved.get(memo.path) }))
    .map(item => ({ ...item, blob: blobs.get(item.path), readers: readers.get(item.memo.id) ?? 0 }))
    .filter(({ memo, path: file, blob }) => blob && ![memo, seeds.get(memo.id)].some(note => note?.anchor_blob === blob && note.path === file))
    .sort((a, b) => b.readers - a.readers || numbers.has(b.path) - numbers.has(a.path) || a.path.localeCompare(b.path))
  let room = LIMIT.chars
  let looked = 0
  for (const item of changed) {
    item.key = messageHash(JSON.stringify(['memo', scope, item.memo.id, item.memo.anchor_blob, item.blob]))
    if (queue.upkeepSeen(item.key) || !safeEditorText(item.memo.text, 4000)) continue
    if (work.items.length >= LIMIT.old || looked >= LIMIT.looked || room <= item.memo.text.length) { work.left += 1; continue }
    looked += 1
    const from = writtenFor(git, revision, item)
    const lines = from && linesBetween(git, from, item.blob)
    if (!lines) continue
    if (!lines.length) { work.ready.push(item); continue }
    const shown = new Set((numbers.get(item.path) ?? []).flatMap(n => files.get(n).changed.split('\n')))
    const rest = lines.filter(line => share(line) && !shown.has(clip(line, 400)))
    item.numbers = numbers.get(item.path)
    item.changed = fit(rest, 'code', Math.min(LIMIT.lines, room - item.memo.text.length), linesAbout(item.memo.text, rest)).join('\n')
    // 바뀐 줄을 보지 못한 채 맞다고 하면 낡은 메모가 새것처럼 붙는다. 자리가 모자라면 다음 묶음에 싣는다.
    if (rest.length && !item.changed) { work.left += 1; continue }
    if (!item.numbers && !item.changed) continue
    room -= item.memo.text.length + item.changed.length
    work.items.push(item)
  }
  // 새 메모는 이미 메모를 두는 폴더와 그 바로 아래에 생긴 코드에만 만든다.
  const kept = new Set([...byId.values()].map(memo => moved.get(memo.path) ?? memo.path.split('#')[0]))
  const folders = new Set([...kept].map(file => path.dirname(file)))
  const fresh = added.filter(file => (folders.has(path.dirname(file)) || folders.has(path.dirname(path.dirname(file)))) && isMemoPath(file) && fileKind(file) === 'code' && blobs.has(file) && !kept.has(file))
    .map(file => ({ path: file, blob: blobs.get(file), id: 'n-' + messageHash(file).slice(0, 12), key: messageHash(JSON.stringify(['memo', scope, file])), numbers: numbers.get(file) }))
    .filter(item => !local.has(item.id) && !queue.upkeepSeen(item.key))
    .sort((a, b) => Boolean(b.numbers) - Boolean(a.numbers))
  work.left += Math.max(0, fresh.length - LIMIT.new)
  const near = neighbors(git, revision, blobs, fresh.slice(0, LIMIT.new).map(item => item.path))
  for (const item of fresh.slice(0, LIMIT.new)) {
    if (!item.numbers) item.changed = fit((git('show', `${revision}:${item.path}`) ?? '').split('\n').filter(line => !noise(line) && share(line)).map(line => '+' + line.trimEnd()), 'code', LIMIT.lines).join('\n')
    if (item.numbers || item.changed) work.items.push({ ...item, near: near.get(item.path) })
  }
  return work
}

/** 물음에 싣는 모양. */
export const memoQuestion = work => work.items.map((item, i) => ({ n: i + 1, path: item.path, ...(item.numbers && { files: item.numbers }),
  ...(item.memo ? { text: item.memo.text } : { new: true }), ...(item.changed && { changed: item.changed }), ...(item.near?.length && { near: item.near }) }))

/** 이 파일의 잘못을 고친 커밋. 병합이면 그 안에서 이 파일을 고친 하나를 찾고, 가를 수 없으면 병합을 적는다. */
function fixedIn({ git, files }, item, from) {
  const numbers = item.numbers ?? []
  const found = files.get(numbers.includes(String(from)) ? String(from) : numbers.length === 1 ? numbers[0] : '')
  if (!found) return null
  const inside = git('log', '--no-merges', '--format=%H', `${found.commit}^1..${found.commit}`, '--', item.path)?.trim().split('\n').filter(Boolean) ?? []
  return (inside.length === 1 ? inside[0] : found.commit).slice(0, 9)
}

/** 답을 메모의 글로 만든다. 적지 않은 칸은 지금 글 그대로다. 받을 수 없으면 null이다. */
function writeText(work, item, answer) {
  const parts = item.memo ? partsOf(withLivingPaths(work, item.memo.text)) : {}
  for (const [key, max] of [['title', 50], ['does', Math.max(160, parts.does?.length ?? 0)], ['care', 160], ['broke', 160]]) {
    if (answer[key] === undefined) continue
    if (answer[key] === '' && (key === 'care' || key === 'broke')) { delete parts[key]; continue }
    const line = editorLine(key === 'broke' ? String(answer.broke).replace(/\s*\([\da-f., ]+\)\s*$/, '') : answer[key], max)
    if (!line) return null
    const commit = key === 'broke' && fixedIn(work, item, [answer.from].flat()[0])
    if (key === 'broke' && !commit) return null
    parts[key] = key === 'broke' ? [`${line} (${commit})`] : key === 'care' ? [line] : line
  }
  if (!parts.title || !parts.does) return null
  for (const key of ['with', 'tests']) {
    if (answer[key] === undefined) continue
    const wanted = [answer[key]].flat().filter(Boolean)
    // 이 커밋에 있는 경로만 받는다. 없는 경로만 적은 답이면 앞의 줄을 그대로 둔다.
    const files = [...new Set(wanted.map(file => String(file).trim()))]
      .filter(file => work.blobs.has(file) && isMemoPath(file) && file !== item.path && (fileKind(file) === 'test') === (key === 'tests')).slice(0, 2)
    if (files.length) parts[key] = [files.join(', ')]
    else if (!wanted.length) delete parts[key]
  }
  return textOf(parts)
}

/** 고른 줄이 이 파일에서 실제로 보인 줄인지. */
function shownLine(work, item, line) {
  const wanted = squash(String(line ?? '').replace(/^\s*[+-]\s?/, ''))
  const texts = [item.changed ?? '', ...(item.numbers ?? []).map(n => work.files.get(n).changed)]
  return wanted.length >= 8 && texts.some(text => text.split('\n').some(shown => squash(shown.slice(1)).includes(wanted)))
}

/** 답을 코드 지도에 적는다. 쪽을 고치는 일과 따로라, 여기서 되지 않아도 커밋 묶음은 그대로 끝난다. */
export async function settleMemos(store, work, reply) {
  const queue = store.editorQueue
  const { revision, local, repo, env } = work
  // 답이 통째로 오지 않았으면 메모의 잘못이 아니다. 쉬게 하지 않고 다음 묶음에 다시 싣는다.
  const items = Array.isArray(reply) ? work.items : []
  const done = { same: 0, written: 0, added: 0, left: work.left + work.items.length - items.length }
  const answers = new Map((Array.isArray(reply) ? reply : []).filter(answer => answer && typeof answer === 'object').map(answer => [Number(answer.n), answer]))
  const save = async (item, text) => {
    const { memo } = item
    // 글이 그대로면 판을 하나만 올린다. 나중에 저장소의 메모가 새로 쓰이면 그 글이 이긴다.
    const same = memo?.text === text
    const at = same ? age(memo) + 1 : Math.max(Date.now(), memo ? age(memo) + 1 : 0)
    const id = memo?.id ?? item.id
    await saveMemo({ id, path: item.path, text, kind: 'note', author: 'agent', time_state: 'present', source: 'git:' + revision, anchor_blob: item.blob,
      created_at: memo?.created_at ?? at, updated_at: at }, local.has(id) ? age(local.get(id)) : null, { env, repo })
    done[!memo ? 'added' : same ? 'same' : 'written'] += 1
  }
  const settled = [...work.ready.map(item => [item, withLivingPaths(work, item.memo.text)]), ...items.map((item, i) => {
    const answer = answers.get(i + 1)
    if (item.memo && answer?.same === true) return [item, withLivingPaths(work, item.memo.text)]
    if (!item.memo && answer?.skip === true) return [item, '']
    return [item, answer && shownLine(work, item, answer.line) ? writeText(work, item, answer) : null]
  })]
  for (const [item, text] of settled) {
    if (text === '') queue.finishUpkeep(item.key)
    // 받을 수 없는 답이다. 메모는 그대로 두고 다른 메모가 먼저 오게 하루 쉰다.
    else if (!text) queue.restUpkeep(item.key, DAY)
    else {
      try { await save(item, text) } catch (error) {
        if (error.code === 'CONFLICT') continue
        queue.restUpkeep(work.closed, DAY)
        return { ...done, status: error.code ?? 'STORAGE_ERROR' }
      }
    }
  }
  return done
}
