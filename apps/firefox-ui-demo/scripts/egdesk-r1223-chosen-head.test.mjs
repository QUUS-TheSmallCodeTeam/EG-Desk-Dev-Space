// A chosen card says so with its edge. Several layers of the look paint a tint down its head, so this reads every such rule
// and checks that the polish block answers it with the plain paper of the card: through the look's own value, or rule by rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const polish = readCssRules(css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */')));
const KINDS = ['browser', 'file', 'chat', 'memo', 'terminal'];

// The value the polish block gives one of the look's own names on one kind of card: the last rule that names the kind, or every card.
function onCard(kind, token) {
  let value = null;
  for (const rule of polish) {
    if (rule.media.length || !rule.selectors.some(s => /^:root\.egd-design-virtual (?::is\([^)]*\)|\.egd-[a-z-]+)$/.test(s) && (s.includes('.egd-canvas-card') || s.includes(`.egd-${kind}-card`)))) continue;
    for (const [name, next] of rule.declarations) if (name === token) value = next;
  }
  return value;
}
// What the polish block paints where a layer under the look paints its tint. The old 3D map keeps its own light head, so the map cards have a rule of their own.
const answer = selector => {
  const own = `:where(:root.egd-design-virtual)${selector.replace(', .egd-ontology-card)', ')')}`;
  const said = Object.fromEntries(polish.filter(rule => !rule.media.length && rule.selectors.includes(own)).flatMap(rule => rule.declarations));
  return said['background-image'] === 'none' ? said['background-color'] : null;
};

test('the head of a chosen card keeps one colour in every layer of the look', () => {
  let seen = 0;
  for (const rule of readCssRules(css)) {
    if (rule.media.length) continue;
    const paint = rule.declarations.find(([name]) => name === 'background')?.[1] || '';
    const stops = paint.match(/linear-gradient\(180deg, var\((--[\w-]+)\), var\((--[\w-]+)\)\)$/);
    if (!stops) continue;
    for (const kind of KINDS) {
      const tinted = rule.selectors.filter(s => s.includes(`.egd-${kind}-card`) && /\.egd-entity-active\b[^:]*(?:header|hud-head|active-head)$/.test(s));
      if (!tinted.length) continue;
      // A value of the older card head points at the root tint, which is flat on these cards as well.
      if (stops[1] === '--egdv-b-head-top-active' && kind !== 'memo') continue;
      if (stops[1].startsWith('--egdv-')) assert.equal(onCard(kind, stops[1]), `var(${stops[2]})`, `${kind}: ${stops[1]} ends on ${stops[2]}`);
      else for (const selector of tinted) assert.equal(answer(selector), `var(${stops[2]})`, `${kind}: ${selector} is answered with ${stops[2]}`);
      seen += 1;
    }
  }
  assert.ok(seen >= 8, `the tinted heads were found (${seen})`);
});

test('in a real Firefox a chosen card has the head it has at rest, in light and in dark', async t => {
  let gecko;
  try { gecko = await launchHeadlessGecko({ prefix: 'egd-chosen-head-' }); }
  catch (error) { const reason = geckoSkipReason(error); if (reason) return t.skip(reason); throw error; }
  t.after(() => gecko.close());
  const cards = { browser: ['egd-browser-card'], file: ['egd-file-card'], chat: ['egd-chat-card'], memo: ['egd-memo-card'], terminal: ['egd-terminal-card'], people: ['egd-ontology-card', 'egd-ontology-human'], map: ['egd-ontology-card', 'egd-ontology-mapv2'] };
  const html = Object.entries(cards).flatMap(([kind, [card, inner]]) => ['rest', 'chosen'].map(state => `<div id="${kind}-${state}" class="egd-canvas-card ${card}${state === 'chosen' ? ' egd-entity-active' : ''}"><div class="${kind === 'chat' ? 'egd-chat-card-header' : 'egd-card-header'} egd-desk-window-header"></div><div class="egd-card-body">${inner ? `<div class="${inner}"></div>` : ''}</div></div>`)).join('');
  await gecko.exec(`
    const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-ambient-desk-chrome', 'egd-state-token-unification', 'egd-accent-role-discipline');
    for (const [name, value] of Object.entries({ 'data-egd-ambient-chrome': 'on', 'data-egd-state-token-unification': '1', 'data-egd-accent-role-discipline': '1', 'data-egd-calm-content-surface': '1', 'data-egd-motion': 'reduce' })) root.setAttribute(name, value);
    document.body.innerHTML = '<div id="egd-canvas-layer">' + ${JSON.stringify(html)} + '</div>';`);
  for (const theme of ['light', 'dark']) {
    await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: theme }]);
    await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', '${theme}')`);
    // What the eye gets: a band between two equal colours is that colour, and a head with no paint of its own shows its card.
    const seen = await gecko.eval(`(() => {
      const see = id => {
        const card = document.getElementById(id), head = getComputedStyle(card.firstElementChild);
        const image = head.backgroundImage.replace(/^radial-gradient\\(.*?rgba\\(0, 0, 0, 0\\), rgba\\(0, 0, 0, 0\\) 70%\\), /, '');
        const flat = /^linear-gradient\\((rgb\\([^)]*\\)), \\1\\)$/.exec(image)?.[1];
        const colour = flat || (head.backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(card).backgroundColor : head.backgroundColor);
        return image === 'none' || flat ? colour : colour + ' ' + image;
      };
      return Object.fromEntries(${JSON.stringify(Object.keys(cards))}.map(kind => [kind, [see(kind + '-rest'), see(kind + '-chosen')]]));
    })()`);
    for (const [kind, [rest, chosen]] of Object.entries(seen)) assert.equal(chosen, rest, `${theme} ${kind}`);
  }
});
