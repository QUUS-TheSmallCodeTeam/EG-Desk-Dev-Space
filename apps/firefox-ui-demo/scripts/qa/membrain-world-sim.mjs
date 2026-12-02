import { parseArgs as parse } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readFile, open } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const corpusFile = fileURLToPath(new URL('./membrain-world-corpus.json', import.meta.url));
const base = 'http://127.0.0.1:39228';
const transitions = '/ontology/transitions/';
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const help = `node membrain-world-sim.mjs --binding FILE --conversation NATIVE_ID [--real] [--client-thread LOCAL_ID] [--only A1,B1] [--corpus FILE] [--delay-ms N] [--runs N] [--out NEW.jsonl]
node membrain-world-sim.mjs --compare a.jsonl,b.jsonl,c.jsonl
기본값: 합성 턴(결정 진단), 1회, membrain-world-result.jsonl. --real은 실제 채팅을 보냅니다. 실행 간 초기화 없음.`;
export function parseArgs(args) {
  const options = Object.fromEntries(['binding','conversation','client-thread','only','runs','delay-ms','corpus','out','compare'].map(k => [k,{type:'string'}]));
  const { values: o } = parse({ args, options:{...options, real:{type:'boolean'}, help:{type:'boolean'}} });
  if (o.help) return o;
  if (o.compare) return { compare:o.compare.split(',') };
  if (!o.binding || !o.conversation?.trim()) throw Error(help);
  const runs = Number(o.runs ?? 1);
  if (!Number.isSafeInteger(runs) || runs < 1) throw Error('runs must be a positive integer');
  const delayMs = Number(o['delay-ms'] ?? 0);
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 2147483647) throw Error('delay-ms must be an integer between 0 and 2147483647');
  return { ...o, runs, delayMs, corpus:o.corpus ?? corpusFile, out:o.out ?? 'membrain-world-result.jsonl', only:o.only?.split(',') };
}
export function bridge(binding, fetcher = fetch) {
  if (binding?.version !== 1 || !binding.profileId || !binding.token) throw Error('invalid binding');
  return async (url, body) => {
    const headers = url.startsWith('/ontology/') ? {'X-EGDesk-Ontology-Profile':binding.profileId,'X-EGDesk-Ontology-Token':binding.token} : {};
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetcher(base + url, { method:body ? 'POST' : 'GET', headers, body:body && JSON.stringify(body), cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(180000) });
    if (!res.ok) throw Error(`HTTP ${res.status}: ${(await res.json().catch(() => ({}))).code || 'bridge_error'}`);
    return res.json();
  };
}
async function realTurn(row, call, wait, local) {
  const conversationId = row.conversationId, state = '/chat/state?conversationId=' + encodeURIComponent(conversationId);
  const clientThreadId = local || (await call(state)).runs?.findLast(r => r.conversationId === conversationId && r.clientThreadId)?.clientThreadId;
  if (!clientThreadId) throw Error('specify --client-thread for this existing conversation');
  const accepted = await call('/chat/send', {message:row.text, requestId:randomUUID(), clientThreadId, conversationId, engineId:'codex', profileEnabled:false});
  if (!accepted.accepted || accepted.inRun || accepted.conversationId !== conversationId || !accepted.runId || !accepted.answerId) throw Error('chat did not accept a distinct turn in the requested conversation');
  const { runId, answerId } = accepted;
  Object.assign(row,{runId,answerId});
  for (let i=0; i<150; i++) {
    const run = (await call(state)).runs?.find(r => r.runId === runId && r.answerId === answerId && r.conversationId === conversationId);
    if (run?.status === 'completed') return;
    if (['failed','interrupted','cancelled'].includes(run?.status)) throw Error('chat_' + run.status);
    await wait(2000);
  }
  throw Error('chat_timeout');
}
async function enrich(row, call) {
  const data = await call(transitions + 'receipts?conversationId=' + encodeURIComponent(row.conversationId));
  const receipt = data.receipts.find(r => (row.changeId && r.changeId === row.changeId) || r.answerId === row.answerId);
  if (!receipt) { row.lookupError = 'receipt_not_found'; return; }
  row.receiptText ||= receipt.text;
  row.receiptDetail ||= receipt.detail ?? null;
  row.targetId = receipt.target?.conceptId ?? null;
  row.snapshotId = receipt.target?.snapshotId ?? null;
  if (row.targetId || row.snapshotId) {
    const graph = await call('/ontology/graph');
    const snap = graph.snapshots?.find(s => row.snapshotId && s.snapshotId === row.snapshotId);
    row.targetId ||= snap?.subjectId ?? null;
    row.targetName = graph.nodes?.find(n => n.id === row.targetId)?.label ?? row.targetName ?? snap?.label ?? null;
  }
}
export async function sentence(entry, opts, call, wait = sleep) {
  const start = Date.now(), conversationId = opts.conversation;
  const row = {...entry, run:opts.run, mode:opts.real ? 'real' : 'synthetic', conversationId, runId:null, answerId:null, proposeStatus:null, status:'failed', outcome:'failed', kind:null, statement:null, targetId:null, targetName:null, receiptText:null, jobId:null, reason:null, reasonDetail:null};
  try {
    if (opts.real) await realTurn(row,call,wait,opts['client-thread']);
    else Object.assign(row,{runId:randomUUID(),answerId:randomUUID()});
    const p = await call(transitions+'propose',{message:entry.text,turn:{conversationId,runId:row.runId,answerId:row.answerId}});
    Object.assign(row,{status:p.status,proposeStatus:p.status,kind:p.kind ?? p.receipt?.kind?.value ?? null, statement:p.receipt?.statement?.value ?? null, decisionKind:p.receipt?.kind?.value ?? null, decisionReceipt:p.receipt ?? null, reason:p.reason ?? null, receiptText:p.receiptText ?? null, targetName:p.title ?? null, changeId:p.changeId ?? null});
    if (p.auto) {
      if (!p.jobId) throw Error('missing_job_id');
      row.jobId = p.jobId;
      for (let i=0; i<200; i++) {
        await wait(600);
        const j = await call(transitions+'jobs/'+encodeURIComponent(p.jobId));
        if (!['done','failed'].includes(j.status)) continue;
        Object.assign(row,{status:j.status,kind:j.kind ?? row.kind,receiptText:j.receiptText ?? row.receiptText,receiptDetail:j.receiptDetail ?? null,reason:j.reason ?? null,reasonDetail:j.reasonDetail ?? null, changeId:j.changeId ?? null,outcome:j.status === 'done' ? 'recorded' : 'failed'});
        break;
      }
      if (!['done','failed'].includes(row.status)) throw Error('job_timeout');
    } else if (['reverted','applied'].includes(p.status)) row.outcome = 'recorded'; // Includes a recorded reversal or replay, not necessarily a new write.
    else if (p.status === 'uncertain' || p.status === 'proposal') row.outcome = 'uncertain'; // Manual proposal is pending, not written.
    else if (p.status === 'none') row.outcome = 'none';
    if (row.outcome === 'recorded') try { await enrich(row,call); } catch (e) { row.lookupError = e.message; }
  } catch (e) { row.status = 'failed'; row.reason = e.message; }
  return {...row,ms:Date.now()-start};
}
export function summary(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.category)) by.set(r.category,{category:r.category,recorded:0,uncertain:0,none:0,failed:0});
    by.get(r.category)[r.outcome]++;
  }
  return [...by.values()];
}
export function compare(groups) {
  const ids = [...new Set(groups.flatMap(g => g.rows.map(r => r.id)))];
  return ids.map(id => {
    const result = {id}; const keys = groups.map(g => {
      const r = g.rows.find(r => r.id === id);
      const key = r ? [r.proposeStatus,r.statement,r.decisionKind,r.kind,r.outcome,r.status,r.targetName,r.reason,r.reasonDetail].map(x=>x ?? '').join('|') : null;
      result[g.name] = key ?? '(누락)'; return key;
    });
    return {...result,match:keys.includes(null) ? '누락' : new Set(keys).size === 1 ? '같음' : '다름'};
  });
}
function byRun(rows,label) { return [...new Set(rows.map(r=>r.run))].map(run=>({name:`${label}:${run}`,rows:rows.filter(r=>r.run===run)})); }
export function entriesOf(corpus) {
  const entries = Array.isArray(corpus) ? corpus : corpus?.entries;
  if (!Array.isArray(entries)) throw Error('expected corpus array or object with entries');
  return entries;
}
export async function* paced(entries, runs, delayMs, wait = sleep) {
  let first = true;
  for (let run=1; run<=runs; run++) for (const entry of entries) {
    if (!first && delayMs) await wait(delayMs);
    first = false;
    yield {run, entry};
  }
}
async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) return console.log(help);
  if (o.compare) {
    const groups = [];
    for (const [i,file] of o.compare.entries()) {
      const rows = (await readFile(file,'utf8')).split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
      if (!rows.length) throw Error(`empty: ${file}`);
      groups.push(...byRun(rows,String(i+1))); console.log(`${i+1}: ${file}`); console.table(summary(rows));
    }
    return console.table(compare(groups));
  }
  const call = bridge(await json(o.binding)), corpus = entriesOf(await json(o.corpus));
  if (o.only?.some(id=>!corpus.some(r=>r.id===id))) throw Error('unknown --only id');
  const selected = corpus.filter(r=>!o.only || o.only.includes(r.id)), rows=[];
  const file = await open(o.out,'wx',0o600);
  console.error(`mode=${o.real ? 'real (sends chat)' : 'synthetic (no real engine draft)'}; no reset between runs; ${o.out}`);
  try {
    for await (const {run,entry} of paced(selected,o.runs,o.delayMs)) {
      const r = await sentence(entry,{...o,run},call);
      await file.writeFile(JSON.stringify(r)+'\n'); rows.push(r);
      console.error(`${run}/${entry.id}: ${r.proposeStatus ?? 'chat'} -> ${r.status} ${r.reason ?? ''} (${r.ms} ms)`);
      if (o.real && !r.proposeStatus && r.status === 'failed') throw Error('Real turn not confirmed; stopping to avoid overlapping turns.');
    }
  } finally { await file.close(); console.table(summary(rows)); if (o.runs>1) console.table(compare(byRun(rows,'run'))); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().catch(e=>{console.error(e.message);process.exitCode=1;});
