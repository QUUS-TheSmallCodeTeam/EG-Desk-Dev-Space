// Z-S7 (Z-S1 G2-05) acceptance tests for EGDESK_CHAT_HEADER_SINGLE_LINE (Z-DESIGN-V3 default on; opt out with =off/0/false/no/disabled):
// Simplifies Canvas Chat card dual header chrome (traffic lights row + conversation head row)
// into a single 40px row under :root.egd-design-virtual[data-egd-chat-header-single-line="1"],
// leaving Browser card 2-line header (title + URL) untouched and documenting the P5/P7 exception.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = path.join(appDir, 'helper/codex-bridge-server.mjs');
const jsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');
const philosophyPath = path.join(appDir, 'docs/design/EGDESK_UIUX_PHILOSOPHY.md');

const bridgeSrc = readFileSync(bridgePath, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readFileSync(jsPath, 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');
const philosophySrc = readFileSync(philosophyPath, 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const CSS_BEGIN = '/* EGD-DESIGN-V9-CHATSINGLEHEAD-BEGIN */';
const CSS_END = '/* EGD-DESIGN-V9-CHATSINGLEHEAD-END */';
const JS_BEGIN_RE = /  \/\/ EGD-DESIGN-V9-CHATSINGLEHEAD-JS-BEGIN[^\n]*\n/;
const JS_END_MARK = '  // EGD-DESIGN-V9-CHATSINGLEHEAD-JS-END';
const SCOPE_PREFIX = ':root.egd-design-virtual[data-egd-chat-header-single-line="1"]';

function extractJsSection(source) {
  const m = JS_BEGIN_RE.exec(source);
  assert.ok(m, 'JS section EGD-DESIGN-V9-CHATSINGLEHEAD-JS-BEGIN must exist');
  const end = source.indexOf(JS_END_MARK, m.index);
  assert.ok(end > m.index, 'JS section EGD-DESIGN-V9-CHATSINGLEHEAD-JS-END must exist');
  return source.slice(m.index, end + JS_END_MARK.length);
}

function makeMockHarness({ lookOn = true } = {}) {
  let look = lookOn;
  const attrs = {};
  const writes = [];

  const dataset = new Proxy({}, {
    get(_, k) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      return attrs[attr];
    },
    set(_, k, v) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      attrs[attr] = String(v);
      writes.push(['dataset.set', attr, String(v)]);
      return true;
    },
    deleteProperty(_, k) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      delete attrs[attr];
      writes.push(['dataset.delete', attr]);
      return true;
    },
    has(_, k) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      return Object.hasOwn(attrs, attr);
    },
  });

  const root = {
    dataset,
    getAttribute: (name) => (Object.hasOwn(attrs, name) ? attrs[name] : null),
    hasAttribute: (name) => Object.hasOwn(attrs, name),
    setAttribute: (name, val) => {
      attrs[name] = String(val);
      writes.push(['setAttribute', name, String(val)]);
    },
    removeAttribute: (name) => {
      delete attrs[name];
      writes.push(['removeAttribute', name]);
    },
  };

  const doc = { documentElement: root };
  const state = { codex: {} };
  const designVirtualWatch = { isOn: () => look };

  const block = extractJsSection(jsSrc);
  const api = new Function(
    'document',
    'state',
    'designVirtualWatch',
    `${block}\nreturn { chatHeaderSingleLineEnabled, chatHeaderSingleLineOn, syncChatHeaderSingleLineActive, bridgeChatHeaderSingleLineField };`,
  )(doc, state, designVirtualWatch);

  return {
    api,
    attrs,
    root,
    writes,
    state,
    setLook(next) {
      look = next;
    },
  };
}

function evalBridgeCapability(envVal) {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  const lineMatch = bridgeSrc.match(/\.\.\.\((isDefaultOnFlag\(process\.env\.EGDESK_CHAT_HEADER_SINGLE_LINE\)\s*\?\s*\{\s*chatHeaderSingleLine:\s*true\s*\}\s*:\s*\{\})\),/);
  assert.ok(lineMatch, 'codex-bridge-server.mjs must expose chatHeaderSingleLine behind isDefaultOnFlag(process.env.EGDESK_CHAT_HEADER_SINGLE_LINE)');
  const caps = new Function('process', `${helperDecl}; return { ...(${lineMatch[1]}) };`)({
    env: envVal === undefined ? {} : { EGDESK_CHAT_HEADER_SINGLE_LINE: envVal },
  });
  return caps;
}

function extractCssBlock(source) {
  const lookBegin = source.indexOf(LOOK_BEGIN);
  const lookEnd = source.lastIndexOf(LOOK_END);
  const revealBegin = source.indexOf(REVEAL_BEGIN);
  const begin = source.indexOf(CSS_BEGIN);
  const end = source.indexOf(CSS_END);
  assert.ok(begin > lookBegin && end > begin && end < revealBegin && revealBegin < lookEnd,
    'EGD-DESIGN-V9-CHATSINGLEHEAD block must sit inside EGD-DESIGN-VIRTUAL before EGD-DESIGN-V9-REVEAL');
  assert.equal(source.split('EGD-DESIGN-V9-CHATSINGLEHEAD').length - 1, 2,
    'EGD-DESIGN-V9-CHATSINGLEHEAD marker appears once as BEGIN/END pair');
  return source.slice(begin, end + CSS_END.length);
}

function resolveFontPx(val, rootProps) {
  const trimmed = String(val || '').trim();
  const varMatch = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  const raw = varMatch ? (rootProps[varMatch[1]] || '') : trimmed;
  const pxMatch = /^([0-9]+(?:\.[0-9]+)?)px$/i.exec(raw.trim());
  return pxMatch ? Number(pxMatch[1]) : null;
}

test('1. Explicit opt-out OFF (=off/0/false/no/disabled): capability absent, root attr absent, zero DOM writes, registered in BRIDGE_COMPOSITION', () => {
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CHAT_HEADER_SINGLE_LINE'),
    'EGDESK_CHAT_HEADER_SINGLE_LINE must be registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  for (const val of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
    const caps = evalBridgeCapability(val);
    assert.equal(Object.hasOwn(caps, 'chatHeaderSingleLine'), false, `OFF value ${String(val)} must not set chatHeaderSingleLine`);
    assert.equal(Boolean(caps.chatHeaderSingleLine), false, `OFF value ${String(val)} must keep chatHeaderSingleLine false`);
  }

  const h = makeMockHarness({ lookOn: true });
  assert.deepEqual(h.api.bridgeChatHeaderSingleLineField({ capabilities: {} }), {});
  assert.deepEqual(h.api.bridgeChatHeaderSingleLineField({ capabilities: { chatHeaderSingleLine: false } }), {});
  assert.deepEqual(h.api.bridgeChatHeaderSingleLineField(null), {});
  assert.equal(h.api.chatHeaderSingleLineOn(), false);
  assert.equal(h.root.dataset.egdChatHeaderSingleLine, undefined);
  assert.equal(h.root.getAttribute('data-egd-chat-header-single-line'), null);
  assert.deepEqual(h.writes, [], 'OFF path must perform zero DOM writes');
});

test('2. Flag ON (default unset & EGDESK_CHAT_HEADER_SINGLE_LINE=on): capability true, root attr=1 only with canonical virtual look, clean toggle-off', () => {
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    const caps = evalBridgeCapability(onVal);
    assert.equal(caps.chatHeaderSingleLine, true, `ON value ${String(onVal)} must expose chatHeaderSingleLine: true`);
  }

  let pos = 0;
  let sites = 0;
  while (true) {
    const dv = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),', pos);
    if (dv < 0) break;
    const hook = jsSrc.indexOf('bridgeChatHeaderSingleLineField(bridgeState)', dv);
    assert.ok(hook > dv && hook - dv < 6500, `bridgeChatHeaderSingleLineField follows bridgeDesignVirtualField at offset ${dv}`);
    sites += 1;
    pos = dv + 1;
  }
  assert.equal(sites, 2, 'both bridge state update sites wire bridgeChatHeaderSingleLineField');

  // When canonical virtual look is OFF, capability=true must NOT set root attribute (zero DOM writes)
  const hLookOff = makeMockHarness({ lookOn: false });
  hLookOff.api.bridgeChatHeaderSingleLineField({ capabilities: { chatHeaderSingleLine: true } });
  assert.equal(hLookOff.api.chatHeaderSingleLineOn(), false);
  assert.equal(hLookOff.root.dataset.egdChatHeaderSingleLine, undefined);
  assert.equal(hLookOff.root.getAttribute('data-egd-chat-header-single-line'), null);
  assert.deepEqual(hLookOff.writes, [], 'must not write DOM attribute when canonical virtual look is off');

  // Look ON + capability ON sets root attribute to '1'
  const h = makeMockHarness({ lookOn: true });
  const fieldOn = h.api.bridgeChatHeaderSingleLineField({ capabilities: { chatHeaderSingleLine: true } });
  Object.assign(h.state.codex, fieldOn);
  assert.deepEqual(fieldOn, { chatHeaderSingleLineUi: true });
  assert.equal(h.api.chatHeaderSingleLineOn(), true);
  assert.equal(h.root.dataset.egdChatHeaderSingleLine, '1');
  assert.equal(h.root.getAttribute('data-egd-chat-header-single-line'), '1');

  // Canonical virtual look turns off -> attribute cleaned up
  h.setLook(false);
  h.api.bridgeChatHeaderSingleLineField({ capabilities: { chatHeaderSingleLine: true } });
  assert.equal(h.api.chatHeaderSingleLineOn(), false);
  assert.equal(h.root.dataset.egdChatHeaderSingleLine, undefined);
  assert.equal(h.root.getAttribute('data-egd-chat-header-single-line'), null);

  // Look turns back on -> attribute restored
  h.setLook(true);
  h.api.bridgeChatHeaderSingleLineField({ capabilities: { chatHeaderSingleLine: true } });
  assert.equal(h.api.chatHeaderSingleLineOn(), true);
  assert.equal(h.root.dataset.egdChatHeaderSingleLine, '1');

  // Capability turns off -> attribute cleaned up
  const fieldOff = h.api.bridgeChatHeaderSingleLineField({ capabilities: {} });
  assert.deepEqual(fieldOff, { chatHeaderSingleLineUi: false });
  assert.equal(h.root.dataset.egdChatHeaderSingleLine, undefined);
  assert.equal(h.root.getAttribute('data-egd-chat-header-single-line'), null);
});

test('3. CSS block strictly scoped inside EGD-DESIGN-VIRTUAL, single-line layout & ellipsis intact, Browser card untouched, token/hygiene clean', () => {
  const block = extractCssBlock(cssSrc);
  assert.equal(/\u2014/.test(block), false, 'no em-dash in chat header block');

  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/!important/i.test(noComments), false, 'no !important in chat header block');
  assert.equal(/transition\s*:\s*all\b/i.test(noComments), false, 'no transition: all in chat header block');
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(noComments), false, 'no hardcoded hex colors in chat header block');
  assert.equal(/\b(?:rgba?|hsla?)\(/i.test(noComments), false, 'no hardcoded rgb/hsl colors in chat header block');

  const blockRules = readCssRules(block);
  assert.ok(blockRules.length >= 10, `expected >= 10 rules in chat header block, got ${blockRules.length}`);

  const lightProps = readRootProperties(cssSrc, { scheme: 'light' });
  const darkProps = readRootProperties(cssSrc, { scheme: 'dark' });

  let hasHeadCollapse = false;
  let hasHeaderOverlay = false;
  let hasInteractivePointerAuto = false;
  let hasConversationHeadRow = false;
  let hasTitleEllipsis = false;
  let hasThreadTitleEllipsis = false;

  for (const rule of blockRules) {
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(SCOPE_PREFIX), `selector must start strictly with ${SCOPE_PREFIX}: ${sel}`);
      assert.equal(/\.egd-browser-card\b|\.egd-card-header\b|\.egd-desk-window-titlebar\b|\.egd-desk-window-toolbar\b|\.egd-card-omnibox\b/.test(sel), false,
        `browser card 2-line header must never be touched: ${sel}`);
      assert.equal(/#egd-hud\b/.test(sel), false, `HUD drawer must not be modified by canvas chat card header block: ${sel}`);
      assert.ok(sel.includes('.egd-chat-card'), `every rule must stay scoped to .egd-chat-card: ${sel}`);
      assert.ok(sel.includes(':not(.egd-card-collapsed)'), `every rule must preserve collapsed chat card header: ${sel}`);
    }

    const declMap = Object.fromEntries(rule.declarations);
    for (const [prop, val] of rule.declarations) {
      if (prop === 'font-size') {
        const pxLight = resolveFontPx(val, lightProps);
        const pxDark = resolveFontPx(val, darkProps);
        assert.ok(pxLight !== null && pxLight >= 10, `light font-size must be >= 10px, got ${val} (${pxLight})`);
        assert.ok(pxDark !== null && pxDark >= 10, `dark font-size must be >= 10px, got ${val} (${pxDark})`);
      }
      if (prop === 'background' || prop === 'background-color' || prop === 'border-bottom-color' || prop === 'color') {
        assert.equal(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i.test(val), false, `semantic tokens only for ${prop}: ${val}`);
      }
    }

    if (rule.selectors.some(s => s.endsWith('> .egd-chat-card-head')) && declMap.height === '0') {
      hasHeadCollapse = true;
    }
    if (rule.selectors.some(s => s.endsWith('> .egd-chat-card-header')) && declMap.position === 'absolute' && declMap['pointer-events'] === 'none') {
      hasHeaderOverlay = true;
    }
    if (rule.selectors.some(s => s.includes('.egd-card-dots-shell') && s.includes('.egd-chat-card-actions')) && declMap['pointer-events'] === 'auto') {
      hasInteractivePointerAuto = true;
    }
    if (rule.selectors.some(s => s.includes('.egd-codex-conversation-hud-head')) && declMap.display === 'flex' && declMap['min-height'] === 'var(--egdv-ch1-head-height)') {
      hasConversationHeadRow = true;
    }
    if (rule.selectors.some(s => s.endsWith('.egd-codex-conversation-hud-title'))
      && /^(?:0|min\(\s*100%\s*,\s*[0-9]+(?:\.[0-9]+)?px\s*\))$/i.test(String(declMap['min-width'] || '').trim())
      && declMap.overflow === 'hidden'
      && declMap['white-space'] === 'nowrap'
      && declMap['text-overflow'] === 'ellipsis') {
      hasTitleEllipsis = true;
    }
    if (rule.selectors.some(s => s.endsWith('.egd-codex-thread-active-title'))
      && declMap['min-width'] === '0'
      && declMap.overflow === 'hidden'
      && declMap['white-space'] === 'nowrap'
      && declMap['text-overflow'] === 'ellipsis') {
      hasThreadTitleEllipsis = true;
    }
  }

  assert.equal(hasHeadCollapse, true, 'must collapse .egd-chat-card-head flow height to 0 in conversation mode');
  assert.equal(hasHeaderOverlay, true, 'must overlay .egd-chat-card-header onto the single row with pointer-events: none');
  assert.equal(hasInteractivePointerAuto, true, 'must keep dots, board menu, and card actions interactive (pointer-events: auto)');
  assert.equal(hasConversationHeadRow, true, 'must align conversation head into a single flex row at --egd-ch1-head-height');
  assert.equal(hasTitleEllipsis, true, 'conversation title must truncate cleanly with min-width: 0 and text-overflow: ellipsis');
  assert.equal(hasThreadTitleEllipsis, true, 'board thread title must truncate cleanly with min-width: 0 and text-overflow: ellipsis');

  // Contrast check for chat header text over paper surface in light and dark schemes
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const bg = resolveColor('var(--egd-surface-elevated)', props);
    const fg = resolveColor('var(--egd-on-surface)', props);
    const fgMuted = resolveColor('var(--egd-on-surface-variant)', props);
    assert.ok(bg && bg.a === 1, `${scheme} --egd-surface-elevated must be opaque`);
    assert.ok(contrastRatio(compositeOver(fg, bg), bg) >= 4.5, `${scheme} title contrast >= 4.5:1`);
    assert.ok(contrastRatio(compositeOver(fgMuted, bg), bg) >= 4.5, `${scheme} secondary icon/meta contrast >= 4.5:1`);
  }
});

test('4. Philosophy doc P5 documents Browser card 2-line URL exception (P7) and EGDESK_CHAT_HEADER_SINGLE_LINE default-on flag with opt-out', () => {
  const p5Start = philosophySrc.indexOf('### P5.');
  const p6Start = philosophySrc.indexOf('### P6.');
  assert.ok(p5Start >= 0 && p6Start > p5Start, 'P5 and P6 sections must exist in EGDESK_UIUX_PHILOSOPHY.md');
  const p5Section = philosophySrc.slice(p5Start, p6Start);
  assert.match(p5Section, /브라우저 카드/, 'P5 must state the Browser card exception');
  assert.match(p5Section, /도메인.*보안|P7/, 'P5 must cite domain/security (P7) rationale for Browser card 2-line header');
  assert.match(p5Section, /제목\+URL 2줄|2줄/, 'P5 must allow 2 lines (title + URL) for Browser cards');
  assert.match(p5Section, /EGDESK_CHAT_HEADER_SINGLE_LINE/, 'P5 must reference EGDESK_CHAT_HEADER_SINGLE_LINE');
  assert.match(p5Section, /기본 켬/, 'P5 must note EGDESK_CHAT_HEADER_SINGLE_LINE is default on');
  assert.match(p5Section, /off.*끄기|끄기 지원/, 'P5 must note EGDESK_CHAT_HEADER_SINGLE_LINE supports explicit opt-out');
});

// Compute CSS Selectors Level 4 specificity [idCount, classAttrPseudoCount, typeCount]
// for a single complex selector, including :is(), :not(), :has(), and :where().
function splitSelectorListTopLevel(str) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const part = str.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function compareSpecificity(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function selectorSpecificity(selector) {
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  const s = selector.trim();
  while (i < s.length) {
    const ch = s[i];
    if (/\s|>|\+|~/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '[') {
      b += 1;
      const close = s.indexOf(']', i + 1);
      i = close >= 0 ? close + 1 : s.length;
      continue;
    }
    if (ch === '#') {
      a += 1;
      i += 1;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === '.') {
      b += 1;
      i += 1;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === ':') {
      const isPseudoEl = s[i + 1] === ':';
      i += isPseudoEl ? 2 : 1;
      const nameStart = i;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      const name = s.slice(nameStart, i).toLowerCase();
      if (s[i] === '(') {
        let depth = 1;
        const argStart = i + 1;
        i += 1;
        while (i < s.length && depth > 0) {
          if (s[i] === '(') depth += 1;
          else if (s[i] === ')') depth -= 1;
          i += 1;
        }
        const arg = s.slice(argStart, i - 1);
        if (name === 'where') {
          // :where() always contributes (0, 0, 0)
        } else if (name === 'is' || name === 'not' || name === 'has') {
          let best = [0, 0, 0];
          for (const branch of splitSelectorListTopLevel(arg)) {
            const sp = selectorSpecificity(branch);
            if (compareSpecificity(sp, best) > 0) best = sp;
          }
          a += best[0];
          b += best[1];
          c += best[2];
        } else {
          b += 1;
        }
      } else if (isPseudoEl) {
        c += 1;
      } else {
        b += 1;
      }
      continue;
    }
    if (ch === '*') {
      i += 1;
      if (s[i] === '|') {
        i += 1;
        if (s[i] === '*') i += 1;
        else if (/[A-Za-z_-]/.test(s[i] || '')) {
          c += 1;
          while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
        }
      }
      continue;
    }
    if (/[A-Za-z_-]/.test(ch)) {
      const start = i;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
      if (s[i] === '|') {
        i += 1;
        if (s[i] === '*') i += 1;
        else if (/[A-Za-z_-]/.test(s[i] || '')) {
          c += 1;
          while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
        }
      } else if (i > start) {
        c += 1;
      }
      continue;
    }
    i += 1;
  }
  return [a, b, c];
}

// Validate CSS Namespaces Level 3/4 compound selector syntax & match an element's namespace + tag + class.
// Under @namespace url("http://www.w3.org/1999/xhtml"), unprefixed .class binds to XHTML and misses SVG;
// bare `*|.class` is a syntax error (namespace prefix requires `*` or element ident before `.class`).
function matchesCompoundUnderDefaultNs(compound, { defaultNs, elementNs, tagName, classes }) {
  const token = compound.trim();
  if (!token) return false;
  const classNames = [...token.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(m => m[1]);
  if (!classNames.length || !classNames.every(c => classes.includes(c))) return false;
  const head = token.split(/[.:[#]/)[0];
  if (head.includes('|')) {
    const parts = head.split('|');
    if (parts.length !== 2) return false;
    const [prefix, local] = parts;
    // CSS grammar: namespace_prefix must be followed by `*` or element local name, never empty (`*|.foo` is invalid).
    if (!local) return false;
    if (prefix !== '*' && prefix !== 'svg') return false;
    if (local !== '*' && local.toLowerCase() !== tagName.toLowerCase()) return false;
    return true;
  }
  if (elementNs !== defaultNs) return false;
  if (head && head !== '*' && head.toLowerCase() !== tagName.toLowerCase()) return false;
  return true;
}

function parsePxProp(val) {
  const m = /^([0-9]+(?:\.[0-9]+)?)px$/i.exec(String(val || '').trim());
  return m ? Number(m[1]) : null;
}

function parseFlexShorthand(val) {
  const parts = String(val || '').trim().split(/\s+/);
  if (parts.length < 2) return null;
  const grow = Number(parts[0]);
  const shrink = Number(parts[1]);
  if (!Number.isFinite(grow) || !Number.isFinite(shrink)) return null;
  return { grow, shrink, basis: parts[2] || 'auto' };
}

test('5. Live QA regression 1 (Z-S7-fix): active #egd-canvas-layer .egd-entity-active header stays transparent over competing ID gradient rules', () => {
  const block = extractCssBlock(cssSrc);
  const blockRules = readCssRules(block);
  const allRules = readCssRules(cssSrc);
  const blockStart = cssSrc.indexOf(CSS_BEGIN);

  // Competing rules outside EGD-DESIGN-V9-CHATSINGLEHEAD (e.g., ambient-desk-chrome & state-token-unification).
  const competingSpecs = [];
  for (const rule of allRules) {
    const declMap = Object.fromEntries(rule.declarations);
    const bg = declMap.background || declMap['background-image'] || '';
    if (!/linear-gradient/i.test(bg)) continue;
    for (const sel of rule.selectors) {
      if (sel.includes('#egd-canvas-layer') && sel.includes('.egd-chat-card.egd-entity-active') && sel.includes('.egd-chat-card-header')) {
        competingSpecs.push({ sel, spec: selectorSpecificity(sel) });
      }
    }
  }
  assert.ok(competingSpecs.length >= 2, `expected >= 2 competing #egd-canvas-layer active chat header gradient rules, found ${competingSpecs.length}`);

  const overlayRule = blockRules.find(r =>
    r.selectors.some(s => s.endsWith('> .egd-chat-card-header'))
    && Object.fromEntries(r.declarations).position === 'absolute',
  );
  assert.ok(overlayRule, 'single-line .egd-chat-card-header overlay rule must exist');
  const overlayDecls = Object.fromEntries(overlayRule.declarations);
  assert.equal(overlayDecls.background, 'transparent', 'overlay header must keep background: transparent');
  assert.equal(overlayDecls['background-image'], 'none', 'overlay header must explicitly clear background-image: none');

  const activeCanvasOverlaySelectors = overlayRule.selectors.filter(s =>
    s.includes('#egd-canvas-layer')
    && s.includes('.egd-chat-card.egd-entity-active')
    && s.endsWith('> .egd-chat-card-header'),
  );
  assert.ok(activeCanvasOverlaySelectors.length >= 1,
    'overlay header rule must include an #egd-canvas-layer .egd-chat-card.egd-entity-active selector');

  const nonActiveCanvasOverlaySelectors = overlayRule.selectors.filter(s =>
    s.includes('#egd-canvas-layer')
    && !s.includes('.egd-entity-active')
    && s.endsWith('> .egd-chat-card-header'),
  );
  assert.ok(nonActiveCanvasOverlaySelectors.length >= 1,
    'overlay header rule must include an #egd-canvas-layer .egd-chat-card selector');

  const maxOverlayActiveSpec = activeCanvasOverlaySelectors
    .map(selectorSpecificity)
    .reduce((best, cur) => (compareSpecificity(cur, best) > 0 ? cur : best), [0, 0, 0]);
  for (const comp of competingSpecs) {
    assert.ok(compareSpecificity(maxOverlayActiveSpec, comp.spec) > 0,
      `single-line active overlay specificity ${JSON.stringify(maxOverlayActiveSpec)} must beat ${comp.sel} ${JSON.stringify(comp.spec)}`);
  }
  assert.ok(blockStart > cssSrc.indexOf('#egd-canvas-layer .egd-chat-card.egd-entity-active .egd-chat-card-header'),
    'EGD-DESIGN-V9-CHATSINGLEHEAD must appear after competing active header gradient rules');
});

test('6. Live QA regression 2 (Z-S7-fix): *|*.egd-window-kind-icon matches SVG namespace under XHTML @namespace so kind icon never overlaps back button', () => {
  const block = extractCssBlock(cssSrc);
  const blockRules = readCssRules(block);

  const nsMatch = /@namespace\s+url\(["']([^"']+)["']\)\s*;/.exec(cssSrc);
  assert.ok(nsMatch && nsMatch[1] === 'http://www.w3.org/1999/xhtml', 'stylesheet must declare XHTML default @namespace');
  const defaultNs = nsMatch[1];
  const svgIconEl = { defaultNs, elementNs: 'http://www.w3.org/2000/svg', tagName: 'svg', classes: ['egd-ui-icon', 'egd-window-kind-icon'] };

  // Sensitivity checks: unprefixed selector misses SVG; bare `*|.class` is syntactically invalid CSS.
  assert.equal(matchesCompoundUnderDefaultNs('.egd-window-kind-icon', svgIconEl), false,
    'unprefixed .egd-window-kind-icon fails to match SVG under XHTML @namespace');
  assert.equal(matchesCompoundUnderDefaultNs('*|.egd-window-kind-icon', svgIconEl), false,
    'bare *|.egd-window-kind-icon without universal * is invalid CSS syntax');
  assert.equal(matchesCompoundUnderDefaultNs('*|*.egd-window-kind-icon', svgIconEl), true,
    '*|*.egd-window-kind-icon matches SVG namespace validly');

  const hideTitleGroupRules = blockRules.filter(r =>
    Object.fromEntries(r.declarations).display === 'none'
    && r.selectors.some(s => s.includes('.egd-chat-card-title-group')),
  );
  assert.ok(hideTitleGroupRules.length >= 1, 'title-group hide rule must exist');

  const hideTargets = hideTitleGroupRules.flatMap(r => r.selectors).flatMap(sel => {
    const tail = sel.split('>').at(-1).trim();
    const isMatch = /^:is\((.+)\)$/.exec(tail);
    return isMatch ? splitSelectorListTopLevel(isMatch[1]) : [tail];
  });
  assert.ok(hideTargets.some(t => matchesCompoundUnderDefaultNs(t, svgIconEl)),
    `title-group hide rule must match SVG .egd-window-kind-icon with *|*.egd-window-kind-icon, got targets: ${JSON.stringify(hideTargets)}`);
  assert.ok(hideTargets.some(t => t.trim() === '.egd-chat-card-title'),
    'title-group hide rule must also hide .egd-chat-card-title');
});

test('7. Live QA regression 3 (Z-S7-fix): right gutter >= 136px for board menu + proc toolbar (0px overlap) and readable title width budget', () => {
  const block = extractCssBlock(cssSrc);
  const blockRules = readCssRules(block);

  let basePadStart = null;
  let basePadEnd = null;
  let boardOnlyPadEnd = null;
  let procOnlyPadEnd = null;
  let boardAndProcPadEnd = null;
  for (const rule of blockRules) {
    const declMap = Object.fromEntries(rule.declarations);
    if (!declMap['--egdv-ch1-pad-end']) continue;
    const px = parsePxProp(declMap['--egdv-ch1-pad-end']);
    assert.ok(px !== null, `--egdv-ch1-pad-end must be px, got ${declMap['--egdv-ch1-pad-end']}`);
    const sel = rule.selectors[0];
    if (sel.includes('.egd-desk-window-board-menu[data-owned="none"]')) continue;
    const hasBoard = sel.includes(':has(> .egd-chat-card-head .egd-desk-window-board:not([hidden]))')
      && !sel.includes(':not(:has(> .egd-chat-card-head .egd-desk-window-board:not([hidden])))');
    const hasProc = sel.includes(':has(> .egd-chat-card-head .egd-proc-toolbar)')
      && !sel.includes(':not(:has(> .egd-chat-card-head .egd-proc-toolbar))');
    if (!hasBoard && !hasProc) {
      basePadEnd = px;
      basePadStart = parsePxProp(declMap['--egdv-ch1-pad-start']);
    } else if (hasBoard && !hasProc) {
      boardOnlyPadEnd = px;
    } else if (!hasBoard && hasProc) {
      procOnlyPadEnd = px;
    } else if (hasBoard && hasProc) {
      boardAndProcPadEnd = px;
    }
  }
  assert.ok(basePadStart !== null && basePadStart >= 76, `base --egdv-ch1-pad-start must be >= 76px, got ${basePadStart}`);
  assert.ok(basePadEnd !== null && basePadEnd >= 80, `base --egdv-ch1-pad-end must be >= 80px, got ${basePadEnd}`);
  assert.ok(procOnlyPadEnd !== null && procOnlyPadEnd >= 136,
    `proc-toolbar --egdv-ch1-pad-end must be >= 136px to prevent 13.5px overlap with board menu, got ${procOnlyPadEnd}`);
  assert.ok(boardOnlyPadEnd !== null && boardOnlyPadEnd >= basePadEnd + 64,
    `board-only --egdv-ch1-pad-end (${boardOnlyPadEnd}) must reserve >= 64px over base (${basePadEnd})`);
  assert.ok(boardAndProcPadEnd !== null && boardAndProcPadEnd >= procOnlyPadEnd + 64,
    `board+proc --egdv-ch1-pad-end (${boardAndProcPadEnd}) must reserve >= 64px over proc-only (${procOnlyPadEnd})`);

  // Title non-over-compression: flex-grow >= 1, readable min-width floor bounded by 100%, badges yield first, secondary chips shrinkable
  const titleRule = blockRules.find(r => r.selectors.some(s => s.endsWith('.egd-codex-conversation-hud-title')));
  assert.ok(titleRule, 'conversation title rule must exist');
  const titleDecls = Object.fromEntries(titleRule.declarations);
  const titleFlex = parseFlexShorthand(titleDecls.flex);
  assert.ok(titleFlex && titleFlex.grow >= 1 && titleFlex.shrink >= 1,
    `conversation title must use flex: 1 1 ... so it takes primary width, got ${titleDecls.flex}`);
  const minWidthFloorMatch = /^min\(\s*100%\s*,\s*([0-9]+(?:\.[0-9]+)?)px\s*\)$/i.exec(String(titleDecls['min-width'] || '').trim());
  assert.ok(minWidthFloorMatch && Number(minWidthFloorMatch[1]) >= 60,
    `conversation title must preserve a readable min-width floor via min(100%, >=60px), got ${titleDecls['min-width']}`);

  const badgesRule = blockRules.find(r => r.selectors.some(s => s.endsWith('.egd-codex-conversation-hud-badges')));
  assert.ok(badgesRule, 'conversation badges rule must exist');
  const badgesFlex = parseFlexShorthand(Object.fromEntries(badgesRule.declarations).flex);
  assert.ok(badgesFlex && badgesFlex.grow === 0 && badgesFlex.shrink > titleFlex.shrink,
    `conversation badges must yield width before title (shrink > ${titleFlex.shrink}), got ${Object.fromEntries(badgesRule.declarations).flex}`);

  const engineChipRule = blockRules.find(r =>
    r.selectors.some(s => s.endsWith('> button.egd-codex-engine-chip')),
  );
  assert.ok(engineChipRule, 'engine chip rule must exist');
  const engineChipDecls = Object.fromEntries(engineChipRule.declarations);
  const engineChipFlex = parseFlexShorthand(engineChipDecls.flex);
  assert.ok(engineChipFlex && engineChipFlex.shrink >= 1 && engineChipDecls['min-width'] === '0',
    `engine chip must be shrinkable (flex-shrink >= 1, min-width: 0) so title is not crushed, got flex=${engineChipDecls.flex} min-width=${engineChipDecls['min-width']}`);
});

test('8. Live QA polish (Z-S7-polish): narrow single-line card trims excess right gutter for hidden board + icon-only board-menu[data-owned="none"] with 0px overlap', () => {
  const block = extractCssBlock(cssSrc);
  const blockRules = readCssRules(block);

  const HIDDEN_BOARD_GUARD = ':not(:has(> .egd-chat-card-head .egd-desk-window-board:not([hidden])))';
  const UNOWNED_MENU_GUARD = ':has(> .egd-chat-card-head .egd-desk-window-board-menu[data-owned="none"])';
  const HAS_PROC = ':has(> .egd-chat-card-head .egd-proc-toolbar)';
  const NO_PROC = ':not(:has(> .egd-chat-card-head .egd-proc-toolbar))';

  let baseRule = null;
  let procOnlyRule = null;
  let unownedNoProcRule = null;
  let unownedProcRule = null;

  for (const rule of blockRules) {
    const declMap = Object.fromEntries(rule.declarations);
    if (!declMap['--egdv-ch1-pad-end']) continue;
    const sel = rule.selectors[0];
    const hasHiddenBoard = sel.includes(HIDDEN_BOARD_GUARD);
    const hasVisibleBoard = sel.includes(':has(> .egd-chat-card-head .egd-desk-window-board:not([hidden]))') && !hasHiddenBoard;
    const hasUnownedMenu = sel.includes(UNOWNED_MENU_GUARD);
    const hasNoProc = sel.includes(NO_PROC);
    const hasProc = sel.includes(HAS_PROC) && !hasNoProc;

    if (!hasVisibleBoard && !hasHiddenBoard && !hasUnownedMenu && !hasProc && !hasNoProc) {
      baseRule = rule;
    } else if (!hasVisibleBoard && !hasHiddenBoard && !hasUnownedMenu && hasProc) {
      procOnlyRule = rule;
    } else if (hasHiddenBoard && hasUnownedMenu && hasNoProc) {
      unownedNoProcRule = rule;
    } else if (hasHiddenBoard && hasUnownedMenu && hasProc) {
      unownedProcRule = rule;
    }
  }

  assert.ok(baseRule, 'base --egdv-ch1-pad-end rule must exist');
  assert.ok(procOnlyRule, 'general proc-toolbar --egdv-ch1-pad-end rule must exist');
  assert.ok(unownedProcRule, 'narrow unowned board-menu + proc-toolbar --egdv-ch1-pad-end rule must exist');
  assert.ok(unownedNoProcRule, 'narrow unowned board-menu (no proc-toolbar) --egdv-ch1-pad-end rule must exist');

  const basePadEnd = parsePxProp(Object.fromEntries(baseRule.declarations)['--egdv-ch1-pad-end']);
  const procOnlyPadEnd = parsePxProp(Object.fromEntries(procOnlyRule.declarations)['--egdv-ch1-pad-end']);
  const unownedProcPadEnd = parsePxProp(Object.fromEntries(unownedProcRule.declarations)['--egdv-ch1-pad-end']);
  const unownedNoProcPadEnd = parsePxProp(Object.fromEntries(unownedNoProcRule.declarations)['--egdv-ch1-pad-end']);

  // Right-side controls with hidden board + icon-only board-menu[data-owned="none"] + proc-toolbar:
  // 10px right padding + 24px dock + 4px gap + 28px proc glyph (or 36px text) + 4px gap + 24px board glyph = 94px (102px text).
  // 108px guarantees 0px overlap while reclaiming 36px from 144px for badges ("기억 근거") and engine chip.
  assert.ok(unownedProcPadEnd !== null && unownedProcPadEnd >= 104 && unownedProcPadEnd <= 112,
    `unowned+proc --egdv-ch1-pad-end must be within 104..112px for 0px overlap and badge readability, got ${unownedProcPadEnd}`);
  assert.ok(procOnlyPadEnd - unownedProcPadEnd >= 32,
    `unowned+proc --egdv-ch1-pad-end (${unownedProcPadEnd}) must reclaim >= 32px from general proc gutter (${procOnlyPadEnd})`);

  // Without proc-toolbar: 10px right padding + 24px dock + 4px gap + 24px board glyph = 62px.
  assert.ok(unownedNoProcPadEnd !== null && unownedNoProcPadEnd >= 76 && unownedNoProcPadEnd <= basePadEnd,
    `unowned (no proc) --egdv-ch1-pad-end must stay in 76..${basePadEnd}px, got ${unownedNoProcPadEnd}`);
  assert.ok(unownedNoProcPadEnd < unownedProcPadEnd,
    `unowned (no proc) gutter (${unownedNoProcPadEnd}) must stay below unowned+proc gutter (${unownedProcPadEnd})`);

  // Specificity checks: unowned narrow rules beat their general fallback counterparts while guarding hidden board.
  const baseSpec = selectorSpecificity(baseRule.selectors[0]);
  const procOnlySpec = selectorSpecificity(procOnlyRule.selectors[0]);
  const unownedNoProcSpec = selectorSpecificity(unownedNoProcRule.selectors[0]);
  const unownedProcSpec = selectorSpecificity(unownedProcRule.selectors[0]);
  assert.ok(compareSpecificity(unownedProcSpec, procOnlySpec) > 0,
    `unowned+proc specificity ${JSON.stringify(unownedProcSpec)} must beat general proc specificity ${JSON.stringify(procOnlySpec)}`);
  assert.ok(compareSpecificity(unownedNoProcSpec, baseSpec) > 0,
    `unowned (no proc) specificity ${JSON.stringify(unownedNoProcSpec)} must beat base specificity ${JSON.stringify(baseSpec)}`);
});
