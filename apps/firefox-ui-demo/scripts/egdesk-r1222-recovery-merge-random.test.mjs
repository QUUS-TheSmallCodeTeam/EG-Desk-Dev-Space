// Seeded random windows that share one Desk record: nothing made is lost in silence, nothing deleted comes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function persistDeskSession(');
const persist = source.slice(start, source.indexOf('\n  }', start) + 4);
const RUNS = Number(process.env.EGDESK_MERGE_RUNS || 3000), FIRST = Number(process.env.EGDESK_MERGE_SEED || 1);
const copy = value => JSON.parse(JSON.stringify(value));

function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: n => Math.floor(next() * n), pick: list => list[Math.floor(next() * list.length)] };
}

function world(seed) {
  const dice = random(seed), log = [];
  let clock = 1000, serial = 0;
  let raw = JSON.stringify({ version: 1, savedAt: 1, desk: { pan: { x: 0, y: 0 }, zoom: 1, activeCardId: null, collapsedViewIds: [] },
    agenda: { id: 'desk', title: 'EG-Desk', memberCardIds: [], contextBindings: [] }, cards: [], shapes: [], annotations: [], groups: [],
    surface: { mode: 'desk', browserCardId: null }, boardProjections: { projections: {}, activeProjectionId: null },
    entityFrames: { version: 1, frames: [] }, canvasConnectors: { version: 1, connectors: [] },
    chat: { threads: [{ id: 'room', title: '대화', messages: [] }], activeThreadId: 'room', threadDrafts: { room: '' }, hudView: 'conversation' } });
  const copies = new Map(), opened = [];
  // Every text a window wrote: the text it replaced and whether some window deleted it while showing it.
  const words = new Map();
  const write = (parent, thing) => { const text = `${thing}#${++serial}`; words.set(text, { parent, thing, deleted: false, replaced: false }); if (words.has(parent)) words.get(parent).replaced = true; return text; };
  const wordOf = view => view.runtimeState?.text || view.runtimeState?.uri?.replace('https://site/', '') || view.runtimeState?.note;
  const thingOf = view => wordOf(view)?.split('#')[0];
  // What a connector, group or link named when it was drawn.
  const meant = new Map(), linkedBy = [];

  function open(name) {
    const notices = [];
    const recovery = Recovery.createDeskRecoveryStore({ read: key => copies.get(key) ?? null, write: (key, value) => copies.set(key, value), listKeys: () => [...copies.keys()], now: () => ++clock });
    const store = { windowGuard: Recovery.createDeskWindowGuard({ read: () => raw, recovery, notify: kept => notices.push(kept) }), saveDesk() {} };
    const d = JSON.parse(raw);
    let count = Math.max(0, ...[...d.cards, ...d.shapes].map(view => Number(view.id.match(/-(\d+)$/)?.[1]) || 0));
    let z = 100;
    // Opening rewrites values nobody edited.
    for (const card of d.cards) if (card.type === 'browser') card.runtimeState.title = `제목 ${dice.int(9)}`;
    for (const view of [...d.cards, ...d.shapes]) view.geometry.zIndex = ++z;
    d.chat.threads.forEach(thread => { thread.clientBindingId = `bind-${++serial}`; thread.resuming = false; });
    const own = { name, d, notices, saved: null, dead: [] };
    const context = { SurfaceState: { canPersistDeskSession: () => true }, state: { surface: {}, codex: {} }, document: { getElementById: () => ({}) },
      deskStoreSync: () => store, DESK_SESSION_PREF: 'desk', noteDeskRecord() {},
      serializeDeskSnapshot: () => { d.savedAt = ++clock; d.agenda.memberCardIds = d.cards.map(card => card.id); return copy(d); },
      writeSurfacePref: (_, snapshot) => { raw = JSON.stringify(snapshot); return true; } };
    const save = runInNewContext(`(${persist})`, context);
    const views = () => [...d.cards, ...d.shapes];
    const id = kind => { let made; do { made = `egd-${kind}-${++count}`; } while (views().some(view => view.id === made)); return made; };
    const box = () => ({ x: dice.int(9) * 100, y: dice.int(9) * 100, width: 240, height: 160, zIndex: ++z });
    const alive = () => views();
    const two = () => { const list = views(); if (list.length < 2) return null; const a = dice.pick(list), b = dice.pick(list.filter(view => view !== a)); return [a, b]; };
    const setWord = (view, text) => {
      if (view.type === 'browser') { view.runtimeState.uri = `https://site/${text}`; view.runtimeState.title = `제목 ${dice.int(99)}`; }
      else if (view.type === 'widget') view.runtimeState.note = text;
      else { view.runtimeState.text = text; if (view.type === 'memo') view.runtimeState.revision += 1; }
    };
    const make = type => {
      const thing = `${type}${++serial}`, text = write(null, thing);
      const shape = type === 'label';
      const view = { id: id(shape ? 'shape' : `${type}-card`), type, geometry: box(), sourceRef: null, runtimeState: {} };
      if (type === 'memo') view.runtimeState = { version: 1, id: `memo-${serial}`, seq: Math.max(0, ...d.cards.map(card => card.runtimeState?.seq || 0)) + 1,
        anchor: { kind: 'canvas', x: view.geometry.x, y: view.geometry.y }, expanded: false, author: { kind: 'user' }, text: '', revision: 0, resolved: false, createdAt: clock, updatedAt: clock, replies: [], asks: [], links: [] };
      setWord(view, text);
      (shape ? d.shapes : d.cards).push(view);
    };
    const free = () => { const held = new Set(d.groups.flatMap(group => group.viewIds)); return views().filter(view => !held.has(view.id)); };
    const acts = {
      memo: () => make('memo'), browser: () => make('browser'), widget: () => make('widget'), label: () => make('label'),
      edit: () => { const view = dice.pick(alive()); if (view) setWord(view, write(wordOf(view), thingOf(view))); },
      press: () => { const view = dice.pick(alive()); if (view) { view.geometry.zIndex = ++z; d.desk.activeCardId = view.id; } },
      move: () => { const view = dice.pick(alive()); if (view) { view.geometry.x += 10; if (view.type === 'memo') view.runtimeState.anchor.x += 10; } },
      title: () => { const view = dice.pick(d.cards.filter(card => card.type === 'browser')); if (view) view.runtimeState.title = `제목 ${dice.int(99)}`; },
      fold: () => { const view = dice.pick(d.cards); if (view) d.desk.collapsedViewIds = d.desk.collapsedViewIds.includes(view.id) ? d.desk.collapsedViewIds.filter(x => x !== view.id) : [...d.desk.collapsedViewIds, view.id]; },
      remove: () => {
        const view = dice.pick(alive()); if (!view) return;
        own.dead.push(wordOf(view));
        d.cards = d.cards.filter(item => item !== view); d.shapes = d.shapes.filter(item => item !== view);
        for (const row of d.canvasConnectors.connectors) if ([row.from.id, row.to.id].includes(view.id)) meant.get(row.id).ended = true;
        d.canvasConnectors.connectors = d.canvasConnectors.connectors.filter(row => row.from.id !== view.id && row.to.id !== view.id);
        for (const card of [view, ...d.cards]) for (const link of card.runtimeState.links || []) if (card === view || link.targetViewId === view.id) meant.get(link.label).ended = true;
        for (const card of d.cards) if (card.runtimeState.links) card.runtimeState.links = card.runtimeState.links.filter(link => link.targetViewId !== view.id);
        for (const group of d.groups) group.viewIds = group.viewIds.filter(x => x !== view.id);
        d.groups = d.groups.filter(group => group.viewIds.length > 1 || (meant.get(group.id).ended = true, false));
        d.desk.collapsedViewIds = d.desk.collapsedViewIds.filter(x => x !== view.id);
      },
      connect: () => { const pair = two(); if (!pair || d.canvasConnectors.connectors.some(row => row.from.id === pair[0].id && row.to.id === pair[1].id)) return;
        const made = `line-${++serial}`; meant.set(made, { things: pair.map(thingOf) });
        d.canvasConnectors.connectors.push({ id: made, from: { kind: 'card', id: pair[0].id, side: null }, to: { kind: 'card', id: pair[1].id, side: null }, label: made, state: 'idle', direction: 'forward', kind: 'causal', createdAt: clock, updatedAt: clock }); },
      group: () => { const list = free(); if (list.length < 2) return; const a = dice.pick(list), b = dice.pick(list.filter(view => view !== a));
        const made = `group-${++serial}`; meant.set(made, { things: [a, b].map(thingOf) }); d.groups.push({ id: made, viewIds: [a.id, b.id], groupIds: [] }); },
      link: () => { const memo = dice.pick(d.cards.filter(card => card.type === 'memo')), to = dice.pick(views().filter(view => view !== memo)); if (!memo || !to || memo.runtimeState.links.some(link => link.targetViewId === to.id)) return;
        const made = `link-${++serial}`; meant.set(made, { things: [thingOf(to), thingOf(memo)] }); memo.runtimeState.links.push({ targetViewId: to.id, label: made }); linkedBy.push([thingOf(memo), name]); },
      mark: () => { const made = `mark-${++serial}`; meant.set(made, { things: [] }); d.annotations.push({ id: made, space: 'canvas', items: [{ id: 'i', status: 'kept', text: made }] }); },
      room: () => { const made = `room-${++serial}`; d.chat.threads.push({ id: made, title: made, messages: [] }); meant.set(made, { things: [] }); d.chat.threadDrafts[made] = write(null, made); },
      draft: () => { const room = dice.pick(d.chat.threads).id; d.chat.threadDrafts[room] = write(d.chat.threadDrafts[room], room); },
      idle: () => {},
    };
    opened.push(own);
    own.act = kind => { log.push(`${name} ${kind}`); acts[kind](); };
    own.save = () => {
      const known = copies.size, warned = notices.length, wasSaved = own.saved;
      own.saved = save();
      log.push(`${name} save ${own.saved}`);
      // (마) A new separate copy never appears without the notice.
      if (copies.size > known || (!own.saved && wasSaved !== false)) assert.ok(notices.length > warned, `(마) copy without a notice ${where()}`);
      if (own.saved) for (const text of own.dead.splice(0)) if (words.has(text)) words.get(text).deleted = name;
      check(JSON.parse(raw));
    };
    return own;
  }
  const where = () => `seed ${seed}\n${log.join('\n')}\n${raw}`;

  function check(desk) {
    const all = [...desk.cards, ...desk.shapes], byId = new Map(all.map(view => [view.id, view]));
    assert.equal(byId.size, all.length, `duplicate ids ${where()}`);
    const memos = desk.cards.filter(card => card.type === 'memo');
    assert.equal(new Set(memos.map(card => card.runtimeState.id)).size, memos.length, `one memo id on two cards ${where()}`);
    // (라) Every reference names a card that is there and the same card it was drawn to.
    const same = (id, thing, what) => assert.ok(byId.has(id) && thingOf(byId.get(id)) === thing, `(라) ${what} ${id} should be ${thing} ${where()}`);
    for (const row of desk.canvasConnectors.connectors) { same(row.from.id, meant.get(row.id).things[0], row.id); same(row.to.id, meant.get(row.id).things[1], row.id); }
    for (const row of desk.groups) for (const id of row.viewIds) assert.ok(byId.has(id) && meant.get(row.id).things.includes(thingOf(byId.get(id))), `(라) ${row.id} ${id} ${where()}`);
    for (const card of memos) for (const link of card.runtimeState.links) same(link.targetViewId, meant.get(link.label).things[0], link.label);
    for (const id of desk.desk.collapsedViewIds) assert.ok(byId.has(id), `(라) folded ${id} ${where()}`);
  }

  function finish(windows) {
    for (let round = 0; round < 2; round += 1) for (const own of windows) own.save();
    const count = () => { const desk = JSON.parse(raw); return [desk.cards, desk.shapes, desk.groups, desk.canvasConnectors.connectors, desk.annotations, desk.chat.threads].map(list => list.map(item => item.id).sort()); };
    const settled = count(), copyCount = copies.size;
    for (let round = 0; round < 3; round += 1) for (const own of windows) own.save();
    // (다) Saving again without a change adds nothing.
    assert.deepEqual(count(), settled, `(다) repeated saves changed the Desk ${where()}`);
    assert.equal(copies.size, copyCount, `(다) repeated saves added a copy ${where()}`);
    const kept = [raw, ...[...copies.values()].map(value => JSON.parse(value).raw)];
    const desk = JSON.parse(raw), shown = new Set([...desk.cards, ...desk.shapes].map(wordOf));
    for (const [text, fact] of words) {
      // (가) The last text of everything nobody deleted is in the Desk or in a separate copy.
      if (!fact.deleted && !fact.replaced && !opened.some(own => own.dead.includes(text))) {
        assert.ok(kept.some(record => record.includes(`${text}"`)), `(가) ${text} is gone ${where()}`);
      }
      // (나) A deleted card whose content (text or links) no other window changed does not come back.
      if (fact.deleted && !linkedBy.some(([thing, by]) => thing === fact.thing && by !== fact.deleted)) assert.ok(!shown.has(text), `(나) ${text} came back ${where()}`);
    }
    const things = new Set(kept.flatMap(record => { const one = JSON.parse(record); return [...one.cards, ...one.shapes].map(thingOf); }));
    for (const [id, fact] of meant) {
      if (fact.ended || fact.things.some(thing => !things.has(thing)) || [...words].some(([, word]) => word.deleted && fact.things.includes(word.thing))) continue;
      assert.ok(kept.some(record => record.includes(`"${id}"`)), `(가) ${id} is gone ${where()}`);
    }
    return { copies: copies.size, cards: desk.cards.length + desk.shapes.length };
  }
  return { dice, open, finish };
}

test(`random edits in two and three windows keep every item and revive none (${RUNS} seeds)`, () => {
  const kinds = ['memo', 'memo', 'browser', 'widget', 'label', 'label', 'edit', 'edit', 'edit', 'press', 'press', 'press', 'move', 'title', 'fold',
    'remove', 'remove', 'connect', 'group', 'link', 'mark', 'room', 'draft', 'idle'];
  let copied = 0, joined = 0;
  const plain = Math.random;
  try {
  for (let seed = FIRST; seed < FIRST + RUNS; seed += 1) {
    const { dice, open, finish } = world(seed);
    Math.random = random(seed + 1e6).next;
    let windows = [open('A'), open('B')];
    if (seed % 5 === 0) windows.push(open('C'));
    const quiet = seed % 3 === 0;
    for (let step = 0, steps = 8 + dice.int(30); step < steps; step += 1) {
      const own = dice.pick(windows);
      let kind = dice.pick(kinds);
      if (quiet && ['draft', 'group'].includes(kind)) kind = 'memo';
      own.act(kind);
      if (dice.next() < 0.6) own.save();
      if (dice.next() < 0.04) {
        // Closing saves once more; the next window opens on what is saved.
        own.save();
        windows = windows.filter(item => item !== own);
        windows.push(open(`${own.name}'`));
      }
    }
    const result = finish(windows);
    copied += result.copies ? 1 : 0;
    joined += result.copies ? 0 : 1;
  }
  } finally { Math.random = plain; }
  // The joins must do the work: copies are for real conflicts only.
  assert.ok(joined > copied, `joined ${joined}, kept apart ${copied}`);
  console.log(`# joined ${joined}, kept a separate copy ${copied}`);
});
