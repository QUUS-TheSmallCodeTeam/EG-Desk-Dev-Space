// Presentation boundary shared by the Firefox card and a read-only offline
// snapshot. The host supplies its DOM constructors, visible view model and
// navigation callbacks. No bridge, storage, or global app state enters here.
export function createOntologyReaderView({ el, svgEl }) {
  // The checked settings a workspace can hold, in the order they are joined.
  const settingRoles = ['codex', 'antigravity', 'claude'];

  // Where the mouse last moved or pressed on a reader. The scene also moves below one that rests, when it
  // is drawn again or a sheet slides back. What comes to lie under the pointer that way was not pointed at.
  let lastSeen = null;
  const slidUnder = e => Boolean(lastSeen) && Math.abs(e.screenX - lastSeen[0]) < 2 && Math.abs(e.screenY - lastSeen[1]) < 2;
  const watchPointer = root => {
    const note = e => { if (Number.isFinite(e.screenX)) lastSeen = [e.screenX, e.screenY]; };
    for (const event of ['pointermove', 'pointerdown']) root.addEventListener(event, note, true);
    return root;
  };

  // A time coordinate owns a pair of parallel planes. Geometry is shared by
  // the live view, the saved copy, the controls and the edges. The camera
  // offset is applied to both layers, never by exchanging the layers.
  function readerSpace({ frame, model, frameFor, chosen, atRoot, state, tight = false, single = false }) {
    const available = model.columns.map(frameFor).filter(f => f?.root);
    const views = !single && available.includes(frame) ? available : [frame];
    const index = views.indexOf(frame);
    const left = index, right = views.length - index - 1;
    const inset = count => count ? (tight ? 52 : 149) + (count - 1) * (tight ? 22 : 70) : tight ? 14 : 38;
    const start = inset(left), end = 800 - inset(right);
    const taper = (end - start) * (tight ? .068 : .124);
    const pov = !atRoot && chosen?.layer === 'physical' ? 'physical'
      : !atRoot && chosen?.layer === 'virtual' ? 'virtual'
      : state.pov === 'physical' ? 'physical' : 'virtual';
    const depth = tight ? 92 : 82;
    const tilt = tight ? 13 : 27;
    // A side sheet rises away from the active time. Its far corner stays in
    // the drawing in either view, however many times lie on that side.
    const margin = tight ? 18 : 31;
    const rise = count => Math.min(tilt * count, margin - 5);
    const back = (pov === 'physical' ? 0 : depth) + margin;
    const height = tight ? 308 : 316;
    const centre = (start + end) / 2;
    const cells = views.map((record, i) => {
      const offset = i - index, sign = Math.sign(offset);
      const position = sign < 0 ? 'left' : sign > 0 ? 'right' : 'center';
      const count = sign < 0 ? left : right;
      const portion = count <= 1 ? 1 : Math.abs(offset) === 1 ? .56 : .44;
      const width = (inset(count) - (tight ? 14 : 12)) * portion;
      const side = sign < 0 ? start : end;
      const near = (Math.abs(offset) > 1 ? 1 - portion : 0);
      const point = (u, v, layer) => {
        const y = back + (layer === 'physical' ? depth : 0) + height * v;
        const edge = taper * (1 - v);
        if (!offset) return [start + edge + u * (end - start - edge * 2), y];
        const d = sign < 0 ? 1 - u : u;
        const inner = side - sign * edge;
        const t = near + d * portion;
        return [inner + sign * ((width / portion + edge * .82) * t + 8), y - t * rise(count)];
      };
      const box = (u, v, w, h, layer) => [point(u - w / 2, v - h / 2, layer), point(u + w / 2, v - h / 2, layer),
        point(u + w / 2, v + h / 2, layer), point(u - w / 2, v + h / 2, layer)];
      return { record, position, point, box, offset, sign };
    });
    return { pov, cells, active: cells[index], centre, tight, depth, height, start, end };
  }

  const readerTight = plane => Boolean(plane.clientWidth && plane.clientWidth < 545);

  function readerPoint([x, y]) {
    return Math.round(x * 100) / 100 + ',' + Math.round(y * 100) / 100;
  }

  function readerSheetArt(space) {
    const svg = svgEl('svg', { viewBox: '0 0 800 540', preserveAspectRatio: 'none', focusable: 'false',
      'aria-hidden': 'true', class: 'egd-reader-perspective', width: '100%', height: '100%',
      data: { testid: 'ontology-reader-perspective', pov: space.pov } });
    for (const layer of ['physical', 'virtual']) {
      for (const cell of space.cells) {
        const { position, record } = cell;
        const points = cell.box(.5, .5, 1, 1, layer).map(readerPoint).join(' ');
        svg.appendChild(svgEl('polygon', { class: 'egd-reader-sheet', points,
          data: { testid: 'ontology-reader-sheet', layer, position, slice: record.slice, ink: String(!!record.planned) } }));
      }
    }
    return svg;
  }

  // The physical layer's name stands in the gutter beside its row. In a full
  // row the names of the side times need that room beside the virtual row too.
  function readerGutter(space, layer, section, dense) {
    if (section) return 0;
    if (layer === 'physical') return space.tight ? .12 : .09;
    return dense && space.tight && space.cells.length > 1 ? .045 : 0;
  }

  // Leaning neighbours reach over each other's upright hit areas. A dense
  // narrow row leaves them that much more room.
  const readerFill = (space, dense) => !space.tight ? .875 : dense ? .93 : .965;

  // Up to four direct children keep the seats they always had. A longer row
  // is dense. It holds as many surfaces as stay 48px wide, which is four
  // syllables at the smallest size, and the others wait in the next group.
  function readerRows(space, scope, width) {
    const rows = ['virtual', 'physical'].map(layer => {
      const parts = scope.children.filter(p => p.layer === layer);
      const [left, right] = [0, 1].map(u => space.active.point(u, .1, layer)[0]);
      const span = (right - left) * width / 800 * (1 - 2 * readerGutter(space, layer, false, true));
      const fit = Math.floor(span * readerFill(space, true) / 48);
      return { layer, parts, room: parts.length > 4 ? Math.min(parts.length, Math.max(2, fit)) : parts.length };
    }).filter(row => row.parts.length);
    if (!rows.some(row => row.parts.length > 4)) return null;
    const from = (row, page) => Math.min(page * row.room, row.parts.length - row.room);
    const shows = (page, part) => rows.some(row => {
      const i = row.parts.indexOf(part);
      return i >= from(row, page) && i < from(row, page) + row.room;
    });
    const pageOf = part => {
      const row = rows.find(r => r.parts.includes(part));
      return row ? Math.floor(row.parts.indexOf(part) / row.room) : 0;
    };
    return { rows, from, shows, pageOf, pages: Math.max(...rows.map(r => Math.ceil(r.parts.length / r.room))) };
  }

  // Coordinates belong to the plane. A child branch takes a share of its
  // parent's span, so unrelated occurrences never borrow each other's site.
  function placeOnPlanes(space, marks, frame, section, scope = null, dense = null) {
    const slots = new Map();
    const parts = [...marks.keys()].filter(p => !marks.get(p).hidden);
    const both = parts.some(p => p.layer === 'virtual') && parts.some(p => p.layer === 'physical');
    for (const layer of ['virtual', 'physical']) {
      const set = new Set(parts.filter(p => p.layer === layer));
      const roots = [...set].filter(p => !set.has(frame.byKey.get(p.parentKey)));
      const children = part => part.children.filter(p => set.has(p));
      const depth = p => 1 + Math.max(0, ...children(p).map(depth));
      const rows = Math.max(1, ...roots.map(depth));
      // In the overlapping region keep the front virtual row above the
      // rear physical row, even when opening a second row on just one side.
      const physical = layer === 'physical';
      let top = section ? .166 : .245, bottom = both ? .875 : .76;
      // A lone row rests on the part of the physical plane that the virtual
      // plane leaves in view, never on the plane in front of it.
      let single = physical ? .875 : !both ? .54 : roots.length === 1 ? bottom : .45;
      if (both && !section) {
        [top, bottom] = physical ? [.54, .875] : [.125, .46];
        single = bottom;
      }
      // Two full rows and the container each need 44px of a 304px card.
      if (dense && both && space.tight) [top, bottom, single] = physical ? [.508, .888, .888] : [.115, .495, .43];
      const gutter = readerGutter(space, layer, section, dense);
      const weight = p => Math.max(1, children(p).length * (space.tight ? .675 : .8));
      const fill = (group, start, span, level) => {
        const total = group.reduce((sum, p) => sum + weight(p), 0);
        for (const part of group) {
          const portion = span * weight(part) / total;
          const u = start + portion / 2;
          const v = rows === 1 ? single : bottom - (bottom - top) * level / (rows - 1);
          const wide = portion > .75;
          // The site belongs to the occurrence, not to the length of its
          // name. A long name wraps inside the same surface.
          let cap = wide ? section ? .53 : .5 : .3;
          if (space.tight) cap = wide ? .82 : .5;
          const w = Math.min(portion * readerFill(space, dense), cap);
          let h = rows >= 3 ? .183 : space.tight ? .222 : .18;
          if (section) h = wide ? space.tight ? .176 : .2
            : rows >= 3 && level === rows - 1 ? .224 : space.tight ? .3 : .28;
          // The container shares its row with the way to the next group.
          slots.set(part, part === scope && dense?.pages > 1
            ? physical ? { layer, u: .39, v, w: .54, h, next: { u: .79, w: .18 } }
              : { layer, u: .41, v, w: .62, h, next: { u: .86, w: .2 } }
            : { layer, u, v, w, h });
          fill(children(part), start, portion, level + 1);
          start += portion;
        }
      };
      fill(roots.sort((a,b) => weight(b) - weight(a)), gutter, 1 - 2 * gutter, 0);
    }
    return slots;
  }

  // Several devices stand side by side on one pair of planes. Each takes one
  // share of the width, the same on both, so what runs on a device stands above
  // that device alone. What does not fit beside its siblings at this width takes
  // another line of the same share, and a part that holds others stays above them.
  function placeHosts(space, marks, section, width) {
    const hosts = section ? [...marks.keys()].filter(p => p.proof?.role === 'host') : [];
    if (hosts.length < 2) return null;
    const { tight, active } = space;
    const inside = p => p.children.filter(q => marks.has(q));
    const need = p => Math.max(1, inside(p).reduce((sum, q) => sum + need(q), 0));
    const total = hosts.reduce((sum, host) => sum + 2 + need(host), 0);
    // Beside its parts a device keeps a margin for the ways that go around them.
    // Of three on a wide field the outer ones lean most, and it takes more to
    // pass their upright corners.
    const fill = readerFill(space), pad = tight || hosts.length < 3 ? .01 : .018;
    const [left, right] = [0, 1].map(u => active.point(u, .08, 'virtual')[0]);
    // A name and the clock below it read whole on 70px.
    const room = 70 / ((right - left) * width / 800 * fill);
    const seats = [];
    const put = (part, start, span, line, lane) => {
      seats.push({ part, start, span, line, lane });
      return stack(inside(part), start, span, line + 1);
    };
    const stack = (group, start, span, line) => {
      const sum = group.reduce((n, p) => n + need(p), 0);
      if (sum * room <= span) return group.reduce((top, p) => {
        const share = span * need(p) / sum;
        start += share;
        return Math.max(top, put(p, start - share, share, line));
      }, line);
      const lone = group.filter(p => !inside(p).length);
      const fit = Math.max(1, Math.floor(span / room));
      const per = Math.ceil(lone.length / Math.ceil(lone.length / fit));
      const holders = group.filter(p => inside(p).length), mate = lone[0] || holders[0];
      // From the second line on, the way to the container goes beside the share,
      // on the side where no other part of its line stands. Either way keeps to
      // this device's own share.
      const lane = (side = 1) => {
        const [u, edge] = [pad / 2, pad].map(gap => side < 0 ? start - gap : start + span + gap);
        return { u, edge, side, mate };
      };
      for (let i = 0; i < lone.length; i += per, line++) {
        const some = lone.slice(i, i + per), share = span / per;
        for (const [j, p] of some.entries()) put(p, start + span / 2 + (j - some.length / 2) * share, share, line,
          i ? lane(j < some.length - 1 ? -1 : 1) : null);
      }
      for (const p of holders) line = put(p, start, span, line, p === mate ? null : lane());
      return line;
    };
    let start = 0;
    const rows = Math.max(...hosts.map(host => {
      const span = (2 + need(host)) / total;
      start += span;
      return put(host, start - span + pad, span - 2 * pad, -1);
    }));
    // However many lines there are, the last one ends inside the far edge.
    const bottom = .875, top = Math.min(.166, .35 / (rows - .6));
    const step = rows > 1 ? (bottom - top) / (rows - 1) : 1;
    const slots = new Map(seats.map(({ part, start, span, line, lane }) => {
      const holds = line < 1;
      return [part, { layer: part.layer, u: start + span / 2, v: bottom - step * Math.max(0, line), lane,
        w: Math.min(span * fill, holds || inside(part).length ? 1 : tight ? .5 : .3),
        h: Math.min(line < 0 ? 1 : step * .8, holds ? tight ? .176 : .2 : tight ? .3 : .28) }];
    }));
    return { slots, rows };
  }

  function readerBounds(points) {
    const xs = points.map(([x]) => x), ys = points.map(([,y]) => y);
    const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
    return { x: (l + r) / 2, y: (t + b) / 2, w: r - l, h: b - t };
  }

  function readerOutline(points) {
    // Round the projected corners, rather than skewing each object by the
    // same amount. The left and right edges converge at different angles.
    const inset = (a, b) => {
      const k = Math.min(.23, 8 / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1));
      return readerPoint(a.map((n, i) => n + (b[i] - n) * k));
    };
    return points.map((p, i) => (i ? 'L' : 'M') + inset(p, points[(i + 3) % 4]) +
      'Q' + readerPoint(p) + ' ' + inset(p, points[(i + 1) % 4])).join('') + 'Z';
  }

  // A piece is a leaning box, so it takes the width of its site halfway up.
  // The bounds of both slanted edges would reach over a neighbour. A narrow
  // field stretches the drawing vertically, where the same lean looks steeper.
  function projectPiece(points, tight) {
    const [a, b, c, d] = points, h = d[1] - a[1];
    const angle = Math.atan2(d[0] - a[0] + c[0] - b[0], h * 2);
    return { x: (a[0] + b[0] + c[0] + d[0]) / 4, y: (a[1] + d[1]) / 2,
      w: (b[0] - a[0] + c[0] - d[0]) / 2, h, skew: angle * (tight ? .12 : .56) };
  }

  // A piece, its drag origin and its next seat all read this one projection.
  function seatPiece(node, { x, y, w, h, skew }) {
    node.style.setProperty?.('--x', (x - w / 2) / 8 + '%');
    node.style.setProperty?.('--y', (y - h / 2) / 5.4 + '%');
    node.style.setProperty?.('--w', w / 8 + '%');
    node.style.setProperty?.('--h', h / 5.4 + '%');
    node.style.setProperty?.('--pov-skew', skew + 'rad');
  }

  function seatBox(node, { x, y, w, h }) {
    node.style.left = x / 8 + '%';
    node.style.top = y / 5.4 + '%';
    node.style.width = w / 8 + '%';
    node.style.height = h / 5.4 + '%';
  }

  function positionOccurrence(mark, points, section, tight) {
    const { x, y, w, h } = readerBounds(points);
    const { node, seat } = mark;
    mark.projected = section ? projectPiece(points, tight) : { x, y, w, h };
    if (section) seatPiece(node, mark.projected);
    else {
      seatBox(node, mark.projected);
      mark.projected.outline = readerOutline(points.map(([a,b]) => [a - x, b - y]));
      if (seat) {
        seat.parentNode.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        for (const path of seat.children) path.setAttribute('d', mark.projected.outline);
      }
    }
  }

  // Each layer's name stands on its own plane at the inner left edge. The
  // virtual name uses the gap between the two rows, the physical name the
  // strip below the front plane. A connector to an earlier time leaves the
  // row along its middle, so neither name may stand on that line.
  function readerLayerName(space, layer, both) {
    const { tight, depth, height } = space;
    const v = layer === 'physical' ? 1 - (depth - (tight ? 23 : 15)) / height
      : both ? tight ? .65 : .63 : .945;
    const [x, y] = space.active.point(0, v, layer);
    // The rear plane is narrower at the same height. Clear its side time too.
    return [x + (tight ? 9 : 13), y];
  }

  // A straight line to a further piece would run across the names of the pieces between.
  // It passes through the nearest gap beside them, as long as both ends reach over it.
  function readerLane(a, b, pieces, x) {
    const top = Math.min(a.y, b.y), foot = Math.max(a.y, b.y);
    const between = pieces.filter(o => o !== a && o !== b && o.y > top && o.y < foot);
    const clear = at => between.every(o => Math.abs(at - o.x) > o.w / 2);
    if (clear(x)) return x;
    const from = Math.max(a.x - a.w / 2, b.x - b.w / 2), till = Math.min(a.x + a.w / 2, b.x + b.w / 2);
    return between.flatMap(o => [-1, 1].map(side => {
      const edge = o.x + side * o.w / 2;
      const room = between.filter(p => p !== o).map(p => side * (p.x - edge) - p.w / 2).filter(gap => gap >= 0);
      return edge + side * Math.min(16, ...room) / 2;
    })).filter(at => at > from && at < till && clear(at)).sort((p, q) => Math.abs(p - x) - Math.abs(q - x))[0] ?? x;
  }

  // What the record says became of a thing on its way to another time: it is
  // the same one, it was set up anew, or another one took its place.
  function readerWay(T, steps) {
    const kinds = [...new Set(steps.map(({ link }) => link.kind))];
    const told = kinds.length > 1 ? kinds.filter(kind => kind !== 'continues_as') : kinds;
    return { way: told.some(kind => kind === 'replaced_by' || kind === 'migrates_to') ? 'swap'
      : told.includes('reconfigured_as') ? 'changed' : 'same', word: told.map(kind => T.link[kind]).join(' · ') };
  }

  function projectReaderSpace({ T, frame, model, frameFor, state, chosen, atRoot, journeyBetween,
    plane, table, marks, button, moveTo, dispatch, svg, scope = null, section = false, onLayout, onReach, labels = [] }) {
    let space, slots, current, small, dense = null, page = 0, measured = false, settled = '', lifted = 0;
    const wings = [], neighbors = [], drawn = [], anchors = new Map();
    // Separating the layers raises the virtual one by 45 of the 800 units.
    // The stylesheet moves its sheets, pieces and names by the same distance.
    const raised = ([x, y], layer) => [x, layer === 'virtual' ? y - 45 * lifted : y];
    const draw = (parent, node) => {
      parent.appendChild(node);
      drawn.push(node);
      return node;
    };
    const win = plane.ownerDocument?.defaultView;
    // One piece at another time, the name of that time or the name of a layer: what is joined to it answers here.
    const reach = (target, find) => {
      const point = () => {
        const { lines = [], parts = [...new Set(lines.map(edge => edge.part))] } = find();
        if (!parts.length) return;
        light(current, lines);
        onReach?.(parts);
      };
      const leave = () => onReach ? onReach(null) : light(current);
      let over = false;
      const enter = () => { if (!over) point(); over = true; };
      target.addEventListener('pointerenter', e => { if (!slidUnder(e)) enter(); });
      target.addEventListener('pointermove', enter);
      target.addEventListener('pointerleave', () => { over = false; leave(); });
      target.addEventListener('focus', point);
      target.addEventListener('blur', leave);
    };
    const joinedTo = wing => ({ lines: wing ? neighbors.filter(edge => wing.part ? edge.wing === wing : (edge.wing?.record || edge.record) === wing.record) : [] });
    // A layer runs through every time. What lies on it here comes forward with what became of it there.
    for (const { node, layer } of labels) if (layer) reach(node, () => ({
      lines: neighbors.filter(edge => edge.axis === 'time' && [edge.part, edge.wing?.part].every(part => !part || part.layer === layer)),
      parts: [...marks].filter(([part, mark]) => part.layer === layer && !mark.hidden).map(([part]) => part),
    }));
    const wingFor = (cell, anchor, part, word = '') => {
      const { record, position, offset } = cell;
      // These are view-local indices, never reusable object identifiers.
      const key = 'wing:' + offset + ':' + (part ? wings.length : 'time');
      const time = record.cancelled ? T.cancelled : record.planned ? T.slices.future : T.slices[record.slice];
      // A part can carry an older reading than the record that holds it.
      const clock = part?.proof?.clock || record.time || record.date;
      const where = [time, clock, part?.label, word].filter(Boolean).join(' · ');
      const go = () => moveTo(record, part ? 'part:' + part.itemKey : 'position', record.slice,
        part ? { part, anchor, layer: part.layer } : null);
      const target = button('wing', key, go,
        { 'aria-label': where, title: where, data: { testid: 'ontology-reader-wing', readerKey: key,
          position, slice: record.slice, kind: part ? 'part' : 'time', ...(word ? { wayWord: word } : {}) } },
        el('span', {}, part?.label || time));
      draw(plane, target);
      const facet = part && draw(svg, svgEl('polygon', { class: 'egd-reader-far-part',
        data: { testid: 'ontology-reader-far-part', slice: record.slice, layer: part.layer } }));
      const wing = { record, target, facet, part, anchor, offset };
      wings.push(wing);
      reach(target, () => joinedTo(wing));
      // On a narrow sheet the name has no room and its button is gone. The shape itself answers there.
      if (facet) {
        reach(facet, () => joinedTo(wing));
        facet.addEventListener('click', e => { e.stopPropagation(); go(); });
      }
      return wing;
    };
    const joint = (part, peer, axis, wing, way) => {
      const path = draw(svg, svgEl('path', { class: 'egd-reader-joint', fill: 'none',
        data: { testid: 'ontology-reader-joint-path', axis, ink: String(!!(frame.planned || wing?.record.planned)), ...(way ? { way } : {}) } }));
      const ports = [0, 1].map(() => draw(svg, svgEl('circle', { r: 3.4, class: 'egd-reader-port', data: { axis } })));
      const sign = way && way !== 'same' ? draw(svg, svgEl('path', { class: way === 'swap' ? 'egd-reader-way-ends' : 'egd-reader-way-ring',
        data: { testid: 'ontology-reader-way', way } })) : null;
      neighbors.push({ part, peer, axis, wing, path, ports, sign, way });
    };
    // Recorded at this time and not at the next one: its line stops on this side.
    const stub = (part, record) => neighbors.push({ part, record, axis: 'time', ports: [],
      path: draw(svg, svgEl('path', { class: 'egd-reader-stub', fill: 'none', data: { testid: 'ontology-reader-stub', slice: record.slice } })) });
    for (const [part, { node, hidden }] of marks) {
      if (hidden || !part.children.length || part === frame.root) continue;
      const expanded = part.itemKey === state.scopeKey;
      node.setAttribute('aria-expanded', String(expanded));
      // Two unrelated controls expand here. Only the check keeps a grip.
      node.dataset.expandable = 'true';
      if (!expanded) node.appendChild(el('span', { class: 'egd-reader-pips', 'aria-hidden': 'true' },
        ...part.children.map(() => el('span', {}))));
    }
    // The other children wait behind one control. It stands beside the
    // container that holds them, and a relation to one of them ends there.
    const next = scope && scope.children.length > 4 && button('bunch', 'bunch', () => {
      const to = (page + 1) % dense.pages;
      // A selection that would leave the planes returns to the container.
      const kept = chosen === scope || dense.shows(to, chosen);
      dispatch({ bunch: { scope: scope.itemKey, page: to }, ...(kept ? {} : { partKey: scope.itemKey }) }, 'bunch');
    }, {}, el('span', { class: 'egd-reader-bunch-rest' }), el('span', { class: 'egd-reader-bunch-page' }));
    if (next) {
      // Focus arrives before the first measurement. Only a scene that was
      // already turned can receive it here.
      next.hidden = state.bunch?.scope !== scope.itemKey;
      plane.appendChild(next);
    }
    // Decide which children stand on the planes at this width. A scene is
    // drawn before it is laid out, and has no width to decide by until then.
    const gather = () => {
      if (!next || !plane.clientWidth) return;
      dense = readerRows(space, scope, plane.clientWidth);
      const paged = dense?.pages > 1;
      const kids = scope.children;
      if (paged) {
        const active = plane.ownerDocument?.activeElement;
        const wanted = kids.find(p => marks.get(p).node === active) || (chosen !== scope && chosen) ||
          (measured && kids.find(p => !marks.get(p).hidden));
        page = Math.min(measured ? page : state.bunch?.scope === scope.itemKey ? state.bunch.page : 0, dense.pages - 1);
        if (wanted && !dense.shows(page, wanted)) page = dense.pageOf(wanted);
        const hidden = kids.filter(p => !dense.shows(page, p)).length;
        next.children[0].textContent = '+' + hidden;
        next.children[1].textContent = (page + 1) + '/' + dense.pages;
        const name = ['다음 구성 보기', ...dense.rows.filter(row => row.room < row.parts.length).map(row => {
          const first = dense.from(row, page);
          return T.layer[row.layer] + ' ' + row.parts.length + '개 중 ' + (first + 1) + '~' + (first + row.room) + '번째';
        })].join(' · ');
        next.setAttribute('aria-label', name);
        next.setAttribute('title', name);
      } else page = 0;
      state.bunch = paged ? { scope: scope.itemKey, page } : null;
      next.hidden = !paged;
      for (const part of kids) {
        const mark = marks.get(part);
        mark.hidden = mark.node.hidden = Boolean(paged && !dense.shows(page, part));
        mark.away = mark.hidden ? next : null;
        if (mark.seat) mark.seat.parentNode.style.display = mark.hidden ? 'none' : '';
      }
      if (dense) table.dataset.dense = 'true';
      else delete table.dataset.dense;
      measured = true;
    };
    const build = () => {
      for (const node of drawn.splice(0)) node.remove();
      wings.length = neighbors.length = 0;
      const subjects = [...marks.keys()].filter(part => !marks.get(part).hidden);
      const seen = new Set();
      for (const part of subjects) {
        const adjacent = readerNeighbours(T, frame, part);
        seen.add(part);
        for (const [peer, facts] of adjacent) {
          if (seen.has(peer) || !marks.has(peer) || marks.get(peer).hidden) continue;
          if (part.layer === peer.layer && !section && facts.every(f => f.kind === 'contains')) continue;
          joint(part, peer, part.layer === peer.layer ? 'local' : 'layer');
        }
      }
      for (const cell of space.cells) {
        if (!cell.offset) continue;
        wingFor(cell);
        const linked = [];
        for (const p of subjects) {
          const result = journeyBetween(frame, p, cell.record);
          if (result.peer) linked.push({ p, peer: result.peer, ...readerWay(T, result.steps) });
          else if (result.absent) stub(p, cell.record);
        }
        linked.sort((a, b) => Number(b.p === chosen) - Number(a.p === chosen));
        // On either sheet they stand in the order of their counterparts here, so no line crosses another.
        const height = ({ p }) => slots.get(p)?.v ?? 0;
        const sample = linked.slice(0, 5).sort((a, b) => Number(a.peer.layer === 'physical') - Number(b.peer.layer === 'physical') || height(a) - height(b));
        for (const { p, peer, way, word } of sample) joint(p, peer, 'time', wingFor(cell, p, peer, word), way);
      }
    };
    // Pointing at another time lights the lines that lead there, and no others.
    const light = (value, lines = null) => {
      current = value;
      for (const edge of neighbors) {
        const bright = String(lines ? lines.includes(edge) : !!value && (edge.part === value || edge.peer === value));
        for (const n of [edge.path, edge.sign, ...edge.ports, edge.wing?.target, edge.wing?.facet]) if (n) n.dataset.bright = bright;
      }
    };
    const setWay = (edge, route) => {
      edge.path.setAttribute('d', 'M' + route.map(readerPoint).join('L'));
      for (const [i, port] of edge.ports.entries()) {
        const [x, y] = i ? route[route.length - 1] : route[0];
        port.setAttribute('cx', String(x));
        port.setAttribute('cy', String(y));
      }
      if (edge.sign) signWay(edge, route);
    };
    // The same thing keeps one line. A new set-up puts a ring on it. Where another one
    // took its place the line stops and begins again, just before the edge of this time.
    const signWay = ({ path, sign, way }, route) => {
      const legs = route.slice(1).map((to, i) => ({ from: route[i], to, long: Math.hypot(to[0] - route[i][0], to[1] - route[i][1]) }));
      const i = legs[0].long >= 44 ? 0 : legs.reduce((best, leg, k) => leg.long > legs[best].long ? k : best, 0);
      const { from, to, long } = legs[i];
      if (!long) { sign.setAttribute('d', ''); return; }
      const at = i ? long / 2 : long - 18, dx = (to[0] - from[0]) / long, dy = (to[1] - from[1]) / long;
      const on = (along, off = 0) => [from[0] + dx * along - dy * off, from[1] + dy * along + dx * off];
      if (way === 'changed') {
        const [near, far] = [on(at - 5), on(at + 5)].map(readerPoint);
        sign.setAttribute('d', 'M' + near + 'A5,5 0 1 1 ' + far + 'A5,5 0 1 1 ' + near + 'Z');
        return;
      }
      sign.setAttribute('d', [at - 5, at + 5].map(d => 'M' + readerPoint(on(d, -7)) + 'L' + readerPoint(on(d, 7))).join(''));
      path.setAttribute('d', [[...route.slice(0, i + 1), on(at - 5)], [on(at + 5), ...route.slice(i + 1)]]
        .map(part => 'M' + part.map(readerPoint).join('L')).join(''));
    };
    const seat = () => {
      anchors.clear();
      for (const [part, { layer, u, v, w, h, next: beside }] of slots) {
        const points = space.active.box(u, v, w, h, layer);
        const mark = marks.get(part);
        positionOccurrence(mark, points, section, space.tight);
        anchors.set(part, mark.projected);
        if (beside) seatBox(next, readerBounds(space.active.box(beside.u, v, beside.w, h, layer)));
      }
      const layers = new Set([...slots.values()].map(slot => slot.layer));
      for (const { node, layer, parts } of labels) {
        let x, y;
        if (layer) [x, y] = readerLayerName(space, layer, layers.size > 1);
        else {
          // One name for several siblings follows the seats it describes,
          // clear of a seat that rises when it is picked.
          const seats = parts.map(p => anchors.get(p)).filter(Boolean);
          if (!seats.length) continue;
          x = (Math.min(...seats.map(s => s.x - s.w / 2)) + Math.max(...seats.map(s => s.x + s.w / 2))) / 2;
          y = Math.max(space.tight ? 62 : 40, Math.min(...seats.map(s => s.y - s.h / 2)) - (space.tight ? 34 : 18));
        }
        node.style.left = x / 8 + '%';
        node.style.top = y / 5.4 + '%';
      }
    };
    // A straight way from a further line would pass behind the pieces between
    // and seem to end at one of them. It joins the first line's own way instead.
    const besides = (part, holder, standing) => {
      const { v, lane } = slots.get(part), a = standing(part), b = standing(holder), m = standing(lane.mate);
      const { side } = lane, at = (u, v) => raised(space.active.point(u, v, part.layer), part.layer);
      const [top, foot, edge] = [at(lane.u, v), at(lane.u, slots.get(holder).v), at(lane.edge, v)];
      const along = y => top[0] + (foot[0] - top[0]) * (y - top[1]) / (foot[1] - top[1]);
      // The lane leans with the plane and the pieces on the lines below stand
      // upright. It moves clear of their corners, never past the device's share.
      const off = holder.children.map(standing).filter(p => p && p.y > a.y + 1).flatMap(p =>
        [-1, 1].map(end => 2 + p.w / 2 + side * (p.x - along(p.y + end * p.h / 2))));
      const shift = side * Math.min(Math.abs(edge[0] - top[0]), Math.max(0, ...off));
      const y2 = b.y - b.h / 2, mid = (m.y + m.h / 2 + y2) / 2;
      return [[a.x + side * a.w / 2, a.y], [top[0] + shift, a.y], [along(mid) + shift, mid], [b.x, mid], [b.x, y2]];
    };
    // Everything that connects the pieces ends where the raised layer is
    // painted, at rest and at every step while it is being pulled.
    const connect = () => {
      // The time names keep their height on screen, clear of the dial. The
      // linked parts share what is left of the raised sheet below them.
      const clear = 45 * lifted / space.height, share = 1 - clear / .76;
      const byCell = new Map();
      for (const wing of wings) {
        if (!wing.part) continue;
        if (!byCell.has(wing.record)) byCell.set(wing.record, []);
        byCell.get(wing.record).push(wing);
      }
      for (const wing of wings) {
        const cell = space.cells.find(c => c.record === wing.record);
        const { target, facet, part } = wing;
        const layer = part?.layer || 'virtual';
        const group = byCell.get(wing.record) || [];
        const slot = group.indexOf(wing);
        // Of two narrow times on one side, both names stand at one height.
        const inner = !part && Math.abs(cell.offset) === 1 && space.cells.some(c => c.offset === 2 * cell.offset);
        const v = clear + (part ? .17 + .76 * share * (slot + .5) / group.length : inner && space.tight ? .055 : .075);
        wing.v = v;
        const framePoints = cell.box(.5, v, .81, Math.min(.18, .69 * share / (group.length || 1)), layer)
          .map(point => raised(point, layer));
        if (!part && space.cells.some(c => Math.abs(c.offset) === 2 && c.sign === cell.sign)) {
          target.dataset.rank = inner ? 'inner' : 'outer';
        }
        if (facet) facet.setAttribute('points', framePoints.map(readerPoint).join(' '));
        const box = readerBounds(framePoints);
        const [a, b] = framePoints;
        // The card's edge can hold a wide target back from its own sheet.
        target.style.setProperty?.('--wing-x', box.x / 8 + '%');
        target.style.top = box.y / 5.4 + '%';
        target.style.width = Math.max(0, (b[0] - a[0]) / 8) + '%';
        target.style.setProperty?.('--wing-slant', Math.atan2(b[1] - a[1], b[0] - a[0]) + 'rad');
        wing.box = box;
      }
      const stands = new Map([...anchors].map(([part, box]) => [part, box && { ...box, y: raised([box.x, box.y], part.layer)[1] }]));
      const standing = part => stands.get(part), pieces = [...stands.values()].filter(Boolean);
      for (const edge of neighbors) {
        const a = standing(edge.part), b = edge.wing?.box || standing(edge.peer);
        if (a && edge.record) {
          const { sign } = space.cells.find(c => c.record === edge.record);
          const { v } = slots.get(edge.part), x = a.x + sign * a.w / 2;
          const [side] = space.active.point(sign > 0 ? 1 : 0, v, edge.part.layer);
          // It ends before the edge of this time, and before the next piece on its row.
          const next = pieces.filter(b => Math.abs(b.y - a.y) < (a.h + b.h) / 2 && sign * (b.x - a.x) > 0)
            .map(b => sign * (b.x - x) - b.w / 2);
          const end = x + sign * Math.max(5, Math.min(28, ...[Math.abs(side - x), ...next].map(room => room * .6)));
          edge.path.setAttribute('d', 'M' + readerPoint([x, a.y]) + 'L' + readerPoint([end, a.y])
            + 'M' + readerPoint([end, a.y - 7]) + 'L' + readerPoint([end, a.y + 7]));
          continue;
        }
        if (!a || !b) continue;
        if (edge.wing) {
          const wing = edge.wing;
          const cell = space.cells.find(c => c.record === wing.record);
          const dx = cell.sign;
          const v = Math.max(.08, Math.min(.94, slots.get(edge.part).v));
          const end = dx > 0 ? 1 : 0;
          const first = raised(space.active.point(end, v, edge.part.layer), edge.part.layer);
          const last = raised(cell.point(1 - end, wing.v, edge.peer.layer), edge.peer.layer);
          setWay(edge, [[a.x + dx * a.w / 2, a.y], first, last, [b.x - dx * b.w / 2, b.y]]);
        } else {
          const sign = b.y >= a.y ? 1 : -1, y = a.y + sign * a.h / 2, y2 = b.y - sign * b.h / 2;
          const mid = (y + y2) / 2;
          const upper = [edge.part, edge.peer].find(p => slots.get(p).lane &&
            [edge.part, edge.peer].some(q => q.itemKey === p.parentKey));
          const lane = readerLane(a, b, pieces, a.x), [from, to] = lane === a.x ? [a.x, b.x] : [lane, lane];
          if (upper) setWay(edge, besides(upper, upper === edge.part ? edge.peer : edge.part, standing));
          else setWay(edge, Math.abs(b.y - a.y) < (a.h + b.h) * .4 ?
            [[a.x + Math.sign(b.x - a.x) * a.w / 2, a.y], [b.x - Math.sign(b.x - a.x) * b.w / 2, b.y]] :
            [[from, y], [from, mid], [to, mid], [to, y2]]);
        }
      }
    };
    const resize = () => {
      // A hidden card reports no width. Keep the scene it was showing.
      if (settled && !plane.clientWidth) return;
      const tight = readerTight(plane);
      const turned = tight !== small;
      if (turned) space = readerSpace({ frame, model, frameFor, chosen, atRoot, state, tight });
      small = tight;
      gather();
      const columns = placeHosts(space, marks, section, plane.clientWidth || 800);
      const shown = [page, ...(dense?.rows.map(row => row.room) || []),
        ...(columns ? [...columns.slots.values()].flatMap(({ u, v }) => [u, v]) : [])].join();
      if (!turned && shown === settled) return;
      slots = columns ? columns.slots : placeOnPlanes(space, marks, frame, section, scope, dense);
      if (columns) table.style.setProperty?.('--cut-rows', String(columns.rows));
      if (shown !== settled) {
        build();
        if (current !== undefined) light(current);
      }
      settled = shown;
      plane.dataset.spatial = tight ? 'small' : 'wide';
      plane.dataset.pov = space.pov;
      const sheets = Array.from(svg.children).filter(n => n.dataset?.testid === 'ontology-reader-sheet');
      for (const [i, n] of sheets.entries()) {
        const cell = space.cells[i % space.cells.length];
        n.setAttribute('points', cell.box(.5, .5, 1, 1, n.dataset.layer).map(readerPoint).join(' '));
      }
      seat();
      connect();
      onLayout?.();
    };
    resize();
    if (win?.ResizeObserver) {
      const observer = new win.ResizeObserver(() => {
        if (plane.isConnected) resize();
        else observer.disconnect();
      });
      observer.observe(plane);
    }
    return { light, resize, lift(amount) {
      if (lifted === amount) return;
      lifted = amount;
      connect();
    },
    /** The name of a time elsewhere on the table answers like the one beside the scene. */
    times(target, record) { reach(target, () => joinedTo(wings.find(wing => !wing.part && wing.record === record))); } };
  }

  // The frame, not a vocabulary of objects, provides the surfaces. Keep
  // occurrences separate even when they share an observation and a label.
  function readerScenePlan(frame, selected, scope) {
    if (scope) {
      // Keep the selected occurrence as the local reference. The previous
      // parent lives in the trail. Every direct child gets a place, including
      // physical children that were behind the case in the overview.
      const visible = [scope, ...scope.children];
      const lower = scope.layer === 'physical';
      const marks = visible.map(part => ({
        part, role: part === scope ? (lower ? 'shell' : 'sky') : 'object',
      }));
      return { shape: 'layers', ink: frame.planned, frame, scope, marks,
        layers: new Set(visible.map(p => p.layer)), hardware: [], extra: [],
        host: lower ? scope : null, system: lower ? null : scope };
    }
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

  // Only occurrences that survived the projection of this frame can be
  // neighbours. A common label, concept, or place in another frame says
  // nothing about either endpoint here. Keep the recorded direction even
  // when arriving at an edge from its target.
  function readerNeighbours(T, frame, part) {
    const around = new Map();
    const visible = p => p && frame.byKey.get(p.itemKey) === p;
    if (!visible(part)) return around;
    const connect = (from, to, kind) => {
      if (from === to || !visible(from) || !visible(to) || (from !== part && to !== part)) return;
      const label = kind === 'contains' ? '구성' : T.link[kind];
      if (!label) return;
      const peer = part === from ? to : from;
      if (!around.has(peer)) around.set(peer, []);
      const facts = around.get(peer);
      if (!facts.some(r => r.from === from && r.kind === kind)) facts.push({ from, to, kind, label });
    };
    for (const source of frame.byKey.values()) {
      const parent = frame.byKey.get(source.parentKey);
      // The tree also includes legacy "composed_of" rows. Its parent
      // identifies a location only. Executing there needs a separate edge.
      if (parent?.children.includes(source)) connect(parent, source, 'contains');
      for (const edge of source.links) {
        if (!['runs_on', 'implemented_by', 'refers_to', 'connected_to', 'depends_on', 'instance_of'].includes(edge.kind)) continue;
        connect(source, frame.byKey.get(edge.key), edge.kind);
      }
    }
    return around;
  }

  // The two faces are measured in the same plane. Canvas zoom, opening the
  // case and separating the strata can all move the paint independently
  // of the hit areas. Do not move the hit areas under the pointer.
  function layReaderTies(plane, marks, ties, names = []) {
    if (!ties.length || !plane.isConnected || !plane.clientWidth || !plane.getClientRects?.().length) return;
    const box = plane.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const scale = plane.clientWidth / box.width;
    const rect = node => {
      const b = node?.getBoundingClientRect?.();
      if (!b?.width || !b.height) return null;
      const left = (b.left - box.left) * scale, top = (b.top - box.top) * scale;
      const w = b.width * scale, h = b.height * scale;
      return { x: left + w / 2, y: top + h / 2, w, h };
    };
    const sides = new Map();
    for (const [part, mark] of marks) {
      const face = mark.away ? rect(mark.away)
        : rect(mark.seat?.querySelector?.('.egd-reader-layer-face')) || rect(mark.node);
      if (face) sides.set(part, face);
    }
    const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
    const port = (face, peer, vertical) => {
      const sign = Math.sign(vertical ? peer.y - face.y : peer.x - face.x) || 1;
      if (vertical) {
        const margin = face.w * .38;
        return [face.x + clamp(peer.x - face.x, -margin, margin), face.y + sign * (face.h / 2 - 2)];
      }
      return [face.x + sign * (face.w / 2 - 5), face.y];
    };
    const laid = new Set();
    for (const tie of ties) {
      const {from, to, path, head} = tie;
      const a = sides.get(from), b = sides.get(to);
      path.setAttribute('d', '');
      head?.setAttribute('d', '');
      tie.at = null;
      if (!a || !b) continue;
      const vertical = Math.abs(b.y - a.y) >= (a.h + b.h) * .4;
      let [x,y] = port(a,b,vertical), [u,v] = port(b,a,vertical);
      const lane = vertical ? readerLane(a, b, [...sides.values()], (x + u) / 2) : null;
      if (vertical && lane !== (x + u) / 2) x = u = lane;
      // An arrow rests its tip on the edge of the piece, and its line ends inside it.
      const [p, q] = vertical ? [0, Math.sign(v - y) || 1] : [Math.sign(u - x) || 1, 0];
      const tip = [u - p * 5, v - q * 5];
      if (head) [u, v] = [tip[0] - p * 6, tip[1] - q * 6];
      const mx = (x + u) / 2, my = (y + v) / 2;
      const bend = vertical ? x+' '+my+' '+u+' '+my : mx+' '+y+' '+mx+' '+v;
      const d = 'M'+x+' '+y+' C'+bend+' '+u+' '+v;
      // Several parts can wait in the same group. One thread leads there.
      if (laid.has(d)) continue;
      laid.add(d);
      path.setAttribute('d', d);
      tie.at = { x: mx, y: my, long: Math.abs(vertical ? v - y : u - x), vertical };
      head?.setAttribute('d', 'M' + tip.join(' ') + 'L' + (tip[0] - p * 8 - q * 4.5) + ' ' + (tip[1] - q * 8 - p * 4.5)
        + 'L' + (tip[0] - p * 8 + q * 4.5) + ' ' + (tip[1] - q * 8 + p * 4.5) + 'Z');
    }
    // A word stands beside its line, clear of the pieces, of the names on the planes and of the other
    // words. The same word on three lines or more is read once, where there is most room for it.
    const taken = [...sides.values(), ...names.map(rect).filter(Boolean)];
    const crossed = box => taken.reduce((sum, o) => sum + Math.max(0, (box.w + o.w) / 2 - Math.abs(box.x - o.x)) *
      Math.max(0, (box.h + o.h) / 2 - Math.abs(box.y - o.y)), 0);
    const told = new Set();
    for (const tie of ties) tie.word.hidden = true;
    for (const tie of ties) {
      if (!tie.at || told.has(tie)) continue;
      const alike = ties.filter(o => o.at && o.word.textContent === tie.word.textContent && (o.from === tie.from || o.to === tie.to));
      const group = alike.length > 2 ? alike : [tie];
      for (const one of group) told.add(one);
      let best = null;
      for (const one of group) {
        one.word.hidden = false;
        const w = one.word.offsetWidth || 0, h = one.word.offsetHeight || 0, { x, y, long, vertical } = one.at;
        one.word.hidden = true;
        // The middle of the line first, and then further along it.
        for (const share of [0, -.2, .2, -.36, .36]) for (const side of [1, -1]) {
          const box = vertical ? { x: x + side * (w / 2 + 9), y: y + share * long, w, h } : { x: x + share * long, y: y - side * (h / 2 + 5), w, h };
          const over = crossed(box);
          if (!best || over < best.over - .5) best = { over, box, one };
        }
      }
      taken.push(best.box);
      best.one.word.hidden = false;
      best.one.word.style.left = best.box.x + 'px';
      best.one.word.style.top = best.box.y + 'px';
    }
  }

  function relateReaderLayers({ T, frame, plan, table, plane, marks, chosen, atRoot, open, light, labels = [], strata = [], section = false }) {
    if (!marks.size) return null;
    const wires = svgEl('svg', { class: 'egd-reader-ties', width:'100%', height:'100%', focusable:'false' });
    const bonds = el('div', { class: 'egd-reader-bonds', 'aria-hidden':'true' }, wires);
    if (!section) plane.appendChild(bonds);
    const adjacent = new Map();
    const names = p => marks.get(p)?.name || p.label;
    for (const [p, mark] of marks) {
      const near = readerNeighbours(T, frame, p);
      const describe = [];
      for (const [peer, facts] of near) {
        const target = marks.get(peer);
        if (!target || (open && target.spot.role === 'stand')) { near.delete(peer); continue; }
        for (const r of facts) describe.push(names(r.from) + ' · ' + r.label + ' · ' + names(r.to));
      }
      if (describe.length) mark.node.setAttribute('aria-description', describe.join('. '));
      adjacent.set(p, near);
    }
    const resting = atRoot ? (frame.capture && marks.size === 2 ? plan.host : null) : chosen;
    const win = table.ownerDocument?.defaultView;
    let active, hover, focus, away = null, shown = null, timer = 0, ties = [];
    const route = () => {
      const waiting = [...marks.values()].find(mark => mark.away)?.away;
      if (waiting) waiting.dataset.relate = ties.some(t => marks.get(t.from).away || marks.get(t.to).away) ? 'peer' : '';
      layReaderTies(plane, marks, ties, labels);
    };
    const byKeys = p => {
      try { return Boolean(marks.get(p)?.node.matches?.(':focus-visible')); } catch { return false; }
    };
    // `away` holds the pieces that are joined to another time, while that time is pointed at.
    const show = p => {
      if (timer) win.clearTimeout(timer);
      timer = 0;
      // The rest steps back only while something is pointed at. A piece that is merely chosen leaves the scene as it is.
      if (away || hover || (focus && byKeys(focus))) table.dataset.pointing = 'true';
      else delete table.dataset.pointing;
      if (active === p && shown === away) return;
      active = p;
      shown = away;
      if (!away) light?.(p);
      const near = away ? null : adjacent.get(p);
      ties = [];
      wires.textContent = '';
      bonds.textContent = '';
      bonds.appendChild(wires);
      if (near?.size || away) table.dataset.relating = 'true';
      else delete table.dataset.relating;
      // One sheet lies over the other. The name and the sheet of its layer tell which one a piece lies on.
      const on = new Set((away || (p ? [p] : [])).map(part => part.layer)), told = strata.length > 1 && on.size === 1;
      for (const { layer, node, sheets } of strata) for (const n of [node, ...sheets]) {
        if (told && (away || n === node || n.dataset.position === 'center')) n.dataset.holds = String(on.has(layer));
        else delete n.dataset.holds;
      }
      for (const [part, mark] of marks) {
        const facts = near?.get(part);
        const mode = away ? (away.includes(part) ? 'peer' : '') : part === p ? 'focus' : facts ? 'peer' : '';
        for (const element of [mark.node,mark.seat]) {
          if (!element) continue;
          if (mode) element.dataset.relate = mode;
          else delete element.dataset.relate;
          if (facts) element.dataset.kinds = [...new Set(facts.map(f => f.kind))].join(' ');
          else delete element.dataset.kinds;
        }
        if (!facts || section) continue;
        // Explicit edges carry more information than their shared location.
        const specific = facts.filter(f => f.kind !== 'contains');
        const {from,to,kind} = specific[0] || facts[0];
        const direction = from === p ? 'out' : 'in';
        const path = svgEl('path', { class:'egd-reader-tie', fill:'none',
          data: { testid:'ontology-reader-tie', kind, direction } });
        wires.appendChild(path);
        // Holding a part has no way to run. The other relations are told from one piece to the other.
        const head = kind === 'contains' ? null : svgEl('path', { class: 'egd-reader-tie-head', data: { testid: 'ontology-reader-tie-head' } });
        if (head) wires.appendChild(head);
        const word = el('span', { class: 'egd-reader-relation-word', data: { testid: 'ontology-reader-relation-word' } },
          [...new Set((specific.length ? specific : facts).map(f => f.label))].join(' · '));
        bonds.appendChild(word);
        ties.push({from, to, path, head, word});
      }
      route();
    };
    // On the way from one piece to the next the pointer crosses the table. What it showed waits for it a moment.
    const settle = () => {
      const back = () => show(hover || focus || resting);
      if (!win?.setTimeout) { back(); return; }
      win.clearTimeout(timer);
      timer = win.setTimeout(back, 80);
    };
    for (const [p,{node}] of marks) {
      const enter = e => {
        if (hover === p || e.pointerType === 'touch') return;
        hover = p;
        // A name at another time that was redrawn under the pointer never says that it was left.
        away = null;
        show(p);
      };
      node.addEventListener('pointerenter', e => { if (!slidUnder(e)) enter(e); });
      node.addEventListener('pointermove', enter);
      node.addEventListener('pointerleave', () => {
        if (hover !== p) return;
        hover = null;
        settle();
      });
      node.addEventListener('focus', () => { focus = p; away = null; show(p); });
      node.addEventListener('blur', () => {
        if (focus !== p) return;
        focus = null;
        settle();
      });
    }
    show(resting);
    if (win?.ResizeObserver) {
      const observer = new win.ResizeObserver(() => {
        if (!table.isConnected) { observer.disconnect(); return; }
        route();
      });
      observer.observe(plane);
      observer.observe(table);
      for (const name of ['transitionend','animationend']) table.addEventListener(name, route);
    }
    return { across(parts) {
      away = parts?.length ? parts : null;
      if (away) show(null);
      else settle();
    },
    /** The plan was laid on the measured sheet or taken off it. What was pointed at before that is over at once. */
    rest() {
      focus = away = null;
      show(hover || resting);
    } };
  }

  // Flat previews have no camera. The active plane and its comparison
  // use the projected outline from positionOccurrence.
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

  function readerSceneArt(plan, seats) {
    const surfaces = [];
    for (const layer of ['physical', 'virtual']) {
      const entries = plan.marks.filter(m => m.part.layer === layer);
      if (!entries.length) continue;
      const parts = [];
      const edge = (d, offset = 0) => svgEl('path', { d,
        class: offset ? 'egd-reader-layer-edge' : 'egd-reader-layer-face',
        ...(offset ? { transform: 'translate(0 ' + offset + ')' } : {}) });
      for (const m of entries) {
        const base = m.role === 'shell';
        const index = plan.marks.indexOf(m);
        const depth = 6 + Math.min(9, m.part.children.length * 3);
        const d = plan.scope ? '' : layerPath(m);
        const seat = svgEl('g', { class: base ? 'egd-reader-plan-base' : 'egd-reader-layer-leaf',
          data: { ...(base ? {} : { prop: index }), layer } },
          ...contactShadow(d, depth), edge(d, depth), edge(d));
        seats.set(m.part, seat);
        parts.push(svgEl('g', { class: 'egd-reader-occurrence', data: { role: m.role },
          ...(!plan.scope ? { transform: 'translate(' + m.x + ' ' + m.y + ')' } : {}) }, seat));
      }
      surfaces.push(svgEl('g', { class: 'egd-reader-stratum', data: { layer } }, ...parts));
    }
    return svgEl('svg', { viewBox: '0 0 800 540', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false',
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

  // The device a recorded part stands on. Two devices can hold parts of the
  // same name and role, so only the path of parents tells them apart.
  function hostOf(f, part) {
    const seen = new Set();
    for (let p = part; p && !seen.has(p); p = f.byKey.get(p.parentKey)) {
      if (p.proof?.role === 'host') return p;
      seen.add(p);
    }
    return null;
  }

  // Every role stands once on each device, and every part on exactly one of
  // them. Anything less certain stays out of the section, as it always did.
  function hostParts(f) {
    const devices = new Map(f.parts.filter(p => p.proof?.role === 'host').map(host => [host, new Set()]));
    if (devices.size < 2) return null;
    for (const p of f.parts) {
      const role = p.proof?.role, host = hostOf(f, p), roles = devices.get(host);
      if (!role || !roles || roles.has(role) || f.byKey.get(p.itemKey) !== p) return null;
      if (p === host ? p.layer !== 'physical' || p.parentKey !== f.root.itemKey : p.layer !== 'virtual') return null;
      if (p.links?.some(link => link.kind === 'runs_on' && f.byKey.has(link.key) &&
          hostOf(f, f.byKey.get(link.key)) !== host)) return null;
      roles.add(role);
    }
    // A role names no single part here. The parts themselves are the keys, so
    // nothing that looks for a role can take the first device for the other.
    return Object.assign(new Map(f.parts.map(p => [p, p])), { multiHost: true });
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
      if (!role) return null;
      if (roles.has(role)) return workspace ? hostParts(f) : null;
      roles.set(role, p);
    }
    return roles;
  }

  // Beside another device, a part also says which one it stands on.
  function titleIn(T, f, part, label = part.label) {
    if (!sectionParts(f)?.multiHost) return label;
    const host = hostOf(f, part), numbered = p => p.placeOrdinal ? T.numberAt(p.label, p.placeOrdinal) : p.label;
    return !host ? label : host === part ? numbered(part) : label + ' · ' + numbered(host);
  }

  // Histories and handles follow one device through time. With several devices
  // in a record, neither its settings nor its checks have one owner.
  function soleParts(f) {
    const roles = sectionParts(f);
    return roles?.multiHost ? null : roles;
  }

  // Compare timestamps, never infer that a configuration produced a reply.
  // The reader and its export share only the currently visible projection.
  function readerHistory(frame, turnTopic) {
    const eligible = f => f && (f.slice === 'past' || f.slice === 'present') && !f.example && soleParts(f);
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
          !['past', 'present'].includes(f.slice) || f.root?.conceptId !== origin.root.conceptId || !soleParts(f) ||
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
      const item = soleParts(f)?.get('host');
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
      if (x.settings && settingRoles.includes(x.role) && T.providers[x.role] === x.engine) return 'setting';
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
    const settings = model.byKey.get(state.frameKey)?.parts.filter(p => settingRoles.includes(p.proof?.role)) || [];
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
            const setting = settings.find(p => hit(focusTargets.get('part:' + p.itemKey), e));
            if (setting) return change(true, remove(key), id, setting.proof.role);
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
    const feedback = notice === 'time' ? T.bundleMoment : settingRoles.includes(notice) ? T.bundleEngine(T.providers[notice]) :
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
    const host = roles.get('host');
    const destinations = new Map();
    if (host && now >= 0 && host.proof.verified && host.parentKey === frame.root.itemKey) {
      const choices = [];
      times.forEach((record, index) => {
        if (index === now || record.presentation !== 'workspace' || record.root?.conceptId !== frame.root.conceptId) return;
        const part = soleParts(record)?.get('host');
        if (!part || part.parentKey !== record.root.itemKey || !part.proof.verified ||
            part.layer !== 'physical' || !part.conceptId || part.conceptId !== host.conceptId) return;
        choices.push({ record, part, index });
      });
      if (choices.length) destinations.set(host, choices);
    }
    // Peers keep the order of the plane, so an arrow moves the way it points.
    // Either end of a lone pair opens the same comparison. Only the first gets
    // a handle. Among three, each one can reach both of the others.
    const settings = [...roles.values()].filter(p => settingRoles.includes(p.proof.role));
    const rank = p => settingRoles.indexOf(p.proof.role);
    for (const setting of settings) {
      const peers = settings.filter(p => p !== setting && p.parentKey === setting.parentKey &&
        pinIdentity(model, {record: frame, part: setting}, {record: frame, part: p}, T)?.state === 'distinct');
      if (peers.length > 1 || (peers.length && rank(setting) < rank(peers[0]))) {
        destinations.set(setting, peers.map(part => ({ record: frame, part })));
      }
    }
    if (!destinations.size) return null;
    // The wording names one peer. Put the peers of this source in its place.
    const dropHint = source => source === host ? T.traceTimeDrop : T.traceSettingDrop.replace(T.providers.antigravity,
      destinations.get(source).map(t => t.part.proof.engine).join(' 또는 '));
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
      const message = !target ? dropHint(held.source)
        : held.source === host ? T.traceAt(target.record.time || target.record.date)
        : held.targets.length > 1 ? T.traceAt(target.part.proof.engine) : T.traceSetting;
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
        return held.targets.find(t => {
          const r = t.node.getBoundingClientRect();
          return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
        });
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
        title: label + ' · ' + dropHint(part),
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

  const own = (words, key) => typeof key === 'string' && Object.hasOwn(words, key) ? words[key] : '';
  // A plan without a status was not compared. Say nothing about it. That is
  // not the same as a comparison that has not observed the part yet.
  const planFindings = {
    matched: '실측 기록과 일치해요.',
    verified_absent: '실측에서 없는 것으로 확인했어요.',
    unobserved: '실측에서 아직 확인하지 못했어요. 없다는 뜻은 아니에요.',
  };
  const conflictNames = {
    claim_vs_claim: '문서끼리 엇갈려요',
    claim_vs_observation: '문서와 관측이 엇갈려요',
    observation_vs_observation: '관측끼리 엇갈려요',
  };

  // Both sides of each disagreement in the reader's own words. A saved page
  // keeps the clock of its capture, so read these times at that same offset.
  function readerConflicts(T, part) {
    const p = part.proof;
    if (!p || p.wasPlan || p.stale || p.simulation || !Array.isArray(p.conflicts)) return [];
    const minute = at => Math.floor(Date.parse(at) / 60000) * 60000;
    const offset = Date.parse(String(p.clock).slice(0, 16).replaceAll('.', '-').replace(' ', 'T') + 'Z') - minute(p.at);
    const describe = (side, words) => {
      const { source, state, observedAt } = side ?? {};
      const name = own(T.proofSource, source), found = own(words, state), at = minute(observedAt) + offset;
      return name && found && Number.isFinite(at) ? [name, p.aspect + ' ' + found,
        new Date(at).toISOString().slice(0, 16).replaceAll('-', '.').replace('T', ' ')].join(' · ') : '';
    };
    return p.conflicts.flatMap(pair => {
      const { kind, left, right } = pair ?? {};
      const title = own(conflictNames, kind);
      const sides = title ? [describe(left, kind === 'observation_vs_observation' ? T.outcome : T.assertion),
        describe(right, kind === 'claim_vs_claim' ? T.assertion : T.outcome)] : [];
      return sides.length && sides.every(Boolean) ? [{ kind, title, sides }] : [];
    });
  }

  // What each of the listed parts has to say beyond its own reading. Sibling
  // observations of one target all carry the claims that disagree about it,
  // so a list of parts names such a pair at its first place only. One source
  // reads a target once. Its second, differently named part is another target.
  // The same documents can also disagree about another scope, such as the
  // workspace and a session. The source line leaves out only a device's own.
  function findings(T, parts) {
    const told = new Map();
    return parts.map(part => {
      const p = part.proof, rows = [];
      const status = p?.wasPlan && own(planFindings, p.planStatus);
      if (status) rows.push(el('div', { class: 'egd-reader-finding',
        data: { testid: 'ontology-reader-finding', planStatus: p.planStatus } }, status));
      for (const { kind, title, sides } of readerConflicts(T, part)) {
        if (kind === 'claim_vs_claim') {
          const [source, place] = p.source.split(' · ');
          const scope = Object.values(T.scope).includes(place) ? place : T.scope.device;
          const key = JSON.stringify([part.conceptId, part.layer, scope, p.engine, p.version, p.hookList, p.declaration, p.settings, sides]);
          const seen = told.get(key);
          const repeated = seen && (!seen.has(source) || seen.get(source) === part.label);
          told.set(key, (seen || new Map()).set(source, part.label));
          if (repeated) continue;
        }
        rows.push(el('div', { class: 'egd-reader-finding egd-reader-conflict',
          data: { testid: 'ontology-reader-conflict', kind } }, el('strong', {}, title), ...sides.map(text => el('span', {}, text))));
      }
      return rows;
    });
  }

  // The same facts in the few words a piece has room for. The first half of
  // a verdict can give way on a crowded plane, the second half never does.
  function readerVerdict(T, part) {
    const p = part.proof, words = [], data = {};
    if (p && !p.stale && !p.simulation) {
      if (p.wasPlan) {
        if (own(planFindings, p.planStatus)) data.planStatus = p.planStatus;
        if (p.planStatus === 'verified_absent') words.push(['실측에 ', T.outcome.no]);
      } else if (p.state === 'no' || p.state === 'unknown') {
        data.observed = p.state === 'no' ? 'absent' : 'unsure';
        words.push(['', p.state === 'unknown' && Number.isInteger(p.observedCount)
          ? T.readCount(p.observedCount, p.expectedCount) : T.outcome[p.state]]);
      }
      if (readerConflicts(T, part).length) {
        data.conflict = 'true';
        words.push(['기록 ', '엇갈림']);
      }
    }
    const [lead] = words.length === 1 ? words[0] : [];
    return { data, label: words.map(pair => pair.join('')).join(' · '),
      node: words.length ? el('span', { class: 'egd-reader-verdict' },
        ...(lead ? [el('span', { class: 'egd-reader-verdict-lead' }, lead)] : []), words.map(([, text]) => text).join(' · ')) : null };
  }

  function renderReaderSection({ T, frame, chosen, atRoot, model, frameFor, journeyBetween, moveTo, state, motion, dispatch, descend, enterPart, button, activity, history, openHistory,
    tag, line, evidence, focusTargets, tray, over, pin, holds, pins, roles, timeBar, compare, pinNotice, found }) {
    const workspace = frame.presentation === 'workspace';
    const turn = frame.presentation === 'turn';
    const timeline = model.timeline;
    const hasDial = timeline.length > 1 && timeline.includes(frame);
    // With several devices every piece is found by its own occurrence, and what
    // compares, joins or stacks the parts of a single device stays off.
    const multiHost = !!roles.multiHost;
    const hasRole = role => [...roles.values()].some(p => p.proof.role === role);
    const devices = [...roles.values()].filter(p => p.proof.role === 'host').length;
    // Join every verified setting in the same container, two or three alike.
    // One that was not verified or sits elsewhere stays beside the joined ones.
    const pairKeys = multiHost ? [] : workspace ? settingRoles : turn ? ['receipt', 'citation'] : [];
    const present = pairKeys.map(key => roles.get(key)).filter(Boolean);
    const pair = present.filter(p => p.proof.verified && (!turn || p.parentKey === frame.root.itemKey)
      && present.some(q => q !== p && q.proof.verified && q.parentKey === p.parentKey));
    const canJoin = pair.length > 1;
    const joined = canJoin && state.joined;
    const approval = roles.get('approval'), activation = roles.get('activation');
    const listItem = roles.get('list');
    const checks = !!(workspace && !multiHost && listItem && approval && activation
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
    const active = (multiHost ? roles.get(chosen) : roles.get(chosen?.proof?.role) || (workspace ? roles.get('list') : null)) || chosen;
    const pieceKey = p => 'part:' + p.itemKey;
    // Putting pieces back or matching two of them stays on the opened level.
    // Only the trail and Escape leave it.
    const reset = () => dispatch({ locations: [], joined: false, checkLayered: false, partKey: state.scopeKey, pov: 'virtual' }, 'position');
    const match = () => dispatch({ joined: !joined, checkLayered: false, locations: [], touched: true, partKey: state.scopeKey }, 'match');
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
    // Devices of one model are told apart by their number in this record.
    const nameOf = p => multiHost && p.placeOrdinal ? T.numberAt(p.label, p.placeOrdinal) : p.label;
    const partName = p => p.proof?.role === 'approval' ? T.sessionSetting(p.proof.engine, T.admission) : nameOf(p);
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
        case 'codex': case 'antigravity': case 'claude': return [proof.engine, proof.verified ? T.hookRegistered : proof.result];
        case 'approval': return [T.admission, count(p)];
        case 'activation': return [T.active, count(p)];
        case 'list': return [T.listMark(proof.engine), count(p) || proof.result];
        case 'receipt': return [T.receiptLabel, proof.clock.split(' ').pop()];
        case 'citation': return [T.citationLabel, proof.clock.split(' ').pop()];
        case 'host': return [nameOf(p), T.layer.physical];
        case 'os': return [p.label, T.layer.virtual];
        default: return [p.label, proof.result];
      }
    };
    const device = multiHost && !atRoot && hostOf(frame, active);
    const header = tag('scope', !atRoot ? partName(active) : multiHost ? '기기 ' + frame.root.children.length + '대'
      : frame.scope || frame.preview || T.inventory);
    const caption = tag('fact', atRoot && workspace ? (hasRole('list') ? T.hookStageOnly :
      hasRole('os') ? T.manifestScope : T.versionOnly)
      : [device && device !== active && nameOf(device), detail(active)].filter(Boolean).join(' · '));
    if (joined && workspace && (atRoot || chosen.itemKey === state.scopeKey)) {
      header.textContent = T.pairTitle(...pair.map(p => p.proof.engine));
      caption.textContent = pair.length > 2 ? T.sameLayers : T.sameLayer;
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
        ...(devices > 1 ? { hosts: String(devices) } : {}),
      } });
    const plane = el('div', { class: 'egd-cut-field', data: { testid: 'ontology-reader-field',
      listed: String(hasRole('list')), hint: String(workspace && roles.has('list') && !state.touched && !joined) } });
    const parts = new Map(), marks = new Map();
    const trace = workspace && !multiHost && !joined && !layered && (!pins.length || state.traceInline) && !state.folderOpen && !state.historyVisit
      ? traceHandles({ T, frame, model, roles, parts, panel, dispatch, tried: state.traceTried,
        guide: focusTargets.get('trace-guide') }) : null;
    const connector = svgEl('svg', { class: 'egd-cut-links', 'aria-hidden': 'true', width: '100%', height: '100%' });
    const ties = [];
    const captionFor = p => {
      const parent = frame.byKey.get(p.parentKey);
      if (!parent || parent === frame.root) return T.layer[p.layer] || '';
      const path = [];
      for (let q = parent; q && q !== frame.root; q = multiHost && frame.byKey.get(q.parentKey)) path.unshift(nameOf(q));
      return T.within(path.join(' · '));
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
      for (const { parent, child, path } of ties) {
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
      }
    };
    // The stylesheet seats a joined Codex and Antigravity by role. In any other
    // row a role has no fixed place, so its place in the row decides. Three
    // share the width beside the hook list, or the middle when there is none.
    const crowded = present.length > 2;
    const row = joined && workspace && (crowded || roles.has('claude'))
      ? [...pair, ...present.filter(p => !pair.includes(p))] : [];
    const seatWidth = crowded ? 'min(var(--paper-w), (100% - 2 * var(--stack-x) - var(--stack-w)) / 3)' : 'var(--paper-w)';
    const seatLeft = i => !crowded ? (i ? 'var(--right-paper)' : 'var(--left-paper)')
      : roles.has('list') ? 'calc(100% - var(--stack-x) - ' + (3 - i) + ' * ' + seatWidth + ')'
      : 'calc(50% + ' + (i - 1.5) + ' * ' + seatWidth + ')';
    const seatInRow = (node, p) => {
      const i = row.indexOf(p);
      if (i < 0) return;
      const apart = i >= pair.length;
      const seat = { '--x': apart ? 'calc(' + seatLeft(i) + ' + 1%)' : seatLeft(i),
        '--y': 'calc(var(--shelf) - var(--paper-h))', '--w': apart ? 'calc(' + seatWidth + ' - 1%)' : seatWidth,
        '--h': 'var(--paper-h)', '--cut-order': '3' };
      for (const [name, value] of Object.entries(seat)) node.style.setProperty?.(name, value);
      node.style.borderRadius = apart ? '10px' : !i ? '12px 0 0 12px' : i === pair.length - 1 ? '0 12px 12px 0' : '0';
    };
    const layout = (node, xy) => {
      node.style.setProperty?.('--dx', (xy?.[0] || 0) + '%');
      node.style.setProperty?.('--dy', (xy?.[1] || 0) + '%');
    };
    const groupFor = p => [...parts.keys()].filter(q => within(q, p));
    const gapBetween = (a, b) => Math.max(a.left - b.right, b.left - a.right);
    const startMove = p => {
      const rect = box(plane);
      if (!rect?.width || !rect.height) return null;
      const moving = groupFor(p);
      const bounds = moving.map(q => box(parts.get(q)));
      const others = canJoin && pair.includes(p) ? pair.filter(q => q !== p) : [];
      const from = box(parts.get(p));
      return { rect, moving, gaps: new Map(others.map(q => [q, gapBetween(from, box(parts.get(q)))])),
        minX: rect.left - Math.min(...bounds.map(b => b.left)) + 3,
        maxX: rect.right - Math.max(...bounds.map(b => b.right)) - 3,
        minY: rect.top - Math.min(...bounds.map(b => b.top)) + 3,
        maxY: rect.bottom - Math.max(...bounds.map(b => b.bottom)) - 3,
        p, others, next: new Map(offsets), hovered: false, snap: false, checkSnap: false };
    };
    const moveGroup = (base, dx, dy) => {
      if (!base) return;
      const { moving, rect, p, others, gaps } = base;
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
      if (others.length) {
        const a = box(parts.get(p));
        base.snap = Math.abs(dx) > 6 && others.some(q => {
          const b = box(parts.get(q)), gap = gapBetween(a, b);
          // On a narrow card the settings already stand closer together than the
          // snap reaches. Only a move towards another setting joins the two.
          return gap <= Math.min(28, rect.width * .08) && Math.max(a.top - b.bottom, b.top - a.bottom) < 0
            && (joined || gap < gaps.get(q));
        });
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
    // The seat this occurrence takes once it is the selection on the planes.
    const seatWhen = p => {
      const tight = readerTight(plane);
      const space = readerSpace({ frame, model, frameFor, chosen: p, atRoot: false, state, tight });
      const seats = new Map([...parts.keys()].map(q => [q, {}]));
      const { u, v, w, h, layer } = placeOnPlanes(space, seats, frame, true).get(p);
      return { tight, projected: projectPiece(space.active.box(u, v, w, h, layer), tight) };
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
      const conflict = readerConflicts(T, p).length ? '기록 엇갈림' : '';
      const content = [line('piece-face', tag('piece-name', name),
        ...(extra ? [tag('piece-meta', extra)] : []),
        ...(showClock ? [tag('piece-clock', T.pieceCheckedAt(clock, record.time))] : []),
        ...(conflict ? [tag('piece-conflict', conflict)] : []))].filter(Boolean);
      const attrs = { class: 'egd-reader-part egd-cut-piece', data: { role, layer: p.layer, observed: stateTag,
        ...(conflict ? { conflict: 'true' } : {}) } };
      if (record !== frame) return el('span', attrs, ...content);
      const key = pieceKey(p);
      const overlay = checks && p === activation;
      const pick = () => {
        if (trace?.select(frame, p)) return;
        if (overlay) overlayChecks(!layered, p);
        else if (!enterPart(p, key)) dispatch({ partKey: p === chosen && !atRoot ? state.scopeKey : p.itemKey, checkLayered: false }, key);
      };
      const node = button('part', key, pick, {
        ...attrs, data: { ...attrs.data, testid: 'ontology-reader-part', readerKey: key },
        'aria-label': [partName(p), count(p), detail(p), conflict, captionFor(p),
          trace?.supports(p) && (role === 'host' ? T.traceClock : T.traceTypes), trace?.supports(p) && T.traceLift,
          overlay && (layered ? T.checkUnstack : T.checkStack)].filter(Boolean).join(' · '),
        ...(overlay ? { 'aria-expanded': String(layered) } : {}),
        title: [partName(p), detail(p), conflict].filter(Boolean).join(' · '), 'aria-pressed': String(p === chosen),
      }, ...content);
      parts.set(p, node);
      trace?.install(p, node);
      if (trace?.supports(p)) node.dataset.traceable = 'true';
      seatInRow(node, p);
      layout(node, offsets.get(p.itemKey));
      const commit = base => {
        if (base.pin) pin(p);
        else if (base.checkSnap) overlayChecks(true, p);
        else {
          const apart = layered && (p === activation || p === approval);
          if (apart && !base.snap) {
            // Separating returns the scene to its two planes, in a field of
            // another height. Seat the lifted chip where that scene will
            // project it, then carry over the distance to the hand.
            layout(node, [0, 0]);
            const before = box(node);
            const seat = seatWhen(p);
            panel.dataset.layered = 'false';
            plane.dataset.spatial = seat.tight ? 'small' : 'wide';
            seatPiece(node, seat.projected);
            const after = box(node), field = box(plane);
            const [x, y] = base.next.get(p.itemKey);
            const center = (b, side, span) => b[side] + b[span] / 2;
            base.next.set(p.itemKey, [
              x * (base.rect.width / field.width) + 100 * (center(before, 'left', 'width') - center(after, 'left', 'width')) / field.width,
              y * (base.rect.height / field.height) + 100 * (center(before, 'top', 'height') - center(after, 'top', 'height')) / field.height,
            ]);
          }
          dispatch({ locations: base.snap ? [] : [...base.next], partKey: base.snap ? state.scopeKey : p.itemKey,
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
          // Reuse the piece's own seat without copying a button or its content.
          // Off the planes the role's responsive geometry still applies.
          carrying = start;
          start.origin = el('span', { class: 'egd-cut-piece egd-cut-origin', 'aria-hidden': 'true',
            data: { role, testid: 'ontology-reader-drag-origin' } });
          const { projected } = marks.get(p) || {};
          if (projected) seatPiece(start.origin, projected);
          else seatInRow(start.origin, p);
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
        const hint = onTray ? tray.textContent : base.checkSnap ? T.checkStack : base.snap ? T.compareTouch : captionFor(p);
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

    const space = readerSpace({ frame, model, frameFor, chosen, atRoot, state });
    const sheets = !joined && !layered && readerSheetArt(space);
    if (sheets) plane.appendChild(sheets);
    plane.appendChild(connector);
    for (const p of roles.values()) plane.appendChild(makePiece(p));
    if (sheets) {
      for (const [part, node] of parts) marks.set(part, { node, name: partName(part) });
      let relations = null;
      const { light, resize } = projectReaderSpace({ T, frame, model, frameFor, state, chosen, atRoot, journeyBetween, plane,
        table: panel, marks, button, moveTo, dispatch, svg: sheets, section: true, onLayout: draw, onReach: parts => relations?.across(parts) });
      if (focusTargets) {
        let layouts = focusTargets.get('scene-layout');
        if (!layouts) focusTargets.set('scene-layout', layouts = []);
        layouts.push(resize);
      }
      relations = relateReaderLayers({ T, frame, table: panel, plane, marks, chosen, atRoot, light, section: true });
    }
    if (workspace && hasRole('host') && hasRole('os')) plane.dataset.layered = 'true';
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
      connector.appendChild(path);
      ties.push({ parent, child: node, path });
    }
    if (joined) {
      const lines = [];
      if (workspace) {
        const all = pair.length > 2;
        if (pair.every(p => p.proof?.settings)) lines.push(all ? T.allDeclared : T.bothDeclared);
        const os = roles.get('os');
        if (os && pair.every(p => p.parentKey === os.itemKey)) lines.push((all ? T.allInside : T.bothInside)(os.label));
        const list = roles.get('list');
        if (list && list.proof.engine === pair[0].proof.engine && list.parentKey === pair[0].parentKey) {
          const verified = [list, ...list.children].filter(p => p.proof?.verified && p.proof.engine === list.proof.engine);
          if (verified.length) {
            const stages = verified.map(p => p === list ? T.listed : label(p)[0]).join(' · ');
            lines.push(T.onlyHere(list.proof.engine, stages));
            for (const p of pair.slice(1)) lines.push(T.unseenHere(p.proof.engine));
            // Three settings fill the row. The gap goes above those it is about.
            plane.appendChild(el('div', { class: 'egd-cut-unseen', data: { testid: 'ontology-reader-unseen' }, 'aria-hidden': 'true',
              ...(crowded ? { style: { left: 'calc(' + seatLeft(1) + ' + 6px)', right: 'auto',
                width: 'calc(' + (pair.length - 1) + ' * ' + seatWidth + ' - 6px)',
                top: 'var(--check-top, calc(var(--shelf) - var(--paper-h) - 15% - 3px))', height: 'var(--check-height, 15%)' } } : {}),
            }, tag('piece-name', stages), tag('piece-meta', T.noStages)));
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
        // The slots of this preview hold one part of each role. Several devices
        // have more, so their time is named until it is opened.
        temporary = multiHost || nextParts?.multiHost ? el('div', { class: 'egd-reader-temporary', 'aria-hidden': 'true',
          data: { testid: 'ontology-reader-temporary', slice: next.slice } }, tag('scope', next.status)) : el('div', { class: 'egd-cut-field egd-cut-preview', 'aria-hidden': 'true',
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
      else if (state.scopeKey && !joined && !shifted) descend(chosen.parentKey, pieceKey(chosen));
      else reset();
    });
    const folder = layered && activity ? activityFolder({ T, summary: activity, button, tag, line, dispatch, state,
      targets: [parts.get(approval), parts.get(activation), status], empty, engine: listItem.proof.engine }) : null;
    const rail = destinations ? historyRail({ T, history, state, dispatch, button, tag, line, open: openHistory,
      model, frame, dial, destinations }) : null;
    const comparison = compare(state.traceInline);
    const inline = comparison?.dataset?.testid === 'ontology-reader-trace-result';
    const spread = line('spread', panel, rail, found, folder, comparison, inline ? null : pinNotice());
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
          !a.conceptId || a.conceptId !== b.conceptId || a.layer !== b.layer || b.proof.state !== 'yes' ||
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
            !p || p.hidden || p.wasPlan !== planned || p.verified !== (!planned && p.state === 'yes') ||
            // A plan names what should be there. An observation can also have
            // found nothing, or have counted only some of what it looked for.
            !(planned ? ['yes'] : ['yes', 'no', 'unknown']).includes(p.state) ||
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
    // Only a part that was seen there can match, so a link counts towards a
    // match only when both of its ends were.
    const seen = observed.parts.filter(p => p.proof.verified);
    const links = (f, ends) => ends.reduce((n, p) => n + p.links.filter(link =>
      (link.kind === 'runs_on' || link.kind === 'implemented_by') && ends.includes(f.byKey.get(link.key))).length, 0);
    if (typeof observedAt !== 'string' || Date.parse(observedAt) !== observed.at ||
        new Date(observed.at).toISOString() !== observedAt ||
        ![matched, total, relationsMatched, relationsTotal].every(n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0)) ||
        total !== frame.parts.length || matched > Math.min(total, seen.length) ||
        relationsTotal !== links(frame, frame.parts) || relationsTotal > 24 ||
        relationsMatched > Math.min(relationsTotal, links(observed, seen), matched * matched / 2)) return;
    return { observed, matched, relationsMatched, details: planParts(frame, observed, report) };
  }

  function readerPlanOverlay({ T, model, frame, plan, atRoot, table, state, button, tag, isCurrent, marks, evidence, paired, onTurn }) {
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
    const keyed = details && [...marks].some(([part, mark]) => !mark.hidden && details.peers.has(part));
    const shell = keyed && details.peers.get(plan.host) === scene.host && scene.host &&
      atRoot && !plan.multipleHosts && !scene.multipleHosts;
    let legend;
    if (keyed) {
      table.dataset.planParts = 'true';
      if (shell && plan.layers.size === 2 && marks.size === 3 &&
          plan.marks.filter(m => m.role === 'object').length === 2) table.dataset.planDesk = 'true';

    }
    // An indexed match is the only reason to draw a second contour.
    const underlay = svgEl('svg', { viewBox: '0 0 800 540', preserveAspectRatio: 'none', class: 'egd-reader-plan-underlay',
      'aria-hidden': 'true', focusable: 'false', 'pointer-events': 'none', inert: '',
      data: { testid: 'ontology-reader-plan-underlay' } });
    const guide = keyed && svgEl('svg', { viewBox: '0 0 800 540', preserveAspectRatio: 'none', class: 'egd-reader-plan-guide',
      'aria-hidden': 'true', focusable: 'false', 'pointer-events': 'none', inert: '' });
    const traces = new Map(), paths = [];
    if (keyed) {
      for (const [part, { spot, hidden }] of marks) {
        if (hidden || !details.peers.has(part)) continue;
        const measured = name => svgEl('g', { class: 'egd-reader-plan-' + name, data: { planRole: spot.role } },
          ...contactShadow('', 9),
          svgEl('path', { class: 'egd-reader-measure-edge', transform: 'translate(0 9)' }),
          svgEl('path', { class: 'egd-reader-measure-face' }));
        const imprint = measured('imprint'), anchor = measured('anchor');
        guide.appendChild(imprint);
        underlay.appendChild(anchor);
        traces.set(part, { imprint, anchor });
      }
      for (const { from, to } of details.links) {
        if (!traces.has(from) || !traces.has(to)) continue;
        const path = svgEl('path', { class: 'egd-reader-plan-link', fill: 'none' });
        path.style.display = 'none';
        underlay.appendChild(path);
        paths.push({ from, to, path });
      }
    }
    // A registered plan settles 24 drawing units onto its measured outline.
    // Reuse the current projection on every layout, including narrow views.
    const layout = () => {
      if (table.dataset.planDesk) {
        // The grip hangs on the device it moves. Publish the lower left
        // corner of that projected seat as a share of the drawing's width.
        const { x, y, w, h } = marks.get(plan.host).projected;
        table.style.setProperty('--plan-seat-x', String((x - w / 2 - 400) / 800));
        table.style.setProperty('--plan-seat-y', String((y + h / 2 - 270) / 800));
      }
      for (const [part, { imprint, anchor }] of traces) {
        const { hidden } = marks.get(part);
        for (const group of [imprint, anchor]) group.style.display = hidden ? 'none' : '';
        if (hidden) continue;
        const { x, y, outline } = marks.get(part).projected;
        for (const group of [imprint, anchor]) {
          group.setAttribute('transform', 'translate(' + x + ' ' + (y + 24) + ')');
          for (const path of group.children) path.setAttribute('d', outline);
        }
      }
      for (const { from, to, path } of paths) {
        if (marks.get(from).hidden || marks.get(to).hidden) { path.setAttribute('d', ''); continue; }
        const a = marks.get(from).projected, b = marks.get(to).projected;
        // Indicate the shared contact, not a line through both labels.
        const left = Math.max(a.x - a.w / 2, b.x - b.w / 2) + 24;
        const right = Math.min(a.x + a.w / 2, b.x + b.w / 2) - 24;
        const touchY = 24 + (a.y + b.y + Math.sign(b.y - a.y) * (a.h - b.h) / 2) / 2;
        const segment = right > left ? 'M' + left + ' ' + touchY + 'H' + right
          : 'M' + ((a.x + b.x) / 2) + ' ' + (touchY - 10) + 'v20';
        path.setAttribute('d', segment);
      }
    };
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
      if (traces.has(picked)) delete traces.get(picked).anchor.dataset.planPicked;
      for (const { path } of paths) {
        path.style.display = 'none';
        delete path.dataset.planPicked;
      }
      detail.remove();
      delete table.dataset.planDetail;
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
      const absent = !peer && part.proof.planStatus === 'verified_absent';
      node.dataset.seated = peer ? 'yes' : 'unknown';
      if (seat) seat.dataset.planSeat = node.dataset.seated;
      const finding = peer ? '실측 기록과 일치해요' : absent ? '실측에서 없는 것으로 확인했어요'
        : '실측과 일치하는지 확인되지 않았어요';
      node.dataset.planPicked = 'true';
      node.setAttribute('aria-pressed', 'true');
      previous = Array.from(ticket.children, child => [child, child.hidden]);
      for (const [child] of previous) child.hidden = true;
      detail = el('div', { class: 'egd-reader-plan-detail',
        data: { testid: 'ontology-reader-plan-detail', match: peer ? 'yes' : absent ? 'absent' : 'unknown' } },
        tag('plan-name', name), tag('plan-finding', finding));
      if (peer) {
        traces.get(part).anchor.dataset.planPicked = 'true';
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
        const text = [clock + ' 실측', ...relations, ...(readerConflicts(T, peer).length ? ['기록 엇갈림'] : [])].join(' · ');
        detail.appendChild(tag('plan-proof', text));
        if (!controls.has(peer)) controls.set(peer, evidence(observed, peer));
        detail.appendChild(controls.get(peer));
      }
      ticket.appendChild(detail);
      table.dataset.planDetail = 'true';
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
        else node.dataset.planMatch = proven ? 'yes' : part.proof.planStatus === 'verified_absent' ? 'absent' : 'unknown';
      }
      table.dataset.planOverlay = summary.dataset.state = mode;
      onTurn?.();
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
    return { guide, underlay, handle, legend, summary, layout, inspect, slide, finishSlide, attach(node) { ticket = node; }, sync() {
      const next = Boolean(table.dataset.preview || table.dataset.compare || table.dataset.between === 'true');
      if (suspended === next) return;
      suspended = handle.hidden = next;
      cancel();
      show(false);
    } };
  }

  function renderReaderTable({ T, frame, chosen, atRoot, column, model, frameFor, peerFor, journeyBetween, selectTime, moveTo, state, activity, history, openHistory, isCurrent,
    dispatch, descend, button, line, tag, evidence, focusTargets, places, visit, timeBar, compact, pinNotice, mountJourney, plan, path, found }) {
    const savedOrder = model.timeline || [];
    // A plan can have been written before a later measurement. Keep the
    // model's slice order intact. On a verified pair the dial represents
    // record time in both directions, including after visiting the other end.
    const proposal = savedOrder.length === 2 && savedOrder.find(f => f.planned);
    const pair = proposal && readerPlanPair(T, model, proposal, state.subjectId);
    const timeline = pair?.observed ? [proposal, pair.observed] : savedOrder;
    const canScrub = timeline.length > 1 && timeline.includes(frame);
    const canLift = !plan.scope && !frame.capture && plan.layers.size === 2 && !plan.ink;
    const open = state.openCase || plan.hardware.includes(chosen);
    const motion = state.motion || '';
    state.motion = '';
    const outside = () => dispatch({ partKey: frame.root.itemKey, scopeKey: null, lifted: false, pov: 'virtual' }, 'position');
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
    const take = p => p === chosen && !atRoot && plan.scope ? dispatch({ partKey: plan.scope.itemKey }, 'part:' + p.itemKey)
      : p === chosen && !atRoot ? outside() : dispatch({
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
        const title = titleIn(T, record, part, name);
        const when = [record.cancelled || record.planned ? record.status : T.slices[record.slice],
          proof?.clock || record.time || record.date].filter(Boolean).join(' · ');
        const counted = Number.isInteger(proof?.observedCount) && Number.isInteger(proof?.expectedCount);
        const marked = record.unverified || record.cancelled || record.planned;
        const result = marked ? record.status : counted ? T.readCount(proof.observedCount, proof.expectedCount)
          : role === 'approval' ? T.outcome[proof.state] : proof?.result || T.layer[part.layer] || record.status;
        const measured = !marked && proof && !proof.stale && !proof.simulation && !proof.wasPlan;
        return { name, title, host: sectionParts(record)?.multiHost && hostOf(record, part), when, result, role, stage, measured, proof, counted };
      };
      const [left, right] = pins.map(read);
      const measured = left.measured && right?.measured;
      // The checks of one device say nothing about the setup of another.
      const apart = b && a.record === b.record && left.host !== right.host;
      // At another time, only a continuing device shows that both are its own.
      const oneDevice = () => {
        if (a.record === b.record || !(left.host || right.host)) return !apart;
        const [from, to] = pins.map(({ record, part }) => ({ record, part: hostOf(record, part) }));
        return !!from.part && !!to.part && pinIdentity(model, from, to, T)?.state === 'continued';
      };
      const stages = measured && left.stage && right.stage && left.role !== right.role && oneDevice();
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
        if (apart || left.name !== right.name) return T.compareValue(left.title, right.title);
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
        const { title: name, when, result, role } = i ? right : left;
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
    // Selecting the outer evidence card first keeps its comparison handles
    // available. Its trail or a second press enters the composition. Once
    // inside, pressing a child with contents always opens its own level.
    const enterPart = (part, focus) => {
      if (plan.scope && part === chosen) {
        descend(part.parentKey, 'part:' + part.itemKey);
        return true;
      }
      if (!part.children.length || part === frame.root) return false;
      if (!plan.scope && part.proof && part.parentKey === frame.root.itemKey && part !== chosen) return false;
      descend(part.itemKey, focus);
      return true;
    };
    const roles = frame.presentation === 'listing' && !canScrub ? null : sectionParts(frame);
    if (roles) {
      if (plan.scope) {
        const visible = new Set(plan.marks.map(m => m.part));
        for (const [role, part] of roles) if (!visible.has(part)) roles.delete(role);
      }
      return renderReaderSection({ T, frame, chosen, atRoot, model, frameFor, journeyBetween, moveTo, state, motion, dispatch, descend, enterPart, button, activity, history, openHistory,
        tag, line, evidence, focusTargets, tray, over, pin, holds, pins, roles, timeBar, compare, pinNotice, found });
    }
    const spread = (amount, moving = false) => {
      const fraction = Math.min(1, Math.max(0, amount));
      table.style.setProperty?.('--reader-lift', String(fraction));
      table.dataset.layers = fraction >= .5 ? 'apart' : 'together';
      // A cancelled pull eases home in place, and its connectors go with it.
      if (moving) delete table.dataset.returning;
      else if (table.dataset.lifting === 'true') table.dataset.returning = 'true';
      table.dataset.lifting = String(moving);
      lift(fraction);
    };
    const setLifted = value => dispatch({ lifted: value, partKey: chosen.itemKey,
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
    const space = readerSpace({ frame, model, frameFor, chosen, atRoot, state });
    const sheets = readerSheetArt(space);
    // Names that stand on the planes and follow their projection.
    const planeNames = [];
    const plane = (art, preview, highlight, locating = false) => {
      const seats = new Map();
      const drawing = readerSceneArt(art, seats);
      const elements = preview ? [drawing] : [sheets, drawing];
      // Share the name across adjacent sibling layers. Their ordinals
      // still refer to the full frame, even in the preview.
      const ordinals = new Map();
      if (!art.scope && (locating || !preview)) {
        const siblings = art.marks.filter(m => m.role === 'object');
        const first = siblings[0]?.part;
        if (siblings.length > 1 && siblings.every(m => m.part.placeOrdinal &&
            m.part.parentKey === first.parentKey && label(m.part) === label(first))) {
          const top = Math.min(...siblings.map(m => m.y - m.h / 2));
          const node = el('span', { class: 'egd-reader-place-group',
            style: { left: '50%', top: Math.max(70, top - (preview ? 36 : 42)) / 5.4 + '%' } }, label(first));
          elements.push(node);
          if (!preview) {
            table.dataset.grouped = 'true';
            planeNames.push({ node, parts: siblings.map(m => m.part) });
          }
          for (const { part } of siblings) ordinals.set(part, T.ordinal(part.placeOrdinal));
        }
      }
      for (const m of art.marks) {
        const part = m.part, role = m.role;
        const verdict = readerVerdict(T, part);
        Object.assign(seats.get(part).dataset, verdict.data);
        if (role === 'chip' && !open && part !== highlight) continue;
        const shortName = occurrenceName(art, m);
        const showsParent = art.marks.some(other => other.part.itemKey === part.parentKey);
        const localName = part.placeOrdinal ? T.numberAt(label(part), part.placeOrdinal) : label(part);
        const badge = tag('inscription', ordinals.get(part) || (showsParent ? localName : shortName));
        if (preview) {
          const picked = part === highlight;
          if (picked) {
            const seat = seats.get(part);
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
        const isSystem = canLift && part === plan.system && !part.children.length;
        const mark = button('part', key, () => {
          if (comparison?.inspect?.(part) || enterPart(part)) return;
          take(part);
        }, {
          class: 'egd-reader-part egd-reader-mark', style: art.scope ? {} : spot(m),
          data: { testid: 'ontology-reader-part', readerKey: key, role, layer: part.layer, ...verdict.data,
            ...(ordinals.has(part) ? { ordinal: 'true' } : {}) },
          title: [name, description, verdict.label].filter(Boolean).join(' · '),
          'aria-pressed': String(part === chosen),
          'aria-label': [T.openPart(name), description, verdict.label].filter(Boolean).join(' · '),
        }, badge, tag('sr', description), verdict.node);
        const seat = seats.get(part);
        if (ordinals.has(part) && part === chosen) seat.dataset.ordinalPicked = 'true';
        marks.set(part, { spot: m, name, node: mark, pressed: String(part === chosen), seat });
        const lift = value => {
          seat.dataset.lift = String(value || part === chosen);
        };
        if (part === chosen) lift(true);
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
          seat.style.transform = 'translate(' + (x * sceneScale) + 'px,' + (y * sceneScale - 14) + 'px)';
          mark.style.translate = x * scale + 'px ' + (y * scale - 16) + 'px';
          mark.style.rotate = Math.max(-5, Math.min(5, x * .08)) + 'deg';
        }, (base, cancelled, e) => {
          if (comparison?.finishSlide?.(base, cancelled, e)) return;
          const dropping = !cancelled && over(e.clientX, e.clientY);
          table.dataset.carry = 'false';
          tray.dataset.over = 'false';
          mark.dataset.lifted = 'false';
          seat.style.transform = '';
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
        for (const [layer, type] of [['virtual', 'upper'], ['physical', 'lower']]) {
          if (!art.layers.has(layer)) continue;
          const node = tag(type, T.layer[layer]);
          labels.push(node);
          if (!preview) planeNames.push({ node, layer });
        }
        elements.push(line('strata', ...labels));
      }
      return el('div', { class: 'egd-reader-plane', data: { shape: art.shape, ink: String(art.ink),
        single: String(art.layers.size === 1), ...(!preview && ordinals.size ? { grouped: 'true' } : {}) } }, ...elements);
    };
    const art = plane(plan, false);
    for (const mark of marks.values()) mark.hidden = open && mark.spot.role === 'stand';
    let relations = null;
    const comparison = readerPlanOverlay({ T, model, frame, plan, atRoot, table, state, button, tag, isCurrent,
      marks, evidence, paired: proposal === frame && pair, onTurn: () => relations?.rest() });
    const { light, lift, times, resize } = projectReaderSpace({ T, frame, model, frameFor, state, chosen, atRoot, journeyBetween,
      plane: art, table, marks, button, moveTo, dispatch, svg: sheets, scope: plan.scope,
      onLayout: comparison?.layout, onReach: parts => relations?.across(parts), labels: planeNames });
    if (focusTargets) {
      let layouts = focusTargets.get('scene-layout');
      if (!layouts) focusTargets.set('scene-layout', layouts = []);
      layouts.push(resize);
    }
    const layerSheets = Array.from(sheets.children).filter(n => n.dataset?.testid === 'ontology-reader-sheet');
    relations = relateReaderLayers({ T, frame, plan, table, plane:art, marks, chosen, atRoot, open, light, labels: planeNames.map(({ node }) => node),
      strata: planeNames.filter(({ layer }) => layer).map(({ layer, node }) => ({ layer, node, sheets: layerSheets.filter(n => n.dataset.layer === layer) })) });
    for (const [i, col] of model.columns.entries()) if (timeBar.children[i]) times(timeBar.children[i], frameFor(col));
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
    const ownClock = proof?.verified && !frame.planned && proof.clock && frame.time && proof.clock !== frame.time;
    const inscription = frame.planned ? stamp : declaration || frame.manifest || inspection || ownClock
      ? [stamp, proof?.clock || frame.time].filter(Boolean).join(' · ')
      : frame.slice === 'past' && stamp === T.historical ? T.historical
        : [frame.slice === 'present' ? T.now : T.slices[frame.slice], stamp].filter(Boolean).join(' · ');
    const onLayer = plan.shape === 'layers' && marks.has(chosen) && !atRoot;
    const labelOnLayer = onLayer && !declaration && !inspection && !frame.manifest && !ownClock && !state.reverse;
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
    // The side times, the dial and the handles take every edge of the scene.
    // The way out of it stands in the row above, beside the path it leaves.
    if (!atRoot && !frame.capture) path.appendChild(button('home', 'home', outside, {}, '↖ ', T.resetScene));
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
    // The rows over the table come and go with what is recorded. The scene is as high as what they leave of the card.
    const room = table.closest ? () => {
      const main = table.closest('.egd-ontology-human-main'), at = main && table.getBoundingClientRect();
      if (!at?.width) return;
      let over = (at.top - main.getBoundingClientRect().top) * table.offsetWidth / at.width;
      for (let node = table.parentElement; node; node = node === main ? null : node.parentElement) over += node.scrollTop;
      table.style.setProperty('--rows-over', `${Math.round(over)}px`);
    } : () => {};
    if (controls.length && win?.ResizeObserver) {
      const orientation = new win.ResizeObserver(() => {
        if (!table.isConnected) return orientation.disconnect();
        size();
        room();
      });
      orientation.observe(table);
      if (focusTargets) {
        let layouts = focusTargets.get('scene-layout');
        if (!layouts) focusTargets.set('scene-layout', layouts = []);
        layouts.push(() => {
          if (!table.isConnected || !table.clientWidth) return;
          size();
          room();
        });
      }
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
        const origin = plan.scope ? { ...plan, scope: null,
          marks: plan.marks.filter(m => !marks.get(m.part).hidden)
            .map(m => ({ ...m, ...marks.get(m.part).projected })) } : plan;
        stage.appendChild(plane(visible ? dest : origin, true, visible ? part : undefined, true));
      };
      table.appendChild(readerPostcards({ T, places, subjectId: state.subjectId, button, tag, line, visit, dismiss, preview }));
    }
    const rest = !state.choosing && plan.extra.length ? [line('rest', ...plan.extra.map(p => {
      const verdict = readerVerdict(T, p);
      return button('part', 'part:' + p.itemKey, () => take(p), {
        title: T.openPart(p.label),
        data: { layer: p.layer, testid: 'ontology-reader-part', readerKey: 'part:' + p.itemKey, ...verdict.data },
      }, [occurrenceName(plan, { part: p }), verdict.label].filter(Boolean).join(' · '), ' ›');
    }))] : [];
    return line('spread', table, comparison?.summary, found, compare(), pinNotice(), ...rest);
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
      traceTried: Object.fromEntries(['host', ...settingRoles].map(role => [role, prior.traceTried?.[role] === true])),
      pov: !jump && prior.pov === 'physical' ? 'physical' : 'virtual',
      textMode: !!prior.textMode, openCase: same && !!prior.openCase, reverse: same && !!prior.reverse,
      notes: !jump && !!prior.notes, motion: same ? prior.motion : '',
      choosing: same && !!prior.choosing, returnKey: same ? prior.returnKey : null,
      inspection: same ? prior.inspection : null, bunch: same ? prior.bunch : null,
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
    // Keep only a key between renders. Refresh can remove or reparent any
    // occurrence, and a selection elsewhere must not inherit the old scope.
    const retainedScope = same && !atRoot && frame.byKey.get(prior.scopeKey);
    const scope = retainedScope && retainedScope !== frame.root && retainedScope.children.length &&
      (chosen === retainedScope || retainedScope.children.includes(chosen)) ? retainedScope : null;
    state.scopeKey = scope?.itemKey || null;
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
      if (Object.hasOwn(payload, 'partKey') && payload.partKey && !Object.hasOwn(payload, 'pov')) {
        // The payload can name an occurrence in another record. Its own root
        // is the whole scene there, not a selection on one of its planes.
        const nextFrame = model.byKey.get(v2.reader.frameKey);
        const selected = nextFrame?.byKey.get(payload.partKey);
        if (selected && selected !== nextFrame?.root) v2.reader.pov = selected.layer;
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
    // Resolve the opened level in the destination's own tree, and only after
    // an explicit journey supplied the endpoint. Its parent can differ from
    // ours. An opened container stays open, a part inside stays inside.
    const levelFor = (next, part, from = chosen) => {
      if (!scope || !part) return null;
      const target = from === scope && part.children.length ? part : next.byKey.get(part.parentKey);
      return target && target !== next.root ? target.itemKey : null;
    };
    const moveTo = (next, focus, nextSlice = next?.slice, landing = null) => {
      if (next === frame && nextSlice === slice) return;
      const part = landing ? landing.part : peerFor(next).peer;
      const partKey = part?.itemKey;
      dispatch({
        slice: nextSlice, frameKey: next?.key, partKey, scrubbed: true,
        scopeKey: levelFor(next, part, landing?.anchor),
        pov: landing?.layer || next?.byKey.get(partKey)?.layer || state.pov,
        locations: [], joined: false, touched: false,
        ...(landing?.anchor || !atRoot ? { fromFrame: frame.key, fromKey: (landing?.anchor || chosen).itemKey }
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
      scopeKey: levelFor(record, part),
      locations: [], joined: false, touched: false, fromFrame: from.key, fromKey: origin.itemKey,
      journeyEnd: returning ? null : { frameKey: end.key, partKey: journey.peer.itemKey },
    }, returning ? 'waypoint:' + frame.key : 'journey-back');
    const goBack = () => visitStep(end, journey.peer, true);
    const selectTime = (col) => moveTo(frameFor(col), 'time:' + col.slice, col.slice);
    const descend = (key, focus = 'position') => {
      const part = frame.byKey.get(key);
      if (!part) return;
      if (state.textMode) return dispatch({ partKey: key, scopeKey: null }, focus);
      const inside = part !== frame.root && part.children.length > 0;
      dispatch({ partKey: key, scopeKey: inside ? key : null, motion: inside ? 'zoom' : '',
        pov: part === frame.root ? 'virtual' : part.layer, lifted: false, joined: false, checkLayered: false }, focus);
    };
    const proposal = frame && !frame.hasBasis && frame.slice === 'present'
      ? frames.find((f) => f.planned && !f.cancelled && f.basis === frame.key) : null;
    const compared = proposal || frame;
    const previous = compared && model.byKey.get(compared.basis);
    const evidence = (f, part = null) => {
      const key = part?.itemKey || f.key;
      const label = part ? titleIn(T, f, part) : f.entry.title;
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
        else if (trail.length > 1) action = () => descend(frame.capture && !scope && !state.textMode ? frame.root.itemKey : chosen.parentKey, 'part:' + chosen.itemKey);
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
    const wrap = () => watchPointer(el('section', {
      class: 'egd-ontology-reader' + (visual ? ' egd-reader-visual' : ''), 'aria-label': T.name, onkeydown: handleKey,
      data: { testid: 'ontology-reader', slice, planned: String(Boolean(frame?.planned)), cancelled: String(Boolean(frame?.cancelled)) },
    }, ...nodes));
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
    const scenePlan = visual ? readerScenePlan(frame, chosen, scope) : null;
    const path = trail.length > 4 ? [trail[0], null, ...trail.slice(-2)] : trail;
    let pathRow = null;
    if (!atRoot) {
      if (!visual || (!frame.capture && !mountJourney && (sectionParts(frame) || scenePlan.shape !== 'layers'))) topicTitle.textContent = chosen.placeOrdinal ? T.numberAt(chosen.label, chosen.placeOrdinal) : chosen.label;
      const nav = el('nav', { class: 'egd-reader-trail', 'aria-label': T.trail, onkeydown: handleKey },
        button('back', 'back', () => descend(chosen.parentKey, 'part:' + chosen.itemKey),
          { title: T.back, 'aria-label': T.back }, '‹'),
        ...path.slice(0, -1).flatMap((p, i) => [
          ...(i ? [tag('separator', '›')] : []),
          p ? button('crumb', 'crumb:' + p.itemKey, () => descend(p.itemKey), {},
            p.placeOrdinal ? T.numberAt(p.label, p.placeOrdinal) : p.label) : tag('note', '…'),
        ]));
      if (visual) {
        // Evidence pieces can be inspected or pinned without leaving the
        // overview. Make entering their composition an explicit action.
        if (!scope && chosen.children.length) nav.appendChild(button('drill', 'drill',
          () => descend(chosen.itemKey), { 'aria-label': titleIn(T, frame, chosen) + ' 하위 구성 펼치기' }, '하위 구성', ' ›'));
        nodes.push(nav);
        pathRow = nav;
      }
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
    // Stands under the scene, not inside its folded notes.
    const [rows] = findings(T, [chosen]);
    const found = rows.length ? el('div', { class: 'egd-reader-findings',
      data: { testid: 'ontology-reader-findings' } }, ...rows) : null;
    if (found && !visual) details.push(found);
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
      const spread = renderReaderTable({ T, frame, chosen, atRoot, column, model, frameFor, peerFor, journeyBetween, selectTime, moveTo, activity, history, openHistory,
        state, dispatch, descend, button, line, tag, evidence, focusTargets, places, visit, timeBar, compact, pinNotice, mountJourney, plan: scenePlan, path: pathRow, found,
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

  // Every host settles a drawn reader in the same steps, once it stands in the
  // document: a finding beside its drop target, the focus back at the height it
  // had, and the group around it in view. A saved page carries only the two
  // functions it is built from, so the steps travel with the view. The result
  // stops the watch on a placed finding.
  function settle({ host, focusTargets, focus: key, y: priorY, standalone = false, pinned = false, reveal }) {
    let release = null;
    // Settle width-dependent scene projections and handle seats synchronously on mount
    // instead of waiting for an asynchronous ResizeObserver tick after paint.
    for (const run of focusTargets.get('scene-layout') || []) run();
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
        release = () => watcher.disconnect();
      }
    }
    if (!key) return release;
    const focus = focusTargets.get(key) || focusTargets.get('position');
    focus?.focus?.({ preventScroll: true });
    // A history return or Undo can replace the whole layout. Restore the
    // source in the reader's own scroll area before checking visibility.
    const anchored = Number.isFinite(priorY) && !!focus?.getBoundingClientRect;
    if (anchored) {
      // Only the exported document owns its page scroll. Inside a card the
      // shell owns every scroll area around the host, so the search ends there.
      let scroller = standalone && focus.ownerDocument?.scrollingElement, scale = 1;
      for (let node = focus.parentElement; node && node !== focus.ownerDocument?.body; node = node !== host && node.parentElement) {
        if (node.scrollHeight <= node.clientHeight ||
            !/^(auto|scroll)$/.test(node.ownerDocument?.defaultView?.getComputedStyle?.(node).overflowY)) continue;
        scroller = node;
        // A zoomed canvas scales what is seen, never the scroll distance.
        if (node.offsetHeight > 0) scale = node.getBoundingClientRect().height / node.offsetHeight || 1;
        break;
      }
      if (scroller) scroller.scrollTop += (focus.getBoundingClientRect().top - priorY) / scale;
    }
    // A return from another topic replaces the whole scroller. Expose the
    // comparison and its controls together if focus would be off screen.
    const show = (node, block = 'nearest') => node?.scrollIntoView?.({ block, inline: 'nearest', behavior: 'instant' });
    const around = name => focus?.closest?.('.egd-reader-' + name);
    if (key === 'stack' || key.startsWith('pin:')) {
      // A direct drop can create the board below the entire time rail.
      // Show the result before focusing a control on a short screen.
      show(around('board'), 'center');
      show(focus);
    } else if (key === 'trace-open') {
      // A keyboard drop can reach a time point outside the viewport.
      // Leave an already visible result anchored at the drop location.
      show(around('trace-result') || focus);
    } else if (key.startsWith('part:') && !pinned) show(focus);
    else if (key.startsWith('route:') || key.startsWith('route-tag:')) {
      show(around('routes') || focus);
      show(focus);
    } else if (key === 'bundle-handle' || key === 'bundle-join' || key.startsWith('leaf:')) show(around('bundle') || focus);
    else if (key === 'dial' || key.startsWith('history-')) show(around('history') || focus);
    // A host that rebuilds its own scroller may still have to follow the rest.
    else if (focus && !anchored && reveal) reveal(focus);
    // Leaving a part puts the focus on the scene's own place, which can stand
    // below a short screen. In view already, it does not move.
    else if (focus && focus === focusTargets.get('position')) show(focus);
    return release;
  }
  return Object.assign(renderSubjectReader, { settle, findings, titleIn });
}

// Development records are an independent view. Fetch and authorization are
// owned by the card; no private graph or write callback reaches this panel.
// The card calls the result when it takes the panel away.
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
  return mountOntologyReaderPanel({ host, topics, resolve, state, el, renderSubjectReader, isCurrent, T,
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
  let returnTo = null, release = null;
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
      const title = p => renderSubjectReader.titleIn(T, owner, p);
      proof.appendChild(el('strong', {}, title(item)));
      if (!rows.length) proof.appendChild(el('p', {}, T.noProofHere));
      const found = renderSubjectReader.findings(T, rows);
      for (const [i, p] of rows.entries()) {
        proof.appendChild(el('div', { class: 'egd-reader-origin-proof' },
          ...(rows.length > 1 ? [el('strong', {}, title(p))] : []), el('div', {}, p.proof.source),
          el('div', {}, p.proof.result), ...(p.proof.note ? [el('div', {}, p.proof.note)] : []), ...found[i]));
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
    release?.();
    host.textContent = '';
    if (order.length > 1 || topicTitle.textContent !== label(current.label)) host.appendChild(nav);
    if (needsRecheck === true) host.appendChild(el('small', { data: { testid: 'ontology-reader-recheck' } },
      standalone ? T.savedPartial : T.sourcePartial));
    host.appendChild(topicHead);
    host.appendChild(section);
    host.appendChild(proof);
    const { focus, y } = state.pendingHumanFocus || {};
    state.pendingHumanFocus = null;
    release = renderSubjectReader.settle({ host, focusTargets, focus, y, standalone, pinned: !!state.reader?.pins?.length });
  }
  render();
  return () => { release?.(); release = null; };
}
