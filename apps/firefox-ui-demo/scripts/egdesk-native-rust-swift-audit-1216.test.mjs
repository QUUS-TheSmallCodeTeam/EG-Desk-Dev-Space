// 임시 이름(승인 대기): Round 20261216 native Rust & Swift security/memory-safety/concurrency regression tests.
// Never launches GUI, live screen capture, or live multitouch hardware (uses static invariants + usage/path refusal + --simulate mode only).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.join(HERE, '..')
const readRel = rel => readFileSync(path.join(APP_DIR, rel), 'utf8')
const stripComments = src => src.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n')

const CAN_BUILD_SWIFT = process.platform === 'darwin' && existsSync('/usr/bin/swiftc')

function compileSwiftTemp(t, sourceRel, binName, frameworks) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-nat1216-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = path.join(dir, binName)
  const args = ['-swift-version', '5', path.join(APP_DIR, sourceRel), '-o', out]
  for (const fw of frameworks) args.push('-framework', fw)
  execFileSync('/usr/bin/swiftc', args, { stdio: 'pipe', timeout: 30_000 })
  return { dir, bin: out }
}

test('Rust helper-rust auth & WebSocket PTY server security invariants', () => {
  const auth = stripComments(readRel('helper-rust/src/auth.rs'))
  assert.match(auth, /if !valid_secret\(expected\) \{\s*return WsAuth::Rejected;\s*\}/, 'authorize_ws must fail closed on invalid/empty expected secret')
  assert.match(auth, /tokens\.len\(\) == 1/, 'authorize_ws must reject duplicate egdesk.token.* subprotocols')
  assert.match(auth, /impl std::fmt::Debug for TerminalToken[\s\S]*?"\[REDACTED\]"/, 'TerminalToken Debug must redact secret value')

  const mainRs = stripComments(readRel('helper-rust/src/main.rs'))
  assert.doesNotMatch(mainRs, /from_utf8_unchecked/, 'PTY UTF-8 decoding must not use unsafe from_utf8_unchecked')
  assert.doesNotMatch(mainRs, /unbounded_channel/, 'WebSocket client channel must be bounded')
  assert.doesNotMatch(mainRs, /take_writer\(\)\.unwrap\(\)|try_clone_reader\(\)\.unwrap\(\)/, 'PTY setup must handle errors without panicking')
  assert.match(mainRs, /err\.error_len\(\)/, 'PTY UTF-8 stream decoder must distinguish invalid bytes from incomplete trailing UTF-8')
  assert.match(mainRs, /accept_hdr_async_with_config/, 'WebSocket server must enforce frame/message size caps')
  assert.match(mainRs, /WS_HANDSHAKE_TIMEOUT/, 'WebSocket handshake must be bounded by a timeout')
  assert.match(mainRs, /MAX_WS_CONNECTIONS/, 'WebSocket server must bound concurrent connections')
  assert.match(mainRs, /MAX_PTY_SESSIONS/, 'PTY server must bound total concurrent PTY sessions')
  assert.match(mainRs, /is_loopback_host[\s\S]*?is_allowed_origin/, 'WebSocket handshake must validate Host and Origin')
  assert.match(mainRs, /validate_pty_dimensions/, 'cols/rows must be range-validated instead of truncating with `as u16`')
  assert.match(mainRs, /validate_shell/, 'shell argument must be validated against allowed shell paths')
  assert.match(mainRs, /validate_cwd/, 'cwd argument must be validated as an existing absolute directory')
  assert.match(mainRs, /terminate_and_reap/, 'killed/disconnected PTY children must be killed and reaped')
})

test('Rust host-observe server, protocol, observe, mod, and macOS FFI invariants', () => {
  const server = stripComments(readRel('helper-rust/src/host/server.rs'))
  assert.match(server, /segment == b"\." \|\| segment == b"\.\."/, 'check_socket_path must reject . and .. segments')
  assert.match(server, /is_socket\(\)/, 'bind_socket must verify the bound path is a Unix socket')
  assert.match(server, /fn read_stream_bounded_line/, 'Unix socket reads must enforce cumulative deadlines against Slowloris')

  const proto = stripComments(readRel('helper-rust/src/host/protocol.rs'))
  assert.match(proto, /windowId"\)[\s\S]*?u32::try_from\(v\)\.ok\(\)\)\.filter\(\|v\| \*v > 0\)/, 'content_request must reject windowId 0 (kCGNullWindowID)')

  const observe = stripComments(readRel('helper-rust/src/host/observe.rs'))
  assert.match(observe, /fn normalize_secret_hint/, 'secret hint detection must normalize snake/kebab/camelCase')
  assert.match(observe, /description\.contains\("보안"\)/, 'secure_field must recognize Korean localized role descriptions')
  assert.match(observe, /attrs\.frame\.filter\(\|f\| f\.has_area\(\)\)/, 'zero-area sensitive or web_area frames must fail closed')
  assert.match(observe, /if !window\.is_finite\(\)/, 'mask_pixels must reject non-finite window bounds')

  const hostMod = stripComments(readRel('helper-rust/src/host/mod.rs'))
  assert.match(hostMod, /let mut slot = bound_socket\(\)\.lock\(\)[\s\S]*?parent_gone\.load[\s\S]*?bind_socket/, 'bind_socket must serialize against parent_gone EOF to prevent orphan sockets')

  const macos = stripComments(readRel('helper-rust/src/host/macos.rs'))
  assert.match(macos, /isKindOfClass: NSRunningApplication::class\(\)/, 'notification_app must type-check NSRunningApplication before casting')
  assert.match(macos, /catch_unwind\(AssertUnwindSafe/, 'Objective-C RcBlock callbacks must catch panics and drain autoreleasepool')

  const macosContent = stripComments(readRel('helper-rust/src/host/macos_content.rs'))
  assert.match(macosContent, /#\[repr\(C\)\]\s*#\[derive\(Default\)\]\s*struct Pt/, 'Pt FFI struct must be #[repr(C)]')
  assert.match(macosContent, /#\[repr\(C\)\]\s*#\[derive\(Default\)\]\s*struct Sz/, 'Sz FFI struct must be #[repr(C)]')
  assert.match(macosContent, /classify_batch_ax_error/, 'batched AX attribute reads must fail closed on non-missing AXErrors')
  assert.match(macosContent, /struct CfOwned/, 'jpeg_bytes must use RAII CFRelease guards')
  assert.match(macosContent, /checked_mul\(4\)/, 'render_jpeg must guard bitmap stride multiplication')
})

test('Rust terminal-worker path, env, and shell resolution invariants', () => {
  const tw = stripComments(readRel('helper-rust/terminal-worker/src/main.rs'))
  assert.match(tw, /fn windows_local_drive_dir/, 'resolve_shell must validate local drive-rooted directories without UNC or traversal')
  assert.match(tw, /unique_env_value/, 'resolve_shell must reject ambiguous duplicate case-insensitive roots')
  assert.match(tw, /valid_part\(server\) && valid_part\(share\)/, 'windows_absolute must reject Windows device paths and malformed UNC')
  assert.match(tw, /ErrorKind::Interrupted => continue/, 'read_frame/reader must retry on EINTR')
})

test('Swift screen-recorder source invariants + real binary CLI/symlink/directory/NaN safety (no capture)', { skip: !CAN_BUILD_SWIFT }, t => {
  const src = stripComments(readRel('helper-native/screen-recorder/main.swift'))
  assert.match(src, /umask\(0o077\)/, 'screen-recorder must set umask 0077 before opening outputs')
  assert.match(src, /chmod\(url\.path, 0o600\)/, 'screen-recorder must enforce 0600 on segment files')
  assert.doesNotMatch(src, /FileManager\.default\.removeItem/, 'screen-recorder must never use recursive removeItem on output paths')
  assert.match(src, /S_IFREG/, 'screen-recorder must verify regular file with lstat before unlinking')
  assert.match(src, /outLock\.lock\(\)/, 'screen-recorder stdout emit must be thread-safe')
  assert.match(src, /CFBooleanGetTypeID\(\)/, 'mask JSON parser must reject booleans coerced to NSNumber')
  assert.match(src, /invalid-mask-fail-closed/, 'malformed/negative mask boxes must fail closed over the full frame')
  assert.match(src, /stride >= bw \* 4/, 'pixel buffer masking must check stride bounds')

  const { dir, bin } = compileSwiftTemp(t, 'helper-native/screen-recorder/main.swift', 'egdesk-screen-recorder', [
    'ScreenCaptureKit', 'AVFoundation', 'CoreMedia', 'CoreVideo',
  ])

  const validOut = path.join(dir, 'ok.mp4')
  for (const [args, label] of [
    [['--pid', String(process.pid), '--out', validOut, '--scale', 'nan'], '--scale nan'],
    [['--pid', String(process.pid), '--out', validOut, '--scale', 'inf'], '--scale inf'],
    [['--pid', String(process.pid), '--out', validOut, '--max-sec', '99999999'], '--max-sec overflow'],
    [['--pid', String(process.pid), '--out', path.join(dir, 'bad.txt')], 'non-.mp4 output'],
  ]) {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 4000 })
    assert.equal(r.status, 2, `${label} must exit 2 (got status=${r.status}, signal=${r.signal})`)
    assert.equal(JSON.parse(r.stdout.trim().split('\n').pop()).reason, 'usage', label)
  }

  // Symlink output path must be refused and target left completely untouched.
  const victim = path.join(dir, 'victim.txt')
  writeFileSync(victim, 'DO-NOT-OVERWRITE')
  const symOut = path.join(dir, 'sym.mp4')
  symlinkSync(victim, symOut)
  const symRun = spawnSync(bin, ['--pid', String(process.pid), '--out', symOut], { encoding: 'utf8', timeout: 4000 })
  assert.equal(symRun.status, 1, 'symlink output must be refused')
  assert.equal(JSON.parse(symRun.stdout.trim().split('\n').pop()).reason, 'unsafe-output-path')
  assert.equal(lstatSync(symOut).isSymbolicLink(), true, 'symlink must not be unlinked')
  assert.equal(readFileSync(victim, 'utf8'), 'DO-NOT-OVERWRITE')

  // Existing directory at --out must be refused and NEVER recursively deleted.
  const dirOut = path.join(dir, 'keepme.mp4')
  mkdirSync(dirOut)
  writeFileSync(path.join(dirOut, 'precious.txt'), 'SAFE')
  const dirRun = spawnSync(bin, ['--pid', String(process.pid), '--out', dirOut], { encoding: 'utf8', timeout: 4000 })
  assert.equal(dirRun.status, 1, 'directory output must be refused')
  assert.equal(JSON.parse(dirRun.stdout.trim().split('\n').pop()).reason, 'unsafe-output-path')
  assert.equal(readFileSync(path.join(dirOut, 'precious.txt'), 'utf8'), 'SAFE', 'directory contents must stay intact')

  // Symlink parent directory must be refused.
  const realParent = path.join(dir, 'real-parent')
  mkdirSync(realParent)
  const symParent = path.join(dir, 'sym-parent')
  symlinkSync(realParent, symParent)
  const symParentRun = spawnSync(bin, ['--pid', String(process.pid), '--out', path.join(symParent, 'x.mp4')], { encoding: 'utf8', timeout: 4000 })
  assert.equal(symParentRun.status, 1, 'symlink parent directory must be refused')
  assert.equal(JSON.parse(symParentRun.stdout.trim().split('\n').pop()).reason, 'unsafe-output-path')
})

test('Swift trackpad-three-finger source invariants + real binary --simulate crash/overflow hardening (no device)', { skip: !CAN_BUILD_SWIFT }, t => {
  const src = stripComments(readRel('helper-native/trackpad-three-finger/main.swift'))
  assert.match(src, /JSONSerialization\.isValidJSONObject/, 'emit must guard valid JSON objects before serializing')
  assert.match(src, /loadUnaligned\(fromByteOffset:/, 'contactCallback must use unaligned loads')
  assert.match(src, /dlerror\(\)\.map/, 'dlerror must be null-checked before String(cString:)')
  assert.match(src, /retainedDeviceList/, 'CFArray device list must be explicitly retained for process lifetime')
  assert.match(src, /DispatchSource\.makeSignalSource/, 'signal handling must use DispatchSource instead of unsafe exit() in signal()')
  assert.doesNotMatch(src, /signal\(SIGTERM\)\s*\{\s*_\s*in\s*exit\(0\)/, 'must not call exit(0) directly from async signal handler')

  const { bin } = compileSwiftTemp(t, 'helper-native/trackpad-three-finger/main.swift', 'egdesk-trackpad-three-finger', ['AppKit'])

  // --simulate --pid <invalid> must fail usage (not silently accept pid=0).
  for (const args of [['--simulate', '--pid', 'abc'], ['--simulate', '--pid', '0'], ['--simulate', '--pid', '1']]) {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 4000 })
    assert.equal(r.status, 2, `${args.join(' ')} must exit 2`)
    assert.equal(JSON.parse(r.stdout.trim().split('\n').pop()).reason, 'usage')
  }

  // Malicious/extreme frames (1e308 overflow -> Inf/NaN, Int32 state overflow, boolean wait_ms/t, >32 touches, oversized line) must NEVER crash.
  const hostileLines = [
    JSON.stringify({ t: 0, touches: [
      { id: 1, x: 1e308, y: 1e308, state: 999999999999 },
      { id: 2, x: 1e308, y: 1e308, state: 4 },
      { id: 3, x: 1e308, y: 1e308, state: 4 },
    ] }),
    JSON.stringify({ wait_ms: true }),
    JSON.stringify({ t: true, touches: [] }),
    JSON.stringify({ t: 0.005, touches: Array.from({ length: 40 }, (_, i) => ({ id: i + 1, x: 0.5, y: 0.5, state: 4 })) }),
    '{"t":0.006,"pad":"' + 'a'.repeat(70_000) + '"}',
    // Valid 3-finger gesture afterwards must still work cleanly!
    JSON.stringify({ t: 0.01, touches: [{ id: 1, x: 0.3, y: 0.5 }, { id: 2, x: 0.35, y: 0.5 }, { id: 3, x: 0.4, y: 0.5 }] }),
    JSON.stringify({ t: 0.02, touches: [{ id: 1, x: 0.3, y: 0.6 }, { id: 2, x: 0.35, y: 0.6 }, { id: 3, x: 0.4, y: 0.6 }] }),
    JSON.stringify({ t: 0.03, touches: [] }),
  ]
  const sim = spawnSync(bin, ['--simulate'], { input: hostileLines.join('\n') + '\n', encoding: 'utf8', timeout: 4000 })
  assert.equal(sim.status, 0, `must exit 0 without SIGABRT/SIGILL (status=${sim.status}, signal=${sim.signal}, stderr=${sim.stderr})`)
  const events = sim.stdout.trim().split('\n').map(l => JSON.parse(l))
  assert.ok(events.some(e => e.event === 'error' && e.reason === 'bad-frame'), 'hostile frames emit bad-frame error')
  const gesture = events.filter(e => ['start', 'move', 'end'].includes(e.event))
  assert.deepEqual(gesture.map(e => e.event), ['start', 'move', 'end'])
  assert.equal(gesture[1].dx, 0)
  assert.equal(gesture[1].dy, -100)
})
