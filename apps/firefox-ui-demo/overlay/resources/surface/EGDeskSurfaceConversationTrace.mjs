// A private copy carries only clocks, closed categories and bounded totals.
// Rebuild each field. Do not pass the input object to the HTML serializer.
export function conversationMoments(trace) {
  if (trace?.status !== 'available' || !Array.isArray(trace.entries) || trace.entries.length > 32) return null;
  const time = v => typeof v === 'string' && v.length === 24 && Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString() === v ? Date.parse(v) : null;
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1000;
  const stages = ['none', 'blocked', 'attempted', 'answered', 'unconfirmed', 'invalidReply'];
  const requests = ['web', 'mcp', 'other', 'delegation', 'read', 'shell', 'edit'];
  const entries = [];
  // A sequence describes order only. It never supplies a citation or an
  // attributed request. Reject a partial, overlapping or ambiguous interval.
  const sequences = new Map();
  const confirmed = new Map();
  function acceptSaved(entry, row) {
    if (row.status !== 'matched' || Object.hasOwn(row,'origin')) return;
    const saved = Object.getOwnPropertyDescriptor(row,'saved')?.value;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) ||
        ![null,Object.prototype].includes(Object.getPrototypeOf(saved)) ||
        Reflect.ownKeys(saved).some(k => !['at','deadline','tier'].includes(k) ||
          !Object.hasOwn(Object.getOwnPropertyDescriptor(saved,k),'value'))) return;
    const at = time(saved.at);
    if (at == null || at < entry.at || at > entry.prepared) return;
    const event = { at };
    if (Object.hasOwn(saved,'deadline')) {
      const until = time(saved.deadline);
      if (saved.deadline !== 'withdraw' &&
          (until == null || until <= at || until - entry.at > 30 * 86400000)) return;
      event.deadline = until ?? 'withdraw';
    }
    if (Object.hasOwn(saved,'tier')) {
      if (!['withdraw','standard','fast'].includes(saved.tier)) return;
      event.tier = saved.tier;
    }
    if (event.deadline !== undefined || event.tier) confirmed.set(entry,event);
  }

  function acceptSequence(entry,row) {
    const seq = row.following;
    if (row.status !== 'matched' || !seq || typeof seq !== 'object' || Array.isArray(seq) ||
        ['requestedAt','requestKind','returnedAt','citedAt'].some(k => Object.hasOwn(row,k))) return;
    const { replyAt, requestedAt, requestKind, returnedAt, nextSubmittedAt } = seq;
    const reply = time(replyAt), request = time(requestedAt), output = time(returnedAt), next = time(nextSubmittedAt);
    if (Object.hasOwn(seq,'nextSubmittedAt')) {
      if (next > entry.received && !['replyAt','requestedAt','requestKind','returnedAt'].some(k => Object.hasOwn(seq,k))) {
        sequences.set(entry,{next});
      }
      return;
    }
    if (['replyAt','requestedAt','returnedAt'].some(key => Object.hasOwn(seq,key) && time(seq[key]) == null) ||
        (reply == null && request == null) || (reply != null && reply < entry.received) ||
        (request == null ? output != null || Object.hasOwn(seq,'requestKind') :
          request < entry.received || !requests.includes(requestKind)) ||
        (output != null && (output < request || (reply != null && output < reply)))) return;
    sequences.set(entry,{
      ...(reply == null ? {} : {reply}),
      ...(request == null ? {} : {request,kind:requestKind}),
      ...(output == null ? {} : {output}),
    });
  }
  for (const row of trace.entries) {
    if (!row || !['matched', 'prepared', 'host'].includes(row.status)) continue;
    if (row.origin === 't3Completion' && row.status !== 'prepared') continue;
    const hasHost = row.status !== 'prepared';
    const hasDecision = row.status !== 'host';
    const entry = { status: row.status };
    if (!hasHost && row.origin === 't3Completion') entry.notice = true;
    if (hasDecision) {
      const at = time(row.at), prepared = time(row.preparedAt);
      const { route, selected, included, pick_s1, pick_s2, classify_turn } = row;
      if (at == null || prepared == null || prepared < at ||
          !['model', 'local', 'fallback'].includes(route) || (route === 'model' && pick_s2 !== 'answered') ||
          ![pick_s1, pick_s2, classify_turn].every(stage => stages.includes(stage)) ||
          !count(selected) || !count(included) || selected < included) continue;
      Object.assign(entry, { at, prepared, route, selected, included, steps: [pick_s1, pick_s2, classify_turn] });
    }
    if (hasHost) {
      const submit = time(row.submittedAt), received = time(row.receivedAt);
      if (submit == null || received == null || received < submit || (hasDecision && entry.prepared > submit)) continue;
      Object.assign(entry, { submit, received });
      if (!hasDecision) {
        if (!count(row.visiblePages) || row.visiblePages < 1 || row.visiblePages > 32) continue;
        entry.pages = row.visiblePages;
      }
      const cited = time(row.citedAt), request = time(row.requestedAt), output = time(row.returnedAt);
      if (request != null && request >= received && requests.includes(row.requestKind)) {
        entry.request = request;
        entry.kind = row.requestKind;
        if (output != null && output >= request) entry.output = output;
      }
      if (cited != null && cited >= received && (entry.output == null || cited <= entry.output)) entry.cited = cited;
    }
    acceptSaved(entry,row);
    acceptSequence(entry,row);
    entries.push(entry);
  }
  entries.sort((a,b) => (b.submit ?? b.at) - (a.submit ?? a.at));
  for (const [i,entry] of entries.entries()) {
    const seq = sequences.get(entry);
    if (trace.entries.length !== entries.length) continue;
    const peers = entries.filter(other => other !== entry && (other.submit ?? other.at) === entry.submit);
    // Two distinct deliveries can have the very same submission clock.
    // The local record travels with its own receipt, never with a neighbour.
    if (confirmed.has(entry) && !peers.some(other => other.received == null || other.received === entry.received)) {
      entry.saved = confirmed.get(entry);
    }
    if (!seq || peers.length) continue;
    const later = entries[i-1];
    if (seq.next != null) {
      if (later?.status !== 'matched' || later.submit !== seq.next ||
          entries.filter(e => e.submit === seq.next).length !== 1) continue;
    } else if (later && (later.submit ?? later.at) <= Math.max(seq.reply ?? 0,seq.request ?? 0,seq.output ?? 0)) continue;
    entry.following = seq;
  }
  return { entries, trimmed: trace.trimmed === true, hostAvailable: trace.hostAvailable === true,
    unpairedHidden:trace.unpairedHidden === true };
}

// Also embedded verbatim in the local HTML. All navigation stays on the
// device. Visiting an earlier workspace does not link it to a conversation.
export function mountConversationTrace({el,svgEl,main,host,topics,conversation,start}) {
  const prefix = 'egd-reader-conversation';
  const attrs = (name, props = {}) => ({
    class: prefix + (name ? '-' + name : ''),
    data: { testid: 'ontology-reader-conversation' + (name ? '-' + name : '') }, ...props,
  });
  const node = (type, name, ...children) => el(type, attrs(name), ...children);
  const button = (name, label, onclick, extra = {}) =>
    el('button', attrs(name, { type:'button', onclick, ...extra }), label);
  const {entries} = conversation;
  const stamp = (at, precise = false) => {
    const iso = new Date(at + 9 * 3600000).toISOString();
    return iso.slice(precise ? 0 : 5, 10).replaceAll('-', '.') + ' ' + iso.slice(11, precise ? 23 : 19);
  };
  const span = ms => {
    const n = Math.abs(ms);
    if (n < 1000) return n + 'ms';
    if (n < 60000) return Number((n / 1000).toFixed(1)) + '초';
    const minutes = Math.floor(n / 60000);
    if (minutes < 60) return minutes + '분';
    if (minutes < 1440) return Math.floor(minutes / 60) + '시간 ' + minutes % 60 + '분';
    return Math.floor(minutes / 1440) + '일 ' + Math.floor(minutes % 1440 / 60) + '시간';
  };
  const before = at => {
    let candidate, tie = false;
    for (const topic of topics) for (const frame of topic.frames) {
      if (frame.presentation !== 'workspace' || !frame.readerOnly || frame.planned || frame.cancelled ||
          frame.example || frame.unverified || frame.partial || !['past','present'].includes(frame.slice) ||
          !Number.isFinite(frame.at) || frame.at <= 0 || frame.at >= at ||
          frame.parts.some(p => !p.proof || p.proof.simulation || p.proof.wasPlan || p.proof.stale)) continue;
      if (!candidate || candidate.time < frame.at) {
        candidate = { time:frame.at, subjectId:topic.id, frameKey:frame.key, partKey:frame.root.itemKey, slice:frame.slice };
        tie = false;
      } else if (candidate.time === frame.at) tie = true;
    }
    return tie ? null : candidate;
  };
  const routeNames = { model:'Gemini', local:'로컬', fallback:'로컬 대체' };
  const toolNames = { read:'읽기', edit:'편집', mcp:'MCP', shell:'셸', web:'웹', delegation:'위임', other:'도구' };
  const stepNames = { none:'기록 없음', blocked:'호출 전 보류', attempted:'호출 시도', answered:'응답 확인',
    unconfirmed:'응답 미확인', invalidReply:'응답 형식 불일치' };
  const screen = node('section','');
  const tab = button('tab','이 대화',() => visit(false));
  const wiki = button('wiki','개발 위키',() => visit(true));
  const tabs = el('nav', { class:'egd-reader-subjects', data:{personal:'true'}, 'aria-label':'기록 선택' }, tab, wiki);
  const heading = node('strong','question');
  const privacy = node('span','privacy','개인용 사본');
  const counter = node('span','index');
  const previous = button('previous','‹',() => change(-1),{'aria-label':'더 최근 질문'});
  const next = button('next','›',() => change(1),{'aria-label':'더 이른 질문'});
  const chooser = node('div','chooser',previous,counter,next);
  const summary = node('p','summary');
  const rail = el('div',attrs('rail',{role:'group','aria-label':'기록 순서. 좌우로 끌거나 방향키로 이동'}));
  const bead = el('span',attrs('bead',{'aria-hidden':'true'}));
  const strand = svgEl('path',attrs('strand'));
  const pull = svgEl('path',attrs('pull'));
  const cord = svgEl('svg',attrs('thread',{'aria-hidden':'true',focusable:'false'}),strand,pull);
  const elapsed = node('span','elapsed');
  const hint = node('span','hint','구슬을 당겨 보세요');
  const win = main.ownerDocument?.defaultView;
  const reduce = () => win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let pins, layout, anchors, handled = false, motion = 0;
  const when = node('span','when'), detail = node('p','detail');
  const inspect = button('inspect','이때의 구성 열기',() => {
    if (selected === 0 && basis) visit(true,basis);
  });
  const finding = el('div',attrs('finding',{'aria-live':'polite','aria-atomic':'true'}),when,detail,inspect);
  const evidence = node('details','evidence');
  const saved = node('p','saved');
  let tug, afterTug = false;
  const slip = button('slip','',e => {
    if (afterTug && e.detail) { afterTug = false; e.preventDefault(); return; }
    if (!tug) unfold(saved.hidden);
  });
  const record = node('div','record',slip,saved);
  record.hidden = saved.hidden = true;
  function unfold(open) {
    saved.hidden = !open || record.hidden;
    slip.setAttribute('aria-expanded',String(!saved.hidden));
  }
  function releaseSlip() {
    const prior = tug;
    tug = null;
    delete record.dataset.pull;
    record.style.removeProperty?.('--egd-slip-pull');
    if (!prior) return;
    afterTug = prior.moved;
    if (slip.hasPointerCapture?.(prior.id)) slip.releasePointerCapture(prior.id);
  }
  function displaySaved(event) {
    releaseSlip();
    unfold(false);
    record.hidden = !event;
    slip.textContent = saved.textContent = '';
    if (slip.removeAttribute) slip.removeAttribute('aria-label');
    else slip.setAttribute('aria-label','');
    if (!event) return;
    const labels = [];
    const value = (name,label) => {
      labels.push(label);
      slip.appendChild(node('span',name,label));
    };
    if (event.deadline !== undefined) value('limit','마감 ' + (event.deadline === 'withdraw'
      ? '철회' : stamp(event.deadline).slice(0,-3)));
    if (event.tier) value('tier','속도 ' + ({standard:'Standard',fast:'Fast',withdraw:'철회'})[event.tier]);
    slip.setAttribute('aria-label','이 입력에서 저장한 지시, ' + labels.join(', '));
    saved.textContent = stamp(event.at,true).slice(11) + ' 저장 · 실제 적용 미확인';
  }
  slip.addEventListener('keydown',e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && tug) releaseSlip();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.key === 'Escape' && !saved.hidden)) {
      releaseSlip();
      unfold(e.key === 'ArrowDown');
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  slip.addEventListener('pointerdown',e => {
    if (record.hidden || tug || drag || e.button !== 0 || e.isPrimary === false || e.altKey || e.ctrlKey || e.metaKey) return;
    afterTug = false;
    tug = { id:e.pointerId, x:e.clientX, y:e.clientY, moved:false };
    try { slip.setPointerCapture?.(e.pointerId); } catch { releaseSlip(); }
  });
  function previewSlip(e) {
    const dy = e.clientY-tug.y, dx = e.clientX-tug.x;
    if (!tug.moved && Math.hypot(dx,dy) < 5) return false;
    tug.moved = true;
    const travel = Math.abs(dx) > Math.abs(dy) ? 0 : saved.hidden ? dy : -dy;
    record.dataset.pull = saved.hidden ? 'open' : 'close';
    record.style.setProperty('--egd-slip-pull',Math.min(12,Math.max(0,travel/3)) + 'px');
    return travel >= 32;
  }
  slip.addEventListener('pointermove',e => {
    if (tug && tug.id === e.pointerId) previewSlip(e);
  });
  for (const name of ['pointerup','pointercancel','lostpointercapture']) slip.addEventListener(name,e => {
    if (!tug || tug.id !== e.pointerId) return;
    const toggle = name === 'pointerup' && previewSlip(e);
    releaseSlip();
    if (toggle) unfold(saved.hidden);
  });

  // Open on the latest non-notification, without moving rows out of order.
  let index = Math.max(0, entries.findIndex(row => !row.notice));
  let selected = 0, basis, stops, drag, skipClick = false, opened = false;
  const points = [];
  main.append(tabs,screen,host);
  screen.append(node('div','heading',heading,privacy,chooser),summary);
  screen.dataset.empty = String(!entries.length);
  function visit(showWiki,location) {
    tab.setAttribute('aria-pressed',String(!showWiki));
    wiki.setAttribute('aria-pressed',String(showWiki));
    if (drag) drop(true);
    if (showWiki) { releaseSlip(); unfold(false); }
    screen.hidden = showWiki;
    host.hidden = !showWiki;
    if (showWiki && (!opened || location)) {
      opened = true;
      start(location);
    }
    if (opened && !showWiki && stops) {
      place();
      points[selected]?.focus?.({ preventScroll:true });
    }
  }
  visit(false);
  chooser.hidden = entries.length < 2;
  if (!entries.length) {
    heading.textContent = '이 대화의 Codex 질문';
    summary.textContent = conversation.unpairedHidden ? '이 대화와 연결해 확인할 수 있는 위키 판정 기록이 없어요.' :
      conversation.hostAvailable ? '확인한 구간에 표시할 질문 기록이 없어요.' : '이 대화의 기록을 읽지 못했어요.';
    return;
  }

  function describe(row) {
    const origin = row.at ?? row.submit;
    basis = before(origin);
    const relative = tick => tick == null ? '' : tick === origin ? '같은 시각' :
      span(tick - origin) + (tick < origin ? ' 전' : ' 뒤');
    const kind = row.notice ? '알림' : row.saved ? '지시' : row.submit == null ? '입력' : '질문';
    const selection = !row.route ? '이 질문에서 위키 글을 어떻게 골랐는지 확인되지 않았어요.' :
      routeNames[row.route] + ' 선별 · ' + (row.selected === 0 ? '선택한 위키 글이 없어요.' :
        row.selected === row.included ? '위키 ' + row.included + '쪽을 준비했어요.' :
        row.selected + '쪽 중 ' + row.included + '쪽을 준비했어요.');
    const delivered = row.received == null ? '첨부 준비 뒤 이 대화에 도착한 기록은 확인되지 않았어요.' :
      (row.pages ?? row.included) > 0 ? 'Codex 대화에 위키 ' + (row.pages ?? row.included) + '쪽이 들어왔어요. 답변에 반영했는지는 몰라요.' :
        'Codex 대화에 안내가 들어왔어요. 첨부된 위키 글은 없어요.';
    const point = (kind,label,time,text) => ({ kind,label,time,text });
    const places = [
      point('system','구성',basis?.time, basis ? relative(basis.time) +
        '에 확인한 구성이에요. 이 대화가 거기서 실행됐는지는 몰라요.' : kind + ' 직전의 구성을 하나로 확인할 수 없어요.'),
      point('question',kind,origin, row.at != null ? '위키 훅이 ' + kind + (row.saved ? '를' : '을') + ' 처리하기 시작했어요.' :
        '이 질문을 Codex에 제출했어요.'),
      point('decision','판정',row.prepared,selection),
      point('delivery','전달',row.received,delivered),
      point('citation','인용',row.cited, row.cited != null ? '답변에서 위키 글 제목을 다시 쓴 기록이 있어요.' :
        '확인한 구간에서 위키 제목 인용은 확인되지 않았어요.'),
      point('request','요청',row.request, row.request != null ? span(row.request-row.received) + ' 뒤 첫 ' + toolNames[row.kind] +
        ' 요청이에요. 요청만으로 실행 여부는 알 수 없어요.' : '첫 도구 요청을 확인하지 못했어요.'),
      point('output','출력',row.output, row.output != null ? '요청 ' + span(row.output - row.request) +
        ' 뒤 도구 출력이 돌아왔어요. 작업 성공이나 위키의 영향은 알 수 없어요.' : '첫 요청에 대한 도구 출력을 확인하지 못했어요.'),
    ];
    if (row.following) {
      const {reply,request,kind:tool,output,next} = row.following;
      places[4] = next != null ? point('boundary','다음 입력',next,
        '전달 ' + span(next-row.received) + ' 뒤 다음 입력이 들어왔어요. 그 전에 확인된 답변과 도구 기록은 없어요. 눌러서 이어 보세요.') :
        point('reply','첫 답변',reply,reply != null ? '전달 ' + span(reply-row.received) +
          ' 뒤 첫 답변이 나왔어요. 위키를 인용했는지는 확인되지 않았어요.' : '이 구간에서 답변을 확인하지 못했어요.');
      places[5] = point('request','요청',request,request != null ?
        (reply != null && reply < request ? '첫 답변 ' + span(request-reply) : '전달 ' + span(request-row.received)) +
        ' 뒤 ' + toolNames[tool] + ' 요청이 있었어요.' : '이 구간에서 도구 요청을 확인하지 못했어요.');
      places[6] = point('output','출력',output,output != null ?
        '요청 ' + span(output-request) + ' 뒤 같은 호출의 출력이 돌아왔어요. 위키 때문인지는 알 수 없어요.' :
        '이 구간에서 도구 출력을 확인하지 못했어요.');
      if (request != null && reply != null && request < reply) [places[4],places[5]] = [places[5],places[4]];
    }
    if (row.cited > row.request) [places[4],places[5]] = [places[5],places[4]];
    return places;
  }

  function pin(element, xy) {
    element.style.setProperty('--pin-x', Math.round(xy.x) + 'px');
    element.style.setProperty('--pin-y', Math.round(xy.y) + 'px');
  }

  // Only events observed within this question can bear the thread. The
  // earlier machine is available to inspect, never wired to a later turn.
  function place() {
    const { width: w, height: h } = rail.getBoundingClientRect();
    if (!w || !h || screen.hidden) return;
    const t = Math.min(1, Math.max(0, (w - 320) / 580));
    const blend = (a,b) => a + (b-a)*t;
    const joined = !!entries[index].saved;
    const compact = [[48,230],[34,97],[80,34],[116,110],[172,66],[226,110],[287,84]];
    const full = [[105,271],[250,110],[345,50],[430,120],[560,80],[690,120],[810,95]];
    const center = (x, low, high) => Math.round(Math.min(high, Math.max(low, x)));
    pins = stops.map((point,i) => {
      const linked = i === 1 && entries[index].submit != null &&
        entries[index+1]?.following?.next === entries[index].submit;
      const x = center(blend(compact[i][0],full[i][0]) * w / blend(320,900),linked ? 54 : 26,w-26);
      let y = blend(compact[i][1],full[i][1]) * h / blend(280,340);
      if (i && point.time == null) y = Math.max(27,y - (i % 2 ? 19 : 7));
      if (i === 4 && stops[4].kind === 'request') y += 27;
      if (i === 5 && ['citation','reply'].includes(stops[5].kind)) y -= 59;
      return { x, y:center(y,27,h-42), i };
    });
    if (joined) {
      // The input touches the layer at the top. Spread its successors over
      // the remaining width even when a link to a prior input needs space.
      const left = Math.max(26,Math.min(pins[1].x,w-25-5*45));
      const right = Math.min(w-25,Math.max(pins[6].x,left+5*45));
      const heights = [0,27,87,137,78,132,79];
      for (let i=1;i<pins.length;i++) {
        pins[i].x = Math.round(left + (right-left)*(i-1)/5);
        pins[i].y = i === 1 ? 27 : Math.round(heights[i] + 7*t);
      }
    }
    record.style.setProperty('--egd-input-x',pins[1].x + 'px');
    anchors = pins.filter(p => p.i > 0 && stops[p.i].time != null);
    layout = {w,h};
    cord.setAttribute('viewBox','0 0 ' + w + ' ' + h);
    points.forEach((button,i) => pin(button,pins[i]));
    const xy = p => p.x + ' ' + p.y;
    let path = 'M' + xy(anchors[0]);
    let longest = 0;
    elapsed.hidden = true;
    for (let i=1; i<anchors.length; i++) {
      const prev = anchors[i-1], curr = anchors[i];
      const ms = stops[curr.i].time - stops[prev.i].time;
      const sag = Math.min(h - 44 - Math.max(prev.y,curr.y),Math.max(0, ms/100));
      const mid = { x:(prev.x + curr.x)/2, y:(prev.y + curr.y)/2 + sag };
      // This quadratic meets the midpoint at the chosen depth. Very long
      // waits use the same cap, with the actual duration printed alongside.
      path += ' Q' + mid.x + ' ' + (mid.y + sag) + ' ' + xy(curr);
      if (ms >= 1000 && ms > longest) {
        longest = ms;
        elapsed.hidden = false;
        elapsed.textContent = span(ms);
        pin(elapsed,{x:mid.x,y:Math.max(182,Math.min(h-15,mid.y+20))});
      }
    }
    strand.setAttribute('d',path);
    rest(false);
  }

  function pullTo(from,at) {
    pin(bead,at);
    pull.setAttribute('d','M' + from.x + ' ' + from.y + ' L' + at.x + ' ' + at.y);
  }

  function rest(animate = true, invite = false) {
    if (!layout || drag) return;
    const id = ++motion;
    const target = pins[selected];
    const anchor = anchors.filter(p => p.i <= selected).at(-1) ?? anchors[0];
    const home = { x:anchor.x, y:anchor.y + (layout.w < 520 ? 41 : 48) };
    const from = {x:target.x,y:target.y};
    hint.hidden = handled;
    const nearInput = !!entries[index].saved && anchor.i === 1 && layout.w < 620;
    pin(hint,nearInput ? { x:layout.w/2, y:layout.h-41 } : {x:home.x,y:home.y+34});
    const bounce = anchor !== target && selected > 0;
    if ((!invite && !bounce) || !animate || reduce() || !win?.requestAnimationFrame) {
      pullTo(anchor,home);
      return;
    }
    const start = win.performance.now();
    const step = now => {
      if (motion !== id || drag || screen.hidden) return;
      const t = Math.min(1,(now-start)/(invite ? 600 : 200));
      const part = 1 - Math.pow(1-t,3);
      pullTo(anchor,invite ? {x:home.x, y:home.y + 8*Math.sin(t*Math.PI)} :
        {x:from.x + (home.x-from.x)*part, y:from.y + (home.y-from.y)*part});
      if (t < 1) win.requestAnimationFrame(step);
    };
    win.requestAnimationFrame(step);
  }

  function paint(i, focus = false) {
    if (selected !== i) { releaseSlip(); unfold(false); }
    selected = i;
    const point = stops[i];
    const known = point.time != null;
    for (const [j,button] of points.entries()) {
      button.setAttribute('aria-pressed',String(j === i));
      button.setAttribute('tabindex',j === i ? '0' : '-1');
    }
    rail.dataset.current = String(i);
    rest();
    bead.dataset.known = String(known);
    when.textContent = point.label + ' · ' + (known ? stamp(point.time) + ' 한국 시각' : '기록 미확인');
    detail.textContent = point.text;
    inspect.hidden = i !== 0 || !basis;
    if (focus) points[i].focus({preventScroll:true});
  }
  function display(focus = false) {
    const row = entries[index];
    stops = describe(row);
    displaySaved(row.saved);
    const at = stops[1].time;
    const fine = entries.some(other => other !== row &&
      Math.floor((other.at ?? other.submit) / 1000) === Math.floor(at / 1000));
    privacy.textContent = (fine ? stamp(at,true).slice(5) : stamp(at)) + ' · 개인용 사본';
    const sequence = row.following;
    rail.dataset.saved = String(!!row.saved);
    rail.dataset.boundary = String(sequence?.next != null);
    heading.textContent = row.notice ? 'T3 작업 완료 알림' : sequence?.next != null ? '다음 입력이 이어졌어요' :
      sequence?.output != null ? '같은 호출의 출력이 돌아왔어요' :
      sequence?.request != null ? '도구 요청이 있었어요' : sequence?.reply != null ? '첫 답변이 나왔어요' : row.output != null ? '도구 출력까지 확인했어요' :
      row.request != null ? '도구를 요청했어요' : row.cited != null ? '답변에 위키 제목이 보여요' :
      row.received != null ? 'Codex에 전달됐어요' : '위키 선별 기록이 있어요';
    counter.textContent = (index + 1) + ' / ' + entries.length;
    const navigation = (control, direction) => {
      const adjacent = entries[index + direction];
      control.disabled = !adjacent;
      const notice = !!adjacent?.notice;
      control.dataset.notice = String(notice);
      control.textContent = direction < 0 ? (notice ? '‹ 알림' : '‹') : (notice ? '알림 ›' : '›');
      control.setAttribute('aria-label',(direction < 0 ? '더 최근 ' : '더 이른 ') +
        (notice ? '작업 완료 알림' : adjacent?.submit == null ? '입력' : '질문'));
    };
    navigation(previous,-1);
    navigation(next,1);
    summary.textContent = row.notice ? '자동 알림을 질문으로 처리했어요. 전달 여부는 확인되지 않았어요.' :
      sequence ? '전달 뒤에 확인된 순서예요.' : row.saved ? '' :
      row.status === 'prepared' ? '입력의 출처와 이 대화에 들어왔는지는 확인되지 않았어요.' :
      row.status === 'host' ? '위키 판정 기록과는 연결되지 않았어요.' : '판정과 전달이 같은 질문에 속해요.';
    for (const [i,item] of stops.entries()) {
      const button = points[i];
      button.dataset.kind = item.kind;
      button.dataset.known = String(item.time != null);
      button.textContent = '';
      button.setAttribute('aria-label',item.label + ', ' + (item.time == null ? '미확인' : stamp(item.time,true)) + ', ' + item.text);
      const mark = node('span','mark');
      if (item.kind === 'system') mark.append(el('i'),el('i'),el('i'));
      const delta = item.time == null ? '미확인' : i === 1 ? '기준' :
        item.time === at ? '같은 시각' : span(item.time-at)+(item.time < at ? ' 전' : ' 뒤');
      button.append(node('span','label',item.label),mark,node('span','interval',delta));
    }
    evidence.textContent = '';
    evidence.append(el('summary',{},'세부 시각과 확인 범위'),
      el('p',{},'한국 시각 · 실이 깊이 처질수록 기록 사이의 간격이 길어요. 긴 간격은 같은 깊이로 표시해요. 빈자리는 기록을 확인할 수 없어요.'));
    for (const point of stops) if (point.time != null) {
      evidence.append(el('p',{},point.label+' · '+stamp(point.time,true)));
      if (point.kind === 'question' && row.saved) evidence.append(el('p',{},'지시 저장 · '+stamp(row.saved.at,true)));
      if (point.kind === 'decision' && row.submit != null) evidence.append(el('p',{},'호스트 제출 기록 · '+stamp(row.submit,true)));
    }
    if (row.steps) evidence.append(el('p',{},['후보 선택','최종 선별','응답 분류'].map((v,i) =>
      v + ' ' + stepNames[row.steps[i]]).join(' · ')));
    if (conversation.unpairedHidden) evidence.append(el('p',{},'이 작업 환경의 위키 판정과 짝을 확인할 수 없는 대화 기록은 뺐어요.'));
    if (sequence) evidence.append(el('p',{},'다음 입력을 넘겨서 답변이나 도구를 연결하지 않아요. 기록 순서만으로 지시를 이행했는지는 알 수 없어요.'));
    else if (row.submit != null) evidence.append(el('p',{},'같은 질문에서 첫 도구 출력까지 확인해요. 제목 인용은 답변 내용의 정확성을 보증하지 않아요.'));
    evidence.append(el('p',{},'최근 14일 중 최대 32건. ' + (conversation.trimmed ? '대화 기록의 일부만 확인했어요.' :
        !conversation.hostAvailable ? '호스트 기록을 열지 못했어요.' : '원문은 포함하지 않았어요.')));
    let end = stops.length-1;
    while (end > 1 && stops[end].time == null) end--;
    selected = end;
    place();
    paint(end,focus);
  }
  function change(direction, focus = false) {
    const target = index + direction;
    if (target < 0 || target >= entries.length) return;
    if (drag) drop(true);
    index = target;
    display(focus);
  }
  function boundaryDirection() {
    if (selected === 4 && stops[4].kind === 'boundary' && entries[index-1]?.submit === stops[4].time) return 1;
    if (selected === 1 && entries[index+1]?.following?.next === entries[index].submit &&
        entries[index].submit != null) return -1;
    return 0;
  }
  function followBoundary(direction = 1) {
    if (drag || !direction || boundaryDirection() !== direction) return false;
    index -= direction;
    display();
    paint(direction === 1 ? 1 : 4,true);
    return true;
  }
  function key(e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.keyCode === 229) return;
    const to = {ArrowLeft: Math.max(0,selected-1),ArrowRight: Math.min(6,selected+1),Home:0,End:6};
    if (e.key === 'ArrowRight' && followBoundary()) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === 'Escape' && drag) drop(true);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') change(e.key === 'ArrowDown' ? 1 : -1,true);
    else if (Object.hasOwn(to,e.key)) { if (drag) drop(true); paint(to[e.key],true); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  rail.appendChild(cord);
  for (let i = 0; i < 7; i++) {
    const point = button('stop','',e => {
      if (skipClick && e.detail) { skipClick = false; e.preventDefault(); return; }
      if (selected === i && followBoundary()) return;
      paint(i,true);
    },{onkeydown:key});
    point.dataset.position = String(i);
    points.push(point);
    rail.appendChild(point);
  }
  rail.append(bead,hint,elapsed);
  screen.append(record,rail,finding,evidence,node('p','foot','저장된 기록이에요. 구슬을 당겨도 실제 설정은 바뀌지 않아요.'));
  display();

  // Drag previews keep the original selection for cancellation. Read target
  // rectangles again after scrolling or resizing. No ordering by x alone:
  // the system marker is intentionally well below the question.
  function move(x,y) {
    if (!layout) return;
    const box = rail.getBoundingClientRect();
    const at = { x:Math.min(layout.w-15,Math.max(15,x-box.left)),
      y:Math.min(layout.h-15,Math.max(15,y-box.top)) };
    // A short horizontal tug toward a linked input stays at this knot.
    // Aiming at another stop still uses its real hit area.
    const advance = (x-drag.x)*drag.direction;
    drag.cross = false;
    if (advance > 0 && Math.abs(y-drag.y) < 25) {
      drag.over = false;
      if (selected !== drag.selected) paint(drag.selected);
      drag.cross = advance >= 44 && x >= box.left && x <= box.left+layout.w &&
        y >= box.top && y <= box.top+layout.h;
      pullTo(pins[drag.selected],at);
      return;
    }
    let min = Infinity, nearest = selected;
    for (let i=0;i<points.length;i++) {
      const r = points[i].getBoundingClientRect();
      const dist = Math.hypot(r.left + r.width/2 - x,r.top + r.height/2 - y);
      if (dist < min) { min = dist; nearest = i; }
    }
    drag.at = at;
    drag.over = min <= 38;
    if (drag.over && selected !== nearest) paint(nearest);
    const base = anchors.filter(p => p.i <= drag.selected).at(-1) ?? anchors[0];
    pullTo(base,at);
  }
  function drop(cancelled) {
    const prior = drag;
    if (!prior) return;
    drag = null;
    screen.dataset.held = rail.dataset.held = 'false';
    if (prior.moved) {
      skipClick = true;
      if (cancelled || !prior.cross || !followBoundary(prior.direction)) {
        paint(cancelled || !prior.over ? prior.selected : selected,!cancelled);
      }
    } else if (!cancelled && prior.bead && prior.direction === 1) {
      followBoundary();
    }
    if (rail.hasPointerCapture?.(prior.id)) rail.releasePointerCapture(prior.id);
  }
  screen.dataset.held = rail.dataset.held = 'false';
  rail.addEventListener('pointerdown',e => {
    if (drag || tug || e.button !== 0 || e.isPrimary === false || e.altKey || e.metaKey || e.ctrlKey) return;
    skipClick = false;
    const current = points[selected];
    const fromCurrent = e.target === bead || e.target === current || current.contains?.(e.target);
    drag = { id:e.pointerId, x:e.clientX, y:e.clientY, selected, moved:false, bead:e.target === bead,
      direction:fromCurrent ? boundaryDirection() : 0 };
    if (e.target === bead) {
      points[selected].focus({ preventScroll:true });
      try { rail.setPointerCapture?.(e.pointerId); } catch { drop(true); }
    }
  });
  rail.addEventListener('pointermove',e => {
    if (!drag || e.pointerId !== drag.id || (!drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4)) return;
    if (!drag.moved) {
      try { rail.setPointerCapture?.(e.pointerId); } catch { drop(true); return; }
      screen.dataset.held = rail.dataset.held = 'true';
      handled = hint.hidden = true;
      drag.moved = true;
    }
    move(e.clientX,e.clientY);
  });
  for (const event of ['pointercancel','lostpointercapture','pointerup']) rail.addEventListener(event,e => {
    if (!drag || drag.id !== e.pointerId) return;
    if (event === 'pointerup' && drag.moved) move(e.clientX,e.clientY);
    drop(event !== 'pointerup');
  });
  rail.addEventListener('pointerleave',() => { if (!drag?.moved) drop(true); });
  win?.addEventListener?.('blur',() => { releaseSlip(); drop(true); });
  win?.addEventListener?.('keydown',e => {
    if (drag && !e.isComposing && e.keyCode !== 229 && e.key === 'Escape') {
      drop(true);
      e.preventDefault();
    }
  },true);
  if (win?.ResizeObserver) {
    const ro = new win.ResizeObserver(() => {
      const r = rail.getBoundingClientRect();
      if (r.width === layout?.w && r.height === layout?.h) return;
      releaseSlip();
      drop(true);
      place();
    });
    ro.observe(rail);
  } else win?.addEventListener?.('resize',place);
  rest(true,true);
}
