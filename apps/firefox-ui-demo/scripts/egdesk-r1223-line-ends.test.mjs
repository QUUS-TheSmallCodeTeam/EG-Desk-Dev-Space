// A file whose lines end in different ways: only the lines a person changed may change, also when two far places change at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepLineEnds } from '../overlay/resources/EGDeskFileView.sys.mjs';

const ENDS = ['\n', '\r\n', '\r'];
const mixed = lines => lines.map((line, i) => line + ENDS[i % 3]).join('');
const endsOf = text => text.match(/\r\n|\r|\n/g);

test('a line added at the top and one edited at the bottom leave the ends between them alone', () => {
  const lines = ['품목', '제어반', '센서', '설치', '합계', '비고'];
  const edited = ['견적', ...lines.slice(0, -1), '비고 확인'];
  const out = keepLineEnds(edited.join('\n') + '\n', mixed(lines));
  assert.equal(out.replace(/\r\n?/g, '\n'), edited.join('\n') + '\n', 'the words are what was typed');
  assert.deepEqual(endsOf(out).slice(1), endsOf(mixed(lines)));
});

test('replacing a word everywhere keeps every line end', () => {
  const lines = ['a 원', 'b', 'c 원', 'b', 'd 원', 'b', 'e'];
  assert.deepEqual(endsOf(keepLineEnds(lines.join('\n').replaceAll('원', '만 원') + '\n', mixed(lines))), endsOf(mixed(lines)));
});

test('a very long file keeps them too, with lines that repeat', () => {
  const lines = Array.from({ length: 5000 }, (_, i) => (i % 7 ? `line ${i}` : '-'));
  const edited = [...lines]; edited.splice(1, 0, 'new'); edited[edited.length - 1] += '!';
  const ends = endsOf(keepLineEnds(edited.join('\n') + '\n', mixed(lines)));
  ends.splice(1, 1);
  assert.deepEqual(ends, endsOf(mixed(lines)));
});

test('a file with one kind of line end keeps that kind, whatever is pasted over it', () => {
  assert.equal(keepLineEnds('x\ny\nz', 'a\r\nb\r\n'), 'x\r\ny\r\nz');
  assert.equal(keepLineEnds('x\ny', 'a'), 'x\ny');
});
