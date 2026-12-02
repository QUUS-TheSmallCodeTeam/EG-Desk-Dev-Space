// Isolated live QA. T points to a session tmp containing egdesk-qa and sim-place/iso.
// FLOW_FLAGS="EGDESK_...=on ..." passes additional feature flags to the isolated app.
// FLOW_SETTLE=1 waits up to 5 minutes for 60 seconds of world-store quiet after the segment.
// FLOW_TURN_QUIET_MS sets the per-turn quiet window even when the graph has not changed.
// Usage: node membrain-flow-replay.mjs /outside/segments.json /outside/new-results
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 240000,
    ...opts,
  }).trim();
export function diff(a, b) {
  const out = {};
  for (const [k, rows] of Object.entries(b)) {
    const before = a[k] || {};
    out[k] = { added: [], changed: [], removed: [] };
    for (const [id, v] of Object.entries(rows)) {
      if (!(id in before)) out[k].added.push(v);
      else if (JSON.stringify(v) !== JSON.stringify(before[id]))
        out[k].changed.push({ before: before[id], after: v });
    }
    for (const id of Object.keys(before))
      if (!(id in rows)) out[k].removed.push(before[id]);
  }
  return out;
}
export function mask(s) {
  return s
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      "[가림]",
    )
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[가림]")
    .replace(
      /\b(?:sk-[\w-]{12,}|AIza[\w-]{20,}|gh[pousr]_[\w-]+|Bearer\s+[\w.=-]+)\b/gi,
      "[가림]",
    )
    .replace(
      /((?:password|api[_-]?key|access[_-]?token|비밀번호)\s*[:=]\s*)[^\s,;"}]+/gi,
      "$1[가림]",
    );
}
const py = `import sys,json,sqlite3,pathlib
p=list(pathlib.Path(sys.argv[1]).glob('*/ontology.sqlite'))
assert len(p)==1,'expected one isolated world'
c=sqlite3.connect(p[0].resolve().as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;c.execute('begin');o={}
for t in ('concepts','edges','snapshots','occurrences','reference_edges'):
 o[t]={}
 for row in c.execute('select * from ontology_'+t+' order by position'):
  d=dict(row);d['payload_json']=json.loads(d['payload_json']);o[t][row[0]]=d
v=json.loads(c.execute('select envelope_json from ontology_meta').fetchone()[0]).get('membrainLog',[]);o['log']={x.get('changeId',str(i)):x for i,x in enumerate(v)}
with open(sys.argv[2],'w',encoding='utf8') as f: json.dump(o,f,ensure_ascii=False,separators=(',',':'))
c.close()`;
// No graph bytes ever travel through a subprocess stdout pipe. A failed write
// is never parsed, and the private scratch file is unlinked on all paths.
export function readWorld(profiles, scratch) {
  const dir = fs.mkdtempSync(path.join(scratch, ".world-"));
  const file = path.join(dir, "store.json");
  try {
    execFileSync("python3", ["-c", py, profiles, file], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 30000,
    });
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
// Match a user submission and its subsequent assistant by request/run in the
// isolated chat DB, not by row count. Late answers cannot satisfy a later turn.
export function chatRun(db, text, since) {
  const r = db
    .prepare(
      "select q.local_conversation_id room,q.request_id req,q.status requestStatus, r.run_id runId,json_extract(r.public_json,'$.conversationId') threadId,json_extract(r.public_json,'$.status') runStatus,json_extract(r.public_json,'$.error') error, m.last_seq userSeq from requests q join messages m on m.local_conversation_id=q.local_conversation_id and m.local_message_id=q.local_message_id left join runs r on r.local_conversation_id=q.local_conversation_id and r.request_id=q.request_id where q.accepted_at>=? and json_extract(m.public_json,'$.text')=? order by q.accepted_at desc,r.last_seq desc limit 1",
    )
    .get(since, text);
  return r || { requestStatus: "not_found", runStatus: null, runId: null };
}

// Optional monitoring is restricted to the exact engine thread AND turn.
export function capacityCount(db, cr, since) {
  if (!db || !cr.threadId || !cr.runId) return 0;
  return db
    .prepare(
      "select count(*) n from logs where thread_id=? and ts>=? and target='codex_core::responses_retry' and instr(feedback_log_body,?)>0 and instr(lower(feedback_log_body),'selected model is at capacity')>0",
    )
    .get(cr.threadId, Math.floor(since / 1000), cr.runId).n;
}
export function extendWaitMs(n) {
  return n > 0 ? 600000 : 240000;
}
async function main() {
  process.umask(0o077);
  const T = fs.realpathSync(process.env.T),
    iso = path.join(T, "sim-place/iso"),
    Q = path.join(T, "egdesk-qa"),
    node = process.execPath,
    app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
    repo = run("git", ["-C", app, "rev-parse", "--show-toplevel"]);
  const [input, output] = process.argv.slice(2);
  const inside = (p) => p === repo || p.startsWith(repo + path.sep);
  const dest = path.join(
    fs.realpathSync(path.dirname(path.resolve(output))),
    path.basename(output),
  );
  if (inside(fs.realpathSync(input)) || inside(dest))
    throw Error("external private paths required");
  const deadline = Date.now() + 110 * 60 * 1000;
  const flags = (process.env.FLOW_FLAGS || "").trim();
  if (
    flags &&
    !flags
      .split(/\s+/)
      .every((x) => /^EGDESK_[A-Z0-9_]+=[A-Za-z0-9_-]+$/.test(x))
  )
    throw Error("expected EGDESK feature flags");
  const quietMs = Number(process.env.FLOW_TURN_QUIET_MS || 60000);
  if (!Number.isFinite(quietMs) || quietMs < 2000 || quietMs > 60000)
    throw Error("invalid per-turn quiet window");
  const segs = JSON.parse(fs.readFileSync(input));
  fs.mkdirSync(dest, { recursive: false });
  const log = path.join(iso, "bridge.log"),
    store = () => readWorld(path.join(iso, "data/ontology/profiles"), dest);
  const save = (f, v) =>
    fs.writeFileSync(
      path.join(dest, f),
      JSON.stringify(v, (k, v) => (typeof v === "string" ? mask(v) : v), 2),
    );
  const dom = (s) => {
    const v = run(node, [path.join(Q, "mn.mjs"), "exec", s, "120000"]);
    if (v.startsWith('{"error":')) throw Error("DOM call failed");
    return v;
  };
  const human = (...args) =>
    run(node, ["human.mjs", ...args], { cwd: path.join(Q, "human") });
  const card = 'document.querySelector(".egd-chat-card")';
  const state = () =>
    JSON.parse(
      dom(
        `const c=${card}, a=[...c.querySelectorAll('.egd-codex-message-row-assistant')];return {n:a.length,u:c.querySelectorAll('.egd-codex-message-row-user').length,last:a.at(-1)?.innerText||'',runId:a.at(-1)?.dataset?.runId||null,receipt:a.at(-1)?.querySelector('[data-testid=chat-membrain-receipt]')?.innerText||'',busy:[...c.querySelectorAll('button')].some(b=>/^(중지|이 업무 중지|응답 중지|Stop generating)$/.test(b.getAttribute('aria-label')||''))}`,
      ),
    );
  const engineLogs = process.env.FLOW_ENGINE_LOG_DB
    ? new DatabaseSync(fs.realpathSync(process.env.FLOW_ENGINE_LOG_DB), {
        readOnly: true,
      })
    : null;
  const ledger = process.env.FLOW_THREAD_LEDGER
    ? path.resolve(process.env.FLOW_THREAD_LEDGER)
    : null;
  if (ledger && !ledger.startsWith(path.join(T, "r-flow") + path.sep))
    throw Error("external private ledger required");
  if (ledger && !fs.existsSync(ledger))
    fs.writeFileSync(
      ledger,
      "at_utc\tsegment\tturn\tlocal_room\tthread_id\trun_id\trequest_id\n",
      { mode: 0o600 },
    );
  let capacityStreak = 0,
    capacityStop = false;
  const noNewAfter = process.env.FLOW_NO_NEW_AFTER
    ? Date.parse(process.env.FLOW_NO_NEW_AFTER)
    : Infinity;
  if (Number.isNaN(noNewAfter)) throw Error("invalid no-new-work deadline");
  for (const seg of segs) {
    if (capacityStop || Date.now() >= noNewAfter) break;
    if (
      !/^[a-z0-9_-]+$/.test(seg.id) ||
      /keystone/i.test((seg.file || "") + (seg.cwd || ""))
    )
      throw Error("invalid segment");
    if (Date.now() >= deadline || fs.existsSync(path.join(T, "r-flow/STOP")))
      break;
    const name = "flow-" + seg.id + "-" + Date.now();
    run("bash", [path.join(T, "iso-restart-m.sh"), name, "reset"], {
      env: {
        ...process.env,
        EXTRA: [
          fs.readFileSync(path.join(T, "user60.env"), "utf8").trim(),
          "EGDESK_MEMBRAIN_PLAN_NO_PARTS=on EGDESK_MEMBRAIN_FAIL_LINE=on EGDESK_TALK_JUDGMENT_LOG=on EGDESK_MEMORY_FLOW_BY_TALK=on EGDESK_MEMORY_SHOW_BY_TALK=on",
          process.env.FLOW_FLAGS || "",
        ].join(" "),
      },
    });
    await wait(38000);
    const pids = run("lsof", ["-nP", "-t", "-iTCP:2828", "-sTCP:LISTEN"]).split(
      /\s+/,
    );
    if (
      pids.length !== 1 ||
      !run("ps", ["-p", pids[0], "-o", "command="]).includes(
        "-profile " + iso + "/profile",
      )
    )
      throw Error("wrong Firefox");
    run(
      "bash",
      [
        path.join(app, "scripts/real-window-qa/new-dm-grant.sh"),
        "egd-browser-card-1",
        "Codex",
      ],
      { env: { ...process.env, NODE: node, EGDESK_QA_OUT: dest } },
    );
    let st = state();
    if (
      st.u ||
      st.n ||
      dom(`return !!${card}?.querySelector('textarea')`) !== "true"
    )
      throw Error("DM not fresh");
    const chatDir = path.join(iso, "data/chat");
    const names = fs
      .readdirSync(chatDir)
      .filter((n) => /^chat-.*\.sqlite$/.test(n));
    if (names.length !== 1) throw Error("expected one isolated chat DB");
    const chat = new DatabaseSync(path.join(chatDir, names[0]), {
      readOnly: true,
    });
    chat.exec("PRAGMA busy_timeout=1000");
    const summary = [];
    const seed = store();
    if (
      !seed.snapshots["company-server@present"] ||
      seed.snapshots["company-server@future"]?.status !== "planned" ||
      Object.keys(seed.snapshots).length !== 2 ||
      Object.values(seed.log).some((e) => e.kind !== "place_topics")
    )
      throw Error("seed not reset");
    save(seg.id + "-seed.json", seed);
    for (const [j, turn] of seg.turns.entries()) {
      if (capacityStop || Date.now() >= noNewAfter) break;
      if (Date.now() >= deadline || fs.existsSync(path.join(T, "r-flow/STOP")))
        break;
      const start = Date.now(),
        offset = fs.statSync(log).size,
        before = store(),
        text = mask(turn.text);
      if (
        dom(
          `const t=${card}.querySelector('textarea');t.focus();return document.activeElement===t && t.value===''`,
        ) !== "true"
      )
        throw Error("focus failed");
      for (const [i, line] of text.split("\n").entries()) {
        if (i) human("combo", "Shift+Enter");
        if (line) human("typeslow", line, "--exact");
      }
      if (
        dom(
          `return JSON.stringify(${card}.querySelector('textarea').value)`,
        ) !== JSON.stringify(text)
      )
        throw Error("typed text mismatch");
      const submitted = Date.now();
      human("key", "Enter");
      let ans = null,
        since = 0,
        old = "";
      let cap = 0,
        registered = false;
      const observe = (cr) => {
        if (ledger && !registered && cr.threadId && cr.runId) {
          fs.appendFileSync(
            ledger,
            [
              new Date(submitted).toISOString(),
              seg.id,
              j + 1,
              cr.room,
              cr.threadId,
              cr.runId,
              cr.req,
            ].join("\t") + "\n",
          );
          registered = true;
        }
        cap = Math.max(cap, capacityCount(engineLogs, cr, submitted));
      };
      while (
        Date.now() - submitted < extendWaitMs(cap) &&
        Date.now() < deadline
      ) {
        let s = state();
        const cr = chatRun(chat, text, submitted - 1000);
        observe(cr);
        if (cr.runId && s.runId === cr.runId && s.last && !s.busy) {
          if (s.last !== old) {
            old = s.last;
            since = Date.now();
          } else if (Date.now() - since >= 3000) {
            ans = s;
            break;
          }
        }
        await wait(1500);
      }
      const answered = Date.now();
      let after = store(),
        last = JSON.stringify(after),
        quiet = Date.now();
      while (ans && Date.now() - answered < 60000) {
        await wait(2000);
        after = store();
        const cur = JSON.stringify(after);
        if (cur !== last) {
          last = cur;
          quiet = Date.now();
        }
        if (Date.now() - quiet >= quietMs) break;
      }
      const end = Date.now(),
        size = fs.statSync(log).size;
      const fd = fs.openSync(log, "r"),
        buf = Buffer.alloc(Math.max(0, size - offset));
      fs.readSync(fd, buf, 0, buf.length, offset);
      fs.closeSync(fd);
      const decision = mask(buf.toString())
        .split("\n")
        .filter((s) =>
          /\[qa-|\[membrain|decision.call|rate.limit|429/i.test(s),
        );
      const observedRun = chatRun(chat, text, submitted - 1000);
      observe(observedRun);
      capacityStreak = cap ? capacityStreak + 1 : 0;
      const d = diff(before, after),
        row = {
          id: seg.id,
          turn: j + 1,
          line: turn.line,
          cut: turn.cut,
          text,
          start,
          submitted,
          answered: ans ? answered : null,
          runId: observedRun.runId,
          chatRun: observedRun,
          capacityWarningCount: cap,
          capacityStreak,
          answerLimitSeconds: extendWaitMs(cap) / 1000,
          bridgeTail: ans
            ? undefined
            : mask(buf.toString())
                .split("\n")
                .filter(Boolean)
                .slice(-16)
                .map((s) => s.slice(-450)),
          end,
          seconds: (end - start) / 1000,
          answer: ans?.last,
          receipt: ans ? state().receipt : null,
          decision,
          logByteRange: [offset, size],
          diff: d,
          status: ans ? "answered" : "no_answer",
        };
      fs.appendFileSync(
        path.join(dest, seg.id + ".jsonl"),
        JSON.stringify(row, (k, v) => (typeof v === "string" ? mask(v) : v)) +
          "\n",
      );
      summary.push({
        turn: j + 1,
        seconds: row.seconds,
        status: row.status,
        changes: Object.fromEntries(
          Object.entries(d).map(([k, v]) => [
            k,
            Object.values(v).reduce((a, x) => a + x.length, 0),
          ]),
        ),
      });
      save(seg.id + "-summary.json", summary);
      console.log(seg.id, j + 1, row.seconds, row.status);
      // A timeout is data. Continue the same conversation without cancelling its run.
      if (capacityStreak >= 3) {
        capacityStop = true;
        save("capacity-stop.json", {
          seg: seg.id,
          turn: j + 1,
          runId: observedRun.runId,
          capacityStreak,
        });
        console.log("capacity_stop", seg.id, j + 1);
        break;
      }
      st = state();
      await wait(5000);
    }
    chat.close();
    let final = store(),
      quietSince = Date.now(),
      settleStart = quietSince;
    const settle = process.env.FLOW_SETTLE === "1";
    while (
      settle &&
      Date.now() - quietSince < 60000 &&
      Date.now() - settleStart < 300000
    ) {
      await wait(2000);
      const v = store();
      if (JSON.stringify(v) !== JSON.stringify(final)) quietSince = Date.now();
      final = v;
    }
    save(seg.id + "-final.json", {
      at: Date.now(),
      quietMs: Date.now() - quietSince,
      settled: settle ? Date.now() - quietSince >= 60000 : null,
      world: final,
    });
  }
  engineLogs?.close();
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((e) => {
    console.error(mask(String(e.message)).split("\n")[0]);
    process.exitCode = 1;
  });
