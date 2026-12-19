---
id: egdesk.dev.helper_bridge
type: product_concept
layer: runtime
summary: Local loopback HTTP/SSE helper bridge (:39218) coordinating Desk storage, Chat, Wiki, MCP, and Decision engines.
aliases:
  - Helper Bridge
  - 로컬 브리지
relations:
  serves:
    - egdesk.dev.firefox_overlay
  delegates_to:
    - egdesk.dev.decision_engine_v2
    - egdesk.dev.unified_mcp
    - egdesk.dev.rust_native
    - egdesk.dev.membrain_wiki
  constrained_by:
    - egdesk.dev.frozen_contracts
---

# EG-Desk Helper Bridge (`apps/firefox-ui-demo/helper/`)

로컬 루프백(`127.0.0.1:39218`) 기반 데스크 상태·채팅·위키·온톨로지·MCP·결정 엔진·녹화/터미널 브리지. 2026-12-16 라운드에서 라이브 백엔드 모듈 100% E2E 보안·복구 하드닝 완료.
