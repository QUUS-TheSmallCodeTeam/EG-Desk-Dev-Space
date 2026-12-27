import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const encoder = new TextEncoder();
const NOW = 1_900_000_000_123;
const future = ms => String(11644473600000000n + BigInt(ms) * 1000n);
const cookieRow = (over = {}) => ({
  host_key: '.example.test', top_frame_site_key: '', has_cross_site_ancestor: 1,
  name: 'sid', value: 'val', encrypted_value: new Uint8Array(),
  path: '/', expires_utc: future(NOW + 86400000), is_secure: 1, is_httponly: 1,
  has_expires: 1, is_persistent: 1, samesite: 2, source_scheme: 2, source_port: 443,
  ...over,
});

function makeFixture(rows, onAdd) {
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
      readSqlite: async () => ({ version: 24, totalRows: rows.length, rows }),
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
          if (onAdd) return onAdd(cookie, attrs, jars, calls);
          const jar = jars.get(attrs.userContextId) || [];
          jar.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs } });
          jars.set(attrs.userContextId, jar);
          return true;
        },
        list: attrs => (jars.get(attrs.userContextId) || []).map(c => ({ ...c })),
        removeAll: attrs => { calls.push(['wipe', attrs.userContextId]); jars.delete(attrs.userContextId); },
      },
    },
  };
}

function fakeGeckoForTimer() {
  const home = '/synthetic/home';
  const base = `${home}/Library/Application Support/Google/Chrome`;
  const files = new Map();
  for (const p of [home, `${home}/Library`, `${home}/Library/Application Support`,
    `${home}/Library/Application Support/Google`, base, `${base}/Default`]) {
    files.set(p, { type: 'directory' });
  }
  files.set(`${base}/Local State`, {
    type: 'file',
    bytes: encoder.encode(JSON.stringify({ profile: { info_cache: { Default: { name: 'Synthetic' } } } })),
  });
  const hdr = new Uint8Array(50); hdr.set(encoder.encode('SQLite format 3\u0000')); hdr[18] = hdr[19] = 1;
  files.set(`${base}/Default/Cookies`, { type: 'file', bytes: hdr });
  let closed = 0, cleared = 0;
  class FakeFile {
    constructor(p) { this.path = p; }
    clone() { return new FakeFile(this.path); }
    append(leaf) { this.path += `/${leaf}`; }
    normalize() {}
    exists() { return files.has(this.path); }
    isSymlink() { return false; }
    isDirectory() { return files.get(this.path)?.type === 'directory'; }
    isFile() { return files.get(this.path)?.type === 'file'; }
    isReadable() { return true; }
    get fileSize() { return files.get(this.path)?.bytes?.length || 0; }
  }
  const asRow = data => ({ getResultByName: name => data[name] });
  const cols = ['creation_utc', 'host_key', 'top_frame_site_key', 'name', 'value', 'encrypted_value',
    'path', 'expires_utc', 'is_secure', 'is_httponly', 'last_access_utc', 'has_expires', 'is_persistent',
    'priority', 'samesite', 'source_scheme', 'source_port', 'last_update_utc', 'source_type', 'has_cross_site_ancestor'];
  const sqlite = {
    async openConnection() {
      return {
        TRANSACTION_DEFERRED: 'DEFERRED',
        async executeTransaction(cb) { return cb(this); },
        interrupt() {},
        async execute(sql) {
          if (sql.startsWith('SELECT name FROM sqlite_master')) return [asRow({ name: 'meta' }), asRow({ name: 'cookies' })];
          if (sql.startsWith('SELECT COUNT(*)')) return [asRow({ n: 0 })];
          if (sql.startsWith('SELECT CAST(value')) return [asRow({ v: '24' })];
          if (sql.startsWith('PRAGMA table_xinfo')) return cols.map(name => asRow({
            name, type: name === 'encrypted_value' ? 'BLOB' : ['host_key', 'top_frame_site_key', 'name', 'value', 'path'].includes(name) ? 'TEXT' : 'INTEGER',
            notnull: 1, hidden: 0,
          }));
          if (sql.startsWith('SELECT CAST(COALESCE')) return [asRow({ n: '0' })];
          if (sql.startsWith('SELECT ') && sql.endsWith(' FROM cookies')) return [];
          throw new Error(`unexpected ${sql}`);
        },
        async close() { closed++; },
      };
    },
  };
  const globals = {
    crypto: webcrypto,
    Services: {
      dirsvc: { get: () => new FakeFile(home) },
      appinfo: { platformVersion: '158.0' },
      policies: { isAllowed: f => f === 'profileImport' },
      env: { get: () => '' },
      prefs: { getBoolPref: () => true, getIntPref: () => 3000, getChildList: () => [] },
      cookies: { cookies: [], add: () => ({ result: 0 }), getCookiesWithOriginAttributes: () => [], removeCookiesWithOriginAttributes: () => {} },
    },
    Ci: { nsIFile: {}, nsICookieValidation: { eOK: 0 }, nsIKeychainMigrationUtils: {} },
    Cc: {},
    IOUtils: { async read(p, { maxBytes }) { return files.get(p).bytes.slice(0, maxBytes); } },
    ChromeUtils: {
      importESModule(url) {
        if (url.includes('AppConstants')) return { AppConstants: { platform: 'macosx' } };
        if (url.includes('PrivateBrowsingUtils')) return { PrivateBrowsingUtils: { isWindowPrivate: () => false } };
        if (url.includes('ContextualIdentityService')) return { ContextualIdentityService: { getPublicIdentities: () => [], getPublicIdentityFromId: () => null, create: () => null, remove: () => false } };
        if (url.includes('Sqlite')) return { Sqlite: sqlite };
        if (url.includes('Timer')) return { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: t => { cleared++; clearTimeout(t); } };
        throw new Error(`unexpected ${url}`);
      },
    },
  };
  const prev = Object.fromEntries(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  const restore = () => {
    for (const [k, d] of Object.entries(prev)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  };
  const browserWindow = { closed: false, isChromeWindow: true, docShell: {}, document: { nodePrincipal: { isSystemPrincipal: true } } };
  const importer = createBrowserCookieImporter({ browserWindow, profileImportPolicy: 'allow', privateBrowsingId: 0 });
  return { importer, restore, stats: () => ({ closed, cleared }) };
}

test('importProfile catch handles throwing signal.aborted without leaking or skipping cleanup', async () => {
  // F1-1: throwing on 3rd aborted read
  const f1 = makeFixture([cookieRow()]);
  const imp1 = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter: f1.adapter });
  const id1 = (await imp1.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  let reads = 0;
  const r1 = await imp1.importProfile({
    profileId: id1,
    explicitUserConsent: true,
    signal: {
      get aborted() {
        if (++reads >= 3) throw new Error('LEAK_SIGNAL_3RD_READ');
        return false;
      },
      addEventListener() {},
      removeEventListener() {},
    },
  });
  assert.equal(r1.status, 'failed');
  assert.doesNotMatch(JSON.stringify(r1), /LEAK_SIGNAL_3RD_READ/);
  assert.deepEqual(f1.state.ids, [7]);

  // F1-2: throwing inside catch must still run cleanup
  let failAdd = false;
  const f2 = makeFixture([cookieRow({ name: 'a' }), cookieRow({ name: 'b' })], (cookie, attrs, jars) => {
    if (cookie.name === 'b') { failAdd = true; return false; }
    const jar = jars.get(attrs.userContextId) || [];
    jar.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs } });
    jars.set(attrs.userContextId, jar);
    return true;
  });
  const imp2 = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter: f2.adapter });
  const id2 = (await imp2.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  const r2 = await imp2.importProfile({
    profileId: id2,
    explicitUserConsent: true,
    signal: {
      get aborted() {
        if (failAdd) throw new Error('LEAK_IN_CATCH_CLEANUP');
        return false;
      },
      addEventListener() {},
      removeEventListener() {},
    },
  });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.reason, 'cookie-validation-failed');
  assert.doesNotMatch(JSON.stringify(r2), /LEAK_IN_CATCH_CLEANUP/);
  assert.deepEqual(f2.state.ids, [7]);
  assert.ok(f2.state.calls.some(c => c[0] === 'wipe' && c[1] === 80));
  assert.ok(f2.state.calls.some(c => c[0] === 'remove' && c[1] === 80));
});

test('readSqlite finally clears timer and closes connection even when removeEventListener throws', async () => {
  const f = fakeGeckoForTimer();
  try {
    const id = (await f.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
    const res = await f.importer.importProfile({
      profileId: id,
      explicitUserConsent: true,
      signal: {
        aborted: false,
        addEventListener() {},
        removeEventListener() { throw new Error('RM_LISTENER_BOOM'); },
      },
    });
    assert.equal(res.status, 'empty');
    assert.deepEqual(f.stats(), { closed: 1, cleared: 1 });
  } finally {
    f.restore();
  }
});
