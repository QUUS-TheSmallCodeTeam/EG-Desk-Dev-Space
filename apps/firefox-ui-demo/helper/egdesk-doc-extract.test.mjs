// The four everyday office files (PDF, HWPX, XLSX, DOCX) become one plain shape. Every file here is built in memory by this test: nothing is read from disk.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { createDocumentCache, DOC_ERRORS, DOC_LIMITS, documentFormatOf, extractDocument, isLegacyDocumentName, sectionLabelAt, sliceDocument } from './egdesk-doc-extract.mjs'

const MIB = 1024 * 1024
const mac = process.platform === 'darwin'
const code = result => (result.ok ? 'ok' : result.code)

// ---- files made by hand -----------------------------------------------------------------------------------------------------------------

/** A ZIP; every header field a hostile file could lie about can be set. */
function zip(files, { comment = '', count = null } = {}) {
  const parts = [], central = []
  let at = 0
  for (const { name, data = '', method = 8, flags = 0, size = null, crc = null, mode = null, localName = name, extra = null, body: given = null } of files) {
    const plain = Buffer.from(data), body = given ?? (method === 8 ? deflateRawSync(plain) : plain)
    const sum = crc ?? crc32(plain), declared = size ?? plain.length
    const label = Buffer.from(name), local = Buffer.from(localName)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(method, 8)
    head.writeUInt32LE(sum, 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(declared, 22); head.writeUInt16LE(local.length, 26)
    parts.push(head, local, body)
    const row = Buffer.alloc(46), more = extra ? extra({ at, declared, packed: body.length }) : Buffer.alloc(0)
    row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(mode === null ? 20 : (3 << 8) | 20, 4); row.writeUInt16LE(20, 6); row.writeUInt16LE(flags, 8); row.writeUInt16LE(method, 10)
    row.writeUInt32LE(sum, 16); row.writeUInt32LE(extra ? 0xffffffff : body.length, 20); row.writeUInt32LE(extra ? 0xffffffff : declared, 24)
    row.writeUInt16LE(label.length, 28); row.writeUInt16LE(more.length, 30); row.writeUInt32LE(mode === null ? 0 : (mode << 16) >>> 0, 38); row.writeUInt32LE(extra ? 0xffffffff : at, 42)
    central.push(row, label, more)
    at += head.length + local.length + body.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), note = Buffer.from(comment)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count ?? files.length, 8); end.writeUInt16LE(count ?? files.length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16); end.writeUInt16LE(note.length, 20)
  return Buffer.concat([...parts, directory, end, note])
}
const zip64Extra = ({ at, declared, packed }) => {
  const out = Buffer.alloc(28)
  out.writeUInt16LE(1, 0); out.writeUInt16LE(24, 2); out.writeBigUInt64LE(BigInt(declared), 4); out.writeBigUInt64LE(BigInt(packed), 12); out.writeBigUInt64LE(BigInt(at), 20)
  return out
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const TYPES = { name: '[Content_Types].xml', data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` }

const WP = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
const wp = (text, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const docx = (body, more = []) => zip([TYPES, { name: 'word/document.xml', data: `${XML}<w:document ${WP}><w:body>${body}</w:body></w:document>` }, ...more])
const wtable = rows => `<w:tbl><w:tblPr/>${rows.map(row => `<w:tr>${row.map(cell => (typeof cell === 'string' ? `<w:tc><w:tcPr/>${wp(cell)}</w:tc>` : cell.xml)).join('')}</w:tr>`).join('')}</w:tbl>`

const HP = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const hp = (inner, attrs = '') => `<hp:p id="0" ${attrs}><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const ht = text => `<hp:t>${text}</hp:t>`
const hc = (col, row, paragraphs, span = [1, 1]) => `<hp:tc><hp:subList>${paragraphs.map(text => hp(ht(text))).join('')}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${span[0]}" rowSpan="${span[1]}"/></hp:tc>`
const htable = rows => `<hp:tbl rowCnt="${rows.length}">${rows.map(cells => `<hp:tr>${cells.join('')}</hp:tr>`).join('')}</hp:tbl>`
const hwpx = (sections, { spine = sections.map((_, index) => index), more = [] } = {}) => zip([
  { name: 'mimetype', data: 'application/hwp+zip', method: 0 },
  { name: 'Contents/content.hpf', data: `${XML}<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml"/>${sections.map((_, index) => `<opf:item id="s${index}" href="Contents/section${index}.xml"/>`).join('')}</opf:manifest><opf:spine><opf:itemref idref="header"/>${spine.map(index => `<opf:itemref idref="s${index}"/>`).join('')}</opf:spine></opf:package>` },
  ...sections.map((body, index) => ({ name: `Contents/section${index}.xml`, data: `${XML}<hs:sec ${HP}>${body}</hs:sec>` })),
  ...more])

const SS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
/** sheets: [{ name, rows: '<row …>', state? }]; files are numbered backwards so that only the relationship can say which is which. */
function xlsx(sheets, { shared = null, styles = null, workbookPr = '' } = {}) {
  const file = index => `sheet${sheets.length - index}.xml`
  return zip([TYPES,
    { name: 'xl/workbook.xml', data: `${XML}<workbook ${SS}>${workbookPr}<sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}"${sheet.state ? ` state="${sheet.state}"` : ''} r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${XML}<Relationships>${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${REL}/worksheet" Target="${index % 2 ? '/xl/' : ''}worksheets/${file(index)}"/>`).join('')}</Relationships>` },
    ...(shared ? [{ name: 'xl/sharedStrings.xml', data: `${XML}<sst ${SS}>${shared.map(item => (item.startsWith('<') ? `<si>${item}</si>` : `<si><t>${item}</t></si>`)).join('')}</sst>` }] : []),
    ...(styles ? [{ name: 'xl/styles.xml', data: `${XML}<styleSheet ${SS}>${styles}</styleSheet>` }] : []),
    ...sheets.map((sheet, index) => ({ name: `xl/worksheets/${file(index)}`, data: `${XML}<worksheet ${SS}><sheetData>${sheet.rows}</sheetData><mergeCells/></worksheet>` }))])
}

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex')
const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest()
function rc4(key, data) {
  const box = Uint8Array.from({ length: 256 }, (_, index) => index), out = Buffer.from(data)
  for (let i = 0, j = 0; i < 256; i += 1) { j = (j + box[i] + key[i % key.length]) & 255; [box[i], box[j]] = [box[j], box[i]] }
  for (let n = 0, i = 0, j = 0; n < out.length; n += 1) { i = (i + 1) & 255; j = (j + box[i]) & 255; [box[i], box[j]] = [box[j], box[i]]; out[n] ^= box[(box[i] + box[j]) & 255] }
  return out
}
const hex16 = text => [...text].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('')

/** A PDF of Korean lines: a CID font with Identity-H, whose codes mean nothing without the ToUnicode table. */
function pdf(pages, { toUnicode = true, password = null, objStm = false, image = false, ascii85 = false } = {}) {
  const letters = [...new Set(pages.flat().join(''))], cid = new Map(letters.map((letter, index) => [letter, index + 1]))
  const id = Buffer.alloc(16, 7), permissions = Buffer.alloc(4)
  permissions.writeInt32LE(-44)
  let key = null, owner = null, user = null
  if (password) {
    const pad = text => Buffer.concat([Buffer.from(text, 'latin1'), PAD]).subarray(0, 32)
    owner = rc4(md5(pad(password.owner ?? password.user)).subarray(0, 5), pad(password.user))
    key = md5(pad(password.user), owner, permissions, id).subarray(0, 5)
    user = rc4(key, PAD)
  }
  const seal = (number, data) => (key ? rc4(md5(key, Buffer.from([number & 255, number >> 8, 0, 0, 0])).subarray(0, 10), data) : data)
  const text = (number, value) => `<${seal(number, Buffer.from(value, 'latin1')).toString('hex')}>`
  const objects = new Map()
  const stream = (number, dict, data) => {
    let packed = deflateSync(Buffer.from(data)), filter = '/FlateDecode'
    if (ascii85) { packed = Buffer.from(base85(packed)); filter = '[/ASCII85Decode /FlateDecode]' }
    const body = seal(number, packed)
    objects.set(number, Buffer.concat([Buffer.from(`<< ${dict} /Filter ${filter} /Length ${body.length} >>\nstream\n`), body, Buffer.from('\nendstream')]))
  }
  const first = 10
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${first + index * 2} 0 R`).join(' ')}] /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> >>`)
  objects.set(3, `<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding /Identity-H /DescendantFonts [4 0 R]${toUnicode ? ' /ToUnicode 6 0 R' : ''} >>`)
  objects.set(4, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Test /DW 1000 /CIDSystemInfo << /Registry ${text(4, 'Adobe')} /Ordering ${text(4, 'Identity')} /Supplement 0 >> /FontDescriptor 5 0 R >>`)
  objects.set(5, '<< /Type /FontDescriptor /FontName /Test /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>')
  const rows = letters.map(letter => `<${cid.get(letter).toString(16).padStart(4, '0')}> <${hex16(letter)}>`)
  if (toUnicode) stream(6, '', `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${rows.length} beginbfchar\n${rows.join('\n')}\nendbfchar\nendcmap\nend\nend`)
  pages.forEach((lines, index) => {
    objects.set(first + index * 2, `<< /Type /Page /Parent 2 0 R /Contents ${first + index * 2 + 1} 0 R >>`)
    const shown = lines.map((line, row) => `BT /F1 12 Tf 1 0 0 1 50 ${780 - row * 20} Tm <${[...line].map(letter => cid.get(letter).toString(16).padStart(4, '0')).join('')}> Tj ET`).join('\n')
    stream(first + index * 2 + 1, '', image ? 'q 100 0 0 100 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x01 EI Q' : `q 1 0 0 1 0 0 cm\n${shown}\nQ`)
  })
  if (objStm) {
    const inner = [1, 2, 3, 4, 5], bodies = inner.map(number => objects.get(number))
    let offset = 0
    const heads = inner.map((number, index) => { const line = `${number} ${offset}`; offset += bodies[index].length + 1; return line }).join(' ') + '\n'
    for (const number of inner) objects.delete(number)
    stream(90, `/Type /ObjStm /N ${inner.length} /First ${heads.length}`, heads + bodies.join('\n') + '\n')
  }
  const parts = [Buffer.from('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n', 'latin1')], offsets = new Map()
  let at = parts[0].length
  for (const [number, body] of objects) {
    const chunk = Buffer.concat([Buffer.from(`${number} 0 obj\n`), Buffer.from(body), Buffer.from('\nendobj\n')])
    offsets.set(number, at); parts.push(chunk); at += chunk.length
  }
  const size = 100, lock = key ? ` /Encrypt << /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -44 >>` : ''
  const tail = `/Root 1 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]${lock}`
  if (objStm) {
    const table = Buffer.alloc((size) * 6)
    for (const [number, where] of offsets) { table[number * 6] = 1; table.writeUInt32BE(where, number * 6 + 1) }
    ;[1, 2, 3, 4, 5].forEach((number, index) => { table[number * 6] = 2; table.writeUInt32BE(90, number * 6 + 1); table[number * 6 + 5] = index })
    const packed = deflateSync(table)
    table[91 * 6] = 1
    parts.push(Buffer.from(`91 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 1] ${tail} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`), packed, Buffer.from(`\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`))
  } else {
    const rows = Array.from({ length: size }, (_, number) => (offsets.has(number) ? `${String(offsets.get(number)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n'))
    parts.push(Buffer.from(`xref\n0 ${size}\n${rows.join('')}trailer\n<< /Size ${size} ${tail} >>\nstartxref\n${at}\n%%EOF\n`))
  }
  return Buffer.concat(parts)
}
function base85(data) {
  let out = ''
  for (let at = 0; at < data.length; at += 4) {
    const part = data.subarray(at, at + 4), block = Buffer.concat([part, Buffer.alloc(4 - part.length)])
    let value = block.readUInt32BE(0)
    if (value === 0 && part.length === 4) { out += 'z'; continue }
    const digits = Array.from({ length: 5 }, () => { const digit = value % 85; value = Math.floor(value / 85); return String.fromCharCode(33 + digit) }).reverse()
    out += digits.slice(0, part.length + 1).join('')
  }
  return out + '~>'
}
const OLE2 = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(1024)])
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)])

/** What every reader of the result relies on: the lines of the text are the lines the sections name, first to last, with nothing left over. */
function linesFit(result) {
  const lines = result.text.split('\n')
  let next = 1
  for (const section of result.sections) {
    assert.equal(section.startLine, next, 'a section starts right after the one before')
    assert.equal(lines[section.startLine - 1], section.kind === 'sheet' ? `--- [시트: ${section.label}] ---` : `--- [${section.label}] ---`)
    const inside = section.kind === 'sheet'
      ? (section.rows.length ? section.rows.length + 1 : 0)
      : section.blocks.reduce((sum, block) => sum + (block.type === 'table' ? block.rows.length + 2 : block.text.split('\n').length), 0)
    assert.equal(section.endLine, section.startLine + inside)
    next = section.endLine + 1
  }
  assert.equal(next - 1, lines.length)
  assert.equal(result.meta.lineCount, lines.length)
  assert.equal(result.meta.charCount, result.text.length)
}

// ---- the four files ---------------------------------------------------------------------------------------------------------------------

test('names: four formats are read, three old ones are known by name, anything else is not a document', () => {
  assert.deepEqual(['a.pdf', 'B.HWPX', '견적.xlsx', 'x.docx', 'a.hwp', 'a.txt', 'pdf', ''].map(documentFormatOf), ['pdf', 'hwpx', 'xlsx', 'docx', null, null, null, null])
  assert.deepEqual(['a.hwp', 'a.DOC', 'a.xls', 'a.docx', 'a.md'].map(isLegacyDocumentName), [true, true, true, false, false])
})

test('DOCX: headings, paragraphs, a table and a forced page break become pages with exact line numbers', async () => {
  const result = await extractDocument(docx([
    wp('견적서', 'Heading1'), wp('공급자: 하늘테크 주식회사'), wtable([['품목', '수량', '금액'], ['서버 랙', '2', '3,000,000원']]),
    '<w:p><w:r><w:br w:type="page"/></w:r></w:p>', wp('납품 조건', 'Heading2'), wp('검수', '3'),
    '<w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>기한</w:t><w:tab/><w:t>30일</w:t><w:br/><w:t>이내 &amp; 협의</w:t></w:r></w:p>'].join(''), [
    { name: 'word/styles.xml', data: `${XML}<w:styles ${WP}><w:style w:type="paragraph" w:styleId="3"><w:name w:val="heading 3"/></w:style></w:styles>` }]), { name: '견적서.docx' })
  assert.deepEqual(result, {
    ok: true, format: 'docx', backend: 'node-zip-xml', truncated: false, warnings: ['쪽 번호는 문서 안의 쪽 나누기로 추정했습니다.'],
    meta: { pageCount: 2, sheetCount: null, charCount: result.text.length, lineCount: 11, encryptedOwnerOnly: false },
    sections: [
      { index: 1, kind: 'page', label: '1쪽', blocks: [{ type: 'heading', level: 1, text: '견적서' }, { type: 'paragraph', text: '공급자: 하늘테크 주식회사' }, { type: 'table', headers: ['품목', '수량', '금액'], rows: [['서버 랙', '2', '3,000,000원']] }], startLine: 1, endLine: 6 },
      { index: 2, kind: 'page', label: '2쪽', blocks: [{ type: 'heading', level: 2, text: '납품 조건' }, { type: 'heading', level: 3, text: '검수' }, { type: 'paragraph', text: '기한\t30일\n이내 & 협의' }], startLine: 7, endLine: 11 }],
    text: '--- [1쪽] ---\n# 견적서\n공급자: 하늘테크 주식회사\n| 품목 | 수량 | 금액 |\n| --- | --- | --- |\n| 서버 랙 | 2 | 3,000,000원 |\n--- [2쪽] ---\n## 납품 조건\n### 검수\n기한\t30일\n이내 & 협의',
  })
  linesFit(result)
})

test('DOCX: rendered page marks count as pages, removed text and the second copy of a shape stay out, merged cells keep their column', async () => {
  const result = await extractDocument(docx([
    '<w:p><w:r><w:t>첫 쪽</w:t></w:r><w:r><w:lastRenderedPageBreak/><w:t>둘째 쪽</w:t></w:r><w:del><w:r><w:delText>지운 말</w:delText></w:r></w:del><w:moveFrom><w:r><w:t>옮긴 말</w:t></w:r></w:moveFrom></w:p>',
    '<w:p><w:r><mc:AlternateContent><mc:Choice><w:txbxContent>' + wp('글상자') + '</w:txbxContent></mc:Choice><mc:Fallback>' + wp('글상자 사본') + '</mc:Fallback></mc:AlternateContent></w:r></w:p>',
    wtable([[{ xml: `<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${wp('합친 칸')}</w:tc>` }, '비고'], ['가|나', '안의 표', { xml: `<w:tc>${wp('줄 1')}${wp('줄 2')}${wtable([['ㄱ', 'ㄴ']])}</w:tc>` }]])].join('')), { name: 'a.docx' })
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(result.sections.map(section => section.label), ['1쪽', '2쪽'])
  assert.deepEqual(result.sections[1].blocks, [{ type: 'paragraph', text: '둘째 쪽' }, { type: 'paragraph', text: '글상자' },
    { type: 'table', headers: ['합친 칸', '', '비고'], rows: [['가|나', '안의 표', '줄 1\n줄 2\nㄱ ㄴ']] }])
  assert.match(result.text, /\| 가\\\|나 \| 안의 표 \| 줄 1 줄 2 ㄱ ㄴ \|$/)
  linesFit(result)
})

test('HWPX: sections in the order the document lists them, a table with a merged and a two-line cell, and a boxed line that is no table', async () => {
  const second = hp(ht('둘째 구역')) + hp(ht('계') + htable([[hc(0, 0, ['품목'], [2, 1]), hc(2, 0, ['금액'])], [hc(0, 1, ['서버 랙', '(42U)']), hc(1, 1, ['2대']), hc(2, 1, ['3,000,000원'])]]) + ht('끝'))
  const result = await extractDocument(hwpx([second, hp(ht('견적서<hp:lineBreak/>하늘테크<hp:tab/>귀하') + '<hp:ctrl><hp:header><hp:subList>' + hp(ht('머리글')) + '</hp:subList></hp:header></hp:ctrl>') + hp(htable([[hc(0, 0, ['상자 속 한 줄'])]]))], { spine: [1, 0] }), { name: '견적.hwpx' })
  assert.equal(result.format, 'hwpx')
  assert.equal(result.backend, 'node-zip-xml')
  assert.deepEqual(result.sections, [
    { index: 1, kind: 'section', label: '1구역', blocks: [{ type: 'paragraph', text: '견적서\n하늘테크\t귀하' }, { type: 'paragraph', text: '상자 속 한 줄' }], startLine: 1, endLine: 4 },
    { index: 2, kind: 'section', label: '2구역', blocks: [{ type: 'paragraph', text: '둘째 구역' }, { type: 'paragraph', text: '계' }, { type: 'table', headers: ['품목', '', '금액'], rows: [['서버 랙\n(42U)', '2대', '3,000,000원']] }, { type: 'paragraph', text: '끝' }], startLine: 5, endLine: 11 }])
  assert.equal(result.meta.pageCount, null)
  linesFit(result)
})

test('HWPX: page breaks give estimated pages, a missing order falls back to the section numbers, one section is the body', async () => {
  const paged = await extractDocument(hwpx([hp(ht('앞')) + hp(ht('뒤'), 'pageBreak="1"')]), { name: 'a.hwpx' })
  assert.deepEqual(paged.sections.map(section => [section.kind, section.label, section.blocks[0].text]), [['page', '1쪽', '앞'], ['page', '2쪽', '뒤']])
  assert.deepEqual([paged.meta.pageCount, paged.warnings.length], [2, 1])
  const bare = zip([{ name: 'mimetype', data: 'application/hwp+zip', method: 0 }, ...[10, 2, 0].map(number => ({ name: `Contents/section${number}.xml`, data: `<hs:sec ${HP}>${hp(ht(`구역 ${number}`))}</hs:sec>` }))])
  assert.deepEqual((await extractDocument(bare, { name: 'a.hwpx' })).sections.map(section => section.blocks[0].text), ['구역 0', '구역 2', '구역 10'])
  assert.deepEqual((await extractDocument(hwpx([hp(ht('하나'))]), { name: 'a.hwpx' })).sections.map(section => section.label), ['본문'])
})

test('XLSX: shared and inline text, numbers and dates as shown, formula results, gaps between cells and the order of the sheets', async () => {
  const styles = '<numFmts><numFmt numFmtId="164" formatCode="#,##0&quot;원&quot;"/><numFmt numFmtId="165" formatCode="yyyy&quot;년&quot; m&quot;월&quot; d&quot;일&quot;"/><numFmt numFmtId="166" formatCode="[$₩-412]#,##0.00;[Red]-[$₩-412]#,##0.00"/></numFmts>'
    + '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="3"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="10"/><xf numFmtId="22"/><xf numFmtId="20"/><xf numFmtId="166"/></cellXfs>'
  const result = await extractDocument(xlsx([
    { name: '견적내역', rows: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="E1" t="s"><v>1</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>서버 랙</t></is></c><c r="B3" s="1"><f>SUM(1,2)</f><v>3000000</v></c><c r="C3" s="3"><v>3000000</v></c><c r="D3" s="2"><v>46022</v></c><c r="E3" s="4"><v>46022.5</v></c></row>' },
    { name: '숨김', state: 'hidden', rows: '<row r="1"><c r="A1"><v>1</v></c></row>' },
    { name: 'R&amp;D', rows: '<row><c t="b"><v>1</v></c><c t="e"><v>#REF!</v></c><c t="str"><f>A1</f><v>계산</v></c><c><f>NOW()</f></c><c s="5"><v>0.1234</v></c><c s="6"><v>46022.75</v></c><c s="7"><v>0.5</v></c><c s="8"><v>-1234.5</v></c><c><v>0.30000000000000004</v></c><c t="s"><v>2</v></c></row>' },
    { name: '빈 시트', rows: '' }], { shared: ['품목', '<r><t>비</t></r><r><t>고</t></r><rPh><t>읽는 법</t></rPh>', '줄_x000D_\n바꿈'], styles }), { name: '견적.xlsx' })
  assert.deepEqual([result.format, result.backend, result.truncated], ['xlsx', 'node-zip-xml', false])
  assert.deepEqual(result.sections[0], { index: 1, kind: 'sheet', label: '견적내역', rows: [['품목', '', '', '', '비고'], ['', '', '', '', ''], ['서버 랙', '3,000,000', '3,000,000원', '2025-12-31', '2025-12-31']], rowCount: 3, colCount: 5, truncatedRows: false, truncatedColumns: false, startLine: 1, endLine: 5 })
  assert.deepEqual(result.sections[1].rows, [['TRUE', '#REF!', '계산', '=NOW()', '12.34%', '2025-12-31 18:00', '12:00', '-₩1,234.50', '0.3', '줄\n바꿈']])
  assert.deepEqual(result.sections[2], { index: 3, kind: 'sheet', label: '빈 시트', rows: [], rowCount: 0, colCount: 0, truncatedRows: false, truncatedColumns: false, startLine: 9, endLine: 9 })
  assert.deepEqual(result.sections.map(section => section.label), ['견적내역', 'R&D', '빈 시트'])
  assert.deepEqual([result.meta.sheetCount, result.meta.pageCount, result.warnings], [3, null, ['숨긴 시트 1개는 표시하지 않았습니다.']])
  assert.equal(result.text.split('\n')[4], '| 서버 랙 | 3,000,000 | 3,000,000원 | 2025-12-31 | 2025-12-31 |')
  linesFit(result)
})

test('XLSX: a sheet over the row, column or sheet limit is cut and says so', async () => {
  const row = (number, cells) => `<row r="${number}">${cells.map(cell => `<c r="${cell}${number}"><v>${number}</v></c>`).join('')}</row>`
  const long = await extractDocument(xlsx([{ name: 'a', rows: Array.from({ length: 2005 }, (_, index) => row(index + 1, ['A'])).join('') }]), { name: 'a.xlsx' })
  assert.deepEqual([long.truncated, long.sections[0].truncatedRows, long.sections[0].rowCount], [true, true, 2000])
  const wide = await extractDocument(xlsx([{ name: 'a', rows: row(1, ['A', 'BL', 'BM', 'XFD']) }]), { name: 'a.xlsx' })
  assert.deepEqual([wide.truncated, wide.sections[0].colCount, wide.sections[0].truncatedRows, wide.sections[0].truncatedColumns], [true, 64, false, true])
  const many = await extractDocument(xlsx(Array.from({ length: 33 }, (_, index) => ({ name: `s${index}`, rows: row(1, ['A']) }))), { name: 'a.xlsx' })
  assert.deepEqual([many.truncated, many.sections.length, many.meta.sheetCount, many.warnings], [true, 32, 33, ['일부 시트(32개 초과)는 생략되었습니다.']])
  // An account book too big to unpack whole (16 MiB) is no bomb: its first rows are read.
  const book = Array.from({ length: 36_000 }, (_, index) => `<row r="${index + 1}">${Array.from({ length: 12 }, (_, column) => `<c r="${String.fromCharCode(65 + column)}${index + 1}" s="0" t="n"><v>${(index * 7919 + column * 104_729) % 1_000_003}.${column}</v></c>`).join('')}</row>`).join('')
  assert.ok(book.length > 16 * MIB)
  const huge = await extractDocument(xlsx([{ name: '장부', rows: book }]), { name: 'a.xlsx' })
  assert.deepEqual([code(huge), huge.truncated, huge.sections[0].truncatedRows, huge.sections[0].rowCount], ['ok', true, true, 2000])
  for (const result of [long, wide, many, huge]) linesFit(result)
})

test('a file over the text limit is cut at a whole line, the text and the sections still say the same', async () => {
  const body = Array.from({ length: 40 }, (_, index) => wp(`줄 ${index} ${'가'.repeat(20)}`)).join('') + wtable([['가', '나'], ['다', '라']])
  const whole = await extractDocument(docx(body), { name: 'a.docx' })
  for (const maxChars of [5, 30, 300, whole.text.length - 1]) {
    const cut = await extractDocument(docx(body), { name: 'a.docx', limits: { maxChars } })
    assert.equal(cut.truncated, true)
    assert.ok(cut.text.length <= maxChars)
    if (cut.sections.length) linesFit(cut)
  }
  assert.equal((await extractDocument(docx(body), { name: 'a.docx', limits: { maxChars: whole.text.length } })).truncated, false)
})

test('PDF by the plain reader: Korean by the ToUnicode table, packed object streams, ASCII85 and the page order', async () => {
  const pages = [['견적서', '공급자: 하늘테크 주식회사'], ['합계: 3,000,000원']]
  for (const options of [{}, { objStm: true }, { ascii85: true }]) {
    const result = await extractDocument(pdf(pages, options), { name: '견적.pdf', pdfBackend: 'node' })
    assert.equal(code(result), 'ok', JSON.stringify(options))
    assert.equal(result.backend, 'node-pdf')
    assert.deepEqual(result.sections.map(section => [section.index, section.kind, section.label, section.blocks]), [
      [1, 'page', '1쪽', [{ type: 'paragraph', text: '견적서\n공급자: 하늘테크 주식회사' }]], [2, 'page', '2쪽', [{ type: 'paragraph', text: '합계: 3,000,000원' }]]])
    assert.deepEqual([result.meta.pageCount, result.meta.encryptedOwnerOnly], [2, false])
    linesFit(result)
  }
})

test('PDF by the plain reader: a simple font, words set apart by position, UTF-16 codes and Korean bytes', async () => {
  const page = (font, content) => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n4 0 obj\n${font}\nendobj\n5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n`, 'latin1')
  const read = async (font, content) => (await extractDocument(page(font, content), { name: 'a.pdf', pdfBackend: 'node' })).sections?.[0].blocks[0]?.text
  const simple = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  assert.equal(await read(simple, 'BT /F1 10 Tf 0 700 Td [(Tot) 10 (al) -400 (\\(net\\))] TJ T* 0 -14 Td (Next\\040line) Tj ET'), 'Total (net)\nNext line')
  assert.equal(await read(simple.replace('WinAnsi', 'MacRoman'), 'BT /F1 10 Tf 0 700 Td (\\250) Tj ET'), '®')
  const cid = encoding => `<< /Type /Font /Subtype /Type0 /BaseFont /B /Encoding /${encoding} /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /DW 1000 >>] >>`
  assert.equal(await read(cid('UniKS-UCS2-H'), `BT /F1 10 Tf 0 700 Td <${hex16('합계')}> Tj ET`), '합계')
  assert.equal(await read(cid('KSCms-UHC-H'), 'BT /F1 10 Tf 0 700 Td <C7D5B0E8> Tj ET'), '합계')
})

test('PDF: a locked file, a scan, a font nobody can read and a broken file each say what they are', async () => {
  const node = { name: 'a.pdf', pdfBackend: 'node' }
  assert.equal(code(await extractDocument(pdf([['비밀']], { password: { user: 'open-me' } }), node)), 'DOC_ENCRYPTED')
  const scan = await extractDocument(pdf([[''], ['']], { image: true }), node)
  assert.deepEqual([scan.code, scan.pageCount], ['DOC_PDF_SCANNED_IMAGE', 2])
  assert.equal(code(await extractDocument(pdf([['읽을 수 없는 글']], { toUnicode: false }), node)), 'DOC_PDF_UNREADABLE_FONT')
  assert.equal(code(await extractDocument(Buffer.from('%PDF-1.7\nnothing here'), node)), 'DOC_CORRUPT')
})

test('PDF by PDFKit: a file macOS itself wrote, an owner password, a user password, a scan and a broken file', { skip: !mac && 'PDFKit is part of macOS' }, async () => {
  const written = Buffer.from(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
    function run(argv) { const view = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, 400, 300)); view.setString($(argv[0])); return ObjC.unwrap(view.dataWithPDFInsideRect(view.bounds).base64EncodedStringWithOptions(0)) }`,
  '견적서\n하늘테크 주식회사\n합계: 3,000,000원'], { encoding: 'utf8' }), 'base64')
  assert.equal(written.includes('/ToUnicode'), false, 'the font names no letters: only the system can read it')
  const real = await extractDocument(written, { name: '견적서.pdf' })
  assert.deepEqual([real.backend, real.meta.pageCount], ['pdfkit', 1])
  assert.equal(real.text, '--- [1쪽] ---\n견적서\n하늘테크 주식회사\n합계: 3,000,000원')
  linesFit(real)
  const pages = [['견적서', '합계: 3,000,000원'], ['둘째 쪽']]
  const owner = await extractDocument(pdf(pages, { password: { user: '', owner: 'only-edit' } }), { name: 'a.pdf' })
  assert.deepEqual([code(owner), owner.backend, owner.meta?.encryptedOwnerOnly, owner.meta?.pageCount], ['ok', 'pdfkit', true, 2])
  assert.match(owner.text, /합계: 3,000,000원/)
  assert.equal(code(await extractDocument(pdf(pages, { password: { user: 'open-me' } }), { name: 'a.pdf' })), 'DOC_ENCRYPTED')
  assert.equal(code(await extractDocument(pdf([['']], { image: true }), { name: 'a.pdf' })), 'DOC_PDF_SCANNED_IMAGE')
  assert.equal(code(await extractDocument(Buffer.from('%PDF-1.4\ngarbage'), { name: 'a.pdf' })), 'DOC_CORRUPT')
  const cut = await extractDocument(pdf(pages), { name: 'a.pdf', limits: { maxPages: 1 } })
  assert.deepEqual([cut.truncated, cut.sections.length, cut.meta.pageCount, cut.warnings], [true, 1, 2, ['일부 쪽(1쪽 초과)은 생략되었습니다.']])
})

// ---- the separate process ---------------------------------------------------------------------------------------------------------------

const worker = script => ({ file: process.execPath, args: ['-e', script] })

test('the PDF process gets the bytes on stdin only: no path, no surroundings, and never more than two at a time', async () => {
  const marks = await Promise.all(Array.from({ length: 5 }, () => extractDocument(pdf([['가']]), { name: '비밀 폴더/견적.pdf', pdfWorker: worker(`
    const chunks = []; const from = Date.now(); process.stdin.on('data', chunk => chunks.push(chunk)).on('end', () => setTimeout(() => process.stdout.write(JSON.stringify({ ok: true, pageCount: 1, encrypted: false,
      pages: [JSON.stringify({ from, to: Date.now(), head: Buffer.concat(chunks).subarray(0, 5).toString(), args: process.argv.slice(1), env: Object.keys(process.env).filter(key => !key.startsWith('__')).sort() })] })), 150))`) })))
  const seen = marks.map(result => JSON.parse(result.sections[0].blocks[0].text))
  for (const mark of seen) assert.deepEqual([mark.head, mark.args, mark.env], ['%PDF-', ['100', '400000'], ['LANG', 'PATH']])
  for (const mark of seen) assert.ok(seen.filter(other => other.from <= mark.from && other.to > mark.from).length <= 2)
})

test('the PDF process is stopped at the time limit, when it says too much, and when the request is dropped; without it the plain reader answers', async () => {
  const file = pdf([['견적서']]), started = Date.now()
  assert.equal(code(await extractDocument(file, { name: 'a.pdf', pdfWorker: worker('setInterval(() => {}, 1000)'), limits: { timeoutMs: 200 } })), 'DOC_TIMEOUT')
  assert.ok(Date.now() - started < 3000)
  assert.equal(code(await extractDocument(file, { name: 'a.pdf', pdfWorker: worker(`const big = 'x'.repeat(1024 * 1024); setInterval(() => process.stdout.write(big), 1)`) })), 'DOC_CORRUPT')
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 100)
  assert.equal(code(await extractDocument(file, { name: 'a.pdf', pdfWorker: worker('setInterval(() => {}, 1000)'), signal: stop.signal })), 'DOC_TIMEOUT')
  // Dropped before it began, while both processes are busy: it does not stand in line.
  const busy = Array.from({ length: 2 }, () => extractDocument(file, { name: 'a.pdf', pdfWorker: worker('setTimeout(() => {}, 1500)') })), asked = Date.now()
  assert.equal(code(await extractDocument(file, { name: 'a.pdf', pdfWorker: worker('setTimeout(() => {}, 1500)'), signal: AbortSignal.abort() })), 'DOC_TIMEOUT')
  assert.ok(Date.now() - asked < 700, `${Date.now() - asked} ms`)
  await Promise.all(busy)
  for (const pdfWorker of [{ file: '/nonexistent/osascript', args: [] }, worker('process.exit(3)'), worker(`process.stdout.write('no answer')`)]) {
    const result = await extractDocument(file, { name: 'a.pdf', pdfWorker })
    assert.deepEqual([code(result), result.backend], ['ok', 'node-pdf'])
  }
})

test('the module starts one program by its full path, writes no file and brings no package', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('./egdesk-doc-extract.mjs', import.meta.url)), 'utf8')
  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)'$/gm)].map(match => match[1]).sort(), ['node:child_process', 'node:path', 'node:zlib'])
  assert.equal(/writeFile|mkdtemp|createWriteStream|shell: true|mdls|https?:\/\/[^\s'"]*[?]/.test(source), false)
  assert.match(source, /file: '\/usr\/bin\/osascript'/)
})

// ---- files that mean harm ---------------------------------------------------------------------------------------------------------------

test('size and disguise: a file too big, a false name, an old format, a locked office file and an empty file', async () => {
  const cases = [
    ['a.docx', Buffer.alloc(20 * MIB + 1), 'DOC_TOO_LARGE'], ['a.pdf', PNG, 'DOC_MAGIC_MISMATCH'], ['a.docx', Buffer.from('그냥 글'), 'DOC_MAGIC_MISMATCH'], ['a.docx', PNG, 'DOC_MAGIC_MISMATCH'],
    ['a.docx', xlsx([{ name: 'a', rows: '' }]), 'DOC_MAGIC_MISMATCH'], ['a.xlsx', zip([{ name: 'readme.txt', data: 'hi' }]), 'DOC_MAGIC_MISMATCH'], ['a.pdf', docx(wp('가')), 'DOC_MAGIC_MISMATCH'], ['a.xlsx', pdf([['가']]), 'DOC_MAGIC_MISMATCH'], ['a.pdf', OLE2, 'DOC_MAGIC_MISMATCH'],
    ['a.xlsx', OLE2, 'DOC_ENCRYPTED'], ['a.docx', OLE2, 'DOC_ENCRYPTED'], ['a.hwpx', OLE2, 'DOC_ENCRYPTED'],
    ['a.hwp', OLE2, 'DOC_LEGACY_UNSUPPORTED'], ['a.doc', OLE2, 'DOC_LEGACY_UNSUPPORTED'], ['a.xls', Buffer.from('x'), 'DOC_LEGACY_UNSUPPORTED'],
    ['a.docx', Buffer.alloc(0), 'DOC_CORRUPT'], ['a.docx', docx(wp('가')).subarray(0, 200), 'DOC_CORRUPT'], ['a.docx', zip([TYPES]), 'DOC_CORRUPT'], ['a.txt', Buffer.from('x'), 'DOC_UNSUPPORTED'],
  ]
  for (const [name, bytes, expected] of cases) {
    const result = await extractDocument(bytes, { name })
    assert.equal(code(result), expected, `${name} -> ${expected}`)
    assert.equal(result.message, DOC_ERRORS[expected])
  }
  assert.equal(code(await extractDocument(Buffer.alloc(8 * MIB + 1), { name: 'a.docx', purpose: 'search' })), 'DOC_TOO_LARGE')
})

test('a bomb is stopped by what comes out, not by what the header says', async () => {
  const big = Buffer.alloc(20 * MIB, 0x20), before = process.memoryUsage().arrayBuffers
  const body = extra => [TYPES, { name: 'word/document.xml', ...extra }]
  assert.equal(code(await extractDocument(zip(body({ data: big })), { name: 'a.docx' })), 'DOC_ZIP_BOMB', 'declared as it is: too large')
  assert.equal(code(await extractDocument(zip(body({ data: big, size: 10 })), { name: 'a.docx' })), 'DOC_ZIP_BOMB', 'declared as 10 bytes')
  assert.equal(code(await extractDocument(zip(body({ data: big.subarray(0, 2 * MIB) })), { name: 'a.docx' })), 'DOC_ZIP_BOMB', 'more than 100 times over 1 MiB')
  assert.equal(code(await extractDocument(zip(body({ data: big.subarray(0, 2 * MIB), size: 10 })), { name: 'a.docx' })), 'DOC_ZIP_BOMB')
  assert.ok(process.memoryUsage().arrayBuffers - before < 64 * MIB)
  const noise = Buffer.from(Array.from({ length: 6 * MIB / 4 }, (_, index) => ((index * 2654435761) >>> 0).toString(36).padStart(8, '0').slice(0, 4)).join(''))
  const sheets = Array.from({ length: 9 }, (_, index) => ({ name: `s${index}`, rows: `<!--${noise.toString()}-->` }))
  assert.equal(code(await extractDocument(xlsx(sheets), { name: 'a.xlsx' })), 'DOC_ZIP_BOMB', 'many parts that only together are too much')
  assert.equal(code(await extractDocument(zip([TYPES, ...Array.from({ length: 1024 }, (_, index) => ({ name: `word/p${index}.xml`, data: 'x' }))]), { name: 'a.docx' })), 'DOC_UNSAFE_ARCHIVE', '1,025 parts')
  const bomb = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Filter /FlateDecode /Length 1 >>\nstream\n'), deflateSync(big), Buffer.from('\nendstream\nendobj\n')])
  assert.equal(code(await extractDocument(bomb, { name: 'a.pdf', pdfBackend: 'node' })), 'DOC_ZIP_BOMB')
})

test('a PDF of 5 KiB that would become 20 MiB by ASCII85 or by hex is stopped while it grows, also with little memory to spare', async () => {
  const page = (filter, body) => Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Filter ${filter} /Length ${body.length} >>\nstream\n`), body, Buffer.from('\nendstream\nendobj\n')])
  const letters = (letter, size) => deflateSync(Buffer.alloc(size, letter)), bomb = page('[/FlateDecode /ASCII85Decode]', letters('z', 5 * MIB))
  assert.ok(bomb.length < 6 * 1024, `${bomb.length} bytes`)
  const read = (file, limits) => extractDocument(file, { name: 'a.pdf', pdfBackend: 'node', limits }).then(code)
  assert.equal(await read(bomb), 'DOC_ZIP_BOMB')
  assert.equal(await read(page('/A85', Buffer.from('zz~>')), { maxEntryBytes: 7 }), 'DOC_ZIP_BOMB', 'one byte over')
  assert.equal(await read(page('/A85', Buffer.from('zz~>')), { maxEntryBytes: 8 }), 'DOC_PDF_SCANNED_IMAGE', 'as large as it may be')
  assert.equal(await read(page('/A85', Buffer.from('zz~>')), { maxTotalBytes: 7 }), 'DOC_ZIP_BOMB', 'what the whole file may still take')
  // A program with 48 MiB for its objects reads both to the end: nothing is gathered number by number or piece by piece.
  const child = file => execFileSync(process.execPath, ['--max-old-space-size=48', '--input-type=module', '-e', `import { extractDocument } from ${JSON.stringify(new URL('./egdesk-doc-extract.mjs', import.meta.url).href)}
    const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk)
    const { ok, code } = await extractDocument(Buffer.concat(chunks), { name: 'a.pdf', pdfBackend: 'node' }); process.stdout.write(ok ? 'ok' : code)`], { input: file, stdio: ['pipe', 'pipe', 'ignore'], timeout: 20_000 }).toString()
  assert.equal(child(bomb), 'DOC_ZIP_BOMB')
  assert.equal(child(page('[/FlateDecode /ASCIIHexDecode]', letters('>', 16 * MIB))), 'DOC_PDF_SCANNED_IMAGE')
})

test('a ZIP that lies about names, links, places, sums or packing is not opened', async () => {
  const main = { name: 'word/document.xml', data: `<w:document ${WP}><w:body>${wp('가')}</w:body></w:document>` }
  const cases = [
    [[{ name: '../evil.xml' }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: 'word/../../evil.xml' }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: '/etc/passwd' }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: '\\evil.xml' }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: 'word\\..\\..\\x' }], 'DOC_UNSAFE_ARCHIVE'],
    [[{ name: 'C:/evil.xml' }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: 'a\0.xml' }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: 'word/link', data: '/etc/passwd', mode: 0o120777 }], 'DOC_UNSAFE_ARCHIVE'], [[{ name: 'word/Document.xml', data: 'x' }], 'DOC_UNSAFE_ARCHIVE'],
  ]
  for (const [extra, expected] of cases) assert.equal(code(await extractDocument(zip([TYPES, main, ...extra]), { name: 'a.docx' })), expected, JSON.stringify(extra[0].name))
  const only = more => extractDocument(zip([TYPES, { ...main, ...more }]), { name: 'a.docx' }).then(code)
  assert.equal(await only({ localName: 'word/another1.xml' }), 'DOC_UNSAFE_ARCHIVE')
  assert.equal(await only({ flags: 1 }), 'DOC_ENCRYPTED')
  assert.equal(await only({ method: 12, body: Buffer.from('x') }), 'DOC_UNSUPPORTED_COMPRESSION')
  assert.equal(await only({ crc: 1 }), 'DOC_CORRUPT')
  assert.equal(await only({ body: Buffer.from('not deflate at all') }), 'DOC_CORRUPT')
  assert.equal(await only({ data: Buffer.from([0x3c, 0x61, 0x3e, 0xff, 0xfe]) }), 'DOC_CORRUPT', 'not UTF-8')
  assert.equal(await only({ extra: zip64Extra }), 'ok', '64-bit fields in a small file are read')
  assert.equal(code(await extractDocument(zip([TYPES, main], { comment: 'a note at the end' }), { name: 'a.docx' })), 'ok')
  assert.equal(code(await extractDocument(zip([TYPES, main], { count: 5 }), { name: 'a.docx' })), 'DOC_CORRUPT')
  assert.equal(code(await extractDocument(hwpx([hp(ht('가'))], { more: [{ name: 'META-INF/manifest.xml', data: '<odf:manifest><odf:file-entry><odf:encryption-data/></odf:file-entry></odf:manifest>' }] }), { name: 'a.hwpx' })), 'DOC_ENCRYPTED')
})

test('XML: nothing is ever looked up or expanded, and a tangled file is refused', async () => {
  const raw = data => extractDocument(zip([TYPES, { name: 'word/document.xml', data }]), { name: 'a.docx' })
  assert.equal(code(await raw(`<!DOCTYPE a [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document ${WP}><w:body>${wp('&xxe;')}</w:body></w:document>`)), 'DOC_UNSAFE_XML')
  assert.equal(code(await raw('<!DOCTYPE a [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><a>&b;</a>')), 'DOC_UNSAFE_XML')
  assert.equal(code(await raw('<!DOCTYPE a SYSTEM "https://example.invalid/a.dtd"><a/>')), 'DOC_UNSAFE_XML')
  assert.equal(code(await raw(`<w:document ${WP}><w:body>${wp('&nope;')}</w:body></w:document>`)), 'DOC_CORRUPT')
  for (const broken of ['<a><b></a></b>', '<a>', '<w:pStyle w:val=c/>', '<a', 'text only', '<a>&#0;</a>', '<a>&#xD800;</a>', '<a>&#x110000;</a>']) assert.equal(code(await raw(broken)), 'DOC_CORRUPT', broken)
  assert.equal(code(await raw(`${'<a>'.repeat(129)}${'</a>'.repeat(129)}`)), 'DOC_TOO_COMPLEX')
  assert.equal(code(await extractDocument(docx(Array.from({ length: 12 }, () => wp('가')).join('')), { name: 'a.docx', limits: { maxXmlNodes: 10 } })), 'DOC_TOO_COMPLEX')
  assert.equal(code(await extractDocument(docx(wp('가') + '<w:br/>'.repeat(50)), { name: 'a.docx', limits: { maxXmlNodes: 10 } })), 'DOC_TOO_COMPLEX', 'marks without a word count as well')
  assert.equal(code(await extractDocument(docx(wp('가') + '<w:br/>'.repeat(20)), { name: 'a.docx', limits: { maxXmlNodes: 10 } })), 'ok', 'four marks for a word is what a document has')
  const empty = await extractDocument(xlsx([{ name: 'a', rows: `<row r="1"><c r="A1"><v>1</v></c></row>${'<row r="2"/>'.repeat(200)}` }]), { name: 'a.xlsx', limits: { maxXmlNodes: 20 } })
  assert.deepEqual([code(empty), empty.truncated, empty.sections?.[0].rows], ['ok', true, [['1']]], 'a sheet is cut there, not refused')
  const text = async inner => (await extractDocument(docx(wp(inner)), { name: 'a.docx' })).sections[0].blocks[0].text
  assert.equal(await text('&lt;b&gt; &quot;가&#44032;&#xAC00;&apos; <![CDATA[<c>&amp;]]><!-- 메모 --><?pi x?>'), '<b> "가가가\' <c>&amp;')
  assert.equal(await text('--- [9쪽] ---'), '--- [9쪽] ---')
  assert.equal((await extractDocument(docx(wp('--- [9쪽] ---')), { name: 'a.docx' })).text, '--- [본문] ---\n\\--- [9쪽] ---', 'a line of the text cannot pass for a page mark')
  const slow = await extractDocument(docx(Array.from({ length: 9000 }, () => wp('가')).join('')), { name: 'a.docx', limits: { timeoutMs: 0 } })
  assert.equal(code(slow), 'DOC_TIMEOUT')
})

test('a hostile PDF does not hang the plain reader: pages that name themselves, fonts that name themselves, deep nesting', async () => {
  const file = body => Buffer.from(`%PDF-1.4\n${body}`, 'latin1')
  const cases = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [2 0 R 2 0 R] >>\nendobj',
    `1 0 obj\n${'['.repeat(5000)}\nendobj`, `1 0 obj\n${'<<'.repeat(5000)}\nendobj`, `${'1 0 obj ('.repeat(2000)}`, '1 0 obj\n<< /Length 2 0 R >>\nstream\n\nendobj\n2 0 obj\n2 0 R\nendobj',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Contents 4 0 R /Resources << /XObject << /X 4 0 R >> /Font << /F 5 0 R >> >> >>\nendobj\n4 0 obj\n<< /Subtype /Form /Length 27 >>\nstream\n/X Do /X Do /F 1 Tf (a) Tj \nendstream\nendobj\n5 0 obj\n<< /ToUnicode 5 0 R /DescendantFonts [5 0 R] /Subtype /Type0 >>\nendobj',
  ]
  const started = Date.now()
  for (const body of cases) assert.equal((await extractDocument(file(body), { name: 'a.pdf', pdfBackend: 'node' })).ok, false)
  assert.ok(Date.now() - started < 4000)
})

// ---- kept results and parts of a file ---------------------------------------------------------------------------------------------------

test('the cache answers for the same file only, shares a whole result with every use and keeps to its size', async () => {
  const cache = createDocumentCache({ maxEntries: 2 }), file = docx(wp('하나')), identity = { dev: 1n, ino: 2n, mtimeNs: 3n, size: BigInt(file.length) }
  const first = await extractDocument(file, { name: 'a.docx', cache, identity })
  assert.equal(await extractDocument(file, { name: 'a.docx', cache, identity }), first)
  assert.equal(cache.get(identity, { format: 'docx', purpose: 'search' }), first, 'a whole result serves the search too')
  assert.equal(cache.get({ ...identity, mtimeNs: 4n }, { format: 'docx', purpose: 'open' }), null)
  assert.equal(cache.get(identity, { format: 'xlsx', purpose: 'open' }), null)
  assert.equal(cache.get(identity, { format: 'docx', purpose: 'open', sha256: 'f'.repeat(64) }), null, 'the same place and time with other bytes is another file')
  const cut = await extractDocument(file, { name: 'a.docx', purpose: 'search', cache, identity: { ...identity, ino: 9n }, limits: { maxChars: 14 } })
  assert.equal(cut.truncated, true)
  assert.equal(cache.get({ ...identity, ino: 9n }, { format: 'docx', purpose: 'open' }), null, 'a cut result serves only the use it was cut for')
  assert.equal(cache.get({ ...identity, ino: 9n }, { format: 'docx', purpose: 'search' }), cut)
  await extractDocument(file, { name: 'a.docx', cache, identity: { ...identity, ino: 10n } })
  assert.equal(cache.size, 2)
  assert.throws(() => { first.sections[0].blocks[0].text = '바꿈' }, TypeError, 'a shared result cannot be changed')
  const late = await extractDocument(file, { name: 'a.docx', cache, identity: { ...identity, ino: 11n }, limits: { timeoutMs: 0 } })
  assert.equal(late.code, 'DOC_TIMEOUT')
  assert.equal(cache.get({ ...identity, ino: 11n }, { format: 'docx', purpose: 'open' }), null, 'running out of time is not kept')
  const small = createDocumentCache({ maxBytes: 4096 })
  await extractDocument(docx(wp('가'.repeat(5000))), { name: 'a.docx', cache: small, identity })
  assert.equal(small.size, 0)
})

test('a part of a file: chosen pages or sheets keep their own number and name, and line numbers count from the new start', async () => {
  const paged = await extractDocument(pdf([['하나'], ['둘'], ['셋'], ['넷']]), { name: 'a.pdf', pdfBackend: 'node' })
  const part = sliceDocument(paged, { pages: [2, 3] })
  assert.equal(part.text, '--- [2쪽] ---\n둘\n--- [3쪽] ---\n셋')
  assert.deepEqual(part.sections.map(section => [section.index, section.startLine, section.endLine]), [[2, 1, 2], [3, 3, 4]])
  linesFit(part)
  for (const pages of ['2-3', { from: 2, to: 3 }, '2,3']) assert.equal(sliceDocument(paged, { pages }).text, part.text)
  assert.equal(sliceDocument(paged, { pages: 4 }).text, '--- [4쪽] ---\n넷')
  assert.equal(sliceDocument(paged, null), paged)
  const book = await extractDocument(xlsx([{ name: '가', rows: '<row r="1"><c r="A1"><v>1</v></c></row>' }, { name: '나', rows: '<row r="1"><c r="A1"><v>2</v></c></row>' }]), { name: 'a.xlsx' })
  assert.equal(sliceDocument(book, { sheets: ['나'] }).text, '--- [시트: 나] ---\n| 2 |\n| --- |')
  assert.equal(sliceDocument(book, { sheets: [1] }).sections[0].label, '가')
  for (const range of [{ pages: 9 }, { pages: [] }, { pages: 'x' }, { sheets: ['없음'] }, { rows: 1 }, 'all', { pages: 1, sheets: ['가'] }]) assert.equal(sliceDocument(book, range), null)
  const cut = sliceDocument(paged, null, { maxChars: 20 })
  assert.equal(cut.truncated, true)
  assert.ok(cut.text.length <= 20)
  const long = await extractDocument(pdf([['하나'], ['둘'], ['셋이 길다']]), { name: 'a.pdf', pdfBackend: 'node', limits: { maxChars: 46 } })
  assert.deepEqual([long.truncated, sliceDocument(long, { pages: [1, 2] }).truncated, sliceDocument(long, { pages: 3 }).truncated], [true, false, true])
  assert.deepEqual([1, 2, 3, 8].map(line => sectionLabelAt(paged, line)), ['1쪽', '1쪽', '2쪽', '4쪽'])
  assert.equal(sectionLabelAt(paged, 99), null)
})

test('a part of a file says that it was cut only when that part was, and why', async () => {
  const cells = (row, columns) => `<row r="${row}">${columns.map(column => `<c r="${column}${row}"><v>${row}</v></c>`).join('')}</row>`
  const rows = '행이 많은 시트는 앞부분만 담았습니다.', columns = '일부 열(64열 초과)은 생략되었습니다.', missing = '일부 칸의 글은 생략되었습니다.'
  const book = await extractDocument(xlsx([{ name: '작은', rows: cells(1, ['A', 'B']) }, { name: '넓은', rows: cells(1, ['A', 'BM']) }, { name: '긴', rows: Array.from({ length: 2005 }, (_, at) => cells(at + 1, ['A'])).join('') }, { name: '숨김', rows: cells(1, ['A']), state: 'hidden' }]), { name: 'a.xlsx' })
  const said = (document, range) => { const part = sliceDocument(document, range); return [part.truncated, part.warnings] }
  assert.deepEqual([book.truncated, book.warnings], [true, [rows, columns, '숨긴 시트 1개는 표시하지 않았습니다.']])
  assert.deepEqual(said(book, { sheets: ['작은'] }), [false, []])
  assert.deepEqual(said(book, { sheets: ['넓은'] }), [true, [columns]], 'columns past the 64th are missing here')
  assert.deepEqual(said(book, { sheets: ['긴'] }), [true, [rows]])
  assert.deepEqual(said(book, { sheets: ['작은', '넓은', '긴'] }), [true, [rows, columns]])
  const words = await extractDocument(xlsx([{ name: '앞', rows: '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' }, { name: '뒤', rows: '<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1"><v>7</v></c></row>' }], { shared: ['하나', '둘'] }), { name: 'a.xlsx', limits: { maxSharedStrings: 1 } })
  assert.deepEqual([words.truncated, words.warnings, words.sections[1].rows], [true, [missing], [['', '7']]])
  assert.deepEqual([said(words, { sheets: ['앞'] }), said(words, { sheets: ['뒤'] })], [[false, []], [true, [missing]]])
  const wide = wtable([Array.from({ length: 66 }, (_, at) => `칸${at}`)]), turn = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
  const paged = await extractDocument(docx(wp('첫 쪽') + turn + wide + turn + wp('셋째 쪽') + turn + wp('넷째 쪽')), { name: 'a.docx' }), guessed = '쪽 번호는 문서 안의 쪽 나누기로 추정했습니다.', left = '문서가 길거나 표가 커서 일부가 생략되었습니다.'
  assert.deepEqual([paged.truncated, paged.sections.length, paged.warnings], [true, 4, [guessed, left]])
  assert.deepEqual([said(paged, { pages: 1 }), said(paged, { pages: 2 })], [[false, [guessed]], [true, [guessed, left]]])
  const scans = await extractDocument(pdf([['가']]), { name: 'a.pdf', limits: { maxPages: 3 }, pdfWorker: worker(`process.stdin.resume().on('end', () => process.stdout.write(JSON.stringify({ ok: true, pageCount: 9, encrypted: false, pages: ['하나', '', '셋'] })))`) })
  const blank = '글자가 없는 쪽이 1쪽 있습니다(그림이나 스캔일 수 있습니다).'
  assert.deepEqual([scans.truncated, scans.warnings], [true, ['일부 쪽(3쪽 초과)은 생략되었습니다.', blank]])
  assert.deepEqual([said(scans, { pages: 1 }), said(scans, { pages: [1, 2] })], [[false, []], [false, [blank]]])
})

test('the three uses have the limits written in the plan', () => {
  assert.deepEqual([DOC_LIMITS.open.maxBytes, DOC_LIMITS.search.maxBytes, DOC_LIMITS.capture.maxBytes], [20 * MIB, 8 * MIB, 20 * MIB])
  assert.deepEqual([DOC_LIMITS.open.maxChars, DOC_LIMITS.search.maxChars, DOC_LIMITS.capture.maxChars], [400_000, 120_000, 200_000])
  assert.deepEqual([DOC_LIMITS.open.timeoutMs, DOC_LIMITS.search.timeoutMs, DOC_LIMITS.capture.timeoutMs], [8000, 1500, 8000])
  assert.deepEqual([DOC_LIMITS.search.maxEntries, DOC_LIMITS.search.maxPages, DOC_LIMITS.search.maxSheets, DOC_LIMITS.search.maxRows, DOC_LIMITS.search.maxColumns, DOC_LIMITS.search.maxXmlNodes], [512, 50, 16, 1000, 32, 200_000])
})
