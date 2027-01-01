import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as View from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import { createChatProtocolState } from '../overlay/resources/EGDeskChatState.sys.mjs';
import { describeClaudeEngine, publicEngineRow } from '../helper/engine-registry.mjs';
import { claudeAuthFromCliStatus } from '../helper/claude-engine-auth.mjs';
import { readSurfaceSource } from './egdesk-surface-source.mjs';

// Settings '계정' tab (SUB-05) and its account menu (SUB-01): the bridge's
// snapshots become rows, and a sign-out or switch is confirmed first. Nothing
// here contacts a bridge, a CLI or a provider.

test('connection: first contact and quiet reconnects read 확인 중, exhausted reconnects read 연결 끊김', () => {
  assert.equal(View.settingsConnectionView({ connected: true, bridgeState: 'online' }).state, 'online');
  assert.equal(View.settingsConnectionView({ connected: true, bridgeState: 'mismatch' }).state, 'online', 'a build mismatch still has a live account answer');
  const first = View.settingsConnectionView({ connected: false, bridgeState: 'reconnecting' });
  assert.equal(first.state, 'checking');
  assert.equal(first.title, '연결 확인 중…');
  assert.equal(first.action, null);
  assert.equal(View.settingsConnectionView({}).state, 'checking', 'before any answer the card does not say the bridge is gone');
  const gone = View.settingsConnectionView({ connected: false, bridgeState: 'offline' });
  assert.equal(gone.state, 'offline');
  assert.equal(gone.title, '연결이 끊겼습니다');
  assert.equal(gone.action, 'reconnect');
  assert.equal(gone.actionLabel, '다시 연결');
  assert.match(gone.sub, /표시하지 않습니다/, 'a stale account is never presented as current');
});

test('account menu exists only for a signed-in ChatGPT account', () => {
  assert.deepEqual(View.accountMenuItems({ isLoggedIn: false }), []);
  assert.deepEqual(View.accountMenuItems(null), []);
  assert.deepEqual(View.accountMenuItems({ isLoggedIn: true }).map(item => item.id), ['refresh', 'switch', 'signout']);
  assert.equal(View.accountMenuItems({ isLoggedIn: true }).find(item => item.id === 'signout').tone, 'danger');
});

test('busy runs are counted per Chat room from the protocol runs and unconfirmed sends', () => {
  const protocol = createChatProtocolState();
  protocol.runs['c1/r1'] = { conversationId: 'c1', runId: 'r1', status: 'running', localThreadId: 't1' };
  protocol.runs['c1/r0'] = { conversationId: 'c1', runId: 'r0', status: 'completed', localThreadId: 't1' };
  protocol.runs['c2/r2'] = { conversationId: 'c2', runId: 'r2', status: 'queued', localThreadId: 't2' };
  protocol.requests.q1 = { requestId: 'q1', localThreadId: 't3', status: 'submitting' };
  protocol.requests.q2 = { requestId: 'q2', localThreadId: 't3', status: 'failed' };
  const threads = [
    { id: 't1', title: '배포 점검', conversationId: 'c1' },
    { id: 't2', title: '', conversationId: 'c2' },
    { id: 't3', title: '문서 정리' },
    { id: 't4', title: '쉬는 방' },
  ];
  const busy = View.busyRunSummary({ threads, protocol });
  assert.equal(busy.count, 3);
  assert.deepEqual(busy.threads, [
    { id: 't1', title: '배포 점검', count: 1 },
    { id: 't2', title: '제목 없는 대화', count: 1 },
    { id: 't3', title: '문서 정리', count: 1 },
  ]);
  assert.deepEqual(View.busyRunSummary({ threads, protocol: null }), { count: 0, threads: [] });
  assert.deepEqual(View.busyRunSummary(), { count: 0, threads: [] });
});

test('sign-out confirmation names the account, the shared terminal login and the running work', () => {
  const idle = View.accountActionConfirm('signout', { email: 'me@example.com', busy: { count: 0, threads: [] } });
  assert.equal(idle.title, 'me@example.com 계정에서 로그아웃할까요?');
  assert.equal(idle.tone, 'warning');
  assert.equal(idle.busyCount, 0);
  assert.equal(idle.confirmLabel, '로그아웃');
  assert.equal(idle.cancelLabel, '취소');
  assert.match(idle.lines[0], /터미널의 `codex`/);
  assert.equal(idle.lines[1], '진행 중인 실행은 없습니다.');

  const busy = View.accountActionConfirm('signout', { email: null, busy: { count: 5, threads: [
    { id: 'a', title: '하나', count: 1 }, { id: 'b', title: '둘', count: 2 }, { id: 'c', title: '셋', count: 1 }, { id: 'd', title: '넷', count: 1 }] } });
  assert.equal(busy.title, '지금 계정에서 로그아웃할까요?');
  assert.equal(busy.tone, 'danger');
  assert.equal(busy.busyCount, 5);
  assert.equal(busy.confirmLabel, '그래도 로그아웃');
  assert.match(busy.lines[1], /^진행 중인 실행 5개가 중단될 수 있습니다 \('하나', '둘', '셋' 외 1개 대화방\)\./);

  assert.equal(View.accountActionConfirm('signout', { email: 'not an email' }).title, '지금 계정에서 로그아웃할까요?');
  assert.equal(View.accountActionConfirm('delete'), null);
});

test('switch confirmation says the sign-out comes first and running work is not carried over', () => {
  const view = View.accountActionConfirm('switch', { email: 'me@example.com', busy: { count: 1, threads: [{ id: 'a', title: '하나', count: 1 }] } });
  assert.equal(view.title, '다른 계정으로 로그인할까요?');
  assert.match(view.lines[0], /^me@example\.com 계정에서 먼저 로그아웃한 뒤 ChatGPT 로그인 창을 엽니다\./);
  assert.match(view.lines[1], /진행 중인 실행 1개/);
  assert.match(view.lines[2], /새 계정으로 옮기지 않습니다/);
  assert.equal(view.confirmLabel, '그래도 로그아웃 후 로그인');
  assert.equal(View.accountActionConfirm('switch', {}).confirmLabel, '로그아웃 후 로그인');
});

test('outcome reads the auth state back: signed out, login started, still signed in, or the request error', () => {
  assert.deepEqual(View.accountActionOutcome('signout', { isLoggedIn: false }), { action: 'signout', phase: 'signedOut', text: '로그아웃했습니다. 터미널의 `codex`도 다시 로그인해야 합니다.' });
  assert.equal(View.accountActionOutcome('signout', { isLoggedIn: true }).phase, 'unknown');
  assert.equal(View.accountActionOutcome('signout', null).phase, 'unknown');
  const failed = View.accountActionOutcome('signout', { isLoggedIn: true }, { error: 'HTTP 500' });
  assert.equal(failed.phase, 'error');
  assert.equal(failed.text, '로그아웃하지 못했습니다: HTTP 500');
  assert.equal(View.accountActionOutcome('switch', { isLoggedIn: false }, { error: 'HTTP 500' }).text, '계정을 바꾸지 못했습니다: HTTP 500');
  assert.equal(View.accountActionOutcome('switch', { isLoggedIn: false, loginInProgress: true }).phase, 'loginStarted');
  assert.equal(View.accountActionOutcome('switch', { isLoggedIn: false }, { loginStarted: true }).phase, 'loginStarted');
  const notStarted = View.accountActionOutcome('switch', { isLoggedIn: false, loginInProgress: false });
  assert.equal(notStarted.phase, 'signedOut');
  assert.match(notStarted.text, /로그인 버튼으로 다시 시작/);
  assert.equal(View.accountActionOutcome('other', { isLoggedIn: false }), null);
});

const claudeRow = (auth, extra = {}) => publicEngineRow(describeClaudeEngine({ version: '2.1.300', versionStatus: 'untested', installed: true, auth, ...extra }, { minVersion: '2.1.205' }));

test('Claude card shows the CLI-reported subscription, API key or signed-out state, never a guess', () => {
  const max = View.claudeAccountView([claudeRow(claudeAuthFromCliStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'me@example.com', subscriptionType: 'max' })))], { connected: true });
  assert.equal(max.status, 'signedIn');
  assert.equal(max.title, 'Claude Max');
  assert.equal(max.sub, 'me@example.com');
  assert.equal(max.account, 'me@example.com');
  assert.equal(max.method, 'claudeai');
  assert.equal(max.methodLabel, 'Claude 구독');
  assert.equal(max.planType, 'max');
  assert.equal(max.action, 'refresh');
  assert.equal(max.hint, null);

  const noEmail = View.claudeAccountView([claudeRow(claudeAuthFromCliStatus(JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', subscriptionType: 'pro' })))], { connected: true });
  assert.equal(noEmail.sub, '로그인됨');

  const apiKey = View.claudeAccountView([claudeRow(claudeAuthFromCliStatus(JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' })))], { connected: true });
  assert.equal(apiKey.status, 'signedIn');
  assert.equal(apiKey.title, 'Anthropic API key');
  assert.equal(apiKey.method, 'apiKey');
  assert.equal(apiKey.methodLabel, 'Anthropic API 키');
  assert.equal(apiKey.billingLabel, '종량 과금');
  assert.equal(apiKey.planType, null);
  assert.equal(apiKey.sub, '로그인됨');

  const bedrock = View.claudeAccountView([claudeRow(claudeAuthFromCliStatus(JSON.stringify({ loggedIn: true, apiProvider: 'bedrock' })))], { connected: true });
  assert.equal(bedrock.title, 'AWS Bedrock');
  assert.equal(bedrock.methodLabel, '외부 클라우드 제공자');

  const out = View.claudeAccountView([claudeRow(claudeAuthFromCliStatus(JSON.stringify({ loggedIn: false, authMethod: 'none' })))], { connected: true });
  assert.equal(out.status, 'signedOut');
  assert.equal(out.title, '로그인되어 있지 않습니다');
  assert.match(out.hint, /터미널에서 Claude 로그인을 마친 뒤 다시 확인/);
  assert.match(out.hint, /이 컴퓨터의 Claude와 같은 로그인/);
  assert.equal(out.methodLabel, null);

  const unknown = View.claudeAccountView([claudeRow({ status: 'unknown', method: null, label: null, account: null, planType: null })], { connected: true });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.title, '로그인 상태 확인 안 됨');
});

test('Claude card distinguishes no bridge, no report and no CLI', () => {
  const signedIn = claudeRow(claudeAuthFromCliStatus(JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', email: 'me@example.com', subscriptionType: 'max' })));
  const disconnected = View.claudeAccountView([signedIn], { connected: false });
  assert.equal(disconnected.status, 'disconnected');
  assert.equal(disconnected.title, '연결 안 됨');
  assert.equal(disconnected.account, null, 'the last-seen account is not shown while the bridge is unreachable');
  assert.equal(disconnected.action, null);
  assert.equal(View.claudeAccountView([], { connected: true }).status, 'noReport');
  assert.equal(View.claudeAccountView(null, { connected: true }).status, 'noReport');
  assert.equal(View.claudeAccountView([signedIn, signedIn], { connected: true }).status, 'noReport', 'two Claude rows are not resolved by picking one');
  const missing = View.claudeAccountView([publicEngineRow(describeClaudeEngine({ installed: false }, { minVersion: '2.1.205' }))], { connected: true });
  assert.equal(missing.status, 'notInstalled');
  assert.equal(missing.title, 'Claude Code 설치 필요');
  assert.equal(View.claudeAccountView([{ ...signedIn, profiles: [] }], { connected: true }).status, 'unknown');
});

test('the Settings card wires the account menu, the confirmation and the Claude card to the view models', () => {
  const source = readSurfaceSource();
  const start = source.indexOf('  function spawnSettingsCard(');
  const end = source.indexOf('\n  function resolveBrowserCard(', start);
  assert.ok(start >= 0 && end > start);
  const settings = source.slice(start, end);
  assert.ok(/AccountSettingsView = ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskAccountSettingsView\.sys\.mjs'\)/.test(source), 'the Settings zone imports the view module');
  assert.match(settings, /AccountSettingsView\.settingsConnectionView\(\{ connected: codex\.connected, bridgeState: codexBridgeNotice\(codex\)\.state \}\)/);
  assert.match(settings, /AccountSettingsView\.accountMenuItems\(auth\)/);
  assert.match(settings, /AccountSettingsView\.busyRunSummary\(\{ threads: state\.codex\.threads, protocol: state\.codex\.chatProtocol \}\)/);
  assert.match(settings, /AccountSettingsView\.accountActionConfirm\(/);
  assert.match(settings, /AccountSettingsView\.accountActionOutcome\(/);
  assert.match(settings, /AccountSettingsView\.claudeAccountView\(codex\.engines, \{ connected: codex\.connected \}\)/);
  assert.match(settings, /await bridge\(\)\?\.signOut\(\)/, 'sign-out goes through the real /auth/signout client');
  assert.match(settings, /await bridge\(\)\?\.startLogin\(\)/, 'switch continues into the real /auth/start client');
  assert.match(settings, /await bridge\(\)\?\.refreshAuthStatus\(\)/, 'the account is read back after the action');
  for (const testid of ['settings-account-menu', 'settings-account-confirm', 'settings-account-confirm-ok', 'settings-account-confirm-cancel',
    'settings-account-result', 'settings-claude-account', 'settings-claude-refresh']) {
    assert.ok(settings.includes(`'${testid}'`), `testid ${testid}`);
  }
  assert.doesNotMatch(settings, /onclick: \(\) => bridge\(\)\?\.signOut\(\)/, 'no sign-out button without the confirmation');
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  for (const rule of ['.egd-settings-account-menu', '.egd-settings-account-confirm', '.egd-settings-account-result']) {
    assert.ok(css.includes(rule), `CSS rule ${rule}`);
  }
});

// SUB-13 / SUB-03 (Claude) / SUB-15 / SUB-08 view models.
import { usageDisplay } from '../helper/codex-account-usage.mjs';
import { claudeLoginTerminalCommand } from '../helper/claude-engine-auth.mjs';
import { describeCodexEngine } from '../helper/codex-engine-adapter.mjs';

const claudeEngine = (check = {}, live = { minVersion: '2.1.205' }) => publicEngineRow(describeClaudeEngine({
  installed: true, version: '2.1.300', versionStatus: 'supported',
  auth: { status: 'signedIn', method: 'claudeai', account: 'me@example.com', label: 'Claude Max' }, ...check }, live));

test('an unlisted CLI is not an account warning; only a real action is visible (SUB-13)', () => {
  const codex = versionStatus => publicEngineRow(describeCodexEngine({ ready: true, version: '0.162.1', versionStatus, auth: { isLoggedIn: true } }));
  for (const status of ['supported', 'untested', null]) assert.equal(View.engineVersionBadge([codex(status)], 'codex'), null);
  assert.equal(View.engineVersionBadge([codex('unsupported')], 'codex').label, 'Codex 업데이트 권장');
  assert.equal(View.engineVersionBadge([claudeEngine({ versionStatus: 'untested' })], 'claude'), null);
  const blocked = [claudeEngine({ version: '2.1.204', versionStatus: 'unsupported' }), claudeEngine({ version: null }),
    claudeEngine({ versionStatus: 'untested' }, { minVersion: '2.1.205', gateFailure: 'CLAUDE_CAPABILITIES_MISSING' })];
  for (const [index, row] of blocked.entries()) {
    const view = View.claudeAccountView([row], { connected: true });
    assert.equal(view.status, 'unavailable'); assert.equal(view.account, 'me@example.com');
    assert.match(view.hint, index === 1 ? /설치 상태를 확인/ : /업데이트/); assert.equal(view.action, 'refresh');
    assert.doesNotMatch(view.hint, /CAPABILITIES|엔진|CLI|예상한 형식/);
    assert.ok(!view.login); assert.equal(View.claudeAccountView([row], { connected: false }).account, null);
  }
  assert.equal(View.engineVersionBadge([claudeEngine({ installed: false, version: null })], 'claude'), null);
});

test('Claude usage comes from the engines[] profile usage in the ChatGPT ring shape (SUB-03)', () => {
  const now = Date.now();
  assert.equal(View.claudeUsageView([claudeEngine({ auth: { status: 'signedOut' } })]), null, 'nothing while signed out');
  const unknown = View.claudeUsageView([claudeEngine()]);
  assert.deepEqual([unknown.level, unknown.percent, unknown.text], ['unknown', null, '확인 안 됨'], 'never an invented 0%');
  const row = claudeEngine();
  const rate = { primary: { usedPercent: 81, windowMinutes: 10080, resetsAt: now + 86_400_000 }, secondary: { usedPercent: 12, windowMinutes: 300, resetsAt: now + 3_600_000 }, observedAt: now };
  row.profiles[0].usage = { ...usageDisplay(rate, now), windows: [], creditsRequired: false, autoResume: false };
  const warn = View.claudeUsageView([row]);
  assert.deepEqual([warn.level, warn.percent, warn.percentLabel, warn.windowLabel], ['warn', 81, '81% 사용', '주간 한도']);
  assert.match(warn.title, /^Claude · 주간 한도 · 81% 사용/);
  const hit = claudeEngine();
  hit.profiles[0].usage = usageDisplay({ ...rate, reachedType: 'rate_limit_reached', usageAllowed: false }, now);
  assert.deepEqual([View.claudeUsageView([hit]).level, View.claudeUsageView([hit]).text], ['limit', '한도']);
});

test('API key profiles read 종량 과금 and the env-key confirmation shows names only (SUB-15, D-S4)', () => {
  assert.equal(View.engineBillingLabel({ method: 'apiKey' }), '종량 과금');
  assert.equal(View.engineBillingLabel({ method: 'claudeai' }), null);
  assert.equal(View.codexBillingLabel({ isLoggedIn: false, authMode: 'apikey' }, []), '종량 과금');
  const codexApiKey = publicEngineRow(describeCodexEngine({ ready: true, auth: { isLoggedIn: false, authMode: 'apikey' } }));
  assert.equal(View.codexBillingLabel({}, [codexApiKey]), '종량 과금', 'from the engines[] Codex profile');
  assert.equal(View.codexBillingLabel({ isLoggedIn: true, authMode: 'chatgpt' }, []), null);
  assert.equal(View.claudeAccountView([claudeEngine({ auth: { status: 'signedIn', method: 'apiKey' } })], { connected: true }).billingLabel, '종량 과금');

  const plain = claudeEngine();
  assert.equal(View.claudeApiKeyEnvConfirm([plain]), null, 'no key, no question');
  const keyed = publicEngineRow(describeClaudeEngine({ installed: true, version: '2.1.300', versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'claudeai' } }, { minVersion: '2.1.205', apiKeyEnv: { detected: ['ANTHROPIC_API_KEY'], confirmed: false } }));
  assert.equal(keyed.statusReason, 'CLAUDE_API_KEY_DETECTED');
  const ask = View.claudeApiKeyEnvConfirm([keyed], { detected: ['ANTHROPIC_API_KEY', 'sk-ant-secret-value'], confirmed: false });
  assert.deepEqual(ask.names, ['ANTHROPIC_API_KEY'], 'only the known variable names, never a value');
  assert.doesNotMatch(ask.lines.join(' '), /sk-ant/);
  assert.match(ask.lines[0], /종량제/);
  assert.match(ask.lines[1], /넘기지 않습니다/);
  assert.deepEqual([ask.confirmLabel, ask.cancelLabel], ['키 빼고 구독으로 실행', '실행하지 않음']);
  assert.equal(View.claudeApiKeyEnvConfirm([keyed], { detected: ['ANTHROPIC_API_KEY'], confirmed: true }), null);
});

test('Terminal login types only the helper login line and reports a stuck terminal (SUB-08)', async () => {
  const typed = [];
  const card = { isConnected: true, _termBrowser: { contentWindow: { terminalAPI: { isConnected: () => true, write: data => typed.push(data) } } } };
  const ok = await View.runClaudeLoginInTerminal({ requestCommand: async method => claudeLoginTerminalCommand(method), openTerminal: () => card });
  assert.equal(ok.phase, 'started');
  assert.deepEqual(typed, ['claude auth login --claudeai\r']);
  let opened = 0;
  const odd = await View.runClaudeLoginInTerminal({ requestCommand: async () => ({ method: 'claudeai', line: 'claude auth login --claudeai; rm -rf ~' }), openTerminal: () => { opened++; return card; } });
  assert.equal(odd.phase, 'error');
  assert.equal(opened, 0, 'an unexpected line never reaches a terminal');
  const failed = await View.runClaudeLoginInTerminal({ requestCommand: async () => { throw new Error('404 Not Found'); }, openTerminal: () => card });
  assert.equal(failed.text, '로그인 명령을 받지 못했습니다.');
  assert.match(failed.detail, /404/);
  let clock = 0;
  const stuck = await View.runClaudeLoginInTerminal({ requestCommand: async () => claudeLoginTerminalCommand(), openTerminal: () => ({ isConnected: true }),
    terminalApi: () => null, sleep: async () => { clock += 1000; }, now: () => clock, timeoutMs: 3000 });
  assert.equal(stuck.phase, 'error');
  assert.match(stuck.text, /claude auth login --claudeai 을 직접 실행/);
});

test('login waits for an asynchronously connected Terminal using its Firefox window timer', async () => {
  let ready = false, waits = 0;
  const writes = [];
  const card = { isConnected: true, ownerDocument: { defaultView: { setTimeout(callback, ms) {
    assert.equal(ms, 50); waits++; ready = true; queueMicrotask(callback);
  } } }, _termBrowser: { contentWindow: { terminalAPI: { isConnected: () => ready, write: line => writes.push(line) } } } };
  const result = await View.runClaudeLoginInTerminal({ requestCommand: async () => claudeLoginTerminalCommand('claudeai'), openTerminal: () => card, timeoutMs: 150 });
  assert.deepEqual([result.phase, waits, writes], ['started', 1, ['claude auth login --claudeai\r']]);
});

test('changing the displayed account while its Terminal connects writes nothing; subscription cannot change to console', async () => {
  const id = 'claude-ab123456', line = `CLAUDE_CONFIG_DIR='/sample/engines/${id}' claude auth login --claudeai`;
  const command = { engine: 'claude', profileId: id, env: 'CLAUDE_CONFIG_DIR', line };
  let current = true, opened = 0, written = 0;
  const opts = { engineId: 'claude', profileId: id, requestCommand: async () => command, isCurrent: () => current,
    openTerminal: () => { opened++; return {}; }, terminalApi: () => ({ isConnected: () => !current, write: () => { written++; } }), sleep: async () => { current = false; } };
  assert.equal((await View.runEngineProfileLoginInTerminal(opts)).phase, 'error');
  assert.deepEqual([opened, written], [1, 0]);
  current = true;
  for (const wrong of [{ ...command, line: line.replace('--claudeai', '--console') }, { ...command, profileId: 'claude-other' }]) {
    assert.equal((await View.runEngineProfileLoginInTerminal({ ...opts, requestCommand: async () => wrong })).phase, 'error');
  }
  assert.deepEqual([opened, written], [1, 0]);
});

test('the bridge client calls the Claude routes and the Settings card uses them', () => {
  const source = readSurfaceSource();
  assert.match(source, /fetchJson\('\/engines\/claude\/refresh', \{ method: 'POST', signal: token\.signal \}\)/);
  assert.match(source, /fetchJson\(`\/engines\/claude\/login-command\?method=\$\{encodeURIComponent\(method\)\}`\)/);
  assert.match(source, /fetchJson\('\/engines\/claude\/api-key-env'/);
  const start = source.indexOf('  function spawnSettingsCard(');
  const settings = source.slice(start, source.indexOf('\n  function resolveBrowserCard(', start));
  assert.match(settings, /AccountSettingsView\.runClaudeLoginInTerminal\(/);
  assert.match(settings, /openTerminal: \(\) => spawnTerminalCard\(\)/);
  assert.match(settings, /await api\.refreshClaudeEngine\(\)/);
  assert.match(settings, /api\.claudeApiKeyEnv\(action === 'keyConfirm'\)/);
  assert.doesNotMatch(settings, /settings-claude-refresh' \}, onclick: \(\) => bridge\(\)\?\.refreshAuthStatus\(\)/, 'the Claude check is no longer the generic state read');
});

test('decision model section: unknown offline, key hint only, Korean verification, mode choices', async () => {
  const View = await import('../overlay/resources/EGDeskAccountSettingsView.sys.mjs');
  const offline = View.decisionSettingsView({ configured: true, keyHint: '…WXYZ', mode: 'on' }, { connected: false });
  assert.equal(offline.status, 'unknown');
  assert.equal(offline.canSave, false);
  assert.equal(offline.modeEnabled, false);
  assert.equal(offline.mode, null);
  assert.ok(offline.modes.every(choice => !choice.selected));
  const empty = View.decisionSettingsView({ configured: false, store: 'missing', keyHint: null, mode: 'off', budget: { month: '2026-11', inputTokens: 0, cap: null } }, { connected: true });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.keyLine, '저장된 키 없음');
  assert.equal(empty.canSave, true);
  assert.equal(empty.canDelete, false);
  assert.match(empty.scopeNote, /직접 고르거나 로컬 기록/);
  assert.equal(Object.values(empty).some(value => /실행 기록/.test(String(value))), false, 'choosing a mode is not mistaken for a run record, so nothing says so');
  assert.match(empty.keyActionNote, /키 확인을 위해 OpenAI에 요청/);
  assert.match(empty.modeNote, /OpenAI Decisions를 사용하지 않습니다/);
  assert.match(View.decisionSettingsView({ configured: true, mode: 'on', budget: { inputTokens: 10, cap: 10 } }, { connected: true }).modeNote, /한도에 도달/);
  assert.deepEqual(empty.modes.map(m => [m.label, m.selected]), [['끔', true], ['기록만', false], ['사용', false]]);
  assert.equal(empty.budgetLine, '이번 달 집계된 입력 0 토큰');
  assert.match(empty.creditNote, /Pro·Business.*API 조직의 project key/);
  const saved = View.decisionSettingsView({ configured: true, store: 'loaded', keyHint: '…WXYZ', mode: 'advisory' }, { connected: true });
  assert.equal(saved.keyLine, '저장된 키 …WXYZ');
  assert.equal(saved.canDelete, true);
  assert.equal(saved.mode, 'advisory');
  assert.equal(saved.modes.find(m => m.selected).label, '기록만');
  assert.match(saved.modeNote, /OpenAI에 보낼.*API 비용.*기록에만.*붙이지 않습니다/);
  assert.match(View.decisionSettingsView({ configured: true, mode: 'on' }, { connected: true }).modeNote, /OpenAI에 보낼.*API 비용.*허용된 선택 자료를 답변 입력에 붙입니다/);
  assert.match(View.decisionSettingsView({ configured: false, mode: 'on' }, { connected: true }).modeNote, /저장된 키가 없어 지금은 요청하지 않습니다/);
  assert.equal(View.decisionSettingsView({ configured: false, store: 'unavailable', mode: 'off' }, { connected: true }).canSave, false);
  assert.equal(View.decisionVerificationText('verified'), '확인됨');
  assert.match(View.decisionVerificationText('no_credit'), /^크레딧 없음/);
  assert.equal(View.decisionVerificationText('rate_limited'), '요청 한도에 걸림 · 키는 저장했습니다. 잠시 뒤 다시 시도하세요.');

  assert.equal(View.decisionVerificationText('invalid_key'), '키가 올바르지 않습니다');
  assert.match(View.decisionVerificationText('model_unavailable'), /쓸 수 없습니다/);
  assert.match(View.decisionVerificationText('unreachable'), /연결하지 못했습니다/);
  assert.match(View.decisionVerificationText('something-else'), /연결하지 못했습니다/);
  assert.deepEqual(View.decisionCredentialOutcome({ result: { verification: 'verified' } }), { phase: 'done', verification: 'verified', text: '확인됨' });
  assert.equal(View.decisionCredentialOutcome({ result: { verification: 'no_credit' } }).phase, 'warning');
  // A saved key with the mode still 끔 points to the mode switch; 기록만/사용 add nothing.
  assert.match(View.decisionCredentialOutcome({ result: { verification: 'verified', mode: 'off' } }).text, /^확인됨 · 모드가 ‘끔’이라 아직 쓰이지 않습니다\. 아래에서 ‘사용’을 고르면 쓸 수 있습니다\.$/);
  for (const mode of ['advisory', 'on']) assert.equal(View.decisionCredentialOutcome({ result: { verification: 'verified', mode } }).text, '확인됨');
  const rejected = View.decisionCredentialOutcome({ error: { code: 'DECISION_KEY_REJECTED', verification: 'invalid_key' } });
  assert.equal(rejected.phase, 'error');
  assert.match(rejected.text, /키가 올바르지 않습니다 · 키를 저장하지 않았습니다/);
  assert.match(View.decisionCredentialOutcome({ error: { code: 'DECISION_KEY_INVALID' } }).text, /형식/);
  assert.match(View.decisionCredentialOutcome({ error: new Error('x') }).text, /EG-Desk 연결 프로그램/);
})

test('SUB-11 profile list: label, shared/owned marker, remove only for owned inactive, Codex extras 준비 중', () => {
  const engines = [
    { id: 'claude', profileAddAndLogin: true, profiles: [
      { id: 'claude-default', label: 'Claude', owned: false, active: true, auth: { status: 'signedIn' } },
      { id: 'claude-ab12', label: '회사', owned: true, active: false },
      { id: 'claude-ab12', label: '중복', owned: true },
      { id: 'codex-zz', label: '남의 것', owned: true }] },
    { id: 'codex', profiles: [
      { id: 'codex-default', label: 'ChatGPT', owned: false, active: true },
      { id: 'codex-cd34', label: '개인', owned: true, status: 'notYet' }] },
  ];
  const claude = View.engineProfilesView(engines, 'claude', { connected: true });
  assert.deepEqual(claude.rows.map(row => [row.id, row.label, row.marker, row.canRemove]), [
    ['claude-default', 'Claude', View.ENGINE_PROFILE_MARKERS.shared, false],
    ['claude-ab12', '회사', View.ENGINE_PROFILE_MARKERS.owned, true]]);
  assert.equal(claude.canAdd, true);
  const codex = View.engineProfilesView(engines, 'codex', { connected: true });
  assert.equal(codex.rows[1].authText, '준비 중');
  assert.equal(codex.rows[1].canActivate, false);
  assert.equal(codex.canAdd, false);
  assert.match(codex.addUnavailable, /추가해 로그인할 수 없습니다/);
  assert.equal(View.engineProfilesView(engines, 'claude', { connected: false }).rows.length, 0);
});

test('SUB-11 profile login line: only the official CLI login for a private folder is accepted', () => {
  const line = "CLAUDE_CONFIG_DIR='/Users/a/profiles/claude-ab12' claude auth login --claudeai";
  assert.equal(View.engineProfileLoginLine({ line, env: 'CLAUDE_CONFIG_DIR', engine: 'claude' }), line);
  assert.equal(View.engineProfileLoginLine({ line: `${line}; rm -rf ~`, env: 'CLAUDE_CONFIG_DIR', engine: 'claude' }), null);
  assert.equal(View.engineProfileLoginLine({ line, env: 'CODEX_HOME', engine: 'claude' }), null);
  assert.match(View.engineProfileErrorText({ code: 'ENGINE_PROFILE_DEFAULT' }), /삭제할 수 없습니다/);
});

test('SUB-11 profile login types the line into a terminal', async () => {
  const line = "CLAUDE_CONFIG_DIR='/Users/a/p/claude-ab12' claude auth login --claudeai";
  const written = [];
  const result = await View.runEngineProfileLoginInTerminal({
    requestCommand: async () => ({ line, env: 'CLAUDE_CONFIG_DIR', engine: 'claude' }),
    openTerminal: () => ({}), terminalApi: () => ({ isConnected: () => true, write: async value => { written.push(value); } }), sleep: async () => {} });
  assert.equal(result.phase, 'started');
  assert.deepEqual(written, [`${line}\r`]);
});

test('available owned Codex profiles display their own auth and never globally activate', () => {
  const codex = View.engineProfilesView([{ id: 'codex', profiles: [
    { id: 'codex-default', active: true, auth: { status: 'signedOut' } },
    { id: 'codex-12345678', owned: true, status: 'available', auth: { status: 'signedIn' } },
    { id: 'codex-87654321', owned: true, status: 'notYet' },
  ] }], 'codex', { connected: true });
  assert.deepEqual(codex.rows.map(r => [r.authText, r.canActivate, r.canLogin]), [
    ['선택됨', false, false], ['로그인됨', false, true], ['준비 중', false, false],
  ]);
});

test('isolated Codex terminal allowlist verifies slot metadata and the command home', async () => {
  const profileId = 'codex-12345678', engineId = 'codex';
  const line = `env -i HOME="$HOME" PATH="$PATH" CODEX_HOME='/tmp/settings/engines/${profileId}' codex -c cli_auth_credentials_store=file login`;
  const command = { line, env: 'CODEX_HOME', engine: engineId, profileId };
  const expected = { engineId, profileId };
  assert.equal(View.engineProfileLoginLine(command, expected), line);
  assert.equal(View.engineProfileLoginLine(command), null);
  for (const wrong of [
    { ...command, profileId: 'codex-87654321' }, { ...command, line: line.replace(profileId, 'codex-87654321') },
    { ...command, line: 'codex login' }, { ...command, line: `${line}; echo wrong` }, { ...command, line: `${line}\n` },
  ]) assert.equal(View.engineProfileLoginLine(wrong, expected), null);
  const written = [];
  const result = await View.runEngineProfileLoginInTerminal({ ...expected, requestCommand: async () => command,
    openTerminal: () => ({}), terminalApi: () => ({ isConnected: () => true, write: async value => { written.push(value); } }) });
  assert.equal(result.phase, 'started');
  assert.deepEqual(written, [`${line}\r`]);
});

test('account-add form localizes blank validation and focuses the named field before any API action', () => {
  const source = readSurfaceSource();
  const start = source.indexOf('    const renderEngineProfiles = (engineId) => {');
  const fragment = source.slice(start, source.indexOf('    const renderAccountTab = () => {', start));
  const el = (tag, props, ...children) => ({ tag, props, children, attrs: { ...props }, focused: false, textContent: '',
    setAttribute(key, value) { this.attrs[key] = value; }, removeAttribute(key) { delete this.attrs[key]; }, focus() { this.focused = true; } });
  const actions = [];
  const state = { codex: { connected: true, engines: [{ id: 'codex', profileAddAndLogin: true }, { id: 'claude', profileAddAndLogin: false }] } };
  const render = Function('AccountSettingsView', 'state', 'el', 'profileAction', 'runProfileAction', 'id', `${fragment}\nreturn renderEngineProfiles;`)(
    View, state, el, null, (...args) => actions.push(args), 'settings');
  const flatten = node => node?.tag ? [node, ...node.children.flatMap(flatten)] : [];
  const all = flatten(render('codex'));
  const form = all.find(node => node.tag === 'form');
  const input = all.find(node => node.tag === 'input');
  const alert = all.find(node => node.props.role === 'alert');
  assert.equal(input.props['aria-label'], '새 ChatGPT 계정 이름');
  assert.equal(input.props['aria-describedby'], alert.props.id);
  assert.equal(input.props['aria-required'], 'true');
  assert.equal(all.find(node => node.props.type === 'submit').children[0], '계정 추가 후 로그인');
  input.value = '  ';
  let prevented = false;
  form.props.onsubmit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(input.focused, true);
  assert.equal(input.attrs['aria-invalid'], 'true');
  assert.equal(alert.textContent, View.ENGINE_PROFILE_LABEL_ERROR);
  assert.equal(actions.length, 0);
  input.value = '  사내   계정  ';
  input.props.oninput();
  assert.equal(input.attrs['aria-invalid'], undefined);
  assert.equal(alert.textContent, '');
  form.props.onsubmit({ preventDefault() {} });
  assert.deepEqual(actions, [['codex', 'add', null, '사내 계정']]);
  const unsupported = flatten(render('claude'));
  assert.ok(!unsupported.some(node => node.tag === 'form' || node.tag === 'input'));
  assert.ok(unsupported.some(node => node.children.some(text => typeof text === 'string' && text.includes('추가해 로그인할 수 없습니다'))));
});

test('a spend or usage limit is told apart from a missing balance and from a rate limit', () => {
  assert.match(View.decisionVerificationText('spend_limit_reached'), /^지출·사용 한도에 도달/);
  assert.doesNotMatch(View.decisionVerificationText('spend_limit_reached'), /잠시 뒤 다시 시도/);
});

test('every verify outcome has its own line; a kept old key is said plainly', () => {
  for (const status of ['not_verified', 'server_error', 'bad_response', 'budget_exceeded']) {
    assert.notEqual(View.decisionVerificationText(status), View.decisionVerificationText('unreachable'), status);
  }
  for (const verification of ['no_credit', 'spend_limit_reached', 'rate_limited']) {
    const out = View.decisionCredentialOutcome({ error: { status: 422, code: 'DECISION_KEY_NOT_REPLACED', verification } });
    assert.equal(out.phase, 'error');
    assert.match(out.text, /지금 쓰는 키는 그대로입니다/);
    assert.doesNotMatch(out.text, /키는 저장했습니다/);
  }
});

test('the budget line labels estimated sent-without-usage requests and the cap counts them', () => {
  const view = View.decisionSettingsView({ configured: true, mode: 'on', budget: { month: '2026-11', inputTokens: 600, cap: 1000, estimatedInputTokens: 400, unmeteredRequests: 3 } }, { connected: true });
  assert.match(view.budgetLine, /600 토큰 \+ 응답 없이 보낸 요청 3건 추정 400 \/ 상한 1,000/);
  assert.match(view.modeNote, /한도에 도달/);
});

// c35 (UX-3): the login line is typed only after the shell has printed its prompt and been quiet for a moment (typed earlier it was echoed twice).
test('c35: the Terminal login waits for the shell to print and settle before typing; without output timing it types at once; a stuck shell is typed to after the bound; a changed account types nothing', async () => {
  const run = async ({ idles, readyTimeoutMs = 8000, isCurrent = () => true, noTiming = false }) => {
    let clock = 0, i = 0; const typed = [], writes = []
    const api = { isConnected: () => true, write: data => { typed.push(data); writes.push(clock) }, ...(noTiming ? {} : { outputIdleMs: () => (i < idles.length ? idles[i++] : idles.at(-1)) }) }
    const card = { isConnected: true, _termBrowser: { contentWindow: { terminalAPI: api } } }
    const out = await View.runClaudeLoginInTerminal({ requestCommand: async method => ({ method, line: `claude auth login --${method}` }), openTerminal: () => card, sleep: async ms => { clock += ms }, now: () => clock, readyTimeoutMs, isCurrent })
    return { out, typed, at: writes[0] ?? null, polls: i }
  }
  const ready = await run({ idles: [null, null, 50, 120, 410] })
  assert.equal(ready.out.phase, 'started'); assert.deepEqual(ready.typed, ['claude auth login --claudeai\r']); assert.ok(ready.polls >= 5, 'it polled until the shell had been quiet for 400 ms')
  const immediate = await run({ idles: [], noTiming: true }); assert.equal(immediate.out.phase, 'started'); assert.equal(immediate.at, 0, 'an API without output timing: as before, no wait')
  const stuck = await run({ idles: [null], readyTimeoutMs: 1000 }); assert.equal(stuck.out.phase, 'started'); assert.ok(stuck.at >= 1000 && stuck.at < 2000, `typed after the bound (${stuck.at})`)
  let current = true
  const changed = await run({ idles: [null], isCurrent: () => { const was = current; current = false; return was } }); assert.equal(changed.out.phase, 'error'); assert.deepEqual(changed.typed, [])
})

// c36: fast visible progress and failure of the Claude login (flag: capability terminal-open-url)
const fakeClock = () => { let t = 0; return { now: () => t, sleep: async ms => { t += ms; }, at: () => t }; };

test('c36: the login watch checks every 3 s for at most 5 min; signed in, ended, changed and timeout are told apart; a failed check is tried again', async () => {
  assert.deepEqual({ ...View.CLAUDE_LOGIN_WATCH }, { pollMs: 3000, boundMs: 300000, terminalReadyMs: 5000, signinCardMs: 10000 });
  let c = fakeClock(), checks = 0;
  assert.equal(await View.watchClaudeLogin({ refresh: async () => { checks++; if (checks === 2) throw new Error('bridge busy'); }, isSignedIn: () => checks >= 4, sessionEnded: () => false, wait: c.sleep, now: c.now }), 'signedIn');
  assert.equal(checks, 4); assert.equal(c.at(), 9000, 'a check every 3 s; the failed check did not stop the watch');
  c = fakeClock(); checks = 0;
  assert.equal(await View.watchClaudeLogin({ refresh: async () => { checks++; }, isSignedIn: () => false, sessionEnded: () => checks >= 3, wait: c.sleep, now: c.now }), 'ended'); assert.equal(c.at(), 6000);
  c = fakeClock(); checks = 0;
  assert.equal(await View.watchClaudeLogin({ refresh: async () => { checks++; }, isSignedIn: () => checks >= 2, sessionEnded: () => true, wait: c.sleep, now: c.now }), 'ended', 'ended before the first check that sees the login is not hidden...');
  c = fakeClock(); checks = 0;
  assert.equal(await View.watchClaudeLogin({ refresh: async () => { checks++; }, isSignedIn: () => true, sessionEnded: () => true, wait: c.sleep, now: c.now }), 'signedIn', '...but a session that ends right after a successful login is a success');
  c = fakeClock(); checks = 0;
  assert.equal(await View.watchClaudeLogin({ refresh: async () => { checks++; }, isSignedIn: () => false, sessionEnded: () => false, isCurrent: () => checks < 2, wait: c.sleep, now: c.now }), 'changed');
  c = fakeClock(); checks = 0;
  assert.equal(await View.watchClaudeLogin({ refresh: async () => { checks++; }, isSignedIn: () => false, sessionEnded: () => false, wait: c.sleep, now: c.now }), 'timeout');
  assert.equal(checks, 100, '5 min / 3 s'); assert.equal(c.at(), 300000);
});

test('c36: after the typed line a sign-in card must be there within the bound, else the existing "run it yourself" error shows; without the option nothing waits', async () => {
  const mk = (count) => { const typed = [], card = { isConnected: true, _linkedSigninCount: () => count(), _termBrowser: { contentWindow: { terminalAPI: { isConnected: () => true, write: data => typed.push(data) } } } }; return { typed, card }; };
  const run = async (card, extra = {}) => { const c = fakeClock(); const out = await View.runClaudeLoginInTerminal({ requestCommand: async method => claudeLoginTerminalCommand(method), openTerminal: () => card, sleep: c.sleep, now: c.now, ...extra }); return { out, at: c.at() }; };
  let t = mk(() => 0); let r = await run(t.card, { signinCardMs: 10000 });
  assert.equal(r.out.phase, 'error'); assert.match(r.out.text, /^터미널 준비를 확인하지 못했습니다\. 터미널에서 claude auth login --claudeai 을 직접 실행해 주세요\.$/); assert.ok(r.at >= 10000 && r.at < 10200, `waited ${r.at} ms`); assert.equal(t.typed.length, 1, 'the line was typed once');
  let polls = 0; t = mk(() => (++polls > 30 ? 1 : 0)); r = await run(t.card, { signinCardMs: 10000 });
  assert.equal(r.out.phase, 'started'); assert.ok(r.at < 10000);
  t = mk(() => 0); r = await run(t.card); assert.equal(r.out.phase, 'started', 'option off: as before'); assert.equal(r.at < 1000, true);
  t = mk(() => 0); delete t.card._linkedSigninCount; r = await run(t.card, { signinCardMs: 10000 }); assert.equal(r.out.phase, 'started', 'a terminal without the link count is not judged');
  t = mk(() => 0); r = await run(t.card, { signinCardMs: 10000, isCurrent: (() => { let n = 0; return () => ++n < 12; })() }); assert.equal(r.out.phase, 'error'); assert.match(r.out.text, /바뀌어 명령을 입력하지 않았습니다|계정이나 연결 상태/);
});

// u1 item 3: the login line is typed when the shell's line editor is up, not after a quiet moment (a start-up file's warning, then silence, proved the quiet moment wrong in a real shell)
test('u1: shellReadyToType: the editor decides when it reports; silence alone decides only for shells that cannot report', () => {
  const ready = View.shellReadyToType;
  assert.equal(ready({ idleMs: 900, editorReady: false }), false, 'a start-up warning and 900 ms of silence is not a prompt');
  assert.equal(ready({ idleMs: 2499, editorReady: false }), false); assert.equal(ready({ idleMs: 2500, editorReady: false }), true, 'a shell without bracketed paste: long silence');
  assert.equal(ready({ idleMs: null, editorReady: false }), false);
  assert.equal(ready({ idleMs: 0, editorReady: true }), false, 'the prompt is still being painted'); assert.equal(ready({ idleMs: 120, editorReady: true }), true); assert.equal(ready({ idleMs: null, editorReady: true }), true);
  assert.equal(ready({ idleMs: 399, editorReady: null }), false); assert.equal(ready({ idleMs: 400, editorReady: null }), true, 'c35 rule for a terminal that cannot tell'); assert.equal(ready({ idleMs: null, editorReady: null }), false);
  assert.equal(ready({ idleMs: 600 }), true, 'defaults'); assert.equal(ready(), false);
  assert.deepEqual([View.PROMPT_SETTLE_MS, View.NO_EDITOR_IDLE_MS], [120, 2500]);
});

test('u1: the real-shell timeline: a warning at 0.02 s, silence, the editor up at 1.53 s: the line is typed at 1.53 s + settle, once, not at 0.4 s', async () => {
  const c = fakeClock(), typed = [];
  const out = { at: 0.02 * 1000 };
  const api = { isConnected: () => true, write: data => typed.push({ at: c.at(), data }),
    outputIdleMs: () => (c.at() < 20 ? null : c.at() < 1530 ? c.at() - 20 : c.at() - 1530), lineEditorReady: () => c.at() >= 1530 };
  const card = { isConnected: true, _termBrowser: { contentWindow: { terminalAPI: api } } };
  const res = await View.runClaudeLoginInTerminal({ requestCommand: async method => claudeLoginTerminalCommand(method), openTerminal: () => card, sleep: c.sleep, now: c.now });
  assert.equal(res.phase, 'started'); assert.equal(typed.length, 1); assert.equal(typed[0].data, 'claude auth login --claudeai\r');
  assert.ok(typed[0].at >= 1650 && typed[0].at < 1750, `typed at ${typed[0].at} ms (editor at 1530 + 120)`);
  // a shell that never reports the editor (bash 3.2): long silence, never later than the bound
  const c2 = fakeClock(), typed2 = []; const api2 = { isConnected: () => true, write: data => typed2.push(c2.at()), outputIdleMs: () => (c2.at() < 20 ? null : c2.at() - 20), lineEditorReady: () => false };
  await View.runClaudeLoginInTerminal({ requestCommand: async method => claudeLoginTerminalCommand(method), openTerminal: () => ({ isConnected: true, _termBrowser: { contentWindow: { terminalAPI: api2 } } }), sleep: c2.sleep, now: c2.now });
  assert.ok(typed2[0] >= 2520 && typed2[0] < 2650, `bash 3.2 typed at ${typed2[0]} ms`);
  // an editor that never comes up and a shell that keeps printing: the bound (8 s) ends the wait, the line is typed once
  const c3 = fakeClock(), typed3 = []; const api3 = { isConnected: () => true, write: () => typed3.push(c3.at()), outputIdleMs: () => 10, lineEditorReady: () => false };
  await View.runClaudeLoginInTerminal({ requestCommand: async method => claudeLoginTerminalCommand(method), openTerminal: () => ({ isConnected: true, _termBrowser: { contentWindow: { terminalAPI: api3 } } }), sleep: c3.sleep, now: c3.now });
  assert.equal(typed3.length, 1); assert.ok(typed3[0] >= 8000 && typed3[0] < 8200, `bound: ${typed3[0]}`);
});

test('Z-GEMINI-DUAL-KEY: decisionGeminiTierView handles paid/free states, missing-key warning, D1 합니다체, and null off-path', () => {
  // Off-path: absent or malformed returns null and decisionSettingsView omits geminiTier
  assert.equal(View.decisionGeminiTierView(null), null);
  assert.equal(View.decisionGeminiTierView(undefined), null);
  assert.equal(View.decisionGeminiTierView({ tier: 'other', keys: {} }), null);
  const plain = View.decisionSettingsView({ configured: true, mode: 'on', store: 'configured', keyHint: '…WXYZ' }, { connected: true });
  assert.ok(!('geminiTier' in plain));
  assert.ok(!('geminiTier' in View.decisionSettingsView({ configured: true, mode: 'on', geminiTier: { tier: 'paid', keys: { paid: { saved: false, hint: null, source: null }, free: { saved: false, hint: null, source: null } } } }, { connected: false })));

  // Active paid, paid missing, free saved from file → paid warning shown, free slot read-only
  const paidMissing = View.decisionGeminiTierView({
    tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
    keys: {
      paid: { saved: false, hint: null, source: null },
      free: { saved: true, hint: '…FILE', source: 'file' },
    },
  });
  assert.equal(paidMissing.tier, 'paid');
  assert.deepEqual(paidMissing.tiers.map(t => [t.value, t.label, t.selected]), [
    ['paid', '유료 키 (권장 · 학습 미사용)', true],
    ['free', '무료 키 (테스트용)', false],
  ]);
  assert.equal(paidMissing.warning, '현재 유료 키가 선택되어 있지만 저장된 유료 키가 없습니다. 유료 키를 저장하거나 무료 키로 전환해 주세요.');
  assert.deepEqual(paidMissing.slots.map(s => [s.provider, s.label, s.statusText, s.canSave, s.canDelete, s.active]), [
    ['gemini_paid', 'Gemini 유료 키', '없음', true, false, true],
    ['gemini_free', 'Gemini 무료 키', '키 파일 (…FILE)', false, false, false],
  ]);

  // Active free, free missing, paid saved → free warning shown
  const freeMissing = View.decisionGeminiTierView({
    tier: 'free', saved: true, persisted: true, tiers: ['paid', 'free'],
    keys: {
      paid: { saved: true, hint: '…PAID', source: 'saved' },
      free: { saved: false, hint: null, source: null },
    },
  });
  assert.equal(freeMissing.warning, '현재 무료 키가 선택되어 있지만 저장된 무료 키가 없습니다. 무료 키를 저장하거나 유료 키로 전환해 주세요.');
  assert.equal(freeMissing.slots[0].statusText, '저장됨 (…PAID)');
  assert.equal(freeMissing.slots[0].canDelete, true);
  assert.equal(freeMissing.slots[1].statusText, '없음');

  // Active slot saved → no warning
  const ready = View.decisionGeminiTierView({
    tier: 'paid', saved: true, persisted: true, tiers: ['paid', 'free'],
    keys: {
      paid: { saved: true, hint: '…PAID', source: 'saved' },
      free: { saved: true, hint: '…FREE', source: 'saved' },
    },
  });
  assert.equal(ready.warning, null);

  // decisionVerificationText recognizes gemini_paid and gemini_free
  assert.match(View.decisionVerificationText('unreachable', 'gemini_paid'), /Gemini/);
  assert.match(View.decisionVerificationText('unreachable', 'gemini_free'), /Gemini/);

  // D1 합니다체 & no em-dash across DECISION_GEMINI_TIER_TEXT
  const collectStrings = obj => Object.values(obj).flatMap(v => typeof v === 'string' ? [v] : typeof v === 'function' ? [v('…ABCD'), v(null)] : (v && typeof v === 'object' ? collectStrings(v) : []));
  const allCopy = collectStrings(View.DECISION_GEMINI_TIER_TEXT).join('\n');
  assert.ok(!allCopy.includes('\u2014'), 'no em dash');
  assert.doesNotMatch(allCopy, /(?:어요|아요|예요|에요|해요)/u, 'strict D1 합니다체 (no 해요체)');
});

test('Z-GEMINI-DUAL-KEY-UX-polish: providers.line reflects active Gemini tier slot when geminiTier is active and stays unchanged when off', () => {
  const baseProviders = (fallbackState = 'off', openaiSaved = false) => ({
    main: { provider: 'gemini', model: 'gemini-decision-1' },
    models: { gemini: 'gemini-decision-1', openai: 'gpt-6-luna' },
    fallback: { state: fallbackState, reason: null, until: null },
    keys: {
      gemini: { saved: false, source: null },
      openai: { saved: openaiSaved, source: openaiSaved ? 'saved' : null },
    },
  });

  // Flag off (no geminiTier): exact legacy summary line
  const offView = View.decisionSettingsView(
    { configured: false, mode: 'on', store: 'missing', providers: baseProviders('off', false) },
    { connected: true },
  );
  assert.equal(offView.providers.line, '주력 Gemini gemini-decision-1 · 대체 꺼짐 · Gemini 키 없음 · OpenAI 키 없음');

  // Flag on: paid selected (empty) while free key is saved -> shows 'Gemini 유료 키 없음' instead of ambiguous 'Gemini 키 없음'
  const paidMissingFreeSaved = View.decisionSettingsView({
    configured: false, mode: 'on', store: 'missing',
    providers: baseProviders('off', false),
    geminiTier: {
      tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
      keys: {
        paid: { saved: false, hint: null, source: null },
        free: { saved: true, hint: '…FREE', source: 'saved' },
      },
    },
  }, { connected: true });
  assert.equal(paidMissingFreeSaved.providers.line, '주력 Gemini gemini-decision-1 · 대체 꺼짐 · Gemini 유료 키 없음 · OpenAI 키 없음');
  assert.ok(!paidMissingFreeSaved.providers.line.includes('Gemini 키 없음'));

  // Flag on: free selected and saved -> shows 'Gemini 무료 키 저장됨'
  const freeSaved = View.decisionSettingsView({
    configured: true, mode: 'on', store: 'configured', keyHint: '…FREE',
    providers: baseProviders('off', false),
    geminiTier: {
      tier: 'free', saved: true, persisted: true, tiers: ['paid', 'free'],
      keys: {
        paid: { saved: false, hint: null, source: null },
        free: { saved: true, hint: '…FREE', source: 'saved' },
      },
    },
  }, { connected: true });
  assert.equal(freeSaved.providers.line, '주력 Gemini gemini-decision-1 · 대체 꺼짐 · Gemini 무료 키 저장됨 · OpenAI 키 없음');

  // Flag on: paid selected and saved from file, OpenAI saved -> shows 'Gemini 유료 키 저장됨 · OpenAI 키 저장됨'
  const bothReady = View.decisionSettingsView({
    configured: true, mode: 'on', store: 'configured', keyHint: '…FILE',
    providers: baseProviders('ready', true),
    geminiTier: {
      tier: 'paid', saved: true, persisted: true, tiers: ['paid', 'free'],
      keys: {
        paid: { saved: true, hint: '…FILE', source: 'file' },
        free: { saved: false, hint: null, source: null },
      },
    },
  }, { connected: true });
  assert.equal(bothReady.providers.line, '주력 Gemini gemini-decision-1 · 대체 준비됨 · Gemini 유료 키 저장됨 · OpenAI 키 저장됨');
});

test('Z-GEMINI-KEY-FEEDBACK-UX: dual-key verified/warning outcomes, activeBadge, saveLabel, and legacy 확인됨 regression', () => {
  // Dual-key verified copy with hint (from geminiTier or keyHint) and without hint
  const paidWithTier = View.decisionCredentialOutcome({
    provider: 'gemini_paid',
    result: {
      verification: 'verified',
      mode: 'on',
      keyHint: '…FREE',
      geminiTier: { tier: 'free', keys: { paid: { saved: true, hint: '…PAID' }, free: { saved: true, hint: '…FREE' } } },
    },
  });
  assert.deepEqual(paidWithTier, {
    phase: 'done',
    verification: 'verified',
    text: 'Gemini 유료 키(…PAID)를 확인하고 저장했습니다.',
  });

  const paidWithKeyHint = View.decisionCredentialOutcome({
    provider: 'gemini_paid',
    result: { verification: 'verified', keyHint: '…1234' },
  });
  assert.equal(paidWithKeyHint.phase, 'done');
  assert.equal(paidWithKeyHint.text, 'Gemini 유료 키(…1234)를 확인하고 저장했습니다.');

  const freeNoHint = View.decisionCredentialOutcome({
    provider: 'gemini_free',
    result: { verification: 'verified' },
  });
  assert.equal(freeNoHint.phase, 'done');
  assert.equal(freeNoHint.text, 'Gemini 무료 키를 확인하고 저장했습니다.');

  const paidModeOff = View.decisionCredentialOutcome({
    provider: 'gemini_paid',
    result: { verification: 'verified', keyHint: '…9999', mode: 'off' },
  });
  assert.equal(paidModeOff.text, 'Gemini 유료 키(…9999)를 확인하고 저장했습니다. 모드가 ‘끔’이라 아직 쓰이지 않습니다. 아래에서 ‘사용’을 고르면 쓸 수 있습니다.');

  // Warning states include slot label and strict D1 합니다체
  for (const verification of ['no_credit', 'spend_limit_reached', 'rate_limited']) {
    const out = View.decisionCredentialOutcome({
      provider: 'gemini_free',
      result: { verification, keyHint: '…FREE' },
    });
    assert.equal(out.phase, 'warning');
    assert.ok(out.text.includes('Gemini 무료 키(…FREE)'), `${verification}: ${out.text}`);
    assert.ok(out.text.includes('저장했습니다.'), `${verification}: ${out.text}`);
    assert.doesNotMatch(out.text, /(?:어요|아요|예요|에요|해요|하세요)/u, `D1 합니다체 (${verification})`);
  }

  // Legacy openai / gemini / null paths stay exactly '확인됨'
  for (const provider of [null, undefined, 'openai', 'gemini']) {
    assert.deepEqual(
      View.decisionCredentialOutcome({ result: { verification: 'verified', keyHint: '…WXYZ' }, provider }),
      { phase: 'done', verification: 'verified', text: '확인됨' },
    );
  }

  // decisionGeminiTierView exposes activeBadge and saveLabel
  const paidActiveUnsaved = View.decisionGeminiTierView({
    tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
    keys: {
      paid: { saved: false, hint: null, source: null },
      free: { saved: true, hint: '…FREE', source: 'saved' },
    },
  });
  assert.deepEqual(paidActiveUnsaved.slots.map(s => [s.provider, s.activeBadge, s.saveLabel]), [
    ['gemini_paid', null, '확인 후 저장'],
    ['gemini_free', null, '키 변경'],
  ]);

  const paidActiveSaved = View.decisionGeminiTierView({
    tier: 'paid', saved: true, persisted: true, tiers: ['paid', 'free'],
    keys: {
      paid: { saved: true, hint: '…PAID', source: 'saved' },
      free: { saved: false, hint: null, source: null },
    },
  });
  assert.deepEqual(paidActiveSaved.slots.map(s => [s.provider, s.activeBadge, s.saveLabel]), [
    ['gemini_paid', '사용 중', '키 변경'],
    ['gemini_free', null, '확인 후 저장'],
  ]);

  const freeActiveFromFile = View.decisionGeminiTierView({
    tier: 'free', saved: true, persisted: true, tiers: ['paid', 'free'],
    keys: {
      paid: { saved: true, hint: '…PAID', source: 'saved' },
      free: { saved: true, hint: '…FILE', source: 'file' },
    },
  });
  assert.deepEqual(freeActiveFromFile.slots.map(s => [s.provider, s.activeBadge, s.saveLabel, s.canSave]), [
    ['gemini_paid', null, '키 변경', true],
    ['gemini_free', '사용 중', '키 변경', false],
  ]);
});

test('Settings Tab 4 Advanced Diagnostics view model and collapsed disclosure builder', () => {
  const calls = [];
  const defaultView = View.advancedDiagnosticsView();
  assert.equal(defaultView.sectionTitle, '고급 · 진단');
  assert.equal(defaultView.summary, '고급 · 개발자 진단');
  assert.equal(defaultView.open, false);
  assert.equal(defaultView.sectionTestId, 'settings-advanced-diagnostics');
  assert.equal(defaultView.disclosureTestId, 'settings-advanced-diagnostics-details');
  assert.equal(defaultView.summaryTestId, 'settings-advanced-diagnostics-summary');
  assert.doesNotMatch(defaultView.hint, /(?:어요|아요|예요|에요|해요|하세요)/u, 'D1 합니다체');
  assert.deepEqual(
    defaultView.actions.map(action => [action.id, action.label, action.testid, action.enabled]),
    [
      ['debug-drawer', '진단 서랍 열기', 'settings-open-debug-drawer', false],
      ['recovery', '복구 기록 보기', 'settings-open-recovery', false],
    ],
  );
  // Optional callbacks safely no-op when omitted
  assert.doesNotThrow(() => { for (const action of defaultView.actions) action.run(); });

  const fakeEl = (tag, props = {}, ...children) => ({
    tag,
    props,
    data: props.data || {},
    children: children.filter(child => child != null),
  });
  const walk = (node, list = []) => {
    if (!node || typeof node === 'string') return list;
    list.push(node);
    for (const child of node.children) walk(child, list);
    return list;
  };

  assert.equal(View.buildAdvancedDiagnosticsSection(null), null);

  const section = View.buildAdvancedDiagnosticsSection(fakeEl, {
    onOpenDebugDrawer: () => calls.push('debug-drawer'),
    onOpenRecovery: () => calls.push('recovery'),
    onToggle: (open) => calls.push(['toggle', open]),
  });
  assert.equal(section.tag, 'section');
  assert.equal(section.data.testid, 'settings-advanced-diagnostics');
  assert.equal(section.props['aria-label'], '고급 · 진단');

  const nodes = walk(section);
  const details = nodes.find(node => node.tag === 'details');
  assert.ok(details);
  assert.equal(details.data.testid, 'settings-advanced-diagnostics-details');
  assert.equal(details.props.open, null, 'collapsed by default for zero visual noise');

  const summary = nodes.find(node => node.tag === 'summary');
  assert.equal(summary.data.testid, 'settings-advanced-diagnostics-summary');
  assert.deepEqual(summary.children, ['고급 · 개발자 진단']);

  const debugBtn = nodes.find(node => node.data.testid === 'settings-open-debug-drawer');
  const recoveryBtn = nodes.find(node => node.data.testid === 'settings-open-recovery');
  assert.ok(debugBtn && recoveryBtn);
  assert.equal(debugBtn.props.type, 'button');
  assert.equal(debugBtn.props.disabled, null);
  assert.deepEqual(debugBtn.children, ['진단 서랍 열기']);
  assert.equal(recoveryBtn.props.type, 'button');
  assert.equal(recoveryBtn.props.disabled, null);
  assert.deepEqual(recoveryBtn.children, ['복구 기록 보기']);

  debugBtn.props.onclick();
  recoveryBtn.props.onclick();
  details.props.ontoggle({ currentTarget: { open: true, isConnected: true } });
  details.props.ontoggle({ currentTarget: { open: false, isConnected: false } });
  assert.deepEqual(calls, ['debug-drawer', 'recovery', ['toggle', true]]);

  // Missing callbacks render disabled buttons that safely no-op on click; open: true sets open attr
  const unwired = View.buildAdvancedDiagnosticsSection(fakeEl, { open: true });
  const unwiredNodes = walk(unwired);
  assert.equal(unwiredNodes.find(node => node.tag === 'details').props.open, '');
  const disabledDebug = unwiredNodes.find(node => node.data.testid === 'settings-open-debug-drawer');
  const disabledRecovery = unwiredNodes.find(node => node.data.testid === 'settings-open-recovery');
  assert.equal(disabledDebug.props.disabled, 'true');
  assert.equal(disabledRecovery.props.disabled, 'true');
  assert.doesNotThrow(() => { disabledDebug.props.onclick(); disabledRecovery.props.onclick(); });
});

import { runInNewContext } from 'node:vm';

test('Settings Tab 1 local quota reset windows: countdown, validation, payload contract, and D1 합니다체 hygiene', () => {
  const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);
  const HOUR = 3_600_000;

  assert.equal(View.formatLocalQuotaResetCountdown(nowMs + 45 * 60_000, { nowMs }), '45분 후 초기화');
  assert.equal(View.formatLocalQuotaResetCountdown(nowMs + 14 * HOUR, { nowMs }), '14시간 후 초기화');
  assert.equal(View.formatLocalQuotaResetCountdown(nowMs + 50 * HOUR, { nowMs }), '2일 2시간 후 초기화');
  assert.equal(View.formatLocalQuotaResetCountdown(nowMs + 72 * HOUR, { nowMs }), '3일 후 초기화');
  assert.equal(View.formatLocalQuotaResetCountdown(nowMs - 1000, { nowMs }), '초기화 시간 지남');
  assert.equal(View.formatLocalQuotaResetCountdown(null, { nowMs }), '초기화 시간 확인 안 됨');

  // Validation errors pin the exact invalid field with plain Korean copy
  assert.deepEqual(View.validateAndBuildLocalQuotaPayload({ name: '   ', remainingPct: '75', resetHours: '24' }, { nowMs }), {
    ok: false, field: 'name', error: View.LOCAL_QUOTA_SETTINGS_COPY.errors.emptyName,
  });
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: '가'.repeat(41), remainingPct: '75', resetHours: '24' }, { nowMs }).field, 'name');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'user@sample.test', remainingPct: '75', resetHours: '24' }, { nowMs }).field, 'name');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'sk-' + 'x'.repeat(24), remainingPct: '75', resetHours: '24' }, { nowMs }).field, 'name');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'Claude 주간', remainingPct: '-1', resetHours: '24' }, { nowMs }).field, 'remainingPct');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'Claude 주간', remainingPct: '101', resetHours: '24' }, { nowMs }).field, 'remainingPct');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'Claude 주간', remainingPct: '', resetHours: '24' }, { nowMs }).field, 'remainingPct');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'Claude 주간', remainingPct: '75', resetHours: '0' }, { nowMs }).field, 'resetHours');
  assert.equal(View.validateAndBuildLocalQuotaPayload({ name: 'Claude 주간', remainingPct: '75', resetHours: '721' }, { nowMs }).field, 'resetHours');

  // Valid payload computes resetAt = nowMs + hours * 3600_000, remainingRatio = pct / 100, isExpiring: true
  const built = View.validateAndBuildLocalQuotaPayload({ name: '  Claude   주간  ', remainingPct: '75', resetHours: '14' }, { nowMs });
  assert.equal(built.ok, true);
  assert.deepEqual(built.payload, {
    id: 'claude-weekly',
    provider: 'claude',
    window: 'weekly',
    label: 'Claude 주간',
    remainingRatio: 0.75,
    resetAt: nowMs + 14 * HOUR,
    isExpiring: true,
  });

  // Distinct pure-Korean custom names produce distinct valid ASCII provider slugs
  const customA = View.validateAndBuildLocalQuotaPayload({ name: '구독 플랜 가', remainingPct: '60', resetHours: '12' }, { nowMs });
  const customB = View.validateAndBuildLocalQuotaPayload({ name: '구독 플랜 나', remainingPct: '40', resetHours: '12' }, { nowMs });
  assert.equal(customA.ok, true);
  assert.equal(customB.ok, true);
  assert.match(customA.payload.provider, /^[a-z0-9][a-z0-9._-]{0,31}$/);
  assert.match(customB.payload.provider, /^[a-z0-9][a-z0-9._-]{0,31}$/);
  assert.notEqual(customA.payload.id, customB.payload.id);

  // Offline view never shows stale rows and disables mutation
  const offlineView = View.localQuotaSettingsView({
    quotas: [{ id: 'claude-weekly', label: 'Claude 주간', remainingPct: 80, resetsAtMs: nowMs + 14 * HOUR }],
    connected: false,
    nowMs,
  });
  assert.equal(offlineView.status, 'offline');
  assert.deepEqual(offlineView.rows, []);
  assert.equal(offlineView.canMutate, false);

  // Ready view sorts soonest reset first and formats remaining % + countdown
  const readyView = View.localQuotaSettingsView({
    quotas: [
      { id: 'codex-weekly', label: 'Codex 주간', remainingRatio: 0.5, resetsAtMs: nowMs + 48 * HOUR },
      { id: 'claude-weekly', label: 'Claude 주간', remainingRatio: 0.75, resetsAtMs: nowMs + 14 * HOUR },
    ],
    connected: true,
    nowMs,
  });
  assert.equal(readyView.status, 'ready');
  assert.deepEqual(readyView.rows.map(r => [r.id, r.label, r.remainingText, r.countdownText]), [
    ['claude-weekly', 'Claude 주간', '75% 남음', '14시간 후 초기화'],
    ['codex-weekly', 'Codex 주간', '50% 남음', '2일 후 초기화'],
  ]);

  // Exact plain Korean description + D1 합니다체 + zero em-dash + zero dev jargon
  assert.equal(
    View.LOCAL_QUOTA_SETTINGS_COPY.description,
    '초기화 전 남은 구독 사용량을 적어두면 자원 현황과 기억 지도의 기기·사용량에 함께 반영됩니다.',
  );
  const collectCopy = obj => Object.values(obj).flatMap(v => typeof v === 'string' ? [v] : typeof v === 'function' ? [v('Claude 주간')] : (v && typeof v === 'object' ? collectCopy(v) : []));
  const allCopy = collectCopy(View.LOCAL_QUOTA_SETTINGS_COPY).join('\n');
  assert.ok(!allCopy.includes('\u2014'), 'zero em-dash');
  assert.doesNotMatch(allCopy, /(?:어요|아요|예요|에요|해요|하세요)/u, 'strict D1 합니다체');
  assert.doesNotMatch(allCopy, /1급 시민|백로그/, 'zero dev jargon');
});

test('Settings Tab 1 local quota section: live GET render, POST add, DELETE remove, validation, notifications, and offline recovery', async () => {
  const source = readSurfaceSource();
  const start = source.indexOf('    // --- 할당량 초기화 일정 (Phase R5)');
  const end = source.indexOf('\n    // --- Agent 관리:', start);
  assert.ok(start > 0 && end > start, 'local quota section block exists inside spawnSettingsCard');
  const fragment = source.slice(start, end);

  const nowMs = Date.now();
  const HOUR = 3_600_000;
  let stored = [
    { id: 'claude-weekly', provider: 'claude', window: 'weekly', label: 'Claude 주간', remainingRatio: 0.8, remainingPct: 80, resetsAtMs: nowMs + 14 * HOUR, isExpiring: true },
  ];
  const requests = [];
  let offlineMode = false;
  let notifyCount = 0;

  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method, url, body });
    if (offlineMode) throw new Error('ECONNREFUSED');
    if (method === 'GET' && url.endsWith('/v1/resource-utilization/quotas')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, quotas: stored.map(q => ({ ...q })) }) };
    }
    if (method === 'POST' && url.endsWith('/v1/resource-utilization/quotas')) {
      const rec = {
        ...body,
        remainingPct: Math.round(body.remainingRatio * 100),
        resetsAtMs: body.resetAt,
      };
      stored = [...stored.filter(q => q.id !== rec.id), rec];
      return { ok: true, status: 200, json: async () => ({ ok: true, quotas: stored.map(q => ({ ...q })) }) };
    }
    if (method === 'DELETE' && url.includes('/v1/resource-utilization/quotas/')) {
      const id = decodeURIComponent(url.split('/v1/resource-utilization/quotas/')[1]);
      stored = stored.filter(q => q.id !== id);
      return { ok: true, status: 200, json: async () => ({ ok: true, deleted: true, id, quotas: stored.map(q => ({ ...q })) }) };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false, code: 'NOT_FOUND' }) };
  };

  const focused = [];
  const fakeEl = (tag, props = {}, ...children) => ({
    tag,
    props,
    data: props.data || {},
    value: props.value ?? '',
    children: children.flat().filter(c => c != null),
    focus() { focused.push(props.data?.testid || tag); },
  });
  const walk = (node, list = []) => {
    if (!node || typeof node === 'string') return list;
    list.push(node);
    for (const child of node.children) walk(child, list);
    return list;
  };
  const textOf = node => node == null ? '' : typeof node === 'string' ? node : node.children.map(textOf).join(' ');

  let rendered = null;
  const card = {
    querySelector(selector) {
      const match = /\[data-testid="([^"]+)"\]/.exec(selector);
      if (!match || !rendered) return null;
      return walk(rendered).find(n => n.data?.testid === match[1]) || null;
    },
  };
  const state = { codex: { connected: true } };
  const api = runInNewContext(
    `${fragment}\n({ renderLocalQuotaSection, localQuotas, loadLocalQuotas, submitLocalQuota, deleteLocalQuota });`,
    {
      AccountSettingsView: View,
      el: fakeEl,
      state,
      card,
      activeTab: 'account',
      codexBridgeNotice: () => ({ state: state.codex.connected ? 'online' : 'offline' }),
      renderAccountTab: () => { rendered = api.renderLocalQuotaSection(); },
      resolveResourceUtilizationUrl: (p) => `http://127.0.0.1:39218${p}`,
      notifyResourceUtilizationChanged: async () => { notifyCount++; },
      fetch: fakeFetch,
      window: { setTimeout: () => 1, clearTimeout: () => {} },
      AbortController,
    },
    { filename: 'eg-desk-surface.uc.js (local quota section)' },
  );

  // 1. Initial render triggers GET /v1/resource-utilization/quotas and renders saved row
  rendered = api.renderLocalQuotaSection();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
  assert.match(requests[0].url, /\/v1\/resource-utilization\/quotas$/);
  let nodes = walk(rendered);
  let rows = nodes.filter(n => n.data.testid === 'settings-local-quota-row');
  assert.equal(rows.length, 1);
  assert.match(textOf(rows[0]), /Claude 주간/);
  assert.match(textOf(rows[0]), /80% 남음/);
  assert.match(textOf(rows[0]), /14시간 후 초기화/);

  // 2. Invalid form submission blocks POST, shows inline Korean alert, and focuses invalid input
  const form = nodes.find(n => n.data.testid === 'settings-local-quota-form');
  form.props.onsubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1, 'no POST on empty name');
  nodes = walk(rendered);
  const invalidFeedback = nodes.find(n => n.data.testid === 'settings-local-quota-feedback');
  assert.equal(invalidFeedback.props.role, 'alert');
  assert.equal(textOf(invalidFeedback), View.LOCAL_QUOTA_SETTINGS_COPY.errors.emptyName);
  assert.equal(focused.at(-1), 'settings-local-quota-name');

  // 3. Valid submit sends POST with computed resetAt/remainingRatio/isExpiring, refreshes list, notifies gadget/ontology
  const nameInput = nodes.find(n => n.data.testid === 'settings-local-quota-name');
  const pctInput = nodes.find(n => n.data.testid === 'settings-local-quota-pct');
  const hoursInput = nodes.find(n => n.data.testid === 'settings-local-quota-hours');
  assert.equal(nameInput.props.placeholder, '예: Claude 주간');
  assert.equal(nameInput.props.maxlength, '40');
  assert.equal(pctInput.value, '', 'nobody measured this: it starts empty');
  assert.equal(hoursInput.value, '', 'nobody measured this: it starts empty');

  // A name alone is not enough: the two unknown numbers stop the save one at a time and are never filled in.
  await api.submitLocalQuota({ name: 'Antigravity 일간', remainingPct: '', resetHours: '' });
  assert.equal(requests.length, 1, 'no POST without the remaining share');
  const quotaNode = testid => walk(rendered).find(n => n.data.testid === testid);
  assert.equal(textOf(quotaNode('settings-local-quota-feedback')), View.LOCAL_QUOTA_SETTINGS_COPY.errors.invalidPct);
  assert.equal(focused.at(-1), 'settings-local-quota-pct');
  assert.deepEqual(['name', 'pct', 'hours'].map(key => quotaNode(`settings-local-quota-${key}`).value), ['Antigravity 일간', '', ''], 'the boxes stay empty after the refusal');
  await api.submitLocalQuota({ name: 'Antigravity 일간', remainingPct: '65', resetHours: '' });
  assert.equal(requests.length, 1, 'no POST without the hours');
  assert.equal(textOf(quotaNode('settings-local-quota-feedback')), View.LOCAL_QUOTA_SETTINGS_COPY.errors.invalidHours);
  assert.equal(focused.at(-1), 'settings-local-quota-hours');
  assert.deepEqual(['pct', 'hours'].map(key => quotaNode(`settings-local-quota-${key}`).value), ['65', ''], 'what was typed stays, what was not stays empty');
  nameInput.props.oninput({ target: { value: 'Antigravity 일간' } });
  pctInput.props.oninput({ target: { value: '65' } });
  hoursInput.props.oninput({ target: { value: '6' } });
  const beforePost = Date.now();
  await api.submitLocalQuota({ name: 'Antigravity 일간', remainingPct: '65', resetHours: '6' });
  const afterPost = Date.now();
  const postReq = requests.find(r => r.method === 'POST');
  assert.ok(postReq, 'POST request sent');
  assert.equal(postReq.body.provider, 'antigravity');
  assert.equal(postReq.body.window, 'daily');
  assert.equal(postReq.body.label, 'Antigravity 일간');
  assert.equal(postReq.body.remainingRatio, 0.65);
  assert.equal(postReq.body.isExpiring, true);
  assert.ok(postReq.body.resetAt >= beforePost + 6 * HOUR - 50 && postReq.body.resetAt <= afterPost + 6 * HOUR + 50);
  assert.equal(notifyCount, 1, 'notifies topbar resource gadget & ontology after POST');
  nodes = walk(rendered);
  rows = nodes.filter(n => n.data.testid === 'settings-local-quota-row');
  assert.equal(rows.length, 2);
  assert.match(textOf(rows[0]), /Antigravity 일간/);
  assert.match(textOf(rows[0]), /65% 남음/);
  assert.match(textOf(rows[0]), /6시간 후 초기화/);
  assert.deepEqual(['name', 'pct', 'hours'].map(key => quotaNode(`settings-local-quota-${key}`).value), ['', '', ''], 'the numbers just saved are not carried to the next service');

  // 4. 1-click [삭제] sends DELETE /v1/resource-utilization/quotas/:id, removes row, and notifies gadget/ontology
  const deleteBtn = nodes.find(n => n.data.testid === 'settings-local-quota-delete' && n.data.quotaId === 'claude-weekly');
  assert.ok(deleteBtn, 'delete button rendered for claude-weekly');
  deleteBtn.props.onclick();
  await new Promise(resolve => setImmediate(resolve));
  const delReq = requests.find(r => r.method === 'DELETE');
  assert.ok(delReq, 'DELETE request sent');
  assert.match(delReq.url, /\/v1\/resource-utilization\/quotas\/claude-weekly$/);
  assert.equal(notifyCount, 2, 'notifies topbar resource gadget & ontology after DELETE');
  nodes = walk(rendered);
  rows = nodes.filter(n => n.data.testid === 'settings-local-quota-row');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.quotaId, 'antigravity-daily');

  // 5. Offline graceful handling: network failure shows Korean offline banner and disables add button
  offlineMode = true;
  await api.loadLocalQuotas({ showError: true });
  nodes = walk(rendered);
  const offlineBox = nodes.find(n => n.data.testid === 'settings-local-quotas-offline');
  assert.ok(offlineBox, 'offline status box rendered');
  assert.match(textOf(offlineBox), /연결 프로그램에 닿지 않아/);
  const disabledAdd = nodes.find(n => n.data.testid === 'settings-local-quota-add');
  assert.equal(disabledAdd.props.disabled, 'true');

  // 6. Wiring check: mounted inside Settings Tab 1 (NOT inside .egd-ontology-human) & CSS styled inside EVEMESSYCRAFT
  assert.match(source, /contentArea\.replaceChildren\([^\n]*renderLocalQuotaSection\(\), renderDecisionModel\(\)\)/);
  assert.match(source, /async function notifyResourceUtilizationChanged\(\)/);
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const craftStart = css.indexOf('/* EGD-DESIGN-V9-EVEMESSYCRAFT-BEGIN */');
  const craftEnd = css.indexOf('/* EGD-DESIGN-V9-EVEMESSYCRAFT-END */');
  const craftBlock = css.slice(craftStart, craftEnd);
  assert.ok(craftBlock.includes('.egd-settings-quota-form'), 'quota form styled in EVEMESSYCRAFT');
  assert.ok(craftBlock.includes('.egd-settings-quota-row'), 'quota row styled in EVEMESSYCRAFT');
  assert.ok(!source.slice(source.indexOf('function renderOntologyMapV2('), source.indexOf('function renderOntologyMapV2(') + 30000).includes('settings-local-quota-form'),
    'quota add form lives in Settings, never inside .egd-ontology-human');
});
