import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { contentHash, openDeskStore } from '../helper/egdesk-desk-store.mjs'

const DESK_STORE_PATH = fileURLToPath(new URL('../helper/egdesk-desk-store.mjs', import.meta.url))

const DESK_V1_SCHEMA = `
  CREATE TABLE desk_generations (
    generation INTEGER PRIMARY KEY AUTOINCREMENT,
    parent INTEGER, seq INTEGER NOT NULL CHECK (seq > 0), state_hash TEXT NOT NULL,
    created INTEGER NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('autosave','explicit','import','restore')),
    restored_from INTEGER, card_count INTEGER, shape_count INTEGER,
    bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 4194304),
    state_json TEXT NOT NULL
  );
  CREATE TRIGGER desk_generations_immutable BEFORE UPDATE ON desk_generations
    BEGIN SELECT RAISE(ABORT, 'desk generations are immutable'); END;
  CREATE TABLE boards (
    board_id TEXT PRIMARY KEY, title TEXT NOT NULL, head_revision INTEGER NOT NULL,
    metadata_version INTEGER NOT NULL CHECK (metadata_version > 0),
    lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active','archived')),
    created INTEGER NOT NULL, updated INTEGER NOT NULL,
    FOREIGN KEY(board_id, head_revision) REFERENCES board_revisions(board_id, revision) DEFERRABLE INITIALLY DEFERRED
  );
  CREATE TABLE board_revisions (
    board_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
    parent_revision INTEGER, hash TEXT NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('user','import')),
    reverted_from INTEGER,
    bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 4194304),
    body_json TEXT NOT NULL, created INTEGER NOT NULL,
    PRIMARY KEY(board_id, revision),
    FOREIGN KEY(board_id) REFERENCES boards(board_id) DEFERRABLE INITIALLY DEFERRED
  );
  CREATE TRIGGER board_revisions_immutable BEFORE UPDATE ON board_revisions
    BEGIN SELECT RAISE(ABORT, 'board revisions are immutable'); END;
  CREATE TRIGGER board_revisions_kept BEFORE DELETE ON board_revisions
    BEGIN SELECT RAISE(ABORT, 'board revisions are kept'); END;
  CREATE TABLE desk_imports (import_hash TEXT PRIMARY KEY, created INTEGER NOT NULL, result_json TEXT NOT NULL);
  CREATE TABLE store_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`

function userVersion(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return db.prepare('PRAGMA user_version').get().user_version }
  finally { db.close() }
}

test('corrupt v2 and v3 Desk databases missing V2 columns or board_search meta fail closed without backup or version mutation', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-mig-corrupt-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  // 1) v2 missing V2_COLUMNS on desk_generations
  {
    const s = openDeskStore({ dataDir, ownerScope: 'corrupt-v2-cols' })
    const file = path.join(dataDir, `desk-${s.ownerScopeHash}.sqlite`)
    s.close()
    const db = new DatabaseSync(file)
    db.exec(`
      PRAGMA foreign_keys=OFF;
      DROP TABLE board_agent_ask_lifecycle;
      DROP TABLE board_agent_ask_policies;
      DROP TABLE desk_generations;
      CREATE TABLE desk_generations (
        generation INTEGER PRIMARY KEY AUTOINCREMENT,
        parent INTEGER, seq INTEGER NOT NULL CHECK (seq > 0), state_hash TEXT NOT NULL,
        created INTEGER NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('autosave','explicit','import','restore')),
        restored_from INTEGER, card_count INTEGER, shape_count INTEGER,
        bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 4194304),
        state_json TEXT NOT NULL
      );
      CREATE TRIGGER desk_generations_immutable BEFORE UPDATE ON desk_generations
        BEGIN SELECT RAISE(ABORT, 'desk generations are immutable'); END;
      PRAGMA user_version=2;
    `)
    db.close()

    assert.throws(() => openDeskStore({ dataDir, ownerScope: 'corrupt-v2-cols' }), err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500)
    assert.equal(userVersion(file), 2, 'corrupt v2 file must not be mutated to v4')
    assert.equal(existsSync(`${file}.v2.bak`), false, 'corrupt v2 file must not produce a backup')
  }

  // 2) v2 missing store_meta board_search
  {
    const s = openDeskStore({ dataDir, ownerScope: 'corrupt-v2-meta' })
    const file = path.join(dataDir, `desk-${s.ownerScopeHash}.sqlite`)
    s.close()
    const db = new DatabaseSync(file)
    db.exec(`
      DROP TABLE board_agent_ask_lifecycle;
      DROP TABLE board_agent_ask_policies;
      DELETE FROM store_meta WHERE name='board_search';
      PRAGMA user_version=2;
    `)
    db.close()

    assert.throws(() => openDeskStore({ dataDir, ownerScope: 'corrupt-v2-meta' }), err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500)
    assert.equal(userVersion(file), 2, 'v2 missing board_search meta must not be mutated to v4')
    assert.equal(existsSync(`${file}.v2.bak`), false, 'v2 missing board_search meta must not produce a backup')
  }

  // 3) v3 missing V2_COLUMNS on desk_generations
  {
    const s = openDeskStore({ dataDir, ownerScope: 'corrupt-v3-cols' })
    const file = path.join(dataDir, `desk-${s.ownerScopeHash}.sqlite`)
    s.close()
    const db = new DatabaseSync(file)
    db.exec(`
      PRAGMA foreign_keys=OFF;
      DROP TABLE board_agent_ask_lifecycle;
      DROP TABLE desk_generations;
      CREATE TABLE desk_generations (
        generation INTEGER PRIMARY KEY AUTOINCREMENT,
        parent INTEGER, seq INTEGER NOT NULL CHECK (seq > 0), state_hash TEXT NOT NULL,
        created INTEGER NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('autosave','explicit','import','restore')),
        restored_from INTEGER, card_count INTEGER, shape_count INTEGER,
        bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 4194304),
        state_json TEXT NOT NULL
      );
      CREATE TRIGGER desk_generations_immutable BEFORE UPDATE ON desk_generations
        BEGIN SELECT RAISE(ABORT, 'desk generations are immutable'); END;
      PRAGMA user_version=3;
    `)
    db.close()

    assert.throws(() => openDeskStore({ dataDir, ownerScope: 'corrupt-v3-cols' }), err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500)
    assert.equal(userVersion(file), 3, 'corrupt v3 file must not be mutated to v4')
    assert.equal(existsSync(`${file}.v3.bak`), false, 'corrupt v3 file must not produce a backup')
  }
})

test('concurrent v1 -> v4 Desk migrations never overwrite .v1.bak with a v4 database', async t => {
  const rootDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-mig-race-')
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))

  const workerCode = `
    import { workerData, parentPort } from 'node:worker_threads'
    import { pathToFileURL } from 'node:url'
    const { openDeskStore } = await import(pathToFileURL(workerData.modPath).href)
    try {
      const store = openDeskStore({ dataDir: workerData.dir, ownerScope: 'mig-race' })
      store.close()
      parentPort.postMessage({ ok: true })
    } catch (err) {
      parentPort.postMessage({ ok: false, code: err?.code, message: err?.message })
    }
  `

  let clobbered = 0
  const failures = []
  for (let trial = 0; trial < 15; trial++) {
    const dir = path.join(rootDir, `trial-${trial}`)
    const seed = openDeskStore({ dataDir: dir, ownerScope: 'mig-race' })
    const file = path.join(dir, `desk-${seed.ownerScopeHash}.sqlite`)
    seed.close()
    for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
    writeFileSync(file, '', { mode: 0o600 })
    const db = new DatabaseSync(file)
    db.exec(`PRAGMA journal_mode=WAL; BEGIN; ${DESK_V1_SCHEMA} PRAGMA user_version=1; COMMIT;`)
    const st = { version: 1, savedAt: 1000, cards: Array.from({ length: 150 }, (_, i) => ({ id: `c${i}`, text: 'x'.repeat(400) })) }
    const stJson = JSON.stringify(st)
    db.prepare('INSERT INTO desk_generations (parent, seq, state_hash, created, reason, restored_from, card_count, shape_count, bytes, state_json) VALUES (NULL, 1, ?, 1000, ?, NULL, 150, 0, ?, ?)')
      .run(contentHash(st), 'autosave', Buffer.byteLength(stJson), stJson)
    db.close()

    const workers = [0, 1, 2, 3].map(() => new Worker(workerCode, { eval: true, workerData: { dir, modPath: DESK_STORE_PATH } }))
    const results = await Promise.all(workers.map(w => new Promise((resolve, reject) => {
      w.on('message', resolve)
      w.on('error', reject)
    })))
    for (const r of results) if (!r.ok) failures.push({ trial, ...r })
    assert.equal(userVersion(file), 4)
    assert.equal(existsSync(`${file}.v1.bak`), true)
    if (userVersion(`${file}.v1.bak`) !== 1) clobbered++
  }

  assert.deepEqual(failures, [])
  assert.equal(clobbered, 0, `.v1.bak was overwritten with a non-v1 database in ${clobbered}/15 concurrent trials`)
})
