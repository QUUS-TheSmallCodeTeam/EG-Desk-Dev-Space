// 화면을 고친 AI에게 처음 보는 눈으로 써 보는 방법의 자리를 대화마다 한 번 알린다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { fixtureRepo } from './helpers.mjs'

const CSS = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'
const DRAWN = 'apps/firefox-ui-demo/overlay/resources/EGDeskSampleCard.sys.mjs'
const COUNTED = 'apps/firefox-ui-demo/overlay/resources/EGDeskSampleSum.sys.mjs'
const LINE = '고친 화면을 처음 보는 눈으로 써 보는 방법: apps/firefox-ui-demo/docs/design/EGDESK_FIRST_USE_TRYOUT.md (위키 protocol/first-use-tryout)'

for (const engine of ENGINES) {
  test(engine + '에서 화면을 고치면 짝 시험 아래에 써 보는 방법의 자리가 한 번 온다', async () => {
    const repo = fixtureRepo()
    const talk = engineTalk(repo, engine)
    await talk.ask('카드 테두리를 옅게 해 줘')
    const first = (await talk.edit(CSS, '.eg-sample { border-color: transparent; }')).after.split('\n')
    const tests = first.findIndex(line => line.startsWith(CSS + '에 짝지은 시험: '))
    assert.ok(tests >= 0)
    assert.equal(first.indexOf(LINE), tests + 1)
    const again = await talk.edit(DRAWN, "export const card = document.createElement('div')")
    assert.equal(again.after.includes(LINE), false)
  })

  test(engine + '에서 화면을 그리지 않는 파일이나 그 방법을 이미 받은 대화에는 붙지 않는다', async () => {
    const repo = fixtureRepo()
    const other = engineTalk(repo, engine, { id: 'other' })
    await other.ask('합계 셈을 고쳐 줘')
    for (const [file, added] of [[COUNTED, 'export const sum = list => list.length'], ['apps/firefox-ui-demo/overlay/resources/EGDeskSampleCard.test.mjs', "document.createElement('p')"],
      ['apps/firefox-ui-demo/docs/design/SAMPLE.md', '카드는 놓은 자리에 남는다.']]) assert.equal((await other.edit(file, added)).after.includes(LINE), false, file)
    const knows = engineTalk(repo, engine, { id: 'knows' })
    assert.match(await knows.ask('처음 보는 사람으로 써 봐 줘'), /protocol\/first-use-tryout/)
    const { after } = await knows.edit(CSS, '.eg-sample { color: inherit; }')
    assert.match(after, /에 짝지은 시험: /)
    assert.equal(after.includes(LINE), false)
  })
}
