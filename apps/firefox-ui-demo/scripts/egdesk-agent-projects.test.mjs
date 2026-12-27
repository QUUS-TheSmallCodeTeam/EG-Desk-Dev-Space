// Projects entrusted to an Agent, away from the screen: who has which, what can be entrusted and in what order, and the steps of entrusting and taking back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as AgentProjects from '../overlay/resources/EGDeskAgentProjects.sys.mjs';
import { EGDESK_FILE_CLIENT_ENDPOINTS, createEGDeskNativeFilePickers } from '../overlay/resources/EGDeskFileView.sys.mjs';

const { agentProjectError, agentProjectsEnabled, calledSo, createAgentProjects, entrustable, entrustedOnBoard, entrustedTo, folderWords, namesLine, withdrawnFrom, workOn, AGENT_PROJECTS_TEXT: text } = AgentProjects;
const project = (projectId, title, more = {}) => ({ projectId, title, boardIds: [], roomIds: [], agents: [], withdrawn: [], ...(more.folder === null ? {} : { name: more.folder || title, displayPath: `/일/${more.under || ''}${more.folder || title}` }), ...Object.fromEntries(Object.entries(more).filter(([name]) => !['folder', 'under'].includes(name))) });
const by = (agentId, entrustedAt = 1) => ({ agentId, entrustedAt });
const titles = list => list.map(item => item.title);
const tick = () => new Promise(done => setTimeout(done, 0));

test('the switch is read from the bridge only, off by default', () => {
  assert.equal(AgentProjects.AGENT_PROJECTS_FLAG, 'EGDESK_AGENT_PROJECTS');
  for (const state of [null, {}, { capabilities: {} }, { capabilities: { agentProjects: 'on' } }, { capabilities: { agentChatList: true } }]) assert.equal(agentProjectsEnabled(state), false);
  assert.equal(agentProjectsEnabled({ capabilities: { agentProjects: true } }), true);
});

test('an Agent has its projects in the order they were entrusted; one project can be of several Agents', () => {
  const all = [project('a', '바다산업 배선', { agents: [by('jian', 5)] }), project('b', '하늘테크 제어반', { agents: [by('doyun', 1), by('jian', 2)] }), project('c', '12월 마감', { folder: null, agents: [by('seoyeon', 3)] })];
  assert.deepEqual([titles(entrustedTo(all, 'jian')), titles(entrustedTo(all, 'doyun')), titles(entrustedTo(all, 'nobody')), entrustedTo(null, 'jian')], [['하늘테크 제어반', '바다산업 배선'], ['하늘테크 제어반'], [], []]);
  assert.deepEqual([namesLine(entrustedTo(all, 'jian')), namesLine([1, 2, 3, 4, 5].map(at => ({ title: `일 ${at}` }))), namesLine([])], ['하늘테크 제어반, 바다산업 배선', '일 1, 일 2, 일 3 외 2개', '']);
  assert.equal(namesLine([1, 2, 3, 4, 5].map(at => ({ title: `일 ${at}` })), 3, title => title.endsWith('5')), '일 5, 일 1, 일 2 외 2개', 'what is looked for is not among the counted');
  const withBack = [
    project('w1', '하늘테크 제어반', { withdrawn: [{ agentId: 'jian', withdrawnAt: 20 }] }),
    project('w2', '옛 견적', { withdrawn: [{ agentId: 'jian', withdrawnAt: 10 }] }),
    project('re', '다시 맡긴 일', { agents: [by('jian', 30)], withdrawn: [{ agentId: 'jian', withdrawnAt: 25 }] }),
    project('other', '남의 거둔 일', { withdrawn: [{ agentId: 'doyun', withdrawnAt: 50 }] }),
  ];
  assert.deepEqual(titles(withdrawnFrom(withBack, 'jian')), ['하늘테크 제어반', '옛 견적']);
  assert.deepEqual(withdrawnFrom(null, 'jian'), []);
});

test('what can be entrusted: the folders of its talks, the Boards it stands on, the other Boards, then the rest', () => {
  const all = [project('other', '나머지 보드', { boardIds: ['b9'] }), project('hers', '서연만 맡은 일', { folder: null, agents: [by('seoyeon')] }), project('mine', '이미 맡긴 일', { boardIds: ['b1'], agents: [by('jian')] }), project('board', '지안이 있는 보드', { boardIds: ['b1'] }),
    project('room', '대화에 이은 폴더', { roomIds: ['r1'], boardIds: ['b9'] }), project('back', '전에 맡겼던 일', { folder: null, withdrawn: [by('jian')] }), project('gone', '남이 전에 맡았던 일', { folder: null, withdrawn: [by('doyun')] })];
  assert.deepEqual(titles(entrustable(all, 'jian', { rooms: new Set(['r1']), boards: new Set(['b1']) })), ['대화에 이은 폴더', '지안이 있는 보드', '나머지 보드', '서연만 맡은 일', '전에 맡겼던 일']);
  assert.deepEqual(titles(entrustable(all, 'jian')).slice(0, 3), ['나머지 보드', '대화에 이은 폴더', '지안이 있는 보드']);
});

test('taken back from one Agent it can be handed to another, for a day; what nobody has any more does not stand in every list for good', () => {
  const now = 100 * 3600 * 1000, back = (agentId, hoursAgo) => ({ agentId, withdrawnAt: now - hoursAgo * 3600 * 1000 });
  const all = [project('today', '하늘테크 제어반', { folder: null, withdrawn: [back('doyun', 2)] }), project('old', '10월 마감', { folder: null, withdrawn: [back('doyun', 25)] }), project('own', '9월 마감', { folder: null, withdrawn: [back('jian', 90)] })];
  assert.deepEqual(titles(entrustable(all, 'jian', { now })), ['9월 마감', '하늘테크 제어반']);
});

test('a name written by hand means the project called so, where there is one', () => {
  const now = 100 * 3600 * 1000, near = { now }, gone = (projectId, at, more = {}) => project(projectId, '마감', { withdrawn: [{ agentId: 'doyun', withdrawnAt: at }], ...more });
  const mine = project('mine', '견적', { agents: [by('jian')] }), other = project('other', '견적', { boardIds: ['b1'], folder: '견적 2025' }), third = project('third', '견적', { boardIds: ['b2'], folder: '견적 2026' });
  assert.equal(calledSo([other, mine, third], 'jian', '견적', near), mine);
  assert.equal(calledSo([other], 'jian', '견적', near), other);
  assert.equal(calledSo([other, third], 'jian', '견적', near), 'several');
  assert.equal(calledSo([gone('a', 1), gone('b', 9), gone('c', 5)], 'jian', '마감', near).projectId, 'b', 'long gone from the list, it is still that project: the last one of them');
  assert.deepEqual([calledSo([other], 'jian', '견적 정리', near), calledSo(null, 'jian', '견적')], [null, null]);
});

test('the folder is said where the name does not tell which it is', () => {
  const all = [project('a', '하늘테크 제어반'), project('b', '배선', { folder: 'bada-2026' }), project('c', '견적'), project('d', '견적', { folder: '견적 (옛것)' }), project('e', '사진', { under: '2025/' }), project('f', '사진', { under: '2026/' }), project('g', '12월 마감', { folder: null })];
  assert.deepEqual(all.map(item => folderWords(item, all)), ['', 'bada-2026', '견적', '견적 (옛것)', '2025/사진', '2026/사진', '']);
});

test('the faces beside the name of a Board: who has its project, but not one that stands there already or is no more', () => {
  const all = [project('a', '하늘테크 제어반', { boardIds: ['b1', 'b2'], agents: [by('doyun', 9), by('jian', 2), by('gone', 1)] }), project('b', '바다산업 배선', { boardIds: ['b3'], agents: [by('jian', 1)] })];
  const known = id => id !== 'gone';
  assert.deepEqual(entrustedOnBoard(all, 'b1', { known }), ['jian', 'doyun']);
  assert.deepEqual([entrustedOnBoard(all, 'b1', { known, placed: new Set(['jian']) }), entrustedOnBoard(all, 'b9', { known }), entrustedOnBoard(all, '', {})], [['doyun'], [], []]);
});

test('work under a project: any talk at work, but one known to work in another project', () => {
  const rooms = [{ threadId: 1, projectId: 'a' }, { threadId: 2, projectId: 'b' }, { threadId: 3, projectId: null }, { threadId: 4 }];
  assert.deepEqual(workOn(rooms, 'a').map(room => room.threadId), [1, 3, 4]);
});

test('a failure is said in the words of this app, never in those of the bridge', () => {
  assert.match(agentProjectError({ code: 'ROOT_UNAVAILABLE', message: 'Folder is unavailable' }), /열 수 없습니다/);
  assert.equal(agentProjectError({ code: 'BOOM', message: 'Something broke' }), '끝내지 못했습니다. 잠시 뒤 다시 해 주세요.');
  assert.equal(agentProjectError(new Error('연결 프로그램을 확인한 뒤 다시 시도해 주세요.')), '연결 프로그램을 확인한 뒤 다시 시도해 주세요.');
});

/** A bridge of one's own: it keeps who has what as the real one does, and every call is written down. */
function bench({ all = [], work = [], stop = async () => true, folder = () => null, fail = {} } = {}) {
  const calls = [], told = [], at = { open: true, work, draws: 0 };
  let made = 0;
  const call = (name, act) => async (body) => { calls.push([name, body]); if (fail[name]) throw Object.assign(new Error(fail[name]), { code: fail[name] }); return act(body); };
  const view = ({ projectId, title, name }) => ({ projectId, title, status: name ? 'connected' : 'no-folder' });
  const entrust = ({ agentId, projectId, title, folder: name }) => {
    let row = all.find(item => (projectId ? item.projectId === projectId : name ? item.name === name : item.title === title));
    if (!row) all.push(row = project(`new-${made += 1}`, title || name, { folder: name || null }));
    if (name && !row.name) Object.assign(row, { name, displayPath: `/일/${name}` });
    if (!row.agents.some(item => item.agentId === agentId)) row.agents.push(by(agentId, 100 + made));
    return view(row);
  };
  const service = { listProjects: call('listProjects', () => structuredClone({ projects: all })), listAgentProjects: call('listAgentProjects', ({ agentId }) => ({ agentId, projects: entrustedTo(all, agentId).map(view) })),
    entrustProject: call('entrustProject', entrust), renameProject: call('renameProject', ({ projectId, title }) => { all.find(item => item.projectId === projectId).title = title; }),
    withdrawProject: call('withdrawProject', ({ agentId, projectId }) => { const row = all.find(item => item.projectId === projectId); row.agents = row.agents.filter(item => item.agentId !== agentId); row.withdrawn.push(by(agentId)); return { withdrawn: true }; }) };
  const prepareFolder = async (agentId) => { const name = folder(); return name && { displayPath: `/일/${name}`, cancel: () => calls.push(['cancel', name]), consume: call('consume', fields => entrust({ agentId, ...fields, folder: name })) }; };
  const projects = createAgentProjects({ service: () => service, prepareFolder, work: () => at.work, stop: async (threadId) => { calls.push(['stop', threadId]); return stop(threadId); }, changed: () => { at.draws += 1; }, tell: words => told.push(words), open: () => at.open });
  const asked = name => calls.filter(row => row[0] === name).map(row => row[1]);
  return { projects, all, at, calls, told, asked };
}

test('a project that is there is entrusted with one press, taken back with one, and entrusted again', async () => {
  const { projects, asked, at } = bench({ all: [project('a', '하늘테크 제어반', { boardIds: ['b1'] })] });
  projects.begin('jian');
  await projects.read();
  assert.deepEqual([titles(projects.view('jian').entrusted), titles(projects.view('jian').entrustable)], [[], ['하늘테크 제어반']]);
  assert.equal(await projects.entrust('a'), true);
  assert.deepEqual([titles(projects.view('jian').entrusted), titles(projects.view('jian').entrustable), projects.form().said], [['하늘테크 제어반'], [], '맡겼습니다: 하늘테크 제어반']);
  await projects.withdraw('a');
  assert.deepEqual([titles(projects.view('jian').entrusted), titles(projects.view('jian').entrustable), projects.form().said], [[], ['하늘테크 제어반'], '거뒀습니다: 하늘테크 제어반. 나눈 이야기와 파일은 그대로 있습니다.']);
  assert.deepEqual([asked('entrustProject'), asked('withdrawProject')], [[{ agentId: 'jian', projectId: 'a' }], [{ agentId: 'jian', projectId: 'a' }]]);
  assert.ok(at.draws > 3);
});

test('a new one: the name of the folder is there and can be changed; a name alone is enough; nothing at all is not', async () => {
  let name = '바다산업 배선';
  const { projects, asked, calls } = bench({ folder: () => name });
  projects.begin('jian');
  await projects.pick();
  assert.deepEqual([projects.form().name, projects.form().picked.path], ['바다산업 배선', '/일/바다산업 배선']);
  name = '하늘테크 제어반';
  await projects.pick();
  assert.equal(projects.form().name, '하늘테크 제어반', 'the other folder brings its own name');
  assert.deepEqual(calls.filter(row => row[0] === 'cancel'), [['cancel', '바다산업 배선']]);
  projects.typed('제어반 공사');
  name = null;
  await projects.pick();
  assert.deepEqual([projects.form().name, projects.form().picked.name, projects.form().error], ['제어반 공사', '하늘테크 제어반', ''], 'the window shut without a choice changes nothing');
  await projects.entrustNew();
  assert.deepEqual([asked('consume'), projects.form().name, projects.form().picked], [[{ title: '제어반 공사' }], '', null]);
  assert.deepEqual(projects.view('jian').entrusted.map(row => [row.title, row.folder]), [['제어반 공사', '하늘테크 제어반']]);
  projects.typed('  12월   마감 ');
  await projects.entrustNew();
  assert.deepEqual(asked('entrustProject'), [{ agentId: 'jian', title: '12월 마감' }]);
  assert.deepEqual(projects.view('jian').entrusted.map(row => [row.title, row.state])[1], ['12월 마감', 'no-folder']);
  assert.equal(await projects.entrustNew(), false);
  assert.equal(projects.form().error, text.nothing);
  name = '12월';
  const made = projects.view('jian').entrusted[1].projectId;
  await projects.pick(made);
  assert.deepEqual([asked('consume').at(-1), projects.view('jian').entrusted[1].folder, projects.form().said], [{ projectId: made }, '12월', '폴더를 이었습니다: 12월 마감'], 'a folder is joined to it later');
});

test('a Korean folder name as the Mac hands it over, every syllable taken apart, is the name it looks like', async () => {
  // What the bridge answers: a name that was typed is put together, the folder is what the disk says, and the project a Board named after its folder is called that too.
  const apart = '바다산업 배선'.normalize('NFD'), board = project('b', '하늘테크 제어반'.normalize('NFD'), { boardIds: ['b1'] });
  assert.notEqual(apart, '바다산업 배선');
  const { projects, asked, all } = bench({ all: [board], folder: () => apart });
  projects.begin('jian');
  await projects.pick();
  assert.deepEqual([projects.form().name, projects.form().picked.name, projects.form().picked.path], ['바다산업 배선', '바다산업 배선', `/일/${apart}`]);
  await projects.entrustNew();
  assert.deepEqual([asked('consume'), projects.form().said], [[{ title: '바다산업 배선' }], '맡겼습니다: 바다산업 배선']);
  assert.equal(all.at(-1).name, apart, 'the folder itself is left as it is');
  assert.deepEqual([...projects.view('jian').entrusted, ...projects.view('jian').entrustable].map(row => [row.title, row.folder]), [['바다산업 배선', ''], ['하늘테크 제어반', '']], 'a name is not said twice');
  // Taken back and picked again, it is not a project under another name either.
  await projects.withdraw(all.at(-1).projectId);
  await projects.pick();
  await projects.entrustNew();
  assert.equal(projects.form().said, '맡겼습니다: 바다산업 배선');
  projects.naming(all.at(-1).projectId);
  projects.form().naming.title = apart;
  await projects.rename();
  assert.deepEqual(asked('renameProject'), [], 'the same name asks for nothing');
});

test('a folder that is a project already keeps its name, and that is said', async () => {
  const { projects } = bench({ all: [project('a', '하늘테크 제어반', { boardIds: ['b1'] })], folder: () => '하늘테크 제어반' });
  projects.begin('jian');
  await projects.pick();
  projects.typed('제어반 새 이름');
  await projects.entrustNew();
  assert.equal(projects.form().said, '이 폴더는 이미 ‘하늘테크 제어반’ 프로젝트입니다. 그 이름으로 맡겼습니다.');
});

test('a name alone does not make a second project of the same name: the one there is is entrusted, and that is said', async () => {
  const { projects, asked, all } = bench({ all: [project('a', '하늘테크 제어반', { boardIds: ['b1'], folder: 'haneul-2026' }), project('n', '12월 마감', { folder: null, agents: [by('seoyeon')] }), project('s1', '사진', { boardIds: ['b2'], under: '2025/' }), project('s2', '사진', { boardIds: ['b3'], under: '2026/' })] });
  const write = async (name) => { projects.typed(name); await projects.entrustNew(); return [projects.form().said || projects.form().error, projects.form().name]; };
  projects.begin('jian');
  await projects.read();
  assert.deepEqual(await write(' 하늘테크  제어반 '), ['이미 있는 프로젝트로 맡겼습니다: 하늘테크 제어반 (폴더 haneul-2026)', '']);
  assert.deepEqual(await write('12월 마감'.normalize('NFD')), ['이미 있는 프로젝트로 맡겼습니다: 12월 마감', '']);
  assert.deepEqual(asked('entrustProject'), [{ agentId: 'jian', projectId: 'a' }, { agentId: 'jian', projectId: 'n' }]);
  assert.deepEqual(await write('하늘테크 제어반'), ['이미 맡긴 프로젝트입니다: 하늘테크 제어반', '하늘테크 제어반'], 'what was written stays, to be made another name');
  assert.deepEqual(await write('사진'), [text.several, '사진']);
  assert.deepEqual([asked('entrustProject').length, all.length], [2, 4]);
  assert.deepEqual(await write('사진 정리'), ['맡겼습니다: 사진 정리', '']);
});

test('a step that fails says so and leaves what was written; what was typed is not lost', async () => {
  const { projects } = bench({ fail: { entrustProject: 'INVALID_PROJECT_REQUEST' } });
  projects.begin('jian');
  projects.typed('급여');
  assert.equal(await projects.entrustNew(), false);
  assert.deepEqual([projects.form().name, projects.form().error, projects.form().busy], ['급여', '프로젝트 이름은 120자까지, 한 줄로 적어 주세요.', false]);
});

test('with work going on it is asked first: nothing is taken back and nothing is stopped until it is answered', async () => {
  const { projects, asked, at } = bench({ all: [project('a', '하늘테크 제어반', { agents: [by('jian')] })], work: [{ threadId: 't1', name: '선반 단가', word: '답변 작성 중' }] });
  projects.begin('jian');
  await projects.read();
  await projects.withdraw('a');
  assert.deepEqual([projects.form().asking.projectId, projects.form().asking.rooms.length, asked('withdrawProject'), asked('stop')], ['a', 1, [], []]);
  await projects.answer();
  assert.deepEqual([projects.form().asking, asked('withdrawProject')], [null, []]);
  // Finished first: it stays until the work is over, and then it goes by itself.
  await projects.withdraw('a');
  await projects.answer('finish');
  assert.deepEqual([asked('withdrawProject'), asked('stop'), projects.view('jian').entrusted[0].leaving.stopped, projects.waiting()], [[], [], false, true]);
  await projects.settle();
  assert.deepEqual(asked('withdrawProject'), []);
  at.work = [];
  await projects.settle();
  assert.deepEqual([asked('withdrawProject').length, projects.view('jian').entrusted, projects.waiting(), projects.form().said], [1, [], false, '거뒀습니다: 하늘테크 제어반. 나눈 이야기와 파일은 그대로 있습니다.']);
});

test('stopped: it is taken back once the work has really ended; a stop that was not taken leaves it as it is', async () => {
  const make = took => bench({ all: [project('a', '하늘테크 제어반', { agents: [by('jian')] })], work: [{ threadId: 't1' }, { threadId: 't2', projectId: 'b' }], stop: async () => took });
  const refused = make(false);
  refused.projects.begin('jian');
  await refused.projects.read();
  await refused.projects.withdraw('a');
  assert.equal(await refused.projects.answer('stop'), false);
  assert.deepEqual([refused.asked('stop'), refused.asked('withdrawProject'), refused.projects.form().error, refused.projects.waiting()], [['t1'], [], '일을 멈추지 못해 거두지 않았습니다.', false]);
  const taken = make(true);
  taken.projects.begin('jian');
  await taken.projects.read();
  await taken.projects.withdraw('a');
  await taken.projects.answer('stop');
  assert.deepEqual([taken.asked('stop'), taken.asked('withdrawProject'), taken.projects.view('jian').entrusted[0].leaving.stopped], [['t1'], [], true]);
  taken.projects.keep('a');
  taken.at.work = [];
  await taken.projects.settle();
  assert.deepEqual(taken.asked('withdrawProject'), [], 'thought better of');
  await taken.projects.withdraw('a');
  assert.equal(taken.asked('withdrawProject').length, 1);
});

test('done while the window is shut, it is told outside; work that ends while the question stands is not waited for', async () => {
  const { projects, at, told } = bench({ all: [project('a', '하늘테크 제어반', { agents: [by('jian')] })], work: [{ threadId: 't1' }] });
  projects.begin('jian');
  await projects.read();
  await projects.withdraw('a');
  at.work = [];
  at.open = false;
  await projects.answer('finish');
  assert.deepEqual([told, projects.waiting()], [['거뒀습니다: 하늘테크 제어반. 나눈 이야기와 파일은 그대로 있습니다.'], false]);
});

test('the list is read once, again after a while when it could not be, and draws only when it changed', async () => {
  let clock = 1000, broken = true;
  const calls = [], draws = [];
  const projects = createAgentProjects({ service: () => ({ listProjects: async () => { calls.push(1); if (broken) throw new Error('x'); return { projects: [] }; } }), prepareFolder: null, changed: () => draws.push(projects.status()), now: () => clock });
  projects.need(); projects.need();
  await tick();
  projects.need();
  await tick();
  assert.deepEqual([calls.length, draws], [1, ['failed']]);
  clock += 10001; broken = false;
  projects.need();
  await tick();
  projects.need();
  await projects.read();
  assert.deepEqual([calls.length, draws], [3, ['failed', 'ready']]);
});

test('another name', async () => {
  const { projects, asked } = bench({ all: [project('a', '제어반', { agents: [by('jian')] })] });
  projects.begin('jian');
  await projects.read();
  projects.naming('a');
  assert.deepEqual(projects.form().naming, { projectId: 'a', title: '제어반' });
  projects.form().naming.title = ' 하늘테크  제어반 ';
  await projects.rename();
  assert.deepEqual([asked('renameProject'), projects.view('jian').entrusted[0].title, projects.form().naming], [[{ projectId: 'a', title: '하늘테크 제어반' }], '하늘테크 제어반', null]);
  projects.naming('a');
  await projects.rename();
  assert.equal(asked('renameProject').length, 1, 'the same name asks for nothing');
});

test('a picked folder goes to the Agent it was picked for, once, and to nobody when it was let go', async () => {
  const calls = [];
  const service = { openPickerChannel: async () => ({ token: 't', expiresAt: Date.now() + 60000 }), beginPicker: async (body) => { calls.push(['begin', body]); return { requestId: 'q', expiresAt: Date.now() + 60000 }; },
    completePicker: async (body) => { calls.push(['complete', body]); return body.cancelled ? { cancelled: true } : { selectionId: 's', expiresAt: Date.now() + 60000 }; },
    entrustProject: async (body, options) => { calls.push(['entrust', body, options.headers]); return { projectId: 'p', title: body.title || '배선' }; }, attachProject: async () => { throw new Error('not a room'); } };
  let path = '/일/배선';
  const pickers = createEGDeskNativeFilePickers({ service, pickDirectory: async () => path });
  const picked = await pickers.prepareAgentProjectFolder({ agentId: 'jian' });
  assert.equal(picked.displayPath, '/일/배선');
  assert.equal((await picked.consume({ title: '바다산업 배선' })).title, '바다산업 배선');
  assert.deepEqual(calls.at(-1), ['entrust', { title: '바다산업 배선', agentId: 'jian', selectionId: 's' }, { 'X-EGDesk-Picker-Channel': 't' }]);
  await assert.rejects(picked.consume({}), { code: 'PICKER_PREPARATION_USED' });
  path = null;
  assert.equal(await pickers.prepareAgentProjectFolder({ agentId: 'jian' }), null);
  assert.deepEqual(calls.at(-1), ['complete', { requestId: 'q', cancelled: true }]);
  await assert.rejects(pickers.prepareAgentProjectFolder({ agentId: '' }), TypeError);
  for (const [name, route] of [['entrustProject', 'entrust'], ['withdrawProject', 'withdraw'], ['renameProject', 'rename'], ['listAgentProjects', 'agent'], ['listProjects', 'list'], ['bindAgentProjectRoom', 'bind-room']]) assert.equal(EGDESK_FILE_CLIENT_ENDPOINTS[name], `/v1/files/projects/${route}`);
});

test('nothing of it is kept or drawn by the module', () => {
  const source = fs.readFileSync(new URL('../overlay/resources/EGDeskAgentProjects.sys.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /document\.|localStorage|Services\.|fetch\(|setInterval/);
});
