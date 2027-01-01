// 끝난 명령이 무엇을 했는지 다른 대화가 바로 알아볼 말로 적는다. 명령과 그 결과에서 확실한 것만 적고, 모르면 빈 글을 준다.
// 명령 원문과 그 안의 값은 싣지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { findRepo } from './readers.mjs'
import { cleanText } from './sanitizer.mjs'
import { gitFolder } from './team-command-repo.mjs'
import { teamPrivateText } from './team-decision.mjs'
import { readWikiGit as git } from './wiki-upkeep.mjs'

const NOTE = 200
const read = file => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
/** git이 남긴 자리 옮김의 줄. 앞 커밋, 뒤 커밋, 초, 까닭. */
const moves = file => read(file).trimEnd().split('\n').slice(-60)
  .map(line => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) .* (\d+) [+-]\d{4}\t(.*)$/u.exec(line)?.slice(1)).filter(Boolean)

/**
 * 이 명령이 main을 옮겼으면 그 앞뒤 커밋. 이미 올라가 있어 아무 일도 없었으면 git이 줄을 남기지 않는다.
 * 여러 사본이 원격의 기록을 함께 쓰므로, 이 사본에 있던 커밋이 올라간 줄만 이 명령의 것으로 본다.
 */
function pushedRange({ root, push: { remote, source } }, at) {
  const repo = source && !/^-/u.test(source) && findRepo(root)
  if (!repo?.commonDir) return null
  const own = new Set(moves(path.join(gitFolder(root), 'logs', 'HEAD')).map(([, to]) => to))
  own.add(git(root, 'rev-parse', '--verify', '--quiet', source + '^{commit}')?.trim())
  return moves(path.join(repo.commonDir, 'logs', 'refs', 'remotes', remote, 'main'))
    .findLast(([, to, seconds, why]) => why === 'update by push' && Number(seconds) >= Math.floor(at / 1000) && own.has(to)) ?? null
}

function pushNote(work, at) {
  const [from, to] = pushedRange(work, at) ?? []
  if (!to) return ''
  const count = /^0+$/u.test(from) ? '' : git(work.root, 'rev-list', '--count', from + '..' + to)?.trim()
  const title = cleanText(git(work.root, 'log', '-1', '--format=%s', to) ?? '', 80, { singleLine: true })
  const parts = [count === '0' ? '앞선 커밋으로 되돌림' : count && '커밋 ' + count + '개', title && !teamPrivateText(title) && '마지막: ' + title]
  return 'main에 올렸습니다' + (parts.some(Boolean) ? '(' + parts.filter(Boolean).join(', ') + ')' : '')
}

/**
 * 이 명령이 도는 사이 받아 온 main에 그 PR을 합친 커밋이 있는지. 합친 커밋의 제목에는 번호가 남는다.
 * 합친 뒤에 다른 명령을 이으면 종료 코드로는 합쳤는지 모르지만, 대개 main을 바로 받아 와 여기서 확인된다.
 */
function landed({ root, about }, at) {
  const commonDir = about && findRepo(root)?.commonDir
  const named = new RegExp(about + '(?!\\d)', 'u')
  return !!commonDir && moves(path.join(commonDir, 'logs', 'refs', 'remotes', 'origin', 'main'))
    .some(([from, to, seconds]) => Number(seconds) >= Math.floor(at / 1000) && !/^0+$/u.test(from) &&
      git(root, 'log', '--first-parent', '--format=%s', from + '..' + to)?.split('\n').some(title => named.test(title)))
}

// 숫자를 읽는 소리의 받침에 맞춘다: 2(이), 4(사), 5(오), 9(구)는 를.
const pull = number => number ? 'PR ' + number + (/[2459]$/u.test(number) ? '를' : '을') : 'PR을'

function workNote(work, { at, output }) {
  if (work.push) return pushNote(work, at)
  const { sure } = work
  // 도구(MCP)는 결과를 JSON으로 준다. output이 undefined이면 무엇이 찍혔는지 모르는 것이다.
  const field = name => new RegExp('"' + name + '"\\s*:\\s*"?([\\w-]+)', 'u').exec(output ?? '')?.[1]
  const quiet = pattern => output !== undefined && !pattern.test(output)
  const number = work.about?.slice(1) ?? (work.mcp ? field('number') : undefined)
  if (work.kind === 'merge') {
    // 합치기를 예약하거나 줄에 세운 것은 아직 합친 것이 아니다. gh는 바로 합쳤을 때 화면이 아닌 곳에는 아무것도 찍지 않는다.
    const merged = work.mcp ? field('state') === 'merged' || field('merged') === 'true'
      : (sure && (/\b(?:Merged|(?:Squashed|Rebased) and merged) pull request\b/u.test(output) ||
        (work.direct && quiet(/merge queue|automatically merged|already/iu)))) || (!/already merged/iu.test(output) && landed(work, at))
    return merged ? pull(number) + ' 합쳤습니다' : ''
  }
  if (work.kind === 'pr-open') {
    // T3의 도구는 이미 있던 PR을 돌려주기도 한다. gh는 새로 연 PR의 주소를 찍는다.
    if (work.mcp && (!number || field('created') === 'false')) return ''
    // 뒤에 다른 명령이 이어지면 그 주소가 한 줄로 찍혔을 때만 연 것이다. 이미 있던 PR의 주소가 찍힌 것일 수 있으면 말하지 않는다.
    const opened = new Set([...(output ?? '').matchAll(sure ? /\/pull\/([1-9]\d{0,11})\b/gu : /^https?:\/\/\S+\/pull\/([1-9]\d{0,11})\s*$/gmu)].map(found => found[1]))
    if (!sure && (opened.size !== 1 || work.shown || /already exists/iu.test(output))) return ''
    return pull(number ?? (opened.size === 1 ? [...opened][0] : null)) + ' 열었습니다' + (work.draft ? '(초안)' : '')
  }
  if (!sure) return ''
  if (work.kind === 'pr-ready') return quiet(/already/iu) ? pull(number) + ' 검토 준비 상태로 바꿨습니다' : ''
  if (work.kind === 'deploy') return '배포를 마쳤습니다(' + work.tool + ')'
  // 이미 맞춰져 있어 바꾼 것이 없으면 도구가 그렇게 찍는다.
  return quiet(/up[- ]to[- ]date|no (?:pending )?migrations?\b/iu) ? '데이터베이스 변경을 마쳤습니다(' + work.tool + ')' : ''
}

/** 도구가 찍은 글. 엔진과 도구마다 칸이 다르다. 결과를 받지 못했으면 undefined이다. */
export function printed(result) {
  if (result == null || typeof result === 'string') return result ?? undefined
  const { stdout, stderr, aggregated_output: both, output, content = result, structuredContent: fields } = result
  return [stdout, stderr, both, output, ...(Array.isArray(content) ? content.map(part => part?.text) : [content]), fields && JSON.stringify(fields)]
    .filter(part => part && typeof part === 'string').join('\n')
}

/** 성공한 명령이 한 일. at은 명령을 시작한 시각, output은 명령이 찍은 글이다. */
export function finishedWork(works, { at, output }) {
  const said = output?.replaceAll('\\"', '"') // T3는 도구가 준 JSON을 글 안에 한 번 더 싸서 적기도 한다.
  const note = [...new Set(works.map(work => workNote(work, { at, output: said })).filter(Boolean))].join('. ')
  return note && !teamPrivateText(note) ? [...note].slice(0, NOTE).join('') : ''
}
