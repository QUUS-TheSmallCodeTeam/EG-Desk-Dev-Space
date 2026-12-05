import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import * as flowMapModule from '../overlay/resources/EGDeskMemoryFlow.sys.mjs'
const rel='overlay/JS/eg-desk-surface.uc.js'
const src=fs.readFileSync(new URL('../'+rel,import.meta.url),'utf8')
test('off identity outside the flow section and guarded hooks (pinned lane vs base)',t=>{
 const git=(rev,file)=>{try{return execGitSyncCached(['show',`${rev}:apps/firefox-ui-demo/${file}`],{encoding:'utf8',maxBuffer:32*1024*1024,stdio:['ignore','pipe','ignore']})}catch{return null}}
 for(const file of [rel,'helper/codex-bridge-server.mjs']){
  const base=git('948bcf63',file),head=git('2cea93f2',file);if(!base||!head)return t.skip('lane or base absent')
  const clean=file===rel?head.replace(/^  \/\/ EGD-DESIGN-V9-FLOWMAP-JS-BEGIN[^]*?^  \/\/ EGD-DESIGN-V9-FLOWMAP-JS-END\n\n/m,'').replace(/^.*\/\/ FLOWMAP\n/gm,''):head.replace(/^const memoryFlowOn[^]*?^  : null\n/m,'').replace(/^.*(?:memoryFlowTalk|createMemoryFlowTalk).*\n/gm,'');assert.ok(clean===base,file)
 }
})
test('surface adapter adds ordinary shapes to the layer, reveals once; undo leaves previous content and camera alone',()=>{
 const body=src.match(/  function flowMapApply\([^]*?\n  }/)[0];const existing={},layer=new Set([existing]),cam=[],writes=[];
 const d={flowMapModule,persistentEntityGeometry:()=>({x:0,y:0,width:100,height:100}),document:{querySelectorAll:()=>[existing],getElementById:()=>({appendChild:n=>layer.add(n)})},MemoByTalk:{memoViewSpot:()=>({x:110,y:20})},SurfaceState:{pairedRevealCamera:()=>({zoom:1})},safeViewportWorldRect:()=>({}),safeViewportRect:()=>({}),state:{setCanvasViewportTarget:x=>cam.push(x),activeEntityId:'existing'},markAgendaDirty:x=>writes.push(x),updateCanvasShapeGeometry:()=>{},createCanvasShape:type=>{const n={type,style:{},isConnected:true,querySelector:()=>({}),remove:()=>layer.delete(n)};return n}}
 const apply=new Function(...Object.keys(d),body+';return flowMapApply')(...Object.values(d));const undo=apply({title:'서버',snapshots:[{time:'present',title:'서버',parts:[{title:'CPU',layer:'physical'}]}],facts:[{id:'a',text:'8GB',next:'b'},{id:'b',text:'16GB'}]},existing);assert.equal(layer.size,7);assert.equal(cam.length,1);undo();assert.deepEqual([...layer],[existing]);assert.equal(cam.length,1);assert.deepEqual(writes,['create-shape','delete-shape'])
})
