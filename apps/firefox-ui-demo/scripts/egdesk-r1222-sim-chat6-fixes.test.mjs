import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const end = css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN */'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */'));
const rule = selector => end.split('\n').find(line => line.startsWith(`${selector} {`)) || '';

test("the rows of '초대' and of a member's menu wear no window-system button frame, like the rows of the room's own menu", () => {
  const row = rule(':root.egd-design-virtual .egd-codex-thread-member-menu > .egd-codex-thread-member-menu-item');
  assert.match(row, /appearance: none/);
  assert.match(row, /border: 0/);
});

test("while the @ list is still offering names, the unfinished name is not called wrong", () => {
  assert.match(rule(':root.egd-design-virtual .egd-codex-footer:has(> .egd-codex-mention-menu:not([hidden])) .egd-board-chat-correction'), /display: none/);
});

test("in a room with several the '대화 목록으로' button stands clear of the grip and takes the press, as in a room with one", () => {
  const desk = ':root.egd-design-virtual[data-egd-edge-context-bar="1"][data-egd-card-chrome-layer="1"][data-egd-chat-header-single-line="1"] #egd-canvas-layer > .egd-chat-card:not(.egd-card-collapsed, .egd-side-dock-card):not(:has(> .egd-chat-card-head > .egd-board-suggest))';
  const body = selector => css.includes(`${selector} {`) ? css.slice(css.indexOf(`${selector} {`) + selector.length + 2).split('}')[0].replace(/\s+/g, ' ').trim() : '';
  for (const head of ['egd-codex-conversation-hud-head', 'egd-codex-thread-active-head'])
    assert.equal(body(`${desk}:has(> .egd-chat-card-body .${head} > .egd-codex-conversation-back) > .egd-chat-card-head > .egd-chat-card-header`), 'pointer-events: none !important;', head);
  // 10px of the head's own room and 22px here come to the 32px of the other head; the members under it keep the edge.
  assert.equal(body(`${desk} > .egd-chat-card-body .egd-codex-conversation-hud-head:has(> .egd-codex-conversation-back)`), 'padding-inline-start: 32px;');
  assert.equal(body(`${desk} > .egd-chat-card-body .egd-codex-thread-active-head > .egd-codex-conversation-back`), 'margin-inline-start: 22px;');
});
