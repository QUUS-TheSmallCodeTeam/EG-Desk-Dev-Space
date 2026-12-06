import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decodePinnedBlobs } from './egdesk-pinned-blobs.support.mjs';

function frame(text) {
  const bytes = Buffer.from(text);
  const id = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return Buffer.concat([Buffer.from(`${id} blob ${bytes.length}\n`), bytes, Buffer.from('\n')]);
}

test('pinned frames retain exact UTF-8, CRLF, NUL and empty blobs', () => {
  const text = '한\r\n\0\n';
  assert.deepEqual(decodePinnedBlobs(['a', 'b'], Buffer.concat([frame(text), frame('')])),
    new Map([['a', text], ['b', '']]));
});

test('incomplete, wrong-hash, invalid UTF-8, missing and surplus frames fail closed', () => {
  const good = frame('abc');
  const wrong = Buffer.from(good);
  wrong[wrong.length - 2] ^= 1;
  assert.throws(() => decodePinnedBlobs(['a'], good.subarray(0, -2)), /incomplete Git batch frame/);
  assert.throws(() => decodePinnedBlobs(['a'], wrong), /blob hash mismatch/);
  assert.throws(() => decodePinnedBlobs(['a'], frame(Buffer.from([255]))), /invalid UTF-8/);
  assert.throws(() => decodePinnedBlobs(['a'], Buffer.from('a missing\n')), /expected pinned blob/);
  assert.throws(() => decodePinnedBlobs(['a'], Buffer.concat([good, good])), /unexpected trailing/);
});
