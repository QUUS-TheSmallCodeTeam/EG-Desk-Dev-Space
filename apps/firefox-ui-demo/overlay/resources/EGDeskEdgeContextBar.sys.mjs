// EGDeskEdgeContextBar.sys.mjs
// Option 1 ("1안"): Pure viewport-edge contextual bar anchored at top-center.
// Replaces per-card floating Layer-2 chrome bars with a single selected-card remote.
// Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible.

export const EDGE_CONTEXT_BAR_FLAG = 'EGDESK_EDGE_CONTEXT_BAR';
export const EDGE_CONTEXT_BAR_CAPABILITY = 'edgeContextBar';
export const EDGE_CONTEXT_BAR_ROOT_ATTR = 'data-egd-edge-context-bar';
export const EDGE_CONTEXT_BAR_ID = 'egd-edge-context-bar';

export const WORLD_FIXED_CANVAS_FLAG = 'EGDESK_WORLD_FIXED_CANVAS';
export const WORLD_FIXED_CANVAS_CAPABILITY = 'worldFixedCanvas';
export const WORLD_FIXED_CANVAS_ROOT_ATTR = 'data-egd-world-fixed-canvas';

const KIND_META = Object.freeze({
  browser: Object.freeze({ icon: '🌐', label: '브라우저' }),
  chat: Object.freeze({ icon: '💬', label: '채팅' }),
  files: Object.freeze({ icon: '📁', label: '파일' }),
  terminal: Object.freeze({ icon: '⌨️', label: '터미널' }),
  memo: Object.freeze({ icon: '📝', label: '메모' }),
  widget: Object.freeze({ icon: '▦', label: '위젯' }),
  card: Object.freeze({ icon: '▢', label: '카드' }),
});

/**
 * Pure helper: infer card kind from DOM element or plain descriptor.
 * @param {object|null} card
 * @returns {'browser'|'chat'|'files'|'terminal'|'memo'|'widget'|'shape'|'card'}
 */
export function describeSelectedCardKind(card) {
  if (!card) return 'card';
  const kindAttr = String(
    card.dataset?.cardKind
    || card.getAttribute?.('data-card-kind')
    || card.kind
    || '',
  ).trim().toLowerCase();
  const hasClass = (cls) => Boolean(card.classList?.contains?.(cls));
  const id = String(card.id || '').toLowerCase();
  if (hasClass('egd-canvas-shape')) return 'shape';

  if (kindAttr === 'browser' || hasClass('egd-browser-card') || id.includes('browser')) return 'browser';
  if (kindAttr === 'chat' || hasClass('egd-chat-card') || id.includes('chat')) return 'chat';
  if (kindAttr === 'files' || kindAttr === 'file' || hasClass('egd-files-card') || id.includes('files')) return 'files';
  if (kindAttr === 'terminal' || hasClass('egd-terminal-card') || id.includes('terminal')) return 'terminal';
  if (kindAttr === 'memo' || kindAttr === 'note' || hasClass('egd-memo-card') || id.includes('memo')) return 'memo';
  if (kindAttr === 'widget' || hasClass('egd-widget-card') || id.includes('widget')) return 'widget';
  return 'card';
}

export function getEdgeContextKindMeta(kind) {
  return KIND_META[kind] || KIND_META.card;
}

/**
 * Pure helper: build the view model for the top-center contextual bar.
 * @param {Array<object>} selectedCards
 * @param {object} [opts]
 * @returns {object}
 */
export function resolveEdgeContextBarModel(selectedCards = [], opts = {}) {
  const list = Array.isArray(selectedCards) ? selectedCards.filter(Boolean) : [];
  if (list.length === 0) {
    return {
      open: false,
      mode: 'hidden',
      count: 0,
      cardId: null,
      kind: 'card',
      icon: KIND_META.card.icon,
      title: '',
      url: '',
      canBack: false,
      canForward: false,
      canReload: false,
      canSideDock: false,
      isFocused: false,
      isCollapsed: false,
    };
  }
  if (list.length > 1) {
    return {
      open: true,
      mode: 'multi',
      count: list.length,
      cardId: null,
      kind: 'card',
      icon: '▦',
      title: `${list.length}개 선택됨`,
      url: '',
      canBack: false,
      canForward: false,
      canReload: false,
      canSideDock: false,
      isFocused: false,
      isCollapsed: false,
    };
  }

  const card = list[0];
  const cardId = String(card.id || card.getAttribute?.('data-card-id') || '').trim() || null;
  const kind = describeSelectedCardKind(card);
  const meta = getEdgeContextKindMeta(kind);
  const getTitle = typeof opts.getTitle === 'function' ? opts.getTitle : () => '';
  const getUrl = typeof opts.getUrl === 'function' ? opts.getUrl : () => '';
  const getBrowserState = typeof opts.getBrowserState === 'function' ? opts.getBrowserState : () => ({});
  const canSideDockFn = typeof opts.canSideDock === 'function' ? opts.canSideDock : () => false;
  const isFocusedFn = typeof opts.isFocused === 'function' ? opts.isFocused : () => false;
  const isCollapsedFn = typeof opts.isCollapsed === 'function' ? opts.isCollapsed : () => false;

  const rawTitle = String(
    (kind === 'shape' ? card.title : '')
    || getTitle(card)
    || card.getAttribute?.('aria-label')
    || card.dataset?.cardTitle
    || card.title
    || meta.label,
  ).trim();
  const browserState = kind === 'browser' ? (getBrowserState(card) || {}) : {};
  const url = kind === 'browser' ? String(getUrl(card) || browserState.url || '').trim() : '';

  return {
    open: true,
    mode: 'single',
    count: 1,
    cardId,
    kind,
    icon: meta.icon,
    title: rawTitle || meta.label,
    url,
    canBack: Boolean(kind === 'browser' && browserState.canBack),
    canForward: Boolean(kind === 'browser' && browserState.canForward),
    canReload: kind === 'browser',
    canSideDock: kind !== 'browser' && Boolean(canSideDockFn(card)),
    isFocused: Boolean(isFocusedFn(card)),
    isCollapsed: Boolean(isCollapsedFn(card)),
  };
}

/**
 * Check whether Option 1 world-fixed canvas mode is active on the root element.
 */
export function isWorldFixedCanvasActive(root) {
  if (!root || typeof root.getAttribute !== 'function') return false;
  const attr = root.getAttribute(WORLD_FIXED_CANVAS_ROOT_ATTR);
  return attr === '1' || attr === 'true';
}

const CARD_HEAD_SELECTOR = '.egd-desk-window-header, .egd-chat-card-header, .egd-card-header'; // 임시 이름

/**
 * Check whether Option 1 top-center contextual bar is active on the root element.
 */
export function isEdgeContextBarActive(root) {
  if (!root || typeof root.getAttribute !== 'function') return false;
  const attr = root.getAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR);
  return attr === '1' || attr === 'true';
}

function isCurrentBarControl(control, contentEl) {
  if (!control || control.isConnected === false || !contentEl || contentEl.isConnected === false) return false;
  if (typeof contentEl.contains === 'function') return contentEl.contains(control);
  for (let parent = control.parentNode; parent; parent = parent.parentNode) {
    if (parent === contentEl) return true;
  }
  return false;
}

function makeButton(doc, contentEl, {
  className,
  testId,
  label,
  text,
  icon = null,
  onClick,
}) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = `egd-ecb-btn ${className || ''}`.trim();
  if (testId) btn.setAttribute('data-testid', testId);
  if (label) {
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  if (icon) btn.appendChild(icon);
  else btn.textContent = text;
  if (typeof onClick === 'function') {
    btn.addEventListener('click', (ev) => {
      try { ev.stopPropagation?.(); } catch {}
      if (isCurrentBarControl(btn, contentEl)) onClick(ev);
    });
  }
  return btn;
}

/**
 * Create and mount the single top-center viewport-edge contextual bar controller.
 */
export function createEdgeContextBar(opts = {}) {
  const doc = opts.document || null;
  const getHostParent = typeof opts.getHostParent === 'function'
    ? opts.getHostParent
    : () => doc?.body || doc?.documentElement || null;
  const getSelectedCards = typeof opts.getSelectedCards === 'function' ? opts.getSelectedCards : () => [];
  const actions = opts.actions || {};

  let barEl = null;
  let contentEl = null;
  let urlInputEl = null;
  let titleElRef = null; // 임시 이름
  let stateBtns = {}; // 임시 이름: 같은 카드가 선택된 동안 이름·활성만 바뀌는 단추
  let headObserver = null; // 임시 이름
  let observedHead = null; // 임시 이름
  let viewObserver = null; // 임시 이름
  let observedCard = null; // 임시 이름
  let cardAway = false; // 임시 이름
  let rowObserver = null;
  let observedRow = null;
  let titleSeen = null; // null until the head has been looked at
  let observedTitle = null;
  let shownCard = null;
  let currentModel = resolveEdgeContextBarModel([]);
  let destroyed = false;
  let lastRenderKey = '';
  let activeOwner = null; // 임시 이름: 현재 렌더된 바 조작부의 소유 참조(노드·집합)

  const isUrlFocused = () => Boolean(urlInputEl && doc?.activeElement === urlInputEl);
  const readSelectedNodes = () => {
    const raw = getSelectedCards();
    return Array.isArray(raw) ? raw.filter(Boolean) : [];
  };
  const sameNodeSet = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const set = new Set(a);
    return b.every((node) => set.has(node));
  };
  const isNodeHidden = (node) => Boolean(node?.hidden === true || node?.dataset?.egdEntityFrameHidden === 'true');
  // The selected card's name can settle or change after the bar opened (a map being built, a memo renamed, a page loaded).
  const observeHead = (card) => {
    const head = card?.querySelector?.(CARD_HEAD_SELECTOR) || null;
    if (head === observedHead) return;
    try { headObserver?.disconnect(); } catch {}
    observedHead = null;
    const Observer = doc?.defaultView?.MutationObserver;
    if (!head || typeof Observer !== 'function') return;
    headObserver ||= new Observer(() => { if (!destroyed) sync(); });
    try { headObserver.observe(head, { childList: true, characterData: true, subtree: true }); observedHead = head; } catch {}
  };
  // Its address field and 닫기 would act on a card nobody sees: the bar waits while the card is out of view, unless the keyboard is in it.
  // A card whose own head holds the same things needs no bar while that head is on the screen.
  const applyView = () => {
    if (!barEl || !currentModel.open) return;
    const held = Boolean(shownCard && opts.headHoldsActions?.(shownCard)) && titleSeen !== false;
    const wait = (cardAway || held) && currentModel.mode === 'single' && !(doc.activeElement && barEl.contains?.(doc.activeElement));
    barEl.hidden = wait;
    barEl.setAttribute('data-open', wait ? '0' : '1');
  };
  const observeView = (card) => {
    if (card === observedCard) return;
    try { viewObserver?.disconnect(); } catch {}
    observedCard = null;
    cardAway = false;
    const Observer = doc?.defaultView?.IntersectionObserver;
    if (!card || typeof Observer !== 'function') return;
    viewObserver ||= new Observer((entries) => {
      const last = entries.filter(entry => entry.target === observedCard).pop();
      if (destroyed || !last) return;
      cardAway = !last.isIntersecting;
      applyView();
    }, { rootMargin: '-52px 0px 0px 0px' }); // under the rail is out of view too
    try { viewObserver.observe(card); observedCard = card; } catch {}
  };
  // The head of a long card can be off the screen while the card is not: the bar is there then. A browser card also has its own back, forward and
  // address; the bar repeats them only while that row is off the screen, and the sheet hides them otherwise.
  // What counts is how much of the height is seen: a head that runs out at the side is still there to press.
  const observeRow = (card, kind) => {
    const title = card && !card.classList?.contains?.('egd-chat-card') ? card.querySelector?.('.egd-desk-window-titlebar') || card.querySelector?.('.egd-card-header') || null : null;
    const row = kind === 'browser' ? card?.querySelector?.('.egd-desk-window-toolbar') || null : null;
    if (row === observedRow && title === observedTitle) return;
    try { rowObserver?.disconnect(); } catch {}
    observedRow = observedTitle = null;
    titleSeen = null;
    barEl?.removeAttribute('data-card-row-seen');
    const Observer = doc?.defaultView?.IntersectionObserver;
    if ((!row && !title) || typeof Observer !== 'function') return;
    rowObserver ||= new Observer((entries) => {
      if (destroyed || !barEl) return;
      for (const entry of entries) {
        const part = entry.intersectionRect?.height / entry.boundingClientRect?.height;
        const seen = entry.isIntersecting && !(part < (entry.target === observedTitle ? 0.5 : 0.9));
        if (entry.target === observedTitle) titleSeen = seen;
        else if (entry.target === observedRow) {
          if (seen) barEl.setAttribute('data-card-row-seen', '1');
          else barEl.removeAttribute('data-card-row-seen');
        }
      }
      applyView();
    }, { rootMargin: '-52px 0px 0px 0px', threshold: Array.from({ length: 21 }, (_, i) => i / 20) }); // under the rail is off the screen too
    try { if (title) { rowObserver.observe(title); observedTitle = title; } if (row) { rowObserver.observe(row); observedRow = row; } } catch {}
  };
  const setButton = (btn, label, text) => {
    if (!btn || btn.textContent === text) return;
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.textContent = text;
  };
  // What changes while the same card stays selected is changed in place: a rebuild would drop a press or the keyboard focus.
  const applyCardState = (model) => {
    if (urlInputEl && !isUrlFocused() && urlInputEl.value !== model.url) urlInputEl.value = model.url;
    if (titleElRef && titleElRef.textContent !== model.title) {
      titleElRef.textContent = model.title;
      titleElRef.title = model.title;
    }
    for (const { button, source } of stateBtns.memo || []) {
      const words = source.dataset?.barWords || source.textContent;
      setButton(button, words, words);
      button.disabled = source.disabled;
      if (button.hidden !== (source.hidden === true)) button.hidden = source.hidden === true; // an empty note has nothing to be done with
      for (const key of ['aria-pressed', 'aria-haspopup', 'aria-expanded']) {
        if (key === 'aria-expanded' && source.getAttribute('aria-haspopup') && actions.onMemoLinks && button.getAttribute(key) != null) continue;
        const value = source.getAttribute(key);
        if (value != null && button.getAttribute(key) !== value) button.setAttribute(key, value);
      }
    }
    const { back, forward, focus, min } = stateBtns;
    if (back && back.disabled !== !model.canBack) back.disabled = !model.canBack;
    if (forward && forward.disabled !== !model.canForward) forward.disabled = !model.canForward;
    setButton(focus, model.isFocused ? '집중 보기 종료' : '집중 보기', model.isFocused ? '집중 보기 종료' : '집중 보기');
    setButton(min, model.isCollapsed ? '펼치기' : '최소화', model.isCollapsed ? '펼치기' : '최소화');
  };
  const clearContent = () => {
    urlInputEl = null;
    titleElRef = null;
    stateBtns = {};
    if (!contentEl) return;
    while (contentEl.firstChild) contentEl.removeChild(contentEl.firstChild);
  };
  const invalidateRenderState = ({ clearDom = false } = {}) => {
    lastRenderKey = '';
    activeOwner = null;
    urlInputEl = null;
    titleElRef = null;
    stateBtns = {};
    if (clearDom) clearContent();
  };
  const isOwnerBarLive = (owner) => Boolean(
    !destroyed
    && owner
    && owner === activeOwner
    && owner.bar === barEl
    && owner.content === contentEl
    && barEl
    && barEl.isConnected !== false
    && !barEl.hidden
    && currentModel.open
    && isEdgeContextBarActive(doc?.documentElement)
    && contentEl.isConnected !== false
    && contentEl.parentNode === barEl,
  );
  const isSingleOwnerCurrent = (owner, inputEl = null) => {
    if (!isOwnerBarLive(owner) || owner.mode !== 'single' || currentModel.mode !== 'single') return false;
    if (currentModel.cardId !== owner.id) return false;
    if (inputEl && (inputEl !== urlInputEl || !isCurrentBarControl(inputEl, contentEl))) return false;
    const node = owner.node;
    if (!node || node.isConnected === false || isNodeHidden(node)) return false;
    const liveNodes = readSelectedNodes();
    if (liveNodes.length !== 1 || liveNodes[0] !== node) return false;
    const liveId = String(node.id || node.getAttribute?.('data-card-id') || '').trim() || null;
    if (liveId !== owner.id) return false;
    if (typeof doc?.getElementById === 'function' && owner.id) {
      const byId = doc.getElementById(owner.id);
      if (byId && byId !== node) return false;
      if (byId === null && node.isConnected === true) {
        if (node.id || opts.resolveCard?.(owner.id) !== node) return false;
      }
    }
    return true;
  };
  const isMultiOwnerCurrent = (owner) => {
    if (!isOwnerBarLive(owner) || owner.mode !== 'multi' || currentModel.mode !== 'multi') return false;
    return sameNodeSet(readSelectedNodes(), owner.nodes);
  };
  const runIfCurrent = (owner, fn, { inputEl = null, multi = false } = {}) => {
    const ok = multi ? isMultiOwnerCurrent(owner) : isSingleOwnerCurrent(owner, inputEl);
    if (!ok) {
      if (!destroyed) sync();
      return false;
    }
    fn();
    return true;
  };

  const ensureBar = () => {
    if (destroyed || !doc || typeof doc.createElement !== 'function') return null;
    const contentAttached = Boolean(
      barEl
      && contentEl
      && (typeof barEl.contains === 'function' ? barEl.contains(contentEl) : (!contentEl.parentNode || contentEl.parentNode === barEl)),
    );
    if (barEl && barEl.isConnected !== false && contentAttached) return barEl;
    if (barEl && barEl.isConnected !== false && !contentAttached) {
      // 외피는 남아 있는데 내부 루트가 분리·교체됨: 내부만 재구성하고 캐시를 무효화한다.
      contentEl = doc.createElement('div');
      contentEl.className = 'egd-ecb-inner';
      barEl.appendChild(contentEl);
      invalidateRenderState();
      return barEl;
    }
    const parent = getHostParent();
    if (!parent || typeof parent.appendChild !== 'function') return null;

    invalidateRenderState();
    barEl = doc.createElement('div');
    barEl.id = EDGE_CONTEXT_BAR_ID;
    barEl.setAttribute('data-testid', EDGE_CONTEXT_BAR_ID);
    barEl.setAttribute('role', 'toolbar');
    barEl.setAttribute('aria-label', '선택한 카드 컨트롤 바');
    barEl.setAttribute('data-open', '0');
    barEl.hidden = true;

    contentEl = doc.createElement('div');
    contentEl.className = 'egd-ecb-inner';
    barEl.appendChild(contentEl);

    // Prevent clicks on the bar from triggering canvas pan/deselect.
    barEl.addEventListener('pointerdown', (ev) => { try { ev.stopPropagation?.(); } catch {} });
    barEl.addEventListener('mousedown', (ev) => { try { ev.stopPropagation?.(); } catch {} });
    barEl.addEventListener('wheel', (ev) => { try { ev.stopPropagation?.(); } catch {} }, { passive: true });
    barEl.addEventListener('focusout', () => { Promise.resolve().then(applyView); });

    parent.appendChild(barEl);
    return barEl;
  };

  const renderModel = (model, selectedNodes = []) => {
    const bar = ensureBar();
    if (!bar || !contentEl) return;

    currentModel = model;
    if (!model.open) {
      bar.setAttribute('data-open', '0');
      bar.setAttribute('data-mode', 'hidden');
      bar.removeAttribute('data-card-id');
      bar.hidden = true;
      invalidateRenderState({ clearDom: true });
      lastRenderKey = 'hidden';
      return;
    }

    applyView();
    bar.setAttribute('data-mode', model.mode);
    bar.setAttribute('data-card-kind', model.kind || 'card');
    if (model.cardId) bar.setAttribute('data-card-id', model.cardId);
    else bar.removeAttribute('data-card-id');

    const farMemo = model.kind === 'memo' && !model.isCollapsed && !model.isFocused && opts.getZoom?.() <= 0.5;
    const renderKey = [
      farMemo,
      model.mode,
      model.count,
      model.cardId || '',
      model.kind || '',
      model.canSideDock ? '1' : '0',
    ].join('|');

    const singleNode = model.mode === 'single' ? (selectedNodes[0] || null) : null;
    const sameIdentity = activeOwner
      && activeOwner.bar === bar
      && activeOwner.content === contentEl
      && activeOwner.mode === model.mode
      && (model.mode === 'single' ? activeOwner.node === singleNode : sameNodeSet(activeOwner.nodes, selectedNodes));

    if (renderKey === lastRenderKey && sameIdentity) {
      applyCardState(model);
      return;
    }

    // Preserve focus only when user is editing the SAME browser card node's URL.
    if (model.mode === 'single' && model.kind === 'browser' && urlInputEl && isUrlFocused()
      && sameIdentity && activeOwner?.id === model.cardId) {
      return;
    }

    const owner = {
      bar,
      content: contentEl,
      mode: model.mode,
      kind: model.kind,
      id: model.cardId,
      node: singleNode,
      nodes: model.mode === 'multi' ? selectedNodes.slice() : (singleNode ? [singleNode] : []),
    };

    // 완성 후에만 lastRenderKey 와 activeOwner 를 확정한다(부분 실패가 다음 동일 키 재시도를 막지 않게).
    invalidateRenderState({ clearDom: true });
    try {
      if (model.mode === 'multi') {
        const badge = doc.createElement('span');
        badge.className = 'egd-ecb-multi-badge';
        badge.textContent = `${model.count}개 카드 선택됨`;
        contentEl.appendChild(badge);

        contentEl.appendChild(makeButton(doc, contentEl, {
          className: 'egd-ecb-btn-deselect',
          testId: 'egd-ecb-deselect',
          label: '선택 해제',
          text: '해제',
          onClick: () => runIfCurrent(owner, () => actions.onDeselectAll?.(), { multi: true }),
        }));
      } else {
        // Single-card mode
        const idGroup = doc.createElement('div');
        idGroup.className = 'egd-ecb-group egd-ecb-id-group';

        const iconEl = doc.createElement('span');
        iconEl.className = 'egd-ecb-kind-icon';
        iconEl.setAttribute('aria-hidden', 'true');
        const drawnIcon = singleNode ? opts.createKindIcon?.(singleNode) : null;
        if (drawnIcon) iconEl.appendChild(drawnIcon);
        else iconEl.textContent = model.icon;
        idGroup.appendChild(iconEl);

        const titleEl = doc.createElement('span');
        titleEl.className = 'egd-ecb-title';
        titleEl.setAttribute('data-testid', 'egd-ecb-title');
        titleEl.textContent = model.title;
        titleEl.title = model.title;
        titleElRef = titleEl;
        idGroup.appendChild(titleEl);

        contentEl.appendChild(idGroup);
        if (model.kind === 'browser') {
          const navGroup = doc.createElement('div');
          navGroup.className = 'egd-ecb-group egd-ecb-nav-group';

          const backBtn = makeButton(doc, contentEl, {
            className: 'egd-ecb-btn-back',
            testId: 'egd-ecb-back',
            label: '뒤로',
            text: '←',
            icon: opts.createIcon?.('back'),
            onClick: () => runIfCurrent(owner, () => actions.onBack?.(owner.id)),
          });
          stateBtns.back = backBtn;
          navGroup.appendChild(backBtn);

          const fwdBtn = makeButton(doc, contentEl, {
            className: 'egd-ecb-btn-forward',
            testId: 'egd-ecb-forward',
            label: '앞으로',
            text: '→',
            icon: opts.createIcon?.('forward'),
            onClick: () => runIfCurrent(owner, () => actions.onForward?.(owner.id)),
          });
          stateBtns.forward = fwdBtn;
          navGroup.appendChild(fwdBtn);

          navGroup.appendChild(makeButton(doc, contentEl, {
            className: 'egd-ecb-btn-reload',
            testId: 'egd-ecb-reload',
            label: '새로고침',
            text: '↻',
            icon: opts.createIcon?.('reload'),
            onClick: () => runIfCurrent(owner, () => actions.onReload?.(owner.id)),
          }));

          const urlInput = doc.createElement('input');
          urlInput.type = 'text';
          urlInput.className = 'egd-ecb-url-input';
          urlInput.setAttribute('data-testid', 'egd-ecb-url-input');
          urlInput.setAttribute('aria-label', '브라우저 주소');
          urlInput.placeholder = 'URL 또는 검색어 입력';
          urlInput.value = model.url || '';
          urlInput.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter') {
              ev.preventDefault();
              ev.stopPropagation();
              const next = String(urlInput.value || '').trim();
              if (next) runIfCurrent(owner, () => actions.onNavigate?.(owner.id, next), { inputEl: urlInput });
              try { urlInput.blur(); } catch {}
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              ev.stopPropagation();
              urlInput.value = currentModel.url || '';
              try { urlInput.blur(); } catch {}
            }
          });
          urlInputEl = urlInput;
          navGroup.appendChild(urlInput);
          contentEl.appendChild(navGroup);
        }

        const divider = doc.createElement('span');
        divider.className = 'egd-ecb-divider';
        divider.setAttribute('aria-hidden', 'true');
        contentEl.appendChild(divider);

        const actionGroup = doc.createElement('div');
        actionGroup.className = 'egd-ecb-group egd-ecb-action-group';

        // A drawn shape has no window to enlarge, fold or close: it can only be deleted.
        if (model.kind === 'shape') {
          actionGroup.appendChild(makeButton(doc, contentEl, { label: '지우기', text: '지우기',
            onClick: () => runIfCurrent(owner, () => actions.onDelete?.(owner.id)) }));
          contentEl.appendChild(actionGroup);
          lastRenderKey = renderKey;
          activeOwner = owner;
          return;
        }
        if (farMemo) {
          stateBtns.memo = [];
          for (const selector of ['.egd-memo-resolve', '.egd-memo-links', '.egd-memo-toggle']) {
            const source = singleNode.querySelector?.(selector);
            if (!source) continue;
            const button = makeButton(doc, contentEl, {
              onClick: () => runIfCurrent(owner, () => {
                if (!singleNode.contains(source) || source.disabled) return;
                if (selector === '.egd-memo-links' && actions.onMemoLinks) actions.onMemoLinks(singleNode, button);
                else source.click();
                sync();
              }),
            });
            stateBtns.memo.push({ button, source });
            actionGroup.appendChild(button);
          }
        }
        stateBtns.focus = makeButton(doc, contentEl, {
          className: 'egd-ecb-btn-focus',
          testId: 'egd-ecb-focus',
          onClick: () => runIfCurrent(owner, () => actions.onFocusToggle?.(owner.id)),
        });
        actionGroup.appendChild(stateBtns.focus);

        stateBtns.min = makeButton(doc, contentEl, {
          className: 'egd-ecb-btn-min',
          testId: 'egd-ecb-min',
          onClick: () => runIfCurrent(owner, () => actions.onMinimize?.(owner.id)),
        });
        actionGroup.appendChild(stateBtns.min);

        if (model.canSideDock) {
          actionGroup.appendChild(makeButton(doc, contentEl, {
            className: 'egd-ecb-btn-sidedock',
            testId: 'egd-ecb-sidedock',
            label: '사이드 패널에 고정',
            text: '사이드 패널',
            onClick: () => runIfCurrent(owner, () => actions.onSideDock?.(owner.id)),
          }));
        }

        actionGroup.appendChild(makeButton(doc, contentEl, {
          className: 'egd-ecb-btn-close',
          testId: 'egd-ecb-close',
          label: '닫기',
          text: '닫기',
          onClick: () => runIfCurrent(owner, () => actions.onClose?.(owner.id)),
        }));

        contentEl.appendChild(actionGroup);
        applyCardState(model);
      }
      lastRenderKey = renderKey;
      activeOwner = owner;
    } catch (err) {
      invalidateRenderState({ clearDom: true });
      throw err;
    }
  };

  const sync = () => {
    if (destroyed) return currentModel;
    const root = doc?.documentElement;
    if (!isEdgeContextBarActive(root)) {
      const hiddenModel = resolveEdgeContextBarModel([]);
      if (barEl) {
        barEl.setAttribute('data-open', '0');
        barEl.setAttribute('data-mode', 'hidden');
        barEl.removeAttribute('data-card-id');
        barEl.hidden = true;
      }
      invalidateRenderState({ clearDom: true });
      observeHead(null);
      observeView(null);
      observeRow(null);
      currentModel = hiddenModel;
      return hiddenModel;
    }
    const selectedNodes = readSelectedNodes();
    const model = resolveEdgeContextBarModel(selectedNodes, {
      getTitle: opts.getTitle,
      getUrl: opts.getUrl,
      getBrowserState: opts.getBrowserState,
      canSideDock: opts.canSideDock,
      isFocused: opts.isFocused,
      isCollapsed: opts.isCollapsed,
    });
    shownCard = model.mode === 'single' ? selectedNodes[0] : null;
    observeView(shownCard);
    observeRow(shownCard, model.kind);
    renderModel(model, selectedNodes);
    observeHead(model.mode === 'single' ? selectedNodes[0] : null);
    return model;
  };

  const destroy = () => {
    destroyed = true;
    observeHead(null);
    observeView(null);
    observeRow(null);
    invalidateRenderState({ clearDom: true });
    try { barEl?.remove?.(); } catch {}
    barEl = null;
    contentEl = null;
    urlInputEl = null;
  };

  return {
    sync,
    destroy,
    getElement: () => barEl,
    getModel: () => currentModel,
  };
}
