// A disconnected network folder does not fail, it stays silent: a read that has
// begun there ends only when its server is back. The File card compares its
// folders at every look, and nothing can take such a read back, so each look
// must not leave one more behind. Reads here are the real ones; a disk can be
// told to stop answering, and every read that began and did not end is counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createEGDeskFileService } from '../helper/egdesk-file-service.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';

const later = setTimeout; // The real one, also while a test moves the time itself.
const sleep = ms => new Promise(resolve => later(resolve, ms));
const settled = promise => Promise.race([promise.then(() => true, () => true), new Promise(resolve => setImmediate(resolve, false))]);

async function disks(t) {
  const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'egdesk-silent-')));
  const known = [], real = {};
  for (const name of ['lstat', 'realpath', 'opendir', 'access']) {
    real[name] = fsp[name];
    fsp[name] = async (target, ...rest) => {
      const disk = known.find(({ folder }) => target === folder || String(target).startsWith(`${folder}${path.sep}`));
      const code = disk?.fault?.(name, target);
      if (code) throw Object.assign(new Error(code), { code });
      if (disk?.silence && (!disk.only || disk.only === name)) { disk.unfinished += 1; await disk.silence; disk.unfinished -= 1; }
      if (disk?.slow[name]) await sleep(disk.slow[name]);
      const answer = await real[name].call(fsp, target, ...rest);
      if (disk && name === 'opendir') disk.listed += 1;
      if (disk && name === 'lstat') answer.dev = disk.dev;
      return answer;
    };
  }
  syncBuiltinESMExports();
  t.after(async () => {
    for (const disk of known) disk.answer();
    await sleep(50);
    Object.assign(fsp, real); syncBuiltinESMExports();
    await fsp.rm(base, { recursive: true, force: true });
  });
  return { base, async add(name, dev = BigInt(9000 + known.length)) {
    const folder = path.join(base, name);
    await fsp.mkdir(path.join(folder, 'docs'), { recursive: true });
    await fsp.writeFile(path.join(folder, 'a.txt'), 'a\n'); await fsp.writeFile(path.join(folder, 'docs', 'one.txt'), 'one\n');
    let release = null;
    const disk = { folder, dev, silence: null, only: null, fault: null, slow: {}, unfinished: 0, listed: 0,
      stop(only = null) { disk.only = only; disk.silence = new Promise(resolve => { release = resolve; }); },
      answer() { disk.silence = null; release?.(); } };
    known.push(disk);
    return disk;
  } };
}

const draftStore = () => ({ async create() {}, async get() { return null; }, async compareAndSwap() { return null; } });
const names = page => page.entries.map(entry => entry.name);

test('looking again and again at folders of a disk that stopped answering leaves one read behind, not one per look', { timeout: 10000 }, async t => {
  const all = await disks(t), far = await all.add('far'), near = await all.add('near'), next = await all.add('next to far', far.dev), last = await all.add('last', far.dev);
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 80 });
  const farRoot = await helper.registerRoot(far.folder), nearRoot = await helper.registerRoot(near.folder), nextRoot = await helper.registerRoot(next.folder), lastRoot = await helper.registerRoot(last.folder);
  const docs = (await helper.listDirectory({ directoryId: farRoot.directoryId })).entries.find(entry => entry.name === 'docs').id;
  const look = directoryId => helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code);

  far.stop(); next.stop();
  const unfinished = () => far.unfinished + next.unfinished;
  const looks = Array.from({ length: 9 }, (_, index) => look([farRoot.directoryId, docs, nextRoot.directoryId][index % 3]));
  await sleep(30);
  assert.equal(unfinished(), 1, 'nine looks at three folders, two of them connected on their own, began one read');
  assert.deepEqual(await look(nearRoot.directoryId), ['a.txt', 'docs'], 'another disk is compared meanwhile');
  assert.deepEqual(await Promise.all(looks), Array(9).fill('DISK_NOT_ANSWERING'), 'this time the folders are not compared');
  const began = performance.now();
  for (let index = 0; index < 20; index += 1) assert.equal(await look(index % 2 ? docs : nextRoot.directoryId), 'DISK_NOT_ANSWERING');
  assert.equal(await look(lastRoot.directoryId), 'DISK_NOT_ANSWERING', 'also at a folder of that disk nobody looked at before');
  assert.ok(performance.now() - began < 80 * 10, 'and later looks are told so without waiting each time');
  assert.equal(unfinished(), 1, 'they add none');

  // A person who opens the folder is not turned away, and gets it once the disk is back.
  const opening = helper.listDirectory({ directoryId: docs });
  await sleep(200);
  assert.equal(await settled(opening), false, 'opening waits for the disk itself');
  assert.equal(unfinished(), 2);
  far.answer(); next.answer();
  assert.deepEqual(names(await opening), ['one.txt']);
  for (const { directoryId } of [farRoot, nextRoot]) assert.deepEqual(await look(directoryId), ['a.txt', 'docs'], 'and the folders are compared again');
  assert.equal(unfinished(), 0);
});

test('a disk that stops in the middle of a look leaves that one read and at most one more', { timeout: 10000 }, async t => {
  const all = await disks(t), far = await all.add('far');
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 40 });
  const { rootId, directoryId } = await helper.registerRoot(far.folder);
  const look = () => helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code);
  const opendir = fsp.opendir;
  fsp.opendir = (...input) => { if (!far.silence) far.stop(); return opendir(...input); }; syncBuiltinESMExports();
  t.after(() => { fsp.opendir = opendir; });
  for (let index = 0; index < 6; index += 1) {
    assert.equal(await look(), 'DISK_NOT_ANSWERING');
    await assert.rejects(helper.describeRoot(rootId, { inTurn: true }), { code: 'DISK_NOT_ANSWERING' });
  }
  assert.equal(far.unfinished, 2, 'the listing that was under way, and one look at the connected folder');
});

test('one folder that hangs on an ordinary disk, as a cloud folder does before it is downloaded, holds up no other connected folder', { timeout: 10000 }, async t => {
  const all = await disks(t), cloud = await all.add('cloud', 9n), other = await all.add('other', 9n);
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 40 });
  const cloudRoot = await helper.registerRoot(cloud.folder), otherRoot = await helper.registerRoot(other.folder);
  const look = ({ directoryId }) => helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code);
  cloud.stop('opendir');
  for (let index = 0; index < 4; index += 1) {
    assert.equal(await look(cloudRoot), 'DISK_NOT_ANSWERING');
    assert.deepEqual(await look(otherRoot), ['a.txt', 'docs']);
    assert.equal((await helper.describeRoot(cloudRoot.rootId, { inTurn: true })).absolutePath, cloud.folder);
  }
  assert.equal(cloud.unfinished, 1);
});

test('looks that come together share a read, and each sees what was there when it came', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore() });
  const { directoryId } = await helper.registerRoot(disk.folder);
  const look = () => helper.listDirectory({ directoryId, handles: false }).then(names);
  disk.stop('access'); // The last step of a look: this one has read the names and is not done yet.
  const first = look();
  while (!disk.unfinished) await sleep(1);
  await fsp.writeFile(path.join(disk.folder, 'b-new.txt'), '');
  const later = Array.from({ length: 10 }, look);
  await sleep(20);
  disk.answer();
  assert.deepEqual(await first, ['a.txt', 'docs']);
  for (const seen of await Promise.all(later)) assert.deepEqual(seen, ['a.txt', 'b-new.txt', 'docs'], 'a file made before the look is never missed');
  assert.equal(disk.listed, 2, 'ten looks shared one read');
  await fsp.rm(disk.folder, { recursive: true });
  await assert.rejects(look(), { code: 'ROOT_UNAVAILABLE' });
  await fsp.mkdir(disk.folder);
  await assert.rejects(look(), { code: 'ROOT_CHANGED' }, 'an answer that is an error does not hold up the next look');
});

for (const [slow, what] of [[{ opendir: 130 }, 'its names come slowly'], [{ lstat: 90 }, 'every read is slow']]) {
  test(`a folder that always takes longer than the wait is compared one look late, not never (${what})`, { timeout: 20000 }, async t => {
    const all = await disks(t), disk = await all.add('disk');
    const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 60 });
    const { directoryId } = await helper.registerRoot(disk.folder);
    const look = limit => helper.listDirectory({ directoryId, limit, handles: false }).then(names, cause => cause.code);
    const add = name => fsp.writeFile(path.join(disk.folder, name), '');
    disk.slow = slow;
    assert.equal(await look(), 'DISK_NOT_ANSWERING');
    await sleep(900); await add('b.txt');
    assert.deepEqual(await look(), ['a.txt', 'docs'], 'what the look before found after all');
    await sleep(900); await add('c.txt');
    assert.deepEqual(await look(), ['a.txt', 'b.txt', 'docs']);
    await sleep(900);
    assert.equal(await look(1), 'DISK_NOT_ANSWERING', 'an answer to another question is not used');
    await sleep(900);
    assert.equal(await look(), 'DISK_NOT_ANSWERING', 'nor the other way round');
    await sleep(900); disk.slow = {};
    assert.deepEqual(await look(), ['a.txt', 'b.txt', 'c.txt', 'docs'], 'a disk that is quick again is asked itself');
    disk.stop();
    assert.equal(await look(), 'DISK_NOT_ANSWERING', 'and what was kept before that is not used any more');
  });
}

test('a kept answer is for every card that asks around that time, and not for the next time', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 60 });
  const { directoryId } = await helper.registerRoot(disk.folder);
  const look = () => helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code);
  disk.slow = { opendir: 130 };
  assert.equal(await look(), 'DISK_NOT_ANSWERING');
  await sleep(300); disk.stop();
  assert.deepEqual(await Promise.all([look(), look()]), [['a.txt', 'docs'], ['a.txt', 'docs']]);
  assert.deepEqual(await look(), ['a.txt', 'docs'], 'another card, a request later');
  await sleep(200);
  assert.deepEqual([await look(), await look()], ['DISK_NOT_ANSWERING', 'DISK_NOT_ANSWERING']);
  assert.equal(disk.unfinished, 1);
});

test('a look that fails after all is not kept as an answer', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 60 });
  const { directoryId } = await helper.registerRoot(disk.folder);
  const look = () => helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code);
  disk.slow = { opendir: 130 }; disk.fault = name => name === 'access' ? 'EIO' : null;
  assert.equal(await look(), 'DISK_NOT_ANSWERING');
  await sleep(300); disk.fault = null;
  assert.equal(await look(), 'DISK_NOT_ANSWERING');
  await sleep(300);
  assert.deepEqual(await look(), ['a.txt', 'docs']);
});

test('a slow folder does not keep the other open folders of its card from being compared', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 60 });
  const { directoryId } = await helper.registerRoot(disk.folder);
  const docs = (await helper.listDirectory({ directoryId })).entries.find(entry => entry.name === 'docs').id;
  // The card asks one folder after the other.
  const look = async () => { const seen = []; for (const id of [directoryId, docs]) seen.push(await helper.listDirectory({ directoryId: id, handles: false }).then(names, cause => cause.code)); return seen; };
  const opendir = fsp.opendir;
  fsp.opendir = async (target, ...rest) => { if (target === disk.folder) await sleep(130); return opendir(target, ...rest); }; syncBuiltinESMExports();
  t.after(() => { fsp.opendir = opendir; });
  assert.deepEqual(await look(), ['DISK_NOT_ANSWERING', 'DISK_NOT_ANSWERING']);
  await sleep(300);
  assert.deepEqual(await look(), [['a.txt', 'docs'], ['one.txt']]);
});

test('many folders of one slow disk are all compared: waiting for the turn does not count', { timeout: 10000 }, async t => {
  const all = await disks(t), many = [];
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 100 });
  for (let index = 0; index < 10; index += 1) { const disk = await all.add(`folder ${index}`, 7n); disk.slow = { lstat: 15, opendir: 15 }; many.push(await helper.registerRoot(disk.folder)); }
  const began = performance.now();
  const seen = await Promise.all(many.map(({ directoryId }) => helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code)));
  assert.ok(performance.now() - began > 200, 'together they take longer than the wait');
  assert.deepEqual(seen, Array(10).fill(['a.txt', 'docs']));
  assert.deepEqual(await Promise.all(many.map(({ rootId }) => helper.describeRoot(rootId, { inTurn: true }).then(root => root.rootId === rootId, cause => cause.code))), Array(10).fill(true), 'the Board check too');
});

// What a network folder answers right after wake, a folder that may not be read, a computer out of file handles.
const TROUBLE = ['EIO', 'ETIMEDOUT', 'EPERM', 'EACCES', 'ENETDOWN', 'EHOSTDOWN', 'ESTALE', 'EMFILE'];

test('an error that does not say the folder is gone leaves it out this time; opening it by hand is refused as before', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore() });
  const { directoryId } = await helper.registerRoot(disk.folder);
  const ask = handles => helper.listDirectory({ directoryId, handles }).then(names, cause => cause.code);
  for (const step of ['lstat', 'realpath']) for (const code of [...TROUBLE, 'ENOENT', 'ENOTDIR']) {
    disk.fault = (name, target) => name === step && target === disk.folder ? code : null;
    assert.equal(await ask(false), TROUBLE.includes(code) ? 'DISK_NOT_ANSWERING' : 'ROOT_UNAVAILABLE', `${step}: ${code}`);
    assert.equal(await ask(true), 'ROOT_UNAVAILABLE', `by hand, ${step}: ${code}`);
    disk.fault = null;
    assert.deepEqual(await ask(false), ['a.txt', 'docs'], 'the next look compares it again');
  }
});

test('whichever read of a look fails, the folder is not said to have changed', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore() });
  const root = await helper.registerRoot(disk.folder);
  const directoryId = (await helper.listDirectory({ directoryId: root.directoryId })).entries.find(entry => entry.name === 'docs').id;
  const look = () => helper.listDirectory({ directoryId, handles: false }).then(page => page.entries, cause => cause.code);
  let reads = 0, failing = Infinity;
  disk.fault = () => (reads += 1) === failing ? 'EIO' : null;
  assert.deepEqual(await look(), [{ name: 'one.txt', kind: 'file' }]);
  const total = reads;
  assert.ok(total > 8, 'a look is many reads');
  for (failing = 1; failing <= total; failing += 1) { reads = 0; assert.equal(await look(), 'DISK_NOT_ANSWERING', `read ${failing} of ${total}`); }
});

async function board(t) {
  const all = await disks(t), far = await all.add('far');
  const adapter = createEGDeskFileHttpAdapter({ draftDirectory: path.join(all.base, 'drafts'), localOwnerScope: 'owner', resolveRootSelection: async () => far.folder });
  t.after(() => adapter.close());
  const call = (operation, body) => adapter.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[operation], body, ownerScope: 'owner' });
  const project = (await call('attachProject', { boardId: 'board', selectionId: 'far' })).body.result;
  return { far, adapter, call, project, expected: { boardId: 'board', expectedProjectId: project.projectId, expectedRootId: project.rootId } };
}
// Time that passes without anybody waiting for it.
const pass = async (t, ms) => { for (let index = 0; index < 20; index += 1) await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(ms); };

test('the Board check before each look leaves one read behind too, and a silent disk is not a changed folder', { timeout: 10000 }, async t => {
  const h = await board(t);
  assert.equal((await h.call('openProject', h.expected)).status, 200);
  h.far.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const checks = Array.from({ length: 6 }, () => h.call('openProject', h.expected));
  await pass(t, 0);
  assert.equal(h.far.unfinished, 1);
  await pass(t, 5000);
  for (const check of checks) { const { status, body } = await check; assert.deepEqual([status, body.code], [503, 'DISK_NOT_ANSWERING']); }
  // A person choosing the Board's project is not refused by an earlier look.
  const opening = h.call('openProject', { boardId: 'board' });
  await pass(t, 14000);
  assert.equal(await settled(opening), false);
  h.far.answer();
  assert.equal((await opening).body.result.project.status, 'connected');
  assert.equal((await h.call('openProject', h.expected)).status, 200);
});

test('who comes at the moment the disk answers again is not sent away', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore() });
  const { directoryId, rootId } = await helper.registerRoot(disk.folder);
  const looks = () => Promise.all([helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code),
    helper.describeRoot(rootId, { inTurn: true }).then(root => root.rootId, cause => cause.code)]);
  disk.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = looks();
  await pass(t, 5000);
  assert.deepEqual(await first, ['DISK_NOT_ANSWERING', 'DISK_NOT_ANSWERING']);
  disk.answer();
  assert.deepEqual(await looks(), [['a.txt', 'docs'], rootId]);
});

test('who came while the disk was silent stays when it goes on, however long their own look takes', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore() });
  const { rootId } = await helper.registerRoot(disk.folder);
  const check = () => helper.describeRoot(rootId, { inTurn: true }).then(root => root.rootId, cause => cause.code);
  let reads = 0, stopAt = Infinity;
  disk.fault = () => { reads += 1; if (reads === stopAt) disk.stop(); return null; };
  assert.equal(await check(), rootId);
  const whole = reads;
  reads = 0; disk.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = check();
  await pass(t, 5000);
  assert.equal(await first, 'DISK_NOT_ANSWERING');
  stopAt = whole + 1;
  const second = check(); disk.answer();
  while (reads < stopAt) await new Promise(resolve => setImmediate(resolve));
  await pass(t, 4000);
  assert.equal(await settled(second), false);
  disk.answer();
  assert.equal(await second, rootId);
});

test('a disk that was silent once is given the whole wait again', { timeout: 10000 }, async t => {
  const all = await disks(t), disk = await all.add('disk');
  const helper = createEGDeskFileService({ draftStore: draftStore(), diskPatienceMs: 1500 });
  const { directoryId, rootId } = await helper.registerRoot(disk.folder);
  const looks = () => Promise.all([helper.listDirectory({ directoryId, handles: false }).then(names, cause => cause.code),
    helper.describeRoot(rootId, { inTurn: true }).then(root => root.rootId, cause => cause.code)]);
  disk.stop();
  assert.deepEqual(await looks(), ['DISK_NOT_ANSWERING', 'DISK_NOT_ANSWERING']);
  disk.answer(); await sleep(200);
  await fsp.writeFile(path.join(disk.folder, 'b.txt'), '');
  disk.slow = { opendir: 200, lstat: 100 };
  assert.deepEqual(await looks(), [['a.txt', 'b.txt', 'docs'], rootId]);
});

test('a card opened from a run shares one read, and a person who opens a file of the run is never refused', { timeout: 10000 }, async t => {
  const h = await board(t);
  const described = await fsp.lstat(h.far.folder, { bigint: true });
  const origin = { project: { projectId: h.project.projectId, source: 'board', boardId: 'board', roomId: null, startCwd: h.far.folder,
    fsIdentity: { dev: String(described.dev), ino: String(described.ino) }, fileOwnerScope: 'owner' } };
  const read = () => h.adapter.resolveRunProjectOrigin({ ownerScope: 'owner', origin });
  assert.equal((await read()).status, 'verified');
  h.far.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = Array.from({ length: 6 }, read);
  await pass(t, 14000);
  assert.equal(h.far.unfinished, 1);
  assert.equal(await settled(Promise.race(reads)), false, 'nobody is told that the folder changed');
  h.far.answer();
  assert.deepEqual((await Promise.all(reads)).map(result => result.status), Array(6).fill('verified'));
});

test('the Board check says why: the connected folder is gone, or another one took its place', { timeout: 10000 }, async t => {
  const h = await board(t), away = `${h.far.folder}-away`;
  const check = async () => { const { status, body } = await h.call('openProject', h.expected); return [status, body.code ?? null, body.details?.reason ?? null]; };
  for (const code of TROUBLE) {
    h.far.fault = () => code;
    assert.deepEqual(await check(), [503, 'DISK_NOT_ANSWERING', null], code);
  }
  h.far.fault = null;
  await fsp.rename(h.far.folder, away);
  assert.deepEqual(await check(), [409, 'PROJECT_WORKSPACE_CHANGED', 'missing']);
  await fsp.mkdir(h.far.folder);
  assert.deepEqual(await check(), [409, 'PROJECT_WORKSPACE_CHANGED', 'identity-changed']);
  await fsp.rmdir(h.far.folder); await fsp.rename(away, h.far.folder);
  assert.deepEqual(await check(), [200, null, null], 'the same folder is back');
  assert.deepEqual((await h.call('openProject', { ...h.expected, expectedRootId: 'other-root' })).body.details ?? null, null, 'another refusal gives no such reason');
});
