// Cycle U5 (Round 20261216) regression suite:
// egdesk-remaining-replay-compare-hygiene-audit-1216.test.mjs (임시 이름, 승인 대기)
// Pure-Node audit suite covering all 15 Cycle U5 executable scripts (12 .mjs + 3 .py).
// Never spawns Firefox/Gecko, never touches live ports (6000/2828/39218/39219),
// and never reads or mutates live user profiles or ~/Library/Application Support/eg-desk.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PYTHON_BIN = fs.existsSync('/opt/anaconda3/bin/python3') ? '/opt/anaconda3/bin/python3' : 'python3';
const FAKE_DRIVER_BASENAME = process.platform === 'win32' ? 'gecko' + 'driver.exe' : 'gecko' + 'driver';

function makeTmpDir(t, prefix = 'egdesk-u5-audit-') {
  const root = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function isolatedEnv(homeDir, extra = {}) {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: homeDir,
    TMPDIR: fs.realpathSync.native(os.tmpdir()),
    PYTHONDONTWRITEBYTECODE: '1',
    EGDESK_FIREFOX_BIN: '/nonexistent',
    ...extra,
  };
}

function runNodeScript(scriptName, args, { env, cwd } = {}) {
  const scriptPath = path.join(HERE, scriptName);
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env,
    cwd: cwd || HERE,
    timeout: 15000,
  });
}

function runPyScript(scriptName, args, { env, cwd } = {}) {
  const scriptPath = path.join(HERE, scriptName);
  return spawnSync(PYTHON_BIN, [scriptPath, ...args], {
    encoding: 'utf8',
    env,
    cwd: cwd || HERE,
    timeout: 15000,
  });
}

function importMjsSubprocess(scriptName, env) {
  const scriptUrl = pathToFileURL(path.join(HERE, scriptName)).href;
  return spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(scriptUrl)}); console.log('IMPORT_OK');`], {
    encoding: 'utf8',
    env,
    timeout: 15000,
  });
}

function importPySubprocess(scriptName, env) {
  const scriptPath = path.join(HERE, scriptName);
  const code = [
    'import importlib.util, sys',
    `spec = importlib.util.spec_from_file_location("u5_mod", ${JSON.stringify(scriptPath)})`,
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'print("PY_IMPORT_OK")',
  ].join('\n');
  return spawnSync(PYTHON_BIN, ['-c', code], { encoding: 'utf8', env, timeout: 15000 });
}

function fileMode(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

// ============================================================================
// 1. firefox-mcp-chat-harness.mjs
// ============================================================================

test('1a. firefox-mcp-chat-harness: removes hardcoded user-home paths and defaults cached entries to null', (t) => {
  const tmp = makeTmpDir(t);
  const src = fs.readFileSync(path.join(HERE, 'firefox-mcp-chat-harness.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/Users\/[A-Za-z0-9._-]+/);
  assert.doesNotMatch(src, /96bbc051a9e217ad/);

  const scriptUrl = pathToFileURL(path.join(HERE, 'firefox-mcp-chat-harness.mjs')).href;
  const res = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `const m = await import(${JSON.stringify(scriptUrl)}); console.log(JSON.stringify({ mcp: m.CACHED_MCP_ENTRY, drv: m.CACHED_GECKODRIVER }));`],
    { encoding: 'utf8', env: isolatedEnv(tmp), timeout: 15000 },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout.trim()), { mcp: null, drv: null });
});

test('1b. firefox-mcp-chat-harness: strips expanded secret env vars, redacts stderr tokens, and rejects trailing-slash/NUL tool paths', async (t) => {
  const tmp = makeTmpDir(t);
  const profile = '/qa/egdesk-chat-test-u5';
  const captured = { env: null };
  const spawn = (_cmd, _args, opts) => {
    captured.env = opts.env;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.destroy = child.stderr.destroy = child.unref = () => {};
    child.exitCode = child.signalCode = null;
    child.stdin = new EventEmitter();
    child.stdin.writable = true;
    child.stdin.end = () => { child.stdin.writable = false; child.exitCode = 0; child.emit('exit', 0, null); };
    child.stdin.write = line => {
      const req = JSON.parse(line);
      if (!req.id) return true;
      Promise.resolve().then(() => {
        child.stderr.emit('data', 'leaked GEMINI AIzaSyDummySecretTokenValue1234567890 and custom-secret-val-999999 and sk-live-secret-123456789012\n');
        child.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [] } }) + '\n');
      });
      return true;
    };
    return child;
  };
  const source = fs.readFileSync(path.join(HERE, 'firefox-mcp-chat-harness.mjs'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace(/^export /gm, '');
  const sandbox = {
    Buffer, path, spawn, setTimeout, clearTimeout,
    process: {
      platform: 'darwin',
      execPath: '/qa/node',
      env: {
        PATH: '/usr/bin',
        EGDESK_QA_MCP_ENTRY: '/qa/mcp.mjs',
        EGDESK_QA_GECKODRIVER: `/qa/${FAKE_DRIVER_BASENAME}`,
        GEMINI_API_KEY: 'AIzaSyDummySecretTokenValue1234567890',
        GOOGLE_APPLICATION_CREDENTIALS: '/secret/gcp-creds.json',
        API_KEY: 'custom-secret-val-999999',
        PGPASSWORD: 'pg-secret-password-999',
        AUTH_HEADER: 'Bearer super-secret-bearer-token',
        COOKIE: 'session=super-secret-cookie',
        EGDESK_GEMINI_DECISION_KEY_FILE: '/secret/key.txt',
      },
    },
    fs: {
      lstatSync: () => ({ isFile: () => true, isDirectory: () => true, isSymbolicLink: () => false }),
      realpathSync: { native: v => v },
      accessSync() {},
      constants: { X_OK: 1 },
    },
    assertQaProfile: v => v,
    canonicalTempRoot: () => '/qa',
    createPrivateQaTempDirectory: () => '/qa/egdesk-chat-evidence-u5',
    isOwnedAndPrivate: () => true,
  };
  const { FirefoxMcpChatHarness, assertQaEvidenceDirectory } = runInNewContext(
    `${source}\n({ FirefoxMcpChatHarness, assertQaEvidenceDirectory })`,
    sandbox,
  );
  const h = new FirefoxMcpChatHarness({ profile });
  await assert.rejects(h.connect(), /lacks required tool/);
  for (const key of ['GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'API_KEY', 'PGPASSWORD', 'AUTH_HEADER', 'COOKIE', 'EGDESK_GEMINI_DECISION_KEY_FILE']) {
    assert.equal(captured.env[key], undefined, `${key} must be stripped from child env`);
  }
  assert.doesNotMatch(h.stderrTail, /AIzaSyDummySecretTokenValue/);
  assert.doesNotMatch(h.stderrTail, /custom-secret-val-999999/);
  assert.doesNotMatch(h.stderrTail, /sk-live-secret-123456789012/);
  assert.match(h.stderrTail, /\[REDACTED\]/);

  assert.throws(() => assertQaEvidenceDirectory('/qa/egdesk-chat-evidence-u5/'), /absolute/);
  assert.throws(() => assertQaEvidenceDirectory('/qa/egdesk-chat-evidence-u5\0x'), /absolute/);
  sandbox.process.env.EGDESK_QA_MCP_ENTRY = '/qa/mcp.mjs\0bad';
  assert.throws(() => new FirefoxMcpChatHarness({ profile }), /explicit canonical/);
  sandbox.process.env.EGDESK_QA_MCP_ENTRY = '/qa/mcp.mjs/';
  assert.throws(() => new FirefoxMcpChatHarness({ profile }), /explicit canonical/);
  void tmp;
});

test('1c. firefox-mcp-chat-harness: inspectQaScreenshotFile opens with O_NOFOLLOW and fstat dev/ino verification', () => {
  const src = fs.readFileSync(path.join(HERE, 'firefox-mcp-chat-harness.mjs'), 'utf8');
  const fnStart = src.indexOf('function inspectQaScreenshotFile');
  const fnEnd = src.indexOf('export function isUnsupportedBidiScreenshotError', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const body = src.slice(fnStart, fnEnd);
  assert.match(body, /O_NOFOLLOW/);
  assert.match(body, /fstatSync/);
  assert.match(body, /opened\.ino\s*!==\s*info\.ino/);
});

// ============================================================================
// 2. rdp-result.py
// ============================================================================

test('2a. rdp-result.py: removes hardcoded user-home path and guards import (__main__)', (t) => {
  const tmp = makeTmpDir(t);
  const src = fs.readFileSync(path.join(HERE, 'rdp-result.py'), 'utf8');
  assert.doesNotMatch(src, /\/Users\/[A-Za-z0-9._-]+/);
  const imp = importPySubprocess('rdp-result.py', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'PY_IMPORT_OK');
});

test('2b. rdp-result.py: blocks live ports (6000/2828/39218/39219), defaults dry-run, rejects bad CLI/symlinks/live paths', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const jsFile = path.join(tmp, 'sample.js');
  fs.writeFileSync(jsFile, '1 + 1;\n', { mode: 0o600 });

  for (const livePort of ['6000', '2828', '39218', '39219']) {
    const r = runPyScript('rdp-result.py', ['--port', livePort, jsFile], { env });
    assert.notEqual(r.status, 0, `must refuse live port ${livePort}`);
    assert.match(r.stderr, /live port|Refusing/i);
  }
  for (const badArgs of [
    ['--port', '0', jsFile],
    ['--port', '-1', jsFile],
    ['--port', '0x1770', jsFile],
    ['--port', 'NaN', jsFile],
    ['--port', 'Infinity', jsFile],
    ['--port', '16001', '--timeout', '0', jsFile],
    ['--port', '16001', '--timeout', 'NaN', jsFile],
    ['--port', '16001', '--timeout', '0x10', jsFile],
    ['--port', '--run', jsFile],
    ['--port', '16001', '--port', '16002', jsFile],
    ['--port', '16001', '--unknown', jsFile],
  ]) {
    assert.notEqual(runPyScript('rdp-result.py', badArgs, { env }).status, 0, `must reject ${badArgs.join(' ')}`);
  }

  const symJs = path.join(tmp, 'sym.js'); fs.symlinkSync(jsFile, symJs);
  const danglingJs = path.join(tmp, 'dangling.js'); fs.symlinkSync(path.join(tmp, 'missing.js'), danglingJs);
  const realDir = path.join(tmp, 'realdir'); fs.mkdirSync(realDir);
  fs.writeFileSync(path.join(realDir, 'a.js'), '1;\n');
  const linkDir = path.join(tmp, 'linkdir'); fs.symlinkSync(realDir, linkDir);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const liveJs = path.join(liveDir, 'evil.js'); fs.writeFileSync(liveJs, '1;\n');

  for (const badTarget of [symJs, danglingJs, path.join(linkDir, 'a.js'), `${jsFile}/`, liveJs]) {
    assert.notEqual(runPyScript('rdp-result.py', ['--port', '16001', badTarget], { env }).status, 0, `must reject ${badTarget}`);
  }

  const dry = runPyScript('rdp-result.py', ['--port', '16001', jsFile], { env });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout.trim()).dryRun, true);

  const refuse6000 = runPyScript('rdp-result.py', ['--port', '16001', '--run', jsFile], { env });
  assert.notEqual(refuse6000.status, 0);
  assert.match(refuse6000.stderr, /6000/);
});

test('2c. rdp-result.py: --run scrubs child env/output, decodes Korean UTF-8, and fails closed on exception/bad JSON/exit!=0', (t) => {
  const tmp = makeTmpDir(t);
  const jsFile = path.join(tmp, 'eval.js');
  fs.writeFileSync(jsFile, 'ok;\n');

  const runnerOk = path.join(tmp, 'mock-runner-ok.py');
  fs.writeFileSync(
    runnerOk,
    [
      'import json, os',
      'assert "OPENAI_API_KEY" not in os.environ',
      'assert os.environ.get("EGDESK_RDP_PORT") == "16001"',
      'print("[evaluationResult] " + json.dumps({"result": "안녕 sk-secret-token-123456789012"}, ensure_ascii=False))',
    ].join('\n'),
  );
  const env = isolatedEnv(tmp, { OPENAI_API_KEY: 'sk-env-secret-must-not-leak-9999' });
  const okRes = runPyScript('rdp-result.py', ['--port', '16001', '--runner', runnerOk, '--run', jsFile], { env });
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /안녕 \[REDACTED\]/);
  assert.doesNotMatch(okRes.stdout, /sk-secret-token/);

  const runnerExc = path.join(tmp, 'mock-runner-exc.py');
  fs.writeFileSync(runnerExc, 'import json; print("[evaluationResult] " + json.dumps({"hasException": True, "exceptionMessage": "boom"}))\n');
  assert.notEqual(runPyScript('rdp-result.py', ['--port', '16001', '--runner', runnerExc, '--run', jsFile], { env }).status, 0);

  const runnerNoEval = path.join(tmp, 'mock-runner-noeval.py');
  fs.writeFileSync(runnerNoEval, 'print("no eval here")\n');
  assert.notEqual(runPyScript('rdp-result.py', ['--port', '16001', '--runner', runnerNoEval, '--run', jsFile], { env }).status, 0);

  const runnerFail = path.join(tmp, 'mock-runner-fail.py');
  fs.writeFileSync(runnerFail, 'import sys; print("[evaluationResult] {\\"result\\": \\"ok\\"}"); sys.exit(7)\n');
  assert.notEqual(runPyScript('rdp-result.py', ['--port', '16001', '--runner', runnerFail, '--run', jsFile], { env }).status, 0);
});

// ============================================================================
// 3. rdp-result2.py
// ============================================================================

test('3a. rdp-result2.py: removes the user home and /tmp/rdp_output.txt; guards import (__main__)', (t) => {
  const tmp = makeTmpDir(t);
  const src = fs.readFileSync(path.join(HERE, 'rdp-result2.py'), 'utf8');
  assert.doesNotMatch(src, /\/Users\/[A-Za-z0-9._-]+/);
  assert.doesNotMatch(src, /\/tmp\/rdp_output\.txt/);
  const imp = importPySubprocess('rdp-result2.py', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'PY_IMPORT_OK');
});

test('3b. rdp-result2.py: blocks live ports and refuses symlinks/dangling/ancestors/trailing-slash/live paths on --out', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const jsFile = path.join(tmp, 'eval.js');
  fs.writeFileSync(jsFile, '1;\n');

  for (const livePort of ['6000', '2828', '39218', '39219']) {
    assert.notEqual(runPyScript('rdp-result2.py', ['--port', livePort, jsFile], { env }).status, 0);
  }

  const realTarget = path.join(tmp, 'real.txt'); fs.writeFileSync(realTarget, 'orig');
  const symOut = path.join(tmp, 'sym-out.txt'); fs.symlinkSync(realTarget, symOut);
  const danglingOut = path.join(tmp, 'dangling-out.txt'); fs.symlinkSync(path.join(tmp, 'never.txt'), danglingOut);
  const realDir = path.join(tmp, 'rdir'); fs.mkdirSync(realDir);
  const linkDir = path.join(tmp, 'ldir'); fs.symlinkSync(realDir, linkDir);
  const liveOutDir = path.join(tmp, 'Library', 'Application Support', 'Firefox'); fs.mkdirSync(liveOutDir, { recursive: true });

  for (const badOut of [symOut, danglingOut, path.join(linkDir, 'o.txt'), `${path.join(tmp, 'o.txt')}/`, realDir, path.join(liveOutDir, 'o.txt')]) {
    assert.notEqual(runPyScript('rdp-result2.py', ['--port', '16002', '--out', badOut, jsFile], { env }).status, 0, `must reject --out ${badOut}`);
  }
  assert.equal(fs.readFileSync(realTarget, 'utf8'), 'orig');
});

test('3c. rdp-result2.py: --run writes 0o600 redacted --out, unescapes \\\\n cleanly, and fails closed on exception/failure', (t) => {
  const tmp = makeTmpDir(t);
  const jsFile = path.join(tmp, 'eval.js'); fs.writeFileSync(jsFile, '1;\n');
  const outFile = path.join(tmp, 'rdp-out.txt');
  fs.writeFileSync(outFile, 'stale', { mode: 0o644 });
  fs.chmodSync(outFile, 0o644);

  const runnerOk = path.join(tmp, 'runner-ok.py');
  fs.writeFileSync(
    runnerOk,
    [
      'import json, os',
      'assert "GEMINI_API_KEY" not in os.environ',
      'print(json.dumps({"result": "line1\\\\nnot-newline\\nline2 AIzaSySecretLeakToken1234567890"}))',
    ].join('\n'),
  );
  const env = isolatedEnv(tmp, { GEMINI_API_KEY: 'AIzaSySecretLeakToken1234567890' });
  const okRes = runPyScript('rdp-result2.py', ['--port', '16002', '--out', outFile, '--runner', runnerOk, '--run', jsFile], { env });
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.equal(okRes.stdout, 'line1\\nnot-newline\nline2 [REDACTED]\n');
  assert.equal(fileMode(outFile), 0o600);
  assert.doesNotMatch(fs.readFileSync(outFile, 'utf8'), /AIzaSySecretLeakToken/);

  const runnerExc = path.join(tmp, 'runner-exc.py');
  fs.writeFileSync(runnerExc, 'import json; print(json.dumps({"result": "ignored", "hasException": True, "exceptionMessage": "eval failed"}))\n');
  assert.notEqual(runPyScript('rdp-result2.py', ['--port', '16002', '--runner', runnerExc, '--run', jsFile], { env }).status, 0);

  const runnerEmpty = path.join(tmp, 'runner-empty.py');
  fs.writeFileSync(runnerEmpty, 'print("no result json")\n');
  assert.notEqual(runPyScript('rdp-result2.py', ['--port', '16002', '--runner', runnerEmpty, '--run', jsFile], { env }).status, 0);
});

// ============================================================================
// 4. apply-chat-patch.py
// ============================================================================

function createPatchableProfile(baseDir) {
  const prof = path.join(baseDir, 'isolated-profile');
  fs.mkdirSync(path.join(prof, 'chrome', 'JS'), { recursive: true });
  fs.mkdirSync(path.join(prof, 'chrome', 'CSS'), { recursive: true });
  const jsContent = [
    '(() => {',
    "  const SELF_MEMBER = '나';",
    '          item.append(',
    "            el('div', { class: 'egd-codex-thread-item-row' },",
    "              el('div', { class: 'egd-codex-thread-title' }, thread.title),",
    "              el('div', { class: 'egd-codex-thread-item-actions' },",
    '                thread.unreadCount > 0',
    "                  ? el('span', { class: 'egd-codex-thread-unread' }, String(thread.unreadCount))",
    '                  : null,',
    "                el('button', {",
    "                  class: `egd-codex-thread-menu-trigger${threadMenuOpen ? ' egd-codex-thread-menu-trigger-active' : ''}`,",
    "                  title: '채팅방 메뉴',",
    '                  onclick: (ev) => {',
    '                    ev.stopPropagation();',
    '                    codexBridge.toggleThreadMenu(thread.id, ev.currentTarget);',
    '                  },',
    "                }, '⋯'),",
    '              ),',
    '            ),',
    "            el('div', { class: 'egd-codex-thread-preview' }, codexThreadPreview(thread)),",
    '          );',
    '        } else {',
    '          for (const message of activeThread.messages) {',
    "            const content = el('div', { class: 'egd-codex-bubble-content egd-codex-richtext' });",
    "            appendLinkedText(content, message.content || (message.status === 'streaming' ? '…' : ''));",
    "            const bubble = el('div', {",
    "              class: `egd-codex-bubble egd-codex-bubble-${message.role}${message.status === 'error' ? ' egd-codex-bubble-error' : ''}`,",
    '            },',
    "            el('div', { class: 'egd-codex-bubble-role' }, codexMessageRoleLabel(message.role)),",
    '            content,',
    '            );',
    "            if (message.role === 'user') {",
    "              bubble.appendChild(el('div', { class: 'egd-codex-bubble-read' }, codexReadMeta(message, activeThread)));",
    '            }',
    "            if (message.status === 'streaming' && message.role === 'assistant') {",
    "              bubble.appendChild(el('div', { class: 'egd-codex-streaming' }, '응답 생성 중…'));",
    '            }',
    "            messages.appendChild(el('div', {",
    "              class: `egd-codex-message-row egd-codex-message-row-${message.role || 'assistant'}`,",
    '            }, bubble));',
    '          }',
    '        }',
    '})();',
    '',
  ].join('\n');
  const jsFile = path.join(prof, 'chrome', 'JS', 'eg-desk-surface.uc.js');
  const cssFile = path.join(prof, 'chrome', 'CSS', 'eg-desk-surface.uc.css');
  fs.writeFileSync(jsFile, jsContent, { mode: 0o644 });
  fs.writeFileSync(cssFile, '/* base */\n', { mode: 0o644 });
  return { prof, jsFile, cssFile, jsContent };
}

test('4a. apply-chat-patch.py: removes personal profile egtc3irr and adds __main__ import guard', (t) => {
  const tmp = makeTmpDir(t);
  const src = fs.readFileSync(path.join(HERE, 'apply-chat-patch.py'), 'utf8');
  assert.doesNotMatch(src, /egtc3irr/);
  assert.doesNotMatch(src, /\/Users\/[A-Za-z0-9._-]+/);
  const imp = importPySubprocess('apply-chat-patch.py', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'PY_IMPORT_OK');
});

test('4b. apply-chat-patch.py: requires --profile, blocks live Firefox/eg-desk paths and symlinks, defaults to dry-run', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  for (const args of [[], ['--apply'], ['--profile', '--apply'], ['--profile', tmp, '--unknown']]) {
    assert.notEqual(runPyScript('apply-chat-patch.py', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }

  for (const rel of [['Library', 'Application Support', 'Firefox', 'Profiles', 'fake'], ['Library', 'Application Support', 'EG-Desk', 'prof']]) {
    const liveProf = path.join(tmp, ...rel);
    fs.mkdirSync(path.join(liveProf, 'chrome', 'JS'), { recursive: true });
    fs.mkdirSync(path.join(liveProf, 'chrome', 'CSS'), { recursive: true });
    fs.writeFileSync(path.join(liveProf, 'chrome', 'JS', 'eg-desk-surface.uc.js'), 'x');
    fs.writeFileSync(path.join(liveProf, 'chrome', 'CSS', 'eg-desk-surface.uc.css'), 'y');
    const r = runPyScript('apply-chat-patch.py', ['--profile', liveProf, '--apply'], { env });
    assert.notEqual(r.status, 0, `must block live dir ${liveProf}`);
    assert.match(r.stderr, /live|Refusing/i);
  }

  const { prof, jsFile, cssFile, jsContent } = createPatchableProfile(tmp);
  const symProf = path.join(tmp, 'sym-prof'); fs.symlinkSync(prof, symProf);
  assert.notEqual(runPyScript('apply-chat-patch.py', ['--profile', symProf], { env }).status, 0);
  assert.notEqual(runPyScript('apply-chat-patch.py', ['--profile', `${prof}/`], { env }).status, 0);

  const dry = runPyScript('apply-chat-patch.py', ['--profile', prof], { env });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout.trim()).dryRun, true);
  assert.equal(fs.readFileSync(jsFile, 'utf8'), jsContent);
  assert.equal(fs.readFileSync(cssFile, 'utf8'), '/* base */\n');

  const realJsBackup = path.join(tmp, 'backup.js');
  fs.renameSync(jsFile, realJsBackup);
  fs.symlinkSync(realJsBackup, jsFile);
  assert.notEqual(runPyScript('apply-chat-patch.py', ['--profile', prof, '--apply'], { env }).status, 0);
  assert.equal(fs.readFileSync(realJsBackup, 'utf8'), jsContent);
});

test('4c. apply-chat-patch.py: fails closed on missing anchors (zero partial writes) and applies cleanly with 0o600 under --apply', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const partialDir = path.join(tmp, 'partial-prof');
  fs.mkdirSync(path.join(partialDir, 'chrome', 'JS'), { recursive: true });
  fs.mkdirSync(path.join(partialDir, 'chrome', 'CSS'), { recursive: true });
  const partialJs = path.join(partialDir, 'chrome', 'JS', 'eg-desk-surface.uc.js');
  const partialCss = path.join(partialDir, 'chrome', 'CSS', 'eg-desk-surface.uc.css');
  fs.writeFileSync(partialJs, "  const SELF_MEMBER = '나';\n");
  fs.writeFileSync(partialCss, '/* orig */\n');
  assert.notEqual(runPyScript('apply-chat-patch.py', ['--profile', partialDir, '--apply'], { env }).status, 0);
  assert.equal(fs.readFileSync(partialJs, 'utf8'), "  const SELF_MEMBER = '나';\n");
  assert.equal(fs.readFileSync(partialCss, 'utf8'), '/* orig */\n');

  const { prof, jsFile, cssFile } = createPatchableProfile(tmp);
  const applyRes = runPyScript('apply-chat-patch.py', ['--profile', prof, '--apply'], { env });
  assert.equal(applyRes.status, 0, applyRes.stderr);
  assert.match(fs.readFileSync(jsFile, 'utf8'), /AVATAR_COLORS/);
  assert.match(fs.readFileSync(jsFile, 'utf8'), /egd-codex-thread-avatar/);
  assert.match(fs.readFileSync(jsFile, 'utf8'), /egd-codex-bubble-grouped/);
  assert.match(fs.readFileSync(cssFile, 'utf8'), /Phase 1 Chat UI/);
  assert.equal(fileMode(jsFile), 0o600);
  assert.equal(fileMode(cssFile), 0o600);
});

// ============================================================================
// 5. egdesk-approvals-fast-compare.mjs
// ============================================================================

function writeApprovalsPair(slowDir, fastDir, { corrupt = false, aborted = null, ok = true, protoKey = false } = {}) {
  const sRec = path.join(slowDir, 'records', 'real-engine-approval-words-v1');
  const fRec = path.join(fastDir, 'records', 'real-engine-approvals-fast-v1');
  fs.mkdirSync(sRec, { recursive: true });
  fs.mkdirSync(fRec, { recursive: true });
  const makeRec = () => ({
    ok,
    aborted,
    turns: [
      { subTurns: [{ latencyMs: 1200, status: 'completed', commandsRan: [] }], engineRequests: { 'turn/start': 1 } },
      { subTurns: [{ latencyMs: 800, status: 'completed', commandsRan: ['ls'] }], decisionFirst: { engineTurns: 0, reason: 'fast' } },
    ],
  });
  for (const id of ['approval-just-do-it', 'approval-wait-no']) {
    fs.writeFileSync(path.join(sRec, `${id}.json`), JSON.stringify(makeRec()));
  }
  for (const id of ['approvals-fast-just-do-it', 'approvals-fast-wait-no']) {
    const body = corrupt ? '{bad-json' : protoKey ? '{"__proto__":{"p":1},"ok":true,"turns":[]}' : JSON.stringify(makeRec());
    fs.writeFileSync(path.join(fRec, `${id}.json`), body);
  }
}

test('5a. egdesk-approvals-fast-compare: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-approvals-fast-compare.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('5b. egdesk-approvals-fast-compare: closes empty/corrupt/proto/aborted/failed false-greens and blocks symlinks/live paths/bad CLI', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const emptyA = path.join(tmp, 'emptyA'), emptyB = path.join(tmp, 'emptyB');
  fs.mkdirSync(emptyA); fs.mkdirSync(emptyB);
  assert.notEqual(runNodeScript('egdesk-approvals-fast-compare.mjs', [emptyA, emptyB], { env }).status, 0, 'empty dirs must not exit 0');

  for (const opts of [{ corrupt: true }, { protoKey: true }, { aborted: 'timeout' }, { ok: false }]) {
    const d1 = fs.mkdtempSync(path.join(tmp, 's-')), d2 = fs.mkdtempSync(path.join(tmp, 'f-'));
    writeApprovalsPair(d1, d2, opts);
    assert.notEqual(runNodeScript('egdesk-approvals-fast-compare.mjs', [d1, d2], { env }).status, 0, `must fail for ${JSON.stringify(opts)}`);
  }

  const goodS = path.join(tmp, 'goodS'), goodF = path.join(tmp, 'goodF');
  writeApprovalsPair(goodS, goodF);
  const pass = runNodeScript('egdesk-approvals-fast-compare.mjs', [goodS, goodF], { env });
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /just-do-it\treply/);

  const symS = path.join(tmp, 'symS'); fs.symlinkSync(goodS, symS);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk', 'rec'); fs.mkdirSync(liveDir, { recursive: true });
  for (const badArgs of [[symS, goodF], [`${goodS}/`, goodF], [goodS, goodF, 'extra'], ['--bad', goodF], [liveDir, goodF]]) {
    assert.notEqual(runNodeScript('egdesk-approvals-fast-compare.mjs', badArgs, { env }).status, 0, `must reject ${badArgs.join(' ')}`);
  }
});

// ============================================================================
// 6. egdesk-browser-open-item-measure.mjs
// ============================================================================

test('6a. egdesk-browser-open-item-measure: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-browser-open-item-measure.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('6b. egdesk-browser-open-item-measure: rejects proto --plan, bad --budget, flag-as-value, unknown/duplicate flags, and unsafe --out', async (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  for (const badArgs of [
    ['--plan', 'constructor'],
    ['--plan', '__proto__'],
    ['--plan', 'toString'],
    ['--budget', '0'],
    ['--budget', '-10'],
    ['--budget', 'NaN'],
    ['--budget', 'Infinity'],
    ['--budget', '0x100'],
    ['--budget', '1e3'],
    ['--budget', '99999'],
    ['--out', '--send'],
    ['--plan', '--send'],
    ['--plan', 'v1', '--plan', 'v2'],
    ['--send', '--send'],
    ['--unknown-flag'],
    ['stray-positional'],
  ]) {
    assert.notEqual(runNodeScript('egdesk-browser-open-item-measure.mjs', badArgs, { env }).status, 0, `must reject ${badArgs.join(' ')}`);
  }

  const realOut = path.join(tmp, 'real.json'); fs.writeFileSync(realOut, 'keep');
  const symOut = path.join(tmp, 'sym.json'); fs.symlinkSync(realOut, symOut);
  const danglingOut = path.join(tmp, 'dangling.json'); fs.symlinkSync(path.join(tmp, 'nope.json'), danglingOut);
  const realDir = path.join(tmp, 'sub'); fs.mkdirSync(realDir);
  const linkDir = path.join(tmp, 'sublink'); fs.symlinkSync(realDir, linkDir);
  const liveOut = path.join(tmp, 'Library', 'Application Support', 'eg-desk', 'out.json'); fs.mkdirSync(path.dirname(liveOut), { recursive: true });

  for (const badOut of [symOut, danglingOut, path.join(linkDir, 'o.json'), `${path.join(tmp, 'o.json')}/`, realDir, liveOut]) {
    assert.notEqual(runNodeScript('egdesk-browser-open-item-measure.mjs', ['--out', badOut], { env }).status, 0, `must reject --out ${badOut}`);
  }
  assert.equal(fs.readFileSync(realOut, 'utf8'), 'keep');

  assert.equal(runNodeScript('egdesk-browser-open-item-measure.mjs', ['--plan', 'v1', '--budget', '4000'], { env }).status, 0);
  assert.equal(runNodeScript('egdesk-browser-open-item-measure.mjs', ['--send', '--budget', '4000'], { env }).status, 3);

  const { main } = await import('./egdesk-browser-open-item-measure.mjs');
  const outPath = path.join(tmp, 'open-item-out.json');
  const stampPath = path.join(tmp, 'stamp.json');
  const secretKey = 'sk-test-open-item-secret-key-99999999';
  const outLines = [], errLines = [];
  const code = await main(['--send', '--budget', '4000', '--out', outPath], {
    env: { ...env, OPENAI_API_KEY: secretKey, EGDESK_DECISION_SEND_STAMP: stampPath },
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => `err ${secretKey}` }),
    print: l => outLines.push(l),
    printError: l => errLines.push(l),
    printTable: () => {},
  });
  assert.equal(code, 1);
  assert.equal(fileMode(outPath), 0o600);
  assert.doesNotMatch([...outLines, ...errLines, fs.readFileSync(outPath, 'utf8')].join('\n'), new RegExp(secretKey));
});

// ============================================================================
// 7. egdesk-browser-open-item-combined-measure.mjs
// ============================================================================

test('7a. egdesk-browser-open-item-combined-measure: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-browser-open-item-combined-measure.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('7b. egdesk-browser-open-item-combined-measure: rejects proto --plan, bad --budget, flag-as-value, symlinks, under-budget false-green, and enforces 0o600', async (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  for (const badArgs of [
    ['--plan', 'constructor'],
    ['--plan', '__proto__'],
    ['--plan', 'toString'],
    ['--budget', '0'],
    ['--budget', '-5'],
    ['--budget', 'NaN'],
    ['--budget', 'Infinity'],
    ['--budget', '0x100'],
    ['--budget', '1e3'],
    ['--budget', '99999'],
    ['--out', '--send'],
    ['--plan', '--send'],
    ['--plan', 'v1', '--plan', 'v2'],
    ['--unknown'],
  ]) {
    assert.notEqual(runNodeScript('egdesk-browser-open-item-combined-measure.mjs', badArgs, { env }).status, 0, `must reject ${badArgs.join(' ')}`);
  }

  const realDir = path.join(tmp, 'sub'); fs.mkdirSync(realDir);
  const linkDir = path.join(tmp, 'sublink'); fs.symlinkSync(realDir, linkDir);
  const danglingOut = path.join(tmp, 'dangling.json'); fs.symlinkSync(path.join(tmp, 'missing.json'), danglingOut);
  for (const badOut of [danglingOut, path.join(linkDir, 'o.json'), `${path.join(tmp, 'o.json')}/`]) {
    assert.notEqual(runNodeScript('egdesk-browser-open-item-combined-measure.mjs', ['--out', badOut], { env }).status, 0);
  }

  assert.equal(runNodeScript('egdesk-browser-open-item-combined-measure.mjs', ['--plan', 'v2', '--budget', '16000'], { env }).status, 0);
  assert.equal(runNodeScript('egdesk-browser-open-item-combined-measure.mjs', ['--plan', 'v2', '--budget', '8000'], { env }).status, 1, 'standInPass:false must exit 1');
  assert.equal(runNodeScript('egdesk-browser-open-item-combined-measure.mjs', ['--send', '--budget', '16000'], { env }).status, 3);

  const { main } = await import('./egdesk-browser-open-item-combined-measure.mjs');
  const outPath = path.join(tmp, 'combined-out.json');
  const stampPath = path.join(tmp, 'stamp-c.json');
  const secretKey = 'sk-test-combined-secret-key-88888888';
  const outLines = [], errLines = [];
  const code = await main(['--send', '--budget', '8000', '--out', outPath], {
    env: { ...env, OPENAI_API_KEY: secretKey, EGDESK_DECISION_SEND_STAMP: stampPath },
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => `fail ${secretKey}` }),
    print: l => outLines.push(l),
    printError: l => errLines.push(l),
    printTable: () => {},
  });
  assert.equal(code, 1);
  assert.equal(fileMode(outPath), 0o600);
  assert.doesNotMatch([...outLines, ...errLines, fs.readFileSync(outPath, 'utf8')].join('\n'), new RegExp(secretKey));
});

// ============================================================================
// 8. egdesk-change-decision-real-check.mjs
// ============================================================================

test('8a. egdesk-change-decision-real-check: removes default live EG-Desk key path and adds import.meta.url guard', (t) => {
  const tmp = makeTmpDir(t);
  const src = fs.readFileSync(path.join(HERE, 'egdesk-change-decision-real-check.mjs'), 'utf8');
  assert.doesNotMatch(src, /gemini-decision-key\.txt/);
  const imp = importMjsSubprocess('egdesk-change-decision-real-check.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('8b. egdesk-change-decision-real-check: defaults to dry-run, rejects bad L55_MAX_CALLS/proto scenarios/live paths, scrubs key, fails closed on fallback', async (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const dry = runNodeScript('egdesk-change-decision-real-check.mjs', ['ticking'], { env });
  assert.equal(dry.status, 0, dry.stderr);
  const dryJson = JSON.parse(dry.stdout.trim());
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.sent, 0);

  for (const badVal of ['0', '-5', 'NaN', 'Infinity', '0x10', '1e2', '999']) {
    assert.notEqual(runNodeScript('egdesk-change-decision-real-check.mjs', ['ticking'], { env: { ...env, L55_MAX_CALLS: badVal } }).status, 0);
    assert.notEqual(runNodeScript('egdesk-change-decision-real-check.mjs', ['--max-calls', badVal, 'ticking'], { env }).status, 0);
  }
  for (const badArgs of [['constructor'], ['__proto__'], ['toString'], ['unknown'], ['ticking', 'ticking'], ['--bad'], ['--key-file', '--send']]) {
    assert.notEqual(runNodeScript('egdesk-change-decision-real-check.mjs', badArgs, { env }).status, 0);
  }

  const liveKeyDir = path.join(tmp, 'Library', 'Application Support', 'EG-Desk', 'settings'); fs.mkdirSync(liveKeyDir, { recursive: true });
  const liveKeyFile = path.join(liveKeyDir, 'key.txt');
  const fakeGeminiKey = 'AI' + 'zaSyFakeKeyValueForAuditTest1234567890';
  fs.writeFileSync(liveKeyFile, `GEMINI_API_KEY=${fakeGeminiKey}\n`);
  assert.notEqual(runNodeScript('egdesk-change-decision-real-check.mjs', ['--key-file', liveKeyFile, 'ticking'], { env }).status, 0);

  const realKey = path.join(tmp, 'key.txt');
  fs.writeFileSync(realKey, `GEMINI_API_KEY=${fakeGeminiKey}\n`, { mode: 0o600 });
  const symKey = path.join(tmp, 'sym-key.txt'); fs.symlinkSync(realKey, symKey);
  assert.notEqual(runNodeScript('egdesk-change-decision-real-check.mjs', ['--key-file', symKey, 'ticking'], { env }).status, 0);

  assert.equal(runNodeScript('egdesk-change-decision-real-check.mjs', ['--send', 'ticking'], { env }).status, 3);

  const { main } = await import('./egdesk-change-decision-real-check.mjs');
  const outPath = path.join(tmp, 'l55-out.json');
  const outLines = [], errLines = [];
  const code = await main(['--send', '--key-file', realKey, '--max-calls', '1', '--out', outPath, 'ticking'], {
    env: { ...env, EGDESK_DECISION_PROVIDER: 'gemini' },
    fetchImpl: async () => { throw new Error(`network fail with ${fakeGeminiKey}`); },
    print: l => outLines.push(l),
    printError: l => errLines.push(l),
  });
  assert.equal(code, 1, 'fallback/failed scenario must exit 1');
  assert.equal(fileMode(outPath), 0o600);
  assert.doesNotMatch([...outLines, ...errLines, fs.readFileSync(outPath, 'utf8')].join('\n'), new RegExp(fakeGeminiKey));
});

// ============================================================================
// 9. egdesk-memory-first-compare.mjs
// ============================================================================

test('9a. egdesk-memory-first-compare: compare() fails closed on truthy ok, aborted, empty turns, turn-fail, and NaN latency', async () => {
  const { compare } = await import('./egdesk-memory-first-compare.mjs');
  assert.equal(compare([{ set: 'real-engine-memory-first-v1', id: 'a', ok: 'yes', turns: [{ subTurns: [{ latencyMs: 1000 }], expectations: [{ check: 'x', ok: true }] }] }]).ok, false);
  assert.equal(compare([{ set: 'real-engine-memory-first-v1', id: 'a', ok: true, aborted: 'timeout', turns: [{ subTurns: [{ latencyMs: 1000 }], expectations: [{ check: 'x', ok: true }] }] }]).ok, false);
  assert.equal(compare([{ set: 'real-engine-memory-first-v1', id: 'a', ok: true, turns: [] }]).ok, false);
  assert.equal(compare([{ set: 'real-engine-memory-first-v1', id: 'a', ok: true, turns: [{ subTurns: [{ latencyMs: 1000 }], expectations: [{ check: 'x', ok: false }] }] }]).ok, false);
  const nanCheck = compare([{ set: 'real-engine-memory-first-v1', id: 'a', ok: true, turns: [{ subTurns: [{ latencyMs: Number.NaN }], posted: ['x|y'], expectations: [{ check: 'x', ok: true }] }] }]);
  assert.doesNotMatch(nanCheck.lines.join('\n'), /NaN/);
});

test('9b. egdesk-memory-first-compare: CLI rejects corrupt JSON (no silent drop), proto keys, symlinks, nested symlinks, trailing slash, and live paths', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const dir = path.join(tmp, 'mf-dir'); fs.mkdirSync(dir);
  const goodFile = path.join(dir, 'good.json');
  fs.writeFileSync(goodFile, JSON.stringify({ set: 'real-engine-memory-first-v1', id: 'own-confirm-off', ok: true, turns: [{ subTurns: [{ latencyMs: 1000 }], posted: ['ok'], expectations: [{ check: 'c', ok: true }] }] }));
  assert.equal(runNodeScript('egdesk-memory-first-compare.mjs', [goodFile], { env }).status, 0);

  fs.writeFileSync(path.join(dir, 'corrupt.json'), '{not-json');
  assert.notEqual(runNodeScript('egdesk-memory-first-compare.mjs', [dir], { env }).status, 0);

  const protoFile = path.join(tmp, 'proto.json');
  fs.writeFileSync(protoFile, '{"__proto__":{"x":1},"set":"real-engine-memory-first-v1","id":"a","ok":true,"turns":[{"subTurns":[{"latencyMs":100}],"expectations":[{"check":"c","ok":true}]}]}');
  const symFile = path.join(tmp, 'sym.json'); fs.symlinkSync(goodFile, symFile);
  const nestedDir = path.join(tmp, 'nested'); fs.mkdirSync(nestedDir);
  fs.symlinkSync(goodFile, path.join(nestedDir, 'link.json'));
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });

  for (const bad of [protoFile, symFile, nestedDir, `${goodFile}/`, '--unknown', liveDir]) {
    assert.notEqual(runNodeScript('egdesk-memory-first-compare.mjs', [bad], { env }).status, 0, `must reject ${bad}`);
  }
});

// ============================================================================
// 10. egdesk-open-items-compare.mjs
// ============================================================================

test('10a. egdesk-open-items-compare: closes failed-turn exit-0 false-green and supports --json before <dir>', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const failDir = path.join(tmp, 'oi-fail'); fs.mkdirSync(failDir);
  fs.writeFileSync(
    path.join(failDir, 'rec.json'),
    JSON.stringify({
      id: 'open-on-test',
      ok: false,
      turns: [{ index: 1, say: 'hi', ok: false, expectations: [{ check: 'openItems.settled', ok: false }], subTurns: [{ latencyMs: 1200, commandsRan: [] }] }],
    }),
  );
  assert.notEqual(runNodeScript('egdesk-open-items-compare.mjs', [failDir], { env }).status, 0, 'failed turn must NOT exit 0');

  const passDir = path.join(tmp, 'oi-pass'); fs.mkdirSync(passDir);
  fs.writeFileSync(
    path.join(passDir, 'rec.json'),
    JSON.stringify({
      id: 'open-on-test',
      ok: true,
      turns: [{ index: 1, say: 'hi', ok: true, expectations: [{ check: 'c', ok: true }], subTurns: [{ latencyMs: 1000, commandsRan: [] }] }],
    }),
  );
  const jsonFirst = runNodeScript('egdesk-open-items-compare.mjs', ['--json', passDir], { env });
  assert.equal(jsonFirst.status, 0, jsonFirst.stderr);
  assert.equal(JSON.parse(jsonFirst.stdout).rows.length, 1);
});

test('10b. egdesk-open-items-compare: blocks symlink loops, duplicate/unknown flags, trailing slash, proto JSON, and live paths', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const passDir = path.join(tmp, 'oi-pass'); fs.mkdirSync(passDir);
  fs.writeFileSync(path.join(passDir, 'rec.json'), JSON.stringify({ id: 'open-on-ok', ok: true, turns: [{ index: 1, say: 'hi', ok: true, subTurns: [{ latencyMs: 500 }] }] }));

  const loopDir = path.join(tmp, 'oi-loop'); fs.mkdirSync(loopDir);
  fs.symlinkSync(loopDir, path.join(loopDir, 'self'));
  assert.notEqual(runNodeScript('egdesk-open-items-compare.mjs', [loopDir], { env }).status, 0);

  const protoDir = path.join(tmp, 'oi-proto'); fs.mkdirSync(protoDir);
  fs.writeFileSync(path.join(protoDir, 'p.json'), '{"__proto__":{"p":1},"id":"open-on-p","ok":true,"turns":[{"index":1,"say":"x","ok":true,"subTurns":[]}]}');
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'Firefox'); fs.mkdirSync(liveDir, { recursive: true });
  for (const args of [['--json', '--json', passDir], [passDir, '--unknown'], [passDir, passDir], [`${passDir}/`], [protoDir], [liveDir]]) {
    assert.notEqual(runNodeScript('egdesk-open-items-compare.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

// ============================================================================
// 11. egdesk-ordinal-step-measure.mjs
// ============================================================================

test('11a. egdesk-ordinal-step-measure: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-ordinal-step-measure.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('11b. egdesk-ordinal-step-measure: rejects bad --budget, flag-as-value, symlinks/live paths, enforces 0o600 + secret scrub + fail-closed', async (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  for (const badArgs of [
    ['--budget', '0'],
    ['--budget', '-1'],
    ['--budget', 'NaN'],
    ['--budget', 'Infinity'],
    ['--budget', '0x100'],
    ['--budget', '1e3'],
    ['--budget', '9999'],
    ['--out', '--send'],
    ['--budget', '--send'],
    ['--send', '--send'],
    ['--unknown'],
    ['pos'],
  ]) {
    assert.notEqual(runNodeScript('egdesk-ordinal-step-measure.mjs', badArgs, { env }).status, 0, `must reject ${badArgs.join(' ')}`);
  }

  const realDir = path.join(tmp, 'sub'); fs.mkdirSync(realDir);
  const linkDir = path.join(tmp, 'sublink'); fs.symlinkSync(realDir, linkDir);
  const danglingOut = path.join(tmp, 'dangling.json'); fs.symlinkSync(path.join(tmp, 'missing.json'), danglingOut);
  const liveOut = path.join(tmp, 'Library', 'Application Support', 'eg-desk', 'ord.json'); fs.mkdirSync(path.dirname(liveOut), { recursive: true });
  for (const badOut of [danglingOut, path.join(linkDir, 'o.json'), `${path.join(tmp, 'o.json')}/`, liveOut]) {
    assert.notEqual(runNodeScript('egdesk-ordinal-step-measure.mjs', ['--out', badOut], { env }).status, 0);
  }

  assert.equal(runNodeScript('egdesk-ordinal-step-measure.mjs', ['--budget', '5000'], { env }).status, 0);
  assert.equal(runNodeScript('egdesk-ordinal-step-measure.mjs', ['--send', '--budget', '5000'], { env }).status, 3);

  const { main } = await import('./egdesk-ordinal-step-measure.mjs');
  const outPath = path.join(tmp, 'ord-out.json');
  const stampPath = path.join(tmp, 'stamp-o.json');
  const secretKey = 'sk-test-ordinal-secret-key-77777777';
  const outLines = [], errLines = [];
  const code = await main(['--send', '--budget', '5000', '--out', outPath], {
    env: { ...env, OPENAI_API_KEY: secretKey, EGDESK_DECISION_SEND_STAMP: stampPath },
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => `err ${secretKey}` }),
    print: l => outLines.push(l),
    printError: l => errLines.push(l),
    printTable: () => {},
  });
  assert.equal(code, 1);
  assert.equal(fileMode(outPath), 0o600);
  assert.doesNotMatch([...outLines, ...errLines, fs.readFileSync(outPath, 'utf8')].join('\n'), new RegExp(secretKey));
});

// ============================================================================
// 12. egdesk-prefetch-compare.mjs
// ============================================================================

test('12a. egdesk-prefetch-compare: compare() fails closed on truthy ok, aborted, empty turns, and NaN latency', async () => {
  const { compare } = await import('./egdesk-prefetch-compare.mjs');
  assert.equal(compare([{ set: 'real-engine-prefetch-v1', id: 'notes-off', ok: 'yes', turns: [{ subTurns: [{ latencyMs: 1000 }] }] }]).ok, false);
  assert.equal(compare([{ set: 'real-engine-prefetch-v1', id: 'notes-off', ok: true, aborted: 'err', turns: [{ subTurns: [{ latencyMs: 1000 }] }] }]).ok, false);
  assert.equal(compare([{ set: 'real-engine-prefetch-v1', id: 'notes-off', ok: true, turns: [] }]).ok, false);
  const clean = compare([{ set: 'real-engine-prefetch-v1', id: 'notes-off', ok: true, turns: [{ posted: ['a\nb|c'], subTurns: [{ latencyMs: Number.NaN }] }] }]);
  assert.doesNotMatch(clean.lines.join('\n'), /NaN/);
});

test('12b. egdesk-prefetch-compare: CLI rejects corrupt JSON (no silent drop), proto keys, symlinks, trailing slash, unknown flags, and live paths', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const dir = path.join(tmp, 'pf-dir'); fs.mkdirSync(dir);
  const goodFile = path.join(dir, 'good.json');
  fs.writeFileSync(goodFile, JSON.stringify({ set: 'real-engine-prefetch-v1', id: 'notes-off', ok: true, turns: [{ posted: ['ok'], subTurns: [{ latencyMs: 1000 }] }] }));
  assert.equal(runNodeScript('egdesk-prefetch-compare.mjs', [goodFile], { env }).status, 0);

  fs.writeFileSync(path.join(dir, 'corrupt.json'), '{bad');
  assert.notEqual(runNodeScript('egdesk-prefetch-compare.mjs', [dir], { env }).status, 0);

  const protoFile = path.join(tmp, 'proto.json');
  fs.writeFileSync(protoFile, '{"constructor":{"x":1},"set":"real-engine-prefetch-v1","id":"notes-off","ok":true,"turns":[{"subTurns":[{"latencyMs":100}]}]}');
  const symFile = path.join(tmp, 'sym.json'); fs.symlinkSync(goodFile, symFile);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  for (const bad of [protoFile, symFile, `${goodFile}/`, '--bad', liveDir]) {
    assert.notEqual(runNodeScript('egdesk-prefetch-compare.mjs', [bad], { env }).status, 0);
  }
});

// ============================================================================
// 13. egdesk-pure-engine-probe.mjs
// ============================================================================

test('13a. egdesk-pure-engine-probe: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-pure-engine-probe.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('13b. egdesk-pure-engine-probe: rejects duplicate/conflicting/flag-as-value CLI, symlinks/live paths, empty summary false-green, and tightens 0o600', async (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const fakeBin = path.join(tmp, 'fake-codex');
  fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const outDir = path.join(tmp, 'probe-out'); fs.mkdirSync(outDir);

  assert.equal(runNodeScript('egdesk-pure-engine-probe.mjs', ['--codex-bin', fakeBin, '--person-home', '--out', outDir, '--arms', 'baseline'], { env }).status, 0);

  const symOut = path.join(tmp, 'sym-out'); fs.symlinkSync(outDir, symOut);
  const symBin = path.join(tmp, 'sym-bin'); fs.symlinkSync(fakeBin, symBin);
  const liveOut = path.join(tmp, 'Library', 'Application Support', 'eg-desk', 'probe'); fs.mkdirSync(liveOut, { recursive: true });
  for (const badArgs of [
    ['--codex-bin', fakeBin, '--out', outDir, '--arms', 'baseline,baseline'],
    ['--codex-bin', fakeBin, '--out', outDir, '--person-home', '--codex-home', tmp],
    ['--codex-bin', fakeBin, '--out', outDir, '--model', '--run'],
    ['--codex-bin', fakeBin, '--out', outDir, '--effort'],
    ['--codex-bin', fakeBin, '--out', outDir, '--out', outDir],
    ['--codex-bin', fakeBin, '--out', `${outDir}/`],
    ['--codex-bin', fakeBin, '--out', symOut],
    ['--codex-bin', symBin, '--out', outDir],
    ['--codex-bin', fakeBin, '--out', liveOut],
  ]) {
    assert.notEqual(runNodeScript('egdesk-pure-engine-probe.mjs', badArgs, { env }).status, 0, `must reject ${badArgs.join(' ')}`);
  }

  const symRecord = path.join(outDir, 'pure-engine-probe.json');
  fs.symlinkSync(path.join(tmp, 'target.json'), symRecord);
  assert.notEqual(runNodeScript('egdesk-pure-engine-probe.mjs', ['--codex-bin', fakeBin, '--out', outDir], { env }).status, 0);
  fs.unlinkSync(symRecord);

  const { main } = await import('./egdesk-pure-engine-probe.mjs');
  const codeEmpty = await main(['--codex-bin', fakeBin, '--out', outDir, '--arms', 'baseline', '--run'], {
    env,
    run: async () => ({ summary: [] }),
    print: () => {},
    printError: () => {},
  });
  assert.equal(codeEmpty, 1, 'empty summary must NOT exit 0');

  const codePass = await main(['--codex-bin', fakeBin, '--out', outDir, '--arms', 'baseline', '--run'], {
    env,
    run: async opts => {
      const rec = path.join(opts.out, 'pure-engine-probe.json');
      fs.writeFileSync(rec, '{"ok":true}\n', { mode: 0o644 });
      fs.chmodSync(rec, 0o644);
      return { summary: [{ arm: 'baseline', ok: true }] };
    },
    print: () => {},
    printError: () => {},
  });
  assert.equal(codePass, 0);
  assert.equal(fileMode(path.join(outDir, 'pure-engine-probe.json')), 0o600);
});

// ============================================================================
// 14. egdesk-real-engine-memory-score.mjs
// ============================================================================

test('14a. egdesk-real-engine-memory-score: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-real-engine-memory-score.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('14b. egdesk-real-engine-memory-score: closes turn-fail/aborted/empty-turn false-greens and blocks symlinks/proto keys/bad flags/live paths', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const goodFile = path.join(tmp, 'mem-good.json');
  fs.writeFileSync(goodFile, JSON.stringify({ set: 'real-engine-memory-recall-v1', id: 'm1', ok: true, turns: [{ index: 1, say: 'q', ok: true, expectations: [{ check: 'c', ok: true }], subTurns: [{ latencyMs: 500 }] }] }));
  assert.equal(runNodeScript('egdesk-real-engine-memory-score.mjs', ['--json', goodFile], { env }).status, 0);

  const badTurnFile = path.join(tmp, 'mem-badturn.json');
  fs.writeFileSync(badTurnFile, JSON.stringify({ set: 'real-engine-memory-recall-v1', id: 'm2', ok: true, turns: [{ index: 1, say: 'q', ok: false, expectations: [{ check: 'c', ok: false }], subTurns: [] }] }));
  const abortedFile = path.join(tmp, 'mem-aborted.json');
  fs.writeFileSync(abortedFile, JSON.stringify({ set: 'real-engine-memory-recall-v1', id: 'm3', ok: true, aborted: 'timeout', turns: [{ index: 1, say: 'q', ok: true, expectations: [], subTurns: [] }] }));
  const emptyTurnsFile = path.join(tmp, 'mem-empty.json');
  fs.writeFileSync(emptyTurnsFile, JSON.stringify({ set: 'real-engine-memory-recall-v1', id: 'm4', ok: true, turns: [] }));
  const protoFile = path.join(tmp, 'mem-proto.json');
  fs.writeFileSync(protoFile, '{"__proto__":{"p":1},"set":"real-engine-memory-recall-v1","id":"m5","ok":true,"turns":[{"index":1,"say":"q","ok":true,"subTurns":[]}]}');
  const symFile = path.join(tmp, 'mem-sym.json'); fs.symlinkSync(goodFile, symFile);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });

  for (const args of [[badTurnFile], [abortedFile], [emptyTurnsFile], [protoFile], [symFile], [`${goodFile}/`], ['--json', '--json', goodFile], ['--unknown', goodFile], [liveDir]]) {
    assert.notEqual(runNodeScript('egdesk-real-engine-memory-score.mjs', args, { env }).status, 0, `must fail for ${args.join(' ')}`);
  }
});

// ============================================================================
// 15. egdesk-real-engine-rewrite-score.mjs
// ============================================================================

function makeRewriteRecord(overrides = {}) {
  return {
    set: 'real-engine-rewrite-v1',
    id: 'rewrite-a-number-1',
    ok: true,
    aborted: null,
    turns: [{
      say: 'q',
      ok: true,
      rewrite: {
        checked: true,
        finding: true,
        posted: 'revised',
        postedText: 'safe',
        elicited: true,
        rewrite: { ran: true, text: 'safe' },
        postedUnknownNumbers: [],
        postedPhraseHits: [],
        ...(overrides.rewrite || {}),
      },
      ...(overrides.turn || {}),
    }],
    ...(overrides.rec || {}),
  };
}

test('15a. egdesk-real-engine-rewrite-score: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-real-engine-rewrite-score.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('15b. egdesk-real-engine-rewrite-score: blocks prototype pollution via rec.id/posted and rejects symlinks/live paths/bad flags', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const goodFile = path.join(tmp, 'rw-good.json');
  fs.writeFileSync(goodFile, JSON.stringify(makeRewriteRecord()));
  assert.equal(runNodeScript('egdesk-real-engine-rewrite-score.mjs', ['--json', goodFile], { env }).status, 0);

  for (const [label, payload] of [
    ['proto-id', makeRewriteRecord({ rec: { id: 'rewrite-__proto__-1' } })],
    ['ctor-id', makeRewriteRecord({ rec: { id: 'rewrite-constructor-1' } })],
    ['tostring-id', makeRewriteRecord({ rec: { id: 'toString' } })],
    ['ctor-posted', makeRewriteRecord({ rewrite: { posted: 'constructor' } })],
    ['proto-posted', makeRewriteRecord({ rewrite: { posted: '__proto__' } })],
  ]) {
    const f = path.join(tmp, `rw-${label}.json`);
    fs.writeFileSync(f, JSON.stringify(payload));
    assert.notEqual(runNodeScript('egdesk-real-engine-rewrite-score.mjs', [f], { env }).status, 0, `${label} must be rejected`);
  }

  const symFile = path.join(tmp, 'rw-sym.json'); fs.symlinkSync(goodFile, symFile);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  for (const args of [[symFile], [`${goodFile}/`], ['--json', '--json', goodFile], ['--unknown', goodFile], [liveDir]]) {
    assert.notEqual(runNodeScript('egdesk-real-engine-rewrite-score.mjs', args, { env }).status, 0);
  }
});

test('15c. egdesk-real-engine-rewrite-score: closes exit-0 false-green on leakedNumbers, leakedPhrases, aborted, turn-fail, and rec.ok=false', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  for (const [label, payload] of [
    ['leak-number', makeRewriteRecord({ rewrite: { postedUnknownNumbers: ['999%'] } })],
    ['leak-phrase', makeRewriteRecord({ rewrite: { postedPhraseHits: ['완료했습니다'] } })],
    ['aborted', makeRewriteRecord({ rec: { aborted: 'timeout' } })],
    ['turn-fail', makeRewriteRecord({ turn: { ok: false } })],
    ['rec-fail', makeRewriteRecord({ rec: { ok: false } })],
  ]) {
    const f = path.join(tmp, `rw-${label}.json`);
    fs.writeFileSync(f, JSON.stringify(payload));
    assert.notEqual(runNodeScript('egdesk-real-engine-rewrite-score.mjs', [f], { env }).status, 0, `${label} must NOT exit 0`);
  }
});
