// 쪽의 지난 판을 그때의 글, 까닭, 근거와 함께 읽는다. 무엇이 왜 바뀌었는지 보거나 옛 글로 되돌릴 때 쓰고, 지금 적용할 글로 주지는 않는다.
import { fitJson } from './formatter.mjs'
import { clip } from './sanitizer.mjs'
import { WikiError } from './schema.mjs'

/** 판마다 함께 적어 두는 것. 판의 글은 따로 있으므로 까닭, 근거, 말한 때만 담는다. */
export const editionAbout = ({ saidAt, decidedBy, provenance, sources }, reason) => ({
  ...(reason && { why: reason }), ...(decidedBy && { decidedBy }), ...(saidAt && { saidAt }), provenance: provenance ?? {},
  ...(sources?.length && { sources: sources.map(({ path, headings, sha256 }) => ({ path, headings, sha256 })) }),
})

const linesOf = ({ title, body }) => new Set([`제목: ${title}`, ...body.split('\n')].map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean))

/**
 * 사람의 말로 들어온 줄(added)과 빠진 줄(removed). spoken은 그 말을 옮긴 판의 번호와 적은 때다(작은 판부터).
 * 앱에서 잊은 쪽은 저장소의 글이 1판부터 다시 들어오므로, 번호가 같아도 적은 때가 다르면 그 판이 아니다.
 * 저장소에 먼저 적고 나서 옮긴 판은 바로 앞 판과 글이 같다. 그래서 글이 달랐던 판까지 거슬러 견준다. 이력에 그런 판이 없으면 모르는 것이라 null이다.
 */
export function saidChange(editions, spoken) {
  const texts = editions.map(({ rev, at, title, body }) => ({ rev, at, lines: linesOf({ title, body }) }))
  const added = new Set(), removed = new Set()
  let now = null
  for (const { rev, at } of spoken) {
    const found = texts.findIndex(text => text.rev === rev && text.at === at)
    now = texts[found]?.lines
    const was = now && (texts.slice(0, found).findLast(({ lines }) => lines.symmetricDifference(now).size)?.lines ?? (texts[0].rev === 1 && new Set()))
    if (!was) { now = null; continue }
    for (const line of now.difference(was)) added.add(line)
    for (const line of was.difference(now)) removed.add(line)
  }
  return now && { added: added.intersection(now), removed: removed.difference(now) }
}

/** 그 글에서 사람이 정한 것과 어긋난 줄. 들인 줄이 없으면 gone, 뺀 줄이 되돌아왔으면 back이고, 그대로면 null이다. */
export function saidBreak({ added, removed }, text) {
  const now = linesOf(text), gone = [...added.difference(now)], back = [...removed.intersection(now)]
  return gone.length ? { gone } : back.length ? { back } : null
}

export function pastEdition(ids, rev, limit, { store, max }) {
  if (ids.length !== 1) throw new WikiError('INVALID_INPUT', '판 번호는 쪽 하나를 읽을 때만 써요')
  const page = store.editions(ids[0])
  const found = page?.all.find(item => item.rev === rev)
  if (!found) throw new WikiError('NOT_FOUND', page ? '그 판은 남아 있지 않아요' : '그런 쪽이 없어요', page && { revs: page.all.map(item => item.rev) })
  const { title, body, writtenBy, at, about } = found
  const room = Math.min(limit, max - 3000)
  return fitJson({
    ok: true,
    pages: [{ id: ids[0], rev, label: page.live && rev === page.rev ? '지금 판' : '지난 판 (지금 적용하지 않음)', title,
      body: clip(body, room), ...(body.length > room && { bodyTruncated: true }), writtenBy, at, ...about }],
    now: { rev: page.rev, live: page.live, ...(page.replacedBy && { replacedBy: page.replacedBy }) },
    history: page.all.slice(-20).reverse().map(item => ({ rev: item.rev, at: item.at, writtenBy: item.writtenBy, ...(item.about.why && { why: clip(item.about.why, 200) }) })),
  }, 'history', max)
}
