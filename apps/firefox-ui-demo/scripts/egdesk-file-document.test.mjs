// A PDF, HWPX, XLSX or DOCX in the File card, read only (EGDESK_MULTIMODAL_DOCS, default off): what the helper took out of the file is drawn as
// words and tables, never as markup, and every file that is not such a document goes the way it always went.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as FileDocument from '../overlay/resources/EGDeskFileDocument.sys.mjs'
import { createEGDeskFileView } from '../overlay/resources/EGDeskFileView.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs'

const { FILE_DOCUMENT_ERROR_TEXTS, createEGDeskFileDocument, fileDocumentErrorText } = FileDocument

// ---- a small page that refuses markup and remembers every element made in it ----
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
class Element {
  constructor(document, tag) {
    Object.assign(this, { ownerDocument: document, tagName: tag.toUpperCase(), children: [], parentElement: null, attributes: {}, listeners: {}, dataset: {},
      className: '', id: '', value: '', type: '', title: '', hidden: false, disabled: false, tabIndex: -1, scrollTop: 0, scrollLeft: 0, own: '' })
    this.classList = { contains: name => this.className.split(' ').includes(name) }
  }
  set innerHTML(_) { throw new Error('innerHTML is never used here') }
  set outerHTML(_) { throw new Error('outerHTML is never used here') }
  insertAdjacentHTML() { throw new Error('insertAdjacentHTML is never used here') }
  get textContent() { return this.own + this.children.map(child => child.textContent).join('') }
  set textContent(text) { this.replaceChildren(); this.own = String(text) }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node) } }
  appendChild(node) { this.append(node); return node }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.own = ''; this.scrollTop = 0; this.append(...nodes) }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value) }
  getAttribute(name) { return this.attributes[name] ?? (name.startsWith('data-') ? this.dataset[camel(name.slice(5))] ?? null : null) }
  removeAttribute(name) { delete this.attributes[name]; if (name.startsWith('data-')) delete this.dataset[camel(name.slice(5))] }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) }
  matches(selector) {
    return selector.split(',').some(one => {
      const parts = one.trim().match(/^[a-z][a-z0-9]*|\.[\w-]+|\[[^\]]+\]/gi) || []
      return parts.length > 0 && parts.every(part => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1))
        if (!part.startsWith('[')) return this.tagName === part.toUpperCase()
        const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part)
        const held = name === 'hidden' ? (this.hidden ? '' : null) : this.getAttribute(name)
        return value === undefined ? held !== null : held === value
      })
    })
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null }
  contains(other) { for (let node = other; node; node = node.parentElement) if (node === this) return true; return false }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  focus() { this.ownerDocument.activeElement = this }
  fire(type, fields = {}) {
    const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true }, ...fields }
    for (let node = this; node && !event.stopped; node = node.parentElement) for (const listener of node.listeners[type] || []) listener(event)
    return event
  }
  click() { if (!this.disabled) this.fire('click') }
}
function page() {
  const document = { activeElement: null, made: [], defaultView: globalThis }
  document.createElement = tag => { document.made.push(tag.toLowerCase()); return new Element(document, tag) }
  document.body = document.createElement('body')
  return document
}
const DRAWN_TAGS = new Set(['body', 'div', 'span', 'p', 'button', 'h1', 'h2', 'h3', 'h4', 'table', 'thead', 'tbody', 'tr', 'th', 'td'])

// ---- what the helper answers, in the shape agreed for it ----
const SHA = 'a'.repeat(64), OTHER_SHA = 'b'.repeat(64)
const markdown = cells => `| ${cells.join(' | ')} |`
function linesOf(section) {
  const table = rows => rows.length ? [markdown(rows[0]), markdown(rows[0].map(() => '---')), ...rows.slice(1).map(markdown)] : []
  return [`--- [${section.label}] ---`, ...(section.kind === 'sheet' ? table(section.rows)
    : section.blocks.flatMap(block => block.type === 'table' ? table([block.headers, ...block.rows]) : `${block.type === 'heading' ? `${'#'.repeat(block.level)} ` : ''}${block.text}`.split('\n')))]
}
function documentRead(format, sections, { fileId = 'file-1', name = `견적서.${format}`, sha256 = SHA, warnings = [], truncated = false, meta = {} } = {}) {
  const lines = []
  const placed = sections.map((section, at) => {
    const own = linesOf(section), startLine = lines.length + 1
    lines.push(...own)
    return { index: at + 1, ...section, startLine, endLine: lines.length }
  })
  const sheets = format === 'xlsx'
  return { fileId, name, size: 1234, sha256, diskRevision: `1:2:${sha256}`, stamp: `s-${sha256.slice(0, 4)}`, bytesBase64: null, kind: 'document', text: lines.join('\n'),
    document: { ok: true, format, truncated, warnings, sections: placed, totalLines: lines.length,
      meta: { pageCount: sheets ? null : placed.length, sheetCount: sheets ? placed.length : null, lineCount: lines.length, encryptedOwnerOnly: false, ...meta } } }
}
const lineOf = (read, words, nth = 1) => read.text.split('\n').flatMap((line, at) => line.includes(words) ? [at + 1] : [])[nth - 1]
const quote = { kind: 'page', label: '1쪽', blocks: [{ type: 'heading', level: 1, text: '견적서' }, { type: 'paragraph', text: '공급자: 하늘테크 주식회사' },
  { type: 'table', headers: ['품목', '수량', '금액'], rows: [['서버 랙', '2', '3,000,000원'], ['설치비', '1', '200,000원']] }] }
const terms = { kind: 'page', label: '2쪽', blocks: [{ type: 'paragraph', text: '납기: 발주 후 2주\n지불: 월말' }] }
const last = { kind: 'page', label: '3쪽', blocks: [{ type: 'paragraph', text: '끝.' }] }
const book = () => documentRead('xlsx', [
  { kind: 'sheet', label: '견적내역', rows: [['품목', '수량'], ['서버 랙', '2'], ['설치비', '1'], ['서버 랙', '2']], rowCount: 4, colCount: 2 },
  { kind: 'sheet', label: '거래처', rows: [['이름', '전화'], ['바다산업', '']], rowCount: 2, colCount: 2 },
  { kind: 'sheet', label: '빈 시트', rows: [], rowCount: 0, colCount: 0 }])

function viewerOf({ onAttach = null, timers = globalThis } = {}) {
  const document = page(), viewer = document.createElement('div')
  viewer.className = 'egdesk-file-viewer'
  document.body.append(viewer)
  const view = createEGDeskFileDocument({ document, viewer, onAttach, timers })
  const all = selector => viewer.querySelectorAll(selector)
  return { document, viewer, view, all, tabs: () => all('[role="tab"]'), chosen: () => all('[role="tab"]').filter(tab => tab.getAttribute('aria-selected') === 'true').map(tab => tab.textContent),
    marked: () => all('[data-doc-highlight="true"]').map(node => node.children.length ? node.children.map(cell => cell.textContent) : node.textContent) }
}

test('the four kinds of document are drawn as headings, paragraphs and tables', () => {
  for (const format of ['pdf', 'hwpx', 'docx']) {
    const h = viewerOf()
    assert.equal(h.view.show(documentRead(format, [quote, terms])), true)
    assert.deepEqual([h.viewer.dataset.document, h.viewer.dataset.docFormat], ['true', format])
    assert.equal(h.all('.egdesk-file-doc-format')[0].textContent, format.toUpperCase())
    assert.equal(h.all('.egdesk-file-doc-summary')[0].textContent, '2쪽')
    assert.deepEqual([h.all('h1')[0].textContent, h.all('.egdesk-file-doc-paragraph')[0].textContent], ['견적서', '공급자: 하늘테크 주식회사'])
    assert.deepEqual(h.all('th').map(cell => [cell.textContent, cell.getAttribute('scope')]), [['품목', 'col'], ['수량', 'col'], ['금액', 'col']])
    assert.deepEqual(h.all('tbody')[0].children.map(row => row.children.map(cell => cell.textContent)), [['서버 랙', '2', '3,000,000원'], ['설치비', '1', '200,000원']])
    assert.equal(h.viewer.textContent.includes('납기'), false, 'one page at a time')
  }
  const h = viewerOf()
  h.view.show(book())
  assert.deepEqual([h.viewer.dataset.docFormat, h.all('.egdesk-file-doc-summary')[0].textContent, h.tabs().map(tab => tab.textContent)], ['xlsx', '시트 3개', ['견적내역', '거래처', '빈 시트']])
  assert.deepEqual(h.all('tr').length, 4)
})

test('words from a file stay words: no markup is ever made of them', () => {
  const bad = '<script>alert(1)</script><img src=x onerror=alert(2)>', h = viewerOf()
  h.view.show(documentRead('docx', [{ kind: 'page', label: `1쪽${bad}`, blocks: [{ type: 'heading', level: 2, text: bad }, { type: 'paragraph', text: bad }, { type: 'table', headers: [bad], rows: [[bad]] }] }, last], { warnings: [bad] }))
  assert.deepEqual([h.all('h2')[0].textContent, h.all('.egdesk-file-doc-paragraph')[0].textContent, h.all('th')[0].textContent, h.all('td')[0].textContent, h.all('.egdesk-file-doc-warning')[0].textContent], Array(5).fill(bad))
  h.view.show(documentRead('xlsx', [{ kind: 'sheet', label: bad, rows: [[bad], [bad]] }]))
  h.view.showError({ code: 'DOC_CORRUPT', message: `깨짐 ${bad}` })
  assert.deepEqual(h.document.made.filter(tag => !DRAWN_TAGS.has(tag)), [], 'only plain elements are made')
  const source = fs.readFileSync(new URL('../overlay/resources/EGDeskFileDocument.sys.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\.write|parseFromString|iframe|setHTML/)
})

test('sheets are tabs: a click, the arrow keys, Home and End turn them', () => {
  const h = viewerOf()
  h.view.show(book())
  const [first, second, third] = h.tabs(), panel = h.all('[role="tabpanel"]')[0]
  assert.equal(first.parentElement.getAttribute('role'), 'tablist')
  assert.ok(first.parentElement.getAttribute('aria-label'))
  assert.deepEqual([h.chosen(), h.tabs().map(tab => tab.tabIndex)], [['견적내역'], [0, -1, -1]])
  assert.deepEqual([first.getAttribute('aria-controls'), panel.getAttribute('aria-labelledby')], [panel.id, first.id])
  second.click()
  assert.deepEqual([h.chosen(), h.all('td')[0].textContent, panel.getAttribute('aria-labelledby')], [['거래처'], '바다산업', second.id])
  second.focus()
  for (const [key, label] of [['ArrowRight', '빈 시트'], ['ArrowRight', '견적내역'], ['ArrowLeft', '빈 시트'], ['Home', '견적내역'], ['End', '빈 시트']]) {
    const event = h.document.activeElement.fire('keydown', { key })
    assert.deepEqual([h.chosen(), h.document.activeElement.textContent, event.defaultPrevented], [[label], label, true], key)
  }
  assert.match(h.viewer.textContent, /내용이 없습니다/)
  third.fire('keydown', { key: 'Home', isComposing: true })
  assert.deepEqual(h.chosen(), ['빈 시트'], 'keys of a half-typed letter are not taken')
  assert.equal(third.fire('keydown', { key: 'a' }).defaultPrevented, false)
})

test('pages turn by their number and by the buttons beside them; a single page has nothing to turn', () => {
  const h = viewerOf()
  h.view.show(documentRead('pdf', [quote, terms, last]))
  const [back, on] = h.all('.egdesk-file-doc-turn')
  assert.deepEqual([back.getAttribute('aria-disabled'), on.getAttribute('aria-disabled')], ['true', 'false'])
  back.click(); assert.deepEqual(h.chosen(), ['1쪽'])
  on.click(); on.click()
  assert.deepEqual([h.chosen(), back.getAttribute('aria-disabled'), on.getAttribute('aria-disabled')], [['3쪽'], 'false', 'true'])
  on.click(); assert.deepEqual(h.chosen(), ['3쪽'])
  h.tabs()[1].click(); assert.match(h.viewer.textContent, /납기: 발주 후 2주/)
  h.view.show(documentRead('pdf', [quote]))
  assert.equal(h.all('.egdesk-file-doc-nav')[0].hidden, true)
})

test('a found line turns to its sheet or page and stands out for a while', () => {
  const later = []
  const timers = { setTimeout: work => later.push(work), clearTimeout: id => { later[id - 1] = null } }
  const h = viewerOf({ timers }), read = book()
  h.view.show(read)
  assert.equal(h.view.revealLine(lineOf(read, '바다산업')), true)
  assert.deepEqual([h.chosen(), h.marked()], [['거래처'], [['바다산업', '']]])
  // Two rows read the same: the second one is the one that was found.
  h.view.revealLine(lineOf(read, '서버 랙', 2))
  assert.deepEqual([h.chosen(), h.all('tr').map(row => row.dataset.docHighlight || '')], [['견적내역'], ['', '', '', 'true']])
  later.filter(Boolean).at(-1)()
  assert.deepEqual(h.marked(), [])
  const pages = documentRead('pdf', [quote, terms, last])
  h.view.show(pages)
  h.view.revealLine(lineOf(pages, '지불: 월말'))
  assert.deepEqual([h.chosen(), h.marked()], [['2쪽'], ['납기: 발주 후 2주\n지불: 월말']])
  h.view.revealLine(lineOf(pages, '설치비'))
  assert.deepEqual([h.chosen(), h.marked()], [['1쪽'], [['설치비', '1', '200,000원']]])
  assert.equal(h.view.revealLine(lineOf(pages, '[3쪽]')), true, 'the page itself')
  assert.deepEqual([h.chosen(), h.marked()], [['3쪽'], []])
  for (const line of [0, -1, 1.5, 9999, null, '3']) assert.equal(h.view.revealLine(line), false)
  assert.deepEqual(h.chosen(), ['3쪽'])
  // Lines the words of the file cannot be compared with are counted instead.
  h.view.show({ ...pages, text: null })
  h.view.revealLine(lineOf(pages, '서버 랙'))
  assert.deepEqual(h.marked(), [['서버 랙', '2', '3,000,000원']])
})

test('a long sheet is drawn in parts, and a found line far down is drawn first', () => {
  const h = viewerOf(), rows = Array.from({ length: 2000 }, (_, at) => [`자재 ${at}`, String(at)])
  const read = documentRead('xlsx', [{ kind: 'sheet', label: '자재', rows }])
  h.view.show(read)
  const drawn = () => h.all('tr').length, more = () => h.all('.egdesk-file-doc-more')[0]
  const first = drawn()
  assert.ok(first > 0 && first < 1000, String(first))
  assert.match(more().textContent, new RegExp((2000 - first).toLocaleString('ko-KR')))
  more().click(); assert.ok(drawn() > first)
  h.view.revealLine(lineOf(read, '자재 1999'))
  assert.deepEqual([drawn(), h.marked(), more().hidden], [2000, [['자재 1999', '1999']], true])
})

test('the same file changed on the disk keeps the sheet, the page and the place looked at', () => {
  const h = viewerOf()
  h.view.show(book()); h.tabs()[1].click(); h.viewer.scrollTop = 120; h.tabs()[1].focus()
  const changed = documentRead('xlsx', [{ kind: 'sheet', label: '새 시트', rows: [['가']] }, ...book().document.sections], { sha256: OTHER_SHA })
  h.view.show(changed, { follows: true })
  assert.deepEqual([h.chosen(), h.viewer.scrollTop, h.view.current().sha256], [['거래처'], 120, OTHER_SHA], 'a sheet is known by its name')
  assert.equal(h.document.activeElement.textContent, '거래처', 'the keys stay where they were')
  h.view.show(documentRead('xlsx', [{ kind: 'sheet', label: '하나만', rows: [['가']] }]), { follows: true })
  assert.deepEqual([h.chosen(), h.viewer.scrollTop], [['하나만'], 0], 'its sheet is gone')
  h.view.show(documentRead('pdf', [quote, terms, last])); h.tabs()[2].click(); h.viewer.scrollTop = 40
  h.view.show(documentRead('pdf', [quote, terms, last, last]), { follows: true })
  assert.deepEqual([h.chosen(), h.viewer.scrollTop], [['3쪽'], 40])
  // Read in the middle of a save, then whole again.
  h.view.show({ kind: 'document-error', documentError: { code: 'DOC_CORRUPT' } }, { follows: true })
  assert.equal(h.view.current(), null)
  h.view.show(documentRead('pdf', [quote, terms, last]), { follows: true })
  assert.deepEqual([h.chosen(), h.viewer.scrollTop], [['3쪽'], 40])
  h.view.show(documentRead('pdf', [quote, terms, last]))
  assert.deepEqual([h.chosen(), h.viewer.scrollTop], [['1쪽'], 0], 'another file starts at its beginning')
})

test('what could not be opened is said in plain Korean', () => {
  const expected = {
    DOC_TOO_LARGE: /20MB를 넘어/, DOC_ENCRYPTED: /암호가 걸린 문서/, DOC_CORRUPT: /손상되어/, DOC_MAGIC_MISMATCH: /형식과 실제 내용이 달라/,
    DOC_PDF_SCANNED_IMAGE: /스캔 이미지 PDF/, DOC_LEGACY_UNSUPPORTED: /구형 문서 형식/, DOC_ZIP_BOMB: /비정상 문서 구조/, DOC_UNSAFE_ARCHIVE: /비정상 문서 구조/, DOC_UNSAFE_XML: /비정상 문서 구조/,
    DOC_TIMEOUT: /너무 오래 걸려/, DOC_UNSUPPORTED_COMPRESSION: /[가-힣]/, DOC_TOO_COMPLEX: /[가-힣]/, DOC_PDF_UNREADABLE_FONT: /[가-힣]/,
  }
  assert.deepEqual(Object.keys(FILE_DOCUMENT_ERROR_TEXTS).sort(), Object.keys(expected).sort())
  for (const [code, words] of Object.entries(expected)) {
    const h = viewerOf()
    h.view.show(book()); h.view.showError({ code, message: `${code} in English` })
    assert.match(h.viewer.textContent, words, code)
    assert.doesNotMatch(h.viewer.textContent, /[A-Z]{2,}_|English|\u2013|\u2014/, code)
    assert.deepEqual([h.viewer.dataset.document, h.viewer.dataset.docFormat, h.view.current(), h.view.selectedRange(), h.tabs().length], ['true', undefined, null, null, 0])
  }
  assert.equal(fileDocumentErrorText({ code: 'DOC_ENCRYPTED', message: '도우미가 한 말입니다.' }), '도우미가 한 말입니다.')
  for (const odd of [null, undefined, {}, { code: 'constructor' }, { code: 'NEW', message: 'raw' }]) assert.equal(fileDocumentErrorText(odd), '문서를 열지 못했습니다.')
})

test('what was left out of a long or locked document is said above it', () => {
  const h = viewerOf()
  h.view.show(documentRead('pdf', [quote, terms], { truncated: true, warnings: ['일부 쪽은 생략되었습니다.', null, 3], meta: { pageCount: 250, encryptedOwnerOnly: true } }))
  assert.equal(h.all('.egdesk-file-doc-summary')[0].textContent, '전체 250쪽 중 2쪽')
  assert.deepEqual(h.all('.egdesk-file-doc-badge').map(badge => badge.dataset.docBadge), ['read-only', 'truncated', 'restricted'])
  assert.deepEqual(h.all('.egdesk-file-doc-warning').map(line => line.textContent), ['일부 쪽은 생략되었습니다.'])
  h.view.show(documentRead('xlsx', [{ kind: 'sheet', label: '긴 시트', rows: [['가'], ['나']], truncatedRows: true }]))
  assert.match(h.all('.egdesk-file-doc-note')[0].textContent, /앞 2행/)
})

test('the part chosen for the chat is the whole document until only this page or sheet is asked for', () => {
  const asked = [], h = viewerOf({ onAttach: given => asked.push(given) })
  h.view.show(book())
  const only = () => h.all('.egdesk-file-doc-only')[0], attach = () => h.all('.egdesk-file-doc-attach')[0]
  assert.deepEqual([only().textContent, only().getAttribute('aria-pressed'), h.view.selectedRange()], ['이 시트만', 'false', null])
  attach().click()
  only().click(); h.tabs()[1].click()
  assert.deepEqual([only().getAttribute('aria-pressed'), h.view.selectedRange()], ['true', { sheets: [2] }])
  attach().click()
  assert.deepEqual(asked.map(given => [given.selectedLabel, given.selectedRange]), [['전체', null], ['거래처', { sheets: [2] }]])
  assert.deepEqual(h.view.current(), { fileId: 'file-1', name: '견적서.xlsx', format: 'xlsx', sha256: SHA, diskRevision: `1:2:${SHA}`, sectionCount: 3, sectionLabel: '거래처', selectedRange: { sheets: [2] }, selectedLabel: '거래처' })
  h.view.show(book(), { follows: true }); assert.deepEqual(h.view.selectedRange(), { sheets: [2] })
  h.view.show(documentRead('pdf', [quote, terms])); assert.equal(h.view.selectedRange(), null)
  only().click(); assert.deepEqual([only().textContent, h.view.selectedRange()], ['이 쪽만', { pages: [1] }])
  h.view.show(documentRead('pdf', [quote])); assert.equal(only().hidden, true, 'one page is the whole of it')
  // Nobody to hand it to: no button that does nothing.
  const quiet = viewerOf(); quiet.view.show(book())
  assert.deepEqual([quiet.all('.egdesk-file-doc-attach').length, quiet.all('.egdesk-file-doc-only').length], [0, 0])
})

test('clear leaves nothing behind, and touches nothing that is not its own', () => {
  const h = viewerOf()
  h.viewer.textContent = '목록에서 파일 이름을 누르세요.'
  h.view.clear()
  assert.deepEqual([h.viewer.textContent, h.view.current(), h.view.selectedRange(), h.view.revealLine(1)], ['목록에서 파일 이름을 누르세요.', null, null, false])
  h.view.show(book()); h.view.clear()
  assert.deepEqual([h.viewer.children.length, 'document' in h.viewer.dataset, 'docFormat' in h.viewer.dataset, h.view.current()], [0, false, false, null])
})

test('an answer in a wrong shape is still a page, never a crash', () => {
  const h = viewerOf()
  for (const document of [null, {}, { sections: 'x' }, { format: 'exe', sections: [null, 7, {}, { blocks: [null, { type: 'table' }, { type: 'paragraph' }, { type: 'table', rows: [null, ['가', null, 3, { text: '나' }, {}]] }] }] }]) {
    h.view.show({ kind: 'document', name: '이상한.pdf', document })
    assert.equal(h.viewer.dataset.document, 'true')
    assert.doesNotMatch(h.viewer.textContent, /undefined|null|\[object/)
  }
  h.view.show({ kind: 'document', name: 'a.xlsx', document: { format: 'xlsx', sections: [{ kind: 'sheet', label: '\u202e가\u0000나  다', rows: [] }, { kind: 'sheet', label: ' ', rows: [] }] } })
  assert.deepEqual(h.tabs().map(tab => tab.textContent), ['가나 다', '시트 2'])
})

// ---- the File card ----
const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
async function fileCard(files, options = {}) {
  const document = page(), asked = []
  const service = {
    listDirectory: async () => ({ entries: Object.keys(files).map(id => ({ id, name: files[id].name, kind: 'file' })), nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }), searchContents: async () => ({ matches: options.matches || [], truncated: false }),
    readFile: async ({ fileId, unlessStamp }) => { asked.push(fileId); const read = files[fileId]; return unlessStamp && unlessStamp === read.stamp ? { fileId, unchanged: true } : { fileId, ...read } },
    createDraft: async ({ fileId }) => ({ id: `d-${fileId}`, fileId, rootId: 'root', name: files[fileId].name, head: 'h1', text: files[fileId].text, baseText: files[fileId].text, bufferRevision: 0, savedRevision: 0, sourceHash: files[fileId].sha256, sourceRevision: files[fileId].diskRevision }),
  }
  for (const name of ['updateDraft', 'saveDraft', 'saveAs', 'diffDraft']) service[name] = async () => { throw new Error(`${name} is not expected`) }
  const view = createEGDeskFileView({ document, service, loadCodeEditor: async () => null, ...options.view })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'dir', name: '폴더' })
  const find = name => view.element.querySelector(`.egdesk-file-${name}`)
  return { document, view, files, asked, find, viewer: find('viewer'), says: () => find('status').textContent }
}
const plainFile = (id, text) => ({ fileId: id, name: `${id}.txt`, kind: 'text', text, size: text.length, sha256: OTHER_SHA, diskRevision: `t:${text}`, stamp: `t:${text}`, bytesBase64: '' })
const otherFile = { fileId: 'app', name: '설치.dmg', kind: 'binary-or-invalid-utf8', text: null, size: 4, sha256: OTHER_SHA, diskRevision: 'r', stamp: 's', bytesBase64: Buffer.alloc(64).toString('base64') }

test('File card: a document opens read only, with its place in the folder and what a chat takes of it', async () => {
  const h = await fileCard({ doc: { ...book(), fileId: 'doc' }, note: plainFile('note', '메모') })
  assert.equal(await h.view.openFile('note'), true)
  assert.equal(await h.view.openFile('doc', null, { relativePath: '견적/견적서.xlsx' }), true)
  assert.deepEqual([h.find('editor-label').hidden, h.viewer.hidden, h.find('actions').hidden, h.viewer.dataset.document, h.says()], [true, false, true, 'true', '읽기 전용 문서가 열렸습니다.'])
  assert.equal(h.document.activeElement, h.viewer)
  const { document, draftId, dirty, fileId } = h.view.snapshot()
  assert.deepEqual([document.format, document.fileId, draftId, dirty, fileId], ['xlsx', 'doc', null, false, 'doc'])
  assert.deepEqual([h.view.shownDocument().name, h.view.shownDocument().sectionCount, h.view.shownPicture()], ['견적서.xlsx', 3, null])
  assert.deepEqual(h.view.documentCaptureRef(), { fileId: 'doc', mode: 'document', sha256: SHA, diskRevision: `1:2:${SHA}` })
  // A chip keeps the part it was made with, whatever page is looked at by then.
  assert.deepEqual(h.view.documentCaptureRef({ range: { sheets: [2] } }).range, { sheets: [2] })
  assert.equal(Object.hasOwn(h.view.documentCaptureRef({ range: null }), 'range'), false)
  await assert.rejects(h.view.captureRef(), { code: 'CAPTURE_UNAVAILABLE' })
  // The next file, an empty folder and closing take it off.
  await h.view.openFile('note')
  assert.deepEqual([h.viewer.dataset.document, h.viewer.children.length, h.find('editor').value, h.view.shownDocument(), h.view.documentCaptureRef(), h.view.snapshot().document], [undefined, 0, '메모', null, null, null])
  await h.view.openFile('doc'); await h.view.openRoot({ rootId: 'root2', directoryId: 'dir2', name: '다른 폴더' })
  assert.deepEqual([h.viewer.dataset.document, h.viewer.textContent, h.view.shownDocument()], [undefined, '목록에서 파일 이름을 누르세요.', null])
})

test('File card: the attach button is there only when the desk takes documents', async () => {
  const given = []
  const h = await fileCard({ doc: { ...book(), fileId: 'doc' } }, { view: { onAttachDocument: shown => given.push(shown) } })
  await h.view.openFile('doc'); h.viewer.querySelector('.egdesk-file-doc-attach').click()
  assert.equal(given[0].fileId, 'doc')
  const quiet = await fileCard({ doc: { ...book(), fileId: 'doc' } })
  await quiet.view.openFile('doc'); assert.equal(quiet.viewer.querySelector('.egdesk-file-doc-attach'), null)
})

test('File card: a document that cannot be opened says why, once on the screen', async () => {
  const message = '암호가 걸린 문서라서 열 수 없습니다. 암호를 푼 뒤 다시 열어 주세요.'
  const locked = { fileId: 'doc', name: '잠긴.pdf', kind: 'document-error', text: null, documentError: { code: 'DOC_ENCRYPTED', message }, size: 9, sha256: SHA, diskRevision: 'r', stamp: 's', bytesBase64: null }
  const h = await fileCard({ doc: locked })
  await h.view.openFile('doc')
  assert.deepEqual([h.viewer.textContent, h.says(), h.find('status').className.includes('visually-hidden'), h.find('editor-label').hidden], [message, message, true, true])
  assert.deepEqual([h.view.shownDocument(), h.view.documentCaptureRef(), h.view.snapshot().document, h.view.revealLine(1)], [null, null, null, false])
})

test('File card: the document on the card follows the disk without losing the sheet looked at', async () => {
  const h = await fileCard({ doc: { ...book(), fileId: 'doc' } })
  await h.view.openFile('doc')
  h.viewer.querySelectorAll('[role="tab"]')[1].click(); h.viewer.scrollTop = 30
  assert.equal(await h.view.recheckOpenFile(), false, 'nothing changed')
  const chosen = () => h.viewer.querySelector('[aria-selected="true"]')?.textContent
  h.files.doc = { ...documentRead('xlsx', [...book().document.sections].reverse(), { sha256: OTHER_SHA }), fileId: 'doc' }
  assert.equal(await h.view.recheckOpenFile(), true)
  assert.deepEqual([chosen(), h.viewer.scrollTop, h.view.documentCaptureRef().sha256, h.view.snapshot().sourceRevision], ['거래처', 30, OTHER_SHA, `1:2:${OTHER_SHA}`])
  h.files.doc = { ...otherFile, fileId: 'doc', diskRevision: 'r2', stamp: 's2' }
  assert.equal(await h.view.recheckOpenFile(), true); await settle()
  assert.deepEqual([h.viewer.textContent, h.viewer.dataset.document, h.view.snapshot().document], ['이 형식은 편집할 수 없습니다.', undefined, null])
  h.files.doc = { ...book(), fileId: 'doc' }
  assert.equal(await h.view.recheckOpenFile(), true)
  assert.deepEqual([h.viewer.dataset.document, chosen()], ['true', '견적내역'])
})

test('File card: a found line in a document names its page or sheet and goes there', async () => {
  const read = { ...book(), fileId: 'doc' }, line = lineOf(read, '바다산업')
  const h = await fileCard({ doc: read, note: plainFile('note', '하나\n바다산업') }, { matches: [
    { fileId: 'doc', relativePath: '견적/견적서.xlsx', lineNumber: line, lineContent: '| 바다산업 |  |', matchRanges: [{ start: 2, end: 6 }], sectionLabel: '거래처' },
    { fileId: 'note', relativePath: 'note.txt', lineNumber: 2, lineContent: '바다산업', matchRanges: [{ start: 0, end: 4 }] }] })
  h.find('search-mode[data-mode="contents"]')?.click()
  for (const mode of h.view.element.querySelectorAll('[role="radio"]')) if (mode.dataset.mode === 'contents') mode.click()
  h.find('search-input').value = '바다산업'
  h.view.element.querySelector('form').fire('submit'); await settle()
  const [found, plain] = h.view.element.querySelectorAll('.egdesk-file-content-result')
  assert.deepEqual([found, plain].map(row => row.querySelector('.egdesk-file-content-location').textContent), ['견적/견적서.xlsx (거래처)', 'note.txt:2'])
  assert.deepEqual([found, plain].map(row => row.getAttribute('aria-label')), ['견적/견적서.xlsx (거래처): | 바다산업 |  |', 'note.txt 2행: 바다산업'])
  found.click(); await settle(5)
  assert.deepEqual([h.viewer.querySelector('[aria-selected="true"]').textContent, h.viewer.querySelector('[data-doc-highlight="true"]').children[0].textContent, h.says()], ['거래처', '바다산업', '‘거래처’ 위치로 이동했습니다.'])
  plain.click(); await settle(5)
  assert.match(h.says(), /2행으로 이동했습니다\.$/)
})

test('File card: the document module comes with the first document, and only then', async () => {
  let asks = 0, arrive
  const parts = { get fileDocument() { asks++; return new Promise(resolve => { arrive = () => resolve(FileDocument) }) } }
  const h = await fileCard({ app: otherFile, note: plainFile('note', '메모'), doc: { ...book(), fileId: 'doc' } }, { view: { parts } })
  await h.view.openFile('app'); await h.view.openFile('note')
  assert.equal(asks, 0, 'a card without a document never loads it')
  // Another file asked for while it loads wins, and what was on the card stays until then.
  const late = h.view.openFile('doc'); await settle()
  assert.deepEqual([asks, h.find('editor').value, h.view.snapshot().fileId], [1, '메모', 'note'])
  const next = h.view.openFile('app'); arrive()
  assert.deepEqual([await late, await next], [false, true]); await settle()
  assert.deepEqual([h.view.snapshot().fileId, h.viewer.textContent, h.view.shownDocument()], ['app', '이 형식은 편집할 수 없습니다.', null])
})

test('File card: a file that turns into a document on the disk waits for the module, and never comes over the next file', async () => {
  let arrive
  const parts = { get fileDocument() { return new Promise(resolve => { arrive = () => resolve(FileDocument) }) } }
  const h = await fileCard({ app: otherFile, note: plainFile('note', '메모') }, { view: { parts } })
  await h.view.openFile('app')
  h.files.app = { ...book(), fileId: 'app' }
  const passed = h.view.recheckOpenFile(); await settle()
  await h.view.openFile('note'); arrive()
  assert.deepEqual([await passed, h.view.snapshot().fileId, h.find('editor').value, h.viewer.dataset.document], [false, 'note', '메모', undefined])
  h.files.app = otherFile; await h.view.openFile('app')
  h.files.app = { ...book(), fileId: 'app' }
  assert.deepEqual([await h.view.recheckOpenFile(), h.viewer.dataset.document, h.view.shownDocument()?.sectionCount], [true, 'true', 3])
})

test('File card: without the document module the card still works, and says the file cannot be edited here', async () => {
  const h = await fileCard({ note: plainFile('note', '메모'), doc: { ...book(), fileId: 'doc' } }, { view: { parts: { fileDocument: null } } })
  assert.equal(await h.view.openFile('doc'), true); await settle()
  assert.deepEqual([h.viewer.textContent, h.says(), h.view.shownDocument(), h.view.documentCaptureRef(), h.view.revealLine(1)], ['이 형식은 편집할 수 없습니다.', '읽기 전용 파일 정보가 열렸습니다.', null, null, false])
  await h.view.openFile('note'); assert.equal(h.find('editor').value, '메모')
  assert.equal(h.view.destroySync(), true)
})

test('File card, switch off: every other file goes the old way, and the snapshot says no document', async () => {
  const h = await fileCard({ app: otherFile, note: plainFile('note', '메모') })
  await h.view.openFile('app'); await settle()
  assert.deepEqual([h.viewer.textContent, h.viewer.children.length, { ...h.viewer.dataset }, h.says()], ['이 형식은 편집할 수 없습니다.', 0, {}, '읽기 전용 파일 정보가 열렸습니다.'])
  assert.deepEqual(h.view.snapshot(), { rootId: 'root', rootName: '폴더', projectId: null, fileId: 'app', fileName: '설치.dmg', draftId: null, sourceRevision: 'r', sourceConnection: 'connected', bufferRevision: null, savedRevision: null, dirty: false, originalDirty: false, scrollTop: 0, document: null })
  assert.deepEqual([h.view.shownDocument(), h.view.documentCaptureRef(), h.view.revealLine(1), h.says()], [null, null, false, '읽기 전용 파일 정보가 열렸습니다.'])
  await h.view.openFile('note')
  assert.deepEqual([{ ...h.viewer.dataset }, h.view.snapshot().document, h.view.snapshot().draftId], [{}, null, 'd-note'])
})

// ---- the chat ----
test('Antigravity takes pictures only where the bridge says documents and pictures are on', () => {
  const off = '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex나 Claude 대화에서 보낼 수 있습니다.'
  for (const capabilities of [undefined, null, [], ['pictures'], 'multimodal-docs', { multimodalDocs: true }]) for (const connected of [true, false]) assert.equal(ChatState.pictureSendBlock('antigravity', capabilities, connected), off)
  assert.equal(ChatState.pictureSendBlock('gemini', ['pictures']), off)
  assert.equal(ChatState.pictureSendBlock('antigravity', ['pictures', 'multimodal-docs']), null)
  assert.match(ChatState.pictureSendBlock('antigravity', ['multimodal-docs']), /EG-Desk를 다시 켠 뒤/)
  assert.match(ChatState.pictureSendBlock('gemini', ['pictures', 'multimodal-docs']), /Codex, Claude, Antigravity 대화에서/)
  for (const engine of ['codex', 'claude']) {
    assert.equal(ChatState.pictureSendBlock(engine, ['pictures']), null)
    assert.equal(ChatState.pictureSendBlock(engine, ['pictures', 'multimodal-docs']), null)
    assert.equal(ChatState.pictureSendBlock(engine, undefined, false), '아직 연결되지 않았습니다. 잠시 뒤 다시 붙여 주세요.')
    assert.equal(ChatState.pictureSendBlock(engine, []), '지금은 그림을 보낼 수 없습니다. EG-Desk를 다시 켠 뒤 보내 주세요.')
  }
})

test('the refusal of a picture names Antigravity only where it can take one', () => {
  const refused = { code: 'CHAT_PICTURE_ENGINE', message: 'This AI engine connection does not take pictures' }, off = ChatState.BRIDGE_ERROR_TEXTS.CHAT_PICTURE_ENGINE
  assert.equal(off, '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex나 Claude 대화에서 보낼 수 있습니다.')
  for (const codex of [undefined, null, {}, { chatCapabilities: null }, { chatCapabilities: ['pictures'] }]) assert.equal(ChatState.bridgeErrorDisplayText(refused, codex), off)
  const on = { chatCapabilities: ['pictures', 'multimodal-docs'] }
  assert.equal(ChatState.bridgeErrorDisplayText(refused, on), '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex, Claude, Antigravity 대화에서 보낼 수 있습니다.')
  // An Antigravity without pictures must not be told to go to Antigravity.
  const old = { code: 'CHAT_PICTURE_ENGINE', message: 'This Antigravity connection does not take pictures' }
  assert.doesNotMatch(ChatState.bridgeErrorDisplayText(old, on), /Antigravity 대화에서/)
  assert.match(ChatState.bridgeErrorDisplayText(old, on), /Antigravity/)
  assert.equal(ChatState.bridgeErrorDisplayText(old, null), off)
  assert.equal(ChatState.bridgeErrorDisplayText({ code: 'CHAT_PICTURE_LIMIT', message: 'x' }, on), ChatState.BRIDGE_ERROR_TEXTS.CHAT_PICTURE_LIMIT)
})

const chip = (range = null, fields = {}) => ({ id: 'input-1', kind: 'file', label: '견적서.xlsx · 거래처', sourceRef: { viewId: 'card-1', boardId: 'board-1', fileId: 'doc', documentMode: true, sha256: SHA, diskRevision: `1:2:${SHA}`, ...(range ? { range } : {}), ...fields } })
const held = (range = null, fields = {}) => ({ fileId: 'doc', mode: 'document', sha256: SHA, diskRevision: `1:2:${SHA}`, ...(range ? { range } : {}), ...fields })

test('a read-only document is captured by the bytes that were looked at', () => {
  assert.deepEqual(InputContext.captureAttachment(chip({ sheets: [2] }), null, 100, held({ sheets: [2] })), { id: 'input-1', kind: 'file', label: '견적서.xlsx · 거래처', capturedAt: 100,
    sourceRef: { kind: 'file', resourceId: 'doc', viewId: 'card-1' }, captureScope: { type: 'file' }, managedFileView: held({ sheets: [2] }) })
  assert.deepEqual(InputContext.captureAttachment(chip(), null, 100, held()).managedFileView, held())
  assert.throws(() => InputContext.captureAttachment(chip()), /현재 내용/)
  const refused = [[chip(), held(null, { sha256: OTHER_SHA })], [chip(), held(null, { diskRevision: 'x' })], [chip(), held(null, { fileId: 'other' })], [chip(), held({ sheets: [2] })], [chip({ sheets: [2] }), held()], [chip({ sheets: [2] }), held({ sheets: [1] })],
    [chip(), held(null, { mode: 'edit' })], [chip(), held(null, { path: '/etc/passwd' })], [chip(null, { path: '/tmp/a.pdf' }), held()], [chip(null, { uri: 'file:///tmp/a.pdf' }), held()], [chip(null, { viewId: null }), held()], [chip(null, { draftId: 'd' }), held()],
    [chip(null, { sha256: 'short' }), held(null, { sha256: 'short' })], [{ ...chip(), kind: 'picture' }, held()], [chip(), []], [chip(), 'document']]
  for (const range of [{}, { pages: [] }, { pages: [0] }, { pages: ['1'] }, { pages: [1], sheets: [1] }, { lines: [1] }, [1], 'pages', { pages: 1 }]) refused.push([chip(range), held(range)])
  for (const [source, ref] of refused) assert.throws(() => InputContext.captureAttachment(source, null, 100, ref), /다시 첨부해 주세요/, JSON.stringify([source.sourceRef, ref]))
})

test('chips: another part of the document stands beside the first, a newer reading takes the place of the old one', () => {
  const one = InputContext.addInputSources([], [chip({ sheets: [1] }), chip({ sheets: [2] }, {}), chip({ sheets: [1] })].map((source, at) => ({ ...source, id: `i-${at}` })))
  assert.deepEqual(one.map(source => source.id), ['i-0', 'i-1'])
  const newer = InputContext.addInputSources(one, [{ ...chip({ sheets: [1] }, { sha256: OTHER_SHA }), id: 'i-9' }])
  assert.deepEqual(newer.map(source => [source.id, source.sourceRef.sha256]), [['i-9', OTHER_SHA], ['i-1', SHA]])
  // The same words saved as a new file are another reading too; the very same reading keeps its chip.
  const saved = InputContext.addInputSources(newer, [{ ...chip({ sheets: [2] }, { diskRevision: `1:3:${SHA}` }), id: 'i-10' }, { ...chip({ sheets: [1] }, { sha256: OTHER_SHA }), id: 'i-11' }])
  assert.deepEqual(saved.map(source => source.id), ['i-9', 'i-10'])
  assert.equal(InputContext.inputSourceLocation(chip()), '파일 카드 · 읽기 전용 문서')
})

test('switch off: a working copy, a path and a picture are captured as before', () => {
  const working = { id: 'w', kind: 'file', label: 'a.txt · 작업사본', sourceRef: { viewId: 'card-1', fileId: 'f', draftId: 'd' } }, ref = { fileId: 'f', draftId: 'd', head: 'h', revision: 0 }
  assert.deepEqual(InputContext.captureAttachment(working, null, 5, ref), { id: 'w', kind: 'file', label: 'a.txt · 작업사본', capturedAt: 5, sourceRef: { kind: 'file', resourceId: 'f', viewId: 'card-1' }, captureScope: { type: 'file' }, managedFileView: ref })
  assert.throws(() => InputContext.captureAttachment(working, null, 5, held(null, { fileId: 'f' })), /고정 캡처/, 'a document reading is not a working copy')
  assert.throws(() => InputContext.captureAttachment({ ...working, sourceRef: { viewId: 'card-1', fileId: 'doc' } }, null, 5, held()), /고정 캡처/)
  const picked = { id: 'p', kind: 'file', label: 'a.pdf', sourceRef: { path: '/tmp/a.pdf' } }
  assert.deepEqual(InputContext.captureAttachment(picked, null, 5).sourceRef, { kind: 'file', resourceId: '/tmp/a.pdf', path: '/tmp/a.pdf' })
  assert.equal(InputContext.inputSourceKey(working), JSON.stringify(['file', 'card-1', null, null, null, 'f', 'd']))
  assert.equal(InputContext.inputSourceKey({ kind: 'picture', sourceRef: { fileId: 'pic-1' } }), JSON.stringify(['picture', 'pic-1']))
  assert.deepEqual([InputContext.inputSourceLocation(working), InputContext.inputSourceLocation(picked)], ['파일 카드 · 현재 작업사본', '/tmp/a.pdf'])
  assert.deepEqual(InputContext.addInputSources([working], [{ ...working, id: 'again' }]).map(source => source.id), ['w'])
})
