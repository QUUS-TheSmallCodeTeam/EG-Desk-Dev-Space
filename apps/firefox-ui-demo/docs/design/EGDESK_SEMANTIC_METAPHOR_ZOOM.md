# EG-Desk Semantic Zoom & Concept-to-Card Flow Containers (개념의 실물 카드 · 흐름 시각화 & 줌 인/아웃)

- **Status**: Implemented & Blind-Audited Live (Macro/Meso/Micro LOD, Pin-Open, Real Mini-Card Stack, Live Persistent SVG Causal/Temporal Flow Edges, 2026-12-12)
- **Implementation Anchor**: `apps/firefox-ui-demo/overlay/resources/EGDeskEntityFrames.sys.mjs` (`CONCEPT_ZOOM_THRESHOLDS` 히스테리시스 `0.55/0.58`, `resolveConceptZoomLod`, `buildConceptMacroTileModel`, `computeConceptFlowEdges`, `buildConceptLinksFromOntologyGraph`, 영속 `conceptLinks` `serialize`/`hydrate`, 라이브 SVG 인과·시간 흐름 화살표 `setConceptLinks`/`syncFlowEdges`, `togglePinOpen`, `syncZoomLod`) + `overlay/CSS/eg-desk-surface.uc.css` (`*|*.egd-entity-frame-flow-*` + `vector-effect: non-scaling-stroke` + 반응형 Macro 타일 헤더) + `overlay/JS/eg-desk-surface.uc.js` 카메라 줌 루프·메모 앵커 재고정 연동 + `scripts/milestone5-philosophy-suite.test.mjs`, `scripts/wave3-live-depth.test.mjs`, `scripts/wave4a-deep-completion.test.mjs` & 헤드리스 Gecko Flow 18/19/20 Blind Visual Auditor `PASS`.
- **Owner Surface**: EG-Desk Firefox Shell (`apps/firefox-ui-demo/overlay/`)
- **Builds On**:
  - [`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) (Entity Frames · `관련 카드 묶기`)
  - [`EGDESK_AGENT_CAMERA_FOLLOW.md`](./EGDESK_AGENT_CAMERA_FOLLOW.md) (5단계 공간 줌 카메라 추종 · `desk -> board -> entity -> card -> detail`)
  - [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md) (Physical-World UX · `1동작=1액션` · Anti-ERP)
  - [`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md) (Situated POV · 3중 경계 원칙)
  - [`EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md) & [`EGDESK_POV_TIMESERIAL_HARNESS.md`](./EGDESK_POV_TIMESERIAL_HARNESS.md) (시계열 `.mp4` 흐름 검수 · 하네스)
  - [`EGDESK_UIUX_PHILOSOPHY.md`](./EGDESK_UIUX_PHILOSOPHY.md)

---

## 1. 문제 정의: "흩어진 카드(Scatter)"의 한계

작업 공간에 브라우저 카드, 파일 카드, 터미널, 메모, 온톨로지가 함께 놓여 있을 때:
- 에이전트가 카드를 이동하고 편집하는 모습만으로도 어느 정도 "무슨 일이 벌어지고 있는지(what's going on)"를 감으로 파악할 수는 있다.
- 그러나 작업 규모가 커져 카드가 10~30개로 늘어나고 사용자가 줌아웃해 전체를 조망하면, **단순히 작아진 사각형 창 여러 개가 흩어져 보일 뿐** 작업의 층위(Level)나 맥락 덩어리가 직관적으로 읽히지 않는다.
- 기존 `Entity Frame`은 카드를 사각형 테두리로 묶어주지만, 줌아웃했을 때도 내부 창을 그대로 축소해 보여주기 때문에 시각적 잡음(visual scatter)이 남는다.

---

## 2. 핵심 개념: '개념(작업 덩어리)'을 실물 카드 × 흐름(Flow)으로 여닫는 Semantic Zoom

> **철학 경계 (Anti-Forced-Metaphor)**: 모든 작업을 억지로 서류철·작업대 같은 물리 사물 그래픽으로 비유하는 것이 목적이 아니다. 핵심은 **추상적인 '개념·작업 덩어리'를 긴 글이 아니라 그 안의 실물 카드(브라우저·파일·터미널·메모)들과 카드 사이의 인과 흐름 표시로 직관화**하고, 줌 인/아웃으로 추상화 층위를 자연스럽게 여닫는 것이다.

단순히 줌 인/아웃으로 열고 닫기(공간 계층)만 해서는 "전체가 어떤 순서와 인과로 흘러가고 있는지"가 보이지 않는다. 이 모델은 **두 축을 하나로 결합**한다:
1. **수직 축 (Depth · 줌 인/아웃)**: 여러 실물 카드를 하나의 개념 덩어리(컨테이너)로 접었다가(Macro) 줌인해 내부 실물 카드 구성을 들여다보는(Meso/Micro) 계층.
2. **수평·시간 축 (Flow · 흐름 설명)**: 개념 덩어리들 사이, 그리고 컨테이너 내부의 실물 카드들 사이에서 **"어디서 시작해 무엇이 전달되어 지금 어디가 진행·막힘 상태인지"**를 살아 있는 연결 경로로 설명하는 서사적·인과적 흐름.

### 2.1 3단계 줌/열림 층위 (Level of Detail)

| 층위 | 상태 | 화면에 보이는 표현 | 사용자가 얻는 인지 |
|---|---|---|---|
| **Level 0 · Macro (멀리서 보기 / 닫힘)** | `folded` (접힘) 또는 `zoom < 0.55` (`macroEnter: 0.55`, `macroExit: 0.58` 히스테리시스) | 흩어진 카드 대신 **개념 컨테이너 1개**로 압축 표시. 억지 사물 일러스트 대신 **개념 제목 + 내부 실물 카드의 정돈된 미니 스택/아이콘(🌐 📄 >_) + 상태 펄스 + 현재 작업 중인 에이전트 배지**로 "이 개념이 어떤 실물들로 이루어져 있는지"만 최소 표시. | 글자 벽 없이 "지금 어떤 개념·작업 덩어리들이 어떤 흐름으로 이어지고 어디가 막혔는지" 1초 만에 파악. |
| **Level 1 · Meso (열림 / 줌인)** | `unfolded` (열림) 또는 `0.58 <= zoom < 1.15` (Pin-Open 포함) | 개념 컨테이너가 **스르르 열리며(Unfold)** 내부 작업 공간(Entity Frame)이 드러남. 그 안에 실제 브라우저·파일·터미널·메모 실물 카드와 연결 화살표(`○`)가 인과 순서대로 배치됨. | "이 개념이 실제 어떤 실물 카드(웹·코드·터미널)와 흐름으로 구현·진행되고 있는지" 구조 파악. |
| **Level 2 · Micro (카드 집중)** | `zoom >= 1.15` (`microEnter: 1.15`) 또는 카드 클릭/Focus | 개별 브라우저 페이지, 코드 라인, 터미널 출력, 브리프 블록을 확대/원배율로 직접 조작. 다시 줌아웃하거나 접기를 누르면 깔끔하게 Level 0 개념 컨테이너로 복귀. | 즉시 실무 실행 및 디테일 편집. |

### 2.2 흐름(Flow)의 2층 시각화 (핵심 가치)

사용자가 "지금 전체가 어떻게 돌아가고 있는지"를 직관적으로 이해하려면 **닫힌 상태의 큰 흐름(Macro Flow)**과 **열린 상태의 실물 카드 흐름(Meso Flow)**이 끊기지 않고 이어져야 한다.

1. **Macro Flow (개념 컨테이너 ↔ 개념 컨테이너 사이의 큰 흐름)**:
   - 닫힌 개념 컨테이너들은 책상 위에 무작위로 흩어져 있지 않고, **방향성 있는 흐름 선(Flow Edge)**으로 이어진다.
   - 예: `[요구사항 조사] --(핵심 조건)--> [코드 수정] --(패치 diff)--> [실화면 검증] --(통과)--> [최종 보고]`
   - 흐름 선 자체에 **현재 상태(완료된 구간 · 지금 실행 중인 활성 펄스 · 막힌 병목 지점)**와 **건너가는 전달물(1~3단어 짧은 라벨)**이 시각적으로 드러나, 글자를 길게 읽지 않아도 전체 진행 맥락이 한눈에 잡힌다.
2. **Meso Flow (컨테이너를 열었을 때의 내부 실물 카드 흐름)**:
   - 개념 컨테이너를 열면 내부의 실물 브라우저·파일·터미널·메모 카드도 단순 나열이 아니라 **인과 순서대로 연결된 내부 흐름**(`웹 참고 -> 코드 수정 -> 터미널 검증 -> 결과 메모`)으로 펼쳐진다.
   - 바깥에서 들어오던 입력 흐름 선(In-Edge)이 컨테이너 내부의 첫 실물 카드로 자연스럽게 이어지고, 마지막 카드의 결과 선(Out-Edge)이 다음 개념 컨테이너로 나가는 **연속된 파이프라인**을 형성한다.
3. **Spatial Flow 투어 (카메라가 흐름을 타고 이동)**:
   - 에이전트가 작업 경과나 구조를 설명할 때, 단순히 카드 몇 개를 점프하지 않고 **흐름 선을 따라 이동 -> 핵심 개념 컨테이너를 열어 내부 실물 카드와 인과 흐름을 보여줌 -> 다시 접고 다음 단계로 이동**하는 한 편의 스토리라인으로 안내한다.
   - 사용자는 언제든 흐름 위 특정 단계를 클릭해 멈추거나 직접 그 컨테이너 안으로 들어가 개입할 수 있다.

---

## 3. 개념 컨테이너의 실물 기반 시각 단서 (억지 사물 비유 지양)

컨테이너의 외형은 장난감 같은 사물 아이콘이나 딱딱한 ERP 위젯이 아니라, **그 개념을 구성하는 실물 카드들의 성격과 흐름 상태**를 절제된 시각 단서로 요약해 표현한다.

| 작업 성격 | 실물 카드 조합 | 닫힌 상태(Macro) 시각 단서 |
|---|---|---|
| **리서치 · 자료 수집** | 브라우저 + 메모 + 브리프 | 중첩된 실물 카드 겹침감 + 출처 카드 수·흐름 출력 포트 |
| **코드 구현 · 디버깅** | 파일 + 터미널 + Diff | 터미널 실행 펄스(초록/주황) + 수정 파일 수 배지 |
| **릴리즈 · 검증 파이프라인** | 시뮬 + 영상 + 브리프 | 단계 진행 점(dot) + 차단/통과 시그널 |
| **온톨로지 · 장기 주제** | 기억 지도 + 관련 실물 카드 | 연결된 사실 수 + 만료 임박 할당량 시그널 |

- 사용자는 자동 분류된 개념 묶음을 그대로 쓰거나, 실물 카드를 끌어넣고 빼면서(`1동작=1액션`) 자유롭게 개념 경계를 재구성할 수 있다.

---

## 4. 인터랙션 규칙 (Physical-World UX 계약 정합)

1. **자연스러운 줌 연동 (Semantic Zoom)**:
   - 캔버스를 줌인해 특정 비유 컨테이너가 뷰포트의 일정 비율 이상을 차지하면 자동으로 **열림(Unfold)** 상태로 전환되고, 줌아웃하면 다시 **닫힘(Fold)** 상태로 부드럽게 접힌다.
   - 자동 줌 전환 중 사용자가 **"열어 두기(Pin Open)"** 또는 **"접어 두기(Fold)"**를 명시적으로 클릭하면 해당 컨테이너는 사용자 의도를 우선 존중한다.
2. **1동작 = 1액션**:
   - **열기/닫기**: 비유 오브젝트 클릭(또는 더블클릭) 1회로 즉시 전개/접기. 드래그 중 보조 버튼 누르기 같은 부자연스러운 조합을 요구하지 않는다.
   - **카드 넣고 빼기**: 캔버스 위의 브라우저·파일·터미널 카드를 닫힌 비유 오브젝트 위로 그냥 끌어다 놓으면(Drag-to-Adopt) 폴더 안으로 쏙 들어가며, 열린 상태에서 밖으로 끌어내면 자연스럽게 분리된다.
3. **에이전트 실시간 작업 시각화**:
   - 에이전트가 닫힌 비유 컨테이너 내부의 터미널이나 파일을 조작할 때, 컨테이너 겉면에 은은한 활동 파동과 현재 조작 중인 대상 칩(예: `>_ 테스트 실행 중`)이 살아 움직인다.
   - 에이전트가 Spatial Flow 투어(`EGDeskAgentCameraFollow.sys.mjs`)로 설명을 진행할 때는 **전체 책상(Macro) -> 해당 비유 컨테이너 열기(Meso) -> 핵심 카드/라인 클로즈업(Micro) -> 다시 닫고 전체 조망** 흐름으로 자연스럽게 안내한다.
4. **모션 및 접근성**:
   - 열기/닫기 전환은 기존 `EGD-DESIGN-VIRTUAL` 모션 커브(`150~220ms`)를 따르며, `prefers-reduced-motion: reduce` 및 `화면·입력 > 항상 줄이기`에서는 즉시 전환한다.
   - 라이트·다크·고대비 전 모드에서 WCAG AA(`>= 4.5:1`) 대비와 키보드 `Enter`/`Space`(열기·닫기)·`Esc`(상위 레벨로 빠져나오기) 탐색을 지원한다.

---

## 5. 기존 EG-Desk 아키텍처와의 연결 지점 (구현 완료 vs 향후 확장)

기존에 구축된 모듈을 재작성하지 않고 자연스럽게 확장했다.

1. **구현 완료된 코어 (`EGDeskEntityFrames.sys.mjs` + `eg-desk-surface.uc.js`)**:
   - `CONCEPT_ZOOM_THRESHOLDS` (`macroEnter: 0.55`, `macroExit: 0.58`, `microEnter: 1.15`) 기반 `resolveConceptZoomLod`, `togglePinOpen`, `syncZoomLod` (중복 60fps DOM/SVG 재생성 방지 및 언바인드/삭제/편입/접기 시 접힌 카드 가시성 무손실 복원 포함).
   - `buildConceptMacroTileModel` (실제 카드 제목·종류 배지·활성 에이전트 펄스) + `computeConceptFlowEdges` (가로·세로·겹침 상단 우회 + 다중 행 장애물 감응 인터로우 통로 라우팅 + 라이브 DOM `offsetWidth`/`offsetHeight` 기반 매크로 외곽 앵커링) + `buildConceptLinksFromOntologyGraph` + 영속 `conceptLinks` (`serialize`/`hydrate`, 프레임 삭제 시 고아 링크 정리) + 라이브 SVG 인과·시간 흐름 화살표(`*|*.egd-entity-frame-flow-*`, `vector-effect: non-scaling-stroke`).
   - 캔버스 드래그·드롭 편입(`bindCardByDrop`/`adoptCardIntoFrame`), 프레임 이동 시 내부 카드·메모 앵커 동반 이동(`repinMemoCard`), 온톨로지 카드 `[기억]` 점프 연동 + 비주얼 온톨로지 그래프 안내(`더블클릭으로 캔버스 이동`) 및 주제 노드 더블클릭 -> 해당 캔버스 개념 프레임 자동 줌인·펄스 양방향 점프(`EGDeskSurfaceOntology.mjs` + `promoteEntityFrameFromDetail`), 접힌 개념 프레임 헤더 전폭 제목 줄바꿈(`240px` 타일 2줄 헤더) 및 중복 `[펼쳐두기]` 버튼 자동 숨김, 그리고 Spatial Brief 투어 스텝 진입 시 접힌/Macro 개념 프레임 자동 펼침 및 투어 종료 시 원복(`beforeSpotlightCard` + `onTourEnd`).
2. **향후 확장 후보 (Planned Extensions · 미구현)**:
   - 다단계 중첩 프레임(`parentFrameId`) 및 프레임별 `foldState` pref 영속화.

### 수용 기준 (검증 게이트)
- [x] 실물 카드를 개념 프레임으로 묶은 뒤 줌아웃(`zoom < 0.55`) 시 Macro 개념 타일 1개로 수렴하고 내부 카드를 숨김, 줌인(`>= 0.58`) 또는 `[펼쳐두기]` Pin-Open 시 무손실 복원 (단위 테스트 + Flow 18/19/20 실사 Gecko 검증)
- [x] 프레임 삭제·카드 분리·프레임 간 교차 편입·컨트롤러 종료 시 Macro/접힘으로 숨겨진 카드가 영구 숨김 없이 일관되게 관리됨 (`scripts/wave5-security-concurrency-audit.test.mjs`, `scripts/wave9-audit-visual-hardening.test.mjs`)
- [x] **Macro Flow(컨테이너 간 인과·시간 SVG 흐름 선 · 전달물 라벨)**가 가로·세로·가파른 대각선·겹침 배치 및 프레임 이동/접힘/콜드 재시작 복원을 따라 실시간 갱신됨 (`scripts/wave6-smart-edges-tour-continuity.test.mjs`, Flow 19/20/21/24)
- [x] Spatial Brief 투어 스텝 진입 시 닫힌/Macro 개념 프레임을 자동 펼치고 투어 종료 시 원래 상태로 무손실 복구 (`scripts/wave6-smart-edges-tour-continuity.test.mjs`)
- [x] 캔버스 카드를 프레임 위로 드래그해 편입(Drag-to-Adopt) 및 프레임 드래그 시 내부 카드·메모 동반 이동 동작
- [x] 비주얼 온톨로지 그래프 주제 노드 더블클릭 -> 기존 캔버스 개념 프레임 자동 줌인·펼침·펄스 양방향 점프 (중복 프레임 생성 없음, Flow 24 검증)
- [x] `Macro -> Meso -> Micro -> Macro` 왕복 및 `1024×768`~`1440×900` 라이트/다크 전 셀 겹침 `0px` · Blind Visual Auditor `PASS`
- [ ] 다단계 중첩 프레임(`parentFrameId`) 및 프레임별 `foldState` pref 영속화 (Planned)
