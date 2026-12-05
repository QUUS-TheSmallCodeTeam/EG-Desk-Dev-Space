// Materialize BOTH sides by git show, not from a branch or live working tree.
// Reuse the existing deterministic decision/engine/store probe without changing its round-m baseline.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = fileURLToPath(new URL('../../..', import.meta.url)),
  app = 'apps/firefox-ui-demo/'
const base = 'ba0d779a',
  lane = process.env.EGDESK_DREAM_TEST_COMMIT || '01cbb5af92f9'
function show(ref, file) {
  assert.match(ref, /^[0-9a-f]{8,40}$/)
  return execGitSyncCached(['show', `${ref}:${app}${file}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 20_000_000,
  })
}
async function probe(ref, dir) {
  const loaded = new Set()
  function copy(file) {
    if (loaded.has(file)) return
    loaded.add(file)
    const src = show(ref, file)
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), src)
    if (file.endsWith('.mjs'))
      for (const m of src.matchAll(
        /(?:from\s+|import\()['"](\.\/[^'"]+\.mjs)['"]/g,
      ))
        copy(path.posix.join(path.posix.dirname(file), m[1]))
  }
  for (const file of [
    'helper/egdesk-membrain-ontology.mjs',
    'helper/egdesk-ontology-store.mjs',
    'overlay/resources/ontology/graph.json',
  ])
    copy(file)
  const script = show(base, 'scripts/egdesk-round-m-off-path.test.mjs')
  const a = script.indexOf('const load ='),
    b = script.indexOf('let sides = null')
  assert.ok(a >= 0 && b > a)
  const src = script.slice(a, b).split('\ntest(')[0].split('\nfor (const ')[0]
  const mod = path.join(dir, 'probe.mjs')
  fs.writeFileSync(
    mod,
    `import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';const TMP_ROOT=${JSON.stringify(os.tmpdir())};\n` +
      src +
      `\nexport async function outputs(){const mod=await load(${JSON.stringify(dir)}),out=[];for(const m of MESSAGES)out.push(await runSide(mod,L_ON,m,1));return JSON.stringify(out)}`,
  )
  return (await import(pathToFileURL(mod))).outputs()
}
test('legacy decision requests, proposals, engine prompts, job results and graph match fixed base/lane bytes', async (t) => {
  // The integration suite checks fixed Git objects; the process-free gate cannot spawn git.
  try { show(lane, 'helper/egdesk-membrain-ontology.mjs') } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Git subprocess prohibited by the process-free gate')
    throw error
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dream-off-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const a = await probe(base, path.join(dir, 'a')),
    b = await probe(lane, path.join(dir, 'b'))
  assert.ok(JSON.parse(a).length >= 10)
  assert.equal(b, a)
})

test('DREAM off matches the e3949191 world and wire bytes for the thought-item implementation',async t=>{
  const ref=process.env.EGDESK_THOUGHT_TEST_COMMIT || 'a02b8dab432d6ded81595f7973b5b28bcd1c410d';
  try { show(ref,'helper/egdesk-membrain-dream-schema.mjs') } catch(error){if(error.code==='EGUARD')return t.skip('Git unavailable');throw error}
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'thought-off-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=await probe('e3949191',path.join(dir,'baseline')),after=await probe(ref,path.join(dir,'candidate'));assert.ok(JSON.parse(before).length>=10);assert.equal(after,before)
})

test('DREAM off preserves fixed 67a71d9d records and engine/decision bytes',async t=>{
  const ref=process.env.EGDESK_STANCE_TEST_COMMIT || 'a4f766bbf97d074ae4ec31662d7cff05b859166f';
  try { show(ref,'helper/egdesk-membrain-dream-schema.mjs') } catch(error){if(error.code==='EGUARD')return t.skip('Git unavailable');throw error}
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stance-off-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=await probe('67a71d9d',path.join(dir,'baseline')),after=await probe(ref,path.join(dir,'candidate'));assert.ok(JSON.parse(before).length>=10);assert.equal(after,before)
})

test('DREAM off matches pinned e9118413 records and wire bytes for the active candidate',async t=>{
  const ref=process.env.EGDESK_SCOPE_TEST_COMMIT || '2030e0f5dcce10a40a5b459fad7ec1389d1dde37';
  try { show(ref,'helper/egdesk-membrain-dream-schema.mjs') } catch(error){if(error.code==='EGUARD')return t.skip('Git unavailable');throw error}
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scope-off-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=await probe('e9118413',path.join(dir,'baseline')),after=await probe(ref,path.join(dir,'candidate'));assert.ok(JSON.parse(before).length>=10);assert.equal(after,before)
})

test('DREAM off preserves b9e6ac62 wire bytes and records for independent source times', async t => {
  const ref = process.env.EGDESK_SOURCE_TIMES_TEST_COMMIT || '98836a1c5143de1d3dbe6e0140152caf7d81155c'
  try { show(ref, 'helper/egdesk-membrain-dream-schema.mjs') } catch (error) { if (error.code === 'EGUARD') return t.skip('Git unavailable'); throw error }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-times-off-'))
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}))
  const before = await probe('b9e6ac62',path.join(dir,'baseline')), after = await probe(ref,path.join(dir,'candidate'))
  assert.ok(JSON.parse(before).length >= 10); assert.equal(after,before)
})
