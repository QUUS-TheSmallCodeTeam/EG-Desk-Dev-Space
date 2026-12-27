import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const NOW = 1_900_000_000_123;
const future = ms => String(11644473600000000n + BigInt(ms) * 1000n);

test('asBytes rejects sparse encrypted_value arrays with prototype-inherited numeric indices', async () => {
  const proto = Object.create(Array.prototype);
  for (let i = 3; i < 19; i++) proto[i] = 0;
  const sparse = new Array(19);
  sparse[0] = 0x76;
  sparse[1] = 0x31;
  sparse[2] = 0x30;
  Object.setPrototypeOf(sparse, proto);
  assert.equal(Object.hasOwn(sparse, 3), false);

  let keychainCalls = 0;
  const recs = new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]);
  const adapter = {
    platform: 'macosx', crypto: webcrypto, randomUUID, now: () => NOW, checkAccess: () => true,
    readRoot: async () => [{ directory: 'Default', name: 'Synthetic' }],
    readSqlite: async () => ({
      version: 24,
      totalRows: 1,
      rows: [{
        host_key: '.example.test', top_frame_site_key: '', has_cross_site_ancestor: 1,
        name: 'proto-sparse', value: '', encrypted_value: sparse,
        path: '/', expires_utc: future(NOW + 86400000), is_secure: 1, is_httponly: 1,
        has_expires: 1, is_persistent: 1, samesite: 2, source_scheme: 2, source_port: 443,
      }],
    }),
    getKeychainPassword: () => { keychainCalls++; return 'unused'; },
    getIdentityIds: () => [7],
    getIdentity: id => recs.get(id) ?? null,
    identityInUse: () => false,
    watchIdentity: () => () => {},
    getCookieCapacity: () => ({ current: 0, max: 3000 }),
    createIdentity: () => { throw new Error('must not create container'); },
    removeIdentity: () => true,
    cookies: { add: () => true, list: () => [], removeAll: () => {} },
  };
  const importer = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter });
  const id = (await importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  const res = await importer.importProfile({ profileId: id, explicitUserConsent: true });
  assert.equal(res.status, 'failed');
  assert.equal(res.counts.failed, 1);
  assert.equal(keychainCalls, 0);
});
