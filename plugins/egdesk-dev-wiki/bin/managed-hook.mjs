// 훅 설정의 한도보다 먼저 끝낸다. SQLite와 파일 읽기는 Node 이벤트 루프를 막을 수 있다.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
if (args[1] === 'SessionStart') {
  void import('../src/install/notices.mjs').then(({ requestManagedBridge }) => requestManagedBridge(import.meta.url)).catch(() => {})
}
const cli = fileURLToPath(new URL('./egdesk-dev-wiki.mjs', import.meta.url))
const child = spawn(process.execPath, ['--no-warnings', cli, ...args], { stdio: ['inherit', 'pipe', 'ignore'] })
const pieces = []
let size = 0
// 결정 모델이 늦을 때도 훅은 이 안에 로컬로 고른 글을 낸다. 먼저 끊으면 위키 글이 통째로 사라진다.
const deadline = setTimeout(stop, args[1] === 'PreToolUse' ? 4200 : 9500)
function stop() {
  child.kill('SIGKILL')
  child.stdout.destroy()
}
child.stdout.on('data', part => {
  size += part.length
  if (size > 128 * 1024) stop()
  else pieces.push(part)
})
child.on('error', stop)
child.on('close', code => {
  clearTimeout(deadline)
  if (code === 0 && size <= 128 * 1024) process.stdout.write(Buffer.concat(pieces))
})
