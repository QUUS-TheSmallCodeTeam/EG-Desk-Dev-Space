// Round p design (lane STATESHAPE; philosophy gaps V6 and V7). Holds: (1) the V9-STATESHAPE CSS block is one marked block inside the
// look, before REVEAL; (2) the five purpose tokens are defined once, each derived from tokens that already exist (no colour of its own),
// and the focus token keeps the existing focus ring; (3) every selector is under the root class, paint only, colours and times from
// tokens; (4) the five states differ in shape (solid 2px selection, ring with halo for change, dashed for work, dotted for pointing);
// (5) a selected card keeps its selection line while the change ring runs, and the ring is set off from it; (6) reduced motion stops
// the two animations; (7) static off-identity: the lane commit equals the base apart from the block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '38dd025c';
const LANE_COMMIT = 'ddabd671';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const css = readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-STATESHAPE-BEGIN */', END = '/* EGD-DESIGN-V9-STATESHAPE-END */\n\n';
const REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const ROOT = ':root.egd-design-virtual';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
const bare = strip(block);
const keyframes = [...bare.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ name: m[1], body: m[2] }));
const rules = [...bare.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2].trim().replace(/\s+/g, ' ') }));
const decl = body => Object.fromEntries(body.split(';').map(s => s.trim()).filter(Boolean).map(l => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
const rule = part => rules.find(r => r.selector.includes(part));
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const TOKENS = ['selected', 'focus', 'changed', 'working', 'hover'];

test('the block is one marked block inside the look, before REVEAL, and nothing of the lane is outside it', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  assert.equal(css.split('STATESHAPE').length - 1, block.split('STATESHAPE').length - 1);
  // Outside the block only four more things are drawn as at work: the slip of what is being done, the small picture of a Board where a card is at work,
  // the row of a conversation while its answer is being written, and the card on the Desk that shows that conversation.
  const atWork = css.split('\n').filter(line => /^:root\.egd-design-virtual .*(\[data-slip="running"\]|\.egd-board-mini\[data-working\]|\[data-room-state="working"\]|\.egd-chat-card\[data-egd-at-work\]:not\([^)]*\)::before) \{.*outline: (2px|calc\(2px \/ var\(--egd-camera-zoom, 1\)\)) dashed var\(--egdv-state-working\)/.test(line));
  assert.equal(atWork.length, 4);
  assert.equal(css.split('--egdv-state-').length - 1, block.split('--egdv-state-').length - 1 + atWork.length, 'the state tokens are used only in the block');
  assert.doesNotMatch(block, /\u2014|\/Users\//);
});

test('the five purpose tokens are defined once, derived from existing tokens', () => {
  const defs = [...bare.matchAll(/(--egdv-state-[a-z-]+)\s*:\s*([^;]+);/g)];
  const names = defs.map(m => m[1]);
  assert.equal(new Set(names).size, names.length, 'each token is defined once');
  for (const t of TOKENS) assert.ok(names.includes(`--egdv-state-${t}`), t);
  const root = rules.find(r => r.selector === ROOT);
  assert.ok(root, 'defined under the root class');
  for (const [, name, value] of defs) {
    assert.ok(root.body.includes(`${name}:`), `${name} under the root class`);
    assert.match(value, /var\(--egdv?-[a-z0-9-]+\)/, `${name} derived from an existing token`);
    assert.doesNotMatch(value, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `${name} has no colour of its own`);
    for (const used of value.matchAll(/var\((--egdv?-[a-z0-9-]+)\)/g)) {
      if (used[1].startsWith('--egdv-state-')) continue;
      assert.ok(css.slice(0, begin).includes(`${used[1]}:`), `${used[1]} exists before the block`);
    }
  }
  assert.match(root.body, /--egdv-state-focus: var\(--egd-focus-outline\);/, 'the focus ring keeps its value');
  assert.match(css, /--egd-focus-outline: var\(--egd-focus-outline-width\) solid var\(--egd-focus-outline-color\);/);
  assert.match(root.body, /--egdv-state-selected: var\(--egd-card-selection\);/);
  assert.match(root.body, /--egdv-state-changed: var\(--egdv-fx-ring\);/);
});

test('every selector is under the root class; paint only; colours and times from tokens', () => {
  assert.ok(rules.length >= 8);
  for (const r of rules) {
    for (const part of r.selector.split(/,(?![^(]*\))/)) assert.ok(part.trim().startsWith(ROOT), part);
    for (const [property, value] of Object.entries(decl(r.body))) {
      assert.ok(/^--egdv-state-/.test(property) || ['border-color', 'outline', 'outline-offset', 'box-shadow', 'animation-name', 'animation-duration', 'animation-timing-function', 'animation-iteration-count', 'animation'].includes(property), `paint only: ${property}`);
      assert.doesNotMatch(value, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `no colour of its own: ${value}`);
      if (property === 'animation-duration') assert.match(value, /^2400ms$/);
    }
  }
  assert.doesNotMatch(bare, /transform|width:|height:|margin|padding|position|left:|top:|display|opacity|visibility|content|z-index/);
  assert.equal(bare.match(/prefers-reduced-motion/g), null, 'the look keeps its one system reduced-motion rule');
});

test('the states differ in shape', () => {
  const sel = decl(rule(`${ROOT} .egd-canvas-card.egd-entity-selected:not(.egd-entity-active, .egd-card-fullscreen)`).body);
  assert.match(sel.outline, /^calc\(2px \/ var\(--egd-camera-zoom, 1\)\) solid var\(--egdv-state-selected\)$/);
  assert.equal(sel['outline-offset'], '0');
  const both = decl(rule('.egd-talkfx-pulse.egd-entity-selected:not(').body);
  assert.match(both['box-shadow'], /var\(--egdv-state-gap\), 0 0 0 calc\(8px \* var\(--egdv-fx-s\)\) var\(--egdv-state-changed\), 0 0 0 calc\(14px/, 'change: a ring 3px wide (5px to 8px) with a halo outside it, set off from the selection line by a gap');
  assert.equal(both['animation-name'], 'egdv-stateshape-change');
  const work = decl(rule('data-egd-agent-on="working"]):not(').body);
  assert.match(work.outline, /dashed var\(--egdv-state-working\)$/);
  assert.match(work['outline-offset'], /6px/);
  assert.equal(work['animation-iteration-count'], 'infinite');
  const point = decl(rule(`${ROOT} .egd-canvas-card.egd-entity-suggested:not(.egd-entity-active)`).body);
  assert.match(point.outline, /dotted var\(--egdv-state-hover\)$/);
  assert.match(point['outline-offset'], /3px/);
  const shapes = new Set(['solid', 'dashed', 'dotted']);
  for (const word of [sel.outline, work.outline, point.outline].map(o => o.match(/\b(solid|dashed|dotted)\b/)[1])) assert.ok(shapes.delete(word), `each line style is used by one state: ${word}`);
  // the focus ring is not painted again here: the base focus selectors keep consuming the canonical outline (DSN-03)
  assert.equal(rule(':focus-visible'), undefined);
});

test('the working line is shown only with the Agent mark, and only where no other mark of the card is', () => {
  const sel = rule('data-egd-agent-on="working"]):not(').selector;
  assert.match(sel, /:has\(> \.egd-codex-message-avatar\.egd-agent-on\[data-egd-agent-on="working"\]\)/);
  for (const other of ['.egd-entity-selected', '.egd-entity-active', '.egd-entity-suggested', '.egd-talkfx-pulse', '.egd-card-fullscreen']) assert.ok(sel.includes(other), other);
});

test('keyframes: paint only; reduced motion stops both animations', () => {
  assert.deepEqual(keyframes.map(k => k.name).sort(), ['egdv-stateshape-change', 'egdv-stateshape-working']);
  for (const k of keyframes) assert.doesNotMatch(k.body, /transform|width|height|margin|padding|top|left|opacity|display/);
  assert.match(bare, /:root\.egd-design-virtual\[data-egd-motion="reduce"\] \.egd-canvas-card:has\(> \.egd-codex-message-avatar\.egd-agent-on\[data-egd-agent-on="working"\]\) \{ animation: none !important; \}/);
  assert.match(bare, /:root\.egd-design-virtual\[data-egd-motion="reduce"\] \.egd-desk-window\.egd-talkfx-pulse\.egd-entity-selected \{ animation: none !important; \}/);
  // still states exist without the animation: the working line and the ring both paint by themselves
  assert.match(bare, /outline: calc\(2px \/ var\(--egd-camera-zoom, 1\)\) dashed var\(--egdv-state-working\)/);
});

test('static off-identity: the lane commit equals the base apart from the block and the registrations', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), laneCss = gitFile(LANE_COMMIT, CSS_REL);
  if (!baseCss || !laneCss) return t.skip('base or lane commit not in this checkout');
  const b = laneCss.indexOf(BEGIN), e = laneCss.indexOf(END);
  assert.ok(b > 0 && e > b);
  assert.equal(laneCss.slice(0, b) + laneCss.slice(e + END.length), baseCss, 'outside the block the stylesheet is the base');
  for (const rel of ['overlay/JS/eg-desk-surface.uc.js', 'overlay/resources/EGDeskTalkFx.sys.mjs', 'overlay/resources/EGDeskAgentOn.sys.mjs']) assert.equal(gitFile(LANE_COMMIT, rel), gitFile(BASE_COMMIT, rel), `${rel} is the base`);
});
