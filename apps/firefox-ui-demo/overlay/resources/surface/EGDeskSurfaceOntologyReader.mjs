// Presentation boundary shared by the Firefox card and a read-only offline
// snapshot. The host supplies its DOM constructors, visible view model and
// navigation callbacks. No bridge, storage, or global app state enters here.
export function createOntologyReaderView({ el, svgEl }) {
  // The frame, not a vocabulary of objects, provides the surfaces. Keep
  // occurrences separate even when they share an observation and a label.
  function readerScenePlan(frame, selected) {
    const all = frame.parts;
    const branch = new Set();
    for (let p = selected; p && !branch.has(p); p = frame.byKey.get(p.parentKey)) branch.add(p);
    const ink = frame.planned;
    const marks = [];
    const physical = p => p.layer === 'physical';
    const virtual = p => p.layer === 'virtual';
    const mixed = all.filter(p => physical(p) && p.children.some(virtual));
    const focus = rows => rows.find(p => branch.has(p)) || rows[0];
    const onBranch = [...branch].filter(p => p !== frame.root && physical(p));
    // Keep the chosen parent in view even if another host has a richer
    // virtual stack. A selected leaf still belongs to its enclosing group.
    const host = onBranch.find(p => p.children.length) || onBranch[0] || focus(mixed) || focus(all.filter(physical));
    const parent = host && frame.byKey.get(host.parentKey);
    const foundation = parent && parent !== frame.root && physical(parent) ? parent : null;
    const hardware = host ? host.children.filter(physical) : [];
    const siblings = (host || frame.root)?.children || [];
    const upper = siblings.filter(virtual);
    const system = upper.length === 1 ? upper[0] : null;
    const base = system || host || frame.root;
    const path = [...branch].find(p => p !== frame.root && p !== host && p !== foundation &&
      virtual(p) && p.children.some(virtual));
    const surface = path || base;
    const items = surface?.children.filter(virtual) || [];
    // When branches live on the same plane, the selected occurrence
    // and its direct children are the foreground. Overflow stays navigable.
    const show = rows => {
      const result = rows.slice(0, 3);
      const picked = rows.find(p => branch.has(p));
      if (picked && !result.includes(picked)) result[result.length - 1] = picked;
      return result;
    };
    const add = (part, role, x, y, w, h) => {
      if (part && !marks.some(m => m.part === part)) marks.push({ part, role, x, y, w, h });
    };
    const width = p => Math.min(548, 346 + 62 * p.children.length);
    const two = !!host && !!upper.length;
    if (foundation) add(foundation, 'stand', 405, 480, 280, 55);
    if (host) add(host, 'shell', 392, hardware.length ? 310 : two ? 349 : 282,
      two ? 604 : width(host), hardware.length ? 68 : 142);
    const raised = path || system;
    if (raised) add(raised, 'sky', 397, items.length ? (two ? 230 : 336) : (two ? 167 : 255),
      width(raised), items.length ? 68 : 106);
    const fan = (members, role, y, step) => {
      const entries = show(members);
      for (const [i, part] of entries.entries()) {
        const delta = i - (entries.length - 1) / 2;
        const spread = role === 'object' && two && entries.length === 2 && !raised && !hardware.length;
        const span = entries.length === 3 ? 190 : spread ? 312 : entries.length === 2 ? 284 : 338;
        const attached = spread && part.links?.some(link => link.key === host.itemKey && link.kind === 'runs_on');
        add(part, role, 396 + (entries.length === 3 ? 204 : spread ? 302 : 300) * delta,
          spread ? (attached ? 223 : 154) + delta * 9 : y + delta * step,
          span - 12 + Math.min(12, part.children.length * 4),
          entries.length === 3 || hardware.length || raised ? 79 : 120);
      }
    };
    fan(items, 'object', raised ? (two ? 125 : 194) : (two ? 175 : 245), two && raised ? 13 : 31);
    fan(hardware, 'chip', 396, 9);
    const visible = new Set(marks.map(m => m.part));
    const extra = all.filter(p => !visible.has(p) &&
      (hardware.includes(p) || p.parentKey === (selected || frame.root)?.itemKey || p.parentKey === surface?.itemKey ||
       p.parentKey === host?.parentKey || (p === selected && p !== frame.root)));
    const layers = new Set(marks.map(m => m.part.layer));
    if (!marks.length && frame.root) layers.add(frame.root.layer);
    return { shape: marks.length ? 'layers' : 'record', ink, host, system: raised, marks,
      layers, hardware, extra, frame, multipleHosts: mixed.length > 1 };
  }

  // A folded edge gives a flat layer depth. Both the intended and measured
  // contours use this exact local path, including when a label is repeated.
  function layerPath({ w, h }) {
    const x = Math.round(w / 2), y = Math.round(h / 2);
    const bevel = Math.min(28, Math.round(h * .24));
    return 'M' + (-x + bevel) + ' ' + -y + 'H' + (x - 9) + 'Q' + (x + 3) + ' ' + -y + ' ' + x + ' ' +
      (-y + 10) + 'L' + (x - bevel + 4) + ' ' + (y - 8) + 'Q' + (x - bevel + 1) + ' ' + y + ' ' +
      (x - bevel - 10) + ' ' + y + 'H' + (-x + 9) + 'Q' + (-x - 3) + ' ' + y + ' ' + -x + ' ' +
      (y - 10) + 'L' + (-x + bevel - 5) + ' ' + (-y + 7) + 'Q' + (-x + bevel - 3) + ' ' + -y + ' ' +
      (-x + bevel) + ' ' + -y + 'Z';
  }

  function contactShadow(d, depth) {
    return [4, 10, 18].map(offset => svgEl('path', { d, class: 'egd-reader-layer-shade',
      transform: 'translate(0 ' + (depth + offset) + ')' }));
  }

  function readerSceneArt(plan) {
    const surfaces = [];
    for (const layer of ['physical', 'virtual']) {
      const entries = plan.marks.filter(m => m.part.layer === layer);
      if (!entries.length) continue;
      const parts = [];
      const lower = layer === 'physical';
      const edge = (m, offset = 0) => svgEl('path', { d: layerPath(m),
        class: offset ? 'egd-reader-layer-edge' : 'egd-reader-layer-face',
        ...(offset ? { transform: 'translate(0 ' + offset + ')' } : {}) });
      for (const m of entries) {
        const base = m.role === 'shell';
        const index = plan.marks.indexOf(m);
        const depth = 6 + Math.min(9, m.part.children.length * 3);
        parts.push(svgEl('g', { class: 'egd-reader-occurrence', transform: 'translate(' + m.x + ' ' + m.y + ')',
          data: { role: m.role } },
        svgEl('g', { class: base ? 'egd-reader-plan-base' : 'egd-reader-layer-leaf',
          data: { ...(base ? {} : { prop: index }), layer } },
          ...contactShadow(layerPath(m), depth), edge(m, depth), edge(m))));
      }
      surfaces.push(svgEl('g', { class: 'egd-reader-stratum', data: { layer } }, ...parts));
    }
    return svgEl('svg', { viewBox: '0 0 800 540', 'aria-hidden': 'true', focusable: 'false',
      class: 'egd-reader-art', width: '100%', height: '100%' }, ...surfaces);
  }

  // Capture only the handle being manipulated. Geometry uses the rendered
  // rect, including the canvas zoom. Cancel always restores the old position.
  function readerDrag(node, start, update, finish) {
    let drag = null, skipClick = false;
    node.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.isPrimary === false || drag) return;
      e.stopPropagation();
      skipClick = false;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, base: start(e), moved: false };
      try { node.setPointerCapture?.(e.pointerId); } catch { /* detached pointer */ }
    });
    node.addEventListener('pointermove', e => {
      if (!drag || drag.id !== e.pointerId) return;
      e.stopPropagation();
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      update(drag.base, dx, dy);
    });
    const end = e => {
      if (!drag || drag.id !== e.pointerId) return;
      const last = drag;
      drag = null;
      if (last.moved) {
        skipClick = e.type === 'pointerup';
        finish(last.base, e.type !== 'pointerup', e);
      }
    };
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) node.addEventListener(event, end);
    node.addEventListener('click', e => {
      if (skipClick && e.detail) {
        e.stopImmediatePropagation?.();
        e.preventDefault();
      }
      skipClick = false;
    }, true);
  }

  // The dial stays mounted while the pointer moves. Only the projected scene
  // below it changes. A cancelled drag must not navigate or move keyboard focus.
  function readerTimeDial({ T, frames, frame, tag, preview, commit, state, focusTargets, section = false, pins = [], destinations, trace }) {
    const end = frames.length - 1;
    const current = frames.indexOf(frame);
    if (end < 1 || current < 0) return null;
    const clamp = n => Math.max(0, Math.min(end, n));
    const name = i => {
      const f = frames[i];
      return [f.cancelled ? T.cancelled : f.planned ? f.status : T.slices[f.slice],
        f.time || f.date || T.version(i + 1)].filter(Boolean).join(' · ');
    };
    const stampText = i => {
      if (!section || frames[i].cancelled || frames[i].planned || !frames[i].time) return name(i);
      const date = frames[i].time;
      return i === end ? T.partAt(date, T.lastRecord) : date;
    };
    const stamp = tag('instant', stampText(current));
    const count = tag('counter', destinations ? T.historyClockCount(frames.length)
      : section ? T.recordCount(frames.length) : T.instant(current, frames.length));
    const hint = tag('suggestion', section || state.scrubbed ? '' : current ? T.earlier : T.later);
    const handle = el('span', { class: 'egd-reader-sun', 'aria-hidden': 'true' }, tag('rays', ''));
    const marker = (i, pinned = false) => el('span', {
      class: 'egd-reader-stop', style: { left: (100 * i / end) + '%' }, title: name(i),
      data: { slot: String(i), slice: frames[i].slice, plan: String(frames[i].planned), pinned: String(pinned) },
    });
    const track = el('div', { class: 'egd-reader-track', 'aria-hidden': 'true' },
      ...frames.flatMap((f, i) => {
        // Keep the hit surface usable even when years of records are visible.
        const pinned = pins.some(p => p.record === f);
        if (!pinned && end > 36 && i !== end && i !== current && i % Math.ceil(end / 36)) return [];
        const stop = marker(i, pinned);
        trace?.stops.set(f, stop);
        return [stop];
      }), handle);
    const placeHandle = value => {
      const x = value * 100 / end;
      handle.style.left = x + '%';
      if (destinations) {
        destinations.sun = handle.style.left;
        destinations.placeSun?.(destinations.sun);
      }
      if (section) {
        stamp.style.left = x + '%';
        stamp.style.transform = 'translateX(-' + x + '%)';
        count.dataset.side = x <= 50 ? 'right' : 'left';
      }
    };
    const position = value => {
      const at = Math.round(value);
      const gap = Math.abs(at - value) > .19;
      placeHandle(value);
      slider.setAttribute('aria-valuenow', String(at));
      slider.setAttribute('aria-valuetext', name(at));
      slider.dataset.between = String(gap);
      stamp.textContent = gap ? T.between : stampText(at);
      if (!section) count.textContent = gap ? '' : T.instant(at, frames.length);
      hint.textContent = '';
      preview(frames[at], gap, value / end);
    };
    const bounds = () => track.getBoundingClientRect?.() || { left: 0, width: track.clientWidth || 680 };
    const fromPointer = (x, rect) => clamp(end * (x - rect.left) / Math.max(1, rect.width));
    const select = next => {
      const i = Math.round(clamp(next));
      if (trace?.select(frames[i])) return;
      if (i === current) position(current);
      else commit(frames[i]);
    };
    let tracking;
    const cancelTracking = () => {
      if (!tracking) return false;
      tracking.cancelled = true;
      tracking = null;
      slider.dataset.tracking = 'false';
      destinations?.leave?.();
      position(current);
      return true;
    };
    const slider = el('div', {
      class: 'egd-reader-dial', role: 'slider', tabindex: '0', title: T.scrub,
      'aria-label': T.reading, 'aria-valuemin': '0', 'aria-valuemax': String(end),
      'aria-valuenow': String(current), 'aria-valuetext': name(current), 'aria-orientation': 'horizontal',
      data: { testid: 'ontology-reader-dial', readerKey: 'dial', between: 'false' },
      onclick: e => {
        e.stopPropagation();
        if (Number.isFinite(e.clientX) && e.detail !== 0) select(fromPointer(e.clientX, bounds()));
      },
      onkeydown: e => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
        if (e.key === 'Escape' && e.keyCode !== 229 && (trace?.end() || cancelTracking())) {
          e.stopPropagation();
          e.preventDefault();
          return;
        }
        const jumps = { ArrowLeft: current - 1, ArrowDown: current - 1,
          ArrowRight: current + 1, ArrowUp: current + 1, Home: 0, End: end,
          PageUp: current + 5, PageDown: current - 5 };
        if (!Object.hasOwn(jumps, e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        select(jumps[e.key]);
      },
    }, track, el('div', { class: 'egd-reader-dial-caption' }, stamp, hint, count));
    if (trace) {
      Object.assign(trace, { slider, track, marker, cancelTracking });
      // The history view mounts the same dial outside the source panel.
      slider.addEventListener('focusout', trace.leave);
    }
    placeHandle(current);
    readerDrag(slider, e => {
      if (destinations) slider.focus?.({ preventScroll: true });
      const rect = bounds();
      const origin = fromPointer(e.clientX, rect);
      const knob = Math.abs(origin - current) * rect.width / end <= 22;
      return { rect, x: e.clientX, y: e.clientY, knob, start: knob ? current : origin, value: current };
    }, (base, dx, dy) => {
      if (base.cancelled) return;
      tracking = base;
      slider.dataset.tracking = 'true';
      if (base.knob && destinations?.hover?.(base.x + dx, base.y + dy)) {
        position(current);
        return;
      }
      base.value = clamp(base.start + dx * end / Math.max(1, base.rect.width));
      position(base.value);
    }, (base, cancel, e) => {
      tracking = null;
      slider.dataset.tracking = 'false';
      destinations?.leave?.();
      if (cancel || base.cancelled) {
        trace?.end();
        position(current);
      }
      else if (base.knob && destinations?.visit?.(e.clientX, e.clientY)) return;
      else if (destinations && Math.abs(e.clientY - base.y) > 40) position(current);
      else select(base.value);
    });
    focusTargets.set('dial', slider);
    return slider;
  }

  // Keep the actual destination keys separate even when several occurrences
  // share a label. A card is navigation, never evidence for a link.
  function readerPostcards({ T, places, subjectId, button, tag, line, visit, dismiss, preview }) {
    const stage = el('div', { class: 'egd-reader-place-stage', 'aria-hidden': 'true' });
    let hovered, focused, armed, displayed;
    const show = (p) => {
      if (armed && p !== armed) {
        armed.go.hidden = true;
        armed = null;
      }
      if (displayed === p) return;
      if (displayed) delete displayed.card.dataset.preview;
      if (p) p.card.dataset.preview = 'true';
      displayed = p;
      preview(stage, p?.place);
    };
    const rows = [];
    const postcards = places.map((p, i) => {
      const labels = [];
      for (let a = p.parent; a; a = a.parent) labels.unshift(a.label);
      const when = p.cancelled ? T.cancelled : p.planned ? T.slices.future : T.slices[p.slice];
      const meta = [when, p.time, p.declared ? T.recordedOnly : T.layer[p.layer]].filter(Boolean).join(' · ');
      // Group only addresses sharing the exact parent in the same frame.
      // Keep the complete path on each button for keyboard and spoken use.
      const prev = places[i - 1];
      if (!prev || prev.subjectId !== p.subjectId || prev.frameKey !== p.frameKey ||
          !p.parent || prev.parent !== p.parent || prev.layer !== p.layer || prev.declared !== p.declared) {
        const trail = p.subjectId === subjectId && labels.length > 1 ? labels.slice(1) : labels;
        rows.push(el('div', { class: 'egd-reader-address-head', 'aria-hidden': 'true' },
          line('address', trail.join(' › ')), tag('stamp', meta)));
      }
      const go = tag('go-place', T.goPlace);
      go.hidden = true;
      let touch = false;
      const card = button('postcard', 'postcard:' + i, () => visit(p), {
        onclick: e => {
          e.stopPropagation?.();
          // A scroll has no click. Arm only on a completed touch, and
          // keep keyboard and assistive activation single-step.
          const tap = e.pointerType === 'touch' || (touch && e.detail > 0 && !e.pointerType);
          touch = false;
          if (tap && armed !== option) {
            show(option);
            armed = option;
            go.hidden = false;
          } else visit(p);
        },
        title: [...labels, p.label, meta].join(' › '), 'aria-label': [p.label, ...labels, meta].join(' · '),
        data: { layer: p.layer, slice: p.slice, testid: 'ontology-reader-postcard', readerKey: 'postcard:' + i },
      },
        tag('destination', p.label), tag('address', labels.join(' › ')), tag('stamp', meta), go);
      rows.push(card);
      const option = { card, place: p, go };
      card.addEventListener('pointerdown', e => { touch = e.pointerType === 'touch'; });
      card.addEventListener('pointercancel', () => { touch = false; });
      card.addEventListener('pointerenter', e => {
        if (e.pointerType !== 'touch') show(hovered = option);
      });
      card.addEventListener('pointerleave', () => {
        if (hovered === option) { hovered = null; show(focused || armed); }
      });
      card.addEventListener('focus', () => show(focused = option));
      card.addEventListener('blur', () => {
        if (focused === option) { focused = null; show(hovered); }
      });
      return card;
    });
    preview(stage);
    const move = e => {
      if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      const i = postcards.indexOf(e.target);
      if (i < 0) return;
      const next = { ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1,
        ArrowDown: i + 1, Home: 0, End: postcards.length - 1 };
      if (!Object.hasOwn(next, e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      postcards[(next[e.key] + postcards.length) % postcards.length].focus?.();
    };
    return el('div', { class: 'egd-reader-postcards', role: 'group', 'aria-label': T.related(places.length), onkeydown: move }, stage,
      line('postcard-title', tag('caption', T.related(places.length)), button('dismiss', 'dismiss', dismiss, {}, T.close, ' ×')),
      line('cards', ...rows), tag('postscript', T.placeNote));
  }

  // One shape per recorded occurrence. Geometry is only a viewing preference.
  // No relationship can be created, verified or written by moving a shape.
  function sectionParts(f) {
    if (!f || !f.readerOnly || f.planned || f.partial || f.unverified || f.cancelled) return null;
    const workspace = f.presentation === 'workspace';
    const turn = f.presentation === 'turn';
    const solo = f.presentation === 'listing' || f.presentation === 'event';
    if (!(workspace || turn || solo)) return null;
    const items = solo ? [f.root] : f.parts;
    if (!items.length || (solo && f.parts.length)) return null;
    const roles = new Map();
    for (const p of items) {
      const role = p.proof?.role;
      if (!role || roles.has(role)) return null;
      roles.set(role, p);
    }
    return roles;
  }

  // Compare timestamps, never infer that a configuration produced a reply.
  // The reader and its export share only the currently visible projection.
  function readerHistory(frame, turnTopic) {
    const eligible = f => f && (f.slice === 'past' || f.slice === 'present') && !f.example && sectionParts(f);
    const roles = frame?.presentation === 'workspace' && turnTopic?.reader && eligible(frame);
    const anchor = roles && roles.get('activation'), listed = roles && roles.get('list');
    const instant = p => {
      const x = p?.proof;
      if (!x || x.state !== 'yes' || x.verified !== true || x.stale !== false || x.simulation !== false ||
          x.wasPlan || typeof x.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x.at)) return null;
      const at = Date.parse(x.at);
      return Number.isFinite(at) && new Date(at).toISOString() === x.at ? at : null;
    };
    const time = instant(anchor);
    if (time === null || !anchor.proof.engine || !frame.root.conceptId || !anchor.conceptId || !listed ||
        anchor.parentKey !== listed.itemKey || listed.proof.engine !== anchor.proof.engine ||
        instant(listed) !== time) return null;
    let latest = null, tied = false;
    for (const turn of turnTopic.reader.timeline) {
      if (turn.presentation !== 'turn' || turn.root?.conceptId !== frame.root.conceptId) continue;
      const items = eligible(turn);
      if (!items) continue;
      const read = role => {
        const p = items.get(role), at = instant(p);
        if (at === null || p.parentKey !== turn.root.itemKey || p.conceptId !== anchor.conceptId ||
            p.proof.engine !== anchor.proof.engine || !turn.byKey.has(p.itemKey)) return null;
        return { role, at, partKey: p.itemKey };
      };
      const receipt = read('receipt');
      if (!receipt || (latest && latest.received > receipt.at)) continue;
      if (latest?.received === receipt.at) { tied = true; continue; }
      const citation = read('citation');
      const records = [receipt];
      if (citation && citation.at >= receipt.at) records.push(citation);
      latest = { time, received: receipt.at, frameKey: turn.key, subjectId: turnTopic.id, records };
      tied = false;
    }
    return tied ? null : latest;
  }

  function historyMoment(model, origin, row) {
    let found = null, tie = false;
    for (const f of model.timeline) {
      if (!Number.isFinite(f.at) || f.at > row.at || f.presentation !== 'workspace' || f.example ||
          !['past', 'present'].includes(f.slice) || f.root?.conceptId !== origin.root.conceptId || !sectionParts(f) ||
          model.byKey.get(f.key) !== f) continue;
      if (f.parts.some(p => p.proof?.simulation || p.proof?.wasPlan)) continue;
      if (!found || f.at > found.at) { found = f; tie = false; }
      else if (f.at === found.at) tie = true;
    }
    return { frame: tie ? null : found, tie };
  }

  function uniqueContinuation(step, before, after) {
    if (!before || !after || !before.conceptId || before.conceptId !== after.conceptId ||
        before.layer !== after.layer) return false;
    const touches = p => p.before === before || p.after === after;
    const links = step.continued.filter(touches);
    return links.length === 1 && links[0].kind === 'continues_as' &&
      links[0].before === before && links[0].after === after && !step.changes.some(touches);
  }

  // A continuing child can change its container. Both containers must be
  // identifiable in both records. A rename or a missing link proves no move.
  function placementChanges(model, frame, T) {
    const before = frame?.comparable && model.byKey.get(frame.basis);
    if (!before || [before, frame].some(f => f.partial || f.unverified || f.cancelled) ||
        !!before.example !== !!frame.example) return [];
    const next = new Map(), prior = new Map();
    const set = (map, part, other) => {
      if (part) map.set(part, map.has(part) ? null : other);
    };
    for (const link of frame.changes) {
      set(next, link.before, null);
      set(prior, link.after, null);
    }
    for (const { kind, before: a, after: b } of frame.continued) {
      const valid = kind === 'continues_as' && a?.conceptId && a.conceptId === b?.conceptId && a.layer === b.layer &&
        before.byKey.get(a.itemKey) === a && frame.byKey.get(b.itemKey) === b;
      set(next, a, valid ? b : null);
      set(prior, b, valid ? a : null);
    }
    const paired = (a, b) => a && b && next.get(a) === b && prior.get(b) === a;
    const moves = [];
    const address = p => p.placeOrdinal ? T.numberAt(p.label, p.placeOrdinal) : p.label;
    for (const [a, b] of next) {
      if (!paired(a, b)) continue;
      const left = before.byKey.get(a.parentKey);
      const right = frame.byKey.get(b.parentKey);
      if (next.get(left) === right || !paired(left, next.get(left)) || !paired(prior.get(right), right)) continue;
      const compact = left.label === right.label && left.placeOrdinal && right.placeOrdinal &&
        left.placeOrdinal !== right.placeOrdinal;
      const path = compact ? left.label + ' · ' + T.ordinal(left.placeOrdinal) + ' → ' + T.ordinal(right.placeOrdinal)
        : address(left) === address(right) ? address(left) : address(left) + ' → ' + address(right);
      moves.push({ before: a, after: b, kind: 'placement', path });
    }
    return moves;
  }

  // A nearby timestamp is not a device link. Every step must carry an
  // unambiguous continuity edge for the physical host in the visible graph.
  function linkedHosts(model, origin, target) {
    if (origin === target) return true;
    const host = f => {
      if (!f || f.presentation !== 'workspace' || f.example) return null;
      const item = sectionParts(f)?.get('host');
      const proof = item?.proof;
      return item?.layer === 'physical' && item.parentKey === f.root.itemKey && item.conceptId &&
        proof.verified === true && !proof.simulation && !proof.wasPlan && !proof.stale ? item : null;
    };
    const [older, newer] = origin.at < target.at ? [origin, target] : [target, origin];
    let f = newer;
    while (f !== older) {
      const prior = model.byKey.get(f.basis);
      if (!prior || !(prior.at < f.at) || prior.root.conceptId !== older.root.conceptId) return false;
      if (!uniqueContinuation(f, host(prior), host(f))) return false;
      f = prior;
    }
    return true;
  }

  // Reusing an observation and following an instance through time answer
  // different questions. Trace the visible occurrence and its containers.
  function pinIdentity(model, a, b, T) {
    if (!b || !a.part.conceptId || a.part.conceptId !== b.part.conceptId) return null;
    const kind = (f, p) => {
      const x = p?.proof;
      if (!f?.readerOnly || f.planned || f.cancelled || f.unverified || f.partial || f.example ||
          !['past', 'present'].includes(f.slice) || !f.root || model.byKey.get(f.key) !== f ||
          !x || x.verified !== true || x.state !== 'yes' || x.stale !== false ||
          x.simulation !== false || x.wasPlan || f.byKey.get(p.itemKey) !== p) return '';
      if (x.role === 'host' && p.layer === 'physical') return 'host';
      if (p.layer !== 'virtual') return '';
      if (x.role === 'os') return 'os';
      if (!x.engine) return '';
      if (x.settings && ['codex', 'antigravity'].includes(x.role) && T.providers[x.role] === x.engine) return 'setting';
      return x.declaration && !x.role ? 'declaration' : '';
    };
    const type = kind(a.record, a.part);
    if (!type || type !== kind(b.record, b.part)) return null;
    if (type === 'setting' || type === 'declaration') {
      if (a.part.proof.engine !== b.part.proof.engine) {
        return { state: 'distinct', text: type === 'setting' ? T.pinOtherSetting : T.pinOtherDeclaration };
      }
      if (type === 'declaration') return null;
    }
    const [older, newer] = a.record.at < b.record.at ? [a,b] : [b,a];
    const connected = () => {
      let { record: f, part } = newer;
      if (f === older.record || !older.record.root.conceptId) return false;
      while (f !== older.record) {
        const prior = model.byKey.get(f.basis);
        if (!prior?.root || !f.comparable || !(prior.at < f.at) ||
            f.root.conceptId !== older.record.root.conceptId ||
            prior.root.conceptId !== older.record.root.conceptId) return false;
        const before = f.continued.find(link => link.after === part)?.before;
        let from = before, to = part;
        for (let role = type; role; role = role === 'setting' ? 'os' : role === 'os' ? 'host' : '') {
          if (kind(prior, from) !== role || kind(f, to) !== role ||
              from.proof.engine !== to.proof.engine || !uniqueContinuation(f, from, to)) return false;
          from = prior.byKey.get(from.parentKey);
          to = f.byKey.get(to.parentKey);
        }
        if (from !== prior.root || to !== f.root) return false;
        part = before;
        f = prior;
      }
      return part === older.part;
    };
    if (connected()) return { state: 'continued', text: type === 'host' ? T.pinDeviceLink
      : type === 'os' ? T.pinSystemLink : T.pinSettingLink };
    return { state: 'uncertain', text: type === 'host'
      ? (a.part.label === b.part.label ? T.pinDeviceGap : T.pinOtherDevice)
      : type === 'os' ? T.pinSystemGap : T.pinSettingGap };
  }

  function historyRail({ T, history, state, dispatch, button, tag, line, open, model, frame, dial, destinations }) {
    if (!history) return null;
    const visit = state.historyVisit;
    const origin = visit ? model.byKey.get(visit.origin) : frame;
    const picked = history.records.find(row => row.partKey === (visit?.partKey || state.historyKey));
    const name = row => row.role === 'receipt' ? T.historyReceipt : T.historyCitation;
    const clock = ms => {
      const d = new Date(ms + 9 * 3600000).toISOString();
      return d.slice(0, 10).replaceAll('-', '.') + ' ' + d.slice(11, 23);
    };
    const key = row => 'history-' + row.role;
    const showThen = row => {
      const dest = historyMoment(model, origin, row).frame || origin;
      dispatch({ historyVisit: { origin: origin.key, partKey: row.partKey }, historyKey: null, scrubbed: true,
        frameKey: dest.key, slice: dest.slice, locations: [], joined: false, partKey: null, touched: false }, 'history-restore');
    };
    const restore = row => dispatch({ historyVisit: null, historyKey: row.partKey,
      frameKey: origin.key, slice: origin.slice, locations: [], joined: false, touched: false, partKey: null }, key(row));
    const select = row => visit ? restore(row) : dispatch({ historyKey: row.partKey }, key(row));
    const clear = () => dispatch({ historyKey: null }, key(picked || history.records[0]));
    const holder = el('section', { class: 'egd-reader-history', 'aria-label': T.historyHeading,
      data: { testid: 'ontology-reader-history', picked: picked?.role || 'none', arriving: 'none' } },
      line('history-heading', el('strong', {}, T.historyHeading), ...(dial ? [tag('history-order', T.historyOrder)] : []),
        tag('history-zone', T.historyClock)));
    const target = el('div', { class: 'egd-reader-history-target', role: 'status', 'aria-atomic': 'true',
      data: { testid: 'ontology-reader-history-target', near: 'false', filled: String(!!picked) } },
      tag('history-reference', T.partAt(T.historyActivation, clock(history.time))),
      tag('history-result', picked ? T.historyDistance(name(picked), picked.at - history.time)
        : history.records.length > 1 ? (dial ? T.historyPrompt : T.historyTap) : T.historySingle),
      ...(picked ? [tag('history-caution', picked.role === 'receipt' ? T.historyLimit : T.historyCiteLimit)] : []));
    if (visit && picked) {
      const moment = historyMoment(model, origin, picked);
      const stamp = clock(picked.at).split(' ')[1];
      const notice = moment.tie ? T.historyTie : !moment.frame ? T.historyMissing
        : moment.frame.at === picked.at ? T.historySame(stamp) : T.historyBefore(stamp);
      const context = el('div', { role: 'status',
        data: { testid: 'ontology-reader-history-context' } }, notice);
      const description = line('history-context', context);
      if (moment.frame && !linkedHosts(model, origin, moment.frame)) {
        description.appendChild(el('div', { class: 'egd-reader-history-caution', role: 'status',
          data: { testid: 'ontology-reader-history-device' } }, T.historyDeviceUnknown));
      }
      if (moment.frame) {
        description.appendChild(el('div', { class: 'egd-reader-history-caution', role: 'status',
          data: { testid: 'ontology-reader-history-use' } }, T.historyUseUnknown));
      }
      holder.appendChild(description);
    } else holder.appendChild(target);
    if (dial) holder.appendChild(dial);
    let carried = null;
    const hit = (node, x, y) => {
      const rect = node?.getBoundingClientRect?.();
      return !!rect && rect.width > 0 && rect.height > 0 && rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom;
    };
    const inside = (x, y) => hit(target, x, y) || hit(dial, x, y);
    const drop = () => {
      if (carried) carried.node.dataset.dragging = 'false';
      carried?.ghost?.remove();
      carried = null;
      target.dataset.near = 'false';
    };
    const chips = history.records.map(row => {
      const id = key(row);
      const content = () => [el('strong', {}, name(row)), tag('history-clock', clock(row.at))];
      const node = button(id, id, !visit && picked === row ? clear : () => select(row), {
        class: 'egd-reader-history-chip', 'aria-pressed': String(picked === row),
      }, ...content());
      node.dataset.later = String(row.at > history.time);
      readerDrag(node, e => ({ x: e.clientX, y: e.clientY }), (base, dx, dy) => {
        if (base.cancelled || (carried && carried !== base)) return;
        if (!carried) {
          carried = base;
          base.node = node;
          node.focus?.({ preventScroll: true });
          node.dataset.dragging = 'true';
          base.ghost = el('div', { class: 'egd-reader-history-float', 'aria-hidden': 'true' }, ...content());
          base.ghost.style.left = base.ghost.style.top = '0px';
          holder.appendChild(base.ghost);
          // A transformed Firefox dock is itself the fixed positioning
          // container. Its origin differs from the pointer's viewport.
          const bounds = base.ghost.getBoundingClientRect?.();
          base.left = bounds?.left || 0;
          base.top = bounds?.top || 0;
        }
        const x = base.x + dx, y = base.y + dy;
        base.ghost.style.left = (x - base.left) + 'px';
        base.ghost.style.top = (y - base.top) + 'px';
        base.ghost.style.transform = 'translate(-50%, -75%)';
        target.dataset.near = String(inside(x, y));
      }, (base, cancelled, e) => {
        if (carried !== base) return;
        drop();
        if (!cancelled && !base.cancelled && inside(e.clientX, e.clientY)) select(row);
      });
      return node;
    });
    const rail = line('history-rail', ...chips);
    const times = model.timeline.map(f => f.at);
    const marked = picked?.at ?? history.received;
    rail.dataset.anchor = picked?.role || 'receipt';
    if (dial && times.length > 1 && times.every((x, i) => Number.isFinite(x) && (!i || x > times[i - 1]))
        && marked >= times[0] && marked <= times.at(-1)) {
      // The dial spaces observations by order. Place an intervening note between its neighbours.
      const i = times.findIndex(x => marked <= x);
      const index = times[i] === marked ? i : i - 0.5;
      const left = (index * 100 / (times.length - 1)) + '%';
      rail.style.setProperty?.('--history-at', left);
      destinations.placeSun = value => rail.style.setProperty?.('--history-sun-at', value);
      destinations.placeSun(destinations.sun);
      rail.appendChild(el('span', { class: 'egd-reader-history-tick', 'aria-hidden': 'true', style: { left } }));
    }
    holder.appendChild(rail);
    const under = (x, y) => history.records[chips.findIndex(node => hit(node, x, y))];
    destinations.hover = (x, y) => {
      const row = under(x, y);
      holder.dataset.arriving = row?.role || 'none';
      return !!row;
    };
    destinations.leave = () => { holder.dataset.arriving = 'none'; };
    destinations.visit = (x, y) => {
      const row = under(x, y);
      if (row) showThen(row);
      return !!row;
    };
    if (visit && picked) holder.appendChild(line('history-actions',
      button('history-restore', 'history-restore', () => restore(picked), {}, T.historyRestore)));
    else if (picked) holder.appendChild(line('history-actions',
      button('history-snapshot', 'history-snapshot', () => showThen(picked), {}, T.historySnapshot),
      button('history-open', 'history-open', () => open(history, picked), {}, T.historyOpen(name(picked))),
      button('history-clear', 'history-clear', clear, {}, T.historyClear)));
    holder.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || (!carried && !picked)) return;
      e.stopPropagation();
      e.preventDefault();
      if (carried) { carried.cancelled = true; drop(); }
      else if (visit) restore(picked);
      else clear();
    });
    return holder;
  }

  // This summary is attached only to a live workspace. It is independent of
  // every graph occurrence, including the two checks currently being compared.
  function summaryPeriod(T, input, stage) {
    if (input?.stage !== stage || typeof input.readAt !== 'string'
        || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.readAt)
        || !input.counts || typeof input.counts !== 'object' || Array.isArray(input.counts)) return null;
    const at = Date.parse(input.readAt);
    if (!Number.isFinite(at) || new Date(at).toISOString() !== input.readAt
        || input.lastDay !== input.readAt.slice(0, 10)
        || input.firstDay !== new Date(at - 13 * 86400000).toISOString().slice(0, 10)) return null;
    // UTC buckets start at 09:00 KST. The last bucket ends at the actual read.
    const kst = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 16).replaceAll('-', '.').replace('T', ' ');
    return kst(Date.parse(input.firstDay + 'T00:00:00.000Z')) + ' – ' + kst(at) + ' KST ' + T.activityReadAt;
  }

  function activitySummary(T, input) {
    if (input === undefined) return null;
    const missing = { state: 'unavailable', name: T.activityMissing, note: T.activityNoZero, rows: [] };
    const period = summaryPeriod(T, input, 'local_preparation');
    if (!period) return missing;
    const rows = [];
    for (const [key, label] of Object.entries(T.activityLabels)) {
      const count = Object.hasOwn(input.counts, key) ? input.counts[key] : null;
      if (count !== null && (!Number.isSafeInteger(count) || count < 0)) return missing;
      rows.push({ key, label, value: count === null ? T.activityUnknown : T.activityCount(count), known: count !== null });
    }
    if (!rows.some(r => r.known)) return { state: 'empty', name: T.activityEmpty, note: T.activityEmptyLimit, period, rows: [] };
    return { state: 'ready', name: T.activityTitle, note: T.activityScope, period, rows };
  }

  function coverageSummary(T, input) {
    const period = summaryPeriod(T, input, 'prompt_preparation');
    if (!period || Object.keys(input.counts).some(k => !Object.hasOwn(T.bundleLabels, k))) return null;
    const rows = [];
    for (const [key, label] of Object.entries(T.bundleLabels)) {
      if (!Object.hasOwn(input.counts, key)) continue;
      const entry = input.counts[key];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 3 ||
          !['prepared', 'repeated', 'missing'].every(k => Object.hasOwn(entry, k)
            && Number.isSafeInteger(entry[k]) && entry[k] >= 0)) return null;
      const { prepared, repeated, missing } = entry;
      const total = prepared + repeated + missing;
      if (!Number.isSafeInteger(total) || total < 1) return null;
      const lines = [prepared && T.bundleCount(prepared), repeated && T.bundleRepeat(repeated),
        missing && T.bundleMissing(missing, !!(prepared || repeated))].filter(Boolean);
      rows.push({ key, label, prepared, main: lines[0], extra: lines.slice(1) });
    }
    return rows.length ? { period, rows } : null;
  }

  // Only keep the public counters, never a host object, an identifier or
  // a literal from the source record. An absent event is not a measured zero.
  function routeSummary(T, input) {
    const period = summaryPeriod(T, input, 'decision_route');
    if (!period) return null;
    const counts = {};
    for (const [purpose, values] of Object.entries(input.counts)) {
      if (!Object.hasOwn(T.routeNames, purpose) || !values || typeof values !== 'object' || Array.isArray(values)) return null;
      const row = Object.create(null);
      for (const [key, n] of Object.entries(values)) {
        const setting = key === 'switchOn' || key === 'switchOff';
        if ((!setting && !Object.hasOwn(T.routeTagNames, key)) || !Number.isSafeInteger(n) || n <= 0 ||
            (purpose === 'assignment' && !setting && key !== 'local')) return null;
        row[key] = n;
      }
      const { switchOn = 0, switchOff = 0, local = 0, model = 0, fallback = 0, priority = 0,
        attempted = 0, blocked = 0, answered = 0, unconfirmed = 0, invalidReply = 0 } = row;
      const seen = switchOn + switchOff;
      if (!seen || !Number.isSafeInteger(seen) || seen !== local + model + fallback || switchOff + priority > local ||
          attempted > switchOn - priority || blocked > switchOn - priority ||
          model > answered || answered > attempted || unconfirmed > attempted || invalidReply > attempted ||
          (purpose === 'delegation' && answered + unconfirmed + invalidReply > attempted)) return null;
      counts[purpose] = row;
    }
    return { period, counts };
  }

  function routePockets({ T, summary, button, line, tag, state, dispatch }) {
    const { counts, period } = summary;
    const { purpose, event, peer } = state.route || { purpose: '', event: '', peer: '' };
    const names = T.routeNames, labels = T.routeTagNames;
    const pocketKey = name => 'route:' + name;
    const tagKey = name => 'route-tag:' + name;
    const choose = (name, key = '', other = '') => dispatch({
      route: name ? { purpose: name, event: key, peer: other } : null,
      bundle: null,
    }, key ? tagKey(key) : pocketKey(name || purpose));
    const toggle = name => {
      if (purpose === name) choose('');
      else if (event) choose(purpose, event, peer === name ? '' : name);
      else choose(name);
    };
    const holder = el('section', { class: 'egd-reader-routes', 'aria-label': T.routeTitle,
      data: { testid: 'ontology-reader-routes', purpose, event, peer, near: '' } });
    holder.appendChild(line('route-head', tag('route-title', T.routeTitle), tag('route-period', period)));
    const pockets = new Map(), echoes = new Map();
    const showNear = (target, key) => {
      if (holder.dataset.near === target) return;
      const previous = echoes.get(holder.dataset.near);
      if (previous) previous.textContent = '';
      holder.dataset.near = target;
      if (target) {
        const n = counts[target]?.[key];
        echoes.get(target).textContent = n ? T.routeValue(labels[key], n) : T.routeEmpty;
      }
    };
    const targetAt = (x, y) => {
      for (const [name, node] of pockets) {
        if (name === purpose) continue;
        const rect = node.getBoundingClientRect?.();
        if (rect?.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)
          return name;
      }
      return '';
    };
    let dragged;
    const clear = () => {
      dragged.node.style.transform = '';
      dragged.node.dataset.dragging = 'false';
      for (const prop of ['--route-pull', '--route-length', '--route-angle']) dragged.node.style.setProperty(prop, '');
      showNear('');
      dragged = null;
    };
    // Preview a destination as the pointer crosses it. The count stays
    // with its original purpose even when the two envelopes are compared.
    const bind = (node, name, key, side) => {
      node.dataset.dragging = 'false';
      readerDrag(node, e => ({ node, x: e.clientX, y: e.clientY }), (base, dx, dy) => {
        if (base.cancelled || (dragged && dragged !== base)) return;
        if (!dragged) node.focus?.({ preventScroll: true });
        dragged = base;
        node.dataset.dragging = 'true';
        if (side) {
          const outward = side === 'self' ? Math.max(-32, Math.min(0, dx)) : Math.min(32, Math.max(0, dx));
          node.style.transform = 'translateX(' + outward + 'px)';
        } else if (key) {
          node.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
          node.style.setProperty('--route-length', Math.hypot(dx, dy) + 'px');
          node.style.setProperty('--route-angle', Math.atan2(-dy, -dx) + 'rad');
          showNear(targetAt(base.x + dx, base.y + dy), key);
        } else {
          const distance = purpose === name ? 1 - dy / 32 : -dy / 32;
          node.style.setProperty('--route-pull', String(Math.max(0, Math.min(1, distance))));
        }
      }, (base, cancelled, e) => {
        if (base !== dragged) return;
        clear();
        if (cancelled) return;
        if (side) {
          const outward = side === 'self' ? base.x - e.clientX : e.clientX - base.x;
          if (outward >= 12 && outward > Math.abs(e.clientY - base.y)) choose(purpose, event);
        } else if (key) {
          if (Math.hypot(e.clientX - base.x, e.clientY - base.y) >= 8)
            choose(purpose, key, targetAt(e.clientX, e.clientY));
        } else if (base.y - e.clientY >= 12) choose(name);
        else if (purpose === name && e.clientY - base.y >= 12) choose('');
      });
    };
    holder.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || (!dragged && !purpose)) return;
      e.preventDefault();
      e.stopPropagation();
      if (dragged) { dragged.cancelled = true; clear(); }
      else if (peer) choose(purpose, event);
      else if (event) choose(purpose);
      else choose('');
    });
    for (const [name, label] of Object.entries(names)) {
      const echo = el('span', { class: 'egd-reader-route-echo', 'aria-hidden': 'true' });
      echoes.set(name, echo);
      const node = button('route-pocket', pocketKey(name), () => toggle(name),
        { 'aria-pressed': String(purpose === name), 'aria-expanded': String(purpose === name) },
        el('span', { class: 'egd-reader-route-insert', 'aria-hidden': 'true' }), echo,
        tag('route-name', label), ...(!counts[name] ? [tag('route-empty', T.routeEmpty)] : []));
      node.dataset.purpose = name;
      bind(node, name);
      pockets.set(name, node);
    }
    holder.appendChild(line('route-pockets', ...pockets.values()));
    if (!purpose) {
      holder.appendChild(tag('route-detail', T.routeScope));
      return holder;
    }
    const row = counts[purpose];
    const setting = [row?.switchOn && T.routeValue(T.routeOn, row.switchOn),
      row?.switchOff && T.routeValue(T.routeOff, row.switchOff)].filter(Boolean);
    const paper = line('route-paper', line('route-switch', T.routeSetting + ' · ' +
      (setting.length ? setting.join(' · ') + '. ' + T.routePast : T.routeEmpty)));
    paper.dataset.purpose = purpose;
    const hint = row ? event ? T.routeHints[event] : T.routeOrder : T.routeNoObservation;
    const detail = el('div', { class: 'egd-reader-route-detail', role: 'status' },
      hint + (row && purpose !== 'assignment' ? ' ' + T.routeOverlap : ''));
    const comparison = () => {
      const pair = el('div', { class: 'egd-reader-route-comparison', role: 'status' },
        tag('route-compare-name', labels[event]));
      for (const [side, name] of [['self', purpose], ['peer', peer]]) {
        const n = counts[name]?.[event];
        const value = n ? n + '회' : T.routeEmpty;
        const twin = button('route-twin', 'route-twin:' + side, () => choose(purpose, event),
          { 'aria-label': T.routeShort[name] + ' ' + labels[event] + ' ' + value + ' · ' + T.routeSeparate },
          tag('route-twin-name', T.routeShort[name]), tag('route-twin-value', value));
        twin.dataset.side = side;
        twin.dataset.empty = String(!n);
        bind(twin, name, event, side);
        pair.appendChild(twin);
      }
      if (!counts[peer]?.[event]) pair.appendChild(tag('route-missing', T.routeMissing));
      return pair;
    };
    for (const [group, keys] of [[T.routeMethod, ['local', 'priority', 'model', 'fallback']],
      [T.routeRelay, ['attempted', 'blocked', 'answered', 'unconfirmed', 'invalidReply']]]) {
      const tags = [];
      for (const key of keys) {
        if (!row?.[key]) continue;
        const node = button('route-tag', tagKey(key), () => choose(purpose, key === event ? '' : key),
          { 'aria-pressed': String(event === key) },
          el('span', { class: 'egd-reader-route-cord', 'aria-hidden': 'true' }), T.routeValue(labels[key], row[key]));
        node.dataset.event = key;
        bind(node, purpose, key);
        tags.push(node);
        if (key === event) {
          tags.push(detail);
          if (peer) tags.push(comparison());
        }
      }
      if (tags.length) paper.appendChild(line('route-group', tag('route-group-name', group), ...tags));
    }
    if (!event) paper.appendChild(detail);
    paper.appendChild(tag('route-limit', T.routeLimit));
    holder.appendChild(paper);
    return holder;
  }

  // A pull shows just one category. Counts live only in this render of the
  // workspace, so a new frame or source cannot inherit the last selection.
  function entryStrip(T, input, tag, line, hasEnvelope) {
    const period = summaryPeriod(T, input, 'pre_tool_entry');
    if (!period || Object.entries(input.counts).some(([k, n]) =>
      !Object.hasOwn(T.entryNames, k) || !Number.isSafeInteger(n) || n < 1)) return null;
    const strip = el('section', { class: 'egd-reader-entry-strip', 'aria-label': T.entryTitle,
      data: { testid: 'ontology-reader-entry-strip', open: 'false', kind: '', dragging: 'false' } });
    const names = Object.entries(T.entryNames);
    const rows = names.map(([kind, label]) => {
      const missing = !Object.hasOwn(input.counts, kind);
      const value = tag('entry-value', missing ? T.entryMissing : '');
      const fold = el('span', { class: 'egd-reader-entry-fold', data: { kind, active: 'false', missing: String(missing) } },
        tag('entry-name', label), value);
      return { fold, value, kind, label, missing };
    });
    const grip = tag('entry-grip', T.entryPull);
    const pull = el('div', { class: 'egd-reader-entry-pull', role: 'slider', tabindex: '0',
      'aria-label': T.entryTitle, 'aria-valuemin': '0', 'aria-valuemax': String(rows.length),
      'aria-orientation': 'vertical', data: { testid: 'ontology-reader-entry-pull' } },
      line('entry-folds', ...rows.map(r => r.fold)), grip);
    strip.appendChild(line('entry-head', tag('entry-title', T.entryTitle), tag('entry-period', period)));
    strip.appendChild(tag('entry-limit', hasEnvelope ? T.entrySeparate + ' ' + T.entryLimit : T.entryLimit));
    strip.appendChild(pull);
    strip.appendChild(tag('entry-hint', T.entryHint));
    strip.appendChild(tag('entry-keys', T.entryKeys));
    let selected = 0, previewed = -1, drag = null, press = null;
    const within = pos => Math.min(rows.length, Math.max(0, pos));
    const show = pos => {
      if (pos === previewed) return;
      const last = rows[previewed - 1];
      if (last) {
        last.fold.dataset.active = 'false';
        if (!last.missing) last.value.textContent = '';
      }
      const row = rows[pos - 1];
      strip.dataset.kind = row?.kind ?? '';
      strip.dataset.open = String(!!row);
      grip.textContent = row ? T.entryFold : T.entryPull;
      let speaking = T.entryPull;
      if (row) {
        const value = row.missing ? T.entryMissing : T.entryValue(input.counts[row.kind]);
        row.fold.dataset.active = 'true';
        row.value.textContent = value;
        speaking = T.entryPosition(row.label, value, pos, rows.length);
      }
      pull.setAttribute('aria-valuenow', String(pos));
      pull.setAttribute('aria-valuetext', speaking);
      previewed = pos;
    };
    const select = pos => {
      selected = within(pos);
      show(selected);
    };
    const next = () => selected === rows.length ? 0 : selected + 1;
    const cancel = () => {
      if (drag) drag.cancelled = true;
      drag = null;
      strip.dataset.dragging = 'false';
      show(selected);
    };
    const position = (base, dx, dy) => {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      const distance = Math.abs(delta);
      return within(base.pos + (distance < 12 ? 0 : Math.sign(delta) * (1 + Math.floor((distance - 12) / 32))));
    };
    // Firefox retargets the click to the capturing slider. A tap still belongs
    // to the grip or the fold that was pressed, even after lostpointercapture.
    // A pointer-focused slider may keep :focus-visible off even after an
    // arrow key. Remember keyboard use only for this uninterrupted focus.
    const resetKeys = () => { delete pull.dataset.keyboard; };
    pull.addEventListener('blur', resetKeys);
    pull.addEventListener('pointerdown', resetKeys);
    pull.addEventListener('pointercancel', () => { press = null; });
    readerDrag(pull, e => {
      press = { id: e.pointerId, target: e.target };
      return { x: e.clientX, y: e.clientY, pos: selected };
    }, (base, dx, dy) => {
      press = null;
      if (base.cancelled) return;
      if (!drag) pull.focus?.({ preventScroll: true });
      drag = base;
      strip.dataset.dragging = 'true';
      show(position(base, dx, dy));
    }, (base, aborted, e) => {
      if (base !== drag) return;
      if (aborted) return cancel();
      drag = null;
      strip.dataset.dragging = 'false';
      select(position(base, e.clientX - base.x, e.clientY - base.y));
    });
    pull.addEventListener('click', e => {
      if (e.defaultPrevented || drag) return;
      e.stopPropagation();
      let target = e.target;
      if (press && e.detail && target === pull && (e.pointerId == null || e.pointerId === press.id))
        target = press.target;
      press = null;
      while (target && target !== pull) {
        if (target === grip) return select(selected ? 0 : 1);
        const i = rows.findIndex(row => row.fold === target);
        if (i >= 0) return select(i + 1);
        target = target.parentNode;
      }
      select(next());
    });
    pull.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return;
      let pos;
      switch (e.key) {
        case 'ArrowDown': case 'ArrowRight': pos = selected + 1; break;
        case 'ArrowUp': case 'ArrowLeft': pos = selected - 1; break;
        case 'Home': pos = 1; break;
        case 'End': pos = rows.length; break;
        case 'Enter': case ' ': pos = next(); break;
        case 'Escape':
          if (!drag && !selected) return;
          pos = drag ? selected : 0;
          break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
      pull.dataset.keyboard = 'true';
      cancel();
      select(pos);
    });
    show(0);
    return strip;
  }

  // A folder describes the whole checkout. Its counters cannot be dropped
  // into a single record, used to join two turns or saved in the export.
  function coverageFolder({ T, summary, activity, button, tag, line, dispatch, state, focusTargets, model, panel }) {
    const { rows, period } = summary;
    const { open, selected, notice, joined } = state.bundle;
    const holder = el('section', { class: 'egd-reader-bundle', 'aria-label': T.bundleName,
      data: { testid: 'ontology-reader-bundle', open: String(open), joined: String(joined), near: 'false' } });
    const handleKey = 'bundle-handle';
    const joinKey = 'bundle-join';
    const change = (open, selected = [], focus = handleKey, notice = null, joined = false) =>
      dispatch({ bundle: { open, selected, notice, joined }, folderOpen: false }, focus);
    const compare = () => change(true, selected, joinKey, null, !joined);
    const handle = button(handleKey, handleKey, () => change(!open), { 'aria-expanded': String(open) },
      tag('bundle-name', T.bundleName), tag('bundle-period', period));
    holder.appendChild(handle);
    let dragging;
    const begin = (node, e) => ({ node, x: e.clientX, y: e.clientY, box: node.getBoundingClientRect?.() });
    const end = () => {
      if (!dragging) return;
      holder.dataset.near = 'false';
      dragging.node.dataset.dragging = 'false';
      dragging.node.style.transform = '';
      dragging = null;
    };
    const move = (base, dx, dy) => {
      if (base.cancelled || (dragging && dragging !== base)) return;
      if (!dragging) base.node.focus?.({ preventScroll: true });
      dragging = base;
      base.node.dataset.dragging = 'true';
      base.node.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
    };
    readerDrag(handle, e => begin(handle, e), (base, dx, dy) => {
      move(base, 0, Math.max(-36, Math.min(36, dy)));
    }, (base, cancelled, e) => {
      if (base !== dragging) return;
      end();
      if (!cancelled && (open ? e.clientY - base.y >= 12 : base.y - e.clientY >= 12)) change(!open);
    });
    const keyOf = key => 'leaf:' + key;
    const remove = key => selected.filter(entry => entry.key !== key);
    holder.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || (!dragging && !open)) return;
      e.stopPropagation();
      e.preventDefault();
      if (dragging) { dragging.cancelled = true; end(); }
      else if (joined) compare();
      else if (selected.length) change(true, selected.slice(0, -1), keyOf(selected.at(-1).key));
      else change(false);
    });
    if (!open) return holder;
    const maximum = Math.max(1, ...rows.map(row => row.prepared));
    const sheets = line('leaves');
    const hit = (node, event) => {
      const b = node?.getBoundingClientRect?.();
      return b && b.width > 0 && b.height > 0 && event.clientX >= b.left && event.clientX <= b.right
        && event.clientY >= b.top && event.clientY <= b.bottom;
    };
    const codex = model.byKey.get(state.frameKey)?.parts.find(p => p.proof?.role === 'codex');
    const take = key => {
      if (selected.length >= 2) return change(true, selected, keyOf(key), 'full', joined);
      const slot = selected.some(p => p.slot === 0) ? 1 : 0;
      change(true, [...selected, { key, slot, x: 0, y: 0 }], keyOf(key));
    };
    // Use the original bounds for translation. A dragged sheet captures the
    // pointer, so elementFromPoint would often see only the moving sheet.
    const nearOther = (entry, base, dx, dy) => {
      if (!entry || joined || selected.length !== 2 || Math.hypot(dx, dy) < 10) return false;
      const other = selected.find(p => p !== entry);
      const target = focusTargets.get(keyOf(other.key));
      if (hit(target, { clientX: base.x + dx, clientY: base.y + dy })) return true;
      const a = base.box, b = target?.getBoundingClientRect?.();
      if (!(a?.width > 0 && a.height > 0 && b?.width > 0 && b.height > 0)) return false;
      const forward = entry.slot === 0;
      const gap = forward ? b.left - a.right : a.left - b.right;
      const travel = forward ? dx : -dx;
      const overlap = Math.min(a.bottom + dy, b.bottom) - Math.max(a.top + dy, b.top);
      return travel > 0 && Math.abs(gap - travel) <= 10 && Math.abs(gap - travel) < gap
        && overlap >= Math.min(a.height, b.height) / 3;
    };
    for (const [index, row] of rows.entries()) {
      const { key, label } = row;
      const entry = selected.find(p => p.key === key);
      const id = keyOf(key);
      const leaf = button('leaf', id, () => entry ? change(true, remove(key), id) : take(key),
        { 'aria-pressed': String(!!entry), title: entry ? T.bundleReturn : T.bundleTake },
        tag('leaf-name', label), ...(entry ? [el('span', { class: 'egd-reader-leaf-count' },
          el('strong', { class: 'egd-reader-leaf-main' }, row.main),
          ...(row.extra.length ? [tag('leaf-extra', ' ' + row.extra.join(' / '))] : []))] : []));
      leaf.dataset.section = key;
      leaf.dataset.inset = String(index);
      if (entry) leaf.dataset.slot = String(entry.slot);
      leaf.dataset.dragging = 'false';
      leaf.style.setProperty?.('--leaf-depth', String(row.prepared / maximum));
      const x = entry?.x || 0, y = entry?.y || 0;
      leaf.style.setProperty?.('--leaf-x', x + 'px');
      leaf.style.setProperty?.('--leaf-y', y + 'px');
      readerDrag(leaf, e => {
        const base = { ...begin(leaf, e), offsetX: x, offsetY: y };
        // A resized window can clamp a sheet inside its half of the table.
        // Start the next pull where the sheet is actually being painted.
        const win = leaf.ownerDocument?.defaultView;
        if (entry && win?.DOMMatrixReadOnly) {
          const transform = win.getComputedStyle(leaf).transform;
          const matrix = transform === 'none' ? null : new win.DOMMatrixReadOnly(transform);
          base.offsetX = matrix?.m41 ?? 0;
          base.offsetY = matrix?.m42 ?? 0;
        }
        return base;
      }, (base, dx, dy) => {
        move(base, base.offsetX + dx, base.offsetY + dy);
        if (base === dragging) holder.dataset.near = String(nearOther(entry, base, dx, dy));
      },
        (base, cancelled, e) => {
          if (base !== dragging) return;
          end();
          if (cancelled) return;
          if (hit(handle, e)) return change(true, remove(key), id);
          // In a dock the sticky folder covers part of the timeline. A drop
          // inside the folder must not activate a target behind its paper.
          if (!hit(holder, e)) {
            if (codex && hit(focusTargets.get('part:' + codex.itemKey), e)) return change(true, remove(key), id, 'engine');
            if (hit(focusTargets.get('dial'), e) || hit(panel, e)) return change(true, remove(key), id, 'time');
          }
          const dx = e.clientX - base.x, dy = e.clientY - base.y;
          if (Math.hypot(dx, dy) < 10) return;
          if (!entry) return take(key);
          if (joined || nearOther(entry, base, dx, dy)) return compare();
          const bounds = sheets.getBoundingClientRect?.(), box = leaf.getBoundingClientRect?.();
          const wide = bounds?.width >= 640 && box?.width > 0;
          const left = wide ? Math.max(bounds.left - box.left, Math.min(dx, bounds.right - box.right)) : 0;
          const top = wide ? Math.max(bounds.top - box.top, Math.min(dy, bounds.bottom - box.bottom)) : 0;
          change(true, selected.map(p => p === entry
            ? { ...p, x: wide ? Math.round(base.offsetX + left) : x,
              y: wide ? Math.round(base.offsetY + top) : y } : p), id);
        });
      sheets.appendChild(leaf);
    }
    const comparison = [];
    if (selected.length === 2) {
      const pair = selected.slice().sort((a, b) => a.slot - b.slot).map(p => rows.find(row => row.key === p.key));
      const toggle = button(joinKey, joinKey, compare, { 'aria-pressed': String(joined) },
        joined ? T.bundleSeparate : T.bundleJoin);
      comparison.push(line('bundle-compare', toggle, ...(joined ? [
        el('span', { class: 'egd-reader-bundle-difference', role: 'status' }, T.bundleDifference(...pair)),
        tag('bundle-limit', T.bundleLimit),
      ] : [])));
    }
    const feedback = notice === 'time' ? T.bundleMoment : notice === 'engine' ? T.bundleEngine :
      notice === 'full' ? T.bundleFull : joined ? '' : selected.length === 2 ? T.bundlePair :
        selected.length ? T.bundleHelp : T.bundlePrompt;
    const info = el('div', { class: 'egd-reader-bundle-note', role: 'status', 'aria-atomic': 'true' }, feedback);
    const decision = activity?.state === 'ready' ? activity.rows.filter(r => r.known)
      .map(r => r.label + ' ' + r.value).join(' · ') : activity?.state === 'empty' ? T.bundleEmpty : T.activityMissing;
    holder.appendChild(line('bundle-body', tag('bundle-scope', T.bundleScope), sheets, ...comparison, info,
      line('bundle-envelope', T.bundleDecision + ' · ' + decision)));
    return holder;
  }

  function activityFolder({ T, summary, button, tag, line, dispatch, state, targets, empty, engine }) {
    const { name, note, period, rows } = summary;
    const live = summary.state === 'ready';
    const open = live && state.folderOpen;
    const selected = open && rows.find(row => row.key === state.slipKey);
    const near = !!selected;
    const grab = () => el('span', { class: 'egd-reader-grabber', 'aria-hidden': 'true' });
    const holder = el('div', { class: 'egd-reader-activity', role: 'group', 'aria-label': T.activityTitle,
      data: { testid: 'ontology-reader-activity', state: summary.state, open: String(open), near: String(near) } });
    const close = () => dispatch({}, 'folder');
    const openFolder = () => dispatch({ folderOpen: true }, 'folder');
    const select = (key, alert = false) => dispatch({ folderOpen: true, slipKey: alert ? '' : key,
      receiptWarning: alert }, key ? 'slip:' + key : 'folder');
    const hit = (node, e) => {
      const r = node?.getBoundingClientRect?.();
      return r && r.width > 0 && r.height > 0 && e.clientX >= r.left && e.clientX <= r.right &&
        e.clientY >= r.top && e.clientY <= r.bottom;
    };
    let held;
    function movable(node, onDrop) {
      const reset = () => {
        node.dataset.dragging = 'false';
        node.style.transform = '';
        held = null;
      };
      readerDrag(node, e => ({ x: e.clientX, y: e.clientY }), (start, dx, dy) => {
        if (start.cancelled) return;
        held = () => { start.cancelled = true; reset(); };
        node.dataset.dragging = 'true';
        node.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
      }, (start, cancelled, e) => {
        reset();
        if (!start.cancelled && !cancelled) onDrop(start, e);
      });
      return node;
    }
    const contents = [tag('folder-name', name), tag('folder-hint', note)];
    if (!live) {
      holder.appendChild(line('folder', ...contents));
      if (period) holder.appendChild(line('activity-note', period));
      return holder;
    }
    const folder = movable(button('folder', 'folder', open ? close : openFolder,
      { 'aria-expanded': String(open) }, grab(), ...contents, tag('folder-toggle', open ? T.activityClose : T.activityOpen)),
    (start, e) => {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 12) (open ? close : openFolder)();
    });
    holder.appendChild(folder);
    if (open) {
      // 승인·활성 차이는 판에 남긴다. 같은 폴더의 집계를 그 차이의 원인으로 귀속하지 않는다.
      holder.appendChild(el('div', { class: 'egd-reader-activity-result', role: 'status', 'aria-atomic': 'true',
        data: { testid: 'ontology-reader-activity-result' } },
        tag('result-name', near ? selected.label + ' ' + selected.value : T.activityHint),
        tag('result-help', near && selected.known ? T.activityHelp[selected.key] :
          state.receiptWarning ? T.activityNotReceipt : near ? T.activityEmptyLimit : ''),
        tag('result-scope', near ? T.activityRelated(engine) : T.activityAttribution)));
      const slips = rows.map(row => {
        const chosen = selected?.key === row.key;
        const slip = button('slip', 'slip:' + row.key, () => select(chosen ? '' : row.key),
          { 'aria-pressed': String(chosen) }, grab(), tag('slip-label', row.label), tag('slip-value', row.value));
        slip.dataset.near = String(chosen);
        return movable(slip,
        (_, e) => {
          if (hit(empty, e)) select(row.key, true);
          else if (hit(folder, e)) select('');
          else if (targets.some(n => hit(n, e))) select(row.key);
        });
      });
      holder.appendChild(line('slips', ...slips));
      holder.appendChild(line('activity-note', period));
    }
    holder.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || (!held && !open)) return;
      e.stopPropagation();
      e.preventDefault();
      if (held) held();
      else if (near || state.receiptWarning) openFolder();
      else close();
    });
    return holder;
  }

  // Both the slip in hand and the final comparison refer to the observation
  // itself. Its surrounding workspace can have a different timestamp.
  function traceLabel(T, { role, proof, name }, sameYear) {
    const label = role === 'host'
      ? (name === T.hostDefault || name.startsWith(T.hostDefault + ' ') ? T.hostDefault : T.machineType)
      : proof.engine;
    const clock = proof.clock || '';
    const short = /^(\d{4})\.(\d\d\.\d\d \d\d:\d\d)(?::\d\d)?$/.exec(clock);
    return { label, clock, short: short && sameYear ? short[2] : clock };
  }

  // Drop feedback and the carried slip share local coordinates, even when
  // the canvas is zoomed. A floating slip must never move a hit target.
  function placeTrace(spread, paper, anchor, pointer) {
    if (!spread?.offsetWidth || (!anchor?.getBoundingClientRect && !pointer)) return;
    const bounds = spread.getBoundingClientRect();
    const scale = bounds.width / spread.offsetWidth;
    if (!(scale > 0)) return;
    const dest = anchor?.getBoundingClientRect();
    const width = paper.offsetWidth, height = paper.offsetHeight;
    const center = dest ? (dest.left + dest.width / 2 - bounds.left) / scale
      : (pointer.x - bounds.left) / scale - width / 2 - 14;
    const x = Math.max(4, Math.min(spread.offsetWidth - width - 4, center - width / 2));
    const y = dest ? (dest.top - bounds.top) / scale - height - 10
      : (pointer.y - bounds.top) / scale - height - (pointer.touch ? 34 : 14);
    paper.style.left = x + 'px';
    paper.style.top = Math.max(0, Math.min(spread.offsetHeight - height - 4, y)) + 'px';
    if (dest) paper.style.setProperty('--egd-trace-tip', Math.max(14, Math.min(width - 14, center - x)) + 'px');
  }

  // A handle compares two visible records without moving the original pieces.
  // Pointer, keyboard and tap use the same set of eligible destinations.
  function traceHandles({ T, frame, model, roles, parts, panel, dispatch, tried, guide }) {
    const hint = el('div', { class: 'egd-reader-trace-hint', role: 'status',
      data: { testid: 'ontology-reader-trace-hint' } });
    hint.hidden = true;
    const stops = new Map();
    const times = model.timeline;
    const now = times.indexOf(frame);
    const host = roles.get('host'), setting = roles.get('codex'), other = roles.get('antigravity');
    const destinations = new Map();
    if (host && now >= 0 && host.proof.verified && host.parentKey === frame.root.itemKey) {
      const choices = [];
      times.forEach((record, index) => {
        if (index === now || record.presentation !== 'workspace' || record.root?.conceptId !== frame.root.conceptId) return;
        const part = sectionParts(record)?.get('host');
        if (!part || part.parentKey !== record.root.itemKey || !part.proof.verified ||
            part.layer !== 'physical' || !part.conceptId || part.conceptId !== host.conceptId) return;
        choices.push({ record, part, index });
      });
      if (choices.length) destinations.set(host, choices);
    }
    if (setting && other && setting.parentKey === other.parentKey &&
        pinIdentity(model, {record: frame, part: setting}, {record: frame, part: other}, T)?.state === 'distinct') {
      destinations.set(setting, [{ record: frame, part: other }]);
    }
    if (!destinations.size) return null;
    const carry = el('span', { class: 'egd-reader-trace-carry', 'aria-hidden': 'true',
      data: { testid: 'ontology-reader-trace-carry' } });
    carry.hidden = true;
    let held;
    const end = () => {
      if (!held) return false;
      detachGuide();
      trace.cancelTracking?.();
      held.temporary?.remove();
      for (const { node } of held.visible) delete node.dataset.trace;
      delete parts.get(held.source).dataset.trace;
      if (trace.result) trace.result.hidden = false;
      if (trace.slider) delete trace.slider.dataset.tracing;
      carry.hidden = true;
      carry.textContent = '';
      delete carry.dataset.snapped;
      delete carry.dataset.source;
      hint.hidden = true;
      hint.textContent = '';
      held = null;
      return true;
    };
    const indicate = (target, pointer) => {
      if (held.target === target && !hint.hidden) {
        if (!target) placeTrace(carry.parentNode, carry, null, pointer);
        return;
      }
      held.temporary?.remove();
      held.temporary = null;
      held.target = target;
      for (const t of held.visible) t.node.dataset.trace = t === target ? 'target' : 'available';
      // The track samples tick marks, never comparison records. Give an
      // unsampled selection one temporary anchor at its true position.
      if (target && !target.node) {
        held.temporary = trace.marker(target.index);
        held.temporary.dataset.trace = 'target';
        trace.track.appendChild(held.temporary);
      }
      carry.dataset.snapped = String(!!target);
      placeTrace(carry.parentNode, carry, target?.node || held.temporary, pointer);
      hint.hidden = false;
      const message = !target ? (held.source === host ? T.traceTimeDrop : T.traceSettingDrop)
        : held.source === host ? T.traceAt(target.record.time || target.record.date) : T.traceSetting;
      // Avoid re-announcing the same live region on every pointer pixel.
      if (hint.textContent !== message) hint.textContent = message;
    };
    const begin = (source, keyboard) => {
      end();
      const targets = destinations.get(source).flatMap(t => {
        const node = source === host ? stops.get(t.record) : parts.get(t.part);
        return node || (source === host && trace.track) ? [{ ...t, node }] : [];
      });
      if (!targets.length) return;
      held = { source, targets, visible: targets.filter(t => t.node) };
      if (trace.result) trace.result.hidden = true;
      const proof = source.proof;
      const sample = traceLabel(T, { role: proof.role, proof, name: source.label }, true);
      carry.dataset.source = proof.role;
      carry.appendChild(el('span', { class: 'egd-reader-trace-name' }, sample.label));
      if (sample.short) carry.appendChild(el('span', { class: 'egd-reader-trace-clock' }, '\n' + sample.short));
      carry.hidden = false;
      parts.get(source).dataset.trace = 'source';
      if (source === host) trace.slider.dataset.tracing = 'true';
      const nearest = source === host ? targets.reduce((a,b) =>
        Math.abs(b.index - now) < Math.abs(a.index - now) ? b : a) : targets[0];
      if (keyboard) indicate(nearest);
      return held;
    };
    const drop = target => {
      const source = held.source;
      end();
      if (!target || !pinIdentity(model, {record: frame, part: source}, target, T)) return;
      const anchorY = parts.get(source).getBoundingClientRect?.()?.top;
      dispatch({ pins: [{ frameKey: frame.key, partKey: source.itemKey },
        { frameKey: target.record.key, partKey: target.part.itemKey }],
        pinUndo: { action: 'pair', pins: [], anchorY }, traceInline: true, touched: true,
        traceTried: { ...tried, [source.proof.role]: true } }, 'trace-open');
    };
    const find = (x,y) => {
      if (held.source !== host) {
        const t = held.targets[0], r = t.node.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? t : null;
      }
      const r = trace.track.getBoundingClientRect();
      if (!r.width || Math.abs(y - (r.top + r.height / 2)) > Math.max(22, r.height / 2)) return null;
      const step = r.width / (times.length - 1);
      const index = Math.round((x - r.left) / step);
      if (Math.abs(x - r.left - index * step) > 22) return null;
      return held.targets.find(t => t.index === index);
    };
    const keydown = (e, source) => {
      if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.keyCode === 229) return false;
      // The standalone guide precedes the reader. Native Tab would cross
      // unrelated controls and cancel the lift before reaching it.
      if (e.key === 'Tab' && !e.shiftKey && !e.defaultPrevented && held && held.source === source &&
          guide && !guide.hidden && !guide.disabled) {
        e.preventDefault();
        e.stopPropagation();
        guide.focus({ preventScroll: true });
        return true;
      }
      const space = e.key === ' ' || e.key === 'Spacebar';
      const arrow = ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].indexOf(e.key);
      if (!(space && destinations.has(source)) && !(held && (e.key === 'Escape' || arrow >= 0))) return false;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') end();
      else if (space) {
        if (!e.repeat) held?.source === source ? drop(held.target) : begin(source, true);
      } else {
        const step = arrow % 2 ? 1 : -1;
        const slot = held.targets.indexOf(held.target);
        indicate(held.targets[Math.max(0, Math.min(held.targets.length - 1, slot + step))]);
      }
      return true;
    };
    const install = (part, node) => {
      if (!destinations.has(part)) return;
      const label = part === host ? T.traceClock : T.traceTypes;
      const handle = el('span', { class: 'egd-reader-trace-handle', 'aria-hidden': 'true',
        title: label + ' · ' + (part === host ? T.traceTimeDrop : T.traceSettingDrop),
        data: { testid: 'ontology-reader-trace-handle', source: part.proof.role,
          used: String(tried[part.proof.role]), keycue: T.traceKey } });
      handle.appendChild(el('span', { class: 'egd-reader-trace-cue',
        data: { testid: 'ontology-reader-trace-cue' } }, part === host ? T.traceEarlier : T.traceBeside));
      node.appendChild(handle);
      node.setAttribute('aria-keyshortcuts', 'Space');
      handle.addEventListener('click', e => {
        e.stopPropagation();
        if (held?.source === part) drop(held.target);
        else begin(part, true);
      });
      readerDrag(handle, e => ({ x:e.clientX, y:e.clientY, touch:e.pointerType === 'touch' }), (start, dx, dy) => {
        if (!start.session) start.session = begin(part, false);
        if (!held || held !== start.session) return;
        const x = start.x + dx, y = start.y + dy;
        indicate(find(x, y), { x, y, touch:start.touch });
      }, (start, cancelled, e) => {
        if (!held || held !== start.session) return;
        if (cancelled) end();
        else drop(find(e.clientX, e.clientY));
      });
    };
    // The guide outlives this panel. Listen only for the duration of a visit
    // and let the button's native activation return focus to the source.
    const guideKey = e => {
      if (e.key === 'Escape' && panel.isConnected !== false) keydown(e);
    };
    const detachGuide = () => {
      guide?.removeEventListener('focusout', leave);
      guide?.removeEventListener('keydown', guideKey);
    };
    const leave = ({ currentTarget, relatedTarget: next }) => {
      if (currentTarget === guide) detachGuide();
      if (!held || panel.contains?.(next) || (next && next === trace.slider)) return;
      if (guide && next === guide) {
        guide.addEventListener('focusout', leave);
        guide.addEventListener('keydown', guideKey);
      } else end();
    };
    const trace = { hint, carry, stops, install, keydown, end, leave, supports: p => destinations.has(p),
      select(record, part) {
        if (!held) return false;
        const target = held.targets.find(t => t.record === record && (part ? t.part === part : held.source === host));
        if (target) drop(target);
        else end();
        return !!target;
      } };
    panel.addEventListener('focusout', leave);
    return trace;
  }

  function renderReaderSection({ T, frame, chosen, atRoot, model, moveTo, state, motion, dispatch, button, activity, history, openHistory,
    tag, line, evidence, focusTargets, tray, over, pin, holds, pins, roles, timeBar, compare, pinNotice }) {
    const workspace = frame.presentation === 'workspace';
    const turn = frame.presentation === 'turn';
    const timeline = model.timeline;
    const hasDial = timeline.length > 1 && timeline.includes(frame);
    const pairKeys = workspace ? ['codex', 'antigravity'] : turn ? ['receipt', 'citation'] : [];
    const pair = pairKeys.map(key => roles.get(key));
    const canJoin = pair.length === 2 && pair.every(p => p?.proof?.verified)
      && pair[0].parentKey === pair[1].parentKey && (!turn || pair[0].parentKey === frame.root.itemKey);
    const joined = canJoin && state.joined;
    const approval = roles.get('approval'), activation = roles.get('activation');
    const listItem = roles.get('list');
    const checks = !!(workspace && listItem && approval && activation
      && [approval, activation].every(p => p.parentKey === listItem.itemKey
        && p.proof.engine === listItem.proof.engine && p.proof.at && p.proof.at === listItem.proof.at));
    const layered = checks && !joined && !!state.checkLayered;
    const result = () => {
      const a = approval.proof, b = activation.proof;
      if (![a, b].every(row => Number.isInteger(row.observedCount))) return T.checkUnable;
      if (a.observedCount === b.observedCount) return T.checkSame;
      return T.checkCounts(a.observedCount, b.observedCount);
    };
    const offsets = new Map(state.locations);
    const shifted = offsets.size > 0;
    const active = roles.get(chosen?.proof?.role) || (workspace ? roles.get('list') : null) || chosen;
    const pieceKey = p => 'part:' + p.itemKey;
    const reset = () => dispatch({ locations: [], joined: false, checkLayered: false, partKey: null }, 'position');
    const match = () => dispatch({ joined: !joined, checkLayered: false, locations: [], touched: true, partKey: null }, 'match');
    const overlayChecks = (on, selected) => {
      const aligned = new Map(offsets);
      // The snapshot owns the two measurements. Overlap changes only their placement.
      const xy = offsets.get(listItem.itemKey);
      for (const p of [approval, activation]) {
        if (xy) aligned.set(p.itemKey, xy);
        else aligned.delete(p.itemKey);
      }
      dispatch({ locations: [...aligned], checkLayered: on, joined: false, touched: true,
        motion: on ? 'layer' : '', partKey: selected.itemKey }, pieceKey(selected));
    };
    const partName = p => p.proof?.role === 'approval' ? T.sessionSetting(p.proof.engine, T.admission) : p.label;
    const detail = (p) => {
      const proof = p?.proof;
      if (!proof) return frame.scope || frame.preview || frame.status;
      if (proof.role === 'list' && proof.state === 'no') return T.recordedElse;
      const result = proof.role === 'approval' ? T.admission + ' ' + T.outcome[proof.state] : proof.result;
      return [result, proof.clock].filter(Boolean).join(' · ');
    };
    const count = p => Number.isInteger(p.proof.observedCount)
      ? T.readCount(p.proof.observedCount, p.proof.expectedCount) : '';
    const label = p => {
      const proof = p.proof;
      switch (proof.role) {
        case 'codex': case 'antigravity': return [proof.engine, proof.verified ? T.hookRegistered : proof.result];
        case 'approval': return [T.admission, count(p)];
        case 'activation': return [T.active, count(p)];
        case 'list': return [T.listMark(proof.engine), count(p) || proof.result];
        case 'receipt': return [T.receiptLabel, proof.clock.split(' ').pop()];
        case 'citation': return [T.citationLabel, proof.clock.split(' ').pop()];
        case 'host': return [p.label, T.layer.physical];
        case 'os': return [p.label, T.layer.virtual];
        default: return [p.label, proof.result];
      }
    };
    const header = tag('scope', atRoot ? frame.scope || frame.preview || T.inventory : partName(active));
    const caption = tag('fact', atRoot && workspace ? (roles.has('list') ? T.hookStageOnly :
      roles.has('os') ? T.manifestScope : T.versionOnly) : detail(active));
    if (joined && atRoot && workspace) {
      header.textContent = T.pairTitle(...pair.map(p => p.proof.engine));
      caption.textContent = T.sameLayer;
    }
    const status = el('div', { class: 'egd-cut-status', role: 'status', tabindex: '-1',
      data: { testid: 'ontology-reader-position', readerKey: 'position' } }, header, caption);
    focusTargets.set('position', status);
    const panel = el('div', { class: 'egd-reader-table egd-reader-cutaway',
      role: 'group', 'aria-label': T.diagram, data: {
        testid: 'ontology-reader-table', shape: workspace ? 'layers' : frame.presentation,
        slice: frame.slice, presentation: frame.presentation, dial: String(hasDial),
        joined: String(joined), shifted: String(shifted), carry: 'false', compare: '', preview: 'false',
        checks: String(checks), layered: String(layered), checkSnap: 'false', motion,
      } });
    const plane = el('div', { class: 'egd-cut-field', data: { testid: 'ontology-reader-field',
      listed: String(roles.has('list')), hint: String(workspace && roles.has('list') && !state.touched && !joined) } });
    const parts = new Map();
    const trace = workspace && !joined && !layered && (!pins.length || state.traceInline) && !state.folderOpen && !state.historyVisit
      ? traceHandles({ T, frame, model, roles, parts, panel, dispatch, tried: state.traceTried,
        guide: focusTargets.get('trace-guide') }) : null;
    const connector = svgEl('svg', { class: 'egd-cut-links', 'aria-hidden': 'true', width: '100%', height: '100%' });
    const ties = [];
    const captionFor = (group, name) => {
      const p = group.get(name), parent = frame.byKey.get(p?.parentKey);
      return parent && parent !== frame.root ? T.within(parent.label) : T.layer[p?.layer] || '';
    };
    const within = (p, parent) => {
      for (let item = p; item; item = frame.byKey.get(item.parentKey)) if (item === parent) return true;
      return false;
    };
    const box = n => n?.getBoundingClientRect?.();
    const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
    const draw = () => {
      const rect = box(plane);
      if (!rect?.width || !rect.height) return;
      for (const { parent, child, path, text } of ties) {
        const a = box(parent), b = box(child);
        if (!a || !b) continue;
        const tx = b.left - rect.left + b.width / 2, ty = b.top - rect.top + b.height / 2;
        // A child meets the nearest point on its parent. A line from the centre
        // of the OS can appear to connect two unrelated settings above it.
        const x = clamp(tx, a.left - rect.left + 4, a.right - rect.left - 4);
        const y = clamp(ty, a.top - rect.top + 4, a.bottom - rect.top - 4);
        const gap = Math.hypot(Math.max(0, Math.abs(x-tx) - b.width/2), Math.max(0, Math.abs(y-ty) - b.height/2));
        const separated = gap > 12 && (shifted || panel.dataset.carry === 'true');
        path.setAttribute('d', separated ? 'M' + x + ' ' + y + ' Q' + x + ' ' + ty + ' ' + tx + ' ' + ty : '');
        text.setAttribute('x', String((x + tx) / 2));
        text.setAttribute('y', String((y + ty) / 2));
        text.setAttribute('opacity', separated && gap >= 64 ? '1' : '0');
      }
    };
    const layout = (node, xy) => {
      node.style.setProperty?.('--dx', (xy?.[0] || 0) + '%');
      node.style.setProperty?.('--dy', (xy?.[1] || 0) + '%');
    };
    const groupFor = p => [...parts.keys()].filter(q => within(q, p));
    const startMove = p => {
      const rect = box(plane);
      if (!rect?.width || !rect.height) return null;
      const moving = groupFor(p);
      const bounds = moving.map(q => box(parts.get(q)));
      const other = canJoin && pair.includes(p) ? pair.find(q => q !== p) : null;
      return { rect, moving, minX: rect.left - Math.min(...bounds.map(b => b.left)) + 3,
        maxX: rect.right - Math.max(...bounds.map(b => b.right)) - 3,
        minY: rect.top - Math.min(...bounds.map(b => b.top)) + 3,
        maxY: rect.bottom - Math.max(...bounds.map(b => b.bottom)) - 3,
        p, other, next: new Map(offsets), hovered: false, snap: false, checkSnap: false };
    };
    const moveGroup = (base, dx, dy) => {
      if (!base) return;
      const { moving, rect, p, other } = base;
      const x = 100 * clamp(dx, base.minX, base.maxX) / rect.width;
      const y = 100 * clamp(dy, base.minY, base.maxY) / rect.height;
      for (const q of moving) {
        const initial = offsets.get(q.itemKey) || [0, 0];
        const xy = [initial[0] + x, initial[1] + y];
        base.next.set(q.itemKey, xy);
        layout(parts.get(q), xy);
      }
      if (checks && (p === activation || p === approval)) {
        const a = box(parts.get(activation)), b = box(parts.get(approval));
        const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        base.checkSnap = xOverlap * yOverlap > .5 * Math.min(a.width * a.height, b.width * b.height);
      }
      if (other) {
        const a = box(parts.get(p)), b = box(parts.get(other));
        base.snap = Math.max(a.left - b.right, b.left - a.right) <= Math.min(28, rect.width * .08)
          && Math.max(a.top - b.bottom, b.top - a.bottom) < 0 && Math.abs(dx) > 6;
      }
    };
    const message = header.textContent, fact = caption.textContent, dropHint = tray.textContent;
    let carrying = null;
    const clearCarry = () => {
      carrying.origin.remove();
      carrying.base = null;
      carrying = null;
      panel.dataset.carry = 'false';
      panel.dataset.snap = 'false';
      panel.dataset.checkSnap = 'false';
      tray.dataset.over = 'false';
      tray.textContent = dropHint;
      for (const [q, n] of parts) {
        delete n.dataset.group;
        delete n.dataset.held;
        layout(n, offsets.get(q.itemKey));
      }
      header.textContent = message;
      caption.textContent = fact;
      draw();
    };
    function makePiece(p, record = frame) {
      const { role, clock, verified } = p.proof;
      const [name, extra] = label(p);
      const stateTag = p.proof.state === 'no' ? 'absent' : verified ? 'yes' : 'unsure';
      // Compare the occurrence and its own frame at the dial's displayed precision.
      // The counted approval and activation chips share their parent listing's single check.
      const parent = record.byKey.get(p.parentKey)?.proof;
      const sameListing = (role === 'approval' || role === 'activation') && parent?.role === 'list'
        && parent.verified && parent.at === p.proof.at && Number.isInteger(p.proof.observedCount);
      const showClock = record.presentation === 'workspace' && verified && clock && record.time && clock !== record.time && !sameListing;
      const content = [line('piece-face', tag('piece-name', name),
        ...(extra ? [tag('piece-meta', extra)] : []),
        ...(showClock ? [tag('piece-clock', T.pieceCheckedAt(clock, record.time))] : []))].filter(Boolean);
      const attrs = { class: 'egd-reader-part egd-cut-piece', data: { role, layer: p.layer, observed: stateTag } };
      if (record !== frame) return el('span', attrs, ...content);
      const key = pieceKey(p);
      const overlay = checks && p === activation;
      const pick = () => {
        if (trace?.select(frame, p)) return;
        if (overlay) overlayChecks(!layered, p);
        else dispatch({ partKey: p === chosen && !atRoot ? null : p.itemKey, checkLayered: false }, key);
      };
      const node = button('part', key, pick, {
        ...attrs, data: { ...attrs.data, testid: 'ontology-reader-part', readerKey: key },
        'aria-label': [partName(p), count(p), detail(p), captionFor(roles, role),
          trace?.supports(p) && (role === 'host' ? T.traceClock : T.traceTypes), trace?.supports(p) && T.traceLift,
          overlay && (layered ? T.checkUnstack : T.checkStack)].filter(Boolean).join(' · '),
        ...(overlay ? { 'aria-expanded': String(layered) } : {}),
        title: [partName(p), detail(p)].filter(Boolean).join(' · '), 'aria-pressed': String(p === chosen),
      }, ...content);
      parts.set(p, node);
      trace?.install(p, node);
      layout(node, offsets.get(p.itemKey));
      const commit = base => {
        if (base.pin) pin(p);
        else if (base.checkSnap) overlayChecks(true, p);
        else {
          const apart = layered && (p === activation || p === approval);
          if (apart && !base.snap) {
            // CSS changes the activation chip's anchor when separating. Read
            // both anchors at the same zoom so the chip stays under the hand.
            const chip = parts.get(activation);
            const before = box(chip);
            panel.dataset.layered = 'false';
            const after = box(chip);
            const [x, y] = base.next.get(activation.itemKey) || [0, 0];
            base.next.set(activation.itemKey, [x + 100 * (before.left - after.left) / base.rect.width,
              y + 100 * (before.top - after.top) / base.rect.height]);
          }
          dispatch({ locations: base.snap ? [] : [...base.next], partKey: base.snap ? null : p.itemKey,
            joined: Boolean(base.snap), checkLayered: layered && !base.snap && !apart, touched: true }, key);
        }
      };
      node.addEventListener('keydown', e => {
        if (!carrying && trace?.keydown(e, p)) return;
        if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        const step = e.shiftKey ? 30 : 12;
        const directions = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (!Object.hasOwn(directions, e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const base = startMove(p);
        if (!base) return;
        moveGroup(base, ...directions[e.key]);
        commit(base);
      });
      const canPin = !holds(p) && pins.length < 2;
      readerDrag(node, e => ({ base: startMove(p), x: e.clientX, y: e.clientY }), (start, dx, dy) => {
        const { base } = start;
        if (!base || (carrying && carrying !== start)) return;
        if (!carrying) {
          trace?.end();
          // Reuse the role's responsive geometry without copying a button or its content.
          carrying = start;
          start.origin = el('span', { class: 'egd-cut-piece egd-cut-origin', 'aria-hidden': 'true',
            data: { role, testid: 'ontology-reader-drag-origin' } });
          layout(start.origin, offsets.get(p.itemKey));
          plane.appendChild(start.origin);
          if (holds(p)) tray.textContent = T.holding;
          panel.dataset.carry = 'true';
          node.dataset.held = 'true';
          for (const [q, n] of parts) n.dataset.group = String(base.moving.includes(q));
          header.textContent = partName(p);
        }
        moveGroup(base, dx, dy);
        const onTray = over(start.x + dx, start.y + dy);
        tray.dataset.over = String(Boolean(canPin && onTray));
        panel.dataset.snap = String(Boolean(base.snap && !onTray));
        panel.dataset.checkSnap = String(Boolean(base.checkSnap && !onTray));
        const hint = onTray ? tray.textContent : base.checkSnap ? T.checkStack : base.snap ? T.compareTouch : captionFor(roles, role);
        if (caption.textContent !== hint) caption.textContent = hint;
        draw();
      }, (start, cancel, e) => {
        if (carrying !== start) return;
        const { base, x, y } = start;
        // The release can cross the tray edge after the final move event.
        const onTray = !cancel && over(e.clientX, e.clientY);
        if (!cancel && !onTray) moveGroup(base, e.clientX - x, e.clientY - y);
        clearCarry();
        if (cancel || (onTray && !canPin)) return;
        base.pin = onTray;
        commit(base);
      });
      return node;
    }

    plane.appendChild(connector);
    for (const p of roles.values()) plane.appendChild(makePiece(p));
    if (workspace && roles.has('host') && roles.has('os')) plane.dataset.layered = 'true';
    let empty;
    if (checks && !joined) {
      if (layered) plane.appendChild(el('div', { class: 'egd-reader-check-result', role: 'status',
        data: { testid: 'ontology-reader-check-result' } }, result()));
      else plane.appendChild(tag('check-hint', state.touched ? T.checkOnly : T.checkHint));
      if (!roles.has('receipt') && !roles.has('citation') && !roles.has('event')) {
        empty = line('check-empty', tag('check-what', T.checkEmpty), tag('check-why', T.checkAbsent));
        plane.appendChild(empty);
      }
    } else if (workspace && roles.has('list') && !state.touched && !joined) plane.appendChild(tag('grab-hint', T.pull));
    if (turn && canJoin && !joined) plane.appendChild(tag('join-hint', T.quoteGesture));
    for (const [p, node] of parts) {
      const parent = parts.get(frame.byKey.get(p.parentKey));
      if (!parent) continue;
      const path = svgEl('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' });
      const text = svgEl('text', { 'text-anchor': 'middle', fill: 'currentColor', opacity: '0' }, p.relation);
      connector.appendChild(path);
      connector.appendChild(text);
      ties.push({ parent, child: node, path, text });
    }
    if (joined) {
      const lines = [];
      if (workspace) {
        if (pair.every(p => p.proof?.settings)) lines.push(T.bothDeclared);
        const os = roles.get('os');
        if (os && pair.every(p => p.parentKey === os.itemKey)) lines.push(T.bothInside(os.label));
        const list = roles.get('list');
        if (list && list.proof.engine === pair[0].proof.engine && list.parentKey === pair[0].parentKey) {
          const verified = [list, ...list.children].filter(p => p.proof?.verified && p.proof.engine === list.proof.engine);
          if (verified.length) {
            const stages = verified.map(p => p === list ? T.listed : label(p)[0]).join(' · ');
            lines.push(T.onlyHere(list.proof.engine, stages));
            lines.push(T.unseenHere(pair[1].proof.engine));
            plane.appendChild(el('div', { class: 'egd-cut-unseen', data: { testid: 'ontology-reader-unseen' },
              'aria-hidden': 'true' }, tag('piece-name', stages), tag('piece-meta', T.noStages)));
          }
        }
      } else {
        lines.push(...pair.map(p => [label(p)[0], p.proof.clock].join(' · ')));
      }
      plane.appendChild(el('div', { class: 'egd-cut-seam', data: { testid: 'ontology-reader-joint' }, role: 'status' },
        tag('piece-name', workspace ? T.tagConcept : T.titleTurn), ...lines.map(s => tag('piece-meta', s))));
    }
    const win = panel.ownerDocument?.defaultView;
    if (win?.ResizeObserver && ties.length) {
      const observer = new win.ResizeObserver(() => {
        if (!plane.isConnected) observer.disconnect();
        else draw();
      });
      observer.observe(plane);
      plane.addEventListener('transitionend', draw);
    }
    panel.appendChild(plane);
    panel.appendChild(tray);
    if (trace) panel.appendChild(trace.hint);
    panel.appendChild(line('rail', status,
      ...(shifted && !joined ? [button('reset', 'reset', reset, {}, T.putBack)] : []),
      ...(canJoin ? [button('match', 'match', match, { 'aria-pressed': String(joined) }, joined ? T.finishMatch : T.match)] : []),
      ...(active?.proof && (chosen !== frame.root || roles.size === 1) ? [
        button('keep', 'keep', () => pin(active), { disabled: holds(active) || pins.length === 2,
          'aria-pressed': String(holds(active)), 'aria-label': T.put(partName(active)) }, holds(active) ? T.holding : T.pinAt),
      ] : []), evidence(frame, chosen)));
    const destinations = !layered && history ? {} : null;
    let dial;
    if (hasDial) {
      let sample, temporary;
      const preview = (next, gap) => {
        panel.dataset.between = String(gap);
        if (sample === next) return;
        sample = next;
        temporary?.remove();
        panel.dataset.preview = String(next !== frame);
        if (next === frame) return;
        const nextParts = sectionParts(next);
        temporary = el('div', { class: 'egd-cut-field egd-cut-preview', 'aria-hidden': 'true',
          data: { testid: 'ontology-reader-temporary', slice: next.slice, listed: String(!!nextParts?.has('list')) } },
          ...(nextParts ? [...nextParts.values()].map(p => makePiece(p, next)) : [tag('scope', next.status)]));
        panel.appendChild(temporary);
      };
      dial = readerTimeDial({ T, frames: timeline, frame, tag, preview, state, focusTargets, section: true, pins, destinations, trace,
        commit: next => moveTo(next, 'dial') });
      dial.setAttribute('title', T.timeShift);
      if (!destinations) panel.appendChild(dial);
      else panel.dataset.dial = 'false';
    }
    // Preserve keyboard destinations for the per-slice controls in text mode.
    timeBar.hidden = true;
    panel.appendChild(timeBar);
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && trace?.end()) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || !(carrying || joined || layered || shifted || !atRoot)) return;
      e.stopPropagation();
      e.preventDefault();
      if (carrying) clearCarry();
      else if (layered && state.folderOpen) dispatch({ folderOpen: !!(state.slipKey || state.receiptWarning) }, 'folder');
      else if (layered) overlayChecks(false, activation);
      else reset();
    });
    const folder = layered && activity ? activityFolder({ T, summary: activity, button, tag, line, dispatch, state,
      targets: [parts.get(approval), parts.get(activation), status], empty, engine: listItem.proof.engine }) : null;
    const rail = destinations ? historyRail({ T, history, state, dispatch, button, tag, line, open: openHistory,
      model, frame, dial, destinations }) : null;
    const comparison = compare(state.traceInline);
    const inline = comparison?.dataset?.testid === 'ontology-reader-trace-result';
    const spread = line('spread', panel, rail, folder, comparison, inline ? null : pinNotice());
    if (trace) spread.appendChild(trace.carry);
    if (inline) {
      const target = pins[1];
      const anchor = target.record === frame ? parts.get(target.part)
        : dial?.querySelector?.('.egd-reader-stop[data-slot="' + timeline.indexOf(target.record) + '"]');
      if (trace) trace.result = comparison;
      const source = parts.get(pins[0].part);
      if (source) source.dataset.tracePaired = 'origin';
      if (anchor) {
        anchor.dataset.tracePaired = 'destination';
        focusTargets.set('trace-placement', { spread, anchor, result: comparison,
          place: () => placeTrace(spread, comparison, anchor) });
      }
    }
    if (rail) spread.dataset.chronology = 'true';
    return spread;
  }

  // A count alone cannot identify a part. Reconnect only the verified
  // pairs from the visible projection, in the local keys of this copy.
  function planParts(frame, observed, report) {
    const rows = Object.getOwnPropertyDescriptor(frame, 'planPairs')?.value;
    if (!Array.isArray(rows) || !rows.length || rows.length !== report.matched) return;
    const peers = new Map(), used = new Set(), links = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Reflect.ownKeys(row).length !== 2) return;
      const a = frame.byKey.get(Object.getOwnPropertyDescriptor(row, 'planned')?.value);
      const b = observed.byKey.get(Object.getOwnPropertyDescriptor(row, 'observed')?.value);
      if (!frame.parts.includes(a) || !observed.parts.includes(b) || peers.has(a) || used.has(b) ||
          !a.conceptId || a.conceptId !== b.conceptId || a.layer !== b.layer ||
          a.proof.aspect !== b.proof.aspect || a.proof.version !== b.proof.version ||
          Date.parse(b.proof.at) <= frame.at || b.proof.at !== new Date(b.proof.at).toISOString()) return;
      peers.set(a, b);
      used.add(b);
    }
    for (const [a, b] of peers) {
      const parent = frame.byKey.get(a.parentKey);
      if ((parent === frame.root ? observed.root : peers.get(parent)) !== observed.byKey.get(b.parentKey)) return;
      const kinds = new Set();
      for (const edge of a.links) {
        if (!['runs_on', 'implemented_by'].includes(edge.kind)) continue;
        const target = frame.byKey.get(edge.key);
        if (!target || a.layer !== 'virtual' || target.layer !== 'physical') return;
        const token = edge.kind + ':' + edge.key;
        if (kinds.has(token)) return;
        kinds.add(token);
        const end = peers.get(target);
        if (end && b.links.some(e => e.kind === edge.kind && e.key === end.itemKey)) {
          links.push({ from: a, to: target, kind: edge.kind });
        }
      }
    }
    if (links.length === report.relationsMatched) return { peers, links };
  }

  // A comparison belongs to one visible topic. Its historical basis and
  // the locations index can both refer to other records. Neither is a peer.
  function readerPlanPair(T, model, frame, subjectId) {
    if (frame.slice !== 'future' || !frame.planned || !frame.readerOnly || !Array.isArray(model.timeline)) return;
    const plans = model.timeline.filter(f => f.slice === 'future');
    const observations = model.timeline.filter(f => f.slice === 'present');
    if (!plans.includes(frame) || !observations.length) return;
    const report = Object.getOwnPropertyDescriptor(frame, 'planComparison')?.value;
    if (!report && plans.length === 1 && observations.length === 1) return;
    const visible = f => {
      const planned = f.slice === 'future';
      if (f.readerOnly !== true || f.composite !== true || f.cancelled || f.partial || f.example || f.unverified || f.hidden ||
          f.entry?.hidden || f.entry?.deferred || f.entry?.superseded || f.entry?.retracted || f.planned !== planned ||
          f.status !== (planned ? T.plan : T.observed) || (f.subjectId != null && f.subjectId !== subjectId) ||
          typeof f.key !== 'string' || (f.key.startsWith('snapshot:') && !f.key.startsWith('snapshot:' + subjectId + '@')) ||
          !f.root?.conceptId || f.root.hidden || f.root.itemKey !== f.key || f.byKey?.get(f.key) !== f.root || model.byKey.get(f.key) !== f ||
          !Number.isSafeInteger(f.at) || !/^\d{4}\.\d\d\.\d\d \d\d:\d\d$/.test(f.time) ||
          !Array.isArray(f.parts) || !f.parts.length || f.parts.length > 24 || f.parts.length + 1 !== f.byKey.size) return false;
      let latest = -Infinity;
      for (const part of f.parts) {
        const p = part.proof;
        if (part.hidden || !Array.isArray(part.links) || f.byKey.get(part.itemKey) !== part || !f.byKey.get(part.parentKey)?.children?.includes(part) ||
            !p || p.hidden || p.state !== 'yes' || p.wasPlan !== planned || p.verified !== (!planned) ||
            p.stale !== false || p.simulation !== false || typeof p.at !== 'string') return false;
        latest = Math.max(latest, Date.parse(p.at));
      }
      return latest === f.at;
    };
    if (![...plans, ...observations].every(f => visible(f) && f.root.conceptId === frame.root.conceptId &&
        f.root.layer === frame.root.layer)) return;
    if (plans.length !== 1 || observations.length !== 1) return { ambiguous: true };
    const observed = observations[0];
    const sole = f => {
      const column = model.columns.find(c => c.slice === f.slice);
      return column?.frames.length === 1 && column.frames[0] === f;
    };
    if (!sole(frame) || !sole(observed) || observed.at <= frame.at) return;
    const keys = ['observedAt', 'matched', 'total', 'relationsMatched', 'relationsTotal'];
    if (!report || typeof report !== 'object' || Reflect.ownKeys(report).length !== keys.length ||
        !keys.every(k => Object.getOwnPropertyDescriptor(report, k)?.value !== undefined)) return;
    const { observedAt, matched, total, relationsMatched, relationsTotal } = report;
    const links = f => f.parts.reduce((n, p) => n + p.links.filter(link =>
      (link.kind === 'runs_on' || link.kind === 'implemented_by') && f.byKey.has(link.key)).length, 0);
    if (typeof observedAt !== 'string' || Date.parse(observedAt) !== observed.at ||
        new Date(observed.at).toISOString() !== observedAt ||
        ![matched, total, relationsMatched, relationsTotal].every(n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0)) ||
        total !== frame.parts.length || matched > Math.min(total, observed.parts.length) ||
        relationsTotal !== links(frame) || relationsTotal > 24 ||
        relationsMatched > Math.min(relationsTotal, links(observed), matched * matched / 2)) return;
    return { observed, matched, relationsMatched, details: planParts(frame, observed, report) };
  }

  function readerPlanOverlay({ T, model, frame, plan, atRoot, table, state, button, tag, isCurrent, marks, evidence, paired }) {
    const pair = paired || readerPlanPair(T, model, frame, state.subjectId);
    if (!pair) return;
    const summary = el('div', { class: 'egd-reader-plan-summary',
      data: { testid: 'ontology-reader-plan-summary', state: 'ambiguous' } });
    if (pair.ambiguous) {
      summary.textContent = '견줄 계획과 실측이 하나씩 정해지지 않았어요';
      return { summary };
    }
    const { observed, matched, relationsMatched, details } = pair;
    const scene = readerScenePlan(observed, observed.root);
    // The lower drawing is a registration of the matched positions on the
    // plan, not a rearrangement of either saved scene. Counts get no marks.
    const keyed = details && [...marks.keys()].some(part => details.peers.has(part));
    const shell = keyed && details.peers.get(plan.host) === scene.host && scene.host &&
      atRoot && !plan.multipleHosts && !scene.multipleHosts;
    let legend;
    if (keyed) {
      table.dataset.planParts = 'true';
      if (shell && plan.layers.size === 2 && marks.size === 3 &&
          plan.marks.filter(m => m.role === 'object').length === 2) table.dataset.planDesk = 'true';

    }
    // An indexed match is the only reason to draw a second contour.
    const underlay = svgEl('svg', { viewBox: '0 0 800 540', class: 'egd-reader-plan-underlay',
      'aria-hidden': 'true', focusable: 'false', 'pointer-events': 'none', inert: '',
      data: { testid: 'ontology-reader-plan-underlay' } });
    const guide = keyed && svgEl('svg', { viewBox: '0 0 800 540', class: 'egd-reader-plan-guide',
      'aria-hidden': 'true', focusable: 'false', 'pointer-events': 'none', inert: '' });
    const traces = new Map(), paths = [];
    if (keyed) {
      for (const [part, { spot }] of marks) {
        if (!details.peers.has(part)) continue;
        const { x, y, role } = spot;
        const path = layerPath(spot);
        const measured = name => svgEl('g', { class: 'egd-reader-plan-' + name, data: { planRole: role },
          transform: 'translate(' + x + ' ' + (y + 24) + ')' },
          ...contactShadow(path, 9),
          svgEl('path', { d: path, class: 'egd-reader-measure-edge', transform: 'translate(0 9)' }),
          svgEl('path', { d: path, class: 'egd-reader-measure-face' }));
        guide.appendChild(measured('imprint'));
        const g = measured('anchor');
        traces.set(part, g);
        underlay.appendChild(g);
      }
      for (const { from, to } of details.links) {
        if (!marks.has(from) || !marks.has(to)) continue;
        const a = marks.get(from).spot, b = marks.get(to).spot;
        // Indicate the shared contact, not a line through both labels.
        const left = Math.max(a.x - a.w / 2, b.x - b.w / 2) + 24;
        const right = Math.min(a.x + a.w / 2, b.x + b.w / 2) - 24;
        const touchY = 24 + (a.y + b.y + Math.sign(b.y - a.y) * (a.h - b.h) / 2) / 2;
        const segment = right > left ? 'M' + left + ' ' + touchY + 'H' + right
          : 'M' + ((a.x + b.x) / 2) + ' ' + (touchY - 10) + 'v20';
        const path = svgEl('path', { class: 'egd-reader-plan-link', fill: 'none', d: segment });
        path.style.display = 'none';
        underlay.appendChild(path);
        paths.push({ from, to, path });
      }
    }
    const count = tag('plan-count', '');
    const time = tag('plan-time', '');
    const note = tag('plan-note', '');
    const live = el('span', { class: 'egd-reader-plan-live', role: 'status', 'aria-atomic': 'true' });
    count.setAttribute('aria-hidden', 'true');
    time.setAttribute('aria-hidden', 'true');
    for (const child of [count, time, note, live]) summary.appendChild(child);
    // The normal stamp has minute precision. Preserve the capture's local
    // clock, adding seconds only when two different instants look identical.
    const sameMinute = frame.time === observed.time;
    const stamp = f => f.time + (sameMinute ? new Date(f.at).toISOString().slice(16, 23) : '');
    const when = stamp(observed);
    if (keyed) {
      const short = when.startsWith(frame.time.slice(0, 11)) ? when.slice(11) : when;
      legend = tag('plan-key', '실측 · ' + short);
      legend.title = when;
    }
    const result = '실측 기록과 같은 부품 ' + matched + '개, 같은 관계 ' + relationsMatched + '개';
    const announcement = '실측에 포갬. ' + result + '. 실측 시각 ' + when;
    const caption = tag('plan-caption', '포개기');
    let active = false, held = null, suspended = false, clickId;
    let ticket, picked, detail, previous;
    const controls = new Map();
    const clear = () => {
      if (!picked) return;
      const { node, pressed, seat } = marks.get(picked);
      // Only the ticket follows focus. A checked match stays seated until
      // the sheets are separated, so both outcomes can be compared.
      if (seat?.dataset.planSeat === 'unknown') delete seat.dataset.planSeat;
      if (node.dataset.seated === 'unknown') delete node.dataset.seated;
      node.setAttribute('aria-pressed', pressed);
      delete node.dataset.planPicked;
      if (traces.has(picked)) delete traces.get(picked).dataset.planPicked;
      for (const { path } of paths) {
        path.style.display = 'none';
        delete path.dataset.planPicked;
      }
      detail.remove();
      for (const [child, hidden] of previous) child.hidden = hidden;
      picked = null;
      live.textContent = announcement;
    };
    const inspect = part => {
      if (!keyed || !ticket || !available() || !active || held || !marks.has(part)) return false;
      const again = picked === part;
      clear();
      if (again) return true;
      picked = part;
      const { node, name, seat } = marks.get(part);
      // A pointer activation does not focus buttons on every platform.
      // Keep the next Escape/Enter in the scene that owns this selection.
      if (node.ownerDocument?.activeElement !== node) node.focus?.({ preventScroll: true });
      const peer = details.peers.get(part);
      node.dataset.seated = peer ? 'yes' : 'unknown';
      if (seat) seat.dataset.planSeat = node.dataset.seated;
      const finding = peer ? '실측 기록과 일치해요' : '실측과 일치하는지 확인되지 않았어요';
      node.dataset.planPicked = 'true';
      node.setAttribute('aria-pressed', 'true');
      previous = Array.from(ticket.children, child => [child, child.hidden]);
      for (const [child] of previous) child.hidden = true;
      detail = el('div', { class: 'egd-reader-plan-detail',
        data: { testid: 'ontology-reader-plan-detail', match: peer ? 'yes' : 'unknown' } },
        tag('plan-name', name), tag('plan-finding', finding));
      if (peer) {
        traces.get(part).dataset.planPicked = 'true';
        const relations = new Set();
        for (const link of details.links) {
          if (part === link.from || part === link.to) relations.add(T.link[link.kind]);
        }
        for (const { from, to, path } of paths) if (part === from || part === to) {
          path.style.display = '';
          path.dataset.planPicked = 'true';
        }
        const p = peer.proof;
        const clock = sameMinute && p.clock && /^\d{4}\.\d\d\.\d\d \d\d:\d\d$/.test(p.clock)
          ? p.clock + p.at.slice(16, 23) : p.clock || p.at;
        const text = [clock + ' 실측', ...relations].join(' · ');
        detail.appendChild(tag('plan-proof', text));
        if (!controls.has(peer)) controls.set(peer, evidence(observed, peer));
        detail.appendChild(controls.get(peer));
      }
      ticket.appendChild(detail);
      live.textContent = Array.from(detail.children, child => child.textContent).join('. ');
      return true;
    };
    const available = () => !suspended && handle.isConnected !== false && isCurrent();
    const show = dragging => {
      const mode = suspended ? 'off' : dragging ? 'drag' : active ? 'on' : 'off';
      const hidden = mode === 'off';
      if (legend) legend.hidden = suspended;
      if (guide) {
        guide.toggleAttribute?.('hidden', !hidden || suspended);
        guide.style.display = hidden && !suspended ? '' : 'none';
      }
      if (table.dataset.planOverlay === mode) return;
      if (hidden) clear();
      if (keyed) for (const [part, { node, seat }] of marks) {
        const proven = details.peers.has(part);
        // Registered surfaces coincide as soon as the user joins the
        // sheets. Opening a finding remains a separate, per-part action.
        if (mode === 'on' && proven) {
          node.dataset.registered = 'yes';
          if (seat) seat.dataset.registered = 'yes';
        } else {
          delete node.dataset.registered;
          if (seat) delete seat.dataset.registered;
        }
        if (hidden) {
          delete node.dataset.planMatch;
          delete node.dataset.seated;
          if (seat) delete seat.dataset.planSeat;
        }
        else node.dataset.planMatch = proven ? 'yes' : 'unknown';
      }
      table.dataset.planOverlay = summary.dataset.state = mode;
      handle.setAttribute('aria-pressed', String(active));
      caption.textContent = active ? '떼기' : '포개기';
      handle.setAttribute('title', active ? '떼기' : '실측에 포개기');
      underlay.hidden = summary.hidden = hidden;
      underlay.toggleAttribute?.('hidden', hidden);
      underlay.style.display = hidden ? 'none' : '';
      count.textContent = hidden ? '' : matched ? '계획한 ' + frame.parts.length + '개 중 ' + result : '같은 부품과 관계를 찾지 못했어요';
      time.textContent = hidden ? '' : ' · ' + when + ' 실측 · ' + stamp(frame) + ' 계획';
      note.textContent = hidden ? '' : '기기의 동일성이나 실제 실행 여부는 이 비교로 알 수 없어요.';
      // Expose the status region before updating it. A preview or a detached
      // card must never announce a comparison on the next animation frame.
      if (mode !== 'on') {
        live.textContent = '';
        return;
      }
      const announce = () => {
        if (available() && summary.dataset.state === 'on' && !live.textContent) live.textContent = announcement;
      };
      const view = table.ownerDocument?.defaultView;
      if (view?.requestAnimationFrame) view.requestAnimationFrame(announce);
      else announce();
    };
    const toggle = () => {
      if (held || !available()) return;
      active = !active;
      show(false);
      handle.focus?.({ preventScroll: true });
    };
    const handle = button('plan-handle', 'plan-handle', toggle, {
      'aria-label': '실측에 포개기', title: '실측에 포개기',
      onclick: e => {
        e.stopPropagation();
        // Only a completed tap authorizes a pointer click after a press.
        // Keyboard and assistive clicks must not clear a cancelled press.
        if (e.detail && clickId !== undefined) {
          if (clickId === null || (e.pointerId != null && e.pointerId !== clickId)) {
            e.preventDefault();
            return;
          }
          clickId = null;
        }
        if (!e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey) toggle();
      },
    }, ...Array.from({ length: 6 }, () => tag('plan-dot', '')), caption);
    // Keep one owner for this press. Escape or a time preview can interrupt
    // it without a final pointerup, so the next press must not wait for one.
    const doc = handle.ownerDocument;
    // Slide the complete intent sheet in rendered CSS pixels. The SVG and
    // all its hit targets share the same offset, even on a zoomed card.
    const travel = 48;
    const distance = dx => Math.max(0, Math.min(travel, (active ? 0 : travel) - dx));
    const position = dx => table.style.setProperty('--plan-slide', distance(dx) + 'px');
    const listen = () => {
      doc?.addEventListener?.('visibilitychange', cancel);
      doc?.addEventListener?.('lostpointercapture', lost);
      doc?.defaultView?.addEventListener?.('blur', cancel);
      doc?.defaultView?.addEventListener?.('pagehide', cancel);
    };
    const release = () => {
      const press = held;
      held = null;
      table.style.setProperty('--plan-slide', '');
      doc?.removeEventListener?.('visibilitychange', cancel);
      doc?.removeEventListener?.('lostpointercapture', lost);
      doc?.defaultView?.removeEventListener?.('blur', cancel);
      doc?.defaultView?.removeEventListener?.('pagehide', cancel);
      return press;
    };
    const cancel = () => {
      if (!held) return;
      const { id, node = handle } = release();
      try { node.releasePointerCapture?.(id); } catch { /* capture already lost */ }
      show(false);
    };
    const lost = e => {
      // On removal the document receives capture loss instead of the handle.
      if (held && e.pointerId === held.id &&
          (e.currentTarget === (held.node || handle) || (e.target === doc && !available()))) cancel();
    };
    const escape = e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey ||
          (!held && !active) || !available()) return;
      e.preventDefault();
      e.stopPropagation();
      if (held?.sheet) { cancel(); return; }
      if (picked) {
        const { node } = marks.get(picked);
        clear();
        node.focus?.({ preventScroll: true });
        return;
      }
      active = false;
      if (held) cancel();
      else show(false);
      handle.focus?.({ preventScroll: true });
    };
    table.addEventListener('keydown', escape);
    handle.addEventListener('keydown', e => {
      if (e.key === 'Escape') return escape(e);
      if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || !['Enter', ' '].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggle();
    });
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.isPrimary === false || held || !available()) return;
      e.stopPropagation();
      clickId = null;
      held = { x: e.clientX, y: e.clientY, id: e.pointerId };
      listen();
      try { handle.setPointerCapture?.(held.id); } catch { cancel(); }
    });
    handle.addEventListener('pointermove', e => {
      if (!held || held.sheet || held.id !== e.pointerId) return;
      e.stopPropagation();
      if (!available()) return cancel();
      const dx = Math.abs(e.clientX - held.x), dy = Math.abs(e.clientY - held.y);
      if (held.horizontal) return position(e.clientX - held.x);
      if (held.vertical || Math.hypot(dx, dy) < 4) return;
      held.moved = true;
      if (dy >= dx) held.vertical = true;
      else if (dx >= 8) {
        held.horizontal = true;
        handle.focus?.({ preventScroll: true });
        if (held && available()) { show(true); position(e.clientX - held.x); }
      }
    });
    handle.addEventListener('pointerup', e => {
      if (!held || held.sheet || held.id !== e.pointerId) return;
      if (!available()) return cancel();
      const press = release();
      const dx = Math.abs(e.clientX - press.x), dy = Math.abs(e.clientY - press.y);
      if (!press.moved && Math.hypot(dx, dy) < 4) clickId = press.id;
      else if (press.horizontal && dx >= 8 && dx > dy) toggle();
      else show(false);
    });
    handle.addEventListener('pointercancel', lost);
    handle.addEventListener('lostpointercapture', lost);
    handle.addEventListener('blur', cancel);
    show(false);
    const slide = (base, node, x, y) => {
      if (!keyed || base.carry) return false;
      if (!base.sheet) {
        if (held || !available()) { base.blocked = true; return true; }
        if (base.blocked) return true;
        if (Math.abs(y) >= Math.abs(x)) { base.carry = true; return false; }
        base.sheet = true;
        held = { id: base.id, node, sheet: base };
        listen();
        show(true);
      }
      if (held?.sheet === base) {
        if (!available()) cancel();
        else position(x * base.scale);
      }
      return true;
    };
    const finishSlide = (base, cancelled, e) => {
      if (!base.sheet && !base.blocked) return false;
      if (held?.sheet !== base) return true;
      if (cancelled || !available()) { cancel(); return true; }
      const press = release();
      const dx = (e.clientX - base.startX) * base.scale;
      if ((active ? -dx : dx) > travel / 2) active = !active;
      show(false);
      press.node.focus?.({ preventScroll: true });
      return true;
    };
    return { guide, underlay, handle, legend, summary, inspect, slide, finishSlide, attach(node) { ticket = node; }, sync() {
      const next = Boolean(table.dataset.preview || table.dataset.compare || table.dataset.between === 'true');
      if (suspended === next) return;
      suspended = handle.hidden = next;
      cancel();
      show(false);
    } };
  }

  function renderReaderTable({ T, frame, chosen, atRoot, column, model, frameFor, peerFor, selectTime, moveTo, state, activity, history, openHistory, isCurrent,
    dispatch, descend, button, line, tag, evidence, focusTargets, places, visit, timeBar, compact, pinNotice, mountJourney, plan }) {
    const savedOrder = model.timeline || [];
    // A plan can have been written before a later measurement. Keep the
    // model's slice order intact. On a verified pair the dial represents
    // record time in both directions, including after visiting the other end.
    const proposal = savedOrder.length === 2 && savedOrder.find(f => f.planned);
    const pair = proposal && readerPlanPair(T, model, proposal, state.subjectId);
    const timeline = pair?.observed ? [proposal, pair.observed] : savedOrder;
    const canScrub = timeline.length > 1 && timeline.includes(frame);
    const canLift = !frame.capture && plan.layers.size === 2 && !plan.ink;
    const open = state.openCase || plan.hardware.includes(chosen);
    const motion = state.motion || '';
    state.motion = '';
    const outside = () => dispatch({ partKey: frame.root.itemKey, lifted: false }, 'position');
    const kind = p => [T.layer[p.layer], p.proof?.category].filter(Boolean).join(' · ');
    const table = el('div', {
      class: 'egd-reader-table',
      role: 'group', 'aria-label': T.diagram,
      data: { testid: 'ontology-reader-table', shape: plan.shape, slice: frame.slice, ink: String(plan.ink),
        ...(frame.capture ? { capture: 'true' } : {}),
        inside: String(Boolean(plan.system && chosen === plan.system)), picked: String(!atRoot),
        open: String(open), motion, compare: '', shown: '0', dial: String(canScrub),
        ...(mountJourney ? { path: 'true' } : {}),
        layers: canLift ? (state.lifted ? 'apart' : 'together') : '' },
      onclick: e => {
        if (e.target?.closest?.('button, [role="slider"], .egd-reader-ticket, .egd-reader-times, .egd-reader-postcards')) return;
        if (overlay) setReveal(null, 0);
        else if (!atRoot || open) outside();
      },
    });
    const flip = () => dispatch({ reverse: !state.reverse, inspection: state.inspection, openCase: open, motion: 'flip' }, 'flip');
    const other = () => places.length === 1 ? visit(places[0]) : dispatch({ choosing: true, openCase: open }, 'postcard:0');
    const take = p => p === chosen && !atRoot ? outside() : dispatch({
      partKey: p.itemKey, openCase: plan.hardware.includes(p), motion: p === plan.system ? 'zoom' : 'pick',
    }, 'position');
    const pins = state.pins.map(key => {
      const record = model.byKey.get(key.frameKey);
      return { record, part: record.byKey.get(key.partKey) };
    });
    const holds = part => pins.some(p => p.part === part);
    const pin = part => {
      if (holds(part) || pins.length === 2) return;
      dispatch({ pins: [...state.pins, { frameKey: frame.key, partKey: part.itemKey }],
        pinUndo: { action: 'add', pins: state.pins }, openCase: open, partKey: part.itemKey }, 'pin:' + pins.length);
    };
    const unpin = i => dispatch({ pins: state.pins.filter((_, index) => index !== i),
      pinUndo: { action: 'remove', pins: state.pins, index: i }, openCase: open }, pins.length > 1 ? 'pin:0' : 'position');
    const dropTime = frame.time?.split(' ').pop();
    const tray = el('div', { class: 'egd-reader-drop', role: 'status',
      data: { testid: 'ontology-reader-drop' } }, pins.length >= 2 ? T.pinnedLimit : dropTime ? T.dropAt(dropTime) : T.drop);
    const over = (x, y) => {
      const bounds = tray.getBoundingClientRect?.();
      return bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    };
    const compare = (inline = false) => {
      if (!pins.length) return null;
      const [a,b] = pins;
      const same = b && a.part.conceptId && a.part.conceptId === b.part.conceptId;
      const read = ({ record, part }) => {
        const proof = part.proof;
        const role = proof?.role;
        const stage = { approval: T.admission, activation: T.active, list: T.listed,
          receipt: T.receiptLabel, citation: T.citationLabel }[role];
        const name = role === 'approval' ? T.sessionSetting(proof.engine, stage) : part.label;
        const when = [record.cancelled || record.planned ? record.status : T.slices[record.slice],
          proof?.clock || record.time || record.date].filter(Boolean).join(' · ');
        const counted = Number.isInteger(proof?.observedCount) && Number.isInteger(proof?.expectedCount);
        const marked = record.unverified || record.cancelled || record.planned;
        const result = marked ? record.status : counted ? T.readCount(proof.observedCount, proof.expectedCount)
          : role === 'approval' ? T.outcome[proof.state] : proof?.result || T.layer[part.layer] || record.status;
        const measured = !marked && proof && !proof.stale && !proof.simulation && !proof.wasPlan;
        return { name, when, result, role, stage, measured, proof, counted };
      };
      const [left, right] = pins.map(read);
      const measured = left.measured && right?.measured;
      const stages = measured && left.stage && right.stage && left.role !== right.role;
      const together = stages && left.proof.at && left.proof.at === right.proof.at;
      const setup = stages && [left, right].every(p => ['list', 'approval', 'activation'].includes(p.role));
      const countsOnly = setup && ![left, right].some(p => p.role === 'list');
      const receipt = stages && [left, right].every(p => ['receipt', 'citation'].includes(p.role));
      const sameMoment = measured && same && a.record !== b.record && left.role === right.role &&
        (left.role || (left.proof.declaration && right.proof.declaration && left.proof.engine)) &&
        a.part.layer === b.part.layer && left.proof.engine === right.proof.engine &&
        left.proof.verified === true && right.proof.verified === true &&
        left.proof.at === right.proof.at && Number.isFinite(Date.parse(left.proof.at));
      const reused = sameMoment && !!left.proof.observationKey && left.proof.observationKey === right.proof.observationKey &&
        left.name === right.name && left.result === right.result && left.proof.version === right.proof.version &&
        left.proof.state === right.proof.state && left.proof.observedCount === right.proof.observedCount &&
        left.proof.expectedCount === right.proof.expectedCount;
      const header = !b ? (canScrub ? T.compareNext : T.compareHint)
        : stages ? (together ? T.compareTogether : T.compareCheck)
        : sameMoment ? (reused ? T.compareReused : T.compareCoincident)
        : !same ? T.difference : a.record === b.record ? T.comparePlaces : T.compareTimes;
      const difference = () => {
        if (!measured) return T.compareMissing;
        if (receipt) return T.compareEvent;
        if (reused) return T.reusedObservation;
        if (countsOnly) {
          if (!left.counted || !right.counted) return T.checkUnable;
          if (left.proof.observedCount === right.proof.observedCount) return T.checkSame;
          const [approval, activation] = left.role === 'approval' ? [left, right] : [right, left];
          return T.checkCounts(approval.proof.observedCount, activation.proof.observedCount);
        }
        if (stages) return [left.stage, right.stage].join(' · ');
        if (a.part.layer !== b.part.layer && T.layer[a.part.layer] && T.layer[b.part.layer]) {
          return T.compareValue(T.layer[a.part.layer], T.layer[b.part.layer]);
        }
        if (left.proof.version && right.proof.version && left.proof.version !== right.proof.version && same) {
          return T.compareValue(left.proof.version, right.proof.version);
        }
        if (left.name !== right.name) return T.compareValue(left.name, right.name);
        if (left.result !== right.result) return T.compareValue(left.result, right.result);
        if (sameMoment) return T.coincidentObservation;
        return left.role && left.role === right.role && left.result && left.proof.state === right.proof.state
          ? T.compareResult : T.compareMissing;
      };
      const board = el('div', { class: 'egd-reader-board', role: 'group', 'aria-label': T.pinned,
        data: { testid: 'ontology-reader-board', count: String(pins.length), stacked: 'false', checks: String(Boolean(countsOnly)) } });
      const identity = pinIdentity(model, a, b, T);
      if (inline && identity && state.pinUndo?.action === 'pair') {
        const words = reused ? T.traceSameObservation : sameMoment ? T.traceCoincident : identity.state === 'distinct' ? T.traceDistinct
          : identity.state === 'continued' ? T.traceContinued : T.traceUncertain;
        const finding = el('strong', { class: 'egd-reader-trace-finding', role: 'status',
          data: { testid: 'ontology-reader-trace-finding' } }, words);
        // The two frames may refer to one observation. Use its own clock,
        // never the date of the surrounding setup, even on a short label.
        const shown = reused ? [left] : [left, right];
        const sameYear = left.proof?.clock?.slice(0, 4) === right.proof?.clock?.slice(0, 4);
        const labels = shown.map(item => traceLabel(T, item, sameYear));
        const sample = ({ label, short, clock }) => el('span', { class: 'egd-reader-trace-sample',
          title: [label, clock].filter(Boolean).join(' · '), data: { testid: 'ontology-reader-trace-sample' } },
          tag('trace-name', label), tag('trace-clock', short));
        const open = button('trace-open', 'trace-open', () =>
          dispatch({ traceStack: true }, 'stack'), {
            title: T.traceRelease,
            'aria-label': [words, ...labels.map(x => [x.label, x.clock].filter(Boolean).join(' ')), T.traceOpen].join(' · '),
          }, ...labels.map(sample), tag('trace-action', T.traceOpen));
        // The selected setups can both point to one older device reading.
        // Keep the setup times separate from the observation tags.
        const frames = left.role === 'host' && right.role === 'host' && a.record !== b.record
          ? T.traceFrames(a.record.time, b.record.time) : '';
        const result = el('div', { class: 'egd-reader-trace-result', role: 'group', 'aria-label': words,
          data: { testid: 'ontology-reader-trace-result', identity: identity.state, reused: String(!!reused) } },
          finding, ...(frames ? [el('span', { class: 'egd-reader-trace-frames',
            data: { testid: 'ontology-reader-trace-frames' } }, frames)] : []), open);
        result.appendChild(pinNotice(result, open));
        return result;
      }
      if (identity) board.dataset.identity = identity.state;
      const sharedClock = identity && reused && left.proof.clock;
      if (sharedClock) board.dataset.reused = 'true';
      const title = line('board-head', tag('board-label', header));
      board.appendChild(title);
      const samples = pins.map(({ record, part }, i) => {
        const { name, when, result, role } = i ? right : left;
        const clock = tag('pin-when', when);
        const node = button('pin', 'pin:' + i, () => dispatch({
          frameKey: record.key, slice: record.slice, partKey: part.itemKey, openCase: false,
          ...(record !== frame ? { locations: [], joined: false, touched: false } : {}),
        }, 'position'), { title: T.showHere, 'aria-label': [T.showHere, name, when, result].filter(Boolean).join(' · '),
          'aria-pressed': String(part === chosen) }, clock, tag('pin-name', name), tag('pin-result', result));
        const sample = line('sample', node,
          button('unpin', 'unpin:' + i, () => unpin(i), { title: T.unpin, 'aria-label': T.removePin(name) }, '×'));
        sample.dataset.slot = String(i);
        sample.dataset.stage = role || '';
        sample.dataset.layer = part.layer;
        board.appendChild(sample);
        return { node, sample, clock };
      });
      if (!b) return board;
      const conclusion = identity && el('div', { class: 'egd-reader-identity', role: 'status',
        data: { testid: 'ontology-reader-identity' } });
      if (conclusion) {
        conclusion.hidden = true;
        board.appendChild(conclusion);
      }
      const note = tag('delta-note', setup ? T.compareSeparate : T.compareDrag);
      const summary = el('div', { class: 'egd-reader-delta', role: 'status',
        data: { testid: 'ontology-reader-delta' } }, tag('delta-value', difference()), note);
      board.appendChild(summary);
      const toggle = button('stack', 'stack', () => stack(board.dataset.stacked !== 'true'),
        { 'aria-pressed': 'false', title: T.compareDrag }, T.compareStack);
      title.appendChild(toggle);
      const stack = on => {
        board.dataset.stacked = String(on);
        if (conclusion) {
          const once = sharedClock && T.pinObservedOnce(sharedClock);
          if (sharedClock) for (const sample of samples) sample.clock.hidden = on;
          conclusion.hidden = !on;
          conclusion.textContent = !on ? '' : !once ? identity.text : identity.state === 'continued'
            ? once : once + ' · ' + identity.text;
        }
        toggle.setAttribute('aria-pressed', String(on));
        toggle.textContent = on ? T.separatePieces : T.compareStack;
        toggle.title = on ? T.separatePieces : T.compareDrag;
        note.textContent = setup ? T.compareSeparate : on ? T.compareSource : T.compareDrag;
      };
      if (state.traceStack) stack(true);
      // Both pins keep their own time and remain selectable. Only the comparison
      // changes. No drag writes a temporal link back into the ontology.
      let holding = null;
      const reset = () => {
        holding = null;
        for (const { sample } of samples) {
          delete sample.dataset.held;
          delete sample.dataset.target;
          sample.style.transform = '';
        }
      };
      const hit = (other, x, y) => {
        const rect = other.getBoundingClientRect?.();
        return rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      };
      samples.forEach(({ node, sample }, i) => {
        const other = samples[1 - i].sample;
        readerDrag(node, e => ({ x: e.clientX, y: e.clientY }), (start, dx, dy) => {
          if (start.cancelled || (holding && holding !== start)) return;
          holding = start;
          sample.dataset.held = 'true';
          other.dataset.target = String(Boolean(hit(other, start.x + dx, start.y + dy)));
          const rect = sample.getBoundingClientRect();
          const ratio = sample.offsetWidth && rect.width ? sample.offsetWidth / rect.width : 1;
          sample.style.transform = 'translate(' + (dx * ratio) + 'px,' + (dy * ratio) + 'px)';
        }, (start, cancel, e) => {
          if (!start || holding !== start) return;
          const drop = !cancel && hit(other, e.clientX, e.clientY);
          reset();
          if (drop) stack(true);
        });
      });
      board.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || e.isComposing || (!holding && board.dataset.stacked !== 'true')) return;
        e.preventDefault();
        e.stopPropagation();
        if (holding) {
          holding.cancelled = true;
          reset();
        }
        else stack(false);
      });
      return board;
    };
    const roles = frame.presentation === 'listing' && !canScrub ? null : sectionParts(frame);
    if (roles) return renderReaderSection({ T, frame, chosen, atRoot, model, moveTo, state, motion, dispatch, button, activity, history, openHistory,
      tag, line, evidence, focusTargets, tray, over, pin, holds, pins, roles, timeBar, compare, pinNotice });
    const spread = (amount, moving = false) => {
      const fraction = Math.min(1, Math.max(0, amount));
      table.style.setProperty?.('--reader-lift', String(fraction));
      table.dataset.layers = fraction >= .5 ? 'apart' : 'together';
      table.dataset.lifting = String(moving);
    };
    const setLifted = (value, key) => dispatch({ lifted: value, partKey: key || chosen.itemKey,
      openCase: open }, 'layers');
    const pull = node => {
      readerDrag(node, () => node.parentNode?.getBoundingClientRect?.().height || 400,
        (height, dx, dy) => spread(Number(state.lifted) - dy / (height * .22), true),
        (_, cancelled) => {
          const next = table.dataset.layers === 'apart';
          if (cancelled || next === state.lifted) spread(Number(state.lifted));
          else setLifted(next);
        });
      node.addEventListener('keydown', e => {
        if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp','ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        setLifted(e.key === 'ArrowUp');
      });
    };
    const label = p => {
      const proof = p.proof;
      if (proof?.hookList) return T.listMark(proof.engine);
      if (proof?.aspect === T.aspect.receipt || proof?.aspect === T.aspect.citation) {
        return (proof.aspect === T.aspect.receipt ? T.receiptLabel : T.citationLabel) + ' · ' + proof.clock.split(' ').pop();
      }
      return p.label;
    };
    const spot = m => ({ left: m.x / 8 + '%', top: m.y / 5.4 + '%', width: m.w / 8 + '%', height: m.h / 5.4 + '%' });
    const marks = new Map();
    const names = new Map();
    const occurrenceName = (art, { part }) => {
      if (!names.has(art)) {
        // Ordinals are local to this frame and parent. Never use them as
        // evidence that the same item appears in another observation.
        const byLayer = new Map(), labels = new Map();
        for (const p of art.frame.parts) {
          const key = p.layer + ':' + label(p);
          if (!byLayer.has(key)) byLayer.set(key, new Map());
          const group = byLayer.get(key);
          if (!group.has(p.parentKey)) group.set(p.parentKey, []);
          group.get(p.parentKey).push(p);
        }
        for (const group of byLayer.values()) for (const children of group.values()) {
          children.forEach((p, i) => {
            const order = p.placeOrdinal || (children.length > 1 ? i + 1 : 0);
            labels.set(p, order ? T.numberAt(label(p), order) : label(p));
          });
        }
        const output = new Map();
        for (const group of byLayer.values()) for (const [key, children] of group) {
          const parent = art.frame.byKey.get(key);
          const suffix = group.size > 1 && parent ? ' · ' + (labels.get(parent) || parent.label) : '';
          for (const p of children) output.set(p, labels.get(p) + suffix);
        }
        names.set(art, output);
      }
      return names.get(art).get(part) || label(part);
    };
    const plane = (art, preview, highlight, locating = false) => {
      const drawing = readerSceneArt(art);
      const elements = [drawing];
      // Share the name across adjacent sibling layers. Their ordinals
      // still refer to the full frame, even in the preview.
      const ordinals = new Map();
      if (locating || !preview) {
        const siblings = art.marks.filter(m => m.role === 'object');
        const first = siblings[0]?.part;
        if (siblings.length > 1 && siblings.every(m => m.part.placeOrdinal &&
            m.part.parentKey === first.parentKey && label(m.part) === label(first))) {
          const top = Math.min(...siblings.map(m => m.y - m.h / 2));
          elements.push(el('span', { class: 'egd-reader-place-group',
            style: { left: '50%', top: Math.max(70, top - (preview ? 36 : 42)) / 5.4 + '%' } }, label(first)));
          if (!preview) table.dataset.grouped = 'true';
          for (const { part } of siblings) ordinals.set(part, T.ordinal(part.placeOrdinal));
        }
      }
      for (const m of art.marks) {
        const part = m.part, role = m.role;
        if (role === 'chip' && !open && part !== highlight) continue;
        const shortName = occurrenceName(art, m);
        const showsParent = art.marks.some(other => other.part.itemKey === part.parentKey);
        const localName = part.placeOrdinal ? T.numberAt(label(part), part.placeOrdinal) : label(part);
        const badge = tag('inscription', ordinals.get(part) || (showsParent ? localName : shortName));
        if (preview) {
          const picked = part === highlight;
          if (picked) {
            const seat = role === 'shell' ? drawing.querySelector?.('.egd-reader-plan-base')
              : drawing.querySelector?.('[data-prop="' + art.marks.indexOf(m) + '"]');
            if (seat) seat.dataset.lift = 'true';
          }
          elements.push(el('div', { class: 'egd-reader-mark', style: spot(m),
            data: { role, layer: part.layer, ...(picked ? { placePreview: 'true' } : {}) } }, badge));
          continue;
        }
        const name = shortName;
        const description = [...new Set([T.layer[part.layer], part.proof?.category,
          part.proof?.confirmed, part.proof?.declaration && T.declarations].filter(value => value && value !== name))].join(' · ');
        const key = 'part:' + part.itemKey;
        const isSystem = canLift && part === plan.system;
        const mark = button('part', key, () => {
          if (comparison?.inspect?.(part)) return;
          if (isSystem) setLifted(!state.lifted, state.lifted ? frame.root.itemKey : part.itemKey);
          else take(part);
        }, {
          class: 'egd-reader-part egd-reader-mark', style: spot(m),
          data: { testid: 'ontology-reader-part', readerKey: key, role, layer: part.layer,
            ...(ordinals.has(part) ? { ordinal: 'true' } : {}) },
          title: [name, description].filter(Boolean).join(' · '),
          'aria-pressed': String(part === chosen),
          'aria-label': [T.openPart(name), description].filter(Boolean).join(' · '),
        }, badge, tag('sr', description));
        const prop = role === 'shell' ? drawing.querySelector?.('.egd-reader-plan-base')
          : drawing.querySelector?.('[data-prop="' + art.marks.indexOf(m) + '"]');
        const seat = prop;
        if (seat && ordinals.has(part) && part === chosen) seat.dataset.ordinalPicked = 'true';
        marks.set(part, { spot: m, name, node: mark, pressed: String(part === chosen), seat });
        const lift = value => {
          if (prop) prop.dataset.lift = String(value || part === chosen);
        };
        if (prop && part === chosen) lift(true);
        mark.addEventListener('pointerenter', () => lift(true));
        mark.addEventListener('pointerleave', () => lift(false));
        mark.addEventListener('focus', () => lift(true));
        mark.addEventListener('blur', () => lift(false));
        if (isSystem) pull(mark);
        else readerDrag(mark, e => {
          const rect = table.getBoundingClientRect?.();
          const bounds = drawing.getBoundingClientRect?.();
          return { id: e.pointerId, scale: rect?.width && table.clientWidth ? table.clientWidth / rect.width : 1,
            sceneScale: bounds?.width ? 800 / bounds.width : 1, startX: e.clientX, startY: e.clientY };
        }, (base, x, y) => {
          if (comparison?.slide?.(base, mark, x, y)) return;
          const { scale, sceneScale } = base;
          mark.dataset.lifted = 'true';
          table.dataset.carry = 'true';
          tray.dataset.over = String(Boolean(over(base.startX + x, base.startY + y)));
          if (prop) prop.style.transform = 'translate(' + (x * sceneScale) + 'px,' + (y * sceneScale - 14) + 'px)';
          mark.style.translate = x * scale + 'px ' + (y * scale - 16) + 'px';
          mark.style.rotate = Math.max(-5, Math.min(5, x * .08)) + 'deg';
        }, (base, cancelled, e) => {
          if (comparison?.finishSlide?.(base, cancelled, e)) return;
          const dropping = !cancelled && over(e.clientX, e.clientY);
          table.dataset.carry = 'false';
          tray.dataset.over = 'false';
          mark.dataset.lifted = 'false';
          if (prop) prop.style.transform = '';
          lift(false);
          mark.style.translate = mark.style.rotate = '';
          if (cancelled) return;
          if (dropping) { pin(part); return; }
          if (part === chosen && places.length) {
            const rect = focusTargets.get('other')?.getBoundingClientRect?.();
            if (rect && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
              other();
              return;
            }
          }
          take(part);
        });
        elements.push(mark);
      }
      if (art.shape === 'layers') {
        const labels = [];
        if (art.layers.has('virtual')) labels.push(tag('upper', T.layer.virtual));
        if (art.layers.has('physical')) labels.push(tag('lower', T.layer.physical));
        elements.push(line('strata', ...labels));
      }
      return el('div', { class: 'egd-reader-plane', data: { shape: art.shape, ink: String(art.ink),
        single: String(art.layers.size === 1), ...(!preview && ordinals.size ? { grouped: 'true' } : {}) } }, ...elements);
    };
    const art = plane(plan, false);
    if (canLift) {
      spread(Number(state.lifted));
      const layers = button('layers', 'layers', () => setLifted(!state.lifted), {
        'aria-expanded': String(state.lifted), 'aria-label': state.lifted ? T.reunite : T.separate,
        title: state.lifted ? T.reunite : T.holdLayer,
      }, tag('notch', state.lifted ? '⌄' : '⌃'), state.lifted ? T.reunite : T.holdLayer);
      pull(layers);
      art.appendChild(layers);
    }
    if (plan.hardware.length) {
      const change = value => dispatch({
        openCase: value, motion: value ? 'open' : 'close', partKey: !value && plan.hardware.includes(chosen) ? plan.host.itemKey : chosen.itemKey,
      }, 'case');
      const hatch = button('case', 'case', () => change(!open), {
        'aria-expanded': String(open), 'aria-label': open ? T.closeCase : T.openCase,
      }, tag('notch', open ? '⌄' : '⌃'), open ? T.closeCase : T.openCase);
      readerDrag(hatch, () => art.getBoundingClientRect?.().height || 400,
        (height, dx, dy) => { table.dataset.open = String(dy < -height * .04 || (open && dy < height * .04)); },
        (_, cancelled) => {
          if (cancelled) table.dataset.open = String(open);
          else if (open !== (table.dataset.open === 'true')) change(!open);
        });
      art.appendChild(hatch);
    }
    const comparison = readerPlanOverlay({ T, model, frame, plan, atRoot, table, state, button, tag, isCurrent,
      marks, evidence, paired: proposal === frame && pair });
    if (comparison?.guide) table.appendChild(comparison.guide);
    if (comparison?.underlay) table.appendChild(comparison.underlay);
    table.appendChild(art);
    if (comparison?.handle) table.appendChild(comparison.handle);
    if (comparison?.legend) table.appendChild(comparison.legend);
    table.appendChild(tray);
    const proof = chosen.proof;
    const provenance = frame.entry.parts.find(p => p.itemKey === chosen.itemKey)?.provenance;
    const source = proof?.source || (!provenance?.isSeed && provenance?.originLine)
      || (!frame.entry.provenance?.isSeed && frame.entry.provenance?.originLine) || (frame.example ? T.example : T.unknownSource);
    const inspection = proof?.hookList && !frame.unverified && plan.shape === 'record';
    const views = inspection ? [
      ['session', T.session(proof.version), [T.session(proof.version), frame.time].filter(Boolean).join(' · ')],
      ['list', T.listTitle, T.listRest],
      ['finding', proof.result, T.listLimit],
    ] : [];
    const currentView = views.find(([key]) => key === state.inspection);
    if (plan.shape === 'record') {
      if (inspection) {
        const inspect = ([key, name]) => button('inspect', 'photo:' + key,
          () => dispatch({ inspection: key, motion: 'pick' }, 'photo:' + key), {
            'aria-pressed': String(state.inspection === key), title: T.openPart(name),
          }, tag('inscription', name));
        art.appendChild(line('photo', ...views.map(inspect), tag('obscured', T.listRest),
          tag('photo-date', frame.time || T.unnamedTime)));
      } else art.appendChild(button('document', 'document', flip, {
        'aria-label': T.openPart(chosen.label), 'aria-pressed': String(!!state.reverse),
      }, tag('inscription', state.reverse ? source : chosen.label)));
    }
    const declaration = proof?.confirmed === T.declared;
    const stamp = frame.planned ? frame.status : frame.example ? T.example : frame.unverified ? frame.status
      : declaration || frame.manifest ? T.recordedOnly : proof?.category || frame.status;
    const parent = frame.byKey.get(chosen.parentKey);
    const future = model.columns.find(c => c.slice === 'future')?.frames
      .find(f => f.basis === frame.key && f.comparable && !f.cancelled);
    const change = future?.changes.find(c => c.before === chosen && c.after);
    const uncertain = (future || frame).unlinked.some(p => p.conceptId && p.conceptId === chosen.conceptId);
    const moved = !atRoot && placementChanges(model, frame, T).find(p => p.after === chosen);
    const note = frame.unverified ? frame.status : moved ? T.placementChange + ' · ' + moved.path
      : declaration ? T.manifestScope
      : proof ? proof.result : !atRoot && uncertain && plan.hardware.includes(chosen) ? T.sharedLabel
        : change ? T.shift(T.link[change.kind], change.after.label)
          : parent ? T.inside(parent.label, T.layer[chosen.layer]) : frame.scope;
    const inscription = frame.planned ? stamp : declaration || frame.manifest || inspection
      ? [stamp, proof?.clock || frame.time].filter(Boolean).join(' · ')
      : frame.slice === 'past' && stamp === T.historical ? T.historical
        : [frame.slice === 'present' ? T.now : T.slices[frame.slice], stamp].filter(Boolean).join(' · ');
    const onLayer = plan.shape === 'layers' && marks.has(chosen) && !atRoot;
    const labelOnLayer = onLayer && !declaration && !inspection && !frame.manifest && !state.reverse;
    const position = el('div', { class: 'egd-reader-position', tabindex: '-1',
      data: { testid: 'ontology-reader-position', readerKey: 'position', ...(labelOnLayer ? { onLayer: 'true' } : {}) } },
      tag(labelOnLayer ? 'sr' : 'stamp',
        state.reverse ? kind(chosen) : inscription),
      tag(frame.capture || onLayer ? 'sr' : 'label', currentView?.[1] || (chosen.placeOrdinal ? T.numberAt(chosen.label, chosen.placeOrdinal) : chosen.label)));
    focusTargets.set('position', position);
    const prefix = marks.get(chosen)?.node.dataset?.ordinal ? T.ordinal(chosen.placeOrdinal) + ' · ' : '';
    const ticket = el('div', { class: 'egd-reader-ticket', data: { reverse: String(!!state.reverse) } },
      position,
      ...(state.reverse ? [line('annotation', inspection ? source + ' · ' + T.listLimit : source)] :
        [compact || line('annotation', prefix + (currentView?.[2] || note || T.numberOfParts(frame.parts.length)))]),
      ...(!atRoot && places.length ? [button('other', 'other', other, {
        title: T.other(chosen.concept || chosen.label, places.length),
        'aria-expanded': places.length > 1 ? String(state.choosing) : null,
      }, places.length > 1 ? T.openPlaces(places.length) :
        T.onePlace(places[0].label, places[0].cancelled ? T.cancelled : T.slices[places[0].slice]), ' ↗')] : []),
      line('ticket-actions', evidence(frame, chosen),
        ...(!atRoot ? [button('keep', 'keep', () => {
          if (holds(chosen)) unpin(pins.findIndex(p => p.part === chosen));
          else pin(chosen);
        }, { 'aria-pressed': String(holds(chosen)), disabled: !holds(chosen) && pins.length >= 2,
          title: !holds(chosen) && pins.length >= 2 ? T.pinnedLimit : holds(chosen) ? T.unpin : T.put(chosen.label),
        }, holds(chosen) ? T.unpin : T.board)] : []),
        button('flip', 'flip', flip, { 'aria-pressed': String(!!state.reverse) }, state.reverse ? T.readFront : T.flipTag)));
    if (!frame.capture || !atRoot) table.appendChild(ticket);
    else focusTargets.set('position', marks.get(plan.host)?.node || table);
    comparison?.attach?.(ticket);
    const returnPlace = places.find(p => p.key === state.returnKey);
    if (returnPlace) {
      const origin = model.byKey.get(returnPlace.frameKey)?.byKey.get(returnPlace.key);
      const time = returnPlace.frameKey === frame.key ? '' : returnPlace.time || '';
      const when = time.startsWith(frame.time.slice(0, 11)) ? time.slice(11) : time;
      const full = T.returnTo(returnPlace.label);
      const text = origin?.placeOrdinal ? T.returnOrdinal(when, origin.placeOrdinal) : full;
      ticket.appendChild(button('return', 'return', () => visit(returnPlace, true), {
        title: full, 'aria-label': text === full ? full : text + ' · ' + returnPlace.label,
      }, '← ', text));
    }
    // Route the cord to the selected name tag, even after the card is
    // resized or zoomed. Coordinates are local to the table, not the viewport.
    const anchor = art.querySelector?.('[aria-pressed="true"] .egd-reader-inscription');
    const win = table.ownerDocument?.defaultView;
    if (anchor && win?.ResizeObserver) {
      const cord = svgEl('path', { fill: 'none', stroke: '#d4a85c', 'stroke-width': 2.4, 'stroke-linecap': 'round' });
      const strand = svgEl('svg', { class: 'egd-reader-cord', 'aria-hidden': 'true', width: '100%', height: '100%' }, cord);
      table.appendChild(strand);
      const eye = el('span', { class: 'egd-reader-eye', 'aria-hidden': 'true' });
      ticket.appendChild(eye);
      const route = () => {
        if (!table.isConnected) { observer.disconnect(); return; }
        const bounds = table.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        const scale = table.clientWidth / bounds.width;
        const a = anchor.getBoundingClientRect(), b = eye.getBoundingClientRect();
        const x = (a.right - bounds.left) * scale;
        const y = (a.top + a.height / 2 - bounds.top) * scale;
        const u = (b.left + b.width / 2 - bounds.left) * scale;
        const v = (b.top + b.height / 2 - bounds.top) * scale;
        const slack = Math.min(90, Math.hypot(u - x, v - y) * .38);
        cord.setAttribute('d', 'M' + x + ' ' + y + ' C' + (x + slack) + ' ' + (y + slack) + ' '
          + (u - slack) + ' ' + (v - slack) + ' ' + u + ' ' + v);
      };
      const observer = new win.ResizeObserver(route);
      observer.observe(table);
      observer.observe(ticket);
      for (const event of ['transitionend', 'animationend']) table.addEventListener(event, route);
    }
    if (!atRoot && !frame.capture) table.appendChild(button('home', 'home', outside, {}, '↖ ', T.resetScene));
    if (!frame.capture && !mountJourney) table.appendChild(timeBar);
    if (canScrub) {
      let sample = null;
      let temporary = null;
      const preview = (next, gap, phase) => {
        table.style.setProperty?.('--reader-phase', String(phase));
        table.dataset.between = String(gap);
        table.dataset.preview = next === frame ? '' : next.slice;
        comparison?.sync?.();
        if (next === sample) return;
        sample = next;
        temporary?.remove();
        temporary = null;
        if (next === frame) return;
        const match = peerFor(next);
        const item = match.peer || next.root;
        const text = !atRoot && !match.peer ? (match.absent ? T.noItem : T.noMatch) :
          next.cancelled || next.planned || next.unverified ? next.status :
            item?.proof?.result || next.preview || next.status;
        temporary = el('div', { class: 'egd-reader-temporary', 'aria-hidden': 'true',
          data: { testid: 'ontology-reader-temporary', slice: next.slice, ink: String(next.planned) } },
          ...(next.root ? [plane(readerScenePlan(next, item), true)] : []),
          line('instant-proof', tag('label', item?.label || T.empty), tag('annotation', text),
            tag('annotation', T.numberOfParts(next.parts.length))));
        table.appendChild(temporary);
      };
      const dial = readerTimeDial({ T, frames: timeline, frame, tag, preview, state, focusTargets,
        commit: next => moveTo(next, 'dial') });
      if (mountJourney) mountJourney(dial);
      else table.appendChild(dial);
    }
    const controls = [];
    let overlay = null, amount = 0;
    const setReveal = (item, requested) => {
      amount = Math.min(100, Math.max(0, Math.round(requested)));
      overlay = amount ? item : null;
      // An unrelated dock resize may rebuild the DOM mid-comparison. Retain
      // only a key and a percentage; re-project both sides from visible data.
      state.reveal = overlay ? { key: overlay.sample.key, amount } : null;
      art.inert = Boolean(overlay);
      table.dataset.compare = overlay?.col.slice || '';
      comparison?.sync?.();
      table.dataset.shown = String(amount);
      for (const c of controls) {
        const value = overlay === c ? amount : 0;
        c.grip.setAttribute('aria-valuenow', String(value));
        c.grip.setAttribute('aria-valuetext', T.onTop(c.col.label, value));
        c.grip.dataset.active = String(value > 0);
        c.grip.style.setProperty?.('--reveal', value + '%');
        if (value && !c.sheet) {
          const next = c.sample;
          const target = peerFor(next);
          const summary = !atRoot && target.peer ? chosen.label + ' → ' + target.peer.label
            : !atRoot ? target.absent ? T.noItem : T.noMatch : next.preview;
          c.amount = tag('amount', '');
          c.key = el('div', { class: 'egd-reader-comparison-key', 'aria-hidden': 'true', data: { side: c.side } },
            tag('base', T.slices[frame.slice]), c.amount);
          c.sheet = el('div', { class: 'egd-reader-sheet', 'aria-hidden': 'true',
            data: { side: c.side, slice: next.slice, ink: String(next.planned) } },
            plane(readerScenePlan(next, target.peer), true));
          const peek = button('lift', 'lift:' + next.slice, () => {
            table.dataset.peek = table.dataset.peek === 'true' ? 'false' : 'true';
            peek.textContent = table.dataset.peek === 'true' ? T.resume : T.lift(T.slices[frame.slice]);
          }, {}, T.lift(T.slices[frame.slice]));
          c.peek = peek;
          c.legend = el('div', { class: 'egd-reader-legend', data: { side: c.side } },
            tag('sheet-caption', [next.example ? T.example : '', next.status || c.col.label, next.time || next.date].filter(Boolean).join(' · ')),
            ...(summary ? [tag('sheet-diff', summary)] : []),
            line('ticket-actions', button('enter', 'enter:' + next.slice, () => selectTime(c.col), {}, T.enter(c.col.label), ' ↗'),
              peek, button('fold', 'fold:' + next.slice, () => { setReveal(null, 0); c.grip.focus?.(); }, {}, T.fold)));
          table.appendChild(c.sheet);
          table.appendChild(c.key);
          table.appendChild(c.legend);
        }
        if (c.sheet) {
          c.peek.textContent = T.lift(T.slices[frame.slice]);
          c.sheet.style.setProperty?.('--reveal', value + '%');
          c.key.hidden = c.sheet.hidden = c.legend.hidden = !value;
          c.amount.textContent = T.onTop(c.col.label, value);
        }
      }
      table.dataset.peek = 'false';
    };
    for (const col of model.columns) {
      if (col === column) continue;
      const sample = frameFor(col);
      // A drawing can be inspected on its own without asserting that two
      // arbitrary snapshots or different devices are related.
      if (!sample?.root || sample.cancelled || frame.cancelled
          || !((frame.basis === sample.key && frame.comparable) || (sample.basis === frame.key && sample.comparable))) continue;
      if (!atRoot && peerFor(sample).absent) {
        const missing = line('absence', T.missingIn(chosen.label, col.label));
        missing.dataset.side = col.slice;
        table.appendChild(missing);
        continue;
      }
      const side = model.columns.indexOf(col) < model.columns.indexOf(column) ? 'start' : 'end';
      const sign = side === 'start' ? 1 : -1;
      const c = { col, side, sample };
      const grip = el('div', {
        class: 'egd-reader-grip', role: 'slider', tabindex: '0', title: T.unfold(col.label),
        'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0',
        'aria-label': T.unfold(col.label), 'aria-valuetext': T.onTop(col.label, 0),
        data: { testid: 'ontology-reader-grip', readerKey: 'grip:' + col.slice, side, active: 'false', slice: col.slice },
        onclick: e => { e.stopPropagation(); setReveal(c, overlay === c ? 0 : 50); },
        onkeydown: e => {
          if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
          const at = overlay === c ? amount : 0;
          const values = { ArrowLeft: at - 5 * sign, ArrowRight: at + 5 * sign,
            ArrowUp: at - 5 * sign, ArrowDown: at + 5 * sign, Home: 0, End: 100,
            Enter: at ? 0 : 50, ' ': at ? 0 : 50, Escape: 0 };
          if (!Object.hasOwn(values, e.key)) return;
          e.stopPropagation();
          e.preventDefault();
          setReveal(c, values[e.key]);
        },
      }, tag('pull', sign > 0 ? '›' : '‹'), tag('grip-name', col.slice === 'past' ? T.unfoldPast : col.slice === 'future' ? T.unfoldPlan : T.unfold(col.label)), tag('grip-tip', T.dragTime));
      c.grip = grip;
      readerDrag(grip, () => {
        const rect = table.getBoundingClientRect?.() || { width: 800, height: 480 };
        return { rect, vertical: table.clientWidth <= 620, at: overlay === c ? amount : 0, old: overlay, amount };
      }, ({ rect, vertical, at }, dx, dy) => {
        const travel = vertical ? dy / rect.height : dx / rect.width;
        setReveal(c, at + sign * 100 * travel);
      }, (base, cancel) => { if (cancel) setReveal(base.old, base.amount); });
      controls.push(c);
      focusTargets.set('grip:' + col.slice, grip);
      table.appendChild(grip);
    }
    const size = () => {
      for (const control of controls) control.grip.setAttribute('aria-orientation', table.clientWidth <= 620 ? 'vertical' : 'horizontal');
    };
    if (controls.length && win?.ResizeObserver) {
      const orientation = new win.ResizeObserver(() => {
        if (!table.isConnected) orientation.disconnect();
        else size();
      });
      orientation.observe(table);
    } else size();
    const restore = controls.find(c => c.sample.key === state.reveal?.key);
    if (restore) setReveal(restore, state.reveal.amount);
    table.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !overlay || e.isComposing) return;
      e.stopPropagation();
      e.preventDefault();
      const last = overlay;
      setReveal(null, 0);
      last.grip.focus?.();
    });
    if (state.choosing && places.length > 1 && !atRoot) {
      const dismiss = () => dispatch({ openCase: open }, 'other');
      for (const n of Array.from(table.children)) n.inert = true;
      table.dataset.choosing = 'true';
      let priorMark;
      const preview = (stage, p) => {
        if (priorMark) delete priorMark.dataset.placePreview;
        const record = p && p.subjectId === state.subjectId && model.byKey.get(p.frameKey);
        const part = record?.byKey?.get(p.key);
        priorMark = record === frame ? marks.get(part)?.node : null;
        if (priorMark) priorMark.dataset.placePreview = 'true';
        // A place in another subject has an address, but there is no
        // visible scene for it here. Never highlight a namesake instead.
        const dest = part && part.conceptId === chosen.conceptId ? readerScenePlan(record, part) : null;
        const visible = dest?.marks.some(m => m.part === part);
        stage.textContent = '';
        stage.dataset.showing = visible ? 'destination' : 'origin';
        const stamp = visible ? record : frame;
        const when = stamp.cancelled ? T.cancelled : T.slices[stamp.slice];
        stage.appendChild(tag('place-caption', [visible ? T.placePreview : T.placeOrigin, when, stamp.time].filter(Boolean).join(' · ')));
        stage.appendChild(plane(visible ? dest : plan, true, visible ? part : undefined, true));
      };
      table.appendChild(readerPostcards({ T, places, subjectId: state.subjectId, button, tag, line, visit, dismiss, preview }));
    }
    const rest = !state.choosing && plan.extra.length ? [line('rest', ...plan.extra.map(p =>
      button('part', 'part:' + p.itemKey, () => take(p), {
        title: T.openPart(p.label),
        data: { layer: p.layer, testid: 'ontology-reader-part', readerKey: 'part:' + p.itemKey },
      }, occurrenceName(plan, { part: p }), ' ›')))] : [];
    return line('spread', table, comparison?.summary, compare(), pinNotice(), ...rest);
  }

  // One reader per card. Keep only navigation keys across reloads, never old
  // contents or evidence: a newly hidden occurrence must disappear at once.
  function renderSubjectReader({ topic, v2, copy: T, hlText, humanBtn, activateTopic, rerender, focusTargets, jumpKey, topicTitle, topicHead, isCurrent = () => true, activity: input, coverage: coverageInput, decisionRoute, preToolEntry, turnTopic, openHistory, historyBack }) {
    const model = topic.reader;
    const prior = v2.reader?.subjectId === topic.id ? v2.reader : {};
    const frames = Array.from(model.byKey.values());
    const jump = jumpKey && frames.find((f) => f.byKey.has(jumpKey));
    const retained = model.byKey.get(prior.frameKey);
    const fallback = frames.find((f) => f.slice === 'present') || frames.find((f) => f.slice === 'future')
      || model.columns[0].frames[0];
    const slice = jump?.slice || retained?.slice || (!prior.frameKey && prior.slice) || fallback.slice;
    const column = model.columns.find((c) => c.slice === slice);
    const frame = jump || retained || column.frames[0];
    const same = !jump && retained === frame && Boolean(frame) && (!prior.partKey || frame.byKey.has(prior.partKey));
    const activity = frame?.readerOnly && frame.presentation === 'workspace' ? activitySummary(T, input) : null;
    const coverage = frame?.readerOnly && frame.presentation === 'workspace' && !prior.textMode
      ? coverageSummary(T, coverageInput) : null;
    const routes = frame?.readerOnly && frame.presentation === 'workspace' && !prior.textMode
      ? routeSummary(T, decisionRoute) : null;
    const opened = !!(coverage && prior.bundle?.open && !prior.folderOpen);
    let route = null;
    if (same && routes && !opened && !prior.folderOpen && prior.route) {
      const { purpose, event, peer } = prior.route;
      if (typeof purpose === 'string' && Object.hasOwn(T.routeNames, purpose)) {
        const picked = typeof event === 'string' && Object.hasOwn(T.routeTagNames, event) &&
          routes.counts[purpose]?.[event] ? event : '';
        route = { purpose, event: picked, peer: picked && typeof peer === 'string' && peer !== purpose &&
          Object.hasOwn(T.routeNames, peer) ? peer : '' };
      }
    }
    const leaves = [];
    if (opened && Array.isArray(prior.bundle?.selected)) {
      for (const p of prior.bundle.selected) {
        if (p && (p.slot === 0 || p.slot === 1) && coverage.rows.some(row => row.key === p.key)
            && Number.isFinite(p.x) && Number.isFinite(p.y) && !leaves.some(v => v.slot === p.slot || p.key === v.key))
          leaves.push(p);
      }
    }
    // A temporary visit stores only navigation keys, then resolves both sides
    // again. A vanished source cannot supply a title, time, or return target.
    const originFrame = same && !prior.textMode && !prior.checkLayered && prior.historyVisit
      ? model.byKey.get(prior.historyVisit.origin) : null;
    const priorHistory = originFrame && readerHistory(originFrame, turnTopic);
    const returning = priorHistory?.records?.find(row => row.partKey === prior.historyVisit.partKey);
    const historyVisit = returning && (historyMoment(model, originFrame, returning).frame || originFrame) === frame
      ? prior.historyVisit : null;
    const history = openHistory && !prior.textMode ? (historyVisit ? priorHistory : readerHistory(frame, turnTopic)) : null;
    const folderOpen = !!(same && prior.checkLayered && prior.folderOpen && activity?.state === 'ready');
    // Undo retains one ordered list of keys. Losing either side invalidates the whole edit.
    const visiblePin = pin => pin && model.byKey.get(pin.frameKey)?.byKey.has(pin.partKey);
    const pins = (Array.isArray(prior.pins) ? prior.pins : []).filter(visiblePin).slice(0, 2);
    const undo = prior.pinUndo;
    const canUndo = !jump && frame && !prior.textMode && pins.length === prior.pins?.length
      && Array.isArray(undo?.pins) && undo.pins.length <= 2 && undo.pins.every(visiblePin)
      && (undo.action === 'pair' ? pins.length === 2 && undo.pins.length === 0
        : undo.action === 'add' ? undo.pins.length + 1 === pins.length
        : undo.action === 'remove' && undo.pins.length === pins.length + 1 && undo.pins[undo.index]);
    const state = {
      subjectId: topic.id, slice, frameKey: frame?.key, pins, pinUndo: canUndo ? undo : null,
      traceStack: canUndo && undo.action === 'pair' && !!prior.traceStack,
      traceInline: canUndo && undo.action === 'pair' && !!prior.traceInline,
      // Learning how to compare does not depend on the pins still being there.
      traceTried: { host: prior.traceTried?.host === true, codex: prior.traceTried?.codex === true },
      textMode: !!prior.textMode, openCase: same && !!prior.openCase, reverse: same && !!prior.reverse,
      notes: !jump && !!prior.notes, motion: same ? prior.motion : '',
      choosing: same && !!prior.choosing, returnKey: same ? prior.returnKey : null,
      inspection: same ? prior.inspection : null,
      reveal: same ? prior.reveal : null, scrubbed: !!prior.scrubbed, lifted: !!prior.lifted,
      locations: same && Array.isArray(prior.locations) ? prior.locations.filter(([key, pair]) =>
        frame.byKey.has(key) && Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)) : [],
      joined: same && !!prior.joined, touched: same && !!prior.touched, checkLayered: same && !!prior.checkLayered,
      folderOpen, slipKey: folderOpen && activity.rows.some(r => r.key === prior.slipKey) ? prior.slipKey : '',
      receiptWarning: folderOpen && !!prior.receiptWarning,
      historyVisit,
      route, bundle: { open: opened, selected: leaves, notice: opened ? prior.bundle?.notice : null,
        joined: leaves.length === 2 && prior.bundle?.joined === true },
      historyKey: same && !prior.checkLayered && history?.records.some(row => row.partKey === prior.historyKey) ? prior.historyKey : null,
      partKey: jump ? jumpKey : same ? prior.partKey : null, expanded: same ? prior.expanded : null,
      fromKey: jump ? null : prior.fromKey, fromFrame: jump ? null : prior.fromFrame,
      journeyEnd: jump ? null : prior.journeyEnd,
    };
    const chosen = frame?.byKey.get(state.partKey) || frame?.root;
    const atRoot = chosen === frame?.root;
    const nodes = [], details = [];
    const rootKey = 'time:' + slice;
    const from = model.byKey.get(state.fromFrame);
    const origin = from?.byKey.get(state.fromKey);
    const buttons = [];
    const dispatch = (payload, focus, anchorY) => {
      if (v2.reader !== state || !isCurrent()) return;
      v2.reader = { ...state, motion: '', choosing: false, inspection: null, reverse: false, openCase: false, reveal: null, expanded: null, fromKey: null, fromFrame: null, journeyEnd: null, traceStack: false,
        traceInline: false, folderOpen: false, slipKey: '', receiptWarning: false, route: null, ...payload };
      // Flipping a note or pinning the current layer does not end a trip.
      if (!Object.hasOwn(payload, 'journeyEnd') && !Object.hasOwn(payload, 'fromFrame') &&
          v2.reader.frameKey === state.frameKey && v2.reader.partKey === state.partKey && journey?.steps?.length > 1) {
        v2.reader.fromFrame = state.fromFrame;
        v2.reader.fromKey = state.fromKey;
        v2.reader.journeyEnd = detour ? state.journeyEnd : null;
      }
      // A placement compares two observations in just this snapshot.
      if (v2.reader.frameKey !== state.frameKey) {
        v2.reader.checkLayered = false;
        v2.reader.historyKey = payload.historyKey ?? null;
        v2.reader.historyVisit = payload.historyVisit ?? null;
      }
      v2.humanSelectedKey = null;
      v2.jumpMissingKey = null;
      v2.forbidConfirmKey = null;
      v2.pendingHumanFocus = { kind: 'reader', focus };
      if (Number.isFinite(anchorY)) v2.pendingHumanFocus.y = anchorY;
      rerender();
    };
    const button = (type, key, action, attrs, ...children) => {
      const node = el('button', {
        type: 'button', class: 'egd-reader-' + type,
        data: { testid: 'ontology-reader-' + type, readerKey: key },
        onclick: (ev) => { ev?.stopPropagation?.(); action(); },
        ...attrs,
      }, ...children);
      buttons.push(node);
      focusTargets.set(key, node);
      return node;
    };
    const line = (type, ...content) => el('div', { class: 'egd-reader-' + type }, ...content);
    const tag = (type, text) => el('span', { class: 'egd-reader-' + type }, text);
    const selectFrame = (next, focus) => dispatch({
      slice: next.slice, frameKey: next.key, partKey: null,
    }, focus || 'time:' + next.slice);
    // Use the same frame and explicit one-to-one relation for the preview
    // and the jump. A sibling device is never the fallback for a missing one.
    const frameFor = (col) => col === column ? frame : col.frames.find((f) => f.key === frame?.basis)
      || col.frames.find((f) => f.basis === frame?.key) || col.frames[0];
    // A route names the occurrences at each stop, never the identity of a
    // device. Follow one chain only, checking both ends even on a forward trip.
    const journeyBetween = (start, part, end) => {
      if (!start || !part || !end || start === end || start.byKey.get(part.itemKey) !== part) return {};
      const pathTo = (child, ancestor) => {
        const route = [], seen = new Set();
        for (let f = child; f && !seen.has(f); f = model.byKey.get(f.basis)) {
          if (f.partial || f.unverified || f.cancelled || !!f.example !== !!ancestor.example) break;
          if (f === ancestor) return route;
          if (!f.basis || !f.comparable) break;
          seen.add(f);
          route.push(f);
        }
        return null;
      };
      const forward = pathTo(end, start);
      const path = forward ? forward.reverse() : pathTo(start, end);
      if (!path?.length) return {};
      const steps = [];
      let peer = part;
      for (const record of path) {
        const links = [...record.changes, ...record.continued];
        const candidates = links.filter(p => (forward ? p.before : p.after) === peer);
        if (candidates.length !== 1) return {};
        const link = candidates[0];
        peer = forward ? link.after : link.before;
        if (!peer) return { absent: path.length === 1 };
        if (links.some(p => p !== link && (p.before === link.before || p.after === link.after))) return {};
        const previous = model.byKey.get(record.basis);
        if (previous.byKey.get(link.before.itemKey) !== link.before || record.byKey.get(link.after.itemKey) !== link.after ||
            !['continues_as', 'reconfigured_as', 'replaced_by', 'migrates_to'].includes(link.kind)) return {};
        steps.push({ record, link });
      }
      return { peer, steps: forward ? steps : steps.reverse() };
    };
    const peerFor = (next) => {
      if (!next) return {};
      if (next === frame) return { peer: chosen };
      // A missing counterpart can still go back to the exact point of departure.
      if (atRoot) return origin && next === from ? { peer: origin } : {};
      return journeyBetween(frame, chosen, next);
    };
    const moveTo = (next, focus, nextSlice = next?.slice) => {
      if (next === frame && nextSlice === slice) return;
      const partKey = peerFor(next).peer?.itemKey;
      dispatch({
        slice: nextSlice, frameKey: next?.key, partKey, scrubbed: true,
        locations: [], joined: false, touched: false,
        ...(!atRoot ? { fromFrame: frame.key, fromKey: chosen.itemKey }
          : origin && !partKey ? { fromFrame: from.key, fromKey: origin.itemKey } : {}),
      }, focus);
    };
    // Store only the endpoint key for a detour. A reload must establish the
    // route again from the currently visible records before it can return.
    const end = state.journeyEnd ? model.byKey.get(state.journeyEnd.frameKey) : frame;
    const routeToEnd = !atRoot && origin && end && journeyBetween(from, origin, end);
    const detour = state.journeyEnd && routeToEnd?.peer?.itemKey === state.journeyEnd.partKey &&
      routeToEnd?.steps?.some(({record, link}, i) =>
      i < routeToEnd.steps.length - 1 && record === frame && link.after === chosen);
    const journey = detour || (routeToEnd?.peer === chosen && end === frame) ? routeToEnd : null;
    const visitStep = (record, part, returning = false) => dispatch({
      slice: record.slice, frameKey: record.key, partKey: part.itemKey, scrubbed: true,
      locations: [], joined: false, touched: false, fromFrame: from.key, fromKey: origin.itemKey,
      journeyEnd: returning ? null : { frameKey: end.key, partKey: journey.peer.itemKey },
    }, returning ? 'waypoint:' + frame.key : 'journey-back');
    const goBack = () => visitStep(end, journey.peer, true);
    const selectTime = (col) => moveTo(frameFor(col), 'time:' + col.slice, col.slice);
    const descend = (key, focus = 'position') => dispatch({ partKey: key }, focus);
    const proposal = frame && !frame.hasBasis && frame.slice === 'present'
      ? frames.find((f) => f.planned && !f.cancelled && f.basis === frame.key) : null;
    const compared = proposal || frame;
    const previous = compared && model.byKey.get(compared.basis);
    const evidence = (f, part = null) => {
      const key = part?.itemKey || f.key;
      const label = part?.label || f.entry.title;
      const control = humanBtn('egd-reader-evidence', 'ontology-reader-evidence', key,
        { timeSlice: f.slice }, T.evidence);
      control.setAttribute('aria-label', T.selectEvidence(label));
      buttons.push(control);
      return control;
    };
    const trail = [];
    for (let p = chosen; p; p = frame.byKey.get(p.parentKey)) trail.unshift(p);
    const handleKey = (ev) => {
      if (ev.isComposing || ev.keyCode === 229 || ev.ctrlKey || ev.altKey || ev.metaKey) return;
      const ordered = ev.currentTarget?.querySelectorAll?.('button');
      const keys = ordered?.length ? Array.from(ordered).filter(n =>
        !n.closest?.('[inert],[hidden],details:not([open])') && n.getClientRects?.().length !== 0) : buttons;
      const index = keys.indexOf(ev.target);
      const delta = ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 1;
      let action = null;
      if (ev.key === 'Escape') {
        if (state.folderOpen) action = () => dispatch({ folderOpen: !!(state.slipKey || state.receiptWarning) }, 'folder');
        else if (v2.humanSelectedKey) action = () => dispatch({ expanded: state.expanded }, ev.target?.dataset?.readerKey || 'position');
        else if (state.choosing) action = () => dispatch({ openCase: state.openCase }, 'other');
        else if (state.inspection) action = () => dispatch({}, 'photo:' + state.inspection);
        else if (state.expanded) action = () => dispatch({}, state.expanded);
        else if (state.reverse || (state.openCase && !chosen?.parentKey)) action = () => dispatch({}, state.reverse ? 'flip' : 'case');
        else if (detour) action = goBack;
        else if (trail.length > 1) action = () => descend(frame.capture && !state.textMode ? frame.root.itemKey : chosen.parentKey, 'part:' + chosen.itemKey);
        else action = () => focusTargets.get(rootKey)?.focus?.();
      } else if (index >= 0 && ['ArrowLeft', 'ArrowRight'].includes(ev.key)) {
        const pos = model.columns.indexOf(column);
        action = () => selectTime(model.columns[(pos + delta + model.columns.length) % model.columns.length]);
      } else if (index >= 0 && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) {
        const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? keys.length - 1 : (index + delta + keys.length) % keys.length;
        action = () => keys[next].focus?.();
      }
      if (!action) return;
      ev.stopPropagation?.();
      ev.preventDefault?.();
      action();
    };

    if (retained && fallback !== retained && prior.latestKey && prior.latestKey !== fallback.key) {
      nodes.push(el('div', { class: 'egd-reader-update', role: 'status' }, T.updates,
        button('link', 'latest', () => selectFrame(fallback), {}, T.latest)));
      state.latestKey = prior.latestKey;
    } else state.latestKey = fallback.key;
    v2.reader = state;
    if (historyBack && frame?.presentation === 'turn') {
      nodes.push(button('history-back', 'history-back', historyBack, {}, T.historyBack));
    }

    const date = frame?.time && frame.date === T.recordedAt(frame.time) ? frame.time : frame?.date;
    const heading = !frame ? T.empty : frame.capture ? T.capturedAt(frame.time)
      : [frame.example ? T.example : '', frame.status, date, atRoot ? frame.scope : ''].filter(Boolean).join(' · ');
    const visual = !state.textMode && (!!chosen || !frame);
    const summary = el('div', { class: 'egd-reader-summary', role: 'status', data: { testid: 'ontology-reader-summary' } }, heading);
    nodes.push(chosen ? line('intro', summary, button('appearance', 'appearance',
      () => dispatch({ textMode: !state.textMode }, 'appearance'), {}, visual ? T.textMode : T.sceneMode)) : summary);
    const timeBar = el('div', { class: 'egd-reader-times', role: 'group', 'aria-label': T.reading },
      ...model.columns.map((col) => {
        const active = col === column;
        const sample = frameFor(col);
        const match = peerFor(sample);
        const name = atRoot && sample?.manifest ? col.label + ' ' + T.declarationCount(sample.parts.length) : col.label;
        const summary = !sample ? T.noRecord : sample.cancelled ? T.cancelled
          : !atRoot ? match.peer?.label || (match.absent ? T.noItem : T.noMatch)
            : sample.preview || sample.time || T.recordCount(col.frames.length);
        return button('time', 'time:' + col.slice, () => selectTime(col), {
          'aria-pressed': String(active),
          'aria-label': name + ' · ' + summary,
        }, tag('time-name', name), tag(!sample || (!atRoot && !match.peer) ? 'time-missing' : 'time-note', summary));
      }));
    if (!visual && !frame?.capture) nodes.push(timeBar);
    let compact = null;
    if (atRoot && previous && compared.comparable) {
      const pairs = compared.changes.filter((p) => p.kind === 'replaced_by' || p.kind === 'migrates_to');
      const single = compared.changes.filter((p) => p.kind === 'after').map(p => p.after.label);
      if (visual && pairs.length && compared.planned && previous.slice === 'present') {
        compact = line('compact-diff',
          tag('before', T.outline(previous.slice, pairs.slice(0, 2).map(p => p.before.label).join(' · '))),
          tag('after', T.outline(compared.slice, pairs.slice(0, 2).map(p => p.after.label).join(' · '))));
      } else if (pairs.length) compact = line('compact-diff', (compared.planned ? T.slices.future : T.comparison)
        + ' · ' + pairs.slice(0, 2).map(p => p.before.label + ' → ' + p.after.label).join(' · '));
      else if (single.length && compared.manifest) compact = line('compact-diff',
        T.onlyIn(T.slices[compared.slice]) + ' · ' + single.join(' · '));
      if (compact && !visual) nodes.push(compact);
    }
    if (!visual && activity) {
      const { name, note, period, rows } = activity;
      const listing = Array.from(frame.byKey.values()).find(p => p.proof?.role === 'list');
      nodes.push(line('activity-summary', [name, note, period, ...rows.map(row =>
        [row.label + ' ' + row.value, row.known && T.activityHelp[row.key]].filter(Boolean).join(' ')),
        rows.length && (listing ? T.activityRelated(listing.proof.engine) : T.activityAttribution),
        rows.length && T.activityNotReceipt].filter(Boolean).join(' · ')));
    }
    if (!visual && column.frames.length > 1) {
      nodes.push(el('div', { class: 'egd-reader-versions', role: 'group', 'aria-label': T.versions },
        ...column.frames.map((f, i) => button('version', 'version:' + f.key,
          () => selectFrame(f, 'version:' + f.key), { 'aria-pressed': String(f === frame) },
          [f.cancelled ? f.status : '', f.time || f.date || T.version(i + 1)].filter(Boolean).join(' · ')))));
    }
    const wrap = () => el('section', {
      class: 'egd-ontology-reader' + (visual ? ' egd-reader-visual' : ''), 'aria-label': T.name, onkeydown: handleKey,
      data: { testid: 'ontology-reader', slice, planned: String(Boolean(frame?.planned)), cancelled: String(Boolean(frame?.cancelled)) },
    }, ...nodes);
    if (!frame) {
      if (visual) {
        const back = origin && from ? from : fallback;
        const copy = T.emptySlot[slice];
        const empty = el('div', { class: 'egd-reader-table', data: { testid: 'ontology-reader-empty' } },
          timeBar, line('blank', tag('paperclip', ''), copy,
            button('restore', 'restore', () => selectTime(model.columns.find(c => c.slice === back.slice)),
              {}, T.enter(T.slices[back.slice]), ' ↗')));
        nodes.push(empty);
      }
      return wrap();
    }
    let mountJourney;
    if (journey) {
      const { steps, peer } = journey;
      const identity = steps.every(({ link }) => link.kind === 'continues_as') &&
        pinIdentity(model, { record: from, part: origin }, { record: end, part: peer }, T);
      const caution = identity && identity.state !== 'continued' ? identity.text : '';
      if (steps.length > 1) {
        const first = model.byKey.get(steps[0].record.basis);
        const stops = [first, ...steps.map(s => s.record)];
        const unified = visual && !sectionParts(frame) && stops.length <= 4 &&
          stops.length === model.timeline?.length && stops.every((f, i) => model.timeline[i] === f);
        const display = p => p.placeOrdinal ? T.numberAt(p.label, p.placeOrdinal) : p.label;
        const names = [display(steps[0].link.before), ...steps.map(s => display(s.link.after))];
        const renamed = names.some(name => name !== names[0]);
        const times = stops.map(f => f.time || f.date || T.slices[f.slice]);
        // Keep the date in the heading for a same-day trip. Reveal seconds
        // before numbering records that share the same displayed clock.
        const day = /^(\d{4}\.\d{2}\.\d{2} )\d{2}:\d{2}$/.exec(times[0])?.[1];
        const short = unified && day && times.every(t => t.startsWith(day));
        const clocks = stops.map((f, i) => {
          const value = times[i];
          const seconds = times.indexOf(value) !== times.lastIndexOf(value) && Number.isSafeInteger(f.at) && f.at >= 0 &&
            / \d{2}:\d{2}$/.test(value) ? ':' + String(Math.floor(f.at / 1000) % 60).padStart(2, '0') : '';
          return (short ? value.slice(day.length) : value) + seconds;
        });
        if (unified && date) {
          summary.textContent = [frame.example ? T.example : '', frame.status, short ? day.trim() : ''].filter(Boolean).join(' · ');
        }
        const markers = stops.map((record, i) => {
          const link = steps[i - 1]?.link;
          const move = link && placementChanges(model, record, T).find(p => p.after === link.after);
          const relation = move ? 'placement' : link?.kind;
          const label = move ? T.placementChange : link ? (caution ? T.linkedRecords : T.link[relation]) : '';
          const clock = clocks[i];
          const shown = clocks.indexOf(clock) !== clocks.lastIndexOf(clock) ? T.sameMinuteStep(clock, i + 1) : clock;
          const when = record.planned && times[i] !== T.slices.future ? T.slices.future + ' · ' + shown : shown;
          const contents = [];
          if (label) contents.push(tag(unified && relation === 'continues_as' ? 'sr' : 'step-change', label));
          contents.push(tag('step-clock', when));
          if (renamed && (!i || names[i] !== names[i - 1])) contents.push(tag('step-label', names[i]));
          const data = relation ? { relation } : {};
          if (detour && end === record) {
            return button('journey-back', 'journey-back', goBack, {
              title: T.revisit(when), 'aria-label': T.revisit(when),
              data: { ...data, testid: 'ontology-reader-journey-back', readerKey: 'journey-back', return: 'true' },
            }, ...contents);
          }
          if (!i || i === steps.length || record === frame) {
            return el('span', { class: 'egd-reader-step', data,
              'aria-current': record === frame ? 'step' : null }, ...contents);
          }
          const key = 'waypoint:' + record.key;
          const title = T.visitStep(when, names[i]);
          return button('waypoint', key, () => visitStep(record, link.after), {
            title, 'aria-label': title + ' · ' + label,
            data: { ...data, testid: 'ontology-reader-waypoint', readerKey: key },
          }, ...contents);
        });
        const holder = el('div', { class: 'egd-reader-journey', role: 'group', 'aria-label': T.travel,
          data: { testid: 'ontology-reader-journey', unified: String(unified), count: String(stops.length) } });
        const mount = dial => {
          if (dial) holder.appendChild(dial);
          holder.appendChild(line('steps', ...markers));
          if (caution) holder.appendChild(tag('step-caution', caution));
        };
        if (unified) mountJourney = mount;
        else mount();
        nodes.push(holder);
      } else {
        const transition = steps[0].link;
        const phase = frame.planned || from.planned ? T.slices.future : T.comparison;
        (visual ? details : nodes).push(line('transition', phase + ' · ' + (caution || T.link[transition.kind]) + ' · '
          + transition.before.label + ' → ' + transition.after.label));
      }
    } else if (origin && atRoot) (visual ? details : nodes).push(line('transition', T.noLink(origin.label)));
    if (frame.entry.bodyText) (visual ? details : nodes).push(line('body', ...hlText(frame.entry.bodyText)));
    const source = (f, part, title) => {
      const prov = f.entry.parts.find((p) => p.itemKey === part.itemKey)?.provenance;
      const text = part.proof?.source || (!prov?.isSeed && prov?.originLine)
        || (!f.entry.provenance?.isSeed && f.entry.provenance?.originLine) || (f.example ? T.example : T.unknownSource);
      return line('source', tag('caption', title), tag('source-text',
        [part.label, part.proof ? '' : f.date, text].filter(Boolean).join(' · ')), evidence(f, part));
    };
    const moves = placementChanges(model, compared, T);
    if (atRoot && !frame.cancelled) {
      const differences = [...compared.changes, ...moves];
      const count = differences.length;
      const caption = !previous ? (frame.hasBasis ? T.previousMissing : T.unpaired)
        : !compared.comparable ? T.unlinked : compared.planned ? ''
          : compared.manifest ? T.slices[previous.slice] + ' ' + T.itemCount(previous.parts.length)
            + ' → ' + T.slices[compared.slice] + ' ' + T.itemCount(compared.parts.length)
            : count ? T.changes(count) : T.noChanges;
      const title = proposal ? T.expected : frame.planned ? T.proposed : frame.readerOnly ? T.difference : T.comparison;
      const diff = [line('change-title', tag('caption', title), ...(caption ? [tag('note', caption)] : []))];
      if (previous) {
        const target = proposal || previous;
        diff.push(button('basis', 'basis', () => selectFrame(target), {},
          [proposal ? T.seePlan : T.previous + ' · ' + T.slices[previous.slice], target.time || target.date]
            .filter(Boolean).join(' · '), tag('chevron', '›')));
        for (const [i, change] of differences.entries()) {
          const before = change.before, after = change.after, kind = change.kind;
          const key = 'change:' + i;
          const expanded = state.expanded === key;
          const relation = kind === 'placement' ? T.placementChange
            : kind === 'before' ? T.onlyIn(T.slices[previous.slice])
            : kind === 'after' ? T.onlyIn(T.slices[compared.slice]) : T.link[kind];
          const label = before && after && before.label !== after.label
            ? before.label + ' → ' + after.label : (before || after).label;
          diff.push(button('change', key, () => dispatch({ expanded: expanded ? null : key }, key),
            { 'aria-expanded': String(expanded) }, tag('relation', relation), tag('change-name', change.path ? label + ' · ' + change.path : label), tag('chevron', expanded ? '⌃' : '⌄')));
          if (expanded) diff.push(line('sources',
            ...(before ? [source(previous, before, T.slices[previous.slice])] : []),
            ...(after ? [source(compared, after, T.slices[compared.slice])] : [])));
        }
        if (compared.unlinked.length) {
          const expanded = state.expanded === 'uncertain';
          diff.push(button('change', 'uncertain', () => dispatch({ expanded: expanded ? null : 'uncertain' }, 'uncertain'),
            { 'aria-expanded': String(expanded) }, tag('note', T.uncertain + ' · ' + compared.unlinked.map((p) => p.name).join(', ')),
            tag('chevron', expanded ? '⌃' : '⌄')));
          if (expanded) {
            const row = (name, left, right) => line('unlinked-row', tag('caption', name), tag('path', left), tag('path', right));
            diff.push(line('sources', row(T.concept, T.slices[previous.slice], T.slices[compared.slice]),
              ...compared.unlinked.map((p) => row(p.name, p.before, p.after))));
          }
        }
      }
      details.push(line('changes', ...diff));
    }
    if (!chosen) {
      nodes.push(line('note', T.emptyTree), evidence(frame));
      return wrap();
    }
    const scenePlan = visual ? readerScenePlan(frame, chosen) : null;
    const path = trail.length > 4 ? [trail[0], null, ...trail.slice(-2)] : trail;
    if (!atRoot) {
      if (!visual || (!frame.capture && !mountJourney && (sectionParts(frame) || scenePlan.shape !== 'layers'))) topicTitle.textContent = chosen.placeOrdinal ? T.numberAt(chosen.label, chosen.placeOrdinal) : chosen.label;
      const nav = el('nav', { class: 'egd-reader-trail', 'aria-label': T.trail, onkeydown: handleKey },
        button('back', 'back', () => descend(chosen.parentKey, 'part:' + chosen.itemKey),
          { title: T.back, 'aria-label': T.back }, '‹'),
        ...path.slice(0, -1).flatMap((p) => [
          p ? button('crumb', 'crumb:' + p.itemKey, () => descend(p.itemKey), {},
            p.placeOrdinal ? T.numberAt(p.label, p.placeOrdinal) : p.label) : tag('note', '…'),
          tag('separator', '›'),
        ]));
      if (visual) details.push(nav);
      else if (typeof topicHead.prepend === 'function') topicHead.prepend(nav);
      else topicHead.appendChild(nav);
    }
    // Two visible levels give context even in the dock. Deeper paths are
    // reached by zooming into a part, keeping the breadcrumb above the boxes.
    const changedParts = new Set(frame.changes.map((c) => c.after?.itemKey).filter(Boolean));
    if (compared === frame) for (const move of moves) changedParts.add(move.after.itemKey);
    const isSetting = p => p.proof?.category === T.settingsType;
    const box = (part, depth) => {
      const isCurrent = part === chosen;
      const ordered = [...part.children].sort((a, b) => Number(a.layer === 'physical') - Number(b.layer === 'physical'));
      const parts = depth < 2 ? ordered : [];
      const preview = [];
      if (!parts.length && ordered.length) {
        for (const layer of ['virtual', 'physical', 'settings']) {
          const members = ordered.filter((p) => isSetting(p) ? layer === 'settings' : p.layer === layer);
          if (!members.length) continue;
          const names = members.slice(0, 4).map((p) => p.label);
          if (members.length > 4) names.push(T.also(members.length - 4));
          preview.push(line('preview', tag('layer', layer === 'settings' ? T.declarations : T.layer[layer]), tag('inside', names.join(' · '))));
        }
      }
      const typed = !frame.manifest && part.proof?.category;
      const kind = typed ? [T.layer[part.layer], typed].join(' · ') : T.layer[part.layer];
      const status = !isCurrent && typed && part.proof.confirmed;
      const address = part.placeOrdinal ? T.numberAt(part.label, part.placeOrdinal) : part.label;
      const name = el('span', { class: 'egd-reader-label' }, ...hlText(address));
      const head = typed ? [el('span', { class: 'egd-reader-identity' },
        tag('layer', kind), name, ...(status ? [tag('fact', status)] : []))] : [tag('layer', kind), name];
      if (!isCurrent && frame.manifest && frame.changes.some(c => c.kind === 'after' && c.after === part)) {
        head.push(tag('caption', T.onlyIn(T.slices[frame.slice])));
      }
      const title = isCurrent
        ? el('div', { class: 'egd-reader-position', tabindex: '-1', data: { testid: 'ontology-reader-position', readerKey: 'position' } }, ...head, evidence(frame, part))
        : button('part', 'part:' + part.itemKey, () => descend(part.itemKey), {
          'aria-label': [T.openPart(address), typed && kind, status].filter(Boolean).join(' · '),
        }, ...head, tag('chevron', '›'));
      if (isCurrent) focusTargets.set('position', title);
      const split = !frame.manifest && parts.some(isSetting) && parts.some(p => !isSetting(p));
      const group = members => line('children', ...members.map(p => box(p, depth + 1)));
      const children = split
        ? [group(parts.filter(p => !isSetting(p))), line('settings', T.declarations), group(parts.filter(isSetting))]
        : parts.length ? [group(parts)] : [];
      return el('div', { class: 'egd-reader-box', data: {
        testid: 'ontology-reader-box', layer: part.layer, depth: String(depth), itemKey: part.itemKey,
        change: String(changedParts.has(part.itemKey)),
      } }, title, ...preview, ...children);
    };
    const composition = visual ? null : box(chosen, 0);
    if (frame.continued.length && atRoot) {
      const expanded = state.expanded === 'continued';
      const text = T.continued(frame.continued.length);
      details.push(button('link', 'continued', () => dispatch({ expanded: expanded ? null : 'continued' }, 'continued'),
        { 'aria-expanded': String(expanded) }, tag('caption', text),
        tag('path', frame.continued.map(p => p.after.label).slice(0, 4).join(' · ')), tag('chevron', expanded ? '⌃' : '⌄')));
      const basis = model.byKey.get(frame.basis);
      if (expanded && basis) for (const pair of frame.continued) {
        details.push(line('sources', source(basis, pair.before, T.slices[basis.slice]), source(frame, pair.after, T.slices[frame.slice])));
      }
    }
    if (chosen.concept && chosen.concept !== chosen.label) details.push(line('concept', tag('caption', T.concept), tag('concept-label', chosen.concept)));
    if (frame.manifest && !atRoot) details.push(line('concept', tag('caption', T.recordHere), tag('concept-label', T.declarationOf(chosen.label))));
    const links = chosen.links;
    if (links.length) details.push(line('links', tag('caption', T.links),
      ...links.map((link, i) => button('link', 'link:' + i, () => descend(link.key), {},
        tag('caption', T.link[link.kind]), link.label, tag('chevron', '›')))));
    if (chosen.proof) {
      const proof = chosen.proof;
      details.push(line('proof', tag('caption', proof.result), tag('source-text', proof.source),
        ...(proof.note ? [tag('note', proof.note)] : [])));
      if (proof.statements.length) details.push(line('proof', tag('caption', T.documents),
        ...proof.statements.map((text) => tag('source-text', text))));
    }
    const places = (model.locations.get(chosen.conceptId) || []).filter((p) => p.key !== chosen.itemKey);
    const visit = (p, returning = false) => {
      const next = { subjectId: p.subjectId, frameKey: p.frameKey, slice: p.slice, partKey: p.key,
        returnKey: returning ? null : chosen.itemKey, motion: 'pick' };
      if (p.subjectId === topic.id) dispatch(next, 'position');
      else activateTopic(p.subjectId, { kind: 'reader', focus: 'position' }, next);
    };
    if (places.length && !atRoot) {
      details.push(line('places', tag('caption', T.other(chosen.concept || chosen.label, places.length)),
        ...places.map((p) => {
          const labels = [p.label];
          for (let a = p.parent; a; a = a.parent) labels.unshift(a.label);
          const route = labels.join(' › ');
          const time = [p.cancelled ? T.cancelled : T.slices[p.slice], p.time].filter(Boolean).join(' · ');
          const go = () => visit(p);
          const place = frame.readerOnly && labels.length > 1
            ? el('span', { class: 'egd-reader-identity' }, tag('label', p.label), tag('path', labels.slice(0, -1).join(' › ')))
            : tag('path', route);
          return button('place', 'place:' + p.key, go, { title: route }, tag('caption', time), place, tag('chevron', '›'));
        })));
    }
    if (visual) {
      const { pinUndo } = state;
      const pinNotice = (inline = null, samples = null) => {
        if (!pinUndo) return null;
        const added = pinUndo.action === 'add';
        const paired = pinUndo.action === 'pair';
        const restore = () => {
          if (!pinUndo.pins.every(visiblePin) || !pins.every(visiblePin)) return;
          const focus = paired && frame.key === pins[0].frameKey ? 'part:' + pins[0].partKey
            : pinUndo.pins.length ? 'pin:' + (added ? 0 : pinUndo.index) : 'position';
          dispatch({ pins: pinUndo.pins, pinUndo: null, openCase: state.openCase }, focus,
            paired && focus.startsWith('part:') ? pinUndo.anchorY : undefined);
        };
        inline?.addEventListener('keydown', e => {
          if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          e.stopPropagation();
          restore();
        });
        if (samples) {
          // Detach the small comparison by pulling the records out of the
          // note. The stationary edge is the boundary, even as the hand moves.
          const outside = ({ bounds: b, x, y }, dx, dy) => b && Math.hypot(dx, dy) >= 44 &&
            (x + dx < b.left - 12 || x + dx > b.right + 12 || y + dy < b.top - 12 || y + dy > b.bottom + 12);
          readerDrag(samples, e => ({ x: e.clientX, y: e.clientY, bounds: inline.getBoundingClientRect?.() }),
            (start, dx, dy) => {
              samples.dataset.detach = String(!!outside(start, dx, dy));
              samples.style.translate = dx + 'px ' + dy + 'px';
            }, (start, cancelled, e) => {
              delete samples.dataset.detach;
              samples.style.translate = '';
              if (!cancelled && outside(start, e.clientX - start.x, e.clientY - start.y)) restore();
            });
        }
        return el('div', { class: 'egd-reader-pin-notice', role: 'status',
          data: { testid: 'ontology-reader-pin-notice', action: pinUndo.action } },
          ...(inline ? [] : [paired ? T.tracePair : added ? T.pinAdded : T.pinRemoved, ' · ']),
          button('pin-undo', 'pin-undo', restore, {}, T.undoPin));
      };
      const spread = renderReaderTable({ T, frame, chosen, atRoot, column, model, frameFor, peerFor, selectTime, moveTo, activity, history, openHistory,
        state, dispatch, descend, button, line, tag, evidence, focusTargets, places, visit, timeBar, compact, pinNotice, mountJourney, plan: scenePlan,
        isCurrent: () => v2.reader === state && isCurrent() });
      nodes.push(spread);
      // Only the same host read can provide the small companion envelope.
      if (coverage) nodes.push(coverageFolder({ T, summary: coverage,
        activity: input?.readAt === coverageInput.readAt ? activity : null, state, button, tag, line,
        dispatch, focusTargets, model, panel: spread }));
      if (routes) nodes.push(routePockets({ T, summary: routes, button, line, tag, state, dispatch }));
      if (frame.readerOnly && frame.presentation === 'workspace' && preToolEntry) {
        const strip = entryStrip(T, preToolEntry, tag, line, !!routes);
        if (strip) nodes.push(strip);
      }
      if (!frame.capture && !state.choosing && frame.parts.length && !state.pins.length && !pinUndo && !sectionParts(frame)) nodes.push(tag('gesture', T.tryPin));
      if (details.length) {
        const notes = el('details', { class: 'egd-reader-notes', open: state.notes || !!state.expanded,
          ontoggle: e => { state.notes = e.currentTarget.open; } },
          el('summary', {}, T.openNotes), line('details', ...details));
        nodes.push(notes);
      }
    } else nodes.push(line('layout', composition, ...(details.length ? [line('details', ...details)] : [])));
    return wrap();
  }
  return renderSubjectReader;
}

// Development records are an independent view. Fetch and authorization are
// owned by the card; no private graph or write callback reaches this panel.
export function renderWikiReaderPanel({ host, graph, mapV2, state, el, renderSubjectReader, isCurrent }) {
  const T = mapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  const make = mapV2.buildOntologyWorldLoopModel || mapV2.buildOntologyHumanModel;
  if (!isCurrent() || graph?.readerOnly !== true || graph?.mapV2 !== true || !Array.isArray(graph.readerEvidence)) return;
  const list = make(graph, {}).topics;
  const topicMap = new Map();
  const resolve = id => {
    if (!topicMap.has(id)) {
      const focused = make(graph, { subjectId: id }).focusedTopic;
      const reader = focused?.reader;
      if (focused?.id !== id || !reader || !reader.timeline?.every(f => f.readerOnly)) return null;
      topicMap.set(id, focused);
    }
    return topicMap.get(id);
  };
  const topics = list.map(t => ({ id: t.id, label: t.label,
    priority: t.label === T.workspaceHooks ? 3 : t.label === T.workspace ? 2 : t.label === T.sessionTitle ? 1 : 0 }));
  mountOntologyReaderPanel({ host, topics, resolve, state, el, renderSubjectReader, isCurrent, T,
    activity: graph.readerActivity ?? null, coverage: graph.readerCoverage, decisionRoute: graph.readerDecisionRoute,
    preToolEntry: graph.readerPreToolEntry, needsRecheck: graph.readerNeedsRecheck === true });
}

// This is also the navigation and evidence UI for an offline snapshot. Only
// navigation keys survive a reload, so removed records cannot be displayed.
export function mountOntologyReaderPanel({ host, topics, resolve, state, el, renderSubjectReader, isCurrent, T, activity, coverage, decisionRoute, preToolEntry, standalone = false, needsRecheck = false }) {
  if (state.reader?.bundle || state.reader?.route) state.reader = { ...state.reader, bundle: null, route: null };
  if (state.reader?.pinUndo || state.reader?.folderOpen || state.reader?.historyKey || state.reader?.historyVisit) {
    state.reader = { ...state.reader, pinUndo: null, folderOpen: false, slipKey: '', receiptWarning: false, historyKey: null, historyVisit: null };
  }
  const saved = state.topics instanceof Map ? state.topics : (state.topics = new Map());
  const ids = new Set(topics.map(t => t.id));
  // A refresh can hide a pin even while its topic is in the background.
  for (const [id, prior] of saved) {
    if (prior?.historyKey || prior?.historyVisit || prior?.bundle || prior?.route)
      saved.set(id, { ...prior, historyKey: null, historyVisit: null, bundle: null, route: null });
    if (!ids.has(id)) saved.delete(id);
    else if (prior.pins?.length) {
      const model = resolve(id)?.reader;
      const pins = prior.pins.filter(pin => model?.byKey.get(pin.frameKey)?.byKey.has(pin.partKey));
      saved.set(id, { ...prior, pins, historyKey: null, historyVisit: null, bundle: null, route: null });
    }
  }
  const label = title => title === T.workspaceHooks ? T.titleWork : title === T.sessionTitle ? T.titleList :
    title === T.turnTitle ? T.titleTurn : title;
  const order = [...topics].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  const guide = standalone && host.parentNode?.querySelector?.('header.practice > button.practice-guide');
  const empty = () => {
    host.textContent = '';
    host.appendChild(el('p', { role: 'status' }, needsRecheck === true ? T.sourceRecheck : T.sourceEmpty));
  };
  let current = (ids.has(state.active) ? resolve(state.active) : null) || (order.length && resolve(order[0].id));
  if (!current) { state.reader = null; empty(); return; }
  if (state.reader?.subjectId !== current.id) state.reader = saved.get(current.id);
  saved.delete(current.id);
  const press = (text, action, props = {}) => el('button', { type: 'button', onclick: event => {
    event?.stopPropagation?.();
    if (isCurrent()) action(event);
  }, ...props }, text);
  // Only this mount can return to a comparison. Refresh drops both the
  // temporary origin and its selection, including those on inactive topics.
  let returnTo = null;
  const go = (id, focus, destination = null, origin = null) => {
    if (!isCurrent() || !ids.has(id)) return;
    const topic = resolve(id);
    if (!topic || (destination && !topic.reader.byKey.get(destination.frameKey)?.byKey.has(destination.partKey))) return;
    returnTo = origin;
    if (id !== current.id) {
      if (state.reader?.subjectId === current.id) saved.set(current.id, { ...state.reader, pinUndo: null,
        folderOpen: false, slipKey: '', receiptWarning: false, route: null });
      const prior = saved.get(id);
      state.reader = destination ? { ...destination, pins: prior?.pins } : prior;
      saved.delete(id);
    }
    current = topic;
    state.pendingHumanFocus = focus;
    render();
  };
  function render() {
    if (!isCurrent()) return;
    state.active = current.id;
    const focusTargets = new Map();
    if (guide) focusTargets.set('trace-guide', guide);
    const topicTitle = el('div', { class: 'egd-reader-topic-title' }, current.label);
    const topicHead = el('div', { class: 'egd-reader-topic-head' }, topicTitle);
    const proof = el('aside', { class: 'egd-reader-origin', hidden: true, tabindex: '-1', role: 'region',
      'aria-label': T.evidence, data: { testid: 'ontology-reader-origin' } });
    const humanBtn = (cls, testid, key, data, title) => press(title, e => {
      const anchor = e.currentTarget;
      const owner = current.reader.timeline.find(f => f.byKey.has(key));
      const item = owner?.byKey.get(key);
      if (!item) return;
      let closing = false;
      const close = () => {
        if (!isCurrent() || proof.hidden || closing) return;
        closing = true;
        // Keep the active button in layout through the end of the native click.
        // A topic change or a new evidence selection cancels the old dismissal.
        const finish = () => {
          if (!isCurrent() || proof.isConnected === false || proof.onkeydown !== onKey || proof.hidden) return;
          const focused = proof.ownerDocument?.activeElement;
          const stillHere = !focused || focused === proof.ownerDocument?.body || proof.contains?.(focused);
          if (stillHere && anchor?.isConnected !== false) anchor?.focus?.({ preventScroll: true });
          if (proof.onkeydown === onKey) proof.hidden = true;
        };
        const win = proof.ownerDocument?.defaultView;
        if (win?.requestAnimationFrame) win.requestAnimationFrame(finish);
        else finish();
      };
      const onKey = ev => {
        if (ev.key !== 'Escape' || ev.isComposing) return;
        ev.stopPropagation();
        close();
      };
      const rows = item.proof ? [item] : item === owner.root ? owner.parts.filter(p => p.proof) : [];
      proof.textContent = '';
      proof.appendChild(press(T.close, close, { class: 'egd-reader-origin-close', data: { testid: 'ontology-reader-origin-close' } }));
      proof.appendChild(el('strong', {}, item.label));
      if (!rows.length) proof.appendChild(el('p', {}, T.noProofHere));
      for (const p of rows) {
        proof.appendChild(el('div', { class: 'egd-reader-origin-proof' },
          ...(rows.length > 1 ? [el('strong', {}, p.label)] : []), el('div', {}, p.proof.source),
          el('div', {}, p.proof.result), ...(p.proof.note ? [el('div', {}, p.proof.note)] : [])));
      }
      proof.hidden = false;
      proof.onkeydown = onKey;
      proof.focus?.({ preventScroll: true });
      proof.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }, { class: cls, data: { testid, ...data } });
    const source = current;
    const turns = current.label === T.workspaceHooks ? topics.filter(t => t.label === T.turnTitle) : [];
    const turnTopic = turns.length === 1 && ids.has(turns[0].id) ? resolve(turns[0].id) : null;
    const openHistory = (history, row) => {
      if (current !== source || state.reader?.historyKey !== row.partKey || history.subjectId !== turnTopic?.id) return;
      go(history.subjectId, { focus: 'history-back' },
        { subjectId: history.subjectId, frameKey: history.frameKey, partKey: row.partKey },
        { id: current.id, focus: 'history-' + row.role, target: history.frameKey,
          y: focusTargets.get('history-' + row.role)?.getBoundingClientRect?.().top });
    };
    const origin = returnTo;
    const historyBack = origin && state.reader?.frameKey === origin.target ? () => {
      if (origin === returnTo && current === source) go(origin.id, { focus: origin.focus, y: origin.y });
    } : null;
    const section = renderSubjectReader({ topic: current, v2: state, copy: T, hlText: s => [s], humanBtn, turnTopic, openHistory, historyBack,
      activateTopic: go, rerender: render, focusTargets, jumpKey: null, topicTitle, topicHead, isCurrent, activity, coverage, decisionRoute, preToolEntry });
    const nav = el('nav', { class: 'egd-reader-subjects', 'aria-label': T.subjectsLabel },
      ...order.map(t => press(label(t.label), () => go(t.id, { focus: 'dial' }), {
        'aria-pressed': String(t.id === current.id), title: t.label,
        data: { testid: 'ontology-reader-subject' },
      })));
    host.textContent = '';
    if (order.length > 1 || topicTitle.textContent !== label(current.label)) host.appendChild(nav);
    if (needsRecheck === true) host.appendChild(el('small', { data: { testid: 'ontology-reader-recheck' } },
      standalone ? T.savedPartial : T.sourcePartial));
    host.appendChild(topicHead);
    host.appendChild(section);
    host.appendChild(proof);
    const placement = focusTargets.get('trace-placement');
    if (placement) {
      const { spread, anchor, result, place } = placement;
      // Keep the finding beside the actual drop target, including after a
      // resize or a canvas zoom. Do not shift the scene to reveal the board.
      place();
      const Watch = host.ownerDocument?.defaultView?.ResizeObserver;
      if (Watch) {
        const watcher = new Watch(() => result.isConnected ? place() : watcher.disconnect());
        for (const node of [spread, result, anchor]) watcher.observe(node);
      }
    }
    const key = state.pendingHumanFocus?.focus;
    const priorY = state.pendingHumanFocus?.y;
    state.pendingHumanFocus = null;
    if (key) {
      const focus = focusTargets.get(key) || focusTargets.get('position');
      focus?.focus?.({ preventScroll: true });
      // A history return or Undo can replace the whole layout. Restore the
      // source in the reader's own scroll area before checking visibility.
      if (Number.isFinite(priorY) && focus?.getBoundingClientRect) {
        // Only the exported document owns its page scroll. The shell owns
        // the outer viewport when the reader lives inside a card.
        let scroller = standalone && focus.ownerDocument?.scrollingElement;
        for (let node = focus.parentElement; node && node !== focus.ownerDocument?.body; node = node.parentElement) {
          if (node.scrollHeight <= node.clientHeight ||
              !/^(auto|scroll)$/.test(node.ownerDocument?.defaultView?.getComputedStyle?.(node).overflowY)) continue;
          scroller = node;
          break;
        }
        if (scroller) scroller.scrollTop += focus.getBoundingClientRect().top - priorY;
      }
      // A return from another topic replaces the whole scroller. Expose the
      // comparison and its controls together if focus would be off screen.
      if (key === 'stack' || key.startsWith('pin:')) {
        // A direct drop can create the board below the entire time rail.
        // Show the result before focusing a control on a short screen.
        const board = focus?.closest?.('.egd-reader-board');
        board?.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
        focus?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      } else if (key === 'trace-open') {
        // A keyboard drop can reach a time point outside the viewport.
        // Leave an already visible result anchored at the drop location.
        const result = focus?.closest?.('.egd-reader-trace-result');
        (result || focus)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      } else if (key.startsWith('part:') && !state.reader?.pins?.length) {
        focus?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      } else if (key.startsWith('route:') || key.startsWith('route-tag:')) {
        const tray = focus?.closest?.('.egd-reader-routes');
        (tray || focus)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        focus?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      } else if (key === 'bundle-handle' || key === 'bundle-join' || key.startsWith('leaf:')) {
        const folder = focus?.closest?.('.egd-reader-bundle');
        (folder || focus)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      } else if (key === 'dial' || key.startsWith('history-')) {
        const box = focus?.closest?.('.egd-reader-history');
        (box || focus)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
    }
  }
  render();
}
