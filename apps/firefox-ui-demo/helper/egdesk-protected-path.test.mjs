import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { verifyLocalFile } from './codex-chat-values.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { createOwnerResourceBroker } from './egdesk-resource-broker.mjs'
import { openVpcSessionRegistry } from './egdesk-vpc-session.mjs'

// Made-up files in a temporary folder: no real key, login or cookie is opened.
async function folder(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-protected-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const put = async name => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, 'made up\n'); return file }
  return { root, put }
}

test('key, login, cookie and environment files are refused as local files by name', async t => {
  const { put } = await folder(t)
  for (const name of ['.env', '.env.local', '.env.', '.envrc', '.env-prod', '.claude/.credentials.json', '.credentials', '.docker/config.json', '.config/gh/hosts.yml', '.pgpass', 'sign.p8', 'login.ppk', 'vault.kdbx',
    'Default/Web Data', 'Chrome/Local State', 'profile/logins.json.bak', 'profile/signedInUser.json', 'profile/sessionstore-backups/recovery.jsonlz4', '.ssh/config', '.aws/config', '.gnupg/ring', '.kube/config', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.codex/auth.json', '.codex/profiles/auth.json', '.config/opencode/auth.json', '.local/share/opencode/auth.json', '.local/share/opencode/mcp-auth.json', '.local/state/any/auth.json', '.local/share/any/account/auth.json', '.local/state/any/account/mcp-auth.json', 'AppData/Roaming/Any/auth.json', 'AppData/Roaming/Any/User/account/auth.json', 'AppData/Roaming/GitHub CLI/hosts.yml', 'Library/Application Support/Any/codex/home/auth.json',
    'user-credentials.csv', 'credentials.production.json', 'credentials.local.json', 'credentials.yml.enc', 'aws_credentials.old.csv', 'credentials.production', 'credentials.xlsx', 'credentials.md.json', 'credentials (1).json', 'credentials 복사본.json', 'credentials-production.json', 'credentials2.json', 'credentials.yml', 'credentials.txt', 'credentials.ini', 'credentials.env', 'credentials.py', 'credentials.json.bak', 'credentials.', 'my-credentials/any.png', 'data/engine-homes/codex-default/auth.json', '.env.example.local', '.env.example.', '.ENV.Production',
    'credentials', 'credentials.json', 'service-credentials.json', 'id_rsa', 'id_ed25519_sk', 'id_rsa.old', 'id_work', 'server.pem', 'server.key', 'store.jks',
    'Library/Keychains/any.db', 'login.keychain-db', 'copy.keychain', 'Default/Cookies', 'Default/Cookies-journal', 'Network/COOKIES', 'Default/Login Data', 'Default/Login Data-journal',
    'Default/Login Data For Account', 'profile/key4.db', 'profile/key4.db-wal', 'profile/logins.json', 'profile/cookies.sqlite', 'profile/cookies.sqlite-shm', 'Cookies.binarycookies']) {
    assert.equal(await verifyLocalFile(await put(name)), null, name)
  }
})

test('ordinary files with similar names are still accepted', async t => {
  const { put } = await folder(t)
  for (const name of ['notes.txt', 'environment.txt', 'cookies/recipe.txt', 'cookies.md', 'Web Data/sales.xlsx', 'Login Data/list.txt', 'Local State/notes.md', 'credentials.md', 'user-credentials.png', 'credentials.pdf', 'credentials.guide.md', 'credentials.md.bak', 'credentials-screen.png', 'credentials-provider.js', 'credentials (1).pdf', 'locales/ko/auth.json', 'auth.json', 'mcp-auth.json', '.work/shop/locales/ko/auth.json', 'share/any/auth.json', '.local/share/any/shop/locales/auth.json', '.local/share/any/account/notes.md', 'Roaming/any/auth.json', 'AppData/Roaming/Any/notes.docx', 'AppData/Roaming/Any/hosts.yml',
    '.env.example', '.env.local.sample', '.env.template', 'id_card.png', 'id_utils/readme.md', 'id_rsa.pub', 'keychains/list.txt', 'login data.txt', 'keyboard.json', 'package.json', 'config.json', 'app/hosts.yml', 'web-data.csv']) {
    const file = await put(name)
    assert.equal(await verifyLocalFile(file), file, name)
  }
})

test('a link or hard link to a protected file is refused under any name; other hard links are not', async t => {
  const { root, put } = await folder(t)
  const env = await put('.env'), key = await put('.ssh/id_any'), plain = await put('plain.txt')
  await fs.mkdir(path.join(root, 'deep/er'), { recursive: true })
  const at = name => path.join(root, name)
  await fs.symlink(env, at('alias.txt')); await fs.link(env, at('same-folder.txt')); await fs.link(env, at('deep/er/below.txt')); await fs.link(key, at('deep/key.txt')); await fs.link(plain, at('deep/plain.txt'))
  for (const name of ['alias.txt', 'same-folder.txt', 'deep/er/below.txt', 'deep/key.txt']) assert.equal(await verifyLocalFile(at(name)), null, name)
  assert.equal(await verifyLocalFile(at('deep/plain.txt')), at('deep/plain.txt'))
})

test('the resource broker keeps to the same list, for reading and for listing', async t => {
  const { root, put } = await folder(t), leased = path.join(root, 'leased')
  const env = await put('leased/.env')
  for (const name of ['a.txt', 'cookies/recipe.txt', 'Login Data', 'id_work', 'copy.keychain-db', '.kube/config', '.codex/auth.json', 'server.key', 'locales/auth.json', '.env.example', 'Web Data/sales.txt']) await put(`leased/${name}`)
  await put('leased/profile/Cookies'); await fs.link(env, path.join(leased, 'linked.txt'))
  const registry = openVpcSessionRegistry({ dataDir: path.join(root, 'data') })
  const session = registry.createSession({ vpcId: 'vpc:protected', label: 'Protected', agentProfileId: 'qa', computeAccount: 'acct:protected',
    lease: { allowTools: ['file_list', 'file_read'], allowPaths: [leased] } })
  const broker = createOwnerResourceBroker({ registry, persistReceipts: false })
  const run = (tool, name) => broker.executeFeed({ vpcId: session.vpcId, leaseRevision: session.leaseRevision, tool, params: { path: path.join(leased, name) } })
  for (const name of ['Login Data', 'id_work', 'copy.keychain-db', '.kube/config', '.codex/auth.json', 'server.key', 'profile/Cookies', 'linked.txt']) {
    const read = await run('file_read', name); assert.deepEqual([read.ok, read.code], [false, 'SENSITIVE_PATH_BLOCKED'], name)
  }
  for (const name of ['cookies/recipe.txt', 'locales/auth.json', '.env.example', 'Web Data/sales.txt']) assert.equal((await run('file_read', name)).ok, true, name)
  assert.deepEqual((await run('file_list', '')).data.entries.map(entry => entry.name).sort(), ['.codex', '.env.example', 'Web Data', 'a.txt', 'cookies', 'linked.txt', 'locales', 'profile'])
  assert.deepEqual((await run('file_list', 'profile')).data.entries, [])
  assert.deepEqual((await run('file_list', '.codex')).data.entries, [])
})

test('a .key file is a Keynote document only when its first bytes say so', async t => {
  const { root } = await folder(t), zip = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(60, 0xff)]), at = name => path.join(root, name)
  const put = async (name, bytes) => { await fs.mkdir(path.dirname(at(name)), { recursive: true }); await fs.writeFile(at(name), bytes); return at(name) }
  for (const name of ['발표.key', 'TALK.KEY', 'deep/talk.key']) { const file = await put(name, zip); assert.equal(await verifyLocalFile(file), file, name) }
  const pem = '-----BEGIN MADE UP-----\n'
  for (const [name, bytes] of [['server.key', pem], ['empty.key', ''], ['short.key', 'PK'], ['other.key', Buffer.from([0x50, 0x4b, 5, 6, 0, 0])],
    ['.ssh/talk.key', zip], ['.env.key', zip], ['credentials.key', zip], ['id_rsa.key', zip], ['server.pem.key', zip]]) assert.equal(await verifyLocalFile(await put(name, bytes)), null, name)
  const sealed = await put('sealed.key', zip); await fs.chmod(sealed, 0); if (process.getuid?.() !== 0) assert.equal(await verifyLocalFile(sealed), null, 'cannot be read')
  await put('folder.key/Index.zip', zip); assert.equal(await verifyLocalFile(at('folder.key')), null); assert.equal(await verifyLocalFile(at('folder.key/Index.zip')), null, 'a Keynote folder stays as it was')
  await fs.symlink(at('server.key'), at('alias.txt')); await fs.symlink(at('alias.txt'), at('alias.key')); assert.equal(await verifyLocalFile(at('alias.txt')), null); assert.equal(await verifyLocalFile(at('alias.key')), null)
  await fs.link(at('server.key'), at('linked.txt')); assert.equal(await verifyLocalFile(at('linked.txt')), null)
  // The capture looks at the bytes it read, not only at the check before it.
  const store = new ImmutableContextStore({ dataDir: at('context-data'), allowedRoots: [root] })
  const capture = file => store.capture('owner', 'room', { id: 'input', kind: 'file', label: 'x', sourceRef: { path: file }, captureScope: { type: 'file' } })
  assert.ok((await capture(at('발표.key'))).id)
  await assert.rejects(capture(at('server.key')), { code: 'SOURCE_UNAVAILABLE' })
})

test('auth.json next to composer.json is a sign-in; elsewhere in the same project it is not', async t => {
  const { put } = await folder(t)
  await put('shop/composer.json')
  assert.equal(await verifyLocalFile(await put('shop/auth.json')), null)
  const words = await put('shop/locales/ko/auth.json'); assert.equal(await verifyLocalFile(words), words)
})

test('a hard link to a protected file under an open name is still refused', async t => {
  const { root, put } = await folder(t)
  await fs.link(await put('.env'), path.join(root, '.env.example')); await fs.link(await put('credentials.json'), path.join(root, 'credentials.md'))
  await fs.symlink(await put('.codex/auth.json'), path.join(root, 'auth.json'))
  for (const name of ['.env.example', 'credentials.md', 'auth.json']) assert.equal(await verifyLocalFile(path.join(root, name)), null, name)
})
