// EG-Desk Input Keycast HUD (EGDESK_INPUT_KEYCAST_HUD.md)
// Privacy-first, default-OFF, zero-innerHTML key & modifier+mouse combo overlay
// for self-feedback, screen demos, and multimodal .mp4 QA inspection.
// Pure ESM (.sys.mjs): zero Node built-ins, deterministic state machine testable in Node.

const HTML_NS = 'http://www.w3.org/1999/xhtml';

export const KEYCAST_PREF_KEY = 'egdesk.display.keycast';
export const KEYCAST_MODES = Object.freeze({
  OFF: 'off',
  SHORTCUTS: 'shortcuts',
});

export const KEYCAST_ALLOWLIST = Object.freeze(new Set([
  '⌘', '⇧', '⌥', '⌃',
  'Esc', 'Tab', 'Enter', 'Space', '⌫',
  '←', '→', '↑', '↓',
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  '[', ']', '\\', '/', '+', '-', '=',
  '클릭', '우클릭', '드래그', '휠 줌',
]));

const MODIFIER_ORDER = Object.freeze(['⌃', '⌥', '⇧', '⌘']);
const MODIFIER_FLAGS = Object.freeze({ '⌃': 'ctrlKey', '⌥': 'altKey', '⇧': 'shiftKey', '⌘': 'metaKey' });
const CONTROL_KEYS = Object.freeze(new Set(['Esc', 'Tab', 'Enter', '←', '→', '↑', '↓']));
const EDITABLE_ALLOWED_CONTROLS = Object.freeze(new Set(['Esc', 'Enter']));
const SENSITIVE_ATTR_RE = /(password|passcode|secret|api[\s_-]*(?:key|키)|token|토큰|one-time-code|otp|credential|비밀번호|패스워드|암호|시크릿|인증서|공동인증서|금융인증서|보안키|보안\s*(?:코드|번호)|카드\s*번호|주민\s*(?:등록\s*)?번호|계좌\s*번호|핀\s*(?:번호|코드))|(?<![a-z])(?:cc-[a-z0-9-]+|cvv|cvc|csc|pin(?:[_-]?(?:code|num|number|no))?)(?![a-z])/i;
const ACCESS_ERROR = Symbol('egd-keycast-access-error');

export function normalizeKeycastMode(raw) {
  if (raw === true || raw === 'shortcuts' || raw === 'on' || raw === '1') {
    return KEYCAST_MODES.SHORTCUTS;
  }
  return KEYCAST_MODES.OFF;
}

function getAttr(el, name, { failClosed = false } = {}) {
  if (!el) return '';
  let sawError = false;
  try {
    if (typeof el.getAttribute === 'function') {
      const v = el.getAttribute(name);
      if (v != null) return String(v);
    }
  } catch {
    sawError = true;
  }
  try {
    if (name === 'type' && typeof el.type === 'string') return el.type;
    if (name === 'name' && typeof el.name === 'string') return el.name;
    if (name === 'id' && typeof el.id === 'string') return el.id;
    if (name === 'placeholder' && typeof el.placeholder === 'string') return el.placeholder;
    if (name === 'autocomplete' && typeof el.autocomplete === 'string') return el.autocomplete;
    if (name === 'aria-label' && typeof el.ariaLabel === 'string') return el.ariaLabel;
  } catch {
    sawError = true;
  }
  if (sawError && failClosed) throw ACCESS_ERROR;
  return '';
}

function nextParentNode(cur) {
  try { const p = cur.parentElement; if (p) return p; } catch {}
  try { const p = cur.parentNode; if (p) return p; } catch {}
  try { const h = cur.host; if (h) return h; } catch {}
  return null;
}

// Per dispatch, not per path entry. A deep editor may span many component
// boundaries. Never treat an unfinished walk as permission to show a key.
const MAX_CONTEXT_NODES = 1024;
// Only the synchronous HUD dispatch supplies this private result. Standalone
// state-machine calls still check their own targets on every keydown.
const RESOLVED_KEY_CLASS = Symbol();

function blocksKeycastPath(start, predicate, visited) {
  let checkpoint = start, depth = 0, nextCheckpoint = 1;
  let cur = start;
  while (cur) {
    if (visited) {
      const origin = visited.get(cur);
      // A different walk already checked this suffix; our own origin is a cycle.
      if (origin) return origin === start;
      if (visited.size >= MAX_CONTEXT_NODES) return true;
      visited.set(cur, start);
    } else {
      // Standalone classification follows just one chain. Check for cycles
      // at doubling intervals without allocating a map for every path entry.
      if (depth >= MAX_CONTEXT_NODES || (depth && cur === checkpoint)) return true;
      if (depth === nextCheckpoint) {
        checkpoint = cur;
        nextCheckpoint *= 2;
      }
      depth++;
    }
    try {
      if (predicate(cur)) return true;
    } catch (err) {
      if (err === ACCESS_ERROR) return true;
    }
    cur = nextParentNode(cur);
  }
  return false;
}

function getTagLower(node) {
  try {
    const l = node?.localName;
    if (l) return String(l).toLowerCase();
  } catch {}
  try {
    const t = node?.tagName;
    if (t) {
      const lower = String(t).toLowerCase();
      const colon = lower.lastIndexOf(':');
      return colon >= 0 ? lower.slice(colon + 1) : lower;
    }
  } catch {}
  return '';
}

function isEditableElementNode(node, tag) {
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  try {
    if (node.isContentEditable === true) return true;
  } catch {}
  try {
    const rawCe = typeof node.getAttribute === 'function' ? node.getAttribute('contenteditable') : null;
    if (rawCe !== null && rawCe !== undefined) {
      const ce = String(rawCe).toLowerCase();
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    }
  } catch {}
  const role = getAttr(node, 'role').toLowerCase();
  return role === 'textbox' || role === 'searchbox' || role === 'combobox';
}

function classifyKeycastPath(target, visited, { followShadow = false } = {}) {
  // Record editing evidence in the existing walk. Only a sensitive match
  // can stop it: a later ancestor may still veto the entire display.
  let editable = false;
  const checkNode = (node) => {
    const tag = getTagLower(node);
    if (tag === 'input' && getAttr(node, 'type', { failClosed: true }).toLowerCase() === 'password') return true;
    if (getAttr(node, 'data-egd-sensitive-input') === 'true') return true;
    try {
      if (node.dataset?.egdSensitiveInput === 'true') return true;
    } catch {}
    if (getAttr(node, 'data-codex-role') === 'auth') return true;
    try {
      if (node.dataset?.codexRole === 'auth') return true;
    } catch {}
    if (tag === 'browser' || tag === 'iframe' || tag === 'webview') editable = true;
    if (isEditableElementNode(node, tag)) {
      editable = true;
      const hint = [
        getAttr(node, 'name', { failClosed: true }),
        getAttr(node, 'id', { failClosed: true }),
        getAttr(node, 'autocomplete', { failClosed: true }),
        // Only the exact usage-search prompt is non-secret. Keep every other
        // marker (including a token name/id or an auth ancestor) authoritative.
        ...['aria-label', 'placeholder'].map(attr => getAttr(node, attr, { failClosed: true })).filter(text => text.normalize('NFC').trim() !== '토큰 사용량 검색'),
      ].join(' ').normalize('NFC');
      if (SENSITIVE_ATTR_RE.test(hint)) return true;
    }
    return false;
  };
  if (blocksKeycastPath(target, checkNode, visited)) return 'sensitive';
  if (followShadow && target && typeof target === 'object') {
    let shadowSeen = null;
    let cur = target;
    let steps = 0;
    while (cur) {
      let next;
      try {
        next = cur.shadowRoot?.activeElement;
      } catch {
        return 'sensitive'; // Fail closed on opaque/throwing shadowRoot.
      }
      if (!next) break;
      if (++steps >= MAX_CONTEXT_NODES) return 'sensitive';
      if (!shadowSeen) shadowSeen = new Set([cur]);
      if (shadowSeen.has(next)) return 'sensitive';
      shadowSeen.add(next);
      const inner = classifyKeycastPath(next, visited, { followShadow: false });
      if (inner === 'sensitive') return 'sensitive';
      if (inner === 'editable') editable = true;
      cur = next;
    }
  }
  return editable ? 'editable' : 'none';
}

/**
 * Privacy-First Target Classification:
 * - 'sensitive': password inputs, API key/token inputs, [data-codex-role="auth"],
 *   or [data-egd-sensitive-input="true"]. Must IMMEDIATELY clear HUD and suppress ALL keys.
 * - 'editable': normal inputs/textareas/contenteditable and embedded web <browser>/<iframe>.
 *   Suppresses plain typing/IME and shifted chars; only modifier combos (⌘/⌃/⌥ + key) and Esc/Enter may display.
 * - 'none': non-editable surface (canvas, desk chrome, cards).
 */
export function classifyKeycastTarget(target) {
  return classifyKeycastPath(target, undefined, { followShadow: true });
}

// Share parent checks only for these branches in this synchronous call.
// No caller-supplied visits, and no state survives a change of focus or role.
export function hasSensitiveKeycastTarget(targets) {
  try {
    if (!Array.isArray(targets)) return true;
    const count = targets.length;
    if (!Number.isInteger(count) || count < 0 || count > MAX_CONTEXT_NODES) return true;
    const visited = new Map();
    for (let i = 0; i < count; i++) {
      const target = targets[i];
      if (!visited.has(target) && classifyKeycastPath(target, visited, { followShadow: true }) === 'sensitive') return true;
    }
    return false;
  } catch {
    return true; // An unreadable list cannot establish that the targets are safe.
  }
}

function isCompositionKey(ev) {
  if (!ev) return false;
  try {
    return ev.isComposing === true || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process';
  } catch {
    return true;
  }
}

export function normalizeKeyToken(ev) {
  if (!ev || isCompositionKey(ev)) return null;
  let key = '';
  let code = '';
  try {
    key = typeof ev.key === 'string' ? ev.key : '';
    code = typeof ev.code === 'string' ? ev.code : '';
  } catch {
    return null;
  }

  if (key === 'Meta' || key === 'OS') return '⌘';
  if (key === 'Shift') return '⇧';
  if (key === 'Alt' || key === 'Option') return '⌥';
  if (key === 'Control') return '⌃';
  if (key === 'Escape' || code === 'Escape') return 'Esc';
  if (key === 'Tab' || code === 'Tab') return 'Tab';
  if (key === 'Enter' || code === 'Enter') return 'Enter';
  if (key === ' ' || key === 'Spacebar' || code === 'Space') return 'Space';
  if (key === 'Backspace' || code === 'Backspace') return '⌫';
  if (key === 'ArrowLeft' || code === 'ArrowLeft') return '←';
  if (key === 'ArrowRight' || code === 'ArrowRight') return '→';
  if (key === 'ArrowUp' || code === 'ArrowUp') return '↑';
  if (key === 'ArrowDown' || code === 'ArrowDown') return '↓';

  // Prefer physical KeyA..KeyZ / Digit0..Digit9 so Option/Alt combos on macOS still show clean letters
  if (/^Key([A-Z])$/.test(code)) {
    const letter = code.slice(3);
    return KEYCAST_ALLOWLIST.has(letter) ? letter : null;
  }
  if (/^Digit([0-9])$/.test(code)) {
    const digit = code.slice(5);
    return KEYCAST_ALLOWLIST.has(digit) ? digit : null;
  }
  if (code === 'BracketLeft' || key === '[') return '[';
  if (code === 'BracketRight' || key === ']') return ']';
  if (code === 'Backslash' || key === '\\') return '\\';
  if (code === 'Slash' || key === '/') return '/';
  if (code === 'Equal' || key === '+') return '+';
  if (code === 'Minus' || key === '-') return '-';

  const upper = key.length === 1 ? key.toUpperCase() : '';
  if (upper && KEYCAST_ALLOWLIST.has(upper)) return upper;
  return null;
}

function collectHeldModifiers(ev, heldSet) {
  const active = new Set();
  if (ev) {
    if (ev.ctrlKey) active.add('⌃');
    if (ev.altKey) active.add('⌥');
    if (ev.shiftKey) active.add('⇧');
    if (ev.metaKey) active.add('⌘');
  } else if (heldSet) {
    for (const m of heldSet) active.add(m);
  }
  return MODIFIER_ORDER.filter((m) => active.has(m));
}

function isModifierToken(tok) {
  return tok === '⌘' || tok === '⇧' || tok === '⌥' || tok === '⌃';
}

export function createKeycastStateMachine(opts) {
  const {
    maxChips = 2,
    holdReleaseMs = 600,
    comboLingerMs = 1200,
    controlLingerMs = 1000,
    pointerLingerMs = 800,
    now = Date.now,
  } = opts && typeof opts === 'object' ? opts : {};
  const safeMs = (val, fallback) => (typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : fallback);
  const safeHoldReleaseMs = safeMs(holdReleaseMs, 600);
  const safeComboLingerMs = safeMs(comboLingerMs, 1200);
  const safeControlLingerMs = safeMs(controlLingerMs, 1000);
  const safePointerLingerMs = safeMs(pointerLingerMs, 800);
  const nowFn = typeof now === 'function' ? now : Date.now;
  const safeNow = (raw) => {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    try {
      const cur = nowFn();
      if (typeof cur === 'number' && Number.isFinite(cur)) return cur;
    } catch {}
    return Date.now();
  };
  const chipCap = Number.isFinite(maxChips) ? Math.max(0, Math.floor(maxChips)) : 2;
  const heldModifiers = new Set();
  let spaceHeld = false;
  let activeDragChipId = null;
  let chips = [];
  let seq = 0;

  const prune = (rawNowMs) => {
    const nowMs = safeNow(rawNowMs);
    const before = chips.length;
    chips = chips.filter((c) => c.held || c.expiresAt > nowMs);
    return chips.length !== before;
  };

  const pushChip = (tokens, { held = false, lingerMs = safeComboLingerMs, kind = 'combo', nowMs: rawNowMs } = {}) => {
    const nowMs = safeNow(rawNowMs);
    const safeLinger = safeMs(lingerMs, safeComboLingerMs);
    const safeTokens = tokens.filter((t) => KEYCAST_ALLOWLIST.has(t));
    if (!safeTokens.length) return null;
    const signature = safeTokens.join('+');
    prune(nowMs);

    // A fresh modifier press temporarily follows the previous combo. Remove the
    // hold before comparing signatures, including when every key was released.
    if (kind === 'combo' || kind === 'pointer') {
      chips = chips.filter((c) => !(c.kind === 'modifier-hold' && c.held));
    }

    // Update existing held chip of same signature or compress rapid duplicate taps (x2, x3)
    const last = chips[chips.length - 1];
    if (last && last.signature === signature) {
      if (held && last.held) {
        return last;
      }
      if (!held && !last.held && (nowMs - last.updatedAt) <= Math.max(safeLinger, 1200)) {
        last.count += 1;
        last.updatedAt = nowMs;
        last.expiresAt = nowMs + safeLinger;
        return last;
      }
      if (!held && last.held) {
        last.held = false;
        last.updatedAt = nowMs;
        last.expiresAt = nowMs + safeLinger;
        return last;
      }
    }

    const chip = {
      id: `kc-${++seq}`,
      signature,
      tokens: safeTokens,
      count: 1,
      held: Boolean(held),
      kind,
      createdAt: nowMs,
      updatedAt: nowMs,
      expiresAt: held ? Infinity : nowMs + safeLinger,
    };
    chips.push(chip);
    while (chips.length > chipCap) {
      chips.shift();
    }
    return chip;
  };

  const clearAll = () => {
    heldModifiers.clear();
    spaceHeld = false;
    activeDragChipId = null;
    chips = [];
  };

  // Recover a lost keyup on the next explicit false flag, even during IME.
  // A true flag on keyup means the other side of that modifier is still down.
  const releaseModifiers = (ev, released, rawNowMs) => {
    const nowMs = safeNow(rawNowMs);
    let changed = false;
    for (const token of heldModifiers) {
      let flag;
      try { flag = ev?.[MODIFIER_FLAGS[token]]; } catch { flag = false; }
      if (flag === false || (token === released && flag !== true)) {
        heldModifiers.delete(token);
        changed = true;
      }
    }
    if (!changed) return;
    const chip = chips.find(c => c.kind === 'modifier-hold' && c.held);
    if (!chip) return;
    chip.updatedAt = nowMs;
    if (!heldModifiers.size) {
      chip.held = false;
      chip.expiresAt = nowMs + safeHoldReleaseMs;
    } else {
      chip.tokens = collectHeldModifiers(null, heldModifiers);
      chip.signature = chip.tokens.join('+');
    }
  };

  const onKeyDown = (ev, ctx) => {
    const o = ctx && typeof ctx === 'object' ? ctx : {};
    const nowMs = safeNow(o.nowMs);
    let targetClass;
    if (Object.hasOwn(o, RESOLVED_KEY_CLASS)) {
      targetClass = o[RESOLVED_KEY_CLASS];
    } else {
      try {
        const target = Object.hasOwn(o, 'target') ? o.target : ev?.target;
        targetClass = classifyKeycastTarget(target);
      } catch {
        targetClass = 'sensitive';
      }
    }
    if (targetClass === 'sensitive') {
      clearAll();
      return { suppressed: true, reason: 'sensitive', chips: snapshot(nowMs) };
    }
    releaseModifiers(ev, null, nowMs);
    if (!ev || isCompositionKey(ev)) {
      return { suppressed: true, reason: 'ime', chips: snapshot(nowMs) };
    }

    const tok = normalizeKeyToken(ev);
    if (!tok) {
      return { suppressed: true, reason: 'not-allowlisted', chips: snapshot(nowMs) };
    }

    if (isModifierToken(tok)) {
      if (targetClass === 'editable') {
        // Inside editable text fields, don't flash bare Shift while typing capital letters
        if (tok === '⇧' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
          return { suppressed: true, reason: 'editable-shift', chips: snapshot(nowMs) };
        }
      }
      heldModifiers.add(tok);
      const mods = collectHeldModifiers(ev, heldModifiers);
      if (!mods.includes(tok)) mods.push(tok);
      const orderedMods = MODIFIER_ORDER.filter((m) => mods.includes(m));
      const existingHold = chips.find((c) => c.kind === 'modifier-hold' && c.held);
      if (existingHold) {
        existingHold.tokens = orderedMods;
        existingHold.signature = orderedMods.join('+');
        existingHold.updatedAt = nowMs;
      } else {
        pushChip(orderedMods, { held: true, lingerMs: safeHoldReleaseMs, kind: 'modifier-hold', nowMs });
      }
      return { suppressed: false, chips: snapshot(nowMs) };
    }

    if (tok === 'Space' && targetClass === 'none') {
      spaceHeld = true;
    }

    const mods = collectHeldModifiers(ev, heldModifiers);
    const hasCommandModifier = mods.some((m) => m === '⌘' || m === '⌃' || m === '⌥');

    if (targetClass === 'editable') {
      if (hasCommandModifier) {
        pushChip([...mods, tok], { held: false, lingerMs: safeComboLingerMs, kind: 'combo', nowMs });
        return { suppressed: false, chips: snapshot(nowMs) };
      }
      if (EDITABLE_ALLOWED_CONTROLS.has(tok) && !mods.length) {
        pushChip([tok], { held: false, lingerMs: safeControlLingerMs, kind: 'control', nowMs });
        return { suppressed: false, chips: snapshot(nowMs) };
      }
      return { suppressed: true, reason: 'editable-plain-typing', chips: snapshot(nowMs) };
    }

    // Non-editable desk surface
    if (mods.length > 0) {
      pushChip([...mods, tok], { held: false, lingerMs: safeComboLingerMs, kind: 'combo', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (CONTROL_KEYS.has(tok) || tok === 'Space') {
      pushChip([tok], { held: false, lingerMs: safeControlLingerMs, kind: 'control', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    return { suppressed: true, reason: 'bare-char-ignored', chips: snapshot(nowMs) };
  };

  const onKeyUp = (ev, ctx) => {
    const nowMs = safeNow(ctx?.nowMs);
    // Composition must never emit a key, but it can end a pre-IME hold. Some
    // IMEs report key='Process' and only identify the released key via code.
    let key;
    let code;
    try {
      key = ev?.key;
      code = ev?.code;
    } catch {}
    const released = !key || key === 'Process' || key === 'Unidentified'
      ? /^(Meta|Control|Shift|Alt)(?:Left|Right)$/.exec(code)?.[1] : key;
    const tok = normalizeKeyToken({ key: released, code });
    if (tok === 'Space') spaceHeld = false;
    releaseModifiers(ev, tok, nowMs);
    prune(nowMs);
    return { chips: snapshot(nowMs) };
  };

  const onPointerAction = (actionKind, ev, ctx) => {
    const o = ctx && typeof ctx === 'object' ? ctx : {};
    const nowMs = safeNow(o.nowMs);
    let targetClass;
    try {
      const target = Object.hasOwn(o, 'target') ? o.target : ev?.target;
      targetClass = classifyKeycastTarget(target);
    } catch {
      targetClass = 'sensitive';
    }
    if (targetClass === 'sensitive') {
      clearAll();
      return { suppressed: true, reason: 'sensitive', chips: snapshot(nowMs) };
    }
    const mods = collectHeldModifiers(ev, heldModifiers);
    const hasSpace = spaceHeld && targetClass === 'none';

    if (actionKind === 'rightclick') {
      pushChip([...mods, '우클릭'], { held: false, lingerMs: safePointerLingerMs, kind: 'pointer', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (actionKind === 'click') {
      if (!mods.length) return { suppressed: true, reason: 'bare-click', chips: snapshot(nowMs) };
      pushChip([...mods, '클릭'], { held: false, lingerMs: safePointerLingerMs, kind: 'pointer', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (actionKind === 'drag') {
      const prefix = hasSpace ? [...mods, 'Space'] : mods;
      if (!prefix.length) return { suppressed: true, reason: 'bare-drag', chips: snapshot(nowMs) };
      const existing = activeDragChipId ? chips.find((c) => c.id === activeDragChipId) : null;
      if (existing) {
        existing.tokens = [...prefix, '드래그'];
        existing.signature = existing.tokens.join('+');
        existing.updatedAt = nowMs;
      } else {
        const chip = pushChip([...prefix, '드래그'], { held: true, lingerMs: safePointerLingerMs, kind: 'pointer', nowMs });
        activeDragChipId = chip?.id || null;
      }
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (actionKind === 'wheel') {
      if (!mods.length) return { suppressed: true, reason: 'bare-wheel', chips: snapshot(nowMs) };
      pushChip([...mods, '휠 줌'], { held: false, lingerMs: safePointerLingerMs, kind: 'pointer', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    return { suppressed: true, reason: 'unknown-pointer', chips: snapshot(nowMs) };
  };

  const onPointerEnd = (ctx) => {
    const nowMs = safeNow(ctx?.nowMs);
    if (activeDragChipId) {
      const chip = chips.find((c) => c.id === activeDragChipId);
      if (chip) {
        chip.held = false;
        chip.expiresAt = nowMs + safePointerLingerMs;
        chip.updatedAt = nowMs;
      }
      activeDragChipId = null;
    }
    prune(nowMs);
    return { chips: snapshot(nowMs) };
  };

  const onBlur = () => {
    clearAll();
    return { chips: [] };
  };

  const snapshot = (rawNowMs) => {
    const nowMs = safeNow(rawNowMs);
    prune(nowMs);
    return chips.map((c) => ({
      id: c.id,
      signature: c.signature,
      tokens: [...c.tokens],
      count: c.count,
      held: c.held,
      kind: c.kind,
      expiresAt: c.expiresAt,
    }));
  };

  return Object.freeze({
    onKeyDown,
    onKeyUp,
    onPointerAction,
    onPointerEnd,
    onBlur,
    clearAll,
    prune,
    snapshot,
  });
}

/**
 * Mounts #egd-keycast-hud on the document (only when mode === 'shortcuts').
 * Strictly zero innerHTML, aria-hidden="true", pointer-events: none, capture-phase listeners.
 */
export function mountKeycastHud({
  doc,
  win,
  stateMachine = createKeycastStateMachine(),
  host = null,
} = {}) {
  if (!doc || !win) return null;
  const createEl = (tag, attrs = {}, text = null) => {
    const node = typeof doc.createElementNS === 'function'
      ? doc.createElementNS(HTML_NS, tag)
      : doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'class') node.className = String(v);
      else node.setAttribute(k, String(v));
    }
    if (text !== null) node.textContent = String(text);
    return node;
  };

  const existing = doc.getElementById?.('egd-keycast-hud');
  if (existing) existing.remove?.();

  const container = createEl('div', {
    id: 'egd-keycast-hud',
    class: 'egd-keycast-hud',
    'aria-hidden': 'true',
    'data-testid': 'keycast-hud',
  });
  container.hidden = true;
  (host || doc.documentElement || doc.body)?.appendChild?.(container);

  let pruneTimer = null;
  let pointerDown = false;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let dragging = false;
  let disposed = false;
  let lastRenderKey = '';

  const schedulePrune = (list) => {
    if (pruneTimer) {
      try { win.clearTimeout(pruneTimer); } catch {}
      pruneTimer = null;
    }
    if (disposed) return;
    const finiteExpiries = list.map((c) => c.expiresAt).filter((t) => Number.isFinite(t));
    if (!finiteExpiries.length) return;
    const soonest = Math.min(...finiteExpiries);
    const delay = Math.max(40, soonest - Date.now() + 16);
    pruneTimer = win.setTimeout(() => {
      pruneTimer = null;
      if (disposed) return;
      render();
    }, delay);
  };

  const render = () => {
    if (disposed) return;
    const list = stateMachine.snapshot();
    if (!list.length) {
      if (lastRenderKey !== '' || !container.hidden) {
        lastRenderKey = '';
        container.hidden = true;
        container.replaceChildren?.();
      }
      schedulePrune(list);
      return;
    }
    const nextRenderKey = list.map((c) => `${c.id}:${c.signature}:${c.count}:${c.held ? 1 : 0}:${c.kind}`).join('|');
    if (nextRenderKey === lastRenderKey && !container.hidden) {
      schedulePrune(list);
      return;
    }
    lastRenderKey = nextRenderKey;
    container.hidden = false;
    const chipNodes = list.map((chip) => {
      const pill = createEl('div', {
        class: 'egd-keycast-chip',
        'data-held': chip.held ? 'true' : 'false',
        'data-kind': chip.kind,
        'data-testid': 'keycast-chip',
      });
      for (const tok of chip.tokens) {
        pill.appendChild(createEl('kbd', { class: 'egd-keycast-key' }, tok));
      }
      if (chip.count > 1) {
        pill.appendChild(createEl('span', { class: 'egd-keycast-repeat' }, `×${chip.count}`));
      }
      return pill;
    });
    container.replaceChildren?.(...chipNodes);
    schedulePrune(list);
  };

  const unwrapElementNode = (node) => {
    if (!node) return null;
    const nt = node.nodeType;
    if (nt === 3) {
      return nextParentNode(node);
    }
    if (nt === 1 || nt === undefined) return node;
    return null;
  };
  // An earlier shortcut listener can move focus mid-dispatch. Keep the usual
  // target for ordinary actions, but never let it hide a sensitive origin,
  // composed ancestor or current focus. Only inspect exposed focus paths.
  const displayContext = (ev, preferEditable = false) => {
    const visited = new Map();
    let focusOrigins, target = null, editableTarget = null, sensitive = false;
    const inspect = (node) => {
      let start;
      try {
        start = unwrapElementNode(node);
      } catch {
        sensitive = true; // Fail closed on throwing nodeType / parentNode.
        return;
      }
      if (!start || sensitive || focusOrigins?.has(start)) return;
      target ??= start;
      let el = start;
      while (el) {
        // Parent and shadow-focus edges are distinct: a visited ancestor may
        // still expose an unchecked editor. Walk each focus edge only once.
        const origin = focusOrigins?.get(el);
        if (origin) {
          sensitive = origin === start;
          return;
        }
        const kind = visited.has(el) ? 'none' : classifyKeycastPath(el, visited);
        if (kind === 'sensitive') {
          sensitive = true;
          return;
        }
        if (preferEditable && kind === 'editable') editableTarget ??= el;
        let next;
        try { next = el.shadowRoot?.activeElement; } catch {
          sensitive = true; // Fail closed on opaque/throwing shadowRoot.
          return;
        }
        if (!next) break;
        (focusOrigins ??= new Map()).set(el, start);
        el = next;
      }
    };
    try { inspect(ev?.originalTarget); } catch { sensitive = true; }
    if (!sensitive) try { inspect(ev?.explicitOriginalTarget); } catch { sensitive = true; }
    if (!sensitive) try {
      const path = ev?.composedPath?.();
      if (Array.isArray(path)) {
        const length = path.length;
        if (length > MAX_CONTEXT_NODES) sensitive = true;
        for (let i = 0; i < length && !sensitive; i++) inspect(path[i]);
      }
    } catch { sensitive = true; }
    if (!sensitive) try { inspect(ev?.target); } catch { sensitive = true; }
    if (!sensitive) try { inspect(doc.activeElement); } catch { sensitive = true; }
    if (!sensitive) {
      if (!preferEditable) return { target };
      return { target: editableTarget ?? target, [RESOLVED_KEY_CLASS]: editableTarget ? 'editable' : 'none' };
    }
    pointerDown = dragging = false;
    stateMachine.clearAll();
    render();
    return null;
  };
  const onKeyDown = (ev) => {
    if (disposed) return;
    // Only keystrokes follow the editor behind a retargeted host. Pointer
    // gestures still belong to their original surface, not the focused field.
    const context = displayContext(ev, true);
    if (!context) return;
    stateMachine.onKeyDown(ev, context);
    render();
  };
  const onKeyUp = (ev) => {
    if (disposed) return;
    if (!displayContext(ev)) return;
    stateMachine.onKeyUp(ev);
    render();
  };
  const onFocusIn = (ev) => {
    if (disposed) return;
    displayContext(ev);
  };
  const onPointerDown = (ev) => {
    if (disposed || !ev) return;
    const context = displayContext(ev);
    if (!context) return;
    const { target } = context;
    if (ev.button === 2) {
      stateMachine.onPointerAction('rightclick', ev, { target });
      render();
      return;
    }
    if (ev.button === 0) {
      pointerDown = true;
      dragging = false;
      pointerStartX = Number(ev.clientX) || 0;
      pointerStartY = Number(ev.clientY) || 0;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) {
        stateMachine.onPointerAction('click', ev, { target });
        render();
      }
    }
  };
  const onPointerMove = (ev) => {
    if (disposed || !pointerDown || !ev) return;
    if (!dragging) {
      const dist = Math.hypot((Number(ev.clientX) || 0) - pointerStartX, (Number(ev.clientY) || 0) - pointerStartY);
      if (dist < 6) return;
      dragging = true;
    }
    const context = displayContext(ev);
    if (!context) return;
    stateMachine.onPointerAction('drag', ev, context);
    render();
  };
  const onPointerUp = (ev) => {
    if (disposed || !pointerDown || !displayContext(ev)) return;
    pointerDown = false;
    if (dragging) {
      dragging = false;
      stateMachine.onPointerEnd();
      render();
    }
  };
  const onWheel = (ev) => {
    if (disposed || !ev || !(ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey)) return;
    const context = displayContext(ev);
    if (!context) return;
    stateMachine.onPointerAction('wheel', ev, context);
    render();
  };
  const onBlur = () => {
    if (disposed) return;
    pointerDown = false;
    dragging = false;
    stateMachine.onBlur();
    render();
  };
  const onVisibilityChange = () => {
    if (disposed) return;
    if (doc.hidden) onBlur();
  };

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  doc.addEventListener('focusin', onFocusIn, true);
  win.addEventListener('pointerdown', onPointerDown, true);
  win.addEventListener('pointermove', onPointerMove, true);
  win.addEventListener('pointerup', onPointerUp, true);
  win.addEventListener('pointercancel', onPointerUp, true);
  win.addEventListener('wheel', onWheel, true);
  win.addEventListener('blur', onBlur);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (pruneTimer) {
      try { win.clearTimeout(pruneTimer); } catch {}
      pruneTimer = null;
    }
    try { win.removeEventListener('keydown', onKeyDown, true); } catch {}
    try { win.removeEventListener('keyup', onKeyUp, true); } catch {}
    try { doc.removeEventListener('focusin', onFocusIn, true); } catch {}
    try { win.removeEventListener('pointerdown', onPointerDown, true); } catch {}
    try { win.removeEventListener('pointermove', onPointerMove, true); } catch {}
    try { win.removeEventListener('pointerup', onPointerUp, true); } catch {}
    try { win.removeEventListener('pointercancel', onPointerUp, true); } catch {}
    try { win.removeEventListener('wheel', onWheel, true); } catch {}
    try { win.removeEventListener('blur', onBlur); } catch {}
    try { doc.removeEventListener('visibilitychange', onVisibilityChange); } catch {}
    stateMachine.clearAll();
    try { container.remove?.(); } catch {}
  };

  return Object.freeze({
    element: container,
    stateMachine,
    render,
    dispose,
  });
}
