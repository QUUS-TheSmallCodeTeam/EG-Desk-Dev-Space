import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const NOW = 1_900_000_000_123;
const future = ms => String(11644473600000000n + BigInt(ms) * 1000n);

function makeFixture(mode) {
  const recs = new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]);
  const ids = [7];
  const jars = new Map();
  const watchers = new Map();
  let next = 80;
  let phase = 'import';
  let discardListCalls = 0;
  const activeWatchers = () => [...watchers.values()].reduce((n, s) => n + s.size, 0);
  const adapter = {
    platform: 'macosx', crypto: webcrypto, randomUUID, now: () => NOW, checkAccess: () => true,
    readRoot: async () => [{ directory: 'Default', name: 'Synthetic' }],
    readSqlite: async () => ({
      version: 24,
      totalRows: 1,
      rows: [{
        host_key: '.example.test', top_frame_site_key: '', has_cross_site_ancestor: 1,
        name: 'sid', value: 'orig', encrypted_value: new Uint8Array(),
        path: '/', expires_utc: future(NOW + 86400000), is_secure: 1, is_httponly: 1,
        has_expires: 1, is_persistent: 1, samesite: 2, source_scheme: 2, source_port: 443,
      }],
    }),
    getKeychainPassword: () => 'unused',
    getIdentityIds: () => [...ids],
    getIdentity: id => recs.get(id) ?? null,
    identityInUse: () => false,
    watchIdentity(id, cb) {
      const s = watchers.get(id) || new Set(); s.add(cb); watchers.set(id, s);
      return () => s.delete(cb);
    },
    getCookieCapacity: () => ({ current: 0, max: 3000 }),
    createIdentity: name => {
      const id = next++;
      const rec = { userContextId: id, name, icon: 'fingerprint', color: 'blue', public: true };
      ids.push(id); recs.set(id, rec); return { ...rec };
    },
    removeIdentity: id => {
      recs.delete(id);
      const idx = ids.indexOf(id);
      if (idx >= 0) ids.splice(idx, 1);
      return true;
    },
    cookies: {
      add(cookie, attrs) {
        const jar = jars.get(attrs.userContextId) || [];
        jar.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs } });
        jars.set(attrs.userContextId, jar);
        return true;
      },
      list: attrs => {
        const list = (jars.get(attrs.userContextId) || []).map(c => ({ ...c }));
        if (phase === 'discard') {
          discardListCalls++;
          if ((mode === 'before' && discardListCalls === 1) || (mode === 'current' && discardListCalls === 2)) {
            Object.defineProperty(list, 'then', { get() { throw new Error('THEN_GETTER_BOOM'); } });
          }
        }
        return list;
      },
      removeAll: attrs => jars.delete(attrs.userContextId),
    },
  };
  return {
    ids, activeWatchers,
    setPhase: p => { phase = p; },
    importer: createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter }),
  };
}

test('discardImport invalidates owner when list result has a throwing then getter', async () => {
  for (const mode of ['before', 'current']) {
    const f = makeFixture(mode);
    const id = (await f.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
    const imp = await f.importer.importProfile({ profileId: id, explicitUserConsent: true });
    assert.equal(imp.status, 'imported', mode);
    assert.equal(f.activeWatchers(), 1, mode);

    f.setPhase('discard');
    const d1 = await f.importer.discardImport({ userContextId: imp.userContextId });
    assert.deepEqual(d1, { status: 'cleanup-required', reason: 'import-changed' }, mode);
    assert.equal(f.activeWatchers(), 0, mode);

    f.setPhase('clean');
    const d2 = await f.importer.discardImport({ userContextId: imp.userContextId });
    assert.equal(d2.status, 'cleanup-required', mode);
    assert.equal(f.ids.includes(imp.userContextId), true, mode);
  }
});
