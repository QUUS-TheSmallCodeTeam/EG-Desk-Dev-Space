const state = { codex: {} }
const handleEvent = (event) => {
  switch (event.type) {
    case 'fx.alpha':
      paintAlpha(event);
      return;
    case 'fx.beta':
    case 'fx.gamma':
      state.codex.betaLabel = event.label;
      update({ gammaCounter: event.n, other: 1 });
      return;
    case 'fx.orphan':
      return;
    case 'fx.unemitted':
      return;
  }
};
const receive = (event) => {
  if (event?.type === 'fx.guard') { stepGuard(event); return; }
  handleEvent(event);
};
function paintAlpha(event) { paintInner(event) }
function paintInner(event) {
  return el('div', { data: { testid: 'fx-alpha-box' } }, 'a')
}
function stepGuard() {}
function renderBeta() {
  return el('span', { data: { testid: 'fx-beta-label' } }, state.codex.betaLabel)
}
function renderGamma() {
  const { gammaCounter } = state.codex
  return el('span', { data: { testid: 'fx-gamma-count' } }, String(gammaCounter))
}
function renderUnrelated() {
  return el('span', { data: { testid: 'fx-unrelated' } }, 'x')
}
function domClick(event) {
  switch (event.type) {
    case 'click':
      return 1
  }
}
function pickMethod(flag) {
  const method = flag ? 'fx:one' : 'fx:two'
  return actor.sendQuery(method, {})
}
function pickLet() {
  let m = 'fx:three'
  if (window.x) m = 'fx:four'
  actor.sendQuery(m)
}
function pickMixed() {
  let m = 'fx:five'
  m = computeName()
  actor.sendQuery(m)
}
function viaParam(method) {
  return actor.sendQuery(method, {})
}
function renderRow(label, onOpen) {
  return el('button', { title: label, data: { testid: 'fx-pos' }, onclick: () => onOpen() }, label)
}
function mountRows() {
  return renderRow('행', () => { actor.sendAsyncMessage('fx:pos-topic', {}) })
}
