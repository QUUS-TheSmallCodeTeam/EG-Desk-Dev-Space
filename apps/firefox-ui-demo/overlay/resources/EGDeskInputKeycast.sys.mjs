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
const SENSITIVE_ATTR_RE = /(password|passcode|secret|api[\s_-]*(?:key|키)|token|토큰|one-time-code|otp|credential|비밀번호|패스워드|암호|인증서|공동인증서|금융인증서|보안키)/i;

export function normalizeKeycastMode(raw) {
  if (raw === true || raw === 'shortcuts' || raw === 'on' || raw === '1') {
    return KEYCAST_MODES.SHORTCUTS;
  }
  return KEYCAST_MODES.OFF;
}

function getAttr(el, name) {
  if (!el) return '';
  try {
    if (typeof el.getAttribute === 'function') {
      const v = el.getAttribute(name);
      if (v != null) return String(v);
    }
  } catch {}
  try {
    if (name === 'type' && typeof el.type === 'string') return el.type;
    if (name === 'name' && typeof el.name === 'string') return el.name;
    if (name === 'id' && typeof el.id === 'string') return el.id;
    if (name === 'placeholder' && typeof el.placeholder === 'string') return el.placeholder;
    if (name === 'autocomplete' && typeof el.autocomplete === 'string') return el.autocomplete;
    if (name === 'aria-label' && typeof el.ariaLabel === 'string') return el.ariaLabel;
  } catch {}
  return '';
}

function nextParentNode(cur) {
  try { const p = cur.parentElement; if (p) return p; } catch {}
  try { const p = cur.parentNode; if (p) return p; } catch {}
  try { const h = cur.host; if (h) return h; } catch {}
  return null;
}

function closestMatch(el, predicate, visited = null) {
  let cur = el;
  let depth = 0;
  while (cur && depth < 64) {
    if (visited?.has(cur)) break;
    visited?.add(cur);
    try {
      if (predicate(cur)) return cur;
    } catch {}
    cur = nextParentNode(cur);
    depth += 1;
  }
  return null;
}

function getTagLower(node) {
  try {
    const t = node?.tagName;
    if (t) return String(t).toLowerCase();
  } catch {}
  try {
    const l = node?.localName;
    if (l) return String(l).toLowerCase();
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
  if (getAttr(node, 'role') === 'textbox') return true;
  return false;
}

function classifyKeycastPath(target, visited) {
  // Record editing evidence in the existing walk. Only a sensitive match
  // can stop it: a later ancestor may still veto the entire display.
  let editable = false;
  const sensitive = closestMatch(target, (node) => {
    const tag = getTagLower(node);
    if (tag === 'input' && getAttr(node, 'type').toLowerCase() === 'password') return true;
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
        getAttr(node, 'name'),
        getAttr(node, 'id'),
        getAttr(node, 'autocomplete'),
        // Only the exact usage-search prompt is non-secret. Keep every other
        // marker (including a token name/id or an auth ancestor) authoritative.
        ...['aria-label', 'placeholder'].map(attr => getAttr(node, attr)).filter(text => text.trim() !== '토큰 사용량 검색'),
      ].join(' ');
      if (SENSITIVE_ATTR_RE.test(hint)) return true;
    }
    return false;
  }, visited);
  return sensitive ? 'sensitive' : editable ? 'editable' : 'none';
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
  return classifyKeycastPath(target);
}

export function normalizeKeyToken(ev) {
  if (!ev || ev.isComposing === true || ev.keyCode === 229) return null;
  const key = typeof ev.key === 'string' ? ev.key : '';
  const code = typeof ev.code === 'string' ? ev.code : '';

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

export function createKeycastStateMachine({
  maxChips = 2,
  holdReleaseMs = 600,
  comboLingerMs = 1200,
  controlLingerMs = 1000,
  pointerLingerMs = 800,
  now = Date.now,
} = {}) {
  const heldModifiers = new Set();
  let spaceHeld = false;
  let activeDragChipId = null;
  let chips = [];
  let seq = 0;

  const prune = (nowMs = now()) => {
    const before = chips.length;
    chips = chips.filter((c) => c.held || c.expiresAt > nowMs);
    return chips.length !== before;
  };

  const pushChip = (tokens, { held = false, lingerMs = comboLingerMs, kind = 'combo', nowMs = now() } = {}) => {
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
      if (!held && !last.held && (nowMs - last.updatedAt) <= Math.max(lingerMs, 1200)) {
        last.count += 1;
        last.updatedAt = nowMs;
        last.expiresAt = nowMs + lingerMs;
        return last;
      }
      if (!held && last.held) {
        last.held = false;
        last.updatedAt = nowMs;
        last.expiresAt = nowMs + lingerMs;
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
      expiresAt: held ? Infinity : nowMs + lingerMs,
    };
    chips.push(chip);
    while (chips.length > maxChips) {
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
  const releaseModifiers = (ev, released, nowMs) => {
    let changed = false;
    for (const token of heldModifiers) {
      const flag = ev?.[MODIFIER_FLAGS[token]];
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
      chip.expiresAt = nowMs + holdReleaseMs;
    } else {
      chip.tokens = collectHeldModifiers(null, heldModifiers);
      chip.signature = chip.tokens.join('+');
    }
  };

  const onKeyDown = (ev, { target = ev?.target, nowMs = now() } = {}) => {
    const targetClass = classifyKeycastTarget(target);
    if (targetClass === 'sensitive') {
      clearAll();
      return { suppressed: true, reason: 'sensitive', chips: snapshot(nowMs) };
    }
    releaseModifiers(ev, null, nowMs);
    if (!ev || ev.isComposing === true || ev.keyCode === 229) {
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
        pushChip(orderedMods, { held: true, lingerMs: holdReleaseMs, kind: 'modifier-hold', nowMs });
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
        pushChip([...mods, tok], { held: false, lingerMs: comboLingerMs, kind: 'combo', nowMs });
        return { suppressed: false, chips: snapshot(nowMs) };
      }
      if (EDITABLE_ALLOWED_CONTROLS.has(tok) && !mods.length) {
        pushChip([tok], { held: false, lingerMs: controlLingerMs, kind: 'control', nowMs });
        return { suppressed: false, chips: snapshot(nowMs) };
      }
      return { suppressed: true, reason: 'editable-plain-typing', chips: snapshot(nowMs) };
    }

    // Non-editable desk surface
    if (mods.length > 0) {
      pushChip([...mods, tok], { held: false, lingerMs: comboLingerMs, kind: 'combo', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (CONTROL_KEYS.has(tok) || tok === 'Space') {
      pushChip([tok], { held: false, lingerMs: controlLingerMs, kind: 'control', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    return { suppressed: true, reason: 'bare-char-ignored', chips: snapshot(nowMs) };
  };

  const onKeyUp = (ev, { nowMs = now() } = {}) => {
    // Composition must never emit a key, but it can end a pre-IME hold. Some
    // IMEs report key='Process' and only identify the released key via code.
    const { key, code } = ev ?? {};
    const released = !key || key === 'Process' || key === 'Unidentified'
      ? /^(Meta|Control|Shift|Alt)(?:Left|Right)$/.exec(code)?.[1] : key;
    const tok = normalizeKeyToken({ key: released, code });
    if (tok === 'Space') spaceHeld = false;
    releaseModifiers(ev, tok, nowMs);
    prune(nowMs);
    return { chips: snapshot(nowMs) };
  };

  const onPointerAction = (actionKind, ev, { target = ev?.target, nowMs = now() } = {}) => {
    const targetClass = classifyKeycastTarget(target);
    if (targetClass === 'sensitive') {
      clearAll();
      return { suppressed: true, reason: 'sensitive', chips: snapshot(nowMs) };
    }
    const mods = collectHeldModifiers(ev, heldModifiers);
    const hasSpace = spaceHeld && targetClass === 'none';

    if (actionKind === 'rightclick') {
      pushChip([...mods, '우클릭'], { held: false, lingerMs: pointerLingerMs, kind: 'pointer', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (actionKind === 'click') {
      if (!mods.length) return { suppressed: true, reason: 'bare-click', chips: snapshot(nowMs) };
      pushChip([...mods, '클릭'], { held: false, lingerMs: pointerLingerMs, kind: 'pointer', nowMs });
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
        const chip = pushChip([...prefix, '드래그'], { held: true, lingerMs: pointerLingerMs, kind: 'pointer', nowMs });
        activeDragChipId = chip?.id || null;
      }
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    if (actionKind === 'wheel') {
      if (!mods.length) return { suppressed: true, reason: 'bare-wheel', chips: snapshot(nowMs) };
      pushChip([...mods, '휠 줌'], { held: false, lingerMs: pointerLingerMs, kind: 'pointer', nowMs });
      return { suppressed: false, chips: snapshot(nowMs) };
    }
    return { suppressed: true, reason: 'unknown-pointer', chips: snapshot(nowMs) };
  };

  const onPointerEnd = ({ nowMs = now() } = {}) => {
    if (activeDragChipId) {
      const chip = chips.find((c) => c.id === activeDragChipId);
      if (chip) {
        chip.held = false;
        chip.expiresAt = nowMs + pointerLingerMs;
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

  const snapshot = (nowMs = now()) => {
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
    try {
      const nt = node.nodeType;
      if (nt === 3) {
        return nextParentNode(node);
      }
      if (nt === 1 || nt === undefined) return node;
    } catch {}
    return null;
  };
  // An earlier shortcut listener can move focus mid-dispatch. Keep the usual
  // target for ordinary actions, but never let it hide a sensitive origin,
  // composed ancestor or current focus. Only inspect exposed focus paths.
  const displayContext = (ev, preferEditable = false) => {
    const visited = new Set();
    let target = null, editableTarget = null, sensitive = false;
    const inspect = (node) => {
      let el = unwrapElementNode(node);
      if (!el || sensitive) return;
      target ??= el;
      for (let depth = 0; el && depth < 64; depth++) {
        // A composed path often repeats ancestors. Still check their exposed
        // shadow focus even when the ancestor itself has already been seen.
        const kind = visited.has(el) ? 'none' : classifyKeycastPath(el, visited);
        if (kind === 'sensitive') {
          sensitive = true;
          return;
        }
        if (preferEditable && kind === 'editable') editableTarget ??= el;
        try { el = el.shadowRoot?.activeElement; } catch { break; }
      }
    };
    try { inspect(ev?.originalTarget); } catch {}
    try { inspect(ev?.explicitOriginalTarget); } catch {}
    try {
      const path = ev?.composedPath?.();
      if (Array.isArray(path)) for (const node of path) {
        inspect(node);
        if (sensitive) break;
      }
    } catch {}
    try { inspect(ev?.target); } catch {}
    try { inspect(doc.activeElement); } catch {}
    if (!sensitive) return { target: editableTarget ?? target };
    pointerDown = dragging = false;
    stateMachine.clearAll();
    render();
    return null;
  };
  const onKeyDown = (ev) => {
    // Only keystrokes follow the editor behind a retargeted host. Pointer
    // gestures still belong to their original surface, not the focused field.
    const context = displayContext(ev, true);
    if (!context) return;
    stateMachine.onKeyDown(ev, context);
    render();
  };
  const onKeyUp = (ev) => {
    if (!displayContext(ev)) return;
    stateMachine.onKeyUp(ev);
    render();
  };
  const onFocusIn = (ev) => { displayContext(ev); };
  const onPointerDown = (ev) => {
    if (!ev) return;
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
    if (!pointerDown || !ev) return;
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
    if (!pointerDown || !displayContext(ev)) return;
    pointerDown = false;
    if (dragging) {
      dragging = false;
      stateMachine.onPointerEnd();
      render();
    }
  };
  const onWheel = (ev) => {
    if (!ev || !(ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey)) return;
    const context = displayContext(ev);
    if (!context) return;
    stateMachine.onPointerAction('wheel', ev, context);
    render();
  };
  const onBlur = () => {
    pointerDown = false;
    dragging = false;
    stateMachine.onBlur();
    render();
  };
  const onVisibilityChange = () => {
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
    win.removeEventListener('keydown', onKeyDown, true);
    win.removeEventListener('keyup', onKeyUp, true);
    doc.removeEventListener('focusin', onFocusIn, true);
    win.removeEventListener('pointerdown', onPointerDown, true);
    win.removeEventListener('pointermove', onPointerMove, true);
    win.removeEventListener('pointerup', onPointerUp, true);
    win.removeEventListener('pointercancel', onPointerUp, true);
    win.removeEventListener('wheel', onWheel, true);
    win.removeEventListener('blur', onBlur);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    stateMachine.clearAll();
    container.remove?.();
  };

  return Object.freeze({
    element: container,
    stateMachine,
    render,
    dispose,
  });
}
