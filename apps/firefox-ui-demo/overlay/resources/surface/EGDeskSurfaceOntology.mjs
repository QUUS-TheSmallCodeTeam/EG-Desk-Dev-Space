// Moved verbatim from overlay/JS/eg-desk-surface.uc.js.
// Loaded once per window: ChromeUtils.importESModule(url, { global: 'current' }).
// Never statically import a .sys.mjs here; shared modules arrive through deps.
export function createOntologyZone(deps) {
  const VPC_CHIP_PURGED_NOTICE = '출처 가상 PC 기록이 정리됨';
  const VPC_CHIP_ISOLATION_FALLBACK = '논리적 격리(앱 계층) · OS 커널 샌드박스 아님';
  const VPC_CHIP_CANDIDATE_BADGE = '검토 후보';
  const VPC_CHIP_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
  const VPC_CHIP_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
  const VPC_CHIP_RAW_PATH_RE = /(?:file:\/\/\/|[A-Za-z]:\\|\\\\[^\s\\]+\\|(?:^|[\s"'(=])(?:~\/[^\s/]+|\/(?:[^\s/]+\/){1,}[^\s/]+))/;
  const VPC_CHIP_VALID_STATUSES = new Set(['active', 'archived', 'purged', 'unknown']);

  function cleanVpcChipText(value, maxLen = 160) {
    if (typeof value !== 'string') return '';
    const cleaned = value
      .replace(VPC_CHIP_CTRL_RE, ' ')
      .replace(VPC_CHIP_LONE_SURROGATE_RE, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return '';
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}\u2026` : cleaned;
  }

  function setVpcChipAttr(node, attrName, dataKey, value) {
    node.setAttribute?.(attrName, value);
    if (dataKey && node.dataset && node.dataset[dataKey] !== value) {
      node.dataset[dataKey] = value;
    }
  }

  function renderVpcProvenanceChip(doc, vpcProv, options = {}) {
    if (!doc || typeof doc.createElement !== 'function') return null;
    if (!vpcProv || typeof vpcProv !== 'object') return null;
    const originHost = cleanVpcChipText(vpcProv.originHost, 96);
    if (!originHost || !/^vpc:/i.test(originHost) || VPC_CHIP_RAW_PATH_RE.test(originHost)) return null;

    const rawStatus = typeof vpcProv.status === 'string' ? vpcProv.status.trim().toLowerCase() : 'active';
    const status = VPC_CHIP_VALID_STATUSES.has(rawStatus) ? rawStatus : 'active';
    const isPurged = status === 'purged';
    const rawResource = cleanVpcChipText(vpcProv.resourceHost, 96);
    const resourceHost = rawResource && !VPC_CHIP_RAW_PATH_RE.test(rawResource) ? rawResource : 'pc:owner';
    const rawLabel = cleanVpcChipText(vpcProv.label, 64);
    const label = rawLabel && !VPC_CHIP_RAW_PATH_RE.test(rawLabel) ? rawLabel : '';
    const rawNotice = cleanVpcChipText(vpcProv.isolationNotice, 160);
    const isolationNotice = rawNotice && !VPC_CHIP_RAW_PATH_RE.test(rawNotice) ? rawNotice : VPC_CHIP_ISOLATION_FALLBACK;
    const canJump = !isPurged && (status === 'active' || status === 'archived') && vpcProv.canJumpToTranscript !== false;
    const useButton = canJump && options?.asSpan !== true;

    const chip = doc.createElement(useButton ? 'button' : 'span');
    if (useButton) {
      chip.setAttribute?.('type', 'button');
      if (chip.style) chip.style.cursor = 'pointer';
    } else if (isPurged) {
      chip.setAttribute?.('role', 'status');
    } else if (canJump) {
      chip.setAttribute?.('role', 'button');
      chip.setAttribute?.('tabindex', '0');
      if (chip.style) chip.style.cursor = 'pointer';
    }

    chip.className = isPurged ? 'egd-vpc-provenance-chip egd-vpc-purged-notice' : 'egd-vpc-provenance-chip';
    if (chip.classList && typeof chip.classList.contains === 'function' && !chip.classList.contains('egd-vpc-provenance-chip')) {
      chip.classList.add('egd-vpc-provenance-chip');
      if (isPurged) chip.classList.add('egd-vpc-purged-notice');
    }

    setVpcChipAttr(chip, 'data-vpc-provenance-status', 'vpcProvenanceStatus', status);
    setVpcChipAttr(chip, 'data-vpc-origin-host', 'vpcOriginHost', originHost);
    setVpcChipAttr(chip, 'data-vpc-resource-host', 'vpcResourceHost', resourceHost);
    setVpcChipAttr(chip, 'data-testid', 'testid', typeof options?.testid === 'string' && options.testid ? options.testid : 'ontology-vpc-provenance-chip');
    chip.setAttribute?.('title', isolationNotice);

    // Strictly textContent (no HTML parsing) to neutralize XSS payloads in label or originHost.
    if (isPurged) {
      chip.textContent = VPC_CHIP_PURGED_NOTICE;
    } else if (label && label !== originHost) {
      chip.textContent = `출처 ${label} (${originHost}) · 리소스 ${resourceHost}`;
    } else {
      chip.textContent = `출처 ${originHost} · 리소스 ${resourceHost}`;
    }

    const rawTranscriptRef = vpcProv.transcriptRef;
    const rawSeq = rawTranscriptRef && typeof rawTranscriptRef === 'object' ? rawTranscriptRef.seq : null;
    const seq = Number.isInteger(rawSeq) && rawSeq >= 0 ? rawSeq : null;
    if (seq !== null) {
      setVpcChipAttr(chip, 'data-vpc-transcript-seq', 'vpcTranscriptSeq', String(seq));
    }

    if (canJump) {
      const rawThread = cleanVpcChipText(
        typeof rawTranscriptRef === 'string'
          ? rawTranscriptRef
          : (rawTranscriptRef?.threadId ?? rawTranscriptRef?.clientThreadId ?? ''),
        128,
      );
      const threadId = rawThread && !VPC_CHIP_RAW_PATH_RE.test(rawThread) && !/[\\/]/.test(rawThread) && !rawThread.includes('..') ? rawThread : null;
      const onOpenSource = typeof options?.onOpenSource === 'function' ? options.onOpenSource : null;
      const triggerOpenSource = (ev) => {
        ev?.stopPropagation?.();
        const detail = { vpcId: originHost, threadId };
        if (seq !== null) {
          Object.defineProperty(detail, 'seq', {
            value: seq,
            enumerable: false,
            configurable: true,
          });
        }
        if (onOpenSource) {
          try { onOpenSource(detail, ev); } catch { /* ignore */ }
        }
        const CustomEv = (typeof CustomEvent === 'function' ? CustomEvent : null)
          || (typeof doc?.defaultView?.CustomEvent === 'function' ? doc.defaultView.CustomEvent : null);
        const customEvent = CustomEv
          ? new CustomEv('egd-vpc-open-source', { bubbles: true, detail })
          : { type: 'egd-vpc-open-source', bubbles: true, detail };
        try {
          if (typeof chip.dispatchEvent === 'function') chip.dispatchEvent(customEvent);
          else if (typeof chip.dispatch === 'function') chip.dispatch('egd-vpc-open-source', customEvent);
        } catch { /* ignore */ }
      };
      chip.addEventListener?.('click', triggerOpenSource);
      if (!useButton) {
        chip.addEventListener?.('keydown', (ev) => {
          if (!ev || ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault?.();
            triggerOpenSource(ev);
          }
        });
      }
    }

    return chip;
  }

  function renderVpcCandidateBadge(doc, vpcProv, options = {}) {
    if (!doc || typeof doc.createElement !== 'function') return null;
    if (!vpcProv || typeof vpcProv !== 'object') return null;
    if (vpcProv.candidateOnly !== true) return null;
    const badge = doc.createElement('span');
    badge.className = 'egd-vpc-candidate-badge';
    if (badge.classList && typeof badge.classList.contains === 'function' && !badge.classList.contains('egd-vpc-candidate-badge')) {
      badge.classList.add('egd-vpc-candidate-badge');
    }
    setVpcChipAttr(badge, 'data-testid', 'testid', typeof options?.testid === 'string' && options.testid ? options.testid : 'ontology-vpc-candidate-badge');
    setVpcChipAttr(badge, 'data-vpc-candidate-only', 'vpcCandidateOnly', 'true');
    const rawKind = cleanVpcChipText(vpcProv.recordKind, 64);
    if (rawKind && !VPC_CHIP_RAW_PATH_RE.test(rawKind) && !/[\\/]/.test(rawKind) && !rawKind.includes('..')) {
      setVpcChipAttr(badge, 'data-vpc-record-kind', 'vpcRecordKind', rawKind);
    }
    badge.textContent = VPC_CHIP_CANDIDATE_BADGE;
    return badge;
  }

  // agent-records:begin
  // Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE): the Agent-only records (concept nodes whose `scope` names an Agent) are listed under the map with the Agent's name.
  // The window is the person's own view, so it shows every Agent's records. A graph without such records draws nothing extra. Words: not approved yet; the same
  // words are in helper/egdesk-ontology-agent-scope.mjs AGENT_SCOPE_TEXT (a test keeps them equal).
  const AGENT_RECORD_TEXT = Object.freeze({
    title: 'Agent 전용 기록',
    tag: (label) => `${label} 전용`,
    unknownAgent: '이름 없는 Agent',
  });
  function agentRecordRows(graph) {
    const PROH_STATUS = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'tombstoned']);
    const PROH_POLICY = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'never']);
    const PROH_TYPE = new Set(['prohibited', 'prohibition', 'do_not_remember', 'forbid', 'tombstone']);
    const PROH_LOG = new Set(['forbid', 'memory_forbid', 'prohibit', 'do_not_remember']);
    const low = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
    const isProh = (item) => Boolean(item && typeof item === 'object' && (
      item.prohibited === true || item.forbidden === true || item.forbid === true || item.doNotRemember === true
      || PROH_STATUS.has(low(item.status)) || PROH_STATUS.has(low(item.snapshotStatus))
      || PROH_POLICY.has(low(item.memoryPolicy)) || PROH_TYPE.has(low(item.type)) || PROH_TYPE.has(low(item.kind))
    ));
    const blocked = new Set();
    const addId = (v) => { if (typeof v === 'string' && v.trim()) blocked.add(v.trim()); };
    for (const list of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
      if (!Array.isArray(list)) continue;
      for (const r of list) {
        if (typeof r === 'string') addId(r);
        else if (r && typeof r === 'object') [r.factId, r.nodeId, r.targetId, r.snapshotId, r.refId, r.conceptId, r.subjectId, r.id].forEach(addId);
      }
    }
    for (const r of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
      if (!r || typeof r !== 'object') continue;
      if (!(PROH_LOG.has(low(r.kind)) || r.prohibited === true || r.forbidden === true || r.forbid === true || r.provenance?.prohibited === true || r.provenance?.forbidden === true)) continue;
      [r.targetId, r.factId, r.nodeId, r.snapshotId].forEach(addId);
      for (const item of [...(Array.isArray(r.added) ? r.added : []), ...(Array.isArray(r.changes) ? r.changes : [])]) {
        if (item && typeof item === 'object') [item.key, item.record?.id, item.record?.snapshotId, item.record?.refId].forEach(addId);
      }
    }
    const isBlocked = (node) => [node.id, node.about, node.subjectId, node.aboutConceptId, node.partId, node.targetId, node.snapshotId].some((v) => typeof v === 'string' && blocked.has(v.trim()));
    return (Array.isArray(graph?.nodes) ? graph.nodes : []).filter((node) => node && typeof node === 'object' && node.scope != null && !isProh(node) && !isBlocked(node)).map((node) => {
      const scope = node.scope && typeof node.scope === 'object' ? node.scope : {};
      const agentLabel = typeof scope.agentLabel === 'string' && scope.agentLabel ? scope.agentLabel : AGENT_RECORD_TEXT.unknownAgent;
      const tag = AGENT_RECORD_TEXT.tag(agentLabel);
      // Main (real window 03:42): the stored label already ends with ' · {Agent} 전용'; the row shows the tag once.
      const label = String(node.label ?? node.id ?? '');
      const title = label.endsWith(` · ${tag}`) ? label.slice(0, -(` · ${tag}`).length) : label;
      const marks = typeof agentRecordFactMarks === 'function' ? agentRecordFactMarks(node, title) : {};
      return { id: String(node.id ?? ''), title: marks.title ?? title, tag, text: typeof node.summary === 'string' ? node.summary : '', ...(marks.superseded ? { superseded: true } : {}) };
    });
  }
  // agent-records:end
  const ONTO_KO_SECRET_LABELS = [
    '비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키',
  ];
  const ONTO_KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap((u) => [u, u.normalize('NFD')]).join('|');
  const ONTO_KO_SECRET_RE = new RegExp(
    `(?<![0-9](?:[kKmM]|${ONTO_KO_COUNT_UNIT})?)(?:${[...new Set(ONTO_KO_SECRET_LABELS.flatMap((w) => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|email|phone|account|redacted|REDACTED)\\])\\S+`,
    'g',
  );
  const ONTO_BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi;
  const ontoIsPlausibleBasicToken = (tok) => (
    /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok)
    || (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)))
  );
  const ONTO_SECRET_PATTERNS = [
    ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
    ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
    ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
    ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
    ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
    ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
    ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
    ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
    ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
    ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
    ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
    ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
    ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
    ['[token]', ONTO_KO_SECRET_RE],
  ];
  function redactOntologyCopyText(raw) {
    if (typeof raw !== 'string' || !raw) return '';
    let out = typeof raw.toWellFormed === 'function' ? raw.toWellFormed() : raw;
    out = out
      .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    for (const [mark, re] of ONTO_SECRET_PATTERNS) out = out.replace(re, mark);
    return out.replace(ONTO_BASIC_AUTH_RE, (match, tok) => (ontoIsPlausibleBasicToken(tok) ? '[token]' : match));
  }
  const ONTOLOGY_COPY_FAILED_TEXT = '복사하지 못했습니다';
  const ONTOLOGY_BRIEF_UNAVAILABLE_TEXT = '표시할 브리프가 없습니다.';
  function setOntologyNonDestructiveBanner(v2, note) {
    if (!v2) return;
    if (v2.bannerNote?.changeId) {
      v2._secondaryBannerNote = note ? { ...note, forChangeId: v2.bannerNote.changeId } : null;
      return;
    }
    v2._secondaryBannerNote = null;
    v2.bannerNote = note;
  }
  function shouldRestoreOntologyButtonFocus(isAsync, clickedBtn, activeAtClick) {
    if (!isAsync) return true;
    const curActive = typeof document !== 'undefined' ? document.activeElement : null;
    const isEditable = (node) => Boolean(node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.isContentEditable));
    if (isEditable(curActive) && curActive !== clickedBtn) return false;
    return curActive === clickedBtn || (curActive == null && activeAtClick == null);
  }
  function performOntologyCopyText(text, copyTextHandler, onSettled) {
    if (typeof text !== 'string' || !text) return false;
    let settled = false;
    const safeSettle = (ok, isAsync) => {
      if (settled) return;
      settled = true;
      try { onSettled(ok === true, isAsync === true); } catch { /* UI error never retries write */ }
    };
    const injected = typeof copyTextHandler === 'function';
    let write;
    let thenFn = null;
    try {
      if (injected) {
        write = copyTextHandler(text);
        if (typeof write === 'boolean') {
          safeSettle(write === true, false);
          return true;
        }
      } else {
        const clip = typeof navigator !== 'undefined' ? navigator?.clipboard : null;
        if (!clip || typeof clip.writeText !== 'function') {
          safeSettle(false, false);
          return true;
        }
        write = clip.writeText(text);
      }
      if (write != null && (typeof write === 'object' || typeof write === 'function')) {
        thenFn = write.then;
      }
    } catch {
      safeSettle(false, false);
      return true;
    }
    if (typeof thenFn === 'function') {
      try {
        Promise.resolve(write).then(
          (val) => safeSettle(injected ? val === true : val === undefined, true),
          () => safeSettle(false, true),
        );
      } catch {
        safeSettle(false, false);
      }
    } else {
      safeSettle(false, false);
    }
    return true;
  }
  function invokeOntologyBriefOpen(buildPayload, openBriefHandler, onSettled) {
    let settled = false;
    const safeSettle = (ok, isAsync, empty) => {
      if (settled) return;
      settled = true;
      try { onSettled({ ok: ok === true, isAsync: isAsync === true, empty: empty === true }); } catch { /* isolate UI */ }
    };
    let result;
    let thenFn = null;
    try {
      const payload = buildPayload();
      if (!payload) {
        safeSettle(false, false, true);
        return;
      }
      result = openBriefHandler(payload);
      if (result === true || result?.ok === true) {
        safeSettle(true, false, false);
        return;
      }
      if (result != null && (typeof result === 'object' || typeof result === 'function')) {
        thenFn = result.then;
      }
    } catch {
      safeSettle(false, false, false);
      return;
    }
    if (typeof thenFn === 'function') {
      try {
        Promise.resolve(result).then(
          (val) => safeSettle(val === true || val?.ok === true, true, false),
          () => safeSettle(false, true, false),
        );
      } catch {
        safeSettle(false, false, false);
      }
    } else {
      safeSettle(false, false, false);
    }
  }
  const ENTITY_FRAME_PROMOTE_EVENT = ['egdesk', 'ontology', 'promote', 'frame'].join('-');
  const ENTITY_FRAME_PROMOTE_COPY = Object.freeze({
    label: '관련 카드 묶기',
    hint: '이 주제와 관련된 카드를 책상에 한 묶음으로 놓습니다',
  });
  function collectOpenCanvasCards(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll('#egd-canvas-layer > .egd-canvas-card, .egd-canvas-card'));
    } catch { return []; }
    const cards = [];
    const seen = new Set();
    for (const card of nodes) {
      if (!card || !card.id || seen.has(card.id) || card.isConnected === false || card.hidden || card.dataset?.closeState) continue;
      const cls = String(card.className || '');
      if (card.classList?.contains?.('egd-ontology-card') || cls.includes('egd-ontology-card')) continue;
      if (card.classList?.contains?.('egd-side-dock-card') || cls.includes('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') continue;
      if (card.dataset?.jointManaged || card.getAttribute?.('data-joint-managed') === 'true') continue;
      if (card.classList?.contains?.('egd-card-dragging') || cls.includes('egd-card-dragging')
          || card._memoDragging === true || card._egdImeComposing === true || card._egdInlineEditing === true) {
        continue;
      }
      if (card.dataset?.codexRole === 'auth' || card.getAttribute?.('data-codex-role') === 'auth'
          || card.authRole === true || card.loginOnly === true
          || card._contextUserExcluded === true || card.dataset?.egdExcluded === 'true' || card.getAttribute?.('data-egd-excluded') === 'true'
          || card.userExcluded === true || card.opaque === true || card.private === true || card.isPrivate === true || card.sensitive === true
          || card.privateBrowsing === true || (typeof card.privateBrowsingId === 'number' && card.privateBrowsingId > 0)
          || (typeof card._xulBrowser?.browsingContext?.originAttributes?.privateBrowsingId === 'number' && card._xulBrowser.browsingContext.originAttributes.privateBrowsingId > 0)
          || card._xulBrowser?.browsingContext?.usePrivateBrowsing === true
          || card._xulBrowser?.loadContext?.usePrivateBrowsing === true
          || (typeof card._browserIdentity?.privateBrowsingId === 'number' && card._browserIdentity.privateBrowsingId > 0)
          || (card.dataset && Object.hasOwn(card.dataset, 'private') && String(card.dataset.private).toLowerCase() !== 'false')
          || (card.dataset && Object.hasOwn(card.dataset, 'sensitive') && String(card.dataset.sensitive).toLowerCase() !== 'false')
          || (card.getAttribute?.('data-private') != null && String(card.getAttribute('data-private')).toLowerCase() !== 'false')
          || (card.getAttribute?.('data-sensitive') != null && String(card.getAttribute('data-sensitive')).toLowerCase() !== 'false')) {
        continue;
      }
      seen.add(card.id);
      const isBrowser = card.classList?.contains?.('egd-browser-card') || cls.includes('egd-browser-card');
      const isFile = card.classList?.contains?.('egd-file-card') || cls.includes('egd-file-card');
      const isMemo = card.classList?.contains?.('egd-memo-card') || cls.includes('egd-memo-card');
      const isTerminal = card.classList?.contains?.('egd-terminal-card') || cls.includes('egd-terminal-card');
      const kind = isBrowser ? 'browser' : isFile ? 'file' : isMemo ? 'memo' : isTerminal ? 'terminal' : (card.dataset?.cardKind || 'card');
      const titleEl = card.querySelector?.('.egd-card-title, .egd-desk-window-title');
      const urlEl = card.querySelector?.('.egd-card-url');
      const memoEl = isMemo ? card.querySelector?.('textarea, .egd-memo-text, .egd-memo-body') : null;
      const title = String(card._browserState?.title || titleEl?.textContent || card.dataset?.title || card.getAttribute?.('aria-label') || '').trim();
      const url = String(card._browserState?.uri || urlEl?.value || card._sourceRef?.uri || card.dataset?.url || '').trim();
      const filePath = String(card._fileView?.snapshot?.()?.path || card._fileRecord?.path || card._sourceRef?.path || card.dataset?.filePath || '').trim();
      const text = String(memoEl?.value || memoEl?.textContent || card.dataset?.memoText || '').trim();
      cards.push({ id: String(card.id), kind, title, url, filePath, text, className: cls });
    }
    return cards;
  }
  function buildPromoteFrameDetail(hvm, { mapV2 = null, doc = null, openCards = null } = {}) {
    const topic = hvm?.focusedTopic;
    if (!topic || !topic.id) return null;
    const topicMeta = (Array.isArray(hvm?.topics) ? hvm.topics : []).find((t) => t?.id === topic.id) || null;
    const slices = Array.isArray(topic.slices) ? topic.slices : [];
    const orderedSlices = [
      ...slices.filter((s) => s?.slice === 'present'),
      ...slices.filter((s) => s?.slice !== 'present'),
    ];
    let computedCount = 0;
    const snippets = [];
    for (const sl of orderedSlices) {
      for (const entry of Array.isArray(sl?.entries) ? sl.entries : []) {
        if (!entry || entry.superseded) continue;
        computedCount += 1;
        if (snippets.length < 3) {
          const part = String(entry.title || entry.bodyText || entry.note || '').replace(/\s+/g, ' ').trim();
          if (part) snippets.push(part);
        }
      }
    }
    const factCount = Number.isFinite(topicMeta?.activeFactCount) ? topicMeta.activeFactCount : computedCount;
    const rawSummary = snippets.join(' · ');
    const summary = rawSummary.length > 140 ? `${rawSummary.slice(0, 139)}…` : rawSummary;
    const liveCards = Array.isArray(openCards) ? openCards : collectOpenCanvasCards(doc);
    let cardIds = [];
    let matchedCards = [];
    if (liveCards.length && typeof mapV2?.matchCanvasCardsForSubject === 'function') {
      try {
        const matched = mapV2.matchCanvasCardsForSubject(topic, liveCards);
        if (Array.isArray(matched?.matchedCardIds) && matched.matchedCardIds.length) {
          cardIds = matched.matchedCardIds;
          matchedCards = Array.isArray(matched.matches) ? matched.matches : [];
        }
      } catch { /* fallback to empty cardIds */ }
    }
    return {
      subjectId: String(topic.id),
      label: String(topic.label || topic.id),
      factCount,
      summary,
      ...(cardIds.length ? { cardIds, matchedCards } : {}),
    };
  }
  function dispatchPromoteFrameEvent(detail, targets, callback) {
    if (!detail) return false;
    if (typeof callback === 'function') {
      try { callback(detail); } catch { /* caller callback isolation */ }
    }
    for (const target of targets) {
      if (!target || typeof target.dispatchEvent !== 'function') continue;
      try {
        const CustomEventCtor = target.ownerDocument?.defaultView?.CustomEvent
          || (typeof CustomEvent === 'function' ? CustomEvent : null);
        const evt = CustomEventCtor
          ? new CustomEventCtor(ENTITY_FRAME_PROMOTE_EVENT, { bubbles: true, cancelable: true, detail })
          : { type: ENTITY_FRAME_PROMOTE_EVENT, bubbles: true, cancelable: true, detail };
        target.dispatchEvent(evt);
        return true;
      } catch { /* fallback to next target */ }
    }
    return typeof callback === 'function';
  }
  // EGD-DESIGN-V9-CONFLICTVIS-JS-BEGIN
  // Lane CONFLICTVIS (philosophy P17: the result is shown, not explained; lane ONTOCONFLICT writes the marks, flag EGDESK_MEMBRAIN_CONFLICT). A fact the graph says was replaced
  // (supersededBy) is drawn faded behind the one that replaced it; two facts joined by a 'contradicts' edge are drawn side by side with a dashed line between them. The marks
  // come only from graph facts (node.supersededBy, edges whose relation is supersedes / contradicts); a graph without them gives the old rows. No new words. Nothing moves.
  const CONFLICT_MARK_MS = 1300; // the TALKFX pulse time (EGDeskTalkFx TALKFX_PULSE_MS)
  // The rows in drawing order: a replaced fact right behind the one that replaced it; facts that contradict each other as one group (a side-by-side pair). [{ facts: [fact...], pair }]
  function conflictVisLayout(facts) {
    const byId = new Map(facts.map((fact) => [fact.id, fact]));
    const placed = new Set(), out = [];
    const add = (fact) => {
      if (placed.has(fact.id)) return;
      const group = [fact]; placed.add(fact.id);
      for (let i = 0; i < group.length; i++) for (const id of group[i].contradicts || []) { const peer = byId.get(id); if (peer && !placed.has(id)) { placed.add(id); group.push(peer); } }
      out.push({ facts: group, pair: group.length > 1 });
      for (const member of group) for (const old of facts) if (old.supersededBy === member.id && !placed.has(old.id)) { placed.add(old.id); out.push({ facts: [old], pair: false }); }
    };
    for (const fact of facts) if (!(fact.supersededBy && byId.has(fact.supersededBy))) add(fact);
    for (const fact of facts) add(fact);
    return out;
  }
  // New supersede / contradict links since this window last looked: the first look only remembers (nothing is marked for what was already there).
  function conflictVisFresh(localState, graph, now = Date.now()) {
    const links = conflictVisLinks(graph);
    let seen = conflictVisSeen.get(localState);
    if (!seen) { conflictVisSeen.set(localState, { ids: new Set(links.map((link) => link.id)), facts: new Set(), until: 0, timer: false }); return { facts: new Set(), until: 0 }; }
    for (const link of links) if (!seen.ids.has(link.id)) { seen.ids.add(link.id); seen.facts.add(link.source); seen.facts.add(link.target); seen.until = now + CONFLICT_MARK_MS; }
    return now < seen.until ? { facts: seen.facts, until: seen.until } : { facts: new Set(), until: 0 };
  }
  function conflictVisTimer(stage, localState) {
    const seen = conflictVisSeen.get(localState);
    if (!seen || seen.timer || !(seen.until > Date.now())) return;
    seen.timer = true;
    seen.timerId = setTimeout(() => {
      seen.timer = false;
      seen.timerId = null;
      if (stage?.isConnected === false) return;
      if (seen.until > Date.now()) { conflictVisTimer(stage, localState); return; }
      seen.facts = new Set();
      try { for (const marked of stage.querySelectorAll('.egd-ontology-conflict-change')) marked.classList.remove('egd-ontology-conflict-change'); } catch { /* the stage is gone */ }
    }, Math.max(0, seen.until - Date.now()));
  }
  function conflictVisRows(factsShown, fresh, rowFor) {
    const nodes = [];
    for (const group of conflictVisLayout(factsShown)) {
      const rows = group.facts.map((fact) => {
        const row = rowFor(fact);
        const kind = group.pair ? 'contradicts' : fact.supersededBy ? 'superseded' : null;
        if (fact.supersededBy) { row.dataset.conflict = 'superseded'; row.className += ' egd-ontology-fact-superseded'; row.tabIndex = 0; try { row.setAttribute?.('tabindex', '0'); } catch { /* a plain element */ } }
        else if (kind) row.dataset.conflict = kind;
        if (kind === 'contradicts') row.className += ' egd-ontology-fact-disagree';
        if (fresh.facts.has(fact.id)) row.className += ' egd-ontology-conflict-change';
        return row;
      });
      if (!group.pair) { nodes.push(...rows); continue; }
      const kids = [];
      rows.forEach((row, i) => { if (i) kids.push(el('span', { class: 'egd-ontology-fact-contradicts', 'aria-hidden': 'true', data: { testid: 'ontology-fact-contradicts' } })); kids.push(row); });
      const changed = group.facts.some((fact) => fresh.facts.has(fact.id));
      nodes.push(el('div', { role: 'presentation', class: `egd-ontology-fact-pair${changed ? ' egd-ontology-conflict-change' : ''}`, data: { testid: 'ontology-fact-pair' } }, ...kids));
    }
    return nodes;
  }
  // EGD-DESIGN-V9-CONFLICTVIS-JS-END
  // window-log:begin
  // Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG; the bridge marks the graph with windowLog: true only while it is on): the MemBrain log under the map, the newest
  // change's revert, a 'new' mark on what a conversation just created, and the Boards where the selected concept was discussed. A graph without windowLog draws nothing extra.
  // Words: not approved yet; every new word of this feature is in this one constant.
  const ONTOLOGY_SURFACE_COPY = Object.freeze({
    emptyGraph: '표시할 내용이 없습니다.',
    lensAriaLabel: '시간별 기억과 관계를 살펴보는 기억 지도',
    emptyPhaseTitle: '이 시점에는 기록이 없습니다',
    emptyPhaseAria: (paneLabel) => `${paneLabel} 시점에는 기록이 없습니다`,
    minimapAria: (paneLabel) => `${paneLabel} 개념 분포 미니맵`,
    mapLabel: '기억 지도',
    loadingGraph: '기억 지도를 불러오는 중…',
    reloadGraphFailed: '기억 지도를 새로 불러오지 못했습니다.',
    bridgeProfileMismatch: '다른 Firefox 프로필의 EG-Desk 연결 프로그램이 실행 중입니다. 해당 연결을 확인해 주세요.',
    bridgeLoadFailed: '기억 지도 저장소를 불러오지 못했습니다. 저장소와 EG-Desk 연결 프로그램을 확인해 주세요.',
    clearSearchText: '검색어 지우기',
    resetFilters: '필터 초기화',
    resetFiltersHint: '검색어와 필터를 모두 끄고 원래 장면으로 돌아가요',
    wikiFilters: '주제 거르기',
    wikiMarked: '엇갈림·없음',
    wikiTopicName: '주제 이름',
    wikiNoMatch: '조건에 맞는 주제가 없어요.',
  });

  const ONTOLOGY_WINDOW_LOG_TEXT = Object.freeze({
    title: '기억 기록',
    toggle: (count) => `기록 ${count}`,
    empty: '아직 기록이 없습니다.',
    kinds: Object.freeze({
      complete: '완료', cancel: '취소', change: '변경',
      create_present: '새로 만듦 · 현재', create_plan: '새로 만듦 · 계획', create_past: '새로 만듦 · 과거', // create_past: round l L117 (Main, real window)
      agent_note: 'Agent 기록', fact_note: '사실', place_topics: '논의 관측', place_sync: '장소 정리',
      conflict_resolve: '충돌 해결', lint_repair: '구조 정리', person_record: '직접 기록',
      expire_overdue: '기한 지남 정리', memory_shelve: '자동 치움', memory_restore: '되살림', memory_disagreement: '서로 다른 내용 표시',
    }),
    unknownKind: '기록',
    upkeepSource: '자동 정리',
    upkeepAsked: '직접 되살림',
    upkeepMore: (first, more) => `${first} 외 ${more}건`,
    arrow: (from, to) => `${from} → ${to}`,
    created: (names) => `새로: ${names}`,
    unconfirmed: '확인 없는 관측',
    // L132 (awaiting approval): a run of consecutive observations in one line, 'N건'
    observedCount: (count) => `${count}건`,
    noSource: '출처 기록 없음',
    agentOnly: (label) => `${label} 전용`,
    unknownAgent: '이름 없는 Agent',
    reverted: '되돌림',
    revert: '되돌리기',
    reverting: '되돌리는 중…',
    newMark: '새로',
    discussedTitle: '논의된 장소',
    discussedRow: (name, count, ago) => `${name} · ${count}회 · ${ago}`,
    justNow: '방금',
    minutesAgo: (n) => `${n}분 전`,
    hoursAgo: (n) => `${n}시간 전`,
    daysAgo: (n) => `${n}일 전`,
    refused: Object.freeze({
      changed_since: '이후에 바뀐 내용이 있어 되돌릴 수 없습니다.',
      not_latest: '가장 최근 기록부터 되돌릴 수 있습니다.',
      already_reverted: '이미 되돌렸습니다.',
    }),
    failed: '되돌리지 못했습니다. 다시 시도해 주세요.',
    // Round l (L118): plan time line, facts of a concept, scope view. Words: not approved yet.
    planTime: (label) => `계획 시점: ${label}`,
    planTimeDated: (dateLabel, expression) => (expression ? `${dateLabel} (${expression})` : dateLabel),
    planTimeUndated: (expression) => `${expression} (날짜 미정)`,
    dateYear: (y) => `${y}년`,
    dateQuarter: (y, q) => `${y}년 ${q}분기`,
    dateMonth: (y, m) => `${y}년 ${m}월`,
    dateRange: (start, end) => `${start} ~ ${end}`,
    factsTitle: '붙은 사실',
    factRow: (value, when, tag) => [value, when, tag].filter(Boolean).join(' · '),
    factCommon: '공통',
    scopeTitle: '범위',
    scopeAll: '모두',
    scopeCommon: '공통만',
  });
  // Single-source bridge (I-3 / M4-8): lazily reads EGDeskOntologyMapV2.ONTOLOGY_SHARED_COPY when recordLinks is in scope;
  // isolated block tests (without deps/recordLinks) fall back to ONTOLOGY_WINDOW_LOG_TEXT above.
  const windowLogSharedCopy = () => (typeof recordLinks !== 'undefined' && typeof recordLinks?.mapV2Module === 'function'
    ? recordLinks.mapV2Module()?.ONTOLOGY_SHARED_COPY || null : null);
  const WINDOW_LOG_FACT_CLIP = 120;
  const windowLogDaysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  // One line for a plan snapshot's plannedTime { expression, basis, unit, start, end }: dates first (as the person's words were read), the words in brackets; undated: the words as said.
  function windowLogPlanTime(snapshot) {
    const T = ONTOLOGY_WINDOW_LOG_TEXT;
    const planTime = windowLogSharedCopy()?.plannedTime || T.planTime;
    const planned = snapshot?.plannedTime;
    if (!planned || typeof planned !== 'object') return '';
    const expression = typeof planned.expression === 'string' && planned.expression ? planned.expression : '';
    const dated = typeof planned.start === 'string' && typeof planned.end === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(planned.start) && /^\d{4}-\d{2}-\d{2}$/.test(planned.end);
    if (!dated) return expression ? planTime(T.planTimeUndated(expression)) : '';
    const [sy, sm, sd] = planned.start.split('-').map(Number), [ey, em, ed] = planned.end.split('-').map(Number);
    let label;
    if (planned.start === planned.end) label = planned.start;
    else if (sy === ey && sm === 1 && sd === 1 && em === 12 && ed === 31) label = T.dateYear(sy);
    else if (sy === ey && sd === 1 && em - sm === 2 && (sm - 1) % 3 === 0 && ed === windowLogDaysIn(ey, em)) label = T.dateQuarter(sy, (sm - 1) / 3 + 1);
    else if (sy === ey && sm === em && sd === 1 && ed === windowLogDaysIn(ey, em)) label = T.dateMonth(sy, sm);
    else label = T.dateRange(planned.start, planned.end);
    return planTime(T.planTimeDated(label, expression));
  }
  const windowLogScopeKey = (scope) => (scope && typeof scope === 'object' ? String(scope.agentProfileId || scope.agentLabel || '') : '');
  // The Agents that have records of their own: [{ key, label }] in first-seen order.
  function windowLogScopeAgents(graph) {
    const seen = new Map();
    const unknownAgent = windowLogSharedCopy()?.unknownAgent || ONTOLOGY_WINDOW_LOG_TEXT.unknownAgent;
    for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
      if (!node || typeof node !== 'object' || node.scope == null) continue;
      const key = windowLogScopeKey(node.scope);
      if (!seen.has(key)) seen.set(key, { key, label: typeof node.scope.agentLabel === 'string' && node.scope.agentLabel ? node.scope.agentLabel : unknownAgent });
    }
    return [...seen.values()];
  }
  // The graph as one scope view sees it: 'all' (as before), 'common' (no Agent-only record), 'agent:<key>' (common plus that Agent's own records).
  function windowLogScopeGraph(graph, view) {
    if (!graph || typeof view !== 'string' || view === 'all') return graph;
    const keep = (scope) => scope == null || (view.startsWith('agent:') && windowLogScopeKey(scope) === view.slice(6));
    const hidden = new Set((Array.isArray(graph.nodes) ? graph.nodes : []).filter((node) => node && node.scope != null && !keep(node.scope)).map((node) => node.id));
    const entryHidden = (entry) => {
      const added = Array.isArray(entry?.added) ? entry.added : [];
      if (added.some((item) => item?.collection === 'nodes' && (hidden.has(item.key) || (item.record?.scope != null && !keep(item.record.scope))))) return true;
      const provenance = entry?.provenance && typeof entry.provenance === 'object' ? entry.provenance : {};
      return provenance.scope === 'agent' && !(view.startsWith('agent:') && String(provenance.agentProfileId || '') === view.slice(6));
    };
    return { ...graph,
      nodes: (Array.isArray(graph.nodes) ? graph.nodes : []).filter((node) => !hidden.has(node?.id)),
      edges: (Array.isArray(graph.edges) ? graph.edges : []).filter((edge) => !hidden.has(edge?.source) && !hidden.has(edge?.target)),
      membrainLog: (Array.isArray(graph.membrainLog) ? graph.membrainLog : []).filter((entry) => !entryHidden(entry)) };
  }
  // EGD-DESIGN-V9-CONFLICTVIS-JS-BEGIN (the marks of a fact, read from the graph; no timer)
  const CONFLICT_RELATIONS = Object.freeze(['supersedes', 'contradicts']);
  const conflictVisSeen = new WeakMap();
  function conflictVisLinks(graph) {
    const out = [];
    for (const edge of Array.isArray(graph?.edges) ? graph.edges : []) {
      const relation = edge?.relation ?? edge?.kind;
      if (CONFLICT_RELATIONS.includes(relation) && typeof edge?.source === 'string' && typeof edge?.target === 'string') out.push({ id: String(edge.id ?? `${edge.source}>${edge.target}`), relation, source: edge.source, target: edge.target });
    }
    return out;
  }
  function conflictVisMarks(node, links) {
    const marks = {};
    if (typeof node?.supersededBy === 'string' && node.supersededBy) marks.supersededBy = node.supersededBy;
    const peers = [];
    for (const link of links) if (link.relation === 'contradicts') { if (link.source === node?.id) peers.push(link.target); else if (link.target === node?.id) peers.push(link.source); }
    if (peers.length) marks.contradicts = peers;
    return marks;
  }
  // EGD-DESIGN-V9-CONFLICTVIS-JS-END
  // EGD-DESIGN-V9-CONFLICTLINK-JS-BEGIN
  // Lane CONFLICT2 (philosophy P10, P15, P17). A record row of the window log whose fact was replaced (the graph node carries supersededBy, the mark lane ONTOCONFLICT writes) is marked superseded
  // so the canonical look draws it quieter; with the flag EGDESK_ONTOLOGY_LOG_LINK (the bridge marks the graph logLink: true; default off) the row's name is a quiet link (role=link, Enter/Space) to its fact:
  // the window's own selection opens the concept the fact is about, the graph view of this window is centred on it (its own camera, never the Desk camera, no card moves) and the concept box and the
  // fact row ring once for the record-mark moment. Facts come from the graph only (nodes, the log entry's added fact node); nothing is stored. No new words.
  function logLinkEntryFact(graph, entry) {
    const added = (Array.isArray(entry?.added) ? entry.added : []).find((item) => item?.collection === 'nodes' && item.record?.type === 'fact' && typeof item.key === 'string');
    if (!added) return null;
    return (Array.isArray(graph?.nodes) ? graph.nodes : []).find((node) => node?.id === added.key && node.type === 'fact') || null;
  }
  // Read-time marks of one log row: { factId, factAbout, superseded }; {} for an entry that holds no fact the graph still has.
  function logLinkRowMarks(graph, entry) {
    const node = logLinkEntryFact(graph, entry);
    if (!node) return {};
    const out = {};
    if (typeof node.supersededBy === 'string' && node.supersededBy) out.superseded = true;
    if (graph?.logLink === true && typeof node.about === 'string' && node.about) { out.factId = String(node.id); out.factAbout = node.about; }
    return out;
  }
  function logLinkRowMark(line, row) {
    if (row?.superseded !== true) return;
    line.className += ' egd-ontology-window-log-row-superseded';
    try { line.dataset.conflict = 'superseded'; } catch { /* a plain element */ }
  }
  function logLinkFactRow(row, fact, graph) {
    if (graph?.logLink === true) { try { row.dataset.factId = fact.id; } catch { /* a plain element */ } }
  }
  // The row's name (target and detail): the link when the row has a fact whose concept has a place in this window; otherwise the same span as before.
  function logLinkTarget(row, text, model, localState, rerender) {
    if (!row?.factId || !text || !lintGoOccurrence(model, localState, row.factAbout)) return el('span', {}, text);
    return recordQuietLink(text, row.snippet || text, 'ontology-log-link', { factId: row.factId }, () => logLinkFocus(model, localState, row.factId, row.factAbout, rerender));
  }
  function logLinkFocus(model, localState, factId, aboutId, rerender) {
    const target = lintGoOccurrence(model, localState, aboutId);
    if (!target) return false;
    selectOntologyOccurrence(localState, model, target.refId);
    const camera = getOntologyCamera(localState);
    camera.x = 0; camera.y = 0;
    let flashMs = 1600;
    try { const ms = recordLinks?.flashMs?.(); if (Number.isFinite(ms)) flashMs = ms; } catch { /* the default moment */ }
    localState.logLinkMark = { conceptIds: new Set([aboutId]), factId, flashUntil: Date.now() + flashMs, markTimer: false };
    rerender();
    return true;
  }
  function logLinkMarkDraw(stage, model, localState) {
    const mark = localState.logLinkMark;
    if (!mark) return;
    if (!(Date.now() < mark.flashUntil)) { localState.logLinkMark = null; return; }
    try {
      for (const node of Array.from(stage.querySelectorAll('.egd-ontology-v2-box'))) {
        const occurrence = model.byRef.get(node.dataset?.refId);
        if (occurrence && mark.conceptIds.has(occurrence.conceptId)) markRecordItem(stage, node, mark);
      }
      for (const row of Array.from(stage.querySelectorAll('.egd-ontology-window-log-fact'))) if (row.dataset?.factId === mark.factId || mark.factIds?.has(row.dataset?.factId)) markRecordItem(stage, row, mark);
    } catch { /* marking is display only */ }
  }
  // EGD-DESIGN-V9-CONFLICTLINK-JS-END
  // EGD-DESIGN-V9-MEMUSEDFACTS-JS-BEGIN
  // Lane MEMUSED2 (philosophy gap V14; flag EGDESK_MEMORY_USED_FACTS, capability memoryUsedFacts). The mark under an answer opens this window with card._ontologyState.pendingFactIds (the ids of the
  // facts the run record says were given to that answer's turn). Here they are found in the window's own graph and shown through the window's own selection: the concept of the first fact opens, this
  // window's camera is centred (never the Desk camera, no card moves) and the concept boxes and the fact rows of all of them ring once for the record-mark moment (the CONFLICT2 mark). Nothing is
  // stored; a fact the graph no longer has is skipped. No new words.
  function memFactsFocusApply(graph, model, localState) {
    const wanted = new Set(Array.isArray(localState.pendingFactIds) ? localState.pendingFactIds : []);
    localState.pendingFactIds = null;
    const facts = (Array.isArray(graph?.nodes) ? graph.nodes : []).filter((node) => node?.type === 'fact' && wanted.has(node.id) && typeof node.about === 'string' && node.about);
    const first = facts.map((fact) => lintGoOccurrence(model, localState, fact.about)).find(Boolean);
    if (!first) return false;
    selectOntologyOccurrence(localState, model, first.refId);
    const camera = getOntologyCamera(localState);
    camera.x = 0; camera.y = 0;
    let flashMs = 1600;
    try { const ms = recordLinks?.flashMs?.(); if (Number.isFinite(ms)) flashMs = ms; } catch { /* the default moment */ }
    // not enumerable: the window's saved state never holds the moment
    Object.defineProperty(localState, 'logLinkMark', { enumerable: false, writable: true, configurable: true,
      value: { conceptIds: new Set(facts.map((fact) => fact.about)), factId: facts[0].id, factIds: new Set(facts.map((fact) => fact.id)), flashUntil: Date.now() + flashMs, markTimer: false } });
    return true;
  }
  // EGD-DESIGN-V9-MEMUSEDFACTS-JS-END
  // EGD-DESIGN-V9-MEMSHOW-JS-BEGIN
  // Lane MEMSHOW (flag EGDESK_MEMORY_SHOW_BY_TALK, capability memoryShowByTalk). A DM message asked to see what is remembered about a thing; the surface opened this window with
  // card._ontologyState.pendingShowConceptId (the concept the decision model picked, not enumerable). Here that concept opens through the window's own selection, this window's camera
  // is centred (never the Desk camera, no card moves) and the concept box and the fact rows attached to it ring once for the record-mark moment (the CONFLICT2 mark). Nothing is
  // stored; a concept the graph no longer has a place for does nothing. No new words.
  function memShowFocusApply(graph, model, localState) {
    const wanted = typeof localState.pendingShowConceptId === 'string' ? localState.pendingShowConceptId : '';
    localState.pendingShowConceptId = null;
    const target = wanted ? lintGoOccurrence(model, localState, wanted) : null;
    if (!target) return false;
    selectOntologyOccurrence(localState, model, target.refId);
    const camera = getOntologyCamera(localState);
    camera.x = 0; camera.y = 0;
    const facts = (Array.isArray(graph?.nodes) ? graph.nodes : []).filter((node) => node?.type === 'fact' && node.about === wanted);
    let flashMs = 1600;
    try { const ms = recordLinks?.flashMs?.(); if (Number.isFinite(ms)) flashMs = ms; } catch { /* the default moment */ }
    // not enumerable: the window's saved state never holds the moment
    Object.defineProperty(localState, 'logLinkMark', { enumerable: false, writable: true, configurable: true,
      value: { conceptIds: new Set([wanted]), factId: facts[0]?.id ?? '', factIds: new Set(facts.map((fact) => fact.id)), flashUntil: Date.now() + flashMs, markTimer: false } });
    return true;
  }
  // EGD-DESIGN-V9-MEMSHOW-JS-END
  // EGD-DESIGN-V9-ONTOREC-JS-BEGIN
  // Lane ONTOREC (philosophy P10, P15, P17). The Agent-only list (flag EGDESK_ONTOLOGY_AGENT_SCOPE draws it) now reads like the window log: a fact row carries the fact's short value (else its label,
  // the same cut as the log) after its name, and a fact the graph marks as replaced (supersededBy) rests quieter (the canonical look paints it; hover or focus brings it back). Read-time, from the
  // graph node only; a concept row or a graph without facts gives the old row. No new words.
  function agentRecordFactMarks(node, title) {
    if (node?.type !== 'fact') return {};
    const raw = String(node.value ?? node.label ?? '').replace(/\s+/g, ' ').trim();
    const detail = raw.length > WINDOW_LOG_FACT_CLIP ? `${raw.slice(0, WINDOW_LOG_FACT_CLIP - 1)}…` : raw;
    const out = {};
    if (detail && detail !== title) out.title = `${title} · ${detail}`;
    if (typeof node.supersededBy === 'string' && node.supersededBy) out.superseded = true;
    return out;
  }
  // EGD-DESIGN-V9-ONTOREC-JS-END
  // The facts attached to a concept (type 'fact', about = the concept): the person's words, when (from the fact_note log entry), and common / Agent-only.
  function windowLogFacts(graph, conceptId, now = Date.now()) {
    if (typeof conceptId !== 'string' || !conceptId) return [];
    const T = ONTOLOGY_WINDOW_LOG_TEXT;
    const S = windowLogSharedCopy();
    const agentOnly = S?.scopeAgent || T.agentOnly;
    const unknownAgent = S?.unknownAgent || T.unknownAgent;
    const factCommon = S?.scopeCommon || T.factCommon;
    const log = Array.isArray(graph?.membrainLog) ? graph.membrainLog : [];
    const conflictLinks = conflictVisLinks(graph);
    return (Array.isArray(graph?.nodes) ? graph.nodes : []).filter((node) => node && node.type === 'fact' && node.about === conceptId).map((node) => {
      const holdsFact = (item) => item?.kind === 'fact_note' && !item.revertedAt && (Array.isArray(item.added) ? item.added : []).some((added) => added?.collection === 'nodes' && added.key === node.id);
      // Lane FACTASOF (flag EGDESK_MEMBRAIN_AUTO, the bridge marks the graph): the newest record of a fact is the one that counts (an older one stays in the log); off: the first, as before
      const factAsOf = graph?.recordLinks === true;
      const entry = factAsOf ? [...log].reverse().find(holdsFact) : log.find(holdsFact);
      const at = entry ? Date.parse(entry.at) : NaN;
      const value = String(node.value ?? node.label ?? '');
      const shown = value.length > WINDOW_LOG_FACT_CLIP ? `${value.slice(0, WINDOW_LOG_FACT_CLIP - 1)}…` : value;
      const tag = node.scope != null ? agentOnly(typeof node.scope.agentLabel === 'string' && node.scope.agentLabel ? node.scope.agentLabel : unknownAgent) : factCommon;
      return { id: String(node.id), value, when: Number.isFinite(at) ? windowLogAgo(at, now) : '', tag, at: Number.isFinite(at) ? at : 0,
        text: T.factRow(shown, Number.isFinite(at) ? windowLogAgo(at, now) : '', tag),
        // Lane FACTASOF: the record's own time (only with a record) and the turn it came from (only with conversation and answer ids)
        ...conflictVisMarks(node, conflictLinks),
        ...(factAsOf && entry && Number.isFinite(at) ? { asOfAt: at } : {}),
        ...(factAsOf && entry && typeof recordLinks !== 'undefined' && typeof recordLinks?.sourceOf === 'function' ? (() => { let from = null; try { from = recordLinks.sourceOf(entry); } catch { from = null; } return from ? { from } : {}; })() : {}) };
    }).sort((a, b) => b.at - a.at);
  }
  const WINDOW_LOG_ROWS = 8;
  const WINDOW_LOG_NEW_MS = 24 * 60 * 60 * 1000;
  function windowLogAgo(ms, now) {
    const R = windowLogSharedCopy()?.relTime || ONTOLOGY_WINDOW_LOG_TEXT;
    const diff = Number.isFinite(ms) ? Math.max(0, now - ms) : 0;
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return R.justNow;
    if (minutes < 60) return R.minutesAgo(minutes);
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return R.hoursAgo(hours);
    return R.daysAgo(Math.floor(hours / 24));
  }
  function windowLogNodeLabel(graph, entry, id) {
    if (typeof id !== 'string' || !id) return '';
    const live = (Array.isArray(graph?.nodes) ? graph.nodes : []).find((node) => node?.id === id);
    if (live && live.label) return String(live.label);
    const kept = (Array.isArray(entry?.added) ? entry.added : []).find((item) => item?.collection === 'nodes' && item.key === id);
    return kept?.record?.label ? String(kept.record.label) : id;
  }
  // Lane CONFLICT3 (philosophy P15, P17): a fact_note entry has subjectId null, so its row had no name. With the window log on, the name is the label of the concept the fact is about, read from this graph
  // (the Agent-only list's own title rule through agentRecordRows when that concept is Agent-only), and the detail is the fact's own short value. A fact or concept the graph (scope view) does not hold gives nothing; no new words.
  function windowLogFactName(graph, entry) {
    if (graph?.windowLog !== true || entry?.kind !== 'fact_note' || typeof logLinkEntryFact !== 'function') return null;
    const fact = logLinkEntryFact(graph, entry);
    const about = typeof fact?.about === 'string' && fact.about ? (Array.isArray(graph?.nodes) ? graph.nodes : []).find((node) => node?.id === fact.about) : null;
    if (!about) return null;
    const target = about.scope != null ? (agentRecordRows({ nodes: [about] })[0]?.title || '') : String(about.label ?? '');
    if (!target) return null;
    const value = String(fact.value ?? fact.label ?? '');
    return { target, detail: value.length > WINDOW_LOG_FACT_CLIP ? `${value.slice(0, WINDOW_LOG_FACT_CLIP - 1)}…` : value };
  }
  // Flag EGDESK_MEMORY_UPKEEP: the same three slots as in helper/egdesk-ontology-window-log.mjs. What was put right in the background never stands before the person's own undo.
  const WINDOW_LOG_UPKEEP_KINDS = new Set(['expire_overdue', 'memory_shelve', 'memory_restore', 'memory_disagreement']);
  function windowLogSlotOf(row) {
    if (row?.kind === 'place_topics' || row?.kind === 'place_sync') return 'place';
    return WINDOW_LOG_UPKEEP_KINDS.has(row?.kind) || (row?.provenance?.source === 'memory-upkeep' && row.provenance.auto === true) ? 'upkeep' : 'own';
  }
  // Such a row names the memory it is about: the thing, and the memory's own words (of several, the first and how many more).
  function windowLogUpkeepName(graph, entry) {
    if (!WINDOW_LOG_UPKEEP_KINDS.has(entry?.kind)) return null;
    const ids = [...(Array.isArray(entry.changes) ? entry.changes : []).map((change) => change?.key), ...(Array.isArray(entry.added) ? entry.added : []).map((item) => item?.record?.target)].filter(Boolean);
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const found = nodes.find((node) => node?.type === 'fact' && node.id === ids[0]);
    if (!found) return null;
    const value = String(found.value ?? found.label ?? '').replace(/\s+/g, ' ').trim();
    const shown = value.length > WINDOW_LOG_FACT_CLIP ? `${value.slice(0, WINDOW_LOG_FACT_CLIP - 1)}…` : value;
    return { target: String(nodes.find((node) => node?.id === found.about)?.label ?? ''), detail: ids.length > 1 ? ONTOLOGY_WINDOW_LOG_TEXT.upkeepMore(shown, ids.length - 1) : shown };
  }
  function windowLogRows(graph, now = Date.now()) {
    const log = Array.isArray(graph?.membrainLog) ? graph.membrainLog.filter((item) => item && typeof item === 'object') : [];
    const PROH_STATUS = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'tombstoned']);
    const PROH_POLICY = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'never']);
    const PROH_TYPE = new Set(['prohibited', 'prohibition', 'do_not_remember', 'forbid', 'tombstone']);
    const PROH_LOG = new Set(['forbid', 'memory_forbid', 'prohibit', 'do_not_remember']);
    const low = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
    const isProhEntry = (item) => Boolean(item && typeof item === 'object' && (
      PROH_LOG.has(low(item.kind)) || item.redacted === true || item.prohibited === true || item.forbidden === true
      || item.forbid === true || item.doNotRemember === true
      || item.provenance?.prohibited === true || item.provenance?.forbidden === true
    ));
    const isProhNode = (item) => Boolean(item && typeof item === 'object' && (
      item.prohibited === true || item.forbidden === true || item.forbid === true || item.doNotRemember === true
      || PROH_STATUS.has(low(item.status)) || PROH_STATUS.has(low(item.snapshotStatus))
      || PROH_POLICY.has(low(item.memoryPolicy)) || PROH_TYPE.has(low(item.type)) || PROH_TYPE.has(low(item.kind))
    ));
    const reversible = item => !item.revertedAt && !isProhEntry(item) && !(item.removed ?? []).some(row => !row?.record);
    const newestOf = (slot) => [...log].reverse().find((item) => reversible(item) && windowLogSlotOf(item) === slot);
    const newest = { place: newestOf('place'), upkeep: newestOf('upkeep'), own: newestOf('own') };
    const blocked = new Set();
    const addBlocked = (v) => { if (typeof v === 'string' && v.trim()) blocked.add(v.trim()); };
    for (const list of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
      if (!Array.isArray(list)) continue;
      for (const rule of list) {
        if (typeof rule === 'string') addBlocked(rule);
        else if (rule && typeof rule === 'object') {
          [rule.factId, rule.nodeId, rule.targetId, rule.snapshotId, rule.refId, rule.conceptId, rule.subjectId, rule.id].forEach(addBlocked);
        }
      }
    }
    for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
      if (isProhNode(node)) [node.id, node.about, node.subjectId, node.targetId, node.snapshotId].forEach(addBlocked);
    }
    for (const entry of log) {
      if (!isProhEntry(entry)) continue;
      [entry.targetId, entry.factId, entry.nodeId, entry.snapshotId, entry.subjectId].forEach(addBlocked);
      for (const item of [...(Array.isArray(entry.added) ? entry.added : []), ...(Array.isArray(entry.changes) ? entry.changes : [])]) {
        if (item && typeof item === 'object') [item.key, item.record?.id, item.record?.snapshotId, item.record?.refId].forEach(addBlocked);
      }
    }
    const linked = obj => obj && typeof obj === 'object' && [
      obj.key, obj.id, obj.factId, obj.nodeId, obj.targetId, obj.source, obj.target, obj.about, obj.supersededBy, obj.subjectId, obj.snapshotId,
    ].some((id) => typeof id === 'string' && blocked.has(id.trim()));
    const wlKoLabels = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키'];
    const wlKoUnit = ['만', '천', '백', '억'].flatMap((u) => [u, u.normalize('NFD')]).join('|');
    const wlKoRe = new RegExp(`(?<![0-9](?:[kKmM]|${wlKoUnit})?)(?:${[...new Set(wlKoLabels.flatMap((w) => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|email|phone|account|redacted|REDACTED)\\])\\S+`, 'g');
    const wlBasicRe = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi;
    const wlIsBasic = (tok) => /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) || (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)));
    const wlPatterns = [
      ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
      ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
      ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
      ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
      ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
      ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
      ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
      ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
      ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
      ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
      ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
      ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
      ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
      ['[token]', wlKoRe],
    ];
    const wlRedact = (raw) => {
      if (typeof raw !== 'string' || !raw) return '';
      let out = typeof raw.toWellFormed === 'function' ? raw.toWellFormed() : raw;
      out = out.replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
      for (const [mark, re] of wlPatterns) out = out.replace(re, mark);
      return out.replace(wlBasicRe, (m, tok) => (wlIsBasic(tok) ? '[token]' : m));
    };
    const S = windowLogSharedCopy();
    const kinds = S?.logKinds || ONTOLOGY_WINDOW_LOG_TEXT.kinds;
    const agentOnly = S?.scopeAgent || ONTOLOGY_WINDOW_LOG_TEXT.agentOnly;
    const unknownAgent = S?.unknownAgent || ONTOLOGY_WINDOW_LOG_TEXT.unknownAgent;
    const observedCount = S?.countLabel || ONTOLOGY_WINDOW_LOG_TEXT.observedCount;
    const mapped = log.slice().reverse().map((entry) => {
      const T = ONTOLOGY_WINDOW_LOG_TEXT;
      const ownKind = (k) => (typeof k === 'string' && Object.prototype.hasOwnProperty.call(kinds, k) ? kinds[k] : T.unknownKind);
      if (isProhEntry(entry) || linked(entry) || (blocked.size && [...(Array.isArray(entry.added) ? entry.added : []), ...(Array.isArray(entry.removed) ? entry.removed : []), ...(Array.isArray(entry.changes) ? entry.changes : [])].some(item => item && [item, item.record, item.before, item.after].some(linked)))) {
        return { changeId: String(entry.changeId ?? ''), kind: String(entry.kind ?? ''), kindLabel: ownKind(entry.kind),
          target: '', detail: '', source: T.noSource, snippet: '', when: windowLogAgo(Date.parse(entry.at), now), reverted: Boolean(entry.revertedAt), canRevert: false, subjectId: '' };
      }
      const snapshot = (Array.isArray(graph?.snapshots) ? graph.snapshots : []).find((item) => item?.snapshotId === entry.snapshotId);
      const snapshotNode = (Array.isArray(entry.added) ? entry.added : []).find((item) => item?.collection === 'nodes' && item.record?.snapshotId === entry.snapshotId && entry.snapshotId);
      const factName = windowLogUpkeepName(graph, entry) || (typeof windowLogFactName === 'function' ? windowLogFactName(graph, entry) : null);
      const target = factName?.target || (snapshot ? windowLogNodeLabel(graph, entry, snapshot.id) : '') || snapshotNode?.record?.label || windowLogNodeLabel(graph, entry, entry.subjectId) || '';
      let detail = '';
      if (factName?.detail) detail = factName.detail;
      const moved = (Array.isArray(entry.changes) ? entry.changes : []).find((change) => change?.collection === 'occurrences' && change.before?.conceptId && change.after?.conceptId);
      if (moved) detail = T.arrow(windowLogNodeLabel(graph, entry, moved.before.conceptId), windowLogNodeLabel(graph, entry, moved.after.conceptId));
      else if (String(entry.kind).startsWith('create')) {
        const names = (Array.isArray(entry.added) ? entry.added : []).filter((item) => item?.collection === 'nodes' && item.record?.type !== 'snapshot' && !item.record?.snapshotId).map((item) => String(item.record?.label ?? item.key)).slice(0, 3);
        if (names.length) detail = T.created(names.join(', '));
      }
      const provenance = entry.provenance && typeof entry.provenance === 'object' ? entry.provenance : {};
      let source;
      if (provenance.scope === 'agent') {
        const note = (Array.isArray(entry.added) ? entry.added : []).find((item) => item?.record?.scope?.agentLabel);
        source = agentOnly(note?.record?.scope?.agentLabel || unknownAgent);
      } else if (windowLogSlotOf(entry) === 'upkeep') source = provenance.auto === false ? T.upkeepAsked : T.upkeepSource;
      else if (provenance.confirmedByPerson === false) source = T.unconfirmed;
      // L132: the room's name, else the piece of the message, else 'no source' (only when both are missing)
      else source = (typeof provenance.roomName === 'string' && wlRedact(provenance.roomName)) || (typeof provenance.messageSnippet === 'string' && wlRedact(provenance.messageSnippet)) || T.noSource;
      const at = Date.parse(entry.at);
      return {
        changeId: String(entry.changeId ?? ''), kind: String(entry.kind ?? ''), kindLabel: ownKind(entry.kind),
        target: wlRedact(String(target)), detail: wlRedact(detail), source, snippet: typeof provenance.messageSnippet === 'string' ? wlRedact(provenance.messageSnippet) : '',
        when: windowLogAgo(at, now), reverted: Boolean(entry.revertedAt), canRevert: graph?.windowLog === true && !entry.revertedAt && newest[windowLogSlotOf(entry)] === entry,
        subjectId: String(entry.subjectId ?? ''),
        ...(typeof logLinkRowMarks === 'function' ? logLinkRowMarks(graph, entry) : {}),
        // Lane ONTOLINK: the turn this entry stored, only while the bridge marks the graph (AUTO on). typeof: a test evaluates this block on its own, without the zone's deps.
        ...(graph?.recordLinks === true && typeof recordLinks !== 'undefined' && typeof recordLinks?.sourceOf === 'function' ? (() => { let from = null; try { from = recordLinks.sourceOf(entry); } catch { from = null; } return from ? { from } : {}; })() : {}),
      };
    });
    // L132: consecutive observations (place_topics) of one place and one state fold into one line: the newest one's id, time and revert; 'N건' in the target. The log keeps every entry.
    const rows = [];
    for (const row of mapped) {
      const last = rows[rows.length - 1];
      if (graph?.windowLog === true && last && row.kind === 'place_topics' && last.kind === 'place_topics' && last.subjectId === row.subjectId && last.reverted === row.reverted) {
        last.count += 1;
        last.target = [observedCount(last.count), row.target].filter(Boolean).join(' · ');
        continue;
      }
      rows.push({ ...row, count: 1 });
    }
    const shown = rows.slice(0, WINDOW_LOG_ROWS);
    // Many rows of the upkeep never push the person's own undo off the list.
    const own = rows.find((row) => row.canRevert && row.changeId === String(newest.own?.changeId ?? ''));
    if (own && !shown.includes(own) && log.some((item) => windowLogSlotOf(item) === 'upkeep')) shown[shown.length - 1] = own;
    return shown;
  }
  // What a conversation just made (a create or a structure change, not reverted, within a day): the occurrences and the new concept nodes the map marks as new.
  function windowLogNewMarks(graph, now = Date.now()) {
    const refIds = new Set(), conceptIds = new Set();
    const nodeIds = new Set((Array.isArray(graph?.nodes) ? graph.nodes : []).filter((node) => node && !node.prohibited && !node.forbidden && !node.doNotRemember).map((node) => node.id));
    for (const entry of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
      if (!entry || entry.revertedAt || entry.redacted === true || entry.prohibited === true || entry.forbidden === true || !Array.isArray(entry.added) || !['create_present', 'create_plan', 'change'].includes(entry.kind)) continue;
      const at = Date.parse(entry.at);
      if (!Number.isFinite(at) || now - at > WINDOW_LOG_NEW_MS) continue;
      for (const item of entry.added) {
        if (item?.collection === 'occurrences' && item.record?.refId) refIds.add(String(item.record.refId));
        if (item?.collection === 'nodes' && item.record && !item.record.snapshotId && item.record.type !== 'place' && !item.record.scope && nodeIds.has(item.key)) conceptIds.add(String(item.key));
      }
    }
    return { refIds, conceptIds };
  }
  // The Boards a concept (or one of its snapshot documents) was discussed in: the graph's discussed_at observation edges, most recent first.
  function windowLogDiscussed(graph, sourceIds, now = Date.now()) {
    const ids = new Set((Array.isArray(sourceIds) ? sourceIds : []).filter(Boolean));
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    // L132: one line per Board (the concept and its snapshot documents each have their own edge to the same place): counts add up, the latest time wins.
    const byPlace = new Map();
    for (const edge of (Array.isArray(graph?.edges) ? graph.edges : []).filter((edge) => edge?.relation === 'discussed_at' && ids.has(edge.source))) {
      const count = Number.isFinite(edge.count) ? edge.count : 1, lastAt = Number(edge.lastAt) || 0;
      const held = byPlace.get(edge.target);
      if (held) { held.count += count; held.lastAt = Math.max(held.lastAt, lastAt); }
      else byPlace.set(edge.target, { name: String(nodes.find((node) => node?.id === edge.target)?.label ?? edge.target), count, lastAt });
    }
    return [...byPlace.values()]
      .sort((a, b) => b.lastAt - a.lastAt).map((item) => ({ ...item, ago: windowLogAgo(item.lastAt, now), text: ONTOLOGY_WINDOW_LOG_TEXT.discussedRow(item.name, item.count, windowLogAgo(item.lastAt, now)) }));
  }
  function windowLogRefusal(reason) { return typeof reason === 'string' && Object.prototype.hasOwnProperty.call(ONTOLOGY_WINDOW_LOG_TEXT.refused, reason) ? ONTOLOGY_WINDOW_LOG_TEXT.refused[reason] : ONTOLOGY_WINDOW_LOG_TEXT.failed; }
  // window-log:end
  // EGD-DESIGN-V9-ONTOSINCE-JS-BEGIN
  // Lane ONTONEW (philosophy P10, P15, P17; flag EGDESK_ONTOLOGY_SINCE, capability ontologySince, default off). The window keeps, in memory only, the moment the person last SAW its graph (the
  // window drawn and at least half inside the safe viewport, measured when it is drawn and when the Desk camera has settled). The first sight of a session counts as seeing everything up to
  // now. The next sight rings once (the record-mark ring the record links use) every concept whose record or change (added, replaced, taken back) happened after that moment, in the order
  // they changed, at most 5 (the 5 newest), one step of the look's own time token apart. A taken-back record rings dashed (the existing reverted look). Only concepts that are drawn are
  // marked. The camera, the selection and the layout are never touched; reduced motion marks them all at once without a motion; with the look off nothing happens. No new words.
  const ONTO_SINCE_CAP = 5;
  let ontoSinceSeenAt = null;
  // Resolve log entries to drawn refs before ordering, deduplication and the five-box limit.
  function ontoSinceChanged(rows, since, cap = ONTO_SINCE_CAP) {
    const latest = new Map();
    const time = (value) => { const ms = typeof value === 'number' ? value : (typeof value === 'string' && value ? Date.parse(value) : NaN); return Number.isFinite(ms) ? ms : null; };
    const edge = Number.isFinite(since) ? since : Infinity;
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = typeof row?.refId === 'string' ? row.refId : '';
      if (!id) continue;
      for (const [at, reverted] of [[time(row.at), false], [time(row.revertedAt), true]]) {
        if (at === null || !(at > edge)) continue;
        const held = latest.get(id);
        if (!held || at >= held.at) latest.set(id, { refId: id, at, reverted });
      }
    }
    const list = [...latest.values()].sort((a, b) => a.at - b.at);
    return list.slice(Math.max(0, list.length - Math.max(0, cap)));
  }
  function ontoSinceLogRows(graph, drawn) {
    const snaps = new Map((graph?.snapshots || []).map(s => [s.snapshotId, s]));
    const nodes = new Map((graph?.nodes || []).map(n => [n.id, n]));
    const rows = [];
    for (const entry of graph?.membrainLog || []) {
      if (!entry || entry.kind === 'place_topics' || entry.kind === 'place_sync') continue;
      const refs = new Set();
      const ref = id => { if (drawn.refs.has(id)) refs.add(id); };
      const concept = (id, phase) => {
        for (const box of drawn.byConcept.get(id) || []) if (!phase || box.phase === phase) ref(box.refId);
      };
      const subject = (id, snapId) => {
        if (!id) return;
        const root = snaps.get(snapId)?.rootRef;
        if (drawn.refs.has(root)) { ref(root); return; }
        const phase = /@(past|present|future)(?:-\d+)?$/.exec(snapId || '')?.[1];
        for (const p of phase ? [phase] : ['past', 'present', 'future']) ref(p + '.' + id);
      };
      const addItemKey = (k) => {
        if (typeof k !== 'string' || !k) return;
        for (const pfx of ['fact:', 'thought:', 'source:', 'claim:', 'part:', 'subject:', 'snapshot:']) ref(pfx + k);
      };
      const changes = entry.changes || [], added = entry.added || [];
      if (entry.kind === 'fact_note') {
        if (entry.subjectId) subject(entry.subjectId, entry.snapshotId);
        else if (entry.snapshotId) ref(snaps.get(entry.snapshotId)?.rootRef);
        else if (entry.aboutConceptId) concept(entry.aboutConceptId, 'present');
        else {
          for (const item of added) if (item.collection === 'nodes' && item.record?.type === 'fact') concept(item.record.about || nodes.get(item.key)?.about, 'present');
        }
        if (entry.subjectId) ref('subject:' + entry.subjectId);
        if (entry.snapshotId) ref('snapshot:' + entry.snapshotId);
        if (entry.aboutConceptId) ref('subject:' + entry.aboutConceptId);
        for (const item of added) {
          if (item.collection === 'nodes') {
            addItemKey(item.key || item.record?.id);
            if (item.record?.about) ref('subject:' + item.record.about);
          }
        }
        for (const item of changes) {
          if (item.collection === 'nodes') addItemKey(item.key);
        }
      } else if (entry.kind === 'seed_import') {
        for (const item of [...changes, ...added, ...(entry.removed || [])]) {
          if (item.collection === 'occurrences') { ref(item.key); ref('part:' + item.key); }
          if (item.collection === 'snapshots') { ref((item.record || snaps.get(item.key))?.rootRef); ref('snapshot:' + item.key); }
          if (item.collection !== 'nodes') continue;
          const n = item.record || nodes.get(item.key);
          addItemKey(item.key);
          if (n?.type === 'fact') concept(n.about);
          else if (n?.rootRef) ref(n.rootRef);
          else if (n && n.type !== 'place') concept(item.key);
        }
      } else if (['create_present', 'create_plan', 'create_past', 'complete', 'cancel', 'change', 'agent_note'].includes(entry.kind)) {
        // A structure replacement names one occurrence. Phase/status bookkeeping on its siblings does not change their parts.
        const parts = changes.filter(c => c.collection === 'occurrences' && c.after?.conceptId);
        if (parts.length) for (const part of parts) { ref(part.key); ref('part:' + part.key); }
        else subject(entry.subjectId, entry.snapshotId);
        if (entry.subjectId) ref('subject:' + entry.subjectId);
        if (entry.snapshotId) ref('snapshot:' + entry.snapshotId);
        for (const item of [...added, ...changes]) {
          if (item.collection === 'nodes') addItemKey(item.key || item.record?.id);
          else if (item.collection === 'snapshots') ref('snapshot:' + (item.key || item.record?.snapshotId));
        }
      } else {
        if (entry.subjectId) ref('subject:' + entry.subjectId);
        if (entry.snapshotId) ref('snapshot:' + entry.snapshotId);
        if (entry.aboutConceptId) ref('subject:' + entry.aboutConceptId);
        for (const item of [...added, ...changes]) {
          if (item.collection === 'nodes') addItemKey(item.key || item.record?.id);
          else if (item.collection === 'snapshots') ref('snapshot:' + (item.key || item.record?.snapshotId));
          else if (item.collection === 'occurrences') ref('part:' + (item.key || item.record?.refId));
        }
      }
      for (const refId of refs) rows.push({ refId, at: entry.at, revertedAt: entry.revertedAt });
    }
    return rows;
  }
  function ontoSinceRoot(stage) { try { return stage?.ownerDocument?.documentElement || null; } catch { return null; } }
  // Look on, flag on: the only case in which anything is changed. Everything before it only reads.
  function ontoSinceActive(stage) {
    if (stage?.inert) return false;
    try { return recordLinks?.sinceOn?.() === true && (recordLinks?.designOn?.() === true || ontoSinceRoot(stage)?.classList?.contains('egd-design-virtual') === true); } catch { return false; }
  }
  function ontoSinceStep(stage) {
    const root = ontoSinceRoot(stage);
    try { if (root?.getAttribute?.('data-egd-motion') === 'reduce') return 0; } catch { /* the default */ }
    try { const ms = parseFloat(stage.ownerDocument.defaultView.getComputedStyle(root).getPropertyValue('--egdv-dur')); return Number.isFinite(ms) && ms > 0 ? ms : 190; } catch { return 190; }
  }
  const ONTO_SINCE_BOX = 'g.egd-ontology-v2-box[data-ref-id], button[data-item-key], button[data-subject-id]';
  function ontoSinceNodeId(node) {
    const d = node?.dataset;
    if (!d) return '';
    const cls = node?.classList;
    if (d.refId) return d.refId;
    if (d.itemKey) {
      if (cls?.contains('egd-ontology-loop-talk-btn') || cls?.contains('egd-ontology-human-prov-copy')
        || cls?.contains('egd-ontology-loop-prov-history-row') || cls?.contains('egd-ontology-loop-prov-conflict')
        || cls?.contains('egd-ontology-loop-used-item')) return '';
      return d.itemKey;
    }
    if (d.subjectId && d.subjectId !== 'all') {
      if (cls && !cls.contains('egd-ontology-human-topic') && !cls.contains('egd-ontology-mapv2-subj-btn')) return '';
      return 'subject:' + d.subjectId;
    }
    return '';
  }
  function ontoSinceRing(stage, item, flashMs) {
    if (!stage || stage.isConnected === false) return;
    for (const node of stage.querySelectorAll(ONTO_SINCE_BOX)) {
      if (ontoSinceNodeId(node) !== item.refId) continue;
      node.classList.add(RECORD_MARK_CLASS); node.dataset.recordMark = item.reverted ? 'reverted' : 'recorded';
      const isHtml = !node.dataset.refId;
      if (isHtml) node.dataset.ontologySince = 'true';
      setTimeout(() => { if (node.isConnected === false) return; node.classList.remove(RECORD_MARK_CLASS); delete node.dataset.recordMark; if (isHtml) delete node.dataset.ontologySince; }, flashMs);
    }
  }
  function ontoSinceDrawn(model, stage) {
    const refs = new Set(), byConcept = new Map();
    for (const node of stage.querySelectorAll(ONTO_SINCE_BOX)) {
      const id = ontoSinceNodeId(node);
      if (!id) continue;
      refs.add(id);
      const concept = node.dataset?.refId
        ? (node.dataset.conceptId || model?.byRef?.get?.(id)?.conceptId)
        : (node.dataset?.subjectId && node.dataset.subjectId !== 'all' ? node.dataset.subjectId : null);
      if (!concept) continue;
      if (!byConcept.has(concept)) byConcept.set(concept, []);
      byConcept.get(concept).push({ refId: id, phase: node.dataset?.phase });
    }
    return { refs, byConcept };
  }
  // The check: at a sight of the graph. Returns the concepts it rang (for a test).
  function ontoSinceCheck(card, stage, graph, model, preSampledShown) {
    if (!ontoSinceActive(stage) || !card || !graph || !model) return [];
    let shown = true;
    if (typeof preSampledShown === 'boolean') shown = preSampledShown;
    else { try { shown = recordLinks?.cardShown?.(card) !== false; } catch { shown = true; } }
    if (!shown) return [];
    const now = Date.now(), seenAt = ontoSinceSeenAt;
    ontoSinceSeenAt = now;
    if (seenAt === null) return [];
    const drawn = ontoSinceDrawn(model, stage);
    const items = ontoSinceChanged(ontoSinceLogRows(graph, drawn), seenAt);
    if (!items.length) return [];
    let flashMs = 1600;
    try { const ms = recordLinks?.flashMs?.(); if (Number.isFinite(ms)) flashMs = ms; } catch { /* the default moment */ }
    const step = ontoSinceStep(stage);
    items.forEach((item, index) => { if (step > 0 && index > 0) setTimeout(() => ontoSinceRing(stage, item, flashMs), index * step); else ontoSinceRing(stage, item, flashMs); });
    return items;
  }
  // The window's own sight: when the Desk camera has settled after a move (an observer on the card, once, only with the flag and the look on).
  function ontoSinceWatch(card, stage) {
    if (card._ontoSinceWatch || typeof stage?.ownerDocument?.defaultView?.IntersectionObserver !== 'function') return;
    let timer = null;
    let watchDisposed = false;
    const view = stage.ownerDocument.defaultView;
    const observer = new view.IntersectionObserver(() => {
      if (watchDisposed || !ontoSinceActive(stage)) return;
      if (timer) clearTimeout(timer);
      let wait = 420;
      try { const ms = recordLinks?.settleMs?.(); if (Number.isFinite(ms)) wait = ms; } catch { /* the default */ }
      timer = setTimeout(() => { timer = null; if (watchDisposed) return; try { if (card.isConnected && card._ontologyGraph) ontoSinceCheck(card, stage, card._ontologyGraph, getOntologyModel(card._ontologyGraph)); } catch { /* display only */ } }, wait + 10);
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
    const cleanupWatch = () => {
      if (watchDisposed) return;
      watchDisposed = true;
      if (timer) { clearTimeout(timer); timer = null; }
      try { observer.disconnect(); } catch { /* no watch */ }
    };
    try {
      observer.observe(card);
      Object.defineProperty(card, '_ontoSinceWatch', { enumerable: false, configurable: true, value: observer });
      Object.defineProperty(card, '_ontoSinceWatchCleanup', { enumerable: false, configurable: true, value: cleanupWatch });
    } catch { /* no watch */ }
  }
  function ontoSinceDraw(stage, graph, model) {
    if (!ontoSinceRegistered) { ontoSinceRegistered = true; try { recordLinks?.registerSinceSettled?.(ontoSinceSettled); } catch { /* the draw still checks */ } }
    const card = stage.closest?.('.egd-ontology-card');
    if (!card || !ontoSinceActive(stage)) return;
    ontoSinceWatch(card, stage);
    ontoSinceCheck(card, stage, graph, model);
  }
  function ontoSinceSync(stage, graph, preSampledShown) {
    if (!ontoSinceRegistered) { ontoSinceRegistered = true; try { recordLinks?.registerSinceSettled?.(ontoSinceSettled); } catch { /* the draw still checks */ } }
    const card = stage.closest?.('.egd-ontology-card');
    if (!card || !ontoSinceActive(stage)) return;
    ontoSinceWatch(card, stage);
    ontoSinceCheck(card, stage, graph, getOntologyModel(graph), preSampledShown);
  }
  // Round p (Main, real window 16:56): an IntersectionObserver on the card reported nothing in this window (not even its first entry), so the
  // Desk tells the window when its camera has settled and every drawn Ontology window is checked then (same check, same seen moment).
  // The window may have been drawn before the capability arrived (its draw then did nothing else), so the stage is found from the card, and the
  // settle check is handed to the Desk at the first draw whatever the capability (the Desk runs it only with the capability on).
  function ontoSinceSettled(doc) {
    for (const card of doc?.querySelectorAll?.('.egd-ontology-card') || []) {
      const stage = card.querySelector?.('.egd-ontology-stage');
      if (!stage || !card.isConnected || !card._ontologyGraph || !ontoSinceActive(stage)) continue;
      try { ontoSinceCheck(card, stage, card._ontologyGraph, getOntologyModel(card._ontologyGraph)); } catch { /* display only */ }
    }
  }
  let ontoSinceRegistered = false;
  // EGD-DESIGN-V9-ONTOSINCE-JS-END
  // EGD-DESIGN-V9-ONTOMAPV2-JS-BEGIN (flag EGDESK_ONTOLOGY_MAP_V2, default off): power-user world debug view.
  // Runs only when the bridge marks the graph with mapV2: true. All user-facing text comes from mapV2.ONTOLOGY_MAP_V2_TEXT.
  function ensureMapV2State(localState) {
    if (!localState._mapV2) {
      Object.defineProperty(localState, '_mapV2', {
        enumerable: false, writable: true, configurable: true,
        value: {
          roomId: 'all',
          subjectId: null,
          selectedKey: null,
          searchQuery: '',
          searchComposing: false,
          logsOpen: false,
          reloading: false,
          reloadingGraph: null,
          scrollToLogs: false,
          resetWorldScroll: false,
          lastAutoReloadAt: 0,
          viewMode: 'graph',
          prevNonTimelineViewMode: 'graph',
          graphCamera: { x: 0, y: 0, zoom: 1 },
          graphSelectedNodeId: null,
          graphCardOpen: false,
          graphNodeOffsets: Object.create(null),
          graphLastCenteredQuery: '',
          graphResourceGen: 0,
          graphResourceLoadedFor: null,
          graphResourceLoading: false,
          humanFilter: 'all',
          humanSliceFilter: 'all',
          humanHideSuperseded: false,
          humanLogsOpen: false,
          humanMoreOpen: false,
          forbidConfirmKey: null,
          actionBusyKey: null,
          actionNote: null,
          bannerNote: null,
        },
      });
    }
    if (!localState._mapV2.graphCamera || typeof localState._mapV2.graphCamera !== 'object') {
      localState._mapV2.graphCamera = { x: 0, y: 0, zoom: 1 };
    }
    if (!localState._mapV2.graphNodeOffsets || typeof localState._mapV2.graphNodeOffsets !== 'object') {
      localState._mapV2.graphNodeOffsets = Object.create(null);
    }
    return localState._mapV2;
  }
  function bindMapV2AutoReload(card, v2, stage) {
    if (!card || card._mapV2RefreshBound) return;
    card._mapV2RefreshBound = true;
    const triggerAutoReload = () => {
      if (stage?.inert) return;
      if (card._ontologyGraph?.mapV2 !== true || card._ontologyReloading || v2.reloading || typeof card._ontologyReload !== 'function') return;
      const now = Date.now();
      if (now - v2.lastAutoReloadAt < 1500) return;
      v2.lastAutoReloadAt = now;
      void card._ontologyReload();
    };
    // Reloading between pointerdown and click replaces the button before it can hand off the draft.
    const deferTalkReload = ev => {
      const button = ev?.target?.closest?.('[data-testid="ontology-loop-forbid-talk"], [data-testid="ontology-loop-correct-talk"]');
      if (!button) return false;
      button.addEventListener('click', triggerAutoReload, { once: true });
      return true;
    };
    // A press can move focus from the composer to the map stage.
    const pointerRoot = card.ownerDocument || card;
    let pressing = false;
    let waiting = null;
    const endPress = () => {
      if (!pressing) return;
      pressing = false;
      pointerRoot.removeEventListener('pointerup', endPress, true);
      pointerRoot.removeEventListener('pointercancel', endPress, true);
    };
    // A click, a drag and the second click of a pair end on the map they began on. The memory is read again after them.
    const reloadAfterPress = until => {
      clearTimeout(waiting);
      waiting = setTimeout(() => {
        if (Date.now() < until && (pressing || card._ontologyState?._mapV2?._graphPendingClick)) return reloadAfterPress(until);
        endPress();
        triggerAutoReload();
      }, 60);
    };
    const onCardPointerDown = (ev) => {
      endPress();
      if (ev?.target?.closest?.('.egd-ontology-sources')) return;
      if (card.classList?.contains?.('egd-entity-active')) return;
      if (ev?.target?.closest?.('.egd-ontology-mapv2-refresh-btn, .egd-ontology-human-more-wrap')) return;
      const talk = deferTalkReload(ev);
      if (talk || (!ev?.button && ev?.target?.closest?.('.egd-ontology-stage') && !/^(INPUT|TEXTAREA)$/.test(ev.target.tagName))) {
        pressing = true;
        pointerRoot.addEventListener('pointerup', endPress, true);
        pointerRoot.addEventListener('pointercancel', endPress, true);
        if (!talk) reloadAfterPress(Date.now() + 10_000);
        return;
      }
      triggerAutoReload();
    };
    const onCardFocusIn = (ev) => {
      if (pressing) return;
      if (ev?.target?.closest?.('.egd-ontology-sources')) return;
      if (ev?.target?.closest?.('.egd-ontology-human-more-wrap')) return;
      if (card.classList?.contains?.('egd-entity-active') && !ev?.relatedTarget) return;
      if (ev?.relatedTarget && card.contains?.(ev.relatedTarget)) return;
      if (deferTalkReload(ev)) return;
      triggerAutoReload();
    };
    const onWindowFocus = () => {
      if (card.isConnected === false) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      triggerAutoReload();
    };
    card.addEventListener?.('pointerdown', onCardPointerDown, { capture: true });
    card.addEventListener?.('focusin', onCardFocusIn);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', onWindowFocus);
    }
    card._mapV2Cleanup = () => {
      endPress();
      clearTimeout(waiting);
      card.removeEventListener?.('pointerdown', onCardPointerDown, { capture: true });
      card.removeEventListener?.('focusin', onCardFocusIn);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', onWindowFocus);
      }
    };
  }
  // EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN (W7; flag EGDESK_ONTOLOGY_WORLD_LOOP, default off):
  // Enhances the W2 human memory card with fact-level as-of/source (including deleted-source notice),
  // conflict & human-decision-protection comparison, 2+ hop correction history, used-memory jump
  // highlight, and talk-based correction/forbid composer handoff (zero edit forms). All copy lives
  // in EGDeskOntologyMapV2.ONTOLOGY_WORLD_LOOP_COPY.
  function worldLoopEnabled(mapV2) {
    return recordLinks?.worldLoopOn?.() === true
      && typeof mapV2?.buildOntologyWorldLoopModel === 'function'
      && Boolean(mapV2?.ONTOLOGY_WORLD_LOOP_COPY);
  }
  function worldLoopConsumeFocus(localState, v2) {
    const focus = localState?.pendingWorldLoopFocus && typeof localState.pendingWorldLoopFocus === 'object'
      ? localState.pendingWorldLoopFocus
      : null;
    if (!focus) return { pendingFactIds: null, pendingSnapshotIds: null, pendingUsedItems: null, hasFocus: false };
    localState.pendingWorldLoopFocus = null;
    v2.debugMode = false;
    const pendingFactIds = Array.isArray(focus.factIds) && focus.factIds.length ? focus.factIds.slice() : null;
    const pendingSnapshotIds = Array.isArray(focus.snapshotIds) && focus.snapshotIds.length ? focus.snapshotIds.slice() : null;
    const pendingUsedItems = Array.isArray(focus.usedItems) && focus.usedItems.length ? focus.usedItems.slice() : null;
    return { pendingFactIds, pendingSnapshotIds, pendingUsedItems, hasFocus: Boolean(pendingFactIds || pendingSnapshotIds || pendingUsedItems) };
  }
  function worldLoopScrollInside(container, target) {
    if (!container || !target || typeof container.getBoundingClientRect !== 'function' || typeof target.getBoundingClientRect !== 'function') return;
    try {
      const cRect = container.getBoundingClientRect();
      const tRect = target.getBoundingClientRect();
      if (!(cRect?.height > 0) || !(tRect?.height > 0)) return;
      const scale = container.clientHeight > 0 && cRect.height > 0 ? cRect.height / container.clientHeight : 1;
      const safeScale = Number.isFinite(scale) && scale > 0.05 ? scale : 1;
      if (tRect.top < cRect.top) {
        container.scrollTop = Math.max(0, (Number(container.scrollTop) || 0) + (tRect.top - cRect.top) / safeScale - 12);
      } else if (tRect.bottom > cRect.bottom) {
        container.scrollTop = Math.max(0, (Number(container.scrollTop) || 0) + (tRect.bottom - cRect.bottom) / safeScale + 12);
      }
    } catch { /* display only */ }
  }
  function worldLoopUsedListNode(v2, mapV2, H, onPick, onClose) {
    const list = Array.isArray(v2.worldLoopUsedMemories) ? v2.worldLoopUsedMemories : [];
    if (list.length <= 1) return null;
    const C = mapV2.ONTOLOGY_WORLD_LOOP_COPY;
    return el('div', {
      class: 'egd-ontology-loop-used-list',
      data: { testid: 'ontology-loop-used-list', count: String(list.length) },
    },
      el('div', { class: 'egd-ontology-loop-used-head' },
        el('span', { class: 'egd-ontology-loop-used-title' }, C.usedMemoryLine(C.usedMemoryCount(list.length))),
        el('button', {
          type: 'button',
          class: 'egd-ontology-human-prov-close',
          'aria-label': H.closeProvenance,
          data: { testid: 'ontology-loop-used-close' },
          onclick: (ev) => { ev?.stopPropagation?.(); onClose(); },
        }, '\u00D7'),
      ),
      el('div', { class: 'egd-ontology-loop-used-items' },
        ...list.map((item) => {
          const active = Boolean(item.itemKey && v2.humanSelectedKey === item.itemKey && (!item.subjectId || v2.humanSubjectId === item.subjectId));
          const tip = item.subjectLabel && !item.label.includes(item.subjectLabel)
            ? `${item.subjectLabel} \u00B7 ${item.label}`
            : item.label;
          if (!item.selectable) {
            return el('span', {
              class: 'egd-ontology-loop-used-chip egd-ontology-loop-used-chip-static',
              title: tip,
              data: { testid: 'ontology-loop-used-item', selectable: 'false' },
            }, item.label);
          }
          return el('button', {
            type: 'button',
            class: `egd-ontology-loop-used-chip${active ? ' egd-ontology-loop-used-chip-active' : ''}`,
            title: tip,
            'aria-pressed': active ? 'true' : 'false',
            data: { testid: 'ontology-loop-used-item', selectable: 'true', itemKey: item.itemKey || '', subjectId: item.subjectId || '' },
            onclick: (ev) => { ev?.stopPropagation?.(); onPick(item); },
          }, item.label);
        }),
      ),
    );
  }
  function worldLoopClearHighlight(stage, v2) {
    v2.composeMissingKey = null;
    v2.worldLoopHighlightKey = null;
    v2.worldLoopHighlightedKeys = null;
    try {
      for (const node of stage.querySelectorAll?.('.egd-ontology-loop-highlight') || []) {
        node.classList?.remove?.('egd-ontology-loop-highlight');
        if (node.dataset) delete node.dataset.worldLoopHighlight;
      }
    } catch { /* display only */ }
  }
  function resolveVpcChipDoc(stageEl) {
    if (stageEl?.ownerDocument && typeof stageEl.ownerDocument.createElement === 'function') return stageEl.ownerDocument;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') return document;
    return { createElement: (tag) => el(tag, {}) };
  }
  function worldLoopEntryExtra(entry, v2, stage = null) {
    const highlighted = Boolean(entry.highlighted || (v2.worldLoopHighlightedKeys?.has?.(entry.itemKey)));
    const vpcProv = entry?.provenance?.vpcProvenance && typeof entry.provenance.vpcProvenance === 'object'
      ? entry.provenance.vpcProvenance
      : null;
    const cls = [
      entry.humanProtected ? 'egd-ontology-loop-protected' : '',
      entry.conflictKind === 'contradicts' || entry.conflictKind === 'protected_conflict' ? 'egd-ontology-loop-conflict' : '',
      highlighted ? 'egd-ontology-loop-highlight' : '',
    ].filter(Boolean).join(' ');
    const data = {
      ...(entry.factId ? { factId: entry.factId } : {}),
      ...(entry.humanProtected ? { humanProtected: 'true' } : {}),
      ...(entry.conflictKind ? { conflictKind: entry.conflictKind } : {}),
      ...(entry.sourceDeleted ? { sourceDeleted: 'true' } : {}),
      ...(vpcProv?.originHost ? { vpcOriginHost: vpcProv.originHost } : {}),
      ...(vpcProv?.status ? { vpcProvenanceStatus: vpcProv.status } : {}),
      ...(highlighted ? { worldLoopHighlight: 'true' } : {}),
    };
    const nodes = [];
    if (entry.humanProtected && entry.protectedLabel) {
      nodes.push(el('span', {
        class: 'egd-ontology-loop-badge egd-ontology-loop-badge-protected egd-ontology-human-owner-badge',
        title: entry.protectedLabel,
        data: { testid: 'ontology-loop-human-protected', owner: 'person' },
      }, entry.ownerLabel || entry.protectedLabel));
    }
    if (entry.conflictCandidateBadge && (entry.conflictKind === 'contradicts' || entry.conflictKind === 'protected_conflict')) {
      nodes.push(el('span', {
        class: 'egd-ontology-loop-badge egd-ontology-loop-conflict-candidate',
        data: {
          testid: 'ontology-loop-conflict-candidate',
          index: String(entry.conflictCandidateIndex || 1),
          total: String(entry.conflictCandidateTotal || 2),
        },
      }, entry.conflictCandidateBadge));
    }
    if (entry.conflictLabel && entry.conflictKind && entry.conflictKind !== 'superseded') {
      nodes.push(el('span', {
        class: 'egd-ontology-loop-conflict-note',
        data: { testid: 'ontology-loop-conflict-note', conflictKind: entry.conflictKind },
      }, entry.conflictLabel));
    }
    if (entry.asOfLine) {
      nodes.push(el('span', {
        class: 'egd-ontology-loop-asof',
        data: { testid: 'ontology-loop-fact-asof', ...(entry.sourceDeleted ? { sourceDeleted: 'true' } : {}) },
      }, entry.asOfLine));
    }
    if (vpcProv) {
      const chipDoc = resolveVpcChipDoc(stage);
      const vpcChip = renderVpcProvenanceChip(chipDoc, vpcProv, {
        asSpan: true,
        onOpenSource: typeof recordLinks?.openVpcSource === 'function' ? recordLinks.openVpcSource : null,
      });
      if (vpcChip) nodes.push(vpcChip);
      const candBadge = renderVpcCandidateBadge(chipDoc, vpcProv);
      if (candBadge) nodes.push(candBadge);
    }
    return { cls: cls ? ` ${cls}` : '', data, nodes };
  }
  function worldLoopProvenanceExtras(selected, mapV2, v2, topicLabel, updateProvenancePane, talkRefs = null, directCtx = null) {
    const C = mapV2.ONTOLOGY_WORLD_LOOP_COPY;
    const A = mapV2.ONTOLOGY_AGENCY_TEXT || C;
    const prov = selected?.provenance || {};
    const out = [];
    const metaParts = [];
    if (selected.humanProtected && selected.protectedLabel) {
      metaParts.push(el('span', {
        class: 'egd-ontology-loop-badge egd-ontology-loop-badge-protected egd-ontology-human-owner-badge',
        title: selected.protectedLabel,
        data: { testid: 'ontology-loop-prov-protected', owner: 'person' },
      }, selected.ownerLabel || selected.protectedLabel));
    }
    if (selected.conflictCandidateBadge && (selected.conflictKind === 'contradicts' || selected.conflictKind === 'protected_conflict')) {
      metaParts.push(el('span', {
        class: 'egd-ontology-loop-badge egd-ontology-loop-conflict-candidate',
        data: {
          testid: 'ontology-loop-prov-conflict-candidate',
          index: String(selected.conflictCandidateIndex || 1),
          total: String(selected.conflictCandidateTotal || 2),
        },
      }, selected.conflictCandidateBadge));
    }
    if (selected.sourceDeleted && prov?.vpcProvenance?.status !== 'purged') {
      metaParts.push(el('span', {
        class: 'egd-ontology-loop-source-deleted',
        data: { testid: 'ontology-loop-source-deleted' },
      }, C.sourceDeleted));
    }
    if (metaParts.length) out.push(el('div', { class: 'egd-ontology-loop-prov-meta' }, ...metaParts));
    const canInspectPeer = typeof directCtx?.onSelectItem === 'function';
    if (Array.isArray(selected.conflictPeers) && selected.conflictPeers.length) {
      out.push(el('div', { class: 'egd-ontology-loop-prov-conflicts', data: { testid: 'ontology-loop-prov-conflicts' } },
        ...(A.conflictPeersHeading ? [el('div', { class: 'egd-ontology-loop-prov-section-label' }, A.conflictPeersHeading)] : []),
        ...selected.conflictPeers.map((peer) => {
          const clickable = Boolean(canInspectPeer && peer.itemKey);
          return el(clickable ? 'button' : 'div', {
            ...(clickable ? { type: 'button', title: A.peerInspectHint, onclick: (ev) => { ev?.stopPropagation?.(); directCtx.onSelectItem(peer.itemKey, ev); } } : {}),
            class: 'egd-ontology-loop-prov-conflict-row',
            data: { testid: 'ontology-loop-prov-conflict', ...(peer.itemKey ? { itemKey: peer.itemKey } : {}), ...(peer.humanProtected ? { humanProtected: 'true' } : {}) },
          },
          ...(peer.candidateBadge ? [el('span', { class: 'egd-ontology-loop-badge egd-ontology-loop-conflict-candidate', data: { testid: 'ontology-loop-prov-peer-candidate' } }, peer.candidateBadge)] : []),
          el('span', { class: 'egd-ontology-loop-prov-conflict-title' }, peer.title),
          ...(peer.asOfLine ? [el('span', { class: 'egd-ontology-loop-prov-conflict-asof' }, peer.asOfLine)] : []),
          );
        }),
      ));
    }
    const canDirectResolve = Boolean(
      directCtx?.canMutate === true
      && selected.factId
      && (selected.conflictKind === 'contradicts' || selected.conflictKind === 'protected_conflict')
      && Array.isArray(selected.conflictPeers)
      && selected.conflictPeers.length > 0
      && typeof directCtx?.onResolveConflict === 'function',
    );
    if (canDirectResolve) {
      const resolveBusy = v2.actionBusyKey === `resolve:${selected.factId}`;
      out.push(el('div', { class: 'egd-ontology-loop-resolve-row' },
        el('button', {
          type: 'button',
          class: 'egd-ontology-loop-resolve-btn',
          data: { testid: 'ontology-loop-resolve-keep', factId: selected.factId },
          ...(resolveBusy ? { disabled: true } : {}),
          onclick: (ev) => {
            ev?.stopPropagation?.();
            directCtx.onResolveConflict(selected.factId, selected.conflictPeers.map((p) => p.id), 'resolve');
          },
        }, resolveBusy ? A.resolvingConflict : A.resolveKeepThis),
      ));
    } else if (
      directCtx?.canMutate === true
      && selected.superseded === true
      && !selected.putAway // nothing took its place; the memory tab brings it back
      && selected.factId
      && typeof directCtx?.onResolveConflict === 'function'
    ) {
      const restoreBusy = v2.actionBusyKey === `resolve:${selected.factId}`;
      out.push(el('div', { class: 'egd-ontology-loop-resolve-row' },
        el('button', {
          type: 'button',
          class: 'egd-ontology-loop-restore-btn',
          data: { testid: 'ontology-loop-restore-old', factId: selected.factId },
          ...(restoreBusy ? { disabled: true } : {}),
          onclick: (ev) => {
            ev?.stopPropagation?.();
            directCtx.onResolveConflict(selected.factId, null, 'restore');
          },
        }, restoreBusy ? A.restoringOldValue : A.restoreOldValue),
      ));
    }
    if (Array.isArray(selected.olderVersions) && selected.olderVersions.length) {
      out.push(el('div', { class: 'egd-ontology-loop-prov-history', data: { testid: 'ontology-loop-prov-history' } },
        ...(A.olderVersionsHeading ? [el('div', { class: 'egd-ontology-loop-prov-section-label' }, A.olderVersionsHeading)] : []),
        ...selected.olderVersions.map((old) => {
          const clickable = Boolean(canInspectPeer && old.itemKey);
          const stepText = typeof A.olderStepLabel === 'function' ? A.olderStepLabel(old.depth || 1) : '';
          return el(clickable ? 'button' : 'div', {
            ...(clickable ? { type: 'button', title: A.peerInspectHint, onclick: (ev) => { ev?.stopPropagation?.(); directCtx.onSelectItem(old.itemKey, ev); } } : {}),
            class: 'egd-ontology-loop-prov-history-row',
            data: { testid: 'ontology-loop-prov-history-item', depth: String(old.depth || 1), ...(old.itemKey ? { itemKey: old.itemKey } : {}) },
          },
          ...(stepText ? [el('span', { class: 'egd-ontology-loop-prov-step' }, stepText)] : []),
          el('span', { class: 'egd-ontology-loop-prov-history-title' }, old.title),
          ...(old.asOfLine ? [el('span', { class: 'egd-ontology-loop-prov-history-asof' }, old.asOfLine)] : []),
          );
        }),
      ));
    }
    const talk = selected.talkActions || null;
    const actionButtons = [];
    if (directCtx?.canMutate === true && selected.factId && selected.superseded !== true && typeof directCtx?.onEditDirect === 'function' && A.editDirect) {
      const editDirectBtn = el('button', {
        type: 'button',
        class: 'egd-ontology-loop-talk-btn egd-ontology-loop-edit-btn',
        data: { testid: 'ontology-loop-edit-fact', factId: selected.factId },
        onclick: (ev) => { ev?.stopPropagation?.(); directCtx.onEditDirect(selected, ev?.currentTarget || editDirectBtn); },
      }, A.editDirect);
      if (talkRefs && typeof talkRefs === 'object') talkRefs.editDirectBtn = editDirectBtn;
      actionButtons.push(editDirectBtn);
    }
    if (talk && typeof recordLinks?.composeMemoryTalk === 'function') {
      const triggerTalk = (action, promptText, ev) => {
        ev?.stopPropagation?.();
        let ok = false;
        try {
          ok = recordLinks.composeMemoryTalk({
            action,
            promptText,
            conversationId: prov.conversationId || null,
            answerId: prov.answerId || null,
            topicLabel: topicLabel || '',
            factTitle: selected.title || '',
            itemKey: selected.itemKey || '',
          }) === true;
        } catch { ok = false; }
        v2.composeMissingKey = ok ? null : selected.itemKey;
        updateProvenancePane({ restoreFocus: ok ? null : (action === 'forbid' ? 'forbid-talk' : 'correct-talk') });
      };
      const correctBtn = el('button', {
        type: 'button',
        class: 'egd-ontology-loop-talk-btn',
        data: { testid: 'ontology-loop-correct-talk', itemKey: selected.itemKey || '' },
        onclick: (ev) => triggerTalk('correct', talk.correct.promptText, ev),
      }, C.correctByTalk);
      const forbidBtn = el('button', {
        type: 'button',
        class: 'egd-ontology-loop-talk-btn egd-ontology-loop-forbid-btn',
        data: { testid: 'ontology-loop-forbid-talk', itemKey: selected.itemKey || '' },
        onclick: (ev) => triggerTalk('forbid', talk.forbid.promptText, ev),
      }, C.forbidByTalk);
      if (talkRefs && typeof talkRefs === 'object') {
        talkRefs.correctBtn = correctBtn;
        talkRefs.forbidBtn = forbidBtn;
      }
      actionButtons.push(correctBtn, forbidBtn);
    }
    if (directCtx?.canMutate === true && selected.factId && typeof directCtx?.onForbidDirect === 'function') {
      const forbidBusy = v2.actionBusyKey === `forbid:${selected.factId}`;
      if (v2.forbidConfirmKey === selected.itemKey) {
        const confirmBtn = el('button', {
          type: 'button',
          class: 'egd-ontology-loop-talk-btn egd-ontology-loop-forbid-btn',
          data: { testid: 'ontology-loop-forbid-direct-confirm', factId: selected.factId },
          ...(forbidBusy ? { disabled: true } : {}),
          onclick: (ev) => { ev?.stopPropagation?.(); directCtx.onForbidDirect(selected.factId); },
        }, forbidBusy ? A.forbidding : A.forbidConfirm);
        if (talkRefs && typeof talkRefs === 'object') talkRefs.forbidDirectConfirmBtn = confirmBtn;
        actionButtons.push(
          confirmBtn,
          el('button', {
            type: 'button',
            class: 'egd-ontology-loop-talk-btn',
            data: { testid: 'ontology-loop-forbid-direct-cancel' },
            onclick: (ev) => { ev?.stopPropagation?.(); v2.forbidConfirmKey = null; updateProvenancePane({ restoreFocus: 'forbid-direct' }); },
          }, A.forbidCancel),
        );
      } else {
        const directBtn = el('button', {
          type: 'button',
          class: 'egd-ontology-loop-talk-btn egd-ontology-loop-forbid-btn',
          data: { testid: 'ontology-loop-forbid-direct', factId: selected.factId },
          onclick: (ev) => { ev?.stopPropagation?.(); v2.forbidConfirmKey = selected.itemKey; updateProvenancePane({ restoreFocus: 'forbid-direct-confirm' }); },
        }, A.forbidDirect);
        if (talkRefs && typeof talkRefs === 'object') talkRefs.forbidDirectBtn = directBtn;
        actionButtons.push(directBtn);
      }
    }
    if (actionButtons.length) {
      out.push(el('div', { class: 'egd-ontology-loop-talk-actions', data: { testid: 'ontology-loop-talk-actions' } },
        ...actionButtons,
        ...(v2.composeMissingKey === selected.itemKey
          ? [el('span', { class: 'egd-ontology-human-prov-missing', role: 'status', data: { testid: 'ontology-loop-compose-missing' } }, C.composerUnavailable)]
          : []),
      ));
    }
    if (v2.actionNote && (v2.actionNote.key === selected.itemKey || v2.actionNote.key === selected.factId)) {
      out.push(el('div', {
        class: 'egd-ontology-human-action-status',
        role: 'status',
        data: { testid: 'ontology-human-action-status', tone: v2.actionNote.tone || 'info' },
      }, v2.actionNote.text));
    }
    return out;
  }
  // EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END
  function visualGraphCurvePath(a, b, bend = 0) {
    const x1 = Number.isFinite(Number(a?.x)) ? Number(a.x) : 0;
    const y1 = Number.isFinite(Number(a?.y)) ? Number(a.y) : 0;
    const x2 = Number.isFinite(Number(b?.x)) ? Number(b.x) : 0;
    const y2 = Number.isFinite(Number(b?.y)) ? Number(b.y) : 0;
    const safeBend = Number.isFinite(Number(bend)) ? Number(bend) : 0;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    if (!safeBend) return `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const cx = mx + nx * safeBend;
    const cy = my + ny * safeBend;
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }
  function clampVisualGraphZoom(zoom, metrics) {
    const minZ = Number.isFinite(metrics?.zoomMin) ? metrics.zoomMin : 0.45;
    const maxZ = Number.isFinite(metrics?.zoomMax) ? metrics.zoomMax : 2.6;
    const val = Number.isFinite(zoom) ? zoom : 1;
    return Math.max(minZ, Math.min(maxZ, val));
  }
  function visualGraphCameraTransform(cam, width, height, originX = 0, originY = 0, metrics = null) {
    const x = Number.isFinite(cam?.x) ? cam.x : 0;
    const y = Number.isFinite(cam?.y) ? cam.y : 0;
    const w = Number.isFinite(Number(width)) ? Number(width) : 0;
    const h = Number.isFinite(Number(height)) ? Number(height) : 0;
    const zoom = clampVisualGraphZoom(cam?.zoom, metrics);
    const ox = Number.isFinite(originX) ? originX : 0;
    const oy = Number.isFinite(originY) ? originY : 0;
    const cx = ox + w / 2;
    const cy = oy + h / 2;
    return `translate(${x.toFixed(1)} ${y.toFixed(1)}) translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${zoom.toFixed(3)}) translate(${(-cx).toFixed(1)} ${(-cy).toFixed(1)})`;
  }
  // One line and one dot for everything on the map. What something is shows in where it lies, how
  // large it is and what it is joined to; colour only says what is chosen, dashes what nobody recorded.
  const GRAPH_LINE = 'var(--egdv-onto-graph-line, var(--egd-on-surface-variant, currentColor))';
  const GRAPH_KEPT = 'var(--egdv-onto-graph-kept, var(--egd-primary, currentColor))';
  const GRAPH_REST = 'var(--egdv-onto-graph-rest, 0.72)';
  function visualGraphEdgeStyle(edge, isHl, searchActive) {
    return {
      stroke: GRAPH_LINE,
      dashArray: edge.kind === 'duplicate' ? '5 4' : null,
      strokeWidth: isHl ? '2.2' : '1.45',
      strokeOpacity: isHl ? '1' : (searchActive ? '0.3' : '0.8'),
    };
  }
  function extractResourceGraphPayload(rawRes) {
    if (!rawRes || typeof rawRes !== 'object') return null;
    if (Array.isArray(rawRes.nodes)) return rawRes;
    return Array.isArray(rawRes.graph?.nodes) ? rawRes.graph : null;
  }

  function hasResourceGraphProjection(graph) {
    // A versioned graph can be a successful base-only reply when sampling
    // failed. Only projected nodes prove a live sample, even without quotas.
    // Direct loaders also accept unversioned resource node collections.
    return graph.nodes.some((node) => node && typeof node === 'object' && (
      node.ephemeralResourceProjection === true
      || (graph.schemaVersion == null && node.ephemeralResourceProjection !== false && (
        node.type === 'resource'
        || String(node.id || '').startsWith('resource-machine-')
        || String(node.id || '').startsWith('resource-quota-')
      ))
    ));
  }

  function buildResourceTimelineModelForGraph(mapV2, graph, v2) {
    if (typeof mapV2?.buildResourceTimelineModel !== 'function') return null;
    return mapV2.buildResourceTimelineModel(graph, {
      resourceGraph: v2.resourceTimelineGraph || null,
      resolveRoomName: typeof recordLinks?.roomNameFor === 'function' ? (cid) => recordLinks.roomNameFor(cid) : null,
      offline: v2.resourceTimelineOffline === true,
    });
  }

  // With EGDESK_DESK_AUTHORING_PLUS on (default off) a summary is handed over as what it is made from, the view and the graph of this same moment,
  // and becomes widget cards. `legacyBrief` still makes the older one, for when there is too little for the cards.
  function ontologyBriefRequest(native, legacyBrief) {
    const openNative = deps?.state?.deskAuthoringPlusUi === true && typeof onOpenVisualBrief?.openNativeOntologyBrief === 'function'
      ? onOpenVisualBrief.openNativeOntologyBrief : null;
    return openNative ? { build: () => ({ ...native, legacyBrief }), open: openNative } : { build: legacyBrief, open: null };
  }
  function launchResourceTimelineVisualBrief({ mapV2, graph, v2, rtModel = null, openResourceBriefHandler, openBriefHandler }) {
    if (typeof mapV2?.buildResourceTimelineVisualBrief !== 'function') return;
    const model = rtModel || buildResourceTimelineModelForGraph(mapV2, graph, v2);
    if (!model) return;
    const payload = mapV2.buildResourceTimelineVisualBrief(model, { graph });
    if (!payload) return;
    if (openResourceBriefHandler) openResourceBriefHandler(payload, model);
    else if (openBriefHandler) openBriefHandler(payload);
  }

  // The previous map can remain visible during reload or on failure. It is
  // not authority to recreate links or promote a subject into a new frame.
  const frameGraphByState = new WeakMap();
  const productLinksByButton = new WeakMap();
  function graphFrameEdges(mapV2, graph, subjects) {
    // Display edges are undirected aggregates. Accept only direct source
    // relations, never inferred duplicates or facts attributed to an owner.
    const excluded = new Set(['supersedes', 'contradicts', 'discussed_at', 'duplicate']);
    const edges = mapV2.filterProhibitedGraph?.(graph)?.edges || [];
    return edges.filter(e => subjects.has(e.source) && subjects.has(e.target) && e.source !== e.target
      && ![e.relation, e.kind, e.type].some(v => excluded.has(String(v || '').trim().toLowerCase())))
      .map(({ source, target, relation, kind, label, relationLabel }) => ({
        source, target,
        relation: typeof relation === 'string' ? relation : '',
        // The existing mapper reads kind first. Do not let a generic record
        // kind (e.g. observation) hide an explicit directional relation.
        kind: typeof relation === 'string' && relation.trim() ? '' : (typeof kind === 'string' ? kind : ''),
        label: typeof (label || relationLabel) === 'string' ? (label || relationLabel).slice(0, 40) : '',
      }));
  }

  function invalidateGraphFrames(card, v2) {
    cancelGraphPendingClick(v2);
    if (v2) v2._lastGraphPromoteNodeId = null;
    frameGraphByState.delete(card._ontologyState);
    for (const testid of ['ontology-promote-frame', 'ontology-graph-promote-frame']) {
      const action = card.querySelector?.('[data-testid="' + testid + '"]');
      if (action) action.disabled = true;
    }
    recordLinks?.syncGraphFrameLinks?.([]);
  }

  function triggerPromoteFrameForSubject({ hvm, graph, subjectId, mapV2, targets, promoteFrameHandler, visualGraph, localState, jump = false }) {
    // Both the list action and the graph action can outlive the response
    // that created their DOM. Check before collecting any cards or summaries.
    if (recordLinks?.humanMapOn?.() !== true || frameGraphByState.get(localState) !== graph) return;
    const promoteHvm = (!subjectId || hvm?.focusedTopic?.id === subjectId)
      ? hvm
      : (typeof mapV2?.buildOntologyHumanModel === 'function'
        ? mapV2.buildOntologyHumanModel(graph, { subjectId })
        : hvm);
    const doc = targets.find((t) => t?.ownerDocument)?.ownerDocument || null;
    const detail = buildPromoteFrameDetail(promoteHvm, { mapV2, doc });
    if (!detail || detail.subjectId !== subjectId) return;
    if (visualGraph) {
      const subjects = new Set(visualGraph.nodes.filter(n => n.kind === 'subject' && !n.isLiveResource).map(n => n.subjectId));
      if (!subjects.has(detail.subjectId)) return;
      detail.graphJump = jump;
      detail.subjectEdges = graphFrameEdges(mapV2, graph, subjects)
        .filter(e => e.source === subjectId || e.target === subjectId);
    }
    dispatchPromoteFrameEvent(detail, targets.filter(Boolean), promoteFrameHandler);
  }

  function createMergeSubjectButton({
    stage,
    localState,
    v2,
    mapV2,
    humanRerender,
    targetId,
    focusSubjectId,
    targetLabel,
    sourceId,
    sourceLabel,
    className,
    testid,
  }) {
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || {};
    const mergeBusyKey = `merge:${targetId}:${sourceId}`;
    const isMerging = v2.actionBusyKey === mergeBusyKey;
    return el('button', {
      type: 'button',
      class: className,
      data: { testid, targetId, sourceId },
      ...(v2.actionBusyKey ? { disabled: true } : {}),
      onclick: (ev) => {
        ev?.stopPropagation?.();
        void mergeSubjectAction(stage, localState, {
          targetId,
          focusSubjectId,
          targetLabel,
          sourceId,
          sourceLabel,
        }, humanRerender, mapV2);
      },
    }, isMerging ? (A.merging || A.mergeAction) : A.mergeAction);
  }

  function exitResourceTimelineToMode(v2, nextMode, { cancelGraphEnrich = null, updatePrevMode = true } = {}) {
    if (nextMode !== 'graph' && typeof cancelGraphEnrich === 'function') {
      cancelGraphEnrich();
    }
    v2.humanResourceTimeline = false;
    v2.viewMode = nextMode;
    if (updatePrevMode) v2.prevNonTimelineViewMode = nextMode;
    v2.resourceTimelineGen = (v2.resourceTimelineGen || 0) + 1;
    v2.resourceTimelineLoading = false;
  }

  const CODE_LINK_RELATIONS = Object.freeze([
    'implemented_in',
    'documented_in',
    'tested_by',
    'configured_in',
    'affects',
    'verified_by',
    'refers_to',
  ]);
  const CODE_LINK_RELATION_SET = new Set(CODE_LINK_RELATIONS);
  const CODE_LINK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  const CODE_LINK_CTRL_RE = /[\u0000-\u001f\u007f]/g;
  const LIST_RELATED_DEFAULT_LIMIT = 18;

  const codeLinksEnabledFor = (graph) => Boolean(
    typeof deps?.fetchCodeLinks === 'function'
    || typeof recordLinks?.fetchCodeLinks === 'function'
    || recordLinks?.codeLinksOn?.() === true
    || graph?.codeLinks === true,
  );

  function cleanCodeLinkText(raw, maxLen = 240) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.replace(CODE_LINK_CTRL_RE, '').trim();
    if (!cleaned) return '';
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}\u2026` : cleaned;
  }

  function normalizeCodeLinkRow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = cleanCodeLinkText(raw.id, 128);
    const sourcePath = raw.filePath ?? raw.file_path;
    if (raw.id !== id || !CODE_LINK_ID_RE.test(id) || id.includes('..') || !isCodeRelativePath(sourcePath)) return null;
    const filePath = sourcePath;
    const symbolName = cleanCodeLinkText(raw.symbolName ?? raw.symbol_name, 160) || null;
    const rawRel = cleanCodeLinkText(raw.relation, 64);
    const relation = CODE_LINK_RELATION_SET.has(rawRel) ? rawRel : 'refers_to';
    const rawStatus = cleanCodeLinkText(raw.status, 32).toLowerCase();
    const status = rawStatus === 'stale' ? 'stale' : 'active';
    const rawConf = cleanCodeLinkText(raw.confirmation, 32).toLowerCase();
    const confirmation = rawConf === 'confirmed' ? 'confirmed' : 'proposed';
    const staleReason = cleanCodeLinkText(raw.staleReason ?? raw.stale_reason, 200) || null;
    const evidence = typeof raw.basis === 'string' && raw.basis.length <= 1000 ? raw.basis.trim() : '';
    // A malformed chat reference must never fall back to displaying the saved quote.
    const basis = evidence.startsWith('chat:') ? evidence.split(/\s/, 1)[0] : evidence;
    const commitSha = typeof raw.commitSha === 'string' && /^[a-f0-9]{7,64}$/i.test(raw.commitSha) ? raw.commitSha : '';
    const updatedAt = cleanCodeLinkText(raw.updatedAt, 64);
    const declaredBy = cleanCodeLinkText(raw.declaredBy, 128);
    return { id, filePath, symbolName, relation, status, confirmation, staleReason, basis, commitSha, updatedAt, declaredBy };
  }

  // Keep the whole relative path for navigation and copying. Only CSS may shorten it.
  function isCodeRelativePath(path) {
    return typeof path === 'string' && path.length > 0 && path.length <= 4096
      && path.trim() === path && !/^[A-Za-z][A-Za-z0-9+.-]*:|^~|[\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(path)
      && path.split('/').every(part => part && part !== '.' && part !== '..');
  }

  async function readOntologyBindingMarker(signal = null) {
    const markerResponse = await fetch('chrome://userchrome/content/egdesk-ontology-binding.json', {
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
    const marker = markerResponse?.ok ? await markerResponse.json().catch(() => null) : null;
    if (marker?.version !== 1 || !/^[a-f0-9]{64}$/.test(marker.profileId || '') || !/^[a-f0-9]{64}$/.test(marker.token || '')) {
      return null;
    }
    return marker;
  }

  async function fetchConceptCodeLinks(conceptId, { signal = null } = {}) {
    const cleanId = cleanCodeLinkText(conceptId, 200);
    if (!cleanId) return [];
    const custom = typeof deps?.fetchCodeLinks === 'function'
      ? deps.fetchCodeLinks
      : (typeof recordLinks?.fetchCodeLinks === 'function' ? recordLinks.fetchCodeLinks : null);
    if (custom) {
      const payload = await custom(cleanId, { includeStale: true, signal });
      const rawList = Array.isArray(payload) ? payload : (Array.isArray(payload?.links) ? payload.links : []);
      return rawList.map(normalizeCodeLinkRow).filter(Boolean);
    }
    const controller = signal ? null : (typeof AbortController === 'function' ? new AbortController() : null);
    const activeSignal = signal || controller?.signal || null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const marker = await readOntologyBindingMarker(activeSignal);
      if (!marker) return [];
      const url = new URL('/ontology/code-links', ontologyBridgeGraph());
      url.searchParams.set('conceptId', cleanId);
      url.searchParams.set('includeStale', 'true');
      const response = await fetch(url.href, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        ...(activeSignal ? { signal: activeSignal } : {}),
        headers: {
          'X-EGDesk-Ontology-Profile': marker.profileId,
          'X-EGDesk-Ontology-Token': marker.token,
        },
      });
      if (!response?.ok) return [];
      const responseProfile = response.headers?.get?.('X-EGDesk-Ontology-Profile');
      if (responseProfile != null && responseProfile !== marker.profileId) return [];
      const payload = await response.json().catch(() => null);
      if (!Array.isArray(payload?.links)) return [];
      return payload.links.map(normalizeCodeLinkRow).filter(Boolean);
    } catch {
      return [];
    } finally {
      if (timer != null) clearTimeout(timer);
    }
  }

  async function confirmConceptCodeLink(item, { signal = null } = {}) {
    const cleanId = cleanCodeLinkText(item.id, 128);
    if (!cleanId || !CODE_LINK_ID_RE.test(cleanId) || cleanId.includes('..')) {
      return { ok: false, status: 400, result: null };
    }
    const custom = typeof deps?.confirmCodeLink === 'function'
      ? deps.confirmCodeLink
      : (typeof recordLinks?.confirmCodeLink === 'function' ? recordLinks.confirmCodeLink : null);
    const evidence = { basis: item.basis, commitSha: item.commitSha, expectedUpdatedAt: item.updatedAt };
    if (custom) {
      const res = await custom(cleanId, { signal, ...evidence });
      if (typeof res === 'boolean') return { ok: res, status: res ? 200 : 500, result: null };
      return { ok: Boolean(res?.ok), status: Number(res?.status) || (res?.ok ? 200 : 500), result: res?.result ?? res ?? null };
    }
    return requestCodeLink(cleanId, { signal, evidence });
  }

  const fileScope = ['boardId', 'projectId', 'rootId', 'relativePath'];
  async function requestCodeLink(id, { signal = null, boardId = null, evidence = null, file = null }) {
    const controller = signal ? null : (typeof AbortController === 'function' ? new AbortController() : null);
    const activeSignal = signal || controller?.signal || null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const marker = await readOntologyBindingMarker(activeSignal);
      if (!marker) return { ok: false, status: 503, result: null };
      const opening = boardId !== null || file !== null;
      const route = file ? 'for-file' : `${encodeURIComponent(id)}/${opening ? 'location' : 'confirm'}`;
      const url = new URL(`/ontology/code-links/${route}`, ontologyBridgeGraph());
      if (file) {
        for (const key of fileScope) url.searchParams.set(key, file[key]);
      } else if (opening) url.searchParams.set('boardId', boardId);
      const response = await fetch(url.href, {
        method: opening ? 'GET' : 'POST',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        ...(activeSignal ? { signal: activeSignal } : {}),
        headers: {
          ...(!opening ? { 'Content-Type': 'application/json' } : {}),
          'X-EGDesk-Ontology-Profile': marker.profileId,
          'X-EGDesk-Ontology-Token': marker.token,
        },
        ...(!opening ? { body: JSON.stringify(evidence) } : {}),
      });
      const profile = response.headers?.get?.('X-EGDesk-Ontology-Profile');
      if ((profile != null || file) && profile !== marker.profileId) return { ok: false, status: 409, result: null };
      const result = await response.json().catch(() => null);
      return { ok: Boolean(response?.ok), status: Number(response?.status) || 0, result, profile };
    } catch {
      return { ok: false, status: 0, result: null };
    } finally {
      if (timer != null) clearTimeout(timer);
    }
  }

  // The file card owns the active file and board selection. The bridge owns
  // the project binding and access to individual links. Recheck both after
  // preparing the map, before touching a new or previously opened card.
  async function fileConcepts(file, stillOpen) {
    const map = recordLinks?.mapV2Module?.();
    const current = () => stillOpen() && recordLinks?.humanMapOn?.() === true && recordLinks?.codeLinksOn?.() === true;
    if (!map?.productConceptLabel || !current() || !isCodeRelativePath(file?.relativePath) ||
        !fileScope.every(key => typeof file[key] === 'string' && file[key])) return null;
    const read = async () => {
      const { ok, result, profile } = await requestCodeLink(null, { file });
      if (!ok || !current() || !Array.isArray(result?.links) || !fileScope.every(key => result[key] === file[key])) return null;
      return { links: result.links, profile };
    };
    const initial = await read();
    if (!initial) return null;
    const words = map.ONTOLOGY_AGENCY_TEXT;
    const groups = new Map();
    for (const row of initial.links) {
      if (!row || typeof row.conceptId !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,159}$/u.test(row.conceptId) ||
          typeof row.id !== 'string' || !CODE_LINK_ID_RE.test(row.id) || row.id.includes('..') ||
          !CODE_LINK_RELATION_SET.has(row.relation) || !row.conceptTitle) continue;
      const title = map.productConceptLabel(row.conceptId, row.conceptTitle);
      if (!title) continue;
      const details = [words.codeLinkRelationLabels[row.relation],
        row.confirmation === 'confirmed' ? words.codeLinkConfirmed : words.codeLinkProposed];
      if (row.status === 'stale') details.push(words.codeLinksStatusStale);
      const group = groups.get(row.conceptId) || { title, details: new Set(), ids: new Set() };
      group.details.add(details.join(' · '));
      group.ids.add(row.id);
      groups.set(row.conceptId, group);
    }
    return Array.from(groups, ([subjectId, group]) => ({
      title: group.title,
      detail: [...group.details].join(' / '),
      async open() {
        if (!current()) return false;
        const existing = deskOntologyCard?.() ?? null;
        const before = existing?._ontologyNavigation?.();
        if (existing && !before) return false;
        const unchanged = () => current() && existing === (deskOntologyCard?.() ?? null) && (!existing ||
          (!existing.hidden && !existing.inert && JSON.stringify(before.view) === JSON.stringify(existing._ontologyNavigation?.()?.view)));
        const open = await spawnOntologyMapCard.prepareProduct({ subjectId, expectedProfile: initial.profile }, existing);
        if (!open || !unchanged()) return false;
        const latest = await read();
        if (!latest || latest.profile !== initial.profile || !unchanged() ||
            !latest.links.some(row => row?.conceptId === subjectId && group.ids.has(row.id) &&
              map.productConceptLabel(subjectId, row.conceptTitle) === group.title)) return false;
        const card = open();
        if (card) revealOpenCanvasCard?.(card, { kind: 'ontology' });
        return !!card;
      },
    }));
  }

  async function openCodeLink(item, card, current, words) {
    const target = deps.getProjectTarget?.();
    if (!target?.boardId) return words.codeLinkNoBoard;
    const { boardId, projectionId, selectionRevision } = target;
    const asked = deps.fileOpenAsked?.();
    const { ok, result } = await requestCodeLink(item.id, { boardId });
    const now = deps.getProjectTarget?.();
    if (!current() || boardId !== now?.boardId || projectionId !== now.projectionId
        || selectionRevision !== now.selectionRevision) return words.codeLinkChanged;
    if (!ok) {
      if (result?.code === 'CODE_LINK_NO_PROJECT') return words.codeLinkNoProject;
      if (result?.code === 'CODE_LINK_OTHER_REPO') return words.codeLinkOtherRepo;
      if (result?.code === 'CODE_LINK_NOT_FOUND') return words.codeLinkMissing;
      return words.codeLinkUnavailable;
    }
    const location = result?.location;
    if (location?.boardId !== boardId || !location.projectId || !location.rootId
        || location.relativePath !== item.filePath) return words.codeLinkChanged;
    const { projectId, rootId, relativePath, line } = location;
    const opened = await deps.openBoardProjectFileAt({
      relativePath, ...(Number.isSafeInteger(line) && line > 0 && item.status !== 'stale' ? { line } : {}),
    }, { allowPicker: false, quiet: true, opener: card, asked, expectedProject: { boardId, projectId, rootId } });
    if (opened?.status === 'opened') return '';
    if (opened?.status === 'stale') return words.codeLinkChanged;
    if (opened?.status === 'no-project') return words.codeLinkNoProject;
    if (opened?.status === 'not-found') return words.codeLinkMissing;
    return words.codeLinkUnavailable;
  }

  function ensureCodeLinksLoaded({ conceptId, graph, v2, stage, localState, humanCard, humanRerender }) {
    const cleanId = cleanCodeLinkText(conceptId, 200);
    if (!cleanId || !codeLinksEnabledFor(graph) || humanCard?._ontologyReloading === true
      || humanCard?._ontologyDisposed === true || v2.debugMode === true) return;
    if (v2._codeLinksGraph !== graph) {
      v2._codeLinksGraph = graph;
      v2._codeLinksFilter = null;
      v2._codeLinksCache = new Map();
      v2._codeLinksPending = new Set();
      v2._codeLinksErrorById = new Map();
      v2._codeLinksBusyId = null;
      v2._codeLinksGen = (v2._codeLinksGen || 0) + 1;
    }
    if (!v2._codeLinksCache) v2._codeLinksCache = new Map();
    if (!v2._codeLinksPending) v2._codeLinksPending = new Set();
    if (v2._codeLinksCache.has(cleanId) || v2._codeLinksPending.has(cleanId)) return;
    v2._codeLinksPending.add(cleanId);
    const gen = v2._codeLinksGen || 0;
    void Promise.resolve().then(async () => {
      let links = [];
      try {
        links = await fetchConceptCodeLinks(cleanId);
      } catch {
        links = [];
      } finally {
        v2._codeLinksPending?.delete(cleanId);
      }
      if ((v2._codeLinksGen || 0) !== gen || localState._mapV2 !== v2
        || stage.isConnected === false || humanCard?._ontologyDisposed === true) return;
      v2._codeLinksCache.set(cleanId, links);
      if (links.length > 0) {
        v2._codeLinksRenderRev = (v2._codeLinksRenderRev || 0) + 1;
        stage._egdHumanRenderKey = null;
        humanRerender();
      }
    });
  }

  function buildCodeLinksSection({
    conceptId,
    graph,
    v2,
    mapV2,
    stage,
    localState,
    humanCard,
    humanRerender,
    variant = 'detail',
    triggerLoad = true,
  }) {
    const cleanId = cleanCodeLinkText(conceptId, 200);
    if (!cleanId) return null;
    if (triggerLoad) {
      ensureCodeLinksLoaded({ conceptId: cleanId, graph, v2, stage, localState, humanCard, humanRerender });
    }
    const links = v2._codeLinksGraph === graph ? (v2._codeLinksCache?.get(cleanId) || []) : [];
    if (!Array.isArray(links) || links.length === 0) return null;
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || {};
    const relLabels = A.codeLinkRelationLabels || {};
    const headingText = A.codeLinksHeading || '';
    const confirmText = A.codeLinksConfirm || '';
    const confirmingText = A.codeLinksConfirming || confirmText;
    const confirmFailedText = A.codeLinksConfirmFailed || '';
    const activeText = A.codeLinksStatusActive || '';
    const staleText = A.codeLinksStatusStale || '';
    const staleHint = A.codeLinksStatusStaleHint || '';

    const canConfirm = item => item.confirmation === 'proposed' && item.status === 'active'
      && item.basis && item.commitSha && item.updatedAt;
    const onConfirmLink = async (item, checkConversation) => {
      if (!item?.id || !canConfirm(item) || v2._codeLinksBusyId) return;
      if (item.basis.startsWith('chat:') && !checkConversation()) return;
      const gen = v2._codeLinksGen || 0;
      v2._codeLinksBusyId = item.id;
      v2._codeLinksErrorById?.delete(item.id);
      v2._codeLinksRenderRev = (v2._codeLinksRenderRev || 0) + 1;
      stage._egdHumanRenderKey = null;
      humanRerender();
      let res = null;
      try {
        res = await confirmConceptCodeLink(item);
      } catch {
        res = { ok: false, status: 0, result: null };
      }
      if ((v2._codeLinksGen || 0) !== gen || localState._mapV2 !== v2
        || stage.isConnected === false || humanCard?._ontologyDisposed === true) return;
      if (v2._codeLinksBusyId === item.id) v2._codeLinksBusyId = null;
      if (res?.ok) {
        v2._codeLinksErrorById?.delete(item.id);
        const current = v2._codeLinksCache?.get(cleanId) || [];
        const updatedRaw = res.result?.link || (res.result?.id === item.id ? res.result : null);
        const updatedNorm = updatedRaw ? normalizeCodeLinkRow({ ...item, ...updatedRaw, confirmation: 'confirmed' }) : null;
        const nextList = current.map((row) => (row.id === item.id ? (updatedNorm || { ...row, confirmation: 'confirmed' }) : row));
        v2._codeLinksCache?.set(cleanId, nextList);
      } else {
        if (!v2._codeLinksErrorById) v2._codeLinksErrorById = new Map();
        v2._codeLinksErrorById.set(item.id, res?.result?.code === 'CODE_LINK_CHANGED' ? A.codeLinkReview : confirmFailedText);
      }
      v2._codeLinksRenderRev = (v2._codeLinksRenderRev || 0) + 1;
      stage._egdHumanRenderKey = null;
      humanRerender();
    };

    const rows = [];
    const summary = el('div', { class: 'egd-ontology-code-link-feedback', role: 'status', data: { testid: 'ontology-code-links-count' } });
    const fold = value => value.normalize('NFC').toLowerCase();
    const filter = value => {
      const terms = fold(value).trim().split(/\s+/).filter(Boolean);
      v2._codeLinksFilter = { conceptId: cleanId, value };
      let found = 0;
      for (const row of rows) {
        row.node.hidden = !terms.every(term => row.text.includes(term));
        if (!row.node.hidden) found++;
      }
      summary.textContent = !terms.length ? '' : found ? `${found} / ${rows.length}` : A.codeLinkNone;
    };
    const saved = v2._codeLinksFilter?.conceptId === cleanId ? v2._codeLinksFilter.value : '';
    const search = links.length >= 4 ? el('input', {
      type: 'search', class: 'egd-ontology-code-link-filter', value: saved,
      'aria-label': A.codeLinkFilter, placeholder: A.codeLinkFilter, data: { testid: 'ontology-code-links-filter' },
      oninput: event => filter(event.currentTarget.value),
      onkeydown: event => {
        if (event.isComposing || event.keyCode === 229 || event.key !== 'Escape' || !event.currentTarget.value) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.value = '';
        filter('');
      },
    }) : null;
    const section = el('section', {
      class: 'egd-ontology-code-links',
      'aria-label': headingText,
      data: {
        testid: 'ontology-code-links',
        conceptId: cleanId,
        variant,
        count: String(links.length),
      },
    },
      el('div', {
        class: 'egd-ontology-code-links-head',
        data: { testid: 'ontology-code-links-head' },
      }, headingText),
      ...(search ? [search, summary] : []),
      el('div', {
        class: 'egd-ontology-code-links-list',
        role: 'list',
        data: { testid: 'ontology-code-links-list' },
      }, ...links.map((item) => {
        const relLabel = Object.prototype.hasOwnProperty.call(relLabels, item.relation) ? relLabels[item.relation] : (relLabels.refers_to || '');
        const isStale = item.status === 'stale';
        const isProposed = item.confirmation === 'proposed';
        const isBusy = v2._codeLinksBusyId === item.id;
        const inlineError = v2._codeLinksErrorById?.get(item.id) || '';
        const canOpen = typeof deps.openBoardProjectFileAt === 'function' && typeof deps.getProjectTarget === 'function';
        const feedback = el('div', { class: 'egd-ontology-code-link-feedback', role: 'status',
          data: { testid: 'ontology-code-link-feedback' } });
        const onOpen = async (event) => {
          event.stopPropagation();
          const button = event.currentTarget;
          if (button.getAttribute('aria-busy') === 'true') return;
          const current = () => button.isConnected !== false && stage.isConnected !== false
            && localState._mapV2 === v2 && v2._codeLinksGraph === graph && !humanCard?._ontologyDisposed;
          button.setAttribute('aria-busy', 'true');
          feedback.textContent = A.codeLinkOpening;
          try {
            feedback.textContent = await openCodeLink(item, humanCard, current, A);
          } catch {
            feedback.textContent = A.codeLinkUnavailable;
          } finally {
            button.removeAttribute('aria-busy');
          }
        };
        const decision = isProposed ? A.codeLinkProposed : A.codeLinkConfirmed;
        const isChat = item.basis.startsWith('chat:');
        const messageId = isChat ? item.basis.slice(5) : '';
        const confirmButton = canConfirm(item) ? el('button', {
          type: 'button', class: 'egd-ontology-code-link-confirm',
          'aria-label': `${item.filePath}${item.symbolName ? ` ${item.symbolName}` : ''} ${confirmText}`,
          ...(isBusy ? { disabled: true, 'aria-busy': 'true' } : {}),
          data: { testid: 'ontology-code-link-confirm', linkId: item.id },
          onclick: event => {
            event.stopPropagation();
            void onConfirmLink(item, checkConversation);
          },
        }, isBusy ? confirmingText : confirmText) : null;
        const details = item.basis ? el('details', { class: 'egd-ontology-code-link-details' },
          el('summary', {}, [A.codeLinkDetails, item.declaredBy, item.commitSha.slice(0, 8)].filter(Boolean).join(' · ')),
        ) : null;
        // Resolve only expanded references, and check again before either action.
        const actions = isChat ? el('div', { class: 'egd-ontology-code-link-feedback' }) : null;
        function checkConversation() {
          try {
            if (messageId && recordLinks?.hasCodeLinkMessage?.(messageId) === true) return true;
          } catch { /* A lookup failure tells us nothing about deletion. */ }
          showUnavailable();
          return false;
        }
        const retryButton = isChat ? el('button', {
          type: 'button', class: 'egd-ontology-code-link-copy', data: { testid: 'ontology-code-link-retry' },
          onclick: event => { event.stopPropagation(); refreshConversation(); },
        }, A.codeLinkRetry) : null;
        function showUnavailable() {
          if (actions.contains(retryButton)) return;
          actions.textContent = '';
          actions.append(el('span', { role: 'status' }, A.codeLinkNoConversation), retryButton);
        }
        function refreshConversation() {
          if (!details.open || !checkConversation()) return;
          if (typeof recordLinks.openCodeLinkMessage !== 'function') return showUnavailable();
          actions.textContent = '';
          actions.append(el('button', {
            type: 'button', class: 'egd-ontology-code-link-copy', data: { testid: 'ontology-code-link-conversation' },
            onclick: event => {
              event.stopPropagation();
              if (!checkConversation()) return;
              try {
                if (recordLinks.openCodeLinkMessage(messageId)) return;
              } catch { /* Keep the source private when navigation fails. */ }
              showUnavailable();
            },
          }, A.codeLinkConversation));
          if (confirmButton) actions.append(confirmButton);
        }
        if (isChat) {
          details.append(actions);
          details.addEventListener('toggle', refreshConversation);
          if (isBusy || inlineError) {
            details.open = true;
            refreshConversation();
          }
        } else if (details) {
          details.append(el('div', {}, cleanCodeLinkText(item.basis, 1000)));
        }
        const node = el('div', {
          class: `egd-ontology-code-link-row${isStale ? ' egd-ontology-code-link-stale' : ''}`,
          role: 'listitem',
          data: {
            testid: 'ontology-code-link-item',
            linkId: item.id,
            relation: item.relation,
            status: item.status,
            confirmation: item.confirmation,
          },
        },
          el('div', { class: 'egd-ontology-code-link-main' },
            el(canOpen ? 'button' : 'div', {
              class: 'egd-ontology-code-link-loc',
              ...(canOpen ? { type: 'button', onclick: onOpen, title: A.codeLinkOpen,
                'aria-label': [A.codeLinkOpen, item.filePath, item.symbolName].filter(Boolean).join(' '),
                data: { testid: 'ontology-code-link-open' } } : {}),
            },
              el('span', {
                class: 'egd-ontology-code-link-path',
                dir: 'ltr',
                title: item.filePath,
                data: { testid: 'ontology-code-link-path' },
              }, item.filePath),
              ...(item.symbolName ? [el('span', {
                class: 'egd-ontology-code-link-symbol',
                dir: 'ltr',
                title: item.symbolName,
                data: { testid: 'ontology-code-link-symbol' },
              }, item.symbolName)] : []),
            ),
            el('div', { class: 'egd-ontology-code-link-meta' },
              el('span', {
                class: 'egd-ontology-code-link-badge',
                data: { testid: 'ontology-code-link-relation', relation: item.relation },
              }, relLabel),
              el('span', {
                class: `egd-ontology-code-link-status${isStale ? ' egd-ontology-code-link-status-stale' : ''}`,
                ...(isStale ? { title: item.staleReason || staleHint } : {}),
                data: { testid: 'ontology-code-link-status', status: item.status },
              }, isStale ? staleText : activeText),
              el('button', {
                type: 'button', class: 'egd-ontology-code-link-copy',
                'aria-label': item.filePath + ' ' + A.codeLinkCopy,
                data: { testid: 'ontology-code-link-copy' },
                onclick: (event) => {
                  event.stopPropagation();
                  performOntologyCopyText(item.filePath, recordLinks?.copyText, ok => {
                    feedback.textContent = ok ? A.codeLinkCopied : A.codeLinkCopyFailed;
                  });
                },
              }, A.codeLinkCopy),
              el('span', { class: 'egd-ontology-code-link-badge', data: { testid: 'ontology-code-link-decision' } }, decision),
              ...(!isChat && confirmButton ? [confirmButton] : []),
            ),
          ),
          ...(details ? [details] : []),
          ...(isProposed && !canConfirm(item) ? [el('div', {
            class: 'egd-ontology-code-link-feedback', data: { testid: 'ontology-code-link-hint' },
          }, isStale ? staleHint : A.codeLinkNeedsBasis)] : []),
          feedback,
          ...(inlineError ? [el('div', {
            class: 'egd-ontology-code-link-error',
            role: 'status',
            data: { testid: 'ontology-code-link-error', linkId: item.id },
          }, inlineError)] : []),
        );
        rows.push({ node, text: fold([item.filePath, item.symbolName, relLabel, decision, isStale ? staleText : activeText].join(' ')) });
        return node;
      })),
    );
    if (search && saved) filter(saved);
    return section;
  }

  function describeProductRelations(mapV2, labels, relations, id, peer) {
    const copy = mapV2.ONTOLOGY_AGENCY_TEXT;
    return mapV2.productRelationFacts(relations, id).map(({ primary: link, direction, links }) => {
      const action = copy?.productRelationLabel?.(link.relation, link.target) || copy?.graphEdgeRelated || '';
      const arrow = direction === '↔' ? ' ↔ ' : ' → ';
      const sourceLabel = labels.get(link.source) || '';
      const targetLabel = labels.get(link.target) || '';
      const description = sourceLabel + arrow + targetLabel + ' · ' + action;
      const key = JSON.stringify([link.source, link.relation, link.target]);
      const meaning = copy?.productRelationMeaning?.({ ...link, sourceLabel, targetLabel });
      return { peer, link, direction, links, action, description, key, meaning };
    });
  }

  function selectedProductRelation(rows, peer, key) {
    if (!rows || !peer) return null;
    return rows.find(row => row.peer === peer && row.key === key) || rows.find(row => row.peer === peer) || null;
  }

  // The relation being read, and what it means in one sentence. The second line keeps its
  // place when there is no sentence, so the dots under the pointer do not move.
  function productRelationHeading(row) {
    return el('div', {
      data: { testid: 'ontology-graph-relation-heading' },
      style: { padding: '8px 16px 2px', flexShrink: '0', minWidth: '0', maxWidth: '100%', overflowWrap: 'anywhere' },
    },
      el('h2', { style: { margin: '0', fontSize: '14px', fontWeight: '600' } }, row.description),
      row.meaning ? el('div', {
        role: 'status',
        class: 'egd-ontology-relation-meaning',
        data: { testid: 'ontology-graph-relation-meaning' },
      }, row.meaning) : el('div', { class: 'egd-ontology-relation-meaning', 'aria-hidden': 'true' }, '\u00a0'),
    );
  }

  // Nothing is being read: the same two lines say whose map this is, and the map under them stays where it was.
  function productSubjectHeading(name, note) {
    return el('div', {
      data: { testid: 'ontology-graph-subject-heading' },
      style: { padding: '8px 16px 2px', flexShrink: '0', minWidth: '0', maxWidth: '100%', overflowWrap: 'anywhere' },
    },
      el('h2', { style: { margin: '0', fontSize: '14px', fontWeight: '600' } }, name),
      el('div', { class: 'egd-ontology-relation-meaning' }, note),
    );
  }

  // Keep the selected topic/relation summary heading stable across Graph, List, and Memory (Wiki) tabs.
  function resolveProductContextHeading({ mapV2, graph, hvm, v2 }) {
    if (!(hvm?.productView === true || v2.productFocus === true) || typeof mapV2?.productConceptView !== 'function') return null;
    const subjectId = v2.humanSubjectId || hvm?.focusedTopic?.id || null;
    if (!subjectId) return null;
    const view = mapV2.productConceptView(graph, subjectId);
    if (!view) return null;
    const names = new Map(view.nodes.map(({ id, label }) => [id, label]));
    if (v2.graphRelatedId) {
      const peerEdges = view.edges.filter((e) => (e.source === subjectId && e.target === v2.graphRelatedId)
        || (e.target === subjectId && e.source === v2.graphRelatedId));
      if (peerEdges.length) {
        const rows = describeProductRelations(mapV2, names, peerEdges, subjectId, v2.graphRelatedId);
        const selected = selectedProductRelation(rows, v2.graphRelatedId, v2.graphRelationKey);
        if (selected) return productRelationHeading(selected);
      }
    }
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || {};
    const peerIds = new Set();
    for (const edge of view.edges) peerIds.add(edge.source === subjectId ? edge.target : edge.source);
    const note = typeof A.graphProductNeighbors === 'function' ? A.graphProductNeighbors(peerIds.size, peerIds.size) : '';
    const title = names.get(subjectId) || hvm?.focusedTopic?.label || '';
    return title ? productSubjectHeading(title, note) : null;
  }

  function visualGraphNodeColors(node, isSelected) {
    const unsettled = node.conflictCount > 0;
    return {
      fill: isSelected ? GRAPH_KEPT : 'var(--egdv-onto-graph-dot, var(--egd-on-surface-variant, GrayText))',
      stroke: unsettled ? 'var(--egd-warning-ink, currentColor)' : 'var(--egdv-onto-graph-rim, var(--egd-on-surface-variant, currentColor))',
      halo: unsettled ? 'var(--egdv-onto-graph-unsettled, transparent)' : 'var(--egdv-onto-graph-halo, transparent)',
      ring: unsettled ? 'var(--egd-warning-ink, currentColor)' : isSelected ? GRAPH_KEPT : 'none',
      count: isSelected ? 'var(--egdv-onto-graph-kept-count, var(--egd-on-primary, Canvas))' : 'var(--egdv-onto-graph-count, var(--egd-surface-elevated, Canvas))',
    };
  }
  const graphDoubleClickMs = 450;
  function cancelGraphPendingClick(v2) {
    if (!v2) return;
    v2._lastGraphClickNodeId = null;
    v2._graphNativeClick = null;
    v2._lastGraphClickAt = 0;
    if (!v2._graphPendingClick) return;
    clearTimeout(v2._graphPendingClick.timer);
    v2._graphPendingClick = null;
  }

  // Overlay scrollbars disappear while the pointer is away. Keep a way
  // to reach the rest of the relations without moving the map or the Desk.
  function watchRelationPages(panel, win, words) {
    const button = panel?.querySelector?.('[data-testid="ontology-graph-relations-page"]');
    const list = panel?.querySelector?.('[data-testid="ontology-graph-node-card-scroll"]');
    if (!button || !list || typeof win.ResizeObserver !== 'function') return;
    const rows = Array.from(list.querySelectorAll('[data-testid="ontology-graph-relation"]'));
    if (!rows.length) return;
    let nextRow = null;
    const update = () => {
      const bottom = list.getBoundingClientRect().bottom;
      // Rows are in a single column. Include the first clipped row.
      let low = 0, high = rows.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (rows[mid].getBoundingClientRect().bottom <= bottom + 0.5) low = mid + 1;
        else high = mid;
      }
      const more = low < rows.length && list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      nextRow = more ? rows[low] : null;
      const label = more ? words.graphRelationsBelow(rows.length - low) : words.graphRelationsStart;
      if (button.textContent !== label) button.textContent = label;
      button.style.visibility = more || list.scrollTop > 1 ? 'visible' : 'hidden';
    };
    const turnPage = ev => {
      ev.stopPropagation();
      // Keep the clipped row in view, even on a short panel with wrapped text.
      const overlap = nextRow ? Math.min(nextRow.offsetHeight, list.clientHeight / 2) : 0;
      list.scrollTop = nextRow ? list.scrollTop + Math.max(1, list.clientHeight - overlap) : 0;
    };
    button.addEventListener('click', turnPage);
    const observer = new win.ResizeObserver(update);
    observer.observe(list);
    list.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', update);
      button.removeEventListener('click', turnPage);
    };
  }

  function buildVisualGraphSection({
    hvmOpts,
    stage,
    graph,
    localState,
    v2,
    hvm,
    mapV2,
    humanCard,
    humanRerender,
    promoteFrameHandler,
    openResourceBriefHandler,
    openBriefHandler,
    onOpenResourceTimeline,
    onOpenListForSubject,
  }) {
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || {};
    const layoutMetrics = mapV2?.ONTOLOGY_GRAPH_LAYOUT_METRICS || null;
    const stageW = Number(stage?.clientWidth) || Number(humanCard?.clientWidth) || 920;
    const stageH = Number(stage?.clientHeight) || Number(humanCard?.clientHeight) || 0;
    const narrowGraphCard = Boolean(hvm?.compact || stageW < 560);
    const productDetail = hvm?.productView === true && v2.graphCardOpen === true;
    const stackDetail = productDetail && (narrowGraphCard || (stageW < 900 && stageH >= 680));
    const detailWidth = Math.min(272, Math.max(218, Math.round(stageW * 0.2)));
    const graphW = productDetail
      ? Math.max(420, Math.min(1080, stageW - (stackDetail ? 16 : detailWidth + 32)))
      : narrowGraphCard
        ? Math.max(420, Math.min(520, Math.round(stageW > 0 ? stageW - 16 : 420)))
        : Math.max(520, Math.min(1080, Math.round(stageW - 32)));
    const graphH = productDetail && stageH
      ? Math.max(260, Math.min(620, stageH - (stageW < 900 ? 168 : 92) - (stackDetail ? 184 : 0)))
      : narrowGraphCard
        ? (stageH > 0 ? Math.max(320, Math.min(540, Math.round(stageH - 80))) : 360)
        : (stageH > 0 ? Math.max(280, Math.min(620, Math.round(stageH - 96))) : 440);
    const searchQuery = String(v2.searchQuery || '').trim();
    // Keep the old hub and its satellites during click recognition. Selection,
    // detail and highlights still update synchronously; never cache graph records.
    const pendingClick = v2._graphPendingClick;
    const heldLayout = pendingClick && pendingClick.nodeId === v2.graphSelectedNodeId && v2.graphCardOpen
      && Date.now() - v2._lastGraphClickAt <= graphDoubleClickMs && pendingClick.query === searchQuery ? pendingClick : null;
    // A product neighbourhood is read as a pair. The former hub and the
    // newly selected node's peer can be the same ID, which is not a pair.
    const linksModule = recordLinks?.linksModule?.() || null;
    // Which neighbour sits first is settled when the map turns to a subject. Reading
    // another relation, or letting go of one, does not deal the dots out again.
    const seat = linksModule && hvm?.productView && !searchQuery ? v2._graphSeat : null;
    const seated = seat && seat.hub === hvm.focusedTopic?.id && (!v2.graphRelatedId || seat.ids.includes(v2.graphRelatedId))
      && (!seat.relatedId || Boolean(mapV2.productConceptView(graph, seat.hub, seat.relatedId)));
    const layoutRelatedId = heldLayout ? heldLayout.relatedId : seated ? seat.relatedId : v2.graphRelatedId;
    const layoutModel = heldLayout && !searchQuery
      ? mapV2.buildOntologyHumanModel(graph, { ...hvmOpts, subjectId: heldLayout.hub, relatedId: layoutRelatedId, selectedKey: null }) : hvm;
    const gvm = mapV2.buildOntologyVisualGraphModel(graph, {
      hvm: searchQuery ? null : layoutModel,
      productFocus: layoutModel?.productView === true,
      fitProductDetails: productDetail && !searchQuery,
      resourceGraph: v2.resourceTimelineGraph || null,
      focusedSubjectId: heldLayout?.hub || (searchQuery
        ? (v2.humanSubjectId || hvm?.focusedTopic?.id || null)
        : (hvm?.focusedTopic?.id || v2.humanSubjectId || null)),
      selectedNodeId: v2.graphSelectedNodeId || hvm?.focusedTopic?.id || null,
      relatedId: layoutRelatedId || null,
      query: searchQuery,
      width: graphW,
      height: graphH,
      nodeOffsets: v2.graphNodeOffsets,
    });
    if (!gvm || gvm.isEmpty) return null;
    if (linksModule && layoutModel?.productView && !searchQuery && !heldLayout) {
      v2._graphSeat = { hub: gvm.focusedSubjectId, relatedId: layoutRelatedId || null, ids: gvm.nodes.map(node => node.id) };
    }

    const cam = v2.graphCamera || (v2.graphCamera = { x: 0, y: 0, zoom: 1 });
    if (!Number.isFinite(cam.zoom) || cam.zoom <= 0) cam.zoom = 1;
    if (!Number.isFinite(cam.x)) cam.x = 0;
    if (!Number.isFinite(cam.y)) cam.y = 0;

    const rawVb = (gvm.viewBox
      && Number.isFinite(gvm.viewBox.x)
      && Number.isFinite(gvm.viewBox.y)
      && Number.isFinite(gvm.viewBox.width)
      && Number.isFinite(gvm.viewBox.height))
      ? gvm.viewBox
      : { x: 0, y: 0, width: gvm.width, height: gvm.height };
    let vb = rawVb;
    // Narrow Side-Dock panes (e.g. 420px): tighten SVG viewBox around actual node bounds so Korean Hangul labels stay legible (>= 10px) instead of shrinking to 5px inside a wide horizontal box.
    if (narrowGraphCard && stageW > 0 && stageW < 520 && stageH > 0 && rawVb.height > 0 && rawVb.width > stageW * 1.15 && gvm.contentBounds) {
      const cb = gvm.contentBounds;
      if (Number.isFinite(cb.minX) && Number.isFinite(cb.maxX) && Number.isFinite(cb.minY) && Number.isFinite(cb.maxY)) {
        const cbW = Math.max(180, cb.maxX - cb.minX);
        const cbH = Math.max(180, cb.maxY - cb.minY);
        const padX = 58;
        const padY = 58;
        const availW = Math.max(300, stageW - 24);
        const availH = Math.max(300, stageH - 120);
        const targetW = Math.min(rawVb.width, Math.max(availW, Math.round(cbW + padX * 2)));
        const targetH = Math.min(rawVb.height, Math.max(Math.round(targetW * (availH / availW)), Math.round(cbH + padY * 2)));
        const midX = (cb.minX + cb.maxX) * 0.5;
        const midY = (cb.minY + cb.maxY) * 0.5;
        vb = {
          x: Math.round(midX - targetW * 0.5),
          y: Math.round(midY - targetH * 0.5),
          width: targetW,
          height: targetH,
        };
      }
    }
    const vbCx = vb.x + vb.width * 0.5;
    const vbCy = vb.y + vb.height * 0.5;
    const viewBoxAttr = (vb.x === 0 && vb.y === 0)
      ? `0 0 ${vb.width} ${vb.height}`
      : `${vb.x} ${vb.y} ${vb.width} ${vb.height}`;

    const nodeById = new Map(gvm.nodes.map((n) => [n.id, n]));
    const livePos = new Map(gvm.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));

    // Smoothly center SVG camera on top matching node within soft viewport bounds whenever live search query changes,
    // and dismiss stale floating node card if the active search excludes the previously selected node.
    const prevCenteredQ = String(v2.graphLastCenteredQuery || '');
    if (searchQuery !== prevCenteredQ) {
      cancelGraphPendingClick(v2);
      v2.graphLastCenteredQuery = searchQuery;
      if (searchQuery) {
        const matchSet = new Set(Array.isArray(gvm.searchMatchNodeIds) ? gvm.searchMatchNodeIds : []);
        const currentSelId = v2.graphSelectedNodeId || gvm.selectedNodeId || null;
        if (v2.graphCardOpen && (!currentSelId || !matchSet.has(currentSelId))) {
          v2.graphCardOpen = false;
          v2.humanSelectedKey = null;
        }
        if (gvm.searchTopMatchNodeId) {
          const topMatch = nodeById.get(gvm.searchTopMatchNodeId);
          if (topMatch) {
            const rawX = (vbCx - topMatch.x) * cam.zoom;
            const rawY = (vbCy - topMatch.y) * cam.zoom;
            const maxSoftX = Math.round(vb.width * 0.22);
            const maxSoftY = Math.round(vb.height * 0.16);
            let minPanX = -maxSoftX;
            let maxPanX = maxSoftX;
            let minPanY = -maxSoftY;
            let maxPanY = maxSoftY;
            const cb = gvm.contentBounds;
            if (cb && Number.isFinite(cb.minX) && Number.isFinite(cb.maxX) && Number.isFinite(cb.minY) && Number.isFinite(cb.maxY)) {
              const safeMinPanX = (vb.x + 18) - (vbCx + (cb.minX - vbCx) * cam.zoom);
              const safeMaxPanX = (vb.x + vb.width - 18) - (vbCx + (cb.maxX - vbCx) * cam.zoom);
              const safeMinPanY = (vb.y + 18) - (vbCy + (cb.minY - vbCy) * cam.zoom);
              const safeMaxPanY = (vb.y + vb.height - 18) - (vbCy + (cb.maxY - vbCy) * cam.zoom);
              minPanX = Math.max(-maxSoftX, Math.min(0, safeMinPanX));
              maxPanX = Math.min(maxSoftX, Math.max(0, safeMaxPanX));
              minPanY = Math.max(-maxSoftY, Math.min(0, safeMinPanY));
              maxPanY = Math.min(maxSoftY, Math.max(0, safeMaxPanY));
            }
            cam.x = Math.round(Math.max(minPanX, Math.min(maxPanX, rawX)));
            cam.y = Math.round(Math.max(minPanY, Math.min(maxPanY, rawY)));
          }
        }
      } else {
        cam.x = 0;
        cam.y = 0;
      }
    }

    const edgeElMap = new Map();
    const edgesByNodeId = new Map();
    const nodeElMap = new Map();
    const nodeRecordMap = new Map();
    // It only takes the press on empty ground. Dots here stayed put while the map moved over them.
    const bgRect = svgEl('rect', {
      class: 'egd-ontology-graph-bg',
      x: String(vb.x),
      y: String(vb.y),
      width: String(vb.width),
      height: String(vb.height),
      fill: 'transparent',
      onclick: ev => pressGround(ev),
    });
    const pressGround = (ev) => {
      ev?.stopPropagation?.();
      if (v2._suppressGraphBgClick) {
        v2._suppressGraphBgClick = false;
        return;
      }
      if (letGo() && layoutModel?.productView) humanRerender();
      else if (v2.graphCardOpen && !(linksModule && layoutModel?.productView)) {
        cancelGraphPendingClick(v2);
        v2.graphCardOpen = false;
        v2.humanSelectedKey = null;
        humanRerender();
      }
    };
    let joins = null;
    // Letting go brings the whole map forward again. Nothing on it moves.
    const letGo = () => {
      const reading = Boolean(layoutModel?.productView && pinnedRelation);
      if (!linksModule || !(reading || v2.graphHeld || v2.graphHeldLine)) return false;
      cancelGraphPendingClick(v2);
      v2.graphHeld = false;
      v2.graphHeldLine = null;
      if (reading) Object.assign(v2, { graphRelatedId: null, graphRelationKey: null });
      joins?.hold(null);
      return true;
    };
    // The keyboard stays on the dot or the row it was on, although both are drawn again.
    const redrawInPlace = () => {
      const on = stage.ownerDocument?.activeElement?.dataset;
      humanRerender();
      if (on?.testid !== 'ontology-graph-node' && on?.testid !== 'ontology-graph-relation') return;
      Array.from(stage.querySelectorAll?.(`[data-testid="${on.testid}"]`) || [])
        .find(item => item.dataset.nodeId === on.nodeId && item.dataset.relationKey === on.relationKey)?.focus?.({ preventScroll: true });
    };
    // Escape lets go first and closes the list after that. On a map of memories the two are one step.
    const letGoByKey = () => {
      if (!letGo()) return false;
      if (layoutModel?.productView) redrawInPlace();
      return Boolean(layoutModel?.productView || !v2.graphCardOpen);
    };
    const holdLine = (id, ev) => {
      ev?.stopPropagation?.();
      if (!isCurrentGraph()) return;
      Object.assign(v2, { graphHeld: false, graphHeldLine: id });
      joins?.hold({ line: id });
    };

    const edgeGroup = svgEl('g', { class: 'egd-ontology-v2-reference-edges egd-ontology-graph-edges' });
    const nodeGroup = svgEl('g', { class: 'egd-ontology-v2-nodes egd-ontology-graph-nodes' });
    const labels = new Map(gvm.productIndex?.labels);
    for (const node of gvm.nodes) labels.set(node.id, node.label);
    const relationRows = new Map();
    for (const edge of gvm.productIndex?.edges || gvm.edges) {
      if (!edge.relations?.length) continue;
      for (const id of [edge.source, edge.target]) {
        const peer = id === edge.source ? edge.target : edge.source;
        const rows = describeProductRelations(mapV2, labels, edge.relations, id, peer);
        if (!rows.length) continue;
        if (!relationRows.has(id)) relationRows.set(id, []);
        relationRows.get(id).push(...rows);
      }
    }
    // Sync all direct relations of the selected product concept in the same render pass (even during double-click layout hold).
    const selectedHubId = gvm.selectedNodeId;
    if (selectedHubId && (layoutModel?.productView || hvm?.productView) && !gvm.searchActive && typeof mapV2.productConceptView === 'function') {
      const selectedView = mapV2.productConceptView(graph, selectedHubId);
      if (selectedView) {
        for (const n of selectedView.nodes) {
          if (!labels.has(n.id)) labels.set(n.id, n.label);
        }
        const edgesByPeer = new Map();
        for (const edge of selectedView.edges) {
          const peer = edge.source === selectedHubId ? edge.target : edge.source;
          if (!edgesByPeer.has(peer)) edgesByPeer.set(peer, []);
          edgesByPeer.get(peer).push(edge);
        }
        const fullRows = [];
        for (const [peer, peerEdges] of edgesByPeer) {
          const rows = describeProductRelations(mapV2, labels, peerEdges, selectedHubId, peer);
          if (rows.length) fullRows.push(...rows);
        }
        if (fullRows.length) relationRows.set(selectedHubId, fullRows);
      }
    }
    // Keep left-list order fixed in place when selecting relations within the same concept; preserve initial default sort per hub.
    const defaultRowSort = (initialPeer, usePlotPresence) => (a, b) => Number(b.peer === initialPeer) - Number(a.peer === initialPeer)
      || (usePlotPresence ? Number(nodeById.has(b.peer)) - Number(nodeById.has(a.peer)) : 0);
    const savedOrder = v2._graphRelationOrder;
    for (const [hubId, rows] of relationRows) {
      if (hubId === selectedHubId && savedOrder && savedOrder.hub === hubId && Array.isArray(savedOrder.keys)) {
        const rank = new Map(savedOrder.keys.map((k, idx) => [k, idx]));
        const fallback = defaultRowSort(savedOrder.initialRelatedId, !heldLayout);
        rows.sort((a, b) => {
          const ra = rank.has(a.key) ? rank.get(a.key) : Infinity;
          const rb = rank.has(b.key) ? rank.get(b.key) : Infinity;
          if (ra !== rb) return ra - rb;
          return fallback(a, b);
        });
      } else {
        rows.sort(defaultRowSort(v2.graphRelatedId, !(heldLayout && hubId === selectedHubId)));
      }
    }
    if (selectedHubId && relationRows.has(selectedHubId) && (!savedOrder || savedOrder.hub !== selectedHubId)) {
      v2._graphRelationOrder = {
        hub: selectedHubId,
        initialRelatedId: v2.graphRelatedId || null,
        keys: relationRows.get(selectedHubId).map((r) => r.key),
      };
    }
    const pinnedRelation = !gvm.searchActive && selectedProductRelation(relationRows.get(gvm.selectedNodeId), v2.graphRelatedId, v2.graphRelationKey);
    const relationHeading = pinnedRelation ? productRelationHeading(pinnedRelation)
      : linksModule && layoutModel?.productView && !gvm.searchActive && A.graphProductNeighbors
        ? productSubjectHeading(labels.get(gvm.selectedNodeId) || '', A.graphProductNeighbors(gvm.productIndex?.edges.length ?? gvm.edgeCount, gvm.edgeCount)) : null;
    const selectRelation = (row, ev) => {
      ev?.stopPropagation?.();
      if (!isCurrentGraph() || (row === pinnedRelation && !v2.graphHeld)) return;
      cancelGraphPendingClick(v2);
      Object.assign(v2, { graphHeld: false, graphHeldLine: null });
      v2.graphRelatedId = row.peer;
      v2.humanSubjectId = gvm.selectedNodeId;
      v2.graphSelectedNodeId = gvm.selectedNodeId;
      v2.graphCardOpen = true;
      v2.humanSelectedKey = null;
      v2.graphRelationKey = row.key;
      humanRerender();
      if (ev?.detail === 0) {
        const rows = stage.querySelectorAll?.('[data-testid="ontology-graph-relation"]') || [];
        Array.from(rows).find(button => button.dataset.relationKey === row.key)?.focus?.({ preventScroll: true });
      }
    };

    const edgeBendFor = (edge) => (
      edge.kind === 'duplicate'
        ? 24
        : ((edge.kind === 'related' || edge.kind === 'resource-machine' || edge.kind === 'resource-quota') ? 14 : 0)
    );
    const selectedId = gvm.selectedNodeId;
    // What each line means, in the record's own direction. A part listed under another part
    // and a plain memory only say that they belong here, so the subject does not repeat it.
    const wordsFor = edge => {
      if (edge.relations?.length) {
        return describeProductRelations(mapV2, labels, edge.relations, edge.source, edge.target)
          .map(row => ({ word: row.action, from: row.link.source, to: row.link.target, both: row.direction === '\u2194', key: row.key }));
      }
      const said = linksModule.wordsOfLine(edge.links, link => A.graphLinkWord?.(link));
      const word = edge.kind === 'part' ? A.graphEdgePart : edge.kind === 'fact' ? A.graphEdgeFact
        : edge.kind === 'duplicate' ? A.graphEdgeDuplicate : A.graphEdgeRelated;
      return said.length || !word ? said : [{ word, directed: false, belongs: edge.kind === 'part' || edge.kind === 'fact', key: '' }];
    };
    const joinedLines = [];
    for (const edge of gvm.edges) {
      const a = livePos.get(edge.source);
      const b = livePos.get(edge.target);
      if (!a || !b) continue;
      const isHl = edge.isHighlighted === true;
      const edgeStyle = visualGraphEdgeStyle(edge, isHl, gvm.searchActive);
      const peer = edge.source === selectedId ? edge.target : edge.target === selectedId ? edge.source : null;
      const row = !gvm.searchActive && selectedProductRelation(relationRows.get(selectedId), peer, v2.graphRelationKey);
      const edgePath = svgEl('path', {
        class: `egd-ontology-graph-edge egd-ontology-graph-edge-${edge.kind}${isHl ? ' egd-ontology-graph-edge-highlighted' : ''}`,
        d: visualGraphCurvePath(a, b, edgeBendFor(edge)),
        fill: 'none',
        stroke: edgeStyle.stroke,
        'stroke-width': edgeStyle.strokeWidth,
        'stroke-linecap': 'round',
        ...(edgeStyle.dashArray ? { 'stroke-dasharray': edgeStyle.dashArray } : {}),
        'stroke-opacity': edgeStyle.strokeOpacity,
        data: {
          testid: 'ontology-graph-edge',
          edgeId: edge.id,
          source: edge.source,
          target: edge.target,
          kind: edge.kind,
          ...(edge.relations?.length ? { relation: edge.relations[0].relation } : {}),
          highlighted: isHl ? 'true' : 'false',
          ...(edgeStyle.dashArray ? { dashed: 'true' } : {}),
        },
      });
      edgeGroup.appendChild(edgePath);
      const words = linksModule ? wordsFor(edge) : [];
      if (words.length) {
        edgePath.dataset.linkLine = edge.id;
        joinedLines.push({ id: edge.id, source: edge.source, target: edge.target, bend: edgeBendFor(edge), el: edgePath, words });
      }
      const pressLine = row ? ev => selectRelation(row, ev) : ev => holdLine(edge.id, ev);
      const hitPath = row || words.length ? svgEl('path', {
        d: edgePath.getAttribute('d'),
        fill: 'none',
        stroke: 'transparent',
        'stroke-width': '24',
        'vector-effect': 'non-scaling-stroke',
        'pointer-events': 'stroke',
        'aria-hidden': 'true',
        style: { cursor: 'pointer' },
        ...(words.length ? { data: { linkLine: edge.id } } : {}),
        onpointerdown: ev => ev.stopPropagation(),
        onmousedown: ev => ev.stopPropagation(),
        onclick: pressLine,
      }) : null;
      if (hitPath) {
        edgePath.addEventListener('click', pressLine);
        edgeGroup.appendChild(hitPath);
      }
      const edgeEntry = { el: edgePath, hitPath, edge, lastHl: isHl, lastSearchActive: gvm.searchActive };
      edgeElMap.set(edge.id, edgeEntry);
      let srcList = edgesByNodeId.get(edge.source);
      if (!srcList) { srcList = []; edgesByNodeId.set(edge.source, srcList); }
      srcList.push(edgeEntry);
      let tgtList = edgesByNodeId.get(edge.target);
      if (!tgtList) { tgtList = []; edgesByNodeId.set(edge.target, tgtList); }
      tgtList.push(edgeEntry);
    }
    const edgeLabel = relationRows.size ? svgEl('text', {
      class: 'egd-ontology-graph-edge-label',
      'aria-hidden': 'true',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      'pointer-events': 'all',
      style: { cursor: 'pointer' },
      onpointerdown: ev => ev.stopPropagation(),
      onmousedown: ev => ev.stopPropagation(),
      onclick: ev => { if (pinnedRelation) selectRelation(pinnedRelation, ev); },
      'paint-order': 'stroke',
      fill: 'var(--egd-on-surface, currentColor)',
      stroke: 'var(--egdv-onto-graph-back, var(--egd-surface-elevated, var(--egd-surface)))',
      'stroke-width': '8',
      'stroke-linejoin': 'round',
      'font-size': '14',
      'font-weight': '600',
      data: { testid: 'ontology-graph-edge-label' },
    }) : null;
    let labeledEdge = null;
    const positionEdgeLabel = edge => {
      const a = livePos.get(edge.source);
      const b = livePos.get(edge.target);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const bendScale = edgeBendFor(edge) / (2 * (Math.hypot(dx, dy) || 1));
      const y = (a.y + b.y) / 2 + dx * bendScale;
      edgeLabel.setAttribute('x', String((a.x + b.x) / 2 - dy * bendScale));
      edgeLabel.setAttribute('y', String(y));
      if (y > gvm.ground) edgeLabel.dataset.onGround = 'true';
      else delete edgeLabel.dataset.onGround;
    };
    if (edgeLabel) edgeGroup.appendChild(edgeLabel);

    const POINTER_DRAG_EVENTS = ['pointermove', 'pointerup', 'pointercancel'];
    const MOUSE_DRAG_EVENTS = ['mousemove', 'mouseup'];
    const toggleDragDocListeners = (doc, method, inputMode) => {
      if (!doc || typeof doc[method] !== 'function') return;
      const handlerFor = (evName) => (
        evName === 'pointermove' || evName === 'mousemove'
          ? onDragMove
          : (evName === 'pointercancel' ? onDragCancel : onDragEnd)
      );
      const events = inputMode === 'pointer'
        ? POINTER_DRAG_EVENTS
        : (inputMode === 'mouse' ? MOUSE_DRAG_EVENTS : [...POINTER_DRAG_EVENTS, ...MOUSE_DRAG_EVENTS]);
      for (const evName of events) doc[method](evName, handlerFor(evName));
    };

    let dragState = null;
    let releasedPointer = null;
    // Old handlers may still run after an SVG rebuild or a fresh authorization.
    const isCurrentGraph = () => svg.isConnected !== false
      && stage.querySelector?.('[data-testid="ontology-visual-graph-svg"]') === svg;
    const stopActiveDrag = () => {
      if (!dragState) {
        if (v2._stopVisualGraphDrag === stopActiveDrag) v2._stopVisualGraphDrag = null;
        return;
      }
      if (cameraGroup?.style) cameraGroup.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      const doc = dragState.doc || stage?.ownerDocument || (typeof document !== 'undefined' ? document : null);
      const win = dragState.win || doc?.defaultView || (typeof window !== 'undefined' ? window : null);
      toggleDragDocListeners(doc, 'removeEventListener', 'all');
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('blur', onDragCancel);
      }
      dragState = null;
      if (v2._stopVisualGraphDrag === stopActiveDrag) v2._stopVisualGraphDrag = null;
      const deskState = deps?.state || win?.__egdesk?.state || null;
      if (deskState && deskState._ontologyGraphDragActive) {
        deskState._ontologyGraphDragActive = false;
        try { deskState.canvasDesignBar?.flushDeferredClearance?.(); } catch {}
      }
    };

    // The ground reaches past every edge of the card: however the map is moved, its end never shows.
    const groundLine = Number.isFinite(gvm.ground) ? gvm.ground : null;
    const groundGroup = groundLine === null ? null : svgEl('g', {
      class: 'egd-ontology-graph-ground',
      'aria-hidden': 'true',
      'pointer-events': 'none',
      data: { testid: 'ontology-graph-ground' },
    },
    svgEl('rect', { x: String(vb.x - 9000), y: String(groundLine), width: String(vb.width + 18000), height: '9000', fill: 'var(--egdv-onto-ground, transparent)' }),
    svgEl('path', {
      d: `M ${vb.x - 9000} ${groundLine} H ${vb.x + vb.width + 9000}`,
      fill: 'none',
      stroke: 'var(--egdv-onto-ground-line, var(--egd-outline-variant, currentColor))',
      'stroke-width': '1',
      'vector-effect': 'non-scaling-stroke',
    }),
    // The name of a layer answers to the pointer for the dots on its side. A press on it is a press on the ground.
    ...[['virtual', A.graphNodeLayerVirtual, -7, -25], ['physical', A.graphNodeLayerPhysical, 17, 1]].map(([layer, name, dy, top]) => svgEl('g', {
      class: 'egd-ontology-graph-layer',
      'pointer-events': 'all',
      onclick: ev => pressGround(ev),
      data: { testid: 'ontology-graph-layer', layer },
    },
    svgEl('rect', { x: String(vb.x + 14), y: String(groundLine + top), width: '48', height: '24', fill: 'transparent' }),
    svgEl('text', {
      x: String(vb.x + 24),
      y: String(groundLine + dy),
      fill: 'var(--egd-on-surface-variant, currentColor)',
      'font-size': String(Math.max(12, Math.round(11 / (gvm.fitScale || 1)))),
      'font-weight': '600',
    }, name))));
    const cameraGroup = svgEl('g', {
      class: 'egd-ontology-v2-camera',
      transform: visualGraphCameraTransform(cam, vb.width, vb.height, vb.x, vb.y, layoutMetrics),
      style: { transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' },
      data: {
        cameraSpace: 'visual-graph',
        zoom: cam.zoom.toFixed(2),
        panX: String(Math.round(cam.x)),
        panY: String(Math.round(cam.y)),
      },
    }, groundGroup, edgeGroup, nodeGroup);

    const syncCameraDom = () => {
      v2._graphNativeClick = null;
      cameraGroup.setAttribute('transform', visualGraphCameraTransform(cam, vb.width, vb.height, vb.x, vb.y, layoutMetrics));
      if (cameraGroup.dataset) {
        cameraGroup.dataset.zoom = cam.zoom.toFixed(2);
        cameraGroup.dataset.panX = String(Math.round(cam.x));
        cameraGroup.dataset.panY = String(Math.round(cam.y));
      }
      if (zoomLabelEl) zoomLabelEl.textContent = `${Math.round(cam.zoom * 100)}%`;
      joins?.redraw();
    };

    const updateNodeEdgesDom = (nodeId) => {
      const incident = edgesByNodeId.get(nodeId);
      if (!incident) return;
      for (let i = 0; i < incident.length; i += 1) {
        const entry = incident[i];
        const pathEl = entry.el;
        const edge = entry.edge;
        const a = livePos.get(edge.source);
        const b = livePos.get(edge.target);
        if (a && b) {
          const path = visualGraphCurvePath(a, b, edgeBendFor(edge));
          pathEl.setAttribute('d', path);
          entry.hitPath?.setAttribute('d', path);
          if (edge === labeledEdge) positionEdgeLabel(edge);
        }
      }
      joins?.redraw();
    };

    const onDragMove = (ev) => {
      if (!dragState || !ev) return;
      if (ev.type === 'pointermove') {
        dragState.seenPointerMove = true;
      } else if (ev.type === 'mousemove' && (dragState.inputMode === 'pointer' || dragState.seenPointerMove)) {
        return;
      }
      const dxScreen = (Number(ev.clientX) || 0) - dragState.startX;
      const dyScreen = (Number(ev.clientY) || 0) - dragState.startY;
      if (!dragState.moved && Math.hypot(dxScreen, dyScreen) <= 4) return;
      dragState.moved = true;
      if (dragState.kind === 'pan' && cameraGroup?.style) cameraGroup.style.transition = 'none';
      const scaleX = dragState.scaleX;
      const scaleY = dragState.scaleY;
      if (dragState.kind === 'pan') {
        cam.x = dragState.origPanX + dxScreen * scaleX;
        cam.y = dragState.origPanY + dyScreen * scaleY;
        syncCameraDom();
      } else if (dragState.kind === 'node') {
        const gdx = (dxScreen * scaleX) / Math.max(0.25, cam.zoom);
        const gdy = (dyScreen * scaleY) / Math.max(0.25, cam.zoom);
        const nx = dragState.origNodeX + gdx;
        const ny = dragState.origNodeY + gdy;
        livePos.set(dragState.nodeId, { x: nx, y: ny });
        Object.defineProperty(v2.graphNodeOffsets, dragState.nodeId, {
          value: {
            dx: dragState.origOffDx + gdx,
            dy: dragState.origOffDy + gdy,
          },
          writable: true,
          enumerable: true,
          configurable: true,
        });
        const gEl = nodeElMap.get(dragState.nodeId);
        if (gEl) gEl.setAttribute('transform', `translate(${nx.toFixed(1)} ${ny.toFixed(1)})`);
        updateNodeEdgesDom(dragState.nodeId);
      }
    };

    const onDragEnd = (ev) => {
      if (dragState?.moved) {
        cancelGraphPendingClick(v2);
        if (dragState.kind === 'node') {
          v2._suppressGraphNodeClick = dragState.nodeId;
          v2._lastGraphNodeDragAt = Date.now();
        } else {
          v2._suppressGraphBgClick = true;
        }
      } else if (dragState?.kind === 'node' && dragState.inputMode === 'pointer'
        && Number.isInteger(dragState.pointerId) && dragState.pointerId >= 0 && dragState.pointerId === ev.pointerId
        && dragState.pointerType === ev.pointerType && ev.isPrimary !== false && (ev.button == null || ev.button === 0)) {
        // A release belongs only to the click dispatched with that input. Expire
        // an unconsumed release, not the OS interval between completed clicks.
        const win = dragState.win;
        const previous = v2._graphNativeClick;
        const release = { nodeId: dragState.nodeId, id: ev.pointerId, type: ev.pointerType, x: ev.clientX, y: ev.clientY };
        releasedPointer = release;
        const expire = () => {
          if (releasedPointer !== release) return;
          release.clear();
          if (isCurrentGraph() && v2._graphNativeClick === previous) {
            v2._graphNativeClick = null;
            v2._lastGraphClickNodeId = null;
          }
        };
        const timer = setTimeout(expire, 0);
        release.clear = () => {
          releasedPointer = null;
          clearTimeout(timer);
          win?.removeEventListener?.('blur', expire);
        };
        win?.addEventListener?.('blur', expire);
      }
      stopActiveDrag();
    };

    const onDragCancel = () => {
      cancelGraphPendingClick(v2);
      stopActiveDrag();
    };

    const beginDrag = (stateObj, ev) => {
      if (!isCurrentGraph()) return;
      if (ev?.button != null && ev.button !== 0) {
        v2._graphNativeClick = null;
        return;
      }
      // Avoid double-binding when browser fires synthetic mousedown right after pointerdown
      if (ev?.type === 'mousedown' && dragState?.inputMode === 'pointer') return;
      // Drag suppression belongs to its own release, not to a future press.
      v2._suppressGraphNodeClick = null;
      v2._suppressGraphBgClick = false;
      if (dragState || releasedPointer || stateObj.kind !== 'node' || stateObj.nodeId !== v2._lastGraphClickNodeId) {
        v2._graphNativeClick = null;
      }
      releasedPointer?.clear();
      stopActiveDrag();
      const inputMode = ev?.type === 'pointerdown'
        ? 'pointer'
        : (ev?.type === 'mousedown' ? 'mouse' : 'any');
      const doc = stage?.ownerDocument || (typeof document !== 'undefined' ? document : null);
      const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
      // Sample SVG viewBox-to-CSS scale once on drag start to avoid per-pointermove forced SVG reflow.
      const startRect = svg?.getBoundingClientRect?.();
      const startScaleX = startRect && startRect.width > 0 ? vb.width / startRect.width : 1;
      const startScaleY = startRect && startRect.height > 0 ? vb.height / startRect.height : 1;
      dragState = {
        ...stateObj,
        inputMode,
        seenPointerMove: false,
        pointerId: ev?.isPrimary === false ? null : ev?.pointerId,
        pointerType: ev?.pointerType,
        doc,
        win,
        scaleX: startScaleX,
        scaleY: startScaleY,
        startX: Number(ev?.clientX) || 0,
        startY: Number(ev?.clientY) || 0,
        moved: false,
      };
      v2._stopVisualGraphDrag = stopActiveDrag;
      const deskState = deps?.state || win?.__egdesk?.state || null;
      if (deskState) deskState._ontologyGraphDragActive = true;
      toggleDragDocListeners(doc, 'addEventListener', inputMode);
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('blur', onDragCancel);
      }
    };

    const tryPromoteSubjectNode = (node) => {
      if (frameGraphByState.get(localState) !== graph) return false;
      if (!node || node.kind !== 'subject' || node.isLiveResource || !node.subjectId) return false;
      const nowMs = Date.now();
      if (dragState?.moved || (nowMs - (Number(v2._lastGraphNodeDragAt) || 0)) <= graphDoubleClickMs) return false;
      if (v2._lastGraphPromoteNodeId === node.id && (nowMs - (Number(v2._lastGraphPromoteAt) || 0)) <= 350) {
        return false;
      }
      stopActiveDrag();
      v2._lastGraphPromoteNodeId = node.id;
      v2._lastGraphPromoteAt = nowMs;
      cancelGraphPendingClick(v2);
      triggerPromoteFrameForSubject({
        visualGraph: gvm,
        localState,
        jump: true,
        hvm,
        graph,
        subjectId: node.subjectId,
        mapV2,
        targets: [stage, humanCard],
        promoteFrameHandler,
      });
      return true;
    };

    // OS click counts can span more than the layout hold window. Only compare
    // completed presses on the same live subject at the same screen position;
    // never extend the hold or retain a DOM node or a graph response across renders.
    const nativeClickSite = (node, ev, release) => {
      if (!release || release.nodeId !== node.id || node.kind !== 'subject' || !node.subjectId
        || (ev.detail !== 1 && ev.detail !== 2) || ev.isPrimary === false
        || ev.clientX !== release.x || ev.clientY !== release.y
        || (ev.pointerId != null && ev.pointerId !== release.id)
        || (ev.pointerType && ev.pointerType !== release.type)
        || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)
        || searchQuery || v2.searchQuery || v2.searchComposing || v2.viewMode !== 'graph' || v2.debugMode
        || frameGraphByState.get(localState) !== graph || recordLinks?.humanMapOn?.() !== true) return null;
      const target = nodeElMap.get(node.id);
      if (target.isConnected === false) return null;
      let position;
      if (target.getScreenCTM) {
        const matrix = target.getScreenCTM();
        if (!matrix) return null;
        position = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f];
        if (!position.every(Number.isFinite)) return null;
      } else {
        position = [target.getAttribute('transform'), cameraGroup.getAttribute('transform'), viewBoxAttr];
      }
      return [node.subjectId, release.id, release.type, ev.clientX, ev.clientY, ...position];
    };

    const activateGraphNode = (node, ev) => {
      ev?.stopPropagation?.();
      if (!isCurrentGraph()) return;
      const release = releasedPointer;
      release?.clear();
      const nowMs = Date.now();
      const dragClick = v2._suppressGraphNodeClick === node.id && ev?.type === 'click'
        && ev.detail !== 0 && nowMs - v2._lastGraphNodeDragAt <= graphDoubleClickMs;
      v2._suppressGraphNodeClick = null;
      if (dragClick) {
        cancelGraphPendingClick(v2);
        return;
      }
      const pointer = ev?.type === 'click' && ev.detail !== 0 && (ev.button == null || ev.button === 0);
      const site = pointer ? nativeClickSite(node, ev, release) : null;
      const previous = v2._graphNativeClick;
      const nativePair = ev?.detail === 2 && site && previous && site.length === previous.length
        && site.every((value, i) => value === previous[i]);
      const isSecondClick = pointer && v2.graphCardOpen && v2.graphSelectedNodeId === node.id
        && v2._lastGraphClickNodeId === node.id && (nowMs - v2._lastGraphClickAt <= graphDoubleClickMs || nativePair);
      if (isSecondClick && node.kind === 'subject' && !node.isLiveResource && node.subjectId) {
        if (tryPromoteSubjectNode(node)) return;
      }
      cancelGraphPendingClick(v2);
      // A rejected continuation cannot become click one of the next gesture.
      const firstClick = pointer && (ev.detail == null || ev.detail === 1);
      if (firstClick) {
        v2._lastGraphClickNodeId = node.id;
        v2._lastGraphClickAt = nowMs;
        if (ev.detail === 1) v2._graphNativeClick = site;
      }
      // Keep the newly opened detail out of the second click's path, including
      // already-selected subjects. Use client space so canvas zoom cancels out.
      const rect = pointer && node.kind === 'subject' ? svg.getBoundingClientRect?.() : null;
      v2._graphCardOpposite = Boolean(rect && (narrowGraphCard || ev.clientX < rect.left + rect.width / 2)
        && ev.clientY > rect.top + rect.height / 2);
      if (firstClick && node.kind === 'subject' && node.id !== gvm.focusedSubjectId) {
        const pending = { nodeId: node.id, hub: gvm.focusedSubjectId, relatedId: layoutRelatedId, query: searchQuery };
        v2._graphPendingClick = pending;
        pending.timer = setTimeout(() => {
          if (v2._graphPendingClick !== pending) return;
          v2._graphPendingClick = null;
          if (v2.graphCardOpen && v2.graphSelectedNodeId === node.id && !v2._stopVisualGraphDrag
            && String(v2.searchQuery || '').trim() === pending.query
            && humanCard?.isConnected !== false && humanCard?._ontologyGraph === graph
            && localState._mapV2 === v2 && v2.viewMode === 'graph' && !v2.debugMode
            && stage.querySelector?.('[data-testid="ontology-visual-graph"]')) humanRerender();
        }, graphDoubleClickMs + 10);
      }
      v2.graphSelectedNodeId = node.id;
      v2.graphCardOpen = true;
      Object.assign(v2, { graphHeld: true, graphHeldLine: null });
      if (!node.isLiveResource && node.subjectId && node.subjectId !== v2.humanSubjectId) {
        if (layoutModel?.productView) {
          // A second neighbour clicked during the hold can still belong to
          // the old hub, without any link to the first neighbour.
          v2.graphRelatedId = [v2.humanSubjectId, gvm.focusedSubjectId].find(peer =>
            peer && mapV2.productConceptView(graph, node.subjectId, peer)) || null;
        }
        v2.humanSubjectId = node.subjectId;
        v2.humanSelectedKey = null;
      }
      if ((node.kind === 'fact' || node.kind === 'part') && node.itemKey) {
        v2.humanSelectedKey = node.itemKey;
      }
      v2.humanMoreOpen = false;
      if (linksModule && ev?.type === 'keydown') redrawInPlace();
      else humanRerender();
    };

    const normalizeGraphDisplayLabel = (text) => {
      const raw = String(text || '');
      return typeof raw.normalize === 'function' ? raw.normalize('NFC') : raw;
    };

    const estimateTextPx = (text, fs) => {
      const s = normalizeGraphDisplayLabel(text);
      let px = 0;
      for (const ch of s) {
        const code = ch.codePointAt(0) || 0;
        if ((code >= 0x0300 && code <= 0x036F) || code === 0x200D || code === 0xFE0F || code === 0xFE0E) continue;
        if ((code >= 0x1100 && code <= 0x11FF) || (code >= 0x3000 && code <= 0x9FFF) || (code >= 0xAC00 && code <= 0xD7AF) || code >= 0x1F300) px += fs * 1.02;
        else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 37) px += fs * 0.78;
        else px += fs * 0.62;
      }
      return px;
    };
    const renderedLabelBoxes = [];

    for (const node of gvm.nodes) {
      const isSelected = node.isSelected === true;
      const palette = visualGraphNodeColors(node, isSelected);
      const isSearchMatch = node.isSearchMatch === true;
      const isDimmed = node.isDimmed === true;
      const isLiveRes = node.isLiveResource === true;
      const nodeOpacity = isDimmed
        ? (gvm.searchActive ? '0.24' : (isLiveRes ? '0.9' : GRAPH_REST))
        : '1';
      const accessibleLabel = [node.label, node.originalLabel].filter(Boolean).join(' · ');
      const children = [svgEl('title', {}, accessibleLabel)];

      let haloEl = null;
      if (isSearchMatch || isSelected || node.isFocused || node.conflictCount > 0 || node.hasDuplicatePeer) {
        const haloStroke = isSearchMatch
          ? 'var(--egdv-onto-graph-search-ink, var(--egd-primary-strong, currentColor))'
          : node.hasDuplicatePeer && !isSelected ? GRAPH_LINE : palette.ring;
        const haloDash = node.hasDuplicatePeer && !isSelected && !isSearchMatch ? '3 3' : null;
        haloEl = svgEl('circle', {
          class: `egd-ontology-graph-node-halo${isSearchMatch ? ' egd-ontology-graph-node-halo-search' : ''}`,
          cx: '0',
          cy: '0',
          r: String(node.radius + (isSearchMatch || isSelected ? 7 : 5)),
          fill: isSearchMatch ? 'var(--egdv-onto-graph-search-halo, transparent)' : palette.halo,
          stroke: haloStroke,
          'stroke-width': isSearchMatch ? '2.2' : (isSelected ? '1.8' : (node.conflictCount > 0 || node.hasDuplicatePeer ? '1.4' : '0')),
          ...(haloDash ? { 'stroke-dasharray': haloDash } : {}),
        });
        children.push(haloEl);
      }

      const dotEl = svgEl('circle', {
        class: 'egd-ontology-graph-node-dot',
        cx: '0',
        cy: '0',
        r: String(node.radius),
        fill: palette.fill,
        stroke: isSelected || isSearchMatch
          ? 'var(--egdv-onto-graph-node-inner-mark, var(--egd-surface-elevated, Canvas))'
          : palette.stroke,
        'stroke-width': isSelected || isSearchMatch ? '2.4' : '1.5',
      });
      children.push(dotEl);

      const countEl = node.kind === 'subject' && node.activeFactCount > 0 ? svgEl('text', {
        class: 'egd-ontology-graph-node-count',
        x: '0',
        y: '4',
        'text-anchor': 'middle',
        fill: palette.count,
        'font-size': '10',
        'font-weight': '700',
        style: { pointerEvents: 'none' },
      }, String(node.activeFactCount)) : null;
      if (countEl) children.push(countEl);

      const labelX = Number.isFinite(node.labelDx) ? node.labelDx : 0;
      const labelY = typeof mapV2?.resolveOntologyGraphLabelY === 'function'
        ? mapV2.resolveOntologyGraphLabelY(node)
        : (Number.isFinite(node.labelDy)
          ? node.labelDy
          : (node.radius + (node.kind === 'subject' ? 15 : (isLiveRes ? 16 : 14))));
      const subLabelGap = Number.isFinite(layoutMetrics?.subLabelLineGap) ? layoutMetrics.subLabelLineGap : 21;
      const labelAnchor = node.labelAnchor || 'middle';
      const labelFontSize = node.kind === 'subject'
        ? String(isSelected || isSearchMatch
          ? (layoutMetrics?.subjectFontSize ?? 15)
          : (layoutMetrics?.subjectRestFontSize ?? 14))
        : String(isLiveRes
          ? (layoutMetrics?.liveResourceFontSize ?? 13.5)
          : (layoutMetrics?.defaultFontSize ?? 13));
      const labelFsNum = Number(labelFontSize) || 13.5;
      const subFsNum = Number(layoutMetrics?.subLabelFontSize ?? 12.5) || 12.5;
      const hasSubLabel = Boolean(isLiveRes && node.subLabel);
      const displayShortLabel = normalizeGraphDisplayLabel(node.shortLabel);
      const displaySubLabel = hasSubLabel ? normalizeGraphDisplayLabel(node.subLabel) : '';
      const primaryW = estimateTextPx(displayShortLabel, labelFsNum);
      const subW = hasSubLabel ? estimateTextPx(displaySubLabel, subFsNum) : 0;
      const bgW = Math.ceil(Math.max(primaryW, subW) + 18);
      const bgTop = Math.round(labelY - labelFsNum - 2);
      const bgBottom = hasSubLabel ? Math.ceil(labelY + subLabelGap + 7) : Math.ceil(labelY + 5);
      const bgH = Math.max(16, bgBottom - bgTop);
      const bgX = labelAnchor === 'start'
        ? Math.round(labelX - 7)
        : (labelAnchor === 'end' ? Math.round(labelX - bgW + 7) : Math.round(labelX - bgW / 2));
      renderedLabelBoxes.push({
        nodeId: node.id,
        subjectId: node.subjectId || '',
        isSelected,
        x1: node.x + Math.min(-node.radius - 4, bgX),
        y1: node.y + Math.min(-node.radius - 4, bgTop),
        x2: node.x + Math.max(node.radius + 4, bgX + bgW),
        y2: node.y + Math.max(node.radius + 4, bgTop + bgH),
        // The name alone. A name under its dot is drawn a little lower than it is counted here.
        name: [bgX, bgTop, bgX + bgW, bgTop + bgH + (bgTop > 0 ? (isSelected || isLiveRes ? 7 : 3) : 0)],
      });
      const labelBgEl = svgEl('rect', {
        class: 'egd-ontology-graph-label-bg',
        x: String(bgX),
        y: String(bgTop),
        width: String(bgW),
        height: String(bgH),
        rx: '5',
        ry: '5',
        fill: 'var(--egdv-onto-graph-back, var(--egd-surface-elevated, #FAF7F2))',
        opacity: '1',
        style: { pointerEvents: 'none' },
      });
      children.push(labelBgEl);
      const labelEl = svgEl('text', {
        class: `egd-ontology-graph-node-label${isSelected ? ' egd-ontology-graph-node-label-selected' : ''}${isSearchMatch ? ' egd-ontology-graph-node-label-search' : ''}`,
        x: String(labelX),
        y: String(labelY),
        'text-anchor': labelAnchor,
        fill: 'var(--egdv-onto-on-surface, var(--egd-on-surface, currentColor))',
        'font-size': labelFontSize,
        'font-weight': node.kind === 'subject' || isLiveRes ? (isSelected || isSearchMatch ? '700' : '600') : '500',
        style: { pointerEvents: 'none' },
      }, displayShortLabel);
      children.push(labelEl);

      if (isLiveRes && node.subLabel) {
        const isMachine = node.kind === 'resource-machine';
        children.push(svgEl('text', {
          class: `egd-ontology-graph-node-sublabel ${isMachine ? 'egd-ontology-graph-node-sublabel-machine' : 'egd-ontology-graph-node-sublabel-quota'}`,
          x: String(labelX),
          y: String(labelY + subLabelGap),
          'text-anchor': labelAnchor,
          fill: isMachine
            ? 'var(--egdv-onto-graph-machine-ink, var(--egd-on-surface-variant, currentColor))'
            : 'var(--egdv-onto-graph-quota-ink, var(--egd-on-surface-variant, currentColor))',
          'font-size': String(layoutMetrics?.subLabelFontSize ?? 12.5),
          'font-weight': '600',
          style: { pointerEvents: 'none' },
          data: { resourceKind: node.kind },
        }, node.subLabel));
      }

      const links = relationRows.get(node.id);
      const gNode = svgEl('g', {
        class: `egd-ontology-graph-node egd-ontology-graph-node-${node.kind}${isSelected ? ' egd-ontology-graph-node-selected' : ''}${isSearchMatch ? ' egd-ontology-graph-node-search-match' : ''}${isDimmed ? ' egd-ontology-graph-node-dimmed' : ''}`,
        transform: `translate(${node.x.toFixed(1)} ${node.y.toFixed(1)})`,
        opacity: nodeOpacity,
        role: 'button',
        tabindex: '0',
        'aria-label': accessibleLabel,
        ...(links ? { 'aria-description': links.map(row => row.description).join('. ') } : {}),
        'aria-pressed': isSelected ? 'true' : 'false',
        style: { cursor: 'pointer' },
        data: {
          testid: 'ontology-graph-node',
          nodeId: node.id,
          nodeKind: node.kind,
          subjectId: node.subjectId || '',
          layer: node.layer,
          selected: isSelected ? 'true' : 'false',
          highlighted: node.isHighlighted ? 'true' : 'false',
          dimmed: isDimmed ? 'true' : 'false',
          searchMatch: isSearchMatch ? 'true' : 'false',
          ...(isLiveRes ? { liveResource: 'true' } : {}),
          ...(node.satelliteRing ? { satelliteRing: node.satelliteRing } : {}),
          ...(node.y > gvm.ground ? { onGround: 'true' } : {}),
        },
        onclick: (ev) => activateGraphNode(node, ev),
        // Both pointer clicks were already handled above, even across an SVG
        // rebuild. A trailing native dblclick is not a third activation.
        ondblclick: (ev) => ev?.stopPropagation?.(),
        onkeydown: (ev) => {
          if (ev?.isComposing || ev?.keyCode === 229) return;
          if (ev?.key === 'Enter' || ev?.key === ' ') {
            ev?.preventDefault?.();
            activateGraphNode(node, ev);
          }
        },
      }, ...children);

      const startNodeDrag = (ev) => {
        ev?.stopPropagation?.();
        const pos = livePos.get(node.id) || { x: node.x, y: node.y };
        const off = Object.prototype.hasOwnProperty.call(v2.graphNodeOffsets, node.id) ? v2.graphNodeOffsets[node.id] : { dx: 0, dy: 0 };
        beginDrag({
          kind: 'node',
          nodeId: node.id,
          origNodeX: pos.x,
          origNodeY: pos.y,
          origOffDx: Number(off.dx) || 0,
          origOffDy: Number(off.dy) || 0,
        }, ev);
      };
      gNode.addEventListener?.('pointerdown', startNodeDrag);
      gNode.addEventListener?.('mousedown', startNodeDrag);

      nodeGroup.appendChild(gNode);
      nodeElMap.set(node.id, gNode);
      nodeRecordMap.set(node.id, {
        gNode,
        dotEl,
        labelEl,
        labelBgEl,
        haloEl,
        countEl,
        labelX,
        labelY,
        labelAnchor,
        subLabelGap,
        hasSubLabel,
        subW,
        lastFontSize: labelFontSize,
        lastStateKey: `${isSelected ? 1 : 0}${isSearchMatch ? 1 : 0}${isDimmed ? 1 : 0}${gvm.searchActive ? 1 : 0}`,
      });
    }

    const svg = svgEl('svg', {
      class: 'egd-ontology-svg egd-ontology-v2-svg',
      viewBox: viewBoxAttr,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': A.graphAriaLabel || ONTOLOGY_SURFACE_COPY.lensAriaLabel,
      style: { display: 'block', width: '100%', height: '100%', cursor: 'grab' },
      data: {
        testid: 'ontology-visual-graph-svg',
        nodeCount: String(gvm.nodes.length),
        edgeCount: String(gvm.edges.length),
        liveResourceCount: String(gvm.liveResourceCount || 0),
        searchActive: gvm.searchActive ? 'true' : 'false',
        searchMatches: String(gvm.searchMatchCount || 0),
      },
    }, bgRect, cameraGroup);

    const startPan = (ev) => {
      if (ev?.target?.closest?.('.egd-ontology-graph-node, .egd-ontology-graph-controls, .egd-ontology-graph-node-card')) return;
      ev?.stopPropagation?.();
      beginDrag({
        kind: 'pan',
        origPanX: cam.x,
        origPanY: cam.y,
      }, ev);
    };
    svg.addEventListener?.('pointerdown', startPan);
    svg.addEventListener?.('mousedown', startPan);

    const zoomLabelEl = el('span', {
      class: 'egd-ontology-graph-zoom-label',
      data: { testid: 'ontology-graph-zoom-label' },
      style: {
        fontSize: '11px',
        fontWeight: '600',
        padding: '0 6px',
        color: 'var(--egd-on-surface-variant, currentColor)',
      },
    }, `${Math.round(cam.zoom * 100)}%`);

    const applyGraphZoom = (factor, ev) => {
      ev?.stopPropagation?.();
      cam.zoom = clampVisualGraphZoom(Math.round(cam.zoom * factor * 100) / 100, layoutMetrics);
      syncCameraDom();
    };
    const resetGraphCamera = (ev) => {
      ev?.stopPropagation?.();
      cam.x = 0;
      cam.y = 0;
      cam.zoom = 1;
      syncCameraDom();
    };

    const controlsEl = el('div', {
      class: 'egd-ontology-graph-controls',
      role: 'group',
      'aria-label': A.graphFit || '',
      data: { testid: 'ontology-graph-controls' },
      style: {
        position: 'absolute',
        right: '12px',
        bottom: '12px',
        zIndex: '4',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        padding: '4px',
        borderRadius: '999px',
        border: '1px solid var(--egdv-edge, var(--egd-outline, rgba(128,128,128,0.28)))',
        background: 'var(--egdv-onto-surface-elevated, var(--egd-surface-elevated, var(--egd-surface, #ffffff)))',
      },
    },
      el('button', {
        type: 'button',
        class: 'egd-ontology-human-filter-btn egd-ontology-graph-ctrl-btn',
        title: A.graphZoomOut || '-',
        'aria-label': A.graphZoomOut || '-',
        data: { testid: 'ontology-graph-zoom-out' },
        onclick: (ev) => applyGraphZoom(1 / 1.2, ev),
      }, '\u2212'),
      zoomLabelEl,
      el('button', {
        type: 'button',
        class: 'egd-ontology-human-filter-btn egd-ontology-graph-ctrl-btn',
        title: A.graphZoomIn || '+',
        'aria-label': A.graphZoomIn || '+',
        data: { testid: 'ontology-graph-zoom-in' },
        onclick: (ev) => applyGraphZoom(1.2, ev),
      }, '+'),
      el('button', {
        type: 'button',
        class: 'egd-ontology-human-filter-btn egd-ontology-graph-ctrl-btn',
        title: A.graphFit || '',
        'aria-label': A.graphFit || '',
        data: { testid: 'ontology-graph-fit' },
        onclick: resetGraphCamera,
      }, A.graphFit || ''),
    );

    const summaryBase = gvm.productIndex && A.graphProductNeighbors
      ? A.graphProductNeighbors(gvm.productIndex.edges.length, gvm.edgeCount)
      : typeof A.graphFocusSummary === 'function'
        ? A.graphFocusSummary(gvm.subjectCount, gvm.edgeCount, gvm.totalSubjectCount)
        : `${gvm.subjectCount} / ${gvm.edgeCount}`;
    const liveSummaryBit = gvm.liveResourceCount > 0 && typeof A.graphLiveResourcesCount === 'function'
      ? A.graphLiveResourcesCount(gvm.liveResourceCount)
      : '';
    const buildSummaryTailEl = (model) => {
      const sBit = model.searchActive
        ? (model.searchMatchCount > 0
          ? (typeof A.graphSearchMatches === 'function' ? A.graphSearchMatches(model.searchMatchCount) : `${model.searchMatchCount}`)
          : (A.graphSearchNoMatch || ''))
        : '';
      if (sBit) {
        return el('span', {
          class: `egd-ontology-graph-search-badge${model.searchMatchCount > 0 ? ' egd-ontology-graph-search-badge-match' : ''}`,
          data: {
            testid: 'ontology-graph-search-summary',
            hasMatches: model.searchMatchCount > 0 ? 'true' : 'false',
          },
          style: {
            color: model.searchMatchCount > 0
              ? 'var(--egdv-onto-graph-search-ink, var(--egd-primary-strong, #394C58))'
              : 'var(--egd-on-surface-variant, currentColor)',
            fontWeight: '600',
            minWidth: '0',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          },
        }, sBit);
      }
      if ((!hvm?.compact || productDetail) && A.graphHint) {
        return el('span', {
          style: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0' },
        }, A.graphHint);
      }
      return null;
    };
    let summaryTailEl = buildSummaryTailEl(gvm);
    const summaryPill = el('div', {
      class: 'egd-ontology-graph-meta',
      data: { testid: 'ontology-graph-meta' },
      style: {
        position: 'absolute',
        left: '12px',
        top: '10px',
        zIndex: '3',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '8px',
        padding: '4px 10px',
        borderRadius: '999px',
        fontSize: '11px',
        border: '1px solid var(--egdv-quiet-edge, var(--egd-outline, rgba(128,128,128,0.22)))',
        background: 'var(--egd-surface-elevated, var(--egd-surface, #ffffff))',
        maxWidth: 'calc(100% - 24px)',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        color: 'var(--egd-on-surface-variant, currentColor)',
        pointerEvents: 'none',
      },
    },
      el('strong', { style: { color: 'var(--egd-on-surface, currentColor)', flexShrink: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis' } },
        [summaryBase, liveSummaryBit].filter(Boolean).join(' \u00B7 ')),
      ...(summaryTailEl ? [summaryTailEl] : []),
    );

    // Calm floating Korean node card when a node is clicked
    let floatingCardEl = null;
    const selectedNode = v2.graphCardOpen === true ? gvm.selectedNode : null;
    if (selectedNode) {
      const collapseDetail = () => {
        cancelGraphPendingClick(v2);
        v2.graphCardOpen = false;
        v2.humanSelectedKey = null;
        v2.jumpMissingKey = null;
        v2.forbidConfirmKey = null;
        humanRerender();
        const nodes = stage.querySelectorAll?.('[data-testid="ontology-graph-node"]') || [];
        Array.from(nodes).find(node => node?.dataset?.nodeId === selectedNode.id)?.focus?.({ preventScroll: true });
      };
      const links = relationRows.get(selectedNode.id) || [];
      const layerLabel = selectedNode.layer === 'physical'
        ? (A.graphNodeLayerPhysical || '')
        : selectedNode.layer === 'mixed'
          ? (A.graphNodeLayerMixed || '')
          : (A.graphNodeLayerVirtual || '');
      const kindLabel = selectedNode.kind === 'resource-machine'
        ? (A.graphNodeKindMachine || A.resourceTimelineMachineDefaultLabel || '')
        : selectedNode.kind === 'resource-quota'
          ? (A.graphNodeKindQuota || A.resourceTimelineQuotaDefaultLabel || '')
          : selectedNode.kind === 'part'
            ? (A.graphNodeKindPart || '')
            : selectedNode.kind === 'fact'
              ? (A.graphNodeKindFact || '')
              : (A.graphNodeKindSubject || '');
      // The line under this one already gives the reading and counts down to the reset. A protected balance is said nowhere else.
      const liveBadge = [A.resourceTimelineLiveBadge, A.resourceTimelinePerishableBadge].includes(selectedNode.liveBadge) ? '' : selectedNode.liveBadge;
      const productLayer = selectedNode.layer === 'physical'
        ? A.productLayerPhysical : selectedNode.layer === 'mixed' ? A.productLayerMixed : A.productLayerVirtual;
      const metaBits = productDetail ? [productLayer] : [
        selectedNode.originalLabel || '',
        kindLabel,
        selectedNode.isLiveResource ? (liveBadge || '') : '',
        layerLabel,
        !links.length && typeof A.graphNodeFactsCount === 'function' && selectedNode.kind === 'subject' ? A.graphNodeFactsCount(selectedNode.activeFactCount) : '',
        // Nothing records a link to a live reading, so its count could only ever say 0.
        typeof A.graphNodeLinksCount === 'function' && !selectedNode.isLiveResource && !links.length ? A.graphNodeLinksCount(selectedNode.neighborCount) : '',
      ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

      const cardActions = [];
      if (selectedNode.isLiveResource) {
        if ((openResourceBriefHandler || openBriefHandler) && typeof mapV2.buildResourceTimelineModel === 'function' && typeof mapV2.buildResourceTimelineVisualBrief === 'function') {
          cardActions.push(el('button', {
            type: 'button',
            class: 'egd-ontology-human-filter-btn egd-ontology-graph-card-action egd-ontology-resource-timeline-brief-btn',
            title: openResourceBriefHandler ? (A.resourceTimelineBriefHint || '') : (A.briefSummaryHint || ''),
            data: {
              testid: 'ontology-graph-resource-brief',
              nodeId: selectedNode.id,
              mode: openResourceBriefHandler ? 'resource' : 'summary',
            },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              launchResourceTimelineVisualBrief({ mapV2, graph, v2, openResourceBriefHandler, openBriefHandler });
            },
          }, A.resourceTimelineBriefBtn || A.briefSummary || ''));
        }
        if (typeof onOpenResourceTimeline === 'function' && (A.viewSwitchTimeline || A.resourceTimelinePill)) {
          cardActions.push(el('button', {
            type: 'button',
            class: 'egd-ontology-human-filter-btn egd-ontology-graph-card-action',
            data: { testid: 'ontology-graph-open-timeline', nodeId: selectedNode.id },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              onOpenResourceTimeline(ev);
            },
          }, A.viewSwitchTimeline || A.resourceTimelinePill));
        }
      } else {
        if (selectedNode.subjectId && graph?.readerOnly !== true) {
          cardActions.push(el('button', {
            type: 'button',
            class: 'egd-ontology-human-filter-btn egd-ontology-graph-card-action',
            title: ENTITY_FRAME_PROMOTE_COPY.hint,
            data: { testid: 'ontology-graph-promote-frame', subjectId: selectedNode.subjectId },
            disabled: frameGraphByState.get(localState) !== graph,
            onclick: (ev) => {
              ev?.stopPropagation?.();
              cancelGraphPendingClick(v2);
              triggerPromoteFrameForSubject({
                hvm,
                graph,
                localState,
                subjectId: selectedNode.subjectId,
                visualGraph: gvm,
                mapV2,
                targets: [ev?.currentTarget, stage, humanCard],
                promoteFrameHandler,
              });
            },
          }, ENTITY_FRAME_PROMOTE_COPY.label));
        }
        if (selectedNode.mergePeer && graph?.windowLog === true && A.mergeAction) {
          const mergeTargetId = selectedNode.mergeNodeId || selectedNode.subjectId;
          cardActions.push(createMergeSubjectButton({
            stage,
            localState,
            v2,
            mapV2,
            humanRerender,
            targetId: mergeTargetId,
            focusSubjectId: selectedNode.subjectId,
            targetLabel: selectedNode.label,
            sourceId: selectedNode.mergePeer.id,
            sourceLabel: selectedNode.mergePeer.label,
            className: 'egd-ontology-human-filter-btn egd-ontology-graph-card-action',
            testid: 'ontology-graph-merge-btn',
          }));
        }
        if (selectedNode.subjectId && typeof onOpenListForSubject === 'function' && A.graphNodeOpenList) {
          cardActions.push(el('button', {
            type: 'button',
            class: 'egd-ontology-human-filter-btn egd-ontology-graph-card-action',
            data: { testid: 'ontology-graph-open-list', subjectId: selectedNode.subjectId },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              onOpenListForSubject(selectedNode.subjectId);
            },
          }, A.graphNodeOpenList));
        }
      }

      let desktopCardPlacement = v2._graphCardOpposite
        ? { right: '12px', bottom: '56px' }
        : { left: '12px', bottom: '12px' };
      let desktopCardMaxHeight = links.length ? 'min(380px, calc(100% - 104px))' : 'min(260px, calc(100% - 64px))';
      if (!narrowGraphCard && !productDetail) {
        const boxW = stageW > 0 ? stageW : 920;
        const boxH = stageH > 0 ? Math.max(260, stageH - 80) : 440;
        const svgScale = vb.width > 0 && vb.height > 0 ? Math.min(boxW / vb.width, boxH / vb.height) : 1;
        const offX = (boxW - vb.width * svgScale) * 0.5;
        const offY = (boxH - vb.height * svgScale) * 0.5;
        const projX = (sx) => offX + ((vbCx + (sx - vbCx) * cam.zoom + cam.x) - vb.x) * svgScale;
        const projY = (sy) => offY + ((vbCy + (sy - vbCy) * cam.zoom + cam.y) - vb.y) * svgScale;
        const stageBoxes = renderedLabelBoxes.map((b) => ({
          x1: projX(b.x1) - 8,
          y1: projY(b.y1) - 8,
          x2: projX(b.x2) + 8,
          y2: projY(b.y2) + 8,
          weight: (b.isSelected || (selectedNode.subjectId && b.subjectId === selectedNode.subjectId)) ? 6 : 1,
        }));
        const cardW = links.length ? Math.min(276, Math.max(222, Math.round(boxW * 0.195)))
          : Math.min(300, Math.max(240, Math.round(boxW * 0.31)));
        const fullH = links.length ? Math.min(380, boxH - 104, 124 + 36 * links.length)
          : Math.min(246, Math.max(170, Math.round(boxH * 0.5)));
        const minFitH = 148;
        const overlapFor = (x1, y1, x2, y2) => {
          let total = 0;
          for (const b of stageBoxes) {
            const ix = Math.max(0, Math.min(x2, b.x2) - Math.max(x1, b.x1));
            const iy = Math.max(0, Math.min(y2, b.y2) - Math.max(y1, b.y1));
            if (ix > 0 && iy > 0) total += ix * iy * b.weight;
          }
          return total;
        };
        const buildSlot = (edge, style, x1, x2, anchorY, dir, tie) => {
          const y1Full = dir > 0 ? anchorY : anchorY - fullH;
          const y2Full = dir > 0 ? anchorY + fullH : anchorY;
          const fullOverlap = overlapFor(x1, y1Full, x2, y2Full);
          if (fullOverlap === 0) {
            return { style, overlap: 0, maxH: null, heightPenalty: 0, tie };
          }
          // Compute exact obstacle-free vertical clearance inside [x1, x2]
          let clearH = fullH;
          for (const b of stageBoxes) {
            if (Math.min(x2, b.x2) <= Math.max(x1, b.x1)) continue;
            if (dir > 0 && b.y2 > anchorY) {
              clearH = Math.min(clearH, Math.floor(b.y1 - anchorY - 6));
            } else if (dir < 0 && b.y1 < anchorY) {
              clearH = Math.min(clearH, Math.floor(anchorY - b.y2 - 6));
            }
          }
          if (clearH >= minFitH && clearH < fullH) {
            const y1Fit = dir > 0 ? anchorY : anchorY - clearH;
            const y2Fit = dir > 0 ? anchorY + clearH : anchorY;
            const fitOverlap = overlapFor(x1, y1Fit, x2, y2Fit);
            if (fitOverlap < fullOverlap) {
              return { style, overlap: fitOverlap, maxH: `${clearH}px`, heightPenalty: (fullH - clearH) * 0.001, tie };
            }
          }
          return { style, overlap: fullOverlap, maxH: null, heightPenalty: 0, tie };
        };
        const slots = v2._graphCardOpposite
          ? [
            buildSlot('br', { right: '12px', bottom: '56px' }, boxW - 12 - cardW, boxW - 12, boxH - 56, -1, 0),
            buildSlot('tr', { right: '12px', top: '12px' }, boxW - 12 - cardW, boxW - 12, 12, 1, 1),
          ]
          : [
            buildSlot('bl', { left: '12px', bottom: links.length ? '56px' : '12px' }, 12, 12 + cardW, boxH - (links.length ? 56 : 12), -1, links.length ? 3 : 0),
            buildSlot('tr', { right: '12px', top: '12px' }, boxW - 12 - cardW, boxW - 12, 12, 1, 1),
            buildSlot('tl', { left: '12px', top: '44px' }, 12, 12 + cardW, 44, 1, links.length ? 0 : 2),
            buildSlot('br', { right: '12px', bottom: '56px' }, boxW - 12 - cardW, boxW - 12, boxH - 56, -1, 3),
          ];
        let bestSlot = slots[0];
        let bestScore = Infinity;
        for (const slot of slots) {
          const score = slot.overlap + slot.heightPenalty + slot.tie * 0.0001;
          if (score < bestScore) {
            bestScore = score;
            bestSlot = slot;
          }
        }
        desktopCardPlacement = links.length ? { ...bestSlot.style, width: cardW + 'px' } : bestSlot.style;
        if (bestSlot.maxH) desktopCardMaxHeight = bestSlot.maxH;
      }

      floatingCardEl = el('aside', {
        class: 'egd-ontology-graph-node-card egd-ontology-graph-detail',
        data: {
          testid: 'ontology-graph-node-card',
          nodeId: selectedNode.id,
          nodeKind: selectedNode.kind,
          subjectId: selectedNode.subjectId || '',
          ...(selectedNode.isLiveResource ? { liveResource: 'true' } : {}),
          ...(narrowGraphCard ? { compactCard: 'true' } : {}),
        },
        style: {
          position: productDetail ? 'relative' : 'absolute',
          boxSizing: 'border-box',
          ...(productDetail
            ? { gridArea: 'detail', margin: '4px 10px 12px', minWidth: '0', minHeight: '0', overflowY: 'hidden' }
            : narrowGraphCard
            ? { left: '12px', right: '12px', ...(v2._graphCardOpposite ? { top: '44px', maxHeight: 'calc(50% - 52px)' }
              : { bottom: '56px', maxHeight: 'calc(100% - 104px)' }), overflowY: 'hidden' }
            : { ...desktopCardPlacement,
              maxWidth: '300px', maxHeight: desktopCardMaxHeight, overflowY: 'hidden' }),
          zIndex: '5',
          padding: '10px 12px',
          borderRadius: '12px',
          border: '1px solid var(--egdv-edge, var(--egd-outline, rgba(128,128,128,0.28)))',
          background: 'var(--egd-surface-elevated, var(--egd-surface, #ffffff))',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        },
        onclick: (ev) => ev?.stopPropagation?.(),
      },
        el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: '0', gap: '8px' } },
          el('strong', {
            class: 'egd-ontology-graph-node-card-title',
            dir: 'auto',
            data: { testid: 'ontology-graph-node-card-title' },
            style: { fontSize: '13px', color: 'var(--egd-on-surface, currentColor)', unicodeBidi: 'isolate' },
          }, selectedNode.label),
          el('button', {
            type: 'button',
            class: 'egd-ontology-human-ghost-btn',
            'aria-label': A.graphNodeClose || '',
            data: { testid: 'ontology-graph-node-card-close' },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              collapseDetail();
            },
          }, A.graphNodeClose || ''),
        ),
        ...(metaBits.length ? [el('div', {
          class: 'egd-ontology-graph-node-card-meta',
          data: { testid: 'ontology-graph-node-card-meta' },
          style: { fontSize: '11px', color: 'var(--egd-on-surface-variant, currentColor)' },
        }, metaBits.join(' \u00B7 '))] : []),
        ...(links.length && !selectedNode.isLiveResource && typeof A.graphRelationCounts === 'function' ? [el('div', {
          class: 'egd-ontology-graph-node-card-meta',
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', flexShrink: '0', fontSize: '11px', color: 'var(--egd-on-surface-variant, currentColor)' },
        }, el('span', { data: { testid: 'ontology-graph-node-card-counts' } },
          A.graphRelationCounts(new Set(links.map(row => row.peer)).size, links.length)),
        ...(productDetail && A.graphRelationsBelow ? [el('button', {
          type: 'button', data: { testid: 'ontology-graph-relations-page' },
          style: { visibility: 'hidden', flexShrink: '0', fontSize: '11px', padding: '2px 4px', minHeight: '24px', color: 'var(--egd-primary, currentColor)' },
        }, A.graphRelationsStart)] : []))] : []),
        el('div', {
          class: 'egd-ontology-graph-node-card-scroll',
          data: { testid: 'ontology-graph-node-card-scroll' },
          // The keyboard ring of a row reaches 4px out and is not cut off here.
          style: { flex: '1 1 auto', minHeight: '0', overflowY: 'auto', overscrollBehaviorY: 'contain', margin: '0 -4px', padding: '4px', scrollPaddingBlock: '4px', display: 'flex', flexDirection: 'column', gap: '6px' },
        },
          ...links.map(row => {
            const link = row.link;
            const button = el('button', {
              type: 'button',
              class: 'egd-ontology-graph-relation',
              data: { testid: 'ontology-graph-relation', source: link.source, target: link.target, relation: link.relation, peer: row.peer, relationKey: row.key },
              'aria-label': row.description,
              title: row.description,
              onclick: ev => selectRelation(row, ev),
            }, el('span', { dir: 'auto' }, labels.get(row.peer)),
            el('span', { class: 'egd-ontology-graph-facts' }, el('span', { dir: 'ltr' }, row.direction + ' ' + row.action)));
            productLinksByButton.set(button, row.links);
            return button;
          }),
          ...(Array.isArray(selectedNode.topSnippets) && selectedNode.topSnippets.length
            ? [el('div', {
              class: 'egd-ontology-graph-node-card-snippets',
              data: { testid: 'ontology-graph-node-card-snippets' },
              style: { display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '12px', color: 'var(--egd-on-surface, currentColor)' },
            }, ...selectedNode.topSnippets.slice(0, 3).map((snip) => el('div', {
              class: 'egd-ontology-graph-node-card-snippet',
              dir: 'auto',
              style: { unicodeBidi: 'isolate' },
            }, snip)))]
            : []),
          ...(!selectedNode.isLiveResource ? (() => {
            const section = buildCodeLinksSection({
              conceptId: selectedNode.subjectId || selectedNode.id,
              graph,
              v2,
              mapV2,
              stage,
              localState,
              humanCard,
              humanRerender,
              variant: 'graph-detail',
              triggerLoad: true,
            });
            return section ? [section] : [];
          })() : []),
        ),
        ...(cardActions.length ? [el('div', {
          class: 'egd-ontology-graph-node-card-actions',
          data: { testid: 'ontology-graph-node-card-actions' },
          style: { display: 'flex', flexShrink: '0', flexWrap: 'wrap', gap: '6px', paddingTop: '2px' },
        }, ...cardActions)] : []),
      );
      const escDoc = stage?.ownerDocument || (typeof document !== 'undefined' ? document : null);
      const escWin = escDoc?.defaultView || (typeof window !== 'undefined' ? window : null);
      if (escWin && typeof escWin.addEventListener === 'function') {
        const onGraphCardEsc = (ev) => {
          if (ev?.key !== 'Escape' || ev?.defaultPrevented || ev?.isComposing || ev?.keyCode === 229) return;
          if (stage?.inert || !v2.graphCardOpen || v2.viewMode !== 'graph' || v2.debugMode) return;
          if (humanCard && (humanCard.hidden || humanCard.isConnected === false)) return;
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          if (!letGoByKey()) collapseDetail();
        };
        const stopPaging = watchRelationPages(floatingCardEl, escWin, A);
        const stopCardEsc = () => {
          stopPaging?.();
          try { escWin.removeEventListener('keydown', onGraphCardEsc); } catch { /* ignore */ }
          if (v2._stopVisualGraphCardEsc === stopCardEsc) v2._stopVisualGraphCardEsc = null;
        };
        v2._stopVisualGraphCardEsc = stopCardEsc;
        escWin.addEventListener('keydown', onGraphCardEsc);
      }
    }

    const hub = gvm.selectedNodeId;
    if (relationRows.has(hub)) {
      const buttons = Array.from(floatingCardEl?.querySelectorAll?.('[data-testid="ontology-graph-relation"]') || []);
      for (const button of buttons) {
        const active = button.dataset.relationKey === pinnedRelation?.key;
        button.setAttribute('aria-pressed', String(active));
        if (active) button.dataset.relationActive = 'true';
        // Replacing the rows can fire pointerenter under a stationary mouse.
        button.addEventListener('pointermove', ev => {
          if (ev.movementX || ev.movementY) button.dataset.relationPreview = 'true';
        });
        button.addEventListener('pointerleave', () => { delete button.dataset.relationPreview; });
      }
      if (pinnedRelation) {
        const peer = pinnedRelation.peer;
        const selected = [...edgeElMap.values()].find(({ edge }) =>
          (edge.source === hub && edge.target === peer) || (edge.target === hub && edge.source === peer));
        if (selected) {
          const edge = selected.edge;
          const path = selected.el;
          path.dataset.relationActive = 'true';
          path.style.stroke = GRAPH_KEPT;
          path.style.strokeWidth = '4px';
          labeledEdge = edge;
          if (linksModule) edgeLabel.dataset.linkLine = edge.id;
          edgeLabel.textContent = pinnedRelation.action;
          edgeLabel.dataset.source = pinnedRelation.link.source;
          edgeLabel.dataset.target = pinnedRelation.link.target;
          positionEdgeLabel(edge);
        }
        const node = nodeElMap.get(peer);
        if (node) {
          node.dataset.relationActive = 'true';
          const dot = node.querySelector?.('.egd-ontology-graph-node-dot');
          if (dot?.style) {
            dot.style.fill = GRAPH_KEPT;
            dot.style.stroke = 'var(--egdv-onto-graph-rim, var(--egd-on-surface, currentColor))';
          }
        }
      }
    }

    // Give the relationship list its own space. A floating explanation can
    // hide the very neighbour it identifies, especially on a busy desk.
    const split = productDetail && floatingCardEl;
    if (split) {
      Object.assign(svg.style, { gridArea: 'plot', minWidth: '0', minHeight: '0' });
      controlsEl.style.gridArea = 'plot';
    }
    const wrap = el('section', {
      class: 'egd-ontology-visual-graph egd-ontology-graph-canvas',
      'aria-label': A.graphAriaLabel || '',
      data: {
        testid: 'ontology-visual-graph',
        ...(layoutModel?.productView ? { productView: 'true' } : {}),
        fullHeight: 'true',
        selectedNodeId: gvm.selectedNodeId || '',
        nodeCount: String(gvm.nodes.length),
        edgeCount: String(gvm.edges.length),
        liveResourceCount: String(gvm.liveResourceCount || 0),
        searchActive: gvm.searchActive ? 'true' : 'false',
        searchMatches: String(gvm.searchMatchCount || 0),
        ...(gvm.searchTopMatchNodeId ? { topMatchNodeId: gvm.searchTopMatchNodeId } : {}),
      },
      style: {
        position: 'relative',
        width: '100%',
        flex: '1 1 auto',
        height: '100%',
        ...(split ? {
          display: 'grid',
          gridTemplateAreas: (relationHeading ? '' : (stackDetail ? '"meta" ' : '"meta meta" ')) +
            (stackDetail ? '"plot" "detail"' : '"detail plot"'),
          gridTemplateColumns: stackDetail ? 'minmax(0, 1fr)' : (detailWidth + 20) + 'px minmax(0, 1fr)',
          gridTemplateRows: (relationHeading ? '' : '40px ') + 'minmax(0, 1fr)' + (stackDetail ? ' clamp(132px, 28%, 216px)' : ''),
        } : {}),
        minHeight: hvm?.compact ? '220px' : '240px',
        borderRadius: 'var(--egdv-onto-map-radius, 14px)',
        border: '1px solid var(--egd-outline, rgba(128,128,128,0.24))',
        background: 'var(--egd-surface-elevated, var(--egd-surface, transparent))',
        overflow: 'hidden',
        userSelect: 'none',
      },
    },
      svg,
      ...(relationHeading ? [] : [summaryPill]),
      ...(floatingCardEl ? [floatingCardEl] : []),
      controlsEl,
    );

    wrap.addEventListener?.('wheel', (ev) => {
      if (!ev) return;
      ev.stopPropagation?.();
      if (ev.target?.closest?.('.egd-ontology-graph-node-card')) return;
      ev.preventDefault?.();
      const dy = Number(ev.deltaY) || 0;
      if (dy === 0) return;
      const factor = dy < 0 ? 1.12 : (1 / 1.12);
      cam.zoom = clampVisualGraphZoom(Math.round(cam.zoom * factor * 100) / 100, layoutMetrics);
      syncCameraDom();
    }, { passive: false });

    // In-place live search patcher: updates SVG highlight/dim/halo/edge/camera/summary DOM without
    // destroying the SVG or detaching the search input (0 gBCR, 0 Stylo full-tree rebuild).
    const patchSearchInPlace = (nextGvm, nextSearchQuery) => {
      if (layoutModel?.productView) return false;
      if (!isCurrentGraph() || !nextGvm || nextGvm.isEmpty) return false;
      if (nextGvm.nodes.length !== nodeRecordMap.size || nextGvm.edges.length !== edgeElMap.size) return false;
      for (let i = 0; i < nextGvm.nodes.length; i += 1) {
        if (!nodeRecordMap.has(nextGvm.nodes[i].id)) return false;
      }
      for (let i = 0; i < nextGvm.edges.length; i += 1) {
        if (!edgeElMap.has(nextGvm.edges[i].id)) return false;
      }
      const prevQ = String(v2.graphLastCenteredQuery || '');
      if (nextSearchQuery !== prevQ) {
        cancelGraphPendingClick(v2);
        v2.graphLastCenteredQuery = nextSearchQuery;
        if (nextSearchQuery) {
          if (nextGvm.searchTopMatchNodeId) {
            const topPos = livePos.get(nextGvm.searchTopMatchNodeId);
            if (topPos) {
              const rawX = (vbCx - topPos.x) * cam.zoom;
              const rawY = (vbCy - topPos.y) * cam.zoom;
              const maxSoftX = Math.round(vb.width * 0.22);
              const maxSoftY = Math.round(vb.height * 0.16);
              let minPanX = -maxSoftX;
              let maxPanX = maxSoftX;
              let minPanY = -maxSoftY;
              let maxPanY = maxSoftY;
              const cb = nextGvm.contentBounds;
              if (cb && Number.isFinite(cb.minX) && Number.isFinite(cb.maxX) && Number.isFinite(cb.minY) && Number.isFinite(cb.maxY)) {
                const safeMinPanX = (vb.x + 18) - (vbCx + (cb.minX - vbCx) * cam.zoom);
                const safeMaxPanX = (vb.x + vb.width - 18) - (vbCx + (cb.maxX - vbCx) * cam.zoom);
                const safeMinPanY = (vb.y + 18) - (vbCy + (cb.minY - vbCy) * cam.zoom);
                const safeMaxPanY = (vb.y + vb.height - 18) - (vbCy + (cb.maxY - vbCy) * cam.zoom);
                minPanX = Math.max(-maxSoftX, Math.min(0, safeMinPanX));
                maxPanX = Math.min(maxSoftX, Math.max(0, safeMaxPanX));
                minPanY = Math.max(-maxSoftY, Math.min(0, safeMinPanY));
                maxPanY = Math.min(maxSoftY, Math.max(0, safeMaxPanY));
              }
              cam.x = Math.round(Math.max(minPanX, Math.min(maxPanX, rawX)));
              cam.y = Math.round(Math.max(minPanY, Math.min(maxPanY, rawY)));
            }
          }
        } else {
          cam.x = 0;
          cam.y = 0;
        }
        syncCameraDom();
      }
      if (svg.dataset) {
        svg.dataset.searchActive = nextGvm.searchActive ? 'true' : 'false';
        svg.dataset.searchMatches = String(nextGvm.searchMatchCount || 0);
      }
      if (wrap.dataset) {
        wrap.dataset.selectedNodeId = nextGvm.selectedNodeId || '';
        wrap.dataset.searchActive = nextGvm.searchActive ? 'true' : 'false';
        wrap.dataset.searchMatches = String(nextGvm.searchMatchCount || 0);
        if (nextGvm.searchTopMatchNodeId) wrap.dataset.topMatchNodeId = nextGvm.searchTopMatchNodeId;
        else delete wrap.dataset.topMatchNodeId;
      }
      for (let i = 0; i < nextGvm.edges.length; i += 1) {
        const edge = nextGvm.edges[i];
        const entry = edgeElMap.get(edge.id);
        const isHl = edge.isHighlighted === true;
        if (entry.lastHl === isHl && entry.lastSearchActive === nextGvm.searchActive) continue;
        entry.lastHl = isHl;
        entry.lastSearchActive = nextGvm.searchActive;
        const edgeStyle = visualGraphEdgeStyle(edge, isHl, nextGvm.searchActive);
        const p = entry.el;
        p.setAttribute('class', `egd-ontology-graph-edge egd-ontology-graph-edge-${edge.kind}${isHl ? ' egd-ontology-graph-edge-highlighted' : ''}`);
        p.setAttribute('stroke', edgeStyle.stroke);
        p.setAttribute('stroke-width', edgeStyle.strokeWidth);
        p.setAttribute('stroke-opacity', edgeStyle.strokeOpacity);
        if (p.dataset) p.dataset.highlighted = isHl ? 'true' : 'false';
      }
      for (let i = 0; i < nextGvm.nodes.length; i += 1) {
        const node = nextGvm.nodes[i];
        const rec = nodeRecordMap.get(node.id);
        const isSelected = node.isSelected === true;
        const isSearchMatch = node.isSearchMatch === true;
        const isDimmed = node.isDimmed === true;
        const nextStateKey = `${isSelected ? 1 : 0}${isSearchMatch ? 1 : 0}${isDimmed ? 1 : 0}${nextGvm.searchActive ? 1 : 0}`;
        if (rec.lastStateKey === nextStateKey) continue;
        rec.lastStateKey = nextStateKey;
        const isLiveRes = node.isLiveResource === true;
        const nodeOpacity = isDimmed
          ? (nextGvm.searchActive ? '0.24' : (isLiveRes ? '0.9' : GRAPH_REST))
          : '1';
        const gNode = rec.gNode;
        gNode.setAttribute('class', `egd-ontology-graph-node egd-ontology-graph-node-${node.kind}${isSelected ? ' egd-ontology-graph-node-selected' : ''}${isSearchMatch ? ' egd-ontology-graph-node-search-match' : ''}${isDimmed ? ' egd-ontology-graph-node-dimmed' : ''}`);
        gNode.setAttribute('opacity', nodeOpacity);
        gNode.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        if (gNode.dataset) {
          gNode.dataset.selected = isSelected ? 'true' : 'false';
          gNode.dataset.highlighted = node.isHighlighted ? 'true' : 'false';
          gNode.dataset.dimmed = isDimmed ? 'true' : 'false';
          gNode.dataset.searchMatch = isSearchMatch ? 'true' : 'false';
        }
        const palette = visualGraphNodeColors(node, isSelected);
        const needHalo = isSearchMatch || isSelected || node.isFocused || node.conflictCount > 0 || node.hasDuplicatePeer;
        if (needHalo) {
          const haloStroke = isSearchMatch
            ? 'var(--egdv-onto-graph-search-ink, var(--egd-primary-strong, currentColor))'
            : node.hasDuplicatePeer && !isSelected ? GRAPH_LINE : palette.ring;
          const haloDash = node.hasDuplicatePeer && !isSelected && !isSearchMatch ? '3 3' : null;
          const haloFill = isSearchMatch ? 'var(--egdv-onto-graph-search-halo, transparent)' : palette.halo;
          const haloCls = `egd-ontology-graph-node-halo${isSearchMatch ? ' egd-ontology-graph-node-halo-search' : ''}`;
          const haloR = String(node.radius + (isSearchMatch || isSelected ? 7 : 5));
          const haloSw = isSearchMatch ? '2.2' : (isSelected ? '1.8' : (node.conflictCount > 0 || node.hasDuplicatePeer ? '1.4' : '0'));
          if (!rec.haloEl) {
            rec.haloEl = svgEl('circle', {
              class: haloCls,
              cx: '0',
              cy: '0',
              r: haloR,
              fill: haloFill,
              stroke: haloStroke,
              'stroke-width': haloSw,
              ...(haloDash ? { 'stroke-dasharray': haloDash } : {}),
            });
            if (typeof gNode.insertBefore === 'function' && rec.dotEl?.parentNode === gNode) {
              gNode.insertBefore(rec.haloEl, rec.dotEl);
            } else {
              gNode.appendChild(rec.haloEl);
            }
          } else {
            rec.haloEl.setAttribute('class', haloCls);
            rec.haloEl.setAttribute('r', haloR);
            rec.haloEl.setAttribute('fill', haloFill);
            rec.haloEl.setAttribute('stroke', haloStroke);
            rec.haloEl.setAttribute('stroke-width', haloSw);
            if (haloDash) rec.haloEl.setAttribute('stroke-dasharray', haloDash);
            else rec.haloEl.removeAttribute?.('stroke-dasharray');
          }
        } else if (rec.haloEl) {
          rec.haloEl.remove?.();
          rec.haloEl = null;
        }
        rec.dotEl.setAttribute('fill', palette.fill);
        rec.countEl?.setAttribute('fill', palette.count);
        rec.dotEl.setAttribute('stroke', isSelected || isSearchMatch
          ? 'var(--egdv-onto-graph-node-inner-mark, var(--egd-surface-elevated, Canvas))'
          : palette.stroke);
        rec.dotEl.setAttribute('stroke-width', isSelected || isSearchMatch ? '2.4' : '1.5');
        const nextFontSize = node.kind === 'subject'
          ? String(isSelected || isSearchMatch
            ? (layoutMetrics?.subjectFontSize ?? 15)
            : (layoutMetrics?.subjectRestFontSize ?? 14))
          : String(isLiveRes
            ? (layoutMetrics?.liveResourceFontSize ?? 13.5)
            : (layoutMetrics?.defaultFontSize ?? 13));
        rec.labelEl.setAttribute('class', `egd-ontology-graph-node-label${isSelected ? ' egd-ontology-graph-node-label-selected' : ''}${isSearchMatch ? ' egd-ontology-graph-node-label-search' : ''}`);
        rec.labelEl.setAttribute('font-size', nextFontSize);
        rec.labelEl.setAttribute('font-weight', node.kind === 'subject' || isLiveRes ? (isSelected || isSearchMatch ? '700' : '600') : '500');
        if (rec.lastFontSize !== nextFontSize) {
          rec.lastFontSize = nextFontSize;
          const fsNum = Number(nextFontSize) || 13.5;
          const pW = estimateTextPx(rec.labelEl.textContent || node.shortLabel, fsNum);
          const bgW = Math.ceil(Math.max(pW, rec.subW) + 18);
          const bgTop = Math.round(rec.labelY - fsNum - 2);
          const bgBottom = rec.hasSubLabel ? Math.ceil(rec.labelY + rec.subLabelGap + 7) : Math.ceil(rec.labelY + 5);
          const bgH = Math.max(16, bgBottom - bgTop);
          const bgX = rec.labelAnchor === 'start'
            ? Math.round(rec.labelX - 7)
            : (rec.labelAnchor === 'end' ? Math.round(rec.labelX - bgW + 7) : Math.round(rec.labelX - bgW / 2));
          rec.labelBgEl.setAttribute('x', String(bgX));
          rec.labelBgEl.setAttribute('y', String(bgTop));
          rec.labelBgEl.setAttribute('width', String(bgW));
          rec.labelBgEl.setAttribute('height', String(bgH));
        }
      }
      const nextTail = buildSummaryTailEl(nextGvm);
      if (summaryTailEl && summaryTailEl.parentNode === summaryPill) {
        if (nextTail && typeof summaryPill.replaceChild === 'function') {
          summaryPill.replaceChild(nextTail, summaryTailEl);
        } else {
          summaryTailEl.remove?.();
          if (nextTail) summaryPill.appendChild(nextTail);
        }
      } else if (nextTail) {
        summaryPill.appendChild(nextTail);
      }
      summaryTailEl = nextTail;
      return true;
    };

    v2._stopGraphLinks?.();
    v2._stopGraphLinks = null;
    if (linksModule) {
      // Relations between two neighbours have no line of their own. They come out when one of the two is pointed at.
      const centre = livePos.get(gvm.focusedSubjectId);
      for (const [index, link] of [...new Map((gvm.between || []).map(l => [[l.source, l.target].sort().join('\n'), l])).values()].entries()) {
        const a = livePos.get(link.source), b = livePos.get(link.target);
        if (!a || !b) continue;
        const links = gvm.between.filter(l => (l.source === link.source && l.target === link.target) || (l.source === link.target && l.target === link.source));
        const words = layoutModel?.productView ? wordsFor({ ...link, relations: links }) : wordsFor({ ...link, links });
        joinedLines.push({ id: `between:${index}`, source: link.source, target: link.target, el: null, words, bend: centre ? linksModule.bendAround(a, b, centre, 56) : 0 });
      }
      // The map of the person's own memory has no list beside it: each dot tells what it is joined to.
      const nameOfDot = id => nodeById.get(id)?.label || '';
      for (const [id, dot] of nodeElMap) {
        if (relationRows.has(id)) continue;
        const told = joinedLines.filter(line => line.source === id || line.target === id)
          .flatMap(line => line.words.filter(word => !word.belongs || line.target === id).map(word => (word.from
            ? `${nameOfDot(word.from)} ${word.both || word.directed === false ? '↔' : '→'} ${nameOfDot(word.to)}`
            : nameOfDot(line.source === id ? line.target : line.source)) + ' · ' + word.word));
        if (told.length) dot.setAttribute('aria-description', told.join('. '));
      }
      const pinnedLine = labeledEdge ? { line: labeledEdge.id, el: edgeLabel } : null;
      const boxes = new Map(renderedLabelBoxes.map(box => [box.nodeId, box]));
      const dotAt = id => {
        const [box, ring] = ['dot', 'halo'].map(part => nodeElMap.get(id)?.querySelector?.(`.egd-ontology-graph-node-${part}`)?.getBoundingClientRect?.());
        return box?.width > 0 ? { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2, reach: Math.max(box.width, ring?.width || 0) / 2 } : null;
      };
      joins = linksModule.mountGraphLinks({
        root: stage, panel: wrap, scene: cameraGroup, under: edgeGroup, svgEl, dots: nodeElMap, lines: joinedLines,
        place: id => livePos.get(id),
        reachesTo: id => (nodeById.get(id)?.radius || 0) + (id === gvm.selectedNodeId ? 7 : 2),
        nameOf: id => {
          const at = livePos.get(id), [x1, y1, x2, y2] = boxes.get(id)?.name || [];
          return at && x2 !== undefined ? { x1: at.x + x1, y1: at.y + y1, x2: at.x + x2, y2: at.y + y2 } : null;
        },
        taken: () => gvm.nodes.map(node => {
          const box = boxes.get(node.id), at = livePos.get(node.id), dx = at.x - node.x, dy = at.y - node.y;
          return { id: node.id, x1: box.x1 + dx, y1: box.y1 + dy, x2: box.x2 + dx, y2: box.y2 + dy };
        }),
        measure: estimateTextPx,
        ground: gvm.ground,
        listFor: gvm.selectedNodeId,
        pinnedWord: pinnedLine,
        held: gvm.searchActive ? null : v2.graphHeld ? { node: gvm.selectedNodeId }
          : pinnedLine ? { line: pinnedLine.line, key: pinnedRelation.key }
            : v2.graphHeldLine ? { line: v2.graphHeldLine } : null,
        isCurrent: isCurrentGraph,
        // A dot is also a card on the Desk when a memory of it was recorded in a conversation that lies there, or a frame is about it.
        onPoint: shown => {
          const id = shown?.asked ? shown.about : null;
          recordLinks?.pointOnMap?.(stage, id ? { dot: { id, talks: nodeById.get(id)?.talks || [] }, at: () => dotAt(id) } : null);
        },
      });
      const stop = joins.destroy;
      v2._stopGraphLinks = () => { stop(); recordLinks?.pointOnMap?.(stage, null); };
      Object.defineProperty(wrap, '_egdMap', { enumerable: false, configurable: true, value: {
        dots: () => gvm.nodes.map(({ id, talks, kind, subjectId }) => ({ id, talks: talks || [], of: kind === 'subject' ? '' : subjectId || '' })),
        at: dotAt,
        point: ids => joins?.call(ids),
      } });
      Object.defineProperty(wrap, '_egdLetGo', { enumerable: false, configurable: true, value: letGoByKey });
    }

    Object.defineProperty(wrap, '_egdGraphLivePatch', {
      enumerable: false,
      configurable: true,
      value: {
        graph,
        resourceGraph: v2.resourceTimelineGraph || null,
        focusedSubjectId: gvm.focusedSubjectId || null,
        graphW,
        graphH,
        patchSearchInPlace,
      },
    });

    return { wrap, relationHeading };
  }
  // Transfer a pending search's unverified draft across DOM rebuilds without
  // exposing it in the rendered or serializable card state.
  const pendingWikiInteractions = new WeakMap();

  // The memory tab over what the upkeep put right in the background (flag EGDESK_MEMORY_UPKEEP; the bridge marks the graph with upkeep: true). Nothing is asked for without the mark, and
  // with it only while that tab is open: once for every graph that was read, and again when the person asks. Leaving the tab forgets all of it.
  const UPKEEP_NOTICE_ROWS = 3;
  function resetUpkeep(v2) {
    Object.assign(v2, { upkeepGen: (v2.upkeepGen || 0) + 1, upkeepVisit: {}, upkeepLoadedFor: null, upkeepNotices: [], upkeepHistory: null, upkeepFailed: false, upkeepTidied: false,
      upkeepBusy: null, upkeepReading: null, upkeepDismissing: new Set(), upkeepNote: null, wikiAgentId: null });
  }
  async function loadUpkeep(v2, graph, stage, rerender) {
    const gen = v2.upkeepGen = (v2.upkeepGen || 0) + 1;
    v2.upkeepLoadedFor = graph;
    const read = (path) => postOntologyAction(path, null).then((res) => (res.ok ? res.result : null), () => null);
    const [notices, history] = await Promise.all([read('upkeep/notices'), read('upkeep/history')]);
    if (gen !== v2.upkeepGen || v2.viewMode !== 'wiki' || stage.isConnected === false) return;
    if (Array.isArray(notices?.notices)) v2.upkeepNotices = notices.notices;
    if (history) v2.upkeepHistory = history;
    v2.upkeepFailed = !history;
    if (!v2.searchComposing) rerender();
  }
  const dismissUpkeepNotice = (id) => postOntologyAction(`upkeep/notices/${id}/dismiss`);
  async function confirmUpkeepNotice({ v2, H, rerender }, id) {
    const visit = v2.upkeepVisit, sending = v2.upkeepDismissing ||= new Set();
    if (sending.has(id)) return;
    sending.add(id);
    let seen = false;
    try {
      const res = await dismissUpkeepNotice(id);
      seen = res.ok || res.result?.code === 'ONTOLOGY_NOTICE_NOT_FOUND'; // already confirmed somewhere else
    } catch { /* it stays, and says so */ }
    sending.delete(id);
    if (visit !== v2.upkeepVisit) return;
    if (seen) v2.upkeepNotices = v2.upkeepNotices.filter((notice) => notice.id !== id);
    else v2.upkeepNote = { key: id, text: H.upkeepNoticeSeenFailed, tone: 'error' };
    rerender();
  }
  /** One at a time, until what was read after it is there: a history read before the next one would stand over the mark on that row. */
  async function undoUpkeep({ v2, H, stage, graph, rerender, reloadWiki }, row) {
    if (v2.upkeepBusy || !row.undo) return;
    const undo = row.undo, visit = v2.upkeepVisit;
    v2.upkeepBusy = row.key;
    v2.upkeepNote = null;
    rerender();
    let back = false, note = { key: row.key, text: H.upkeepUndoFailed, tone: 'error' };
    try {
      const res = await postOntologyAction(undo.path, undo.body), result = res.result;
      if (res.ok && (result?.status === 'restored' || result?.status === 'reverted')) { back = true; note = { key: row.key, text: undo.done, tone: 'ok' }; }
      else if (res.ok && (result?.status === 'noop' || result?.reason === 'already_reverted')) { back = true; note = null; } // brought back somewhere else: the mark on the row says it
      else if (result?.reason === 'changed_since' || result?.reason === 'not_latest') note = { ...note, text: H.upkeepChangedSince };
    } catch { /* the note says so */ }
    const here = visit === v2.upkeepVisit, stillHere = () => here && visit === v2.upkeepVisit;
    if (here) {
      if (back) row.source.undone = true;
      Object.assign(v2, { upkeepBusy: back ? row.key : null, upkeepNote: note });
      rerender();
    }
    if (!back) return;
    try {
      if (undo.kind !== 'page') await stage._ontologyReloadLog?.(); // the memory is in the other views again, also when the person went there meanwhile
      if (stillHere() && (undo.kind === 'page' || v2.upkeepLoadedFor === graph)) { // a new graph brought its own history
        v2.upkeepLoadedFor = null;
        if (undo.kind === 'page') await reloadWiki(); else rerender();
      }
      for (let read = null; stillHere() && v2.upkeepReading !== read;) await (read = v2.upkeepReading);
    } finally {
      if (stillHere()) {
        v2.upkeepBusy = null;
        if (!v2.searchComposing) rerender();
      }
    }
  }
  /** What stands over and in the list of the memory tab. keep(node) puts the focus back where it was when the node is drawn again. */
  function upkeepNoticeNodes(ctx, keep) {
    const v2 = ctx.v2, H = ctx.H, notices = v2.upkeepNotices || [], more = notices.length - UPKEEP_NOTICE_ROWS;
    if (!notices.length) return [];
    return [el('div', { class: 'egd-ontology-upkeep-notices', role: 'status' },
      ...notices.slice(0, UPKEEP_NOTICE_ROWS).map((notice) => el('div', { class: 'egd-ontology-upkeep-notice', data: { testid: 'ontology-upkeep-notice' } },
        el('span', { class: 'egd-ontology-upkeep-notice-text' }, String(notice.text || '')),
        ...upkeepNoteNodes(v2, notice.id),
        keep(el('button', {
          type: 'button', class: 'egd-ontology-human-filter-btn', data: { testid: 'ontology-upkeep-notice-dismiss', key: notice.id },
          onclick: (ev) => { ev?.stopPropagation?.(); void confirmUpkeepNotice(ctx, notice.id); },
        }, H.upkeepNoticeSeen)))),
      ...(more > 0 ? [el('span', { class: 'egd-ontology-upkeep-more', data: { testid: 'ontology-upkeep-notice-more' } }, H.upkeepNoticeMore(more))] : []))];
  }
  function upkeepNoteNodes(v2, key) {
    const note = v2.upkeepNote?.key === key ? v2.upkeepNote : null;
    return note ? [el('span', { class: 'egd-ontology-upkeep-note', role: note.tone === 'error' ? 'alert' : 'status', data: { testid: 'ontology-upkeep-note', tone: note.tone } }, note.text)] : [];
  }
  /** A row of buttons of which one is pressed. options: [{ key, label, on, press }] */
  function wikiChoiceNode({ label, testidOf, options }, keep) {
    return el('div', { class: 'egd-ontology-human-filters egd-ontology-upkeep-bar', role: 'group', 'aria-label': label }, ...options.map(({ key, label: text, on, press }) => keep(el('button', {
      type: 'button', class: 'egd-ontology-human-filter-btn', 'aria-pressed': on ? 'true' : 'false', data: { testid: testidOf(key), key },
      onclick: (ev) => { ev?.stopPropagation?.(); press(); },
    }, text))));
  }
  function upkeepListNodes(ctx, rows, keep) {
    const v2 = ctx.v2, H = ctx.H, query = String(v2.searchQuery || '').trim(), needle = query.toLowerCase();
    const shown = needle ? rows.filter((row) => [row.title, row.about, row.detail, row.reason].some((text) => text.toLowerCase().includes(needle))) : rows;
    const line = (testid, text, role = null) => el('div', { class: 'egd-ontology-human-empty', role, data: { testid } }, text);
    if (!v2.upkeepHistory && !v2.upkeepFailed) return [line('ontology-upkeep-loading', H.upkeepLoading, 'status')];
    const cards = shown.map((row) => {
      const busy = v2.upkeepBusy === row.key;
      return keep(el('article', { class: 'egd-ontology-wiki-row egd-ontology-upkeep-item', tabindex: '-1', data: { testid: 'ontology-upkeep-item', key: row.key } },
        el('div', { class: 'egd-ontology-wiki-row-main' },
          el('div', { class: 'egd-ontology-wiki-row-head' },
            el('span', { class: 'egd-ontology-human-owner-badge egd-ontology-upkeep-reason' }, row.reason),
            ...(row.about ? [el('span', { class: 'egd-ontology-upkeep-about' }, row.about)] : []),
            el('time', { class: 'egd-ontology-upkeep-when', datetime: row.at }, ctx.mapV2.formatHumanTime(row.at))),
          el('strong', { class: 'egd-ontology-wiki-row-title egd-ontology-upkeep-title' }, row.title),
          ...(row.detail ? [el('p', { class: 'egd-ontology-wiki-row-summary' }, row.detail)] : []),
          ...upkeepNoteNodes(v2, row.key)),
        el('div', { class: 'egd-ontology-wiki-row-actions' },
          ...(row.undone ? [el('span', { class: 'egd-ontology-upkeep-undone', data: { testid: 'ontology-upkeep-undone' } }, H.upkeepUndone)]
            : row.undo ? [keep(el('button', {
              type: 'button', class: 'egd-ontology-human-filter-btn', 'aria-label': H.upkeepUndoOf(row.title), 'aria-disabled': v2.upkeepBusy ? 'true' : null, // not disabled: the focus stays on it
              data: { testid: 'ontology-upkeep-undo', key: row.key },
              onclick: (ev) => { ev?.stopPropagation?.(); void undoUpkeep(ctx, row); },
            }, busy ? H.upkeepUndoing : H.upkeepUndo))] : []))));
    });
    return [
      ...(v2.upkeepFailed ? [line('ontology-upkeep-failed', H.upkeepFailed, 'alert')] : []),
      ...(cards.length ? [el('div', { class: 'egd-ontology-wiki-list', data: { testid: 'ontology-upkeep-panel' } }, ...cards)]
        : v2.upkeepHistory ? [line('ontology-upkeep-empty', needle && rows.length ? H.upkeepSearchEmpty(query) : H.upkeepEmpty)] : []),
    ];
  }

  function renderOntologyMapV2(stage, graph, localState) {
    const mapV2 = recordLinks?.mapV2Module?.() || null;
    if (!mapV2 || typeof mapV2.buildOntologyWorldModel !== 'function' || !mapV2.ONTOLOGY_MAP_V2_TEXT) return false;
    try { recordLinks?.syncEntityFramesFromOntology?.(graph, mapV2); } catch { /* ignore */ }
    const T = mapV2.ONTOLOGY_MAP_V2_TEXT;
    const v2 = ensureMapV2State(localState);
    if (v2._lastGraphClickNodeId && (v2.debugMode || v2.viewMode !== 'graph' || !v2.graphCardOpen
      || v2._lastGraphClickNodeId !== v2.graphSelectedNodeId)) cancelGraphPendingClick(v2);
    // Keep the live graph's handlers when a refresh reuses its DOM.
    const releaseGraph = () => {
      try { v2._stopVisualGraphDrag?.(); } catch { /* ignore */ }
      try { v2._stopVisualGraphCardEsc?.(); } catch { /* ignore */ }
    };
    if (v2.reloading && graph !== v2.reloadingGraph) {
      v2.reloading = false;
      v2.reloadingGraph = null;
    }
    if (v2.graphResourceLoading && v2.graphResourceLoadedFor && v2.graphResourceLoadedFor !== graph) {
      v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
      v2.graphResourceLoading = false;
      v2.graphResourceLoadedFor = null;
    }
    // EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN (W2; flag EGDESK_ONTOLOGY_HUMAN_MAP, default off):
    // Default human-readable memory card view with provenance jump; power-user debug view stays behind the debug toggle.
    const humanMapOn = recordLinks?.humanMapOn?.() === true
      && typeof mapV2.buildOntologyHumanModel === 'function'
      && Boolean(mapV2.ONTOLOGY_HUMAN_MAP_TEXT);
    if (humanMapOn) {
      const humanDesignOn = recordLinks?.designOn?.() === true;
      const humanRerender = () => renderOntologyMap(stage, graph, localState);
      const humanCard = stage.closest?.('.egd-ontology-card');
      if (humanCard) {
        humanCard.dataset.ontologyMapV2 = 'true';
        if (graph?.mapV2 === true) humanCard.dataset.ontologyHumanMap = 'true';
        else if (humanCard.dataset?.ontologyHumanMap !== undefined) delete humanCard.dataset.ontologyHumanMap;
        recordLinks?.fitCardToViewport?.(humanCard);
        bindMapV2AutoReload(humanCard, v2, stage);
      }
      const worldLoopOn = worldLoopEnabled(mapV2); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
      const worldLoopFocus = worldLoopOn ? worldLoopConsumeFocus(localState, v2) : { pendingFactIds: null, pendingSnapshotIds: null, pendingUsedItems: null, hasFocus: false }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
      const pendingConceptId = localState.pendingConceptId || localState.pendingShowConceptId || null;
      const pendingSnapshotId = localState.pendingSnapshotId || null;
      const pendingChangeId = localState.recordFocus?.changeId || null;
      if (pendingConceptId || pendingSnapshotId || pendingChangeId) {
        v2.debugMode = false;
        localState.pendingConceptId = null;
        localState.pendingShowConceptId = null;
        localState.pendingSnapshotId = null;
        if (localState.recordFocus) localState.recordFocus = null;
        if (worldLoopOn && !worldLoopFocus.hasFocus) v2.worldLoopUsedMemories = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
      }
      if (v2.debugMode !== true) {
        if (stage?._unifiedDebugDrawerHost === true) { recordLinks?.closeUnifiedDebugDrawer?.({ restoreFocus: true }); return true; } // EGDESK_UNIFIED_DEBUG_DRAWER (default off)
        const H = mapV2.ONTOLOGY_HUMAN_MAP_TEXT;
        const prevMain = stage.querySelectorAll?.('.egd-ontology-human-main')?.[0] || null;
        const savedMainTop = Number(prevMain?.scrollTop) || 0;
        const prevRelations = prevMain?.querySelector?.('.egd-ontology-graph-node-card-scroll');
        const savedRelationsTop = Number(prevRelations?.scrollTop) || 0;
        const savedRelationsNode = prevRelations?.parentNode?.dataset?.nodeId;
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        let restoreFocus = v2.pendingHumanFocus || null;
        v2.pendingHumanFocus = null;
        if (!restoreFocus && activeEl && stage.contains?.(activeEl)) {
          const activeTid = activeEl.dataset?.testid || '';
          if (activeTid === 'ontology-human-topic' && activeEl.dataset?.subjectId) {
            restoreFocus = { kind: 'topic', subjectId: activeEl.dataset.subjectId };
          } else if (activeEl.dataset?.readerKey) {
            restoreFocus = { kind: 'reader', focus: activeEl.dataset.readerKey };
          } else if (activeTid === 'ontology-human-debug-toggle') {
            restoreFocus = { kind: 'debug-toggle' };
          } else if (activeTid === 'ontology-human-search') {
            restoreFocus = { kind: 'search', start: activeEl.selectionStart, end: activeEl.selectionEnd };
          } else if (activeTid === 'ontology-agent-wiki-inspect') {
            restoreFocus = { kind: 'wiki-inspect', itemType: activeEl.dataset.itemType, entryId: activeEl.dataset.entryId };
          } else if (activeTid.startsWith('ontology-view-tab-') || activeTid === 'ontology-human-resource-timeline-toggle') {
            restoreFocus = { kind: 'view-tab', testid: activeTid };
          } else if (activeTid.startsWith('ontology-upkeep-') || activeTid === 'ontology-agent-wiki-agent') {
            restoreFocus = { kind: 'upkeep', testid: activeTid, key: activeEl.dataset.key || '' };
          } else if (activeTid === 'ontology-human-jump-source') {
            restoreFocus = { kind: 'jump' };
          } else if (activeTid === 'ontology-human-provenance-close') {
            restoreFocus = { kind: 'prov-close' };
          } else if (worldLoopOn && activeTid === 'ontology-loop-correct-talk') { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            restoreFocus = { kind: 'correct-talk' }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } else if (worldLoopOn && activeTid === 'ontology-loop-forbid-talk') { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            restoreFocus = { kind: 'forbid-talk' }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } else if (activeEl.dataset?.itemKey) {
            restoreFocus = { kind: 'item', itemKey: activeEl.dataset.itemKey };
          }
        }
        const observedWidth = Number(v2.humanObservedWidth) > 0 ? Number(v2.humanObservedWidth) : null;
        v2.humanObservedWidth = null;
        const stageWidth = observedWidth || Number(stage.clientWidth) || Number(humanCard?.clientWidth) || null;
        const inSideDock = Boolean(humanCard?.classList?.contains?.('egd-side-dock-card') || humanCard?.closest?.('#egd-side-dock'));
        const inStackPane = Boolean(inSideDock || humanCard?.closest?.('.egd-side-dock-stack-item, [data-layout="stack"]'));
        const factSplitActive = humanDesignOn && (typeof recordLinks?.factSplitOn === 'function' ? recordLinks.factSplitOn() === true : graph?.factSplit === true); // EGDESK_MEMBRAIN_FACT_SPLIT (default off)
        // Fast structural no-op guard for identical idempotent re-renders (avoids wiping 400+ SVG/HTML nodes & forcing Stylo flush).
        const computeFastGraphKey = (g) => {
          if (!g || typeof g !== 'object') return '0';
          const ns = Array.isArray(g.nodes) ? g.nodes : [];
          const es = Array.isArray(g.edges) ? g.edges : [];
          const cs = Array.isArray(g.changeLog) ? g.changeLog : (Array.isArray(g.logs) ? g.logs : []);
          let h = 2166136261;
          const step = (v) => {
            const s = String(v ?? '');
            for (let k = 0; k < s.length; k += 1) { h ^= s.charCodeAt(k); h = Math.imul(h, 16777619) >>> 0; }
            h ^= 31; h = Math.imul(h, 16777619) >>> 0;
          };
          step(ns.length); step(es.length); step(cs.length); step(g.updatedAt || ''); step(g.readerOnly);
          for (const f of Array.isArray(g.snapshots) ? g.snapshots : []) {
            step(f?.snapshotId); step(f?.timeSlice); step(f?.status); step(f?.evidenceAt); step(f?.continuesFrom);
          }
          for (const p of Array.isArray(g.occurrences) ? g.occurrences : []) {
            step(p?.refId); step(p?.snapshotId); step(p?.conceptId); step(p?.parentRef); step(p?.layer); step(p?.label); step(p?.order);
          }
          for (const e of Array.isArray(g.referenceEdges) ? g.referenceEdges : []) {
            step(e?.sourceRef); step(e?.relation); step(e?.targetRef);
          }
          for (const id of Array.isArray(g.productAccess?.nodes) ? g.productAccess.nodes : []) step(id);
          for (const id of Array.isArray(g.productAccess?.edges) ? g.productAccess.edges : []) step(id);
          for (const row of Array.isArray(g.readerEvidence) ? g.readerEvidence : []) {
            step(row?.refId); step(row?.snapshotId); step(row?.at); step(row?.state); step(row?.stale);
            step(row?.kind); step(row?.aspect); step(row?.environment); step(row?.source); step(row?.timeSlice);
            step(row?.provider); step(row?.feature); step(row?.version); step(row?.target);
            for (const s of Array.isArray(row?.statements) ? row.statements : []) {
              step(s?.source); step(s?.at); step(s?.state); step(s?.stale); step(s?.timeSlice); step(s?.aspect); step(s?.kind);
            }
          }
          for (let k = 0; k < ns.length; k += 1) {
            const n = ns[k];
            if (!n) continue;
            step(n.id); step(n.label); if (n.value !== undefined) step(n.value);
            if (n.prohibited) step('P'); if (n.supersededBy) step(n.supersededBy);
            if (n.expiredAt || n.shelvedAt) step(n.status); // put away or brought back by the upkeep (flag EGDESK_MEMORY_UPKEEP)
          }
          for (let k = 0; k < cs.length; k += 1) {
            const c = cs[k];
            if (!c) continue;
            step(c.changeId || c.id); if (c.reverted || c.revertedAt) step('R');
          }
          // #W67-1: Hash vpcSources metadata so P15 VPC purge/archive status updates never hit the idempotent skip guard.
          const vpcSources = g.vpcSources && typeof g.vpcSources === 'object' ? g.vpcSources : null;
          if (vpcSources) {
            const vpcKeys = Object.keys(vpcSources).sort();
            step(vpcKeys.length);
            for (let k = 0; k < vpcKeys.length; k += 1) {
              const vid = vpcKeys[k];
              const src = vpcSources[vid];
              step(vid);
              if (src && typeof src === 'object') {
                step(src.status || '');
                step(src.notice || '');
                step(src.label || '');
                step(src.purgedAt ?? '');
                step(src.archivedAt ?? '');
              }
            }
          }
          return `${ns.length}:${es.length}:${cs.length}:${h.toString(36)}`;
        };
        const computeRenderKey = () => {
          const offsetsStamp = v2.graphNodeOffsets ? Object.keys(v2.graphNodeOffsets).map((k) => `${k}:${v2.graphNodeOffsets[k]?.dx},${v2.graphNodeOffsets[k]?.dy}`).join(';') : '';
          return [
            computeFastGraphKey(graph),
            computeFastGraphKey(v2.resourceTimelineGraph),
            v2.viewMode || 'graph',
            v2.humanResourceTimeline === true ? 1 : 0,
            v2.humanSubjectId || '',
            v2.graphRelatedId || '',
            v2.graphRelationKey || '',
            v2.graphHeld ? 1 : 0,
            v2.graphHeldLine || '',
            v2.productFocus ? 1 : 0,
            v2.searchQuery || '',
            v2.humanFilter || 'all',
            v2.humanSliceFilter || 'all',
            v2.humanHideSuperseded === true ? 1 : 0,
            v2.humanSelectedKey || '',
            v2.humanLogsOpen === true ? 1 : 0,
            v2.forbidConfirmKey || '',
            v2.actionBusyKey || '',
            v2.graphSelectedNodeId || '',
            v2.graphCardOpen === true ? 1 : 0,
            v2._graphCardOpposite === true ? 1 : 0,
            v2._graphPendingClick ? `${v2._graphPendingClick.hub || ''}:${v2._graphPendingClick.nodeId || ''}` : '',
            v2._lastGraphClickAt || 0,
            v2.graphCamera ? `${v2.graphCamera.x},${v2.graphCamera.y},${v2.graphCamera.zoom}` : '',
            v2.humanMoreOpen === true ? 1 : 0,
            v2.quickAddOpen === true ? 1 : 0,
            v2.bannerNote?.text || '',
            v2.bannerNote?.tone || '',
            v2.bannerNote?.changeId || '',
            v2._secondaryBannerNote?.text || '',
            v2._secondaryBannerNote?.tone || '',
            v2._secondaryBannerNote?.forChangeId || '',
            v2.actionNote?.text || '',
            v2.actionNote?.tone || '',
            v2.roomId || 'all',
            v2.subjectId || '',
            v2.selectedKey || '',
            v2.logsOpen === true ? 1 : 0,
            v2.copiedSubjectId || '',
            v2.copiedItemKey || '',
            v2.reloading === true ? 1 : 0,
            v2.resourceTimelineLoading === true ? 1 : 0,
            v2.resourceTimelineOffline === true ? 1 : 0,
            stageWidth || 0,
            humanDesignOn ? 1 : 0,
            factSplitActive ? 1 : 0,
            worldLoopOn ? 1 : 0,
            inSideDock ? 1 : 0,
            inStackPane ? 1 : 0,
            offsetsStamp,
            localState.logBusy || '',
            localState.logNote?.text || '',
            v2.worldLoopHighlightedKeys?.size || 0,
            v2.worldLoopUsedMemories ? 1 : 0,
            v2._codeLinksRenderRev || 0,
            v2.relatedExpanded && v2.humanSubjectId && v2.relatedExpanded[v2.humanSubjectId] ? 1 : 0,
          ].join('|');
        };
        const computedRenderKey = computeRenderKey();
        const canSkipIdempotent = !pendingConceptId && !pendingSnapshotId && !pendingChangeId && !restoreFocus && !worldLoopFocus.hasFocus && !v2.resetHumanScroll && v2.viewMode !== 'wiki';
        if (canSkipIdempotent && stage._egdHumanRenderKey === computedRenderKey
          && stage.querySelector?.('[data-testid="ontology-human-map"]')) {
          return true;
        }
        releaseGraph();
        const pinnedTopicPeer = v2._graphRelationOrder?.hub === v2.humanSubjectId && v2._graphRelationOrder?.initialRelatedId
          ? v2._graphRelationOrder.initialRelatedId
          : (v2.graphRelatedId || null);
        const hvmOpts = { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          subjectId: v2.humanSubjectId,
          relatedId: pinnedTopicPeer,
          productFocus: v2.productFocus === true,
          selectedKey: v2.humanSelectedKey,
          pendingConceptId,
          pendingSnapshotId,
          pendingChangeId,
          resolveRoomName: typeof recordLinks?.roomNameFor === 'function' ? (cid) => recordLinks.roomNameFor(cid) : null,
          layoutWidth: stageWidth,
          ...(inSideDock ? { inSideDock: true } : {}),
          ...(v2.searchQuery ? { query: v2.searchQuery } : {}),
          ...(v2.humanFilter && v2.humanFilter !== 'all' ? { filter: v2.humanFilter } : {}),
          ...(v2.humanSliceFilter && v2.humanSliceFilter !== 'all' ? { sliceFilter: v2.humanSliceFilter } : {}),
          ...(v2.humanHideSuperseded === true ? { hideSuperseded: true } : {}),
          ...(factSplitActive ? { factSplit: true } : (graph?.factSplit === true ? { factSplit: false } : {})), // EGDESK_MEMBRAIN_FACT_SPLIT (default off)
        }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        const buildHvm = (opts) => (worldLoopOn ? mapV2.buildOntologyWorldLoopModel(graph, { ...opts, pendingFactIds: worldLoopFocus.pendingFactIds, pendingSnapshotIds: worldLoopFocus.pendingSnapshotIds, pendingUsedItems: worldLoopFocus.pendingUsedItems, sourceExists: typeof recordLinks?.sourceExists === 'function' ? (cid, aid) => recordLinks.sourceExists(cid, aid) : null }) : mapV2.buildOntologyHumanModel(graph, opts)); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        let hvm = buildHvm(hvmOpts); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        if (v2.humanFilter === 'conflicts' && hvm.totalConflictCount === 0 && v2.bannerNote?.tone === 'ok' && v2.bannerNote?.source !== 'copy') {
          v2.humanFilter = 'all';
          const clearedOpts = { ...hvmOpts };
          delete clearedOpts.filter;
          hvm = buildHvm(clearedOpts);
        }
        const barWrapMaxWidth = 840;
        v2.humanLayout = hvm.layout;
        v2.humanCompact = hvm.compact === true;
        v2.humanBarWrap = Boolean(inStackPane || hvm.compact || (stageWidth && stageWidth < barWrapMaxWidth));
        if (humanCard && !humanCard._humanResizeObserver && typeof ResizeObserver === 'function') {
          try {
            const narrowMax = Number(mapV2.ONTOLOGY_HUMAN_NARROW_MAX_WIDTH) || 740;
            const compactMax = Number(mapV2.ONTOLOGY_HUMAN_COMPACT_MAX_WIDTH) || 480;
            const resolveResizeRaf = () => {
              const win = stage?.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : null);
              const raf = typeof win?.requestAnimationFrame === 'function'
                ? win.requestAnimationFrame.bind(win)
                : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
              const caf = typeof win?.cancelAnimationFrame === 'function'
                ? win.cancelAnimationFrame.bind(win)
                : (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
              return { raf, caf };
            };
            const cancelResizeRenderRaf = () => {
              if (!v2._resizeRenderRaf) return;
              const rafApi = resolveResizeRaf();
              try { rafApi.caf?.(v2._resizeRenderRaf); } catch { /* ignore */ }
              v2._resizeRenderRaf = 0;
            };
            const ro = new ResizeObserver((entries) => {
              if (stage.inert || stage.isConnected === false || humanCard.isConnected === false || v2.debugMode === true) return;
              if (recordLinks?.humanMapOn?.() !== true) return;
              const last = entries?.[entries.length - 1];
              const w = Number(last?.contentRect?.width) || Number(stage.clientWidth) || Number(humanCard?.clientWidth) || 0;
              if (!(w > 0)) return;
              const docked = Boolean(humanCard?.classList?.contains?.('egd-side-dock-card') || humanCard?.closest?.('#egd-side-dock'));
              const nextLayout = (docked || w <= narrowMax) ? 'vertical' : 'horizontal';
              const nextCompact = docked || w <= compactMax;
              const nextBarWrap = docked || nextCompact || w < barWrapMaxWidth;
              if (nextLayout === v2.humanLayout && nextCompact === v2.humanCompact && nextBarWrap === v2.humanBarWrap) {
                cancelResizeRenderRaf();
                return;
              }
              v2.humanObservedWidth = w;
              const currentGraph = humanCard._ontologyGraph || graph;
              if (currentGraph?.mapV2 !== true) return;
              const rafApi = resolveResizeRaf();
              if (rafApi.raf) {
                if (v2._resizeRenderRaf) return;
                v2._resizeRenderRaf = rafApi.raf(() => {
                  v2._resizeRenderRaf = 0;
                  if (stage.inert || stage.isConnected === false || humanCard.isConnected === false || v2.debugMode === true) return;
                  if (recordLinks?.humanMapOn?.() !== true) return;
                  const latestW = Number(stage.clientWidth) || Number(humanCard?.clientWidth) || v2.humanObservedWidth || 0;
                  if (latestW > 0) v2.humanObservedWidth = latestW;
                  const latestGraph = humanCard._ontologyGraph || currentGraph;
                  if (latestGraph?.mapV2 === true) renderOntologyMap(stage, latestGraph, localState);
                });
              } else {
                renderOntologyMap(stage, currentGraph, localState);
              }
            });
            ro.observe(stage);
            humanCard._humanResizeObserver = ro;
            const prevCleanup = humanCard._mapV2Cleanup;
            humanCard._mapV2Cleanup = () => {
              cancelResizeRenderRaf();
              try { ro.disconnect(); } catch { /* ignore */ }
              humanCard._humanResizeObserver = null;
              prevCleanup?.();
            };
          } catch { /* ignore */ }
        }
        const prevHumanSubjectId = v2.humanSubjectId;
        // A read-only observation opens on the scene once. A user's later
        // switch to the graph survives refreshes and changes of subject.
        if (humanDesignOn && graph?.readerOnly === true && !prevHumanSubjectId && hvm.focusedTopic?.reader
            && v2.viewMode === 'graph' && !v2.humanResourceTimeline && !v2.searchQuery) {
          v2.viewMode = 'list';
          v2.prevNonTimelineViewMode = 'list';
        }
        if (worldLoopOn && worldLoopFocus.hasFocus && Array.isArray(hvm.highlightedKeys)) { v2.worldLoopHighlightedKeys = new Set(hvm.highlightedKeys); v2.worldLoopHighlightKey = hvm.selectedKey || ''; v2.worldLoopUsedMemories = Array.isArray(hvm.usedMemories) && hvm.usedMemories.length > 1 ? hvm.usedMemories : null; } // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        if (humanCard?._ontologyReloading === true && (pendingConceptId || pendingSnapshotId) && typeof mapV2.findSubjectAndItemForFocus === 'function') {
          const checkWorld = mapV2.buildOntologyWorldModel(graph, { roomId: 'all', subjectId: null, ...(factSplitActive ? { factSplit: true } : (graph?.factSplit === true ? { factSplit: false } : {})) });
          const hit = mapV2.findSubjectAndItemForFocus(checkWorld, { pendingConceptId, pendingSnapshotId, pendingChangeId });
          if (!hit?.subjectId) {
            localState.pendingConceptId = pendingConceptId;
            localState.pendingSnapshotId = pendingSnapshotId;
          }
        }
        if (pendingConceptId || pendingSnapshotId || pendingChangeId || worldLoopFocus.hasFocus) {
          v2.viewMode = 'list';
          v2.prevNonTimelineViewMode = 'list';
          v2.humanResourceTimeline = false;
        }
        if (hvm.focusedTopic && (pendingConceptId || pendingSnapshotId || pendingChangeId || worldLoopFocus.hasFocus || !v2.humanSubjectId)) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          v2.humanSubjectId = hvm.focusedTopic.id;
        }
        if ((pendingConceptId || pendingSnapshotId || pendingChangeId || worldLoopFocus.hasFocus) && hvm.selectedKey) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          v2.humanSelectedKey = hvm.selectedKey;
        } else if ((pendingConceptId || pendingSnapshotId || pendingChangeId) && hvm.focusedTopic && hvm.focusedTopic.id !== prevHumanSubjectId) {
          v2.humanSelectedKey = null;
        }
        if (worldLoopOn && worldLoopFocus.hasFocus && !restoreFocus) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          const focusItemKey = hvm.selectedKey || (Array.isArray(hvm.highlightedKeys) ? hvm.highlightedKeys[0] : null); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          if (focusItemKey) restoreFocus = { kind: 'world-loop-jump', itemKey: focusItemKey, subjectId: hvm.focusedTopic?.id || v2.humanSubjectId || null }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          else if (hvm.focusedTopic?.id) restoreFocus = { kind: 'topic', subjectId: hvm.focusedTopic.id }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        } // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        const humanButtonsByKey = new Map();
        const readerTargets = new Map();
        let wikiInspectFocusTarget = null;
        let upkeepFocusTarget = null;
        const humanButtonsOrder = [];
        const registerHumanBtn = (itemKey, node) => {
          if (!itemKey || !node) return;
          let list = humanButtonsByKey.get(itemKey);
          if (!list) { list = []; humanButtonsByKey.set(itemKey, list); }
          list.push(node);
          humanButtonsOrder.push(node);
        };
        let provenanceBackBtn = null;
        let provenanceCloseBtn = null;
        let provenanceJumpBtn = null;
        let provenanceCopyBtn = null;
        let humanMain = null;
        let humanRootEl = null;
        const worldLoopTalkRefs = { editDirectBtn: null, correctBtn: null, forbidBtn: null, forbidDirectBtn: null, forbidDirectConfirmBtn: null }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        const buildProvenanceChildren = (selected) => {
          provenanceBackBtn = null;
          provenanceCloseBtn = null;
          provenanceJumpBtn = null;
          provenanceCopyBtn = null;
          worldLoopTalkRefs.editDirectBtn = null;
          worldLoopTalkRefs.correctBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          worldLoopTalkRefs.forbidBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          worldLoopTalkRefs.forbidDirectBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          worldLoopTalkRefs.forbidDirectConfirmBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          if (!selected) return [];
          const prov = selected.provenance || {};
          const vpcProv = prov.vpcProvenance && typeof prov.vpcProvenance === 'object' ? prov.vpcProvenance : null;
          const isVpcPurged = vpcProv?.status === 'purged';
          const canJump = Boolean(!isVpcPurged && prov.canJump && typeof recordLinks?.openSource === 'function');
          if (hvm.compact && H.backToList) {
            provenanceBackBtn = el('button', {
              type: 'button',
              class: 'egd-ontology-human-prov-back',
              data: { testid: 'ontology-human-provenance-back' },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                const closedKey = selected.itemKey;
                selectHumanItem(null, ev);
                humanButtonsByKey.get(closedKey)?.[0]?.focus?.();
              },
            }, H.backToList);
          }
          provenanceCloseBtn = el('button', {
            type: 'button',
            class: 'egd-ontology-human-prov-close',
            'aria-label': H.closeProvenance,
            data: { testid: 'ontology-human-provenance-close' },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              const closedKey = selected.itemKey;
              selectHumanItem(null, ev);
              humanButtonsByKey.get(closedKey)?.[0]?.focus?.();
            },
          }, '\u00D7');
          const provChipDoc = resolveVpcChipDoc(stage);
          const vpcChipEl = vpcProv
            ? renderVpcProvenanceChip(provChipDoc, vpcProv, {
              onOpenSource: typeof recordLinks?.openVpcSource === 'function' ? recordLinks.openVpcSource : null,
            })
            : null;
          const vpcCandBadgeEl = vpcProv ? renderVpcCandidateBadge(provChipDoc, vpcProv) : null;
          const children = [
            ...(provenanceBackBtn ? [provenanceBackBtn] : []),
            el('div', { class: 'egd-ontology-human-prov-head' },
              el('div', { class: 'egd-ontology-human-prov-heading' },
                el('strong', { class: 'egd-ontology-human-prov-title', data: { testid: 'ontology-human-provenance-title' } }, selected.title),
                ...(worldLoopOn && selected.sourceDeleted && !prov.originLine ? [] : [el('span', { class: 'egd-ontology-human-prov-origin', data: { testid: 'ontology-human-provenance-origin' } }, prov.originLine || H.unknownRoom)]), // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
              ),
              provenanceCloseBtn,
            ),
            ...(vpcChipEl ? [el('div', { class: 'egd-ontology-human-prov-vpc', data: { testid: 'ontology-human-prov-vpc' } }, vpcChipEl, ...(vpcCandBadgeEl ? [vpcCandBadgeEl] : []))] : []),
          ];
          if (factSplitActive && selected.hasSplitFact === true && Array.isArray(prov.quotes) && prov.quotes.some((q) => q !== selected.title) && H.originalQuoteLabel) { // EGDESK_MEMBRAIN_FACT_SPLIT (default off)
            children.push(el('div', { class: 'egd-ontology-human-extras-label egd-ontology-human-prov-quote-label', data: { testid: 'ontology-human-provenance-quote-label' } }, H.originalQuoteLabel)); // EGDESK_MEMBRAIN_FACT_SPLIT (default off)
          } // EGDESK_MEMBRAIN_FACT_SPLIT (default off)
          for (const quote of Array.isArray(prov.quotes) ? prov.quotes : []) {
            children.push(el('blockquote', {
              class: 'egd-ontology-human-prov-quote',
              data: { testid: 'ontology-human-provenance-quote' },
            }, quote));
          }
          const directCtx = {
            canMutate: graph?.windowLog === true,
            onSelectItem: (key, ev) => {
              if (!key) return;
              if (v2.humanSelectedKey === key) return;
              selectHumanItem(key, ev);
            },
            onResolveConflict: (keepFactId, peerIds, mode) => {
              void resolveFactConflictAction(stage, localState, keepFactId, peerIds, humanRerender, mapV2, mode);
            },
            onForbidDirect: (factId) => {
              void forbidFactAction(stage, localState, factId, humanRerender, mapV2);
            },
            onEditDirect: (item, openerEl) => {
              if (!item?.factId) return;
              openQuickAddModal({
                stage,
                localState,
                hvm,
                mapV2,
                opener: openerEl || null,
                rerender: humanRerender,
                mode: 'edit',
                editFact: {
                  factId: item.factId,
                  factText: item.editValue || item.title || '',
                  timeSlice: item.timeSlice || 'present',
                  subjectId: hvm.focusedTopic?.id || null,
                  subjectTitle: hvm.focusedTopic?.label || '',
                },
              });
            },
          };
          const wlExtras = worldLoopOn ? worldLoopProvenanceExtras(selected, mapV2, v2, hvm.focusedTopic?.label || '', updateProvenancePane, worldLoopTalkRefs, directCtx) : []; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          let wlTalkNode = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          for (const node of wlExtras) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            if (node?.dataset?.testid === 'ontology-loop-talk-actions') wlTalkNode = node; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            else children.push(node); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          const provRevertBtn = selected.revertChangeId && graph?.windowLog === true
            ? el('button', {
              type: 'button',
              class: 'egd-ontology-human-log-btn',
              data: { testid: 'ontology-human-prov-revert', changeId: selected.revertChangeId },
              ...(localState.logBusy === selected.revertChangeId ? { disabled: true } : {}),
              onclick: (ev) => { ev?.stopPropagation?.(); void revertWindowLogEntry(stage, localState, selected.revertChangeId, humanRerender); },
            }, localState.logBusy === selected.revertChangeId ? H.revertingChange : H.revertChange)
            : null;
          const provCopyAgency = mapV2.ONTOLOGY_AGENCY_TEXT;
          const isProvCopied = Boolean(selected.itemKey && v2.copiedItemKey === selected.itemKey);
          const provCopyBtn = provCopyAgency?.copyFact
            ? el('button', {
              type: 'button',
              class: 'egd-ontology-human-prov-copy egd-ontology-human-log-btn',
              title: provCopyAgency.copyFactHint || '',
              data: {
                testid: 'ontology-human-prov-copy',
                itemKey: selected.itemKey || '',
                copied: isProvCopied ? 'true' : 'false',
              },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                let copyText = '';
                try {
                  const rawCopyText = typeof mapV2.formatSingleMemoryCopyText === 'function'
                    ? mapV2.formatSingleMemoryCopyText(selected, hvm.focusedTopic?.label || '')
                    : String(selected.title || '');
                  copyText = redactOntologyCopyText(rawCopyText);
                } catch {
                  copyText = '';
                }
                if (!copyText) return;
                const copyTextHandler = typeof recordLinks?.copyText === 'function' ? recordLinks.copyText : null;
                const seq = (v2._copyProvSeq || 0) + 1;
                v2._copyProvSeq = seq;
                const targetItemKey = selected.itemKey;
                const clickedBtn = ev?.currentTarget || provCopyBtn;
                const activeAtClick = typeof document !== 'undefined' ? document.activeElement : null;
                performOntologyCopyText(copyText, copyTextHandler, (ok, isAsync) => {
                  if (
                    v2._copyProvSeq !== seq
                    || stage.isConnected === false
                    || localState._mapV2 !== v2
                    || v2.viewMode === 'wiki'
                    || v2.humanSelectedKey !== targetItemKey
                  ) {
                    return;
                  }
                  if (!ok) {
                    if (v2.copiedItemKey === targetItemKey) {
                      if (v2.copiedItemTimer) {
                        try { clearTimeout(v2.copiedItemTimer); } catch { /* ignore */ }
                        v2.copiedItemTimer = null;
                      }
                      v2.copiedItemKey = null;
                    }
                    setOntologyNonDestructiveBanner(v2, { text: ONTOLOGY_COPY_FAILED_TEXT, tone: 'error', source: 'copy' });
                    humanRerender();
                    return;
                  }
                  if (v2.copiedItemTimer) {
                    try { clearTimeout(v2.copiedItemTimer); } catch { /* ignore */ }
                    v2.copiedItemTimer = null;
                  }
                  const copiedItemSuccessSeq = (v2._copiedItemSuccessSeq || 0) + 1;
                  v2._copiedItemSuccessSeq = copiedItemSuccessSeq;
                  v2.copiedItemKey = targetItemKey;
                  if (v2._secondaryBannerNote?.source === 'copy') v2._secondaryBannerNote = null;
                  if (!v2.bannerNote?.changeId && v2.bannerNote?.tone === 'error' && v2.bannerNote?.source === 'copy') v2.bannerNote = null;
                  if (provCopyAgency.copyFactDone) {
                    if (v2.actionNote && v2.actionNote.tone !== 'error') v2.actionNote = null;
                    setOntologyNonDestructiveBanner(v2, { text: provCopyAgency.copyFactDone, tone: 'ok', source: 'copy' });
                  }
                  if (shouldRestoreOntologyButtonFocus(isAsync, clickedBtn, activeAtClick)) {
                    v2.pendingHumanFocus = { kind: 'prov-copy' };
                  }
                  const timerId = setTimeout(() => {
                    if (v2.copiedItemTimer === timerId) v2.copiedItemTimer = null;
                    if (v2._copiedItemSuccessSeq !== copiedItemSuccessSeq || localState._mapV2 !== v2) return;
                    if (v2.copiedItemKey === targetItemKey) {
                      v2.copiedItemKey = null;
                      if (stage.isConnected !== false) {
                        const liveBtn = stage.querySelector?.('[data-testid="ontology-human-prov-copy"]');
                        if (liveBtn && (!liveBtn.dataset?.itemKey || liveBtn.dataset.itemKey === targetItemKey)) {
                          if (liveBtn.dataset) liveBtn.dataset.copied = 'false';
                          liveBtn.textContent = provCopyAgency.copyFact;
                        }
                        stage._egdHumanRenderKey = null;
                      }
                    }
                  }, 1600);
                  v2.copiedItemTimer = timerId;
                  v2.copiedItemTimer?.unref?.();
                  humanRerender();
                });
              },
            }, isProvCopied ? (provCopyAgency.copiedFact || provCopyAgency.copyFact) : provCopyAgency.copyFact)
            : null;
          provenanceCopyBtn = provCopyBtn;
          if (canJump || provRevertBtn || provCopyBtn) {
            if (canJump) {
              provenanceJumpBtn = el('button', {
                type: 'button',
                class: 'egd-ontology-human-jump-btn',
                data: {
                  testid: 'ontology-human-jump-source',
                  conversationId: prov.conversationId,
                  answerId: prov.answerId,
                },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  let ok = false;
                  try { ok = recordLinks.openSource({ conversationId: prov.conversationId, answerId: prov.answerId }) === true; } catch { ok = false; }
                  v2.jumpMissingKey = ok ? null : selected.itemKey;
                  updateProvenancePane({ restoreFocus: ok ? null : 'jump' });
                },
              }, H.backToSource);
            }
            const actionRow = el('div', { class: 'egd-ontology-human-prov-actions' },
              ...(provenanceJumpBtn ? [provenanceJumpBtn] : []),
              ...(provCopyBtn ? [provCopyBtn] : []),
              ...(provRevertBtn ? [provRevertBtn] : []),
              ...(v2.jumpMissingKey === selected.itemKey
                ? [el('span', { class: 'egd-ontology-human-prov-missing', role: 'status', data: { testid: 'ontology-human-jump-missing' } }, H.sourceUnavailable)]
                : []),
              ...(wlTalkNode ? [wlTalkNode] : []), // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            );
            children.push(actionRow);
          } else if (wlTalkNode) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            children.push(wlTalkNode); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          if (selected.revertChangeId && localState.logNote?.changeId === selected.revertChangeId) {
            children.push(el('div', { class: 'egd-ontology-human-action-status', role: 'status', data: { testid: 'ontology-human-revert-note', tone: 'error' } }, localState.logNote.text));
          }
          const provRelated = Array.isArray(hvm.focusedTopic?.relatedSubjects) ? hvm.focusedTopic.relatedSubjects : [];
          if (provRelated.length > 0 && mapV2.ONTOLOGY_AGENCY_TEXT?.relatedSubjectsHeading) {
            const R = mapV2.ONTOLOGY_AGENCY_TEXT;
            children.push(el('div', { class: 'egd-ontology-human-related', data: { testid: 'ontology-human-prov-related' } },
              el('div', { class: 'egd-ontology-human-related-label' }, R.relatedSubjectsHeading),
              el('div', { class: 'egd-ontology-human-related-list' },
                ...provRelated.map((rel) => el('button', {
                  type: 'button',
                  class: 'egd-ontology-human-related-chip',
                  title: typeof R.relatedSubjectHint === 'function' ? R.relatedSubjectHint(rel.label) : rel.label,
                  data: { testid: 'ontology-human-related-chip', subjectId: rel.id },
                  onclick: (ev) => {
                    ev?.stopPropagation?.();
                    navigateRelatedTopic(rel.id);
                  },
                },
                el('span', { class: 'egd-ontology-human-related-chip-name' }, rel.label),
                ...(rel.relationCount > 1 ? [el('span', { class: 'egd-ontology-human-related-chip-count' }, String(rel.relationCount))] : []),
                )),
              ),
            ));
          }
          return children;
        };
        const provenancePane = el('aside', {
          class: 'egd-ontology-human-provenance',
          'aria-label': H.provenanceAriaLabel,
          data: { testid: 'ontology-human-provenance' },
        });
        const updateProvenancePane = ({ restoreFocus: provFocus = null } = {}) => {
          const prevActive = typeof document !== 'undefined' ? document.activeElement : null;
          const hadJumpFocus = provFocus === 'jump' || prevActive?.dataset?.testid === 'ontology-human-jump-source';
          const hadCopyFocus = provFocus === 'prov-copy' || prevActive?.dataset?.testid === 'ontology-human-prov-copy';
          const hadCloseFocus = provFocus === 'close' || prevActive?.dataset?.testid === 'ontology-human-provenance-close';
          const hadBackFocus = provFocus === 'prov-back' || prevActive?.dataset?.testid === 'ontology-human-provenance-back';
          const hadCorrectTalkFocus = worldLoopOn && (provFocus === 'correct-talk' || prevActive?.dataset?.testid === 'ontology-loop-correct-talk'); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          const hadForbidTalkFocus = worldLoopOn && (provFocus === 'forbid-talk' || prevActive?.dataset?.testid === 'ontology-loop-forbid-talk'); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          const hadForbidDirectFocus = worldLoopOn && (provFocus === 'forbid-direct' || prevActive?.dataset?.testid === 'ontology-loop-forbid-direct');
          const hadForbidConfirmFocus = worldLoopOn && (provFocus === 'forbid-direct-confirm' || prevActive?.dataset?.testid === 'ontology-loop-forbid-direct-confirm');
          const hadEditDirectFocus = worldLoopOn && (provFocus === 'edit-direct' || prevActive?.dataset?.testid === 'ontology-loop-edit-fact');
          const selected = v2.humanSelectedKey ? (hvm.itemsByKey.get(v2.humanSelectedKey) || null) : null;
          provenancePane.textContent = '';
          if (humanRootEl?.dataset) humanRootEl.dataset.provenanceOpen = selected ? 'true' : 'false';
          if (humanMain && hvm.compact) {
            humanMain.hidden = Boolean(selected);
            try {
              if (selected) humanMain.setAttribute?.('hidden', '');
              else humanMain.removeAttribute?.('hidden');
            } catch { /* plain element */ }
          }
          if (!selected) {
            provenanceBackBtn = null;
            provenanceCloseBtn = null;
            provenanceJumpBtn = null;
            provenanceCopyBtn = null;
            worldLoopTalkRefs.editDirectBtn = null;
            worldLoopTalkRefs.correctBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            worldLoopTalkRefs.forbidBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            worldLoopTalkRefs.forbidDirectBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            worldLoopTalkRefs.forbidDirectConfirmBtn = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            provenancePane.hidden = true;
            try { provenancePane.setAttribute?.('hidden', ''); } catch { /* plain element */ }
            return;
          }
          provenancePane.hidden = false;
          try { provenancePane.removeAttribute?.('hidden'); } catch { /* plain element */ }
          for (const child of buildProvenanceChildren(selected)) provenancePane.appendChild(child);
          if (provFocus === 'forbid-direct-confirm') worldLoopTalkRefs.forbidDirectConfirmBtn?.focus?.();
          else if (provFocus === 'forbid-direct') worldLoopTalkRefs.forbidDirectBtn?.focus?.();
          else if (provFocus === 'prov-back') provenanceBackBtn?.focus?.();
          else if (hadForbidConfirmFocus) worldLoopTalkRefs.forbidDirectConfirmBtn?.focus?.();
          else if (hadForbidDirectFocus) worldLoopTalkRefs.forbidDirectBtn?.focus?.();
          else if (hadEditDirectFocus) worldLoopTalkRefs.editDirectBtn?.focus?.();
          else if (hadBackFocus) provenanceBackBtn?.focus?.();
          else if (hadCopyFocus) provenanceCopyBtn?.focus?.();
          else if (hadJumpFocus) provenanceJumpBtn?.focus?.();
          else if (hadCloseFocus) provenanceCloseBtn?.focus?.();
          else if (hadCorrectTalkFocus) worldLoopTalkRefs.correctBtn?.focus?.(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          else if (hadForbidTalkFocus) worldLoopTalkRefs.forbidBtn?.focus?.(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        };
        const selectHumanItem = (itemKey, ev) => {
          ev?.stopPropagation?.();
          const prevKey = v2.humanSelectedKey;
          const nextKey = itemKey && prevKey === itemKey ? null : itemKey;
          v2.humanSelectedKey = nextKey || null;
          v2.jumpMissingKey = null;
          v2.forbidConfirmKey = null;
          if (nextKey && v2.humanLogsOpen) {
            v2.humanLogsOpen = false;
            for (const drawerEl of stage.querySelectorAll?.('.egd-ontology-human-log-drawer') || []) drawerEl.remove?.();
            for (const toggleEl of stage.querySelectorAll?.('[data-testid="ontology-human-log-toggle"]') || []) toggleEl.setAttribute?.('aria-expanded', 'false');
          }
          if (nextKey && !v2.bannerNote?.changeId) v2.bannerNote = null;
          if (v2.actionNote && v2.actionNote.key !== nextKey) v2.actionNote = null;
          if (worldLoopOn) worldLoopClearHighlight(stage, v2); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          if (prevKey && humanButtonsByKey.has(prevKey)) {
            for (const node of humanButtonsByKey.get(prevKey)) {
              node.classList.remove('egd-ontology-human-selected');
              node.setAttribute('aria-pressed', 'false');
            }
          }
          if (nextKey && humanButtonsByKey.has(nextKey)) {
            for (const node of humanButtonsByKey.get(nextKey)) {
              node.classList.add('egd-ontology-human-selected');
              node.setAttribute('aria-pressed', 'true');
            }
          }
          updateProvenancePane({ restoreFocus: nextKey && hvm.compact ? 'prov-back' : null });
        };
        const hlText = (text) => {
          const raw = text == null ? '' : String(text);
          if (!raw) return [];
          if (!v2.searchQuery || typeof mapV2.splitTextBySearchQuery !== 'function') return [raw];
          const segs = mapV2.splitTextBySearchQuery(raw, v2.searchQuery);
          if (!segs.length) return [raw];
          return segs.map((seg) => (seg.match
            ? el('mark', { class: 'egd-ontology-search-hit', data: { testid: 'ontology-search-hit' } }, seg.text)
            : seg.text));
        };
        const humanBtn = (cls, testid, itemKey, data, ...children) => {
          const active = v2.humanSelectedKey === itemKey;
          const btn = el('button', {
            type: 'button',
            class: `${cls}${active ? ' egd-ontology-human-selected' : ''}`,
            data: { testid, itemKey, ...data },
            'aria-pressed': active ? 'true' : 'false',
            onclick: (ev) => selectHumanItem(itemKey, ev),
          }, ...children);
          registerHumanBtn(itemKey, btn);
          return btn;
        };

        const humanCardSlug = String(humanCard?.id || 'ontology').replace(/[^A-Za-z0-9_-]/g, '_');
        const humanPanelId = `egd-ontology-human-panel-${humanCardSlug}`;
        const topicButtonsById = new Map();
        const topicTabIdFor = (topic, idx) => `egd-ontology-human-tab-${humanCardSlug}-${idx}-${String(topic.id || idx).replace(/[^A-Za-z0-9_-]/g, '_')}`;
        const activateTopic = (topicId, nextFocus = null, destination = null) => {
          if (v2.reader && v2.reader.subjectId !== topicId && (destination || v2.reader.pins?.length || v2.reader.pinUndo || v2._readerPins)) {
            // Personal pins belong to this card and this read of its graph.
            const saved = v2._readerPins?.get(graph) || new Map();
            if (v2.reader.pins?.length) saved.set(v2.reader.subjectId, v2.reader.pins);
            else saved.delete(v2.reader.subjectId);
            v2.reader = { ...destination, subjectId: topicId, pins: saved.get(topicId) || [] };
            saved.delete(topicId);
            v2._readerPins = saved.size ? new WeakMap([[graph, saved]]) : null;
          }
          cancelGraphPendingClick(v2);
          if (hvm.productView && topicId !== v2.humanSubjectId) {
            v2.graphRelatedId = mapV2.productConceptView(graph, topicId, v2.humanSubjectId) ? v2.humanSubjectId : null;
          }
          v2.humanSubjectId = topicId;
          v2.graphSelectedNodeId = topicId;
          v2.humanSelectedKey = null;
          v2.humanSliceFilter = 'all';
          v2.humanResourceTimeline = false;
          if (v2.viewMode === 'timeline' || v2.viewMode === 'wiki') {
            const before = v2.prevNonTimelineViewMode;
            v2.viewMode = before && before !== 'wiki' ? before : 'graph'; // the memory tab shows no topic
            cancelAgentWikiPending();
          }
          v2.resourceTimelineGen = (v2.resourceTimelineGen || 0) + 1;
          v2.resourceTimelineLoading = false;
          v2.humanMoreOpen = false;
          v2.jumpMissingKey = null;
          if (worldLoopOn) worldLoopClearHighlight(stage, v2); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          v2.resetHumanScroll = true;
          v2.pendingHumanFocus = nextFocus || { kind: 'topic', subjectId: topicId };
          humanRerender();
        };
        const navigateRelatedTopic = (topicId) => {
          if (!topicId) return;
          if (!hvm.topics.some((t) => t.id === topicId)) {
            v2.searchQuery = '';
            v2.humanFilter = 'all';
          }
          activateTopic(topicId);
        };
        if (v2.viewMode !== 'graph' && v2.viewMode !== 'list' && v2.viewMode !== 'timeline' && v2.viewMode !== 'wiki') {
          v2.viewMode = v2.humanResourceTimeline === true ? 'timeline' : 'graph';
        }
        if (v2.humanResourceTimeline === true && v2.viewMode !== 'timeline') {
          v2.viewMode = 'timeline';
        } else if (v2.humanResourceTimeline === false && v2.viewMode === 'timeline') {
          v2.viewMode = v2.prevNonTimelineViewMode || 'graph';
        }
        const activeViewMode = v2.viewMode;
        const resourceTimelineActive = activeViewMode === 'timeline';
        const graphViewActive = activeViewMode === 'graph';
        const wikiViewActive = activeViewMode === 'wiki';
        let mountedGraphWrapEl = null;
        let mountedListPanelEl = null;
        let mountedListPanelSubjectId = hvm?.focusedTopic?.id || '';
        let buildListPanelChildrenFor = null;
        const buildTopicTabNodesFor = (model) => {
          const curTopics = Array.isArray(model?.topics) ? model.topics : [];
          const hasCurActive = curTopics.some((t) => t.active);
          let curActiveTabId = null;
          const btnMap = new Map();
          const nodes = curTopics.map((topic, idx) => {
            const tabId = topicTabIdFor(topic, idx);
            const isTabActive = topic.active === true || (idx === 0 && !hasCurActive);
            const isTopicVisuallySelected = topic.active === true && !resourceTimelineActive && !wikiViewActive;
            if (isTabActive) curActiveTabId = tabId;
            const tabBtn = el('button', {
              type: 'button',
              id: tabId,
              role: 'tab',
              tabindex: isTabActive ? '0' : '-1',
              class: `egd-ontology-human-topic${isTopicVisuallySelected ? ' egd-ontology-human-topic-active' : ''}`,
              title: [topic.label, topic.originalLabel].filter(Boolean).join(' · '),
              'aria-selected': isTopicVisuallySelected ? 'true' : 'false',
              'aria-controls': humanPanelId,
              data: { testid: 'ontology-human-topic', subjectId: topic.id, ...(v2.searchQuery ? { searchMatch: 'true' } : {}) },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                activateTopic(topic.id);
              },
              onkeydown: (ev) => {
                if (!curTopics.length || ev?.isComposing || ev?.keyCode === 229) return;
                const key = ev?.key;
                if (key === 'ArrowDown') {
                  const firstEntry = humanButtonsOrder[0] || null;
                  if (firstEntry) {
                    ev?.preventDefault?.();
                    ev?.stopPropagation?.();
                    firstEntry.focus?.();
                  }
                  return;
                }
                let nextIdx = -1;
                if (key === 'ArrowRight') nextIdx = (idx + 1) % curTopics.length;
                else if (key === 'ArrowLeft') nextIdx = (idx - 1 + curTopics.length) % curTopics.length;
                else if (key === 'Home') nextIdx = 0;
                else if (key === 'End') nextIdx = curTopics.length - 1;
                if (nextIdx < 0) return;
                ev?.preventDefault?.();
                ev?.stopPropagation?.();
                const nextTopic = curTopics[nextIdx];
                if (nextTopic) activateTopic(nextTopic.id);
              },
            },
              el('span', { class: 'egd-ontology-human-topic-label' }, ...hlText(topic.label)),
              ...(topic.conflictCount > 0 ? [el('span', {
                class: 'egd-ontology-human-topic-badge',
                'aria-label': H.conflictBadge(topic.conflictCount),
                data: { testid: 'ontology-human-topic-conflict-badge' },
              }, String(topic.conflictCount))] : []),
            );
            btnMap.set(topic.id, tabBtn);
            return tabBtn;
          });
          return { nodes, activeTabId: curActiveTabId, btnMap };
        };
        const initialTopicTabs = buildTopicTabNodesFor(hvm);
        let activeTabId = initialTopicTabs.activeTabId;
        const topicTabNodes = initialTopicTabs.nodes;
        for (const [tid, btn] of initialTopicTabs.btnMap) topicButtonsById.set(tid, btn);
        const unifiedDrawerOn = recordLinks?.unifiedDebugDrawerOn?.() === true; // EGDESK_UNIFIED_DEBUG_DRAWER (default off)
        const unifiedDrawerOpen = unifiedDrawerOn && recordLinks?.unifiedDebugDrawerOpen?.() === true; // EGDESK_UNIFIED_DEBUG_DRAWER (default off)
        const debugToggleBtn = el('button', {
          type: 'button',
          role: 'menuitem',
          class: 'egd-ontology-human-debug-btn egd-ontology-human-more-item',
          ...(unifiedDrawerOn ? { 'aria-haspopup': 'dialog', 'aria-expanded': unifiedDrawerOpen ? 'true' : 'false', ...(unifiedDrawerOpen ? { 'aria-controls': 'egd-unified-debug-drawer' } : {}) } : { 'aria-pressed': 'false' }), // EGDESK_UNIFIED_DEBUG_DRAWER (default off)
          data: { testid: 'ontology-human-debug-toggle' },
          onclick: (ev) => {
            ev?.stopPropagation?.();
            v2.humanMoreOpen = false;
            if (recordLinks?.unifiedDebugDrawerOn?.() === true && typeof recordLinks?.openUnifiedDebugDrawer === 'function' && recordLinks.openUnifiedDebugDrawer({ tab: 'ontology', opener: ev?.currentTarget || debugToggleBtn, card: humanCard, graph, renderWorldDebug: (host, nextGraph) => { if (humanCard?._ontologyDisposed === true || !host) return false; host._unifiedDebugDrawerHost = true; const g = nextGraph || humanCard?._ontologyGraph || null; if (!g) return false; const dState = { ...localState, _mapV2: { ...v2, debugMode: true, _releaseReader: null } }; return renderOntologyMapV2(host, g, dState); } }) === true) return; // EGDESK_UNIFIED_DEBUG_DRAWER (default off)
            v2.debugMode = true;
            v2.resourceTimelineGen = (v2.resourceTimelineGen || 0) + 1;
            v2.resourceTimelineLoading = false;
            if (v2.graphResourceLoading) {
              v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
              v2.graphResourceLoading = false;
              v2.graphResourceLoadedFor = null;
            }
            v2.pendingHumanFocus = { kind: 'debug-toggle' };
            humanRerender();
          },
        }, H.debugToggle);
        const hasTopics = topicTabNodes.length > 0;
        const tryInPlaceGraphSearch = () => {
          if (!graphViewActive || v2.viewMode !== 'graph' || v2.debugMode === true || v2.humanResourceTimeline === true) return false;
          if (v2.graphCardOpen || v2.humanMoreOpen || v2.quickAddOpen || v2.bannerNote?.text) return false;
          if (v2.productFocus && v2.graphRelatedId) return false;
          if ((v2.humanFilter && v2.humanFilter !== 'all') || (v2.humanSliceFilter && v2.humanSliceFilter !== 'all') || v2.humanHideSuperseded === true) return false;
          if (stage.isConnected === false || stage.contains?.(humanSearchInput) === false) return false;
          const patcher = mountedGraphWrapEl?._egdGraphLivePatch;
          if (!patcher || mountedGraphWrapEl.isConnected === false || stage.contains?.(mountedGraphWrapEl) === false) return false;
          if (patcher.graph !== graph || patcher.resourceGraph !== (v2.resourceTimelineGraph || null)) return false;
          if (stage.querySelector?.('[data-testid="ontology-human-empty"]')) return false;
          const nextSearchQuery = String(v2.searchQuery || '').trim();
          const nextHvmOpts = { ...hvmOpts };
          if (v2.searchQuery) nextHvmOpts.query = v2.searchQuery;
          else delete nextHvmOpts.query;
          const nextHvm = buildHvm(nextHvmOpts);
          const nextGvm = mapV2.buildOntologyVisualGraphModel(graph, {
            hvm: nextSearchQuery ? null : nextHvm,
            resourceGraph: v2.resourceTimelineGraph || null,
            focusedSubjectId: patcher.focusedSubjectId || v2.humanSubjectId || nextHvm?.focusedTopic?.id || null,
            selectedNodeId: v2.graphSelectedNodeId || patcher.focusedSubjectId || nextHvm?.focusedTopic?.id || null,
            query: nextSearchQuery,
            width: patcher.graphW,
            height: patcher.graphH,
            nodeOffsets: v2.graphNodeOffsets,
          });
          if (!nextGvm || nextGvm.isEmpty) return false;
          if ((nextHvm.isEmpty || !nextHvm.focusedTopic) && nextSearchQuery && !(nextGvm.searchMatchCount > 0)) {
            return false;
          }
          if (!patcher.patchSearchInPlace(nextGvm, nextSearchQuery)) return false;
          if (topicsEl && topicsEl.isConnected !== false) {
            const nextTabs = buildTopicTabNodesFor(nextHvm);
            topicsEl.textContent = '';
            for (let i = 0; i < nextTabs.nodes.length; i += 1) topicsEl.appendChild(nextTabs.nodes[i]);
            if (topicsEl.dataset) topicsEl.dataset.count = String(nextTabs.nodes.length);
            if (nextTabs.nodes.length > 0) {
              topicsEl.setAttribute?.('role', 'tablist');
              topicsEl.setAttribute?.('aria-label', H.topicsAriaLabel);
            } else {
              topicsEl.removeAttribute?.('role');
              topicsEl.removeAttribute?.('aria-label');
            }
          }
          if (mountedListPanelEl && typeof buildListPanelChildrenFor === 'function' && nextHvm?.focusedTopic
            && nextHvm.focusedTopic.id !== mountedListPanelSubjectId) {
            mountedListPanelSubjectId = nextHvm.focusedTopic.id;
            mountedListPanelEl.textContent = '';
            const nextListChildren = buildListPanelChildrenFor(nextHvm);
            for (let i = 0; i < nextListChildren.length; i += 1) mountedListPanelEl.appendChild(nextListChildren[i]);
          }
          if (humanRootEl?.dataset && nextHvm?.focusedTopic?.id) {
            humanRootEl.dataset.subjectId = nextHvm.focusedTopic.id;
          }
          if (humanSearchInput.value !== (v2.searchQuery || '')) {
            humanSearchInput.value = v2.searchQuery || '';
          }
          v2.lastScrolledQuery = v2.searchQuery || '';
          stage._egdHumanRenderKey = null;
          return true;
        };
        const updateHumanSearch = (start, end, immediate = false) => {
          // A wiki read may start after focus or the selection has moved. Let
          // each render sample the live control instead of queuing a focus claim.
          if (v2.viewMode === 'wiki') return scheduleAgentWikiSearchReload({ immediate });
          if (tryInPlaceGraphSearch()) return;
          v2.pendingHumanFocus = { kind: 'search', start, end };
          humanRerender();
        };
        const staleWikiInput = () => wikiViewActive && (stage.isConnected === false || stage.contains?.(humanSearchInput) === false);
        const humanSearchInput = el('input', {
          type: 'search',
          class: 'egd-ontology-human-search',
          style: { paddingInlineEnd: '5px' },
          'aria-label': H.searchAriaLabel || H.topicsAriaLabel,
          placeholder: H.searchPlaceholder || H.topicsAriaLabel,
          value: v2.searchQuery || '',
          data: { testid: 'ontology-human-search' },
          oncompositionstart: () => {
            if (staleWikiInput()) return;
            v2._graphNativeClick = null;
            v2.searchComposing = true;
            if (v2.viewMode === 'wiki') scheduleAgentWikiSearchReload({ composing: true });
          },
          oncompositionend: (ev) => {
            if (staleWikiInput()) return;
            v2.searchComposing = false;
            const nextVal = String(ev?.target?.value ?? '');
            v2.searchQuery = nextVal;
            syncSearchClear();
            updateHumanSearch(ev?.target?.selectionStart, ev?.target?.selectionEnd);
          },
          oninput: (ev) => {
            ev?.stopPropagation?.();
            if (staleWikiInput()) return;
            const nextVal = String(ev?.target?.value ?? '');
            v2._graphNativeClick = null;
            v2.searchQuery = nextVal;
            syncSearchClear();
            if (ev?.isComposing || v2.searchComposing) {
              if (v2.viewMode === 'wiki') scheduleAgentWikiSearchReload({ composing: true });
              return;
            }
            updateHumanSearch(ev?.target?.selectionStart, ev?.target?.selectionEnd);
          },
          onkeydown: (ev) => {
            ev?.stopPropagation?.();
            if (staleWikiInput()) return;
            if (ev?.key === 'Escape' && v2.searchQuery && !ev?.isComposing && ev?.keyCode !== 229 && !v2.searchComposing && ev?.which !== 229) {
              ev?.preventDefault?.();
              clearHumanSearch();
            }
          },
        });
        // A graph search keeps this bar, so the button follows the live text.
        // The text and its caret end before the button while it is there.
        let searchClearBtn = null;
        const syncSearchClear = () => {
          humanSearchInput.style.paddingInlineEnd = v2.searchQuery ? '30px' : '5px';
          if (searchClearBtn) searchClearBtn.hidden = !v2.searchQuery;
        };
        // Emptying the field first ends an IME draft. Its own events may still
        // write the old text, so the stored query is cleared after them.
        const dropSearchDraft = () => {
          humanSearchInput.value = '';
          v2.searchComposing = false;
          v2._graphNativeClick = null;
          v2.searchQuery = '';
          syncSearchClear();
        };
        const clearHumanSearch = () => {
          dropSearchDraft();
          humanSearchInput.focus?.();
          updateHumanSearch(0, 0, true);
        };
        // Capture the visible menu command before click (including keyboard
        // activation) closes the menu and rebuilds its buttons.
        const refreshTimeline = resourceTimelineActive && v2.humanMoreOpen;
        // A press must not blur the field: that would end an IME draft and
        // redraw this bar before the click arrives.
        const keepSearchFocus = (ev) => ev?.preventDefault?.();
        searchClearBtn = el('button', {
          type: 'button',
          class: 'egd-ontology-human-search-clear',
          'aria-label': ONTOLOGY_SURFACE_COPY.clearSearchText,
          title: ONTOLOGY_SURFACE_COPY.clearSearchText,
          data: { testid: 'ontology-human-search-clear-inline' },
          // It lies on the end of the field, inside both borders. The margin
          // takes back its width and the 8px gap, so nothing moves when it
          // appears. The stylesheet paints it: clear at rest, filled on hover.
          style: { position: 'relative', insetInlineStart: '-4px', flex: 'none', width: '22px', minWidth: '22px', height: '22px', minHeight: '22px',
            padding: '0', marginInlineStart: '-30px' },
          onmousedown: keepSearchFocus,
          onclick: (ev) => {
            ev?.stopPropagation?.();
            if (!staleWikiInput()) clearHumanSearch();
          },
        }, '\u00D7');
        syncSearchClear();
        const humanRefreshBtn = el('button', {
          type: 'button',
          role: 'menuitem',
          class: 'egd-ontology-human-refresh-btn egd-ontology-human-more-item',
          data: { testid: 'ontology-human-refresh' },
          ...(v2.reloading ? { disabled: true } : {}),
          onclick: async (ev) => {
            ev?.stopPropagation?.();
            v2.humanMoreOpen = false;
            if (v2.reloading) return;
            const reload = humanCard?._ontologyReload || stage._ontologyReloadLog;
            if (typeof reload !== 'function') return;
            // Check the live subscription before retiring its timeline reader.
            const pending = refreshTimeline && humanCard?._pendingQuotaSample;
            const continuing = pending?.current?.() ? pending : null;
            v2.resourceTimelineGen = (v2.resourceTimelineGen || 0) + 1;
            v2.resourceTimelineLoading = false;
            v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
            v2.graphResourceLoadedFor = null;
            v2.graphResourceLoading = false;
            v2.reloading = true;
            v2.reloadingGraph = graph;
            const refreshGen = v2.humanResourceTimeline && refreshTimeline ? v2.resourceTimelineGen : null;
            humanRerender();
            try { await reload({ refreshGen, continuing }); }
            finally {
              if (v2.reloading) {
                v2.reloading = false;
                v2.reloadingGraph = null;
                const currentGraph = humanCard?._ontologyGraph || graph;
                if (stage.isConnected !== false && currentGraph?.mapV2 === true) renderOntologyMap(stage, currentGraph, localState);
              }
            }
          },
        }, v2.reloading ? H.refreshing : H.refresh);
        const recentChanges = Array.isArray(hvm.recentChanges) ? hvm.recentChanges : [];
        const humanLogToggleBtn = recentChanges.length > 0
          ? el('button', {
            type: 'button',
            role: 'menuitem',
            class: 'egd-ontology-human-log-btn egd-ontology-human-more-item',
            'aria-expanded': v2.humanLogsOpen ? 'true' : 'false',
            data: { testid: 'ontology-human-log-toggle', count: String(recentChanges.length) },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              v2.humanMoreOpen = false;
              v2.humanLogsOpen = !v2.humanLogsOpen;
              if (v2.humanLogsOpen) v2.humanSelectedKey = null;
              humanRerender();
            },
          }, H.recentChanges(recentChanges.length))
          : null;
        const openBriefHandler = typeof onOpenVisualBrief === 'function'
          ? onOpenVisualBrief
          : (typeof recordLinks?.openVisualBrief === 'function' ? recordLinks.openVisualBrief : null);
        const openResourceBriefHandler = typeof deps?.onOpenResourceBrief === 'function'
          ? deps.onOpenResourceBrief
          : (typeof onOpenVisualBrief?.openResourceBrief === 'function'
            ? onOpenVisualBrief.openResourceBrief
            : (typeof recordLinks?.onOpenResourceBrief === 'function'
              ? recordLinks.onOpenResourceBrief
              : (typeof recordLinks?.openResourceBrief === 'function' ? recordLinks.openResourceBrief : null)));
        const loadResourceTimelineHandler = typeof deps?.onLoadResourceTimeline === 'function'
          ? deps.onLoadResourceTimeline
          : (typeof recordLinks?.onLoadResourceTimeline === 'function'
            ? recordLinks.onLoadResourceTimeline
            : (typeof recordLinks?.loadResourceTimeline === 'function' ? recordLinks.loadResourceTimeline : null));
        const triggerResourceTimelineLoad = async () => {
          if (stage.inert) {
            v2.pendingResourceTimelineLoad = true;
            stage._egdHumanRenderKey = null;
            return;
          }
          if (v2.pendingResourceTimelineLoad) v2.pendingResourceTimelineLoad = false;
          v2.resourceTimelineGen = (v2.resourceTimelineGen || 0) + 1;
          const gen = v2.resourceTimelineGen;
          v2.resourceTimelineLoading = true;
          v2.resourceTimelineOffline = false;
          humanRerender();
          try {
            const rawRes = loadResourceTimelineHandler
              ? await loadResourceTimelineHandler({ graph })
              : await loadOntologyGraph({ includeResources: true });
            if (gen !== v2.resourceTimelineGen || v2.humanResourceTimeline !== true || v2.debugMode === true || stage.isConnected === false) return;
            const nextResGraph = extractResourceGraphPayload(rawRes);
            if (nextResGraph && hasResourceGraphProjection(nextResGraph)) {
              v2.resourceTimelineGraph = nextResGraph;
              v2.graphResourceRetry = null;
              v2.resourceTimelineOffline = false;
            } else {
              v2.resourceTimelineOffline = true;
            }
          } catch {
            if (gen !== v2.resourceTimelineGen || v2.humanResourceTimeline !== true || v2.debugMode === true || stage.isConnected === false) return;
            v2.resourceTimelineOffline = true;
          } finally {
            if (gen !== v2.resourceTimelineGen) return;
            v2.resourceTimelineLoading = false;
            if (v2.humanResourceTimeline !== true || v2.debugMode === true || stage.isConnected === false) return;
            renderOntologyMap(stage, humanCard?._ontologyGraph || graph, localState);
          }
        };
        const loadGraphResourcesHandler = typeof recordLinks?.loadGraphResources === 'function'
          ? recordLinks.loadGraphResources
          : null;
        const cancelGraphResourceEnrich = () => {
          if (v2.graphResourceLoading) {
            v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
            v2.graphResourceLoading = false;
            v2.graphResourceLoadedFor = null;
          }
        };
        const triggerGraphResourceEnrich = async () => {
          if (stage.inert) { stage._egdHumanRenderKey = null; return; }
          if (v2.graphResourceLoading || v2.graphResourceLoadedFor === graph) return;
          const retrying = v2.graphResourceRetry?.once === true;
          v2.graphResourceRetry = null;
          v2.graphResourceLoadedFor = graph;
          v2.graphResourceLoading = true;
          v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
          const gen = v2.graphResourceGen;
          try {
            const rawRes = loadGraphResourcesHandler
              ? await loadGraphResourcesHandler({ graph })
              : await loadOntologyGraph({ includeResources: true });
            if (gen !== v2.graphResourceGen) return;
            if (v2.viewMode !== 'graph' || v2.debugMode === true || stage.isConnected === false) {
              if (v2.graphResourceLoadedFor === graph) v2.graphResourceLoadedFor = null;
              return;
            }
            const nextResGraph = extractResourceGraphPayload(rawRes);
            if (nextResGraph && hasResourceGraphProjection(nextResGraph)) {
              v2.resourceTimelineGraph = nextResGraph;
              renderOntologyMap(stage, humanCard?._ontologyGraph || graph, localState);
            } else {
              // A base-only response completes this visit. Invalid replies and
              // transport errors may retry once on redraw, not on every input.
              v2.graphResourceRetry = { graph, gen, left: false, once: !nextResGraph && !retrying };
            }
          } catch {
            if (gen === v2.graphResourceGen && v2.graphResourceLoadedFor === graph) {
              v2.graphResourceRetry = { graph, gen, left: false, once: !retrying };
            }
          } finally {
            if (gen === v2.graphResourceGen) v2.graphResourceLoading = false;
          }
        };
        const agentWikiBridgeFetch = async (routePath, options = {}) => {
          if (typeof routePath !== 'string' || !routePath.startsWith('/v1/agent-wiki/') || routePath.length > 2048
            || routePath.includes('..') || routePath.includes('//') || /[\u0000-\u001f\u007f]/.test(routePath)) {
            throw new Error('Invalid agent-wiki route');
          }
          if (typeof deps?.fetchAgentWiki === 'function') {
            return deps.fetchAgentWiki(routePath, options);
          }
          const targetUrl = ontologyBridgeGraph().replace(/\/ontology\/graph$/, routePath);
          const controller = typeof AbortController === 'function' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
          try {
            const res = await fetch(targetUrl, {
              method: options.method || 'GET',
              credentials: 'omit',
              redirect: 'error',
              ...(controller ? { signal: controller.signal } : {}),
              headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
              body: options.body ? JSON.stringify(options.body) : undefined,
            });
            let data = null;
            try { data = await res.json(); } catch {}
            return { ok: Boolean(res.ok), status: res.status, data };
          } finally { if (timer != null) clearTimeout(timer); }
        };
        const AGENT_WIKI_DETAIL_CACHE_MAX = 64;
        const setWikiDetailCacheEntry = (id, entry) => {
          if (!v2.agentWikiDetailCache || Object.getPrototypeOf(v2.agentWikiDetailCache) !== null) {
            v2.agentWikiDetailCache = {};
          Object.setPrototypeOf(v2.agentWikiDetailCache, null);
          }
          const cache = v2.agentWikiDetailCache;
          if (Object.prototype.hasOwnProperty.call(cache, id)) delete cache[id];
          Object.defineProperty(cache, id, { value: entry, writable: true, enumerable: true, configurable: true });
          const keys = Object.keys(cache);
          while (keys.length > AGENT_WIKI_DETAIL_CACHE_MAX) {
            const oldest = keys.shift();
            if (oldest !== undefined) delete cache[oldest];
          }
        };
        const getWikiDetailCacheEntry = (id) => (
          v2.agentWikiDetailCache && Object.prototype.hasOwnProperty.call(v2.agentWikiDetailCache, id)
            ? v2.agentWikiDetailCache[id]
            : null
        );
        // The index, health and all derived UI belong to one read generation.
        // Never re-label the previous rows with an epoch learned from a detail.
        const cancelAgentWikiPending = ({ keepComposition = false } = {}) => {
          pendingWikiInteractions.delete(v2);
          // Leaving the view detaches the input, which may never emit compositionend.
          if (!keepComposition && wikiViewActive) v2.searchComposing = false;
          if (!keepComposition) resetUpkeep(v2);
          if (v2.agentWikiNoticeTimer != null) {
            clearTimeout(v2.agentWikiNoticeTimer);
            v2.agentWikiNoticeTimer = null;
          }
          if (v2.agentWikiSearchTimer) {
            clearTimeout(v2.agentWikiSearchTimer);
            v2.agentWikiSearchTimer = null;
          }
          v2.agentWikiGen = (v2.agentWikiGen || 0) + 1;
          v2.agentWikiInspectGen = (v2.agentWikiInspectGen || 0) + 1;
          v2.agentWikiLoading = false;
          v2.agentWikiIndex = null;
          v2.agentWikiHealth = null;
          v2.agentWikiDetailCache = {};
          Object.setPrototypeOf(v2.agentWikiDetailCache, null);
          v2.agentWikiExpandedId = null;
          v2.agentWikiExpandedType = null;
          v2.agentWikiInspectLoadingId = null;
          v2.agentWikiInspectErrorId = null;
          v2.agentWikiEditingId = null;
          v2.agentWikiEditDraft = null;
          v2.agentWikiEditSavingId = null;
          v2.agentWikiForgettingId = null;
          v2.agentWikiSharingId = null;
          v2.agentWikiSharedIds = new Map();
          v2.agentWikiNotice = '';
          v2.agentWikiNoticeTone = 'info';
        };
        const wikiVisible = () => v2.viewMode === 'wiki' && stage.isConnected !== false;
        const wikiCurrent = (gen) => gen === v2.agentWikiGen && wikiVisible();
        const wikiRowId = (item) => String(item.id || item.pageId || item.eventId || '');
        const wikiRowType = (item) => item.itemType === 'event' ? 'event' : 'page';
        const wikiRow = (type, id) => v2.agentWikiIndex?.items?.find((item) =>
          wikiRowId(item) === id && wikiRowType(item) === type);
        const markWikiShared = (type, id) => {
          if (!v2.agentWikiSharedIds.has(id)) v2.agentWikiSharedIds.set(id, new Set());
          v2.agentWikiSharedIds.get(id).add(type);
        };
        const wikiDenied = (res) => res?.status === 403 || res?.status === 404 || res?.data?.quarantined === true;
        const noteWikiAcl = (epoch) => {
          if (Number.isSafeInteger(epoch) && epoch > (v2.agentWikiLastAclEpoch || 0)) v2.agentWikiLastAclEpoch = epoch;
        };
        const noteWikiState = (epoch) => {
          if (Number.isSafeInteger(epoch) && epoch > (v2.agentWikiLastStateEpoch || 0)) v2.agentWikiLastStateEpoch = epoch;
        };
        // Sample only at debounce expiry. Do not carry a DOM node, a title or a
        // focus request into a replacement read, an edit, or a policy refresh.
        const wikiSearchFocus = () => {
          const active = typeof document !== 'undefined' && document.activeElement;
          if (active?.dataset?.testid !== 'ontology-agent-wiki-inspect' || !stage.contains?.(active)
            || v2.agentWikiEditingId || v2.agentWikiEditSavingId || v2.agentWikiSharingId || v2.agentWikiForgettingId
            || v2.agentWikiIndex?.stateEpoch !== v2.agentWikiLastStateEpoch) return null;
          const data = active.dataset;
          const itemType = data.itemType;
          const entryId = data.entryId;
          const row = wikiRow(itemType, entryId);
          if (!row || (itemType === 'page' ? row.revision == null : row.updatedAt == null)) return null;
          return { kind: 'wiki-inspect', itemType, entryId, revision: row.revision, updatedAt: row.updatedAt };
        };
        const triggerAgentWikiLoad = async ({ notice = '', transient = false, aclEpoch, stateEpoch, searchFocus = null } = {}) => {
          if (stage.inert) { v2.pendingAgentWikiLoad = true; return; }
          // Keep only confirmed interaction state, never an old title or detail.
          // A share acknowledgment advances state ahead of the last index.
          const editing = !v2.agentWikiEditSavingId && v2.agentWikiEditingId && wikiRow('page', v2.agentWikiEditingId);
          const previous = v2.agentWikiIndex ? {
            agentId: v2.agentWikiIndex.agentId, aclEpoch: v2.agentWikiIndex.aclEpoch,
            stateEpoch: v2.agentWikiLastStateEpoch, shares: v2.agentWikiSharedIds,
            editingId: editing ? v2.agentWikiEditingId : null, revision: editing?.revision, updatedAt: editing?.updatedAt,
            draft: editing ? v2.agentWikiEditDraft : null,
          } : pendingWikiInteractions.get(v2);
          cancelAgentWikiPending({ keepComposition: true });
          // A plain refresh during composition defers its read to compositionend.
          // Keep the unverified draft off-screen, but never carry it over an epoch signal.
          if (previous && !aclEpoch && !stateEpoch) pendingWikiInteractions.set(v2, previous);
          noteWikiAcl(aclEpoch);
          noteWikiState(stateEpoch);
          const gen = v2.agentWikiGen;
          v2.agentWikiLoading = true;
          v2.agentWikiOffline = false;
          v2.agentWikiNotice = notice;
          if (transient && notice) {
            // Dismiss only this status: no polling or input-destroying full render.
            v2.agentWikiNoticeTimer = setTimeout(() => {
              if (gen !== v2.agentWikiGen) return;
              v2.agentWikiNoticeTimer = null;
              if (v2.agentWikiNotice !== notice) return;
              v2.agentWikiNotice = '';
              stage.querySelector?.('.egd-ontology-wiki-notice')?.remove?.();
            }, 6000);
          }
          // Do not detach a composing search input. Clear only the rows until
          // compositionend schedules a read for the final query.
          if (v2.searchComposing) {
            stage.querySelector?.('.egd-ontology-human-main')?.replaceChildren?.();
            v2.agentWikiLoading = false;
            return;
          }
          if (wikiCurrent(gen)) humanRerender();
          // The loading render has removed the focused button. A subsequent
          // gesture cancels restoration even if its destination later blurs.
          const focusDoc = searchFocus && document;
          const gestures = ['focusin', 'pointerdown', 'keydown', 'visibilitychange'];
          const capture = { capture: true };
          const stopWatching = () => {
            if (!focusDoc) return;
            for (const type of gestures) focusDoc.removeEventListener?.(type, cancelFocus, capture);
            focusDoc.defaultView?.removeEventListener?.('blur', cancelFocus);
          };
          const cancelFocus = () => { searchFocus = null; stopWatching(); };
          let verifiedFocus = false;
          try {
            if (focusDoc) {
              for (const type of gestures) focusDoc.addEventListener?.(type, cancelFocus, capture);
              focusDoc.defaultView?.addEventListener?.('blur', cancelFocus);
            }
            const qParam = v2.searchQuery ? `&q=${encodeURIComponent(String(v2.searchQuery).trim())}` : '';
            // The two endpoints run separately. Retry a torn read once, never poll.
            for (let attempt = 0; attempt < 2; attempt++) {
              if (stage.inert) { v2.pendingAgentWikiLoad = true; return; }
              const [idxRes, healthRes] = await Promise.all([
                agentWikiBridgeFetch(`/v1/agent-wiki/index?limit=60${qParam}`),
                agentWikiBridgeFetch('/v1/agent-wiki/health'),
              ]);
              if (!wikiCurrent(gen)) return;
              const index = idxRes?.ok && idxRes.data?.ok ? idxRes.data : null;
              const health = healthRes?.ok && healthRes.data?.ok ? healthRes.data : null;
              noteWikiAcl(index?.aclEpoch);
              noteWikiAcl(health?.aclEpoch);
              if (!index || !health) break;
              if (!Number.isSafeInteger(index.aclEpoch) || !Number.isSafeInteger(index.stateEpoch)
                || index.stateEpoch < (v2.agentWikiLastStateEpoch || 0)
                || index.aclEpoch !== v2.agentWikiLastAclEpoch
                || index.aclEpoch !== health.aclEpoch || index.stateEpoch !== health.stateEpoch
                || index.agentId !== health.agentId) continue;
              noteWikiState(index.stateEpoch);
              v2.agentWikiIndex = index;
              v2.agentWikiHealth = health;
              const unchanged = previous && previous.agentId === index.agentId && previous.aclEpoch === index.aclEpoch
                && previous.stateEpoch === index.stateEpoch;
              for (const row of index.items) {
                const type = wikiRowType(row);
                const id = wikiRowId(row);
                // org-default is authoritative. Only older servers omit the field.
                if (row.orgShared === true || (row.orgShared === undefined && unchanged && previous.shares.get(id)?.has(type))) {
                  markWikiShared(type, id);
                }
              }
              if (unchanged && searchFocus) {
                const match = wikiRow(searchFocus.itemType, searchFocus.entryId);
                verifiedFocus = !!match && match.revision === searchFocus.revision && match.updatedAt === searchFocus.updatedAt;
              }
              const editedRow = unchanged && previous.editingId && wikiRow('page', previous.editingId);
              if (editedRow && editedRow.revision === previous.revision && editedRow.updatedAt === previous.updatedAt) {
                v2.agentWikiExpandedId = previous.editingId;
                v2.agentWikiExpandedType = 'page';
                v2.agentWikiEditingId = previous.editingId;
                v2.agentWikiEditDraft = previous.draft;
              }
              return gen;
            }
            v2.agentWikiOffline = true;
          } catch {
            if (wikiCurrent(gen)) v2.agentWikiOffline = true;
          } finally {
            stopWatching();
            if (gen === v2.agentWikiGen) {
              pendingWikiInteractions.delete(v2);
              v2.agentWikiLoading = false;
              if (wikiCurrent(gen) && !v2.searchComposing && !v2.agentWikiSearchTimer) {
                const active = focusDoc?.activeElement;
                if (verifiedFocus && searchFocus && !v2.pendingHumanFocus && !v2.debugMode && !focusDoc.hidden
                  && focusDoc.hasFocus?.() !== false && (!active || active === focusDoc.body || active === focusDoc.documentElement)) {
                  v2.pendingHumanFocus = searchFocus;
                  try { humanRerender(); } finally {
                    if (v2.pendingHumanFocus === searchFocus) v2.pendingHumanFocus = null;
                  }
                } else humanRerender();
              }
            }
          }
        };
        // Superseded interactions cannot update UI directly. Their server-side
        // commit or denial can still be newer than the latest completed read.
        const reconcileWikiResponse = (res, requestAcl, currentDenial = false) => {
          // A missing epoch only gives a lower bound relative to the request.
          // Another ACL change may already have advanced the displayed generation.
          const unversionedRevoke = res?.data?.code === 'SOURCE_ACL_REVOKED' && res.data.aclEpoch == null;
          const aclEpoch = unversionedRevoke ? requestAcl + 1 : res?.data?.aclEpoch;
          const stateEpoch = res?.data?.stateEpoch;
          if (wikiVisible() && (currentDenial || unversionedRevoke
            || aclEpoch > v2.agentWikiLastAclEpoch || stateEpoch > v2.agentWikiLastStateEpoch)) {
            return triggerAgentWikiLoad({ aclEpoch, stateEpoch });
          }
        };
        const scheduleAgentWikiSearchReload = ({ immediate = false, composing = false } = {}) => {
          // New input owns the pending interaction immediately, not 160 ms later.
          // Supersede only an in-flight read: its response and finally must both
          // leave the draft for the next verified result, including during IME.
          if (v2.agentWikiLoading) v2.agentWikiGen += 1;
          if (v2.agentWikiSearchTimer) {
            clearTimeout(v2.agentWikiSearchTimer);
            v2.agentWikiSearchTimer = null;
          }
          if (composing) return;
          if (immediate) {
            void triggerAgentWikiLoad();
            return;
          }
          v2.agentWikiSearchTimer = setTimeout(() => {
            v2.agentWikiSearchTimer = null;
            if (v2.viewMode === 'wiki' && stage.isConnected !== false) {
              void triggerAgentWikiLoad({ searchFocus: wikiSearchFocus() });
            }
          }, 160);
        };
        const toggleAgentWikiInspect = async (entryType, entryId) => {
          if (!entryId || !wikiRow(entryType, entryId)) return;
          v2.agentWikiEditingId = null;
          v2.agentWikiEditDraft = null;
          if (v2.agentWikiExpandedId === entryId && v2.agentWikiExpandedType === entryType) {
            v2.agentWikiInspectGen = (v2.agentWikiInspectGen || 0) + 1;
            v2.agentWikiExpandedId = null;
            v2.agentWikiExpandedType = null;
            if (v2.agentWikiInspectLoadingId === entryId) v2.agentWikiInspectLoadingId = null;
            if (v2.agentWikiInspectErrorId === entryId) v2.agentWikiInspectErrorId = null;
            if (v2.viewMode === 'wiki' && stage.isConnected !== false) humanRerender();
            return;
          }
          v2.agentWikiInspectGen = (v2.agentWikiInspectGen || 0) + 1;
          const inspectGen = v2.agentWikiInspectGen;
          const listGen = v2.agentWikiGen;
          const requestAcl = v2.agentWikiIndex.aclEpoch;
          v2.agentWikiExpandedId = entryId;
          v2.agentWikiExpandedType = entryType;
          v2.agentWikiInspectErrorId = null;
          if (!v2.agentWikiDetailCache || Object.getPrototypeOf(v2.agentWikiDetailCache) !== null) {
            v2.agentWikiDetailCache = {};
          Object.setPrototypeOf(v2.agentWikiDetailCache, null);
          }
          v2.agentWikiInspectLoadingId = entryId;
          if (v2.viewMode === 'wiki' && stage.isConnected !== false) humanRerender();
          try {
            const res = await agentWikiBridgeFetch(`/v1/agent-wiki/inspect?itemType=${encodeURIComponent(entryType)}&id=${encodeURIComponent(entryId)}`);
            if (!wikiCurrent(listGen)) return reconcileWikiResponse(res, requestAcl);
            const liveEpoch = res?.data?.aclEpoch;
            const index = v2.agentWikiIndex;
            const stillOpen = inspectGen === v2.agentWikiInspectGen && v2.agentWikiExpandedId === entryId;
            // A collapsed detail cannot reopen itself, but still invalidates a revoked list.
            if (!stillOpen && !(liveEpoch > index.aclEpoch)) return;
            if (wikiDenied(res) || (res?.ok && (liveEpoch !== index.aclEpoch
              || res.data?.stateEpoch !== v2.agentWikiLastStateEpoch))) {
              const freshGen = await triggerAgentWikiLoad({ aclEpoch: liveEpoch, stateEpoch: res.data?.stateEpoch });
              // A still-authorized row may remain open, but only with matching fresh data.
              if (!stillOpen || !wikiCurrent(freshGen) || !res?.ok || wikiDenied(res) || !wikiRow(entryType, entryId)
                || liveEpoch !== v2.agentWikiIndex.aclEpoch || res.data?.stateEpoch !== v2.agentWikiIndex.stateEpoch) return;
              v2.agentWikiExpandedId = entryId;
              v2.agentWikiExpandedType = entryType;
              setWikiDetailCacheEntry(entryId, { ...res.data, _aclEpoch: liveEpoch, _itemType: entryType });
              if (!v2.searchComposing) humanRerender();
            } else if (res?.ok && res?.data) {
              setWikiDetailCacheEntry(entryId, { ...res.data, _aclEpoch: liveEpoch, _itemType: entryType });
            } else {
              if (Object.prototype.hasOwnProperty.call(v2.agentWikiDetailCache, entryId)) delete v2.agentWikiDetailCache[entryId];
              v2.agentWikiInspectErrorId = entryId;
            }
          } catch {
            if (inspectGen === v2.agentWikiInspectGen && v2.agentWikiExpandedId === entryId && v2.viewMode === 'wiki' && stage.isConnected !== false) {
              if (v2.agentWikiDetailCache && Object.prototype.hasOwnProperty.call(v2.agentWikiDetailCache, entryId)) delete v2.agentWikiDetailCache[entryId];
              v2.agentWikiInspectErrorId = entryId;
            }
          } finally {
            if (inspectGen === v2.agentWikiInspectGen) {
              if (v2.agentWikiInspectLoadingId === entryId) v2.agentWikiInspectLoadingId = null;
              if (v2.viewMode === 'wiki' && stage.isConnected !== false && !v2.searchComposing) humanRerender();
            }
          }
        };
        if (humanCard) {
          humanCard._openResourceTimeline = () => {
            sourcesByCard.get(humanCard)?.showPersonal();
            if (v2.viewMode !== 'timeline') v2.prevNonTimelineViewMode = v2.viewMode || 'graph';
            cancelGraphResourceEnrich();
            cancelAgentWikiPending();
            v2.debugMode = false;
            v2.viewMode = 'timeline';
            v2.humanResourceTimeline = true;
            v2.pendingResourceTimelineLoad = false;
            v2.humanSelectedKey = null;
            v2.humanMoreOpen = false;
            v2.resetHumanScroll = true;
            void triggerResourceTimelineLoad();
          };
          humanCard._setOntologyViewMode = (mode) => {
            if (mode !== 'graph' && mode !== 'list' && mode !== 'timeline' && mode !== 'wiki') return;
            sourcesByCard.get(humanCard)?.showPersonal();
            if (mode === 'timeline') {
              humanCard._openResourceTimeline();
              return;
            }
            if (mode === 'wiki') {
              exitResourceTimelineToMode(v2, 'wiki', { cancelGraphEnrich: cancelGraphResourceEnrich });
              v2.humanMoreOpen = false;
              v2.resetHumanScroll = true;
              void triggerAgentWikiLoad();
              return;
            }
            cancelAgentWikiPending();
            v2.debugMode = false;
            exitResourceTimelineToMode(v2, mode, { cancelGraphEnrich: cancelGraphResourceEnrich });
            v2.humanMoreOpen = false;
            v2.resetHumanScroll = true;
            humanRerender();
          };
        }
        if (v2.humanResourceTimeline === true && v2.pendingResourceTimelineLoad === true && !v2.resourceTimelineLoading) {
          v2.pendingResourceTimelineLoad = false;
          void Promise.resolve().then(() => {
            if (v2.humanResourceTimeline === true && v2.debugMode !== true && !v2.resourceTimelineLoading && stage.isConnected !== false) {
              void triggerResourceTimelineLoad();
            }
          });
        }
        const retry = v2.graphResourceRetry;
        if (retry) {
          // A newer mutation or explicit refresh supersedes this missed sample.
          if (retry.gen !== v2.graphResourceGen || retry.graph !== graph) v2.graphResourceRetry = null;
          else if (!graphViewActive) retry.left = true;
          else if (retry.left || retry.once) {
            if (retry.left) v2.graphResourceRetry = null;
            v2.graphResourceLoadedFor = null;
          }
        }
        if (graphViewActive && !hvm.productView && v2.debugMode !== true && v2.graphResourceLoadedFor !== graph && !v2.graphResourceLoading) {
          void Promise.resolve().then(() => {
            if (v2.viewMode === 'graph' && v2.debugMode !== true && v2.graphResourceLoadedFor !== graph && !v2.graphResourceLoading && stage.isConnected !== false) {
              void triggerGraphResourceEnrich();
            }
          });
        }
        const agencyCopy = mapV2.ONTOLOGY_AGENCY_TEXT;
        const overviewSummaryEl = !hvm.productView && hvm.topics.length >= 2 && hvm.overviewSummary?.label
          ? el('span', {
            class: 'egd-ontology-human-summary',
            style: { flexShrink: '0', whiteSpace: 'nowrap' },
            data: {
              testid: 'ontology-human-summary',
              subjects: String(hvm.overviewSummary.subjectCount || hvm.topics.length),
              facts: String(hvm.overviewSummary.factCount || 0),
            },
          }, hvm.overviewSummary.label)
          : null;
        const duplicateCandidateCount = Number(hvm.duplicateCandidateCount) || 0;
        const firstDuplicateSubjectId = typeof hvm.firstDuplicateSubjectId === 'string' && hvm.firstDuplicateSubjectId
          ? hvm.firstDuplicateSubjectId
          : null;
        const duplicateJumpBtn = duplicateCandidateCount > 0 && firstDuplicateSubjectId && typeof agencyCopy?.duplicateJumpPill === 'function'
          ? el('button', {
            type: 'button',
            class: 'egd-ontology-human-filter-btn egd-ontology-human-dup-jump-btn egd-ontology-cleanup-pill',
            style: { flexShrink: '0', whiteSpace: 'nowrap' },
            title: typeof agencyCopy.duplicateJumpHint === 'function' ? agencyCopy.duplicateJumpHint(duplicateCandidateCount) : '',
            data: {
              testid: 'ontology-human-duplicate-jump',
              count: String(duplicateCandidateCount),
              targetSubjectId: firstDuplicateSubjectId,
            },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              exitResourceTimelineToMode(v2, 'list', { cancelGraphEnrich: cancelGraphResourceEnrich });
              v2.humanFilter = 'all';
              v2.humanSliceFilter = 'all';
              v2.humanSelectedKey = null;
              v2.humanMoreOpen = false;
              v2.jumpMissingKey = null;
              if (!hvm.topics.some((t) => t.id === firstDuplicateSubjectId)) {
                v2.searchQuery = '';
              }
              v2.humanSubjectId = firstDuplicateSubjectId;
              v2.graphSelectedNodeId = firstDuplicateSubjectId;
              v2.resetHumanScroll = true;
              v2.pendingHumanFocus = { kind: 'topic', subjectId: firstDuplicateSubjectId };
              humanRerender();
            },
          }, agencyCopy.duplicateJumpPill(duplicateCandidateCount))
          : null;
        const overviewBriefBtn = openBriefHandler && typeof mapV2.buildOverviewVisualBrief === 'function' && hvm.topics.length >= 2 && agencyCopy?.overviewBrief
          ? el('button', {
            type: 'button',
            role: 'menuitem',
            class: 'egd-ontology-human-brief-btn egd-ontology-human-overview-brief-btn egd-ontology-human-more-item',
            title: agencyCopy.overviewBriefHint || '',
            data: { testid: 'ontology-human-overview-brief' },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              const seq = (v2._briefOpenSeq || 0) + 1;
              v2._briefOpenSeq = seq;
              const startMoreSeq = v2._humanMoreSeq || 0;
              const request = ontologyBriefRequest({ mode: 'overview', hvm, graph }, () => mapV2.buildOverviewVisualBrief(hvm, { graph }));
              invokeOntologyBriefOpen(
                request.build,
                request.open || openBriefHandler,
                ({ ok }) => {
                  if (
                    v2._briefOpenSeq !== seq
                    || !v2.humanMoreOpen
                    || (v2._humanMoreSeq || 0) !== startMoreSeq
                    || stage.isConnected === false
                    || localState._mapV2 !== v2
                    || v2.viewMode === 'wiki'
                  ) {
                    return;
                  }
                  if (ok) {
                    v2.humanMoreOpen = false;
                    v2._humanMoreSeq = (v2._humanMoreSeq || 0) + 1;
                    if (v2._secondaryBannerNote?.source === 'brief') v2._secondaryBannerNote = null;
                    if (!v2.bannerNote?.changeId && v2.bannerNote?.tone === 'error' && v2.bannerNote?.source === 'brief') v2.bannerNote = null;
                  } else {
                    setOntologyNonDestructiveBanner(v2, { text: ONTOLOGY_BRIEF_UNAVAILABLE_TEXT, tone: 'error', source: 'brief' });
                  }
                  humanRerender();
                },
              );
            },
          }, agencyCopy.overviewBrief)
          : null;
        const showRelation = graphViewActive && hvm.productView && Boolean(v2.graphRelatedId);
        const timelineInMenu = v2.productFocus === true;
        const timelineLabel = agencyCopy?.viewSwitchTimeline || agencyCopy?.resourceTimelinePill;
        const timelineBtn = typeof mapV2.buildResourceTimelineModel === 'function' && timelineLabel
          ? el('button', {
            type: 'button',
            ...(timelineInMenu ? { role: 'menuitem', ...(resourceTimelineActive ? { 'aria-current': 'page' } : {}) } : { 'aria-pressed': activeViewMode === 'timeline' ? 'true' : 'false' }),
            class: timelineInMenu ? 'egd-ontology-human-more-item' : 'egd-ontology-view-switch-btn egd-ontology-human-filter-btn egd-ontology-human-resource-timeline-btn',
            title: agencyCopy.resourceTimelinePillHint || '',
            data: { testid: 'ontology-human-resource-timeline-toggle', viewMode: 'timeline', slice: 'resource-timeline' },
            onclick: (ev) => switchViewMode('timeline', ev),
          }, timelineLabel)
          : null;
        const quickAddBtn = graph?.windowLog === true && agencyCopy?.quickAddBtn
          ? el('button', {
            type: 'button',
            ...(showRelation ? { role: 'menuitem' } : {}),
            class: showRelation ? 'egd-ontology-human-more-item' : 'egd-ontology-human-add-btn',
            style: { flexShrink: '0', whiteSpace: 'nowrap' },
            title: agencyCopy.quickAddBtnHint || '',
            data: { testid: 'ontology-human-quick-add' },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              v2.humanMoreOpen = false;
              if (showRelation) humanRerender();
              openQuickAddModal({
                stage,
                localState,
                hvm,
                mapV2,
                opener: showRelation ? stage.querySelector?.('[data-testid="ontology-human-more"]') : (ev?.currentTarget || quickAddBtn),
                rerender: humanRerender,
              });
            },
          }, showRelation ? agencyCopy.quickAddTitle : agencyCopy.quickAddBtn)
          : null;
        const exportAllMdBtn = typeof mapV2.formatAllMemoriesMarkdown === 'function' && agencyCopy?.exportAllMd
          ? el('button', {
            type: 'button',
            role: 'menuitem',
            class: 'egd-ontology-human-export-btn egd-ontology-human-more-item',
            title: agencyCopy.exportAllMdHint || '',
            data: { testid: 'ontology-human-export-md' },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              let md = '';
              try {
                const rawMd = mapV2.formatAllMemoriesMarkdown(graph, {
                  resolveRoomName: typeof recordLinks?.roomNameFor === 'function' ? (cid) => recordLinks.roomNameFor(cid) : null,
                  ...(factSplitActive ? { factSplit: true } : {}),
                });
                md = redactOntologyCopyText(rawMd);
              } catch {
                md = '';
              }
              const seq = (v2._copyExportSeq || 0) + 1;
              v2._copyExportSeq = seq;
              if (!md) {
                setOntologyNonDestructiveBanner(v2, { text: ONTOLOGY_COPY_FAILED_TEXT, tone: 'error', source: 'copy' });
                humanRerender();
                return;
              }
              const copyTextHandler = typeof recordLinks?.copyText === 'function' ? recordLinks.copyText : null;
              const startMoreSeq = v2._humanMoreSeq || 0;
              performOntologyCopyText(md, copyTextHandler, (ok) => {
                if (
                  v2._copyExportSeq !== seq
                  || !v2.humanMoreOpen
                  || (v2._humanMoreSeq || 0) !== startMoreSeq
                  || stage.isConnected === false
                  || localState._mapV2 !== v2
                  || v2.viewMode === 'wiki'
                ) {
                  return;
                }
                if (ok) {
                  v2.humanMoreOpen = false;
                  v2._humanMoreSeq = (v2._humanMoreSeq || 0) + 1;
                  if (v2._secondaryBannerNote?.source === 'copy') v2._secondaryBannerNote = null;
                  if (agencyCopy.exportAllMdDone) {
                    setOntologyNonDestructiveBanner(v2, { text: agencyCopy.exportAllMdDone, tone: 'ok', source: 'copy' });
                  }
                } else {
                  setOntologyNonDestructiveBanner(v2, { text: ONTOLOGY_COPY_FAILED_TEXT, tone: 'error', source: 'copy' });
                }
                humanRerender();
              });
            },
          }, agencyCopy.exportAllMd)
          : null;
        const moreMenuItems = [
          ...(showRelation ? [quickAddBtn] : []),
          ...(timelineInMenu ? [timelineBtn] : []),
          humanLogToggleBtn, overviewBriefBtn, exportAllMdBtn, humanRefreshBtn, debugToggleBtn,
        ].filter(Boolean);
        const moreMenuBtn = el('button', {
          type: 'button',
          class: 'egd-ontology-human-more-btn',
          'aria-label': agencyCopy?.moreMenuLabel || H.debugToggle,
          'aria-haspopup': 'menu',
          'aria-expanded': v2.humanMoreOpen ? 'true' : 'false',
          title: agencyCopy?.moreMenuLabel || '',
          data: { testid: 'ontology-human-more' },
          onclick: (ev) => {
            ev?.stopPropagation?.();
            v2.humanMoreOpen = !v2.humanMoreOpen;
            v2._humanMoreSeq = (v2._humanMoreSeq || 0) + 1;
            v2.pendingHumanFocus = { kind: 'more-menu' };
            humanRerender();
          },
        }, '\u22EF');
        const moreMenuEl = el('div', {
          class: 'egd-ontology-human-more-menu',
          role: 'menu',
          'aria-label': agencyCopy?.moreMenuAriaLabel || agencyCopy?.moreMenuLabel || '',
          ...(v2.humanMoreOpen ? {} : { hidden: true }),
          data: { testid: 'ontology-human-more-menu' },
          onclick: (ev) => ev?.stopPropagation?.(),
        }, ...moreMenuItems);
        const moreWrapEl = el('div', {
          class: 'egd-ontology-human-more-wrap',
          style: { flexShrink: '0' },
          data: { testid: 'ontology-human-more-wrap' },
        }, moreMenuBtn, moreMenuEl);
        const allowBarWrap = Boolean(inStackPane || hvm.compact || (stageWidth && stageWidth < barWrapMaxWidth));
        const prevTopicsEl = stage.querySelectorAll?.('.egd-ontology-human-topics')?.[0] || null;
        const savedTopicsLeft = Number(prevTopicsEl?.scrollLeft) || 0;
        const topicsFlexValue = hvm.compact || (timelineInMenu && allowBarWrap)
          ? '1 1 100%'
          : (allowBarWrap ? '1 1 calc(100% - 240px)' : '1 1 140px');
        const topicsEl = el('div', {
          class: 'egd-ontology-human-topics',
          ...(hasTopics ? { role: 'tablist', 'aria-label': H.topicsAriaLabel } : {}),
          data: { testid: 'ontology-human-topics', count: String(topicTabNodes.length) },
          style: {
            flex: topicsFlexValue,
            minWidth: '0',
            overflowX: 'auto',
            overflowY: 'hidden',
          },
          onwheel: (ev) => {
            if (!ev || ev.ctrlKey || ev.metaKey) return;
            const sw = Number(topicsEl.scrollWidth) || 0;
            const cw = Number(topicsEl.clientWidth) || 0;
            if (!(sw > cw + 2)) return;
            const dy = Number(ev.deltaY) || 0;
            const dx = Number(ev.deltaX) || 0;
            if (Math.abs(dy) > Math.abs(dx) && dy !== 0) {
              topicsEl.scrollLeft = Math.max(0, Math.min(sw - cw, (Number(topicsEl.scrollLeft) || 0) + dy));
              ev.preventDefault?.();
              ev.stopPropagation?.();
            }
          },
        },
          ...topicTabNodes,
        );
        const switchViewMode = (nextMode, ev) => {
          ev?.stopPropagation?.();
          cancelGraphPendingClick(v2);
          if (nextMode === 'timeline') {
            if (activeViewMode === 'timeline') {
              exitResourceTimelineToMode(v2, v2.prevNonTimelineViewMode || 'graph', { updatePrevMode: false });
              v2.resetHumanScroll = true;
              if (v2.viewMode === 'wiki') void triggerAgentWikiLoad();
              else humanRerender();
              return;
            }
            cancelGraphResourceEnrich();
            cancelAgentWikiPending();
            v2.prevNonTimelineViewMode = activeViewMode;
            v2.viewMode = 'timeline';
            v2.humanResourceTimeline = true;
            v2.humanSelectedKey = null;
            v2.humanMoreOpen = false;
            v2.resetHumanScroll = true;
            void triggerResourceTimelineLoad();
            return;
          }
          if (nextMode === 'wiki') {
            exitResourceTimelineToMode(v2, 'wiki', { cancelGraphEnrich: cancelGraphResourceEnrich });
            v2.humanSelectedKey = null;
            v2.humanMoreOpen = false;
            v2.resetHumanScroll = true;
            void triggerAgentWikiLoad();
            return;
          }
          cancelAgentWikiPending();
          exitResourceTimelineToMode(v2, nextMode, { cancelGraphEnrich: cancelGraphResourceEnrich });
          if (nextMode === 'graph') v2.humanSelectedKey = null;
          v2.humanMoreOpen = false;
          v2.resetHumanScroll = true;
          humanRerender();
        };
        const viewSwitchEl = agencyCopy?.viewSwitchGraph && agencyCopy?.viewSwitchList
          ? el('div', {
            class: 'egd-ontology-view-switch',
            role: 'group',
            'aria-label': agencyCopy.viewSwitchAriaLabel || '',
            data: { testid: 'ontology-view-switch', activeView: activeViewMode },
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
              flexShrink: '0',
              padding: '2px',
              borderRadius: '999px',
              border: '1px solid var(--egdv-quiet-edge, var(--egd-outline-variant))',
              background: 'var(--egdv-onto-well, var(--egd-surface-elevated, transparent))',
            },
          },
            el('button', {
              type: 'button',
              class: 'egd-ontology-view-switch-btn egd-ontology-human-filter-btn',
              'aria-pressed': activeViewMode === 'graph' ? 'true' : 'false',
              data: { testid: 'ontology-view-tab-graph', viewMode: 'graph' },
              onclick: (ev) => switchViewMode('graph', ev),
            }, agencyCopy.viewSwitchGraph),
            el('button', {
              type: 'button',
              class: 'egd-ontology-view-switch-btn egd-ontology-human-filter-btn',
              'aria-pressed': activeViewMode === 'list' ? 'true' : 'false',
              data: { testid: 'ontology-view-tab-list', viewMode: 'list' },
              onclick: (ev) => switchViewMode('list', ev),
            }, humanDesignOn && hvm.focusedTopic?.reader && !v2.searchQuery && H.reader ? H.reader.explore : agencyCopy.viewSwitchList),
            ...(!timelineInMenu && timelineBtn ? [timelineBtn] : []),
            el('button', {
              type: 'button',
              class: 'egd-ontology-view-switch-btn egd-ontology-human-filter-btn',
              title: H.wikiTabHint || '',
              'aria-pressed': activeViewMode === 'wiki' ? 'true' : 'false',
              data: { testid: 'ontology-view-tab-wiki', viewMode: 'wiki' },
              onclick: (ev) => switchViewMode('wiki', ev),
            }, H.wikiTabLabel || 'Wiki'),
          )
          : null;
        const headerActionsEl = el('div', {
          class: 'egd-ontology-human-bar-actions',
          data: { testid: 'ontology-human-bar-actions' },
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '8px',
            flex: '0 0 auto',
            flexWrap: 'nowrap',
            marginLeft: 'auto',
            maxWidth: '100%',
          },
        },
          humanSearchInput,
          searchClearBtn,
          ...(!showRelation && quickAddBtn ? [quickAddBtn] : []),
          moreWrapEl,
        );
        const topicBar = el('div', {
          class: 'egd-ontology-human-bar',
          data: { testid: 'ontology-human-bar', barWrap: allowBarWrap ? 'true' : 'false' },
          style: {
            flexShrink: '0',
            flexWrap: allowBarWrap ? 'wrap' : 'nowrap',
          },
        },
          ...(viewSwitchEl ? [viewSwitchEl] : []),
          ...(timelineInMenu && allowBarWrap ? [headerActionsEl] : []),
          ...(wikiViewActive ? [] : [topicsEl]),
          ...(!wikiViewActive && overviewSummaryEl ? [overviewSummaryEl] : []),
          ...(duplicateJumpBtn ? [duplicateJumpBtn] : []),
          ...(!timelineInMenu || !allowBarWrap ? [headerActionsEl] : []),
        );

        const mainChildren = [];
        if (!wikiViewActive && v2.bannerNote?.text) {
          const bannerChangeId = v2.bannerNote.changeId || null;
          const bannerCanUndo = Boolean(
            bannerChangeId
            && graph?.windowLog === true
            && recentChanges.some((row) => row.changeId === bannerChangeId && row.canRevert === true),
          );
          const bannerUndoing = Boolean(bannerCanUndo && localState.logBusy === bannerChangeId);
          const bannerActions = [];
          if (bannerCanUndo && agencyCopy?.bannerUndo) {
            bannerActions.push(el('button', {
              type: 'button',
              class: 'egd-ontology-human-banner-undo',
              data: { testid: 'ontology-human-banner-undo', changeId: bannerChangeId },
              ...(bannerUndoing ? { disabled: true } : {}),
              onclick: (ev) => {
                ev?.stopPropagation?.();
                void revertWindowLogEntry(stage, localState, bannerChangeId, humanRerender);
              },
            }, bannerUndoing ? (agencyCopy.bannerUndoing || H.revertingChange) : agencyCopy.bannerUndo));
          }
          bannerActions.push(el('button', {
            type: 'button',
            class: 'egd-ontology-human-prov-close',
            'aria-label': H.closeProvenance,
            data: { testid: 'ontology-human-banner-close' },
            onclick: (ev) => { ev?.stopPropagation?.(); v2.bannerNote = null; v2._secondaryBannerNote = null; humanRerender(); },
          }, '\u00D7'));
          mainChildren.push(el('div', {
            class: 'egd-ontology-human-banner egd-ontology-human-banner-status',
            role: 'status',
            data: {
              testid: 'ontology-human-banner-status',
              tone: v2.bannerNote.tone || 'ok',
              ...(bannerCanUndo ? { reversible: 'true' } : {}),
            },
          },
          el('span', { class: 'egd-ontology-human-banner-text' }, v2.bannerNote.text),
          el('div', { class: 'egd-ontology-human-banner-actions' }, ...bannerActions),
          ));
          if (bannerChangeId && localState.logNote?.changeId === bannerChangeId) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-action-status',
              role: 'status',
              data: { testid: 'ontology-human-banner-error', tone: 'error' },
            }, localState.logNote.text));
          }
          if (bannerChangeId && v2._secondaryBannerNote?.text && v2._secondaryBannerNote.forChangeId === bannerChangeId) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-action-status',
              role: 'status',
              data: { testid: 'ontology-human-banner-secondary', tone: v2._secondaryBannerNote.tone || 'error' },
            }, v2._secondaryBannerNote.text));
          }
        }
        const availSlices = Array.isArray(hvm.focusedTopic?.availableSlices) ? hvm.focusedTopic.availableSlices : [];
        const activeSlice = v2.humanSliceFilter || 'all';
        const onlyReader = humanDesignOn && hvm.focusedTopic?.reader && !v2.searchQuery
          && hvm.focusedTopic.slices.every((sl) => sl.entries.every((entry) => entry.kind === 'snapshot'));
        const showSliceFilters = (!onlyReader && availSlices.length >= 2) || activeSlice !== 'all';
        const showFilterBar = hvm.totalConflictCount > 0 || hvm.supersededCount > 0 || showSliceFilters || Boolean(v2.searchQuery) || v2.humanFilter !== 'all' || v2.humanHideSuperseded === true;
        const hideSecondaryFilterBar = graphViewActive || resourceTimelineActive || wikiViewActive;
        if (showFilterBar) {
          const filterNodes = [];
          if (hvm.totalConflictCount > 0 || v2.humanFilter === 'conflicts') {
            filterNodes.push(
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                'aria-pressed': (!resourceTimelineActive && v2.humanFilter !== 'conflicts') ? 'true' : 'false',
                data: { testid: 'ontology-human-filter-all' },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  exitResourceTimelineToMode(v2, 'list');
                  v2.humanFilter = 'all';
                  v2.resetHumanScroll = true;
                  humanRerender();
                },
              }, H.filterAll),
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                'aria-pressed': (!resourceTimelineActive && v2.humanFilter === 'conflicts') ? 'true' : 'false',
                data: { testid: 'ontology-human-filter-conflicts', count: String(hvm.totalConflictCount) },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  exitResourceTimelineToMode(v2, 'list');
                  v2.humanFilter = v2.humanFilter === 'conflicts' ? 'all' : 'conflicts';
                  v2.resetHumanScroll = true;
                  humanRerender();
                },
              }, H.filterConflicts(hvm.totalConflictCount)),
            );
          }
          if (showSliceFilters) {
            const sliceChoices = ['all', 'past', 'present', 'future'];
            for (const sl of sliceChoices) {
              const label = sl === 'all' ? (agencyCopy?.sliceFilterAll || H.filterAll) : (H.slices?.[sl] || sl);
              filterNodes.push(el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                'aria-pressed': (!resourceTimelineActive && activeSlice === sl) ? 'true' : 'false',
                data: { testid: 'ontology-human-slice-filter', slice: sl },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  exitResourceTimelineToMode(v2, 'list');
                  v2.humanSliceFilter = sl === 'all' ? 'all' : (v2.humanSliceFilter === sl ? 'all' : sl);
                  v2.resetHumanScroll = true;
                  humanRerender();
                },
              }, label));
            }
          }
          if (hvm.supersededCount > 0 || v2.humanHideSuperseded === true) {
            filterNodes.push(
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                'aria-pressed': v2.humanHideSuperseded === true ? 'true' : 'false',
                data: { testid: 'ontology-human-toggle-superseded' },
                onclick: (ev) => { ev?.stopPropagation?.(); v2.humanHideSuperseded = !v2.humanHideSuperseded; humanRerender(); },
              }, v2.humanHideSuperseded === true ? H.showSuperseded(hvm.supersededCount) : H.hideSuperseded),
            );
          }
          if (v2.searchQuery) {
            filterNodes.push(el('span', {
              class: 'egd-ontology-human-action-status',
              data: { testid: 'ontology-human-search-summary' },
            }, H.searchSummary(hvm.topics.length, hvm.matchedItemCount || 0)));
          }
          // Each of these turns the scene into a plain list or thins it out.
          // One press undoes them all, also while there are matches.
          if (v2.searchQuery || v2.humanFilter === 'conflicts' || activeSlice !== 'all' || v2.humanHideSuperseded === true) {
            filterNodes.push(el('button', {
              type: 'button',
              class: 'egd-ontology-human-filter-btn',
              title: ONTOLOGY_SURFACE_COPY.resetFiltersHint,
              data: { testid: 'ontology-human-filter-reset' },
              onmousedown: keepSearchFocus,
              onclick: (ev) => {
                ev?.stopPropagation?.();
                dropSearchDraft();
                v2.humanFilter = 'all';
                v2.humanSliceFilter = 'all';
                v2.humanHideSuperseded = false;
                v2.resetHumanScroll = true;
                v2.pendingHumanFocus = { kind: 'topic', subjectId: v2.humanSubjectId || hvm.focusedTopic?.id };
                humanRerender();
              },
            }, ONTOLOGY_SURFACE_COPY.resetFilters));
          }
          if (filterNodes.length) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-filters',
              ...(hideSecondaryFilterBar ? { hidden: true, style: { display: 'none' } } : {}),
              data: { testid: 'ontology-human-filters', ...(hideSecondaryFilterBar ? { graphHidden: 'true' } : {}) },
            }, ...filterNodes));
          }
        }
        if (v2.humanLogsOpen && recentChanges.length > 0) {
          mainChildren.push(el('section', {
            class: 'egd-ontology-human-log-drawer',
            'aria-label': H.recentChangesTitle,
            data: { testid: 'ontology-human-log-drawer' },
          },
            ...recentChanges.map((row) => el('div', {
              class: 'egd-ontology-human-log-row',
              data: { testid: 'ontology-human-log-row', kind: row.kind, ...(row.reverted ? { reverted: 'true' } : {}) },
            },
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                data: { testid: 'ontology-human-log-jump' },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  if (row.subjectId) v2.humanSubjectId = row.subjectId;
                  if (row.itemKey) v2.humanSelectedKey = row.itemKey;
                  v2.humanLogsOpen = false;
                  humanRerender();
                },
              }, [row.kindLabel, row.summary, row.whenLabel, row.roomLabel, row.reverted ? H.revertedMark : null].filter(Boolean).join(' · ')),
              ...(row.canRevert && graph?.windowLog === true ? [el('button', {
                type: 'button',
                class: 'egd-ontology-human-log-btn',
                data: { testid: 'ontology-human-log-revert', changeId: row.changeId },
                ...(localState.logBusy === row.changeId ? { disabled: true } : {}),
                onclick: (ev) => { ev?.stopPropagation?.(); void revertWindowLogEntry(stage, localState, row.changeId, humanRerender); },
              }, localState.logBusy === row.changeId ? H.revertingChange : H.revertChange)] : []),
              ...(localState.logNote?.changeId === row.changeId
                ? [el('span', { class: 'egd-ontology-human-action-status', role: 'status', data: { testid: 'ontology-human-log-note', tone: 'error' } }, localState.logNote.text)]
                : []),
            )),
          ));
        }
        const usedListBar = worldLoopOn ? worldLoopUsedListNode(v2, mapV2, H, (picked) => { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          if (!picked?.selectable) return; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          if (picked.subjectId && picked.subjectId !== v2.humanSubjectId) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.humanSubjectId = picked.subjectId; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.humanSelectedKey = picked.itemKey; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.jumpMissingKey = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.resetHumanScroll = true; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.pendingHumanFocus = { kind: 'world-loop-jump', itemKey: picked.itemKey, subjectId: picked.subjectId }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            humanRerender(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } else if (picked.itemKey) { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.humanSelectedKey = picked.itemKey; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.jumpMissingKey = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            v2.pendingHumanFocus = { kind: 'world-loop-jump', itemKey: picked.itemKey, subjectId: v2.humanSubjectId || null }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            humanRerender(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        }, () => { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          v2.worldLoopUsedMemories = null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          worldLoopClearHighlight(stage, v2); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          humanRerender(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        }) : null; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        if (usedListBar) mainChildren.push(usedListBar); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
        const promoteFrameHandler = typeof deps?.onPromoteEntityFrame === 'function'
          ? deps.onPromoteEntityFrame
          : (typeof recordLinks?.promoteEntityFrame === 'function' ? recordLinks.promoteEntityFrame : null);
        let relationHeading = null;
        const mountVisualGraphSection = () => {
          if (!graphViewActive || typeof mapV2.buildOntologyVisualGraphModel !== 'function') return null;
          const section = buildVisualGraphSection({
            hvmOpts,
            stage,
            graph,
            localState,
            v2,
            hvm,
            mapV2,
            humanCard,
            humanRerender,
            promoteFrameHandler,
            openResourceBriefHandler,
            openBriefHandler,
            onOpenResourceTimeline: (ev) => switchViewMode('timeline', ev),
            onOpenListForSubject: (sid) => {
              exitResourceTimelineToMode(v2, 'list', { cancelGraphEnrich: cancelGraphResourceEnrich });
              if (sid) v2.humanSubjectId = sid;
              cancelGraphPendingClick(v2);
              v2.resetHumanScroll = true;
              humanRerender();
            },
          });
          if (!section) return null;
          relationHeading = section.relationHeading;
          mountedGraphWrapEl = section.wrap;
          mainChildren.push(section.wrap);
          return section.wrap;
        };
        let copySummaryBtn = null;
        if (resourceTimelineActive && typeof mapV2.buildResourceTimelineModel === 'function') {
          const A = agencyCopy || {};
          const rtModel = buildResourceTimelineModelForGraph(mapV2, graph, v2);
          const rtBriefBtn = (openResourceBriefHandler || openBriefHandler) && typeof mapV2.buildResourceTimelineVisualBrief === 'function'
            ? el('button', {
              type: 'button',
              class: 'egd-ontology-human-brief-btn egd-ontology-human-ghost-btn',
              title: openResourceBriefHandler ? (A.resourceTimelineBriefHint || '') : (A.briefSummaryHint || ''),
              data: {
                testid: 'ontology-resource-timeline-brief',
                mode: openResourceBriefHandler ? 'resource' : 'summary',
              },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                launchResourceTimelineVisualBrief({ mapV2, graph, v2, rtModel, openResourceBriefHandler, openBriefHandler });
              },
            }, openResourceBriefHandler ? (A.resourceTimelineBriefBtn || A.briefSummary || '') : (A.briefSummary || A.resourceTimelineBriefBtn || ''))
            : null;
          mainChildren.push(
            el('div', { class: 'egd-ontology-human-topic-head', data: { testid: 'ontology-resource-timeline-head' } },
              el('h2', { class: 'egd-ontology-human-topic-title', data: { testid: 'ontology-resource-timeline-title' } }, A.resourceTimelineTitle || ''),
              ...(rtBriefBtn ? [el('div', { class: 'egd-ontology-human-topic-actions' }, rtBriefBtn)] : []),
            ),
          );
          if (v2.resourceTimelineLoading && A.resourceTimelineLoading) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-action-status',
              role: 'status',
              data: { testid: 'ontology-resource-timeline-loading' },
            }, A.resourceTimelineLoading));
          } else if (v2.resourceTimelineOffline && !rtModel.hasLiveResources && A.resourceTimelineOfflineNote) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-action-status',
              role: 'status',
              data: { testid: 'ontology-resource-timeline-offline' },
            }, A.resourceTimelineOfflineNote));
          }
          const rtBandNodes = (Array.isArray(rtModel.bands) ? rtModel.bands : []).map((band) => {
            const itemNodes = (Array.isArray(band.items) ? band.items : []).map((item) => {
              const metaParts = [item.summary, item.detail, item.whenLabel].filter(Boolean);
              const badgeNode = item.badge
                ? el('span', { class: 'egd-ontology-human-owner-badge', data: { testid: 'ontology-resource-timeline-badge' } }, item.badge)
                : null;
              const itemChildren = [
                el('span', { class: 'egd-ontology-human-entry-title' }, item.title),
                ...(metaParts.length ? [el('span', { class: 'egd-ontology-human-entry-note' }, metaParts.join(' \u00B7 '))] : []),
                ...(badgeNode ? [badgeNode] : []),
              ];
              if (item.subjectId) {
                return el('button', {
                  type: 'button',
                  class: 'egd-ontology-human-entry egd-ontology-resource-entry',
                  data: {
                    testid: 'ontology-resource-timeline-item',
                    kind: item.kind,
                    subjectId: item.subjectId,
                    ...(item.itemKey ? { itemKey: item.itemKey } : {}),
                  },
                  onclick: (ev) => {
                    ev?.stopPropagation?.();
                    exitResourceTimelineToMode(v2, 'list');
                    v2.humanFilter = 'all';
                    v2.humanSliceFilter = 'all';
                    v2.humanSubjectId = item.subjectId;
                    v2.graphSelectedNodeId = item.subjectId;
                    v2.humanSelectedKey = item.itemKey || null;
                    v2.resetHumanScroll = true;
                    v2.pendingHumanFocus = item.itemKey
                      ? { kind: 'item', itemKey: item.itemKey }
                      : { kind: 'topic', subjectId: item.subjectId };
                    humanRerender();
                  },
                }, ...itemChildren);
              }
              return el('div', {
                class: 'egd-ontology-human-entry egd-ontology-resource-entry',
                data: {
                  testid: 'ontology-resource-timeline-item',
                  kind: item.kind,
                  resourceId: item.id || '',
                },
              }, ...itemChildren);
            });
            return el('section', {
              class: `egd-ontology-human-slice egd-ontology-human-slice-${band.timeSlice || 'present'} egd-ontology-resource-band`,
              data: { testid: 'ontology-resource-timeline-band', band: band.id, timeSlice: band.timeSlice || 'present' },
            },
            el('div', { class: 'egd-ontology-human-slice-label', data: { testid: 'ontology-resource-timeline-band-title' } }, band.title),
            el('div', { class: 'egd-ontology-human-slice-list' },
              ...(itemNodes.length ? itemNodes : [el('div', { class: 'egd-ontology-human-slice-empty', data: { testid: 'ontology-resource-timeline-band-empty' } }, A.resourceTimelineEmptyBand || H.emptySlice)]),
            ),
            );
          });
          mainChildren.push(el('div', {
            class: 'egd-ontology-human-timeline egd-ontology-resource-timeline',
            data: {
              testid: 'ontology-resource-timeline',
              hasLiveResources: rtModel.hasLiveResources ? 'true' : 'false',
              offline: v2.resourceTimelineOffline ? 'true' : 'false',
            },
          }, ...rtBandNodes));
        } else if (wikiViewActive) {
          relationHeading = resolveProductContextHeading({ mapV2, graph, hvm, v2 });
          if (v2.pendingAgentWikiLoad === true) { // the window was opened at this tab
            v2.pendingAgentWikiLoad = false;
            void Promise.resolve().then(() => { if (wikiVisible() && v2.debugMode !== true) void triggerAgentWikiLoad(); });
          }
          const wikiData = v2.agentWikiIndex || null;
          const wikiHealth = v2.agentWikiHealth || null;
          const everyItem = Array.isArray(wikiData?.items) ? wikiData.items : [];
          // More than one Agent's memory in the list (flag EGDESK_WIKI_AGENT_READ): each row says whose it is, and one of them can be looked at alone.
          const agentIds = [...new Set(everyItem.map((item) => item.agentId).filter(Boolean))].sort((a, b) => Number(b === 'agent-main') - Number(a === 'agent-main'));
          const manyAgents = agentIds.length > 1, agentId = manyAgents && agentIds.includes(v2.wikiAgentId) ? v2.wikiAgentId : null;
          const agentLabelOf = (id) => (id === 'agent-main' ? H.wikiAgentShared : recordLinks?.agentName?.(id) || H.wikiAgentUnknown);
          const wikiItems = agentId ? everyItem.filter((item) => item.agentId === agentId) : everyItem;
          // What the upkeep did (flag EGDESK_MEMORY_UPKEEP): asked for only when the bridge says it is there.
          const upkeepOn = graph?.upkeep === true, tidied = upkeepOn && v2.upkeepTidied === true;
          const renderNow = () => (typeof humanCard?._ontologyRender === 'function' ? humanCard._ontologyRender() : humanRerender()); // over the graph the window has then
          const upkeepCtx = { v2, H, mapV2, stage, graph, rerender: renderNow, reloadWiki: () => triggerAgentWikiLoad() };
          let focusRank = 0;
          const keepFocus = (node) => {
            const testid = node.dataset.testid, key = node.dataset.key || '';
            const rank = restoreFocus?.kind !== 'upkeep' ? 0 : testid === restoreFocus.testid ? (key === restoreFocus.key ? 3 : 1) : key && key === restoreFocus.key ? 2 : 0;
            if (rank > focusRank) { focusRank = rank; upkeepFocusTarget = node; }
            return node;
          };
          if (upkeepOn && v2.upkeepLoadedFor !== graph) v2.upkeepReading = loadUpkeep(v2, graph, stage, renderNow);
          const upkeepRows = upkeepOn ? mapV2.buildUpkeepRows(v2.upkeepHistory || {}) : [];
          const aclEpoch = wikiData?.aclEpoch;
          const quarantinedCount = Number(wikiData?.quarantinedCount) || 0;
          const expiredCount = Number(wikiHealth?.health?.expired?.count) || 0;
          const staleCount = Number(
            wikiHealth?.health?.superseded?.staleReferences?.length
            ?? wikiHealth?.health?.staleReferences?.length,
          ) || 0;
          const statusParts = !wikiData || tidied ? [] : [
            H.wikiRecordsCount ? H.wikiRecordsCount(wikiItems.length) : `${wikiItems.length}`,
            ...(quarantinedCount > 0 ? [H.wikiQuarantinedCount ? H.wikiQuarantinedCount(quarantinedCount) : `${quarantinedCount}`] : []),
            ...(expiredCount > 0 ? [H.wikiExpiredCount ? H.wikiExpiredCount(expiredCount) : `${expiredCount}`] : []),
            ...(staleCount > 0 ? [H.wikiStaleCount ? H.wikiStaleCount(staleCount) : `${staleCount}`] : []),
          ];
          const wk = H.wikiKinds || {};
          const kindLabelFor = (item) => {
            const raw = String(item?.kind || item?.itemType || '');
            if (raw === 'file') return wk.file || 'file';
            if (raw === 'command') return wk.command || 'command';
            if (raw === 'page' || raw === 'note') return wk.page || 'page';
            if (raw === 'decision') return wk.decision || 'decision';
            if (raw === 'todo' || raw === 'task') return wk.todo || 'todo';
            if (raw === 'entity' || raw === 'topic') return wk.topic || 'topic';
            return item?.itemType === 'event' ? (wk.event || 'event') : (wk.memory || 'memory');
          };
          const wikiHead = el('div', {
            class: 'egd-ontology-human-topic-head',
            data: { testid: 'ontology-agent-wiki-head' },
          },
            el('h2', { class: 'egd-ontology-human-topic-title', data: { testid: 'ontology-agent-wiki-title' } }, H.wikiTitle || 'Agent Wiki'),
            el('div', { class: 'egd-ontology-human-topic-actions' },
              el('span', { class: 'egd-ontology-human-action-status', data: { testid: 'ontology-agent-wiki-status' } }, statusParts.join(' · ')),
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                data: { testid: 'ontology-agent-wiki-refresh' },
                onclick: (ev) => { ev?.stopPropagation?.(); v2.upkeepLoadedFor = null; void triggerAgentWikiLoad(); },
              }, H.refresh || 'Refresh'),
            ),
          );
          mainChildren.push(wikiHead);
          if (v2.agentWikiNotice) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-action-status egd-ontology-wiki-notice',
              role: v2.agentWikiNoticeTone === 'error' ? 'alert' : 'status',
              data: { testid: 'ontology-agent-wiki-notice', tone: v2.agentWikiNoticeTone || 'info' },
            }, v2.agentWikiNotice));
          }
          if (upkeepOn) {
            const show = (value) => { Object.assign(v2, { upkeepTidied: value, upkeepNote: null, resetHumanScroll: true }); renderNow(); };
            mainChildren.push(...upkeepNoticeNodes(upkeepCtx, keepFocus), wikiChoiceNode({ label: H.upkeepViewAria, testidOf: (key) => `ontology-upkeep-view-${key}`, options: [
              { key: 'active', label: H.upkeepActive, on: !tidied, press: () => show(false) },
              { key: 'tidied', label: H.upkeepTidied(upkeepRows.filter((row) => row.undo).length), on: tidied, press: () => show(true) },
            ] }, keepFocus));
          }
          if (manyAgents && !tidied) {
            const choose = (id) => { Object.assign(v2, { wikiAgentId: id, resetHumanScroll: true }); renderNow(); };
            mainChildren.push(wikiChoiceNode({ label: H.wikiAgentFilterAria, testidOf: () => 'ontology-agent-wiki-agent', options: [
              { key: '', label: H.wikiAgentAll, on: !agentId, press: () => choose(null) },
              ...agentIds.map((id) => ({ key: id, label: agentLabelOf(id), on: id === agentId, press: () => choose(id) })),
            ] }, keepFocus));
          }
          if (tidied) {
            mainChildren.push(...upkeepListNodes(upkeepCtx, upkeepRows, keepFocus));
          } else if (v2.agentWikiLoading) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-action-status',
              role: 'status',
              data: { testid: 'ontology-agent-wiki-loading' },
            }, H.wikiLoading || 'Loading...'));
          } else if (v2.agentWikiOffline) {
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-empty',
              data: { testid: 'ontology-agent-wiki-offline' },
            }, H.wikiOffline || 'Offline'));
          } else if (!wikiItems.length) {
            const emptyQuery = String(v2.searchQuery || '').trim();
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-empty',
              data: { testid: 'ontology-agent-wiki-empty' },
            }, emptyQuery && H.wikiSearchEmpty ? H.wikiSearchEmpty(emptyQuery) : (H.wikiEmpty || 'Empty')));
          } else {
            const wikiRows = wikiItems.map((item) => {
              const entryId = wikiRowId(item);
              const rowGen = v2.agentWikiGen;
              const entryType = wikiRowType(item);
              const rowKey = entryType + ':' + entryId;
              const isShared = v2.agentWikiSharedIds.get(entryId)?.has(entryType) === true;
              const isExpanded = v2.agentWikiExpandedId === entryId && v2.agentWikiExpandedType === entryType;
              const isEditing = v2.agentWikiEditingId === entryId && entryType === 'page';
              const rawDetail = getWikiDetailCacheEntry(entryId);
              const detailData = rawDetail?._itemType === entryType && rawDetail._aclEpoch === aclEpoch ? rawDetail : null;
              const detailLoading = v2.agentWikiInspectLoadingId === entryId;
              const detailError = v2.agentWikiInspectErrorId === entryId;
              const srcText = typeof item.sourceRef === 'string' ? item.sourceRef : '';
              const friendlySrc = srcText && H.wikiFormatSource ? H.wikiFormatSource(srcText) : srcText;
              const eventRow = entryType === 'event' ? H.wikiEventRow?.(item) : null;
              const rowSummary = eventRow?.summary ?? item.summary;
              // The event's own English line, when it names nothing but the address or the file already in the title.
              const eventTarget = /^(?:Browser (?:opened|loaded)|File changed:) (\S.*)$/.exec(String(item.summary || ''))?.[1];
              const repeatsTitle = Boolean(eventTarget) && String(item.title || '').includes(eventTarget);
              const detailNodes = [];
              if (isExpanded) {
                if (detailLoading) {
                  detailNodes.push(el('div', {
                    class: 'egd-ontology-wiki-detail',
                    data: { testid: 'ontology-agent-wiki-detail', state: 'loading' },
                  }, H.wikiInspectLoading || 'Loading...'));
                } else if (detailError) {
                  detailNodes.push(el('div', {
                    class: 'egd-ontology-wiki-detail egd-ontology-wiki-edit-alert',
                    role: 'alert',
                    data: { testid: 'ontology-agent-wiki-detail', state: 'error', entryId },
                  }, H.wikiEditFail || 'Unavailable'));
                } else if (detailData?.quarantined) {
                  detailNodes.push(el('div', {
                    class: 'egd-ontology-wiki-detail',
                    data: { testid: 'ontology-agent-wiki-detail', state: 'quarantined' },
                  }, H.wikiInspectQuarantined || 'Quarantined'));
                } else if (detailData || isEditing) {
                  const detailEntry = detailData?.entry || detailData?.page || detailData?.event || detailData || null;
                  const rawBody = String(detailEntry?.body || detailEntry?.content || item.body || item.summary || '').trim();
                  const bodyText = entryType === 'event' ? H.wikiEventDetail?.(rawBody) : rawBody;
                  const revCount = Array.isArray(detailData?.history?.chain)
                    ? detailData.history.chain.length
                    : (Array.isArray(detailData?.revisions) ? detailData.revisions.length : (Number(detailEntry?.revision) || 0));
                  const detailSrc = String(detailData?.meta?.sourceRef || srcText || '').trim();
                  const exactSrc = entryType === 'event' ? H.wikiFormatSource?.(detailSrc) : detailSrc;
                  const isSaving = v2.agentWikiEditSavingId === entryId;
                  const metaParts = [
                    ...(exactSrc ? [`${H.wikiInspectSourceLabel || 'Source'}: ${exactSrc}`] : []),
                    ...(revCount > 0 && H.wikiInspectRevisionLabel ? [H.wikiInspectRevisionLabel(revCount)] : []),
                  ];
                  if (isEditing) {
                    const draftVal = typeof v2.agentWikiEditDraft === 'string' ? v2.agentWikiEditDraft : bodyText;
                    detailNodes.push(el('div', {
                      class: 'egd-ontology-wiki-detail egd-ontology-wiki-detail-editing',
                      data: { testid: 'ontology-agent-wiki-detail', state: 'editing', entryId },
                    },
                      el('textarea', {
                        class: 'egd-ontology-wiki-edit-input',
                        rows: 4,
                        placeholder: H.wikiEditPlaceholder || '',
                        data: { testid: 'ontology-agent-wiki-edit-input', entryId },
                        oninput: (ev) => {
                          ev?.stopPropagation?.();
                          if (!wikiCurrent(rowGen) || v2.agentWikiEditingId !== entryId) return;
                          v2.agentWikiEditDraft = String(ev?.target?.value ?? '');
                        },
                      }, draftVal),
                      ...(v2.agentWikiNotice && v2.agentWikiNoticeTone === 'error' ? [el('div', {
                        class: 'egd-ontology-wiki-edit-alert',
                        role: 'alert',
                        data: { testid: 'ontology-agent-wiki-edit-alert' },
                      }, v2.agentWikiNotice)] : []),
                      el('div', { class: 'egd-ontology-wiki-edit-actions' },
                        el('button', {
                          type: 'button',
                          class: 'egd-ontology-human-add-btn',
                          disabled: isSaving ? 'true' : null,
                          data: { testid: 'ontology-agent-wiki-edit-save', entryId },
                          onclick: async (ev) => {
                            ev?.stopPropagation?.();
                            if (!wikiCurrent(rowGen) || v2.agentWikiEditingId !== entryId || v2.agentWikiEditSavingId === entryId) return;
                            const nextBody = String(v2.agentWikiEditDraft ?? draftVal ?? '').trim();
                            if (!nextBody) return;
                            const nextSummary = nextBody.split(/\r?\n/)[0]?.trim().slice(0, 140) || String(item.summary || '');
                            v2.agentWikiEditSavingId = entryId;
                            if (v2.viewMode === 'wiki' && stage.isConnected !== false) humanRerender();
                            try {
                              const res = await agentWikiBridgeFetch('/v1/agent-wiki/correct', {
                                method: 'POST',
                                body: {
                                  pageId: entryId,
                                  title: String(item.title || entryId),
                                  summary: nextSummary,
                                  body: nextBody,
                                  reason: H.wikiEditReason || 'user-edit',
                                },
                              });
                              if (!wikiCurrent(rowGen)) return reconcileWikiResponse(res, aclEpoch);
                              if (v2.agentWikiEditSavingId === entryId) v2.agentWikiEditSavingId = null;
                              if (v2.viewMode !== 'wiki' || stage.isConnected === false) return;
                              if (wikiDenied(res)) {
                                await reconcileWikiResponse(res, aclEpoch, true);
                              } else if (res?.ok && res?.data?.ok) {
                                const nextPageId = res.data?.page?.id || entryId;
                                const freshGen = await triggerAgentWikiLoad({ notice: H.wikiEditDone?.() || '', stateEpoch: res.data.stateEpoch });
                                if (wikiCurrent(freshGen) && wikiRow('page', nextPageId)) {
                                  void toggleAgentWikiInspect('page', nextPageId);
                                }
                              } else if (res?.data?.code === 'SECRET_POLICY_VIOLATION' || res?.data?.code === 'SECRET_REJECTED') {
                                v2.agentWikiNoticeTone = 'error';
                                v2.agentWikiNotice = H.wikiEditSecretBlocked || 'Secret blocked';
                                humanRerender();
                              } else {
                                v2.agentWikiNoticeTone = 'error';
                                v2.agentWikiNotice = H.wikiEditFail || 'Edit failed';
                                humanRerender();
                              }
                            } catch {
                              if (!wikiCurrent(rowGen)) return;
                              if (v2.agentWikiEditSavingId === entryId) v2.agentWikiEditSavingId = null;
                              if (v2.viewMode === 'wiki' && stage.isConnected !== false) {
                                v2.agentWikiNoticeTone = 'error';
                                v2.agentWikiNotice = H.wikiEditFail || 'Edit failed';
                                humanRerender();
                              }
                            } finally {
                              if (wikiCurrent(rowGen) && v2.agentWikiEditSavingId === entryId) v2.agentWikiEditSavingId = null;
                            }
                          },
                        }, H.wikiEditSave || 'Save'),
                        el('button', {
                          type: 'button',
                          class: 'egd-ontology-human-filter-btn',
                          data: { testid: 'ontology-agent-wiki-edit-cancel', entryId },
                          onclick: (ev) => {
                            ev?.stopPropagation?.();
                            if (!wikiCurrent(rowGen)) return;
                            v2.agentWikiEditingId = null;
                            v2.agentWikiEditDraft = null;
                            if (!detailData) {
                              v2.agentWikiExpandedId = null;
                              v2.agentWikiExpandedType = null;
                            }
                            if (v2.agentWikiNoticeTone === 'error') { v2.agentWikiNotice = ''; v2.agentWikiNoticeTone = 'info'; }
                            humanRerender();
                          },
                        }, H.wikiEditCancel || 'Cancel'),
                      ),
                    ));
                  } else {
                    detailNodes.push(el('div', {
                      class: 'egd-ontology-wiki-detail',
                      data: { testid: 'ontology-agent-wiki-detail', state: 'ready', entryId },
                    },
                      el('p', { class: 'egd-ontology-wiki-detail-body' }, bodyText || (H.wikiInspectEmptyBody || '')),
                      el('div', { class: 'egd-ontology-wiki-detail-foot' },
                        ...(metaParts.length ? [el('div', { class: 'egd-ontology-wiki-detail-meta' }, metaParts.join(' · '))] : []),
                        ...(entryType === 'page' ? [el('button', {
                          type: 'button',
                          class: 'egd-ontology-human-filter-btn',
                          data: { testid: 'ontology-agent-wiki-edit', entryId },
                          onclick: (ev) => {
                            ev?.stopPropagation?.();
                            if (!wikiCurrent(rowGen)) return;
                            v2.agentWikiEditingId = entryId;
                            v2.agentWikiEditDraft = bodyText;
                            humanRerender();
                          },
                        }, H.wikiEditOpen || 'Edit')] : []),
                      ),
                    ));
                  }
                }
              }
              const inspectButton = el('button', {
                type: 'button',
                class: 'egd-ontology-human-filter-btn',
                'aria-expanded': isExpanded ? 'true' : 'false',
                data: { testid: 'ontology-agent-wiki-inspect', itemType: entryType, entryId },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  if (wikiCurrent(rowGen)) void toggleAgentWikiInspect(entryType, entryId);
                },
              }, isExpanded ? (H.wikiInspectClose || 'Hide') : (H.wikiInspectOpen || 'Inspect'));
              if (restoreFocus?.kind === 'wiki-inspect' && restoreFocus.itemType === entryType && restoreFocus.entryId === entryId) {
                wikiInspectFocusTarget = inspectButton;
              }
              return el('article', {
                class: 'egd-ontology-wiki-row',
                data: { testid: 'ontology-agent-wiki-row', itemType: entryType, entryId, ...(isExpanded ? { expanded: 'true' } : {}) },
              },
                el('div', { class: 'egd-ontology-wiki-row-main' },
                  el('div', { class: 'egd-ontology-wiki-row-head' },
                    el('span', { class: 'egd-ontology-human-owner-badge' }, kindLabelFor(item)),
                    ...(manyAgents ? [el('span', { class: 'egd-ontology-human-owner-badge', data: { testid: 'ontology-agent-wiki-owner' } }, agentLabelOf(item.agentId))] : []),
                    el('strong', { class: 'egd-ontology-wiki-row-title' }, eventRow?.title || String(item.title || entryId)),
                  ),
                  ...(rowSummary && !repeatsTitle ? [el('p', { class: 'egd-ontology-wiki-row-summary' }, String(rowSummary))] : []),
                  ...(friendlySrc ? [el('span', { class: 'egd-ontology-wiki-row-source', title: eventRow ? friendlySrc : srcText }, friendlySrc)] : []),
                ),
                el('div', { class: 'egd-ontology-wiki-row-actions' },
                  inspectButton,
                  el('button', {
                    type: 'button',
                    class: 'egd-ontology-human-filter-btn',
                    'aria-pressed': isShared ? 'true' : 'false',
                    disabled: v2.agentWikiSharingId === rowKey ? 'true' : null,
                    data: { testid: 'ontology-agent-wiki-share', entryId },
                    onclick: async (ev) => {
                      ev?.stopPropagation?.();
                      if (!wikiCurrent(rowGen) || v2.agentWikiSharingId === rowKey) return;
                      v2.agentWikiSharingId = rowKey;
                      if (v2.viewMode === 'wiki' && stage.isConnected !== false) humanRerender();
                      try {
                        const res = await agentWikiBridgeFetch('/v1/agent-wiki/org-share', {
                          method: 'POST',
                          body: { orgId: 'org-default', itemType: entryType, id: entryId, approvedBy: 'owner', reason: H.wikiOrgShareReason || 'owner-approved' },
                        });
                        if (!wikiCurrent(rowGen)) return reconcileWikiResponse(res, aclEpoch);
                        if (v2.agentWikiSharingId === rowKey) v2.agentWikiSharingId = null;
                        if (wikiDenied(res)) {
                          await reconcileWikiResponse(res, aclEpoch, true);
                          return;
                        }
                        if (res?.ok && res.data?.ok) {
                          // A share advances state once. A jump includes other changes
                          // (possibly a revocation); reconcile before confirming the badge.
                          const shareEpoch = res.data.stateEpoch;
                          if (shareEpoch !== v2.agentWikiLastStateEpoch + 1) {
                            const freshGen = await triggerAgentWikiLoad({ stateEpoch: shareEpoch });
                            if (!wikiCurrent(freshGen) || shareEpoch !== v2.agentWikiIndex.stateEpoch) return;
                            const refreshed = wikiRow(entryType, entryId);
                            if (!refreshed || refreshed.orgShared === false) return;
                          }
                          noteWikiState(shareEpoch);
                          markWikiShared(entryType, entryId);
                          v2.agentWikiNoticeTone = 'info';
                          v2.agentWikiNotice = H.wikiOrgShareDone?.() || '';
                        } else {
                          v2.agentWikiNoticeTone = 'error';
                          v2.agentWikiNotice = H.wikiOrgShareFail || 'Share failed';
                        }
                      } catch {
                        if (!wikiCurrent(rowGen)) return;
                        if (v2.agentWikiSharingId === rowKey) v2.agentWikiSharingId = null;
                        v2.agentWikiNoticeTone = 'error';
                        v2.agentWikiNotice = H.wikiOrgShareErr || 'Share error';
                      } finally {
                        if (wikiCurrent(rowGen) && v2.agentWikiSharingId === rowKey) v2.agentWikiSharingId = null;
                      }
                      if (wikiVisible() && !v2.searchComposing) humanRerender();
                    },
                  }, isShared ? (H.wikiOrgShared || 'Shared') : (H.wikiOrgShare || 'Share')),
                  el('button', {
                    type: 'button',
                    class: 'egd-ontology-human-log-btn',
                    disabled: v2.agentWikiForgettingId === rowKey ? 'true' : null,
                    data: { testid: 'ontology-agent-wiki-forget', entryId },
                    onclick: async (ev) => {
                      ev?.stopPropagation?.();
                      if (!wikiCurrent(rowGen) || v2.agentWikiForgettingId === rowKey) return;
                      v2.agentWikiForgettingId = rowKey;
                      if (v2.viewMode === 'wiki' && stage.isConnected !== false) humanRerender();
                      try {
                        const res = await agentWikiBridgeFetch('/v1/agent-wiki/forget', {
                          method: 'POST',
                          body: { itemType: entryType, id: entryId },
                        });
                        // A committed delete may have overtaken a refresh. Never reapply
                        // the old rows: invalidate the visible snapshot and read afresh.
                        if (!wikiCurrent(rowGen) && !(res?.ok && res.data?.ok && wikiVisible()
                          && (v2.agentWikiLoading || wikiRow(entryType, entryId)))) return;
                        if (v2.agentWikiForgettingId === rowKey) v2.agentWikiForgettingId = null;
                        if (wikiDenied(res)) {
                          await reconcileWikiResponse(res, aclEpoch, true);
                          return;
                        }
                        if (res?.ok && res.data?.ok) {
                          // The logical deletion is committed even if WAL cleanup is deferred.
                          // Drop titles, drafts and any cached health details before reading again.
                          const notice = res.data.result?.walTruncated === false ? H.wikiForgetPending : H.wikiForgetDone?.();
                          await triggerAgentWikiLoad({ notice, transient: true, stateEpoch: res.data.stateEpoch ?? wikiData.stateEpoch + 1 });
                          return;
                        } else {
                          v2.agentWikiNoticeTone = 'error';
                          v2.agentWikiNotice = H.wikiForgetFail || 'Forget failed';
                        }
                      } catch {
                        if (!wikiCurrent(rowGen)) return;
                        if (v2.agentWikiForgettingId === rowKey) v2.agentWikiForgettingId = null;
                        v2.agentWikiNoticeTone = 'error';
                        v2.agentWikiNotice = H.wikiForgetErr || 'Forget error';
                      } finally {
                        if (wikiCurrent(rowGen) && v2.agentWikiForgettingId === rowKey) v2.agentWikiForgettingId = null;
                      }
                      if (v2.viewMode === 'wiki' && stage.isConnected !== false) humanRerender();
                    },
                  }, H.wikiForget || 'Forget'),
                ),
                ...detailNodes,
              );
            });
            mainChildren.push(el('div', {
              class: 'egd-ontology-wiki-list',
              data: { testid: 'ontology-agent-wiki-panel', aclEpoch: String(aclEpoch), quarantinedCount: String(quarantinedCount) },
            }, ...wikiRows));
          }
        } else if (hvm.isEmpty || !hvm.focusedTopic) {
          if (v2.searchQuery) {
            const emptyBanner = el('div', { class: 'egd-ontology-human-empty egd-ontology-human-search-empty', data: { testid: 'ontology-human-empty' } },
              el('span', {}, H.emptySearch(v2.searchQuery)),
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-search-clear',
                data: { testid: 'ontology-human-search-clear' },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  v2.searchQuery = '';
                  v2.pendingHumanFocus = { kind: 'search', start: 0, end: 0 };
                  humanRerender();
                },
              }, H.clearSearch),
            );
            const mountedGraph = mountVisualGraphSection();
            const graphMatchCount = Number(mountedGraph?.dataset?.searchMatches || 0);
            if (!(graphMatchCount > 0)) {
              if (mountedGraph) mainChildren.splice(mainChildren.indexOf(mountedGraph), 0, emptyBanner);
              else mainChildren.push(emptyBanner);
            }
          } else if (v2.humanFilter === 'conflicts' || v2.humanHideSuperseded === true || (v2.humanSliceFilter && v2.humanSliceFilter !== 'all')) {
            mainChildren.push(el('div', { class: 'egd-ontology-human-empty egd-ontology-human-search-empty', data: { testid: 'ontology-human-empty' } },
              el('span', {}, H.filterEmpty),
              el('button', {
                type: 'button',
                class: 'egd-ontology-human-search-clear',
                data: { testid: 'ontology-human-filter-clear' },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  v2.humanFilter = 'all';
                  v2.humanSliceFilter = 'all';
                  v2.humanHideSuperseded = false;
                  humanRerender();
                },
              }, H.clearFilter),
            ));
          } else {
            const emptyAddBtn = graph?.windowLog === true && agencyCopy?.emptyAddCta
              ? el('button', {
                type: 'button',
                class: 'egd-ontology-human-empty-cta',
                title: agencyCopy.emptyAddCtaHint || '',
                data: { testid: 'ontology-human-empty-add' },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  openQuickAddModal({
                    stage,
                    localState,
                    hvm,
                    mapV2,
                    opener: ev?.currentTarget || emptyAddBtn,
                    rerender: humanRerender,
                  });
                },
              }, agencyCopy.emptyAddCta)
              : null;
            mainChildren.push(el('div', {
              class: 'egd-ontology-human-empty',
              data: { testid: 'ontology-human-empty', ...(emptyAddBtn ? { emptyOnboarding: 'true' } : {}) },
            },
              el('span', { class: 'egd-ontology-human-empty-msg' }, H.emptyWorld),
              ...(emptyAddBtn ? [emptyAddBtn] : []),
            ));
          }
        } else {
          mountVisualGraphSection();
          const copyTextHandler = typeof recordLinks?.copyText === 'function' ? recordLinks.copyText : null;
          const A = agencyCopy;
          buildListPanelChildrenFor = (listModel) => {
          const listPanelChildren = [];
          const listFocused = listModel.focusedTopic;
          const topicRelations = new Map();
          let topicRelated = Array.isArray(listFocused.relatedSubjects) ? listFocused.relatedSubjects : [];
          let readPeer = null;
          if (!graphViewActive && listModel.productView && !v2.searchQuery) {
            const view = mapV2.productConceptView(graph, listFocused.id);
            const names = new Map(view?.nodes.map(({ id, label }) => [id, label]));
            const edgesByPeer = new Map();
            for (const edge of view?.edges || []) {
              const peer = edge.source === listFocused.id ? edge.target : edge.source;
              if (!edgesByPeer.has(peer)) edgesByPeer.set(peer, []);
              edgesByPeer.get(peer).push(edge);
            }
            for (const [peer, edges] of edgesByPeer) {
              topicRelations.set(peer, describeProductRelations(mapV2, names, edges, listFocused.id, peer));
            }
            const existingById = new Map(topicRelated.map((rel) => [rel.id, rel]));
            const allDirectPeers = [...edgesByPeer.entries()]
              .map(([peer, edges]) => ({
                ...(existingById.get(peer) || {}),
                id: peer,
                label: names.get(peer) || existingById.get(peer)?.label || peer,
                relationCount: edges.length,
              }))
              .sort((a, b) => b.relationCount - a.relationCount || a.label.localeCompare(b.label, 'ko'));
            if (allDirectPeers.length) topicRelated = allDirectPeers;
            const selected = selectedProductRelation(topicRelations.get(v2.graphRelatedId), v2.graphRelatedId, v2.graphRelationKey);
            if (selected) {
              relationHeading = productRelationHeading(selected);
              // The relation being read leads the list, even outside the few topics shown by default.
              readPeer = selected.peer;
              topicRelated = [topicRelated.find(rel => rel.id === readPeer) || { id: readPeer, label: names.get(readPeer) },
                ...topicRelated.filter(rel => rel.id !== readPeer)];
            } else {
              relationHeading = resolveProductContextHeading({ mapV2, graph, hvm: listModel, v2 });
            }
          }
          const relatedExpanded = Boolean(v2.relatedExpanded && v2.relatedExpanded[listFocused.id]);
          const hasOverflowRelated = topicRelated.length > LIST_RELATED_DEFAULT_LIMIT;
          const visibleTopicRelated = hasOverflowRelated && !relatedExpanded
            ? topicRelated.slice(0, LIST_RELATED_DEFAULT_LIMIT)
            : topicRelated;
          const hiddenRelatedCount = Math.max(0, topicRelated.length - visibleTopicRelated.length);
          const relatedSection = topicRelated.length > 0 && agencyCopy?.relatedSubjectsHeading
            ? el('section', {
              class: 'egd-ontology-human-related',
              data: {
                testid: 'ontology-human-related',
                totalCount: String(topicRelated.length),
                visibleCount: String(visibleTopicRelated.length),
              },
            },
              el('div', { class: 'egd-ontology-human-related-label' }, agencyCopy.relatedSubjectsHeading),
              el('div', { class: 'egd-ontology-human-related-list' },
                ...visibleTopicRelated.map((rel) => {
                  const relation = topicRelations.get(rel.id);
                  return el('button', {
                    type: 'button',
                    class: 'egd-ontology-human-related-chip',
                    'aria-current': rel.id === readPeer ? 'true' : null,
                    ...(relation?.length ? { 'aria-label': relation.map(row => row.description).join(' / ') } : {}),
                    title: typeof agencyCopy.relatedSubjectHint === 'function' ? agencyCopy.relatedSubjectHint(rel.label) : rel.label,
                    data: { testid: 'ontology-human-related-chip', subjectId: rel.id },
                    onclick: (ev) => {
                      ev?.stopPropagation?.();
                      navigateRelatedTopic(rel.id);
                    },
                  },
                  el('span', { class: 'egd-ontology-human-related-chip-name' }, rel.label),
                  ...(relation?.length
                    ? [el('span', { class: 'egd-ontology-human-related-chip-count' }, relation.map(row => row.direction + ' ' + row.action).join(' · '))]
                    : (rel.relationCount > 1 ? [el('span', { class: 'egd-ontology-human-related-chip-count' }, String(rel.relationCount))] : [])),
                  );
                }),
                ...(hasOverflowRelated ? [el('button', {
                  type: 'button',
                  class: 'egd-ontology-human-related-chip egd-ontology-human-related-more',
                  'aria-expanded': relatedExpanded ? 'true' : 'false',
                  data: { testid: 'ontology-human-related-more', subjectId: listFocused.id, hiddenCount: String(hiddenRelatedCount) },
                  onclick: (ev) => {
                    ev?.stopPropagation?.();
                    if (!v2.relatedExpanded || Object.getPrototypeOf(v2.relatedExpanded) !== null) {
                      v2.relatedExpanded = Object.create(null);
                    }
                    v2.relatedExpanded[listFocused.id] = !relatedExpanded;
                    stage._egdHumanRenderKey = null;
                    humanRerender();
                  },
                }, relatedExpanded
                  ? (agencyCopy.relatedSubjectsLess || '')
                  : (typeof agencyCopy.relatedSubjectsMore === 'function'
                    ? agencyCopy.relatedSubjectsMore(hiddenRelatedCount)
                    : `+${hiddenRelatedCount}`))] : []),
              ),
            )
            : null;
          const isCopied = v2.copiedSubjectId === listFocused.id;
          const curCopySummaryBtn = typeof mapV2.formatSubjectMemoryMarkdown === 'function' && A?.copySummary
            ? el('button', {
              type: 'button',
              class: 'egd-ontology-human-copy-btn egd-ontology-human-ghost-btn',
              title: A.copySummaryHint || '',
              data: {
                testid: 'ontology-human-copy-summary',
                subjectId: listFocused.id,
                copied: isCopied ? 'true' : 'false',
              },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                let md = '';
                try {
                  const rawMd = mapV2.formatSubjectMemoryMarkdown(listModel, listFocused.id, { graph });
                  md = redactOntologyCopyText(rawMd);
                } catch {
                  md = '';
                }
                if (!md) return;
                const seq = (v2._copySummarySeq || 0) + 1;
                v2._copySummarySeq = seq;
                const targetSubjectId = listFocused.id;
                const clickedBtn = ev?.currentTarget || curCopySummaryBtn;
                const activeAtClick = typeof document !== 'undefined' ? document.activeElement : null;
                performOntologyCopyText(md, copyTextHandler, (ok, isAsync) => {
                  if (
                    v2._copySummarySeq !== seq
                    || stage.isConnected === false
                    || localState._mapV2 !== v2
                    || v2.viewMode === 'wiki'
                    || (v2.humanSubjectId && v2.humanSubjectId !== targetSubjectId)
                  ) {
                    return;
                  }
                  if (!ok) {
                    if (v2.copiedSubjectId === targetSubjectId) {
                      if (v2.copiedTimer) {
                        try { clearTimeout(v2.copiedTimer); } catch { /* ignore */ }
                        v2.copiedTimer = null;
                      }
                      v2.copiedSubjectId = null;
                    }
                    setOntologyNonDestructiveBanner(v2, { text: ONTOLOGY_COPY_FAILED_TEXT, tone: 'error', source: 'copy' });
                    humanRerender();
                    return;
                  }
                  if (v2.copiedTimer) {
                    try { clearTimeout(v2.copiedTimer); } catch { /* ignore */ }
                    v2.copiedTimer = null;
                  }
                  if (v2._secondaryBannerNote?.source === 'copy') v2._secondaryBannerNote = null;
                  if (!v2.bannerNote?.changeId && v2.bannerNote?.tone === 'error' && v2.bannerNote?.source === 'copy') v2.bannerNote = null;
                  const copiedSuccessSeq = (v2._copiedSuccessSeq || 0) + 1;
                  v2._copiedSuccessSeq = copiedSuccessSeq;
                  v2.copiedSubjectId = targetSubjectId;
                  if (shouldRestoreOntologyButtonFocus(isAsync, clickedBtn, activeAtClick)) {
                    v2.pendingHumanFocus = { kind: 'copy-summary' };
                  }
                  const timerId = setTimeout(() => {
                    if (v2.copiedTimer === timerId) v2.copiedTimer = null;
                    if (v2._copiedSuccessSeq !== copiedSuccessSeq || localState._mapV2 !== v2) return;
                    if (v2.copiedSubjectId === targetSubjectId) {
                      v2.copiedSubjectId = null;
                      if (stage.isConnected !== false) {
                        const liveBtn = stage.querySelector?.('[data-testid="ontology-human-copy-summary"]');
                        if (liveBtn && (!liveBtn.dataset?.subjectId || liveBtn.dataset.subjectId === targetSubjectId)) {
                          if (liveBtn.dataset) liveBtn.dataset.copied = 'false';
                          liveBtn.textContent = A.copySummary;
                        }
                        stage._egdHumanRenderKey = null;
                      }
                    }
                  }, 1600);
                  v2.copiedTimer = timerId;
                  v2.copiedTimer?.unref?.();
                  humanRerender();
                });
              },
            }, isCopied ? (A.copiedSummary || A.copySummary) : A.copySummary)
            : null;
          if (listModel === hvm) copySummaryBtn = curCopySummaryBtn;
          const briefBtn = openBriefHandler && typeof mapV2.buildSubjectVisualBrief === 'function' && A?.briefSummary
            ? el('button', {
              type: 'button',
              class: 'egd-ontology-human-brief-btn egd-ontology-human-ghost-btn',
              title: A.briefSummaryHint || '',
              data: { testid: 'ontology-human-brief-summary', subjectId: listFocused.id },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                const seq = (v2._briefOpenSeq || 0) + 1;
                v2._briefOpenSeq = seq;
                const targetSubjectId = listFocused.id;
                const request = ontologyBriefRequest({ mode: 'subject', subjectId: targetSubjectId, hvm: listModel, graph },
                  () => mapV2.buildSubjectVisualBrief(listModel, targetSubjectId, { graph }));
                invokeOntologyBriefOpen(
                  request.build,
                  request.open || openBriefHandler,
                  ({ ok }) => {
                    if (
                      v2._briefOpenSeq !== seq
                      || stage.isConnected === false
                      || localState._mapV2 !== v2
                      || v2.viewMode === 'wiki'
                      || (v2.humanSubjectId && v2.humanSubjectId !== targetSubjectId)
                    ) {
                      return;
                    }
                    if (!ok) {
                      setOntologyNonDestructiveBanner(v2, { text: ONTOLOGY_BRIEF_UNAVAILABLE_TEXT, tone: 'error', source: 'brief' });
                      humanRerender();
                    } else {
                      let cleared = false;
                      if (v2._secondaryBannerNote?.source === 'brief') { v2._secondaryBannerNote = null; cleared = true; }
                      if (!v2.bannerNote?.changeId && v2.bannerNote?.tone === 'error' && v2.bannerNote?.source === 'brief') { v2.bannerNote = null; cleared = true; }
                      if (cleared) humanRerender();
                    }
                  },
                );
              },
            }, A.briefSummary)
            : null;
          const promoteFrameBtn = listFocused?.id && graph?.readerOnly !== true
            ? el('button', {
              type: 'button',
              class: 'egd-ontology-human-promote-frame egd-ontology-human-ghost-btn',
              title: ENTITY_FRAME_PROMOTE_COPY.hint,
              data: { testid: 'ontology-promote-frame', subjectId: listFocused.id },
              disabled: frameGraphByState.get(localState) !== graph,
              onclick: (ev) => {
                ev?.stopPropagation?.();
                triggerPromoteFrameForSubject({
                  hvm: listModel,
                  graph,
                  subjectId: listFocused.id,
                  localState,
                  mapV2,
                  targets: [ev?.currentTarget || promoteFrameBtn, stage, humanCard],
                  promoteFrameHandler,
                });
              },
            }, ENTITY_FRAME_PROMOTE_COPY.label)
            : null;
          const topicActions = [curCopySummaryBtn, briefBtn, promoteFrameBtn].filter(Boolean);
          const originalLabel = (!listModel.productView || v2.searchQuery) && hvm.topics.find(topic => topic.id === listFocused.id)?.originalLabel;
          const topicTitle = el('h2', { class: 'egd-ontology-human-topic-title', data: { testid: 'ontology-human-topic-title' } },
            ...hlText(listFocused.label),
            ...(originalLabel ? [el('small', {}, ' · ', ...hlText(originalLabel))] : []));
          const topicHead = el('div', { class: 'egd-ontology-human-topic-head' }, topicTitle,
            ...(topicActions.length ? [el('div', { class: 'egd-ontology-human-topic-actions' }, ...topicActions)] : []));
          listPanelChildren.push(topicHead);
          {
            const hvm = listModel;
            const mergePeers = Array.isArray(hvm.focusedTopic?.nearDuplicatePeers) ? hvm.focusedTopic.nearDuplicatePeers : [];
            const mergePeer = graph?.windowLog === true && mergePeers.length > 0 ? mergePeers[0] : null;
            if (mergePeer && A?.mergeSuggestionPrefix && A?.mergeAction) {
              const mergeTargetId = hvm.focusedTopic.mergeNodeId || hvm.focusedTopic.id;
              listPanelChildren.push(
                el('div', {
                  class: 'egd-ontology-human-merge-hint',
                  role: 'status',
                  data: {
                    testid: 'ontology-merge-suggestion',
                    targetId: mergeTargetId,
                    sourceId: mergePeer.id,
                  },
                  style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexShrink: '0', flexWrap: 'wrap' },
                },
                  el('span', { class: 'egd-ontology-human-merge-hint-text' }, A.mergeSuggestionPrefix(mergePeer.label)),
                  createMergeSubjectButton({
                    stage,
                    localState,
                    v2,
                    mapV2,
                    humanRerender,
                    targetId: mergeTargetId,
                    focusSubjectId: hvm.focusedTopic.id,
                    targetLabel: hvm.focusedTopic.label,
                    sourceId: mergePeer.id,
                    sourceLabel: mergePeer.label,
                    className: 'egd-ontology-human-merge-btn egd-ontology-human-ghost-btn',
                    testid: 'ontology-merge-subject-btn',
                  }),
                ),
              );
          }
          const withReader = humanDesignOn && H.reader && listFocused.reader && !v2.searchQuery && v2.humanFilter !== 'conflicts'
            && (!v2.humanSliceFilter || v2.humanSliceFilter === 'all') && getReaderView();
          if (withReader) {
            const jumpKey = (pendingConceptId || pendingSnapshotId || pendingChangeId || worldLoopFocus.hasFocus)
              ? hvm.selectedKey : null;
            listPanelChildren.push(withReader.renderSubjectReader({
              topic: listFocused, v2, copy: H.reader, hlText, humanBtn, activateTopic,
              isCurrent: () => !stage.inert && stage.isConnected !== false && !humanCard?._ontologyDisposed,
              rerender: humanRerender, focusTargets: readerTargets, jumpKey, topicTitle, topicHead,
            }));
          }
          // The tree is a view onto a single frame. Keep the full time index
          // for source jumps, revised plan text and multi-item answer receipts.
          const includeIndex = !withReader || graph?.readerOnly !== true;
          const sliceNodes = (includeIndex ? listFocused.slices : []).map((sl) => {
            const entryNodes = sl.entries.map((entry) => {
              if (entry.parts && entry.parts.length) {
                const groupHl = worldLoopOn && Boolean(entry.highlighted || v2.worldLoopHighlightedKeys?.has?.(entry.itemKey)); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
                const groupChipDoc = resolveVpcChipDoc(stage);
                const groupVpcChip = entry.provenance?.vpcProvenance
                  ? renderVpcProvenanceChip(groupChipDoc, entry.provenance.vpcProvenance, {
                    asSpan: true,
                    onOpenSource: typeof recordLinks?.openVpcSource === 'function' ? recordLinks.openVpcSource : null,
                  })
                  : null;
                const groupCandBadge = entry.provenance?.vpcProvenance
                  ? renderVpcCandidateBadge(groupChipDoc, entry.provenance.vpcProvenance)
                  : null;
                return el('div', {
                  class: `egd-ontology-human-group${entry.superseded ? ' egd-ontology-human-superseded' : ''}`,
                  data: { testid: 'ontology-human-group', kind: entry.kind, superseded: entry.superseded ? 'true' : 'false' },
                },
                  humanBtn(
                    `egd-ontology-human-entry egd-ontology-human-group-head${entry.superseded ? ' egd-ontology-human-superseded' : ''}${groupHl ? ' egd-ontology-loop-highlight' : ''}`,
                    'ontology-human-entry',
                    entry.itemKey,
                    { kind: entry.kind, timeSlice: sl.slice, superseded: entry.superseded ? 'true' : 'false', ...(groupHl ? { worldLoopHighlight: 'true' } : {}) },
                    el('span', { class: 'egd-ontology-human-entry-title' }, ...hlText(entry.title)),
                    ...(entry.bodyText ? [el('span', { class: 'egd-ontology-human-entry-note', data: { testid: 'ontology-human-snapshot-body' } }, ...hlText(entry.bodyText))] : []),
                    ...(entry.note ? [el('span', { class: 'egd-ontology-human-entry-note' }, ...hlText(entry.note))] : []),
                    ...(groupVpcChip ? [groupVpcChip] : []),
                    ...(groupCandBadge ? [groupCandBadge] : []),
                  ),
                  el('div', { class: 'egd-ontology-human-parts', data: { testid: 'ontology-human-parts' } },
                    ...entry.parts.map((part) => {
                      const partHl = worldLoopOn && Boolean(part.highlighted || v2.worldLoopHighlightedKeys?.has?.(part.itemKey)); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
                      return humanBtn(
                        `egd-ontology-human-part egd-ontology-human-part-${part.layer}${partHl ? ' egd-ontology-loop-highlight' : ''}`,
                        'ontology-human-part',
                        part.itemKey,
                        { layer: part.layer, timeSlice: sl.slice, ...(partHl ? { worldLoopHighlight: 'true' } : {}) },
                        ...hlText(part.label),
                      );
                    }),
                  ),
                );
              }
              const wl = worldLoopOn ? worldLoopEntryExtra(entry, v2, stage) : { cls: '', data: {}, nodes: [] }; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
              const ownerFallbackNodes = !worldLoopOn && entry.humanConfirmed && A?.confirmedByMe
                ? [el('span', {
                  class: 'egd-ontology-human-owner-badge',
                  title: A.confirmedByMeHint || '',
                  data: { testid: 'ontology-human-owner-badge', owner: 'person' },
                }, A.confirmedByMe)]
                : [];
              const fallbackChipDoc = resolveVpcChipDoc(stage);
              const vpcFallbackChip = !worldLoopOn && entry.provenance?.vpcProvenance
                ? renderVpcProvenanceChip(fallbackChipDoc, entry.provenance.vpcProvenance, {
                  asSpan: true,
                  onOpenSource: typeof recordLinks?.openVpcSource === 'function' ? recordLinks.openVpcSource : null,
                })
                : null;
              const vpcFallbackCandBadge = !worldLoopOn && entry.provenance?.vpcProvenance
                ? renderVpcCandidateBadge(fallbackChipDoc, entry.provenance.vpcProvenance)
                : null;
              return humanBtn(
                `egd-ontology-human-entry${entry.superseded ? ' egd-ontology-human-superseded' : ''}${entry.contradicts ? ' egd-ontology-human-contradicts' : ''}${wl.cls}`, // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
                'ontology-human-entry',
                entry.itemKey,
                { kind: entry.kind, timeSlice: sl.slice, superseded: entry.superseded ? 'true' : 'false', ...wl.data }, // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
                el('span', { class: 'egd-ontology-human-entry-title' }, ...hlText(entry.title)),
                ...(entry.bodyText ? [el('span', { class: 'egd-ontology-human-entry-note', data: { testid: 'ontology-human-snapshot-body' } }, ...hlText(entry.bodyText))] : []),
                ...(entry.note ? [el('span', { class: 'egd-ontology-human-entry-note' }, ...hlText(entry.note))] : []),
                ...ownerFallbackNodes,
                ...(vpcFallbackChip ? [vpcFallbackChip] : []),
                ...(vpcFallbackCandBadge ? [vpcFallbackCandBadge] : []),
                ...wl.nodes, // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
              );
            });
            return el('section', {
              class: `egd-ontology-human-slice egd-ontology-human-slice-${sl.slice}`,
              data: { testid: 'ontology-human-slice', timeSlice: sl.slice },
            },
              el('div', { class: 'egd-ontology-human-slice-label' }, sl.label),
              el('div', { class: 'egd-ontology-human-slice-list' },
                ...(entryNodes.length ? entryNodes : [el('div', { class: 'egd-ontology-human-slice-empty' }, H.emptySlice)]),
              ),
            );
          });
          const isTopicFiltered = v2.humanFilter === 'conflicts' || v2.humanHideSuperseded === true || (v2.humanSliceFilter && v2.humanSliceFilter !== 'all');
          if (listFocused.isEmpty === true && isTopicFiltered) {
            listPanelChildren.push(el('div', {
              class: 'egd-ontology-human-empty egd-ontology-human-search-empty',
              data: { testid: 'ontology-human-topic-filter-empty' },
            },
            el('span', { class: 'egd-ontology-human-empty-msg' }, H.filterEmpty),
            el('button', {
              type: 'button',
              class: 'egd-ontology-human-search-clear',
              data: { testid: 'ontology-human-filter-clear' },
              onclick: (ev) => {
                ev?.stopPropagation?.();
                v2.humanFilter = 'all';
                v2.humanSliceFilter = 'all';
                v2.humanHideSuperseded = false;
                humanRerender();
              },
            }, H.clearFilter),
            ));
          } else if (listFocused.isEmpty === true) {
            if (listModel.productView && relatedSection) listPanelChildren.push(relatedSection);
            const topicEmptyMsg = typeof A?.emptyTopicMsg === 'function' ? A.emptyTopicMsg(listFocused.label) : H.emptySlice;
            const topicAddBtn = !listModel.productView && graph?.windowLog === true && A?.emptyTopicAddCta
              ? el('button', {
                type: 'button',
                class: 'egd-ontology-human-empty-cta',
                title: A.quickAddBtnHint || '',
                data: { testid: 'ontology-human-topic-empty-add', subjectId: listFocused.id },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  v2.humanMoreOpen = false;
                  openQuickAddModal({
                    stage,
                    localState,
                    hvm: listModel,
                    mapV2,
                    opener: ev?.currentTarget || topicAddBtn,
                    rerender: humanRerender,
                  });
                },
              }, A.emptyTopicAddCta)
              : null;
            listPanelChildren.push(el('div', {
              class: listModel.productView ? 'egd-ontology-human-topic-empty' : 'egd-ontology-human-empty egd-ontology-human-topic-empty',
              ...(listModel.productView ? { style: { color: 'var(--egd-on-surface-variant)', fontSize: '12px' } } : {}),
              data: { testid: 'ontology-human-topic-empty', ...(topicAddBtn ? { emptyOnboarding: 'true' } : {}) },
            },
            el('span', { class: 'egd-ontology-human-empty-msg' }, topicEmptyMsg),
            ...(topicAddBtn ? [topicAddBtn] : []),
            ));
          } else if (includeIndex) {
            const index = el('div', { class: 'egd-ontology-human-timeline', data: { testid: 'ontology-human-timeline' } }, ...sliceNodes);
            if (!withReader) listPanelChildren.push(index);
            else {
              const chooser = el('details', { class: 'egd-reader-index', data: { testid: 'ontology-reader-index' } },
                el('summary', {}, H.reader.index), index);
              const initial = listFocused.slices.some(sl => sl.entries.some(e => e.kind !== 'snapshot' || e.bodyText));
              chooser.open = Boolean(worldLoopFocus.hasFocus || v2.worldLoopHighlightedKeys?.size
                || pendingConceptId || pendingSnapshotId || pendingChangeId
                || (v2.openIndex?.subject === listFocused.id ? v2.openIndex.open : initial));
              chooser.addEventListener?.('toggle', () => {
                if (chooser.isConnected !== false) v2.openIndex = { subject: listFocused.id, open: chooser.open };
              });
              listPanelChildren.push(chooser);
            }
          }
          }
          if (listFocused.extras.length) {
            listPanelChildren.push(el('section', { class: 'egd-ontology-human-extras', data: { testid: 'ontology-human-extras' } },
              el('div', { class: 'egd-ontology-human-extras-label' }, H.extrasHeading),
              el('div', { class: 'egd-ontology-human-extras-list' },
                ...listFocused.extras.map((item) => {
                  const extraChipDoc = resolveVpcChipDoc(stage);
                  const extraVpcChip = item.provenance?.vpcProvenance
                    ? renderVpcProvenanceChip(extraChipDoc, item.provenance.vpcProvenance, {
                      asSpan: true,
                      onOpenSource: typeof recordLinks?.openVpcSource === 'function' ? recordLinks.openVpcSource : null,
                    })
                    : null;
                  const extraCandBadge = item.provenance?.vpcProvenance
                    ? renderVpcCandidateBadge(extraChipDoc, item.provenance.vpcProvenance)
                    : null;
                  return humanBtn(
                    `egd-ontology-human-entry${item.superseded ? ' egd-ontology-human-superseded' : ''}`,
                    'ontology-human-entry',
                    item.itemKey,
                    { kind: item.kind, superseded: item.superseded ? 'true' : 'false' },
                    el('span', { class: 'egd-ontology-human-entry-title' }, ...hlText(item.title)),
                    ...(item.note ? [el('span', { class: 'egd-ontology-human-entry-note' }, ...hlText(item.note))] : []),
                    ...(extraVpcChip ? [extraVpcChip] : []),
                    ...(extraCandBadge ? [extraCandBadge] : []),
                  );
                }),
              ),
            ));
          }
          if (relatedSection && !listPanelChildren.includes(relatedSection)) listPanelChildren.push(relatedSection);
          const codeLinksSection = !graphViewActive
            ? buildCodeLinksSection({
              conceptId: listFocused.id,
              graph,
              v2,
              mapV2,
              stage,
              localState,
              humanCard,
              humanRerender,
              variant: 'list-detail',
              triggerLoad: true,
            })
            : null;
          if (codeLinksSection) listPanelChildren.push(codeLinksSection);
          return listPanelChildren;
          };
          mountedListPanelEl = el('div', {
            class: 'egd-ontology-human-list-panel',
            ...(graphViewActive ? { hidden: true, style: { display: 'none' } } : { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }),
            data: { testid: 'ontology-human-list-panel', ...(graphViewActive ? { graphHidden: 'true' } : {}) },
          }, ...buildListPanelChildrenFor(hvm));
          mainChildren.push(mountedListPanelEl);
        }
        humanMain = el('div', {
          id: humanPanelId,
          ...(hasTopics ? { role: 'tabpanel', ...(activeTabId ? { 'aria-labelledby': activeTabId } : {}) } : {}),
          class: 'egd-ontology-human-main',
          data: { testid: 'ontology-human-main' },
          ...(graphViewActive
            ? { style: { minHeight: '0', flex: '1 1 0', display: 'flex', flexDirection: 'column', overflowY: 'auto' } }
            : ((inStackPane || hvm.compact) ? { style: { minHeight: '0', overflowY: 'auto', flex: '1 1 0' } } : {})),
          onkeydown: (ev) => {
            if (!humanButtonsOrder.length || ev?.isComposing || ev?.keyCode === 229) return;
            const key = ev?.key;
            if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
            const cur = ev?.target;
            const order = humanButtonsOrder.filter(node => !node.closest?.('details.egd-reader-index:not([open])'));
            const idx = order.indexOf(cur);
            if (idx < 0) return;
            let nextIdx = -1;
            if (key === 'ArrowDown' || key === 'ArrowRight') nextIdx = (idx + 1) % order.length;
            else if (key === 'ArrowUp' || key === 'ArrowLeft') nextIdx = (idx - 1 + order.length) % order.length;
            else if (key === 'Home') nextIdx = 0;
            else if (key === 'End') nextIdx = order.length - 1;
            if (nextIdx < 0 || nextIdx === idx) return;
            ev?.preventDefault?.();
            ev?.stopPropagation?.();
            order[nextIdx]?.focus?.();
          },
        }, ...mainChildren);
        humanRootEl = el('div', {
          class: 'egd-ontology-human',
          ...(resourceTimelineActive ? { 'data-resource-timeline-active': 'true' } : {}),
          data: {
            testid: 'ontology-human-map',
            viewMode: activeViewMode,
            look: humanDesignOn ? 'virtual' : 'base',
            layout: hvm.layout,
            compact: hvm.compact ? 'true' : 'false',
            ...(inStackPane ? { stackResilient: 'true' } : {}),
            ...(resourceTimelineActive ? { resourceTimelineActive: 'true' } : {}),
            provenanceOpen: v2.humanSelectedKey ? 'true' : 'false',
            subjectId: hvm.focusedTopic?.id || '',
          },
          ...((inStackPane || hvm.compact) ? { style: { minHeight: '0' } } : {}),
          onclick: (ev) => {
            if (!v2.humanMoreOpen) return;
            if (ev?.target?.closest?.('.egd-ontology-human-more-wrap')) return;
            v2.humanMoreOpen = false;
            v2._humanMoreSeq = (v2._humanMoreSeq || 0) + 1;
            humanRerender();
          },
          onkeydown: (ev) => {
            if (ev?.key !== 'Escape') return;
            if (ev.isComposing || ev.keyCode === 229) return;
            if (v2.humanMoreOpen) {
              ev?.preventDefault?.();
              ev?.stopPropagation?.();
              v2.humanMoreOpen = false;
              v2._humanMoreSeq = (v2._humanMoreSeq || 0) + 1;
              v2.pendingHumanFocus = { kind: 'more-menu' };
              humanRerender();
              return;
            }
            if (graphViewActive && mountedGraphWrapEl?._egdLetGo?.()) {
              ev?.preventDefault?.();
              ev?.stopPropagation?.();
              return;
            }
            if (graphViewActive && v2.graphCardOpen) {
              ev?.preventDefault?.();
              ev?.stopPropagation?.();
              cancelGraphPendingClick(v2);
              v2.graphCardOpen = false;
              if (v2.humanSelectedKey) {
                v2.humanSelectedKey = null;
                v2.jumpMissingKey = null;
                v2.forbidConfirmKey = null;
              }
              humanRerender();
              return;
            }
            if (!v2.humanSelectedKey) return;
            ev?.preventDefault?.();
            ev?.stopPropagation?.();
            const closedKey = v2.humanSelectedKey;
            selectHumanItem(null, ev);
            humanButtonsByKey.get(closedKey)?.[0]?.focus?.();
          },
        },
          ...(relationHeading ? [relationHeading] : []),
          topicBar,
          humanMain,
          provenancePane,
        );
        updateProvenancePane();

        // Pre-sample outer card visibility BEFORE mutating stage DOM (Read-Before-Write: avoids post-append layout flush).
        let preSampledCardShown;
        if (humanCard && typeof ontoSinceActive === 'function' && ontoSinceActive(stage)) {
          try { preSampledCardShown = recordLinks?.cardShown?.(humanCard) !== false; } catch { preSampledCardShown = true; }
        }
        v2._releaseReader?.();
        v2._releaseReader = null;
        stage.textContent = '';
        stage.appendChild(humanRootEl);
        recordLinks?.syncCalmEmptyStates?.(stage); // EGDESK_FIRST_RUN_CALM_ONBOARDING (default off)
        if (v2.resetHumanScroll) {
          v2.resetHumanScroll = false;
        } else if (savedMainTop > 0) {
          humanMain.scrollTop = savedMainTop;
        }
        // Settling a graph or selecting a relation redraws the same list. Keep the
        // row the person just reached in place, but start a new subject at the top.
        if (savedRelationsTop > 0 && savedRelationsNode && v2.lastScrolledQuery === (v2.searchQuery || '')) {
          const relations = humanMain.querySelector?.('.egd-ontology-graph-node-card-scroll');
          if (relations?.parentNode?.dataset?.nodeId === savedRelationsNode) relations.scrollTop = savedRelationsTop;
        }
        const topicsCw = Number(topicsEl.clientWidth) || 0;
        const topicsSw = Number(topicsEl.scrollWidth) || 0;
        const topicsOverflow = topicsCw === 0 || topicsSw === 0 || topicsSw > topicsCw + 1;
        const activeSubjIdForScroll = hvm.focusedTopic?.id || null;
        const subjectChanged = Boolean(activeSubjIdForScroll && (v2.lastScrolledSubjectId !== activeSubjIdForScroll || v2.lastScrolledQuery !== (v2.searchQuery || '')));
        if (subjectChanged && hvm.productView && !v2.searchQuery && hvm.topics[0]?.id === activeSubjIdForScroll) {
          topicsEl.scrollLeft = 0;
        } else if (topicsOverflow && savedTopicsLeft > 0) {
          topicsEl.scrollLeft = savedTopicsLeft;
        } else if (!topicsOverflow) {
          topicsEl.scrollLeft = 0;
        }
        if (subjectChanged) {
          v2.lastScrolledSubjectId = activeSubjIdForScroll;
          v2.lastScrolledQuery = v2.searchQuery || '';
          if (topicsOverflow && !(hvm.productView && !v2.searchQuery && hvm.topics[0]?.id === activeSubjIdForScroll)) {
            try { topicButtonsById.get(activeSubjIdForScroll)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); } catch { /* plain element */ }
          }
        }
        // Only a drawn reader fills these. A hidden list has no height to return to.
        if (readerTargets.size) {
          const back = restoreFocus?.kind === 'reader' ? restoreFocus : null;
          const listed = v2.viewMode === 'list';
          v2._releaseReader = getReaderView().renderSubjectReader.settle({
            host: humanMain, focusTargets: readerTargets, focus: back?.focus, y: listed ? back?.y : undefined, pinned: !!v2.reader?.pins?.length,
            reveal: target => { if (listed) worldLoopScrollInside(humanMain, target); },
          });
        }
        if (restoreFocus) {
          if (restoreFocus.kind === 'topic') {
            const tabTarget = topicButtonsById.get(restoreFocus.subjectId) || topicTabNodes[0];
            try { tabTarget?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); } catch { /* plain element */ }
            tabTarget?.focus?.();
          } else if (restoreFocus.kind === 'debug-toggle') {
            debugToggleBtn?.focus?.({ preventScroll: true });
            if (typeof document !== 'undefined' && document.activeElement !== debugToggleBtn) {
              moreMenuBtn?.focus?.({ preventScroll: true });
            }
          } else if (restoreFocus.kind === 'more-menu') {
            moreMenuBtn?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'search') {
            humanSearchInput?.focus?.();
            if (Number.isFinite(restoreFocus.start) && Number.isFinite(restoreFocus.end)) {
              try { humanSearchInput?.setSelectionRange?.(restoreFocus.start, restoreFocus.end); } catch { /* plain element */ }
            }
          } else if (restoreFocus.kind === 'wiki-inspect') {
            wikiInspectFocusTarget?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'view-tab') {
            const tab = Array.from(viewSwitchEl?.children || []).find((node) => node.dataset?.testid === restoreFocus.testid);
            tab?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'upkeep') {
            const wikiTab = Array.from(viewSwitchEl?.children || []).find((node) => node.dataset?.viewMode === 'wiki');
            (upkeepFocusTarget || wikiTab)?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'jump') {
            (provenanceJumpBtn || humanButtonsByKey.get(v2.humanSelectedKey)?.[0])?.focus?.();
          } else if (restoreFocus.kind === 'prov-copy') {
            (provenanceCopyBtn || provenanceCloseBtn || humanButtonsByKey.get(v2.humanSelectedKey)?.[0])?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'prov-close') {
            (provenanceCloseBtn || humanButtonsByKey.get(v2.humanSelectedKey)?.[0])?.focus?.();
          } else if (restoreFocus.kind === 'prov-back') {
            (provenanceBackBtn || provenanceCloseBtn || humanButtonsByKey.get(v2.humanSelectedKey)?.[0])?.focus?.();
          } else if (worldLoopOn && restoreFocus.kind === 'correct-talk') { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            (worldLoopTalkRefs.correctBtn || humanButtonsByKey.get(v2.humanSelectedKey)?.[0])?.focus?.(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } else if (worldLoopOn && restoreFocus.kind === 'forbid-talk') { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            (worldLoopTalkRefs.forbidBtn || humanButtonsByKey.get(v2.humanSelectedKey)?.[0])?.focus?.(); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } else if (worldLoopOn && restoreFocus.kind === 'world-loop-jump') { // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            const jumpTarget = humanButtonsByKey.get(restoreFocus.itemKey)?.[0] || provenanceCloseBtn || topicButtonsById.get(restoreFocus.subjectId) || topicTabNodes[0]; // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            worldLoopScrollInside(humanMain, jumpTarget); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
            jumpTarget?.focus?.({ preventScroll: true }); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)
          } else if (restoreFocus.kind === 'after-forbid') {
            const firstRemaining = humanButtonsByKey.values().next().value?.[0] || topicButtonsById.get(restoreFocus.subjectId) || topicTabNodes[0] || humanSearchInput;
            firstRemaining?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'after-revert') {
            const targetAfterRevert = (v2.humanMoreOpen ? humanLogToggleBtn : moreMenuBtn) || topicButtonsById.get(restoreFocus.subjectId) || topicTabNodes[0] || humanSearchInput;
            targetAfterRevert?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'copy-summary') {
            (copySummaryBtn || topicButtonsById.get(v2.humanSubjectId) || topicTabNodes[0])?.focus?.({ preventScroll: true });
          } else if (restoreFocus.kind === 'item') {
            const itemBtnEl = humanButtonsByKey.get(restoreFocus.itemKey)?.[0];
            if (hvm.compact && v2.humanSelectedKey === restoreFocus.itemKey && provenanceBackBtn) {
              provenanceBackBtn.focus?.({ preventScroll: true });
            } else {
              (itemBtnEl || topicButtonsById.get(v2.humanSubjectId) || topicTabNodes[0] || humanSearchInput)?.focus?.({ preventScroll: true });
            }
          }
        }
        if (typeof ontoSinceSync === 'function') ontoSinceSync(stage, graph, preSampledCardShown);
        stage._egdHumanRenderKey = computeRenderKey();
        return true;
      }
    } else {
      const offCard = stage.closest?.('.egd-ontology-card');
      if (offCard?.dataset?.ontologyHumanMap !== undefined) delete offCard.dataset.ontologyHumanMap;
    }
    // EGD-DESIGN-V9-ONTOHUMANMAP-JS-END
    releaseGraph();
    const prevWorld = stage.querySelectorAll?.('.egd-ontology-mapv2-world')?.[0] || null;
    const prevSidebar = stage.querySelectorAll?.('.egd-ontology-mapv2-sidebar')?.[0] || null;
    const prevEvidence = stage.querySelectorAll?.('.egd-ontology-mapv2-evidence')?.[0] || null;
    const savedScroll = {
      worldTop: Number(prevWorld?.scrollTop) || 0,
      worldLeft: Number(prevWorld?.scrollLeft) || 0,
      sidebarTop: Number(prevSidebar?.scrollTop) || 0,
      evidenceTop: Number(prevEvidence?.scrollTop) || 0,
    };
    const designOn = recordLinks?.designOn?.() === true;
    const debugFactSplitActive = designOn && (typeof recordLinks?.factSplitOn === 'function' ? recordLinks.factSplitOn() === true : graph?.factSplit === true); // EGDESK_MEMBRAIN_FACT_SPLIT (default off)
    const card = stage.closest?.('.egd-ontology-card');
    const debugPendingConceptId = localState.pendingConceptId || localState.pendingShowConceptId || null;
    const debugPendingSnapshotId = localState.pendingSnapshotId || null;
    const debugPendingChangeId = localState.recordFocus?.changeId || null;
    if (debugPendingConceptId || debugPendingSnapshotId || debugPendingChangeId) {
      const fullWorld = mapV2.buildOntologyWorldModel(graph, {
        roomId: 'all',
        subjectId: null,
        resolveRoomName: typeof recordLinks?.roomNameFor === 'function' ? (cid) => recordLinks.roomNameFor(cid) : null,
        ...(debugFactSplitActive ? { factSplit: true } : (graph?.factSplit === true ? { factSplit: false } : {})),
      });
      const hit = typeof mapV2.findSubjectAndItemForFocus === 'function'
        ? mapV2.findSubjectAndItemForFocus(fullWorld, { pendingConceptId: debugPendingConceptId, pendingSnapshotId: debugPendingSnapshotId, pendingChangeId: debugPendingChangeId })
        : (() => {
            const hitSubj = debugPendingConceptId
              ? (fullWorld.subjects.find((s) => s.id === debugPendingConceptId)
                || fullWorld.subjects.find((s) => s.snapshots.some((sn) => sn.parts.all.some((p) => p.conceptId === debugPendingConceptId || p.id === debugPendingConceptId))
                  || s.facts.some((f) => f.id === debugPendingConceptId || f.partId === debugPendingConceptId)))
              : null;
            return hitSubj ? { subjectId: hitSubj.id, itemKey: hitSubj.itemKey } : { subjectId: null, itemKey: null };
          })();
      if (hit?.subjectId) {
        v2.roomId = 'all';
        v2.subjectId = hit.subjectId;
        v2.selectedKey = hit.itemKey || `subject:${hit.subjectId}`;
        v2.resetWorldScroll = true;
        localState.pendingConceptId = null;
        localState.pendingShowConceptId = null;
        localState.pendingSnapshotId = null;
        if (localState.recordFocus) localState.recordFocus = null;
      } else if (card?._ontologyReloading !== true) {
        localState.pendingConceptId = null;
        localState.pendingShowConceptId = null;
        localState.pendingSnapshotId = null;
        if (localState.recordFocus) localState.recordFocus = null;
      }
    }
    const vm = mapV2.buildOntologyWorldModel(graph, {
      roomId: v2.roomId,
      subjectId: v2.subjectId,
      resolveRoomName: typeof recordLinks?.roomNameFor === 'function' ? (cid) => recordLinks.roomNameFor(cid) : null,
      ...(v2.searchQuery ? { query: v2.searchQuery } : {}),
      ...(debugFactSplitActive ? { factSplit: true } : (graph?.factSplit === true ? { factSplit: false } : {})),
    });
    const rerender = () => renderOntologyMap(stage, graph, localState);
    if (card) {
      card.dataset.ontologyMapV2 = 'true';
      recordLinks?.fitCardToViewport?.(card);
      bindMapV2AutoReload(card, v2, stage);
    }
    const buttonsByKey = new Map();
    const registerButton = (itemKey, node, isSubjectFilter = false) => {
      if (!itemKey || !node) return;
      let list = buttonsByKey.get(itemKey);
      if (!list) { list = []; buttonsByKey.set(itemKey, list); }
      list.push({ node, isSubjectFilter });
    };
    const buildEvidenceChildren = (inspected) => {
      const children = [
        inspected
          ? el('div', { class: 'egd-ontology-mapv2-section-head egd-ontology-mapv2-section-head-row' },
              el('span', {}, T.sections.evidence),
              el('button', {
                type: 'button',
                class: 'egd-ontology-mapv2-toggle-btn',
                'aria-label': T.evidenceFields.clearSelection,
                data: { testid: 'ontology-map-v2-evidence-clear' },
                onclick: (ev) => { ev?.stopPropagation?.(); clearSelectedItem({ restoreFocus: true }); },
              }, T.evidenceFields.clearSelection),
            )
          : el('div', { class: 'egd-ontology-mapv2-section-head' }, T.sections.evidence),
      ];
      if (!inspected) {
        children.push(el('div', { class: 'egd-ontology-mapv2-empty', data: { testid: 'ontology-map-v2-evidence-empty' } }, T.evidenceFields.selectPrompt));
        return children;
      }
      const evData = inspected.evidence || { conversationIds: [], turnIds: [], quotes: [], messageSnippets: [], logEntries: [], isSeed: true };
      children.push(
        el('div', { class: 'egd-ontology-mapv2-ev-title', data: { testid: 'ontology-map-v2-evidence-title' } }, inspected.title),
        el('div', { class: 'egd-ontology-mapv2-ev-sub' }, inspected.subtitle),
      );
      if (evData.isSeed) {
        children.push(el('div', { class: 'egd-ontology-mapv2-ev-seed', data: { testid: 'ontology-map-v2-evidence-seed' } }, T.evidenceFields.seedSource));
      }
      if (evData.path) {
        children.push(el('div', { class: 'egd-ontology-mapv2-ev-row' }, el('strong', {}, `${T.evidenceFields.path}: `), evData.path));
      }
      if (evData.conversationIds.length) {
        children.push(el('div', { class: 'egd-ontology-mapv2-ev-row', data: { testid: 'ontology-map-v2-evidence-conversation' } },
          el('strong', {}, `${T.evidenceFields.conversationId}: `), evData.conversationIds.join(', '),
          evData.roomName ? ` (${evData.roomName})` : '',
        ));
      }
      if (evData.turnIds.length) {
        children.push(el('div', { class: 'egd-ontology-mapv2-ev-row', data: { testid: 'ontology-map-v2-evidence-turns' } },
          el('strong', {}, `${T.evidenceFields.turns}: `), evData.turnIds.join(', '),
        ));
      }
      if (evData.answerId) {
        const answerRow = el('div', { class: 'egd-ontology-mapv2-ev-row', data: { testid: 'ontology-map-v2-evidence-answer' } },
          el('strong', {}, `${T.evidenceFields.answerId}: `), evData.answerId,
        );
        if (evData.conversationId && typeof recordLinks?.openSource === 'function') {
          answerRow.appendChild(el('span', {}, ' '));
          answerRow.appendChild(recordQuietLink(
            T.evidenceFields.openSource,
            T.evidenceFields.openSource,
            'ontology-map-v2-open-source',
            { conversationId: evData.conversationId, answerId: evData.answerId },
            () => recordLinks.openSource({ conversationId: evData.conversationId, answerId: evData.answerId }),
          ));
        }
        children.push(answerRow);
      }
      children.push(el('div', { class: 'egd-ontology-mapv2-ev-label' }, T.evidenceFields.quotes));
      if (evData.quotes.length) {
        for (const span of evData.quotes) {
          const moodLabel = span.mood ? (T.moods[span.mood] || span.mood) : '';
          const range = span.start != null && span.end != null ? `[${span.start}..${span.end}]` : '';
          const meta = [span.turnId, range, moodLabel].filter(Boolean).join(' · ');
          children.push(el('div', { class: 'egd-ontology-mapv2-ev-quote', data: { testid: 'ontology-map-v2-evidence-quote' } },
            ...(meta ? [el('div', { class: 'egd-ontology-mapv2-item-meta' }, meta)] : []),
            el('blockquote', {}, span.quote),
          ));
        }
      } else if (evData.messageSnippets.length) {
        for (const snip of evData.messageSnippets) {
          children.push(el('div', { class: 'egd-ontology-mapv2-ev-quote', data: { testid: 'ontology-map-v2-evidence-quote' } },
            el('div', { class: 'egd-ontology-mapv2-item-meta' }, T.evidenceFields.snippet),
            el('blockquote', {}, snip),
          ));
        }
      } else {
        children.push(el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.noQuotes));
      }
      children.push(el('div', { class: 'egd-ontology-mapv2-ev-label' }, `${T.evidenceFields.logEntries} (${evData.logEntries.length})`));
      if (evData.logEntries.length) {
        for (const entry of evData.logEntries) {
          children.push(el('div', { class: 'egd-ontology-mapv2-ev-log', data: { testid: 'ontology-map-v2-evidence-log', changeId: entry.changeId } },
            el('div', { class: 'egd-ontology-mapv2-item-meta' }, [entry.kindLabel, entry.changeId, entry.at, entry.reverted ? T.evidenceFields.reverted : null].filter(Boolean).join(' · ')),
            ...((entry.reason || entry.about) ? [el('div', { class: 'egd-ontology-mapv2-item-text' }, entry.reason || entry.about)] : []),
          ));
        }
      } else {
        children.push(el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.noLogs));
      }
      return children;
    };
    const evidencePane = el('aside', { class: 'egd-ontology-mapv2-evidence', 'aria-label': T.sections.evidence, data: { testid: 'ontology-map-v2-evidence' } },
      ...buildEvidenceChildren(v2.selectedKey ? vm.itemsByKey.get(v2.selectedKey) || null : null),
    );
    const clearSelectedItem = ({ restoreFocus = false } = {}) => {
      const prevKey = v2.selectedKey;
      if (!prevKey) return false;
      v2.selectedKey = null;
      let focusTarget = null;
      if (buttonsByKey.has(prevKey)) {
        for (const entry of buttonsByKey.get(prevKey)) {
          entry.node.classList.remove('egd-ontology-mapv2-selected');
          if (!entry.isSubjectFilter) entry.node.setAttribute('aria-pressed', 'false');
          if (!focusTarget) focusTarget = entry.node;
        }
      }
      evidencePane.textContent = '';
      for (const child of buildEvidenceChildren(null)) {
        evidencePane.appendChild(child);
      }
      evidencePane.scrollTop = 0;
      if (restoreFocus) focusTarget?.focus?.();
      return true;
    };
    const selectItem = (itemKey, ev) => {
      ev?.stopPropagation?.();
      const prevKey = v2.selectedKey;
      v2.selectedKey = itemKey;
      if (prevKey && buttonsByKey.has(prevKey)) {
        for (const entry of buttonsByKey.get(prevKey)) {
          entry.node.classList.remove('egd-ontology-mapv2-selected');
          if (!entry.isSubjectFilter) entry.node.setAttribute('aria-pressed', 'false');
        }
      }
      if (buttonsByKey.has(itemKey)) {
        for (const entry of buttonsByKey.get(itemKey)) {
          entry.node.classList.add('egd-ontology-mapv2-selected');
          if (!entry.isSubjectFilter) entry.node.setAttribute('aria-pressed', 'true');
        }
      }
      evidencePane.textContent = '';
      for (const child of buildEvidenceChildren(vm.itemsByKey.get(itemKey) || null)) {
        evidencePane.appendChild(child);
      }
      evidencePane.scrollTop = 0;
    };
    const triggerRefresh = async (ev) => {
      ev?.stopPropagation?.();
      if (v2.reloading) return;
      const reload = card?._ontologyReload || stage._ontologyReloadLog;
      if (typeof reload !== 'function') return;
      v2.reloading = true;
      v2.reloadingGraph = graph;
      rerender();
      try {
        await reload();
      } finally {
        if (v2.reloading) {
          v2.reloading = false;
          v2.reloadingGraph = null;
          const currentGraph = card?._ontologyGraph || graph;
          if (stage.isConnected !== false && currentGraph?.mapV2 === true) renderOntologyMap(stage, currentGraph, localState);
        }
      }
    };
    const clipMapV2Label = (value, max = 96) => {
      const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
      if (!clean || clean.length <= max) return clean;
      return `${clean.slice(0, max - 1)}\u2026`;
    };
    const conflictCountOfMapV2Subject = (subj) => (
      Array.isArray(subj?.facts)
        ? subj.facts.filter((f) => Array.isArray(f.contradicts) && f.contradicts.length > 0).length
        : 0
    );
    let totalMapV2Conflicts = 0;
    let firstMapV2Conflict = null;
    for (const subj of vm.subjects) {
      const cFacts = Array.isArray(subj?.facts) ? subj.facts.filter((f) => Array.isArray(f.contradicts) && f.contradicts.length > 0) : [];
      totalMapV2Conflicts += cFacts.length;
      if (!firstMapV2Conflict && cFacts.length > 0) {
        firstMapV2Conflict = { subjectId: subj.id, itemKey: cFacts[0].itemKey };
      }
    }
    const isSelected = (itemKey) => v2.selectedKey === itemKey;
    const itemBtn = (cls, testid, itemKey, data, ...children) => {
      const titleAttr = data && data._title ? String(data._title) : '';
      const restData = {};
      if (data && typeof data === 'object') {
        for (const [k, v] of Object.entries(data)) {
          if (k !== '_title') restData[k] = v;
        }
      }
      const btn = el('button', {
        type: 'button',
        class: `${cls}${isSelected(itemKey) ? ' egd-ontology-mapv2-selected' : ''}`,
        ...(titleAttr ? { title: titleAttr } : {}),
        data: { testid, itemKey, ...restData },
        'aria-pressed': isSelected(itemKey) ? 'true' : 'false',
        onclick: (ev) => selectItem(itemKey, ev),
      }, ...children);
      registerButton(itemKey, btn, false);
      return btn;
    };

    const humanReturnBtn = humanMapOn ? el('button', { // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
      type: 'button', // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
      class: 'egd-ontology-mapv2-pill egd-ontology-mapv2-pill-btn egd-ontology-human-return-btn', // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
      'aria-pressed': 'true', // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
      data: { testid: 'ontology-human-debug-toggle' }, // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
      onclick: (ev) => { ev?.stopPropagation?.(); v2.debugMode = false; v2.pendingHumanFocus = { kind: 'debug-toggle' }; rerender(); }, // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    }, mapV2.ONTOLOGY_HUMAN_MAP_TEXT.humanToggle) : null; // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    // 1. Header: title, exact counts bar, room filter
      const mapV2RefreshBtn = el('button', {
        type: 'button',
        class: 'egd-ontology-mapv2-pill egd-ontology-mapv2-pill-btn egd-ontology-mapv2-refresh-btn',
        data: { testid: 'ontology-map-v2-refresh' },
        ...(v2.reloading ? { disabled: true } : {}),
        onclick: (ev) => {
          if (v2.actionNote?.key === 'lint') v2.actionNote = null;
          void triggerRefresh(ev);
        },
      }, v2.reloading ? T.refreshing : T.refresh);
      const countsBar = el('div', { class: 'egd-ontology-mapv2-counts', data: { testid: 'ontology-map-v2-counts' } },
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-concepts' } }, T.counts.concepts(vm.counts.concepts)),
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-subjects' } }, T.counts.subjects(vm.counts.subjects)),
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-snapshots' } }, T.counts.snapshots(vm.counts.snapshots)),
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-facts' } }, T.counts.facts(vm.counts.facts)),
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-sources' } }, T.counts.sourceStatements(vm.counts.sourceStatements)),
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-thoughts' } }, T.counts.thoughts(vm.counts.thoughts)),
      el('span', { class: 'egd-ontology-mapv2-pill', data: { testid: 'ontology-map-v2-count-qh' } }, T.counts.questionsHolds(vm.counts.questionsHolds)),
      el('button', {
        type: 'button',
        class: 'egd-ontology-mapv2-pill egd-ontology-mapv2-pill-btn',
        data: { testid: 'ontology-map-v2-log-count', totalLogs: String(vm.counts.totalLogs), filteredLogs: String(vm.counts.filteredLogs) },
        'aria-expanded': v2.logsOpen ? 'true' : 'false',
        onclick: (ev) => {
          ev?.stopPropagation?.();
          v2.logsOpen = !v2.logsOpen;
          if (v2.logsOpen) v2.scrollToLogs = true;
          rerender();
        },
      }, T.counts.logs(vm.counts.filteredLogs, vm.counts.totalLogs)),
      mapV2RefreshBtn,
      ...(T.fitView ? [el('button', {
        type: 'button',
        class: 'egd-ontology-mapv2-pill egd-ontology-mapv2-pill-btn egd-ontology-mapv2-fit-btn',
        data: { testid: 'ontology-map-v2-fit-view' },
        onclick: (ev) => {
          ev?.stopPropagation?.();
          if (card) recordLinks?.fitCardToViewport?.(card);
          if (v2.actionNote?.key === 'lint') v2.actionNote = null;
          v2.resetWorldScroll = true;
          v2.resetAllScroll = true;
          rerender();
        },
      }, T.fitView)] : []),
      ...(totalMapV2Conflicts > 0 && typeof T.conflictCount === 'function' ? [el('button', {
        type: 'button',
        class: 'egd-ontology-mapv2-pill egd-ontology-mapv2-pill-btn egd-ontology-mapv2-conflict-pill',
        data: { testid: 'ontology-map-v2-count-conflicts', count: String(totalMapV2Conflicts) },
        onclick: (ev) => {
          ev?.stopPropagation?.();
          if (firstMapV2Conflict) {
            v2.subjectId = firstMapV2Conflict.subjectId;
            v2.selectedKey = firstMapV2Conflict.itemKey;
            v2.resetWorldScroll = true;
            rerender();
          }
        },
      }, T.conflictCount(totalMapV2Conflicts))] : []),
      ...((v2.roomId !== 'all' || v2.subjectId || v2.searchQuery) && T.resetView ? [el('button', {
        type: 'button',
        class: 'egd-ontology-mapv2-pill egd-ontology-mapv2-pill-btn',
        data: { testid: 'ontology-map-v2-reset-view' },
        onclick: (ev) => {
          ev?.stopPropagation?.();
          v2.roomId = 'all';
          v2.subjectId = null;
          v2.searchQuery = '';
          v2.selectedKey = null;
          if (v2.actionNote?.key === 'lint') v2.actionNote = null;
          v2.resetWorldScroll = true;
          v2.resetAllScroll = true;
          rerender();
        },
      }, T.resetView)] : []),
      ...(humanReturnBtn ? [humanReturnBtn] : []), // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    );

    const roomButtons = [
      el('button', {
        type: 'button',
        class: `egd-ontology-mapv2-room-btn${vm.activeRoom === 'all' ? ' egd-ontology-mapv2-active' : ''}`,
        data: { testid: 'ontology-map-v2-room', roomId: 'all' },
        'aria-pressed': vm.activeRoom === 'all' ? 'true' : 'false',
        onclick: (ev) => { ev?.stopPropagation?.(); v2.roomId = 'all'; v2.resetWorldScroll = true; rerender(); },
      }, T.allRooms),
      ...vm.rooms.map((room) => el('button', {
        type: 'button',
        class: `egd-ontology-mapv2-room-btn${vm.activeRoom === room.id ? ' egd-ontology-mapv2-active' : ''}`,
        title: room.id,
        data: { testid: 'ontology-map-v2-room', roomId: room.id },
        'aria-pressed': vm.activeRoom === room.id ? 'true' : 'false',
        onclick: (ev) => { ev?.stopPropagation?.(); v2.roomId = room.id; v2.resetWorldScroll = true; rerender(); },
      }, T.evidenceFields.roomOption(room.label, room.logCount))),
    ];
    const mapV2SearchInput = el('input', {
      type: 'search',
      class: 'egd-ontology-mapv2-search',
      'aria-label': T.searchPlaceholder || T.sections.subjects,
      placeholder: T.searchPlaceholder || T.sections.subjects,
      value: v2.searchQuery || '',
      data: { testid: 'ontology-map-v2-search' },
      oncompositionstart: () => { v2.searchComposing = true; },
      oncompositionend: (ev) => {
        v2.searchComposing = false;
        v2.searchQuery = String(ev?.target?.value ?? '');
        v2.pendingDebugFocus = { kind: 'search', start: ev?.target?.selectionStart, end: ev?.target?.selectionEnd };
        rerender();
      },
      oninput: (ev) => {
        ev?.stopPropagation?.();
        v2.searchQuery = String(ev?.target?.value ?? '');
        if (ev?.isComposing || v2.searchComposing) return;
        v2.pendingDebugFocus = { kind: 'search', start: ev?.target?.selectionStart, end: ev?.target?.selectionEnd };
        rerender();
      },
      onkeydown: (ev) => {
        ev?.stopPropagation?.();
        if (ev?.key === 'Escape' && v2.searchQuery && !ev?.isComposing && ev?.keyCode !== 229 && !v2.searchComposing && ev?.which !== 229) {
          ev?.preventDefault?.();
          v2.searchQuery = '';
          v2.pendingDebugFocus = { kind: 'search', start: 0, end: 0 };
          rerender();
        }
      },
    });
    const roomFilter = el('div', { class: 'egd-ontology-mapv2-rooms', role: 'group', 'aria-label': T.roomFilterLabel, data: { testid: 'ontology-map-v2-room-filter' } },
      el('span', { class: 'egd-ontology-mapv2-rooms-label' }, T.roomFilterLabel),
      ...roomButtons,
      mapV2SearchInput,
    );
    const header = el('div', { class: 'egd-ontology-mapv2-header', data: { testid: 'ontology-map-v2-header' } },
      el('div', { class: 'egd-ontology-mapv2-title-row' },
        el('strong', { class: 'egd-ontology-mapv2-title' }, T.title),
        countsBar,
      ),
      roomFilter,
    );

    // 2. Left sidebar: Subject list
    const subjectSidebar = el('aside', { class: 'egd-ontology-mapv2-sidebar', 'aria-label': T.sections.subjects, data: { testid: 'ontology-map-v2-subjects' } },
      el('div', { class: 'egd-ontology-mapv2-section-head' }, T.sections.subjects),
      el('button', {
        type: 'button',
        class: `egd-ontology-mapv2-subj-btn${!vm.selectedSubjectId ? ' egd-ontology-mapv2-active' : ''}`,
        data: { testid: 'ontology-map-v2-subject-all', subjectId: 'all' },
        'aria-pressed': !vm.selectedSubjectId ? 'true' : 'false',
        onclick: (ev) => { ev?.stopPropagation?.(); v2.subjectId = null; v2.resetWorldScroll = true; rerender(); },
      }, `${T.allSubjects} (${vm.subjects.length})`),
      ...vm.subjects.map((subj) => {
        const subjConflicts = conflictCountOfMapV2Subject(subj);
        const subjBtn = el('button', {
          type: 'button',
          class: `egd-ontology-mapv2-subj-btn${vm.selectedSubjectId === subj.id ? ' egd-ontology-mapv2-active' : ''}${isSelected(subj.itemKey) ? ' egd-ontology-mapv2-selected' : ''}${subjConflicts > 0 ? ' egd-ontology-mapv2-has-conflict' : ''}`,
          title: subj.label,
          data: { testid: 'ontology-map-v2-subject-item', subjectId: subj.id, itemKey: subj.itemKey, ...(subjConflicts > 0 ? { conflictCount: String(subjConflicts) } : {}) },
          'aria-pressed': vm.selectedSubjectId === subj.id ? 'true' : 'false',
          onclick: (ev) => {
            ev?.stopPropagation?.();
            v2.subjectId = v2.subjectId === subj.id ? null : subj.id;
            v2.selectedKey = subj.itemKey;
            v2.resetWorldScroll = true;
            rerender();
          },
        },
          el('span', { class: 'egd-ontology-mapv2-subj-name' }, clipMapV2Label(subj.label, 48)),
          el('span', { class: 'egd-ontology-mapv2-subj-meta' }, `${subj.kindLabel} · ${subj.layerLabel}`),
          ...(subjConflicts > 0 && typeof T.conflictCount === 'function'
            ? [el('span', { class: 'egd-ontology-mapv2-mini-badge egd-ontology-mapv2-conflict-badge', data: { testid: 'ontology-map-v2-subj-conflict-badge' } }, T.conflictCount(subjConflicts))]
            : []),
        );
        registerButton(subj.itemKey, subjBtn, true);
        return subjBtn;
      }),
    );

    // Helper: render part chips split by physical / virtual
    const renderPartsGroup = (parts, testPrefix) => {
      const blocks = [];
      for (const layer of ['physical', 'virtual']) {
        const list = parts[layer] || [];
        if (!list.length) continue;
        blocks.push(el('div', { class: `egd-ontology-mapv2-part-group egd-ontology-mapv2-layer-${layer}`, data: { testid: `${testPrefix}-${layer}`, layer } },
          el('span', { class: 'egd-ontology-mapv2-layer-tag' }, T.layers[layer]),
          ...list.map((part) => itemBtn('egd-ontology-mapv2-part-chip', 'ontology-map-v2-part', part.itemKey, { partId: part.id, layer: part.layer, _title: part.label },
            el('span', { class: 'egd-ontology-mapv2-part-label' }, clipMapV2Label(part.label, 44)),
            ...(part.facts.length ? [el('span', { class: 'egd-ontology-mapv2-mini-badge' }, String(part.facts.length))] : []),
          )),
        ));
      }
      return blocks;
    };

    // Helper: render a fact item
    const renderFactItem = (fact) => {
      const hasConflict = Array.isArray(fact.contradicts) && fact.contradicts.length > 0;
      const meta = [fact.kindLabel, T.layers[fact.layer]];
      if (fact.humanDecision && mapV2.ONTOLOGY_AGENCY_TEXT?.confirmedByMe) meta.push(mapV2.ONTOLOGY_AGENCY_TEXT.confirmedByMe);
      if (fact.occurrenceLabel) meta.push(fact.occurrenceLabel);
      if (fact.time) meta.push(T.evidenceFields.timeTag(fact.time));
      if (fact.supersededBy) meta.push(T.evidenceFields.superseded);
      if (hasConflict) meta.push(T.evidenceFields.contradicts);
      const label = fact.displayFact || (fact.attribute ? `${fact.attribute}: ${fact.value}` : fact.value);
      return itemBtn(
        `egd-ontology-mapv2-item egd-ontology-mapv2-fact${fact.supersededBy ? ' egd-ontology-mapv2-superseded' : ''}${hasConflict ? ' egd-ontology-mapv2-conflict' : ''}`,
        'ontology-map-v2-fact',
        fact.itemKey,
        { factId: fact.id, timeSlice: fact.timeSlice, layer: fact.layer, ...(hasConflict ? { conflict: 'true' } : {}), _title: label },
        el('span', { class: 'egd-ontology-mapv2-item-meta' }, meta.join(' · ')),
        el('span', { class: 'egd-ontology-mapv2-item-text' }, clipMapV2Label(label, 110)),
        ...(hasConflict ? [el('span', { class: 'egd-ontology-mapv2-mini-badge egd-ontology-mapv2-conflict-badge', data: { testid: 'ontology-map-v2-conflict-badge' } }, T.evidenceFields.contradicts)] : []),
      );
    };

    // Helper: render a thought item
    const renderThoughtItem = (thought) => {
      const meta = [thought.kindLabel, thought.timeSliceLabel];
      if (thought.facetLabel) meta.push(thought.facetLabel);
      if (thought.topic) meta.push(thought.topic);
      if (thought.supersededBy) meta.push(T.evidenceFields.superseded);
      const thoughtText = thought.statement || thought.topic;
      return itemBtn(
        `egd-ontology-mapv2-item egd-ontology-mapv2-thought${thought.supersededBy ? ' egd-ontology-mapv2-superseded' : ''}`,
        'ontology-map-v2-thought',
        thought.itemKey,
        { thoughtId: thought.id, kind: thought.kind, timeSlice: thought.timeSlice, _title: thoughtText },
        el('span', { class: 'egd-ontology-mapv2-item-meta' }, meta.join(' · ')),
        el('span', { class: 'egd-ontology-mapv2-item-text' }, clipMapV2Label(thoughtText, 110)),
      );
    };

    // 3. Center workspace: subject cards with past/present/future columns + source statements + thoughts + claims + questions/holds + logs
    const visibleSubjects = vm.selectedSubjectId ? vm.subjects.filter((s) => s.id === vm.selectedSubjectId) : vm.subjects;
    const subjectCards = visibleSubjects.map((subj) => {
      const timeCols = mapV2.TIME_COLUMNS.map((slice) => {
        const col = subj.timeColumns[slice];
        const snapEls = col.snapshots.map((snap) => el('div', { class: 'egd-ontology-mapv2-snapshot', data: { testid: 'ontology-map-v2-snapshot', snapshotId: snap.snapshotId, timeSlice: slice } },
          itemBtn('egd-ontology-mapv2-snap-head', 'ontology-map-v2-snapshot-btn', snap.itemKey, { snapshotId: snap.snapshotId, _title: snap.label },
            el('strong', {}, clipMapV2Label(snap.label, 64)),
            el('span', { class: 'egd-ontology-mapv2-mini-badge' }, snap.statusLabel),
          ),
          ...(snap.plannedTime ? [el('div', { class: 'egd-ontology-mapv2-time-note' }, T.evidenceFields.plannedTime(snap.plannedTime))] : []),
          ...(snap.pastTime ? [el('div', { class: 'egd-ontology-mapv2-time-note' }, T.evidenceFields.pastTime(snap.pastTime))] : []),
          ...(snap.planText ? [el('div', { class: 'egd-ontology-mapv2-item-text', data: { testid: 'ontology-map-v2-snapshot-body', snapshotId: snap.snapshotId } }, snap.planText)] : []),
          ...renderPartsGroup(snap.parts, 'ontology-map-v2-snap-parts'),
        ));
        const factEls = col.facts.map(renderFactItem);
        const thoughtEls = col.thoughts.map(renderThoughtItem);
        const empty = !snapEls.length && !factEls.length && !thoughtEls.length;
        return el('div', { class: `egd-ontology-mapv2-time-col egd-ontology-mapv2-slice-${slice}`, data: { testid: 'ontology-map-v2-time-col', subjectId: subj.id, timeSlice: slice } },
          el('div', { class: 'egd-ontology-mapv2-col-head' }, T.timeSlices[slice]),
          ...(empty ? [el('div', { class: 'egd-ontology-mapv2-empty-col' }, T.evidenceFields.emptyColumn)] : [...snapEls, ...factEls, ...thoughtEls]),
        );
      });
      const worldParts = subj.snapshots.length === 0 ? renderPartsGroup(subj.parts, 'ontology-map-v2-world-parts') : [];
      const possibleThoughts = subj.timeColumns.possible.thoughts.map(renderThoughtItem);
      const subjCardConflicts = conflictCountOfMapV2Subject(subj);
      return el('section', { class: `egd-ontology-mapv2-subject-card${subjCardConflicts > 0 ? ' egd-ontology-mapv2-has-conflict' : ''}`, data: { testid: 'ontology-map-v2-subject-card', subjectId: subj.id, kind: subj.kind, ...(subjCardConflicts > 0 ? { conflictCount: String(subjCardConflicts) } : {}) } },
        itemBtn('egd-ontology-mapv2-subject-head', 'ontology-map-v2-subject-head', subj.itemKey, { subjectId: subj.id, _title: subj.label },
          el('strong', { class: 'egd-ontology-mapv2-subject-title' }, clipMapV2Label(subj.label, 64)),
          el('span', { class: 'egd-ontology-mapv2-mini-badge' }, subj.kindLabel),
          el('span', { class: 'egd-ontology-mapv2-mini-badge' }, subj.layerLabel),
          ...(subjCardConflicts > 0 && typeof T.conflictCount === 'function'
            ? [el('span', { class: 'egd-ontology-mapv2-mini-badge egd-ontology-mapv2-conflict-badge' }, T.conflictCount(subjCardConflicts))]
            : []),
          ...((subj.parts.physical.length || subj.parts.virtual.length)
            ? [el('span', { class: 'egd-ontology-mapv2-mini-badge' }, T.evidenceFields.partSummary(subj.parts.physical.length, subj.parts.virtual.length))]
            : []),
        ),
        el('div', { class: 'egd-ontology-mapv2-time-grid', data: { testid: 'ontology-map-v2-time-grid' } }, ...timeCols),
        ...(worldParts.length ? [el('div', { class: 'egd-ontology-mapv2-subblock', data: { testid: 'ontology-map-v2-world-parts' } },
          el('div', { class: 'egd-ontology-mapv2-subhead' }, T.sections.parts),
          ...worldParts,
        )] : []),
        ...(possibleThoughts.length ? [el('div', { class: 'egd-ontology-mapv2-subblock', data: { testid: 'ontology-map-v2-subject-possible' } },
          el('div', { class: 'egd-ontology-mapv2-subhead' }, T.timeSlices.possible),
          ...possibleThoughts,
        )] : []),
        ...(Array.isArray(subj.relatedSubjects) && subj.relatedSubjects.length > 0 && mapV2.ONTOLOGY_AGENCY_TEXT?.relatedSubjectsHeading
          ? [el('div', { class: 'egd-ontology-mapv2-subblock egd-ontology-human-related', data: { testid: 'ontology-map-v2-related' } },
            el('div', { class: 'egd-ontology-mapv2-subhead egd-ontology-human-related-label' }, mapV2.ONTOLOGY_AGENCY_TEXT.relatedSubjectsHeading),
            el('div', { class: 'egd-ontology-human-related-list' },
              ...subj.relatedSubjects.map((rel) => el('button', {
                type: 'button',
                class: 'egd-ontology-human-related-chip',
                data: { testid: 'ontology-map-v2-related-chip', subjectId: rel.id },
                onclick: (ev) => {
                  ev?.stopPropagation?.();
                  v2.subjectId = rel.id;
                  v2.selectedKey = `subject:${rel.id}`;
                  v2.resetWorldScroll = true;
                  rerender();
                },
              },
              el('span', { class: 'egd-ontology-human-related-chip-name' }, rel.label),
              ...(rel.relationCount > 1 ? [el('span', { class: 'egd-ontology-human-related-chip-count' }, String(rel.relationCount))] : []),
              )),
            ),
          )]
          : []),
      );
    });

    const sourceSection = el('section', { class: 'egd-ontology-mapv2-section', data: { testid: 'ontology-map-v2-source-statements' } },
      el('div', { class: 'egd-ontology-mapv2-section-head' }, `${T.sections.sourceStatements} (${vm.sourceStatements.length})`),
      ...(vm.sourceStatements.length ? vm.sourceStatements.map((st) => itemBtn(
        'egd-ontology-mapv2-item egd-ontology-mapv2-source',
        'ontology-map-v2-source-statement',
        st.itemKey,
        { statementId: st.id, statedTimeSlice: st.statedTimeSlice, referencedTimeSlice: st.referencedTimeSlice },
        el('span', { class: 'egd-ontology-mapv2-item-meta' }, [
          `${T.sourceFields.who}: ${st.source}`,
          `${T.sourceFields.statedAt}: ${st.statedTimeLabel}`,
          `${T.sourceFields.referencedAt}: ${st.referencedTimeLabel}`,
          st.topic ? `${T.sourceFields.topic}: ${st.topic}` : null,
          T.layers[st.layer],
        ].filter(Boolean).join(' · ')),
        el('span', { class: 'egd-ontology-mapv2-item-text' }, st.statement),
      )) : [el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.emptySection)]),
    );

    const thoughtSection = el('section', { class: 'egd-ontology-mapv2-section', data: { testid: 'ontology-map-v2-thoughts' } },
      el('div', { class: 'egd-ontology-mapv2-section-head' }, `${T.sections.thoughts} (${vm.thoughts.length})`),
      ...(vm.thoughts.length ? vm.thoughts.map(renderThoughtItem) : [el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.emptySection)]),
    );

    const claimSection = vm.claims.length ? el('section', { class: 'egd-ontology-mapv2-section', data: { testid: 'ontology-map-v2-claims' } },
      el('div', { class: 'egd-ontology-mapv2-section-head' }, `${T.sections.claims} (${vm.claims.length})`),
      ...vm.claims.map((c) => itemBtn('egd-ontology-mapv2-item', 'ontology-map-v2-claim', c.itemKey, { claimId: c.id, kind: c.kind },
        el('span', { class: 'egd-ontology-mapv2-item-meta' }, `${c.kindLabel} · ${c.context}`),
        el('span', { class: 'egd-ontology-mapv2-item-text' }, `${c.title}: ${c.text}`),
      )),
    ) : null;

    const qhSection = el('section', { class: 'egd-ontology-mapv2-section', data: { testid: 'ontology-map-v2-questions-holds' } },
      el('div', { class: 'egd-ontology-mapv2-section-head' }, `${T.sections.questionsHolds} (${vm.questionsAndHolds.length})`),
      ...(vm.questionsAndHolds.length ? vm.questionsAndHolds.map((qh) => itemBtn(
        `egd-ontology-mapv2-item egd-ontology-mapv2-qh-${qh.kind}${qh.reverted ? ' egd-ontology-mapv2-superseded' : ''}`,
        'ontology-map-v2-qh-item',
        qh.itemKey,
        { changeId: qh.changeId, kind: qh.kind },
        el('span', { class: 'egd-ontology-mapv2-item-meta' }, [qh.kindLabel, T.evidenceFields.aboutLabel(qh.about), qh.conversationId, qh.reverted ? T.evidenceFields.reverted : null].filter(Boolean).join(' · ')),
        el('span', { class: 'egd-ontology-mapv2-item-text' }, qh.reason || qh.about),
      )) : [el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.emptySection)]),
    );

    const logToggleLabel = (v2.logsOpen ? T.collapse : T.expand) || T.sections.logs;
    const logToggleAria = logToggleLabel === T.sections.logs ? T.sections.logs : `${T.sections.logs} ${logToggleLabel}`;
    const logSection = el('section', { class: 'egd-ontology-mapv2-section', data: { testid: 'ontology-map-v2-logs' } },
      el('div', { class: 'egd-ontology-mapv2-section-head egd-ontology-mapv2-section-head-row' },
        el('span', {}, T.counts.logs(vm.counts.filteredLogs, vm.counts.totalLogs)),
        el('button', {
          type: 'button',
          class: 'egd-ontology-mapv2-toggle-btn',
          data: { testid: 'ontology-map-v2-logs-toggle' },
          'aria-expanded': v2.logsOpen ? 'true' : 'false',
          'aria-label': logToggleAria,
          onclick: (ev) => { ev?.stopPropagation?.(); v2.logsOpen = !v2.logsOpen; rerender(); },
        }, logToggleLabel),
      ),
      ...(v2.logsOpen ? (vm.logs.length ? vm.logs.map((row) => el('div', { class: 'egd-ontology-mapv2-log-row-wrap', data: { testid: 'ontology-map-v2-log-row', changeId: row.changeId } },
        itemBtn(
          `egd-ontology-mapv2-item egd-ontology-mapv2-log-row${row.reverted ? ' egd-ontology-mapv2-superseded' : ''}`,
          'ontology-map-v2-log-btn',
          row.itemKey,
          { changeId: row.changeId, kind: row.kind },
          el('span', { class: 'egd-ontology-mapv2-item-meta' }, [row.kindLabel, row.changeId, row.conversationId, row.at, row.reverted ? T.evidenceFields.reverted : null].filter(Boolean).join(' · ')),
          ...((row.reason || row.about || row.messageSnippet) ? [el('span', { class: 'egd-ontology-mapv2-item-text' }, row.reason || row.about || row.messageSnippet)] : []),
        ),
        ...(row.canRevert ? [el('button', {
          type: 'button',
          class: 'egd-ontology-mapv2-revert-btn',
          data: { testid: 'ontology-map-v2-log-revert', changeId: row.changeId },
          ...(localState.logBusy === row.changeId ? { disabled: true } : {}),
          onclick: (ev) => { ev?.stopPropagation?.(); void revertWindowLogEntry(stage, localState, row.changeId, rerender); },
        }, localState.logBusy === row.changeId ? T.evidenceFields.reverting : T.evidenceFields.revert)] : []),
        ...(localState.logNote?.changeId === row.changeId
          ? [el('div', { class: 'egd-ontology-human-action-status', role: 'status', data: { testid: 'ontology-map-v2-log-note', tone: 'error' } }, localState.logNote.text)]
          : []),
      )) : [el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.emptySection)]) : []),
    );

    const lintFindings = Array.isArray(vm.lintFindings) ? vm.lintFindings : [];
    const lintStatusEl = v2.actionNote?.key === 'lint'
      ? el('div', {
        class: 'egd-ontology-human-action-status',
        role: 'status',
        tabindex: '-1',
        data: { testid: 'ontology-map-v2-lint-status', tone: v2.actionNote.tone || 'info' },
      }, v2.actionNote.text)
      : null;
    const lintSection = (lintFindings.length > 0 || Boolean(lintStatusEl))
      ? el('section', { class: 'egd-ontology-mapv2-section egd-ontology-mapv2-lint', data: { testid: 'ontology-map-v2-lint' } },
        el('div', { class: 'egd-ontology-mapv2-section-head egd-ontology-mapv2-section-head-row' },
          el('span', {}, `${T.sections.lint} (${lintFindings.length})`),
          ...(vm.repairableLintCount > 0 ? [el('button', {
            type: 'button',
            class: 'egd-ontology-mapv2-toggle-btn',
            data: { testid: 'ontology-map-v2-lint-repair' },
            ...(v2.actionBusyKey === 'lint' ? { disabled: true } : {}),
            onclick: (ev) => { ev?.stopPropagation?.(); void repairLintAction(stage, localState, rerender, mapV2); },
          }, v2.actionBusyKey === 'lint' ? T.lintRepairing : T.lintRepair)] : []),
        ),
        ...(lintStatusEl ? [lintStatusEl] : []),
        ...lintFindings.map((item) => el('button', {
          type: 'button',
          class: 'egd-ontology-mapv2-item',
          data: { testid: 'ontology-map-v2-lint-item', findingId: item.id, lintKind: item.kind },
          onclick: (ev) => {
            ev?.stopPropagation?.();
            if (item.targetSubjectId) {
              v2.subjectId = item.targetSubjectId;
              v2.selectedKey = `subject:${item.targetSubjectId}`;
              v2.resetWorldScroll = true;
              rerender();
            }
          },
        },
        el('span', { class: 'egd-ontology-mapv2-item-meta' }, item.kindLabel),
        el('span', { class: 'egd-ontology-mapv2-item-text' }, item.text),
        )),
      )
      : null;

    const emptySubjectsNode = v2.searchQuery
      ? el('div', { class: 'egd-ontology-mapv2-empty', data: { testid: 'ontology-map-v2-search-empty' } },
          el('span', {}, T.evidenceFields.emptySearch(v2.searchQuery)),
          el('button', {
            type: 'button',
            class: 'egd-ontology-mapv2-toggle-btn',
            data: { testid: 'ontology-map-v2-search-clear' },
            onclick: (ev) => {
              ev?.stopPropagation?.();
              v2.searchQuery = '';
              v2.pendingDebugFocus = { kind: 'search', start: 0, end: 0 };
              rerender();
            },
          }, T.evidenceFields.clearSearch),
        )
      : el('div', { class: 'egd-ontology-mapv2-empty' }, T.evidenceFields.emptySection);
    const worldMain = el('div', { class: 'egd-ontology-mapv2-world', data: { testid: 'ontology-map-v2-world' } },
      el('div', { class: 'egd-ontology-mapv2-subject-cards', data: { testid: 'ontology-map-v2-subject-cards' } },
        ...(subjectCards.length ? subjectCards : [emptySubjectsNode]),
      ),
      sourceSection,
      thoughtSection,
      ...(claimSection ? [claimSection] : []),
      qhSection,
      ...(lintSection ? [lintSection] : []),
      logSection,
    );

    // 4. Right column: Evidence Inspector (built above so selectItem updates it in place)
    v2._releaseReader?.();
    v2._releaseReader = null;
    stage.textContent = '';
    stage.appendChild(el('div', {
      class: 'egd-ontology-mapv2',
      data: { testid: 'ontology-map-v2', look: designOn ? 'virtual' : 'base', activeRoom: vm.activeRoom },
      onkeydown: (ev) => {
        if (ev?.key !== 'Escape' || ev?.isComposing || ev?.keyCode === 229 || !v2.selectedKey) return;
        const tag = String(ev?.target?.localName || ev?.target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        clearSelectedItem({ restoreFocus: true });
      },
    },
      header,
      el('div', { class: 'egd-ontology-mapv2-body' }, subjectSidebar, worldMain, evidencePane),
    ));
    if (v2.resetAllScroll) {
      v2.resetAllScroll = false;
      subjectSidebar.scrollTop = 0;
      evidencePane.scrollTop = 0;
    } else {
      subjectSidebar.scrollTop = savedScroll.sidebarTop;
      evidencePane.scrollTop = savedScroll.evidenceTop;
    }
    if (v2.scrollToLogs) {
      v2.scrollToLogs = false;
      v2.resetWorldScroll = false;
      const targetTop = typeof logSection.offsetTop === 'number' && Number.isFinite(logSection.offsetTop)
        ? Math.max(0, logSection.offsetTop - 10)
        : null;
      if (targetTop != null) {
        worldMain.scrollTop = targetTop;
      } else if (typeof logSection.scrollIntoView === 'function') {
        logSection.scrollIntoView({ block: 'start' });
      }
    } else if (v2.resetWorldScroll) {
      v2.resetWorldScroll = false;
      worldMain.scrollTop = 0;
      worldMain.scrollLeft = 0;
    } else {
      worldMain.scrollTop = savedScroll.worldTop;
      worldMain.scrollLeft = savedScroll.worldLeft;
    }
    if (v2.pendingDebugFocus?.kind === 'search') {
      const df = v2.pendingDebugFocus;
      v2.pendingDebugFocus = null;
      mapV2SearchInput?.focus?.();
      if (Number.isFinite(df.start) && Number.isFinite(df.end)) {
        try { mapV2SearchInput?.setSelectionRange?.(df.start, df.end); } catch { /* plain element */ }
      }
    } else if (v2.pendingDebugFocus?.kind === 'lint-done') {
      v2.pendingDebugFocus = null;
      (lintStatusEl || mapV2RefreshBtn)?.focus?.({ preventScroll: true });
    }
    if (humanMapOn && v2.pendingHumanFocus?.kind === 'debug-toggle') { v2.pendingHumanFocus = null; humanReturnBtn?.focus?.(); } // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    if (typeof ontoSinceSync === 'function') ontoSinceSync(stage, graph);
    return true;
  }
  // EGD-DESIGN-V9-ONTOMAPV2-JS-END
  const {
    ONTOLOGY_GRAPH_URL,
    allocCardSeq,
    bridgeUrl,
    deskOntologyCard,
    el,
    focusCanvasCard,
    focusOpenSourceCard,
    onOpenVisualBrief,
    ontologyRecordLinks,
    raiseCardZ,
    resolveCanvasCardPlacement,
    revealOpenCanvasCard,
    revealPlacedCanvasCard,
    singletonSourceRef,
    spawnDeskWindowShell,
    svgEl,
    syncOntologyPresentationState,
  } = deps;
  // Lane ONTOLINK (flag EGDESK_MEMBRAIN_AUTO): { text(), flashMs(), sourceOf(entry), openSource({ conversationId, answerId }) }; absent in older callers
  const recordLinks = ontologyRecordLinks || null;
  // Resolve the optional view in this window only after a reader is needed.
  // A window with the older module set can still use the ordinary time index.
  let readerView;
  function getReaderView() {
    if (readerView) return readerView;
    try {
      const mod = recordLinks?.readerModule?.();
      if (typeof mod?.renderWikiReaderPanel !== 'function') return null;
      const renderSubjectReader = mod.createOntologyReaderView({ el, svgEl });
      if (typeof renderSubjectReader?.settle !== 'function') return null;
      readerView = { renderSubjectReader, renderWikiReaderPanel: mod.renderWikiReaderPanel };
      return readerView;
    } catch { return null; }
  }
  // Lane ONTOLINK: a quiet link (a span with the link role, not a button). The underline on hover and the short mark are drawn by the canonical design's CSS only.
  function recordQuietLink(text, hint, testid, data, action) {
    const go = (ev) => { try { ev?.stopPropagation?.(); ev?.preventDefault?.(); } catch { /* a plain call */ } try { action(); } catch { /* best effort */ } };
    return el('span', { class: 'egd-ontology-record-link', role: 'link', tabindex: '0', title: hint, style: { cursor: 'pointer' }, data: { testid, ...data },
      onclick: go, onkeydown: (ev) => { if (ev?.isComposing || ev?.keyCode === 229) return; if (ev?.key === 'Enter' || ev?.key === ' ') go(ev); } }, text);
  }
  const recordLinkText = () => { try { return (typeof recordLinks?.text === 'function' && recordLinks.text()) || null; } catch { return null; } };
  // Lane FACTASOF (flag EGDESK_MEMBRAIN_AUTO): a fact with a record shows when it was recorded (the chat's own time format) and, from a conversation answer, the same quiet link back.
  // Nothing without the record; no new words (RECORD_LINK_TEXT is reused).
  function factAsOfNode(fact, linkText) {
    if (!Number.isFinite(fact?.asOfAt)) return null;
    let time = '';
    try { time = typeof recordLinks?.formatTime === 'function' ? String(recordLinks.formatTime(fact.asOfAt) || '') : ''; } catch { time = ''; }
    if (!time) return null;
    const children = [el('time', { class: 'egd-ontology-fact-asof-time', datetime: new Date(fact.asOfAt).toISOString(), data: { testid: 'ontology-fact-asof' } }, time)];
    if (fact.from && linkText && typeof recordLinks?.openSource === 'function') {
      children.push(' ', recordQuietLink(linkText.fromTalk, linkText.fromTalkHint, 'ontology-fact-source', { conversationId: fact.from.conversationId, answerId: fact.from.answerId }, () => recordLinks.openSource(fact.from)));
    }
    return el('span', { class: 'egd-ontology-fact-asof' }, ' ', ...children);
  }
  const RECORD_MARK_CLASS = 'egd-ontology-record-mark';
  // The item a receipt asked for is marked for a moment (class + data-record-mark); the class is taken off again when the moment is over.
  function markRecordItem(stage, node, focus) {
    if (!node || !focus || !(Date.now() < focus.flashUntil)) return;
    try { node.classList.add(RECORD_MARK_CLASS); node.dataset.recordMark = focus.reverted ? 'reverted' : 'recorded'; } catch { return; }
    if (focus.markTimer) return;
    focus.markTimer = true;
    setTimeout(() => { try { for (const marked of stage.querySelectorAll(`.${RECORD_MARK_CLASS}`)) { marked.classList.remove(RECORD_MARK_CLASS); delete marked.dataset.recordMark; } } catch { /* the stage is gone */ } }, Math.max(0, focus.flashUntil - Date.now()));
  }
  // The small line of a record opened from its receipt: its state when it was reverted, and the way back to the answer that recorded it.
  function appendRecordFocus(stage, localState) {
    const focus = localState.recordFocus, T = recordLinkText();
    if (!focus || !T) return;
    const back = focus.conversationId && focus.answerId && typeof recordLinks?.openSource === 'function';
    if (!focus.reverted && !back) return;
    stage.appendChild(el('div', { class: 'egd-ontology-record-focus', role: 'status', data: { testid: 'ontology-record-focus', state: focus.reverted ? 'reverted' : 'recorded', changeId: focus.changeId || '', found: focus.found ? 'true' : 'false' },
      style: { position: 'absolute', left: '50%', bottom: '14px', transform: 'translateX(-50%)', zIndex: '6', display: 'flex', gap: '8px', alignItems: 'center', whiteSpace: 'nowrap' } },
      focus.reverted ? el('span', { class: 'egd-ontology-record-focus-state', data: { testid: 'ontology-record-reverted' } }, T.reverted) : null,
      back ? recordQuietLink(T.fromTalk, T.fromTalkHint, 'ontology-record-source', { conversationId: focus.conversationId, answerId: focus.answerId },
        () => recordLinks.openSource({ conversationId: focus.conversationId, answerId: focus.answerId })) : null));
  }

  const ONTOLOGY_TIME_PANE_ORDER = ['past', 'present', 'future'];
  const ONTOLOGY_GRAPH_SCHEMA_VERSION = 3;
  const ONTOLOGY_TIME_PANE_LABELS = {
    past: '과거',
    present: '현재',
    future: '미래',
    multiverse: '분기',
  };
  const ONTOLOGY_LAYER_ORDER = ['virtual', 'physical'];
  const ONTOLOGY_CAMERA_ZOOM_MIN = 0.72;
  const ONTOLOGY_CAMERA_ZOOM_MAX = 2.2;
  const ONTOLOGY_CAMERA_ZOOM_STEP = 0.12;
  const ontologyModelCache = new WeakMap();
  // the one bridge address of this window (the QA copy rewrites exactly this literal); the log revert lives next to the graph
  // Resolved on use (pref egdesk.bridge.port moves it through deps.bridgeUrl); a missing or non-answering bridgeUrl keeps the built-in address.
  const ONTOLOGY_BRIDGE_GRAPH = 'http://127.0.0.1:39218/ontology/graph';
  const ontologyBridgeGraph = () => (typeof bridgeUrl === 'function' && bridgeUrl(ONTOLOGY_BRIDGE_GRAPH)) || ONTOLOGY_BRIDGE_GRAPH;

  function ontologyTitleCase(value) {
    return String(value || '')
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  function createOntologyPlaneGeometry(point, extra = {}) {
    const corners = {
      tl: point(0, 0),
      tr: point(1, 0),
      br: point(1, 1),
      bl: point(0, 1),
    };
    const pathFromPoints = (points) => `M ${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ')} Z`;
    const rectPath = (u, v, w, h) => pathFromPoints([
      point(u, v),
      point(u + w, v),
      point(u + w, v + h),
      point(u, v + h),
    ]);
    return { corners, point, rectPath, ...extra };
  }

  function createOntologyDeckGeometry(bounds) {
    const corner = (name) => ({
      x: Number(bounds.x || 0) + Number(bounds.corners[name]?.x || 0),
      y: Number(bounds.y || 0) + Number(bounds.corners[name]?.y || 0),
    });
    const sourceCorners = {
      tl: corner('tl'),
      tr: corner('tr'),
      br: corner('br'),
      bl: corner('bl'),
    };
    const lerpPoint = (a, b, t) => ({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    });
    const point = (u, v) => {
      const top = lerpPoint(sourceCorners.tl, sourceCorners.tr, u);
      const bottom = lerpPoint(sourceCorners.bl, sourceCorners.br, u);
      return lerpPoint(top, bottom, v);
    };
    return createOntologyPlaneGeometry(point);
  }

  function ontologyUnprojectDeckPoint(geometry, target, initial = { u: 0.5, v: 0.5 }) {
    let u = Number.isFinite(initial.u) ? initial.u : 0.5;
    let v = Number.isFinite(initial.v) ? initial.v : 0.5;
    const epsilon = 0.0005;
    for (let iteration = 0; iteration < 8; iteration += 1) {
      const current = geometry.point(u, v);
      const alongU = geometry.point(u + epsilon, v);
      const alongV = geometry.point(u, v + epsilon);
      const ux = (alongU.x - current.x) / epsilon;
      const uy = (alongU.y - current.y) / epsilon;
      const vx = (alongV.x - current.x) / epsilon;
      const vy = (alongV.y - current.y) / epsilon;
      const determinant = ux * vy - uy * vx;
      if (Math.abs(determinant) < 0.000001) break;
      const errorX = target.x - current.x;
      const errorY = target.y - current.y;
      u += (errorX * vy - errorY * vx) / determinant;
      v += (ux * errorY - uy * errorX) / determinant;
    }
    return { u, v };
  }

  function createOntologyLayerGeometry(geometry, frame) {
    const point = (u, v) => geometry.point(
      frame.u + u * frame.w,
      frame.v + v * frame.h,
    );
    return createOntologyPlaneGeometry(point, { frame });
  }

  function createOntologyCameraGeometry(geometry, camera, focusSpec) {
    const origin = {
      u: focusSpec.u + focusSpec.w / 2,
      v: focusSpec.v + focusSpec.h / 2,
    };
    const originPoint = geometry.point(origin.u, origin.v);
    const camX = Number.isFinite(Number(camera?.x)) ? Number(camera.x) : 0;
    const camY = Number.isFinite(Number(camera?.y)) ? Number(camera.y) : 0;
    const rawZoom = Number(camera?.zoom);
    const cameraCenter = ontologyUnprojectDeckPoint(geometry, {
      x: originPoint.x + camX,
      y: originPoint.y + camY,
    }, origin);
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? Math.max(0.01, rawZoom) : 1;
    const mapCoordinates = (u, v) => ({
      u: cameraCenter.u + (u - origin.u) * zoom,
      v: cameraCenter.v + (v - origin.v) * zoom,
    });
    const point = (u, v) => {
      const mapped = mapCoordinates(u, v);
      return geometry.point(mapped.u, mapped.v);
    };
    const viewportSpec = {
      u: origin.u + (focusSpec.u - cameraCenter.u) / zoom,
      v: origin.v + (focusSpec.v - cameraCenter.v) / zoom,
      w: focusSpec.w / zoom,
      h: focusSpec.h / zoom,
    };
    return createOntologyPlaneGeometry(point, { cameraCenter, viewportSpec });
  }

  function validateOntologyGraph(graph) {
    if (graph?.schemaVersion !== ONTOLOGY_GRAPH_SCHEMA_VERSION) {
      throw new Error(`Unsupported ontology graph schema: ${graph?.schemaVersion ?? 'missing'}`);
    }
    for (const field of ['nodes', 'snapshots', 'occurrences', 'referenceEdges']) {
      if (!Array.isArray(graph[field])) throw new Error(`Ontology graph field must be an array: ${field}`);
    }
    return graph;
  }

  function getOntologyModel(graph) {
    const cached = ontologyModelCache.get(graph);
    if (cached) return cached;
    const nodesById = new Map((graph?.nodes || []).map((node) => [node.id, node]));
    const snapshots = (graph?.snapshots || []).slice();
    const occurrences = (graph?.occurrences || []).slice();
    const byRef = new Map(occurrences.map((occurrence) => [occurrence.refId, occurrence]));
    const childrenByRef = new Map();
    occurrences.forEach((occurrence) => {
      if (!occurrence.parentRef) return;
      if (!childrenByRef.has(occurrence.parentRef)) childrenByRef.set(occurrence.parentRef, []);
      childrenByRef.get(occurrence.parentRef).push(occurrence);
    });
    childrenByRef.forEach((children) => children.sort((a, b) => (
      (Number(a.order) || 0) - (Number(b.order) || 0) || a.refId.localeCompare(b.refId)
    )));
    const labelFor = (occurrence) => occurrence?.label
      || nodesById.get(occurrence?.conceptId)?.label
      || ontologyTitleCase(occurrence?.conceptId || occurrence?.refId || 'concept');
    const rootsByPhase = new Map();
    snapshots.forEach((snapshot) => {
      const root = byRef.get(snapshot.rootRef);
      if (root && !rootsByPhase.has(snapshot.timeSlice)) rootsByPhase.set(snapshot.timeSlice, root);
    });
    const isPlaneRoot = (occurrence) => {
      if (!occurrence) return false;
      const parent = occurrence.parentRef ? byRef.get(occurrence.parentRef) : null;
      return !parent || parent.timeSlice !== occurrence.timeSlice || parent.snapshotId !== occurrence.snapshotId;
    };
    const planeRootsByCell = new Map();
    occurrences.forEach((occurrence) => {
      if (!isPlaneRoot(occurrence)) return;
      const key = `${occurrence.timeSlice}:${occurrence.layer}`;
      if (!planeRootsByCell.has(key)) planeRootsByCell.set(key, []);
      planeRootsByCell.get(key).push(occurrence);
    });
    planeRootsByCell.forEach((roots) => roots.sort((a, b) => (
      (Number(a.order) || 0) - (Number(b.order) || 0) || a.refId.localeCompare(b.refId)
    )));
    const model = {
      snapshots,
      occurrences,
      byRef,
      childrenByRef,
      rootsByPhase,
      isPlaneRoot,
      planeRootsFor: (phase, layer) => planeRootsByCell.get(`${phase}:${layer}`) || [],
      labelFor,
      referenceEdges: graph?.referenceEdges || [],
      newMarks: graph?.windowLog === true ? windowLogNewMarks(graph) : null,
    };
    ontologyModelCache.set(graph, model);
    return model;
  }

  function getOntologyCamera(localState) {
    const key = `${localState.activePane || 'present'}:coupled-layers`;
    if (!localState.cameraByCell || typeof localState.cameraByCell !== 'object') localState.cameraByCell = Object.create(null);
    if (!Object.prototype.hasOwnProperty.call(localState.cameraByCell, key)) localState.cameraByCell[key] = { x: 0, y: 0, zoom: 1 };
    const camera = localState.cameraByCell[key];
    localState.pan = { x: camera.x, y: camera.y };
    localState.zoom = camera.zoom;
    return camera;
  }

  function setOntologyLayer(localState, layer) {
    if (!ONTOLOGY_LAYER_ORDER.includes(layer)) return false;
    localState.activeLayer = layer;
    localState.activeStratum = layer;
    localState.activeDepth = layer;
    return true;
  }

  function adjustOntologyCameraZoom(camera, direction) {
    const next = Math.max(
      ONTOLOGY_CAMERA_ZOOM_MIN,
      Math.min(ONTOLOGY_CAMERA_ZOOM_MAX, (Number(camera.zoom) || 1) + direction * ONTOLOGY_CAMERA_ZOOM_STEP),
    );
    camera.zoom = Math.round(next * 100) / 100;
  }

  function resetOntologyCamera(camera, localState = null) {
    camera.x = 0;
    camera.y = 0;
    camera.zoom = 1;
    if (localState) {
      localState.pan = { x: 0, y: 0 };
      localState.zoom = 1;
    }
  }

  function selectOntologyOccurrence(localState, model, refId, options = {}) {
    const occurrence = model.byRef.get(refId);
    if (!occurrence) return false;
    localState.selectedRefId = occurrence.refId;
    localState.selectedId = occurrence.refId;
    localState.selectedConceptId = occurrence.conceptId;
    localState.activePane = occurrence.timeSlice;
    if (options.keepLayer !== true) setOntologyLayer(localState, occurrence.layer);
    return true;
  }

  function activateOntologyPane(localState, model, phase, preferredConceptId = null) {
    if (!ONTOLOGY_TIME_PANE_ORDER.includes(phase)) return false;
    const candidates = model.occurrences.filter((occurrence) => occurrence.timeSlice === phase);
    const target = candidates.find((occurrence) => occurrence.conceptId === preferredConceptId)
      || model.rootsByPhase.get(phase)
      || candidates[0];
    localState.activePane = phase;
    if (target) {
      selectOntologyOccurrence(localState, model, target.refId);
    } else {
      localState.selectedRefId = null;
      localState.selectedId = null;
      localState.selectedConceptId = null;
    }
    return true;
  }

  function getOntologySideItems(model, phase, visibleRefs, selected) {
    const phaseOccurrences = model.occurrences.filter((occurrence) => occurrence.timeSlice === phase);
    const visibleConcepts = new Set(visibleRefs.map((occurrence) => occurrence.conceptId));
    const edgeEndpointRefs = new Set();
    model.referenceEdges.forEach((edge) => {
      if (visibleRefs.some((occurrence) => occurrence.refId === edge.sourceRef)) edgeEndpointRefs.add(edge.targetRef);
      if (visibleRefs.some((occurrence) => occurrence.refId === edge.targetRef)) edgeEndpointRefs.add(edge.sourceRef);
    });
    return phaseOccurrences.filter((occurrence) => (
      model.isPlaneRoot(occurrence)
      || edgeEndpointRefs.has(occurrence.refId)
      || visibleConcepts.has(occurrence.conceptId)
    )).sort((a, b) => {
      const rank = (occurrence) => {
        if (occurrence.conceptId === selected?.conceptId) return 0;
        if (visibleConcepts.has(occurrence.conceptId)) return 1;
        if (edgeEndpointRefs.has(occurrence.refId)) return 2;
        if (model.isPlaneRoot(occurrence)) return 3;
        return 4;
      };
      return rank(a) - rank(b)
        || (Number(a.order) || 0) - (Number(b.order) || 0)
        || a.refId.localeCompare(b.refId);
    });
  }

  function drawOntologyText(parent, geometry, u, v, textValue, attrs = {}) {
    const { anchor = 'middle', ...svgAttrs } = attrs;
    const point = geometry.point(u, v);
    const angle = Math.atan2(
      geometry.corners.tr.y - geometry.corners.tl.y,
      geometry.corners.tr.x - geometry.corners.tl.x,
    ) * 180 / Math.PI;
    const node = svgEl('text', {
      x: point.x,
      y: point.y,
      transform: Math.abs(angle) > 0.1 ? `rotate(${angle.toFixed(2)} ${point.x.toFixed(1)} ${point.y.toFixed(1)})` : null,
      'text-anchor': anchor,
      fill: '#252A26',
      'font-family': 'Inter, -apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif',
      'font-size': '12',
      'font-weight': '800',
      ...svgAttrs,
    }, textValue);
    parent.appendChild(node);
    return node;
  }

  function drawOntologyChildPips(parent, geometry, spec, count, layer) {
    const columns = 9;
    const anchorU = spec.u + spec.w - 0.025;
    const anchorV = spec.v + spec.h - 0.025;
    const origin = geometry.point(anchorU, anchorV);
    const alongU = geometry.point(anchorU + 0.01, anchorV);
    const alongV = geometry.point(anchorU, anchorV + 0.01);
    const pixelsPerU = Math.max(1, Math.hypot(alongU.x - origin.x, alongU.y - origin.y) / 0.01);
    const pixelsPerV = Math.max(1, Math.hypot(alongV.x - origin.x, alongV.y - origin.y) / 0.01);
    const pipSizePx = 7;
    const pipGapPx = 4;
    const pipW = Math.min(pipSizePx / pixelsPerU, spec.w / 14);
    const pipH = Math.min(pipSizePx / pixelsPerV, spec.h / 5);
    const gapX = pipW + pipGapPx / pixelsPerU;
    const gapY = pipH + pipGapPx / pixelsPerV;
    for (let index = 0; index < count; index += 1) {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const u = spec.u + spec.w - 0.025 - pipW - column * gapX;
      const v = spec.v + spec.h - 0.025 - pipH - row * gapY;
      parent.appendChild(svgEl('path', {
        class: `egd-ontology-v2-pip egd-ontology-v2-pip-${layer}`,
        d: geometry.rectPath(u, v, pipW, pipH),
        fill: layer === 'virtual' ? 'rgba(103, 67, 166, 0.82)' : 'rgba(63, 83, 68, 0.84)',
        stroke: 'rgba(255, 255, 255, 0.90)',
        'stroke-width': '0.6',
        'data-pip-index': String(index),
      }));
    }
  }

  function fitOntologyBoxLabel(label, geometry, spec, fontSize = 12) {
    const text = String(label || '');
    if (!text || text.length <= 12) return text;
    try {
      const left = geometry.point(spec.u, spec.v + spec.h * 0.5);
      const right = geometry.point(spec.u + spec.w, spec.v + spec.h * 0.5);
      const boxPx = Math.hypot(right.x - left.x, right.y - left.y);
      if (!(boxPx > 0)) return text;
      const charPx = Math.max(5.5, fontSize * 0.72);
      const maxChars = Math.max(6, Math.floor((boxPx - 14) / charPx));
      if (text.length <= maxChars) return text;
      return `${text.slice(0, maxChars - 1)}…`;
    } catch {
      return text;
    }
  }

  function drawOntologyOccurrenceBox(parent, model, geometry, spec, occurrence, options = {}) {
    const childCount = model.childrenByRef.get(occurrence.refId)?.length || 0;
    const expandedRoot = !!(options.root && options.expanded);
    const fullLabel = model.labelFor(occurrence);
    const group = svgEl('g', {
      class: `egd-ontology-v2-box${options.root ? ' egd-ontology-v2-box-root' : ''}${expandedRoot ? ' egd-ontology-v2-box-root-expanded' : ''}${options.side ? ' egd-ontology-v2-box-side' : ''}${options.overview ? ' egd-ontology-v2-box-overview' : ''}${options.context ? ' egd-ontology-v2-box-context' : ''}${options.behind ? ' egd-ontology-v2-box-behind' : ''}`,
      data: {
        refId: occurrence.refId,
        conceptId: occurrence.conceptId,
        phase: occurrence.timeSlice,
        layer: occurrence.layer,
        contextRole: options.contextRole || '',
      },
      onclick: options.onclick,
    });
    if (fullLabel) group.appendChild(svgEl('title', {}, fullLabel));
    const boxPath = geometry.rectPath(spec.u, spec.v, spec.w, spec.h);
    const boxFill = options.root ? 'rgba(255, 254, 250, 0.88)' : options.side ? 'rgba(255, 255, 255, 0.88)' : options.overview ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.95)';
    const boxStroke = occurrence.layer === 'virtual' ? 'rgba(103, 67, 166, 0.68)' : 'rgba(63, 83, 68, 0.70)';
    group.appendChild(svgEl('path', {
      class: `egd-ontology-v2-box-path egd-ontology-v2-box-path-${occurrence.layer}${expandedRoot ? ' egd-ontology-v2-box-fill' : ''}`,
      d: boxPath,
      fill: boxFill,
      stroke: expandedRoot ? 'none' : boxStroke,
      'stroke-width': options.root ? '2.3' : options.side ? '1.2' : '1.7',
    }));
    if (expandedRoot) {
      const labelWidth = Math.min(spec.w * 0.60, Math.max(0.105, model.labelFor(occurrence).length * 0.013) * (options.labelScale || 1));
      const gapStartU = spec.u + 0.035;
      const gapEndU = gapStartU + labelWidth;
      const topLeft = geometry.point(spec.u, spec.v);
      const gapStart = geometry.point(gapStartU, spec.v);
      const gapEnd = geometry.point(gapEndU, spec.v);
      const topRight = geometry.point(spec.u + spec.w, spec.v);
      const bottomRight = geometry.point(spec.u + spec.w, spec.v + spec.h);
      const bottomLeft = geometry.point(spec.u, spec.v + spec.h);
      group.appendChild(svgEl('path', {
        class: `egd-ontology-v2-box-outline egd-ontology-v2-box-outline-${occurrence.layer}`,
        d: `M ${gapEnd.x.toFixed(1)} ${gapEnd.y.toFixed(1)} L ${topRight.x.toFixed(1)} ${topRight.y.toFixed(1)} L ${bottomRight.x.toFixed(1)} ${bottomRight.y.toFixed(1)} L ${bottomLeft.x.toFixed(1)} ${bottomLeft.y.toFixed(1)} L ${topLeft.x.toFixed(1)} ${topLeft.y.toFixed(1)} L ${gapStart.x.toFixed(1)} ${gapStart.y.toFixed(1)}`,
        fill: 'none',
        stroke: boxStroke,
        'stroke-width': '2.3',
      }));
      group.appendChild(svgEl('path', {
        class: 'egd-ontology-v2-legend-gap',
        d: `M ${gapStart.x.toFixed(1)} ${gapStart.y.toFixed(1)} L ${gapEnd.x.toFixed(1)} ${gapEnd.y.toFixed(1)}`,
        fill: 'none',
        stroke: boxFill,
        'stroke-width': '3.2',
      }));
      drawOntologyText(group, geometry, gapStartU + 0.012, spec.v + 0.018, model.labelFor(occurrence), {
        class: 'egd-ontology-v2-label egd-ontology-v2-label-root',
        anchor: 'start',
        'font-size': '14',
        'font-weight': '900',
      });
    } else if (options.root) {
      drawOntologyText(group, geometry, spec.u + spec.w / 2, spec.v + spec.h * 0.52, fitOntologyBoxLabel(fullLabel, geometry, spec, 15), {
        class: 'egd-ontology-v2-label egd-ontology-v2-label-root egd-ontology-v2-label-root-centered',
        'font-size': '15',
        'font-weight': '900',
      });
    } else {
      const boxFontSize = options.side || options.context || options.overview ? 10 : 12;
      drawOntologyText(group, geometry, spec.u + spec.w / 2, spec.v + spec.h * 0.48, fitOntologyBoxLabel(fullLabel, geometry, spec, boxFontSize), {
        class: 'egd-ontology-v2-label',
        'font-size': String(boxFontSize),
      });
    }
    if (childCount && !options.root && !options.side && (!options.context || options.contextRole === 'child')) {
      drawOntologyChildPips(group, geometry, spec, childCount, occurrence.layer);
    }
    if (model.newMarks && !options.side && !options.overview && (model.newMarks.refIds.has(occurrence.refId) || model.newMarks.conceptIds.has(occurrence.conceptId))) {
      drawOntologyText(group, geometry, spec.u + 0.03, spec.v + 0.035, ONTOLOGY_WINDOW_LOG_TEXT.newMark, {
        class: 'egd-ontology-v2-new', anchor: 'start', 'font-size': '9', 'font-weight': '900', fill: '#B3261E', data: { newMark: occurrence.refId },
      });
    }
    parent.appendChild(group);
    return group;
  }

  function renderOntologyMap(stage, graph, localState) {
    // Background layout, resource and Agent Wiki completions all return here.
    if (stage.inert) return;
    if (graph?.mapV2 === true && typeof renderOntologyMapV2 === 'function' && renderOntologyMapV2(stage, graph, localState)) return;
    const legacyCard = stage.closest?.('.egd-ontology-card'); // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    if (legacyCard?.dataset?.ontologyHumanMap !== undefined) delete legacyCard.dataset.ontologyHumanMap; // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    const model = getOntologyModel(graph);
    if (!model.snapshots.length) {
      stage.textContent = '';
      stage.appendChild(el('div', { class: 'egd-ontology-empty' }, ONTOLOGY_SURFACE_COPY.emptyGraph));
      recordLinks?.syncCalmEmptyStates?.(stage); // EGDESK_FIRST_RUN_CALM_ONBOARDING (default off)
      return;
    }
    const rerender = () => renderOntologyMap(stage, graph, localState);
    syncOntologyPresentationState();
    if (!ONTOLOGY_TIME_PANE_ORDER.includes(localState.activePane)) localState.activePane = 'present';
    if (!ONTOLOGY_LAYER_ORDER.includes(localState.activeLayer)) setOntologyLayer(localState, 'virtual');
    // Round j (L70): a place topic asked for this concept (card._ontologyState.pendingConceptId, set by the Board topic card). Prefer the pane already shown, then present, then the first one.
    // Round j (L74): a snapshot topic asks for that snapshot's root (pendingSnapshotId = the graph's snapshotId, e.g. company-server@present); no such snapshot → the concept path below.
    const recordFocusWanted = { conceptId: localState.pendingConceptId || '', snapshotId: localState.pendingSnapshotId || '' }; // lane ONTOLINK: what was asked for, before it is resolved below
    if (localState.pendingSnapshotId) {
      const snapshot = model.snapshots.find((item) => item.snapshotId === localState.pendingSnapshotId);
      const root = snapshot ? model.byRef.get(snapshot.rootRef) : null;
      localState.pendingSnapshotId = null;
      if (root) { localState.pendingConceptId = null; localState.selectedRefId = root.refId; localState.selectedId = root.refId; localState.activePane = root.timeSlice; setOntologyLayer(localState, root.layer); }
    }
    if (localState.pendingConceptId) {
      const wanted = model.occurrences.filter((occurrence) => occurrence.conceptId === localState.pendingConceptId);
      const hit = wanted.find((occurrence) => occurrence.timeSlice === localState.activePane) || wanted.find((occurrence) => occurrence.timeSlice === 'present') || wanted[0];
      localState.pendingConceptId = null;
      if (hit) { localState.selectedRefId = hit.refId; localState.selectedId = hit.refId; localState.activePane = hit.timeSlice; setOntologyLayer(localState, hit.layer); }
    }
    if (localState.pendingFactIds && typeof memFactsFocusApply === 'function') memFactsFocusApply(graph, model, localState); // EGDESK_MEMORY_USED_FACTS: only after the answer's mark asked for facts
    if (localState.pendingShowConceptId && typeof memShowFocusApply === 'function') memShowFocusApply(graph, model, localState); // EGDESK_MEMORY_SHOW_BY_TALK: only after a DM message asked to see a remembered thing
    let selected = model.byRef.get(localState.selectedRefId || localState.selectedId);
    if (!selected || selected.timeSlice !== localState.activePane) {
      selected = model.rootsByPhase.get(localState.activePane) || null;
    }
    // Lane ONTOLINK: the record a receipt asked for stays 'in focus' while its item is the selected one; another selection ends it. found: the asked item is really shown
    // (a reverted create has no item any more; then only the state line is drawn and nothing is marked).
    if (localState.recordFocus) {
      const focus = localState.recordFocus, now = selected?.refId || '';
      if (focus.refId == null) { focus.refId = now; focus.flashUntil = Date.now() + (Number.isFinite(focus.flashMs) ? focus.flashMs : 1600); /* the moment starts when the item is first drawn (the graph may arrive later than the click) */ focus.found = Boolean(selected && ((recordFocusWanted.conceptId && selected.conceptId === recordFocusWanted.conceptId) || (recordFocusWanted.snapshotId && selected.snapshotId === recordFocusWanted.snapshotId))); }
      else if (focus.refId !== now) localState.recordFocus = null;
    }
    const emptyPhase = !selected;
    if (selected) {
      selectOntologyOccurrence(localState, model, selected.refId, { keepLayer: true });
    } else {
      localState.selectedRefId = null;
      localState.selectedId = null;
      localState.selectedConceptId = null;
    }
    setOntologyLayer(
      localState,
      ONTOLOGY_LAYER_ORDER.includes(localState.activeLayer) ? localState.activeLayer : selected?.layer || 'virtual',
    );
    const layerPovShiftV = localState.activeLayer === 'physical' ? -0.170 : 0;
    const camera = getOntologyCamera(localState);
    const directChildren = emptyPhase ? [] : (model.childrenByRef.get(selected.refId) || []);
    const mainChildren = directChildren.filter((occurrence) => occurrence.layer === localState.activeLayer);
    const visibleRefs = selected ? [selected, ...directChildren] : [];
    const visibleRefIds = new Set(visibleRefs.map((occurrence) => occurrence.refId));
    const temporallyCoupledRefIds = new Set();
    model.referenceEdges.forEach((edge) => {
      const source = model.byRef.get(edge.sourceRef);
      const target = model.byRef.get(edge.targetRef);
      if (!source || !target || source.timeSlice === target.timeSlice) return;
      if (visibleRefIds.has(source.refId) && target.timeSlice !== localState.activePane) {
        temporallyCoupledRefIds.add(target.refId);
      }
      if (visibleRefIds.has(target.refId) && source.timeSlice !== localState.activePane) {
        temporallyCoupledRefIds.add(source.refId);
      }
    });
    const card = stage.closest?.('.egd-ontology-card');
    if (card) {
      card.classList.add('egd-ontology-canvas-first', 'egd-ontology-v2');
      card.dataset.activePane = localState.activePane;
      card.dataset.activeLayer = localState.activeLayer;
      card.dataset.layerPovShiftV = layerPovShiftV.toFixed(3);
    }

    const stageRect = stage.getBoundingClientRect?.();
    const height = 760;
    const aspect = stageRect?.height > 100 ? stageRect.width / stageRect.height : 1.65;
    const width = Math.max(1120, Math.min(1580, Math.round(height * aspect)));
    // SVG user units shrink with the stage. Keep labels readable at the
    // window's minimum size without changing the projected plane geometry.
    const screenScale = stageRect?.width > 0 && stageRect?.height > 0
      ? Math.min(stageRect.width / width, stageRect.height / height)
      : 1;
    const textScale = Math.max(1, Math.min(2, 1 / screenScale));
    stage.style.setProperty('--egd-ontology-text-scale', String(textScale));
    const paneBounds = {};
    const timeShares = localState.activePane === 'past'
      ? [0.18, 0.82, 0.91, 1]
      : localState.activePane === 'future'
        ? [0, 0.09, 0.18, 0.82]
        : [0, 0.18, 0.82, 1];
    const activeTimeIndex = ONTOLOGY_TIME_PANE_ORDER.indexOf(localState.activePane);
    const topY = 96;
    // Keep the trailing layer above the Desk Dock instead of letting the
    // projected plane disappear through the card's lower edge.
    const bottomY = height - 72;
    const topLeft = -48;
    const topRight = width + 48;
    const bottomLeft = -170;
    const bottomRight = width + 170;
    const sideTimeTiltY = 72;
    const interpolateX = (left, right, t) => left + (right - left) * t;
    const boundaryTiltY = (boundaryIndex) => {
      if (boundaryIndex < activeTimeIndex) {
        return sideTimeTiltY * (activeTimeIndex - boundaryIndex) / Math.max(1, activeTimeIndex);
      }
      if (boundaryIndex > activeTimeIndex + 1) {
        return sideTimeTiltY * (boundaryIndex - activeTimeIndex - 1)
          / Math.max(1, ONTOLOGY_TIME_PANE_ORDER.length - activeTimeIndex - 1);
      }
      return 0;
    };
    ONTOLOGY_TIME_PANE_ORDER.forEach((phase, index) => {
      const leftTiltY = boundaryTiltY(index);
      const rightTiltY = boundaryTiltY(index + 1);
      paneBounds[phase] = {
        x: 0,
        y: 0,
        w: width,
        h: height,
        corners: {
          tl: {
            x: interpolateX(topLeft, topRight, timeShares[index]),
            y: topY - leftTiltY,
          },
          tr: {
            x: interpolateX(topLeft, topRight, timeShares[index + 1]),
            y: topY - rightTiltY,
          },
          br: {
            x: interpolateX(bottomLeft, bottomRight, timeShares[index + 1]),
            y: bottomY - rightTiltY,
          },
          bl: {
            x: interpolateX(bottomLeft, bottomRight, timeShares[index]),
            y: bottomY - leftTiltY,
          },
        },
      };
    });
    const geometries = new Map(Object.entries(paneBounds).map(([phase, bounds]) => [
      phase,
      createOntologyDeckGeometry(bounds),
    ]));
    // Virtual and physical keep a stable world-space order. Selecting physical
    // lowers the POV by one depth step; it never swaps the two plane frames.
    const virtualLayerFrame = { u: 0, v: 0.055 + layerPovShiftV, w: 1, h: 0.620 };
    const physicalLayerFrame = { u: 0, v: 0.225 + layerPovShiftV, w: 1, h: 0.620 };
    const layerFrameSpecs = {
      virtual: virtualLayerFrame,
      physical: physicalLayerFrame,
    };
    const planeSpec = { u: 0, v: 0, w: 1, h: 1 };
    const layerSpecs = {
      virtual: { ...planeSpec },
      physical: { ...planeSpec },
    };
    const sideLayerSpecs = layerSpecs;
    const layerGeometries = new Map();
    ONTOLOGY_TIME_PANE_ORDER.forEach((phase) => {
      ONTOLOGY_LAYER_ORDER.forEach((layer) => {
        layerGeometries.set(
          `${phase}:${layer}`,
          createOntologyLayerGeometry(geometries.get(phase), layerFrameSpecs[layer]),
        );
      });
    });
    const layerGeometryFor = (phase, layer) => layerGeometries.get(`${phase}:${layer}`);
    const layerRenderOrder = ONTOLOGY_LAYER_ORDER
      .filter((layer) => layer !== localState.activeLayer)
      .concat(localState.activeLayer);

    stage.textContent = '';
    const svg = svgEl('svg', {
      class: 'egd-ontology-svg egd-ontology-v2-svg',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': ONTOLOGY_SURFACE_COPY.lensAriaLabel,
    });
    const cameraGroup = svgEl('g', {
      class: 'egd-ontology-v2-camera',
      data: { cameraSpace: 'plane' },
    });
    const surfaceGroup = svgEl('g', { class: 'egd-ontology-v2-surfaces' });
    const edgeGroup = svgEl('g', { class: 'egd-ontology-v2-reference-edges' });
    const depthEdgeGroup = svgEl('g', { class: 'egd-ontology-v2-reference-edges egd-ontology-v2-depth-edges' });
    const coupledBehindNodeGroup = svgEl('g', { class: 'egd-ontology-v2-nodes egd-ontology-v2-coupled-behind-nodes' });
    const frontLayerVeilGroup = svgEl('g', { class: 'egd-ontology-v2-front-layer-veil' });
    const activeNodeGroup = svgEl('g', { class: 'egd-ontology-v2-nodes egd-ontology-v2-active-nodes' });
    const fixedNodeGroup = svgEl('g', { class: 'egd-ontology-v2-side-nodes' });
    const cameraOverlayGroup = svgEl('g', { class: 'egd-ontology-v2-camera-overlays' });
    const overlayGroup = svgEl('g', { class: 'egd-ontology-v2-overlays' });
    const layerControlGroup = svgEl('g', { class: 'egd-ontology-v2-layer-controls' });
    const timeAxisGroup = svgEl('g', { class: 'egd-ontology-v2-time-axis-controls' });
    const placements = new Map();
    const sideInventories = new Map();

    ONTOLOGY_TIME_PANE_ORDER.forEach((phase) => {
      const geometry = geometries.get(phase);
      const active = phase === localState.activePane;
      const pane = svgEl('g', {
        class: `egd-ontology-time-coordinate egd-ontology-time-coordinate-${phase}${active ? ' egd-ontology-time-coordinate-active' : ''}`,
        data: { phase },
      });
      const activateLayerAtPhase = (layer, ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        if (phase !== localState.activePane) activateOntologyPane(localState, model, phase, selected?.conceptId || null);
        setOntologyLayer(localState, layer);
        const related = model.occurrences.find((occurrence) => (
          occurrence.timeSlice === phase && occurrence.layer === layer && occurrence.conceptId === selected?.conceptId
        )) || model.occurrences.find((occurrence) => occurrence.timeSlice === phase && occurrence.layer === layer);
        if (related) selectOntologyOccurrence(localState, model, related.refId, { keepLayer: true });
        rerender();
      };
      const activateTime = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        activateOntologyPane(localState, model, phase, selected?.conceptId || null);
        rerender();
      };
      const labelV = active ? 0.035 : 0.08;
      const centerPoint = geometry.point(0.5, labelV);
      const centerAlongU = geometry.point(0.51, labelV);
      const visibleWidth = stageRect?.width > 0 ? stageRect.width / screenScale : width;
      const visibleLeft = (width - visibleWidth) / 2;
      const safeLabelX = Math.max(visibleLeft + 22 / screenScale, Math.min(visibleLeft + visibleWidth - 22 / screenScale, centerPoint.x));
      const labelU = Math.max(0.05, Math.min(0.95, 0.5 + (safeLabelX - centerPoint.x) * 0.01 / (centerAlongU.x - centerPoint.x || 1)));
      const labelPoint = geometry.point(labelU, labelV);
      const alongU = geometry.point(labelU + 0.01, labelV);
      const alongV = geometry.point(labelU, labelV + 0.01);
      const pixelsPerU = Math.max(1, Math.hypot(alongU.x - labelPoint.x, alongU.y - labelPoint.y) * screenScale / 0.01);
      const pixelsPerV = Math.max(1, Math.hypot(alongV.x - labelPoint.x, alongV.y - labelPoint.y) * screenScale / 0.01);
      const hitHalfU = Math.min(0.38, 24 / pixelsPerU);
      const hitHalfV = Math.min(0.08, 12 / pixelsPerV);
      timeAxisGroup.appendChild(svgEl('path', {
        class: `egd-ontology-pane-hit egd-ontology-v2-time-axis-hit egd-ontology-v2-pane-hit-${phase}`,
        d: geometry.rectPath(labelU - hitHalfU, labelV - hitHalfV - 4 / pixelsPerV, hitHalfU * 2, hitHalfV * 2),
        fill: 'transparent',
        stroke: 'transparent',
        role: 'button',
        tabindex: '0',
        'aria-label': `${ONTOLOGY_TIME_PANE_LABELS[phase]} 시점으로 이동`,
        onclick: activateTime,
        onkeydown: (ev) => {
          if (ev?.isComposing || ev?.keyCode === 229) return;
          if (ev.key === 'Enter' || ev.key === ' ') activateTime(ev);
        },
      }));
      const timeLabel = drawOntologyText(timeAxisGroup, geometry, labelU, labelV, ONTOLOGY_TIME_PANE_LABELS[phase], {
        class: 'egd-ontology-v2-time-coordinate-label',
        fill: active ? 'rgba(39, 48, 56, 0.82)' : 'rgba(59, 66, 73, 0.58)',
        'font-size': active ? '15' : '13',
        'font-weight': '900',
      });
      if (active) timeLabel.classList.add('egd-ontology-v2-time-coordinate-label-active');
      const strutGroup = svgEl('g', {
        class: `egd-ontology-v2-layer-struts${active ? ' egd-ontology-v2-layer-struts-active' : ''}`,
        data: { phase },
      });
      [0.075, 0.925].forEach((u) => {
        const from = layerGeometryFor(phase, localState.activeLayer).point(u, 0.060);
        const trailingLayer = localState.activeLayer === 'virtual' ? 'physical' : 'virtual';
        const to = layerGeometryFor(phase, trailingLayer).point(u, 0.060);
        strutGroup.appendChild(svgEl('path', {
          class: 'egd-ontology-v2-layer-strut',
          d: `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)}`,
          fill: 'none',
          stroke: active ? 'rgba(73, 99, 79, 0.34)' : 'rgba(73, 99, 79, 0.22)',
          'stroke-width': active ? '1.35' : '0.95',
          'stroke-dasharray': '5 5',
          data: { phase, anchorU: u },
        }));
      });
      pane.appendChild(strutGroup);
      if (active) {
        layerRenderOrder.forEach((layer) => {
          const spec = layerSpecs[layer];
          const layerGeometry = layerGeometryFor(phase, layer);
          const layerActive = localState.activeLayer === layer;
          pane.appendChild(svgEl('path', {
            class: `egd-ontology-v2-layer-shadow egd-ontology-v2-layer-shadow-${layer}${layerActive ? ' egd-ontology-v2-layer-shadow-active' : ''}`,
            d: layerGeometry.rectPath(spec.u, spec.v, spec.w, spec.h),
            transform: 'translate(0 12)',
            fill: layer === 'virtual' ? 'rgba(73, 52, 110, 0.045)' : 'rgba(27, 58, 78, 0.055)',
            stroke: 'none',
            data: { phase, layer },
          }));
          pane.appendChild(svgEl('path', {
            class: `egd-ontology-v2-layer-pane egd-ontology-v2-layer-surface egd-ontology-v2-layer-surface-${layer}${layerActive ? ' egd-ontology-v2-layer-surface-active' : ' egd-ontology-v2-layer-surface-behind'}`,
            d: layerGeometry.rectPath(spec.u, spec.v, spec.w, spec.h),
            fill: layer === 'virtual' ? 'rgba(126, 87, 194, 0.078)' : 'rgba(73, 99, 79, 0.085)',
            stroke: layer === 'virtual'
              ? (layerActive ? 'rgba(103, 67, 166, 0.64)' : 'rgba(126, 87, 194, 0.38)')
              : (layerActive ? 'rgba(63, 83, 68, 0.66)' : 'rgba(73, 99, 79, 0.40)'),
            'stroke-width': layerActive ? '2.1' : '1.15',
            data: { phase, layer, planeRole: layerActive ? 'main' : 'trailing' },
            onclick: (ev) => {
              if (localState.suppressNextSurfaceClick) {
                localState.suppressNextSurfaceClick = false;
                return;
              }
              activateLayerAtPhase(layer, ev);
            },
          }));
        });
        // Keep both layer selectors above the overlapping surfaces. Otherwise
        // the front surface steals clicks from the visible trailing label.
        layerRenderOrder.forEach((layer) => {
          const spec = layerSpecs[layer];
          const layerGeometry = layerGeometryFor(phase, layer);
          const layerActive = localState.activeLayer === layer;
          const activateLayerLabel = (ev) => activateLayerAtPhase(layer, ev);
          const labelControl = svgEl('g', {
            class: `egd-ontology-v2-layer-label-control egd-ontology-v2-layer-label-control-${layer}`,
            data: { phase, layer },
            role: 'button',
            tabindex: '0',
            'aria-label': `${layer === 'virtual' ? '가상' : '물리'} 층으로 이동`,
            onclick: activateLayerLabel,
            onkeydown: (ev) => {
              if (ev?.isComposing || ev?.keyCode === 229) return;
              if (ev.key === 'Enter' || ev.key === ' ') activateLayerLabel(ev);
            },
          });
          labelControl.appendChild(svgEl('path', {
            class: 'egd-ontology-v2-layer-label-hit',
            d: layerGeometry.rectPath(spec.u + 0.012, spec.v + 0.012, 0.13, 0.11),
            fill: 'transparent',
            stroke: 'none',
          }));
          drawOntologyText(labelControl, layerGeometry, spec.u + 0.025, spec.v + 0.055, layer === 'virtual' ? '가상' : '물리', {
            class: `egd-ontology-v2-layer-label egd-ontology-v2-layer-label-${layer}`,
            anchor: 'start',
            fill: layer === 'virtual'
              ? (layerActive ? 'rgba(103, 67, 166, 0.88)' : 'rgba(103, 67, 166, 0.48)')
              : (layerActive ? 'rgba(63, 83, 68, 0.90)' : 'rgba(63, 83, 68, 0.52)'),
            'font-size': '11',
            'font-weight': '900',
          });
          layerControlGroup.appendChild(labelControl);
          if (!layerActive) {
            const switchV = layer === 'physical' ? 0.86 : 0.02;
            layerControlGroup.appendChild(svgEl('path', {
              class: `egd-ontology-v2-layer-switch-hit egd-ontology-v2-layer-switch-hit-${layer}`,
              d: layerGeometry.rectPath(spec.u + 0.08, spec.v + switchV, 0.84, 0.10),
              fill: 'rgba(255, 255, 255, 0.001)',
              stroke: 'none',
              data: { phase, layer },
              role: 'button',
              tabindex: '0',
              'aria-label': `${layer === 'virtual' ? '가상' : '물리'} 층으로 이동`,
              onclick: activateLayerLabel,
              onkeydown: (ev) => {
                if (ev?.isComposing || ev?.keyCode === 229) return;
                if (ev.key === 'Enter' || ev.key === ' ') activateLayerLabel(ev);
              },
            }));
          }
        });
      } else {
        layerRenderOrder.forEach((layer) => {
          const spec = sideLayerSpecs[layer];
          const layerGeometry = layerGeometryFor(phase, layer);
          const layerActive = localState.activeLayer === layer;
          pane.appendChild(svgEl('path', {
            class: `egd-ontology-v2-layer-shadow egd-ontology-v2-side-layer-shadow egd-ontology-v2-layer-shadow-${layer}`,
            d: layerGeometry.rectPath(spec.u, spec.v, spec.w, spec.h),
            transform: 'translate(0 8)',
            fill: layer === 'virtual' ? 'rgba(73, 52, 110, 0.030)' : 'rgba(27, 58, 78, 0.036)',
            stroke: 'none',
            data: { phase, layer },
          }));
          pane.appendChild(svgEl('path', {
            class: `egd-ontology-v2-layer-pane egd-ontology-v2-side-layer egd-ontology-v2-side-layer-${layer}${layerActive ? ' egd-ontology-v2-side-layer-front' : ' egd-ontology-v2-side-layer-behind'}`,
            d: layerGeometry.rectPath(spec.u, spec.v, spec.w, spec.h),
            fill: layer === 'virtual' ? 'rgba(126, 87, 194, 0.025)' : 'rgba(73, 99, 79, 0.030)',
            stroke: layer === 'virtual' ? 'rgba(126, 87, 194, 0.26)' : 'rgba(73, 99, 79, 0.28)',
            'stroke-width': layerActive ? '1.25' : '0.95',
            data: { phase, layer, planeRole: layerActive ? 'main' : 'trailing' },
            onclick: (ev) => activateLayerAtPhase(layer, ev),
          }));
          drawOntologyText(pane, layerGeometry, spec.u + 0.06, spec.v + 0.085, layer === 'virtual' ? '가상' : '물리', {
            class: `egd-ontology-v2-side-layer-label egd-ontology-v2-layer-label-${layer}`,
            anchor: 'start',
            fill: layer === 'virtual' ? 'rgba(103, 67, 166, 0.58)' : 'rgba(63, 83, 68, 0.62)',
            'font-size': '8.5',
            'font-weight': '900',
          });
        });
      }
      surfaceGroup.appendChild(pane);
    });

    const activeGeometry = layerGeometryFor(localState.activePane, localState.activeLayer);
    const mainSpec = layerSpecs[localState.activeLayer];
    const activeCameraGeometry = createOntologyCameraGeometry(activeGeometry, camera, mainSpec);
    const cameraGeometriesByCell = new Map();
    ONTOLOGY_TIME_PANE_ORDER.forEach((phase) => {
      ONTOLOGY_LAYER_ORDER.forEach((layer) => {
        cameraGeometriesByCell.set(
          `${phase}:${layer}`,
          createOntologyCameraGeometry(layerGeometryFor(phase, layer), camera, layerSpecs[layer]),
        );
      });
    });
    const activeLayerCameraGeometries = new Map(ONTOLOGY_LAYER_ORDER.map((layer) => [
      layer,
      cameraGeometriesByCell.get(`${localState.activePane}:${layer}`),
    ]));
    const cameraClipId = `egd-ontology-v2-camera-clip-${String(card?.id || 'card').replace(/[^a-z0-9_-]/gi, '-')}`;
    const defs = svgEl('defs');
    const cameraClip = svgEl('clipPath', { id: cameraClipId });
    ONTOLOGY_LAYER_ORDER.forEach((layer) => {
      const geometry = layerGeometryFor(localState.activePane, layer);
      const spec = layerSpecs[layer];
      cameraClip.appendChild(svgEl('path', { d: geometry.rectPath(spec.u, spec.v, spec.w, spec.h) }));
    });
    defs.appendChild(cameraClip);
    const layerClipIds = new Map();
    const layerClipBaseId = `egd-ontology-v2-layer-clip-${String(card?.id || 'card').replace(/[^a-z0-9_-]/gi, '-')}`;
    ONTOLOGY_TIME_PANE_ORDER.forEach((phase) => {
      ONTOLOGY_LAYER_ORDER.forEach((layer) => {
        const clipId = `${layerClipBaseId}-${phase}-${layer}`;
        const clip = svgEl('clipPath', { id: clipId });
        clip.appendChild(svgEl('path', {
          d: layerGeometryFor(phase, layer).rectPath(
            layerSpecs[layer].u,
            layerSpecs[layer].v,
            layerSpecs[layer].w,
            layerSpecs[layer].h,
          ),
        }));
        defs.appendChild(clip);
        layerClipIds.set(`${phase}:${layer}`, clipId);
      });
    });
    svg.appendChild(defs);
    cameraGroup.setAttribute('clip-path', `url(#${cameraClipId})`);
    depthEdgeGroup.setAttribute('clip-path', `url(#${cameraClipId})`);
    const trailingCameraLayer = localState.activeLayer === 'virtual' ? 'physical' : 'virtual';
    const activeNodeClipId = layerClipIds.get(`${localState.activePane}:${localState.activeLayer}`);
    const trailingNodeClipId = layerClipIds.get(`${localState.activePane}:${trailingCameraLayer}`);
    activeNodeGroup.setAttribute('clip-path', `url(#${activeNodeClipId})`);
    activeNodeGroup.dataset.clipLayer = localState.activeLayer;
    coupledBehindNodeGroup.setAttribute('clip-path', `url(#${trailingNodeClipId})`);
    coupledBehindNodeGroup.dataset.clipLayer = trailingCameraLayer;
    cameraOverlayGroup.setAttribute('clip-path', `url(#${activeNodeClipId})`);
    cameraOverlayGroup.dataset.clipLayer = localState.activeLayer;
    frontLayerVeilGroup.appendChild(svgEl('path', {
      class: `egd-ontology-v2-layer-occlusion egd-ontology-v2-layer-occlusion-${localState.activeLayer}`,
      d: activeGeometry.rectPath(mainSpec.u, mainSpec.v, mainSpec.w, mainSpec.h),
      fill: localState.activeLayer === 'virtual'
        ? 'rgba(248, 246, 252, 0.48)'
        : 'rgba(244, 248, 250, 0.48)',
      data: { phase: localState.activePane, layer: localState.activeLayer },
    }));
    const rootExpanded = mainChildren.length > 0;
    const rootWidth = rootExpanded ? Math.min(0.56, mainSpec.w - 0.18) : Math.min(0.34, mainSpec.w - 0.22);
    const rootHeight = rootExpanded ? Math.min(0.30, mainSpec.h - 0.13) : Math.min(0.16, mainSpec.h - 0.20);
    const rootSpec = selected ? {
      u: mainSpec.u + (mainSpec.w - rootWidth) / 2,
      v: mainSpec.v + (rootExpanded ? 0.18 : 0.23),
      w: rootWidth,
      h: rootHeight,
    } : null;
    if (selected && rootSpec) {
      placements.set(selected.refId, { occurrence: selected, geometry: activeCameraGeometry, spec: rootSpec, kind: 'root', camera: true });
    }
    const parent = selected?.parentRef ? model.byRef.get(selected.parentRef) : null;
    const crossLayerContextRefIds = new Set([
      ...(parent && parent.layer !== localState.activeLayer ? [parent.refId] : []),
      ...directChildren.filter((child) => child.layer !== localState.activeLayer).map((child) => child.refId),
    ]);
    if (parent) {
      const labelScale = textScale / camera.zoom;
      const parentLabelWidth = Math.max(0.14, Math.min(0.30, model.labelFor(parent).length * 0.016 * labelScale));
      const tabSpec = { u: rootSpec.u + 0.025, v: rootSpec.v - 0.115, w: parentLabelWidth, h: 0.062 };
      const tab = svgEl('g', {
        class: 'egd-ontology-v2-breadcrumb',
        data: { refId: parent.refId },
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          selectOntologyOccurrence(localState, model, parent.refId);
          rerender();
        },
      });
      tab.appendChild(svgEl('path', {
        class: 'egd-ontology-v2-breadcrumb-path',
        d: activeCameraGeometry.rectPath(tabSpec.u, tabSpec.v, tabSpec.w, tabSpec.h),
        fill: 'rgba(248, 244, 236, 0.98)',
        stroke: 'rgba(116, 104, 91, 0.44)',
        'stroke-width': '1.4',
      }));
      drawOntologyText(tab, activeCameraGeometry, tabSpec.u + 0.025, tabSpec.v + tabSpec.h * 0.64, `← ${model.labelFor(parent)}`, {
        class: 'egd-ontology-v2-breadcrumb-label', anchor: 'start', fill: 'rgba(47, 55, 63, 0.82)', 'font-size': '10', 'font-weight': '850',
      });
      cameraOverlayGroup.appendChild(tab);
    }

    if (emptyPhase) {
      const marker = activeCameraGeometry.point(0.38, 0.34);
      const markerTail = activeCameraGeometry.point(0.415, 0.34);
      const emptyState = svgEl('g', {
        class: 'egd-ontology-v2-empty-state',
        data: { phase: localState.activePane, layer: localState.activeLayer },
        role: 'status',
        'aria-label': ONTOLOGY_SURFACE_COPY.emptyPhaseAria(ONTOLOGY_TIME_PANE_LABELS[localState.activePane]),
      });
      emptyState.appendChild(svgEl('circle', {
        class: 'egd-ontology-v2-empty-state-mark',
        cx: marker.x,
        cy: marker.y,
        r: 4,
        fill: localState.activeLayer === 'virtual' ? 'rgba(103, 67, 166, 0.56)' : 'rgba(63, 83, 68, 0.58)',
      }));
      emptyState.appendChild(svgEl('path', {
        class: 'egd-ontology-v2-empty-state-line',
        d: `M ${marker.x.toFixed(1)} ${marker.y.toFixed(1)} L ${markerTail.x.toFixed(1)} ${markerTail.y.toFixed(1)}`,
        fill: 'none',
        stroke: localState.activeLayer === 'virtual' ? 'rgba(103, 67, 166, 0.34)' : 'rgba(63, 83, 68, 0.36)',
        'stroke-width': '1.4',
      }));
      const emptyTitleV = 0.343;
      const emptyTitlePoint = activeCameraGeometry.point(0.43, emptyTitleV);
      const emptyBelowPoint = activeCameraGeometry.point(0.43, emptyTitleV + 0.01);
      const emptyPixelsPerV = Math.hypot(emptyBelowPoint.x - emptyTitlePoint.x, emptyBelowPoint.y - emptyTitlePoint.y) * screenScale / 0.01;
      const emptyHelpV = emptyTitleV + Math.max(0.043, 15 / Math.max(1, emptyPixelsPerV));
      drawOntologyText(emptyState, activeCameraGeometry, 0.43, emptyTitleV, ONTOLOGY_SURFACE_COPY.emptyPhaseTitle, {
        class: 'egd-ontology-v2-empty-state-title',
        anchor: 'start',
        fill: 'rgba(47, 55, 63, 0.68)',
        'font-size': '12',
        'font-weight': '850',
      });
      drawOntologyText(emptyState, activeCameraGeometry, 0.43, emptyHelpV, '상단 시간축에서 다른 시점을 선택할 수 있습니다', {
        class: 'egd-ontology-v2-empty-state-help',
        anchor: 'start',
        fill: 'rgba(76, 83, 90, 0.46)',
        'font-size': '9.5',
        'font-weight': '700',
      });
      cameraOverlayGroup.appendChild(emptyState);
    }

    const childSpecs = [];
    if (mainChildren.length) {
      const columns = mainChildren.length === 1 ? 1 : Math.min(3, mainChildren.length);
      const rows = Math.ceil(mainChildren.length / columns);
      const areaU = rootSpec.u + 0.05;
      const areaV = rootSpec.v + 0.09;
      const areaW = rootSpec.w - 0.10;
      const areaH = rootSpec.h - 0.13;
      const gapU = 0.025;
      const gapV = 0.025;
      const cellW = Math.min(mainChildren.length === 1 ? areaW * 0.54 : areaW, (areaW - gapU * (columns - 1)) / columns);
      const cellH = Math.min(0.10, (areaH - gapV * (rows - 1)) / rows);
      mainChildren.forEach((child, index) => {
        const row = Math.floor(index / columns);
        const column = index % columns;
        const usedW = columns * cellW + (columns - 1) * gapU;
        const spec = {
          u: areaU + (areaW - usedW) / 2 + column * (cellW + gapU),
          v: areaV + Math.max(0, (areaH - (rows * cellH + (rows - 1) * gapV)) / 2) + row * (cellH + gapV),
          w: cellW,
          h: cellH,
        };
        childSpecs.push({ occurrence: child, spec });
        placements.set(child.refId, { occurrence: child, geometry: activeCameraGeometry, spec, kind: 'child', camera: true });
      });
    }

    const overviewSpecs = [];
    ONTOLOGY_TIME_PANE_ORDER.forEach((phase) => {
      const active = phase === localState.activePane;
      const items = active
        ? ONTOLOGY_LAYER_ORDER.flatMap((layer) => model.planeRootsFor(phase, layer))
        : getOntologySideItems(model, phase, visibleRefs, selected);
      if (!active) sideInventories.set(phase, items);
      const layerIndexes = { virtual: 0, physical: 0 };
      const visibleItems = items.slice(0, active ? 12 : 5).filter((occurrence) => (
        !active || (occurrence.refId !== selected?.refId && !crossLayerContextRefIds.has(occurrence.refId))
      ));
      const layerCounts = {
        virtual: visibleItems.filter((occurrence) => occurrence.layer !== 'physical').length,
        physical: visibleItems.filter((occurrence) => occurrence.layer === 'physical').length,
      };
      visibleItems.forEach((occurrence) => {
        const layer = occurrence.layer === 'physical' ? 'physical' : 'virtual';
        const layerSpec = sideLayerSpecs[layer];
        const geometry = layerGeometryFor(phase, layer);
        const layerIndex = layerIndexes[layer]++;
        const count = Math.max(1, layerCounts[layer]);
        let spec;
        let placementGeometry = geometry;
        let cameraBound = false;
        if (active) {
          const focusOccupiesLayer = !!selected && selected.layer === layer;
          const columns = focusOccupiesLayer ? 1 : Math.min(3, count);
          const rows = Math.ceil(count / columns);
          const areaU = focusOccupiesLayer ? 0.66 : 0.13;
          const areaW = focusOccupiesLayer ? 0.25 : 0.74;
          const gapU = 0.035;
          const gapV = 0.035;
          const cellW = Math.min(0.24, (areaW - gapU * (columns - 1)) / columns);
          const cellH = Math.min(0.14, layerSpec.h * 0.26);
          const usedW = columns * cellW + gapU * (columns - 1);
          const usedH = rows * cellH + gapV * (rows - 1);
          const column = layerIndex % columns;
          const row = Math.floor(layerIndex / columns);
          spec = {
            u: areaU + (areaW - usedW) / 2 + column * (cellW + gapU),
            v: layerSpec.v + Math.max(0.06, (layerSpec.h - usedH) / 2) + row * (cellH + gapV),
            w: cellW,
            h: cellH,
          };
          placementGeometry = activeLayerCameraGeometries.get(layer);
          cameraBound = true;
        } else {
          const sideSafeArea = phase === 'past'
            ? { u: 0.50, w: 0.46 }
            : phase === 'future'
              ? { u: 0.04, w: 0.46 }
              : { u: 0.12, w: 0.76 };
          const topPadding = Math.min(0.11, layerSpec.h * 0.24);
          const availableHeight = Math.max(0.10, layerSpec.h - topPadding - 0.08);
          const cellH = Math.min(0.12, availableHeight / count * 0.78);
          const step = availableHeight / count;
          spec = {
            u: sideSafeArea.u,
            v: layerSpec.v + topPadding + layerIndex * step,
            w: sideSafeArea.w,
            h: cellH,
          };
          if (temporallyCoupledRefIds.has(occurrence.refId)) {
            placementGeometry = cameraGeometriesByCell.get(`${phase}:${layer}`);
            cameraBound = true;
          }
        }
        overviewSpecs.push({
          occurrence,
          geometry: placementGeometry,
          spec,
          phase,
          active,
          cameraBound,
          behind: active && layer !== localState.activeLayer,
        });
        placements.set(occurrence.refId, {
          occurrence,
          geometry: placementGeometry,
          spec,
          kind: active ? 'overview' : 'side',
          camera: cameraBound,
        });
      });
    });

    const centerOf = (placement) => {
      return placement.geometry.point(
        placement.spec.u + placement.spec.w / 2,
        placement.spec.v + placement.spec.h / 2,
      );
    };
    const anchorOf = (placement, anchor = 'center') => {
      const { spec, geometry } = placement;
      if (anchor === 'left') return geometry.point(spec.u, spec.v + spec.h / 2);
      if (anchor === 'right') return geometry.point(spec.u + spec.w, spec.v + spec.h / 2);
      if (anchor === 'top') return geometry.point(spec.u + spec.w / 2, spec.v);
      if (anchor === 'bottom') return geometry.point(spec.u + spec.w / 2, spec.v + spec.h);
      return centerOf(placement);
    };
    const planeUForScreenX = (geometry, v, screenX) => {
      const left = geometry.point(0, v);
      const right = geometry.point(1, v);
      const span = right.x - left.x;
      if (Math.abs(span) < 0.001) return 0.5;
      return Math.max(0, Math.min(1, (screenX - left.x) / span));
    };
    const timeBoundarySegmentFor = (sourcePhase, targetPhase, layer) => {
      const sourceIndex = ONTOLOGY_TIME_PANE_ORDER.indexOf(sourcePhase);
      const targetIndex = ONTOLOGY_TIME_PANE_ORDER.indexOf(targetPhase);
      if (sourceIndex < 0 || targetIndex < 0 || Math.abs(sourceIndex - targetIndex) !== 1) return null;
      const leftPhase = ONTOLOGY_TIME_PANE_ORDER[Math.min(sourceIndex, targetIndex)];
      const rightPhase = ONTOLOGY_TIME_PANE_ORDER[Math.max(sourceIndex, targetIndex)];
      const boundaryGeometry = layerGeometryFor(leftPhase, layer);
      if (!boundaryGeometry) return null;
      return {
        key: `${leftPhase}|${rightPhase}|${layer}`,
        top: boundaryGeometry.corners.tr,
        bottom: boundaryGeometry.corners.br,
      };
    };
    const pointOnTimeBoundaryAtY = (boundary, screenY) => {
      const spanY = boundary.bottom.y - boundary.top.y;
      const t = Math.abs(spanY) < 0.001
        ? 0.5
        : Math.max(0, Math.min(1, (screenY - boundary.top.y) / spanY));
      return {
        x: boundary.top.x + (boundary.bottom.x - boundary.top.x) * t,
        y: boundary.top.y + spanY * t,
      };
    };
    const routeViaTimeBoundary = (start, end, sourcePhase, targetPhase, layer) => {
      const boundary = timeBoundarySegmentFor(sourcePhase, targetPhase, layer);
      if (!boundary) return null;
      const entry = pointOnTimeBoundaryAtY(boundary, start.y);
      const exit = pointOnTimeBoundaryAtY(boundary, end.y);
      return {
        boundary,
        entry,
        exit,
        d: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${entry.x.toFixed(1)} ${entry.y.toFixed(1)} L ${exit.x.toFixed(1)} ${exit.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
      };
    };
    const edgeKeys = new Set();
    const drawEdge = (sourceRef, targetRef, relation) => {
      const source = placements.get(sourceRef);
      const target = placements.get(targetRef);
      if (!source || !target) return;
      const key = `${sourceRef}|${relation}|${targetRef}`;
      if (edgeKeys.has(key)) return;
      edgeKeys.add(key);
      const sourceOccurrence = source.occurrence;
      const targetOccurrence = target.occurrence;
      const temporal = sourceOccurrence.timeSlice !== targetOccurrence.timeSlice;
      const crossLayer = sourceOccurrence.layer !== targetOccurrence.layer;
      let kind = 'reference';
      let sourceAnchor = 'right';
      let targetAnchor = 'left';
      let start;
      let end;
      let d;
      let temporalBoundaryRoute = null;
      let forward = true;
      if (temporal) {
        kind = 'temporal';
        const sourceIndex = ONTOLOGY_TIME_PANE_ORDER.indexOf(sourceOccurrence.timeSlice);
        const targetIndex = ONTOLOGY_TIME_PANE_ORDER.indexOf(targetOccurrence.timeSlice);
        forward = targetIndex >= sourceIndex;
        sourceAnchor = forward ? 'right' : 'left';
        targetAnchor = forward ? 'left' : 'right';
        start = anchorOf(source, sourceAnchor);
        end = anchorOf(target, targetAnchor);
        const boundaryLayer = sourceOccurrence.layer === targetOccurrence.layer
          ? sourceOccurrence.layer
          : localState.activeLayer;
        temporalBoundaryRoute = routeViaTimeBoundary(
          start,
          end,
          sourceOccurrence.timeSlice,
          targetOccurrence.timeSlice,
          boundaryLayer,
        );
        if (temporalBoundaryRoute) {
          d = temporalBoundaryRoute.d;
        } else {
          const busX = (start.x + end.x) / 2;
          d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${busX.toFixed(1)} ${start.y.toFixed(1)} L ${busX.toFixed(1)} ${end.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        }
      } else if (crossLayer) {
        kind = 'layer';
        const depthCoordinates = source.depthCoordinates || target.depthCoordinates;
        sourceAnchor = 'depth';
        targetAnchor = 'depth';
        const sourceDepthCoordinate = depthCoordinates?.[sourceRef];
        const targetDepthCoordinate = depthCoordinates?.[targetRef];
        start = sourceDepthCoordinate
          ? source.geometry.point(sourceDepthCoordinate.u, sourceDepthCoordinate.v)
          : centerOf(source);
        end = targetDepthCoordinate
          ? target.geometry.point(targetDepthCoordinate.u, targetDepthCoordinate.v)
          : centerOf(target);
        const sharedX = sourceOccurrence.layer === localState.activeLayer
          ? start.x
          : targetOccurrence.layer === localState.activeLayer
            ? end.x
            : (start.x + end.x) / 2;
        start = { x: sharedX, y: start.y };
        end = { x: sharedX, y: end.y };
        d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      } else {
        const sourceCenter = centerOf(source);
        const targetCenter = centerOf(target);
        forward = targetCenter.x >= sourceCenter.x;
        sourceAnchor = forward ? 'right' : 'left';
        targetAnchor = forward ? 'left' : 'right';
        start = anchorOf(source, sourceAnchor);
        end = anchorOf(target, targetAnchor);
        const busX = (start.x + end.x) / 2;
        d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${busX.toFixed(1)} ${start.y.toFixed(1)} L ${busX.toFixed(1)} ${end.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      }
      const edgeStroke = kind === 'temporal'
        ? 'rgba(111, 90, 154, 0.46)'
        : kind === 'layer'
          ? 'rgba(63, 83, 68, 0.48)'
          : 'rgba(82, 89, 98, 0.26)';
      let temporalPaneClipId = null;
      if (kind === 'temporal') {
        temporalPaneClipId = `${layerClipBaseId}-temporal-${edgeKeys.size}`;
        const temporalPaneClip = svgEl('clipPath', { id: temporalPaneClipId });
        [sourceOccurrence, targetOccurrence].forEach((occurrence) => {
          const clipGeometry = layerGeometryFor(occurrence.timeSlice, occurrence.layer);
          const clipSpec = layerSpecs[occurrence.layer];
          temporalPaneClip.appendChild(svgEl('path', {
            d: clipGeometry.rectPath(clipSpec.u, clipSpec.v, clipSpec.w, clipSpec.h),
          }));
        });
        defs.appendChild(temporalPaneClip);
      }
      const targetEdgeGroup = kind === 'layer' ? depthEdgeGroup : edgeGroup;
      targetEdgeGroup.appendChild(svgEl('path', {
        class: `egd-ontology-v2-edge egd-ontology-v2-edge-${kind}`,
        d,
        'clip-path': temporalPaneClipId ? `url(#${temporalPaneClipId})` : null,
        fill: 'none',
        stroke: edgeStroke,
        'stroke-width': kind === 'temporal' ? '1.55' : kind === 'layer' ? '1.7' : '1.1',
        'stroke-dasharray': kind === 'layer' ? '6 5' : null,
        data: {
          sourceRef,
          targetRef,
          sourceAnchor,
          targetAnchor,
          relation,
          temporalBoundaryKey: temporalBoundaryRoute?.boundary.key || '',
          temporalBoundaryAligned: temporalBoundaryRoute ? 'true' : 'false',
          paneClipped: temporalPaneClipId ? 'true' : 'false',
          depthDx: kind === 'layer' ? (end.x - start.x).toFixed(2) : '',
          depthDy: kind === 'layer' ? (end.y - start.y).toFixed(2) : '',
        },
      }));
      if (kind !== 'layer') {
        edgeGroup.appendChild(svgEl('polygon', {
          class: 'egd-ontology-v2-edge-arrow',
          points: `${end.x},${end.y} ${end.x - (forward ? 6 : -6)},${end.y - 3} ${end.x - (forward ? 6 : -6)},${end.y + 3}`,
          'clip-path': temporalPaneClipId ? `url(#${temporalPaneClipId})` : null,
          fill: edgeStroke,
        }));
      }
    };
    model.referenceEdges.forEach((edge) => {
      const source = model.byRef.get(edge.sourceRef);
      const target = model.byRef.get(edge.targetRef);
      const nestedOnOnePlane = source && target
        && source.timeSlice === target.timeSlice
        && source.layer === target.layer
        && (source.parentRef === target.refId || target.parentRef === source.refId);
      if (!nestedOnOnePlane) drawEdge(edge.sourceRef, edge.targetRef, edge.relation);
    });

    const contextualRefs = [];
    if (parent && parent.layer !== localState.activeLayer) contextualRefs.push({ occurrence: parent, role: 'parent' });
    directChildren.filter((child) => child.layer !== localState.activeLayer).forEach((child) => contextualRefs.push({ occurrence: child, role: 'child' }));
    const visibleContextualRefs = contextualRefs.slice(0, 5);
    visibleContextualRefs.forEach(({ occurrence, role }, index) => {
      if (placements.has(occurrence.refId)) return;
      const contextSpec = layerSpecs[occurrence.layer];
      if (!contextSpec) return;
      const mainPlacement = placements.get(selected?.refId);
      if (!mainPlacement) return;
      const w = Math.min(0.16, mainPlacement.spec.w * 0.38);
      const h = Math.min(0.16, Math.max(0.13, mainPlacement.spec.h * 0.58));
      const slot = (index + 1) / (visibleContextualRefs.length + 1);
      const contextIsBelow = occurrence.layer === 'physical';
      const contextCenterV = mainPlacement.spec.v + mainPlacement.spec.h * 0.58 + (contextIsBelow ? 0.025 : -0.025);
      const trailingAnchorV = contextCenterV + (contextIsBelow ? -h / 2 : h / 2);
      const activeDepthCoordinate = {
        u: mainPlacement.spec.u + mainPlacement.spec.w * slot,
        v: contextIsBelow ? mainPlacement.spec.v + mainPlacement.spec.h : mainPlacement.spec.v,
      };
      const activeDepthPoint = mainPlacement.geometry.point(activeDepthCoordinate.u, activeDepthCoordinate.v);
      const contextGeometry = activeLayerCameraGeometries.get(occurrence.layer);
      const trailingAnchorU = Math.max(
        w / 2,
        Math.min(1 - w / 2, planeUForScreenX(contextGeometry, trailingAnchorV, activeDepthPoint.x)),
      );
      const spec = {
        u: trailingAnchorU - w / 2,
        v: contextCenterV - h / 2,
        w,
        h,
      };
      const trailingDepthCoordinate = {
        u: spec.u + spec.w / 2,
        v: trailingAnchorV,
      };
      drawOntologyOccurrenceBox(coupledBehindNodeGroup, model, contextGeometry, spec, occurrence, {
        context: true,
        contextRole: role,
        behind: true,
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          selectOntologyOccurrence(localState, model, occurrence.refId);
          rerender();
        },
      });
      const contextPlacement = {
        occurrence,
        geometry: contextGeometry,
        spec,
        camera: true,
        kind: 'context',
        depthCoordinates: {
          [selected.refId]: activeDepthCoordinate,
          [occurrence.refId]: trailingDepthCoordinate,
        },
      };
      placements.set(occurrence.refId, contextPlacement);
      if (selected) {
        const explicitEdge = model.referenceEdges.find((edge) => (
          (edge.sourceRef === selected.refId && edge.targetRef === occurrence.refId)
          || (edge.sourceRef === occurrence.refId && edge.targetRef === selected.refId)
        ));
        const sourceRef = explicitEdge?.sourceRef || (role === 'parent' ? occurrence.refId : selected.refId);
        const targetRef = explicitEdge?.targetRef || (role === 'parent' ? selected.refId : occurrence.refId);
        drawEdge(sourceRef, targetRef, explicitEdge?.relation || occurrence.relation || 'contains');
      }
    });

    ONTOLOGY_TIME_PANE_ORDER.filter((phase) => phase !== localState.activePane).forEach((phase) => {
      const items = sideInventories.get(phase) || [];
      if (items.length <= 5) return;
      const fromPlacement = placements.get(selected?.refId);
      if (!fromPlacement) return;
      const forward = ONTOLOGY_TIME_PANE_ORDER.indexOf(phase) > ONTOLOGY_TIME_PANE_ORDER.indexOf(localState.activePane);
      const from = anchorOf(fromPlacement, forward ? 'right' : 'left');
      const sideGeometry = layerGeometryFor(phase, localState.activeLayer);
      const to = sideGeometry.point(phase === 'past' ? 0.96 : 0.04, 0.52);
      const boundaryRoute = routeViaTimeBoundary(
        from,
        to,
        localState.activePane,
        phase,
        localState.activeLayer,
      );
      const busX = (from.x + to.x) / 2;
      const d = boundaryRoute?.d
        || `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} L ${busX.toFixed(1)} ${from.y.toFixed(1)} L ${busX.toFixed(1)} ${to.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
      edgeGroup.appendChild(svgEl('path', {
        class: 'egd-ontology-v2-edge egd-ontology-v2-edge-bundle', d,
        fill: 'none', stroke: 'rgba(111, 90, 154, 0.38)', 'stroke-width': '1.7',
        data: {
          temporalBoundaryKey: boundaryRoute?.boundary.key || '',
          temporalBoundaryAligned: boundaryRoute ? 'true' : 'false',
        },
      }));
      const labelPoint = boundaryRoute
        ? {
          x: (boundaryRoute.entry.x + boundaryRoute.exit.x) / 2,
          y: (boundaryRoute.entry.y + boundaryRoute.exit.y) / 2 - 8,
        }
        : { x: busX, y: (from.y + to.y) / 2 - 8 };
      edgeGroup.appendChild(svgEl('rect', {
        class: 'egd-ontology-v2-bundle-label-bg', x: labelPoint.x - 18, y: labelPoint.y - 13, width: 36, height: 22, rx: 7,
        fill: 'rgba(255, 255, 255, 0.94)', stroke: 'rgba(111, 90, 154, 0.46)', 'stroke-width': '1',
      }));
      edgeGroup.appendChild(svgEl('text', {
        class: 'egd-ontology-v2-bundle-label', x: labelPoint.x, y: labelPoint.y + 3, 'text-anchor': 'middle',
        fill: 'rgba(89, 69, 132, 0.94)', 'font-size': '10', 'font-weight': '900',
      }, `+${items.length - 5}`));
    });

    if (selected && rootSpec) drawOntologyOccurrenceBox(activeNodeGroup, model, activeCameraGeometry, rootSpec, selected, {
      root: true,
      expanded: mainChildren.length > 0,
      labelScale: textScale / camera.zoom,
    });
    childSpecs.forEach(({ occurrence, spec }) => {
      drawOntologyOccurrenceBox(activeNodeGroup, model, activeCameraGeometry, spec, occurrence, {
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          selectOntologyOccurrence(localState, model, occurrence.refId);
          rerender();
        },
      });
    });
    overviewSpecs.forEach(({ occurrence, geometry, spec, phase, active, cameraBound, behind }) => {
      const targetGroup = active
        ? (behind ? coupledBehindNodeGroup : activeNodeGroup)
        : fixedNodeGroup;
      const renderedBox = drawOntologyOccurrenceBox(targetGroup, model, geometry, spec, occurrence, {
        side: !active,
        overview: active,
        behind: behind || (!active && occurrence.layer !== localState.activeLayer),
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (!active) activateOntologyPane(localState, model, phase, occurrence.conceptId);
          selectOntologyOccurrence(localState, model, occurrence.refId);
          rerender();
        },
      });
      if (!active) {
        const clipId = layerClipIds.get(`${phase}:${occurrence.layer}`);
        if (clipId) renderedBox.setAttribute('clip-path', `url(#${clipId})`);
        renderedBox.dataset.clipLayer = occurrence.layer;
        if (cameraBound) renderedBox.dataset.cameraCoupled = 'temporal';
      }
    });

    const arrowY = 62;
    const paneCenters = ONTOLOGY_TIME_PANE_ORDER.map((phase) => {
      const geometry = geometries.get(phase);
      return { phase, point: geometry.point(0.5, 0) };
    }).sort((a, b) => a.point.x - b.point.x);
    for (let index = 0; index < paneCenters.length - 1; index += 1) {
      const from = paneCenters[index].point;
      const to = paneCenters[index + 1].point;
      overlayGroup.appendChild(svgEl('path', {
        class: 'egd-ontology-v2-time-axis-arrow',
        d: `M ${from.x + 24} ${arrowY} L ${to.x - 24} ${arrowY}`,
        fill: 'none', stroke: 'rgba(111, 90, 154, 0.30)', 'stroke-width': '1.5', 'stroke-dasharray': '7 6',
      }));
      overlayGroup.appendChild(svgEl('polygon', {
        class: 'egd-ontology-v2-time-axis-arrow-head',
        points: `${to.x - 24},${arrowY} ${to.x - 34},${arrowY - 5} ${to.x - 34},${arrowY + 5}`,
        fill: 'rgba(111, 90, 154, 0.66)',
      }));
    }

    cameraGroup.appendChild(coupledBehindNodeGroup);
    cameraGroup.appendChild(frontLayerVeilGroup);
    cameraGroup.appendChild(activeNodeGroup);
    cameraGroup.appendChild(cameraOverlayGroup);
    svg.appendChild(surfaceGroup);
    svg.appendChild(edgeGroup);
    svg.appendChild(cameraGroup);
    svg.appendChild(depthEdgeGroup);
    svg.appendChild(fixedNodeGroup);
    svg.appendChild(overlayGroup);
    // Interaction controls stay above visual occlusion and shading layers.
    svg.appendChild(layerControlGroup);
    svg.appendChild(timeAxisGroup);
    stage.appendChild(svg);
    stage.appendChild(el('div', {
      class: 'egd-ontology-stage-hint',
      'aria-hidden': 'true',
    }, '드래그 이동  ·  휠 스크롤  ·  ⌘ + 휠 확대'));

    const minimap = el('div', {
      class: 'egd-ontology-minimap egd-ontology-v2-minimap',
      data: {
        activePane: localState.activePane,
        activeStratum: localState.activeLayer,
        zoom: camera.zoom.toFixed(2),
      },
      role: 'navigation',
      'aria-label': ONTOLOGY_SURFACE_COPY.minimapAria(ONTOLOGY_TIME_PANE_LABELS[localState.activePane]),
    });
    const miniCorners = ONTOLOGY_LAYER_ORDER.flatMap((layer) => (
      Object.values(layerGeometryFor(localState.activePane, layer).corners)
    ));
    const miniMinX = Math.min(...miniCorners.map((point) => point.x));
    const miniMaxX = Math.max(...miniCorners.map((point) => point.x));
    const miniMinY = Math.min(...miniCorners.map((point) => point.y));
    const miniMaxY = Math.max(...miniCorners.map((point) => point.y));
    const miniPadX = Math.max(8, (miniMaxX - miniMinX) * 0.018);
    const miniPadY = Math.max(6, (miniMaxY - miniMinY) * 0.025);
    const miniViewWidth = miniMaxX - miniMinX + miniPadX * 2;
    const miniViewHeight = miniMaxY - miniMinY + miniPadY * 2;
    const miniSvg = svgEl('svg', {
      class: 'egd-ontology-minimap-map',
      viewBox: `${(miniMinX - miniPadX).toFixed(1)} ${(miniMinY - miniPadY).toFixed(1)} ${(miniMaxX - miniMinX + miniPadX * 2).toFixed(1)} ${(miniMaxY - miniMinY + miniPadY * 2).toFixed(1)}`,
      preserveAspectRatio: 'none',
      data: { scope: 'active-pane', phase: localState.activePane },
    });
    layerRenderOrder.forEach((layer) => {
      const miniGeometry = layerGeometryFor(localState.activePane, layer);
      const spec = layerSpecs[layer];
      const activateMiniRegion = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setOntologyLayer(localState, layer);
        rerender();
      };
      miniSvg.appendChild(svgEl('path', {
        class: `egd-ontology-minimap-layer-pane egd-ontology-minimap-time-active${layer === localState.activeLayer ? ' egd-ontology-minimap-layer-pane-active' : ''}`,
        d: miniGeometry.rectPath(spec.u, spec.v, spec.w, spec.h),
        fill: layer === 'virtual' ? '#7E57C2' : '#49634F',
        data: { phase: localState.activePane, layer },
        tabindex: '0',
        role: 'button',
        'aria-label': `${ONTOLOGY_TIME_PANE_LABELS[localState.activePane]} ${layer === 'virtual' ? '가상' : '물리'} 층으로 이동`,
        onclick: activateMiniRegion,
        onkeydown: (ev) => {
          if (ev?.isComposing || ev?.keyCode === 229) return;
          if (ev.key === 'Enter' || ev.key === ' ') activateMiniRegion(ev);
        },
      }));
    });
    const minimapRefs = new Set();
    placements.forEach((placement, refId) => {
      if (placement.occurrence.timeSlice !== localState.activePane) return;
      if (minimapRefs.has(refId)) return;
      minimapRefs.add(refId);
      const occurrence = placement.occurrence;
      const geometry = layerGeometryFor(occurrence.timeSlice, occurrence.layer);
      const point = geometry.point(
        placement.spec.u + placement.spec.w / 2,
        placement.spec.v + placement.spec.h / 2,
      );
      const isSelected = refId === selected?.refId;
      const markerSize = isSelected ? 5 : 3.5;
      miniSvg.appendChild(svgEl('ellipse', {
        class: `egd-ontology-minimap-node${isSelected ? ' egd-ontology-minimap-node-selected' : ''}`,
        cx: point.x,
        cy: point.y,
        rx: markerSize * miniViewWidth / 168,
        ry: markerSize * miniViewHeight / 110,
        fill: occurrence.layer === 'virtual' ? '#6F469F' : '#3F5344',
        stroke: 'rgba(255, 255, 255, 0.94)',
        'stroke-width': isSelected ? '4' : '2.5',
        data: { refId, phase: occurrence.timeSlice, layer: occurrence.layer },
        role: 'button',
        tabindex: '0',
        'aria-label': `${model.labelFor(occurrence)} 개념으로 이동`,
        onclick: (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          selectOntologyOccurrence(localState, model, refId);
          rerender();
        },
        onkeydown: (ev) => {
          if (ev?.isComposing || ev?.keyCode === 229) return;
          if (ev.key !== 'Enter' && ev.key !== ' ') return;
          ev.preventDefault();
          ev.stopPropagation();
          selectOntologyOccurrence(localState, model, refId);
          rerender();
        },
      }));
    });
    miniSvg.appendChild(svgEl('path', {
      class: 'egd-ontology-minimap-viewport-halo',
      d: activeGeometry.rectPath(
        activeCameraGeometry.viewportSpec.u,
        activeCameraGeometry.viewportSpec.v,
        activeCameraGeometry.viewportSpec.w,
        activeCameraGeometry.viewportSpec.h,
      ),
      fill: 'none', stroke: 'rgba(255, 255, 255, 0.92)', 'stroke-width': '4.2',
    }));
    miniSvg.appendChild(svgEl('path', {
      class: 'egd-ontology-minimap-viewport',
      d: activeGeometry.rectPath(
        activeCameraGeometry.viewportSpec.u,
        activeCameraGeometry.viewportSpec.v,
        activeCameraGeometry.viewportSpec.w,
        activeCameraGeometry.viewportSpec.h,
      ),
      fill: 'none',
      stroke: localState.activeLayer === 'virtual' ? 'rgba(103, 67, 166, 0.96)' : 'rgba(63, 83, 68, 0.96)',
      'stroke-width': '2.2',
      'stroke-dasharray': '5 3',
    }));
    const minimapSummaryId = `${String(card?.id || 'ontology')}-minimap-summary`;
    minimap.setAttribute('aria-describedby', minimapSummaryId);
    minimap.appendChild(miniSvg);
    minimap.appendChild(el('div', {
      id: minimapSummaryId,
      class: 'egd-ontology-minimap-context',
    },
      el('span', { class: 'egd-ontology-minimap-context-title', title: selected ? `${model.labelFor(selected)} 주변` : '선택된 개념 없음' },
        selected ? `${model.labelFor(selected)} 주변` : '선택된 개념 없음'),
      el('span', { class: 'egd-ontology-minimap-context-coordinate' },
        `${ONTOLOGY_TIME_PANE_LABELS[localState.activePane]} · ${localState.activeLayer === 'virtual' ? '가상' : '물리'}`,
      ),
    ));
    minimap.appendChild(el('div', {
      class: 'egd-ontology-minimap-legend',
      'aria-hidden': 'true',
    },
      el('span', { class: 'egd-ontology-minimap-legend-item' },
        el('i', { class: 'egd-ontology-minimap-legend-swatch egd-ontology-minimap-legend-swatch-virtual' }), '가상'),
      el('span', { class: 'egd-ontology-minimap-legend-item' },
        el('i', { class: 'egd-ontology-minimap-legend-swatch egd-ontology-minimap-legend-swatch-physical' }), '물리'),
      el('span', { class: 'egd-ontology-minimap-legend-item' },
        el('i', { class: 'egd-ontology-minimap-legend-swatch egd-ontology-minimap-legend-swatch-selected' }), '선택'),
      el('span', { class: 'egd-ontology-minimap-legend-item' },
        el('i', { class: 'egd-ontology-minimap-legend-swatch egd-ontology-minimap-legend-swatch-viewport' }), '화면'),
    ));
    stage.appendChild(minimap);
    const tools = el('div', { class: 'egd-ontology-stage-mini-tools' },
      el('button', { type: 'button', class: 'egd-ontology-stage-mini-tool egd-ontology-stage-mini-tool-zoom-in', title: '확대', 'aria-label': '확대', onclick: (ev) => {
        ev.stopPropagation(); adjustOntologyCameraZoom(camera, 1); rerender();
      } }, '+'),
      el('button', { type: 'button', class: 'egd-ontology-stage-mini-tool egd-ontology-stage-mini-tool-reset', title: '맞춤', 'aria-label': '맞춤', onclick: (ev) => {
        ev.stopPropagation(); resetOntologyCamera(camera, localState); rerender();
      } }, '⌂'),
      el('button', { type: 'button', class: 'egd-ontology-stage-mini-tool egd-ontology-stage-mini-tool-zoom-out', title: '축소', 'aria-label': '축소', onclick: (ev) => {
        ev.stopPropagation(); adjustOntologyCameraZoom(camera, -1); rerender();
      } }, '−'),
    );
    stage.appendChild(tools);
    stage.appendChild(el('div', { class: 'egd-ontology-stage-zoom-label' }, `${Math.round(camera.zoom * 100)}%`));
    const viewGraph = graph?.windowLog === true ? windowLogScopeGraph(graph, localState.scopeView) : graph;
    const agentRows = agentRecordRows(viewGraph);
    if (agentRows.length) {
      stage.appendChild(el('div', { class: 'egd-ontology-agent-records', role: 'list', 'aria-label': AGENT_RECORD_TEXT.title, data: { testid: 'ontology-agent-records' },
        style: { position: 'absolute', left: '18px', bottom: '172px', maxWidth: '40%', maxHeight: '30%', overflow: 'auto', zIndex: '6' } }, // Main 03:42: above the minimap (bottom 52 + 110) and the zoom label, not over them
        el('strong', {}, AGENT_RECORD_TEXT.title),
        ...agentRows.map((row) => el('div', { class: row.superseded ? 'egd-ontology-agent-record egd-ontology-agent-record-superseded' : 'egd-ontology-agent-record', role: 'listitem', data: row.superseded ? { recordId: row.id, conflict: 'superseded' } : { recordId: row.id }, title: row.text, ...(row.superseded ? { tabindex: '0' } : {}) },
          el('span', { class: 'egd-ontology-agent-record-tag' }, row.tag), ' ', el('span', {}, row.title)))));
    }
    if (graph?.windowLog === true) appendWindowLog(stage, viewGraph, model, localState, rerender, graph);
    if (localState.lintMark) markLintEnds(stage, model, localState); // round o LINTGO: only after a lint link set it
    if (localState.logLinkMark && typeof logLinkMarkDraw === 'function') logLinkMarkDraw(stage, model, localState); // lane CONFLICT2: only after a log row link set it
    if (typeof ontoSinceDraw === 'function') ontoSinceDraw(stage, graph, model); // lane ONTONEW (EGDESK_ONTOLOGY_SINCE, default off): reads only unless the flag and the look are on
    // Lane ONTOLINK: nothing here runs unless a receipt link set recordFocus (flag EGDESK_MEMBRAIN_AUTO)
    if (localState.recordFocus) {
      const focus = localState.recordFocus;
      appendRecordFocus(stage, localState);
      try {
        // every drawing of the item (the main box and its copies at the side) carries the mark
        if (focus.found && focus.refId) for (const node of Array.from(stage.querySelectorAll('.egd-ontology-v2-box')).filter((item) => item.dataset?.refId === focus.refId)) markRecordItem(stage, node, focus);
        if (focus.changeId) markRecordItem(stage, Array.from(stage.querySelectorAll('.egd-ontology-window-log-row')).find((node) => node.dataset?.changeId === focus.changeId), focus);
      } catch { /* marking is display only */ }
    }
  }

  // Round o (ONTOLINT, flag EGDESK_ONTOLOGY_LINT; the bridge puts graph.lint on the graph only while it is on): open structure findings listed in the log like its entries.
  // Words: awaiting approval; the only new words of this feature are in this one constant (one short word per finding kind).
  const ONTOLOGY_LINT_TEXT = Object.freeze({ kinds: Object.freeze({ missing_ref: '없는 참조', orphan: '이어지지 않음', shared_name: '이름 겹침', self_relation: '자기 연결', duplicate_relation: '중복 연결', parent_cycle: '순환' }) });
  // Open findings as log rows: { id, kindLabel, text }. A graph without lint (flag off) gives none.
  function ontologyLintRows(graph) {
    if (!Array.isArray(graph?.lint)) return [];
    const labels = new Map((graph.nodes || []).map((node) => [node.id, node.label || node.id]));
    const name = (id) => labels.get(id) ?? String(id);
    return graph.lint.filter((item) => item && typeof item.id === 'string' && typeof item.kind === 'string' && Object.prototype.hasOwnProperty.call(ONTOLOGY_LINT_TEXT.kinds, item.kind)).map((item) => ({
      id: item.id, kind: item.kind, kindLabel: ONTOLOGY_LINT_TEXT.kinds[item.kind],
      text: [name(item.subject), ...(Array.isArray(item.refs) ? item.refs.filter((ref) => ref !== item.subject).map(name) : [])].join(' · '),
      subject: item.subject, subjectName: name(item.subject), subjectIsConcept: labels.has(item.subject),
      ends: [item.subject, ...(Array.isArray(item.refs) ? item.refs : [])].filter((id) => labels.has(id)),
    }));
  }
  // Round o (LINTGO, same flag): a finding about a concept that exists (and has a place in the window) opens that concept inside this window, through the window's own selection (explicit navigation here;
  // the Desk camera and the cards stay). Shared-name and duplicate-relation findings mark both ends for the record-mark moment. No new words.
  function lintGoOccurrence(model, localState, conceptId) {
    const wanted = (model.occurrences || []).filter((occurrence) => occurrence.conceptId === conceptId);
    return wanted.find((occurrence) => occurrence.timeSlice === localState.activePane) || wanted.find((occurrence) => occurrence.timeSlice === 'present') || wanted[0] || null;
  }
  function lintGoSelect(model, localState, item, rerender) {
    const target = lintGoOccurrence(model, localState, item.subject);
    if (!target) return false;
    selectOntologyOccurrence(localState, model, target.refId);
    const both = (item.kind === 'shared_name' || item.kind === 'duplicate_relation');
    let flashMs = 1600;
    try { const ms = recordLinks?.flashMs?.(); if (Number.isFinite(ms)) flashMs = ms; } catch { /* the default moment */ }
    localState.lintMark = both ? { conceptIds: new Set(item.ends), flashUntil: Date.now() + flashMs, markTimer: false } : null;
    rerender();
    return true;
  }
  function markLintEnds(stage, model, localState) {
    const mark = localState.lintMark;
    if (!mark) return;
    if (!(Date.now() < mark.flashUntil)) { localState.lintMark = null; return; }
    try {
      for (const node of Array.from(stage.querySelectorAll('.egd-ontology-v2-box'))) {
        const occurrence = model.byRef.get(node.dataset?.refId);
        if (occurrence && mark.conceptIds.has(occurrence.conceptId)) markRecordItem(stage, node, mark);
      }
    } catch { /* marking is display only */ }
  }
  // Round l (L109): the small log panel (bottom right): the concept's discussed places, the toggle, and, opened, the newest changes with the newest one's revert.
  function appendWindowLog(stage, graph, model, localState, rerender, fullGraph = graph) {
    const S = windowLogSharedCopy();
    const T = S ? { ...ONTOLOGY_WINDOW_LOG_TEXT, reverted: S.reverted, revert: S.revert, reverting: S.reverting } : ONTOLOGY_WINDOW_LOG_TEXT;
    const rows = windowLogRows(graph);
    const selected = model.byRef.get(localState.selectedRefId || localState.selectedId);
    const snapshotDoc = selected ? (graph.snapshots || []).find((item) => item.snapshotId === selected.snapshotId) : null;
    const discussed = selected ? windowLogDiscussed(graph, [selected.conceptId, snapshotDoc?.id]) : [];
    const planLine = windowLogPlanTime(snapshotDoc);
    const facts = selected ? windowLogFacts(graph, selected.conceptId) : [];
    const conflictFresh = conflictVisFresh(localState, fullGraph);
    const agents = windowLogScopeAgents(fullGraph);
    const lintRows = ontologyLintRows(fullGraph);
    if (!rows.length && !discussed.length && !planLine && !facts.length && !agents.length && !lintRows.length) return;
    // Lane ONTOLINK: the record a receipt asked for is shown in the list without a press (the toggle still closes it); without such a record the list is as before
    const focusRecord = localState.recordFocus || null;
    const logForced = Boolean(focusRecord?.changeId && focusRecord.logClosed !== true && localState.logOpen !== true && rows.some((row) => row.changeId === focusRecord.changeId));
    const logShown = localState.logOpen === true || logForced;
    const linkText = recordLinkText();
    const panel = el('div', { class: 'egd-ontology-window-log', data: { testid: 'ontology-window-log' },
      style: { position: 'absolute', right: '18px', bottom: '48px', maxWidth: '46%', maxHeight: 'calc(100% - 110px)', overflow: 'auto', zIndex: '6', display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-end' } });
    if (agents.length) {
      const view = typeof localState.scopeView === 'string' ? localState.scopeView : 'all';
      const options = [{ value: 'all', text: T.scopeAll }, { value: 'common', text: T.scopeCommon }, ...agents.map((agent) => ({ value: `agent:${agent.key}`, text: agent.label }))];
      panel.appendChild(el('div', { class: 'egd-ontology-window-log-scope', role: 'group', 'aria-label': T.scopeTitle, data: { testid: 'ontology-scope-view' } },
        ...options.map((option) => el('button', { type: 'button', class: 'egd-ontology-window-log-scope-option', data: { scope: option.value }, 'aria-pressed': view === option.value ? 'true' : 'false',
          onclick: (ev) => { ev.stopPropagation(); localState.scopeView = option.value; rerender(); } }, option.text))));
    }
    if (planLine) panel.appendChild(el('div', { class: 'egd-ontology-window-log-plantime', data: { testid: 'ontology-plan-time' } }, planLine));
    if (facts.length) {
      panel.appendChild(el('div', { class: 'egd-ontology-window-log-facts', role: 'list', 'aria-label': T.factsTitle, data: { testid: 'ontology-facts' } },
        el('strong', {}, T.factsTitle),
        ...(() => {
          const rowFor = (fact) => {
            const row = el('div', { role: 'listitem', class: 'egd-ontology-window-log-fact', title: fact.value }, fact.text);
            if (typeof logLinkFactRow === 'function') logLinkFactRow(row, fact, graph);
            const asOf = factAsOfNode(fact, linkText);
            if (asOf) row.appendChild(asOf);
            return row;
          };
          const shown = facts.slice(0, 5);
          if (!shown.some((fact) => fact.supersededBy || fact.contradicts)) return shown.map(rowFor);
          return conflictVisRows(shown, conflictFresh, rowFor);
        })()));
    conflictVisTimer(stage, localState);
    }
    if (discussed.length) {
      panel.appendChild(el('div', { class: 'egd-ontology-window-log-discussed', role: 'list', 'aria-label': T.discussedTitle, data: { testid: 'ontology-discussed-places' } },
        el('strong', {}, T.discussedTitle),
        ...discussed.slice(0, 5).map((item) => el('div', { role: 'listitem', class: 'egd-ontology-window-log-place' }, item.text))));
    }
    if (rows.length || lintRows.length) {
      panel.appendChild(el('button', { type: 'button', class: 'egd-ontology-window-log-toggle', data: { testid: 'ontology-log-toggle' }, 'aria-expanded': logShown ? 'true' : 'false',
        onclick: (ev) => { ev.stopPropagation(); if (logForced) { focusRecord.logClosed = true; localState.logOpen = false; } else localState.logOpen = localState.logOpen !== true; rerender(); } }, `${T.title} · ${T.toggle(rows.length + lintRows.length)}`));
    }
    if (logShown && (rows.length || lintRows.length)) {
      const list = el('div', { class: 'egd-ontology-window-log-list', role: 'list', 'aria-label': T.title, data: { testid: 'ontology-log-list' } });
      for (const row of rows) {
        const line = el('div', { role: 'listitem', class: `egd-ontology-window-log-row${row.reverted ? ' egd-ontology-window-log-row-reverted' : ''}`, data: { changeId: row.changeId, kind: row.kind }, title: row.snippet },
          el('strong', {}, row.kindLabel), ' ', (typeof logLinkTarget === 'function' ? logLinkTarget(row, [row.target, row.detail].filter(Boolean).join(' · '), model, localState, rerender) : el('span', {}, [row.target, row.detail].filter(Boolean).join(' · '))), ' ',
          el('small', {}, `${row.when} · ${row.source}`));
        if (typeof logLinkRowMark === 'function') logLinkRowMark(line, row);
        if (row.reverted) line.appendChild(el('em', {}, ` ${T.reverted}`));
        else if (row.canRevert) {
          line.appendChild(el('button', { type: 'button', class: 'egd-ontology-window-log-revert', data: { testid: 'ontology-log-revert' }, ...(localState.logBusy === row.changeId ? { disabled: true } : {}),
            onclick: (ev) => { ev.stopPropagation(); void revertWindowLogEntry(stage, localState, row.changeId, rerender); } }, localState.logBusy === row.changeId ? T.reverting : T.revert));
        }
        // Lane ONTOLINK: the way back to the answer that recorded this entry (its own stored turn); only while the bridge marks the graph (AUTO on)
        if (row.from && linkText && typeof recordLinks?.openSource === 'function') {
          line.appendChild(el('span', { class: 'egd-ontology-record-link-slot' }, ' ', recordQuietLink(linkText.fromTalk, linkText.fromTalkHint, 'ontology-log-source', { conversationId: row.from.conversationId, answerId: row.from.answerId }, () => recordLinks.openSource(row.from))));
        }
        if (localState.logNote?.changeId === row.changeId) line.appendChild(el('div', { class: 'egd-ontology-window-log-note', role: 'status' }, localState.logNote.text));
        list.appendChild(line);
      }
      for (const item of lintRows) {
        const goable = item.subjectIsConcept && Boolean(lintGoOccurrence(model, localState, item.subject));
        const restText = item.text.slice(item.subjectName.length);
        list.appendChild(el('div', { role: 'listitem', class: 'egd-ontology-window-log-row', data: { kind: 'lint', findingId: item.id, lintKind: item.kind }, title: item.text },
          el('strong', {}, item.kindLabel), ' ',
          ...(goable
            ? [recordQuietLink(item.subjectName, item.text, 'ontology-lint-go', { conceptId: item.subject, findingId: item.id }, () => lintGoSelect(model, localState, item, rerender)), ...(restText ? [el('span', {}, restText)] : [])]
            : [el('span', {}, item.text)])));
      }
      panel.appendChild(list);
    }
    stage.appendChild(panel);
  }

  // payload null: it only asks (GET).
  async function postOntologyAction(pathSuffix, payload = {}) {
    if (typeof pathSuffix !== 'string' || !/^[A-Za-z0-9-]+(?:\/[A-Za-z0-9-]+)*$/.test(pathSuffix) || pathSuffix.length > 128) {
      throw new Error('Invalid ontology action path');
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const markerResponse = await fetch('chrome://userchrome/content/egdesk-ontology-binding.json', {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      const marker = markerResponse.ok ? await markerResponse.json() : null;
      if (marker?.version !== 1 || !/^[a-f0-9]{64}$/.test(marker.profileId || '') || !/^[a-f0-9]{64}$/.test(marker.token || '')) throw new Error('marker');
      const response = await fetch(ontologyBridgeGraph().replace(/graph$/, pathSuffix), {
        method: payload === null ? 'GET' : 'POST',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        ...(controller ? { signal: controller.signal } : {}),
        headers: {
          ...(payload === null ? {} : { 'Content-Type': 'application/json' }),
          'X-EGDesk-Ontology-Profile': marker.profileId,
          'X-EGDesk-Ontology-Token': marker.token,
        },
        ...(payload === null ? {} : { body: JSON.stringify(payload) }),
      });
      const result = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, result };
    } finally { if (timer != null) clearTimeout(timer); }
  }

  async function runOntologyBusyAction(localState, busyKey, rerender, pathSuffix, payload = {}) {
    const v2 = ensureMapV2State(localState);
    if (v2.actionBusyKey) return null;
    v2.actionBusyKey = busyKey;
    v2.actionNote = null;
    rerender();
    let res = null;
    try {
      res = await postOntologyAction(pathSuffix, payload);
    } catch {
      res = null;
    }
    v2.actionBusyKey = null;
    return { v2, res };
  }

  async function resolveFactConflictAction(stage, localState, keepFactId, peerIds, rerender, mapV2, mode = 'resolve') {
    const run = await runOntologyBusyAction(localState, `resolve:${keepFactId}`, rerender, 'conflict/resolve', {
      keepFactId,
      ...(Array.isArray(peerIds) && peerIds.length ? { supersedeFactIds: peerIds } : {}),
    });
    if (!run) return;
    const { v2, res } = run;
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || mapV2?.ONTOLOGY_WORLD_LOOP_COPY;
    const ok = Boolean(res?.ok && (res.result?.status === 'resolved' || res.result?.status === 'noop'));
    const resolvedChangeId = res?.result?.status === 'resolved' && typeof res.result?.changeId === 'string' && res.result.changeId
      ? res.result.changeId
      : null;
    if (ok) {
      const msg = mode === 'restore' ? (A?.restoredOldValue || A?.resolvedConflict) : A?.resolvedConflict;
      v2.actionNote = msg ? { key: keepFactId, text: msg, tone: 'ok' } : null;
      v2._secondaryBannerNote = null;
      v2.bannerNote = msg ? { text: msg, tone: 'ok', ...(resolvedChangeId ? { changeId: resolvedChangeId } : {}) } : null;
      v2.pendingHumanFocus = { kind: 'item', itemKey: `fact:${keepFactId}` };
      try { await stage._ontologyReloadLog?.(); } catch { /* next open reloads */ }
      return;
    }
    const failMsg = mode === 'restore' ? (A?.restoreOldFailed || A?.resolveConflictFailed) : A?.resolveConflictFailed;
    v2.actionNote = { key: keepFactId, text: failMsg || ONTOLOGY_WINDOW_LOG_TEXT.failed, tone: 'error' };
    rerender();
  }

  async function forbidFactAction(stage, localState, factId, rerender, mapV2) {
    const run = await runOntologyBusyAction(localState, `forbid:${factId}`, rerender, 'fact/forbid', { factId });
    if (!run) return;
    const { v2, res } = run;
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || mapV2?.ONTOLOGY_WORLD_LOOP_COPY;
    v2.forbidConfirmKey = null;
    if (res?.ok && res.result?.status === 'forbidden') {
      v2.humanSelectedKey = null;
      v2.actionNote = null;
      v2._secondaryBannerNote = null;
      v2.bannerNote = A?.forbidDone ? { text: A.forbidDone, tone: 'ok' } : null;
      v2.pendingHumanFocus = { kind: 'after-forbid', subjectId: v2.humanSubjectId || null };
      try { await stage._ontologyReloadLog?.(); } catch { /* next open reloads */ }
      return;
    }
    v2.actionNote = { key: factId, text: A?.forbidFailed || ONTOLOGY_WINDOW_LOG_TEXT.failed, tone: 'error' };
    rerender();
  }

  function closeQuickAddModal(restoreOpener = false) {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById?.('egd-ontology-quick-add-modal') || document.querySelector?.('#egd-ontology-quick-add-modal');
    const opener = existing?._opener || null;
    if (existing) {
      try { existing.remove?.(); } catch { /* ignore */ }
    }
    if (restoreOpener && opener) {
      try { opener.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  function openQuickAddModal({ stage, localState, hvm, mapV2, opener = null, rerender, mode = 'add', editFact = null }) {
    if (typeof document === 'undefined') return null;
    const host = document.documentElement || document.body;
    if (!host || typeof host.appendChild !== 'function') return null;
    closeQuickAddModal(false);
    try { document.querySelector?.('.egd-resource-gadget')?._closeDetail?.(false); } catch { /* ignore */ }
    const v2 = ensureMapV2State(localState);
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT || {};
    const H = mapV2?.ONTOLOGY_HUMAN_MAP_TEXT || {};
    const topics = Array.isArray(hvm?.topics) ? hvm.topics : [];
    const focused = hvm?.focusedTopic || null;
    const isEdit = mode === 'edit' && Boolean(editFact?.factId);

    let selectedSubjectId = isEdit ? (editFact.subjectId || focused?.id || null) : (focused?.id || null);
    let subjectVal = isEdit ? String(editFact.subjectTitle || focused?.label || '') : (focused?.label || '');
    let factVal = isEdit ? String(editFact.factText || '') : '';
    let sliceVal = isEdit && ['past', 'present', 'future'].includes(editFact.timeSlice) ? editFact.timeSlice : 'present';
    let busy = false;
    const modalTitle = isEdit ? (A.editTitle || A.quickAddTitle || '') : (A.quickAddTitle || '');
    const submitLabel = isEdit ? (A.editSubmit || A.quickAddSubmit || '') : (A.quickAddSubmit || '');
    const submittingLabel = isEdit ? (A.editSubmitting || A.quickAddSubmitting || submitLabel) : (A.quickAddSubmitting || submitLabel);

    const errorEl = el('div', {
      class: 'egd-ontology-quick-add-error',
      role: 'alert',
      hidden: true,
      data: { testid: 'ontology-quick-add-error' },
    });
    const setError = (msg) => {
      errorEl.textContent = msg || '';
      errorEl.hidden = !msg;
      try {
        if (msg) errorEl.removeAttribute?.('hidden');
        else errorEl.setAttribute?.('hidden', '');
      } catch { /* plain element */ }
    };

    const chipButtons = [];
    const syncChips = () => {
      for (const chip of chipButtons) {
        const active = Boolean(selectedSubjectId && chip.dataset?.subjectId === selectedSubjectId);
        chip.setAttribute?.('aria-pressed', active ? 'true' : 'false');
        if (chip.dataset) chip.dataset.selected = active ? 'true' : 'false';
      }
    };

    let subjectComposing = false;
    let subjectImeEndedAt = 0;
    const subjectInput = el('input', {
      type: 'text',
      class: 'egd-ontology-quick-add-input',
      value: subjectVal,
      placeholder: A.quickAddSubjectPlaceholder || '',
      'aria-label': A.quickAddSubjectLabel || '',
      data: { testid: 'ontology-quick-add-subject' },
      ...(isEdit ? { readonly: true, disabled: true } : {}),
      oncompositionstart: () => { subjectComposing = true; },
      oncompositionend: () => { subjectComposing = false; subjectImeEndedAt = Date.now(); },
      oninput: (ev) => {
        if (isEdit) return;
        subjectVal = String(ev?.target?.value ?? '');
        const normSubj = (v) => String(v ?? '').normalize('NFKC').trim().toLowerCase();
        const match = topics.find((tp) => normSubj(tp.label) === normSubj(subjectVal));
        selectedSubjectId = match ? match.id : null;
        syncChips();
        if (subjectVal.trim()) setError('');
      },
      onkeydown: (ev) => {
        if (subjectComposing || ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229 || ev?.key === 'Process') return;
        if (ev?.key === 'Enter') {
          if (subjectImeEndedAt > 0 && Date.now() - subjectImeEndedAt < 60) { subjectImeEndedAt = 0; return; }
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          const curFact = String(factInput.value ?? factVal).trim();
          if (curFact) void handleSubmit();
          else factInput.focus?.();
        }
      },
      onkeyup: (ev) => {
        if (ev?.key === 'Enter' || ev?.code === 'Enter' || ev?.code === 'NumpadEnter' || ev?.keyCode === 13) subjectImeEndedAt = 0;
      },
    });
    let factComposing = false;
    let factImeEndedAt = 0;
    const factInput = el('textarea', {
      class: 'egd-ontology-quick-add-textarea',
      rows: '3',
      value: factVal,
      placeholder: A.quickAddFactPlaceholder || '',
      'aria-label': A.quickAddFactLabel || '',
      data: { testid: 'ontology-quick-add-fact' },
      oncompositionstart: () => { factComposing = true; },
      oncompositionend: () => { factComposing = false; factImeEndedAt = Date.now(); },
      oninput: (ev) => {
        factVal = String(ev?.target?.value ?? '');
        if (factVal.trim()) setError('');
      },
      onkeydown: (ev) => {
        if (factComposing || ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229 || ev?.key === 'Process') return;
        if (ev?.key === 'Enter' && (!ev?.shiftKey || ev?.metaKey || ev?.ctrlKey)) {
          if (factImeEndedAt > 0 && Date.now() - factImeEndedAt < 60) { factImeEndedAt = 0; return; }
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          void handleSubmit();
        }
      },
      onkeyup: (ev) => {
        if (ev?.key === 'Enter' || ev?.code === 'Enter' || ev?.code === 'NumpadEnter' || ev?.keyCode === 13) factImeEndedAt = 0;
      },
    });
    if (factVal) {
      factInput.value = factVal;
      if (!factInput.textContent) factInput.textContent = factVal;
    }

    const sliceButtons = [];
    const slicesList = ['past', 'present', 'future'];
    const syncSlices = () => {
      for (const btn of sliceButtons) {
        btn.setAttribute?.('aria-pressed', btn.dataset?.slice === sliceVal ? 'true' : 'false');
      }
    };
    for (const sl of slicesList) {
      const btn = el('button', {
        type: 'button',
        class: 'egd-ontology-quick-add-slice',
        'aria-pressed': sl === sliceVal ? 'true' : 'false',
        data: { testid: `ontology-quick-add-slice-${sl}`, slice: sl },
        onclick: (ev) => {
          ev?.stopPropagation?.();
          sliceVal = sl;
          syncSlices();
        },
      }, H.slices?.[sl] || sl);
      sliceButtons.push(btn);
    }

    if (!isEdit) {
      for (const tp of topics.slice(0, 8)) {
        const chip = el('button', {
          type: 'button',
          class: 'egd-ontology-quick-add-chip',
          'aria-pressed': tp.id === selectedSubjectId ? 'true' : 'false',
          data: { testid: 'ontology-quick-add-chip', subjectId: tp.id, selected: tp.id === selectedSubjectId ? 'true' : 'false' },
          onclick: (ev) => {
            ev?.stopPropagation?.();
            selectedSubjectId = tp.id;
            subjectVal = tp.label;
            subjectInput.value = tp.label;
            syncChips();
            setError('');
            factInput.focus?.();
          },
        }, tp.label);
        chipButtons.push(chip);
      }
    }

    const submitBtn = el('button', {
      type: 'button',
      class: 'egd-ontology-quick-add-submit',
      data: { testid: 'ontology-quick-add-submit' },
      onclick: (ev) => {
        ev?.stopPropagation?.();
        void handleSubmit();
      },
    }, submitLabel);
    const cancelBtn = el('button', {
      type: 'button',
      class: 'egd-ontology-quick-add-cancel',
      data: { testid: 'ontology-quick-add-cancel' },
      onclick: (ev) => {
        ev?.stopPropagation?.();
        closeQuickAddModal(true);
      },
    }, A.quickAddCancel || '');

    async function handleSubmit() {
      if (busy) return;
      const cleanSubj = String(subjectInput.value ?? subjectVal).trim();
      const cleanFact = String(factInput.value ?? factVal).trim();
      if ((!isEdit && !cleanSubj) || !cleanFact) {
        setError(A.quickAddValidation || '');
        if (!isEdit && !cleanSubj) subjectInput.focus?.();
        else factInput.focus?.();
        return;
      }
      busy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = submittingLabel;
      setError('');
      let ok = false;
      let resData = null;
      let duplicate = false;
      let duplicateSame = false;
      try {
        const res = isEdit
          ? await postOntologyAction('fact/edit', {
            factId: editFact.factId,
            newFactText: cleanFact,
            timeSlice: sliceVal,
          })
          : await postOntologyAction('fact/record', {
            ...(selectedSubjectId ? { subjectId: selectedSubjectId } : {}),
            subjectTitle: cleanSubj,
            factText: cleanFact,
            timeSlice: sliceVal,
          });
        if (res.ok && (isEdit ? res.result?.status === 'edited' : res.result?.status === 'recorded')) {
          ok = true;
          resData = res.result;
        } else if (res.result?.reason === 'duplicate_fact' || (res.status === 409 && res.result?.code === 'ONTOLOGY_DUPLICATE_FACT')) {
          duplicate = true;
          duplicateSame = isEdit && res.result?.existingFactId === editFact.factId;
        }
      } catch { ok = false; }
      busy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
      if (backdrop.isConnected === false || stage?.isConnected === false) return;
      if (ok && resData) {
        closeQuickAddModal(false);
        v2.searchQuery = '';
        v2.humanFilter = 'all';
        v2.humanSliceFilter = 'all';
        v2.humanSubjectId = resData.subjectId || v2.humanSubjectId;
        const savedKey = resData.factId ? `fact:${resData.factId}` : null;
        v2.humanSelectedKey = savedKey;
        if (savedKey) {
          v2.worldLoopHighlightKey = savedKey;
          v2.worldLoopHighlightedKeys = new Set([savedKey]);
        }
        const doneText = isEdit ? (A.editDone || A.quickAddDone) : A.quickAddDone;
        const doneChangeId = typeof resData.changeId === 'string' && resData.changeId ? resData.changeId : null;
        v2._secondaryBannerNote = null;
        v2.bannerNote = doneText ? { text: doneText, tone: 'ok', ...(doneChangeId ? { changeId: doneChangeId } : {}) } : null;
        v2.pendingHumanFocus = savedKey ? { kind: 'item', itemKey: savedKey } : { kind: 'topic', subjectId: resData.subjectId };
        try { await stage._ontologyReloadLog?.(); } catch { rerender?.(); }
        return;
      }
      if (duplicate) {
        const dupMsg = duplicateSame
          ? (A.editNoChange || A.quickAddDuplicate || A.editFailed || ONTOLOGY_WINDOW_LOG_TEXT.failed)
          : (A.quickAddDuplicate || (isEdit ? A.editFailed : A.quickAddFailed) || ONTOLOGY_WINDOW_LOG_TEXT.failed);
        setError(dupMsg);
        factInput.focus?.();
        return;
      }
      setError((isEdit ? A.editFailed : A.quickAddFailed) || ONTOLOGY_WINDOW_LOG_TEXT.failed);
    }

    const dialog = el('div', {
      class: 'egd-ontology-quick-add-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': modalTitle,
      data: { testid: 'ontology-quick-add-dialog', mode: isEdit ? 'edit' : 'add' },
      onclick: (ev) => ev?.stopPropagation?.(),
    },
      el('div', { class: 'egd-ontology-quick-add-head' },
        el('strong', { class: 'egd-ontology-quick-add-title' }, modalTitle),
        el('button', {
          type: 'button',
          class: 'egd-ontology-quick-add-close',
          'aria-label': A.quickAddClose || '',
          data: { testid: 'ontology-quick-add-close' },
          onclick: (ev) => { ev?.stopPropagation?.(); closeQuickAddModal(true); },
        }, '\u00D7'),
      ),
      ...(chipButtons.length ? [el('div', { class: 'egd-ontology-quick-add-chips', data: { testid: 'ontology-quick-add-chips' } }, ...chipButtons)] : []),
      el('label', { class: 'egd-ontology-quick-add-field' },
        el('span', { class: 'egd-ontology-quick-add-label' }, A.quickAddSubjectLabel || ''),
        subjectInput,
      ),
      el('label', { class: 'egd-ontology-quick-add-field' },
        el('span', { class: 'egd-ontology-quick-add-label' }, A.quickAddFactLabel || ''),
        factInput,
      ),
      el('div', { class: 'egd-ontology-quick-add-field' },
        el('span', { class: 'egd-ontology-quick-add-label' }, A.quickAddSliceLabel || ''),
        el('div', { class: 'egd-ontology-quick-add-slices', role: 'group', 'aria-label': A.quickAddSliceLabel || '' }, ...sliceButtons),
      ),
      errorEl,
      el('div', { class: 'egd-ontology-quick-add-foot' }, cancelBtn, submitBtn),
    );
    const backdrop = el('div', {
      id: 'egd-ontology-quick-add-modal',
      class: 'egd-ontology-quick-add-backdrop',
      data: { testid: 'ontology-quick-add-modal', mode: isEdit ? 'edit' : 'add' },
      onclick: () => closeQuickAddModal(true),
      onkeydown: (ev) => {
        if (ev?.key === 'Escape' && !ev?.isComposing && ev?.keyCode !== 229) {
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          closeQuickAddModal(true);
        }
      },
    }, dialog);
    backdrop._opener = opener;
    host.appendChild(backdrop);
    (isEdit || subjectVal ? factInput : subjectInput).focus?.();
    return backdrop;
  }

  async function mergeSubjectAction(stage, localState, { targetId, focusSubjectId, targetLabel, sourceId, sourceLabel }, rerender, mapV2) {
    if (!targetId || !sourceId) return;
    const run = await runOntologyBusyAction(localState, `merge:${targetId}:${sourceId}`, rerender, 'subject/merge', { targetId, sourceId });
    if (!run) return;
    const { v2, res } = run;
    const A = mapV2?.ONTOLOGY_AGENCY_TEXT;
    const ok = Boolean(res?.ok && res.result?.status === 'merged');
    const mergedChangeId = ok && typeof res.result?.changeId === 'string' && res.result.changeId ? res.result.changeId : null;
    if (ok) {
      const nextFocusId = focusSubjectId || targetId;
      v2.humanSubjectId = nextFocusId;
      v2.humanSelectedKey = null;
      const doneMsg = typeof A?.mergeDone === 'function' ? A.mergeDone(sourceLabel || sourceId, targetLabel || targetId) : '';
      v2._secondaryBannerNote = null;
      v2.bannerNote = doneMsg ? { text: doneMsg, tone: 'ok', ...(mergedChangeId ? { changeId: mergedChangeId } : {}) } : null;
      v2.pendingHumanFocus = { kind: 'topic', subjectId: nextFocusId };
      try { await stage._ontologyReloadLog?.(); } catch { rerender(); }
      return;
    }
    v2._secondaryBannerNote = null;
    v2.bannerNote = { text: A?.mergeFailed || ONTOLOGY_WINDOW_LOG_TEXT.failed, tone: 'error' };
    rerender();
  }

  async function repairLintAction(stage, localState, rerender, mapV2) {
    const run = await runOntologyBusyAction(localState, 'lint', rerender, 'lint/repair', {});
    if (!run) return;
    const { v2, res } = run;
    const T = mapV2?.ONTOLOGY_MAP_V2_TEXT;
    const ok = Boolean(res?.ok && (res.result?.status === 'repaired' || res.result?.status === 'clean'));
    const repairedCount = ok ? (Number(res.result?.repairedCount) || 0) : -1;
    const repairedChangeId = ok && res.result?.status === 'repaired' && typeof res.result?.changeId === 'string' && res.result.changeId
      ? res.result.changeId
      : null;
    if (repairedCount >= 0) {
      const lintMsg = repairedCount > 0 ? T.lintRepaired(repairedCount) : T.lintClean;
      v2.actionNote = { key: 'lint', text: lintMsg, tone: 'ok' };
      if (repairedCount > 0) {
        v2._secondaryBannerNote = null;
        v2.bannerNote = { text: lintMsg, tone: 'ok', ...(repairedChangeId ? { changeId: repairedChangeId } : {}) };
      }
      v2.pendingDebugFocus = { kind: 'lint-done' };
      try { await stage._ontologyReloadLog?.(); } catch { /* next open reloads */ }
      return;
    }
    v2.actionNote = { key: 'lint', text: T?.lintRepairFailed || ONTOLOGY_WINDOW_LOG_TEXT.failed, tone: 'error' };
    v2.pendingDebugFocus = { kind: 'lint-done' };
    rerender();
  }

  async function revertWindowLogEntry(stage, localState, changeId, rerender) {
    if (localState.logBusy) return;
    localState.logBusy = changeId; localState.logNote = null; rerender();
    let note = null, done = false;
    try {
      const res = await postOntologyAction('log/revert', { changeId });
      if (res.ok && res.result?.status === 'reverted') done = true;
      else note = windowLogRefusal(res.result?.reason);
    } catch { note = ONTOLOGY_WINDOW_LOG_TEXT.failed; }
    localState.logBusy = null;
    if (done) {
      localState.logNote = null;
      if (localState._mapV2) {
        const A = recordLinks?.mapV2Module?.()?.ONTOLOGY_AGENCY_TEXT;
        if (localState._mapV2.actionNote?.key === 'lint') localState._mapV2.actionNote = null;
        localState._mapV2._secondaryBannerNote = null;
        localState._mapV2.bannerNote = A?.revertDone ? { text: A.revertDone, tone: 'ok' } : null;
        localState._mapV2.pendingHumanFocus = { kind: 'after-revert', subjectId: localState._mapV2.humanSubjectId || null };
        localState._mapV2.pendingDebugFocus = { kind: 'lint-done' };
      }
      try { await stage._ontologyReloadLog?.(); } catch { rerender(); }
      return;
    }
    localState.logNote = { changeId, text: note };
    rerender();
  }

  const boundProfiles = new WeakMap();
  async function loadOntologyGraph({ includeResources = false, expectedProfile = null } = {}) {
    const baseUrl = ontologyBridgeGraph();
    const targetUrl = includeResources === true
      ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}includeResources=1`
      : baseUrl;
    return readBoundGraph(targetUrl, null, expectedProfile);
  }

  async function loadWikiReaderGraph(request, expectedProfile) {
    const url = new URL('/ontology/wiki-reader', ontologyBridgeGraph());
    const graph = await readBoundGraph(url.href, request, expectedProfile);
    if (graph.mapV2 !== true || graph.readerOnly !== true || !Array.isArray(graph.readerEvidence)) {
      throw new Error('Invalid wiki reader graph');
    }
    return graph;
  }

  function ontologyBindingFailed(error) {
    return error?.code === 'ONTOLOGY_PROFILE_MISMATCH'
      || error?.code === 'ONTOLOGY_TOKEN_REQUIRED'
      || error?.code === 'ONTOLOGY_PROFILE_UNAVAILABLE';
  }

  async function readBoundGraph(targetUrl, request = null, expectedProfile = null) {
    const controller = request || new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      // This private, launcher-created marker belongs to this Firefox profile;
      // it is never used as a path or copied into a bridge response.
      let marker;
      try {
        const markerResponse = await fetch('chrome://userchrome/content/egdesk-ontology-binding.json', {
          cache: 'no-store', signal: controller.signal,
        });
        marker = markerResponse.ok ? await markerResponse.json() : null;
      } catch (error) {
        if (controller.signal.aborted) throw error;
      }
      const validField = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
      if (marker?.version !== 1 || !validField(marker.profileId) || !validField(marker.token)) {
        throw Object.assign(new Error('Profile binding unavailable'), { code: 'ONTOLOGY_PROFILE_UNAVAILABLE' });
      }
      if (controller.signal.aborted) throw new Error('Ontology read cancelled');
      if (expectedProfile && marker.profileId !== expectedProfile) {
        throw Object.assign(new Error('Ontology profile changed'), { code: 'ONTOLOGY_PROFILE_MISMATCH' });
      }
      const response = await fetch(targetUrl, {
        cache: 'no-store', credentials: 'omit', signal: controller.signal,
        ...(request ? { method: 'GET', redirect: 'error' } : {}),
        headers: { 'X-EGDesk-Ontology-Profile': marker.profileId, 'X-EGDesk-Ontology-Token': marker.token },
      });
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error('Ontology access denied'), { code: 'ONTOLOGY_TOKEN_REQUIRED' });
      }
      const responseProfile = response.headers?.get?.('X-EGDesk-Ontology-Profile');
      if ((response.ok || responseProfile != null) && responseProfile !== marker.profileId) {
        throw Object.assign(new Error('Ontology response profile mismatch'), { code: 'ONTOLOGY_PROFILE_MISMATCH' });
      }
      if (!response.ok) {
        let payload = null;
        try { payload = await response.json(); } catch {}
        throw Object.assign(new Error('Ontology storage unavailable'), { code: payload?.code || 'ONTOLOGY_STORE_UNAVAILABLE' });
      }
      const graph = validateOntologyGraph(await response.json());
      if (controller.signal.aborted) throw new Error('Ontology read cancelled');
      boundProfiles.set(graph, marker.profileId);
      return graph;
    } finally { clearTimeout(timer); }
  }

  function discardPersonalPinUndo(v2, stage) {
    if (!v2?.reader?.pinUndo) return;
    v2.reader = { ...v2.reader, pinUndo: null };
    stage._egdHumanRenderKey = null;
  }

  // The source choice and reader navigation live only for this card. Neither
  // the public graph nor its keys enter the saved desk or the personal model.
  const sourcesByCard = new WeakMap();
  function mountOntologySources(card, body, stage, mapV2, retireTimelineRead, revokeBinding, showLoadError) {
    const T = mapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
    let request = null;
    let state = {};
    let host = null;
    let panel = null;
    let releaseWiki = null;
    let bindingFailure = null;
    let readerProfile = boundProfiles.get(card._ontologyGraph);
    const button = (testid, label, action) => el('button', {
      type: 'button', data: { testid }, onclick: ev => {
        ev.stopPropagation();
        if (sourcesByCard.get(card) !== sources || card._ontologyReloading) return;
        if (allowed()) action();
        else sources.remove();
      },
    }, label);
    const personal = button('ontology-source-personal', T.personal, () => showPersonal(true));
    const wiki = button('ontology-source-wiki', T.devWiki, () => {
      if (!host) openWiki();
    });
    const readonly = el('span', { class: 'egd-ontology-source-readonly' }, T.readonly);
    const refresh = button('ontology-source-refresh', T.refreshSource, () => {
      if (host) void readWiki();
    });
    const row = el('div', { class: 'egd-ontology-sources', role: 'group', 'aria-label': T.sources }, personal, wiki);
    const sources = {
      get active() { return Boolean(host); },
      wiki, showPersonal, allowed, reloadPending: false,
      remove() {
        const needsRetry = host && bindingFailure && !card._ontologyDisposed;
        sourcesByCard.delete(card);
        showPersonal();
        state = {};
        row.remove();
        if (needsRetry) showLoadError(bindingFailure);
      },
    };
    function allowed() {
      if (sourcesByCard.get(card) !== sources || card._ontologyDisposed || card.isConnected === false
          || recordLinks?.humanMapOn?.() !== true) return false;
      if (bindingFailure) return card._ontologyGraph === null && stage.inert;
      return card._ontologyGraph?.mapV2 === true && card._ontologyGraph.wikiReaderAvailable === true
        && frameGraphByState.get(card._ontologyState) === card._ontologyGraph;
    }
    function selectWiki(active) {
      personal.setAttribute('aria-pressed', String(!active));
      wiki.setAttribute('aria-pressed', String(active));
      stage.hidden = active || Boolean(bindingFailure);
      stage.inert = stage.hidden;
    }
    function retireWiki() {
      if (!host) return;
      request?.abort();
      request = null;
      releaseWiki?.();
      releaseWiki = null;
      panel.remove();
      host = panel = null;
      // A late event on the detached reader may only change its own keys.
      state = { ...state, reader: state.reader && { ...state.reader } };
    }
    function showPersonal(redraw = false) {
      if (!host) return false;
      retireWiki();
      readonly.remove();
      refresh.remove();
      selectWiki(false);
      if ((bindingFailure || sources.reloadPending) && sourcesByCard.get(card) === sources) {
        if (bindingFailure) sources.remove();
        void card._ontologyReload();
        return true;
      }
      if (redraw) card._ontologyRender();
      return false;
    }
    function openWiki() {
      selectWiki(true);
      const v2 = card._ontologyState._mapV2;
      discardPersonalPinUndo(v2, stage);
      cancelGraphPendingClick(v2);
      v2._stopVisualGraphDrag?.();
      if (v2.resourceTimelineLoading) {
        retireTimelineRead();
        v2.pendingResourceTimelineLoad = true;
      }
      if (v2.graphResourceLoading) {
        v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
        v2.graphResourceLoading = false;
        v2.graphResourceLoadedFor = null;
        stage._egdHumanRenderKey = null;
      }
      row.append(readonly, refresh);
      void readWiki();
    }
    // Why the reader stayed closed, in words that say what to do next. The
    // code decides. No message, path or address from the error is shown.
    function wikiFailure(kind) {
      return {
        offline: T.sourceFailedOffline || 'EG-Desk 연결 프로그램이 답하지 않아요. 켜져 있는지 확인하고 다시 시도해 주세요.',
        auth: T.sourceFailedAuth || '이 Firefox 프로필의 연결 권한을 확인할 수 없어요. 프로필을 확인하고 다시 시도해 주세요.',
        busy: T.sourceFailedBusy || '다른 작업이 개발 위키를 쓰고 있어요. 잠시 후 다시 시도해 주세요.',
        storage: T.sourceFailedStorage || '개발 위키 저장소를 읽기 전용으로 열지 못했어요. 다시 시도해도 같으면 저장소를 확인해 주세요.',
      }[kind];
    }
    // The reader draws a mark on these parts, and a stale or simulated proof
    // never carries one. Follow the same rule, so a topic listed here shows it.
    const hasMark = ({ proof }) => Boolean(proof) && !proof.stale && !proof.simulation && (proof.wasPlan
      ? proof.planStatus === 'verified_absent' : proof.state === 'no' || proof.conflicts?.length > 0);
    // Narrows the topics handed to the reader. The graph and its links stay
    // whole, and the choice lives in `state` with the reader's own place.
    function mountWikiReader(graph, filters, isCurrent) {
      const view = getReaderView();
      if (!view) throw new Error('Ontology reader unavailable');
      const make = mapV2.buildOntologyWorldLoopModel || mapV2.buildOntologyHumanModel;
      const { topics } = make(graph, {});
      const reader = host, own = state;
      const titles = new Map([[T.workspaceHooks, T.titleWork], [T.sessionTitle, T.titleList], [T.turnTitle, T.titleTurn]]);
      const names = new Map(topics.map(({ id, label }) => [id, `${label}\n${titles.get(label) || ''}`.toLowerCase()]));
      let marked = null, shown = null;
      const draw = () => {
        const { mark = false, name = '' } = topics.length > 1 && own.filter || {};
        const needle = name.trim().toLowerCase();
        // Every topic needs a model of its own here. Build them on first use.
        if (mark) marked ??= new Set(topics.filter(({ id }) => make(graph, { subjectId: id }).focusedTopic?.reader?.timeline
          .some(frame => [frame.root, ...frame.parts].some(part => part && hasMark(part)))).map(({ id }) => id));
        const ids = topics.map(({ id }) => id).filter(id => (!mark || marked.has(id)) && names.get(id).includes(needle));
        all.setAttribute('aria-pressed', String(!mark && !needle));
        marks.setAttribute('aria-pressed', String(mark));
        // The same topics keep their scene, scroll position and open evidence.
        if (shown?.join('\n') === ids.join('\n')) return;
        shown = ids;
        releaseWiki?.();
        releaseWiki = null;
        reader.textContent = '';
        if (!ids.length && topics.length) {
          reader.appendChild(el('p', { role: 'status', data: { testid: 'ontology-wiki-filter-empty' } }, ONTOLOGY_SURFACE_COPY.wikiNoMatch));
          return;
        }
        // The panel forgets the place in every topic it is not given. Those
        // are only out of sight, so put their places back afterwards.
        const away = new Map(own.topics);
        if (own.reader?.subjectId) away.set(own.reader.subjectId, { ...own.reader, pinUndo: null, folderOpen: false, slipKey: '', receiptWarning: false });
        releaseWiki = view.renderWikiReaderPanel({ host: reader, graph, state: own, el, renderSubjectReader: view.renderSubjectReader, isCurrent,
          mapV2: { ...mapV2, buildOntologyWorldLoopModel: (source, options) => {
            const model = make(source, options);
            return options.subjectId ? model : { ...model, topics: model.topics.filter(({ id }) => ids.includes(id)) };
          } } });
        for (const [id, place] of away) if (names.has(id) && !ids.includes(id)) own.topics?.set(id, place);
      };
      const choose = change => {
        if (!isCurrent() || host !== reader) return;
        own.filter = { mark: false, name: '', ...own.filter, ...change };
        draw();
      };
      const input = el('input', {
        type: 'search', class: 'egd-ontology-human-search', value: own.filter?.name || '',
        'aria-label': ONTOLOGY_SURFACE_COPY.wikiTopicName, placeholder: ONTOLOGY_SURFACE_COPY.wikiTopicName,
        data: { testid: 'ontology-wiki-filter-name' },
        oninput: (ev) => {
          ev?.stopPropagation?.();
          if (!ev?.isComposing) choose({ name: String(ev?.target?.value ?? '') });
        },
        oncompositionend: (ev) => choose({ name: String(ev?.target?.value ?? '') }),
        onkeydown: (ev) => {
          ev?.stopPropagation?.();
          if (ev?.key !== 'Escape' || ev.isComposing || ev.keyCode === 229 || !own.filter?.name) return;
          ev.preventDefault?.();
          input.value = '';
          choose({ name: '' });
        },
      });
      const all = button('ontology-wiki-filter-all', mapV2.ONTOLOGY_HUMAN_MAP_TEXT.filterAll, () => {
        input.value = '';
        choose({ mark: false, name: '' });
      });
      const marks = button('ontology-wiki-filter-marked', ONTOLOGY_SURFACE_COPY.wikiMarked, () => choose({ mark: !own.filter?.mark }));
      // One topic leaves nothing to choose from.
      if (topics.length > 1) {
        for (const node of [all, marks, input]) filters.appendChild(node);
        filters.hidden = false;
      }
      draw();
    }
    async function readWiki() {
      retireWiki();
      const current = new AbortController();
      request = current;
      const isCurrent = () => current === request && allowed();
      host = el('div', { class: 'egd-ontology-wiki-reader-host', role: 'region', 'aria-label': T.devWiki },
        el('p', { role: 'status', data: { testid: 'ontology-source-loading' } }, T.sourceLoading));
      // The filters stand above the host: it scrolls, and the reader redraws
      // everything inside it. The gap leaves room for a 4px focus ring.
      const filters = el('div', { class: 'egd-reader-subjects', role: 'group', 'aria-label': ONTOLOGY_SURFACE_COPY.wikiFilters,
        data: { testid: 'ontology-wiki-filters' }, style: { flex: 'none', gap: '6px', padding: '2px 10px 4px' } });
      filters.hidden = true;
      panel = el('div', { style: { display: 'flex', flexDirection: 'column', minWidth: '0', minHeight: '0',
        background: 'var(--egdv-onto-surface-elevated, transparent)' } }, filters, host);
      body.appendChild(panel);
      let answered = false;
      refresh.textContent = T.refreshSource;
      refresh.dataset.testid = 'ontology-source-refresh';
      try {
        // After a denial the row is only a retry path. Recheck the source
        // capability without rendering, caching or granting personal links.
        if (!readerProfile) {
          const base = await readBoundGraph(ontologyBridgeGraph(), current);
          if (!isCurrent()) return;
          if (base.mapV2 !== true || base.readerOnly === true || base.wikiReaderAvailable !== true) {
            throw new Error('Wiki reader unavailable');
          }
          readerProfile = boundProfiles.get(base);
        }
        const response = await loadWikiReaderGraph(current, readerProfile);
        answered = true;
        if (!isCurrent()) return;
        const graph = mapV2.filterProhibitedGraph(response);
        host.textContent = '';
        if (!graph.snapshots.length) {
          state = {};
          const needsCheck = graph.readerNeedsRecheck === true;
          host.appendChild(el('p', { role: 'status', data: { testid: needsCheck ? 'ontology-source-recheck' : 'ontology-source-empty' } },
            needsCheck ? T.sourceRecheck : T.sourceEmpty));
          return;
        }
        mountWikiReader(graph, filters, isCurrent);
      } catch (error) {
        if (current !== request || sourcesByCard.get(card) !== sources || card._ontologyDisposed) return;
        if (ontologyBindingFailed(error)) {
          state = {};
          readerProfile = null;
          bindingFailure = error;
          revokeBinding();
        }
        if (!isCurrent()) return;
        // Only this read's own time limit can have stopped a current request.
        // After an answer, a TypeError is a drawing fault and not a lost link.
        const kind = ontologyBindingFailed(error) ? 'auth'
          : error?.code === 'ONTOLOGY_STORE_BUSY' ? 'busy'
            : !answered && (current.signal.aborted || error?.name === 'TypeError' || error?.name === 'AbortError') ? 'offline'
              : 'storage';
        filters.hidden = true;
        host.textContent = '';
        host.appendChild(el('p', { role: 'alert', data: { testid: 'ontology-source-failed', errorKind: kind } }, wikiFailure(kind)));
        refresh.textContent = T.sourceRetry;
        refresh.dataset.testid = 'ontology-source-retry';
      } finally {
        if (current === request && !allowed()) sources.remove();
      }
    }
    sourcesByCard.set(card, sources);
    selectWiki(false);
    body.prepend(row);
  }

  // Lane ONTOLINK2: options ({ placement, reveal }) come only from a receipt link (flag EGDESK_MEMBRAIN_AUTO): a spot beside the Chat it was opened from, framed with that Chat.
  // Every other caller passes none: the placement and the reveal are the ones below, as before.
  function spawnOntologyMapCard(initialState = {}, options = null) {
    const sourceRef = singletonSourceRef('ontology-map', {
      kind: 'ontology-map',
      path: 'ontology/index.md',
      openMode: 'interactive',
    });
    const openResourceTimeline = initialState?.openResourceTimeline === true || initialState?.humanResourceTimeline === true;
    const explicitFocusSubjectId = typeof initialState?.focusSubjectId === 'string' && initialState.focusSubjectId
      ? initialState.focusSubjectId
      : null;
    const openMemoryTab = !openResourceTimeline && initialState?.viewMode === 'wiki'; // a notice of the upkeep leads there (flag EGDESK_MEMORY_UPKEEP)
    const explicitListMode = !openResourceTimeline && !openMemoryTab && (
      initialState?.humanMode === true
      || initialState?.viewMode === 'list'
      || Boolean(explicitFocusSubjectId)
    );
    const initialSubjectId = explicitFocusSubjectId
      || (typeof initialState?.subjectId === 'string' && initialState.subjectId ? initialState.subjectId : null);
    const initialViewMode = openResourceTimeline ? 'timeline' : (explicitListMode ? 'list' : 'graph');
    const memoryTabState = () => ({
      debugMode: false, viewMode: 'wiki', prevNonTimelineViewMode: 'wiki', humanResourceTimeline: false, pendingAgentWikiLoad: true, upkeepLoadedFor: null, humanSelectedKey: null, humanMoreOpen: false, resetHumanScroll: true,
    });
    const existing = options?.productFocus ? null : focusOpenSourceCard(sourceRef);
    if (existing) {
      const resumedReload = sourcesByCard.get(existing)?.showPersonal();
      if (openResourceTimeline) {
        if (typeof existing._openResourceTimeline === 'function') {
          existing._openResourceTimeline();
        } else if (existing._ontologyState) {
          existing._ontologyState._mapV2 = {
            ...(existing._ontologyState._mapV2 || {}),
            debugMode: false,
            viewMode: 'timeline',
            humanResourceTimeline: true,
            pendingResourceTimelineLoad: true,
            humanSelectedKey: null,
            humanMoreOpen: false,
            resetHumanScroll: true,
          };
          if (existing._ontologyGraph) existing._ontologyRender?.();
        }
      } else if (openMemoryTab && existing._ontologyState) {
        const held = existing._ontologyState._mapV2 ||= {}; // the same object: what is being taken back there answers into it
        cancelGraphPendingClick(held);
        exitResourceTimelineToMode(held, 'wiki');
        Object.assign(held, memoryTabState());
        if (existing._ontologyGraph) existing._ontologyRender?.();
      } else if (explicitListMode && existing._ontologyState) {
        existing._ontologyState._mapV2 = {
          ...(existing._ontologyState._mapV2 || {}),
          debugMode: false,
          viewMode: 'list',
          prevNonTimelineViewMode: 'list',
          humanResourceTimeline: false,
          ...(initialSubjectId ? { humanSubjectId: initialSubjectId, graphSelectedNodeId: initialSubjectId } : {}),
          humanMoreOpen: false,
          resetHumanScroll: true,
        };
        if (existing._ontologyGraph) existing._ontologyRender?.();
      } else if (!resumedReload && existing._ontologyGraph?.mapV2 === true) {
        void existing._ontologyReload?.();
      }
      if (!resumedReload && existing._ontologyGraph === null && !existing._ontologyReloading) {
        void existing._ontologyReload?.();
      }
      return existing;
    }

    const id = `egd-ontology-card-${allocCardSeq()}`;
    const placement = options?.placement || resolveCanvasCardPlacement('ontology', {
      avoidHud: false, margin: 12, ...(options?.productFocus ? { inViewport: true, avoidFirstEntryNotice: true } : {}),
    });
    if (!options?.placement && !options?.productFocus && placement && typeof document !== 'undefined') {
      const railRect = document.getElementById?.('egd-desk-rail')?.getBoundingClientRect?.();
      const bagRect = document.getElementById?.('egd-preset-bag')?.getBoundingClientRect?.();
      const feNotice = document.getElementById?.('egd-first-entry-notice');
      const feRect = (feNotice && !feNotice.hidden) ? feNotice.getBoundingClientRect?.() : null;
      const chromeLayerOn = document.documentElement?.getAttribute?.('data-egd-card-chrome-layer') === '1';
      const chromeH = chromeLayerOn ? 36 : 0;
      const egdState = typeof window !== 'undefined' ? window.__egdesk?.state : null;
      const pan = egdState?.pan || { x: 0, y: 0 };
      const zoom = Number(egdState?.zoom) || 1;
      const atDefaultCamera = Math.abs(Number(pan.x) || 0) < 0.5 && Math.abs(Number(pan.y) || 0) < 0.5 && Math.abs(zoom - 1) < 0.01;
      if (atDefaultCamera && ((railRect && railRect.height > 0) || (bagRect && bagRect.width > 0))) {
        const minLeft = Math.max(112, bagRect && bagRect.width > 0 ? Math.ceil(bagRect.right) + 12 : 112);
        const topBase = Math.max(
          railRect && railRect.height > 0 ? Math.ceil(railRect.bottom) + 8 : 59,
          feRect && feRect.height > 0 && feRect.top < 200 ? Math.ceil(feRect.bottom) + 8 : 0,
        );
        const minTop = Math.max(96, topBase + chromeH);
        const curX = Number(placement.x);
        const curY = Number(placement.y);
        if (Number.isFinite(curX) && curX < minLeft) placement.x = minLeft;
        if (Number.isFinite(curY) && curY < minTop) placement.y = minTop;
      }
    }
    const deskWindow = spawnDeskWindowShell({
      id,
      kind: 'ontology',
      className: 'egd-ontology-card',
      headerClassName: 'egd-ontology-header',
      bodyClassName: 'egd-ontology-body',
      inputPolicy: 'adapter-owned',
      sourceRef,
      minWidth: 680,
      minHeight: 440,
      createDirtyReason: 'create-ontology-card',
      moveDirtyReason: 'move-ontology-card',
      resizeDirtyReason: 'resize-ontology-card',
      style: {
        top: placement.y + 'px',
        left: placement.x + 'px',
        width: placement.width + 'px',
        height: placement.height + 'px',
        zIndex: String(raiseCardZ()),
      },
    });
    const card = deskWindow.root;
    if (recordLinks?.humanMapOn?.() === true) card.dataset.ontologyHumanMap = 'true'; // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
    if (!options?.productFocus) {
      if (options?.reveal) revealPlacedCanvasCard(card, placement, options.reveal); else revealPlacedCanvasCard(card, placement);
    }
    deskWindow.slots.identity.classList.add('egd-ontology-titlebar-identity');
    deskWindow.slots.identity.append(el('div', { class: 'egd-ontology-title' }, ONTOLOGY_SURFACE_COPY.mapLabel));

    function baseState(start = {}) {
      const initialSelectedRefId = start.selectedRefId || start.selectedId || 'present.server';
      const initialPane = ONTOLOGY_TIME_PANE_ORDER.includes(start.activePane) ? start.activePane : 'present';
      const initialLayer = ONTOLOGY_LAYER_ORDER.includes(start.activeLayer || start.activeStratum)
        ? (start.activeLayer || start.activeStratum)
        : 'virtual';
      return {
        mode: 'composite',
        selectedId: initialSelectedRefId,
        selectedRefId: initialSelectedRefId,
        selectedConceptId: start.selectedConceptId || 'server',
        focusTarget: 'object',
        activePane: initialPane,
        activeLayer: initialLayer,
        activeStratum: initialLayer,
        activeDepth: initialLayer,
        pan: start.pan || { x: 0, y: 0 },
        zoom: Number.isFinite(start.zoom) ? start.zoom : 1,
        cameraByCell: start.cameraByCell || {},
      };
    }
    // Close/restore already carries _mapV2. Reuse the reading position without
    // restoring live requests, cached graphs, or authorizations from the old card.
    const savedMap = initialState?._mapV2;
    const restoredViewMode = [savedMap?.viewMode, savedMap?.prevNonTimelineViewMode]
      .find(mode => mode === 'graph' || mode === 'list');
    const restoredMap = !options?.productFocus && restoredViewMode && {
      viewMode: restoredViewMode,
      prevNonTimelineViewMode: restoredViewMode,
      productFocus: savedMap.productFocus === true,
      humanSubjectId: typeof savedMap.humanSubjectId === 'string' ? savedMap.humanSubjectId : null,
      graphSelectedNodeId: typeof savedMap.graphSelectedNodeId === 'string' ? savedMap.graphSelectedNodeId : null,
      graphRelatedId: typeof savedMap.graphRelatedId === 'string' ? savedMap.graphRelatedId : null,
      graphRelationKey: typeof savedMap.graphRelationKey === 'string' ? savedMap.graphRelationKey : null,
      graphCardOpen: savedMap.graphCardOpen === true,
      ...(savedMap.graphCamera && ['x', 'y', 'zoom'].every(key => Number.isFinite(savedMap.graphCamera[key]))
        ? { graphCamera: { x: savedMap.graphCamera.x, y: savedMap.graphCamera.y, zoom: savedMap.graphCamera.zoom } } : {}),
    };
    let localState = {
      ...baseState(initialState),
      ...(openResourceTimeline ? {
        _mapV2: {
          debugMode: false,
          viewMode: 'timeline',
          prevNonTimelineViewMode: 'graph',
          humanResourceTimeline: true,
          pendingResourceTimelineLoad: true,
          humanSelectedKey: null,
          humanMoreOpen: false,
          resetHumanScroll: true,
        },
      } : openMemoryTab ? { _mapV2: memoryTabState() } : (explicitListMode || initialSubjectId ? {
        _mapV2: {
          debugMode: false,
          viewMode: initialViewMode,
          prevNonTimelineViewMode: initialViewMode,
          humanResourceTimeline: false,
          ...(initialSubjectId ? { humanSubjectId: initialSubjectId, graphSelectedNodeId: initialSubjectId } : {}),
          humanSelectedKey: null,
          humanMoreOpen: false,
          resetHumanScroll: true,
        },
      } : (restoredMap ? { _mapV2: restoredMap } : {}))),
    };
    card._ontologyState = localState;
    const onCardEscape = ev => {
      if (ev.key !== 'Escape' || ev.isComposing || ev.keyCode === 229) return;
      cancelGraphPendingClick(localState._mapV2);
      // A press on the drawing leaves the keyboard on the stage around it, where the map itself does not hear the key.
      if (ev.target !== stage || ev.defaultPrevented || !stage.querySelector('[data-testid="ontology-visual-graph"]')?._egdLetGo?.()) return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    card.addEventListener?.('keydown', onCardEscape);

    let stage;
    card._ontologyRender = () => {
      const sources = sourcesByCard.get(card);
      if (sources?.active) {
        if (!sources.allowed()) sources.remove();
        else if (localState.pendingConceptId || localState.pendingShowConceptId || localState.pendingSnapshotId
          || localState.pendingWorldLoopFocus || localState.pendingFactIds || localState.recordFocus
          || localState._mapV2?.pendingHumanFocus?.kind === 'topic') sources.showPersonal();
        else return;
      }
      if (stage && card._ontologyGraph) renderOntologyMap(stage, card._ontologyGraph, localState);
    };
    card._ontologyApplyWheelDelta = (deltaX = 0, deltaY = 0, modifiers = {}) => {
      if (stage?.inert) return;
      const camera = getOntologyCamera(localState);
      if (modifiers.ctrlKey || modifiers.metaKey) {
        adjustOntologyCameraZoom(camera, deltaY < 0 ? 1 : -1);
      } else {
        camera.x -= deltaX;
        camera.y -= deltaY;
      }
      if (stage && card._ontologyGraph) renderOntologyMap(stage, card._ontologyGraph, localState);
      return {
        activePane: localState.activePane,
        activeLayer: localState.activeLayer,
        activeDepth: localState.activeLayer,
        activeStratum: localState.activeLayer,
        pan: { x: camera.x, y: camera.y },
        zoom: camera.zoom,
      };
    };
    card._ontologyPanBy = (deltaX = 0, deltaY = 0) => {
      if (stage?.inert) return;
      const camera = getOntologyCamera(localState);
      camera.x += deltaX;
      camera.y += deltaY;
      card._ontologyRender();
      return { x: camera.x, y: camera.y };
    };
    const loadingLine = () => el('div', { class: 'egd-ontology-loading' }, ONTOLOGY_SURFACE_COPY.loadingGraph);
    const createStage = () => el('div', {
      class: 'egd-ontology-stage',
      tabindex: '0',
      'aria-label': ONTOLOGY_SURFACE_COPY.mapLabel,
    }, loadingLine());
    stage = createStage();
    const body = deskWindow.slots.content;
    body.style.position = 'relative';
    body.appendChild(stage);
    recordLinks?.syncCalmEmptyStates?.(body); // EGDESK_FIRST_RUN_CALM_ONBOARDING (default off)
    deskWindow.onResize(() => {
      if (card._ontologyGraph) renderOntologyMap(stage, card._ontologyGraph, localState);
    });

    // EGD-DESIGN-V9-SHOWNOTTELL2-JS-BEGIN (lane SHOWNOTTELL2, user 12-02): with the look on, the first drag, wheel, zoom or arrow key inside this
    // stage writes one attribute on the stage; the V9-SHOWNOTTELL2 CSS block then fades the how-to hint to nothing. No stored state: a new window shows it
    // again. Look off: one class read, no write.
    const hintUsed = () => {
      try {
        if (stage.hasAttribute('data-egd-hint-used')) return;
        if (document.documentElement.classList.contains('egd-design-virtual')) stage.setAttribute('data-egd-hint-used', '');
      } catch {}
    };
    const onStageClick = (ev) => { if (ev.target.closest?.('.egd-ontology-stage-mini-tools, .egd-ontology-stage-zoom-label')) hintUsed(); };
    // EGD-DESIGN-V9-SHOWNOTTELL2-JS-END
    let viewDrag = null;
    const beginViewPan = (ev) => {
      if (card._ontologyGraph?.mapV2 === true) return;
      if (ev.button !== 0 || ev.target.closest('.egd-ontology-v2-breadcrumb, .egd-ontology-v2-time-axis-hit, .egd-ontology-v2-layer-label-control, .egd-ontology-v2-layer-switch-hit, .egd-ontology-minimap, .egd-ontology-stage-mini-tools, .egd-ontology-stage-zoom-label')) return;
      const conceptBox = ev.target.closest('.egd-ontology-v2-box');
      if (conceptBox && !conceptBox.classList.contains('egd-ontology-v2-box-root')) return;
      const paneHit = ev.target.closest('.egd-ontology-time-coordinate');
      if (paneHit && paneHit.dataset.phase !== localState.activePane) return;
      if (viewDrag) return;
      focusCanvasCard(card);
      try { stage.focus({ preventScroll: true }); } catch { stage.focus(); }
      const camera = getOntologyCamera(localState);
      viewDrag = { x: ev.clientX, y: ev.clientY, panX: camera.x, panY: camera.y, moved: false, pointerId: ev.pointerId ?? null };
      ev.preventDefault();
    };
    const onStageWheel = (ev) => {
      if (card._ontologyGraph?.mapV2 === true) {
        const inVisualGraph = Boolean(
          ev.target?.closest?.('.egd-ontology-visual-graph')
          || ev.target?.parentNode?.closest?.('.egd-ontology-visual-graph')
        );
        if (!inVisualGraph) ev.stopPropagation();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.target.closest('.egd-ontology-minimap, .egd-ontology-stage-mini-tools, .egd-ontology-stage-zoom-label')) return;
      hintUsed();
      card._ontologyApplyWheelDelta(ev.deltaX, ev.deltaY, { ctrlKey: ev.ctrlKey, metaKey: ev.metaKey });
    };
    body.addEventListener('wheel', (ev) => {
      if (!stage.contains(ev.target)) ev.stopPropagation();
    }, { capture: true, passive: false });
    const onStageKey = (ev) => {
      if (card._ontologyGraph?.mapV2 === true) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      const targetEl = ev.target?.nodeType === 3 ? ev.target.parentElement : ev.target;
      if (targetEl?.isContentEditable === true || targetEl?.closest?.('input, textarea, select, [contenteditable]')) return;
      let handled = true;
      const camera = getOntologyCamera(localState);
      if (ev.key === 'ArrowLeft') {
        camera.x += 36;
      } else if (ev.key === 'ArrowRight') {
        camera.x -= 36;
      } else if (ev.key === 'ArrowUp') {
        camera.y += 36;
      } else if (ev.key === 'ArrowDown') {
        camera.y -= 36;
      } else if (ev.key === '0') {
        resetOntologyCamera(camera, localState);
      } else {
        handled = false;
      }
      if (!handled) return;
      hintUsed();
      ev.preventDefault();
      ev.stopPropagation();
      if (card._ontologyGraph) renderOntologyMap(stage, card._ontologyGraph, localState);
    };

    const onMove = (ev) => {
      if (viewDrag) {
        const distance = Math.hypot(ev.clientX - viewDrag.x, ev.clientY - viewDrag.y);
        if (!viewDrag.moved) {
          if (distance <= 3) return;
          viewDrag.moved = true;
          hintUsed();
          if (viewDrag.pointerId != null) {
            try { stage.setPointerCapture(viewDrag.pointerId); } catch {}
          }
        }
        const camera = getOntologyCamera(localState);
        camera.x = viewDrag.panX + (ev.clientX - viewDrag.x);
        camera.y = viewDrag.panY + (ev.clientY - viewDrag.y);
        if (card._ontologyGraph) renderOntologyMap(stage, card._ontologyGraph, localState);
        stage.classList.add('egd-ontology-stage-panning');
      }
    };
    const onUp = () => {
      if (viewDrag?.moved) {
        localState.suppressNextSurfaceClick = true;
        setTimeout(() => { localState.suppressNextSurfaceClick = false; }, 0);
      }
      viewDrag = null;
      stage.classList.remove('egd-ontology-stage-panning');
    };
    function bindStage() {
      stage.addEventListener('click', onStageClick, { capture: true });
      stage.addEventListener('pointerdown', beginViewPan, { capture: true });
      stage.addEventListener('mousedown', beginViewPan, { capture: true });
      stage.addEventListener('wheel', onStageWheel, { capture: true, passive: false });
      stage.addEventListener('keydown', onStageKey);
      stage.addEventListener('mousemove', onMove, { capture: true });
      stage.addEventListener('mouseup', onUp, { capture: true });
      stage.addEventListener('pointermove', onMove, { capture: true });
      stage.addEventListener('pointerup', onUp, { capture: true });
      stage._ontologyReloadLog = loadGraph;
    }
    function unbindStage() {
      stage.removeEventListener('click', onStageClick, { capture: true });
      stage.removeEventListener('wheel', onStageWheel, { capture: true });
      stage.removeEventListener('keydown', onStageKey);
      stage.removeEventListener('pointerdown', beginViewPan, { capture: true });
      stage.removeEventListener('mousedown', beginViewPan, { capture: true });
      stage.removeEventListener('mousemove', onMove, { capture: true });
      stage.removeEventListener('mouseup', onUp, { capture: true });
      stage.removeEventListener('pointermove', onMove, { capture: true });
      stage.removeEventListener('pointerup', onUp, { capture: true });
      stage._ontologyReloadLog = null;
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    deskWindow.registerCleanup(() => {
      card.removeEventListener?.('keydown', onCardEscape);
      invalidateGraphFrames(card, localState._mapV2);
      closeQuickAddModal(false);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      unbindStage();
    });

    let notice = null;
    let loadGeneration = 0;
    let disposed = false;
    let bootRetryTimer = null;
    let bootRetryCount = 0;
    const BOOT_RETRY_DELAYS = [800, 1600, 3000];
    const clearBootRetry = () => {
      if (bootRetryTimer != null) { clearTimeout(bootRetryTimer); bootRetryTimer = null; }
    };
    const retireTimelineRead = () => {
      const v2 = localState._mapV2;
      if (!v2?.resourceTimelineLoading) return;
      v2.resourceTimelineGen = (v2.resourceTimelineGen || 0) + 1;
      v2.resourceTimelineLoading = false;
      // A failed automatic reload keeps the old DOM instead of rerendering.
      if (!disposed && stage.isConnected !== false) stage.querySelector?.('[data-testid="ontology-resource-timeline-loading"]')?.remove?.();
    };
    // Old render callbacks close over both the original stage and its state.
    // Keep that stage inert permanently, even after a later successful read.
    function revokeBinding() {
      if (!card._ontologyGraph) return;
      stage.hidden = stage.inert = true;
      stage.textContent = '';
      stage._egdHumanRenderKey = null;
      viewDrag = null;
      unbindStage();
      card._ontologyGraph = null;
      card._pendingQuotaSample = null;
      delete card._openResourceTimeline;
      delete card._setOntologyViewMode;
      if (frameGraphByState.has(localState)) invalidateGraphFrames(card, localState._mapV2);
      retireTimelineRead();
      retirePersonalState();
      closeQuickAddModal(false);
      // Only the choice between graph and list outlives the grant. The other
      // two views read more private records, so they lead back to one of these.
      const { viewMode, prevNonTimelineViewMode } = localState._mapV2 || {};
      const view = [viewMode, prevNonTimelineViewMode].find(mode => mode === 'graph' || mode === 'list') || 'graph';
      localState = { ...baseState(), _mapV2: { viewMode: view, prevNonTimelineViewMode: view } };
      card._ontologyState = localState;
    }
    function showLoadError(error) {
      notice?.remove();
      const hasMap = Boolean(card._ontologyGraph);
      const message = error?.code === 'ONTOLOGY_PROFILE_MISMATCH'
        ? ONTOLOGY_SURFACE_COPY.bridgeProfileMismatch
        : ontologyBindingFailed(error)
          ? '이 Firefox 프로필의 기억 지도 연결을 확인할 수 없습니다.'
          : hasMap ? ONTOLOGY_SURFACE_COPY.reloadGraphFailed : ONTOLOGY_SURFACE_COPY.bridgeLoadFailed;
      const errorThemed = recordLinks?.humanMapOn?.() === true && card.dataset?.ontologyHumanMap === 'true'; // EGDESK_ONTOLOGY_HUMAN_MAP (default off)
      notice = el('div', {
        class: 'egd-ontology-error', role: 'alert',
        style: { position: 'absolute', inset: 'auto', left: '50%', transform: 'translateX(-50%)',
          ...(hasMap ? { bottom: '12px', zIndex: '50' } : { top: '12px', zIndex: '20' }),
          display: 'flex', gap: '10px', alignItems: 'center', maxWidth: 'min(90%, 620px)', padding: '10px 14px',
          borderRadius: '8px', ...(errorThemed ? {} : { background: '#fff8f5', boxShadow: '0 2px 12px rgba(30, 38, 45, 0.18)' }) },
      }, el('span', {}, message), el('button', { type: 'button', onclick: () => { void loadGraph(); } }, '다시 시도'));
      body.appendChild(notice);
      recordLinks?.syncCalmEmptyStates?.(body); // EGDESK_FIRST_RUN_CALM_ONBOARDING (default off)
    }
    // Navigation history is private to the open card. Keep view coordinates
    // and identifiers only. Never capture a graph, a DOM subtree or evidence.
    const navigationOwner = Symbol();
    card._ontologyNavigation = () => {
      const v = localState._mapV2;
      if (!v || disposed || card._ontologyReloading || sourcesByCard.get(card)?.active ||
          !card._ontologyGraph || frameGraphByState.get(localState) !== card._ontologyGraph) return null;
      const view = {};
      for (const k of ['productFocus', 'humanSubjectId', 'graphSelectedNodeId', 'graphRelatedId', 'graphRelationKey', 'graphCardOpen',
        'viewMode', 'prevNonTimelineViewMode', 'debugMode', 'humanResourceTimeline', 'humanSelectedKey',
        'humanFilter', 'humanSliceFilter', 'humanMoreOpen', 'searchQuery']) view[k] = v[k];
      if (v.graphCamera) view.graphCamera = { x: v.graphCamera.x, y: v.graphCamera.y, zoom: v.graphCamera.zoom };
      return { id: card.id, owner: card._egdUndoOwnerToken || navigationOwner, view };
    };
    card._restoreOntologyNavigation = snapshot => {
      const now = card._ontologyNavigation();
      if (!now || snapshot?.owner !== now.owner || snapshot.id !== now.id || recordLinks?.humanMapOn?.() !== true) return false;
      const view = snapshot.view;
      if (view.productFocus && !recordLinks.mapV2Module?.()?.productConceptView?.(card._ontologyGraph, view.humanSubjectId, view.graphRelatedId)) return false;
      cancelGraphPendingClick(localState._mapV2);
      Object.assign(localState._mapV2, view, { graphCamera: view.graphCamera ? { ...view.graphCamera } : null, _graphRelationOrder: null, resetHumanScroll: true });
      card._ontologyRender();
      if (view.humanResourceTimeline) card._openResourceTimeline?.();
      return true;
    };
    // A successful navigation can still be off screen, or have another
    // card on top. Check the actual hit targets without moving the camera.
    card._ontologyEndpointsInView = ({ subjectId, relatedId }) => {
      const panel = stage.querySelector?.('[data-testid="ontology-visual-graph"][data-product-view="true"]');
      if (!panel || panel.dataset.selectedNodeId !== subjectId) return false;
      const nodes = Array.from(panel.querySelectorAll('[data-testid="ontology-graph-node"]'));
      return [subjectId, relatedId].filter(Boolean).every(id => {
        const node = nodes.find(n => n.dataset.nodeId === id);
        const r = node?.querySelector?.('.egd-ontology-graph-node-dot')?.getBoundingClientRect?.();
        if (!r || !r.width || !r.height) return false;
        const win = card.ownerDocument?.defaultView;
        // Firefox chrome can resolve elementFromPoint outside the window.
        if (!win || r.left < 0 || r.top < 0 || r.right > win.innerWidth || r.bottom > win.innerHeight) return false;
        const hit = card.ownerDocument.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(hit && node.contains(hit));
      });
    };
    card._ontologyProductFocus = () => {
      const graph = card._ontologyGraph;
      const v2 = localState._mapV2;
      if (!graph || disposed || card._ontologyReloading || sourcesByCard.get(card)?.active ||
          !boundProfiles.has(graph) || frameGraphByState.get(localState) !== graph ||
          recordLinks?.humanMapOn?.() !== true || v2?.viewMode !== 'graph' || v2.debugMode ||
          stage?.hidden || stage?.isConnected === false) return null;
      const panel = stage.querySelector?.('[data-testid="ontology-visual-graph"]');
      if (panel?.dataset?.productView !== 'true') return null;
      const subjectId = panel.dataset.selectedNodeId;
      const relatedId = v2.graphRelatedId || null;
      const view = recordLinks.mapV2Module?.()?.productConceptView?.(graph, subjectId, relatedId);
      if (!view || subjectId !== v2.humanSubjectId) return null;
      const rows = panel.querySelectorAll?.('[data-testid="ontology-graph-relation"]') || [];
      const relations = [];
      for (const row of rows) {
        if (relatedId && row.dataset.peer !== relatedId) continue;
        for (const { source, target, relation } of productLinksByButton.get(row) || []) {
          if (!view.edges.some(e => e.source === source && e.target === target && e.relation === relation)) continue;
          relations.push({ source, target, relation });
          if (relations.length >= 8) break;
        }
        if (relations.length >= 8) break;
      }
      if (relatedId && !relations.length) return null;
      return { subjectId, ...(relatedId ? { relatedId } : {}), relations };
    };
    const loadGraph = async ({ diagnosticOnly = false, refreshGen = null, continuing = null, preparedGraph = null, productFocus = null } = {}) => {
      if (disposed) return;
      const sources = sourcesByCard.get(card);
      if (sources?.active && sources.allowed()) {
        // A background notification may ask for a new personal graph. Wait
        // for the person to return before replacing that graph or its links.
        sources.reloadPending = true;
        return;
      }
      if (sources?.active) sources.remove();
      // OFF invalidated the first response before a model existed. Replace it
      // once for diagnostics; never retry an already visible startup error.
      if (diagnosticOnly && (notice || card._ontologyGraph || disposed)) return;
      if (sources) {
        sources.reloadPending = false;
        sources.wiki.disabled = true;
      }
      clearBootRetry();
      const generation = ++loadGeneration;
      retireTimelineRead();
      // A consecutive explicit reload can receive a post-write sample while
      // its base is pending. No graph authority or extra read is granted.
      if (refreshGen != null && continuing && continuing === card._pendingQuotaSample) {
        const v2 = localState._mapV2;
        const displayed = continuing.graph;
        continuing.current = () => !disposed && generation === loadGeneration && card._ontologyReloading
          && stage.isConnected !== false && card._ontologyGraph === displayed && card._ontologyState === localState
          && v2.humanResourceTimeline && !v2.debugMode && refreshGen === v2.resourceTimelineGen;
      }
      invalidateGraphFrames(card, localState._mapV2);
      card._ontologyReloading = true;
      if (card._ontologyGraph === null) {
        notice?.remove();
        // 가려 둔 무대 대신 같은 틀에 담는다. 다시 읽을 때도 처음 읽을 때와 같은 모양으로 기다린다.
        notice = el('div', { class: 'egd-ontology-stage', role: 'status' }, loadingLine());
        body.appendChild(notice);
      }
      try {
        const expectedProfile = boundProfiles.get(card._ontologyGraph);
        const graph = preparedGraph && boundProfiles.has(preparedGraph) &&
          (!expectedProfile || boundProfiles.get(preparedGraph) === expectedProfile)
          ? preparedGraph : await loadOntologyGraph({ expectedProfile });
        if (disposed || generation !== loadGeneration) return;
        card._ontologyReloading = false;
        const previous = card._ontologyGraph;
        if (previous === null) {
          stage.remove();
          stage = createStage();
          body.appendChild(stage);
          bindStage();
        }
        const mapV2 = !diagnosticOnly && graph?.mapV2 === true && recordLinks?.humanMapOn?.() === true ? recordLinks.mapV2Module?.() : null;
        const current = localState._mapV2;
        // The concept being read can have left the memory since. Only that focus is let go then; the map stays open.
        if (!productFocus && current?.productFocus && (previous === null ? current === restoredMap : mapV2)) {
          const available = mapV2?.productConceptView?.(graph, current.humanSubjectId);
          if (!available) {
            Object.assign(current, { productFocus: false, humanSubjectId: null, graphSelectedNodeId: null,
              graphRelatedId: null, graphRelationKey: null, _graphRelationOrder: null, graphCardOpen: false, graphCamera: null });
          } else if (!available.nodes.some(node => node.id === current.graphRelatedId)) {
            current.graphRelatedId = null;
            current.graphRelationKey = null;
            current._graphRelationOrder = null;
          }
        }
        const requested = productFocus || (current?.productFocus && current.viewMode === 'graph' && !current.debugMode
          ? { subjectId: current.humanSubjectId, relatedId: current.graphRelatedId } : null);
        if (requested && !mapV2?.productConceptView?.(graph, requested.subjectId, requested.relatedId)) {
          revokeBinding();
          throw Object.assign(new Error('Concept unavailable'), { code: 'ONTOLOGY_PROFILE_UNAVAILABLE' });
        }
        if (productFocus) {
          for (const key of ['pendingConceptId', 'pendingShowConceptId', 'pendingSnapshotId', 'pendingWorldLoopFocus', 'pendingFactIds', 'recordFocus']) delete localState[key];
          const v = localState._mapV2 ||= {};
          cancelGraphPendingClick(v);
          Object.assign(v, {
            productFocus: true, humanSubjectId: productFocus.subjectId, graphSelectedNodeId: productFocus.subjectId,
            graphRelatedId: productFocus.relatedId || null, graphRelationKey: null, _graphRelationOrder: null, graphCardOpen: true, viewMode: 'graph',
            prevNonTimelineViewMode: 'graph', debugMode: false, humanResourceTimeline: false, graphCamera: null,
            humanSelectedKey: null, pendingHumanFocus: null, humanFilter: 'all', humanSliceFilter: 'all',
            searchQuery: '', humanMoreOpen: false, resetHumanScroll: true,
          });
        }
        if (graph?.readerOnly !== true && typeof mapV2?.filterProhibitedGraph === 'function') frameGraphByState.set(localState, graph);
        discardPersonalPinUndo(localState._mapV2, stage);
        try { renderOntologyMap(stage, graph, localState); }
        catch (error) {
          frameGraphByState.delete(card._ontologyState);
          if (previous) {
            try { renderOntologyMap(stage, previous, localState); } catch {}
          }
          throw error;
        }
        card._ontologyGraph = graph;
        cancelGraphPendingClick(localState._mapV2);
        const authorized = frameGraphByState.get(localState) === graph;
        if (authorized && graph.wikiReaderAvailable === true && localState._mapV2 && mapV2.ONTOLOGY_HUMAN_MAP_TEXT?.reader) {
          const currentSources = sourcesByCard.get(card);
          if (currentSources) currentSources.wiki.disabled = false;
          else mountOntologySources(card, body, stage, mapV2, retireTimelineRead, revokeBinding, showLoadError);
        } else sourcesByCard.get(card)?.remove();
        // Either fresh read satisfies immediate focus; only an approved one grants links.
        if ((authorized || diagnosticOnly || graph?.readerOnly === true) && localState._mapV2) localState._mapV2.lastAutoReloadAt = Date.now();
        if (authorized && recordLinks.syncGraphFrameLinks) {
          const subjects = new Set(mapV2.buildOntologyHumanModel(graph).topics.map(t => t.id));
          recordLinks.syncGraphFrameLinks(graphFrameEdges(mapV2, graph, subjects));
        }
        bootRetryCount = 0;
        notice?.remove();
        notice = null;
        const v2 = localState._mapV2;
        if (refreshGen != null && refreshGen === v2?.resourceTimelineGen && authorized
          && v2.humanResourceTimeline && !v2.debugMode && stage.isConnected !== false) {
          // Use the loader installed by the accepted graph, not the old menu closure.
          card._openResourceTimeline();
          const pending = card._pendingQuotaSample;
          if (pending && pending.graph === previous) {
            // Only consecutive, explicitly accepted timeline generations may
            // follow a write. Unrelated base replacements break this chain.
            pending.graph = graph;
            const reader = v2.resourceTimelineGen;
            pending.current = () => !disposed && generation === loadGeneration && stage.isConnected !== false
              && card._ontologyGraph === graph && frameGraphByState.get(localState) === graph
              && v2.humanResourceTimeline && !v2.debugMode && reader === v2.resourceTimelineGen;
          }
        }
      } catch (error) {
        if (disposed || generation !== loadGeneration) return;
        sourcesByCard.get(card)?.remove();
        const isTerminalAuth = ontologyBindingFailed(error);
        if (isTerminalAuth) revokeBinding();
        if (frameGraphByState.has(localState)) invalidateGraphFrames(card, localState._mapV2);
        if (!card._ontologyGraph) stage.textContent = '';
        showLoadError(error);
        if (!diagnosticOnly && !card._ontologyGraph && !isTerminalAuth && bootRetryCount < BOOT_RETRY_DELAYS.length) {
          const delay = BOOT_RETRY_DELAYS[bootRetryCount++];
          bootRetryTimer = setTimeout(() => {
            bootRetryTimer = null;
            if (!disposed && !card._ontologyGraph && generation === loadGeneration) void loadGraph();
          }, delay);
        }
      } finally {
        if (generation === loadGeneration) card._ontologyReloading = false;
      }
    };
    card._invalidateOntologyHumanMap = () => {
      const interruptedRetry = card._ontologyReloading && card._ontologyGraph === null;
      sourcesByCard.get(card)?.remove();
      const generation = ++loadGeneration;
      retireTimelineRead();
      clearBootRetry();
      card._ontologyReloading = false;
      invalidateGraphFrames(card, localState._mapV2);
      if (!disposed && interruptedRetry) showLoadError({ code: 'ONTOLOGY_PROFILE_UNAVAILABLE' });
      if (localState._mapV2) localState._mapV2.lastAutoReloadAt = Date.now();
      return () => !disposed && generation === loadGeneration;
    };
    card._ontologyReload = loadGraph;
    card._ontologyBindingLost = error => {
      if (disposed || !ontologyBindingFailed(error)) return;
      invalidateGraphFrames(card, localState._mapV2);
      revokeBinding();
      showLoadError(error);
    };
    bindStage();
    card._renderUnifiedOntologyDebug = (host, nextGraph) => { // EGDESK_UNIFIED_DEBUG_DRAWER (default off)
      const graph = nextGraph || card._ontologyGraph;
      if (disposed || !host || !graph || graph !== card._ontologyGraph) return false;
      host._unifiedDebugDrawerHost = true;
      // The card stays on screen beside the drawer and keeps its own reader.
      const debugState = { ...localState, _mapV2: { ...(localState._mapV2 || {}), debugMode: true, _releaseReader: null } };
      delete debugState._mapV2._stopVisualGraphDrag;
      delete debugState._mapV2._stopVisualGraphCardEsc;
      return renderOntologyMapV2(host, graph, debugState);
    };
    function retirePersonalState() {
      const v2 = localState._mapV2;
      if (v2) {
        cancelGraphPendingClick(v2);
        try { v2._stopVisualGraphDrag?.(); } catch { /* ignore */ }
        try { v2._stopVisualGraphCardEsc?.(); } catch { /* ignore */ }
        v2._stopGraphLinks?.();
        v2._stopGraphLinks = null;
        try { v2._releaseReader?.(); } catch { /* ignore */ }
        v2._releaseReader = null;
        v2.reloading = false;
        v2.reloadingGraph = null;
        v2.graphResourceGen = (v2.graphResourceGen || 0) + 1;
        for (const key of ['copiedTimer', 'copiedItemTimer', 'agentWikiNoticeTimer', 'agentWikiSearchTimer']) {
          if (v2[key] != null) { try { clearTimeout(v2[key]); } catch {} v2[key] = null; }
        }
        v2.agentWikiGen = (v2.agentWikiGen || 0) + 1;
        v2.agentWikiInspectGen = (v2.agentWikiInspectGen || 0) + 1;
        v2.upkeepGen = (v2.upkeepGen || 0) + 1;
      }
      const seenConflict = conflictVisSeen.get(localState);
      if (seenConflict?.timerId != null) {
        try { clearTimeout(seenConflict.timerId); } catch {}
        seenConflict.timerId = null;
        seenConflict.timer = false;
      }
      card._ontoSinceWatchCleanup?.();
      card._mapV2Cleanup?.();
      delete card._ontoSinceWatch;
      delete card._ontoSinceWatchCleanup;
      delete card._mapV2Cleanup;
      card._mapV2RefreshBound = false;
    }
    deskWindow.registerCleanup(() => {
      disposed = true;
      card._ontologyDisposed = true;
      sourcesByCard.get(card)?.remove();
      loadGeneration += 1;
      retireTimelineRead();
      clearBootRetry();
      retirePersonalState();
    });
    void loadGraph({ preparedGraph: options?.preparedGraph, productFocus: options?.productFocus });

    return card;
  }

  // Read through the same profile-bound endpoint as a human. Never create a
  // shell or move an existing card until both endpoints have been verified.
  spawnOntologyMapCard.prepareProduct = async ({ subjectId, relatedId, expectedProfile }, existing = null) => {
    const mapV2 = recordLinks?.humanMapOn?.() && recordLinks.mapV2Module?.();
    const prior = existing?._ontologyGraph;
    const canApply = () => recordLinks?.humanMapOn?.() === true && (!existing ||
      (prior && boundProfiles.has(prior) && prior === existing._ontologyGraph && !existing._ontologyReloading &&
        !existing._ontologyDisposed && !sourcesByCard.get(existing)?.active && existing.isConnected !== false));
    if (!mapV2?.productConceptView || !canApply() || (existing && expectedProfile && boundProfiles.get(prior) !== expectedProfile)) return null;
    let graph;
    try { graph = await loadOntologyGraph({ expectedProfile: expectedProfile || boundProfiles.get(prior) }); }
    catch (error) {
      if (canApply()) existing?._ontologyBindingLost?.(error);
      return null;
    }
    if (!canApply() || !graph?.mapV2 || !boundProfiles.has(graph) || !mapV2.productConceptView(graph, subjectId, relatedId)) return null;
    const productFocus = { subjectId, ...(relatedId ? { relatedId } : {}) };
    let applied = false;
    return (placement = null) => {
      if (applied || !canApply()) return null;
      applied = true;
      if (!existing) return spawnOntologyMapCard({ subjectId }, { preparedGraph: graph, productFocus, ...(placement ? { placement } : {}) });
      void existing._ontologyReload({ preparedGraph: graph, productFocus });
      return existing;
    };
  };

  spawnOntologyMapCard.readGraph = () => loadOntologyGraph(); // EGDESK_MEMORY_USED_FACTS: the list under an answer reads the memory the way this window does
  spawnOntologyMapCard.dismissUpkeepNotice = dismissUpkeepNotice; // EGDESK_MEMORY_UPKEEP: the line on the desk confirms a notice the way this window does
  spawnOntologyMapCard.renderVpcProvenanceChip = renderVpcProvenanceChip;
  spawnOntologyMapCard.renderVpcCandidateBadge = renderVpcCandidateBadge;
  return { spawnOntologyMapCard, fileConcepts };
}
