import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The state table (gap V7) and the accent-colour table (gap V6) are documentation only. This test keeps the file in place,
// keeps the five state names and the two sections, and keeps the public-repo hygiene of the text.
const docUrl = new URL('../docs/design/EGDESK_STATE_TABLE.md', import.meta.url);

test('the state table document exists and is not empty', () => {
  assert.ok(fs.existsSync(docUrl));
  assert.ok(fs.readFileSync(docUrl, 'utf8').length > 2000);
});

test('it names the five states and has both sections', () => {
  const text = fs.readFileSync(docUrl, 'utf8');
  for (const name of ['쉼', '포인터', '초점', '선택', '진행 중']) assert.ok(text.includes(name), name);
  assert.match(text, /^## 1\. V7: /m);
  assert.match(text, /^## 2\. V6: /m);
  assert.match(text, /^## 3\. 제안 \(승인 대기/m);
  assert.match(text, /^## 4\. 이 조사를 어떻게 했나/m);
});

test('it covers every object kind that the table promises', () => {
  const text = fs.readFileSync(docUrl, 'utf8');
  for (const kind of ['Chat 카드', 'Browser 카드', 'File 카드', 'Terminal 카드', 'Memo 카드', 'Ontology 창', 'Board 줄', '왼쪽 레일 칩', '영수증 링크 줄', '상단 바 Board 이름']) {
    assert.ok(text.includes(kind), kind);
  }
});

test('it has no em dash, no email address and no absolute home path', () => {
  const text = fs.readFileSync(docUrl, 'utf8');
  assert.doesNotMatch(text, /\u2014/);
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(text, /\/Users\//);
});
