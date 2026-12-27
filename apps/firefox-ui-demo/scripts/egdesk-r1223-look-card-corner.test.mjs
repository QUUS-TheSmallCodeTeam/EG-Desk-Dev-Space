// The look rounds a card more than the state-token rule under it does, and it may set only its own values (egdesk-design-virtual.test.mjs).
// So it sets the corners on the card and leaves that rule and its values alone: whatever else reads them keeps its size. The rule tests read
// the text of the stylesheet; this one measures what Firefox makes of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const card = (id, kind, inside) => `<div id="${id}" class="egd-canvas-card ${kind}">${inside}</div>`;
const page = `<!doctype html><html class="egd-design-virtual egd-state-token-unification" data-egd-state-token-unification="1"><head><meta charset="utf-8"><style>${css}</style></head><body>
<div id="egd-canvas-viewport" data-egd-state-token-unification="1"><div id="egd-canvas-layer">
${card('plain', 'egd-browser-card', '<div class="egd-card-header"></div><div class="egd-card-body"></div>')}
${card('chat', 'egd-chat-card', '<div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div><div class="egd-chat-card-body"></div>')}
${card('folded', 'egd-card-collapsed', '<div class="egd-card-header"></div>')}
</div></div>
<div id="egd-dock"></div><div id="egd-preset-bag"></div><div id="egd-zoom-indicator"></div><div id="egd-agenda-switcher"></div><div id="egd-desk-minimap"></div>
</body></html>`;

test('the look rounds cards at 18px with 17px inside, and switching it changes no value of the looks under it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-corner-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  const names = [...new Set(css.match(/--egd-[\w-]+(?=\s*:)/g))];
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call((names) => {
        const corners = selector => { const s = getComputedStyle(document.querySelector(selector));
          return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].join(' '); };
        const look = () => ({
          corners: Object.fromEntries(['#plain', '#plain > .egd-card-header', '#plain > .egd-card-body', '#chat', '#chat .egd-chat-card-header', '#chat > .egd-chat-card-body',
            '#folded', '#folded > .egd-card-header'].map(selector => [selector, corners(selector)])),
          values: [...document.querySelectorAll('*')].map(node => { const s = getComputedStyle(node); return names.map(name => s.getPropertyValue(name)); }),
        });
        const on = look(); document.documentElement.classList.remove('egd-design-virtual'); const off = look();
        const changed = new Set();
        on.values.forEach((row, i) => row.forEach((value, k) => { if (value !== off.values[i][k]) changed.add(names[k]); }));
        return { on: on.corners, off: off.corners, changed: [...changed].sort(), read: on.values.flat().filter(Boolean).length };
      }, names);
    }, { prefix: 'egdesk-look-corner-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const family = (outer, inner) => ({
    '#plain': `${outer} ${outer} ${outer} ${outer}`, '#plain > .egd-card-header': `${inner} ${inner} 0px 0px`, '#plain > .egd-card-body': `0px 0px ${inner} ${inner}`,
    '#chat': `${outer} ${outer} ${outer} ${outer}`, '#chat .egd-chat-card-header': `${inner} ${inner} 0px 0px`, '#chat > .egd-chat-card-body': `0px 0px ${inner} ${inner}`,
    '#folded': `${outer} ${outer} ${outer} ${outer}`, '#folded > .egd-card-header': `${inner} ${inner} ${inner} ${inner}`,
  });
  assert.deepEqual(seen.on, family('18px', '17px'));
  assert.deepEqual(seen.off, family('14px', '13px'), 'without the look the state-token corner is back');
  assert.ok(seen.read > 1000, `values were read (${seen.read})`);
  assert.deepEqual(seen.changed, []);
});
