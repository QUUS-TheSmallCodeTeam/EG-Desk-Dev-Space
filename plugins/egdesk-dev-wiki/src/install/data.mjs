import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import { assertPlainAncestors, openReadOnlyDatabase, storagePaths } from '../schema.mjs'
import { absolute, atomicFile, fileText, json, privateDir, readJson, stat } from './paths.mjs'
import { createHash } from 'node:crypto'

const profileId = /^[a-f0-9]{64}$/
export function bindingFor(env, requested) {
  if (!requested) return {}
  const { EGDESK_DEV_WIKI_ONTOLOGY_DIR: dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile } = env
  absolute(dir)
  if (!profileId.test(profile ?? '')) throw new Error('온톨로지 프로필 ID를 확인해 주세요.')
  return { EGDESK_DEV_WIKI_ONTOLOGY_DIR: dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }
}

function dataFiles(env, binding) {
  const { mainPath, indexPath, oldIndexPath, aclPath } = storagePaths(env)
  const files = [{ kind: 'wiki', path: mainPath }, { kind: 'index', path: stat(indexPath) ? indexPath : oldIndexPath }]
  if (stat(aclPath)) files.push({ kind: 'acl', path: aclPath })
  if (binding.EGDESK_DEV_WIKI_ONTOLOGY_DIR) {
    files.push({ kind: 'ontology', path: path.join(binding.EGDESK_DEV_WIKI_ONTOLOGY_DIR, binding.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE, 'ontology.sqlite') })
  }
  return files
}

async function snapshot(source, dest) {
  const db = openReadOnlyDatabase(source)
  try { await sqliteBackup(db, dest) } finally { db.close() }
  fs.chmodSync(dest, 0o600)
  const copy = new DatabaseSync(dest, { readOnly: true })
  try {
    if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('보관할 SQLite 자료를 확인할 수 없어요.')
  } finally { copy.close() }
}

async function createAt(dest, fill) {
  absolute(dest)
  assertPlainAncestors(path.dirname(dest))
  if (stat(dest)) throw new Error('새 폴더를 지정해 주세요. 기존 폴더는 덮어쓰지 않아요.')
  const stage = fs.mkdtempSync(path.join(path.dirname(dest), '.egdesk-data-'))
  try {
    const value = await fill(stage)
    if (stat(dest)) throw new Error('지정한 폴더가 그 사이에 생겼어요.')
    fs.renameSync(stage, dest)
    return value
  } finally { fs.rmSync(stage, { recursive: true, force: true }) }
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const bytes of fs.createReadStream(file, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })) hash.update(bytes)
  return hash.digest('hex')
}

export async function backupData(env, binding, dest) {
  const files = dataFiles(env, binding)
  const wanted = files.filter(item => item.kind !== 'index' || stat(item.path))
  const manifest = await createAt(dest, async stage => {
    const copied = []
    for (const item of wanted) {
      const file = path.join(stage, dataName(item.kind))
      if (item.kind === 'acl') atomicFile(file, fileText(item.path))
      else await snapshot(item.path, file)
      copied.push({ kind: item.kind, digest: await digest(file) })
    }
    const meta = { version: 1, agent: storagePaths(env).agentId, profile: binding.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE ?? null, files: copied }
    atomicFile(path.join(stage, 'backup.json'), json(meta))
    return meta
  })
  return { saved: dest, ...manifest }
}

const dataName = kind => kind === 'acl' ? 'acl-policy.json' : kind + '.sqlite'

export async function restoreData(env, source, dest, apply) {
  privateDir(absolute(source))
  const meta = readJson(path.join(source, 'backup.json'))
  if (meta?.version !== 1 || !Array.isArray(meta.files) || (meta.profile !== null && !profileId.test(meta.profile ?? '')))
    throw new Error('개발 위키 자료 보관본을 확인해 주세요.')
  const dataEnv = { ...env, EGDESK_DEV_WIKI_AGENT_ID: meta.agent, EGDESK_DATA_DIR: absolute(dest) }
  const root = storagePaths(dataEnv)
  const paths = { wiki: root.mainPath, index: root.indexPath, acl: root.aclPath,
    ...(meta.profile && { ontology: path.join(root.ontologyDir, meta.profile, 'ontology.sqlite') }) }
  const seen = new Set()
  for (const item of meta.files) {
    if (!Object.hasOwn(paths, item.kind) || seen.has(item.kind) || !profileId.test(item.digest))
      throw new Error('보관본의 자료 목록을 확인해 주세요.')
    seen.add(item.kind)
    const file = path.join(source, dataName(item.kind))
    if (await digest(file) !== item.digest) throw new Error('보관본의 내용이 바뀌었어요.')
  }
  if (!seen.has('wiki') || Boolean(meta.profile) !== seen.has('ontology')) throw new Error('보관본에서 원본 자료를 찾을 수 없어요.')
  if (apply) await createAt(dest, async stage => {
    for (const { kind } of meta.files) {
      const target = path.join(stage, path.relative(dest, paths[kind]))
      privateDir(path.dirname(target), { create: true })
      const saved = path.join(source, dataName(kind))
      if (kind === 'acl') atomicFile(target, fileText(saved))
      else await snapshot(saved, target)
    }
  })
  return { restored: apply, dataDir: dest, agent: root.agentId, profile: meta.profile,
    ...(meta.profile && { ontologyDir: root.ontologyDir }), files: [...seen] }
}
