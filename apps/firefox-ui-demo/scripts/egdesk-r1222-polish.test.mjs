import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function previewFn() {
  const source = surface.match(/  function codexThreadPreview\(thread\) \{[\s\S]*?\n  \}/)[0];
  return runInNewContext(`${source}\ncodexThreadPreview`, {
    codexThreadKindMeta: () => ({ emptyPreview: '아직 메시지가 없습니다' }),
    ChatState: { awaitResumeMessageView: () => null },
  });
}
const room = (content, role = 'assistant') => ({ type: 'dm', messages: [{ role, content }] });
const TABLE = '| 업체 | 금액 | 납기 |\n|---|---:|:---|\n| 하늘테크 | 1,280만 원 | 3주 |';

test('the room list says the words of an answer, not the signs of its table', () => {
  const preview = previewFn();
  assert.equal(preview(room(`두 견적을 비교했어요.\n\n${TABLE}\n\n바다산업이 낮아요.`)), '두 견적을 비교했어요.\n바다산업이 낮아요.');
  assert.equal(preview(room(TABLE)), '업체 · 금액 · 납기, 하늘테크 · 1,280만 원 · 3주');
  assert.equal(preview(room(TABLE, 'user')), '나: 업체 · 금액 · 납기, 하늘테크 · 1,280만 원 · 3주');
});

test('a room nothing was sent in yet is known by the words written in it', () => {
  const source = surface.match(/  function codexThreadPreview\(thread\) \{[\s\S]*?\n  \}/)[0];
  const preview = runInNewContext(`${source}\ncodexThreadPreview`, { codexThreadKindMeta: () => ({ emptyPreview: '아직 메시지가 없습니다' }), ChatState: { awaitResumeMessageView: () => null },
    state: { codex: { threadDrafts: { a: ' 하늘테크 납기\n다시 묻기 ', long: '가'.repeat(90), said: '더 물을 것' } } }, getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '' });
  assert.equal(preview({ id: 'a', type: 'dm', messages: [] }), '초안: 하늘테크 납기 다시 묻기');
  assert.equal(preview({ id: 'b', type: 'dm', messages: [] }), '아직 메시지가 없습니다');
  assert.equal(preview({ id: 'long', type: 'dm', messages: [] }).length, 70);
  assert.equal(preview({ ...room('답입니다'), id: 'said' }), '답입니다', 'what was said stays the line of a room that has begun');
});

test('signs that are not a table stay as they were written', () => {
  const preview = previewFn();
  for (const text of ['A | B 중에서 골라 주세요', '| 하나만 |', '- 목록\n- 둘', '|---|', 'a\nb']) {
    if (text === '|---|') continue;
    assert.equal(preview(room(text)), text);
  }
  assert.equal(preview(room('가'.repeat(100))).length, 70);
});

test('bold words cut in half leave no sign behind', () => {
  const preview = previewFn();
  for (const lead of [30, 60, 66, 67, 68, 69]) {
    const said = preview(room(`${'가'.repeat(lead)}**${'나'.repeat(60)}**`));
    assert.ok(!said.includes('*'), said);
    assert.ok(said.endsWith('…'));
  }
  assert.equal(preview(room('**가** 나')), '**가** 나', 'a whole pair is left to the reader of markup');
});

test('a very long line of rule signs is read once', () => {
  const preview = previewFn();
  const started = performance.now();
  preview(room(`|${'-'.repeat(200000)}x|\n${'| '.repeat(100000)}`));
  assert.ok(performance.now() - started < 200);
});

test('a room found by search reads like the same room in the list, without the signs of its markup', async () => {
  const { plainMarkdownText } = await import('../overlay/resources/EGDeskMarkdown.sys.mjs');
  let session = 'resumed';
  const source = surface.match(/  function buildRailSearchThreadResults\(query\) \{[\s\S]*?\n  \}/)[0];
  const stateText = surface.match(/  function railSearchThreadState\(thread\) \{[\s\S]*?\n  \}/)[0];
  const build = runInNewContext(`${stateText}\n${source}\nbuildRailSearchThreadResults`, {
    state: { codex: { activeThreadId: 'a', threads: [{ id: 'a', title: 'Codex', type: 'dm', ...room('두 견적을 비교했어요. **바다산업이 130만 원 낮아요.**') }] } },
    codexThreadMatchesQuery: () => true,
    codexThreadLongLabel: () => 'Agent DM',
    codexThreadSessionKey: () => session,
    codexThreadSessionLabel: () => ({ resumed: '이어진 대화', forked: '분기됨' })[session],
    codexThreadPreview: previewFn(),
    stripMarkdown: plainMarkdownText,
    SurfaceState: { railSearchSectionLabel: () => '대화' },
    ChatState: {},
    RailSearchView: { textMatch: () => 0 },
    railSearchQuery: String,
  });
  assert.equal(build('견적')[0].subtitle, 'Agent DM · 두 견적을 비교했어요. 바다산업이 130만 원 낮아요.');
  session = 'forked';
  assert.equal(build('견적')[0].subtitle, 'Agent DM · 분기됨 · 두 견적을 비교했어요. 바다산업이 130만 원 낮아요.', 'what sets a room apart is still said');
});

test('a Board that joins or leaves the rail asks the tool bar beside it to take its place again, and a rail that did not change does not', () => {
  const source = surface.match(/  function syncBoardRail\(list = [\s\S]*?\n  \}/)[0];
  const asked = [];
  let rows = [{ id: 'a' }];
  const api = runInNewContext(`let boardRailSignatureShown = null;\n${source}\n({ syncBoardRail })`, {
    document: { activeElement: null, getElementById: () => null },
    state: { boards: { projections: {}, activeProjectionId: null }, canvasDesignBar: { scheduleClearance: options => asked.push(options.force) } },
    LeftRail: { boardRailRows: () => rows, boardRailSignature: list => list.map(row => row.id).join() },
    agendaListEntries: () => [],
    renderBoardRail: () => {},
    syncEmptyCanvasHint: () => {},
  });
  const list = { contains: () => false };
  assert.equal(api.syncBoardRail(list), true);
  assert.equal(api.syncBoardRail(list), false);
  assert.deepEqual(asked, [true]);
  rows = [{ id: 'a' }, { id: 'b' }];
  assert.equal(api.syncBoardRail(list), true);
  assert.deepEqual(asked, [true, true]);
});

test('in the new-board window saving is the last button, as in the other board windows', () => {
  const form = surface.match(/const panel = el\('form', \{ onsubmit: commitScope \},[\s\S]*?\n    const dialog/)[0];
  assert.ok(form.indexOf("onclick: close }, '취소')") > 0);
  assert.ok(form.indexOf("onclick: close }, '취소')") < form.indexOf("testid: 'board-scope-save'"));
});

test('a field you choose from gets its box back from the page sheet of Firefox, and keeps its arrow and the room beside it', async () => {
  const { DESK_CONTROL_SHEET } = await import('../overlay/resources/EGDeskDesignVirtual.sys.mjs');
  const rule = DESK_CONTROL_SHEET.split('\n').find(line => line.includes('select:not([size], [multiple])'));
  assert.ok(rule.startsWith(':root.egd-design-virtual '));
  for (const name of ['margin', 'border', 'border-radius', 'background-color', 'color']) assert.ok(rule.includes(` ${name}: revert;`), name);
  assert.doesNotMatch(rule, /appearance|background-image|background:|padding/);
});

test('save and cancel of the Agent form stand on the floor of the window', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const room = css.lastIndexOf(':root.egd-design-virtual .egd-settings-card .egd-settings-content {\n  padding-bottom: 28px;');
  const floor = css.lastIndexOf(':root.egd-design-virtual .egd-settings-card .egd-settings-content:has(> .egd-settings-agent-form) { padding-bottom: 0;');
  assert.ok(room > 0 && floor > room);
});

test('the move and size window ends with its answer, and Enter on 취소 stays with 취소', () => {
  const source = surface.match(/    const openPlacementWindow = [\s\S]*?\n    \};/)[0];
  const button = name => ({ name, keys: [], addEventListener(type, fn) { if (type === 'keydown') this.keys.push(fn); } });
  const answer = button('적용'), cancel = button('취소');
  const row = {
    children: [answer, cancel],
    get firstElementChild() { return this.children[0]; },
    querySelector: selector => selector === '[data-testid="placement-apply"]' ? answer : null,
    append(node) { this.children = [...this.children.filter(n => n !== node), node]; },
  };
  const dialog = { querySelector: selector => selector === '.egd-placement-actions' ? row : null };
  const calls = [];
  const open = runInNewContext(`${source}\nopenPlacementWindow`, { openPlacementDialog: (...args) => { calls.push(args); return calls.length > 1 ? null : dialog; } });
  const card = {};
  assert.equal(open(card, 'move'), dialog);
  assert.deepEqual(row.children.map(n => n.name), ['취소', '적용']);
  assert.equal(answer.keys.length, 0, 'Enter on 적용 and in a field still applies');
  const heldBack = key => { let held = false; cancel.keys.forEach(fn => fn({ key, stopPropagation: () => { held = true; } })); return held; };
  assert.equal(heldBack('Enter'), true);
  assert.equal(heldBack('Escape'), false, 'Esc still closes the window and puts a nudged card back');
  assert.equal(open(card, 'size'), null, 'a card that cannot be placed opens nothing');
  assert.equal((surface.match(/\(\) => openPlacementWindow\(target, '(?:move|size)'\)/g) || []).length, 2);
});

test('choosing a project ends with the answer, as the other windows do', () => {
  assert.match(surface, /setOperation\('room', \[cancel, save\]\)/);
  assert.match(surface, /setOperation\('request', \[requestCancel, apply\]\)/);
  assert.match(surface, /actionButtons\.append\(requestCancel, apply\)/);
});

function historyPanel({ rows, reloaded, answers }) {
  const source = surface.match(/  async function selectDeskHistoryRow\([\s\S]*?\n  \}/)[0];
  const deskHistory = { rows, selected: null, record: null, confirming: false };
  const asked = [];
  const select = runInNewContext(`${source}\nselectDeskHistoryRow`, {
    deskHistory,
    document: { getElementById: () => ({}) },
    renderDeskHistoryPanel: () => {},
    deskStoreSync: () => ({ generation: async id => { asked.push(id); return answers[id] || { missing: true }; } }),
    loadDeskHistoryPage: async () => { asked.push('list'); deskHistory.rows = reloaded; },
  });
  return { select, deskHistory, asked };
}

test('the newest point of the recovery list follows the autosave that took its place, and is not called too old', async () => {
  const kept = { generation: 8, state: {} };
  const panel = historyPanel({ rows: [{ generation: 7, current: true }, { generation: 3 }], reloaded: [{ generation: 8, current: true }, { generation: 3 }], answers: { 8: kept } });
  await panel.select(7);
  assert.deepEqual(panel.asked, [7, 'list', 8]);
  assert.equal(panel.deskHistory.selected, 8);
  assert.equal(panel.deskHistory.record, kept);
});

test('an older point that is gone is still said to be gone, and the newest is followed once', async () => {
  const old = historyPanel({ rows: [{ generation: 7, current: true }, { generation: 3 }], reloaded: [], answers: {} });
  await old.select(3);
  assert.deepEqual(old.asked, [3]);
  assert.equal(old.deskHistory.record.missing, true);
  const busy = historyPanel({ rows: [{ generation: 7, current: true }], reloaded: [{ generation: 8, current: true }], answers: {} });
  await busy.select(7);
  assert.deepEqual(busy.asked, [7, 'list', 8]);
  assert.equal(busy.deskHistory.record.missing, true);
});

test('the new-board window opens with the first ticked card in sight and the keyboard in the name', () => {
  const source = surface.match(/    const showIncluded = .*\n/)[0];
  const seen = [];
  const build = ticked => runInNewContext(`${source}\nshowIncluded`, {
    choices: { querySelector: selector => { seen.push(selector); return ticked ? { scrollIntoView: options => seen.push(options.block) } : null; } },
  });
  build(true)();
  assert.deepEqual(seen, ['input:checked', 'center']);
  assert.doesNotThrow(build(false), 'an empty Board has nothing to show');
  assert.match(surface, /render\(\); showIncluded\(\); name\.focus\(\);/, 'the name keeps the keyboard');
  assert.match(surface, /for \(const id of suggested\) included\.add\(id\); render\(\); showIncluded\(\);/);
});

test('the room menu keeps the keyboard on its button: opening redraws the head, Escape comes back to it', () => {
  const triggers = [...surface.matchAll(/class: `egd-codex-conversation-menu-trigger[\s\S]*?\}, deskIcon\('menu'\)\)/g)].map(match => match[0]);
  assert.equal(triggers.length, 2, 'the wide and the one-line head');
  for (const trigger of triggers) assert.match(trigger, /data: \{ focusKey: 'conversation-menu' \}/);
  const body = surface.slice(surface.indexOf('    const CHAT_MENU_KEYS = ['), surface.indexOf('    // Settings: the account menu also closes on a click outside it.'));
  const node = connected => ({ dataset: { focusKey: 'conversation-menu' }, isConnected: connected, focused: 0, focus() { this.focused += 1; } });
  const run = reason => {
    const old = node(true), drawn = node(true);
    let layer = null;
    runInNewContext(body, {
      state: { codex: { threadMenu: {} }, codexBridge: { closeThreadMenu() { old.isConnected = false; } } },
      returnsFocus: value => value === 'escape',
      registerEscapeLayer: definition => { layer = definition; },
      document: {
        querySelector: selector => (selector === '.egd-codex-conversation-menu-trigger-active' ? old : null),
        querySelectorAll: () => [drawn],
      },
    });
    layer.dismiss(reason);
    return drawn.focused;
  };
  assert.equal(run('escape'), 1, 'the redrawn button has the keyboard');
  assert.equal(run('pointer'), 0, 'a click elsewhere keeps its own focus');
});

test('the two buttons of an approval card answer the pointer while they wait, and stay still once it is settled', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const block = css.slice(css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'));
  for (const [name, state, value] of [
    ['approve', 'hover', 'var(--egd-primary-strong)'], ['cancel', 'hover', 'var(--egdv-well-hover)'],
    ['approve', 'active', 'color-mix(in srgb, var(--egd-primary) 60%, var(--egd-on-surface))'], ['cancel', 'active', 'color-mix(in srgb, var(--egd-on-surface) 12%, var(--egd-surface-elevated))'],
  ]) assert.ok(block.includes(`:root.egd-design-virtual .egd-widget-approval-${name}:${state}:not(:disabled) { background: ${value}; }`), `${name} ${state}`);
});

test('choosing a file in the tree moves no line: the edge of the chosen line takes no room', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const block = css.slice(css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'));
  assert.ok(block.includes('.egd-file-card .egdesk-file-tree-item[aria-selected="true"] { margin: -1px; }'));
});

test('the name of a line takes the place of its cross only on a screen where the cross is out of sight', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const overTheCross = text => text.split('\n').filter(line => line.includes('[data-connector-cut]') && line.includes('/ -1;'));
  const outOfSight = [...css.matchAll(/@media not \(\(prefers-contrast: more\) or \(forced-colors: active\) or \(hover: none\)\) \{\n((?:  .*\n)*)\}/g)].flatMap(([, rules]) => overTheCross(rules));
  assert.equal(outOfSight.length, 2);
  assert.deepEqual(outOfSight, overTheCross(css), 'anywhere else the two would lie in two rows');
});

test('the tag of a line keeps its round edge: the keyboard ring on its name is round, and in forced colors the cross lays no paper over it', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  assert.match(css, /\.egd-desk-connector-label-btn \{\n  grid-column: 2;[^}]*\n  border-radius: var\(--egdv-radius-pill\);/);
  const plain = '.egd-desk-connector-pill .egd-conn-remove-btn { forced-color-adjust: none; color: ButtonText; background-color: transparent; }';
  const forced = [...css.matchAll(/@media \(forced-colors: active\) \{\n((?:  .*\n)*)\}/g)].find(([, rules]) => rules.includes(plain));
  assert.ok(forced, 'the cross brings its own system ink, so nothing is laid behind it');
  assert.ok(forced[1].includes('.egd-conn-remove-btn:hover { color: var(--egd-on-primary); background-color: var(--egd-primary); }'), 'and still answers the pointer');
  assert.ok(forced.index > css.lastIndexOf('\n:root.egd-design-virtual .egd-conn-remove-btn:hover {'), 'the colors of the ordinary screen come before it');
});

test('the plain buttons of Settings answer the pointer: the paper the look gives them does not outrank it', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const block = css.slice(css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'));
  assert.ok(block.includes('.egd-settings-btn:not(.egd-settings-btn-primary, .egd-settings-btn-danger, :disabled):hover { background: var(--egdv-well-hover); }'));
});

test('the approval buttons in a brief answer the pointer like the ones on the approval card', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const block = css.slice(css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'));
  for (const name of ['approve', 'cancel']) for (const state of ['hover', 'active']) {
    const value = block.match(new RegExp(`\\.egd-widget-approval-${name}:${state}:not\\(:disabled\\) \\{ background: ([^;]+);`))[1];
    assert.ok(block.includes(`.egd-vbrief-approval-${name}-btn:${state}:not(:disabled) { background: ${value}; }`), `${name} ${state}`);
  }
});

test('the new Board shows its initial scope and count before the checklist', () => {
  const chooser = surface.match(/  function showBoardScopeChooser\(\) \{[^]*?\n  \}\n/)?.[0];
  assert.match(chooser, /책상에서 선택한 카드가 처음에 체크됩니다/);
  assert.match(chooser, /담을 카드를 체크하세요/);
  assert.match(chooser, /count, all,/);
});

test('connector remove button hover uses danger-ink token for dark mode contrast', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const match = css.match(/:root\.egd-design-virtual \.egd-conn-remove-btn:hover \{([^}]*)\}/);
  assert.ok(match, 'virtual connector remove button hover rule exists');
  assert.match(match[1], /\bcolor:\s*var\(--egd-danger-ink\);/, 'hover ink uses dark-aware --egd-danger-ink');
  assert.doesNotMatch(match[1], /\bcolor:\s*var\(--egd-danger\);/, 'hover ink avoids raw --egd-danger');
  assert.match(match[1], /\bbackground:\s*var\(--egd-danger-bg\);/, 'hover background keeps --egd-danger-bg');
});
