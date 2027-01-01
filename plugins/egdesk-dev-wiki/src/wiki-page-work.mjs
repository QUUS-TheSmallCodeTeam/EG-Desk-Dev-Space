// 정리 담당이 이 컴퓨터에 적는 AI 참고 쪽의 모양. 씨앗에서 온 쪽과 사람이 정한 쪽은 여기서 고치지 않는다.
import { titleKey } from './wiki-upkeep.mjs'

export const commitReference = page => page?.provenance?.kind === 'commit_reference'

const ALIAS_LINE = /^찾는 말: (.+)$/m
/** 찾는 말은 본문에 적어 둔다. 보조 색인을 새로 만들어도 정본의 글에서 되살린다. */
export const aliasesIn = body => body.match(ALIAS_LINE)?.[1].split(', ').map(alias => alias.trim()).filter(Boolean) ?? []

/** 커밋 하나에 파일 여럿. 보기: 커밋 1a2b3c4d5e6f의 src/a.mjs, src/b.mjs */
export const proofLine = files => [...Map.groupBy(files, file => file.commit)]
  .map(([commit, items]) => `커밋 ${commit.slice(0, 12)}의 ${items.map(item => item.path).join(', ')}`).join(' · ')

const PROOF = '\n\n근거: '
/** 근거와 읽을 때를 뺀 글. 다시 고칠 때는 이 글만 새로 쓴다. */
export const referenceNote = body => (body.includes(PROOF) ? body.slice(0, body.lastIndexOf(PROOF)) : body)
export const referenceBody = ({ note, files, aliases, readWhen }) => [
  note + PROOF + proofLine(files), ...(aliases.length ? [`찾는 말: ${aliases.join(', ')}`] : []), `읽을 때: ${readWhen}`,
].join('\n')

/** 씨앗에 같은 이름의 쪽이 올라오면 커밋에서 만든 로컬 쪽은 바로 물러난다. 이름이 다르면 정리 담당이 견준다. */
export function withoutCovered(pages) {
  const local = pages.filter(commitReference)
  if (!local.length) return pages
  const seeds = pages.filter(page => page.authoredBy === 'repo_doc')
  const titles = new Set(seeds.map(seed => titleKey(seed.title)))
  const names = new Set(seeds.flatMap(seed => [seed.title, ...seed.aliases]).map(titleKey))
  const gone = new Set(local.filter(page => names.has(titleKey(page.title)) || page.aliases.some(alias => titles.has(titleKey(alias)))).map(page => page.id))
  return gone.size ? pages.filter(page => !gone.has(page.id) && !gone.has(page.corrects)) : pages
}
