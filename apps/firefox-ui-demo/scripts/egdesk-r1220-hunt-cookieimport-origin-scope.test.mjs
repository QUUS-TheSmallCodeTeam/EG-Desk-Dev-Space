import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const NOW = 1_900_000_000_123;
const future = ms => String(11644473600000000n + BigInt(ms) * 1000n);

function makeAdapter(extraOriginAttrs) {
  const recs = new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]);
  const ids = [7];
  const jars = new Map();
  const calls = [];
  let next = 80;
  return {
    state: { ids, jars, calls },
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
      removeIdentity: id => {
        calls.push(['remove', id]);
        recs.delete(id);
        const idx = ids.indexOf(id);
        if (idx >= 0) ids.splice(idx, 1);
        return true;
      },
      cookies: {
        add(cookie, attrs) {
          const jar = jars.get(attrs.userContextId) || [];
          jar.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs, ...extraOriginAttrs } });
          jars.set(attrs.userContextId, jar);
          return true;
        },
        list: attrs => (jars.get(attrs.userContextId) || []).map(c => ({ ...c })),
        removeAll: attrs => { calls.push(['wipe', attrs.userContextId]); jars.delete(attrs.userContextId); },
      },
    },
  };
}

test('importProfile rejects non-default originAttributes on readback and keeps default ones working', async () => {
  const bad = makeAdapter({ firstPartyDomain: 'evil.test', partitionKey: '(https,evil.test)' });
  const badImporter = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter: bad.adapter });
  const badId = (await badImporter.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  const badRes = await badImporter.importProfile({ profileId: badId, explicitUserConsent: true });
  assert.equal(badRes.status, 'failed');
  assert.equal(badRes.reason, 'cleanup-incomplete');
  assert.equal(badRes.counts.imported, 0);
  assert.equal(badRes.userContextId, 80);
  assert.equal(bad.state.calls.some(c => c[0] === 'wipe' || c[0] === 'remove'), false);

  const ok = makeAdapter({ firstPartyDomain: '', partitionKey: '', inIsolatedMozBrowser: false, geckoViewAddOnsId: '' });
  const okImporter = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter: ok.adapter });
  const okId = (await okImporter.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  const okRes = await okImporter.importProfile({ profileId: okId, explicitUserConsent: true });
  assert.equal(okRes.status, 'imported');
  assert.equal(okRes.counts.imported, 1);
});
