// Round o design (lane FAKELIVE; philosophy P7: no live dot, progress, pulse or number that is not bound to a real state).
// Holds: (1) the V9-FAKELIVE block is one marked block inside the look, before REVEAL, every selector under the root class, tokens only,
//   paint only; (2) every animation of the look is listed here with the state that sets it, and that state is in the selector of the
//   rule that starts it (or in this block's rule that stops it); a new animated rule that is not listed fails this file;
//   (3) the two unbound marks are bound or quiet; (4) the other indicators (rings, dots, badges) keep their state source in the surface;
//   (5) static off-identity against the base commit: only this block is added, no script of this lane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'bd306cdd';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-FAKELIVE-BEGIN */', END = '/* EGD-DESIGN-V9-FAKELIVE-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const ROOT = ':root.egd-design-virtual';
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
const gitFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const look = css.slice(css.indexOf(LOOK_BEGIN), css.indexOf(LOOK_END));
const block = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
function splitTop(text) { const out = []; let depth = 0, from = 0; for (let i = 0; i < text.length; i++) { const c = text[i]; if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--; else if (c === ',' && depth === 0) { out.push(text.slice(from, i)); from = i + 1; } } out.push(text.slice(from)); return out.map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean); }
const flat = text => text.replace(/\s+/g, ' ');

// Every rule of the look that starts an animation: keyframes name -> selectors that start it.
function animatedRules(text) {
  const out = new Map(), re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(strip(text)))) {
    const named = m[2].match(/animation(?:-name)?:\s*(egdv?-[\w-]+)/);
    if (named) out.set(named[1], [...(out.get(named[1]) || []), flat(m[1]).trim()]);
  }
  return out;
}
// The state (a class or attribute the surface writes for exactly that fact) that must be in the starting selector.
const ANIMATED = new Map([
  ['egdv-card-hum', '.egd-card-hum'], // the input handler's class, taken off after the idle time
  ['egdv-record-mark-box', '.egd-ontology-record-mark'], ['egdv-record-mark-row', '.egd-ontology-record-mark'],
  ['egdv-onto-open', '[data-egd-onto-open]'], ['egdv-onto-log', '[data-egd-onto-log-open]'],
  ['egdv-talkfx-pulse', '.egd-talkfx-pulse'], ['egdv-talkfx-in', '.egd-talkfx-in'],
  ['egdv-fxstrong-ring', '.egd-talkfx-pulse'], ['egdv-fxstrong-card-ring', '.egd-talkfx-pulse'], ['egdv-fxstrong-card-edge', '.egd-talkfx-pulse'],
  ['egdv-fxstrong-name-control', '.egd-talkfx-name'], ['egdv-fxstrong-name', '.egd-talkfx-name'], ['egdv-fxstrong-name-out', '[data-egd-fx-was]'],
  ['egdv-memfx-gain', '.egd-memfx-gain'], ['egdv-memfx-fade', '.egd-memfx-fade'],
  ['egdv-agenton-breathe', '.egd-agent-on'], // plus this block: only with data-egd-agent-on working or done
  ['egdv-agenton-ring', '[data-egd-agent-on="done"]'],
  ['egdv-loadshape-breathe', '[data-egd-load="loading"]'], // also data-state loading, per selector of the list
  ['egdv-flyfx-go', '.egd-flyfx-token'], ['egdv-flyfx-arrive', '.egd-flyfx-arrive'],
  ['egdv-conflictvis-pulse', '.egd-ontology-conflict-change'], // round o (Main, after merging CONFLICTVIS): one ring when a new supersede or contradict appears
  ['egdv-steadylog-sweep', '[data-status="restoring"]'],
  ['egdv-stateshape-change', '.egd-talkfx-pulse'], // round p STATESHAPE: the change ring of a selected card, set off from its selection line
  ['egdv-stateshape-working', '.egd-agent-on'], // round p STATESHAPE: dashed line of a card an Agent works on (data-egd-agent-on="working")
  ['egdv-longtask-breathe', '[data-egd-judging="wait"]'], // round p (LONGTASK): the dots under an answer while a talk judgment for it is in flight
  ['egdv-connector-pulse', '[data-connector-state="active"]'], // Phase 1-2 CANVASTOOLS: magnetic connector stroke pulse only when data-connector-state="active"
  ['egdv-longwait-in', '.egd-longwait-line'], // round p batch 2 (LONGWAIT): the line a File or Terminal card shows after 10 seconds of waiting (one fade-in, not infinite)
  ['egdv-onsite-leave', '[data-egd-onsite-state="done"]'], // the mark that the Agent works on this card goes once, when it is done
]);

test('the V9-FAKELIVE block: one marked block inside the look, before REVEAL, root class, tokens, paint only', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  assert.equal(css.split('FAKELIVE').length - 1, block.split('FAKELIVE').length - 1, 'nothing of the lane outside its block');
  const bare = strip(block), rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  assert.equal(rules.length, 2);
  for (const [, selector, body] of rules) {
    for (const part of splitTop(selector)) assert.ok(part.startsWith(ROOT), part);
    for (const line of body.split(';').map(s => s.trim()).filter(Boolean)) {
      const [property, value] = [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()];
      assert.ok(['animation-name', 'background', 'box-shadow'].includes(property), `paint only: ${property}`);
      if (property === 'background') assert.match(value, /^var\(--egdv?-[a-z0-9-]+\)$/);
      assert.doesNotMatch(value, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\d+m?s\b/i);
    }
  }
  assert.doesNotMatch(bare, /transform|@keyframes|width|height|margin|padding|position|left|top|display|opacity|visibility|content/);
  assert.doesNotMatch(block, /\u2014|\/Users\//);
  assert.equal(js.includes('FAKELIVE'), false, 'no script: the state attributes already exist');
});

test('every animation of the look is listed with the state that sets it, and that state is in its starting selector', () => {
  const found = animatedRules(look.replace(block, ''));
  for (const [name, selectors] of found) {
    assert.ok(ANIMATED.has(name), `animation not listed with a state: ${name}`);
    for (const selector of selectors) assert.ok(selector.includes(ANIMATED.get(name)) || (name === 'egdv-loadshape-breathe' && /data-state="loading"|egd-ontology-loading/.test(selector)), `${name}: ${selector}`);
  }
  for (const name of ANIMATED.keys()) assert.ok(found.has(name), `no longer animated: ${name}`);
  // the three infinite marks outside the keyframes of the look are bound to a state class too
  assert.match(css, /\.egd-canvas-card\.egd-card-hum:not\(\.egd-card-fullscreen\) \{ animation: egd-card-hum 450ms ease-in-out infinite; \}/);
  assert.match(css, /\.egd-browser-loading \.egd-card-progress::before \{[^}]*animation: egd-browser-progress 1\.1s ease-in-out infinite;/);
  assert.match(css, /\.egd-codex-typing-dots span \{[^}]*animation: egd-typing-bounce 1\.2s infinite;/);
  // infinite animations of the look: exactly these, each with a state
  const infinite = [...strip(look.replace(block, '')).matchAll(/([^{}]+)\{([^{}]*animation-iteration-count:\s*infinite[^{}]*)\}/g)].map(m => m[2].match(/animation-name:\s*(egdv-[\w-]+)/)?.[1]).sort();
  assert.deepEqual(infinite, ['egdv-agenton-breathe', 'egdv-connector-pulse', 'egdv-loadshape-breathe', 'egdv-longtask-breathe', 'egdv-stateshape-working', 'egdv-steadylog-sweep']);
});

test('the Agent face breathes only with a state; the Board dot of the top bar is a still quiet dot', () => {
  const b = flat(strip(block));
  assert.match(b, /\.egd-agent-on:not\(\[data-egd-agent-on="working"\], \[data-egd-agent-on="done"\]\) \{ animation-name: none; \}/);
  assert.match(b, /\.egd-rail-desk-dot \{ background: var\(--egd-outline\); box-shadow: none; \}/);
  // the state attribute exists in the helper: written 'working' on creation and 'done' when the work stops
  const agentOn = read('overlay/resources/EGDeskAgentOn.sys.mjs');
  assert.match(agentOn, /setAttribute\(AGENTON_STATE_ATTR, 'working'\)/); assert.match(agentOn, /setAttribute\(AGENTON_STATE_ATTR, 'done'\)/);
  assert.match(css, /AGENTON_STATE_ATTR|data-egd-agent-on="done"/);
  // the dot is built without any state, the unsaved fact is the badge beside it
  assert.match(js, /el\('span', \{ class: 'egd-rail-desk-dot' \}\),/);
  assert.match(js, /class: 'egd-rail-dirty-badge', hidden: !state\.agenda\.dirty \}, '저장 안 됨'\)/);
});

test('the other indicators keep their source of truth in the surface', () => {
  // top bar rings: a measured fill only, else the plain ring marked unmeasured, a still arc rounded to the number shown
  assert.match(js, /put\(`\$\{spec\.id\}:unmeasured`, !measured, \(off\) => ring\.classList\.toggle\('egd-resource-unmeasured', off\)\)/);
  assert.match(js, /measured \? `\$\{Math\.round\(Math\.min\(100, metric\.percent\)\)\}%` : '0%'/);
  assert.match(css, /\.egd-resource-ring\.egd-resource-unmeasured \{ background: var\(--egd-outline\); \}/);
  // browser loading line: the class follows the loading state
  assert.match(js, /card\.classList\.toggle\('egd-browser-loading', !!browserState\.loading\)/);
  // selection hum: a class that a timer takes off
  assert.match(js, /window\.setTimeout\(\(\) => \{ humStopTimers\.delete\(card\); card\.classList\.remove\('egd-card-hum'\); \}, HUM_IDLE_MS\)/);
  // streaming dots exist only while the message streams; the run end turns a streaming message into partial or complete
  assert.match(js, /message\.status === 'streaming' && message\.role === 'assistant' && activeThread\.profileEnabled === true/);
  const chatState = read('overlay/resources/EGDeskChatState.sys.mjs');
  assert.match(chatState, /if \(message\.status === 'streaming'\) message\.status = run\.status === 'completed' \? 'complete' : 'partial';/);
  // settings status dot, subagent dot: a state class each
  assert.match(js, /egd-settings-status-dot-\$\{status\.usable \? 'ok' : 'off'\}/);
  assert.match(js, /egd-codex-subagent-dot egd-codex-subagent-dot-\$\{display\.status\}/);
});

test('static off-identity: only the block is added to the stylesheet, the surface script is the base text', t => {
  const baseCss = gitFile(CSS_REL), baseJs = gitFile(JS_REL);
  if (!baseCss || !baseJs) return t.skip('base commit not in this checkout');
  // Round o (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes change these files too)
  let css, js; try { css = execGitSyncCached(['show', `5e00a352:./${CSS_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); js = execGitSyncCached(['show', `5e00a352:./${JS_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return t.skip('lane commit not in this checkout'); }
  const read = rel => execGitSyncCached(['show', `5e00a352:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  assert.equal(baseCss.includes('FAKELIVE'), false);
  assert.equal(css.replace(`${block}\n\n`, ''), baseCss, 'the stylesheet is the base text plus the block');
  assert.equal(js, baseJs, 'the surface script is the base text');
  for (const rel of ['overlay/resources/EGDeskAgentOn.sys.mjs', 'overlay/resources/EGDeskChatState.sys.mjs']) assert.equal(read(rel), gitFile(rel), rel);
});
