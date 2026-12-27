// Paint of two terminal states: the pressed pin on the dark head, and the card a terminal waits as after a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const block = css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN */'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */'));

test('옆 패널에 있는 터미널의 눌린 압정은 밝은 바탕 위의 밝은 그림이 아니다', () => {
  const face = block.match(/\.egd-terminal-card \.egd-desk-window-pin-side\[aria-pressed="true"\] \{ background: ([^;]+); \}/)?.[1];
  assert.equal(face, 'color-mix(in srgb, var(--egd-terminal-ink) 18%, transparent)', 'the face is a tint of the terminal, not the light chip of the other cards');
});

test('다시 켠 뒤 열기를 기다리는 터미널 카드는 위쪽 모서리도 다른 카드처럼 둥글다', () => {
  const rule = block.match(/\[data-egd-edge-context-bar="1"\][^{}\n]*\[data-testid="board-missing-member"\][^{}\n]*\{([^}]*)\}/)?.[1];
  for (const corner of ['left', 'right']) assert.ok(rule?.includes(`border-top-${corner}-radius: var(--egdv-radius-card)`), corner);
});
