// 코드, 저장소 문서, 병합을 근거로 남길 때 그 파일과 줄, 커밋이 정말 있는지 본다. 없으면 무엇이 없는지 알려 되돌린다.
import fs from 'node:fs'
import path from 'node:path'
import { locateFile } from './readers.mjs'
import { WikiError } from './schema.mjs'
import { lifetimeState } from './wiki-lifetime.mjs'
import { wikiGit } from './wiki-upkeep.mjs'

const missing = message => { throw new WikiError('EVIDENCE_NOT_FOUND', message) }
const flat = text => text.normalize('NFC').replace(/\s+/gu, ' ').trim()
/** 근거로 든 줄 번호의 처음과 끝. "10-12", "L10", "3, 8-9"를 읽고 숫자가 없으면 null. */
const span = lines => { const all = (lines?.match(/\d+/g) ?? []).map(Number); return all.length ? [Math.min(...all), Math.max(...all)] : null }

function checkText(text, name, { lines, quote }) {
  const rows = text.split('\n')
  if (rows.length > 1 && rows.at(-1) === '') rows.pop()
  const at = span(lines)
  if (at && (at[0] < 1 || at[1] > rows.length)) missing(`${name}에 없는 줄이에요: ${lines}. 그 파일은 ${rows.length}줄이에요`)
  if (!quote || flat((at ? rows.slice(at[0] - 1, at[1]) : rows).join('\n')).includes(flat(quote))) return
  const line = rows.findIndex(row => flat(row).includes(flat(quote))) + 1
  missing(`${name}${at ? `의 ${lines}줄` : ''}에 그 글이 없어요${line ? `. 그 글은 ${line}줄에 있어요` : ''}`)
}

/** @returns 저장소 상대 경로로 고친 근거. 사람의 말은 여기서 보지 않고, 물어볼 수 없는 PR 번호는 확인하지 못했다고 적어 둔다. */
export function checkEvidence(evidence, { root, commonDir }, cwd = root) {
  const { kind, path: named, commit, pr } = evidence
  if (kind === 'said') return evidence
  const git = (...args) => wikiGit(root, args, { timeout: 5000, maxBuffer: 64 * 1024 * 1024 })
  const checked = { ...evidence }
  if (commit) {
    if (!/^[0-9a-f]{7,64}$/iu.test(commit) || git('cat-file', '-e', `${commit}^{commit}`) === null) missing(`이 저장소에 없는 커밋이에요: ${commit}`)
    // 병합 커밋이거나 main, 합친 가지(int)에 들어온 커밋이어야 합쳐진 것이다.
    if (kind === 'merge' && git('rev-parse', '--verify', '--quiet', `${commit}^2`) === null
      && !git('for-each-ref', '--count=1', `--contains=${commit}`, 'refs/heads/main', 'refs/heads/int', 'refs/remotes/origin/main')) {
      missing(`아직 main이나 합친 가지에 들어오지 않은 커밋이에요: ${commit}. 합쳐진 커밋을 적거나, 코드가 근거면 kind를 code로 적어 주세요`)
    }
  } else if (kind === 'merge' && pr && lifetimeState({ kind: 'pr', number: Number(/(\d+)\s*$/.exec(pr)?.[1]) }, root, Date.now()) !== 'expired') {
    checked.pr = `${pr} (합쳐진 기록은 확인하지 못함)`
  }
  if (!named) return checked
  const [, file, suffix] = /^(.+?)(?::(\d[\d\s,~-]*))?$/u.exec(named.trim())
  const proof = { ...evidence, lines: evidence.lines ?? suffix }
  if (suffix) Object.assign(checked, { path: file, lines: proof.lines })
  if (commit) {
    const relative = path.isAbsolute(file) ? locateFile(file, root).path : file.replace(/^\.\//, '')
    // 그 커밋이 지운 파일은 바로 앞 커밋에서 본다.
    const text = git('show', `${commit}:${relative}`) ?? git('show', `${commit}^:${relative}`)
    if (text === null) missing(`커밋 ${commit}에 없는 파일이에요: ${file}`)
    checkText(text, file, proof)
    return { ...checked, path: relative }
  }
  // worktree에는 없고 원래 폴더에만 있는 파일(선반에 받아 둔 것)도 근거가 된다.
  const found = [root, cwd, path.dirname(commonDir ?? path.join(root, '.git'))].map(base => path.resolve(base, file)).find(item => fs.existsSync(item))
  if (!found) missing(`이 작업 폴더에 없는 파일이에요: ${file}. 다른 가지에서 본 파일이면 commit도 함께 적어 주세요`)
  if ((proof.lines || proof.quote) && fs.statSync(found).isFile()) checkText(fs.readFileSync(found, 'utf8'), file, proof)
  const located = locateFile(found, root)
  return { ...checked, path: located.known ? located.path : file }
}
