import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { MEMO_CATALOG } from '../src/file-memos.mjs'
import { REPO_ROOT } from './helpers.mjs'

test('공개 씨앗은 파일마다 하나씩 있고 Python 코드 지도와 같은 JSONL 모양이며, 적힌 코드와 시험은 저장소에 있다', () => {
  const rows = fs.readFileSync(path.join(REPO_ROOT, MEMO_CATALOG), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(rows.length >= 736, `메모 ${rows.length}개`)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
  assert.equal(new Set(rows.map(row => row.path)).size, rows.length)
  const occurrences = new Set()
  for (const row of rows) {
    assert.match(row.id, /^n-[a-f0-9]{12}$/)
    assert.match(row.source, /^git:[a-f0-9]{40,64}$/)
    assert.match(row.anchor_blob, /^[a-f0-9]{40,64}$/)
    assert.equal(row.kind, 'note')
    assert.equal(row.author, 'agent')
    assert.equal(row.time_state, 'present')
    // 날짜가 글자면 가장 오래된 메모로 읽혀, 고친 메모가 이 맥에 저장된 옛 메모에 진다.
    assert.ok(Number.isSafeInteger(row.created_at) && Number.isSafeInteger(row.updated_at) && row.created_at <= row.updated_at, row.path)
    const lines = row.text.split('\n')
    assert.ok(lines.length >= 3 && lines.length <= 6, row.path)
    assert.doesNotMatch(row.text, /[\u2014@]|(?:\/Users|\/home)\//u, row.path)
    assert.ok(fs.existsSync(path.join(REPO_ROOT, row.path)), row.path)
    // 셋째 줄부터는 실제로 있는 것만 적는다. 짝 시험이 없는 파일에는 그 줄이 없다.
    for (const line of lines.slice(2)) {
      const [, label, value] = /^(함께 볼 코드|짝 시험|주의|회귀) · (.+)$/u.exec(line) ?? []
      assert.ok(label, `${row.path}: ${line}`)
      if (!['함께 볼 코드', '짝 시험'].includes(label)) continue
      for (const file of value.split(', ')) {
        assert.ok(file !== row.path && fs.existsSync(path.join(REPO_ROOT, file)), `${row.path}: ${file}`)
        occurrences.add(file)
      }
    }
  }
  assert.ok(occurrences.size >= 100)
})
