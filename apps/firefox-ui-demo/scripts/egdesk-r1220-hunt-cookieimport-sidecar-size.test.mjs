import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const encoder = new TextEncoder();

function fakeGeckoWithSidecar(sidecarName, sidecarFileSize) {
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
  const hdr = new Uint8Array(50);
  hdr.set(encoder.encode('SQLite format 3\u0000'));
  hdr[18] = hdr[19] = 1;
  files.set(`${base}/Default/Cookies`, { type: 'file', bytes: hdr });
  if (sidecarName) {
    files.set(`${base}/Default/${sidecarName}`, { type: 'file', fileSize: sidecarFileSize });
  }

  let opened = 0;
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
    get fileSize() {
      const f = files.get(this.path);
      return 'fileSize' in f ? f.fileSize : (f?.bytes?.length || 0);
    }
  }
  const asRow = data => ({ getResultByName: name => data[name] });
  const cols = ['creation_utc', 'host_key', 'top_frame_site_key', 'name', 'value', 'encrypted_value',
    'path', 'expires_utc', 'is_secure', 'is_httponly', 'last_access_utc', 'has_expires', 'is_persistent',
    'priority', 'samesite', 'source_scheme', 'source_port', 'last_update_utc', 'source_type', 'has_cross_site_ancestor'];
  const sqlite = {
    async openConnection() {
      opened++;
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
        async close() {},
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
        if (url.includes('Timer')) return { setTimeout, clearTimeout };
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
  return { importer, restore, getOpened: () => opened };
}

test('cookieFile rejects existing Cookies-wal or Cookies-shm with undefined/null fileSize', async () => {
  for (const sidecar of ['Cookies-wal', 'Cookies-shm']) {
    for (const badSize of [undefined, null, -1]) {
      const f = fakeGeckoWithSidecar(sidecar, badSize);
      try {
        const id = (await f.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
        const res = await f.importer.importProfile({ profileId: id, explicitUserConsent: true });
        assert.equal(res.status, 'failed', `${sidecar}=${badSize}`);
        assert.equal(res.reason, 'resource-limit', `${sidecar}=${badSize}`);
        assert.equal(f.getOpened(), 0, `${sidecar}=${badSize}`);
      } finally {
        f.restore();
      }
    }
  }

  const ok = fakeGeckoWithSidecar('Cookies-wal', 0);
  try {
    const id = (await ok.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
    const res = await ok.importer.importProfile({ profileId: id, explicitUserConsent: true });
    assert.equal(res.status, 'empty');
    assert.equal(ok.getOpened(), 1);
  } finally {
    ok.restore();
  }
});
