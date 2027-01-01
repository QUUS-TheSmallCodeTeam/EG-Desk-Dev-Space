// 화면을 그리는 파일을 고친 뒤, 처음 보는 눈으로 써 보는 방법이 어디 있는지 대화마다 한 번 알린다. 써 보라고 시키지 않는다.
import fs from 'node:fs'
import path from 'node:path'

const GUIDE = 'protocol/first-use-tryout'
const OVERLAY = /^apps\/firefox-ui-demo\/overlay\/(?!resources\/vendor\/).+\.(?:css|html|m?js)$/
const DRAWS = /createElement|classList|\.style\b|innerHTML|querySelector|<(?:svg|div|button)/

/** 화면에 보이는 것을 그리는 파일인지. 공용 모듈의 반은 셈만 하므로 글을 보고 가른다. */
function draws({ path: file, root }) {
  if (!OVERLAY.test(file) || file.includes('.test.')) return false
  if (!/\/resources\/.+js$/.test(file)) return true
  try { return DRAWS.test(fs.readFileSync(path.join(root, file), 'utf8')) } catch { return false }
}

export function screenTryout({ delivery, pages, queued }, files) {
  const drawn = delivery.recording ? files.filter(draws) : []
  if (!drawn.length) return ''
  // Antigravity는 도구 뒤에 글을 붙이지 못한다. 다음 부름에서 같은 파일을 다시 보게 자리만 남긴다.
  if (queued) {
    for (const { path: file } of drawn) delivery.once(`post:${file}`)
    return ''
  }
  const page = pages.find(({ id }) => id === GUIDE)
  const guide = page?.sources[0]?.path
  // 앞에서 그 쪽을 받은 대화는 어디 있는지 이미 안다.
  if (!guide || delivery.heardIds().includes(GUIDE) || !delivery.once(`line:${GUIDE}`, { rev: page.rev })) return ''
  return `고친 화면을 처음 보는 눈으로 써 보는 방법: ${guide} (위키 ${GUIDE})`
}
