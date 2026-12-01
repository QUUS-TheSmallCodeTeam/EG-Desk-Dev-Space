function renderPanel() {
  const panel = el('section', { class: 'fx-panel', role: 'dialog', 'aria-label': '가짜 패널', data: { testid: 'fx-panel' } },
    el('button', { title: '저장', onclick: saveNotes }, '저장'))
  const dyn = el('div', { 'aria-label': `카드 ${name}` })
  return panel
}
async function saveNotes() {
  await fetchJson('/v1/notes/abc?x=1', { method: 'PUT' })
}
function renderLonely() {
  return el('span', { 'data-testid': 'fx-lonely' }, '혼자')
}
const x = document.querySelector('[data-testid="fx-ref-only"]')
