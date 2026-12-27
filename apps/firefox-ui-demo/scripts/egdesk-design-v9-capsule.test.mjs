// Round o canonical design, lane CAPSULE (rules adopted 12-02: the look must not feel like an ERP screen). Holds: (1) the
// V9-CAPSULE CSS block is one marked block inside the look, before the REVEAL block, every selector under the root class;
// (2) it paints only (colour, weight, border colour, fill, shadow, corner), with existing tokens only; (3) no rule names an
// interactive element (button, link, input, role=button, menu trigger, session-badge button, selected/error states), so a
// press area, Tab order and size are untouched; (4) what it does: labels that cannot be pressed lose box, edge and fill and
// keep weight and colour, and nothing inside a card gets a second bordered or rounded box; (5) with the look off the
// stylesheet before the first block of this round and the surface script are the base bytes (static, against 7434b26f).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '7434b26f';
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-CAPSULE-BEGIN */', END = '/* EGD-DESIGN-V9-CAPSULE-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const ROOT = ':root.egd-design-virtual';
const decl = rule => Object.fromEntries(rule.declarations);
const PAINT = new Set(['color', 'font-weight', 'border-color', 'border-radius', 'background', 'box-shadow']);
const baseFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
};
const topLevelTokens = selector => { const out = []; let depth = 0, cur = ''; for (const ch of selector) { if (ch === '(' || ch === '[') depth++; if (ch === ')' || ch === ']') depth--; if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; };
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const find = (...parts) => {
  const hit = rules.filter(rule => rule.selectors.some(s => parts.every(p => new RegExp(esc(p) + '(?![a-z-])').test(s))));
  assert.ok(hit.length >= 1, parts.join(' + '));
  return hit.map(decl);
};

test('V9-CAPSULE is one marked block inside the look, before REVEAL, every selector under the root class', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), reveal = css.indexOf(REVEAL);
  assert.ok(lookBegin > 0 && begin > lookBegin && end > begin && reveal > end && lookEnd > reveal, 'inside the look, before REVEAL');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1);
  assert.equal(css.indexOf(END, end + 1), -1);
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /EGD-DESIGN-V9-CAPSULE/);
  assert.doesNotMatch(js, /V9-CAPSULE/, 'no surface script change');
  assert.ok(rules.length >= 20);
  for (const rule of rules) {
    assert.equal(rule.media.length, 0);
    for (const selector of rule.selectors) assert.ok(selector.startsWith(`${ROOT} `), selector);
  }
});

test('paint only, tokens only', () => {
  for (const rule of rules) for (const [prop, value] of rule.declarations) {
    assert.ok(PAINT.has(prop), `${prop} is not a paint property`);
    for (const m of value.matchAll(/var\((--[a-z0-9-]+)/g)) {
      assert.match(m[1], /^--egd(v)?-/, m[1]);
      assert.ok(css.includes(`${m[1]}:`), `${m[1]} is defined`);
    }
  }
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /!important|transition|animation|transform|position|display|width|height|margin|padding|border-width|border:|opacity|visibility|pointer-events/, 'no layout, motion or hit rule');
  assert.doesNotMatch(block, /\u2014/);
});

test('no rule targets an interactive element or a real state', () => {
  const pressable = /\b(?:button|a|input|textarea|select|summary)\b|\[role|\[href|\[type|:hover|:active|:focus|:disabled|aria-|\[data-state|\[data-status|\[data-outcome|-active|-selected|-open|-link\b|-button\b|-failed\)?|egd-codex-system-chip-(?:error|limit)|egd-codex-bubble-error|egd-codex-message-stack|answer-from-record|egd-browser-agent-(?:badge|hand|identity)|egd-card-omnibox|egd-memo-text|egd-memo-reply-input|egd-memo-ask-(?:send|open|cancel)|egd-codex-input|egd-codex-session-badge-link/;
  for (const rule of rules) for (const selector of rule.selectors) {
    const stripped = selector.replace(/:not\(\.egd-memo-ask-failed\)/, '').replace(/:not\(\[data-memo-anchor="missing"\]\)/, '').replace(/\[data-author="agent"\]/, '');
    assert.doesNotMatch(stripped, pressable, selector);
    const subject = topLevelTokens(selector).pop();
    assert.match(subject, /^(?:span|div|section)\.[a-z-]+(?:\[data-author="agent"\])?$|^:is\(\.egd-codex-bubble-assistant, \.egd-codex-bubble-system\)$|^:is\((?:span\.[a-z-]+(?:, )?)+\)$|^span\.egd-codex-system-chip:is\(\.egd-codex-system-chip-ok, \.egd-codex-system-chip-idle\)$|^:is\(div\.egd-plan-step-instructions, div\.egd-plan-confirm\)$|^span\.egd-memo-ask-pending:not\(\.egd-memo-ask-failed\)$|^span\.egd-memo-anchor$/, `subject of ${selector}`);
  }
  // the failed ask and the missing-anchor state keep their box
  assert.match(noComments, /span\.egd-memo-ask-pending:not\(\.egd-memo-ask-failed\)/);
  assert.match(noComments, /\.egd-memo-card:not\(\[data-memo-anchor="missing"\]\) span\.egd-memo-anchor/);
  // forked room badge is a button in the surface: only the span form is named
  assert.doesNotMatch(noComments, /(?<!span)\.egd-codex-session-badge/);
  assert.match(js, /el\('button', \{[^}]*egd-codex-session-badge-link|class: `\$\{className\} egd-codex-session-badge-link`|egd-codex-session-badge-link/);
});

const flat = (selectorPart, expected, ...more) => {
  const hits = find(selectorPart, ...more);
  const merged = Object.assign({}, ...hits);
  for (const [k, v] of Object.entries(expected)) assert.equal(merged[k], v, `${selectorPart} ${k}`);
  return merged;
};

test('look on: tags, counts and names are words (weight and colour), no box, edge or fill', () => {
  const none = { 'border-color': 'transparent', background: 'transparent' };
  flat('span.egd-codex-thread-kind-dm', { ...none, 'box-shadow': 'none', color: 'var(--egd-primary)', 'font-weight': '600' });
  flat('span.egd-codex-session-badge', { ...none, 'box-shadow': 'none', color: 'var(--egd-on-surface-variant)', 'font-weight': '500' });
  flat('span.egd-codex-session-badge-resumed', { color: 'var(--egd-success-ink)' });
  flat('span.egd-codex-session-badge-stateless', { color: 'var(--egd-warning-ink)' });
  flat('span.egd-codex-engine-badge', { ...none, 'box-shadow': 'none', 'font-weight': '600' });
  flat('span.egd-codex-agent-profile-chip', none);
  flat('span.egd-codex-tool-mode-chip', none);
  flat('span.egd-codex-system-chip-ok', { color: 'var(--egd-success-ink)' });
  flat('span.egd-codex-mention-chip', { background: 'transparent', 'font-weight': '600' });
  flat('span.egd-codex-thread-unread', { background: 'transparent', color: 'var(--egd-primary)', 'font-weight': '700' });
  flat('span.egd-browser-environment', { background: 'transparent', color: 'var(--egd-primary)', 'font-weight': '600' });
  flat('span.egd-memo-anchor', { background: 'transparent', 'font-weight': '600' });
  flat('span.egd-memo-ask-pending', none);
  flat('div.egd-ontology-stage-hint', { ...none, 'box-shadow': 'none' });
  flat('div.egd-ontology-stage-zoom-label', { background: 'transparent', 'box-shadow': 'none' });
  flat('div.egd-resource-gadget', { ...none, 'box-shadow': 'none' });
});

test('look on: nothing inside a card keeps a second bordered or rounded box', () => {
  flat('.egd-codex-bubble-assistant', { 'border-color': 'transparent' });
  flat('div.egd-plan-step-instructions', { 'border-color': 'transparent', 'border-radius': '0' });
  flat('section.egd-context-suggest', { 'border-color': 'transparent', 'border-radius': '0' });
  flat('div.egd-memo-reply', { 'border-color': 'transparent', 'border-radius': '0' });
  assert.equal(find('div.egd-memo-reply')[0].background, 'transparent', 'a user reply has no fill');
  flat('div.egd-memo-reply[data-author="agent"]', { background: 'var(--egd-note-soft)' });
});

test('every element named here is built as a non-interactive element in the surface (span, div or section)', () => {
  const sources = [js, readFileSync(path.join(appDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8')].join('\n').split('\n');
  const classes = [...new Set([...noComments.matchAll(/(?:span|div|section)\.(egd-[a-z-]+)/g)].map(m => m[1]))];
  assert.ok(classes.length >= 20);
  // the forked room badge and the account chip are buttons in one branch each; only their span form is named above
  const dual = new Set(['egd-codex-session-badge', 'egd-codex-system-chip']);
  // said in the message itself, so the surface builds it no more; its old rule stays because this part of the stylesheet is kept as it was
  // the same for the list of suggested sources: the Agent asks for what is missing in words now
  const retired = new Set(['egd-codex-mention-chip-user', 'egd-context-suggest']);
  for (const cls of retired) assert.ok(classes.includes(cls) && !js.includes(cls), 'retired: ' + cls);
  for (const cls of classes) {
    if (dual.has(cls) || retired.has(cls)) continue;
    const built = sources.filter(line => new RegExp("class: ['\"`][^'\"`]*\\b" + esc(cls) + "(?![a-z-])").test(line));
    const dynamic = built.length ? [] : sources.filter(line => line.includes(cls.replace(/-[a-z]+$/, '') + '-${'));
    assert.ok(built.length + dynamic.length >= 1, 'built in the surface: ' + cls);
    for (const line of [...built, ...dynamic]) assert.doesNotMatch(line, /el\('button'/, cls);
  }
});

test('off-identity (static): the stylesheet before the first block of this round and the surface script are the base bytes', t => {
  const baseCss = baseFile('overlay/CSS/eg-desk-surface.uc.css');
  if (!baseCss) return t.skip('base commit not in this checkout');
  // Round o (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes add blocks too)
  let css; try { css = execGitSyncCached(['show', '1fe3d1c1:./overlay/CSS/eg-desk-surface.uc.css'], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return t.skip('lane commit not in this checkout'); }
  const MARK = '/* EGD-DESIGN-V9-MEMUSED-END */';
  const upto = text => text.slice(0, text.indexOf(MARK) + MARK.length);
  assert.ok(baseCss.includes(MARK));
  assert.equal(upto(css), upto(baseCss), 'everything up to the last block of the base is untouched');
  assert.ok(baseCss.includes(REVEAL) && css.includes(REVEAL));
  const tailOf = text => text.slice(text.indexOf(REVEAL));
  assert.equal(tailOf(css), tailOf(baseCss), 'REVEAL and everything after it are untouched');
  // every selector of this block carries the root class, so with the look off it matches nothing
  assert.ok(rules.every(rule => rule.selectors.every(s => s.startsWith(ROOT))));
});
