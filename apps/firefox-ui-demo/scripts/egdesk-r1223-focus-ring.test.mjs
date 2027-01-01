// Where the keyboard is has to look the same everywhere: one line, one distance, drawn whole. The address field in the top bar, the rows of a memo's
// link menu and the name on a memo each drew a mark of their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const rows = Array.from({ length: 14 }, (_, i) => `<button type="button" role="menuitem" class="${i === 0 ? 'first' : i === 13 ? 'last' : ''}">업체별 견적 ${i + 1}</button>`).join('');
const page = `<div id="egd-edge-context-bar" data-open="1"><div class="egd-ecb-inner"><div class="egd-ecb-group"><button type="button" class="egd-ecb-btn">복제</button>
    <input class="egd-ecb-url-input" value="https://example.com/quote"></div></div><div class="egd-memo-unlink-menu" role="menu">${rows}</div></div>
  <div id="egd-canvas-viewport"><div id="egd-canvas-layer">
    <div id="memo" class="egd-canvas-card egd-memo-card egd-entity-active egd-entity-selected" data-memo-expanded="true" style="left:60px;top:260px;width:320px;height:200px"><div class="egd-card-header egd-desk-window-header">
      <div class="egd-card-toolbar egd-desk-window-toolbar egd-memo-targetbar"><span class="egd-memo-anchor" role="button" tabindex="0">📎 업체별 견적</span><div class="egd-desk-window-actions">
      <button type="button" class="egd-memo-links egd-desk-window-action">연결</button></div></div></div><div class="egd-card-body"><textarea class="egd-memo-text">납기 확인</textarea></div></div>
    <div id="page" class="egd-canvas-card egd-browser-card" style="left:460px;top:260px;width:420px;height:260px"><div class="egd-card-header egd-desk-window-header"><div class="egd-card-toolbar egd-desk-window-toolbar">
      <div class="egd-card-omnibox"><input class="egd-card-url" value="https://example.com"></div></div></div><div class="egd-card-body"></div></div>
  </div></div>`;

const look = () => {
  const ring = selector => {
    const node = document.querySelector(selector);
    node.focus({ focusVisible: true });
    node.scrollIntoView?.({ block: 'nearest' });
    const s = getComputedStyle(node), r = node.getBoundingClientRect(), out = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
    let cut = 0;
    for (let up = node.parentElement; up && up.id !== 'egd-canvas-layer' && up !== document.body; up = up.parentElement) {
      const o = getComputedStyle(up);
      if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
      const b = up.getBoundingClientRect(), edge = side => parseFloat(o[`border${side}Width`]);
      cut = Math.max(cut, b.left + edge('Left') - (r.left - out), b.top + edge('Top') - (r.top - out), r.right + out - (b.right - edge('Right')), r.bottom + out - (b.bottom - edge('Bottom')));
    }
    return { focused: document.activeElement === node, line: [s.outlineStyle, s.outlineWidth, s.outlineOffset, s.outlineColor].join(' '), glow: s.boxShadow, cut: Math.max(0, Math.round(cut * 10) / 10) };
  };
  return { button: ring('.egd-ecb-btn'), address: ring('.egd-ecb-url-input'), firstRow: ring('.first'), lastRow: ring('.last'), name: ring('.egd-memo-anchor'), links: ring('.egd-memo-links'),
    note: ring('.egd-memo-text'), cardAddress: ring('.egd-card-url') };
};

test('the address field of the top bar, a row of the memo menu and the name on a memo show the ring every button shows, whole', async (t) => {
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 760);
      await session.exec(`for (const [name, value] of [['data-egd-edge-context-bar', '1'], ['data-egd-world-fixed-canvas', '1']]) document.documentElement.setAttribute(name, value);
        document.documentElement.classList.add('egd-design-virtual');
        const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style); document.body.innerHTML = ${JSON.stringify(page)};`);
      const plain = await session.call(look);
      await session.setEmulatedMedia([{ name: 'forced-colors', value: 'active' }]);
      return { plain, forced: await session.call(look) };
    }, { prefix: 'egdesk-focus-ring-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const { plain, forced } = seen;
  assert.match(plain.button.line, /^solid 2px 2px /, JSON.stringify(plain.button));
  for (const [where, at] of Object.entries(plain)) assert.ok(at.focused, `${where} takes the focus`);
  for (const where of ['address', 'firstRow', 'lastRow', 'name', 'links']) {
    assert.equal(plain[where].line, plain.button.line, `${where}: the same line at the same distance`);
    assert.equal(plain[where].cut, 0, `${where}: nothing cuts the ring`);
  }
  assert.equal(plain.address.glow, 'none', 'the ring alone, without a glow beside it');
  // The row of a page's address and the note in hand carry the mark for the field inside. With forced colours a shade is not drawn, so the field shows its own.
  for (const where of ['address', 'note', 'cardAddress']) assert.match(forced[where].line, /^solid 2px/, `${where} keeps a line with forced colours`);
});
