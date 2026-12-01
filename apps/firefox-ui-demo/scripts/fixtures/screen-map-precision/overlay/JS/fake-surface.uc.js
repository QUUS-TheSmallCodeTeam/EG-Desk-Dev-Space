const BRIDGE_BASE = 'http://127.0.0.1:39218'
const NOTE_PATH = '/v1/inject/items'
const PING_PATH = `${BRIDGE_BASE}/v1/ping`
const TOPIC = 'fx:save-topic'
const fetchJson = async (path, options = {}) => {
  const response = await fetch(`http://127.0.0.1:39218${path}`, options)
  return response.json()
}
async function loadItems() {
  return fetchJson(NOTE_PATH)
}
async function pingBridge() {
  return fetchJson(PING_PATH)
}
async function saveItem(id) {
  await fetchJson(`${NOTE_PATH}/${id}`, { method: 'PUT' })
}
function sendTopic() {
  actor.sendAsyncMessage(TOPIC, { x: 1 })
}
function renderConst() {
  return el('button', { title: '목록', data: { testid: 'fx-const' }, onclick: loadItems }, '목록')
}
function renderTemplate() {
  return el('button', { title: '핑', data: { testid: 'fx-template' }, onclick: () => pingBridge() }, '핑')
}
function renderInline() {
  return el('button', { title: '인라인', data: { testid: 'fx-inline' }, onclick: async () => { await fetchJson('/v1/ping') } }, '인라인')
}
function renderRow({ onSave, label }) {
  return el('button', { title: '행 저장', data: { testid: 'fx-param' }, onclick: () => onSave?.('a') }, label)
}
function mountRows() {
  return renderRow({ label: '행', onSave: saveItem })
}
function renderListener() {
  const btn = el('button', { title: '리스너', data: { testid: 'fx-listener' } }, '리스너')
  btn.addEventListener('click', () => { sendTopic() })
  return btn
}
function renderCalleeOnly() {
  loadItems()
  return el('div', { data: { testid: 'fx-callee' } }, '표시')
}
function renderTwoDeep() {
  return el('button', { title: '두 단계', data: { testid: 'fx-deep' }, onclick: () => stepOne() }, '두 단계')
}
function stepOne() { stepTwo() }
function stepTwo() { stepThree() }
function stepThree() { return fetchJson('/v1/ping') }
function renderUiOnly() {
  return el('button', { title: '닫기', data: { testid: 'fx-ui-only' }, onclick: closePanel }, '닫기')
}
function closePanel() { state.open = false }
function renderEvent() {
  return el('button', { title: '이벤트', data: { testid: 'fx-event' }, onclick: () => window.dispatchEvent(new CustomEvent('egdesk:fx-event', {})) }, '이벤트')
}
window.addEventListener('egdesk:fx-event', onFxEvent)
function onFxEvent() {}
