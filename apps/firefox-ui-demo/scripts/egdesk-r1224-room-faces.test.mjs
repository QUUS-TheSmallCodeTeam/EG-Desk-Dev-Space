// The faces of a room: an Agent's face put on a room joins it, a member's face put on the bare Desk leaves it, and ⌘Z takes either back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLayoutHistory } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ThreadMembers from '../overlay/resources/EGDeskThreadMembers.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const hand = cut('  // Who is in a room is one step of ⌘Z', "  // Agent DM / Board Thread, on the open conversation's head");
const steps = cut('      removeFromThread(threadId, memberName) {', '      async refreshAuthStatus() {');
const LINK = { profileId: 'p1', avatar: null };
const room = () => ({ id: 'r', type: 'group', participants: ['나', 'Codex', '구현 담당'], participantRoles: { 나: 'owner', Codex: 'admin', '구현 담당': 'member' }, participantAgents: { '구현 담당': LINK } });

test('leaving and joining a room are steps of the Desk undo, and a role given since stays', () => {
  const history = createLayoutHistory(), saves = [];
  const state = { codex: { threads: [room()] }, canvasLayoutHistory: history };
  const bridge = new Function('state', 'ThreadMembers', 'SELF_MEMBER', 'codexProfileCatalog', 'emit', 'saveBoardMembers', 'buildThreadSubtitle', `
    const getCodexThreadById = (codex, id) => codex.threads.find(thread => thread.id === id) || null;
    const updateThreadById = (id, next) => { state.codex.threads = state.codex.threads.map(thread => (thread.id === id ? next(thread) : thread)); };
    ${hand}
    return { ${steps} };`)(state, ThreadMembers, '나', { status: 'ready', profiles: [] }, () => {}, id => { saves.push(id); }, (type, names) => names.join());
  const now = () => state.codex.threads[0];
  const run = result => { assert.equal(bridge.applyRoomMemberStep(result.extra.roomMembers), true); };
  bridge.removeFromThread('r', '구현 담당');
  assert.deepEqual(now().participants, ['나', 'Codex']);
  assert.equal(history.top().label, 'room-member');
  state.codex.threads[0].participantRoles.Codex = 'member';
  run(history.undo());
  assert.deepEqual([now().participants, now().participantRoles, now().participantAgents], [['나', 'Codex', '구현 담당'], { 나: 'owner', Codex: 'member', '구현 담당': 'member' }, { '구현 담당': LINK }]);
  run(history.redo());
  assert.deepEqual(now().participants, ['나', 'Codex']);
  bridge.removeFromThread('r', 'Codex');
  assert.deepEqual([now().participants, history.size()], [['나', 'Codex'], { undo: 1, redo: 0 }], 'the last Agent stays, and nothing is written down');
  run(history.undo());
  bridge.removeFromThread('r', 'Codex');
  bridge.inviteToThread('r', 'codex');
  assert.deepEqual(now().participants, ['나', '구현 담당', 'Codex']);
  run(history.undo());
  assert.deepEqual(now().participants, ['나', '구현 담당']);
  state.codex.threads[0] = { ...now(), participants: ['나', '구현 담당', '다른 사람'] };
  assert.equal(history.undo().status, 'stale', 'a room that changed another way is left alone');
  assert.equal(saves.length, 7, 'every step is kept by the store too');
});

const page = `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html,body{margin:0;height:100%}#egd-canvas-viewport{position:fixed;inset:0}.egd-chat-card{position:absolute!important;left:100px;top:100px;width:400px;height:300px}
#list{position:absolute;left:200px;top:60px;width:120px;height:80px}</style></head><body><div id="egd-canvas-viewport" tabindex="-1"><div class="egd-chat-card" id="room">
<button class="egd-codex-thread-member egd-codex-thread-member-clickable" data-member="구현 담당" id="member" style="position:absolute;left:10px;top:10px"><span class="egd-codex-message-avatar">B</span></button>
<div class="egd-codex-thread-member-menu" id="list"><button id="row"><span class="egd-codex-message-avatar">V</span>검증 담당</button></div></div></div>
<script>window.hand = ${JSON.stringify(hand).replaceAll('<', '\\u003c')};</script></body></html>`;

test('a face follows the hand and lands where it is let go', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-room-faces-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(900, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(async () => {
        const calls = [], thread = { id: 'r', type: 'group' };
        let last = false;
        const el = (tag, props = {}, ...children) => { const node = document.createElement(tag); for (const [key, value] of Object.entries(props)) node.setAttribute(key, value); node.append(...children); return node; };
        const bridge = new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, ...args]); } });
        const { bindAgentFaceHand } = new Function('state', 'el', 'boardAgentsOn', 'designVirtualWatch', 'prefersReducedMotion', 'getCodexThreadById', 'ThreadMembers', 'SELF_MEMBER', 'boardNotice', 'boardAgentDropped', 'BoardAgents',
          `${window.hand}\nreturn { bindAgentFaceHand };`)({ codex: { hudView: 'conversation', activeThreadId: 'r' }, boards: { projections: {} }, codexBridge: bridge }, el, () => true, { isOn: () => true }, () => true,
          (_, id) => (id === 'r' ? thread : null), { removedThreadFields: () => (last ? null : {}) }, '나', text => calls.push(['notice', text]), () => {}, { regionAtPoint: () => null });
        const member = document.getElementById('member'), row = document.getElementById('row');
        bindAgentFaceHand(member, { key: 'agent:p1', profileId: 'p1', name: '구현 담당', member: '구현 담당', room: 'r' });
        bindAgentFaceHand(row, { key: 'agent:p2', profileId: 'p2', name: '검증 담당' });
        const looks = [];
        const go = (node, path, end = 'pointerup') => {
          const box = node.getBoundingClientRect(), from = [box.x + box.width / 2, box.y + box.height / 2];
          const send = (type, [x, y], target = window) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y }));
          send('pointerdown', from, node);
          path = path.map(at => (at === 'near' ? [from[0] + 3, from[1]] : at === 'aside' ? [from[0] + 9, from[1]] : at));
          for (const at of path) send('pointermove', at, document);
          const held = document.querySelector('.egd-agent-face-held');
          looks.push([held?.dataset.place ?? null, node.dataset.faceHeld ?? null, document.getElementById('room').dataset.agentDrop ?? null]);
          if (end === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          send('pointerup', path.at(-1), document);
          const took = calls.splice(0);
          looks.at(-1).push(took, document.querySelectorAll('.egd-agent-face-held').length);
        };
        go(member, ['near']);
        go(member, [[300, 350]]);
        go(member, [[700, 500]], 'Escape');
        go(member, [[700, 500]]);
        looks.push(document.activeElement.id);
        last = true;
        go(member, [[700, 500]]);
        go(row, ['aside']);
        go(row, [[300, 350]]);
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        return { looks, left: document.querySelectorAll('.egd-agent-face-held, [data-agent-drop], [data-face-held], [data-egd-agent-held]').length };
      });
    }, { prefix: 'egdesk-room-faces-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual(seen.looks, [
    [null, null, null, [], 0], // a press that hardly moved is still a press
    ['none', 'up', null, [], 0], // over its own room: back to its seat
    ['desk', 'out', null, [], 0], // Escape
    ['desk', 'out', null, [['removeFromThread', 'r', '구현 담당']], 0],
    'egd-canvas-viewport',
    ['desk', 'out', null, [['notice', '최소 1개의 Agent는 남아 있어야 합니다.']], 0],
    ['none', 'up', null, [], 0], // put back on the list
    ['room', 'up', 'true', [['inviteToThread', 'r', 'agent:p2']], 1],
  ]);
  assert.equal(seen.left, 0, 'nothing is left in the air');
});
