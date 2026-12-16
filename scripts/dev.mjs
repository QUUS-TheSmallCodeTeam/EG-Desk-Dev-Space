import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const rendererUrl = 'http://127.0.0.1:5173'
const npxCommand = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const electronCommand = process.platform === 'win32' ? 'electron.cmd' : 'electron'
const electronEntry = path.join(rootDir, 'dist-electron', 'main', 'index.js')
const shouldLaunchElectron = !process.argv.includes('--no-electron')

let viteReady = false
let electronBuildReady = false
let shuttingDown = false
let electronProcess = null

function safeKill(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill('SIGTERM')
  } catch {
    // Ignore ESRCH when the child exited concurrently.
  }
}

function pipeLogs(child, prefix) {
  child.stdout?.on('data', (chunk) => {
    process.stdout.write(`[${prefix}] ${chunk}`)
  })
  child.stderr?.on('data', (chunk) => {
    process.stderr.write(`[${prefix}] ${chunk}`)
  })
}

function launchElectron() {
  if (!shouldLaunchElectron) return
  if (!viteReady || !electronBuildReady || shuttingDown) return

  const previous = electronProcess
  electronProcess = null
  safeKill(previous)

  const child = spawn(npxCommand, [electronCommand, electronEntry], {
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RENDERER_URL: rendererUrl
    },
    stdio: ['inherit', 'pipe', 'pipe']
  })
  electronProcess = child
  pipeLogs(child, 'electron')

  child.on('error', (error) => {
    if (electronProcess === child) electronProcess = null
    if (!shuttingDown) {
      process.stderr.write(`[electron] spawn error: ${error.message}\n`)
    }
  })

  child.on('exit', (code, signal) => {
    const isCurrent = electronProcess === child
    if (isCurrent) electronProcess = null
    if (isCurrent && !shuttingDown) {
      process.stderr.write(
        `[electron] exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})\n`
      )
    }
  })
}

const viteProcess = spawn(
  npxCommand,
  ['vite', '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
  {
    cwd: rootDir,
    env: process.env,
    stdio: ['inherit', 'pipe', 'pipe']
  }
)
pipeLogs(viteProcess, 'vite')

const MAX_LINE_BUFFER_CHARS = 64 * 1024

function watchOutputLines(stream, onLine) {
  let buffer = ''
  stream?.on('data', (chunk) => {
    buffer += chunk.toString()
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    if (buffer.length > MAX_LINE_BUFFER_CHARS) {
      buffer = buffer.slice(-MAX_LINE_BUFFER_CHARS)
    }
    for (const line of lines) {
      onLine(line)
    }
    if (buffer) {
      onLine(buffer)
    }
  })
}

watchOutputLines(viteProcess.stdout, (text) => {
  if (!viteReady && (text.includes('Local:') || text.includes('ready in'))) {
    viteReady = true
    launchElectron()
  }
})

const tscProcess = spawn(
  npxCommand,
  ['tsc', '-p', 'tsconfig.node.json', '--watch', '--preserveWatchOutput', '--pretty', 'false'],
  {
    cwd: rootDir,
    env: process.env,
    stdio: ['inherit', 'pipe', 'pipe']
  }
)
pipeLogs(tscProcess, 'tsc')

watchOutputLines(tscProcess.stdout, (text) => {
  if (!text.includes('Found 0 errors. Watching for file changes.')) return
  electronBuildReady = true
  launchElectron()
})

function shutdown(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  safeKill(electronProcess)
  electronProcess = null
  safeKill(viteProcess)
  safeKill(tscProcess)
  process.exit(exitCode)
}

viteProcess.on('error', (error) => {
  if (!shuttingDown) {
    process.stderr.write(`[vite] spawn error: ${error.message}\n`)
    shutdown(1)
  }
})

tscProcess.on('error', (error) => {
  if (!shuttingDown) {
    process.stderr.write(`[tsc] spawn error: ${error.message}\n`)
    shutdown(1)
  }
})

viteProcess.on('exit', (code) => {
  if (!shuttingDown) shutdown(code ?? 1)
})

tscProcess.on('exit', (code) => {
  if (!shuttingDown) shutdown(code ?? 1)
})

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => shutdown(0))
}
