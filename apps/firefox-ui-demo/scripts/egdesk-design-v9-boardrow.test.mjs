// Round n design ninth pass (lane BOARDROW; person: "ERP스럽다", philosophy P5, P7). Holds: (1) the V9-BOARDROW CSS block is
// one marked block, the last one before the end of the look, every selector under the root class; (2) per-target rules: the
// far name is letters not a pill, '현재 Board' is faint letters, topic tags are small; (3) the facts ('저장 안 됨', a folder
// that needs attention, the placed Agents, the name) are never hidden; (4) the topic tags and the connected folder tag rest
// unseen in place and return on hover, focus or an open menu; (5) no press, drag or drop target is touched and the surface
// script is unchanged; (6) with the look off nothing applies: outside the marked block the file equals the base commit.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '756eb0b9';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => undo180(readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n'));
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-BOARDROW-BEGIN */', END = '/* EGD-DESIGN-V9-BOARDROW-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const ROOT = ':root.egd-design-virtual';
const HEAD = `${ROOT} .egd-board-region-head`;
const REST = `${HEAD}:not(:hover, :focus-within, :has([aria-expanded="true"]))`;
const FAR = `${ROOT} #egd-canvas-layer[data-egd-board-label="far"]`;
const MEDIA = '@media (prefers-contrast: no-preference) {';
// Selector lists are split at top-level commas only (commas inside :not(), :is() and :has() belong to one selector).
const splitTop = text => { const out = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(') depth += 1; if (ch === ')') depth -= 1; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map(s => s.trim()).filter(Boolean); };
const parse = (src, media) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  media,
  selectors: splitTop(m[1]),
  decls: Object.fromEntries(m[2].split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; })),
}));
const mediaAt = bare.indexOf(MEDIA), mediaEnd = bare.lastIndexOf('}');
const rules = [...parse(bare.slice(0, mediaAt), false), ...parse(bare.slice(mediaAt + MEDIA.length, mediaEnd), true)];
const rule = selector => { const found = rules.find(r => r.selectors.includes(selector)); assert.ok(found, selector); return found.decls; };
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const V9_BLOCKS = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;

test('v9 boardrow is one marked block, the last one before the end of the look', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-BOARDROW').length - 1, 2, 'the name appears only in the two markers');
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
  assert.ok(begin > lookBegin && begin > css.indexOf(V8_END), 'inside the look, after v8');
  assert.equal(css.slice(css.indexOf(V8_END) + V8_END.length, begin).replace(V9_BLOCKS, '').trim(), '', 'only other v9 blocks sit between v8 and this block');
  assert.equal(css.slice(end + END.length, lookEnd).replace(V9_BLOCKS, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.ok(begin > css.indexOf('/* EGD-DESIGN-V9-TILES-END */'), 'after the last v9 block of the base');
});

test('every selector sits under the root class and names only the Board name row', () => {
  assert.equal(rules.length, 11);
  assert.ok(readCssRules(block).length >= 11);
  assert.equal(bare.split('@media').length - 1, 1); assert.ok(mediaAt > 0);
  for (const { selectors } of rules) for (const selector of selectors) {
    assert.ok(selector.startsWith(`${ROOT} `), selector);
    assert.match(selector, /\.egd-board-region-/, selector);
    assert.doesNotMatch(selector, /egd-canvas-card|egd-board-menu\b|egd-minimap|egd-rail/, selector);
  }
  assert.doesNotMatch(bare, /!important|transition|animation|text-shadow|filter|--egdv-/, 'no motion, no depth on letters, no other lane tokens');
  // The region box, the head box and the far label scale (the zoom rule) are not restated here.
  for (const { selectors } of rules) for (const selector of selectors) {
    assert.doesNotMatch(selector, /\.egd-board-region(\[[^\]]*\])?\s*$/, `${selector} styles the region box`);
    assert.doesNotMatch(selector, /\.egd-board-region-head(:[^ >]*)?\s*$/, `${selector} styles the head box`);
  }
  assert.doesNotMatch(bare, /transform|--egd-board-label-scale|pointer-events|z-index|display: none;[\s\S]*display: none/);
});

test('targets: the far name is letters, not a pill; the current mark is faint letters; topic tags are small', () => {
  const name = rule(`${FAR} .egd-board-region-title`);
  assert.deepEqual(name, { padding: '3px 0', 'border-color': 'transparent', background: 'transparent', 'box-shadow': 'none' });
  assert.equal(rule(`${FAR} .egd-board-region[data-active="true"] .egd-board-region-title`), name, 'the current Board too (the v3 glow line is answered)');
  assert.deepEqual(rule(`${FAR} .egd-board-region-title > .egd-ui-icon`), { display: 'none' });
  for (const r of rules.filter(r => r.selectors.some(s => s.includes('.egd-board-region-title') && !s.includes(':is(')))) assert.equal(r.media, true, 'with more contrast the base label stays');
  // The name keeps its own size, weight and colour from the base rule (letters stay readable).
  for (const prop of ['font', 'font-size', 'color', 'opacity', 'visibility']) assert.equal(prop in name, false, prop);
  assert.deepEqual(rule(`${ROOT} .egd-board-region-current`), { padding: '0', background: 'transparent', color: 'var(--egd-on-surface-variant)', 'font-weight': '500' });
  assert.deepEqual(rule(`${ROOT} .egd-board-region-topic`), { padding: '2px 7px', font: '500 var(--egd-text-xs)/1.3 var(--egd-font)', color: 'var(--egd-on-surface-variant)' });
  assert.deepEqual(rule(`${ROOT} .egd-board-region-topic-slice`), { 'font-size': 'var(--egd-text-2xs)' });
  // Size rule of the base: far out the row keeps its screen size (scale 1/zoom), so the letters here are the screen letters.
  // A topic tag is now no larger than the name (xs 10.5px against sm 11px); before it was base 12px.
  assert.match(css, /^  --egd-text-xs: 10\.5px;$/m); assert.match(css, /^  --egd-text-sm: 11px;$/m); assert.match(css, /^  --egd-text-2xs: 10px;$/m);
  assert.match(css, /\n\.egd-board-region-title \{[^}]*font: 600 var\(--egd-text-sm\)/);
  // Far out the tags come after the [...] door, so the resting row has no hole in the middle.
  assert.deepEqual(rule(`${FAR} .egd-board-region-topics`), { order: '1' });
});

test('facts are never hidden: unsaved, the name, the current mark, a folder that needs attention, the placed Agents', () => {
  const hiding = rules.filter(r => 'visibility' in r.decls || r.decls.display === 'none' || 'opacity' in r.decls);
  assert.equal(hiding.length, 3);
  for (const r of hiding) for (const selector of r.selectors) {
    assert.doesNotMatch(selector, /egd-board-region-(unsaved|current|agents|agent|name)\b/, selector);
    assert.doesNotMatch(selector, /reconnect-required|unavailable/, selector);
  }
  const rest = rules.find(r => r.decls.visibility === 'hidden');
  assert.deepEqual(rest.selectors, [`${REST} > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])`]);
  assert.deepEqual(rest.decls, { visibility: 'hidden' });
  // Only the connected folder tag rests; the two warning states of the base stay as they were.
  assert.match(css, /\.egd-board-region-project\[data-status="reconnect-required"\],\n\.egd-board-region-project\[data-status="unavailable"\] \{/);
  assert.deepEqual(rule(`${ROOT} .egd-board-region-unsaved`), { flex: 'none' }, 'never squeezed out of the row');
  // The [...] door is never unseen, only faint.
  assert.deepEqual(rule(`${REST} > .egd-board-region-menu-button`), { opacity: '0.55' });
  assert.equal(bare.includes('[hidden]'), false, 'the hidden attribute of the base still decides whether a mark exists');
});

test('rest keeps every place (nothing moves) and hover, focus or an open menu brings the tags back', () => {
  // The resting state is the only state that hides: any of the three conditions leaves the rule.
  for (const r of rules.filter(r => 'visibility' in r.decls || 'opacity' in r.decls)) for (const selector of r.selectors) {
    assert.ok(selector.startsWith(`${REST} > `), selector);
  }
  assert.match(REST, /:not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\)/);
  assert.equal(bare.split('visibility').length - 1, 1, 'unseen in place (visibility), not removed from the row');
  // The same three conditions the base uses to show a Board's extent line.
  assert.match(css, /^\.egd-board-region:has\(\.egd-board-region-head:hover, \.egd-board-region-head:focus-within, \.egd-board-region-menu-button\[aria-expanded="true"\]\) \{/m);
  // Both menus of the row say aria-expanded on their anchor, which sits in the head.
  assert.match(js, /class: 'egd-board-region-menu-button', title: '보드 작업',\n\s*'aria-haspopup': 'menu', 'aria-expanded': 'false'/);
  assert.match(js, /class: 'egd-board-region-agent',[^\n]*'aria-expanded': 'false'/);
  // The always-seen items reach 6px to the right so the pointer crosses the row's 6px gaps without leaving it (no timer, no motion).
  const SEEN = `${HEAD} > :is(.egd-board-region-title, .egd-board-region-current, .egd-board-region-unsaved, .egd-board-region-project, .egd-board-region-agents, .egd-board-region-menu-button)`;
  assert.deepEqual(rule(SEEN), { position: 'relative' });
  assert.deepEqual(rule(`${SEEN}::after`), { content: '""', position: 'absolute', top: '0', bottom: '0', left: '100%', width: '6px' });
  assert.match(css, /\n\.egd-board-region-head \{[^}]*gap: 6px;/);
  // The base uses ::before on two of them (the unsaved dot, the joint Board word); ::after was free.
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /\.egd-board-region-(title|current|unsaved|project|agents|menu-button)[^{,]*::after/);
  // The topic group stays focusable by way of the name: the name button is first in the row and is never hidden.
  assert.match(js, /el\('div', \{ class: 'egd-board-region-head' \},\n\s*el\('button', \{ type: 'button', class: 'egd-board-region-title'/);
});

test('with the look off nothing applies: outside the marked block the files equal the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  if (!baseCss || !baseJs) return t.skip('base commit not in this checkout');
  assert.equal(baseCss.includes('EGD-DESIGN-V9-BOARDROW'), false);
  // Range comparison: the look's CSS range of the base, with later v9 blocks taken out of both sides.
  const range = src => src.slice(src.indexOf(LOOK_BEGIN), src.indexOf(LOOK_END) + LOOK_END.length);
  const known = new Set([...range(baseCss).matchAll(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN/g)].map(m => m[1]));
  const dropNew = src => src.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n\n/g, (all, name) => known.has(name) ? all : '');
  assert.equal(dropNew(range(css)), range(baseCss), 'the look range differs only by v9 blocks the base does not have');
  // Outside the look (what a window with the look off reads) the Board name row is as the base wrote it.
  const outside = src => { const from = src.indexOf('\n.egd-board-region {'), to = src.indexOf('\n.egd-board-menu {'); assert.ok(from > 0 && to > from); return src.slice(from, to); };
  assert.equal(outside(css), outside(baseCss));
  const topics = src => { const from = src.indexOf('\n.egd-board-region-topics {'), to = src.indexOf('/* EGD-FLAG-BEGIN EGDESK_MEMO_ASK_BY_TALK */', from); assert.ok(from > 0 && to > from); return src.slice(from, to); };
  assert.equal(topics(css), topics(baseCss));
  // The lane wrote no script: the functions that build and mark the row are the base's.
  const fn = (src, name) => { const from = src.indexOf(`\n  function ${name}(`); assert.ok(from > 0, name); return src.slice(from, src.indexOf('\n  }\n', from)); };
  // refreshBoardRegion was changed on purpose after the base commit, never by this lane: e578db6d ("resolve live Gecko Flow 42-43 board/frame
  // overlap") adds the Entity Frame bounds to the rects the Board region wraps; 6f26041f ("board/frame nesting"), 05a13bdb and 0b018828 then left
  // the title height as one named option (82 for a joint Board, else none), the value the base wrote inline. Both edits are put back to the
  // base text by their exact text (asserted present once); the rest of the function and the five other functions stay the base's, byte for byte.
  const ENTITY_FRAME_RECTS = "    if (state?.entityFrames?.getFrameForCard) {\n      const seenFrames = new Set();\n      for (const m of projection.members) {\n        const ef = state.entityFrames.getFrameForCard(m.viewId);\n        const fid = ef?.frameId || ef?.id;\n        if (fid && !seenFrames.has(fid) && ef.bounds) {\n          seenFrames.add(fid);\n          rects.push(ef.collapsed && ef.collapsedSize\n            ? { x: ef.bounds.x, y: ef.bounds.y, width: ef.collapsedSize.width, height: ef.collapsedSize.height }\n            : { x: ef.bounds.x, y: ef.bounds.y, width: ef.bounds.width, height: ef.bounds.height });\n        }\n      }\n    }\n";
  const TITLE_HEIGHT_NAMED = "    const titleHeightOpt = projection.jointAccess && jointDesk?.structure.is(projection)\n      ? { titleHeight: 82 }\n      : {};\n    const rect = (projection.source?.agenda?.region && boardDrawnRegion(projection, rects)) || SurfaceState.boardRegionRect(rects, { fallback: projection.offset, ...titleHeightOpt });";
  const TITLE_HEIGHT_INLINE = "    const rect = (projection.source?.agenda?.region && boardDrawnRegion(projection, rects)) || SurfaceState.boardRegionRect(rects, { fallback: projection.offset,...(projection.jointAccess&&jointDesk?.structure.is(projection)?{titleHeight:82}:{}) });";
  // syncBoardRegionMarks has one line more: the faces of the Agents entrusted with the project of the Board (EGDESK_AGENT_PROJECTS, default off), which draws nothing while it is off.
  const ENTRUSTED = "    if (typeof syncBoardRegionEntrusted === 'function') syncBoardRegionEntrusted(region, projection); // EGDESK_AGENT_PROJECTS: nothing while it is off\n";
  for (const name of ['refreshBoardRegion', 'syncBoardRegionMarks', 'renderBoardRegionTopics', 'syncBoardRegionAgents', 'buildBoardRegionProjectChip', 'syncBoardRegionProject']) {
    let actual = fn(js, name);
    if (name === 'syncBoardRegionMarks') {
      assert.equal(actual.split(ENTRUSTED).length, 2, 'one line for the entrusted');
      actual = actual.replace(ENTRUSTED, '');
    }
    if (name === 'refreshBoardRegion') {
      assert.equal(actual.split(ENTITY_FRAME_RECTS).length, 2, 'one Entity Frame block, as e578db6d wrote it');
      assert.equal(actual.split(TITLE_HEIGHT_NAMED).length, 2, 'one named title height option (6f26041f, 05a13bdb, 0b018828)');
      actual = actual
        .replace(ENTITY_FRAME_RECTS, '')
        .replace(TITLE_HEIGHT_NAMED, TITLE_HEIGHT_INLINE)
        .replace("el('span', { class: 'egd-board-region-current', hidden: true }, '현재 보드'),", "el('span', { class: 'egd-board-region-current', hidden: true }, '현재 Board'),")
        .replace("title: '보드 작업',", "title: 'Board 작업',")
        .replace("region.setAttribute('aria-label', `보드 ${projection.title}`);", "region.setAttribute('aria-label', `Board ${projection.title}`);")
        .replace("setAttribute('aria-label', `보드 ${projection.title} 선택`);", "setAttribute('aria-label', `Board ${projection.title} 선택`);")
        .replace("setAttribute('aria-label', `${projection.title} 보드 작업`);", "setAttribute('aria-label', `${projection.title} Board 작업`);");
    } else if (name === 'syncBoardRegionProject') {
      actual = actual
        .replace('· 보드 작업 메뉴 열기`', '· Board 작업 메뉴 열기`')
        .replace(
          "      : status === 'unavailable' ? `프로젝트 폴더 ‘${shown.name}’의 연결을 ${(typeof ChatState !== 'undefined' && ChatState?.BRIDGE_PROGRAM_NAME) || 'EG-Desk 연결 프로그램'}에서 확인하지 못했습니다. 눌러서 다시 확인` : '';",
          "      : status === 'unavailable' ? `프로젝트 폴더 ‘${shown.name}’의 연결을 브리지에서 확인하지 못했습니다. 눌러서 다시 확인` : '';",
        );
    }
    assert.equal(actual, fn(baseJs, name), name);
  }
  assert.equal(js.includes('BOARDROW'), false);
});

test('every selector of the block needs the root class the look writes only while it is on', () => {
  const look = read('overlay/resources/EGDeskDesignVirtual.sys.mjs');
  assert.match(look, /egd-design-virtual/);
  assert.ok(readCssRules(block).length >= rules.length);
  for (const { selectors } of rules) for (const selector of selectors) assert.ok(selector.startsWith(`${ROOT} `) && !selector.slice(ROOT.length).includes(':root'), selector);
  // The class is written by the look alone; no rule here reads a pref, a flag attribute or a zoom number of its own.
  assert.doesNotMatch(bare, /egd-design-(?!virtual)|data-egd-(?!board-label)/);
});
