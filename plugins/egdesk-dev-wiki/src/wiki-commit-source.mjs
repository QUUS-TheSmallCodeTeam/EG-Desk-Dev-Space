// 새로 들어온 커밋에서 정리 담당에게 보일 줄을 고른다. 지금 코드에 그대로 남은 줄만 싣는다.
// 묶음 안에서 넣었다가 다시 고친 줄까지 보이면 지난 동작을 지금 것으로 적게 된다.
import { cleanText, clip, containsSecret, scrubPersonal } from './sanitizer.mjs'
import { wikiGit } from './wiki-upkeep.mjs'

// 한 번에 보일 양. 이 정리 담당을 먼저 만들어 쓰는 곳은 병합 여덟 개에 바뀐 글 8만 자, 설명 1,500자를 싣는다.
// 여기서는 묶음의 단위가 PR이 아니라 커밋이라 하나가 훨씬 작다. 커밋 40개까지 싣고, 쪽의 본문과 목차를 함께 보이는 만큼
// 바뀐 줄은 6만 자로 줄여 모두 합쳐 12만 자 안에 든다.
export const BATCH = Object.freeze({ commits: 40, chars: 60_000 })
const DESCRIPTION = 1500
const CAPS = { doc: { file: 4000, line: 700 }, code: { file: 2400, line: 400 } }
const PAGE = 120
const HASH = /^[a-f0-9]{40,64}$/
const TRAILER = /^(?:[A-Z][A-Za-z-]*-(?:by|authored-by|request|review)|Co-Authored-By|Change-Id|Refs|Fixes|Closes): /i

const MADE = /(?:^|\/)(?:vendor|node_modules|dist|build|generated|snapshots?|\.tmp)\/|(?:^|\/)catalog\/.+\.jsonl?$|(?:^|\/)[^/]*(?:-lock|\.lock)\.?[a-z]*$|(?:^|\/)Cargo\.lock$|\.(?:lock|svg|pdf|png|jpe?g|gif|webp|ico|icns|woff2?|ttf|zip|map|sqlite)$|\.min\./i
const TEST = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures|e2e)\/|[._-](?:test|spec)\.[^/.]+$|(?:^|\/)(?:test|verify)[-_][^/]*$/i
const DOC = /\.(?:mdx?|rst|adoc|txt)$/i
/** 읽는 차례는 문서, 코드, 시험이다. 시험과 기계가 만든 파일은 이름만 보인다. */
export const fileKind = file => (MADE.test(file) ? 'made' : TEST.test(file) ? 'test' : DOC.test(file) ? 'doc' : 'code')

const plainPath = file => typeof file === 'string' && /^[\p{L}\p{N}._/ @+()[\]-]{1,240}$/u.test(file)
  && !file.startsWith('/') && !file.split('/').includes('..') && scrubPersonal(file) === file && !containsSecret(file)
export const share = text => !containsSecret(text) && scrubPersonal(text) === text
const git = (root, ...args) => wikiGit(root, args, { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 })

/** 커밋 설명에서 사람 이름과 이메일이 든 꼬리줄을 뺀다. 빈 줄이 겹치면 하나로 줄인다. */
export function commitDescription(text) {
  const lines = text.split(/\r?\n/).filter(line => !TRAILER.test(line.trim()) && share(line))
  return clip(cleanText(lines.join('\n'), DESCRIPTION * 2).replace(/\n{3,}/g, '\n\n').trim(), DESCRIPTION)
}

/** 첫 부모를 따라간 커밋들. 오래된 것이 앞이다. git이 답하지 못하면 null이다. */
export function commitsBetween(root, base, revision) {
  const listed = git(root, 'rev-list', '--first-parent', '--reverse', `${base}..${revision}`)
  const hashes = listed?.split('\n').filter(Boolean)
  return hashes?.every(hash => HASH.test(hash)) ? hashes : null
}

function describe(root, hashes) {
  const text = git(root, 'log', '--no-walk=unsorted', '--diff-merges=first-parent', '-M', '-z', '--name-only', '--format=%x01%H%x02%P%x02%s%x02%b%x02', ...hashes)
  if (text === null) return null
  const found = new Map()
  for (const chunk of text.split('\x01').slice(1)) {
    const [commit, parents, title, body, names = ''] = chunk.split('\x02')
    const files = names.split('\0').map(name => name.replace(/^\n+/, '')).filter(Boolean)
    found.set(commit, { commit, parents: parents.split(' ').filter(Boolean), title: share(title) ? clip(title, 250) : '',
      description: commitDescription(body), files })
  }
  return hashes.every(hash => found.has(hash)) ? hashes.map(hash => found.get(hash)) : null
}

// 자료가 길 때는 무엇을 하는 코드인지 말해 주는 줄이 먼저다: 설명, 화면에 보이는 한국어, 밖에서 부르는 이름. 없어진 줄은 맨 뒤다.
const weight = line => {
  const text = line.slice(1)
  const rank = /^\s*(?:\/\/|\/?\*|#|<!--)/.test(text) ? 0 : /["'`>][^"'`]*[가-힣]/.test(text) ? 1 : /\b(?:export|function|class|pub fn|interface)\b/.test(text) ? 2 : 3
  return line[0] === '-' ? rank + 4 : rank
}

/** 자리에 맞게 줄을 고른다. first에 든 줄이 먼저이고, 고른 줄은 원래 차례대로 돌려준다. */
export function fit(lines, kind, room, first = new Set()) {
  const cut = lines.map(line => clip(line, CAPS[kind].line))
  const size = list => list.reduce((sum, line) => sum + line.length + 1, 0)
  if (size(cut) <= room) return cut
  const chosen = new Set()
  let used = 0
  const order = kind === 'doc' ? cut.map((_, i) => i) : cut.map((_, i) => i).sort((a, b) => first.has(lines[b]) - first.has(lines[a]) || weight(cut[a]) - weight(cut[b]) || a - b)
  for (const i of order) {
    if (used + cut[i].length + 1 > room) continue
    chosen.add(i)
    used += cut[i].length + 1
  }
  return cut.filter((_, i) => chosen.has(i))
}

export const noise = line => !line.trim() || /^[\s\p{P}\p{S}]*$/u.test(line) || /^\s*(?:import\b.*|export \* from .*|use [\w:{}, *]+;|(?:const|let) \{[^=]*\} = await import\(.*)$/.test(line)

/**
 * 커밋 하나에서 바뀐 문서와 코드의 줄. 넣은 줄은 묶음 앞에 없었고 지금 있어야 하며, 뺀 줄은 묶음 앞에 있었고 지금 없어야 한다.
 * 묶음 안에서 넣었다 뺀 줄과, 이미 읽었는데 다른 가지에 병합하면서 다시 보이는 줄은 지나간다.
 */
function changedLines(root, entry, files, differs, linesAt) {
  const [parent] = entry.parents
  const wanted = files.filter(file => ['doc', 'code'].includes(file.kind) && differs.has(file.path))
  if (!parent || !wanted.length) return
  const patch = git(root, '-c', 'core.quotePath=false', 'diff', '-M', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', parent, entry.commit)
  if (patch === null) return
  const byPath = new Map(wanted.map(file => [file.path, file]))
  for (const chunk of patch.split(/^diff --git /m).slice(1)) {
    const body = chunk.indexOf('\n@@ ')
    const head = body < 0 ? '' : chunk.slice(0, body)
    const name = head.match(/^\+\+\+ b\/(.+)$/m)?.[1] ?? head.match(/^--- a\/(.+)$/m)?.[1]
    const file = byPath.get(name?.replace(/\t$/, ''))
    if (!file) continue
    const [was, now] = linesAt(file.path)
    const lines = []
    for (const line of chunk.slice(body + 1).split('\n')) {
      if (!/^[+-]/.test(line) || noise(line.slice(1)) || !share(line)) continue
      const text = line.slice(1).trim()
      const [here, gone] = line[0] === '+' ? [now, was] : [was, now]
      if (here?.has(text) && !gone?.has(text)) lines.push(line.trimEnd())
    }
    if (lines.length) file.lines = lines
  }
}

/**
 * base 다음 커밋부터 한 번에 보일 만큼 묶는다. 문서나 코드가 바뀐 커밋만 싣고, 시험과 기계가 만든 파일만 바뀐 커밋은 본 것으로 센다.
 * full은 더 남았는데 양이 차서 끊었다는 뜻이다. 답이 실패하면 limit으로 양을 줄여 다시 묶는다.
 */
export function commitBatch(root, base, revision, limit = BATCH) {
  const hashes = commitsBetween(root, base, revision)
  const names = hashes?.length ? git(root, 'diff', '--name-only', '--no-renames', '-z', base, revision) : null
  if (names === null) return null
  const differs = new Set(names.split('\0'))
  const texts = new Map()
  const linesAt = file => {
    if (!texts.has(file)) texts.set(file, [base, revision].map(commit => {
      const text = git(root, 'show', `${commit}:${file}`)
      return text === null ? null : new Set(text.split(/\r?\n/).map(line => line.trim()))
    }))
    return texts.get(file)
  }
  const commits = []
  let chars = 0
  let through = null
  let seen = 0
  for (let start = 0; start < hashes.length; start += PAGE) {
    const entries = describe(root, hashes.slice(start, start + PAGE))
    if (!entries) return null
    for (const entry of entries) {
      if (commits.length >= limit.commits) return { commits, chars, through, seen, waiting: hashes.length, full: true }
      const files = entry.files.filter(plainPath).map(path => ({ path, kind: fileKind(path) }))
      changedLines(root, entry, files, differs, linesAt)
      const shown = files.filter(file => file.lines).sort((a, b) => (a.kind === 'doc' ? 0 : 1) - (b.kind === 'doc' ? 0 : 1))
      if (shown.length) {
        const inner = entry.parents.length < 2 ? [] : (git(root, 'log', '--no-merges', '--format=%s', '-n', '20', entry.commit, `^${entry.parents[0]}`, `^${base}`) ?? '').split('\n').filter(Boolean)
        // 한 커밋이 묶음을 다 차지하지 않게, 파일이 많으면 파일마다 싣는 양을 줄인다. 병합은 새로 들어온 커밋의 수만큼 몫이 크다.
        const room = Math.min(limit.chars, Math.max(limit.chars / 4, 12_000) * Math.max(inner.length, 1))
        const each = Math.max(400, Math.floor(room / shown.length))
        // 그래도 넘치면 나머지 파일은 이름만 보인다.
        let left = limit.chars - entry.title.length - entry.description.length
        for (const file of shown) {
          const changed = fit(file.lines, file.kind, Math.min(CAPS[file.kind].file, each, left - file.path.length)).join('\n')
          if (!changed || containsSecret(changed)) continue
          file.changed = changed
          left -= changed.length + file.path.length
        }
        const kept = shown.filter(file => file.changed)
        const size = kept.reduce((sum, file) => sum + file.changed.length + file.path.length, entry.title.length + entry.description.length)
        if (commits.length && chars + size > limit.chars) return { commits, chars, through, seen, waiting: hashes.length, full: true }
        if (kept.length) {
          commits.push({ commit: entry.commit, title: entry.title, description: entry.description,
            ...(inner.length && { includes: inner.filter(share).map(title => clip(title, 160)) }),
            files: kept.map(({ path, kind, changed }) => ({ path, kind, changed })),
            others: files.filter(file => !kept.includes(file)).map(file => file.path) })
          chars += size
        }
      }
      through = entry.commit
      seen += 1
    }
  }
  return { commits, chars, through, seen, waiting: hashes.length, full: false }
}
