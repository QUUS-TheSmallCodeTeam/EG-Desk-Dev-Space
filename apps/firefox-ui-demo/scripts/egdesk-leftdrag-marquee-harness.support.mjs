// 임시 이름(승인 대기) (Round 20261216, Lane leftdrag-harness-1216 / nextround T7):
// Shared test & capture harness helper for empty-canvas marquee selection across
// EGDESK_LEFT_DRAG_PAN OFF (plain left-drag) and ON (Shift+left-drag).
// Zero product-code or default-value changes; default-OFF event payloads stay 100% identical.

import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';

export const MARQUEE_DRAG_MODES = Object.freeze(['auto', 'plain', 'shift']); // 임시 이름(승인 대기)

// 임시 이름(승인 대기): normalize CLI/option values ('auto' | 'plain' | 'off' | 'shift' | 'on').
export function normalizeMarqueeDragMode(raw = 'auto') {
  if (raw === undefined || raw === null || raw === '') return 'auto';
  const norm = String(raw).trim().toLowerCase();
  if (norm === 'auto') return 'auto';
  if (norm === 'plain' || norm === 'off' || norm === 'false' || norm === '0') return 'plain';
  if (norm === 'shift' || norm === 'on' || norm === 'true' || norm === '1') return 'shift';
  throw new Error(`Invalid marquee drag mode: ${JSON.stringify(raw)} (expected auto|plain|shift|off|on)`);
}

function adaptEnvReader(env) {
  if (!env || typeof env !== 'object') return null;
  if (typeof env.get === 'function') return env;
  return {
    get(key) {
      const val = env[key];
      return val === undefined || val === null ? '' : String(val);
    },
  };
}

function adaptPrefsReader(prefs) {
  if (!prefs || typeof prefs !== 'object') return null;
  if (typeof prefs.getPrefType === 'function'
    || typeof prefs.getBoolPref === 'function'
    || typeof prefs.getStringPref === 'function') {
    return prefs;
  }
  const key = CanvasMarquee.LEFT_DRAG_PAN_PREF;
  return {
    PREF_BOOL: 128,
    PREF_STRING: 32,
    getPrefType(k) {
      if (k !== key || !(k in prefs) || prefs[k] === undefined || prefs[k] === null) return 0;
      if (typeof prefs[k] === 'boolean') return 128;
      if (typeof prefs[k] === 'string') return 32;
      return 0;
    },
    getBoolPref(k, def = false) {
      return k === key && typeof prefs[k] === 'boolean' ? prefs[k] : def;
    },
    getStringPref(k, def = '') {
      return k === key && typeof prefs[k] === 'string' ? prefs[k] : def;
    },
  };
}

// 임시 이름(승인 대기): decide whether an empty-canvas marquee drag must hold Shift.
// - mode='plain' -> always useShift:false
// - mode='shift' -> always useShift:true
// - mode='auto'  -> useShift:true iff EGDESK_LEFT_DRAG_PAN / egdesk.leftDragPan is enabled
//                   and the surface is not in card fullscreen (matches uc.js:57984).
export function resolveEmptyCanvasMarqueeShift({
  mode = 'auto',
  leftDragPan = null,
  env = null,
  prefs = null,
  readPref = null,
  cardFullscreen = false,
} = {}) {
  const normalizedMode = normalizeMarqueeDragMode(mode);
  const leftDragPanEnabled = typeof leftDragPan === 'boolean'
    ? leftDragPan
    : CanvasMarquee.isLeftDragPanEnabled({
      env: adaptEnvReader(env),
      prefs: adaptPrefsReader(prefs),
      readPref: typeof readPref === 'function' ? readPref : null,
    });

  if (normalizedMode === 'plain') {
    return { mode: normalizedMode, leftDragPanEnabled, useShift: false, reason: 'explicit-plain' };
  }
  if (normalizedMode === 'shift') {
    return { mode: normalizedMode, leftDragPanEnabled, useShift: true, reason: 'explicit-shift' };
  }
  if (cardFullscreen === true) {
    return { mode: normalizedMode, leftDragPanEnabled, useShift: false, reason: 'auto-fullscreen-off' };
  }
  return {
    mode: normalizedMode,
    leftDragPanEnabled,
    useShift: leftDragPanEnabled === true,
    reason: leftDragPanEnabled ? 'auto-left-drag-pan-on' : 'auto-left-drag-pan-off',
  };
}

// 임시 이름(승인 대기): build PointerEvent / MouseEvent init for empty-canvas marquee steps.
// When useShift is false (default OFF path), shiftKey is omitted so the event init stays
// key-for-key identical to the pre-change plain left-drag harness payload.
export function buildEmptyCanvasMarqueeEventInit({
  kind = 'mouse',
  phase = 'down',
  clientX = 0,
  clientY = 0,
  useShift = false,
  pointerId = 1,
  pointerType = 'mouse',
  view = undefined,
} = {}) {
  if (kind !== 'pointer' && kind !== 'mouse') {
    throw new Error(`Invalid event kind: ${JSON.stringify(kind)} (expected pointer|mouse)`);
  }
  if (phase !== 'down' && phase !== 'move' && phase !== 'up') {
    throw new Error(`Invalid event phase: ${JSON.stringify(phase)} (expected down|move|up)`);
  }
  const buttons = phase === 'up' ? 0 : 1;
  const init = kind === 'pointer'
    ? {
      ...(view !== undefined ? { view } : {}),
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType,
      isPrimary: true,
      button: 0,
      buttons,
      clientX,
      clientY,
    }
    : {
      ...(view !== undefined ? { view } : {}),
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons,
      clientX,
      clientY,
    };
  if (useShift === true) {
    init.shiftKey = true;
  }
  return init;
}

// 임시 이름(승인 대기): build the full down -> N incremental moves -> up marquee drag sequence.
export function buildEmptyCanvasMarqueeDragSteps({
  startX,
  startY,
  endX,
  endY,
  steps = 20,
  useShift = false,
  pointerId = 1,
  pointerType = 'mouse',
  view = undefined,
} = {}) {
  const stepCount = Number.isInteger(steps) && steps > 0 ? steps : 20;
  const shift = useShift === true;
  const pair = (phase, clientX, clientY) => ([
    {
      type: `pointer${phase}`,
      kind: 'pointer',
      init: buildEmptyCanvasMarqueeEventInit({ kind: 'pointer', phase, clientX, clientY, useShift: shift, pointerId, pointerType, view }),
    },
    {
      type: `mouse${phase}`,
      kind: 'mouse',
      init: buildEmptyCanvasMarqueeEventInit({ kind: 'mouse', phase, clientX, clientY, useShift: shift, pointerId, pointerType, view }),
    },
  ]);

  const moves = [];
  for (let i = 1; i <= stepCount; i += 1) {
    const t = i / stepCount;
    const cx = Math.round(startX + (endX - startX) * t);
    const cy = Math.round(startY + (endY - startY) * t);
    moves.push({ step: i, clientX: cx, clientY: cy, events: pair('move', cx, cy) });
  }

  return {
    useShift: shift,
    startX,
    startY,
    endX,
    endY,
    steps: stepCount,
    down: pair('down', startX, startY),
    moves,
    up: pair('up', endX, endY),
  };
}

// 임시 이름(승인 대기): Chrome-context detector script for Marionette WebDriver:ExecuteScript.
// Prefers live EGDeskCanvasMarquee.isLeftDragPanEnabled from the loaded overlay; falls back to
// identical Services.env + Services.prefs (JSON / bool / string) parsing if unavailable.
export function buildChromeDetectLeftDragPanScript() {
  return `(() => {
    const parseToken = (value) => {
      if (value === true || value === 1) return true;
      if (value === false || value === 0) return false;
      if (typeof value !== 'string') return null;
      const norm = value.trim().toLowerCase();
      if (!norm) return null;
      if (norm === 'on' || norm === 'true' || norm === '1' || norm === 'yes' || norm === 'enabled') return true;
      if (norm === 'off' || norm === 'false' || norm === '0' || norm === 'no' || norm === 'disabled') return false;
      return null;
    };
    let services = globalThis.Services || null;
    if (!services && typeof ChromeUtils?.importESModule === 'function') {
      try {
        services = ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
      } catch {}
    }
    const readPref = (key) => {
      try {
        const raw = services?.prefs?.getStringPref?.(key, '') || '';
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    };
    const cardFullscreen = Boolean(
      window.__egdesk?.state?.cardFullscreen?.cardId
      || document?.documentElement?.classList?.contains?.('egd-card-fullscreen')
    );
    let enabled = false;
    let source = 'default-off';
    let moduleChecked = false;
    if (typeof ChromeUtils?.importESModule === 'function') {
      try {
        const mod = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskCanvasMarquee.sys.mjs');
        if (typeof mod?.isLeftDragPanEnabled === 'function') {
          enabled = mod.isLeftDragPanEnabled({
            env: services?.env || null,
            prefs: services?.prefs || null,
            readPref,
          }) === true;
          source = 'module';
          moduleChecked = true;
        }
      } catch {}
    }
    if (!moduleChecked && services) {
      let decided = false;
      try {
        const envParsed = parseToken(services.env?.get?.('EGDESK_LEFT_DRAG_PAN'));
        if (envParsed !== null) {
          enabled = envParsed;
          source = 'env';
          decided = true;
        }
      } catch {}
      if (!decided) {
        try {
          const jsonParsed = parseToken(readPref('egdesk.leftDragPan'));
          if (jsonParsed !== null) {
            enabled = jsonParsed;
            source = 'pref-json';
            decided = true;
          }
        } catch {}
      }
      if (!decided && services.prefs) {
        try {
          const prefs = services.prefs;
          const boolType = Number.isInteger(prefs.PREF_BOOL) ? prefs.PREF_BOOL : 128;
          const strType = Number.isInteger(prefs.PREF_STRING) ? prefs.PREF_STRING : 32;
          const type = typeof prefs.getPrefType === 'function' ? prefs.getPrefType('egdesk.leftDragPan') : 0;
          if (type === boolType && typeof prefs.getBoolPref === 'function') {
            enabled = prefs.getBoolPref('egdesk.leftDragPan', false) === true;
            source = 'pref-bool';
          } else if ((type === strType || type === 0) && typeof prefs.getStringPref === 'function') {
            const strParsed = parseToken(prefs.getStringPref('egdesk.leftDragPan', ''));
            if (strParsed !== null) {
              enabled = strParsed;
              source = 'pref-string';
            }
          }
        } catch {}
      }
    }
    return {
      enabled,
      cardFullscreen,
      effective: enabled && !cardFullscreen,
      source,
    };
  })()`;
}
