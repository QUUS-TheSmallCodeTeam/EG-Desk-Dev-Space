// A PDF, HWPX, XLSX or DOCX in the File card's viewer, read only (EGDESK_MULTIMODAL_DOCS, default off).
//
// The helper has already taken the words and the tables out of the file (readFile, kind 'document'), so plain data comes here.
// Whoever made the file still wrote it: every word goes on the card as text, and nothing in it is ever read as markup.
//
// The looks are the stylesheet's, by .egdesk-file-viewer[data-document="true"] and .egdesk-file-doc-*. A paragraph and a cell keep their
// own line breaks as \n, so they need white-space: pre-wrap there.

const FORMATS = Object.freeze(['pdf', 'hwpx', 'xlsx', 'docx'])
// How much of one sheet or page is drawn at once. A sheet can hold 2,000 rows of 64 cells, too much to lay out in one go.
const DRAWN_AT_ONCE = 400
const HIGHLIGHT_MS = 6000
const MAX_WARNINGS = 5

const UNREADABLE = '문서를 열지 못했습니다.'
const UNSAFE = '안전 기준을 넘는 비정상 문서 구조가 감지되어 열지 않았습니다.'
export const FILE_DOCUMENT_ERROR_TEXTS = Object.freeze({
  DOC_TOO_LARGE: '문서 파일이 20MB를 넘어 열지 않았습니다.',
  DOC_ENCRYPTED: '암호가 걸린 문서라서 열 수 없습니다. 암호를 푼 뒤 다시 열어 주세요.',
  DOC_CORRUPT: '문서 파일이 손상되어 내용을 읽을 수 없습니다.',
  DOC_MAGIC_MISMATCH: '파일 이름의 형식과 실제 내용이 달라 안전을 위해 열지 않았습니다.',
  DOC_ZIP_BOMB: UNSAFE,
  DOC_UNSAFE_ARCHIVE: UNSAFE,
  DOC_UNSAFE_XML: UNSAFE,
  DOC_TIMEOUT: '문서를 읽는 데 시간이 너무 오래 걸려 중단했습니다.',
  DOC_PDF_SCANNED_IMAGE: '글자가 들어 있지 않은 스캔 이미지 PDF입니다. 화면을 캡처해 그림으로 첨부하거나 OCR 후 열어 주세요.',
  DOC_LEGACY_UNSUPPORTED: '구형 문서 형식은 지원하지 않습니다. 최신 형식(.hwpx, .docx, .xlsx)이나 PDF로 저장한 뒤 열어 주세요.',
  DOC_UNSUPPORTED_COMPRESSION: '이 문서가 쓰는 압축 방식은 지원하지 않습니다. 문서를 다시 저장한 뒤 열어 주세요.',
  DOC_TOO_COMPLEX: '문서 구조가 너무 복잡해 열지 않았습니다. 문서를 나누어 저장한 뒤 열어 주세요.',
  DOC_PDF_UNREADABLE_FONT: '이 PDF의 글꼴에서는 글자를 읽어 낼 수 없습니다. 화면을 캡처해 그림으로 첨부해 주세요.',
})

/** Why a document did not open, in Korean: the helper's own words when they are Korean, else what its code means. */
export function fileDocumentErrorText(error) {
  const said = typeof error?.message === 'string' ? error.message.trim() : ''
  if (/[가-힣]/.test(said)) return said
  return typeof error?.code === 'string' && Object.hasOwn(FILE_DOCUMENT_ERROR_TEXTS, error.code) ? FILE_DOCUMENT_ERROR_TEXTS[error.code] : UNREADABLE
}

const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value)
const list = value => (Array.isArray(value) ? value : [])
const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0)
const wordsOf = value => {
  const held = isRecord(value) ? value.text : value
  return typeof held === 'string' ? held : typeof held === 'number' || typeof held === 'boolean' ? String(held) : ''
}
// A sheet's name also stands on a chat chip: no hidden or direction-turning letters, and not endless.
const labelOf = (value, otherwise) => {
  const clean = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim() : ''
  return [...clean].slice(0, 80).join('') || otherwise
}
// A line of the helper's text and what is drawn from it, without the marks (# and |) that only one of them has.
const lineKey = text => text.replace(/<br\s*\/?>/gi, '').replace(/[\s|#\\]+/g, '')

// One sheet or page as the row of things to draw. `line`: how far below the section's own heading line it stands in the helper's text.
function readSection(section, at) {
  const sheet = section.kind === 'sheet', items = []
  let line = 1, table = 0
  const readTable = (headers, rows) => {
    const body = list(rows).filter(Array.isArray).map(row => row.map(wordsOf)), head = list(headers).map(wordsOf)
    const width = body.reduce((widest, row) => Math.max(widest, row.length), head.length) // a sheet can have more rows than a call takes arguments
    if (!width) return
    table++
    const add = (cells, isHead) => { items.push({ table, isHead, cells: [...cells, ...Array(width - cells.length).fill('')], line }); line += isHead ? 2 : 1 } // the line of dashes under the head
    if (head.length) add(head, true)
    for (const row of body) add(row, false)
  }
  if (sheet) readTable(list(section.rows)[0], list(section.rows).slice(1))
  else for (const block of list(section.blocks).filter(isRecord)) {
    if (block.type === 'table') { readTable(block.headers, block.rows); continue }
    const text = wordsOf(block)
    if (!text) continue
    items.push({ text, level: block.type === 'heading' ? Math.min(4, count(block.level) || 1) : 0, line })
    line += text.split('\n').length
  }
  return { sheet, items, index: count(section.index) || at + 1, label: labelOf(section.label ?? section.title, sheet ? `시트 ${at + 1}` : `${at + 1}쪽`),
    startLine: section.startLine, endLine: section.endLine, shortened: section.truncatedRows === true ? list(section.rows).length : 0 }
}

// Moves only this box. scrollIntoView would move the desk behind the card too.
function bring(box, node, sideways = false) {
  const frame = box.getBoundingClientRect?.(), place = node.getBoundingClientRect?.()
  if (!frame || !place) return
  const zoom = frame.width / box.offsetWidth || 1
  if (sideways) box.scrollLeft += (place.left + place.width / 2 - frame.left - frame.width / 2) / zoom
  else box.scrollTop += (place.top + place.height / 2 - frame.top - frame.height / 2) / zoom
}

let made = 0

export function createEGDeskFileDocument({ document, viewer, onAttach = null, timers = globalThis }) {
  const canAttach = typeof onAttach === 'function', key = `egdesk-file-doc-${++made}`
  let shown = null // { fileId, name, format, sha256, diskRevision, lines, sections, at, only }
  let parts = null // what is on the card for it
  let left = null // where a document stood when the same file could not be read for a moment
  let marked = null, markTimer = null

  const el = (tag, className, text) => {
    const node = document.createElement(tag)
    node.className = className
    if (text != null) node.textContent = text
    return node
  }
  const button = (label, className, action) => {
    const node = el('button', className, label)
    node.type = 'button'
    node.addEventListener('click', action)
    return node
  }
  const section = () => shown.sections[shown.at]

  function unmark() {
    if (markTimer !== null) { timers.clearTimeout(markTimer); markTimer = null }
    if (marked) delete marked.dataset.docHighlight
    marked = null
  }
  function mark(node) {
    marked = node
    node.dataset.docHighlight = 'true'
    markTimer = timers.setTimeout(() => { markTimer = null; unmark() }, HIGHLIGHT_MS)
    markTimer?.unref?.()
  }

  // Draws on until this many things of the sheet or page stand on the card.
  function draw(until) {
    const { items } = section(), end = Math.min(items.length, until)
    while (parts.drawn.length < end) {
      const item = items[parts.drawn.length]
      let node
      if (item.cells) {
        if (parts.table !== item.table) {
          parts.table = item.table
          const table = el('table', 'egdesk-file-doc-table')
          parts.body = el('tbody', 'egdesk-file-doc-rows')
          if (item.isHead) { parts.head = el('thead', 'egdesk-file-doc-rows'); table.append(parts.head) }
          table.append(parts.body)
          parts.panel.append(table)
        }
        node = el('tr', 'egdesk-file-doc-row')
        for (const words of item.cells) {
          const cell = el(item.isHead ? 'th' : 'td', 'egdesk-file-doc-cell', words)
          if (item.isHead) cell.setAttribute('scope', 'col')
          node.append(cell)
        }
        (item.isHead ? parts.head : parts.body).append(node)
      } else {
        node = item.level ? el(`h${item.level}`, 'egdesk-file-doc-heading', item.text) : el('p', 'egdesk-file-doc-paragraph', item.text)
        parts.panel.append(node)
      }
      parts.drawn.push(node)
    }
    const rest = items.length - parts.drawn.length
    if (!rest && document.activeElement === parts.more) viewer.focus?.({ preventScroll: true })
    parts.more.hidden = !rest
    parts.more.textContent = `이어서 더 보기 · ${rest.toLocaleString('ko-KR')}줄 남음`
  }

  function refreshChoice() {
    if (!canAttach) return
    const whole = shown.sections.length < 2
    parts.only.hidden = whole
    parts.only.setAttribute('aria-pressed', String(shown.only))
    parts.attach.title = `${current().selectedLabel} 내용을 채팅에 첨부합니다.`
  }

  // Another sheet or page. The tabs themselves stay, so the keys stay on them.
  function turnTo(at, until = DRAWN_AT_ONCE) {
    unmark()
    shown.at = at
    parts.tabs.forEach((tab, index) => {
      tab.setAttribute('aria-selected', String(index === at))
      tab.tabIndex = index === at ? 0 : -1
    })
    for (const [node, edge] of parts.turns) node.setAttribute('aria-disabled', String(at === edge))
    if (parts.tabs[at]) { parts.panel.setAttribute('aria-labelledby', parts.tabs[at].id); bring(parts.strip, parts.tabs[at], true) }
    parts.drawn = []; parts.table = 0
    parts.panel.replaceChildren()
    const here = section()
    if (here) draw(until)
    else parts.more.hidden = true
    parts.note.textContent = !here?.items.length ? here?.sheet ? '이 시트에는 내용이 없습니다.' : '여기에는 읽을 수 있는 내용이 없습니다.'
      : here.shortened ? `이 시트는 앞 ${here.shortened.toLocaleString('ko-KR')}행까지만 보입니다.` : ''
    parts.note.hidden = !parts.note.textContent
    viewer.scrollTop = 0
    refreshChoice()
  }

  // The strip of sheets, or of pages with the buttons that go one back and one on.
  function buildTurner(sheets) {
    const nav = el('div', 'egdesk-file-doc-nav'), strip = el('div', 'egdesk-file-doc-tabs')
    strip.setAttribute('role', 'tablist')
    strip.setAttribute('aria-label', sheets ? '시트' : '쪽')
    parts.strip = strip
    parts.tabs = shown.sections.map((one, at) => {
      const tab = button(one.label, 'egdesk-file-doc-tab', () => turnTo(at))
      tab.id = `${key}-tab-${at + 1}`
      tab.title = one.label
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-controls', parts.panel.id)
      return tab
    })
    for (const tab of parts.tabs) strip.append(tab)
    strip.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      const at = parts.tabs.indexOf(event.target), end = parts.tabs.length - 1
      if (at < 0) return
      const next = event.key === 'ArrowRight' ? (at === end ? 0 : at + 1) : event.key === 'ArrowLeft' ? (at || end + 1) - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? end : -1
      if (next < 0) return
      event.preventDefault()
      turnTo(next); parts.tabs[next].focus()
    })
    const turn = (label, step, edge) => {
      // Kept pressable at the edge: a button that switches itself off would drop the keyboard's place.
      const node = button(label, 'egdesk-file-doc-turn', () => { if (shown.at !== edge) turnTo(shown.at + step) })
      parts.turns.push([node, edge])
      return node
    }
    if (sheets) nav.append(strip)
    else nav.append(turn('이전', -1, 0), strip, turn('다음', 1, shown.sections.length - 1))
    nav.hidden = shown.sections.length < (sheets ? 1 : 2)
    return nav
  }

  function buildHead(doc, sheets) {
    const head = el('div', 'egdesk-file-doc-head'), here = shown.sections.length
    const all = Math.max(here, count(sheets ? doc?.meta?.sheetCount : doc?.meta?.pageCount))
    head.append(el('span', 'egdesk-file-doc-format', shown.format ? shown.format.toUpperCase() : '문서'),
      el('span', 'egdesk-file-doc-summary', sheets ? all > here ? `전체 시트 ${all}개 중 ${here}개` : `시트 ${here}개` : all > here ? `전체 ${all}쪽 중 ${here}쪽` : `${here}쪽`))
    const badge = (name, text) => { const node = el('span', 'egdesk-file-doc-badge', text); node.dataset.docBadge = name; head.append(node) }
    badge('read-only', '읽기 전용')
    if (doc?.truncated === true) badge('truncated', '일부만 표시')
    if (doc?.meta?.encryptedOwnerOnly === true) badge('restricted', '편집이 제한된 문서')
    if (canAttach) {
      parts.only = button(sheets ? '이 시트만' : '이 쪽만', 'egdesk-file-doc-only', () => { shown.only = !shown.only; refreshChoice() })
      parts.attach = button('채팅에 첨부', 'egdesk-file-doc-attach', () => onAttach(current()))
      head.append(parts.only, parts.attach)
    }
    return head
  }

  // Where the person is in the document on the card.
  const placeNow = () => shown && { sheet: !!section()?.sheet, label: section()?.label, at: shown.at, only: shown.only, drawn: parts.drawn.length, top: viewer.scrollTop, side: viewer.scrollLeft }

  /** Puts what readFile answered on the card. follows: the same file, changed on the disk, so the sheet or page and the place in it stay. */
  function show(read, { follows = false } = {}) {
    if (read?.kind === 'document-error') { showError(read.documentError, { follows }); return false }
    const place = follows ? placeNow() || left : null, onTab = follows && !!parts?.tabs.includes(document.activeElement)
    const doc = isRecord(read?.document) ? read.document : null, format = FORMATS.includes(doc?.format) ? doc.format : null
    const sections = list(doc?.sections).filter(isRecord).map(readSection), sheets = format === 'xlsx' || !!sections[0]?.sheet
    const text = typeof read?.text === 'string' ? read.text : ''
    unmark()
    left = null
    shown = { fileId: read?.fileId || null, name: read?.name || '', format, sha256: read?.sha256 || null, diskRevision: read?.diskRevision || null, lines: text ? text.split('\n') : [], sections, at: 0, only: false }
    const panel = el('div', 'egdesk-file-doc-page')
    panel.id = `${key}-page`
    panel.setAttribute('role', 'tabpanel')
    parts = { panel, turns: [], drawn: [], table: 0, head: null, body: null, note: el('p', 'egdesk-file-doc-note'), more: button('', 'egdesk-file-doc-more', () => draw(parts.drawn.length + DRAWN_AT_ONCE)) }
    const warnings = list(doc?.warnings).filter(line => typeof line === 'string' && line.trim()).slice(0, MAX_WARNINGS).map(line => el('p', 'egdesk-file-doc-warning', line))
    viewer.dataset.document = 'true'
    if (format) viewer.dataset.docFormat = format; else delete viewer.dataset.docFormat
    viewer.replaceChildren(buildHead(doc, sheets), ...warnings, buildTurner(sheets), panel, parts.more, parts.note)
    // A sheet is known by its name, since others may have come before it; a page only by its number.
    const again = !place ? -1 : place.sheet ? sections.findIndex(one => one.label === place.label) : place.at < sections.length ? place.at : -1
    if (again >= 0) shown.only = place.only && sections.length > 1
    turnTo(again >= 0 ? again : place ? Math.max(0, Math.min(place.at, sections.length - 1)) : 0, again >= 0 ? Math.max(DRAWN_AT_ONCE, place.drawn) : DRAWN_AT_ONCE)
    if (again >= 0) { viewer.scrollTop = place.top; viewer.scrollLeft = place.side }
    if (onTab) parts.tabs[shown.at]?.focus({ preventScroll: true })
    return true
  }

  /** Says why the file's document cannot be shown. */
  function showError(documentError, { follows = false } = {}) {
    left = follows ? placeNow() || left : null
    unmark()
    shown = parts = null
    viewer.dataset.document = 'true'
    delete viewer.dataset.docFormat
    viewer.replaceChildren(el('p', 'egdesk-file-doc-error', fileDocumentErrorText(documentError)))
  }

  /** Takes the document off the card. Nothing is touched when there is none. */
  function clear() {
    if (viewer.dataset.document !== 'true') return
    unmark()
    shown = parts = left = null
    delete viewer.dataset.document
    delete viewer.dataset.docFormat
    viewer.replaceChildren()
  }

  // Which drawn thing a line of the helper's text is: the nth line that reads so is the nth thing that reads so. A line with no words
  // of its own (a line of dashes, the section's heading) belongs to what stands above it.
  function itemAt(one, lineNumber) {
    const wanted = lineKey(shown.lines[lineNumber - 1] || '')
    if (wanted) {
      let nth = 0
      for (let line = Math.max(1, one.startLine); line <= lineNumber; line++) if (lineKey(shown.lines[line - 1] || '') === wanted) nth++
      for (const [index, item] of one.items.entries()) {
        for (const words of item.cells ? [item.cells.join('')] : item.text.split('\n')) if (lineKey(words) === wanted && --nth === 0) return index
      }
    }
    return one.items.findLastIndex(item => item.line <= lineNumber - one.startLine)
  }

  /** Goes to a 1-based line of the text the helper took out: its sheet or page, and the row or paragraph it is, which stands out for a while. */
  function revealLine(lineNumber) {
    if (!shown || !Number.isInteger(lineNumber) || lineNumber < 1) return false
    const at = shown.sections.findIndex(one => lineNumber >= one.startLine && lineNumber <= one.endLine)
    if (at < 0) return false
    if (at !== shown.at) turnTo(at); else unmark()
    const index = itemAt(section(), lineNumber)
    if (index < 0) { viewer.scrollTop = 0; return true }
    if (index >= parts.drawn.length) draw(index + DRAWN_AT_ONCE)
    mark(parts.drawn[index])
    bring(viewer, parts.drawn[index])
    return true
  }

  /** The part a chat message would take: { pages: [n] } or { sheets: [n] }, or null for the whole document. */
  const selectedRange = () => (shown?.only && section() ? Object.freeze({ [section().sheet ? 'sheets' : 'pages']: Object.freeze([section().index]) }) : null)

  /** The document on the card now; null when there is none, or it could not be opened. */
  const current = () => shown && Object.freeze({ fileId: shown.fileId, name: shown.name, format: shown.format, sha256: shown.sha256, diskRevision: shown.diskRevision,
    sectionCount: shown.sections.length, sectionLabel: section()?.label || '', selectedRange: selectedRange(), selectedLabel: shown.only && section() ? section().label : '전체' })

  return { show, showError, clear, current, selectedRange, revealLine }
}
