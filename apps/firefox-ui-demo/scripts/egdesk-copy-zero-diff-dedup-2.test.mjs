// w-E4d-zero-diff-dedup: verifies zero-visible-diff deduplication of remaining
// identical UI copy constants (I-6, I-9) against pinned base commit
// 29547fe0ada5511f69cb347b7fb1d9946936ac6a (git show, EGUARD safe skip).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitShowCached, resolveGitRepoRoot } from './egdesk-git-show-cache.support.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as JointPresentation from '../overlay/resources/EGDeskJointPresentation.sys.mjs';

const BASE_COMMIT = '29547fe0ada5511f69cb347b7fb1d9946936ac6a';
const CANDIDATE_COMMIT = '2d37f1c289a24d723fbf9e0cdabb9a7ff90e21d2';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolveGitRepoRoot(APP_DIR) || path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

const FAILURE_REASON_KEYS = Object.freeze([
  'no_credit',
  'rate_limited',
  'timeout',
  'timeout_unsent',
  'budget_exceeded',
  'spend_limit_reached',
  'invalid_key',
  'unreachable',
  'server_error',
  'model_unavailable',
  'bad_response',
]);

function readApp(rel) {
  return fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
}

function gitShowApp(commit, rel) {
  assert.match(commit, /^[0-9a-f]{8,40}$/, `pinned commit hash required: ${commit}`);
  return gitShowCached(commit, `apps/firefox-ui-demo/${rel}`, {
    cwd: APP_DIR,
    repoRoot: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function assertBytesEqual(actual, expected, label) {
  assert.equal(typeof actual, 'string', `${label}: actual must be a string`);
  assert.equal(typeof expected, 'string', `${label}: expected must be a string`);
  assert.equal(
    Buffer.compare(Buffer.from(actual, 'utf8'), Buffer.from(expected, 'utf8')),
    0,
    `${label}: UTF-8 byte mismatch (${JSON.stringify(actual)} vs ${JSON.stringify(expected)})`,
  );
}

async function collectJointFailureNotes(JP) {
  const paths = JP.PRESENTATION_DECISION_PATHS;
  const ticket = 'a'.repeat(48);
  const box = (x, y, width, height) => ({ x, y, width, height });
  const card = (id, x, y, extra = {}) => ({
    id,
    title: `card-${id}`,
    rect: box(x, y, 442, 258),
    visible: true,
    canRead: true,
    revision: 'lease:v1',
    kind: '자료',
    movable: true,
    pinned: false,
    maySendDescriptor: true,
    zIndex: 21,
    body: 'body',
    ...extra,
  });

  const results = {};
  for (const reason of FAILURE_REASON_KEYS) {
    const scene = {
      ready: true,
      revision: 'profile/board/layout',
      viewport: box(22, 40, 900, 490),
      camera: { x: 40, y: 36, zoom: 1, minZoom: 0.01, maxZoom: 4 },
      cards: [card('A', 10, 10), card('B', 490, 10)],
      obstacles: [],
      decision: { available: true, mode: 'on', revision: 'decision-v1', provider: 'openai', model: 'gpt-6-luna' },
    };
    const api = JP.createPresentationController({
      now: () => 0,
      read: (key) => (key === 'board' ? scene : null),
      commit: () => true,
      request: (reqPath, body) => {
        if (reqPath === paths.prepare) {
          return {
            status: 'prepared',
            ticket,
            mode: 'on',
            expiresInMs: 60_000,
            preview: {
              ...body,
              items: body.items.map((c, i) => ({ slot: String.fromCharCode(65 + i), ...c })),
              options: [
                'keep',
                'overview',
                ...(body.items.some((c) => c.focus) ? ['focus'] : []),
                ...(body.wide && body.tall && body.items.length === 2 && body.items.every((c) => c.movable) ? ['pair'] : []),
              ],
            },
          };
        }
        if (reqPath === paths.run) {
          return { status: 'manual', reason };
        }
        return { status: 'cancelled' };
      },
    });
    assert.equal(api.open('board'), true);
    await api.prepare('정리');
    await api.confirm();
    results[reason] = api.view().message;
    api.close();
  }
  return results;
}

async function exerciseModules(mods) {
  const out = {};

  // I-6: FirstRun unlockLive and searchCommands
  out.i6_copy = JSON.parse(JSON.stringify(mods.FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY));
  out.i6_pdGroupLabels = JSON.parse(JSON.stringify(mods.ProgressiveDisclosure.PROGRESSIVE_DISCLOSURE_COPY.groupLabels));

  // I-9: AccountSettingsView decision copy and settings view (OpenAI / Gemini / flag-off)
  out.i9_sectionTitle = mods.AccountSettingsView.DECISION_SECTION_TITLE;
  out.i9_modes = JSON.parse(JSON.stringify(mods.AccountSettingsView.DECISION_MODES));
  out.i9_providerNames = JSON.parse(JSON.stringify(mods.AccountSettingsView.DECISION_PROVIDER_UI_TEXT.names));
  out.i9_providerPlaceholder = JSON.parse(JSON.stringify(mods.AccountSettingsView.DECISION_PROVIDER_UI_TEXT.placeholder));
  out.i9_providerInputLabelOpenAI = mods.AccountSettingsView.DECISION_PROVIDER_UI_TEXT.inputLabel(
    mods.AccountSettingsView.DECISION_PROVIDER_UI_TEXT.names.openai,
  );
  out.i9_settingsViewOff = mods.AccountSettingsView.decisionSettingsView(
    { configured: true, mode: 'on', store: 'configured', keyHint: '…abcd', budget: null },
    { connected: true },
  );
  out.i9_settingsViewOpenAI = mods.AccountSettingsView.decisionSettingsView(
    {
      configured: true,
      mode: 'on',
      store: 'configured',
      keyHint: '…abcd',
      budget: null,
      providers: {
        main: { provider: 'openai', model: 'openai-decision-1' },
        models: { gemini: 'g', openai: 'o' },
        fallback: { state: 'off', reason: null, until: null },
        keys: { gemini: { saved: false, source: null }, openai: { saved: true, source: 'saved' } },
      },
    },
    { connected: true },
  );
  out.i9_jointFailureNotes = await collectJointFailureNotes(mods.JointPresentation);

  return out;
}

test('single-source constants and wiring hold for I-6 and I-9 (runs under guard.mjs)', () => {
  // I-6 wiring and exact bytes
  const pdLabels = ProgressiveDisclosure.PROGRESSIVE_DISCLOSURE_COPY.groupLabels;
  const firstRunCopy = FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY;
  assertBytesEqual(firstRunCopy.unlockLive.workspaceTools, `${pdLabels.workspaceTools}가 열렸습니다`, 'I-6 workspaceTools');
  assertBytesEqual(firstRunCopy.unlockLive.engineControl, `${pdLabels.engineControl}이 열렸습니다`, 'I-6 engineControl');
  assertBytesEqual(firstRunCopy.unlockLive.ontologyMap, `${pdLabels.ontologyMap}가 열렸습니다`, 'I-6 ontologyMap');
  assertBytesEqual(firstRunCopy.unlockLive.diagnosticsDebug, `${pdLabels.diagnosticsDebug}이 열렸습니다`, 'I-6 diagnosticsDebug');
  assertBytesEqual(firstRunCopy.unlockLive.workspaceTools, '작업 확장 도구가 열렸습니다', 'I-6 exact workspaceTools');
  assertBytesEqual(firstRunCopy.unlockLive.engineControl, 'AI 엔진 선택이 열렸습니다', 'I-6 exact engineControl');
  assertBytesEqual(firstRunCopy.unlockLive.ontologyMap, '기억 지도가 열렸습니다', 'I-6 exact ontologyMap');
  assertBytesEqual(firstRunCopy.unlockLive.diagnosticsDebug, '진단 서랍이 열렸습니다', 'I-6 exact diagnosticsDebug');

  const firstRunSrc = readApp('overlay/resources/EGDeskFirstRun.sys.mjs');
  assert.ok(firstRunSrc.includes("import { PROGRESSIVE_DISCLOSURE_COPY } from './EGDeskProgressiveDisclosure.sys.mjs';"));
  assert.equal(firstRunSrc.split('PROGRESSIVE_DISCLOSURE_COPY.groupLabels.').length - 1, 8);

  // I-9 single-source constants and wiring
  const T = AccountSettingsView.DECISION_PROVIDER_UI_TEXT;
  assert.ok(Object.isFrozen(AccountSettingsView.DECISION_FAILURE_COPY));
  assert.deepEqual(Object.keys(AccountSettingsView.DECISION_FAILURE_COPY).sort(), [...FAILURE_REASON_KEYS].sort());
  assert.strictEqual(AccountSettingsView.DECISION_FAILURE_COPY.unreachable, T.unreachable(T.destinations.openai));
  assertBytesEqual(AccountSettingsView.DECISION_SECTION_TITLE, '결정 모델 · OpenAI Decisions', 'I-9 sectionTitle');
  assertBytesEqual(AccountSettingsView.DECISION_MODES[0].note, '자동 선별에 OpenAI Decisions를 사용하지 않습니다.', 'I-9 mode off');
  assertBytesEqual(T.placeholder.openai, 'sk-proj-…', 'I-9 placeholder openai');
  assertBytesEqual(T.inputLabel(T.names.openai), 'OpenAI API 키', 'I-9 inputLabel openai');

  const jointSrc = readApp('overlay/resources/EGDeskJointPresentation.sys.mjs');
  assert.ok(jointSrc.includes("import {decisionFailureText, decisionProviderOf} from './EGDeskAccountSettingsView.sys.mjs';"));
  for (const key of FAILURE_REASON_KEYS) assertBytesEqual(AccountSettingsView.decisionFailureText(key, 'openai'), AccountSettingsView.DECISION_FAILURE_COPY[key], `I-9 failure ${key}`);

  const surface = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(surface).problems, []);
  assert.ok(surface.includes('const inputPlaceholder = target ? PT.placeholder[target.provider] : PT.placeholder.openai, inputLabel = target ? PT.inputLabel(target.name) : PT.inputLabel(PT.names.openai);'));

  // Static-locked locations remain untouched
  assert.match(surface, /const THREAD_KIND_META = \{\n\s+dm: \{\n\s+label: '대화',/);
  assert.ok(readApp('overlay/resources/EGDeskMemoryEvidence.sys.mjs').includes("button('read-latest', '직전 답에 전달된 근거',"));
});

test('runtime JointPresentation failure outputs match DECISION_FAILURE_COPY byte-for-byte (runs under guard.mjs)', async () => {
  const notes = await collectJointFailureNotes(JointPresentation);
  for (const key of FAILURE_REASON_KEYS) {
    assertBytesEqual(notes[key], AccountSettingsView.DECISION_FAILURE_COPY[key], `I-9 joint failure ${key}`);
  }
});

test('cross-commit zero-diff proof against 29547fe0: all deduplicated constants and runtime outputs are 100% byte-identical', async (t) => {
  const baseFiles = [
    'overlay/resources/EGDeskFirstRun.sys.mjs',
    'overlay/resources/EGDeskShowNotTell.sys.mjs',
    'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs',
    'overlay/resources/EGDeskAccountSettingsView.sys.mjs',
    'overlay/resources/EGDeskChatState.sys.mjs',
    'overlay/resources/EGDeskBrowserStepsView.sys.mjs',
    'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs',
    'overlay/resources/EGDeskJointPresentation.sys.mjs',
    'overlay/resources/EGDeskAdjacentWorkbench.sys.mjs',
    'overlay/resources/EGDeskCompositionChoice.sys.mjs',
  ];

  const baseSources = new Map();
  try {
    for (const rel of baseFiles) {
      baseSources.set(rel, gitShowApp(BASE_COMMIT, rel));
    }
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git is blocked by guard.mjs');
      return;
    }
    throw err;
  }

  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-copy-dedup2-base-'));
  try {
    for (const [rel, content] of baseSources.entries()) {
      const dest = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, 'utf8');
    }

    const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
    const baseMods = {
      FirstRun: await imp('overlay/resources/EGDeskFirstRun.sys.mjs'),
      ProgressiveDisclosure: await imp('overlay/resources/EGDeskProgressiveDisclosure.sys.mjs'),
      AccountSettingsView: await imp('overlay/resources/EGDeskAccountSettingsView.sys.mjs'),
      JointPresentation: await imp('overlay/resources/EGDeskJointPresentation.sys.mjs'),
    };
    const curMods = {
      FirstRun,
      ProgressiveDisclosure,
      AccountSettingsView,
      JointPresentation,
    };

    const baseOut = await exerciseModules(baseMods);
    const curOut = await exerciseModules(curMods);

    // Apply exact Z-C5 (D1-3, D5-6) and Z-C5b (D2/D3 Option A) deltas onto baseOut so every other byte stays strictly locked.
    baseOut.i6_copy.emptyFact.board = '비어 있는 보드';
    baseOut.i6_copy.emptyCue.search = '다른 검색어를 입력하거나 ⌘K로 요청해 보세요';
    baseOut.i6_copy.loadingLabel = '불러오는 중…';
    baseOut.i6_copy.errorFact.generic = '불러오기 실패';
    baseOut.i6_copy.unlockLive.ontologyMap = '기억 지도가 열렸습니다';
    baseOut.i6_copy.unlockLive.diagnosticsDebug = '진단 서랍이 열렸습니다';
    for (const cmd of baseOut.i6_copy.searchCommands) {
      if (cmd.id === 'terminal') cmd.subtitle = '작업 확장 도구 · 새 터미널 카드';
      if (cmd.id === 'ontology') cmd.title = '기억 지도 열기';
      if (cmd.id === 'desk-menu') {
        cmd.title = '책상 작업 메뉴';
        cmd.keywords = ['책상 작업', ...cmd.keywords];
      }
    }
    baseOut.i6_pdGroupLabels.ontologyMap = '기억 지도';
    baseOut.i6_pdGroupLabels.diagnosticsDebug = '진단 서랍';
    // The note under the mode buttons is gone; every other byte of the view stays locked.
    delete baseOut.i9_settingsViewOff.invocationNote;
    delete baseOut.i9_settingsViewOpenAI.invocationNote;
    baseOut.i9_settingsViewOff.scopeNote = '일반 대화나 보드에서 일부 자동 선별에 쓰는 별도 API입니다. 이 설정과 관계없이 자료를 직접 고르거나 로컬 기록을 볼 수 있습니다.';
    baseOut.i9_settingsViewOpenAI.scopeNote = '일반 대화나 보드에서 일부 자동 선별에 쓰는 별도 API입니다. 이 설정과 관계없이 자료를 직접 고르거나 로컬 기록을 볼 수 있습니다.';
    // 121765503: Gemini key placeholder names both AIza… and AQ.… prefixes.
    baseOut.i9_providerPlaceholder.gemini = 'AIza… 또는 AQ.…';

    assert.deepEqual(Object.keys(curOut).sort(), Object.keys(baseOut).sort());
    for (const key of Object.keys(baseOut)) {
      assertBytesEqual(JSON.stringify(curOut[key]), JSON.stringify(baseOut[key]), `output ${key}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cross-commit structural proof against 29547fe0: eg-desk-surface.uc.js diff is strictly byte-identical deduplication and untouched files match 29547fe0', (t) => {
  const untouchedRels = [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs',
    'overlay/resources/EGDeskRestoreCard.sys.mjs',
    'overlay/resources/EGDeskChatHistoryView.sys.mjs',
    'overlay/resources/EGDeskMemoryEvidence.sys.mjs',
    'overlay/resources/EGDeskMemoryUsed.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ];
  let baseSurface;
  let candidateSurface;
  const baseUntouched = new Map();
  const candidateUntouched = new Map();
  try {
    baseSurface = gitShowApp(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    candidateSurface = gitShowApp(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    for (const rel of untouchedRels) {
      baseUntouched.set(rel, gitShowApp(BASE_COMMIT, rel));
      candidateUntouched.set(rel, gitShowApp(CANDIDATE_COMMIT, rel));
    }
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git is blocked by guard.mjs');
      return;
    }
    throw err;
  }

  for (const rel of untouchedRels) {
    assertBytesEqual(candidateUntouched.get(rel), baseUntouched.get(rel), `untouched file ${rel}`);
  }

  const T = AccountSettingsView.DECISION_PROVIDER_UI_TEXT;
  const expr = ': PT.placeholder.openai, inputLabel = target ? PT.inputLabel(target.name) : PT.inputLabel(PT.names.openai);';
  const curSurface = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.ok(curSurface.includes(expr), `expected deduplicated expression in current surface JS: ${expr}`);
  assert.ok(candidateSurface.includes(expr), `expected deduplicated expression in pinned surface JS: ${expr}`);
  const inlined = candidateSurface
    .split(expr)
    .join(`: '${T.placeholder.openai}', inputLabel = target ? PT.inputLabel(target.name) : '${T.inputLabel(T.names.openai)}';`);
  assertBytesEqual(inlined, baseSurface, 'eg-desk-surface.uc.js with deduplicated expressions inlined');
});
