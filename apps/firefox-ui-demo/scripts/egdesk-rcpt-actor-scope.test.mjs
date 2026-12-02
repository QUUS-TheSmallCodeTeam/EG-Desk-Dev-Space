// Round p (Main, real window 19:50): the RCPTACTOR section called membrainModule(), which is declared inside mountCodexHUD; at the top level the
// call threw and the catch hid it, so no face was ever drawn. The section must reach the module without that inner function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const section = js.slice(js.indexOf('  // EGD-DESIGN-V9-RCPTACTOR-JS-BEGIN'), js.indexOf('  // EGD-DESIGN-V9-RCPTACTOR-JS-END'));
test('membrainModule is declared at the top level, before the RCPTACTOR section and outside mountCodexHUD', () => {
  const decl = "  function membrainModule() { return ChromeUtils.importESModule('chrome://userchrome/content/EGDeskMembrainOntology.sys.mjs'); }";
  assert.equal(js.split(decl).length - 1, 1, 'declared once, at two-space (top-level) indent');
  const at = js.indexOf(decl), sec = js.indexOf('  // EGD-DESIGN-V9-RCPTACTOR-JS-BEGIN'), hud = js.indexOf('  function mountCodexHUD(');
  assert.ok(at > 0 && at < sec && sec < hud, 'declared before the section, which sits before mountCodexHUD');
});
test('RCPTACTOR draws the face for a room with two Agents (module reached through the top-level membrainModule)', () => {
  const calls = [];
  const fake = { multiAgentRoom: (msgs) => new Set(msgs.filter(m => m.role === 'assistant').map(m => m.author)).size > 1, placeReceiptActor: (block, o) => { calls.push(o.name); return { ok: true }; } };
  const fn = new Function('designLookOn', 'codexMessageAuthorLabel', 'codexMessageAvatarFace', 'AgentIdentityView', 'el', 'membrainModule', section + '\nreturn receiptActorMark;')(
    () => true, m => m.author, () => ({ photo: null, text: 'B', toneClass: '' }), { messageAuthorAvatar: () => null }, () => ({}), () => fake);
  const thread = { messages: [{ role: 'assistant', author: 'Codex' }, { role: 'assistant', author: 'Basic Tool Operator' }] };
  assert.deepEqual(fn({}, thread, { role: 'assistant' }, 'Basic Tool Operator'), { ok: true });
  assert.deepEqual(calls, ['Basic Tool Operator']);
});
