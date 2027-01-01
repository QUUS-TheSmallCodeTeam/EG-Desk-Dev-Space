// Where a memory stands on the map, what keeps its place there, what a person can call it by, and how much of a name is written out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildOntologyHumanModel, buildOntologyVisualGraphModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const SEED = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));
const SUBJECT = 'company-server';
// about: the concept the record names. `server` is the whole; `ram`, `macbook` and `cpu` are parts of it.
const memory = (about, text, i) => ({ id: 'm' + i, type: 'fact', label: text, value: text, displayFact: text, about, layer: 'runtime', timeSlice: null, subjectId: null,
  snapshotId: null, aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [], path: `ontology/facts/m${i}.md`, ontologyPath: `facts/m${i}.md` });
const recorded = (rows, change = null) => {
  const graph = { ...structuredClone(SEED), mapV2: true, windowLog: true };
  graph.nodes.push(...rows.map(([about, text], i) => memory(about, text, i)));
  change?.(graph);
  return graph;
};
const draw = (graph, options = {}) => buildOntologyVisualGraphModel(graph, { hvm: buildOntologyHumanModel(graph, { subjectId: SUBJECT }), focusedSubjectId: SUBJECT, width: 760, height: 520, ...options });
const dot = (map, name) => map.nodes.find(node => node.label === name || node.label.endsWith(' · ' + name));
const holder = (map, name) => map.nodes.find(node => node.id === map.edges.find(edge => edge.target === dot(map, name).id).source);
const OF_THE_WHOLE = ['SSH 포트는 2222번이다', '담당은 운영팀이다', '점검은 매주 목요일이다', '백업은 자정에 한다', '이름표는 문 옆에 있다', '열쇠는 관리실에 있다', '사진은 게시판에 있다', '전원은 두 줄이다'];

test('a memory recorded of a part hangs from that part, on its side of the ground line', () => {
  const map = draw(recorded([['ram', '32GB로 늘렸다'], ['server', '담당은 운영팀이다']]));
  const memoryDot = dot(map, '32GB로 늘렸다'), part = dot(map, 'RAM');
  assert.equal(holder(map, '32GB로 늘렸다'), part);
  assert.equal(memoryDot.layer, 'physical');
  assert.ok(part.y > map.ground && memoryDot.y > part.y, 'it stands under the part it is of');
  assert.equal(memoryDot.shortLabel, '32GB로 늘렸다', 'the line says of what, so the name does not say it again');
  assert.equal(holder(map, '담당은 운영팀이다').id, SUBJECT);
  assert.ok(dot(map, '담당은 운영팀이다').y < map.ground);
});

test('words alone do not move a memory to a part, and neither does a record that fits two parts', () => {
  const said = draw(recorded([['server', 'RAM은 32GB다']]));
  assert.equal(holder(said, 'RAM은 32GB다').id, SUBJECT, 'the record names the whole');
  const twins = draw(recorded([['ram', '32GB로 늘렸다']], graph => {
    const ram = graph.occurrences.find(item => item.snapshotId === SUBJECT + '@present' && item.conceptId === 'ram');
    graph.occurrences.push({ ...ram, refId: ram.refId + '-b', label: '예비 RAM' });
  }));
  assert.equal(holder(twins, '32GB로 늘렸다').id, SUBJECT, 'which of the two is not recorded');
});

test('what a subject is made of stays on the map however many memories it has', () => {
  for (let count = 0; count <= OF_THE_WHOLE.length; count += 1) {
    for (const [width, height] of [[760, 520], [620, 400], [1100, 640]]) {
      const map = draw(recorded(OF_THE_WHOLE.slice(0, count).map(text => ['server', text])), { width, height });
      const parts = map.nodes.filter(node => node.kind === 'part'), hub = map.nodes.find(node => node.id === SUBJECT);
      for (const name of ['컴퓨터', 'MacBook', 'CPU']) assert.ok(dot(map, name), `${count} memories, ${width}x${height}: ${name}`);
      assert.ok(parts.length >= 3);
      assert.ok(map.nodes.filter(node => node.kind === 'fact').length >= Math.min(count, 4));
      const down = dot(map, '컴퓨터');
      for (const node of map.nodes) if (node.kind === 'fact') assert.ok(node.y < hub.y || Math.abs(node.x - down.x) > 40, 'the line down to them stays clear');
    }
  }
});

test('with memories of several parts, all that those parts are in stays too, and a memory stands beside its own part', () => {
  const rows = [['ram', '32GB로 늘렸다'], ['disk', '1TB를 쓴다'], ['macos', '26.6으로 올렸다']];
  for (const more of [0, 1, 2]) {
    const map = draw(recorded([...rows, ...OF_THE_WHOLE.slice(0, more).map(text => ['server', text])]));
    const line = name => { const names = []; for (let at = dot(map, name); at; at = map.nodes.find(node => node.id === map.edges.find(edge => edge.target === at.id)?.source)) names.unshift(at.label); return names; };
    for (const name of ['RAM', 'Disk', 'macOS']) assert.deepEqual(line(name), ['회사 서버', '컴퓨터', 'MacBook', name], `${more} more`);
    const hub = map.nodes.find(node => node.id === SUBJECT), system = dot(map, 'macOS'), said = dot(map, '26.6으로 올렸다');
    assert.equal(holder(map, '26.6으로 올렸다'), system);
    assert.ok(system.x < hub.x, 'its line comes up beside the dots that have their names on the right');
    const away = node => Math.hypot(node.x - system.x, node.y - system.y);
    for (const node of map.nodes) if (node.kind === 'fact' && node.layer === 'virtual' && node !== said) assert.ok(away(said) <= away(node) + 1, `${more} more: ${node.label} is not between them`);
  }
});

test('lines from the parts in a row do not cross on their way down', () => {
  const map = draw(recorded([['ram', '32GB로 늘렸다'], ['cpu', '8코어만 쓴다'], ['macbook', '사무실 안쪽에 둔다']]));
  const [left, right] = [dot(map, 'CPU'), dot(map, 'RAM')].sort((a, b) => a.x - b.x);
  const under = part => map.nodes.find(node => node.id === map.edges.find(edge => edge.source === part.id && edge.kind === 'fact').target);
  assert.ok(under(left).x < under(right).x);
  assert.equal(holder(map, '사무실 안쪽에 둔다'), dot(map, 'MacBook'));
});

test('a thing is found by what a person called it, on the map as in the list', () => {
  const found = (graph, query, options = {}) => {
    const map = draw(graph, { query, hvm: null, ...options });
    return map.searchMatchNodeIds.map(id => map.nodes.find(node => node.id === id).label).sort();
  };
  const listed = (graph, query) => buildOntologyHumanModel(graph, { subjectId: SUBJECT, query }).topics.map(topic => topic.id);
  const graph = recorded([['macbook', '맥북은 사무실에 둔다'], ['ram', '32GB로 늘렸다'], ['server', '담당은 운영팀이다']], graph => {
    graph.nodes.find(node => node.id === 'ram').aliases = ['memory', '메모리 카드'];
    graph.membrainLog = [{ changeId: 'c1', kind: 'fact', at: '2026-12-01T00:00:00.000Z', aboutConceptId: 'ram', changes: [],
      added: [{ collection: 'nodes', key: 'm1', record: { id: 'm1' } }], provenance: { confirmationId: 'x1', messageSnippet: '노트북 램을 32GB로 늘렸어' } }];
  });
  assert.deepEqual(found(graph, '맥북'), ['MacBook', 'MacBook · 맥북은 사무실에 둔다', '회사 서버'].sort());
  assert.deepEqual(found(graph, '메모리 카드'), ['RAM', '회사 서버'].sort(), 'by another name it was given');
  assert.deepEqual(found(graph, '노트북'), ['RAM · 32GB로 늘렸다', '회사 서버'].sort(), 'by what was said when it was written down; the part is not called that');
  for (const query of ['맥북', '메모리 카드', '노트북']) assert.ok(listed(graph, query).includes(SUBJECT), query);
  // A memory kept when a conversation is tidied up has the words it was told in as the lines it was taken from.
  const tidied = recorded([['ram', '32GB']], graph => {
    graph.membrainLog = [{ changeId: 'c2', kind: 'dream_fact', at: '2026-12-01T00:00:00.000Z', changes: [], added: [{ collection: 'nodes', key: 'm0', record: { id: 'm0' } }],
      provenance: { confirmationId: 'x2', conversationId: 't1', evidence: [{ turnId: 'u1', start: 0, end: 15, quote: '맥북 램은 32GB야', mood: 'statement' }], turnIds: ['u1'] } }];
  });
  assert.deepEqual(found(tidied, '맥북'), ['RAM · 32GB', '회사 서버'].sort());
  assert.ok(listed(tidied, '맥북').includes(SUBJECT));
  assert.deepEqual(found(graph, '없는 이름'), []);
  // A memory that is not told any more does not answer for the part either, and neither do the words it was told in.
  graph.nodes.find(node => node.id === 'm0').supersededBy = 'm2';
  graph.membrainLog[0].revertedAt = '2026-12-02T00:00:00.000Z';
  const later = structuredClone(graph);
  assert.deepEqual(found(later, '맥북'), []);
  assert.deepEqual(found(later, '노트북'), []);
  // From another subject the one that has the part is laid in.
  const away = draw(recorded([['macbook', '맥북은 사무실에 둔다']]), { query: '맥북', hvm: null, focusedSubjectId: 'egdesk-server', maxSubjects: 1 });
  assert.ok(away.searchMatchCount > 0);
});

test('a name is written out as far as the place around it is free, and nothing moves for it', () => {
  const LONG = ['점검은 매주 목요일 14시에 한다', '담당은 운영팀이고 주말에는 당번이 본다', '백업은 자정에 하고 사본은 창고에 둔다', '열쇠는 관리실에 맡기고 장부에 이름을 적는다', '전원은 두 줄이고 하나는 비상 발전기다'];
  const width = text => [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) >= 0x1100 ? 13.3 : /[A-Z0-9%]/.test(ch) ? 10.2 : 8.1), 0) + 18;
  const box = node => {
    const w = width(node.shortLabel), x = node.x + (node.labelDx || 0), y = node.y + (node.labelDy ?? node.radius + 17);
    const left = node.labelAnchor === 'start' ? x - 7 : node.labelAnchor === 'end' ? x + 7 - w : x - w / 2;
    return [left, y - 15, left + w, y + 5];
  };
  const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  let whole = 0;
  for (let count = 1; count <= LONG.length; count += 1) {
    const graph = recorded([...LONG.slice(0, count).map(text => ['server', text]), ['ram', '메모리는 32GB로 늘렸고 남는 칸은 없다'], ['macbook', '맥북은 사무실 안쪽 선반에 둔다']]);
    for (const [w, h] of [[760, 520], [1100, 640], [520, 380]]) {
      const map = draw(graph, { width: w, height: h }), long = map.nodes.filter(node => (node.name || node.label).length > 14 && node.kind === 'fact');
      assert.ok(long.length >= 2);
      for (const node of long) {
        const full = node.name || node.label;
        assert.ok(node.shortLabel === full || (node.shortLabel.endsWith('\u2026') && full.startsWith(node.shortLabel.slice(0, -1))), node.shortLabel);
        assert.ok([...node.shortLabel].length >= 13);
        if (node.shortLabel === full) whole += 1;
        if ([...node.shortLabel].length <= 14) continue;
        const own = box(node);
        assert.ok(own[0] >= map.viewBox.x && own[2] <= map.viewBox.x + map.viewBox.width, `${node.shortLabel} stays in the picture`);
        for (const other of map.nodes) if (other !== node) {
          assert.ok(!meets(own, box(other)), `${w}x${h}: ${node.shortLabel} / ${other.shortLabel}`);
          assert.ok(!meets(own, [other.x - other.radius, other.y - other.radius, other.x + other.radius, other.y + other.radius]), `${w}x${h}: ${node.shortLabel} / the dot of ${other.shortLabel}`);
        }
      }
    }
  }
  assert.ok(whole >= 20, `${whole} long names are written out whole`);
  // A dot the person moved keeps its place; its name is written for where it stands now.
  const graph = recorded([['server', LONG[0]]]), before = draw(graph), at = dot(before, LONG[0]);
  const after = draw(graph, { nodeOffsets: { [at.id]: { dx: 40, dy: -30 } } }), moved = dot(after, LONG[0]);
  assert.deepEqual([moved.x, moved.y], [at.x + 40, at.y - 30]);
  for (const node of before.nodes) if (node.id !== at.id) assert.deepEqual([after.nodes.find(other => other.id === node.id).x, after.nodes.find(other => other.id === node.id).y], [node.x, node.y]);
});

test('two parts with the same name in one snapshot both stand on the map, while cross-slice and flat legacy duplicates stay one dot', () => {
  // Two work PCs in the same office snapshot, each with its own card, plus a memory about the second PC.
  const officeGraph = {
    schemaVersion: 3, mapV2: true, windowLog: true,
    nodes: [
      { id: 'office', label: '사무실', type: 'concept_handle', layer: 'runtime', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'pc-1', label: '작업 PC', type: 'hardware_resource', layer: 'architecture', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'pc-2', label: '작업 PC', type: 'hardware_resource', layer: 'architecture', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'gpu', label: '그래픽 카드', type: 'hardware_resource', layer: 'architecture', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'cap', label: '캡처 카드', type: 'hardware_resource', layer: 'architecture', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'snapshot.office.present', label: '사무실 · 현재', type: 'composite_snapshot', layer: 'runtime', subjectId: 'office', snapshotId: 'office@present', timeSlice: 'present', snapshotStatus: 'observed', rootRef: 'present.office', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      { id: 'snapshot.office.future', label: '사무실 · 미래', type: 'composite_snapshot', layer: 'runtime', subjectId: 'office', snapshotId: 'office@future', timeSlice: 'future', snapshotStatus: 'planned', rootRef: 'future.office', aliases: [], relations: {}, relationEdges: [], occurrences: [], referenceEdges: [] },
      memory('pc-2', '작업 PC · 창가에 있다', 0),
    ],
    edges: [],
    snapshots: [
      { id: 'snapshot.office.present', snapshotId: 'office@present', subjectId: 'office', timeSlice: 'present', status: 'observed', rootRef: 'present.office', label: '사무실 · 현재' },
      { id: 'snapshot.office.future', snapshotId: 'office@future', subjectId: 'office', timeSlice: 'future', status: 'planned', rootRef: 'future.office', label: '사무실 · 미래' },
    ],
    occurrences: [
      { refId: 'present.office', conceptId: 'office', parentRef: null, relation: 'contains', layer: 'virtual', label: '사무실', order: 10, snapshotId: 'office@present', subjectId: 'office', timeSlice: 'present', status: 'observed' },
      { refId: 'present.office.pc-1', conceptId: 'pc-1', parentRef: 'present.office', relation: 'contains', layer: 'physical', label: '작업 PC', order: 20, snapshotId: 'office@present', subjectId: 'office', timeSlice: 'present', status: 'observed' },
      { refId: 'present.office.pc-1.gpu', conceptId: 'gpu', parentRef: 'present.office.pc-1', relation: 'contains', layer: 'physical', label: '그래픽 카드', order: 30, snapshotId: 'office@present', subjectId: 'office', timeSlice: 'present', status: 'observed' },
      { refId: 'present.office.pc-2', conceptId: 'pc-2', parentRef: 'present.office', relation: 'contains', layer: 'physical', label: '작업 PC', order: 40, snapshotId: 'office@present', subjectId: 'office', timeSlice: 'present', status: 'observed' },
      { refId: 'present.office.pc-2.cap', conceptId: 'cap', parentRef: 'present.office.pc-2', relation: 'contains', layer: 'physical', label: '캡처 카드', order: 50, snapshotId: 'office@present', subjectId: 'office', timeSlice: 'present', status: 'observed' },
      // Another slice repeats the same part name and must not create a third PC dot.
      { refId: 'future.office', conceptId: 'office', parentRef: null, relation: 'contains', layer: 'virtual', label: '사무실', order: 10, snapshotId: 'office@future', subjectId: 'office', timeSlice: 'future', status: 'planned' },
      { refId: 'future.office.pc-1', conceptId: 'pc-1', parentRef: 'future.office', relation: 'contains', layer: 'physical', label: '작업 PC', order: 20, snapshotId: 'office@future', subjectId: 'office', timeSlice: 'future', status: 'planned' },
    ],
    referenceEdges: [],
  };
  const map = buildOntologyVisualGraphModel(officeGraph, {
    hvm: buildOntologyHumanModel(officeGraph, { subjectId: 'office' }),
    focusedSubjectId: 'office', width: 760, height: 520,
  });
  const pcs = map.nodes.filter(node => node.kind === 'part' && node.label === '작업 PC');
  assert.equal(pcs.length, 2, 'two same-named parts in present both appear, and future does not add a third');
  const pc1 = pcs.find(node => node.itemKey === 'part:present.office.pc-1');
  const pc2 = pcs.find(node => node.itemKey === 'part:present.office.pc-2');
  assert.ok(pc1 && pc2);
  assert.equal(holder(map, '그래픽 카드'), pc1);
  assert.equal(holder(map, '캡처 카드'), pc2);
  assert.equal(holder(map, '창가에 있다'), pc2, 'the memory about the second PC hangs from the second PC, not the office');

  // Legacy flat world_part records without snapshot refs stay merged by label.
  const legacyGraph = {
    schemaVersion: 3, mapV2: true, windowLog: true,
    nodes: [
      { id: 'ws-1', type: 'world_subject', label: '시험 지그', layer: 'physical' },
      { id: 'wf-1', type: 'fact', label: '전원 연결', value: '전원 연결', subjectId: 'ws-1', layer: 'physical', timeSlice: 'present' },
      { id: 'wp-1', type: 'world_part', label: '전원 장치', layer: 'physical', subjectId: 'ws-1' },
      { id: 'wp-2', type: 'world_part', label: '전원 장치', layer: 'physical', subjectId: 'ws-1' },
    ],
    edges: [
      { source: 'wf-1', target: 'wp-1', relation: 'includes-part' },
      { source: 'wf-1', target: 'wp-2', relation: 'includes-part' },
    ],
    snapshots: [], occurrences: [], referenceEdges: [],
  };
  const legacyMap = buildOntologyVisualGraphModel(legacyGraph, {
    hvm: buildOntologyHumanModel(legacyGraph, { subjectId: 'ws-1' }),
    focusedSubjectId: 'ws-1', width: 760, height: 520,
  });
  assert.equal(legacyMap.nodes.filter(node => node.kind === 'part' && node.label === '전원 장치').length, 1, 'duplicate legacy world_parts do not split');
});

test('a memory whose text matches a part name never hides that part or flattens its children', () => {
  const map = draw(recorded([['server', 'MacBook']]));
  const factDot = map.nodes.find(node => node.kind === 'fact' && node.label === 'MacBook');
  const partDot = map.nodes.find(node => node.kind === 'part' && node.label === 'MacBook');
  assert.ok(factDot && partDot, 'both the fact dot and the part dot stand on the map');
  assert.notEqual(factDot.id, partDot.id);
  assert.equal(map.edges.find(edge => edge.target === factDot.id).source, SUBJECT);
  assert.equal(map.edges.find(edge => edge.target === partDot.id).source, dot(map, '컴퓨터').id);
  for (const child of ['CPU', 'RAM', 'Disk']) {
    assert.equal(holder(map, child), partDot, `${child} stays under MacBook, not the whole server`);
  }
});

test('written-out long names widen contentBounds so narrow side-dock viewBox never clips their ends', () => {
  const LONG = [
    '점검은 매주 목요일 14시에 한다',
    '담당은 운영팀이고 주말에는 당번이 본다',
    '백업은 자정에 하고 사본은 창고에 둔다',
    '열쇠는 관리실에 맡기고 장부에 이름을 적는다',
    '전원은 두 줄이고 하나는 비상 발전기다',
  ];
  const measurePx = (text, fontSize) => {
    let sum = 0;
    for (const ch of text) {
      const code = ch.codePointAt(0);
      sum += code >= 0x1100 ? fontSize * 1.02 : /[A-Z0-9%]/.test(ch) ? fontSize * 0.78 : fontSize * 0.62;
    }
    return sum;
  };
  const graph = recorded([
    ['server', LONG[3]],
    ['server', LONG[0]],
    ['ram', '메모리는 32GB로 늘렸고 남는 칸은 없다'],
  ]);
  for (const [stageW, stageH] of [[360, 420], [400, 420], [420, 500]]) {
    const graphW = Math.max(420, Math.min(520, Math.round(stageW - 16)));
    const graphH = Math.max(320, Math.min(540, Math.round(stageH - 80)));
    const first = draw(graph, { width: graphW, height: graphH });
    const cached = draw(graph, { width: graphW, height: graphH });
    assert.deepEqual(cached.contentBounds, first.contentBounds, 'cached runs keep identical widened contentBounds');
    assert.ok(first.contentBounds.minX >= first.viewBox.x && first.contentBounds.maxX <= first.viewBox.x + first.viewBox.width, 'contentBounds stays inside viewBox');
    // Mirror the narrow Side-Dock viewBox tightening in EGDeskSurfaceOntology.mjs.
    const raw = first.viewBox;
    let vb = raw;
    if (stageW < 520 && raw.width > stageW * 1.15) {
      const cb = first.contentBounds;
      const cbW = Math.max(180, cb.maxX - cb.minX), cbH = Math.max(180, cb.maxY - cb.minY);
      const availW = Math.max(300, stageW - 24), availH = Math.max(300, stageH - 120);
      const targetW = Math.min(raw.width, Math.max(availW, Math.round(cbW + 116)));
      const targetH = Math.min(raw.height, Math.max(Math.round(targetW * (availH / availW)), Math.round(cbH + 116)));
      const midX = (cb.minX + cb.maxX) * 0.5, midY = (cb.minY + cb.maxY) * 0.5;
      vb = { x: Math.round(midX - targetW * 0.5), y: Math.round(midY - targetH * 0.5), width: targetW, height: targetH };
    }
    const scale = Math.min(stageW / vb.width, (stageH - 60) / vb.height);
    const seenW = stageW / scale;
    const visMinX = vb.x + vb.width * 0.5 - seenW * 0.5;
    const visMaxX = vb.x + vb.width * 0.5 + seenW * 0.5;
    for (const node of first.nodes) {
      const fontSize = node.kind === 'subject' ? 15 : 13;
      const w = measurePx(node.shortLabel, fontSize);
      const x = node.x + (node.labelDx || 0);
      const left = node.labelAnchor === 'start' ? x : node.labelAnchor === 'end' ? x - w : x - w * 0.5;
      const right = left + w;
      assert.ok(left >= visMinX && right <= visMaxX, `${stageW}x${stageH} ${node.shortLabel} must stay inside tightened viewBox`);
    }
  }
});
