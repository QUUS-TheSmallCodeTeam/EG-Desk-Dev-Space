// Z-S7 (Z-S1 G2-05) acceptance tests for EGDESK_CHAT_HEADER_SINGLE_LINE (default off):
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
  const lineMatch = bridgeSrc.match(/\.\.\.\((process\.env\.EGDESK_CHAT_HEADER_SINGLE_LINE\s*===\s*'on'\s*\?\s*\{\s*chatHeaderSingleLine:\s*true\s*\}\s*:\s*\{\})\),/);
  assert.ok(lineMatch, 'codex-bridge-server.mjs must expose chatHeaderSingleLine strictly behind EGDESK_CHAT_HEADER_SINGLE_LINE === \'on\'');
  const caps = new Function('process', `return { ...(${lineMatch[1]}) };`)({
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

test('1. Default OFF (unset / off): capability absent, root attr absent, zero DOM writes, registered in BRIDGE_COMPOSITION', () => {
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CHAT_HEADER_SINGLE_LINE'),
    'EGDESK_CHAT_HEADER_SINGLE_LINE must be registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  for (const val of [undefined, '', 'off', 'false', '0', '1', 'true', 'ON']) {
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

test('2. Flag ON (EGDESK_CHAT_HEADER_SINGLE_LINE=on): capability true, root attr=1 only with canonical virtual look, clean toggle-off', () => {
  const caps = evalBridgeCapability('on');
  assert.equal(caps.chatHeaderSingleLine, true);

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
      && declMap['min-width'] === '0'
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

test('4. Philosophy doc P5 documents Browser card 2-line URL exception (P7) and EGDESK_CHAT_HEADER_SINGLE_LINE default-off flag', () => {
  const p5Start = philosophySrc.indexOf('### P5.');
  const p6Start = philosophySrc.indexOf('### P6.');
  assert.ok(p5Start >= 0 && p6Start > p5Start, 'P5 and P6 sections must exist in EGDESK_UIUX_PHILOSOPHY.md');
  const p5Section = philosophySrc.slice(p5Start, p6Start);
  assert.match(p5Section, /브라우저 카드/, 'P5 must state the Browser card exception');
  assert.match(p5Section, /도메인.*보안|P7/, 'P5 must cite domain/security (P7) rationale for Browser card 2-line header');
  assert.match(p5Section, /제목\+URL 2줄|2줄/, 'P5 must allow 2 lines (title + URL) for Browser cards');
  assert.match(p5Section, /EGDESK_CHAT_HEADER_SINGLE_LINE/, 'P5 must reference EGDESK_CHAT_HEADER_SINGLE_LINE');
  assert.match(p5Section, /기본 꺼짐/, 'P5 must note EGDESK_CHAT_HEADER_SINGLE_LINE is default off');
});
