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
 * @returns {'browser'|'chat'|'files'|'terminal'|'memo'|'widget'|'card'}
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

  const rawTitle = String(
    getTitle(card)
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

/**
 * Check whether Option 1 top-center contextual bar is active on the root element.
 */
export function isEdgeContextBarActive(root) {
  if (!root || typeof root.getAttribute !== 'function') return false;
  const attr = root.getAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR);
  return attr === '1' || attr === 'true';
}

function makeButton(doc, {
  className,
  testId,
  label,
  text,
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
  btn.textContent = text;
  if (typeof onClick === 'function') {
    btn.addEventListener('click', (ev) => {
      try { ev.stopPropagation?.(); } catch {}
      onClick(ev);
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
  let currentModel = resolveEdgeContextBarModel([]);
  let destroyed = false;
  let lastRenderKey = '';

  const isUrlFocused = () => Boolean(urlInputEl && doc?.activeElement === urlInputEl);

  const ensureBar = () => {
    if (destroyed || !doc || typeof doc.createElement !== 'function') return null;
    if (barEl && barEl.isConnected !== false) return barEl;
    const parent = getHostParent();
    if (!parent || typeof parent.appendChild !== 'function') return null;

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

    parent.appendChild(barEl);
    return barEl;
  };

  const renderModel = (model) => {
    const bar = ensureBar();
    if (!bar || !contentEl) return;

    currentModel = model;
    if (!model.open) {
      bar.setAttribute('data-open', '0');
      bar.setAttribute('data-mode', 'hidden');
      bar.hidden = true;
      urlInputEl = null;
      lastRenderKey = 'hidden';
      return;
    }

    bar.hidden = false;
    bar.setAttribute('data-open', '1');
    bar.setAttribute('data-mode', model.mode);
    bar.setAttribute('data-card-kind', model.kind || 'card');
    if (model.cardId) bar.setAttribute('data-card-id', model.cardId);
    else bar.removeAttribute('data-card-id');

    const renderKey = [
      model.mode,
      model.count,
      model.cardId || '',
      model.kind || '',
      model.title || '',
      model.canSideDock ? '1' : '0',
      model.isFocused ? '1' : '0',
      model.canBack ? '1' : '0',
      model.canForward ? '1' : '0',
    ].join('|');

    // If only the URL changed while user is NOT typing in it, update input value in place.
    if (renderKey === lastRenderKey) {
      if (urlInputEl && !isUrlFocused() && urlInputEl.value !== model.url) {
        urlInputEl.value = model.url;
      }
      return;
    }

    // Preserve focus if user is currently editing this browser card's URL.
    if (model.mode === 'single' && model.kind === 'browser' && urlInputEl && isUrlFocused() && lastRenderKey.startsWith(`single|1|${model.cardId || ''}|browser|`)) {
      return;
    }

    lastRenderKey = renderKey;
    urlInputEl = null;
    while (contentEl.firstChild) contentEl.removeChild(contentEl.firstChild);

    if (model.mode === 'multi') {
      const badge = doc.createElement('span');
      badge.className = 'egd-ecb-multi-badge';
      badge.textContent = `${model.count}개 카드 선택됨`;
      contentEl.appendChild(badge);

      contentEl.appendChild(makeButton(doc, {
        className: 'egd-ecb-btn-deselect',
        testId: 'egd-ecb-deselect',
        label: '선택 해제',
        text: '해제',
        onClick: () => actions.onDeselectAll?.(),
      }));
      return;
    }

    // Single-card mode
    if (model.kind === 'browser') {
      const navGroup = doc.createElement('div');
      navGroup.className = 'egd-ecb-group egd-ecb-nav-group';

      const backBtn = makeButton(doc, {
        className: 'egd-ecb-btn-back',
        testId: 'egd-ecb-back',
        label: '뒤로',
        text: '←',
        onClick: () => actions.onBack?.(model.cardId),
      });
      if (!model.canBack) backBtn.disabled = true;
      navGroup.appendChild(backBtn);

      const fwdBtn = makeButton(doc, {
        className: 'egd-ecb-btn-forward',
        testId: 'egd-ecb-forward',
        label: '앞으로',
        text: '→',
        onClick: () => actions.onForward?.(model.cardId),
      });
      if (!model.canForward) fwdBtn.disabled = true;
      navGroup.appendChild(fwdBtn);

      navGroup.appendChild(makeButton(doc, {
        className: 'egd-ecb-btn-reload',
        testId: 'egd-ecb-reload',
        label: '새로고침',
        text: '↻',
        onClick: () => actions.onReload?.(model.cardId),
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
          if (next) actions.onNavigate?.(model.cardId, next);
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
    } else {
      const idGroup = doc.createElement('div');
      idGroup.className = 'egd-ecb-group egd-ecb-id-group';

      const iconEl = doc.createElement('span');
      iconEl.className = 'egd-ecb-kind-icon';
      iconEl.setAttribute('aria-hidden', 'true');
      iconEl.textContent = model.icon;
      idGroup.appendChild(iconEl);

      const titleEl = doc.createElement('span');
      titleEl.className = 'egd-ecb-title';
      titleEl.setAttribute('data-testid', 'egd-ecb-title');
      titleEl.textContent = model.title;
      titleEl.title = model.title;
      idGroup.appendChild(titleEl);

      contentEl.appendChild(idGroup);
    }

    const divider = doc.createElement('span');
    divider.className = 'egd-ecb-divider';
    divider.setAttribute('aria-hidden', 'true');
    contentEl.appendChild(divider);

    const actionGroup = doc.createElement('div');
    actionGroup.className = 'egd-ecb-group egd-ecb-action-group';

    actionGroup.appendChild(makeButton(doc, {
      className: 'egd-ecb-btn-focus',
      testId: 'egd-ecb-focus',
      label: model.isFocused ? '집중 보기 종료' : '집중/최대화',
      text: model.isFocused ? '복원' : '최대화',
      onClick: () => actions.onFocusToggle?.(model.cardId),
    }));

    actionGroup.appendChild(makeButton(doc, {
      className: 'egd-ecb-btn-min',
      testId: 'egd-ecb-min',
      label: '최소화',
      text: '최소화',
      onClick: () => actions.onMinimize?.(model.cardId),
    }));

    if (model.canSideDock) {
      actionGroup.appendChild(makeButton(doc, {
        className: 'egd-ecb-btn-sidedock',
        testId: 'egd-ecb-sidedock',
        label: '사이드독으로 이동',
        text: '사이드독',
        onClick: () => actions.onSideDock?.(model.cardId),
      }));
    }

    actionGroup.appendChild(makeButton(doc, {
      className: 'egd-ecb-btn-close',
      testId: 'egd-ecb-close',
      label: '닫기',
      text: '닫기',
      onClick: () => actions.onClose?.(model.cardId),
    }));

    contentEl.appendChild(actionGroup);
  };

  const sync = () => {
    if (destroyed) return currentModel;
    const root = doc?.documentElement;
    if (!isEdgeContextBarActive(root)) {
      const hiddenModel = resolveEdgeContextBarModel([]);
      if (barEl) {
        barEl.setAttribute('data-open', '0');
        barEl.hidden = true;
      }
      currentModel = hiddenModel;
      return hiddenModel;
    }
    const model = resolveEdgeContextBarModel(getSelectedCards(), {
      getTitle: opts.getTitle,
      getUrl: opts.getUrl,
      getBrowserState: opts.getBrowserState,
      canSideDock: opts.canSideDock,
      isFocused: opts.isFocused,
    });
    renderModel(model);
    return model;
  };

  const destroy = () => {
    destroyed = true;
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
