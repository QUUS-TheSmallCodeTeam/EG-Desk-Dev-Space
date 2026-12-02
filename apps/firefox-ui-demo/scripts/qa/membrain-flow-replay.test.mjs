import test from "node:test";
import assert from "node:assert/strict";
import { diff, mask } from "./membrain-flow-replay.mjs";
test("stub store delta preserves boundaries and deletion", () => {
  const d = diff(
    { facts: { a: { time: "future" }, b: { x: 0 } } },
    { facts: { a: { time: "present" }, c: { subject: "fixture" } } },
  );
  assert.deepEqual(d.facts, {
    added: [{ subject: "fixture" }],
    changed: [{ before: { time: "future" }, after: { time: "present" } }],
    removed: [{ x: 0 }],
  });
});
test("redacts credentials", () =>
  assert.equal(
    mask(["api_key=fake alice", "example.invalid"].join("@")),
    "api_key=[가림] [가림]",
  ));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readWorld, chatRun } from "./membrain-flow-replay.mjs";
test("large SQLite snapshot uses private scratch and cleans on success and failure", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flow-stub-"));
  try {
    const profiles = path.join(root, "profiles"),
      sub = path.join(profiles, "stub");
    fs.mkdirSync(sub, { recursive: true });
    const db = new DatabaseSync(path.join(sub, "ontology.sqlite"));
    for (const t of [
      "concepts",
      "edges",
      "snapshots",
      "occurrences",
      "reference_edges",
    ])
      db.exec(
        `create table ontology_${t}(id text primary key,position integer,payload_json text)`,
      );
    db.exec("create table ontology_meta(envelope_json text)");
    db.prepare("insert into ontology_meta values(?)").run('{"membrainLog":[]}');
    const p = "x".repeat(2 * 1024 * 1024);
    db.prepare("insert into ontology_concepts values(?,?,?)").run(
      "stub",
      0,
      JSON.stringify({ p }),
    );
    db.close();
    let world;
    try { world = readWorld(profiles, root); } catch (error) {
      if (error.code !== "EGUARD") throw error;
      assert.deepEqual(fs.readdirSync(root), ["profiles"]);
      return t.skip("SQLite reader subprocess prohibited by the process-free gate");
    }
    assert.equal(world.concepts.stub.payload_json.p, p);
    assert.throws(() => readWorld(path.join(root, "missing"), root));
    assert.deepEqual(fs.readdirSync(root), ["profiles"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("chat request association excludes an earlier matching turn and reports unknown status", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      `create table requests(local_conversation_id,request_id,local_message_id,status,accepted_at);create table messages(local_conversation_id,local_message_id,public_json,last_seq);create table runs(local_conversation_id,request_id,run_id,public_json,last_seq);insert into requests values('room','a','ma','accepted',1),('room','b','mb','accepted',8);insert into messages values('room','ma','{"text":"stub"}',1),('room','mb','{"text":"stub"}',8);insert into runs values('room','a','old','{"status":"completed"}',3),('room','b','new','{"status":"unknown"}',9);`,
    );
    assert.equal(chatRun(db, "stub", 7).runId, "new");
    assert.equal(chatRun(db, "stub", 7).runStatus, "unknown");
    assert.equal(chatRun(db, "stub", 10).requestStatus, "not_found");
  } finally {
    db.close();
  }
});
import { capacityCount, extendWaitMs } from "./membrain-flow-replay.mjs";
test("extend only the exact capacity-constrained turn", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "create table logs(thread_id,ts,target,feedback_log_body);insert into logs values('t',100,'codex_core::responses_retry','r1 Selected model is at capacity'),('t',100,'codex_core::responses_retry','r2 ordinary reconnect'),('z',100,'codex_core::responses_retry','r2 Selected model is at capacity');",
  );
  assert.equal(
    extendWaitMs(capacityCount(db, { threadId: "t", runId: "r1" }, 99000)),
    600000,
  );
  assert.equal(
    extendWaitMs(capacityCount(db, { threadId: "t", runId: "r2" }, 99000)),
    240000,
  );
  db.close();
});
