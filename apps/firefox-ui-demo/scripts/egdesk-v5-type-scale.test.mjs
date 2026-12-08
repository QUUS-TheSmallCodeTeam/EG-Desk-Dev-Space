// Round z+ Z-S13 (G1-03 / G2-11 / V5):
// 1. Safe-region raw font-size tokenization (EGD-FLAG-* and non-pinned EGD-DESIGN-V9-* blocks)
//    using existing root --egd-text-* tokens with exact fallback px values (0px computed change).
// 2. Default-on flag EGDESK_TYPE_SCALE_INTEGER (opt-out with =off/0/false/no/disabled) aligning half-pixel typography tokens
//    (--egd-text-xs / --egd-text-md) and all base half-pixel selectors to integer px steps
//    under :root.egd-type-scale-integer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules, readRootProperties } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = path.join(appDir, 'helper/codex-bridge-server.mjs');
const realEngineCheckPath = path.join(appDir, 'helper/egdesk-real-engine-check.mjs');
const jsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');

const bridgeSrc = readFileSync(bridgePath, 'utf8').replace(/\r\n/g, '\n');
const realEngineCheckSrc = readFileSync(realEngineCheckPath, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readFileSync(jsPath, 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const FLAG_BEGIN = '/* EGD-FLAG-BEGIN EGDESK_TYPE_SCALE_INTEGER */';
const FLAG_END = '/* EGD-FLAG-END EGDESK_TYPE_SCALE_INTEGER */';
const JS_BEGIN_RE = /  \/\/ EGD-DESIGN-V9-TYPESCALEINTEGER-JS-BEGIN[^\n]*\n/;
const JS_END_MARK = '  // EGD-DESIGN-V9-TYPESCALEINTEGER-JS-END';
const ROOT_CLASS = 'egd-type-scale-integer';
const ROOT_SCOPE = `:root.${ROOT_CLASS}`;

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const norm = (text) => text.replace(/\s+/g, ' ').trim();

function extractBlock(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker, start >= 0 ? start : 0);
  assert.ok(start >= 0 && end > start, `missing block ${startMarker} .. ${endMarker}`);
  return { start, end: end + endMarker.length, text: text.slice(start, end + endMarker.length) };
}

function extractJsSection(source) {
  const m = JS_BEGIN_RE.exec(source);
  assert.ok(m, 'JS section EGD-DESIGN-V9-TYPESCALEINTEGER-JS-BEGIN must exist');
  const end = source.indexOf(JS_END_MARK, m.index);
  assert.ok(end > m.index, 'JS section EGD-DESIGN-V9-TYPESCALEINTEGER-JS-END must exist');
  return source.slice(m.index, end + JS_END_MARK.length);
}

function makeFakeRoot(initialClasses = []) {
  const set = new Set(initialClasses);
  const writes = [];
  return {
    writes,
    classList: {
      contains: (c) => set.has(c),
      add: (c) => {
        writes.push(['add', c]);
        set.add(c);
      },
      remove: (c) => {
        writes.push(['remove', c]);
        set.delete(c);
      },
    },
  };
}

function makeSurfaceHarness(initialClasses = []) {
  const root = makeFakeRoot(initialClasses);
  const doc = { documentElement: root };
  const state = { codex: {} };
  const section = extractJsSection(jsSrc);
  const api = new Function(
    'document',
    'state',
    `${section}
     return {
       TYPE_SCALE_INTEGER_ROOT_CLASS,
       syncTypeScaleIntegerRootClass,
       bridgeTypeScaleIntegerField,
     };`,
  )(doc, state);
  return { root, state, api };
}

test('bridge: EGDESK_TYPE_SCALE_INTEGER defaults on via isDefaultOnFlag and omits capability on explicit opt-out (=off/0/false/no/disabled)', () => {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag declaration must exist');
  const line = bridgeSrc
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.includes('EGDESK_TYPE_SCALE_INTEGER') && !l.startsWith('//'));
  assert.equal(
    line,
    '...(isDefaultOnFlag(process.env.EGDESK_TYPE_SCALE_INTEGER) ? { typeScaleInteger: true } : {}),',
  );

  const evalCap = (envVal) => {
    const mockProcess = { env: envVal === undefined ? {} : { EGDESK_TYPE_SCALE_INTEGER: envVal } };
    return new Function('process', `${helperDecl}; return { ${line} };`)(mockProcess);
  };

  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap(onVal), { typeScaleInteger: true }, `ON value ${String(onVal)} must expose typeScaleInteger: true`);
  }
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
    const caps = evalCap(offVal);
    assert.deepEqual(caps, {}, `OFF value ${String(offVal)} must omit typeScaleInteger key`);
    assert.equal('typeScaleInteger' in caps, false);
  }

  assert.match(
    realEngineCheckSrc,
    /'EGDESK_TYPE_SCALE_INTEGER',\s*\/\//,
    'EGDESK_TYPE_SCALE_INTEGER must be registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );
});

test('surface JS: OFF writes nothing (0 DOM writes) and adds no state key; ON toggles .egd-type-scale-integer cleanly', () => {
  const { root, state, api } = makeSurfaceHarness();
  assert.equal(api.TYPE_SCALE_INTEGER_ROOT_CLASS, ROOT_CLASS);

  for (const offState of [
    undefined,
    null,
    {},
    { capabilities: {} },
    { capabilities: { typeScaleInteger: false } },
    { capabilities: { typeScaleInteger: 'on' } },
    { capabilities: { typeScaleInteger: 1 } },
  ]) {
    const patch = api.bridgeTypeScaleIntegerField(offState);
    Object.assign(state.codex, patch);
    assert.deepEqual(patch, {}, 'OFF must return empty patch');
    assert.equal('typeScaleInteger' in state.codex, false, 'OFF must not populate state.codex.typeScaleInteger');
  }
  assert.deepEqual(root.writes, [], 'OFF on clean root must perform 0 DOM writes');
  assert.equal(root.classList.contains(ROOT_CLASS), false);

  // Turn ON: adds class once and populates state.codex.typeScaleInteger = true
  const onPatch1 = api.bridgeTypeScaleIntegerField({ capabilities: { typeScaleInteger: true } });
  Object.assign(state.codex, onPatch1);
  assert.deepEqual(onPatch1, { typeScaleInteger: true });
  assert.equal(state.codex.typeScaleInteger, true);
  assert.equal(root.classList.contains(ROOT_CLASS), true);
  assert.deepEqual(root.writes, [['add', ROOT_CLASS]]);

  // Repeated ON poll: idempotent (0 extra DOM writes)
  const onPatch2 = api.bridgeTypeScaleIntegerField({ capabilities: { typeScaleInteger: true } });
  Object.assign(state.codex, onPatch2);
  assert.deepEqual(onPatch2, { typeScaleInteger: true });
  assert.deepEqual(root.writes, [['add', ROOT_CLASS]], 'repeated ON poll writes nothing');

  // Turn OFF after ON: removes class once and records false
  const offPatch1 = api.bridgeTypeScaleIntegerField({ capabilities: {} });
  Object.assign(state.codex, offPatch1);
  assert.deepEqual(offPatch1, { typeScaleInteger: false });
  assert.equal(state.codex.typeScaleInteger, false);
  assert.equal(root.classList.contains(ROOT_CLASS), false);
  assert.deepEqual(root.writes, [['add', ROOT_CLASS], ['remove', ROOT_CLASS]]);

  // Subsequent OFF poll: 0 extra DOM writes
  const offPatch2 = api.bridgeTypeScaleIntegerField({ capabilities: {} });
  Object.assign(state.codex, offPatch2);
  assert.deepEqual(offPatch2, { typeScaleInteger: false });
  assert.deepEqual(root.writes, [['add', ROOT_CLASS], ['remove', ROOT_CLASS]]);

  // Stale class present on initial OFF: removes only because already attached
  const stale = makeSurfaceHarness([ROOT_CLASS]);
  assert.deepEqual(stale.api.bridgeTypeScaleIntegerField({ capabilities: {} }), {});
  assert.equal(stale.root.classList.contains(ROOT_CLASS), false);
  assert.deepEqual(stale.root.writes, [['remove', ROOT_CLASS]]);

  // Direct sync via state.codex.typeScaleInteger
  const direct = makeSurfaceHarness();
  direct.api.syncTypeScaleIntegerRootClass();
  assert.deepEqual(direct.root.writes, [], 'direct sync when state.codex.typeScaleInteger is unset writes nothing');
  direct.state.codex.typeScaleInteger = true;
  direct.api.syncTypeScaleIntegerRootClass();
  assert.deepEqual(direct.root.writes, [['add', ROOT_CLASS]]);
  direct.state.codex.typeScaleInteger = false;
  direct.api.syncTypeScaleIntegerRootClass();
  assert.deepEqual(direct.root.writes, [['add', ROOT_CLASS], ['remove', ROOT_CLASS]]);

  // Both bridge sync call sites wire bridgeTypeScaleIntegerField with typeof guard
  const hooks = jsSrc.match(/typeof bridgeTypeScaleIntegerField === 'function' \? bridgeTypeScaleIntegerField\(bridgeState\) : \{\}/g) || [];
  assert.equal(hooks.length, 2, 'both bridge state sync paths must invoke bridgeTypeScaleIntegerField');
});

test('CSS EGD-FLAG EGDESK_TYPE_SCALE_INTEGER: dynamic static parse proves 100% coverage of all half-pixel typography rules', () => {
  const lookBegin = cssSrc.indexOf(LOOK_BEGIN);
  assert.ok(lookBegin > 0, 'EGD-DESIGN-VIRTUAL-BEGIN must exist');
  assert.equal(cssSrc.split(FLAG_BEGIN).length - 1, 1, 'FLAG_BEGIN appears exactly once');
  assert.equal(cssSrc.split(FLAG_END).length - 1, 1, 'FLAG_END appears exactly once');

  const block = extractBlock(cssSrc, FLAG_BEGIN, FLAG_END);
  assert.ok(block.end < lookBegin, 'EGDESK_TYPE_SCALE_INTEGER block must sit before EGD-DESIGN-VIRTUAL-BEGIN');

  // Default :root tokens stay completely unchanged when flag is off
  const lightProps = readRootProperties(cssSrc, { scheme: 'light' });
  const darkProps = readRootProperties(cssSrc, { scheme: 'dark' });
  for (const props of [lightProps, darkProps]) {
    assert.equal(props['--egd-text-2xs'], '10px');
    assert.equal(props['--egd-text-xs'], '10.5px');
    assert.equal(props['--egd-text-sm'], '11px');
    assert.equal(props['--egd-text-md'], '11.5px');
    assert.equal(props['--egd-text-base'], '12px');
    assert.equal(props['--egd-text-lg'], '13px');
  }

  // Flag block overrides the two half-pixel root tokens to integer values
  const flagRules = readCssRules(block.text);
  const rootTokenRule = flagRules.find(
    (r) => r.media.length === 0 && r.selectors.length === 1 && norm(r.selectors[0]) === ROOT_SCOPE,
  );
  assert.ok(rootTokenRule, 'block must declare integer token overrides on :root.egd-type-scale-integer');
  const rootOverrides = Object.fromEntries(rootTokenRule.declarations);
  assert.equal(rootOverrides['--egd-text-xs'], '11px');
  assert.equal(rootOverrides['--egd-text-md'], '12px');

  // Build map of covered selectors from the flag block itself (preserving raw !important detection)
  const rawImportantSelectors = new Set();
  const bareFlag = stripComments(block.text);
  for (const m of bareFlag.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = m[2];
    if (/font-size\s*:[^;]*!important/i.test(body)) {
      for (const s of m[1].split(',').map(norm).filter(Boolean)) {
        rawImportantSelectors.add(s);
      }
    }
  }

  const covered = new Map();
  for (const r of flagRules) {
    const fsDecl = r.declarations.find(([k]) => k === 'font-size');
    if (!fsDecl) continue;
    for (const sel of r.selectors) {
      const normalized = norm(sel);
      assert.ok(
        normalized.startsWith(`${ROOT_SCOPE} `),
        `every override selector must be scoped under ${ROOT_SCOPE}: ${normalized}`,
      );
      const baseSel = norm(normalized.slice(ROOT_SCOPE.length + 1));
      covered.set(baseSel, {
        value: norm(fsDecl[1]),
        important: rawImportantSelectors.has(normalized),
      });
    }
  }

  // Dynamically parse EVERY rule outside the flag block to find all half-pixel font-size and font shorthand declarations
  const outsideCss = cssSrc.slice(0, block.start) + cssSrc.slice(block.end);
  const outsideBare = stripComments(outsideCss);
  const outsideImportantSelectors = new Set();
  for (const m of outsideBare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = m[2];
    if (/(?:font-size|(?<![-\w])font)\s*:[^;]*\d+\.\d+px[^;]*!important/i.test(body)) {
      for (const s of m[1].split(',').map(norm).filter(Boolean)) {
        outsideImportantSelectors.add(s);
      }
    }
  }

  const outsideRules = readCssRules(outsideCss);
  const expectedTokenByHalf = {
    '10.5px': 'var(--egd-text-xs, 11px)',
    '11.5px': 'var(--egd-text-md, 12px)',
    '12.5px': 'var(--egd-text-lg, 13px)',
  };

  let fontSizeHalfRuleCount = 0;
  let fontShorthandHalfRuleCount = 0;
  const missing = [];
  const mismatched = [];

  for (const r of outsideRules) {
    for (const [prop, rawVal] of r.declarations) {
      const val = norm(rawVal);
      let half = null;
      if (prop === 'font-size') {
        const m = /^(\d+\.\d+px)$/.exec(val);
        if (m) {
          half = m[1];
          fontSizeHalfRuleCount += 1;
        }
      } else if (prop === 'font') {
        const m = /(?:^|\s)(\d+\.\d+px)(?:\/|\s|$)/.exec(val);
        if (m) {
          half = m[1];
          fontShorthandHalfRuleCount += 1;
        }
      }
      if (!half) continue;

      const expectedVal = expectedTokenByHalf[half];
      assert.ok(expectedVal, `unexpected half-pixel size ${half} in ${r.selectors.join(', ')}`);

      for (const rawSel of r.selectors) {
        const sel = norm(rawSel);
        const hit = covered.get(sel);
        if (!hit) {
          missing.push(`${sel} (${prop}: ${val})`);
          continue;
        }
        if (hit.value !== expectedVal) {
          mismatched.push(`${sel}: expected ${expectedVal}, got ${hit.value}`);
        }
        const needsImportant = outsideImportantSelectors.has(sel);
        if (needsImportant && !hit.important) {
          mismatched.push(`${sel}: base declaration is !important, override must keep !important`);
        }
      }
    }
  }

  assert.equal(fontSizeHalfRuleCount, 42, 'all 42 base font-size half-pixel rules discovered dynamically');
  assert.equal(fontShorthandHalfRuleCount, 24, 'all 24 base font shorthand half-pixel rules discovered dynamically');
  assert.deepEqual(missing, [], `uncovered half-pixel selectors: ${missing.join('; ')}`);
  assert.deepEqual(mismatched, [], `mismatched integer overrides: ${mismatched.join('; ')}`);
  assert.equal(covered.size, 83, 'all 83 unique half-pixel selectors covered with zero drift');
});

test('CSS EGD-FLAG EGDESK_TYPE_SCALE_INTEGER: strict scope, zero half-pixel or < 10px literals, hygiene clean', () => {
  const block = extractBlock(cssSrc, FLAG_BEGIN, FLAG_END);
  const bare = stripComments(block.text);

  // Zero half-pixel literals anywhere in the block (raw or bare)
  assert.doesNotMatch(block.text, /\d+\.\d+px/i, 'no fractional px literal anywhere in EGDESK_TYPE_SCALE_INTEGER block');
  assert.doesNotMatch(bare, /egd-design-virtual|--egdv-/i, 'no virtual look references before EGD-DESIGN-VIRTUAL-BEGIN');
  assert.equal(/\u2014/.test(block.text), false, 'no em-dash in block');
  assert.equal(block.text.includes('/Users/'), false, 'no home path in block');

  const rules = readCssRules(block.text);
  assert.ok(rules.length >= 5);
  for (const r of rules) {
    for (const sel of r.selectors) {
      const s = norm(sel);
      assert.ok(
        s === ROOT_SCOPE || s.startsWith(`${ROOT_SCOPE} `),
        `selector leaks outside ${ROOT_SCOPE}: ${s}`,
      );
    }
    for (const [prop, rawVal] of r.declarations) {
      const val = norm(rawVal);
      if (prop === 'font-size' || prop.startsWith('--egd-text-')) {
        for (const m of val.matchAll(/(\d+(?:\.\d+)?)px/g)) {
          const px = Number(m[1]);
          assert.ok(Number.isInteger(px), `non-integer px ${px} in ${prop}: ${val}`);
          assert.ok(px >= 10, `sub-10px size ${px} in ${prop}: ${val}`);
        }
      }
    }
  }
});

test('safe-region raw font-size tokenization: all 5 conflict-free EGD-FLAG/V9 blocks use --egd-text-* tokens with exact fallback px', () => {
  const rootProps = readRootProperties(cssSrc, { scheme: 'light' });
  const expectedByToken = {
    '--egd-text-2xs': '10px',
    '--egd-text-sm': '11px',
    '--egd-text-base': '12px',
    '--egd-text-lg': '13px',
  };
  for (const [tok, px] of Object.entries(expectedByToken)) {
    assert.equal(rootProps[tok], px, `root ${tok} must remain ${px}`);
  }

  const SAFE_FLAG_BLOCKS = [
    { name: 'EGDESK_MEMO_ASK_BY_TALK', expectedCount: 1 },
    { name: 'EGDESK_ONTOLOGY_MAP_V2', expectedCount: 5 },
    { name: 'EGDESK_CANVAS_ANSWER_BRIEFING', expectedCount: 5 },
  ];

  // Post-HASLITE V9 blocks not byte-pinned against historical commits by earlier V9 tests:
  const SAFE_V9_BLOCKS = [
    { name: 'RCPTACTOR', expectedCount: 1 },
    { name: 'LONGWAIT', expectedCount: 1 },
  ];

  let totalTokenized = 0;

  const verifySafeBlock = (label, blockText, expectedCount) => {
    const rules = readCssRules(blockText);
    let blockTokenized = 0;
    for (const r of rules) {
      for (const [prop, rawVal] of r.declarations) {
        if (prop !== 'font-size') continue;
        const val = norm(rawVal);
        assert.doesNotMatch(
          val,
          /^(?:10|11|12|13)px$/,
          `${label} still has raw font-size: ${val} on ${r.selectors.join(', ')}`,
        );
        const m = /^var\((--egd-text-(?:2xs|sm|base|lg)),\s*(\d+px)\)$/.exec(val);
        if (m) {
          assert.equal(
            m[2],
            expectedByToken[m[1]],
            `${label} fallback mismatch for ${m[1]}: got ${m[2]}`,
          );
          blockTokenized += 1;
        }
      }
    }
    assert.equal(blockTokenized, expectedCount, `${label} tokenized font-size count`);
    totalTokenized += blockTokenized;
  };

  for (const cfg of SAFE_FLAG_BLOCKS) {
    const b = extractBlock(
      cssSrc,
      `/* EGD-FLAG-BEGIN ${cfg.name} */`,
      `/* EGD-FLAG-END ${cfg.name} */`,
    );
    verifySafeBlock(`EGD-FLAG:${cfg.name}`, b.text, cfg.expectedCount);
  }

  for (const cfg of SAFE_V9_BLOCKS) {
    const startRe = new RegExp(`/\\* EGD-DESIGN-V9-${cfg.name}-BEGIN\\b`);
    const m = startRe.exec(cssSrc);
    assert.ok(m, `missing V9 block ${cfg.name}`);
    const endMarker = `/* EGD-DESIGN-V9-${cfg.name}-END */`;
    const endIdx = cssSrc.indexOf(endMarker, m.index);
    assert.ok(endIdx > m.index, `missing V9 end marker ${cfg.name}`);
    verifySafeBlock(`V9:${cfg.name}`, cssSrc.slice(m.index, endIdx + endMarker.length), cfg.expectedCount);
  }

  assert.equal(totalTokenized, 13, 'total tokenized declarations across 5 conflict-free blocks (11 EGD-FLAG + 2 V9)');

  // Confirm historical byte-pinned / literal-asserted pre-RCPTACTOR V9 blocks remain untouched
  for (const [name, literal] of [
    ['CHATHEAD', 'font-size: 10px;'],
    ['STATUS', 'font-size: 11px;'],
    ['RESTORE', 'font-size: 12px;'],
    ['RCPTGAP', 'font-size: 11px;'],
    ['ONTOLINK', 'font-size: 12px;'],
    ['ONTOCARD', 'font-size: 10px;'],
    ['LOADSHAPE', 'font-size: 12px;'],
    ['COMPOSER2', 'font-size: 11px;'],
    ['FACTASOF', 'font-size: 11px;'],
  ]) {
    const startIdx = cssSrc.indexOf(`/* EGD-DESIGN-V9-${name}-BEGIN`);
    const endIdx = cssSrc.indexOf(`/* EGD-DESIGN-V9-${name}-END */`, startIdx);
    assert.ok(startIdx >= 0 && endIdx > startIdx, `pinned V9 block ${name} exists`);
    assert.ok(
      cssSrc.slice(startIdx, endIdx).includes(literal),
      `test-pinned V9 block ${name} preserves ${literal}`,
    );
  }
});
