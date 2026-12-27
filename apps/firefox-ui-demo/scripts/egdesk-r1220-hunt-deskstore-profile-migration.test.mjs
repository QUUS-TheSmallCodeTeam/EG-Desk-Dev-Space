import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openProfileStore } from '../helper/egdesk-profile-store.mjs'

const sha = v => createHash('sha256').update(v).digest('hex')

test('openProfileStore rejects negative PRAGMA user_version without mutating a foreign database', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ps-negver-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  // Ensure private directory is initialized.
  openProfileStore({ dataDir, ownerHash: 'seed-dir' }).close()

  for (const [label, ownerHash, negVersion] of [
    ['foreign table with -1', 'foreign-neg-1', -1],
    ['empty db with -42', 'empty-neg-42', -42],
  ]) {
    const file = path.join(dataDir, `profiles-${sha(ownerHash)}.sqlite`)
    writeFileSync(file, '', { mode: 0o600 })
    const db = new DatabaseSync(file)
    if (label.startsWith('foreign')) db.exec('CREATE TABLE profiles (id TEXT PRIMARY KEY);')
    db.exec(`PRAGMA user_version = ${negVersion};`)
    db.close()

    assert.throws(
      () => openProfileStore({ dataDir, ownerHash }),
      err => err.code === 'UNSUPPORTED_STORE_VERSION' && err.httpStatus === 500,
      label,
    )

    const check = new DatabaseSync(file, { readOnly: true })
    try {
      assert.equal(check.prepare('PRAGMA user_version').get().user_version, negVersion, `${label}: user_version must stay unchanged`)
      const tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name)
      assert.deepEqual(tables, label.startsWith('foreign') ? ['profiles'] : [], `${label}: tables must stay unchanged`)
      if (label.startsWith('foreign')) {
        const cols = check.prepare('PRAGMA table_info(profiles)').all().map(r => r.name)
        assert.deepEqual(cols, ['id'], `${label}: profiles table must not gain migrated columns`)
      }
    } finally {
      check.close()
    }
  }
})
