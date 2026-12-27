// A field of a memo in hand is told by one ring, on the desk and in the side panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const memo = `<div class="egd-canvas-card egd-memo-card" style="width:300px;height:400px"><div class="egd-memo-body">
  <textarea class="egd-memo-text"></textarea><input class="egd-memo-reply-input"><input class="egd-memo-ask-question"><select class="egd-memo-ask-agent"><option>Codex</option></select></div></div>`;

test('옆 패널 메모의 입력 칸은 초점선 하나만 두르고, 자판으로 와도 보인다', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-memo-ring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><html class="egd-design-virtual"><style>${css} * { transition: none !important }</style>
    <div id="egd-canvas-layer">${memo}</div><div id="egd-side-dock"><div class="egd-side-dock-stage">${memo.replace('egd-memo-card', 'egd-memo-card egd-side-dock-card egd-entity-active egd-entity-selected')}</div></div></html>`);
  const fields = await withHeadlessGecko(async session => {
    await session.navigate(`file://${file}`);
    return session.call(() => ['light', 'dark'].flatMap(theme => {
      document.documentElement.dataset.egdTheme = theme;
      return [...document.querySelectorAll('textarea, input, select')].map(field => {
        field.focus({ focusVisible: true });
        const style = getComputedStyle(field);
        const seen = color => color !== 'transparent' && !/, 0\)$/.test(color);
        return { name: `${theme} ${field.closest('#egd-side-dock') ? 'panel' : 'desk'} ${field.className}`, shown: field.matches(':focus-visible'),
          ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2 && seen(style.outlineColor), edge: parseFloat(style.borderTopWidth) > 0 && seen(style.borderTopColor), glow: style.boxShadow !== 'none' };
      });
    }));
  });
  assert.equal(fields.length, 16);
  for (const field of fields) assert.deepEqual(field, { name: field.name, shown: true, ring: true, edge: false, glow: false });
});
