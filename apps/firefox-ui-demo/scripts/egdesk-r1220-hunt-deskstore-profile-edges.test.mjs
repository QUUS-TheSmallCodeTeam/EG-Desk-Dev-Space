import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { MAX_AVATAR_IMAGE_BYTES, openProfileStore, sanitizeAvatarImage } from '../helper/egdesk-profile-store.mjs'

const sha = v => createHash('sha256').update(v).digest('hex')

function maxSizeOrientedJpeg() {
  const tiff = Buffer.alloc(22)
  tiff.write('MM', 0, 'latin1')
  tiff.writeUInt16BE(42, 2)
  tiff.writeUInt32BE(8, 4)
  tiff.writeUInt16BE(1, 8)
  tiff.writeUInt16BE(0x0112, 10)
  tiff.writeUInt16BE(3, 12)
  tiff.writeUInt32BE(1, 14)
  tiff.writeUInt16BE(6, 18)
  const seg = (marker, payload) => {
    const head = Buffer.alloc(4)
    head.writeUInt16BE(0xff00 | marker, 0)
    head.writeUInt16BE(payload.length + 2, 2)
    return Buffer.concat([head, payload])
  }
  const exif = seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]))
  const dqt = seg(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)]))
  const sof = seg(0xc0, Buffer.from([8, 0, 16, 0, 16, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]))
  const dht = seg(0xc4, Buffer.concat([Buffer.from([0]), Buffer.alloc(16, 0)]))
  const sos = seg(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]))
  const fixedLen = 2 + exif.length + dqt.length + sof.length + dht.length + sos.length + 2
  const entropy = Buffer.alloc(MAX_AVATAR_IMAGE_BYTES - fixedLen, 0x11)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, dqt, sof, dht, sos, entropy, Buffer.from([0xff, 0xd9])])
}

test('sanitizeAvatarImage and putAvatarImage reject cleaned images exceeding MAX_AVATAR_IMAGE_BYTES with 413 instead of SQLite CHECK error', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ps-avatar-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openProfileStore({ dataDir, ownerHash: 'avatar-cap' })
  t.after(() => store.close())

  const bigJpeg = maxSizeOrientedJpeg()
  assert.equal(bigJpeg.length, MAX_AVATAR_IMAGE_BYTES)

  assert.throws(
    () => sanitizeAvatarImage(bigJpeg, 'image/jpeg'),
    err => err.code === 'PROFILE_IMAGE_TOO_LARGE' && err.httpStatus === 413,
  )
  assert.throws(
    () => store.putAvatarImage({ mediaType: 'image/jpeg', imageBase64: bigJpeg.toString('base64') }),
    err => err.code === 'PROFILE_IMAGE_TOO_LARGE' && err.httpStatus === 413,
  )
})

test('corrupt profile rows (missing revisions, dangling active_revision, non-object body_json) fail closed with STORE_CORRUPT 500', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ps-corrupt-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openProfileStore({ dataDir, ownerHash: 'corrupt-read' })
  t.after(() => store.close())
  const file = path.join(dataDir, `profiles-${store.ownerHash}.sqlite`)

  // 1) Draft with all revisions removed
  const missingHead = store.createDraft({ name: 'MissingHead' })
  // 2) Active profile whose active_revision row is removed while rev 2 still exists
  const missingActive = store.createDraft({ name: 'MissingActive' })
  store.saveDraft(missingActive.id, { name: 'MissingActiveV2' }, 1)
  store.activate(missingActive.id, 1, null)
  // 3) Revision whose body_json is valid JSON "null" with matching hash
  const nullBody = store.createDraft({ name: 'NullBody' })

  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP TRIGGER profile_revisions_kept;
    DROP TRIGGER profile_revisions_immutable;
    DELETE FROM profile_revisions WHERE profile_id='${missingHead.id}';
    DELETE FROM profile_revisions WHERE profile_id='${missingActive.id}' AND revision=1;
    UPDATE profile_revisions SET body_json='null', hash='${sha('null')}' WHERE profile_id='${nullBody.id}' AND revision=1;
    CREATE TRIGGER profile_revisions_immutable BEFORE UPDATE ON profile_revisions BEGIN SELECT RAISE(ABORT, 'profile revisions are immutable'); END;
    CREATE TRIGGER profile_revisions_kept BEFORE DELETE ON profile_revisions BEGIN SELECT RAISE(ABORT, 'profile revisions are kept'); END;
  `)
  db.close()

  const isCorrupt = err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500
  assert.throws(() => store.saveDraft(missingHead.id, { name: 'Updated' }, 1), isCorrupt)
  assert.throws(() => store.duplicate(missingHead.id), isCorrupt)
  assert.throws(() => store.exportRevision(missingHead.id), isCorrupt)
  assert.throws(() => store.get(missingActive.id), isCorrupt)
  assert.throws(() => store.get(nullBody.id), isCorrupt)
  assert.throws(() => store.getRevision(nullBody.id, 1), isCorrupt)
  assert.throws(() => store.list(), isCorrupt)
})
