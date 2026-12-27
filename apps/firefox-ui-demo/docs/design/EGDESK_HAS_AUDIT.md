# :has() 감사 (HASPERF)

기준: 베이스 23538942의 overlay/CSS/eg-desk-surface.uc.css. 단위는 ":has(" 가 들어 있는 줄 수이다. 한 줄에 선택자가 둘 이상이면 줄 하나로 센다.

이 문서는 커밋 `23538942` 기준선 감사 스냅샷이며, 현행 CSS 동결 범위(`L1..L17856`, `EGD-DESIGN-VIRTUAL-BEGIN`은 `L17857`)와 nameless `:has()` 상한(14)은 `scripts/egdesk-round-m-off-path.test.mjs`와 `scripts/egdesk-r1223-has-cost.test.mjs`가 강제한다.

## 개수

- 전체 줄: 97
- 정본 룩(:root.egd-design-virtual)에 적용되는 줄: 62
- HIGH: 4
- MEDIUM: 23
- LOW: 70

## 등급 기준

- HIGH: 칠하는 대상이 root, body, 캔버스 또는 카드 전체이고, 인자가 답이 흘러나오는 동안이나 카드가 움직이는 동안 바뀌는 요소와 맞을 수 있다.
- MEDIUM: 대상이 카드나 채팅 로그나 답 행이고, 인자가 드물게 바뀌는 부분과 맞거나 자식 결합자(>)로 범위가 좁다.
- LOW: 작은 하위 트리(버튼, 머리줄, 칩, 레일 조각).

## HIGH 네 줄 (이번 라운드에서 바꾸지 않음)

1. 줄 13447, 15413: `:root.egd-design-virtual:has(.egd-canvas-card:hover) .egd-edge-dot`. 대상은 root. 인자는 카드 hover라 포인터가 카드를 지날 때마다 root에서 다시 계산한다. 같은 사실(카드 위에 포인터)을 담은 기존 class나 attribute가 root나 조상에 없다. 새 JS 상태 없이는 바꿀 수 없어서 그대로 둔다. 제안: 에지 점이 놓인 레이어(#egd-edge-dots)에만 한정하는 방식은 카드 hover 사실이 필요해서 불가. 정말 필요하면 카드 포인터 진입에서 root에 속성을 쓰는 JS를 별도 차선으로 둔다.
2. 줄 14520, 14536: `.egd-chat-card:has([aria-haspopup][aria-expanded="true"])`. 대상은 채팅 카드 전체. 인자는 카드 안 어디든 열린 메뉴가 하나라도 있는지다. 답이 흘러 로그에 노드가 들어올 때마다 후손 검사가 돈다. 카드나 조상에 "메뉴 열림"을 담은 기존 class는 없다(스레드 항목과 멤버 항목에만 -menu-open 이 있고 카드에는 없음). 그래서 그대로 둔다. 제안: 카드에 메뉴가 열릴 때 쓰는 JS 한 곳(열림, 닫힘)에서 카드에 속성 하나를 쓰고, :has 대신 그 속성을 쓴다.

## 이번 라운드의 결정

HIGH 네 줄 모두 같은 사실을 이미 담은 기존 class나 attribute가 대상이나 조상에 없다. 새 JS 상태를 만들지 않는 조건이라 CSS를 바꾸지 않았다. 대체 규칙 블록(HASLITE)도 넣지 않았다.

## 줄별 목록

| 줄 | 룩 적용 | 등급 | 선택자 |
|---|---|---|---|
| 340 | 아니오 | LOW | `:where([class*="egd-"], [id^="egd-"]):where(button, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="switch"]):where(:active:not(:disabled, [disabled], [aria-disabled="true"], .egd-desk-window-control-disabled):not(:has(:is(button, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="switch"]):active)))` |
| 341 | 아니오 | LOW | `:where([class*="egd-"], [id^="egd-"]):where(:not(:root)) :where(button, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="switch"]):where(:active:not(:disabled, [disabled], [aria-disabled="true"], .egd-desk-window-control-disabled):not(:has(:is(button, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="switch"]):active)))` |
| 986 | 아니오 | LOW | `.egd-board-region:has(.egd-board-region-head:hover, .egd-board-region-head:focus-within, .egd-board-region-menu-button[aria-expanded="true"])` |
| 1008 | 아니오 | LOW | `:root.egd-design-loose-grid #egd-canvas-layer .egd-board-region:has(.egd-board-region-head:hover, .egd-board-region-head:focus-within, .egd-board-region-menu-button[aria-expanded="true"])` |
| 2363 | 아니오 | LOW | `:is(.egd-card-header, .egd-chat-card-header, .egd-window-dots-host):is(:hover, :has(:is(.egd-card-dot, button):focus-visible)) .egd-card-dot` |
| 4674 | 아니오 | LOW | `#egd-desk-minimap:has(.egd-minimap-briefing:not([open]):not([hidden])) .egd-minimap-map` |
| 4677 | 아니오 | LOW | `#egd-desk-minimap:has(.egd-minimap-briefing[open]:not([hidden])) .egd-minimap-map` |
| 4680 | 아니오 | LOW | `#egd-desk-minimap:has(.egd-minimap-briefing[open]:not([hidden])) .egd-minimap-briefing-list` |
| 7422 | 아니오 | LOW | `.egdesk-file-tree-item:hover:not([aria-disabled="true"]):not(:has(.egdesk-file-tree-item:hover)) { background: var(--egd-hover); }` |
| 8019 | 아니오 | LOW | `.egd-settings-content:has(> .egd-settings-agent-form) { padding-bottom: 0; }` |
| 9612 | 아니오 | MEDIUM | `.egd-codex-messages:has(> .egd-codex-empty-state)` |
| 9669 | 아니오 | LOW | `.egd-codex-chat-shell .egd-codex-input-row:has(.egd-chat-input-chip)` |
| 9673 | 아니오 | LOW | `.egd-codex-footer:has(> .egd-codex-mention-menu) { position: relative; }` |
| 10030 | 아니오 | LOW | `.egd-codex-conversation-hud-head:has(> .egd-usage-meter)` |
| 10031 | 아니오 | LOW | `.egd-codex-thread-active-head:has(> .egd-usage-meter) { grid-template-columns: auto minmax(0, 1fr) auto auto; }` |
| 10035 | 아니오 | LOW | `.egd-codex-conversation-hud-head:has(> .egd-codex-engine-chip)` |
| 10036 | 아니오 | LOW | `.egd-codex-thread-active-head:has(> .egd-codex-engine-chip) { grid-template-columns: auto minmax(0, 1fr) auto auto; }` |
| 10037 | 아니오 | LOW | `.egd-codex-conversation-hud-head:has(> .egd-codex-engine-chip):has(> .egd-usage-meter)` |
| 10038 | 아니오 | LOW | `.egd-codex-thread-active-head:has(> .egd-codex-engine-chip):has(> .egd-usage-meter) { grid-template-columns: auto minmax(0, 1fr) auto auto auto; }` |
| 10420 | 아니오 | MEDIUM | `.egd-codex-chat-main:has(> .egd-codex-conversation-pane[data-task-answer-compact="true"])` |
| 10421 | 아니오 | LOW | `.egd-codex-input-row:not(:has([data-testid="chat-attachment"], [data-testid="chat-briefing-input"]))` |
| 10426 | 아니오 | MEDIUM | `.egd-codex-chat-main:has(> .egd-codex-conversation-pane[data-task-answer-compact="true"])` |
| 10427 | 아니오 | LOW | `.egd-codex-input-row:not(:has([data-testid="chat-attachment"], [data-testid="chat-briefing-input"])) .egd-chat-input-tray` |
| 11304 | 아니오 | LOW | `.egd-memo-reply:has(> .egd-memo-reply-revision:not([hidden])) { font-size: 12px; }` |
| 11593 | 아니오 | LOW | `.egd-codex-conversation-hud-head[data-kind="dm"]:has(> .egd-usage-meter)` |
| 11622 | 아니오 | MEDIUM | `.egd-codex-messages:has(> .egd-codex-empty-state-dm) { padding-block-start: 26px; }` |
| 11642 | 아니오 | LOW | `.egd-codex-chat-main[data-kind="dm"] .egd-codex-input-row:has(.egd-chat-input-chip:not(.egd-chat-project-target), .egd-chat-project-remove, .egd-chat-send-scope)` |
| 11645 | 아니오 | LOW | `.egd-codex-chat-main[data-kind="dm"] .egd-codex-input-row:not(:has(.egd-chat-input-chip:not(.egd-chat-project-target), .egd-chat-project-remove, .egd-chat-send-scope))` |
| 11666 | 아니오 | LOW | `.egd-codex-chat-main[data-kind="dm"] .egd-codex-input-row:not(:has(.egd-chat-input-chip:not(.egd-chat-project-target), .egd-chat-project-remove, .egd-chat-send-scope))` |
| 11674 | 아니오 | LOW | `.egd-codex-conversation-hud-head[data-kind="dm"]:has(> .egd-usage-meter)` |
| 11681 | 아니오 | MEDIUM | `.egd-codex-chat-main[data-kind="dm"] .egd-codex-message-stack:has(.egd-codex-bubble-content[data-roomy="true"])` |
| 11684 | 아니오 | MEDIUM | `.egd-codex-chat-main[data-kind="dm"] .egd-codex-bubble-assistant:has(.egd-codex-bubble-content[data-roomy="true"]) { flex: 1 1 auto; }` |
| 11858 | 아니오 | LOW | `.egd-joint-presentation button:disabled, .egd-joint-presentation label:has(input:disabled) { opacity: var(--egd-opacity-disabled); }` |
| 11879 | 아니오 | LOW | `.egd-rail-center:has(.egd-joint-rail-materials:not([hidden])) { flex: 1 0 auto; }` |
| 11880 | 아니오 | LOW | `.egd-rail-center:has(.egd-joint-rail-materials:not([hidden])) .egd-rail-search { display: none; }` |
| 12063 | 예 | LOW | `:root.egd-design-virtual :is(.egd-card-header, .egd-chat-card-header, .egd-window-dots-host):is(:hover, :has(:is(.egd-card-dot, button):focus-visible)) .egd-card-dot` |
| 13215 | 예 | LOW | `:root.egd-design-virtual .egd-chat-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-codex-footer .egd-chat-input-chip.egd-chat-project-target:not(:hover, :focus-within, :has(.egd-chat-project-remove))` |
| 13218 | 예 | LOW | `:root.egd-design-virtual .egd-chat-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-codex-footer .egd-chat-input-chip.egd-chat-project-target:not(:hover, :focus-within, :has(.egd-chat-project-remove)) > button.egd-chat-project-open` |
| 13356 | 예 | MEDIUM | `:root.egd-design-virtual .egd-canvas-card.egd-entity-active:is(:focus-visible, :has(:focus-visible:not(input, textarea, [contenteditable])))` |
| 13447 | 예 | HIGH | `:root.egd-design-virtual:has(.egd-canvas-card:hover) .egd-edge-dot` |
| 13612 | 예 | MEDIUM | `:root.egd-design-virtual .egd-browser-card[data-browser-loading="false"]:has(.egd-card-security[title="보안 연결"]) .egd-card-page-status` |
| 13673 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer .egd-chat-input-chip:is([data-testid="chat-project-origin"], .egd-chat-project-target:is([data-source="none"], [data-source="board"], [data-source="room"], [data-source="loading"], [data-source="saving"]):not(:has(.egd-chat-project-remove)))` |
| 13690 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer .egd-chat-input-chip:is([data-testid="chat-project-origin"], .egd-chat-project-target:is([data-source="none"], [data-source="board"], [data-source="room"], [data-source="loading"], [data-source="saving"]):not(:has(.egd-chat-project-remove)))` |
| 13719 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])` |
| 13727 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"]) { opacity: 1; }` |
| 13786 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory))` |
| 13789 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])` |
| 13842 | 예 | LOW | `:root.egd-design-virtual .egd-memo-card button.egd-memo-status:not([hidden]):has(> .egd-memo-ask-fact)` |
| 13877 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])` |
| 13880 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-menu-button` |
| 14056 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-current` |
| 14100 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant .egd-codex-message-stack:has(> .egd-codex-result-chips:not([data-testid]) + .egd-codex-message-meta):not(:has(> .egd-codex-result-chips:not([data-testid]) > :not(.egd-codex-result-chip-card, [data-testid="briefing-request"])))` |
| 14108 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant .egd-codex-message-stack:has(> .egd-codex-result-chips:not([data-testid]) + .egd-codex-message-meta):not(:has(> .egd-codex-result-chips:not([data-testid]) > :not(.egd-codex-result-chip-card, [data-testid="briefing-request"]))) > *` |
| 14111 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant .egd-codex-message-stack:has(> .egd-codex-result-chips:not([data-testid]) + .egd-codex-message-meta):not(:has(> .egd-codex-result-chips:not([data-testid]) > :not(.egd-codex-result-chip-card, [data-testid="briefing-request"]))) > .egd-codex-result-chips:not([data-testid])` |
| 14116 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant .egd-codex-message-stack:has(> .egd-codex-result-chips:not([data-testid]) + .egd-codex-message-meta):not(:has(> .egd-codex-result-chips:not([data-testid]) > :not(.egd-codex-result-chip-card, [data-testid="briefing-request"]))) > .egd-codex-result-chips:not([data-testid]) + .egd-codex-message-meta` |
| 14237 | 예 | LOW | `:root.egd-design-virtual .egd-ontology-card:not(:is(:hover, :focus-within)) .egd-ontology-window-log-scope:not(:has(> [aria-pressed="true"]:not([data-scope="all"]))) { opacity: 0.4; }` |
| 14520 | 예 | HIGH | `:root.egd-design-virtual .egd-chat-card:has([aria-haspopup][aria-expanded="true"]):not(:hover) .egd-context-suggest[data-collapsed="true"]:not(:focus-within) :is(.egd-context-suggest-board, .egd-context-suggest-close)` |
| 14521 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):has([aria-haspopup][aria-expanded="true"]):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])` |
| 14523 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:has([aria-haspopup][aria-expanded="true"]):not(:hover) .egd-rail-left:not(:focus-within) > .egd-rail-record-status[data-state="saved"]` |
| 14524 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:focus-within:not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])` |
| 14525 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:has([aria-haspopup][aria-expanded="true"]):not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])` |
| 14526 | 예 | MEDIUM | `:root.egd-design-virtual .egd-memo-card:has([aria-haspopup][aria-expanded="true"]):not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-memo-ask-pending[data-testid="memo-ask-pending"] > :is(button.egd-memo-ask-open, button.egd-memo-ask-cancel)` |
| 14527 | 예 | MEDIUM | `:root.egd-design-virtual .egd-memo-card:has([aria-haspopup][aria-expanded="true"]):not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-desk-window-actions :is(button.egd-memo-resolve:not([aria-pressed="true"]), button.egd-memo-links:not([aria-expanded="true"]), button.egd-memo-toggle)` |
| 14528 | 예 | MEDIUM | `:root.egd-design-virtual .egd-ontology-card:has([aria-haspopup][aria-expanded="true"]):not(:is(.egd-entity-active, :hover, :focus-within)) :is(.egd-ontology-stage-hint, .egd-ontology-minimap-legend)` |
| 14529 | 예 | MEDIUM | `:root.egd-design-virtual .egd-ontology-card:has([aria-haspopup][aria-expanded="true"]):not(:is(:hover, :focus-within)) .egd-ontology-window-log-scope:not(:has(> [aria-pressed="true"]:not([data-scope="all"])))` |
| 14530 | 예 | LOW | `:root.egd-design-virtual .egd-ontology-card .egd-ontology-window-log-row:has([aria-haspopup][aria-expanded="true"]):not(:is(:hover, :focus-within)) > .egd-ontology-window-log-revert:enabled` |
| 14536 | 예 | HIGH | `:root.egd-design-virtual .egd-chat-card:has([aria-haspopup][aria-expanded="true"]) .egd-codex-conversation-hud-head[data-kind="dm"] .egd-codex-conversation-hud-badges > :is(span.egd-codex-thread-kind-dm, span.egd-codex-session-badge-resumed, span.egd-codex-session-badge-fresh, span.egd-codex-conversation-recipient)` |
| 14885 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray)` |
| 14894 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head` |
| 14900 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head > :is(.egd-context-suggest-toggle, .egd-context-suggest-close)` |
| 14903 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head > .egd-context-suggest-toggle` |
| 14912 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head > .egd-context-suggest-toggle:is(:hover, :focus-visible)` |
| 14915 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head > .egd-context-suggest-board` |
| 14930 | 예 | LOW | `:root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head > .egd-context-suggest-toggle` |
| 15214 | 예 | LOW | `:root.egd-design-virtual .egd-codex-message-stack > .egd-codex-receipts[data-testid="chat-receipts"]:has(> .egd-codex-receipt-actor)` |
| 15292 | 예 | MEDIUM | `:root.egd-design-virtual .egd-canvas-card:has(> .egd-codex-message-avatar.egd-agent-on[data-egd-agent-on="working"]):not(.egd-entity-selected, .egd-entity-active, .egd-entity-suggested, .egd-talkfx-pulse, .egd-card-fullscreen)` |
| 15302 | 예 | MEDIUM | `:root.egd-design-virtual[data-egd-motion="reduce"] .egd-canvas-card:has(> .egd-codex-message-avatar.egd-agent-on[data-egd-agent-on="working"]) { animation: none !important; }` |
| 15372 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory))` |
| 15384 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])` |
| 15386 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])` |
| 15389 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])` |
| 15390 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-menu-button` |
| 15391 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-current` |
| 15395 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])` |
| 15396 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-current` |
| 15413 | 예 | HIGH | `:root.egd-design-virtual:has(.egd-canvas-card:hover) .egd-edge-dot` |
| 15422 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):focus-visible` |
| 15440 | 예 | LOW | `:root.egd-design-virtual[data-egd-motion="reduce"] #egd-desk-rail .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory))` |
| 15452 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])` |
| 15453 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-menu-button` |
| 15456 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])` |
| 15457 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-current` |
| 15464 | 예 | MEDIUM | `:root.egd-design-virtual .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])` |
| 15466 | 예 | LOW | `:root.egd-design-virtual #egd-desk-rail:not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])` |
| 15467 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-menu-button` |
| 15471 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])` |
| 15472 | 예 | LOW | `:root.egd-design-virtual .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"])) > .egd-board-region-current` |
