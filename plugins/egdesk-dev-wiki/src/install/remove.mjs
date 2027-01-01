// 개발 위키를 한 번에 거둔다. 있는 끄기를 훅, 정리 담당, 결정 모델, T3가 여는 서버, 고정한 코드 차례로 부르고 이미 꺼진 것은 건너뛴다.
// 그래서 도중에 끊겨도 같은 명령이 남은 것부터 잇는다. 사람이 정한 말은 위키 자료에만 있으므로 자료는 지우지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { findRepo, mainCheckoutForHooks } from '../readers.mjs'
import { storagePaths } from '../schema.mjs'
import { openIntactStore } from '../store.mjs'
import { editorStatus } from '../wiki-editor.mjs'
import { writeManagedBridgeConfig } from '../../../../apps/firefox-ui-demo/helper/egdesk-managed-bridge.mjs'
import { privateDir, readJson, stat } from './paths.mjs'
import { applyConfig, forgetConfigured, removalPlan } from './settings.mjs'

const DAYS = 14
// 실행기(bin)는 남긴다. 열려 있던 대화의 훅이 부르며, 판이 없으면 조용히 끝난다.
const CODE = ['current', 'available.json', 'failed.json', 'activations', 'interface', 'releases', 'node']

/** 이 고정판을 지금 돌리고 있는 다른 프로그램의 수. 알 수 없으면 있는 것으로 친다. */
function running(base) {
  const { status, stdout } = spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 3000, maxBuffer: 16 * 1024 * 1024 })
  return status === 0 ? stdout.split('\n').filter(line => line.includes(path.join(base, 'releases') + '/') && Number.parseInt(line, 10) !== process.pid).length : 1
}

/** 위키를 열 수 없어도 거두는 일은 이어 간다. 그때는 null이고, 세지 못했다고 알린다. */
function inWiki(env, action) {
  let store
  try {
    store = stat(storagePaths(env).mainPath) && openIntactStore({ env })
    return store ? action(store) : null
  } catch { return null } finally { store?.close() }
}

function configuredFiles(base) {
  const dir = path.join(base, 'configured')
  return stat(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')).map(name => readJson(path.join(dir, name))) : []
}

export function removeWiki({ base, repo, env, overrides, apply }) {
  const plan = removalPlan(base, [...new Set([mainCheckoutForHooks(repo) ?? repo, repo])], env, overrides, configuredFiles(base))
  const wiki = inWiki(env, store => {
    const { queued = 0, deferred = 0 } = editorStatus(store, env, findRepo(repo)).queue ?? {}
    const { said, kept } = store.feedback.summary(DAYS).corrections
    return { waiting: queued + deferred, notKept: said - kept, editor: Boolean(store.editorProgram()), decision: store.decisionRouting() === 'on' }
  })
  const bridge = readJson(path.join(base, 'bridge/config.json'))
  const on = { editor: wiki?.editor ?? null, decision: wiki?.decision ?? null, bridge: Boolean(bridge) && bridge.enabled !== false, code: CODE.some(name => stat(path.join(base, name))) }
  const unwritten = wiki && { waiting: wiki.waiting, notKept: wiki.notKept }
  const lost = !unwritten ? '위키를 열 수 없어 아직 글이 되지 못한 말은 세지 못했어요.'
    : `아직 위키의 글이 되지 못한 말: 정리 담당을 기다리는 말 ${unwritten.waiting}개, 최근 ${DAYS}일에 바로잡거나 정했는데 남지 않은 말 ${unwritten.notKept}개.`
  if (!apply) return { applied: false, unwritten, hooks: plan.edits.map(({ file }) => file), ...on, note: `${lost} 거두면 이 말들은 적히지 않아요. 사용자에게 보여 준 뒤 --apply를 붙여 주세요.` }

  privateDir(base)
  const backup = applyConfig(base, plan)
  forgetConfigured(base)
  if (on.editor || on.decision) inWiki(env, store => { store.editorProgram(null); store.decisionRouting('off') })
  if (on.bridge) writeManagedBridgeConfig(env, { ...bridge, enabled: false })
  // 가리키는 자리부터 치우면 열린 대화의 훅이 새로 돌지 않는다. 코드는 쓰는 프로그램이 없을 때만 지운다.
  fs.rmSync(path.join(base, 'current'), { force: true })
  const inUse = on.code ? running(base) : 0
  if (!inUse) for (const name of CODE) fs.rmSync(path.join(base, name), { recursive: true, force: true })
  return { applied: true, unwritten, hooks: plan.edits.map(({ file }) => file), ...(backup && { backup }), editor: false, decision: false, bridge: false, code: inUse > 0,
    note: [lost, '고정판을 부르던 열린 대화에는 다음 말부터 위키 글이 붙지 않아요. 작업 폴더의 파일을 바로 부르던 대화에는 닫을 때까지 이어서 붙어요.',
      inUse && `이 고정판을 쓰는 프로그램이 ${inUse}개 있어 코드는 남겼어요. 열린 대화를 닫고 같은 명령을 다시 실행하면 지워요.`,
      'T3 Code에 등록한 egdesk-dev-wiki MCP는 t3_mcp_server_update로 떼어 주세요. egdesk와 egdesk-project가 이 고정판을 부르고 있었으면 저장소의 경로로 바꿔 주세요.',
      `위키 자료는 그대로 두었어요: ${path.dirname(storagePaths(env).mainPath)}`].filter(Boolean).join(' ') }
}
