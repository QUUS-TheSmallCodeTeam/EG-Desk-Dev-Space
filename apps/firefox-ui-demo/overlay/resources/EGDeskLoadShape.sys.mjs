// Round n design ninth pass (lane LOADSHAPE; philosophy P17, gaps V9 and V10). With the canonical look on, a line that only says
// "this is being read" is drawn as one quiet moving shape (three dots that breathe), and a line that only says "nothing here" as
// one faint dashed stroke. The sentence stays in the document at no size, so the accessible name is the same words. A failure is
// a fact the person must read: its words stay, and the four places share one size, one colour token and one spacing.
// Most targets need no script: a class or a state attribute that the place already writes tells the three kinds apart.
// The status line of the '기억 근거' panel is one element that carries waiting, facts and failures in turn, so the surface marks
// it while a request it waits on is in flight (and when that request failed). Pure: no DOM lookups, no timers, no words.
export const LOAD_ATTR = 'data-egd-load';

// The panel sets its waiting sentence on the status line right before each of these requests and replaces it right after.
export const MEMORY_WAIT_ACTIONS = Object.freeze(['state', 'read', 'bind']);

// What the lane paints. `kind`: loading (shape, words unseen), empty (faint stroke, words unseen), failed (words stay).
export const LOAD_TARGETS = Object.freeze([
  Object.freeze({ id: 'ontology-loading', place: 'ontology', kind: 'loading', mark: false, selector: '.egd-ontology-stage > .egd-ontology-loading' }),
  Object.freeze({ id: 'chat-plan-loading', place: 'chat', kind: 'loading', mark: false, selector: '.egd-chat-card .egd-plan-step-instructions[data-state="loading"] > p' }),
  Object.freeze({ id: 'chat-result-loading', place: 'chat', kind: 'loading', mark: false, selector: '.egd-chat-card [data-testid="chat-command-result"][data-state="loading"] > .egd-codex-activity-note' }),
  Object.freeze({ id: 'chat-change-loading', place: 'chat', kind: 'loading', mark: false, selector: '.egd-chat-card .egdesk-chat-change-review[data-state="loading"] .egdesk-chat-change-content > .egdesk-chat-change-note' }),
  Object.freeze({ id: 'memory-loading', place: 'memory', kind: 'loading', mark: true, selector: '#egd-memory-evidence [data-eg-memory="status"][data-egd-load="loading"]' }),
  Object.freeze({ id: 'ontology-empty', place: 'ontology', kind: 'empty', mark: false, selector: '.egd-ontology-stage > .egd-ontology-empty' }),
  Object.freeze({ id: 'memo-thread-empty', place: 'memo', kind: 'empty', mark: false, selector: '.egd-memo-thread > .egd-memo-thread-empty' }),
  Object.freeze({ id: 'ontology-failed', place: 'ontology', kind: 'failed', mark: false, selector: '.egd-ontology-error > span' }),
  Object.freeze({ id: 'chat-plan-failed', place: 'chat', kind: 'failed', mark: false, selector: '.egd-chat-card .egd-plan-step-instructions[data-state="error"] > p' }),
  Object.freeze({ id: 'chat-result-failed', place: 'chat', kind: 'failed', mark: false, selector: '.egd-chat-card [data-testid="chat-command-result"]:is([data-state="error"], [data-state="unavailable"]) > .egd-codex-activity-note' }),
  Object.freeze({ id: 'chat-change-failed', place: 'chat', kind: 'failed', mark: false, selector: '.egd-chat-card .egdesk-chat-change-review[data-state="unavailable"] .egdesk-chat-change-content > .egdesk-chat-change-note' }),
  Object.freeze({ id: 'memory-failed', place: 'memory', kind: 'failed', mark: true, selector: '#egd-memory-evidence [data-eg-memory="status"][data-egd-load="failed"]' }),
]);

const read = node => { try { return typeof node?.getAttribute === 'function' ? node.getAttribute(LOAD_ATTR) : null; } catch { return null; } };
/** Puts, changes or removes the mark; writes only on a change. Returns the value now on the node ('' when none). */
export function applyLoad(node, value) {
  try {
    if (!node || typeof node.getAttribute !== 'function') return '';
    const want = value === 'loading' || value === 'failed' ? value : '', has = read(node) ?? '';
    if (want === has) return has;
    if (want) node.setAttribute(LOAD_ATTR, want); else node.removeAttribute(LOAD_ATTR);
    return want;
  } catch { return ''; }
}

/**
 * Wraps the panel's request. Look on, and the action is one the status line waits on: the line is marked 'loading' for as long
 * as such a request is in flight (overlapping ones are counted), then unmarked, or marked 'failed' when the last one failed
 * while the line is still in the document. Look off: the request passes through untouched; the only write ever made then is
 * taking off a mark this wrapper itself left while the look was on. The result and the error of the request are never changed.
 */
export function watchRequest(request, options = {}) {
  if (typeof request !== 'function') return request;
  const { designOn, statusNode } = options && typeof options === 'object' ? options : {};
  const flights = new WeakMap();
  const lookOn = () => { try { return typeof designOn === 'function' && designOn() === true; } catch { return false; } };
  const line = () => {
    try {
      const candidate = typeof statusNode === 'function' ? statusNode() : null;
      return candidate && typeof candidate === 'object' ? candidate : null;
    } catch { return null; }
  };
  const settle = (node, failed) => {
    const left = Math.max(0, (flights.get(node) || 0) - 1);
    flights.set(node, left);
    if (left > 0) return;
    applyLoad(node, failed && lookOn() && node.isConnected !== false ? 'failed' : '');
  };
  return (action, ...rest) => {
    const waits = MEMORY_WAIT_ACTIONS.includes(action);
    const node = waits ? line() : null;
    if (!node || !lookOn()) {
      if (node && read(node) !== null && !(flights.get(node) > 0)) applyLoad(node, '');
      return request(action, ...rest);
    }
    flights.set(node, (flights.get(node) || 0) + 1);
    applyLoad(node, 'loading');
    let flight;
    try { flight = request(action, ...rest); } catch (error) { settle(node, true); throw error; }
    return Promise.resolve(flight).then(value => { settle(node, false); return value; }, error => { settle(node, true); throw error; });
  };
}
