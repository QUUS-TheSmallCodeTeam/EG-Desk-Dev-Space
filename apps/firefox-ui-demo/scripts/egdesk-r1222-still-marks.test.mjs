// At rest the desk is quiet: a locked card and a working line say so without blinking.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../overlay/CSS/eg-desk-surface.uc.css');
const js = read('../overlay/JS/eg-desk-surface.uc.js');
const polish = css.slice(css.lastIndexOf('/* EGD-DESIGN-V9-R1222-POLISH */') + 1 || css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH', css.indexOf('EGD-DESIGN-V9-R1222-POLISH-END') - 1), css.indexOf('EGD-DESIGN-V9-R1222-POLISH-END')).replace(/\/\*[\s\S]*?\*\//g, '');
const body = selector => polish.split('}').map(rule => rule.split('{')).find(([head]) => head.trim() === selector)?.[1] || '';

test('잠긴 카드의 테두리는 깜빡이지 않고 가만히 짙어진다', () => {
  const rule = body(':root.egd-design-virtual .egd-canvas-card.egd-card-hum:not(.egd-card-fullscreen)');
  assert.match(rule, /animation: none/);
  assert.match(rule, /box-shadow: [^;]*var\(--egdv-glow\)/);
});

test('잠긴 동안 자물쇠가 카드에 서 있다', () => {
  const src = js.slice(js.indexOf("el('div', { class: 'egd-card-lease-shield'"), js.indexOf('body.append(shield);'));
  assert.match(src, /deskIcon\('lock'\)/);
  assert.match(body(':root.egd-design-virtual .egd-card-lease-shield > *|*.egd-ui-icon'), /position: absolute/);
});

test('일하는 연결선은 깜빡이지 않는다', () => {
  assert.match(body(':root.egd-design-virtual:not([data-egd-motion="reduce"]) *|*.egd-desk-connector-path[data-connector-state="active"]'), /animation: none/);
});
