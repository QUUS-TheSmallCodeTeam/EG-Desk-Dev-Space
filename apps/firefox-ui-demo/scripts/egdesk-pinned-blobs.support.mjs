// One read-only Git process per assertion group. Keep the Git-reported blob
// size and object ID until the complete frame has been verified. No retries.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export function readPinnedBlobs(cwd, commits, paths) {
  const specs = commits.flatMap(commit => {
    assert.match(commit, /^[0-9a-f]{40}$/);
    return paths.map(path => {
      assert.ok(path && !/[\r\n\0]/.test(path));
      return `${commit}:${path}`;
    });
  });
  const data = execFileSync('git', ['cat-file', '--batch'], {
    cwd, input: `${specs.join('\n')}\n`, maxBuffer: 1 << 28,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return decodePinnedBlobs(specs, data);
}

export function decodePinnedBlobs(specs, data) {
  const blobs = new Map();
  let pos = 0;
  for (const spec of specs) {
    const nl = data.indexOf(10, pos);
    assert.ok(nl >= pos, `missing Git batch header: ${spec}`);
    const header = data.toString('utf8', pos, nl);
    const match = /^([0-9a-f]{40}) blob (\d+)$/.exec(header);
    assert.ok(match, `expected pinned blob ${spec}, got ${header}`);
    const end = nl + 1 + Number(match[2]);
    assert.equal(data[end], 10, `incomplete Git batch frame: ${spec} (${match[2]} bytes expected)`);
    const bytes = data.subarray(nl + 1, end);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), match[1], `blob hash mismatch: ${spec}`);
    // These pinned sources are UTF-8. Reject a lossy decode; preserve CRLF.
    const text = bytes.toString('utf8');
    assert.ok(Buffer.from(text).equals(bytes), `invalid UTF-8: ${spec}`);
    blobs.set(spec, text);
    pos = end + 1;
  }
  assert.equal(pos, data.length, 'unexpected trailing Git batch output');
  return blobs;
}
