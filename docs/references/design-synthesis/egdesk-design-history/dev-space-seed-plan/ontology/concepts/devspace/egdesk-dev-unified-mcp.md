---
id: egdesk.dev.unified_mcp
type: product_concept
layer: operation
summary: Single unified `egdesk` MCP server replacing `egdesk-brief`, multiplexing full-desk, brief, and card tools.
aliases:
  - Full-Desk MCP
  - 통합 egdesk MCP
relations:
  connects_to:
    - egdesk.dev.helper_bridge
  renders_on:
    - egdesk.dev.firefox_overlay
  constrained_by:
    - egdesk.dev.ceo_philosophies
---

# Unified Full-Desk MCP (`egdesk`)

대표님 지시(2026-12-16)에 따라 기존 `egdesk-brief`를 대체하는 단일 통합 `egdesk` MCP 서버(`helper/egdesk-mcp-stdio.mjs` + `egdesk-mcp-core.mjs`, Kit `03`). 단일 `egdesk` 도구 뒤에서 풀데스크 6종 + 브리프 8종 + 읽기 카드 2종을 멀티플렉싱하며 포커스 비탈취(철학 #10) 준수.
