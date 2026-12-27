import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const NOW = 1_900_000_000_123;
const future = ms => String(11644473600000000n + BigInt(ms) * 1000n);

function makeAdapter() {
  const recs = new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]);
  const ids = [7];
  const jars = new Map();
  let next = 80;
  return {
    state: { ids, jars },
    adapter: {
      platform: 'macosx', crypto: webcrypto, randomUUID, now: () => NOW, checkAccess: () => true,
      readRoot: async () => [{ directory: 'Default', name: 'Synthetic' }],
      readSqlite: async () => ({
        version: 24,
        totalRows: 1,
        rows: [{
          host_key: '.example.test', top_frame_site_key: '', has_cross_site_ancestor: 1,
          name: 'sid', value: 'val', encrypted_value: new Uint8Array(),
          path: '/', expires_utc: future(NOW + 86400000), is_secure: 1, is_httponly: 1,
          has_expires: 1, is_persistent: 1, samesite: 2, source_scheme: 2, source_port: 443,
        }],
      }),
      getKeychainPassword: () => 'unused',
      getIdentityIds: () => [...ids],
      getIdentity: id => recs.get(id) ?? null,
      identityInUse: () => false,
      watchIdentity: () => () => {},
      getCookieCapacity: () => ({ current: 0, max: 3000 }),
      createIdentity: name => {
        const id = next++;
        const rec = { userContextId: id, name, icon: 'fingerprint', color: 'blue', public: true };
        ids.push(id); recs.set(id, rec); return { ...rec };
      },
      removeIdentity: id => { recs.delete(id); return true; },
      cookies: {
        add: () => true,
        list: attrs => jars.get(attrs.userContextId) || [],
        removeAll: attrs => jars.delete(attrs.userContextId),
      },
    },
  };
}

test('importProfile catches throwing signal getters without leaking secrets', async () => {
  const f = makeAdapter();
  const importer = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter: f.adapter });
  const id = (await importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;

  const r1 = await importer.importProfile({
    profileId: id,
    explicitUserConsent: true,
    signal: {
      get aborted() { throw new Error('LEAK_SIGNAL_ABORTED_1'); },
      addEventListener() {},
      removeEventListener() {},
    },
  });
  assert.equal(r1.status, 'failed');
  assert.equal(r1.reason, 'invalid-signal');
  assert.doesNotMatch(JSON.stringify(r1), /LEAK_SIGNAL_ABORTED_1/);

  let reads = 0;
  const r2 = await importer.importProfile({
    profileId: id,
    explicitUserConsent: true,
    signal: {
      get aborted() {
        if (++reads > 1) throw new Error('LEAK_SIGNAL_ABORTED_2');
        return false;
      },
      addEventListener() {},
      removeEventListener() {},
    },
  });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.reason, 'invalid-signal');
  assert.doesNotMatch(JSON.stringify(r2), /LEAK_SIGNAL_ABORTED_2/);

  const r3 = await importer.importProfile({
    profileId: id,
    explicitUserConsent: true,
    signal: {
      aborted: false,
      get addEventListener() { throw new Error('LEAK_SIGNAL_ADD'); },
      removeEventListener() {},
    },
  });
  assert.equal(r3.status, 'failed');
  assert.equal(r3.reason, 'invalid-signal');
  assert.doesNotMatch(JSON.stringify(r3), /LEAK_SIGNAL_ADD/);

  assert.deepEqual(f.state.ids, [7]);
});
