import test from 'node:test';
import { getEventListeners } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ontologySurfacePath = path.join(appDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const bridgePath = path.join(appDir, 'helper/codex-bridge-server.mjs');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');

test('codex-bridge-server wires live Agent Wiki W0-W5 runtime, workflow event bus auto-ingest, HTTP routes, /health, and clean shutdown', () => {
  const src = fs.readFileSync(bridgePath, 'utf8');
  assert.match(src, /import\s*\{\s*createAgentWikiRuntime,\s*createAgentWikiHttpHandler\s*\}\s*from\s*'\.\/agent-wiki-runtime\.mjs'/);
  assert.match(src, /agentWikiRuntime\.attachWorkflowEventBus\(workflow\.bus,\s*\{\s*owner:\s*'egdesk-local'\s*\}\)/);
  assert.match(src, /if\s*\(await handleAgentWikiHttp\(req,\s*res,\s*url\)\)\s*return/);
  assert.match(src, /agentWiki:\s*\{\s*ready:\s*agentWikiEnabled,\s*api:\s*agentWikiEnabled\s*\?\s*'\/v1\/agent-wiki'\s*:\s*null\s*\}/);
  assert.match(src, /agentWikiRuntime\?\.close\?\.\(\)/);
});

test('EGDeskSurfaceOntology exposes calm Agent Wiki (기억) tab inside existing segmented switcher (One Job, One Home)', () => {
  const src = fs.readFileSync(ontologySurfacePath, 'utf8');
  assert.match(src, /testid:\s*'ontology-view-tab-wiki'/);
  assert.match(src, /\/v1\/agent-wiki\/index\?limit=60/);
  assert.match(src, /\/v1\/agent-wiki\/health/);
  assert.match(src, /\/v1\/agent-wiki\/org-share/);
  assert.match(src, /\/v1\/agent-wiki\/forget/);
  assert.match(src, /testid:\s*'ontology-agent-wiki-panel'/);
  assert.match(src, /testid:\s*'ontology-agent-wiki-share'/);
  assert.match(src, /testid:\s*'ontology-agent-wiki-forget'/);
  // Zero em-dashes in newly added UI copy
  const idx = src.indexOf('agentWikiBridgeFetch');
  assert.ok(idx > 0);
  const tailSlice = src.slice(idx, idx + 9000);
  assert.equal(tailSlice.includes('\u2014'), false);
});

test('Agent Wiki sub-view CSS lives inside EGD-DESIGN-VIRTUAL before REVEAL using design tokens only', () => {
  const css = fs.readFileSync(cssPath, 'utf8');
  const vBegin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const rStart = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  const wikiIdx = css.indexOf('.egd-ontology-wiki-list');
  assert.ok(wikiIdx > vBegin && wikiIdx < rStart, 'Agent Wiki CSS must stay inside EGD-DESIGN-VIRTUAL before REVEAL');
  const slice = css.slice(wikiIdx, css.indexOf('/* EGD-DESIGN-V9-OVERLAYHYGIENE-END */'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(slice), false, 'token-only colors (zero raw hex)');
  assert.equal(/!important/.test(slice), false, 'zero !important');
});

import os from 'node:os';
import { createAgentWikiRuntime, createAgentWikiHttpHandler } from '../helper/agent-wiki-runtime.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

// Only the window and DOM are stand-ins. Exercise the production card, including
// its actual row handlers, against the HTTP handler and a disposable SQLite store.
const settle = () => new Promise((resolve) => setImmediate(resolve));
const rule = { agentId: 'agent-main', sourcePattern: 'file://plans/*' };
// A real input event targets the focused control, including its live selection.
function typeSearch(input, value, composing = false) {
  input.focus();
  if (composing) input.oncompositionstart();
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.oninput({ target: input, isComposing: composing });
}
async function mountWiki(t) {
  const dataDir = fs.mkdtempSync(path.join(process.env.EGDESK_TEST_TMPDIR || os.tmpdir(), 'wiki-ui-'));
  const runtime = createAgentWikiRuntime({ dataDir });
  const cleanup = [];
  const oldDocument = globalThis.document;
  t.after(() => {
    cleanup.forEach((fn) => fn());
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
    runtime.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  for (const [id, dir] of [['schedule', 'plans'], ['guide', 'docs']]) {
    runtime.putPage({ id, title: `문서 ${id}`, summary: `요약 ${id}`, body: `본문 ${id}`, sourceRef: `file://${dir}/${id}.md` });
  }
  const handler = createAgentWikiHttpHandler({ runtime, readBody: async (req) => req.body,
    send: (res, status, data) => Object.assign(res, { ok: status === 200, status, data: structuredClone(data) }),
  });
  const calls = [];
  const hooks = {};
  async function fetchAgentWiki(route, { method = 'GET', body } = {}) {
    const url = new URL(route, 'https://fixture.invalid');
    const name = url.pathname.split('/').at(-1);
    calls.push(name);
    const response = {};
    await hooks.before?.(name, url);
    assert.equal(await handler({ method, body }, response, url), true);
    await hooks.after?.(name, response, url);
    return response;
  }
  const graph = { schemaVersion: 3, mapV2: true, nodes: [], snapshots: [], occurrences: [], referenceEdges: [] };
  const profileId = 'a'.repeat(64);
  t.mock.method(globalThis, 'fetch', async (url) => ({ ok: true, headers: { get: () => profileId },
    json: async () => String(url).endsWith('binding.json') ? { version: 1, profileId, token: 'b'.repeat(64) } : graph,
  }));
  const doc = new EventTarget();
  globalThis.document = doc;
  function el(tag, props = {}, ...children) {
    const node = {
      ...props, tagName: tag.toUpperCase(), dataset: props.data || {}, style: {}, children: [], isConnected: true,
      classList: { add() {}, remove() {}, toggle() {}, contains: (name) => props.class?.split(' ').includes(name) },
      addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [],
      querySelector(selector) { return [...this.walk()].find((n) => n.classList.contains(selector.slice(1))) || null; },
      replaceChildren(...cs) { this.children = []; this.append(...cs); },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); },
      setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; }, removeAttribute(k) { delete this[k]; },
      closest(selector) { return selector === '.egd-ontology-card' ? root : null; },
      focus() { doc.activeElement = this; doc.dispatchEvent(new Event('focusin')); },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      get textContent() { return this.children.map((c) => c.textContent ?? c).join(''); },
      set textContent(s) {
        if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = null;
        this.children = s ? [s] : [];
      },
      appendChild(c) {
        if (c && typeof c === 'object') c.parentNode = this;
        if (c != null) this.children.push(c);
        return c;
      },
      append(...cs) { cs.flat().forEach((c) => this.appendChild(c)); },
      *walk() { yield this; for (const c of this.children) if (c.walk) yield* c.walk(); },
      contains(c) { return [...this.walk()].includes(c); },
    };
    node.append(...children);
    return node;
  }
  const content = el('div');
  const root = el('div', {}, content);
  const zone = createOntologyZone({
    el, svgEl: el, fetchAgentWiki, allocCardSeq: () => 1, focusOpenSourceCard: () => null,
    singletonSourceRef: () => ({}), resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    raiseCardZ: () => 1, focusCanvasCard() {}, revealPlacedCanvasCard() {}, syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true },
    spawnDeskWindowShell: () => ({ root, slots: { content, identity: el('div') }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) }),
  });
  const card = zone.spawnOntologyMapCard({ viewMode: 'list' });
  await settle();
  const find = (name, id) => [...root.walk()].find(({ dataset }) => dataset.testid === (name.startsWith('ontology-') ? name : `ontology-agent-wiki-${name}`) && (!id || dataset.entryId === id));
  const click = (name, id) => {
    const node = find(name, id);
    assert.ok(node, `${name} ${id || ''} not found in ${root.textContent}`);
    return node.onclick({ target: node });
  };
  click('ontology-view-tab-wiki');
  await settle();
  assert.ok(find('row', 'schedule'));
  assert.ok(find('row', 'guide'));
  t.after(() => { if (find('ontology-view-tab-list')) click('ontology-view-tab-list'); });
  return { root, find, click, runtime, calls, hooks, state: card._ontologyState._mapV2 };
}

for (const id of ['schedule', 'guide']) {
  test(`Inspect ${id} observes a new ACL: replace the whole list, not just its epoch, and allow re-grant`, async (t) => {
    const { click, runtime, find, state, root } = await mountWiki(t);
    runtime.revokeSourceAcl(rule);
    click('inspect', id);
    await settle();
    assert.equal(root.textContent.includes('schedule'), false);
    assert.deepEqual(state.agentWikiIndex.items, runtime.listIndex().items);
    assert.equal(state.agentWikiHealth.aclEpoch, 2);
    assert.ok(find('row', 'guide'));
    runtime.grantSourceAcl(rule);
    click('refresh');
    await settle();
    click('inspect', 'schedule');
    await settle();
    assert.ok(find('detail').textContent.includes('본문 schedule'));
  });
}

test('Split index and health never publish a revoked row and recover with one bounded read', async (t) => {
  const { calls, click, runtime, hooks, state, root } = await mountWiki(t);
  const gate = Promise.withResolvers();
  hooks.before = (name) => name === 'health' ? gate.promise : undefined;
  click('refresh');
  await settle();
  runtime.revokeSourceAcl(rule);
  gate.resolve();
  await settle();
  assert.equal(root.textContent.includes('schedule'), false);
  assert.equal(state.agentWikiIndex.aclEpoch, 2);
  assert.equal(state.agentWikiHealth.aclEpoch, 2);
  assert.equal(state.agentWikiIndex.count, 1);
  assert.equal(calls.filter((name) => name === 'index').length, 3);
});

test('Persistently split responses fail closed and stop, and a manual refresh can recover', async (t) => {
  const { calls, click, hooks, state, root, find } = await mountWiki(t);
  hooks.after = (name, out) => { if (name === 'health') out.data.stateEpoch++; };
  click('refresh');
  await settle();
  assert.equal(root.textContent.includes('schedule'), false);
  assert.ok(!state.agentWikiIndex && !state.agentWikiHealth);
  assert.ok(!state.agentWikiLoading);
  assert.ok(calls.length <= 6);
  delete hooks.after;
  click('refresh');
  await settle();
  assert.ok(find('row', 'guide'));
});

for (const action of ['inspect', 'share', 'edit-save']) {
  test(`Late ${action} after a newer refresh cannot restore a body, draft, share, or title`, async (t) => {
    const { click, hooks, state, runtime, root, find } = await mountWiki(t);
    if (action === 'edit-save') {
      click('inspect', 'schedule');
      await settle();
      click('edit', 'schedule');
      find('edit-input').oninput({ target: { value: '이전 초안' } });
    }
    const gate = Promise.withResolvers();
    hooks.after = (name) => ['inspect', 'org-share', 'correct'].includes(name) ? gate.promise : undefined;
    const pending = click(action, 'schedule');
    await settle();
    runtime.revokeSourceAcl(rule);
    click('refresh');
    await settle();
    gate.resolve();
    await pending;
    await settle();
    assert.equal(root.textContent.includes('schedule'), false);
    assert.equal(root.textContent.includes('이전 초안'), false);
    assert.ok(!state.agentWikiDetailCache?.schedule && !state.agentWikiExpandedId);
    assert.ok(!state.agentWikiEditDraft && !state.agentWikiEditingId && !state.agentWikiEditSavingId);
    assert.ok(!state.agentWikiSharedIds?.has('schedule'));
  });
}

test('Refresh after org revoke clears the former share even though ACL and row id are unchanged', async (t) => {
  const { click, find, runtime } = await mountWiki(t);
  await click('share', 'schedule');
  assert.equal(find('share', 'schedule')['aria-pressed'], 'true');
  runtime.revokeOrgShare({ orgId: 'org-default', itemType: 'page', id: 'schedule' });
  click('refresh');
  await settle();
  assert.equal(find('share', 'schedule')['aria-pressed'], 'false');
  assert.ok(!find('notice'));
});

test('Revoke while editing clears draft and title even on a 403 without an epoch; re-grant starts clean', async (t) => {
  const { click, runtime, find, state, root } = await mountWiki(t);
  click('inspect', 'schedule');
  await settle();
  click('edit', 'schedule');
  find('edit-input').oninput({ target: { value: '이전 초안' } });
  runtime.revokeSourceAcl(rule);
  await click('share', 'schedule');
  await settle();
  assert.ok(!state.agentWikiEditDraft && !state.agentWikiEditingId);
  assert.equal(root.textContent.includes('schedule'), false);
  runtime.grantSourceAcl(rule);
  click('refresh');
  await settle();
  click('inspect', 'schedule');
  await settle();
  assert.ok(find('detail').textContent.includes('본문 schedule'));
  assert.equal(root.textContent.includes('이전 초안'), false);
});

for (const truncated of [false, true]) {
  test(`Forget walTruncated=${truncated}: hide the row and never echo the title or claim premature completion`, async (t) => {
    const { click, hooks, find, root, state, runtime, calls } = await mountWiki(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await click('share', 'schedule');
    hooks.after = (name, out) => { if (name === 'forget') out.data.result.walTruncated = truncated; };
    await click('forget', 'schedule');
    await settle();
    assert.equal(runtime.listIndex().count, 1);
    assert.equal(root.textContent.includes('schedule'), false);
    assert.equal(state.agentWikiIndex.count, 1);
    assert.ok(!state.agentWikiSharedIds?.has('schedule'));
    assert.equal(find('notice').textContent, truncated ? '기억을 지웠습니다.' : '목록에서 지웠습니다. 저장된 기록을 정리하고 있습니다.');
    assert.equal(calls.filter((name) => name === 'forget').length, 1);
    const search = find('ontology-human-search');
    const requests = calls.length;
    t.mock.timers.tick(8000);
    assert.ok(!find('notice'));
    assert.equal(find('ontology-human-search'), search);
    assert.equal(calls.length, requests);
    click('refresh');
    await settle();
    assert.ok(!find('notice'));
  });
}

test('An older read finishing after a new read cannot republish an older epoch', async (t) => {
  const { hooks, click, runtime, state, root } = await mountWiki(t);
  const gate = Promise.withResolvers();
  hooks.after = (name) => name === 'health' ? gate.promise : undefined;
  click('refresh');
  await settle();
  delete hooks.after;
  runtime.revokeSourceAcl(rule);
  click('refresh');
  await settle();
  gate.resolve();
  await settle();
  assert.equal(root.textContent.includes('schedule'), false);
  assert.equal(state.agentWikiIndex.aclEpoch, 2);
  assert.equal(state.agentWikiHealth.aclEpoch, 2);
});

test('After a denial, even a matched but older pair is not trusted', async (t) => {
  const { runtime, hooks, click, root, state, calls } = await mountWiki(t);
  const old = { index: runtime.listIndex(), health: runtime.getHealth() };
  runtime.revokeSourceAcl(rule);
  hooks.after = (name, res) => { if (old[name]) res.data = old[name]; };
  click('inspect', 'schedule');
  await settle();
  assert.equal(root.textContent.includes('schedule'), false);
  assert.ok(!state.agentWikiIndex && !state.agentWikiHealth);
  assert.ok(calls.length <= 7);
});

test('Forget committing after a competing refresh still removes the row without another POST', async (t) => {
  const { hooks, click, root, find, calls } = await mountWiki(t);
  const gate = Promise.withResolvers();
  hooks.before = (name) => name === 'forget' ? gate.promise : undefined;
  hooks.after = (name, res) => { if (name === 'forget') res.data.result.walTruncated = false; };
  const deletion = click('forget', 'schedule');
  click('refresh');
  await settle();
  assert.ok(find('row', 'schedule'));
  gate.resolve();
  await deletion;
  assert.equal(root.textContent.includes('schedule'), false);
  assert.ok(find('notice').textContent.includes('정리'));
  assert.equal(calls.filter((name) => name === 'forget').length, 1);
});

test('Debounced search does not replace an active IME input and Escape restores the list', async (t) => {
  const { find, calls, state } = await mountWiki(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const search = find('ontology-human-search');
  typeSearch(search, '문');
  typeSearch(search, '문ㅅ', true);
  t.mock.timers.tick(200);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(find('ontology-human-search'), search);
  search.value = '문서 guide';
  search.setSelectionRange(8, 8);
  search.oncompositionend({ target: search });
  t.mock.timers.tick(160);
  await settle();
  assert.equal(calls.length, 4);
  assert.ok(find('row', 'guide') && !find('row', 'schedule'));
  const current = find('ontology-human-search');
  assert.equal(document.activeElement, current);
  assert.equal(current.selectionStart, 8);
  assert.equal(current.value, '문서 guide');
  current.onkeydown({ key: 'Escape' });
  await settle();
  assert.equal(state.searchQuery, '');
  assert.ok(find('row', 'schedule'));
});

test('Normal editing saves the current Korean draft exactly once and opens only the fresh revision', async (t) => {
  const { click, find, calls, state } = await mountWiki(t);
  click('inspect', 'guide');
  await settle();
  click('edit', 'guide');
  find('edit-input').oninput({ target: { value: '새로 쓴 설명' } });
  const save = find('edit-save');
  await Promise.all([save.onclick(), save.onclick()]);
  await settle();
  assert.equal(calls.filter((name) => name === 'correct').length, 1);
  assert.ok(!state.agentWikiEditDraft && !state.agentWikiEditSavingId);
  assert.ok(find('detail')?.textContent.includes('새로 쓴 설명'));
});

test('Sharing another row after an external change must not keep a revoked row or an older share', async (t) => {
  const { click, runtime, root, find } = await mountWiki(t);
  await click('share', 'schedule');
  runtime.revokeSourceAcl(rule);
  await click('share', 'guide');
  assert.equal(root.textContent.includes('schedule'), false);
  assert.equal(find('share', 'guide')['aria-pressed'], 'true');
});

test('Closing a pending detail cannot suppress a newer ACL signal for the same list', async (t) => {
  const { click, runtime, root, hooks } = await mountWiki(t);
  const gate = Promise.withResolvers();
  runtime.revokeSourceAcl(rule);
  hooks.after = (name) => name === 'inspect' ? gate.promise : undefined;
  click('inspect', 'schedule');
  await settle();
  click('inspect', 'schedule');
  gate.resolve();
  await settle();
  assert.equal(root.textContent.includes('schedule'), false);
});

test('A pre-delete snapshot must not undo a committed logical delete', async (t) => {
  const { click, runtime, root, hooks, find } = await mountWiki(t);
  const stale = { index: runtime.listIndex(), health: runtime.getHealth() };
  hooks.after = (name, res) => {
    if (name === 'forget') res.data.result.walTruncated = false;
    else if (stale[name]) res.data = stale[name];
  };
  await click('forget', 'schedule');
  assert.equal(root.textContent.includes('schedule'), false);
  assert.ok(find('notice').textContent.includes('정리'));
});

test('A confirmed share survives a matching refresh but not an actual organization revocation', async (t) => {
  const { click, find, runtime } = await mountWiki(t);
  await click('share', 'schedule');
  click('refresh');
  await settle();
  assert.equal(find('share', 'schedule')['aria-pressed'], 'true');
  assert.ok(!find('notice'));
  const result = runtime.revokeOrgShare({ orgId: 'org-default', itemType: 'page', id: 'schedule' });
  assert.equal(result.revoked.revoked, true);
  click('refresh');
  await settle();
  assert.equal(find('share', 'schedule')['aria-pressed'], 'false');
});

for (const [action, route] of [['edit-save', 'correct'], ['inspect', 'inspect'], ['share', 'org-share']]) {
  test(`Server handles ${action} after refresh: honor new epochs without replaying the old interaction`, async (t) => {
    const { click, find, hooks, runtime, state, calls, root } = await mountWiki(t);
    if (action === 'edit-save') {
      click('inspect', 'schedule');
      await settle();
      click('edit', 'schedule');
      find('edit-input').oninput({ target: { value: '저장된 일정 변경' } });
    }
    const gate = Promise.withResolvers();
    let response;
    hooks.before = (name) => name === route ? gate.promise : undefined;
    hooks.after = (name, res) => { if (name === route) response = res; };
    const pending = click(action, 'schedule');
    await settle();
    click('refresh');
    await settle();
    assert.ok(find('row', 'schedule'));
    if (action !== 'edit-save') runtime.revokeSourceAcl(rule);
    gate.resolve();
    await pending;
    await settle();
    assert.equal(response.status, action === 'edit-save' ? 200 : 403);
    const actual = runtime.listIndex();
    assert.deepEqual(state.agentWikiIndex.items, actual.items);
    assert.equal(state.agentWikiHealth.aclEpoch, actual.aclEpoch);
    assert.equal(state.agentWikiIndex.stateEpoch, actual.stateEpoch);
    assert.equal(calls.filter((name) => name === route).length, 1);
    assert.ok(!find('row', 'schedule') && !find('notice') && !find('detail'));
    if (action === 'edit-save') assert.ok(root.textContent.includes('저장된 일정 변경'));
    else assert.ok(!root.textContent.includes('schedule'));
  });
}

test('Search keeps the editor for an unchanged visible page, but not across a data change', async (t) => {
  const { click, find, runtime, state, root } = await mountWiki(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  click('inspect', 'guide');
  await settle();
  click('edit', 'guide');
  find('edit-input').oninput({ target: { value: '초안 변경' } });
  typeSearch(find('ontology-human-search'), 'guide');
  t.mock.timers.tick(160);
  await settle();
  assert.equal(state.agentWikiEditDraft, '초안 변경');
  assert.equal(find('edit-input', 'guide').textContent, '초안 변경');
  assert.equal(document.activeElement, find('ontology-human-search'));
  assert.equal(document.activeElement.selectionStart, 5);
  runtime.putPage({ id: 'another', title: '다른 문서', body: '다른 내용' });
  click('refresh');
  await settle();
  assert.ok(find('row', 'guide'));
  assert.ok(!state.agentWikiEditDraft && !find('edit-input') && !root.textContent.includes('초안 변경'));
});

test('Delayed source denial without an epoch must not invent another revocation after re-grant', async (t) => {
  const { click, hooks, runtime, find, state } = await mountWiki(t);
  runtime.revokeSourceAcl(rule);
  const gate = Promise.withResolvers();
  hooks.after = (name) => name === 'org-share' ? gate.promise : undefined;
  const pending = click('share', 'schedule');
  await settle();
  runtime.grantSourceAcl(rule);
  click('refresh');
  await settle();
  gate.resolve();
  await pending;
  await settle();
  assert.equal(state.agentWikiIndex.aclEpoch, 3);
  assert.ok(find('row', 'schedule'));
  assert.equal(find('share', 'schedule')['aria-pressed'], 'false');
});

test('Server orgShared overrides cached acknowledgments and survives unrelated changes; legacy omission is scoped', async (t) => {
  const { click, find, runtime, hooks } = await mountWiki(t);
  const marker = () => find('share', 'schedule')['aria-pressed'];
  let shared;
  hooks.after = (name, res) => {
    if (name !== 'index') return;
    const row = res.data.items.find((item) => item.id === 'schedule');
    if (shared === undefined) delete row.orgShared;
    else row.orgShared = shared;
  };
  await click('share', 'schedule');
  click('refresh');
  await settle();
  assert.equal(marker(), 'true', 'old server: retain only a matched acknowledgement');
  shared = false;
  click('refresh');
  await settle();
  assert.equal(marker(), 'false', 'a server boolean takes priority even on an unchanged generation');
  shared = true;
  runtime.putPage({ id: 'other', title: '별도 문서', body: '관계없는 내용' });
  click('refresh');
  await settle();
  assert.equal(marker(), 'true', 'a new generation alone is not an org revocation');
  shared = undefined;
  runtime.revokeOrgShare({ orgId: 'org-default', itemType: 'page', id: 'schedule' });
  click('refresh');
  await settle();
  assert.equal(marker(), 'false', 'old server: do not carry over an unverified former generation');
});

test('An event line that only says its title again in English is not drawn; one that says more is', async (t) => {
  const { runtime, find, click } = await mountWiki(t);
  const note = (id, topic, summary, payload) => {
    const { event } = runtime.ingestWorkflowEvent({ id, topic, summary, payload });
    return event.eventId || event.id;
  };
  const opened = note('opened', 'browser.navigated', 'Browser opened https://books.example/sales', { origin: 'https://books.example', path: '/sales' });
  const moved = note('moved', 'file.changed', 'File added, moved or removed: plan.md', { rootId: 'docs', relativePath: 'plan.md' });
  click('refresh');
  await settle();
  await settle();
  assert.match(find('row', opened).textContent, /웹 이동: https:\/\/books\.example\/sales/);
  assert.doesNotMatch(find('row', opened).textContent, /Browser opened/);
  assert.match(find('row', moved).textContent, /File added, moved or removed: plan\.md/);
});

test('Command details show the result without command arguments, and malformed records never render as JSON', () => {
  const { wikiEventDetail, wikiEventRow } = MapV2.ONTOLOGY_HUMAN_MAP_TEXT;
  assert.equal(wikiEventDetail(JSON.stringify({ topic: 'command.completed', payload: { program: 'secret-program', exitCode: 0 },
    work: { taskId: 'hidden-task' } })), '명령 실행이 끝났어요. 종료 코드 0');
  assert.equal(wikiEventDetail('{"topic":"command.'), '');
  assert.equal(wikiEventDetail('{"topic":"unknown","payload":{"id":"hidden"}}'), '');
  assert.equal(wikiEventDetail('직접 쓴 사건 메모'), '직접 쓴 사건 메모');
  assert.equal(wikiEventRow({ title: '웹 이동: 기록', sourceRef: 'https://books.example/sales?x=hidden#section' }).title, '웹 이동: https://books.example/sales');
});

test('Workflow history shows what happened, without raw event data or opaque identifiers', async (t) => {
  const { runtime, find, click } = await mountWiki(t);
  const cases = [
    ['browser.navigated', { cardId: 'egd-browser-card-3', origin: 'https://books.example', path: '/sales' }, /웹 페이지를 열었어요/],
    ['browser.loaded', { openerCardId: 'egd-browser-card-3', origin: 'https://books.example', path: '/catalog' }, /웹 페이지를 불러왔어요/],
    ['file.changed', { rootId: 'private-root', relativePath: '기록/견적서.md' }, /견적서\.md.*변경/],
    ['terminal.exit', { sessionId: 'private-session', exitCode: 2 }, /터미널.*종료.*2/],
    ['user.action', { graphId: 'private-graph', taskId: 'private-task', gateId: 'private-gate' }, /계속 진행/],
  ];
  const entries = cases.map(([topic, payload, expected], i) => {
    const { event } = runtime.ingestWorkflowEvent({ id: 'step-' + i, topic, payload, at: '2026-12-30T01:04:00.000Z' });
    return [event.eventId || event.id, expected];
  });
  click('refresh');
  await settle();
  for (const [id, expected] of entries) {
    click('inspect', id);
    await settle();
    const row = find('row', id);
    assert.match(find('detail', id).textContent, expected);
    assert.doesNotMatch([row.textContent, ...[...row.walk()].map(el => el.title)].join(' '),
      /"topic"|"payload"|cardId|openerCardId|rootId|sessionId|taskId|gateId|graphId|egd-browser-|private-|terminal:\/\/|task:\/\/|file:\/\//);
  }
});

test('Page and event with the same id have independent org-default badges, actions, and details', async (t) => {
  const { runtime, root, hooks, click } = await mountWiki(t);
  const { event } = runtime.ingestWorkflowEvent({ id: 'fixture', topic: 'file.changed', summary: '사건 내용',
    payload: { rootId: 'docs', relativePath: 'event.md' } });
  const id = event.eventId || event.id;
  runtime.putPage({ id, title: '문서 제목', body: '문서 전용 본문', sourceRef: 'file://docs/page.md' });
  runtime.shareToOrg({ orgId: 'org-default', itemType: 'event', id });
  runtime.shareToOrg({ orgId: 'another-org', itemType: 'page', id });
  // Simulate the new index field only for older handlers, using actual organization shares.
  hooks.after = (name, res) => {
    if (name !== 'index') return;
    const shared = runtime.getStore().listOrgSharedIndex({ orgId: 'org-default' }).items;
    for (const row of res.data.items) {
      row.orgShared ??= shared.some((item) => item.id === row.id && item.itemType === row.itemType);
    }
  };
  const button = (type, action) => {
    const row = [...root.walk()].find((n) => n.dataset.testid === 'ontology-agent-wiki-row'
      && n.dataset.itemType === type && n.dataset.entryId === id);
    return [...row.walk()].find((n) => n.dataset.testid === `ontology-agent-wiki-${action}`);
  };
  const badges = () => ['page', 'event'].map((type) => button(type, 'share')['aria-pressed']);
  click('refresh');
  await settle();
  assert.deepEqual(badges(), ['false', 'true']);
  await button('page', 'share').onclick();
  assert.deepEqual(badges(), ['true', 'true']);
  runtime.revokeOrgShare({ orgId: 'org-default', itemType: 'event', id });
  click('refresh');
  await settle();
  assert.deepEqual(badges(), ['true', 'false']);
  button('page', 'inspect').focus();
  button('page', 'inspect').onclick();
  await settle();
  assert.equal(document.activeElement, button('page', 'inspect'));
  assert.ok(button('page', 'detail').textContent.includes('문서 전용 본문'));
  assert.ok(!button('event', 'detail'));
  button('event', 'inspect').focus();
  button('event', 'inspect').onclick();
  await settle();
  assert.equal(document.activeElement, button('event', 'inspect'));
  assert.ok(button('event', 'detail') && !button('page', 'detail'));
  assert.ok(!root.textContent.includes('문서 전용 본문'));
});

test('An epoch-less share denial can follow an unrelated ACL change during the request', async (t) => {
  const { runtime, click, find, hooks, state } = await mountWiki(t);
  const gate = Promise.withResolvers();
  hooks.before = (name) => name === 'org-share' ? gate.promise : undefined;
  const pending = click('share', 'schedule');
  await settle();
  runtime.revokeSourceAcl({ ...rule, sourcePattern: 'file://other/*' });
  click('refresh');
  await settle();
  assert.equal(state.agentWikiIndex.aclEpoch, 2);
  runtime.revokeSourceAcl(rule);
  gate.resolve();
  await pending;
  await settle();
  assert.equal(state.agentWikiIndex.aclEpoch, 3);
  assert.ok(!find('row', 'schedule'));
});

test('Overlapping searches restore only a verified, still-visible draft, never the slower response', async (t) => {
  const { click, find, hooks, state, root } = await mountWiki(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  click('inspect', 'guide');
  await settle();
  click('edit', 'guide');
  find('edit-input').oninput({ target: { value: '검색 중 초안' } });
  const gate = Promise.withResolvers();
  hooks.after = (name) => name === 'health' ? gate.promise : undefined;
  find('ontology-human-search').oninput({ target: { value: '문서' } });
  t.mock.timers.tick(160);
  await settle();
  assert.ok(!root.textContent.includes('검색 중 초안') && !state.agentWikiEditDraft);
  delete hooks.after;
  find('ontology-human-search').oninput({ target: { value: '문서 guide' } });
  t.mock.timers.tick(160);
  await settle();
  gate.resolve();
  await settle();
  assert.equal(find('edit-input', 'guide')?.textContent, '검색 중 초안');
  assert.ok(!find('row', 'schedule'));
});

for (const scenario of ['unchanged', 'composition', 'revoked', 'revised', 'filtered', 'left view']) {
  test(`Search response in the next debounce window: ${scenario}`, async (t) => {
    const { click, find, state, runtime, hooks, root, calls } = await mountWiki(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    click('inspect', 'guide');
    await settle();
    click('edit', 'guide');
    find('edit-input').oninput({ target: { value: '작성 중인 초안' } });
    const gate = Promise.withResolvers();
    hooks.after = (name) => name === 'health' ? gate.promise : undefined;
    // Either result from the first search is obsolete: a missing row must not
    // discard the pending draft, and a match must not expose it early.
    const first = scenario === 'unchanged' || scenario === 'composition' ? 'schedule' : '문서';
    find('ontology-human-search').oninput({ target: { value: first } });
    t.mock.timers.tick(160);
    await settle();
    delete hooks.after;
    const input = find('ontology-human-search');
    const value = scenario === 'filtered' ? 'schedule' : 'guide';
    typeSearch(input, value, scenario === 'composition');
    t.mock.timers.tick(35);
    gate.resolve();
    await settle();
    assert.equal(calls.filter((name) => name === 'health').length, 2);
    assert.equal(find('ontology-human-search'), input);
    assert.ok(!state.agentWikiIndex && !state.agentWikiEditDraft && !root.textContent.includes('작성 중인 초안'));
    if (scenario === 'composition') input.oncompositionend({ target: input });
    if (scenario === 'revoked') runtime.revokeSourceAcl(rule); // Guide stays visible, but authorization changed.
    if (scenario === 'revised') {
      // A write directly to the synthetic store changes the row revision without advancing the runtime clock.
      runtime.getStore().putPage({ id: 'guide', title: '문서 guide', body: '개정된 내용', sourceRef: 'file://docs/guide.md' });
    }
    if (scenario === 'left view') click('ontology-view-tab-list');
    t.mock.timers.tick(160);
    if (scenario === 'left view') click('ontology-view-tab-wiki');
    await settle();
    assert.equal(calls.filter((name) => name === 'health').length, 3);
    assert.ok(find('row', value));
    if (scenario === 'unchanged' || scenario === 'composition') {
      assert.equal(find('edit-input', 'guide')?.textContent, '작성 중인 초안');
      assert.equal(document.activeElement, find('ontology-human-search'));
      assert.equal(document.activeElement.selectionStart, value.length);
    } else {
      assert.ok(!state.agentWikiEditDraft && !find('edit-input') && !root.textContent.includes('작성 중인 초안'));
      if (scenario === 'filtered') {
        find('ontology-human-search').onkeydown({ key: 'Escape' });
        await settle();
        assert.ok(find('row', 'guide') && !find('edit-input'));
      }
    }
  });
}

for (const scenario of ['unchanged', 'revoke and re-grant', 'leave before compositionend']) {
  test(`Refresh while composing a search: ${scenario}`, async (t) => {
    const { click, find, calls, runtime, state, root } = await mountWiki(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    click('inspect', 'guide');
    await settle();
    click('edit', 'guide');
    find('edit-input').oninput({ target: { value: '조합 전 초안' } });
    const input = find('ontology-human-search');
    typeSearch(input, '문서 guide', true);
    click('refresh');
    t.mock.timers.tick(200);
    await settle();
    assert.equal(find('ontology-human-search'), input);
    assert.equal(calls.filter((n) => n === 'index').length, 1);
    assert.ok(!state.agentWikiEditDraft && !find('edit-input') && !root.textContent.includes('조합 전 초안'));
    if (scenario === 'leave before compositionend') {
      // No compositionend is guaranteed once the old input is detached.
      click('ontology-view-tab-list');
      click('ontology-view-tab-wiki');
    } else {
      if (scenario === 'revoke and re-grant') {
        const docs = { ...rule, sourcePattern: 'file://docs/*' };
        runtime.revokeSourceAcl(docs);
        runtime.grantSourceAcl(docs);
      }
      input.oncompositionend({ target: input });
      t.mock.timers.tick(160);
    }
    await settle();
    assert.equal(calls.filter((n) => n === 'index').length, 2);
    assert.ok(find('row', 'guide'));
    if (scenario === 'unchanged') {
      assert.equal(find('edit-input', 'guide')?.textContent, '조합 전 초안');
      assert.equal(document.activeElement, find('ontology-human-search'));
      assert.equal(document.activeElement.selectionStart, 8);
    } else {
      assert.ok(!state.agentWikiEditDraft && !find('edit-input') && !root.textContent.includes('조합 전 초안'));
    }
  });
}

for (const ime of [false, true]) {
  for (const delay of [20, 193]) {
    test(`Wiki search: leaving for chat at ${delay} ms (IME=${ime}) wins before and after the reply`, async (t) => {
      const { find, calls, hooks } = await mountWiki(t);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const gate = Promise.withResolvers();
      hooks.before = (name) => name === 'index' ? gate.promise : undefined;
      const input = find('ontology-human-search');
      typeSearch(input, '문서 guide', ime);
      if (ime) input.oncompositionend({ target: input });
      t.mock.timers.tick(delay);
      await settle();
      assert.equal(calls.filter((n) => n === 'index').length, delay < 160 ? 1 : 2);
      const chat = { value: '대화 초안' };
      document.activeElement = chat;
      t.mock.timers.tick(160);
      await settle();
      assert.equal(document.activeElement, chat);
      gate.resolve();
      await settle();
      assert.equal(document.activeElement, chat);
      assert.equal(find('ontology-human-search').value, '문서 guide');
      assert.ok(find('row', 'guide') && !find('row', 'schedule'));
      assert.deepEqual(calls, ['index', 'health', 'index', 'health']);
    });
  }
}

test('Wiki search keeps the latest selection, not the caret from the input event', async (t) => {
  const { find, hooks } = await mountWiki(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  hooks.after = (name) => name === 'health' ? gate.promise : undefined;
  const input = find('ontology-human-search');
  typeSearch(input, '문서 guide');
  input.setSelectionRange(1, 4);
  t.mock.timers.tick(160);
  await settle();
  const loading = find('ontology-human-search');
  assert.equal(document.activeElement, loading);
  assert.deepEqual([loading.selectionStart, loading.selectionEnd], [1, 4]);
  loading.setSelectionRange(2, 6);
  gate.resolve();
  await settle();
  const current = find('ontology-human-search');
  assert.equal(document.activeElement, current);
  assert.deepEqual([current.selectionStart, current.selectionEnd], [2, 6]);
});

test('A view tab owns focus across a pending search and a detached IME commit', async (t) => {
  const { find, click, calls } = await mountWiki(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = find('ontology-human-search');
  typeSearch(old, 'guide', true);
  old.oncompositionend({ target: old });
  t.mock.timers.tick(20);
  find('ontology-view-tab-list').focus();
  click('ontology-view-tab-list');
  assert.equal(document.activeElement, find('ontology-view-tab-list'));
  t.mock.timers.tick(200);
  await settle();
  assert.equal(calls.length, 2);
  find('ontology-view-tab-wiki').focus();
  click('ontology-view-tab-wiki');
  await settle();
  assert.equal(document.activeElement, find('ontology-view-tab-wiki'));
  const current = find('ontology-human-search');
  typeSearch(current, 'schedule', true);
  old.oncompositionend({ target: old });
  t.mock.timers.tick(200);
  await settle();
  assert.equal(find('ontology-human-search'), current);
  assert.equal(calls.length, 4);
  current.oncompositionend({ target: current });
  t.mock.timers.tick(160);
  await settle();
  assert.ok(find('row', 'schedule') && !find('row', 'guide'));
});

test('Open, close and reopen keep focus on the replacement inspect button only', async (t) => {
  const { find, click, root, calls } = await mountWiki(t);
  find('inspect', 'guide').focus();
  for (const expanded of ['true', 'false', 'true']) {
    const old = document.activeElement;
    click('inspect', 'guide');
    assert.equal(root.contains(old), false);
    assert.equal(document.activeElement, find('inspect', 'guide'));
    await settle();
    const current = find('inspect', 'guide');
    assert.equal(current['aria-expanded'], expanded);
    assert.equal(current.type, 'button');
    assert.equal(document.activeElement, current);
  }
  assert.deepEqual(calls, ['index', 'health', 'inspect', 'inspect']);
});

for (const target of ['chat', 'other row', 'revoked']) {
  test(`A late inspect must respect the new focus or missing row: ${target}`, async (t) => {
    const { find, click, hooks, runtime, calls } = await mountWiki(t);
    const gate = Promise.withResolvers();
    hooks.before = (name) => name === 'inspect' ? gate.promise : undefined;
    find('inspect', 'schedule').focus();
    click('inspect', 'schedule');
    await settle();
    const chat = { value: '대화 초안' };
    if (target === 'chat') document.activeElement = chat;
    if (target === 'other row') find('inspect', 'guide').focus();
    if (target === 'revoked') runtime.revokeSourceAcl(rule);
    gate.resolve();
    await settle();
    if (target === 'revoked') {
      assert.ok(!find('row', 'schedule') && find('row', 'guide'));
      assert.equal(document.activeElement, null);
    } else {
      assert.equal(document.activeElement, target === 'chat' ? chat : find('inspect', 'guide'));
    }
    assert.ok(!calls.includes('org-share') && !calls.includes('forget'));
  });
}

for (const ime of [false, true]) {
  for (const delay of [20, 135]) {
    test(`Search keeps the verified inspect target across loading at ${delay} ms (IME=${ime})`, async (t) => {
      const { find, root, calls, hooks } = await mountWiki(t);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const gate = Promise.withResolvers();
      hooks.before = (name) => name === 'index' ? gate.promise : undefined;
      const input = find('ontology-human-search');
      const button = find('inspect');
      const id = button.dataset.entryId;
      typeSearch(input, id, ime);
      if (ime) input.oncompositionend({ target: input });
      if (delay === 135) {
        for (const target of [find('ontology-human-more'), find('refresh'), button]) {
          t.mock.timers.tick(45);
          document.activeElement.onkeydown?.({ key: 'Tab', preventDefault: () => assert.fail('Tab blocked') });
          target.focus();
        }
      } else {
        t.mock.timers.tick(20);
        button.focus();
      }
      assert.equal(document.activeElement, button);
      t.mock.timers.tick(160 - delay);
      await settle();
      assert.ok(find('loading') && !find('row', id) && !root.contains(button));
      assert.equal(document.activeElement, null);
      if (ime) document.activeElement = document.body = {}; // DOM fallback after removal.
      gate.resolve();
      await settle();
      const returned = find('inspect', id);
      assert.equal(getEventListeners(document, 'focusin').length, 0);
      assert.ok(returned && returned !== button);
      assert.equal(document.activeElement, returned);
      assert.equal(returned['aria-expanded'], 'false');
      assert.deepEqual(calls, ['index', 'health', 'index', 'health']);
    });
  }
}

for (const scenario of ['filtered', 'revoked', 'regranted', 'state', 'revision', 'agent', 'type', 'edit',
  'chat', 'focus then blur', 'pointer', 'window blur', 'tab', 'new input', 'refresh']) {
  test(`Do not revive the previous search focus after ${scenario}`, async (t) => {
    const { find, click, runtime, hooks, calls, state } = await mountWiki(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    if (scenario === 'edit') {
      click('inspect', 'schedule');
      await settle();
      click('edit', 'schedule');
      find('edit-input').oninput({ target: { value: '작성 중인 초안' } });
    }
    const count = calls.length;
    const gate = Promise.withResolvers();
    hooks.before = (name) => ['index', 'health'].includes(name) ? gate.promise : undefined;
    hooks.after = (name, res) => {
      if (scenario === 'agent') res.data.agentId = 'other';
      if (scenario === 'type' && name === 'index') res.data.items[0].itemType = 'event';
    };
    typeSearch(find('ontology-human-search'), scenario === 'filtered' ? 'guide' : 'schedule');
    t.mock.timers.tick(20);
    find('inspect', 'schedule').focus();
    t.mock.timers.tick(140);
    await settle();
    assert.ok(find('loading') && !find('row', 'schedule'));
    const chat = { value: '대화 초안' };
    if (scenario === 'chat') document.activeElement = chat;
    if (scenario === 'focus then blur') {
      find('ontology-human-search').focus();
      document.activeElement = null;
    }
    if (scenario === 'pointer') {
      document.dispatchEvent(new Event('pointerdown'));
      assert.equal(getEventListeners(document, 'focusin').length, 0);
    }
    if (scenario === 'window blur') document.hasFocus = () => false;
    if (scenario === 'tab') {
      find('ontology-view-tab-list').focus();
      click('ontology-view-tab-list');
    }
    if (scenario === 'new input') typeSearch(find('ontology-human-search'), 'guide');
    if (scenario === 'refresh') click('refresh');
    if (scenario === 'revoked' || scenario === 'regranted') runtime.revokeSourceAcl(rule);
    if (scenario === 'regranted') runtime.grantSourceAcl(rule);
    if (scenario === 'state') runtime.putPage({ id: 'other', title: '다른 문서', body: '다른 내용' });
    if (scenario === 'revision') runtime.getStore().putPage({ id: 'schedule', title: '문서 schedule',
      body: '개정된 내용', sourceRef: 'file://plans/schedule.md' });
    gate.resolve();
    await settle();
    if (scenario === 'new input') {
      t.mock.timers.tick(160);
      await settle();
    }
    for (const type of ['focusin', 'keydown', 'pointerdown', 'visibilitychange']) {
      assert.equal(getEventListeners(document, type).length, 0);
    }
    if (scenario === 'chat') assert.equal(document.activeElement, chat);
    else if (scenario === 'tab') assert.equal(document.activeElement, find('ontology-view-tab-list'));
    else if (scenario === 'new input') assert.equal(document.activeElement, find('ontology-human-search'));
    else assert.equal(document.activeElement, null);
    if (scenario === 'edit') assert.equal(state.agentWikiEditDraft, '작성 중인 초안');
    if (['filtered', 'revoked', 'tab', 'new input'].includes(scenario)) assert.ok(!find('row', 'schedule'));
    else assert.ok(find('row', 'schedule'));
    assert.ok(calls.slice(count).every((name) => name === 'index' || name === 'health'));
  });
}
