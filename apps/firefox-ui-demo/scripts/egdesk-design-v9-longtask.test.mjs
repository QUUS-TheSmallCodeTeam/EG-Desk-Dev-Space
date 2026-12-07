// Round p design (lane LONGTASK; philosophy P17, gap V11): while a talk judgment for an answer is in flight, that answer shows one quiet moving
// shape (the LOADSHAPE dots, in the gap under its stack); it is gone when the judgment settles. Holds:
// (1) talkJudging() is true only for an entry that was sent and has not settled, and the real controllers go through exactly those states;
// (2) the surface section marks the stack of the answer only with the look on, only for a turn this window saw running, and writes nothing with the look off;
// (3) the V9-LONGTASK block: one marked block inside the look, before REVEAL, root class, tokens only, overlay (no layout change), reduced motion still;
// (4) registration: the animation is listed in the FAKELIVE and MOTIONALL tests; (5) static off-identity against the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Receipts from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '38dd025c';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', MOD_REL = 'overlay/resources/EGDeskMembrainOntology.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), mod = read(MOD_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-LONGTASK-BEGIN */', END = '/* EGD-DESIGN-V9-LONGTASK-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const ROOT = ':root.egd-design-virtual';
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to) + to.length);
const block = between(css, BEGIN, END);
const section = between(js, '// EGD-DESIGN-V9-LONGTASK-JS-BEGIN', '// EGD-DESIGN-V9-LONGTASK-JS-END');
const gitFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
const flat = text => text.replace(/\s+/g, ' ');

test('talkJudging: only an entry that was sent and has not settled counts', () => {
  for (const status of ['asking', 'proposing', 'auto']) assert.equal(Receipts.talkJudging([{ status }]), true, status);
  for (const status of ['receipt', 'none', 'ask', 'answering', 'proposal', 'running', 'done', 'failed', 'dismissed']) assert.equal(Receipts.talkJudging([{ status }]), false, status);
  assert.equal(Receipts.talkJudging([null, undefined, {}]), false);
  assert.equal(Receipts.talkJudging(undefined), false);
  assert.equal(Receipts.talkJudging([{ status: 'none' }, { status: 'asking' }]), true);
});

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const marker = { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
const tick = () => new Promise(r => setTimeout(r, 0));

test('Board membership and Board bind controllers: waiting from the send until the result, then a receipt or nothing', async () => {
  for (const [make, url, body, result] of [
    ['createBoardMembershipTalkController', 'board-membership-intent', { x: 1 }, { status: 'add', cardId: 'c1', boardId: 'b1', receiptText: 'ok', apply: false }],
    ['createBoardBindTalkController', 'board-bind-intent', { x: 1 }, { status: 'bind', boardId: 'b1', receiptText: 'ok', apply: false }],
  ]) {
    for (const outcome of ['receipt', 'none']) {
      const gate = deferred(); let redraws = 0;
      const controller = Receipts[make]({ fetch: async (u) => { if (String(u).includes('marker') || !String(u).includes(url)) return marker; await gate.promise; return { ok: true, json: async () => (outcome === 'receipt' ? result : { status: 'none' }) }; }, invalidate: () => { redraws++; } });
      // the turn gate: a turn never watched is not asked, so it never waits
      void controller.ensure('k', body);
      assert.equal(Receipts.talkJudging([controller.entry('k')]), false, `${make}: an unwatched turn is not judged`);
      controller.watch('k');
      const done = controller.ensure('k', body);
      assert.equal(Receipts.talkJudging([controller.entry('k')]), true, `${make}: waiting while in flight`);
      await tick();
      assert.equal(Receipts.talkJudging([controller.entry('k')]), true, `${make}: still waiting before the answer`);
      assert.equal(redraws, 0, 'no redraw is needed while waiting');
      gate.resolve(); await done;
      assert.equal(Receipts.talkJudging([controller.entry('k')]), false, `${make}/${outcome}: not waiting after it settled`);
      assert.equal(controller.entry('k').status, outcome === 'receipt' ? 'receipt' : 'none');
      assert.equal(redraws, 1, 'one redraw at the moment it settled');
    }
  }
});

test('procedure controller: waiting from the send until the result', async () => {
  const View = await import('../overlay/resources/EGDeskProcedureView.sys.mjs');
  for (const reply of [{ status: 'changed', receiptText: 'ok' }, { status: 'none' }, null]) {
    const gate = deferred(); let redraws = 0;
    const controller = View.createProcedureTalkController({ request: async () => { await gate.promise; if (!reply) throw new Error('down'); return reply; }, invalidate: () => { redraws++; } });
    controller.watch('k');
    const done = controller.ensure('k', { turn: { conversationId: 'c' } });
    assert.equal(Receipts.talkJudging([controller.entry('k')]), true);
    gate.resolve(); await done;
    assert.equal(Receipts.talkJudging([controller.entry('k')]), false);
    assert.equal(redraws, 1);
  }
});

test('MemBrain controller: proposing and the automatic record being written count as waiting; the receipt or nothing ends it', async () => {
  for (const outcome of ['receipt', 'none-propose', 'failed-job']) {
    const gate = deferred(), jobGate = deferred(); let redraws = 0;
    const doFetch = async (u, init) => {
      const url = String(u);
      if (!url.includes('/ontology/transitions/')) return marker;
      if (url.endsWith('/propose')) { await gate.promise; return { ok: true, json: async () => (outcome === 'none-propose' ? { status: 'none' } : { auto: true, jobId: 'j1', receiptText: 'r' }) }; }
      if (url.includes('/jobs/')) { await jobGate.promise; return { ok: true, json: async () => ({ status: outcome === 'failed-job' ? 'failed' : 'done', receiptText: 'r' }) }; }
      return { ok: true, json: async () => ({ receipts: [] }) };
    };
    const controller = Receipts.createMembrainController({ fetch: doFetch, sleep: async () => {}, invalidate: () => { redraws++; } });
    const done = controller.ensure('k', { turn: { conversationId: 'c' } });
    assert.equal(Receipts.talkJudging([controller.entry('k')]), true, 'proposing');
    gate.resolve();
    if (outcome !== 'none-propose') { await tick(); await tick(); await tick(); assert.equal(Receipts.talkJudging([controller.entry('k')]), true, 'auto record being written'); }
    jobGate.resolve(); await done;
    assert.equal(Receipts.talkJudging([controller.entry('k')]), false, outcome);
  }
});

// The surface section is run against a small fake scope: what it reads and writes is the whole of its effect.
function runSection({ on, status = 'completed', entryStatus = 'asking', seen = true, flags = { boardMembershipTalkUi: true } }) {
  const body = section.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  const stack = { dataset: {} };
  const entry = key => (key === 'room/run1' ? { status: entryStatus } : null);
  const controller = { entry };
  const factory = new Function('ChatState', 'BoardThread', 'membrainModule', 'designVirtualWatch', 'membrainChat', 'settingsTalkChat', 'procedureTalkChat', 'boardBindTalkChat', 'boardMembershipTalkChat',
    `${body}\nreturn { longTaskNote, longTaskDraw, longTaskSeen };`);
  const api = factory({ localClientThreadId: () => 'room' }, { isBoardRoom: () => false }, () => Receipts, { isOn: () => on },
    flags.membrainOntologyUi ? { entry: k => (k === 'c/run1' ? { status: entryStatus } : null) } : null, null, null, null, flags.boardMembershipTalkUi ? controller : null);
  const run = { conversationId: 'c', runId: 'run1', answerId: 'a1', status };
  if (seen) api.longTaskSeen.add('c/run1');
  api.longTaskNote(stack, 'a1');
  const result = api.longTaskDraw({ codex: flags, run, activeThread: {} });
  return { result, stack, api };
}

test('surface section: marks the answer stack only while judging, with the look on, for a turn this window saw running', () => {
  assert.equal(runSection({ on: true }).stack.dataset.egdJudging, 'wait');
  assert.equal(runSection({ on: true }).result, true);
  assert.equal(runSection({ on: true, entryStatus: 'receipt' }).stack.dataset.egdJudging, undefined, 'settled: no mark');
  assert.equal(runSection({ on: true, entryStatus: 'none' }).stack.dataset.egdJudging, undefined);
  assert.equal(runSection({ on: true, seen: false }).stack.dataset.egdJudging, undefined, 'a turn this window never saw running is not marked (turn gate)');
  assert.equal(runSection({ on: true, status: 'running' }).stack.dataset.egdJudging, undefined, 'a running turn is not judged yet');
  assert.equal(runSection({ on: true, flags: {} }).stack.dataset.egdJudging, undefined, 'flag off: nothing');
  assert.equal(runSection({ on: true, flags: { membrainOntologyUi: true } }).stack.dataset.egdJudging, 'wait', 'MemBrain proposing');
  // look off: reads only
  const off = runSection({ on: false });
  assert.deepEqual(off.stack.dataset, {}); assert.equal(off.result, true, 'the fact is still read');
  // a running render records the turn as seen, and writes nothing
  const run = runSection({ on: true, status: 'running', seen: false });
  assert.equal(run.api.longTaskSeen.has('c/run1'), true); assert.deepEqual(run.stack.dataset, {});
  assert.doesNotMatch(section, /classList|setAttribute|setTimeout|setInterval|requestAnimationFrame|querySelector/, 'no class, no attribute, no timer, no DOM search');
  assert.match(section, /designVirtualWatch\?\.isOn\?\.\(\) !== true\) return judging;/);
});

test('surface hooks are single guarded lines; the shape is not built by the surface at all', () => {
  assert.equal(js.split("if (typeof longTaskNote === 'function') longTaskNote(messageStack, message.answerId);").length - 1, 1);
  assert.equal(js.split("if (typeof longTaskDraw === 'function') longTaskDraw({ codex, run, activeThread });").length - 1, 1);
  assert.doesNotMatch(section, /el\(|createElement|appendChild|insertBefore/, 'no element is added: nothing can move');
});

test('the V9-LONGTASK block: one marked block inside the look, before REVEAL, root class, tokens only', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  assert.equal(css.split('LONGTASK').length - 1, block.split('LONGTASK').length - 1, 'nothing of the lane outside its block');
  const bare = strip(block).replace(/@keyframes [\w-]+ \{[\s\S]*?\n\}\n/, '').replace(/@media [^{]+\{/g, '');
  for (const [, selector] of bare.matchAll(/([^{}]+)\{[^{}]*\}/g)) for (const part of selector.split(',')) assert.ok(part.trim().startsWith(ROOT), part);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\u2014|\/Users\//i);
  assert.doesNotMatch(strip(block), /\d+m?s\b(?!\))/, 'no literal time: the duration comes from the token');
  assert.match(block, /animation-duration: calc\(var\(--egdv-dur\) \* 4\)/);
  assert.match(block, /var\(--egd-on-surface-variant\)/);
});

test('no layout change: the stack only becomes the anchor; the shape is an absolute overlay under it and takes no room', () => {
  const rules = [...strip(block).matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map(m => ({ selector: flat(m[1]).trim(), body: flat(m[2]).trim() }));
  const stackRule = rules.find(r => r.selector === `${ROOT} .egd-codex-message-stack[data-egd-judging="wait"]`);
  assert.equal(stackRule.body, 'position: relative;', 'the stack itself gets nothing but its anchor role');
  const shape = rules.find(r => r.selector.endsWith('[data-egd-judging="wait"]::after') && /content/.test(r.body));
  assert.match(shape.body, /position: absolute;/); assert.match(shape.body, /inset-block-start: 100%;/); assert.match(shape.body, /pointer-events: none;/);
  // nothing on the stack, its siblings or the log changes size, margin, padding or display
  for (const r of rules) if (!r.selector.endsWith('::after')) assert.doesNotMatch(r.body, /width|height|margin|padding|display|gap|flex|overflow|top|bottom/, r.selector);
  assert.doesNotMatch(block, /(?:^|[^-])(?:margin|padding)-?(?:block|inline|top|bottom|left|right)?: [^;]*\bvar\(/m);
  assert.doesNotMatch(block, /\.egd-codex-messages|\.egd-codex-conversation-pane|\.egd-codex-message-line|\.egd-codex-bubble/, 'bubble and log are not named');
});

test('reduced motion: the same dots stand still (Desk setting and system setting)', () => {
  const b = flat(strip(block));
  assert.match(b, /@media \(prefers-reduced-motion: no-preference\) \{ :root\.egd-design-virtual \.egd-codex-message-stack\[data-egd-judging="wait"\]::after \{ animation-name: egdv-longtask-breathe;/);
  assert.match(b, /:root\.egd-design-virtual\[data-egd-motion="reduce"\] \.egd-codex-message-stack\[data-egd-judging="wait"\]::after \{ animation-name: none; \}/);
  // the still shape paints with background-image outside the motion media query
  const still = flat(strip(block)).split('@media')[0];
  assert.match(still, /::after \{ content: ""; position: absolute;[^}]*background-image: radial-gradient\(circle, var\(--egd-on-surface-variant\)/);
});

test('registration: the animation is listed in the FAKELIVE and MOTIONALL tests', () => {
  const fake = read('scripts/egdesk-design-v9-fakelive.test.mjs'), motion = read('scripts/egdesk-design-v9-motionall.test.mjs');
  assert.match(fake, /\['egdv-longtask-breathe', '\[data-egd-judging="wait"\]'\]/);
  // Round p (Main, after merging STATESHAPE): other lanes add infinite animations to the same list; ours must be in it
  assert.match(fake, /assert\.deepEqual\(infinite, \[[^\]]*'egdv-longtask-breathe'[^\]]*\]\)/);
  assert.match(motion, /'LONGTASK'/);
  assert.match(motion, /egd-codex-message-stack\[data-egd-judging="wait"\]::after/);
});

test('static off-identity: outside the marked block, section and hook lines the files are the base text', t => {
  const baseCss = gitFile(CSS_REL), baseJs = gitFile(JS_REL), baseMod = gitFile(MOD_REL);
  if (!baseCss || !baseJs || !baseMod) return t.skip('base commit not in this checkout');
  // Round p (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes change these files too)
  let css, js, mod; try { const show = rel => execGitSyncCached(['show', `8271e724:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); css = show(CSS_REL); js = show(JS_REL); mod = show(MOD_REL); } catch { return t.skip('lane commit not in this checkout'); }
  // the narrowed range: the three own sections removed and the two hook lines removed must give back a text that contains the base text line by line
  const dropped = [
    "            if (typeof longTaskNote === 'function') longTaskNote(messageStack, message.answerId); // lane LONGTASK: remembers the stack of each answer for this draw\n",
    "        if (typeof longTaskDraw === 'function') longTaskDraw({ codex, run, activeThread }); // lane LONGTASK: a judgment in flight marks its answer (look on only)\n",
  ];
  let jsBack = js.replace(between(js, '    // EGD-DESIGN-V9-LONGTASK-JS-BEGIN', '// EGD-DESIGN-V9-LONGTASK-JS-END') + '\n', '');
  for (const line of dropped) { assert.ok(jsBack.includes(line), 'hook line present'); jsBack = jsBack.replace(line, ''); }
  const cssBack = css.replace(`${block}\n\n`, '');
  const modBack = mod.replace(between(mod, '// EGD-LONGTASK-BEGIN', '// EGD-LONGTASK-END') + '\n', '').replace(/\n\n(?=\/\/ Round n \(lane RCPT4\))/, '\n');
  // the base may have moved on in the working tree of a merged checkout: compare against the lane commit's own parent only through the narrowed ranges
  const narrow = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to));
  assert.equal(narrow(jsBack, 'let membrainChat = null;', '// EGD-RCPTNOW-JS-BEGIN'), narrow(baseJs, 'let membrainChat = null;', '// EGD-RCPTNOW-JS-BEGIN'));
  assert.equal(narrow(jsBack, '// EGD-RCPTNOW-JS-END', 'let pendingMessageScroll = null;'), narrow(baseJs, '// EGD-RCPTNOW-JS-END', 'let pendingMessageScroll = null;'));
  assert.equal(narrow(jsBack, 'const answerNotice = run?.activities', 'CHAT-06 Await: the task list line'), narrow(baseJs, 'const answerNotice = run?.activities', 'CHAT-06 Await: the task list line'));
  assert.equal(narrow(cssBack, LOOK_BEGIN, REVEAL), narrow(baseCss, LOOK_BEGIN, REVEAL));
  assert.equal(narrow(modBack, '// EGD-RCPTNOW-END', 'export const chatSettingsTalkEnabled'), narrow(baseMod, '// EGD-RCPTNOW-END', 'export const chatSettingsTalkEnabled'));
  assert.equal(baseCss.includes('LONGTASK') || baseJs.includes('LONGTASK') || baseMod.includes('LONGTASK'), false);
  // the controllers' behaviour is unchanged: their text is the base text
  assert.equal(mod.slice(mod.indexOf('export const chatSettingsTalkEnabled')), baseMod.slice(baseMod.indexOf('export const chatSettingsTalkEnabled')));
  // EGDeskProcedureView.sys.mjs changed only copy in Z-C5 (D1/D5); no LONGTASK code entered it.
  const procCur = read('overlay/resources/EGDeskProcedureView.sys.mjs')
    .replace('절차를 실행해 주세요. {param}: {value}, …', '절차를 실행해줘. {param}: {value}, ...');
  const procBase = gitFile('overlay/resources/EGDeskProcedureView.sys.mjs');
  assert.equal(procCur.includes('LONGTASK'), false);
  assert.equal(procCur.slice(procCur.indexOf('export const PROCEDURE_NAME_MAX'), procCur.indexOf('const TALK_COPY = Object.freeze({')),
    procBase.slice(procBase.indexOf('export const PROCEDURE_NAME_MAX'), procBase.indexOf('const TALK_COPY = Object.freeze({')));
});
