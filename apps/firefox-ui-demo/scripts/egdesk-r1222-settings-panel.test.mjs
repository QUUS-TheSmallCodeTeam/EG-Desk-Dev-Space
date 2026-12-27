import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const polish = css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN */'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */'));
const read = body => Object.fromEntries([...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
// The rule as it was written for the desk, with one class: a card in the side panel lost it to `.egd-edge button`.
const own = name => {
  const found = [...css.slice(0, css.indexOf('EGD-DESIGN-VIRTUAL-BEGIN')).matchAll(/^((?:\.[\w-]+(?::hover)?,\n)*\.[\w-]+(?::hover)?) \{([^}]*)\}/gm)]
    .filter(([, selectors]) => selectors.split(',\n').includes(`.${name}`)).map(([, , body]) => read(body));
  assert.ok(found.length, name);
  return Object.assign({}, ...found);
};
const inPanel = name => {
  const found = polish.match(new RegExp(`^:where\\(:root\\.egd-design-virtual\\) :where\\(#egd-side-dock\\) button\\.${name} \\{([^}]*)\\}`, 'm'));
  return found && read(found[1]);
};
const bared = read(css.match(/^\.egd-edge button \{([^}]*)\}/m)[1]);

test('설정 in the side panel: its buttons keep the padding, edge and colours they have on the desk', () => {
  assert.equal(bared.padding, '0'); assert.equal(bared.background, 'transparent'); assert.equal(bared.border, 'none');
  for (const name of ['btn', 'btn-primary', 'btn-danger', 'btn-selected', 'tab', 'tab-active', 'segment', 'segment-active', 'account-menu-item',
    'account-menu-item-danger', 'agent-row', 'switch', 'decision-mode', 'decision-mode-on', 'swatch', 'chip-remove'].map(part => `egd-settings-${part}`)) {
    const desk = own(name), panel = inPanel(name);
    assert.ok(panel, `${name} is bare in the panel`);
    for (const [prop, value] of Object.entries(panel)) assert.equal(value, desk[prop], `${name} ${prop}`);
    if (desk.padding && desk.padding !== '0') assert.equal(panel.padding, desk.padding, `${name} padding`);
    if (desk.border && desk.border !== '0') assert.equal(panel.border, desk.border, `${name} border`);
    if (desk.color && desk.color !== 'var(--egd-on-surface)') assert.equal(panel.color, desk.color, `${name} color`);
  }
});
