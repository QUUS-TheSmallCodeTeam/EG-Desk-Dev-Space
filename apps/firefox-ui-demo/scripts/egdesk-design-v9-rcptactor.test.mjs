// Round p design (lane RCPTACTOR; philosophy P16, gap V16). Holds: (1) in a room where more than one Agent has answered, the receipt block starts
// with one mark: the avatar look of the answer row, the Agent's name as tooltip and accessible name; (2) the Agent is the author of the answer the
// block belongs to; (3) a room with one Agent is unchanged; (4) the CSS is one marked block inside the look, before REVEAL, every selector under
// the root class; (5) the JS is one marked section plus one guarded hook line, with the look off nothing is read or written; (6) outside the
// marked ranges and the hook line the lane commit equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { multiAgentRoom, placeReceiptActor, placeReceipts } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '38dd025c';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const git = args => { try { return execGitSyncCached(args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', MJS_REL = 'overlay/resources/EGDeskMembrainOntology.sys.mjs';
const css = read(CSS_REL), js = read(JS_REL);
const CB = '/* EGD-DESIGN-V9-RCPTACTOR-BEGIN */', CE = '/* EGD-DESIGN-V9-RCPTACTOR-END */';
const JB = '// EGD-DESIGN-V9-RCPTACTOR-JS-BEGIN', JE = '// EGD-DESIGN-V9-RCPTACTOR-JS-END';
const HOOK = "receiptActorMark(receiptBlock, activeThread, message, author);";
const LIVE_HOOK = "receiptActorMark(receiptBlock, thread, message, author);";
const cutRange = (src, a, b) => { const from = src.indexOf(a), to = src.indexOf(b, from); assert.ok(from >= 0 && to > from, a); const lineStart = src.lastIndexOf('\n', from) + 1; return src.slice(0, lineStart) + src.slice(src.indexOf('\n', to) + 1); };
const cutHook = src => src.split('\n').filter(line => !line.includes(HOOK)).join('\n');

const makeEl = () => (tag, props = {}, ...children) => {
  const node = { tag, props, cls: props.class, data: props.data || {}, children: children.flat().filter(c => c != null), parentNode: null,
    insertBefore(child, ref) { child.parentNode = node; const i = ref ? node.children.indexOf(ref) : -1; node.children.splice(i < 0 ? node.children.length : i, 0, child); },
    get firstChild() { return node.children[0] || null; } };
  node.children.forEach(c => { if (typeof c === 'object') c.parentNode = node; });
  return node;
};
const find = (node, testid) => node.children.find(c => c?.data?.testid === testid) || null;
const answer = (id, name) => ({ id, role: 'assistant', author: name });
const label = m => m.author;
const stackWithBlock = el => {
  const stack = el('div', {});
  stack.insertBefore = el('div', {}).insertBefore;
  const owner = el('div', {});
  return placeReceipts(owner, [{ testid: 'chat-membrain-receipt', text: 'x', state: 'recorded' }], { el, answerId: 'a1' });
};

test('the mark shows only where more than one Agent has answered', () => {
  assert.equal(multiAgentRoom([answer('1', 'A'), answer('2', 'A')], label), false);
  assert.equal(multiAgentRoom([{ role: 'user', author: 'me' }, answer('1', 'A')], label), false, 'a person is not an Agent');
  assert.equal(multiAgentRoom([answer('1', 'A'), { role: 'user', author: 'me' }, answer('2', 'B')], label), true);
  assert.equal(multiAgentRoom([], label), false); assert.equal(multiAgentRoom(null, label), false); assert.equal(multiAgentRoom([answer('1', 'A')], null), false);
});

test('the actor is the author of the answer the block belongs to, with name as tooltip and accessible name', () => {
  const el = makeEl();
  const messages = [answer('1', 'Mina'), answer('2', 'Jun')];
  assert.equal(multiAgentRoom(messages, label), true);
  for (const m of messages) {
    const block = stackWithBlock(el);
    const mark = placeReceiptActor(block, { el, name: label(m), text: label(m).slice(0, 1), toneClass: ' egd-profile-avatar-tone-1' });
    assert.equal(block.children[0], mark, 'first child of the block');
    assert.equal(mark.props.role, 'img'); assert.equal(mark.props['aria-label'], label(m)); assert.equal(mark.props.title, label(m));
    assert.match(mark.cls, /egd-codex-message-avatar/); assert.match(mark.cls, /egd-profile-avatar-tone-1/); assert.equal(mark.children[0], label(m).slice(0, 1));
    assert.equal(mark.data.testid, 'chat-receipt-actor');
  }
});

test('a photo face draws the image with no alt text; no name or no block draws nothing', () => {
  const el = makeEl(), block = stackWithBlock(el);
  const mark = placeReceiptActor(block, { el, name: 'Mina', photo: 'file:///x.png', toneClass: ' egd-profile-avatar-photo' });
  assert.equal(mark.children[0].tag, 'img'); assert.equal(mark.children[0].props.alt, ''); assert.equal(mark.children[0].props.src, 'file:///x.png');
  assert.equal(placeReceiptActor(stackWithBlock(el), { el, name: '' }), null);
  assert.equal(placeReceiptActor(null, { el, name: 'A' }), null);
  assert.equal(placeReceiptActor(stackWithBlock(el), { name: 'A' }), null);
});

test('a Direct message room (one Agent) gets no mark: the surface calls the mark only when multiAgentRoom is true', () => {
  const section = js.slice(js.indexOf(JB), js.indexOf(JE));
  assert.match(section, /if \(!designLookOn\(\) \|\| message\?\.role !== 'assistant' \|\| !membrainModule\(\)\.multiAgentRoom\(thread\?\.messages, codexMessageAuthorLabel\)\) return null;/);
  assert.match(section, /messageAuthorAvatar\(message, author, null\)/);
  assert.match(section, /try \{[\s\S]*\} catch \{ return null; \}/, 'a throw never cuts the draw short');
});

test('the JS is one marked section and one typeof-guarded hook line; look off reads only', () => {
  assert.equal(js.split(JB).length - 1, 1); assert.equal(js.split(JE).length - 1, 1);
  const hooks = js.split('\n').filter(l => l.includes(LIVE_HOOK));
  assert.equal(hooks.length, 1);
  assert.match(hooks[0], /if \(receiptBlock && typeof receiptActorMark === 'function'\) receiptActorMark\(/);
  const section = js.slice(js.indexOf(JB), js.indexOf(JE));
  assert.doesNotMatch(section, /setTimeout|setInterval|classList|setAttribute|requestAnimationFrame|dataset/);
  assert.ok(section.indexOf('designLookOn()') < section.indexOf('placeReceiptActor'), 'the look is read before anything is written');
});

test('CSS is one block inside the look, before REVEAL, every selector under the root class, tokens only', () => {
  const look = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), lookEnd = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  const b = css.indexOf(CB), e = css.indexOf(CE), reveal = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  assert.ok(look < b && b < e && e < reveal && reveal < lookEnd, 'inside the look, before REVEAL');
  assert.equal(css.split('EGD-DESIGN-V9-RCPTACTOR').length - 1, 2);
  // Round p (Main, after merging): other lanes insert their blocks before REVEAL too; only whole V9 blocks may stand between
  assert.match(css.slice(e + CE.length, reveal).trim(), /^(\/\* EGD-DESIGN-V9-[A-Z0-9]+-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-[A-Z0-9]+-END \*\/\s*)*$/, 'only whole V9 blocks stand between this block and REVEAL');
  const bare = css.slice(b, e).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => m[1].trim());
  assert.ok(rules.length >= 2);
  for (const sel of rules) assert.ok(sel.startsWith(':root.egd-design-virtual ') && !sel.includes(','), sel);
  assert.doesNotMatch(bare, /!important|#[0-9a-f]{3,8}\b|rgba?\(|transition|animation/i);
  assert.match(bare, /\.egd-codex-receipt-actor/);
});

test('off identity: outside the marked ranges and the hook line the lane commit equals the base commit', t => {
  const lane = git(['log', '-1', '--format=%H', '--grep=Round p RCPTACTOR', 'HEAD']);
  if (!lane || !lane.trim() || git(['cat-file', '-e', BASE]) === null) return t.skip('base or lane commit not in this checkout');
  const at = (c, rel) => git(['show', `${c.trim()}:./${rel}`]);
  const baseCss = at(BASE, CSS_REL), laneCss = at(lane, CSS_REL), baseJs = at(BASE, JS_REL), laneJs = at(lane, JS_REL);
  assert.equal(cutRange(laneCss, CB, CE).replace("\n\n\n/* EGD-DESIGN-V9-REVEAL", "\n\n/* EGD-DESIGN-V9-REVEAL"), baseCss);
  assert.equal(cutHook(cutRange(laneJs, JB, JE)), baseJs);
  const baseMjs = at(BASE, MJS_REL), laneMjs = at(lane, MJS_REL);
  assert.equal(cutRange(laneMjs, '// EGD-RCPTACTOR-BEGIN', '// EGD-RCPTACTOR-END').replace(/\n+$/, ''), baseMjs.replace(/\n+$/, ''));
});

test('added lines carry no em dash, home path or email', () => {
  for (const [rel, src] of [[CSS_REL, css.slice(css.indexOf(CB), css.indexOf(CE))], [JS_REL, js.slice(js.indexOf(JB), js.indexOf(JE)) + js.split('\n').filter(l => l.includes(LIVE_HOOK)).join('\n')]]) {
    assert.doesNotMatch(src, /\u2014|\/Users\/|@[a-z0-9-]+\.[a-z]{2,}/i, rel);
  }
});
