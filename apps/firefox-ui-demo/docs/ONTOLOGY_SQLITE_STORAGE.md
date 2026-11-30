# Ontology SQLite Storage

## Canonical boundary

After a Firefox profile's first successful import, its SQLite ontology store
is the operational source of truth. `ontology/**/*.md` and the generated
`overlay/resources/ontology/graph.json` remain preserved authoring/migration
seeds; they are not a live mirror of that database.

Editing Markdown, rebuilding the graph, reinstalling the overlay, and
restarting the bridge do **not** authorize replacing an initialized store.
There is no automatic seed-to-DB refresh or DB-to-Markdown synchronization.
The original seed archive is recovery evidence, not the current-state reader.

Storage does not change the rendering model: two runtime strata (`virtual`
and `physical`), separate time coordinates, stable concept/subject/snapshot/
occurrence identities, nested selected-reference/direct-child rectangles,
and typed reference edges. See [the rendering contract](./ONTOLOGY_CANVAS_RENDERING.md)
and [seed schema](../../../ontology/schema.md).

## Runtime and profile scope

The project pins Node in `apps/firefox-ui-demo/.node-version`; the current pin
is **24.22.1**. The launcher uses the project-local runtime, not an arbitrary
Node on `PATH`. `assertPatchedSqliteRuntime()` measures the actual SQLite
library using an in-memory database before a persistent ontology store opens.
The guard checks Node 24+ and the fixed SQLite branches, not Node's version
alone. See [SQLite's WAL-reset advisory](https://sqlite.org/wal.html).

The installation utility is `scripts/install-egdesk-node.mjs`. It verifies
the pinned distribution's SHA-256 before extraction and refuses to replace an
existing invalid runtime. Runtime installation is a separate operator action;
it does not migrate user databases.

`ontologyStoragePaths({ dataDir, profileId })` resolves:

```text
<app-data>/ontology/profiles/<profile-id>/
  legacy-graph.json    preserved first profile seed
  ontology.sqlite     operational store
```

The profile ID is derived from the launcher-validated Firefox profile path
passed through `EGDESK_FIREFOX_PROFILE`, not a ChatGPT account.
`prepareOntologyProfileBinding()` must run before overlay replacement to
preserve the profile's installed graph; a profile without a graph uses the
bundled seed. The macOS and Windows launchers call this preparation step before
overlay synchronization. Passing the profile environment variable alone does
not create the binding or baseline; custom launch paths must perform that
preparation before first use.
The profile binding marker contains a local access token. Do not print, copy
into reports, or place that token in URLs. Renaming or moving a profile changes
its path-derived identity; it is not an automatic database-transfer operation.

## Import, preservation, and failure behavior

The implementation entry points are:

- `readOntologySeed({ graphPath, ontologyRoot, sourceLabel })`: reads a graph
  and all Markdown files under the source root without editing them; rejects
  a mismatched source hash before opening a database.
- `migrateOntologyGraph({ dbPath, graphPath, ontologyRoot, sourceLabel })`:
  explicitly opens a store and attempts the one-time import; this is a
  mutating operation, not a health check.
- `openOntologyStore({ dbPath })`: checks runtime, file scope, database
  application/schema version, and integrity. Opening a new path can create a
  database; do not use this as a read-only probe against an unknown live path.
- Store methods: `importGraph`, `readGraph`, `status`, `integrity`,
  `exportArchive`, and `close`.

Store schema version **1** is separate from graph schema version **3**.
Concepts, edges, snapshots, occurrences, and reference edges have indexed
identity/relationship columns plus lossless JSON payloads and original order.
`readGraph()` reconstructs the current rows; it does not return the archived
seed as a substitute. Unknown JSON properties and Markdown bodies are retained.
In status, `graphHash` describes the reconstructed current graph;
`import.graphHash` and `import.rawGraphHash` describe the original import.
The graph's `sourceHash` retains its authored-source provenance and is not a
promise that the current checkout still matches the operational database.

One import transaction records the graph rows, original graph bytes and
SHA-256 hashes, supplied source document paths/bytes/hashes, and import provenance.
Validation includes duplicate identities, missing references, parent cycles,
foreign keys, and agreement between indexed columns and JSON payloads.
A failed import rolls back. Unsupported/future database versions, corrupt
stores, and unsafe file scopes are refused, not deleted or reset.

Reimporting the same archived input is a no-op. A changed seed is refused with
`ONTOLOGY_ALREADY_INITIALIZED`; it cannot overwrite current rows. Normal
bridge startup does not reread the seed once the store is initialized.
`exportArchive()` returns original import data to the caller without writing
files. It is not a backup of later operational changes.

There are two distinct import paths:

- Normal profile startup (`openBoundOntologyStore`) imports the preserved raw
  graph with `sourceDocuments: []`. Its graph bodies are retained, but it does
  not claim that the currently checked-out Markdown matches that older graph.
  Protected `/ontology/health` reports `baseline.sourceMode: "graph-only"`.
- Explicit migration (`migrateOntologyGraph`) also archives the original
  Markdown files after `readOntologySeed()` verifies their combined
  `sourceHash`. Protected `/ontology/health` reports
  `baseline.sourceMode: "graph-and-archived-documents"`
  when documents were supplied. This must be performed before automatic first
  initialization if that profile's DB must include the source-document archive;
  reimport is not an archive-enrichment or replacement command.

The graph and Markdown for explicit migration must come from the same frozen
source generation. Documentation-only edits under `ontology/` also change
generated bodies and `sourceHash`. The helper rejects this mismatch with
`ONTOLOGY_STALE_SEED`; it never regenerates the graph itself. Preserve the
original graph **and** original Markdown before edits; coordinate first import
and any later seed regeneration explicitly. For migration of the preserved
original, use its matching archived Markdown, not newly edited source files.
Rebuilding a later seed does not refresh an already initialized profile DB.

## Read-only API and verification

The bridge exposes `GET /ontology/graph` and `GET /ontology/health` with no
query parameters. Both require the bound profile header
`x-egdesk-ontology-profile` and local token header `x-egdesk-ontology-token`.
They do not use provider login. Wrong profiles/tokens and unavailable stores
are refused; a missing store is not permission to fall back to a bundled graph.

The general `GET /health` response exposes only `profileId`, `ready`, and
`sqlite` in its sanitized `ontology` summary; it does not include `baseline`.
This command checks readiness and runtime support without printing graph
bodies or the profile token:

```sh
curl -fsS http://127.0.0.1:39218/health | jq '{ontology: (.ontology | {ready, sqlite})}'
```

Check `ontology.ready` and `ontology.sqlite.supported` in the general response.
A missing `ontology` field can mean an older bridge.

For initialization, integrity, and provenance details, use protected
`GET /ontology/health` with both existing profile/token headers described above.
Its response includes `baseline`: check `baseline.initialized`,
`baseline.integrity.ok`, `baseline.sourceMode`, document count, and import/source
hashes there, not at `/health`. Keep the binding token private; do not print it
or include it in diagnostic output. Zero source documents is expected for
graph-only initialization, not proof of Markdown loss.

A successful health response is not evidence
that the visible window has loaded the correct profile graph: also verify the
existing time/layer/nested-selection behavior without making a provider call.

From `apps/firefox-ui-demo`, inspect the runtime without opening a user DB:

```sh
EGDESK_ONTOLOGY_NODE="$(node --input-type=module -e 'import { pinnedNodeExecutable } from "./helper/egdesk-node-runtime.mjs"; process.stdout.write(pinnedNodeExecutable())')"
"$EGDESK_ONTOLOGY_NODE" --input-type=module -e 'import { assertPatchedSqliteRuntime } from "./helper/egdesk-sqlite-runtime.mjs"; console.log(JSON.stringify(assertPatchedSqliteRuntime()))'
```

Before production changes, the operator must identify the exact profile and
stores, preserve a consistent SQLite backup (including committed WAL data),
and verify it. A bare copy of a live `.sqlite` file is not a sufficient WAL
backup. Coordinate shutdown with active Terminal PTYs and other work; do not
delete journals, reset a DB, replay Chat messages, or install an older database
version to make a check pass. On failure, retain the original files and report
the bounded error code/integrity result before deciding on recovery.

<a id="membrain-write-path"></a>
## MemBrain write path (flag `EGDESK_MEMBRAIN_ONTOLOGY`, default off)

With the flag off the API above is all there is: no write route, no job, no change to the file. With it on, the bridge adds
`POST /ontology/transitions/propose|confirm|revert` and `GET /ontology/transitions/jobs/<id>` behind the same profile/token headers.

- `propose` runs `planTimelineTransition` (decision model) over the planned snapshots; it only returns a fixed confirm sentence and writes nothing.
- `confirm` (the person's yes) returns `202` and starts MemBrain's background job: the subscription engine writes the new present text on a private
  one-off turn of the confirming conversation (`chat.internalText`, no run/message; no paid generation API), the host checks it, then
  `OntologyStore.applySnapshotTransition` writes in one transaction. Any failure writes nothing; the job record keeps a closed reason.
- `applySnapshotTransition({ kind: 'complete'|'cancel', snapshotId, body?, provenance, expectedGraphHash })` relabels the planned snapshot
  `future/planned → present/observed` (complete) and the subject's present `→ past/superseded` (text kept), or `→ past/cancelled` (cancel). Snapshot,
  document-node and occurrence rows are patched in place; identities (`company-server@future` etc.) do not change; `PRAGMA user_version` stays 1.
- Each change is recorded in the graph envelope's `membrainLog` (previous and new values, provenance: confirmation id, turn, proposal id, message hash;
  last 200 kept). `revertChange(changeId)` restores the previous values while the rows still hold what the change wrote.
- `kind: 'change'` (round j, L72): when the decision model answers `changed`, the confirmed job rewrites only the planned snapshot's document text in
  place; its time, status, label and identity stay, and the present snapshot is untouched.
- Round k (L76): a `change` also fixes the plan's structure. After `changed`, propose asks the decision model two more choices (nothing is written): which
  occurrence of that plan is replaced (or `해당 없음`, then text only as before) and by which concept of the graph with the same layer and type (or `목록에 없음`).
  Unsure or failing answers also fall back to text only. For `목록에 없음` the confirmed job first lets the conversation's engine name the new concept (1..40 chars,
  one line, no JSON/code fence, not the old name), then the text. `applySnapshotTransition({ kind: 'change', structure: { refId, toConceptId } | { refId, newConcept: { label, body } } })`
  patches the occurrence in its three copies (flat list, snapshot, document node; label follows) and, for a new concept, inserts the node (slug id, layer/type
  copied, `nodeCount` kept in step) in the same transaction. `membrainLog` keeps before/after values and the added node (`added`); `revertChange` restores
  the occurrence and deletes the node (refused with `ONTOLOGY_CHANGED_SINCE` while rows differ), byte-equal to the original except the log.
- The screen (round j): a confirmation line under the answer of a turn the decision model marked `answer_type: timeline_update`; the job is polled
  until done, then '되돌리기' calls `revert` and an open ontology window reloads. An unsure judgment (below `transition` 0.80) proposes nothing and
  returns a content-free receipt.
- After a reload the screen asks again for the last marked turn; `propose` answers `applied` (no decision call) when that turn's change is in
  `membrainLog` and not reverted; a change kept from the same person's message on the same plan (another Board Thread member's run) is
  answered the same way after the decision model names the plan, so an applied `change` is not offered twice and a short sentence said
  again about another plan still asks. `confirm` refuses a turn from another conversation than the
  proposal's (`turn_mismatch`). A dismissed line is kept only in memory and comes back after a reload.
- Round j isolated check (2026-11-30, a copy profile and temporary data): complete wrote 18 rows (future → present/observed, present →
  past/superseded, new text by the subscription engine); the screen's 되돌리기 left the graph equal to the original except `membrainLog`; a second
  revert of the same change is refused (`ontology_change_refused`); a second job proposed on the same graph was refused at write time with
  `ONTOLOGY_CHANGED_SINCE` after the first one wrote. A change ('…NAS로 가기로 했어. 아직 옮기진 않았어.') rewrote only the plan text and reverted the same way.

## Place observations (round l, L103; flag EGDESK_PLACE_TOPICS_GRAPH, default off, needs EGDESK_PLACE_TOPICS)

A Board is a runtime-layer `place` node `board:<boardId>` (label = Board title, `placeBoardId`, `observed: true`). A topic the decision model attached to a turn on that Board gets an edge
`<topic> --discussed_at--> board:<id>` with `kind: 'observation'`, `count`, `firstAt`, `lastAt`, `turns` (last 5). It records "the conversation dealt with this topic here", not a fact about the topic, and no person confirmed it:
the `membrainLog` entry (kind `place_topics` / `place_sync`) has `provenance.confirmedByPerson: false`. One transaction with the import-time checks; same Board and topic update one edge; a repeated turn id counts once.
`revertChange` undoes an entry while its rows still hold what it wrote. A renamed Board renames the node; a trashed or deleted Board removes the node and its edges (an entry with `removed` rows, revertible);
a restored Board is rebuilt from the Desk's `place_topics` record. The Desk record stays the source. The ontology window draws snapshots and occurrences only, so these nodes and edges are in the data but not yet drawn there. No schema or user_version change.
## Seed export and semantic comparison (development tools)

Not app behaviour; they never touch the live store or the repository `ontology/`. Use a copy of the database.

```sh
# export the store's current graph in seed form (md + graph.json) into a NEW or EMPTY folder
node scripts/egdesk-ontology-seed-export.mjs --db <copy>/ontology.sqlite --out <dir>
# compare two graphs (each: .sqlite copy, graph.json, or a seed folder); structure and semantics are reported separately
node scripts/egdesk-ontology-compare-cli.mjs <A> <B> [--subject-map a=b] [--structure-only] [--json]
```

Exit codes: 0 both pass, 1 any fail, 3 structure passes but semantics unverified, 2 usage/load error. Semantic scope: per-subject time assignment
(현재/계획/과거/취소), snapshot status, `continues_from` chain, occurrence concept identity (id/alias). Body gist is not judged
(RWS-0027: structure/hash/link PASS is not semantic preservation). Operational labels that drifted from the body heading (cancelled plans)
are exported as an optional `label:` frontmatter key, which the generator honours.
## MemBrain creation write path (round l, L101; flag `EGDESK_MEMBRAIN_CREATE`, default off, needs `EGDESK_MEMBRAIN_ONTOLOGY`)

`applySnapshotCreate` (helper/egdesk-ontology-store.mjs) creates, in one transaction and without any schema or `user_version` change, a subject's concept node (new subject only), new component concept nodes, the snapshot's document node, the snapshot row and its occurrences. Mode `present` writes an `observed` present snapshot (an existing present goes to `past`/`superseded` with its text kept, and the new one continues from it and carries its composition over); mode `plan` writes a `future`/`planned` snapshot that continues from the subject's present. Everything added is recorded in the change's `added` list (kind `create_present` / `create_plan`); `revertChange` removes it again (removals run occurrences, snapshots, concepts; adds the other way round) and restores the old present's fields, byte for byte. The decision model only chooses (present / plan / neither, and which listed subject or "목록에 없음"); after the person confirms, the conversation's own engine writes the names, parts and page as one fixed JSON object that the host checks before anything is written.

### Creation, second step (round l, L114)

- **Reference edges between the parts.** The engine's fixed JSON now also carries `links` (`{from: index|null, to: index, relation: implemented_by|refers_to}`; each link follows containment: `to`'s parent is `from`, `null` is the subject). `applySnapshotCreate({ links })` writes them as `ontology_reference_edges` declared by the new snapshot's document (same id shape and nested copies as the seed's), carries the old present's edges over for a new present, and declares `continues_as` (old root → new root) when the snapshot continues from a present. `scripts/egdesk-ontology-compare.mjs` now also compares the composition edges (`implemented_by`, `refers_to`) by concept class, so a graph made by conversation and a seed-started one are judged on the same ground (the seed's `reconfigured_as`, `replaced_by`, `migrates_to` history edges stay outside; the `continues_from` chain covers them).
- **`continues_from` of open plans.** A new present over an old present moves the subject's open (future, planned) snapshots' `continues_from` from the old present (now past) to the new one, in the snapshot row and its document node; the move is a recorded change, so `revertChange` restores it byte for byte. Closed plans are left alone.
- **Fact memo (flag `EGDESK_MEMBRAIN_FACTS`, default off, needs `EGDESK_MEMBRAIN_ONTOLOGY`).** When the message is neither a plan report nor (if `EGDESK_MEMBRAIN_CREATE` is on) tried first by the fact judgment: the decision model chooses `fact` or `other` and the listed thing it is about (`membrain_fact_kind`, `membrain_fact_target`; judgment kind `membrain_facts`, rested while the other provider answers). After the confirmation `applyFactNote` adds one `type: fact` concept node (`about` = the concept id, `value` = the person's words verbatim) and one `about` edge in one transaction; no engine turn. With `EGDESK_ONTOLOGY_AGENT_SCOPE` on, an Agent's turn writes it as that Agent's own record (`scope`) unless the person picks 'promote'.

## Seed import into a live database (round l, L122; development tool)

The other direction of the seed round trip: an md seed folder (made by `egdesk-ontology-seed-export.mjs`, then edited by a person) is brought back into a database that already has history.
Not app behaviour; use a copy of the database. The database is never created by this tool.

```sh
# preview (default, writes nothing)
node scripts/egdesk-ontology-seed-import.mjs --db <copy>/ontology.sqlite --from <md seed folder> [--json]
# write the differences as one recorded change
node scripts/egdesk-ontology-seed-import.mjs --db <copy>/ontology.sqlite --from <md seed folder> --apply [--allow-remove] [--expect-hash <graph hash of an earlier preview>]
```

The folder is read with `loadGraph` and compared with the stored graph by `planSeedImport` (`helper/egdesk-ontology-seed-plan.mjs`): body, name, summary, aliases, relations, view cells, time assignment
(time slice, status, `continues_from`), nodes, edges, snapshots, occurrences and reference edges that were added, removed or changed. DB-only records the seed cannot carry (place nodes, Agent notes, facts, anything with a scope) are left alone.
`store.applySeedImport({ seedGraph, expectedGraphHash, provenance: { seedHash, ... }, allowRemove })` applies the plan in one transaction as a `membrainLog` entry of kind `seed_import`
(`changes`, `added`, `removed`; provenance has `seedHash`, the sha256 of the folder's md files). `revertChange` undoes it: changed fields and added rows as for every other entry, removed rows come back at the index they had
(the entry's `removed` items carry `index`), so the tables read back byte for byte as before (the log entry itself stays, marked reverted). It is refused (409) when the graph hash differs from the preview's.
A removal is dangerous, and refused without `--allow-remove`, when a logged change (MemBrain, Agent, plan change; not an earlier seed import) created or touched the row, or when a kept DB row still points at a removed node
(typical case: a folder exported before MemBrain created something). Overwriting a row a logged change touched is only a warning. No schema or user_version change; `#writeChanges` renumbers a collection's positions from memory when one write both removes and adds rows in it or puts a row back in the middle.

Exit codes: 0 no difference / applied, 1 preview shows differences (nothing written), 2 input error (missing database or folder, unreadable md, database without a graph), 3 refused (database changed since the preview, dangerous removal).

## Round l overview (2026-12-01; every flag default off; no schema or user_version change)

One place for the round l pieces that have no section of their own above. Flags and dependencies: [ROUND_L_FLAGS.md](./ROUND_L_FLAGS.md). Screen words: [ROUND_L_NEW_TEXTS.md](./ROUND_L_NEW_TEXTS.md).

- **Seed scope (L100, `EGDESK_ONTOLOGY_SEED_SCOPE=system`).** Only the first import of a profile reads it. `system` imports the system explanation layers and leaves out the work subjects (snapshot documents, everything in the graph's snapshots, occurrences and reference edges, and the concepts only they use). The split is by kind and snapshot membership, never by a name list. Any other value means the whole seed.
- **Agent scope (L104, `EGDESK_ONTOLOGY_AGENT_SCOPE`).** An Agent-only record is an ordinary concept node whose `scope` property is `{ agentProfileId, agentLabel }`; a node without `scope` is common. A turn's candidates are the common layer plus that turn's own Agent's records. The filter fails closed (a malformed `scope` belongs to nobody). The Agent comes from the run's binding, never from the message. A proposal made in an Agent's conversation is written as that Agent's own record; the confirmation line's 'promote' writes to the common layer instead. The seed import tool leaves scoped nodes alone.
- **Window log (L109, L118, `EGDESK_ONTOLOGY_WINDOW_LOG`).** The confirmation path adds the room's name and a short piece of the message (each at most 40 characters) to the change record's provenance. The window lists `membrainLog` entries, marks what a conversation just created, lists the Boards where the selected concept was discussed (from the `discussed_at` edges), and shows a plan's time line, a concept's facts and a scope view. Revert from the window goes through `revertChange` and only for the newest entry not yet reverted; refusals are `changed_since`, `not_latest`, `already_reverted`, `unknown`, `bad_request`, `store_unavailable`, `revert_failed`.
- **Plan time and past state (L112, L117, `EGDESK_MEMBRAIN_PLAN_TIME`, `EGDESK_MEMBRAIN_PAST`).** The decision model reads the time expression, its base (sent-at, another event, unknown) and its counting; code does Asia/Seoul calendar arithmetic only for a sent-at base with a fully chosen counting. Anything else keeps the person's words and leaves the dates empty. A past state is written as an earlier composition of the same subject, and the present snapshot continues from it unless it already continues from another past record.
- **Round trip tools (L105, L122).** See 'Seed export and semantic comparison' and 'Seed import into a live database' above. Neither is app behaviour.
