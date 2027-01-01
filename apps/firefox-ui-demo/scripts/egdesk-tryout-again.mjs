// 닫은 책상을 남겨 두었다가 다음 날 아침에 켠 것처럼 다시 연다.
// 책상은 Firefox 프로필의 설정과 로컬 서버의 자료 두 곳에 저장되고, 둘 다 폴더의 자리로 이름이 붙는다. 그래서 닫을 때 있던 자리에 그대로 되돌려 놓고 켠다.
import fs from 'node:fs'
import path from 'node:path'
import { backdateDesk } from './egdesk-blind-desk-fixtures.mjs'
import { QA_FIXTURE_DIRECTORY, QA_FIXTURE_MANIFEST } from './egdesk-chat-qa-profile.mjs'
import { startFixtureServer } from './real-window-qa/fixture-server.mjs'

const KEPT = 'kept', DATA = 'bridge-data', PROFILE = 'profile'
// 다시 켤 때 새로 만들어지는 것. 화면 파일과 시험 프로필이라는 표식은 그때 새로 놓는다.
const REMADE = new Set(['chrome', 'user.js', QA_FIXTURE_DIRECTORY, 'cache2', 'startupCache', 'shader-cache', 'crashes', 'minidumps', 'lock', '.parentlock', 'parent.lock', 'MarionetteActivePort',
  // Firefox가 스스로 내려받는 목록과 코덱, 아이콘. 책상마다 65MB라 남기면 한 바퀴에 디스크를 1GB 넘게 쓴다.
  'security_state', 'safebrowsing', 'gmp-widevinecdm', 'gmp-gmpopenh264', 'storage/permanent', 'favicons.sqlite', 'favicons.sqlite-wal', 'favicons.sqlite-shm'])
const copy = (from, to, filter) => fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE, filter })
const lasting = root => at => { const name = path.relative(root, at); return !(REMADE.has(name) || name.startsWith('.egdesk-')) }

/** 프로그램을 끈 뒤, 폴더를 지우기 전에 부른다. */
export function keepDesk(run, { tempRoot, profile }, about) {
  const kept = path.join(run, KEPT)
  fs.mkdirSync(kept, { mode: 0o700 })
  copy(path.join(tempRoot, DATA), path.join(kept, DATA))
  copy(profile, path.join(kept, PROFILE), lasting(profile))
  // 이 파일이 있으면 끝까지 남긴 것이다.
  fs.writeFileSync(path.join(kept, 'kept.json'), JSON.stringify({ ...about, tempRoot, profile }) + '\n', { mode: 0o600 })
}

/** 닫은 책상의 폴더에서 다시 여는 데 쓸 것을 읽는다. 남긴 것은 그대로 두므로 몇 번이고 같은 책상으로 연다. */
export function closedDesk(run) {
  const kept = path.join(run, KEPT), end = path.join(run, 'observations', 'desk-end.json'), read = at => fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : null
  const about = read(path.join(kept, 'kept.json'))
  if (!about) throw new Error('이 폴더에는 다시 열 책상이 없습니다. stop으로 닫은 책상의 폴더를 적어 주세요.')
  const { tempRoot, profile, web } = about
  if (fs.existsSync(tempRoot) || fs.existsSync(profile)) throw new Error('이 책상은 지금 열려 있습니다. 닫은 뒤에 다시 열어 주세요.')
  let server = null
  return { ...about, saved: read(end),
    /** 자료를 있던 자리에 놓고, 저장된 때를 어제 저녁으로 옮긴다. */
    layData() {
      const base = path.dirname(profile)
      fs.mkdirSync(base, { recursive: true, mode: 0o700 })
      // 시험 프로필은 이 프로세스의 임시 폴더 바로 아래에 있을 때만 받아 준다.
      process.env.TMPDIR = base
      fs.mkdirSync(tempRoot, { mode: 0o700 })
      copy(path.join(kept, DATA), path.join(tempRoot, DATA))
      backdateDesk(path.join(tempRoot, DATA))
      return tempRoot
    },
    /** 새로 차린 프로필을 있던 자리로 옮긴다. 표식에 적힌 자리도 함께 바꾼다. */
    moveProfile(fresh) {
      const mark = path.join(profile, QA_FIXTURE_DIRECTORY, QA_FIXTURE_MANIFEST)
      fs.renameSync(fresh, profile)
      fs.writeFileSync(mark, fs.readFileSync(mark, 'utf8').replaceAll(fresh, profile))
      return profile
    },
    /** 웹 페이지 카드는 주소로 저장된다. 켜기 전에 같은 주소에서 같은 페이지를 내준다. */
    async layProfile() {
      copy(path.join(kept, PROFILE), profile)
      if (web) server = await startFixtureServer({ dir: path.join(tempRoot, DATA, 'web-example'), port: web })
    },
    stop: async () => { await server?.stop() },
  }
}

/** 지금 화면에 놓인 것. callChrome에 넘긴다. 저장본은 닫을 때의 것을 되돌려 놓은 것이라 늘 같아서, 화면에서 읽는다. */
export async function deskNow() {
  const files = [...document.querySelectorAll('#egd-canvas-layer > .egd-file-card')]
  for (let i = 0; i < 100 && files.some(card => card.dataset.restored !== 'true'); i++) await new Promise(resolve => setTimeout(resolve, 100))
  return { ...window.__egdesk.deskSession.serialize(), apart: files.filter(card => card._fileRecord?.root && !card._fileConnectedRoot).map(card => card.id) }
}

const nameOf = ({ type, runtimeState: it }) => (it?.text || it?.title || it?.name || it?.root?.name || type).split('\n')[0]
const place = ({ geometry: { x, y, width, height } }) => [x, y, width, height].map(Math.round).join()
const seenFrom = ({ desk }) => ({ x: Math.round(desk?.pan?.x ?? 0), y: Math.round(desk?.pan?.y ?? 0), zoom: desk?.zoom ?? 1 })

/** 닫을 때 저장된 책상과 다시 켠 화면을 견준다. 못 읽은 쪽이 있으면 null이다. */
export function whatChanged(before, after) {
  if (!before?.cards || !after?.cards) return null
  const now = new Map(after.cards.map(card => [card.id, card])), then = new Set(before.cards.map(card => card.id))
  const pairs = before.cards.filter(card => now.has(card.id)).map(card => [card, now.get(card.id)]), [from, to] = [before, after].map(seenFrom)
  return { cards: before.cards.length, missing: before.cards.filter(card => !now.has(card.id)).map(nameOf), added: after.cards.filter(card => !then.has(card.id)).map(nameOf),
    moved: pairs.filter(([a, b]) => place(a) !== place(b)).map(([card]) => nameOf(card)), rewritten: pairs.filter(([a, b]) => a.runtimeState?.text !== b.runtimeState?.text).map(([card]) => nameOf(card)),
    // 카드가 제자리여도 보던 자리가 옮겨졌으면 사람에게는 책상이 통째로 밀린 것이다.
    view: JSON.stringify(from) === JSON.stringify(to) ? null : { from, to },
    // 자리도 글도 그대로인데 폴더만 끊긴 파일 카드. 로컬 서버까지 껐다 켜면 앱이 원래 폴더를 다시 고르게 한다.
    apart: pairs.filter(([card]) => after.apart?.includes(card.id)).map(([card]) => nameOf(card)) }
}
