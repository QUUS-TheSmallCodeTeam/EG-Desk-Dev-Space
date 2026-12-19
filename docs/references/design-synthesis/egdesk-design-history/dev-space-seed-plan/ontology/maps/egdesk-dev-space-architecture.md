---
id: map.egdesk_dev_space_architecture
type: relation_map
layer: architecture
summary: Authoritative development architecture map of EG-Desk-Dev-Space for dogfooding development inside EG-Desk.
relations:
  organizes:
    - egdesk.dev.firefox_overlay
    - egdesk.dev.helper_bridge
    - egdesk.dev.decision_engine_v2
    - egdesk.dev.unified_mcp
    - egdesk.dev.membrain_wiki
    - egdesk.dev.rust_native
    - egdesk.dev.frozen_contracts
    - egdesk.dev.ceo_philosophies
relation_edges:
  - source: egdesk.dev.ceo_philosophies
    relation: governs
    target: egdesk.dev.firefox_overlay
    note: 캔버스 팬/줌·스토리텔링 브리프·포커스 비탈취
  - source: egdesk.dev.ceo_philosophies
    relation: governs
    target: egdesk.dev.unified_mcp
    note: 브리프 제거 후 풀데스크 통합 MCP로 시각적 협업
  - source: egdesk.dev.unified_mcp
    relation: calls
    target: egdesk.dev.helper_bridge
    note: 로컬 루프백 HTTP/SSE 경유
  - source: egdesk.dev.helper_bridge
    relation: renders_on
    target: egdesk.dev.firefox_overlay
    note: 실시간 SSE 903ms 무새로고침 복구
  - source: egdesk.dev.helper_bridge
    relation: queries
    target: egdesk.dev.decision_engine_v2
    note: 주력 Gemini gemini-decision-2
  - source: egdesk.dev.membrain_wiki
    relation: grounds
    target: egdesk.dev.decision_engine_v2
    note: 도그푸딩 온톨로지·기억·위키 컨텍스트 공급
  - source: egdesk.dev.helper_bridge
    relation: executes_via
    target: egdesk.dev.rust_native
    note: Rust PTY·code-map·Swift 녹화·제스처
  - source: egdesk.dev.frozen_contracts
    relation: protects
    target: egdesk.dev.helper_bridge
    note: 9개 계약 0B 불변 경계
---

# EG-Desk-Dev-Space 개발 아키텍처 관계맵

대표님과 에이전트가 텍스트가 아닌 **캔버스·온톨로지 시각 구조**로 EG-Desk 개발 이해를 1:1 매칭하기 위한 공식 개발 관계맵.
