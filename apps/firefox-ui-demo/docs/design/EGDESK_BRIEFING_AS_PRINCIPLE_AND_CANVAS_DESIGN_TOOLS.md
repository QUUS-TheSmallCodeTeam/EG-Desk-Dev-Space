# EG-Desk Briefing as a Principle & Unified Canvas Design Tools

- **Status**: Locked & Shipped Through Phase 2 (2026-12-13; Phase 0 cleared 13 legacy live briefs + pruned 532 conflicting/ephemeral docs; Phase 1 shipped 1st-class magnetic port connectors `EGDeskCanvasConnectors.sys.mjs`, 4 shared visual widgets `EGDeskVisualWidgets.sys.mjs` with double-click inline title rename, and right-edge floating `#egd-canvas-design-bar`; Phase 2 shipped opt-in trademark-neutral `Storyline` `EGDeskSpatialTour.sys.mjs`, atomic `undoGroupId` 1-step `⌘Z` Undo/Redo, cold-restart connector/frame persistence in Desk snapshots, 7 native `desk_*` Bridge HTTP/SSE + standalone MCP stdio tools including `desk_audit_visual` added in §10 via `egdesk-desk-tools-http.mjs` / `egdesk-desk-mcp-core.mjs` / `egdesk-desk-mcp-stdio.mjs` and unified in the 17-action single `egdesk` MCP, CLI `egdesk-desk-cli.mjs`, and skill `egdesk-desk-briefing/SKILL.md`; certified via Staff Security Audit + Chaos Video Flows 38-41; Phase 3 legacy Brief deletion remains gated on explicit owner sign-off)
- **Trigger**: Owner review of live EG-Desk briefs (`2026-12-13`): *"브리프 구조가 브리프를 쓰는 의미가 없다. 브리프는 별도 시스템이 아니라 Principle이어야 하며, 지금 우리에게 부족한 것은 책상 본체의 디자인 툴이다."*
- **Supersedes**:
  - Separate `Visual Brief System v5.6` (`EGDeskBriefSpatialCanvas.sys.mjs` 5,274L + `EGDeskBriefRenderer.sys.mjs` 4,147L + `EGDeskBriefSchema.sys.mjs` 3,509L + `egdesk-brief-*` 1,179L = `14,109` lines, scheduled for Phases 1-3 absorption & deletion)
  - `EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md` (deleted in Phase 0; preserved in Git history) and [`../skills/egdesk-visual-brief/SKILL.md`](../skills/egdesk-visual-brief/SKILL.md) (sunset notice applied; replaced in Phase 3)
- **Unifies With**:
  - [`EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./EGDESK_SEMANTIC_METAPHOR_ZOOM.md) (Macro/Meso/Micro Concept Containers & Flow Edges)
  - [`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) (`EGDeskEntityFrames.sys.mjs`)
  - [`EGDESK_AGENT_CAMERA_FOLLOW.md`](./EGDESK_AGENT_CAMERA_FOLLOW.md) (Opt-In Camera Follow & Spatial Zoom Arcs)
  - [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md) (One Job, One Home; Physical-World UX)

---

## 1. 진단: 왜 현재 "Visual Brief System"은 브리프의 의미를 잃었는가

라이브 EG-Desk(`:39218`)에 쌓인 브리프와 14,109줄짜리 브리프 서브시스템을 해부해 보면, 문제는 "내용을 대충 써서"가 아니라 **잘못된 제품 추상화(원리를 별도 시스템으로 굳힌 것)**에서 비롯됐다.

1. **이중 세계관 (`One Job, One Home` 위반)**
   - 책상 본체에는 이미 1급 엔티티(브라우저·파일·메모·터미널·온톨로지 카드), 기초 도형 7종(`CANVAS_SHAPE_TITLES`: 사각형·원·선·화살표·펜 그림·글자·강조), `Entity Frame`(개념 묶음·Semantic Zoom), 카메라 추종이 있다.
   - 그런데 "브리프"만 별도의 프레임(`sb-frame`), 별도의 카드(`sb-node`), 별도의 포스트잇(`user-note-*`), 별도의 화살표, 별도의 저장소(`briefs.json`), 별도의 16블록 JSON 스키마를 이중으로 구축해 책상 안에 또 하나의 미니 앱을 띄웠다.
2. **도구 비대칭이 부른 "채팅 복붙 상자" 퇴화**
   - 에이전트(MCP/브리지)에게 열린 시각 도구가 `POST /v1/brief/present`(정형 슬라이드 JSON 제출기) 하나뿐이고, 책상 본체의 카드·프레임·도형·커넥터·카메라를 직접 다루는 네이티브 도구는 `0개`다.
   - 그 결과 에이전트는 책상 위 실제 작업물을 엮어 보여주는 대신, 매번 `hero`(긴 문단) + `checklist/matrix`(글자 표) 2장짜리 완료 보고서를 브리프 박스에 인쇄해 던졌고, 렌더러(`EGDeskBriefSpatialCanvas.sys.mjs:1121-1132`)는 인과가 없는데도 무조건 카드 사이에 빈 `↓` 화살표를 그어 **"마크다운 문서를 네모 박스로 잘라 세로로 이어 붙인 것"**을 만들어냈다.
3. **시각 표현 부품의 고립 (디자인 툴 부족)**
   - 책상 본체의 디자인 도구는 단순 그림판 도형 7종뿐인 반면, 비교·차트·타임라인·흐름도·승인 카드 같은 진짜 시각 부품은 전부 `Brief` 시스템 내부 전용으로 갇혀 있어 사람도 에이전트도 일반 책상 도구로 꺼내 쓸 수 없었다.
4. **폐기하지 않은 문서의 자가 증식 (Ouroboros Calcification)**
   - `apps/firefox-ui-demo/docs/`에만 `486개`(저장소 전체 약 `600개`)의 문서가 누적되어 있고, 구형 초안과 브리프 가이드/스킬을 삭제·통합하지 않은 채 `v5.5 -> v5.6`으로 계속 덧씌웠다. 새 에이전트 세션이 시작될 때마다 이 문서들이 "별도 브리프 시스템은 핵심 정본"이라는 전제를 주입해 잘못된 구조를 더 비대화시켰다.

---

## 2. 핵심 전환 원칙: Briefing is a Principle, Not a System

> **정의**: **브리핑(Briefing)**은 전용 프레임이나 전용 JSON 앱이 아니다. 사람이나 에이전트가 **책상 본체의 1급 디자인·공간 도구(실물 카드 · 개념 프레임 · 자석 커넥터 · 경량 시각 위젯 · 강조 · 카메라 흐름)**를 조합해, 복잡한 작업의 맥락·인과·비교·결정 지점을 한눈에 이해시키고 바로 행동하게 만드는 **표현 원리(Principle)**이자 **연출 행위**다.

### 브리핑 원리 5계명
1. **실물 우선 (Real Cards First)**: 설명 대상인 파일·웹페이지·터미널·메모가 이미 책상에 있거나 열 수 있다면, 내용을 텍스트 카드로 요약 복제하지 말고 **실물 카드 자체를 배치하고 커넥터·강조로 짚는다.**
2. **채팅으로 3줄이면 끝나는 것은 캔버스에 올리지 않는다 (Anti-Text-Dump)**: 커밋 요약, 테스트 통과 수, 단순 상태 보고처럼 공간 배치·인과 흐름·직접 조작이 필요 없는 보고는 채팅에 짧게 남기고 끝낸다.
3. **의미 없는 화살표 금지 (No Decorative Arrows)**: 카드가 나란히 있다는 이유만으로 `문단1 -> 문단2` 회색 화살표를 긋지 않는다. 커넥터는 실제 인과(`원인 -> 결과`), 전달(`산출물`), 참조(`근거`)가 있을 때만 존재한다.
4. **사람과 에이전트의 동일 툴셋 (Shared Canvas Tools)**: 에이전트 전용 숨겨진 UI나 전용 카드 타입을 만들지 않는다. 에이전트가 캔버스에 올리는 모든 프레임·커넥터·위젯·메모는 사용자가 직접 드래그·편집·분리·삭제할 수 있는 **완전한 1급 책상 오브젝트**다.
5. **옵트인 시선 이동 (Opt-In Choreography)**: 에이전트가 캔버스에 흐름을 구성해 두더라도 사용자 카메라를 강제로 뺏지 않는다(철학 #5). 사용자가 `[흐름 따라가기 ▶]`를 누르거나 에이전트 생각 버블을 클릭할 때만 줌인/줌아웃 스토리라인이 재생된다.

---

## 3. 책상 본체 1급 디자인 툴 체계 (Unified Desk Design Primitives)

별도 브리프 시스템을 해체하고, 책상 본체의 디자인·시각화 도구를 아래 **5개 통합 레이어**로 끌어올린다.

| 레이어 | 기존 상태 (분열) | 목표 구조 (책상 본체 단일화) |
|---|---|---|
| **1. 실물 작업 카드** | 책상 카드 vs 브리프 전용 `user-note-*` 포스트잇 이중 존재 | 브라우저·파일·터미널·**메모**·온톨로지 카드 단일화 (브리프 전용 포스트잇 폐지) |
| **2. 개념·그룹 컨테이너** | `EGDeskEntityFrames` vs `sb-frame` 이중 존재 | **`EGDeskEntityFrames` 하나로 통일**. 모든 묶음·Semantic Zoom(Macro/Meso/Micro)·`[펼쳐두기]`·드래그 편입을 단일 엔진으로 처리 |
| **3. 1급 커넥터 & 주석 도형** | 기초 도형 7종(그림판 수준) + 브리프 전용 `○` 포트 분산 | **자석 포트 커넥터**(카드↔카드, 프레임↔프레임, 단방향/양방향, 1~3단어 전달물 라벨, 상태 펄스: `active`/`done`/`blocked`) + **현장 강조 주석**(`highlight` 영역·콜아웃 핀·자유 화살표)을 책상 1급 오브젝트로 통합 |
| **4. 공용 시각 위젯 카드 (정예 4종)** | 브리프 시스템 내부에 16종 블록이 갇혀 있음 (텍스트 슬라이드 과잉) | 글자 중복 블록(`hero`, `callout`, 단순 `checklist`)은 폐기. **시각·행동 가치가 분명한 4종만 일반 책상 카드로 승격**: ① **비교/매트릭스(`compare` / `2x2`)** ② **비례 차트/수치(`chart`)** ③ **개념 흐름/타임라인(`diagram`)** ④ **1인칭 승인 영수증(`approval`)** |
| **5. 시선 흐름 (`Storyline`)** | 브리프 전용 투어 HUD + `EGDeskPreziTour` + `EGDeskAgentCameraFollow` 분산 | 보드 위 임의의 1급 대상(실물 카드·프레임·커넥터·위젯)을 순서대로 엮는 경량 **`Storyline`** (`[{ targetId, zoomLevel, caption }]`) 하나로 통합. `Macro -> Unfold -> Micro -> Macro` 카메라 흐름 재생 |

### 브리프 16블록 정리 기준 (해체 표)

| 기존 브리프 블록 | 판정 | 대체 경로 |
|---|---|---|
| `hero`, `callout`, `spotlight` | **폐기** | 채팅 1~3줄 요약 + 책상 실물 카드 배치 및 `highlight`/`Storyline` 포커스 |
| `checklist` (단순 할일 목록) | **폐기 (메모 통합)** | 책상 1급 메모 카드 체크박스 |
| `code`, `tabs` (파일 내용 복제) | **폐기 (실물 통합)** | 책상 1급 **파일 카드**(CodeMirror/Diff) 직접 열기 + 해당 줄 하이라이트 |
| `actions` (별도 버튼 바) | **흡수** | 각 실물 카드·승인 카드의 고유 물리 조작 또는 커넥터/위젯 액션으로 통합 |
| `compare`, `quadrant`, `checklist(matrix)` | **책상 공용 위젯 ① (`비교 카드`)** | 2개 이상 대안 비교·트레이드오프 시각화 전용 |
| `bar-chart`, `metrics` | **책상 공용 위젯 ② (`지표·차트 카드`)** | 비례 수치·성능/비용 변화 시각화 전용 |
| `flow`, `sequence`, `layers`, `timeline` | **책상 공용 위젯 ③ (`도식 카드`)** | 실물 카드로 직접 연결하기 어려운 추상 아키텍처·프로토콜·시간축 표현 시에만 사용 |
| `approval-receipt` | **책상 공용 위젯 ④ (`승인 카드`)** | 철학 #6 1인칭 불가역 외부 실행 확인 전용 |

---

## 4. 에이전트 캔버스 연출 도구 설계 (MCP / Bridge API 재정의)

에이전트가 "브리프 슬라이드를 인쇄"하는 대신 **책상 위에서 직접 브리핑을 연출**할 수 있도록, 기존 8개 `egdesk_brief_*` 도구를 아래 **7개 책상 네이티브 디자인·연출 도구**(`desk_audit_visual`은 §10에서 추가; 단일 `egdesk` MCP 17액션 중 `desk_*` 7개)로 대체·진화시킨다.

| 도구명 | 역할 | 핵심 안전·품질 제약 |
|---|---|---|
| `desk_inspect` | 현재 보드의 열린 카드·프레임·커넥터·시각 위젯·줌·빈 공간 좌표 스냅샷 조회 | PII/시크릿 자동 살균 (`EGDeskTextSanitizer`), 읽기 전용 |
| `desk_arrange` | 실물 카드 배치·정렬, `Entity Frame` 생성/묶기/풀기/접기/펼치기, 파일·웹 카드 열기 | **소유자 확정 (`2026-12-13`)**: 내용과 흐름에 따라 기존 카드 재배치까지 에이전트가 자율 판단해 허용하되, 모든 배치 변경은 `undoGroupId` 스냅샷으로 묶어 `⌘Z` 1회 원복을 보장한다 |
| `desk_connect` | 카드↔카드 또는 프레임↔프레임 자석 커넥터 생성·수정·삭제 (`label`, `state`: `idle`/`active`/`done`/`blocked`) | 라벨 없는 무의미한 직렬 화살표 생성 금지; 최대 3단어 전달물 라벨 권장 |
| `desk_annotate` | 책상 1급 메모 카드, 강조 영역(`highlight`), 화살표(`arrow`), 공용 시각 위젯 4종(`비교`/`차트`/`도식`/`승인`) 생성·수정 | **Anti-Text-Dump 가드**: 본문 문단만 길게 채운 카드·중복 보고 카드 차단; 모든 생성물은 `undoGroupId`로 묶여 `⌘Z` 1회 일괄 되돌리기 가능 |
| `desk_choreograph` | 책상 위 실제 대상들을 따라가는 `Storyline` (`[{ targetId, zoom: 'macro'\|'meso'\|'micro', caption }]`) 등록·갱신 | 등록만 하고 **카메라를 강제 이동시키지 않음**(철학 #5). 채팅에 1줄 진입 칩(`[책상 흐름 보기 ▶]`)만 제공 |
| `desk_resource_posture` | 기존 `egdesk_resource_utilization` 유지 (시스템 부하·소멸성 쿼터 상태 조회) | 유료 API 크레딧 보호 및 No Busywork 원칙 유지 |
| `desk_audit_visual` | 보드 위 시각 위젯·카드의 2계층(Layer A DOM/SVG 기하 + Layer B Decision Model 블라인드 비평) 자가검수 (§10 추가) | Layer A 실패 시 결정 모델 0회 호출; 가짜 통과 금지 |

### 에이전트 브리핑 발동 자가 게이트 (3문항)
에이전트가 `desk_arrange` / `desk_annotate` / `desk_choreograph`로 브리핑 연출을 구성하기 전, 아래 세 질문 중 **최소 하나 이상이 참**이어야 한다:
1. **실물 연결**: 설명에 책상 위 실물 카드(파일·웹·터미널·메모) 2개 이상 또는 인과 흐름이 관여하는가?
2. **시각 우위**: 글로 읽는 것보다 공간 배치·연결선·비교표·비례 차트·도식으로 볼 때 3배 이상 빨리 이해되는가?
3. **현장 행동**: 사용자가 캔버스에서 직접 클릭·줌인·편집·승인(철학 #6)해야 할 지점이 있는가?

셋 다 아니면 **캔버스에 아무것도 띄우지 않고 채팅에 3줄 이내로 답한다.**

---

## 5. 기존 14,109줄 Brief 서브시스템 해체·전환 로드맵

한 번에 14,000줄을 끊어 테스트를 깨뜨리지 않고, **4단계 무중단 흡수 -> 삭제** 순서로 진행한다.

- **Phase 0 · 설계 확정 & 라이브 청소 (코드 무변경)**
  1. 본 설계안의 열린 결정(§7)을 사용자와 확정한다.
  2. 라이브 `:39218`에 쌓여 있는 구형 완료 보고 브리프 13건을 정리한다.
  3. 기존 `EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md`와 `SKILL.md` 상단에 `Superseded by EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md` 경고를 붙여, 구현 전까지 새 에이전트가 구형 `hero + matrix` 브리프를 찍어내지 않도록 차단한다.
- **Phase 1 · 책상 본체 디자인 툴 승격 (`Entity Frame` + 자석 커넥터 + 공용 위젯 4종)**
  1. 카드↔카드 / 프레임↔프레임 자석 포트(`○`) 커넥터를 `EGDeskBriefSpatialCanvas.sys.mjs`에서 분리해 책상 본체 레이어(`EGDeskEntityFrames.sys.mjs` + `eg-desk-surface.uc.js`)로 통합한다.
  2. `EGDeskBriefRenderer.sys.mjs`에서 정예 4종 위젯(`비교`, `차트`, `도식`, `승인`)만 독립 순수 ES 모듈(`EGDeskVisualWidgets.sys.mjs`)로 추출해 책상 1급 카드로 등록한다.
  3. 캔버스 하단/보조 툴바에서 사람도 직접 `커넥터`, `강조`, `그룹 프레임`, `메모`를 1동작으로 쓸 수 있게 연결한다.
- **Phase 2 · 에이전트 `desk_*` 연출 도구 6종 & 단일 `Storyline` 연결**
  1. `helper/`에 `desk_inspect / desk_arrange / desk_connect / desk_annotate / desk_choreograph / desk_resource_posture` HTTP + MCP 브리지를 추가한다.
  2. `EGDeskAgentCameraFollow.sys.mjs`와 `Entity Frame` Semantic Zoom이 `Storyline`을 직접 재생하도록 통합하고, 상표 중립 명칭(`EGDeskSpatialTour`)으로 정리한다.
  3. `undoGroupId` 기반 1-클릭/단축키 일괄 되돌리기와 실 헤드리스 Gecko + Blind Visual Auditor 검증을 통과시킨다.
- **Phase 3 · 구 `Visual Brief` 별도 시스템 완전 삭제 (약 `-11,000줄` 이상 순감 · 소유자 승인 대기)**
  1. `EGDeskBriefSpatialCanvas.sys.mjs`, `EGDeskBriefSchema.sys.mjs`, `EGDeskBriefRenderer.sys.mjs` 잔여분, `egdesk-brief-store.mjs`, `egdesk-brief-http.mjs`, `sb-frame`/`sb-node` CSS·DOM·별도 `briefs.json`을 제거한다.
  2. 구 브리프 전용 테스트·가이드·스킬을 정리하고, 새 `egdesk-desk-briefing` 스킬(원리 + `desk_*` 6도구)로 교체한다.
  3. 상세 의존성·공유 유틸 추출(`sanitizeCanvasContext`, `briefFetchJson`)·54개 테스트 영향 범위·4커밋 롤백 계획은 [`EGDESK_PHASE3_LEGACY_BRIEF_DECOMMISSION_PLAN.md`](./EGDESK_PHASE3_LEGACY_BRIEF_DECOMMISSION_PLAN.md) 참조.

---

## 6. 문서 부채 정리(Deletion & Sunset) 및 대화 진행 기반 기억 재구성 원칙

"문서 지울 것을 안 지워서 이런 실수가 생긴 것인가?"에 대한 구조적 대책이자 **소유자 확정 운영 원칙 (`2026-12-13`)**이다.

1. **대화 진행 기반 기억 재구성 게이트 (Conversation-Progression Memory Recreation Gate)**:
   - 초기 구현 관성이 남아 있는 구형 문서나 기존 코드만 보고 "현 버전과의 위배 여부"를 판단하지 않는다.
   - 문서 정리나 아키텍처 판단 전에는 **반드시 사용자와의 실제 대화 진행 흐름(Conversation Progression)을 시간순으로 재구성(Memory Recreation)**하고, 그 최신 철학·결정선과 충돌하는 문서를 직접 찾아 삭제한다.
   - 이때 **일시적 세션 운영 지시(예: 특정 라운드의 임시 쿼터 상한·마감 시각)**와 **영구 제품 철학·표준**을 엄격히 구별해, 임시 지시를 영구 표준 문서에 고정 규칙으로 박지 않는다.
2. **Git 이력을 믿고 작업 트리에서 과감히 삭제한다**:
   - 과거 라운드의 일회성 감사 로그(`decision-loop/**`), 임시 인계 메모(`session-handoffs/**`), 폐기된 Electron/Theia/Stitch/Swarm 초안 및 구형 브리프 가이드는 Git 히스토리에 영구 보존된다. Phase 0에서 대화 진행 대조로 확인된 충돌·폐기·일회성 문서 **532개**를 작업 트리에서 제거했다.
3. **현행(Active) 설계 문서 상한선 (`<= 12개`)**:
   - 새 철학이나 통합 구조가 기존 시스템을 대체하면, 기존 문서를 "v5.5 -> v5.6"으로 덧씌우지 않고 **폐기(Sunset) 후 삭제**한다. (테스트 고정 문서는 반드시 테스트와 함께 정리한다.)
4. **문서 상태 3단 경계 강제**:
   - 모든 설계 문서는 상단 1줄에 `Locked (확정·구현 완료)` / `Proposed (설계안·미구현)` / `Sunset (폐기 예정·참조 금지)` 중 하나를 명시해, 에이전트가 설계안이나 폐기 문서를 현행 규칙으로 오독하는 일을 막는다.

---

## 7. 소유자 확정 결정 기록 (`2026-12-13`)

1. **기존 라이브 브리프 정리**: **확정·완료**: 라이브 `:39218`에 쌓여 있던 구형 보고 브리프 13건 전량 삭제 (`REMAINING_LIVE_BRIEFS=0`).
2. **에이전트 캔버스 배치 권한**: **확정**: `desk_arrange`가 내용·흐름에 따라 기존 카드 재배치까지 자율 판단해 수행하도록 허용 (`undoGroupId` 기반 `⌘Z` 1회 원복 보장).
3. **충돌 문서 삭제 기준**: **확정·Phase 0 실행 완료**: 구형 코드/문서 관성이 아닌 **소유자와의 실제 대화 진행(Conversation Progression) 기반 기억 재구성**을 매번 거쳐, 현 철학과 위배되는 문서는 삭제한다.

---

## 8. 단일 `egdesk` MCP 도구·첫 호출 지침 및 에이전트 자동 주입 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `f6d09ba1`, `b9c52dbc`, `7c6dfcbd`, 레인 `p5t-guidance-budget-scope`, `legacyredact`, `legacyredact2`, `redactfail`, `mcpport`):
  1. **단일 진입점 MCP stdio 서버 (`helper/egdesk-mcp-stdio.mjs`, `helper/egdesk-mcp-core.mjs`, 모두 `임시 이름(승인 전)`)**:
     - `tools/list`에 도구 1개(`egdesk`, 입력 `{ action?, args?, sessionToken? }`)만 노출한다. 프로토콜 버전 `'2025-11-25'`, `'2025-06-18'`, `'2025-03-26'`, `'2024-11-05'`를 협상하고 `initialize.instructions`로 첫 호출 규약을 안내한다.
     - **첫 호출(`action` 없음, 지침 훅)**: 로컬 브리지 루프백 7개 GET 경로(`/v1/desk/inspect`, `/v1/brief/context`, `/v1/desk/current`, `/v1/screen/snapshot`, `/v1/state`, `/v1/resource-utilization`, `/health`, 기본 타임아웃 `4000ms`, 응답 본문 스트리밍 상한 `EGDESK_MCP_MAX_RESPONSE_BYTES = 4 MiB`, `redirect: 'error'`)에서 `sanitizeGuidanceText`(`임시 이름(승인 전)`, `EGDeskTextSanitizer.sys.mjs` 기반 private key·key/value·PII 마스킹 포함)로 살균한 실시간 상황(`board`, `visibleCards` 최대 60, `selectedCards`, `ongoingWork`, 미읽기 항목 `unavailable` 및 `status: 'ok'|'partial'|'unreachable'`)을 읽은 **뒤** 세션별(`sessions` Map, 최대 `512`개)로 `guided = true`와 `sessionToken`(`egd-sess-<32 hex>`)을 발급한다(조회 중 취소 시 `GUIDANCE_ABORTED`).
     - **화면을 확인한 근거**는 `context.screenEvidence`로 구분한다. `desk_inspect`가 현재 캔버스의 위치를 알려 주면 `onCanvas`는 펼쳐진 카드 수다. `inView`는 작업 영역에 면적의 97% 이상이 들어온 카드 수이고, `partial`은 3%를 넘게 보이지만 97%에는 못 미치는 카드 수다. `visibleCards`에는 이 두 종류만 싣는다. 일부만 보이면 `seenPart`가 보이는 비율이다. 화면 밖에서 선택된 카드는 `selectedCards`에 남긴다. 가림 처리는 모든 출처에서 합치되 저장본이 실시간 목록을 덮어쓰지 않는다.
     - 화면이 닫혔거나 가려졌거나 위치를 모를 때는 각각 `saved`, `obstructed`, `inventory`로 알린다. `obstructed`일 때는 `visibleCards`를 비우고 `visibleCardsRead`를 `false`로 둔다. 이때 0은 확인해 실은 카드 수다. 책상이 비었다는 뜻으로 해석하지 않는다. 선택 정보는 `selectedCards`에서 따로 읽는다. 가려진 화면에서도 선택을 확인할 때는 60장 뒤의 카드까지 현재 보드와 공개 범위를 확인한다. `saved`와 `inventory`의 목록은 현재 화면을 보여 주지 않는다. 브리지에서 아무 정보도 얻지 못하면 `unavailable`이다. 첫 안내는 `image: false`다. 전용 책상의 화면을 점검하려면 `desk_look`으로 받은 이미지를 직접 확인한다. 개인 책상에는 이 동작이 없다.
     - `desk_look`이 성공해도 모델이 파일 위치만 받을 수 있다. 이때 같은 응답의 `imagePath`를 이미지로 연다. Antigravity의 `read_file`에는 그 경로를 `Path`로 준다. 이미지가 열리지 않으면 화면 확인은 미완료로 남긴다. 대화상자가 가린 부분도 확인 범위에서 뺀다.
     - 그림의 `coverage`는 창이 덮였는지(`obstructed`), 보호 처리가 전체(`masked`) 또는 일부(`partly-masked`)에 적용됐는지 알린다. `maskedPixels`는 겹친 영역을 한 번만 센 값이다. 원래의 글이나 가린 위치는 보내지 않는다. `unmasked`는 보호 영역이 없다는 뜻으로, 모델의 화면 확인 여부는 따로 점검한다. 면적 정보가 없는 구판에서는 `unknown`으로 남긴다.
     - **Antigravity CLI**는 큰 도구 응답을 파일에 저장하고 모델에 경로만 보낸다. `initialize`에서 `clientInfo.name`이 `antigravity-client`인 세션은 첫 안내를 UTF-8 기준 10 KiB의 98% 이내로 맞춘다. 옛 브리프의 설명을 먼저 줄여 현재 카드와 선택을 남긴다. 토큰 발급 순서와 인자 검사는 같다.
     - **방 범위 거르기 및 가림 합산 (`p5t-guidance-budget-scope`)**: `createGuidanceRoomScope`(`임시 이름(승인 전)`)가 모든 카드 출처(`inspect`, `screen/snapshot`, `brief/context`, `desk/current`)에 보드 소속 판정(`resolveCardBoardIdentifiers`/`expandBoardIdentifiers`)을 적용해 다른 보드 소속이 확인된 카드는 `visibleCards`와 `selectedCards`에서 제외한다(현재 보드를 알 수 없으면 보드 표시가 있는 카드를 제외하고 `unavailable`에 건수를 밝힘). 가림(opaque/사생활/로그인/사용자 제외/비-HTTP 브라우저 카드) 판정은 범위와 무관하게 모든 출처에서 합산(`collectOpaqueCardIds`, `opaqueCardIds`)해 제목·호스트를 노출하지 않는다.
     - **지침 예산: 규칙 상한·카드 몫·action 목록 축약 단계 (`p5t-guidance-budget-scope`)**: 작업 규칙은 저장소 현행 문서(`docs/skills/egdesk-desk-briefing/SKILL.md`, `docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`, `docs/skills/egdesk-visual-brief/SKILL.md`)에서 직접 불러오며, 모든 경로 공통으로 `fitEgdeskWorkingRulesToBudget`(`임시 이름(승인 전)`)가 규칙 원문 합계를 `EGDESK_GUIDANCE_RULES_BUDGET_BYTES = 8000`바이트(절별 최소 `EGDESK_GUIDANCE_RULES_SECTION_FLOOR_BYTES = 360`) 이하로 물 채우기 배분한다(초과 절은 원문 앞부분 + 잘림 표시 줄 + `truncated: true` + `readFull: { file, startLine, endLine }` + `rules.readFullHow`). 도구 출력 한도(`guidanceOutputLimitTokens`, Claude·Codex 기본 `CLAUDE_MCP_OUTPUT_LIMIT_TOKENS = 10000`)가 있는 경로에서는 한 줄 JSON(`compact: true`)으로 직렬화해 실제 응답을 `claudeToolResultBound`로 재어 한도의 `EGDESK_GUIDANCE_OUTPUT_MARGIN = 0.98` 안에 맞춘다. 이때 카드 목록(`visibleCards + selectedCards`)은 `EGDESK_GUIDANCE_CARDS_BUDGET_BYTES = 1000`바이트(선택·포커스 우선, 한도 부족 시 `1 -> 0.5 -> 0.25 -> 0.125 -> 0` 축소, `visibleCardsTruncated`/`visibleCardsOmitted` 표시)·진행 중 작업은 `EGDESK_GUIDANCE_RUNS_MAX = 8`건으로 맞추고, 규칙 원문을 `EGDESK_GUIDANCE_RULES_COMFORT_BYTES = 5000`바이트 아래로 깎아야 하면 먼저 `EGDESK_GUIDANCE_ACTIONS_LEVELS = ['full', 'trim', 'skeleton', 'names']`(`임시 이름(승인 전)`) 순서로 action 목록을 줄인다(`trim`: 설명 200자 + 스키마 prose 제거, `skeleton`: 설명 100자 + `type`/`enum`/`required`/`properties` 뼈대, `names`: 설명 80자 + `required`/`optional` 이름만, `actionsNote`로 안내). 한도가 없는 stdio 경로는 `desk_*`와 카드 action을 `full`로 싣고, 걷어 내는 중인 옛 브리프 action은 `names`로 줄인다(`guidanceActionList`). 이 경로의 응답은 긴 값만 항목마다 줄을 바꾼 JSON(`linedJson`)이라, 답을 파일로 받아 줄 단위로 읽는 에이전트도 나눠 읽을 수 있다(2026-12-29).
     - **서버 측 순서·토큰·스키마 강제**: 첫 `action` 없는 호출이 완료되기 전에 어떤 `action`이든 호출하면 `GUIDANCE_REQUIRED`로 거절한다(`initialize` 생략 시에도 동일). 후속 `action` 호출에서는 해당 세션의 **`sessionToken`을 필수로 요구**하며 누락 시 `SESSION_TOKEN_REQUIRED`, 불일치 시 `INVALID_SESSION_TOKEN`(`timingSafeEqual`)으로 거절한다(레인 `p5t-guidance-budget-scope`). 알 수 없는 `action`(`UNKNOWN_ACTION`)과 스키마 불일치 `args`(`INVALID_ARGS` + 원래의 전체 `argsSchema` 반환)를 거절하고, 유효한 호출만 기존 핸들러(`egdesk-desk-mcp-core.mjs`, `antigravity-card-mcp-server.mjs`, `egdesk-brief-mcp-core.mjs`)로 위임한다.
  2. **EG-Desk 실행 에이전트 자동 주입 (`helper/egdesk-engine-single-mcp.mjs`, `임시 이름(승인 전)`)**:
     - `helper/codex-bridge-server.mjs`가 `isSingleToolMcpEnabled(process.env)` 결과를 Antigravity·Claude·Codex 어댑터에 전달해 채팅 카드에서 실행되는 에이전트도 단일 도구 `egdesk`를 자동으로 받도록 연결했다.
     - 각 엔진의 기존 방/보드/읽기 전용/불투명 URL 경계를 유지한 채 내부 도구 집합을 `customActions`로 감싸며, Claude와 Codex 경로 모두 `outputLimitTokens = CLAUDE_MCP_OUTPUT_LIMIT_TOKENS`(`10000`) 기반 `guidanceOutputLimitTokens` 및 `boundedCallToolResult` 출력 상한을 적용한다(상세 엔진별 연동은 [`EGDESK_ENGINE_ANTIGRAVITY.md`](./EGDESK_ENGINE_ANTIGRAVITY.md) §7 참조).
  3. **기존 MCP 읽기 도구 응답 가림 선택 플래그 (`legacyredact`, `legacyredact2`)**:
     - `EGDESK_LEGACY_TOOL_REDACT`(`EGDESK_LEGACY_TOOL_REDACT_FLAG`, `임시 이름(승인 전)`, 기본 꺼짐)가 켜지면 단일 도구 라우팅(`createEgdeskMcpServer`)과 기존 stdio 서버(`helper/egdesk-brief-mcp-stdio.mjs`, `helper/egdesk-desk-mcp-stdio.mjs`)가 `createLegacyToolRedactor` / `redactLegacyToolResult` / `redactLegacyToolPayload`(`임시 이름(승인 전)`)를 통해 기존 읽기 도구 4종(`EGDESK_LEGACY_TOOL_REDACT_ACTIONS = ['desk_inspect', 'egdesk_canvas_context', 'egdesk_list_cards', 'egdesk_read_card']`, `임시 이름(승인 전)`)의 응답 JSON 본문에 지침과 같은 규칙을 적용한다.
     - 로그인·사설·불투명(`opaque`) 카드는 `title`을 `''`, URL/호스트 키(`host`, `url`, `uri`, `path`, `lastObservedUrl`)를 `null`, `visibleText`를 `[]`로 비우고 `opaque: true`를 표시한다. 일반 카드의 제목·URL/경로·`visibleText`·`board.title`은 지침의 `sanitizeGuidanceText`로 비밀·개인정보를 가리되 140자 지침 길이로 자르지 않는다.
     - `desk_inspect`와 `egdesk_canvas_context` 응답에는 `createGuidanceRoomScope` 방 범위 거르기를 함께 적용해 다른 보드 소속이 확인된 카드를 제외하고 `count`와 선택/포커스 카드 ID 참조를 정리한다(`egdesk_list_cards`·`egdesk_read_card`는 자체 방 범위를 유지). 가림 판정은 브리지 `/v1/desk/current`·`/v1/screen/snapshot` 출처를 합산(`collectOpaqueCardIds`, 단일 도구 `card` 그룹은 직전 조회 결과 재사용, 엔진 `customActions`는 추가 브리지 조회 없이 응답 내 표시만 사용)하며, 브리지 출처 읽기가 실패하면 닫힌 쪽(`sourceReadFailed: true`, R5-L4)으로 카드의 `host`·URL 키·`title`·`visibleText`와 그래프 텍스트를 비우고 `opaque: true`로 표시한다.
     - **진행 중 작업·프레임·연결선의 방 범위 거르기 (`ongoingroom`)**: 지침 컨텍스트의 진행 중 작업(`ongoingWork.activeRuns`)도 카드와 같은 방 범위(`createGuidanceRoomScope`의 `admitsWork`)로 거른다. 실행 중인 채팅 스레드(`running`, `activeTurnId`, 상태 `running`/`in_progress`/`streaming`)와 태스크(`tasks`·`activeTasks`, 최대 `20`개)와 스토리라인은 다른 보드 소속이 확인되면 싣지 않고, 연결된 카드가 가림(opaque) 카드이면 제목을 비우며 나머지 제목은 `sanitizeGuidanceText`를 거친다. 현재 보드를 알 수 없어 뺀 항목 수는 `unavailable`에 사실대로 밝힌다. 기존 도구 응답 가림 플래그(`EGDESK_LEGACY_TOOL_REDACT`)가 켜진 `desk_inspect`·`egdesk_canvas_context` 응답은 `frames`와 연결선 목록(`connections`, 실응답의 `connectors`)에도 같은 방 범위를 적용한다. 다른 보드로 확인된 프레임을 빼고, 연결선은 끝점(`from`·`to`·`source`·`target`, 카드·프레임 ID 키, `cardIds`)이 제외된 카드·프레임을 가리키면 통째로 뺀다. 남은 연결선·프레임의 글자(`label`·`title`·`name`·`subjectId`·`description`)는 가림(opaque) 항목이면 비우고(`opaque: true`) 아니면 글자 가림을 거친다. 새 플래그는 없다(기존 플래그 `EGDESK_LEGACY_TOOL_REDACT` 범위).
     - **Antigravity 직접 카드 MCP 서버 경로 (`legacyredact2`)**: `EGDESK_SINGLE_TOOL_MCP=off`로 Antigravity가 단일 도구 래퍼 없이 직접 카드 MCP 서버(`createAntigravityCardMcpServer`)를 쓰는 경우에도 `mcpEnabled && isLegacyToolRedactEnabled(env)`이면 `createAntigravityBridgeWiring`이 `createLegacyToolRedactor()`를 생성해 `redactToolResult`(`임시 이름(승인 전)`) 훅으로 전달한다. `egdesk_list_cards`와 `egdesk_read_card` 응답에 `deskStore.current().state`·`getScreenSnapshot()`을 합쳐 동일한 가림 규칙을 적용한다. 플래그가 꺼져 있으면 `legacyRedactor`/`redactToolResult`를 만들지 않으며 기존 응답과 바이트 단위로 같다.
- **켜고 끄는 플래그와 기본값**:

| 이름 | 기본값 | 켜는 법 | 임시 이름 |
|---|---|---|---|
| `EGDESK_SINGLE_TOOL_MCP` (브리지 env) | 브리지 켜짐(`true`) / 어댑터 단독 꺼짐(`false`) | 기본 켜짐 (`off`/`0`/`false`/`no`/`disabled`로 끔; 단독 생성 시 명시 전달) | `임시 이름(승인 전)` |
| `EGDESK_LEGACY_TOOL_REDACT` (브리지·stdio env) | 꺼짐(`false`) | `'on'`/`'1'`/`'true'`/`'yes'`/`'enabled'` | `임시 이름(승인 전)` |
| `EGDESK_BRIDGE_PORT` / `EGDESK_BRIEF_PORT` | `39218` | 루프백 포트 번호 지정 | 기존 식별자 |
| `EGDESK_AGENT` / `EGDESK_BRIEF_AGENT` | `'external'` | 기본 출처 표시 문자열 지정 | 기존 식별자 |
| `EGDESK_CARD_MCP_URL` / `EGDESK_CARD_MCP_NONCE` | 미설정 | 루프백 HTTP 카드 MCP 대상·논스 지정 | 기존 식별자 |

  - 지침 예산 상수(`임시 이름(승인 전)`, 기본값): `EGDESK_GUIDANCE_RULES_BUDGET_BYTES = 8000`, `EGDESK_GUIDANCE_RULES_SECTION_FLOOR_BYTES = 360`, `EGDESK_GUIDANCE_RULES_COMFORT_BYTES = 5000`, `EGDESK_GUIDANCE_CARDS_BUDGET_BYTES = 1000`, `EGDESK_GUIDANCE_RUNS_MAX = 8`, `EGDESK_GUIDANCE_OUTPUT_MARGIN = 0.98`, `EGDESK_MCP_MAX_RESPONSE_BYTES = 4 MiB`.
- **관련 모듈·시험 파일**:
  - 모듈: `helper/egdesk-mcp-core.mjs`, `helper/egdesk-mcp-stdio.mjs`, `helper/egdesk-brief-mcp-stdio.mjs`, `helper/egdesk-desk-mcp-stdio.mjs`, `helper/egdesk-engine-single-mcp.mjs`, `helper/egdesk-claude-limits.mjs`, `helper/codex-bridge-server.mjs`, `helper/codex-engine-adapter.mjs`, `helper/claude-engine-adapter.mjs`, `helper/antigravity-engine-bridge.mjs`, `helper/antigravity-engine-adapter.mjs`, `helper/antigravity-card-mcp-server.mjs`, `helper/antigravity-acp-translate.mjs`.
  - 시험: `helper/egdesk-mcp-stdio.test.mjs`, `helper/egdesk-mcp-guidance-budget.test.mjs`, `helper/egdesk-mcp-guidance-scope.test.mjs`, `helper/egdesk-mcp-legacy-redact.test.mjs`, `helper/antigravity-card-mcp-legacy-redact.test.mjs`, `helper/egdesk-engine-single-mcp.test.mjs`.
  - 연동 문서: `apps/firefox-ui-demo/README.md`, `docs/skills/egdesk-desk-briefing/SKILL.md`, `docs/skills/egdesk-visual-brief/SKILL.md`.
- **알려진 한계**:
  - `EGDESK_SINGLE_TOOL_MCP`와 `EGDESK_LEGACY_TOOL_REDACT`는 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에 등록되어 있으며 실제 엔진 점검 컴포지션에서는 재현하지 않는다.
  - Antigravity 단일 도구 지침 컨텍스트는 세션/보드 범위를 지키기 위해 `ongoingWork`를 의도적으로 노출하지 않는다(`ongoingWorkRead: false`).
  - Claude/Codex에서 노출할 내부 도구가 0개인 세션은 단일 도구 래퍼를 씌우지 않고 원본을 그대로 통과시킨다.
  - 도구 수가 비정상적으로 많아 `names` 단계·카드 0장·규칙 최소 몫으로도 출력 한도에 들지 않으면 내용을 임의로 깎지 않고 반환해 호출 측 한도 검사(`boundedCallToolResult`)가 도구 오류로 알린다.
- **대표님 결정 대기 항목**:
  - `EGDESK_SINGLE_TOOL_MCP`, `EGDESK_LEGACY_TOOL_REDACT`(기본 켜짐 전환 여부 포함), 단일 MCP 서버/래퍼 식별자, 지침 예산 상수(`EGDESK_GUIDANCE_*`, `EGDESK_MCP_MAX_RESPONSE_BYTES`, `임시 이름(승인 전)`) 확정.

---

## 9. 아트보드 SVG ID 격리·토큰 전용 색상 검사 및 CSS 스코핑 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `87ee7957`, `1e4fe373`, 레인 `artboard-lookoff`):
  1. **토큰 전용 색상 검사 (`EGDeskVisualWidgets.sys.mjs`)**:
     - 아트보드(`widgetType: 'diagram', variant: 'artboard'`) SVG의 색상 속성(`fill`, `stroke`, `stop-color`)에서 원시 `#hex`, `rgb()`, 색상 이름을 차단하고 `var(--egd-*)`/`var(--egdv-*)` 토큰, `none`/`transparent`/`currentColor`, 같은 SVG 안을 가리키는 `url(#id)`만 허용한다. 거절된 색상은 드롭하고 경고(`raw-hex-color` 또는 `non-token-color`)에 기록한다.
  2. **SVG별 ID 및 `url(#...)` 참조 격리 (`scopeArtboardSvg`, `nextArtboardIdScope`, 모두 `임시 이름(승인 전)`)**:
     - 렌더 시 위젯 인스턴스마다 고유 접두사 `egdab<base36>`(`nextArtboardIdScope`, 기존 DOM 충돌 시 최대 32회 탐색 후 타임스탬프+카운터 폴백)를 할당해 최상위 `svg`에는 `${idScope}-s0-`, 각 `panels[i].svg`에는 `${idScope}-s${i + 1}-`를 부여한다.
     - 같은 SVG 안의 중복 `id`는 첫 정의만 유지하고 나중 정의를 드롭(`duplicate-id` 경고)하며, 같은 SVG 안에 정의되지 않은 `url(#...)` 참조(`fill`, `stroke`, `stop-color`, `marker-start`, `marker-end`)는 드롭(`unresolved-ref` 경고)한다. 이로써 여러 아트보드·패널이 모두 `id="arrow"`를 써도 서로 또는 크롬 문서와 충돌하지 않는다.
     - `validateVisualWidgetSpec`와 `renderVisualWidget`는 거절된 항목이 있을 때만 `warnings` 배열을 포함하고, `eg-desk-surface.uc.js`의 `desk_annotate` 응답은 `widgetWarnings`가 비어 있지 않을 때만 `warnings` 필드를 붙여 반환한다.
  3. **CSS 스코핑 및 글자 크기 토큰 정리 (`d1-artboard-ids`, `d1b-artboard-scope`)**:
     - `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-DESKTAIL` 내부)의 아트보드 선택자 29개를 모두 `:where(:root.egd-design-virtual) `로 스코핑하고, 소수점 글자 크기(`10.5px`/`13.5px`/`11.5px`)를 `var(--egd-text-xs, 11px)`/`var(--egd-text-lg, 13px)`/`var(--egd-text-md, 12px)` 토큰으로 교체했다.
     - `docs/skills/egdesk-desk-briefing/SKILL.md`에 색상·ID 참조·크기 상한 규칙과 `<defs><marker id="arrow">` 예시를 반영했다.
  4. **룩 꺼짐 인라인 구조 폴백 (`artboard-lookoff`)**:
     - `EGDeskVisualWidgets.sys.mjs`의 `ARTBOARD_LOOK_CLASS = 'egd-design-virtual'`·`isArtboardLookOn`·`syncArtboardStructuralFallback`·`bindArtboardLookFallback`(`임시 이름(승인 전)`)이 문서 루트에 `.egd-design-virtual` 클래스가 없을 때 아트보드 노드에 구조 인라인 스타일을 적용하고, 룩이 다시 켜지면 루트 `class` 관찰자가 인라인 폴백을 제거해 `:where(:root.egd-design-virtual)` CSS로 복귀시킨다.
- **켜고 끄는 플래그와 기본값**:
  - SVG ID 격리·토큰 색상 검사·`warnings` 반환에는 별도 기능 플래그가 없다(**항상 활성**).
  - 아트보드 CSS 규칙은 `:where(:root.egd-design-virtual)` 아래에 있으므로 Virtual 겉모습(`egdesk.design.virtual` pref 기본 켜짐 / `EGDESK_DESIGN_VIRTUAL` 브리지 플래그 기본 꺼짐)이 켜진 동안 적용된다.
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskVisualWidgets.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`, `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-DESKTAIL`).
  - 문서/스킬: `docs/skills/egdesk-desk-briefing/SKILL.md`.
  - 시험: `scripts/egdesk-artboard-widget.test.mjs`.
- **알려진 한계**:
  - 아트보드 1개당 노드 상한(`MAX_ARTBOARD_SVG_NODES = 240`)과 중첩 깊이 상한(`MAX_ARTBOARD_SVG_DEPTH = 8`)을 넘기는 요소는 경고 없이 잘린다.
  - `warnings` 배열은 `MAX_ARTBOARD_WARNINGS = 24`건으로 상한을 두고 초과분은 `{ code: 'more', message }` 1건으로 요약한다(최대 25건).
  - `validateVisualWidgetSpec`를 거치지 않고 `sanitizeArtboardSvg`만 직접 호출하면 `scopeArtboardSvg`는 실행되지 않는다.
- **대표님 결정 대기 항목**:
  - `scopeArtboardSvg`, `nextArtboardIdScope`, `ARTBOARD_SVG_REF_ATTRS`, `MAX_ARTBOARD_WARNINGS`, `widgetWarnings`, `DESKTAIL` 등 내부 식별자(`임시 이름(승인 전)`) 유지 여부.

---

## 10. Round 2026-12-17 구현 보강: 내부·외부 통합 공간 설계, 보드 전체 맥락 배치 및 2계층 자가검수

- **무엇이 바뀌었나** (Round 2026-12-17 통합 레인 `a1`, `a2`, `b1`, `w2a`, `w2b`, `fx1`, `fx2`, `d3a`, `d3b`):
  1. **내부 위젯 공간 디자인 시스템 (`overlay/resources/EGDeskVisualWidgets.sys.mjs`, `overlay/CSS/eg-desk-surface.uc.css` `EGD-DESIGN-V9-VISQAFIX`)**:
     - **내부 공간 토큰 (`INNER_SPATIAL_TOKENS`) 및 CJK 폭 메트릭 (`estimateVisualTextWidthPx`)**: 위젯 내부 패딩·노드 간격·최소 글꼴 하한(`11px`)·엣지 라벨 간격을 단일 토큰으로 통합하고, 한글·CJK 전각 폭을 반영한 텍스트 폭 추산으로 노드·표·도식 크기를 계산한다.
     - **충돌 `0px²` 엣지 라벨 및 2×2 사분면 배치**: `placeEdgeLabelsWithoutOverlap`이 플로우/도식 엣지 라벨 pill이 노드나 인접 라벨과 겹치지 않게(`0px²`) 배치하며, 2×2 사분면(`compare` `variant: 'quadrant'`)은 모든 점·라벨·네 모서리 사분면 제목 간 충돌을 회피하도록 좌표를 선계산한다.
     - **권장 크기 산정 및 렌더 전 기하 점검**: `computeWidgetRecommendedSize`가 위젯 유형·CJK 길이·4-rank 도식 높이를 반영해 `1440×900` 화면 도크 여유까지 고려한 권장 크기를 계산하고, `auditWidgetInnerSpecGeometry`가 렌더 전에 사분면 라벨 충돌(`quadrant-label-overlap`) 등 내부 스펙 기하 결함을 사전 검출한다.
     - **좁은 카드 보호·연속 타임라인·WCAG 1.4.11 토큰 경계 대비**: 좁은 카드에서 표·도식이 잘리지 않도록 `.egd-widget-compare-table-wrap` / `.egd-widget-matrix-wrap` / `.egd-widget-flow-wrap` 가로 스크롤 래퍼(`overflow-x: auto; max-width: 100%`)와 `.egd-widget-card` / `.egd-widget-bar-track` `border-box` 정합성을 적용했고, `.egd-widget-timeline-item` `::before`/`::after` 돌출 없는 연속 타임라인 커넥터를 구현했다. 엣지 라벨 pill 및 VPC 전환/출처 칩 경계는 토큰 조합(`var(--egd-on-surface-variant)`, `var(--egd-primary)`, `var(--egd-warning-ink)`, `color-mix(...)`)으로 보강해 라이트·다크·고대비 모드 전반에서 WCAG 1.4.11 기준(`>= 3.0:1`)을 상회하는 `>= 3.8:1`~`6.54:1` 대비를 충족한다.
  2. **보드 전체 맥락 배치 솔버 (`overlay/resources/EGDeskCanvasLayout.sys.mjs` + `overlay/JS/eg-desk-surface.uc.js`)**:
     - 전용 브리프 구역을 두지 않고, `computeBoardTopography`가 보드 전체의 카드·프레임·앵커 분포와 실측된 `safeViewportRect()` HUD 인셋(이중 차감 제거)을 함께 읽어 배치 공간을 계산한다.
     - `resolveContextualPlacement`는 기존 카드를 함부로 밀어내지 않고 앵커 인접·가시 HUD 안전 포켓을 우선 탐색해 `0px²` 충돌로 배치한다. 동일 주제·앵커에 대한 반복 갱신은 새 카드를 늘리지 않고 제자리 갱신(`action: 'update-existing'`)을 수행하며 `undoGroupId` 기반 1스텝 `⌘Z` 원자적 Undo/Redo를 유지한다(사람 드래그 뮤텍스 등으로 제자리 갱신이 불가하면 인접 빈 포켓으로 폴백).
     - `validateExplicitGeometry`는 명시 좌표가 전달된 경우에도 `32px` 크롬바(`BOARD_CHROME_BAR_HEIGHT_PX = 32`)·기존 카드·HUD 충돌을 검사하고, 충돌 시 빈 포켓 복구안(`repairSuggestion`)을 산출한다.
  3. **2계층 요소별 자가검수 게이트 (`overlay/resources/EGDeskVisualAudit.sys.mjs` + `helper/egdesk-visual-decision-audit.mjs` + `helper/egdesk-desk-tools-http.mjs` + `helper/egdesk-desk-mcp-core.mjs`)**:
     - 브리지 경로 `POST /v1/desk/visual-audit`과 MCP 7번째 네이티브 도구 `desk_audit_visual`로 연결된다.
     - **Layer A (결정론적 Gecko DOM/SVG 기하 측정, `EGDeskVisualAudit.sys.mjs`)**: `extractVisualElementInventory` / `auditVisualRegionGeometry`가 실제 Gecko DOM/SVG 요소 `E1..En`(다중 카드 ID·HUD ID 보존)에 대해 요소 겹침(`>= 0.5px²`), 부모 클리핑/오버플로(`> 1px`), 글꼴 하한(`VISUAL_AUDIT_MIN_FONT_PX = 11px`), 플레이스홀더 문구(`isPlaceholderText`), HUD 가림을 결정론적으로 측정한다. **Layer A가 실패하면 외부 결정 모델 API를 0회 호출하고 즉시 중단**해 요소별 수정 힌트를 반환한다.
     - **Layer B (단일 배치 블라인드 결정 모델 비평, `egdesk-visual-decision-audit.mjs`)**: Layer A 통과 시에만 `EGDeskTextSanitizer`로 살균한 목표·근거·`E1..En` 인벤토리·토폴로지 요약을 작성자 변명/자기합리화 필드 없이 `gemini-decision-2` 결정 모델(OpenAI Decisions 공용 계약, `helper/egdesk-decision-egress.mjs` 등록)에 단일 배치 `<= 400`문항(`VISUAL_AUDIT_DECISION_LIMIT = 400`, 최대 120요소 × 3문항 + 보드 2문항 = 최대 362문항)으로 전송해 요소별 근거성·효용·시각적합성을 평가한다. 결정 클라이언트가 미설정이거나 오류/무응답이면 P7 정직 보고(`{ ok: false, pass: false, status: 'decision_unavailable' }`)를 반환하며 가짜 통과를 만들지 않는다.
  4. **Phase 3 레거시 Brief 삭제 게이트 유지**:
     - 기존 14,109줄 레거시 Brief 서브시스템(`EGDeskBriefSpatialCanvas.sys.mjs` 등) 삭제는 본 보강과 별개로 **소유자의 명시적 승인(sign-off) 대기 상태**를 그대로 유지한다.
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskVisualWidgets.sys.mjs`, `overlay/resources/EGDeskCanvasLayout.sys.mjs`, `overlay/resources/EGDeskVisualAudit.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`, `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-VISQAFIX`), `helper/egdesk-visual-decision-audit.mjs`, `helper/egdesk-decision-egress.mjs`, `helper/egdesk-desk-tools-http.mjs`, `helper/egdesk-desk-mcp-core.mjs`.
  - 시험: `scripts/egdesk-visual-widgets-inner-spatial.test.mjs`, `scripts/egdesk-board-aware-placement.test.mjs`, `scripts/egdesk-visual-audit-two-layer.test.mjs`, `scripts/egdesk-wave2-spatial-audit-vpc-http.test.mjs`, `scripts/egdesk-wave2-overlay-spatial-audit-vpc.test.mjs`, `scripts/egdesk-live-gecko-wave20-spatial-visual-cert.test.mjs`, `scripts/egdesk-live-gecko-wave23-all-widgets-gallery.test.mjs`, `scripts/egdesk-live-gecko-wave24-wcag-a11y-cert.test.mjs`, `scripts/egdesk-live-wave24-real-firefox-bridge-mcp-e2e.test.mjs`, `helper/egdesk-desk-tools-mcp.test.mjs`.

---

## 11. Round 2026-12-17 Part II 보강: 위젯 정밀화, 보드 단위 감사, 스토리라인 배치 및 6초 실시간 결정 모델

- **무엇이 바뀌었나** (Round 2026-12-17 Part II, 위젯·보드 배치와 검사 보강):
  1. **공용 시각 위젯 4종 정밀화 (`overlay/resources/EGDeskVisualWidgets.sys.mjs`, `overlay/CSS/eg-desk-surface.uc.css` `EGD-DESIGN-V9-VISQAFIX`)**:
     - **`chart:kpi` 별칭 및 동적 다중 줄 높이**: `CHART_METRICS_VARIANTS`가 `metrics` 외에 `kpi`, `metric`, `kpi-grid` 별칭을 정규 수용하고, `computeWidgetRecommendedSize`가 각 KPI 타일의 라벨·값·증감 텍스트 줄바꿈 수(`wrapVisualTextLines`)를 반영해 동적 높이를 산출한다.
     - **`compare:matrix` 긴 한글 헤더 줄바꿈**: 열 폭 산정(`computeMatrixColumnWidths`)과 셀 줄바꿈 규칙을 정합화해 긴 한글 열 제목이 잘리거나 인접 셀과 겹치지 않는다.
     - **5+ 랭크 도식 분기 (선형 서펜타인 vs 다중 분기 계층형)**: `assignFlowDiagramRows`가 5개 이상 위상 랭크 그래프 중 선형·준선형(`branchingRankCount <= 1 && maxRankWidth <= 2`)은 좌->우·우->좌 서펜타인(serpentine) 가로 띠로 접어 뷰포트 안전 높이를 확보하고, 다중 분기(`branchingRankCount >= 2 || maxRankWidth >= 3`) 또는 `variant: 'layered'`는 계층형 랭크 행을 유지한다.
     - **P7 정직 비동기 `approval` 카드 및 `decidedAt`**: 승인/거절 동작이 비동기 결과 확정 후에만 상태를 갱신하고 `<time>` 요소에 `decidedAt` ISO 시각을 기록하며, 실패 시 낙관적 가짜 승인을 남기지 않고 대기 상태로 복원한다.
  2. **보드 단위 `desk_audit_visual` 및 1-샷 `repairSuggestions` (`overlay/resources/EGDeskVisualAudit.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`)**:
     - 기존 카드 내부 검사에 보드 전체 기하 결함 3종을 추가했다: `connector_pill_collision`(비끝점 카드와 커넥터 라벨 pill 충돌 `> 1px²`), `frame_header_overlap`(Entity Frame 헤더와 멤버 카드 본문·크롬바 겹침 `> 1px²`), 줌 불변 월드 좌표 기준 `card_misalignment`(`cardWorldRects` 우선, 부재 시 `1 / rectScale` 정규화로 인접 형제 카드 `4px..28px` 어긋남 검출; `strictAlignment: true` 시 결함 승격).
     - 각 결함에 대응하는 기계 판독 가능 1-샷 복구안 `repairSuggestions`(`resize_card`, `move_card`, `align_cards`)을 함께 반환한다.
  3. **스토리라인 시퀀스 배치 및 `desk_annotate` 배치 후 자동 미세 조정 (`overlay/resources/EGDeskCanvasLayout.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`)**:
     - `planStorylineSequenceLayout`이 `row`, `grid`, `hub-and-spoke`, `compare-pair` 4가지 패턴(`STORYLINE_LAYOUT_PATTERNS`)으로 다중 카드 스토리라인 배치를 계산한다.
     - `desk_annotate`는 배치 직후 자체 Layer A 점검을 실행해 경미한 넘침(`<= 240px`)이나 HUD 스침(`hud_occlusion`)이 있을 때 `validateExplicitGeometry`와 프레임 충돌 검증을 통과하는 범위에서 1회 자동 미세 조정(auto-nudge/resize)을 적용하며, 전체화면 카드(`isCardFullscreen`)와 사람 잠금 카드(`isCardHumanLocked`)는 건드리지 않는다.
  4. **실시간 `gemini-decision-2` 6초 포그라운드 타임아웃 및 키 자동 해석 (`helper/egdesk-desk-tools-http.mjs`, `helper/codex-bridge-server.mjs`)**:
     - `POST /v1/desk/visual-audit` 포그라운드 결정 모델 호출에 `VISUAL_AUDIT_DECISION_TIMEOUT_MS = Math.max(FOREGROUND_DECISION_TIMEOUT_MS, 6000)`(최소 `6s`) 타임아웃을 적용한다.
     - `resolveVisualAuditDecisionClient`가 전역 기본 꺼짐 플래그를 변경하지 않고 `<dataDir>/settings/gemini-decision-key.txt` 또는 `GEMINI_API_KEY`에서 `gemini-decision-2` 키를 지연 자동 해석한다. 결정 모델이 '사용'일 때만 바깥에 묻고, '끔'(고른 적이 없어 '끔'으로 보이는 처음 상태 포함)이나 '기록만'일 때는 아무 데도 묻지 않으며 `forceDecisionAudit`도 이를 넘지 못한다. 겹침과 잘림을 이 컴퓨터에서 보는 첫 단계는 그대로 돈다(2026-12-25).
  5. **Phase 3 사전 분리 완료 (무삭제)**: `codex-bridge-server.mjs`의 `sanitizeCanvasContext`는 순수 ESM `overlay/resources/EGDeskTextSanitizer.sys.mjs`에서 직접 가져오고, 오버레이 `handleDeskCommandBridgeEvent`·`state.vpcHost`는 독립 `deskBridgeFetchJson`을 사용한다. 레거시 Visual Brief 삭제는 여전히 소유자 승인 대기 상태다.
- **관련 Part II 시험 파일**: `scripts/egdesk-wave43-perf-and-rail-fit.test.mjs`, `scripts/egdesk-wave44-widgets-board-audit-and-repair.test.mjs`, `scripts/egdesk-wave46-bridge-vpc-broker-and-gemini-audit.test.mjs`, `scripts/egdesk-live-wave50-part2-perf-widgets-repair-e2e.test.mjs`, `scripts/egdesk-live-wave54-4hop-mcp-stdio-vpc-broker-e2e.test.mjs`.
