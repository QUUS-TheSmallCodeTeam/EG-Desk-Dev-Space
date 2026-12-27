// 파일의 바이트를 글로 읽고 같은 바이트로 되돌려 적는지. 정답 바이트는 이 코드가 아니라 파이썬의 cp949로 만들었다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readText, writeText } from './egdesk-file-encoding.mjs'

const hex = text => Buffer.from(text, 'hex')
const CSV = '거래처,담당,전화번호,금액,비고\r\n㈜대한상사,김철수,02-1234-5678,"1,250,000",부가세 별도\r\n서울물류(주),이영희,031-987-6543,"880,000",\r\n똠방식품,박민준,010-1111-2222,"35,500",10㎡ · 25℃\r\n'
const CSV_CP949 = hex('b0c5b7a1c3b32cb4e3b4e72cc0fcc8adb9f8c8a32cb1ddbed72cbaf1b0ed0d0aa2dfb4ebc7d1bbf3bbe72cb1e8c3b6bcf62c30322d313233342d353637382c22312c3235302c303030222cbaceb0a1bcbc20bab0b5b50d0abcadbfefb9b0b7f928c1d6292cc0ccbfb5c8f12c3033312d3938372d363534332c223838302c303030222c0d0a8c63b9e6bdc4c7b02cb9dab9cec1d82c3031302d313131312d323232322c2233352c353030222c3130a7b320a1a4203235a1c90d0a')

test('엑셀에서 저장한 한글 CSV는 회사 이름, 금액, 전화번호 그대로 읽히고 같은 바이트로 돌아간다', () => {
  assert.deepEqual(readText(CSV_CP949), { text: CSV, encoding: 'cp949' })
  assert.deepEqual(writeText(CSV, 'cp949').bytes.toString('hex'), CSV_CP949.toString('hex'))
})

test('한글 두세 글자뿐인 파일도 읽힌다', () => {
  for (const [text, bytes] of [['대한', 'b4ebc7d1'], ['홍길동', 'c8abb1e6b5bf'], ['합계\r\n', 'c7d5b0e80d0a'], ['꽃값\n', 'b2c9b0aa0a']]) {
    assert.deepEqual(readText(hex(bytes)), { text, encoding: 'cp949' }, text)
  }
})

test('한글 11,172자가 모두 정답 바이트로 적힌다', () => {
  const all = String.fromCharCode(...Array.from({ length: 0xd7a4 - 0xac00 }, (_, i) => 0xac00 + i))
  assert.equal(createHash('sha256').update(writeText(all, 'cp949').bytes).digest('hex'), '9d355925bccc44ae41885b4e53eb25cf5f2f5f52000c586e3b8cd938791447bd')
  assert.equal(writeText('€®', 'cp949').bytes.toString('hex'), 'a2e6a2e7')
})

test('다른 나라 글자로 저장된 파일은 우연히 들어맞아도 한글로 읽지 않는다', () => {
  for (const [what, bytes] of [
    ['중국어 CSV', 'bfcdbba7c3fbb3c62cb5e7bbb02cbdf0b6ee0d0ab1b1bea9c3b3d2d7b9abcbbe2c3031302d313233342c353030300d0a'],
    ['일본어 CSV(Shift_JIS)', '89ef8ed096bc2c8be08a7a0d0a8e52936382b382f12c353030300d0a'],
    ['일본어 CSV(EUC-JP)', 'b2f1bcd2ccbe2cb6e2b3db0d0ac5ecb5febea6bbf6a4cea5c7a1bca5bf2c353030300d0a'],
    ['러시아어', 'c8f2eee32ccceef1eae2e00d0a'], ['태국어', 'c3d2a4d20d0a'],
    ['영어의 둥근 따옴표와 도(°)', '49749273203230b0430d0a'], ['독일어', 'c46e646572756e670d0a'], ['프랑스어', '636166e920310a']]) {
    assert.equal(readText(hex(bytes)), null, what)
  }
})

test('UTF-8은 앞의 BOM까지 그대로 읽고, 없는 글자는 적지 않고 알려 준다', () => {
  const bom = Buffer.from('\uFEFF거래처,금액\r\n')
  assert.deepEqual(readText(bom), { text: '\uFEFF거래처,금액\r\n', encoding: 'utf-8' })
  assert.equal(writeText('\uFEFF거래처,금액\r\n', 'utf-8').bytes.toString('hex'), bom.toString('hex'))
  assert.deepEqual(readText(Buffer.alloc(0)), { text: '', encoding: 'utf-8' })
  assert.deepEqual(readText(Buffer.from('plain')), { text: 'plain', encoding: 'utf-8' })
  assert.deepEqual(writeText('대한 😀', 'cp949'), { missing: '😀' })
})
