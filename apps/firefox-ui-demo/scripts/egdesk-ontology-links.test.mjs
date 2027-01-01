// What is joined to the dot, the line or the row under the pointer on the memory map:
// the words of a line, its reach, the way it bows, its heads and the places of the words.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Links from '../overlay/resources/surface/EGDeskSurfaceOntologyLinks.mjs';
import { ONTOLOGY_AGENCY_TEXT, buildOntologyVisualGraphModel, productConceptView } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const near = (a, b, slack = 0.05) => assert.ok(Math.abs(a - b) <= slack, `${a} is not ${b}`);

test('한 선의 뜻은 기록된 방향대로 한 번씩만 적고, 양쪽으로 같은 뜻이면 하나로 합친다', () => {
  const word = link => ({ uses: '사용', part_of: '상위 구성' })[link.relation] || '';
  assert.deepEqual(Links.wordsOfLine([
    { source: 'a', target: 'b', relation: 'uses' },
    { source: 'a', target: 'b', relation: 'uses' },
    { source: 'b', target: 'a', relation: 'uses' },
    { source: 'b', target: 'a', relation: 'part_of' },
    { source: 'a', target: 'b', relation: 'nameless' },
  ], word), [
    { word: '사용', from: 'a', to: 'b', both: true, directed: true, key: '' },
    { word: '상위 구성', from: 'b', to: 'a', both: false, directed: true, key: '' },
  ]);
  assert.equal(Links.wordsOfLine([{ source: 'a', target: 'b', shared: '배포' }], () => '공통 · 배포')[0].directed, false);
  assert.deepEqual(Links.wordsOfLine(null, word), []);
});

test('선에 적는 말은 기록에 적힌 이름이 먼저이고, 이름이 없는 관계는 이어져 있다고만 한다', () => {
  const say = ONTOLOGY_AGENCY_TEXT.graphLinkWord;
  assert.equal(say({ relation: 'uses', label: '안건 전달' }), '안건 전달');
  assert.equal(say({ relation: '', shared: '배포' }), '공통 · 배포');
  assert.equal(say({ relation: 'composed_of' }), '부품');
  assert.equal(say({ relation: 'some_new_key' }), ONTOLOGY_AGENCY_TEXT.graphEdgeRelated);
});

test('점을 짚으면 그 점에 닿은 선과 상대만, 선을 짚으면 그 선의 양 끝만 이어진다', () => {
  const lines = [{ id: '1', source: 'a', target: 'b' }, { id: '2', source: 'c', target: 'a' }, { id: '3', source: 'c', target: 'd' }];
  const reach = at => { const { lines: joined, dots } = Links.reachOf(at, lines); return [joined.map(line => line.id), [...dots].sort()]; };
  assert.deepEqual(reach({ node: 'a' }), [['1', '2'], ['a', 'b', 'c']]);
  assert.deepEqual(reach({ line: '3' }), [['3'], ['c', 'd']]);
  assert.deepEqual(reach({ node: 'alone' }), [[], ['alone']]);
  assert.deepEqual(reach(null), [[], []]);
});

test('이웃끼리의 선은 가운데 점을 비켜 가고, 비켜 갈 것이 없으면 곧게 간다', () => {
  const a = { x: 0, y: 0 }, b = { x: 200, y: 0 };
  for (const centre of [{ x: 100, y: 0 }, { x: 100, y: 20 }, { x: 60, y: -30 }]) {
    const bend = Links.bendAround(a, b, centre, 56);
    let nearest = Infinity;
    for (let t = 0; t <= 1; t += 0.01) {
      const at = Links.pointOnLine(a, b, bend, t);
      nearest = Math.min(nearest, Math.hypot(at.x - centre.x, at.y - centre.y));
    }
    assert.ok(nearest >= 48, `${nearest} from ${JSON.stringify(centre)}`);
  }
  assert.equal(Links.bendAround(a, b, { x: 100, y: 80 }, 56), 0);
  assert.equal(Links.bendAround(a, b, { x: 400, y: 0 }, 56), 0);
  assert.equal(Links.pathOnLine(a, b, 0), 'M 0.0 0.0 L 200.0 0.0');
  assert.match(Links.pathOnLine(a, b, 40), /^M 0\.0 0\.0 Q 100\.0 40\.0 200\.0 0\.0$/);
});

test('화살촉은 상대 점의 테두리 앞에서 멈추고, 선이 이름 밑으로 들어가면 이름 앞에서 멈춘다', () => {
  const tip = (...args) => Links.headOnLine(...args).match(/L ([\d.-]+) ([\d.-]+)/).slice(1).map(Number);
  const [x, y] = tip({ x: 0, y: 0 }, { x: 200, y: 0 }, 0, 24);
  near(x, 176, 1);
  near(y, 0);
  // Coming up from below, the name lies between the line and its dot.
  const name = { x1: -30, x2: 30, y1: 18, y2: 36 };
  const [, up] = tip({ x: 0, y: 200 }, { x: 0, y: 0 }, 0, 16, name);
  assert.ok(up >= 38 && up < 40, `${up} is under the name`);
  // From the side the name is not in the way, although there is a gap between it and the rim.
  near(tip({ x: 200, y: 0 }, { x: 0, y: 0 }, 0, 16, name)[0], 16, 1);
  assert.equal(Links.headOnLine({ x: 0, y: 0 }, { x: 20, y: 0 }, 0, 18), '', 'no room, no head');
});

test('뜻은 이름과 다른 뜻을 가리지 않는 자리에 놓고, 짚은 선의 뜻은 자리가 좁아도 적는다', () => {
  const along = (y, forms = [{ width: 40, height: 16 }]) => ({ forms, spots: [0.5, 0.4, 0.6], at: spot => ({ x: spot * 400, y }) });
  const name = { x1: 190, x2: 210, y1: -10, y2: 10 };
  assert.equal(Links.placeWords([along(0)], [name])[0].x, 160, 'the first spot is taken, the next one is free');
  const both = Links.placeWords([along(0), along(6)], []);
  assert.deepEqual(both.map(({ x }) => x), [200, 160]);
  const wall = { x1: -50, x2: 450, y1: -20, y2: 20 };
  assert.equal(Links.placeWords([along(0)], [wall]).length, 0);
  assert.equal(Links.placeWords([{ ...along(0), must: true }], [wall]).length, 1);
  // Two meanings are written out where there is room, and counted where there is not.
  const [full, short] = [{ width: 60, height: 36 }, { width: 50, height: 16 }];
  assert.equal(Links.placeWords([along(0, [full, short])], [])[0].form, full);
  assert.equal(Links.placeWords([along(0, [full, short])], [{ ...wall, y1: 9, y2: 40 }])[0].form, short);
});

test('짧은 선에서 뜻은 화살촉을 비켜 놓는다. 비킬 데가 이름 위뿐이면 이름을 살린다', () => {
  const word = spots => ({ forms: [{ width: 40, height: 16 }], spots, at: spot => ({ x: spot * 400, y: 0 }) });
  const head = Links.boxOfHead(Links.headOnLine({ x: 0, y: 0 }, { x: 240, y: 0 }, 0, 24));
  near(head.x2, 216, 1);
  assert.ok(head.x1 < head.x2 && head.y1 < 0 && head.y2 > 0, JSON.stringify(head));
  const at = (spots, taken) => Links.placeWords([word(spots)], taken, [head])[0].x;
  assert.equal(at([0.5, 0.4, 0.6], []), 160, 'the middle would hide the way it runs');
  assert.equal(at([0.5, 0.4], [{ x1: 140, x2: 180, y1: -8, y2: 8 }]), 200, 'a name weighs more than a head');
  assert.equal(at([0.5], []), 200, 'a word is never left out for a head');
});

test('뜻은 이름 밑을 지나 보이는 선의 가운데에 선다. 이름에 붙으면 이름의 둘째 줄로 읽힌다', () => {
  const a = { x: 0, y: 0 }, b = { x: 0, y: 115 }, under = { x1: -28, x2: 28, y1: 30, y2: 46 };
  const seen = (...names) => Links.seenOfLine(a, b, 0, ...names).map(share => share * 115);
  const [from, till] = seen(under);
  near(from, 46, 2.5);
  assert.equal(till, 115);
  near(seen(null, { ...under, y1: 60, y2: 100 })[1], 60, 2.5);
  // A name beside the line hides nothing of it, and neither does the name of the other end.
  assert.deepEqual(seen({ ...under, x1: 14, x2: 60 }), [0, 115]);
  assert.deepEqual(seen(null, null), [0, 115]);
  // Hidden all the way, it goes back to the whole line.
  assert.deepEqual(seen({ ...under, y2: 60 }, { ...under, y1: 62, y2: 108 }), [0, 115]);
});

test('공개 지도는 이웃끼리 기록된 관계만 따로 알려 주고, 가까이 있다는 이유로는 잇지 않는다', () => {
  const nodes = ['egdesk.card', 'source.ref', 'egdesk.agenda', 'chat.session'].map((id, i) => ({
    id, label: ['Card', 'SourceRef', 'Board', 'Chat'][i], path: 'ontology/concepts/public.md', type: 'product_concept', layer: 'runtime' }));
  const edges = [
    { id: 'card-source', source: 'egdesk.card', target: 'source.ref', relation: 'binds' },
    { id: 'card-board', source: 'egdesk.card', target: 'egdesk.agenda', relation: 'used_by' },
    { id: 'board-source', source: 'egdesk.agenda', target: 'source.ref', relation: 'contains' },
    { id: 'board-chat', source: 'egdesk.agenda', target: 'chat.session', relation: 'contains' },
    { id: 'hidden', source: 'source.ref', target: 'egdesk.agenda', relation: 'uses' },
  ];
  const graph = { nodes, edges, productAccess: { nodes: nodes.map(n => n.id), edges: edges.filter(e => e.id !== 'hidden').map(e => e.id) } };
  const view = productConceptView(graph, 'egdesk.card');
  assert.deepEqual(view.between.map(e => e.id), ['board-source'], 'only between two neighbours, and only what may be shown');
  const map = buildOntologyVisualGraphModel(view, { focusedSubjectId: 'egdesk.card', productFocus: true });
  assert.ok(map.between.every(e => [e.source, e.target].every(id => map.nodes.some(node => node.id === id))));
  assert.ok(map.edges.every(e => e.source === 'egdesk.card' || e.target === 'egdesk.card'), 'the map itself still draws the subject only');
});
