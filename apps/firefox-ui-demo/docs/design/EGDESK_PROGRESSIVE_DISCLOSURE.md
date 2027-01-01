# EG-Desk 점진적 공개(Progressive Disclosure) 설계 메모

작성: 2026-12-05
상태: 설계 메모 및 D2 기본 켜짐 플래그(`EGDESK_PROGRESSIVE_DISCLOSURE`, `=off`/`0`/`false`로 해제) 구현
기준 문서: `EGDESK_UIUX_PHILOSOPHY.md` (Desk 경험 최우선, P1/P5/P7/P8/P10/P15/P17), `ideas/confirmed/EGDESK_PRODUCT_VISION_AND_DEV_TODO.md`, `EGDESK_ONTOLOGY_WORLD.md`, V1 경험 리뷰

## 1. 왜 "초보자 모드 토글 · 튜토리얼 투어 · 툴팁 벽"을 피하고 점진적 공개를 택하는가

EG-Desk의 첫 경험은 크롬처럼 익숙한 브라우저 한 장으로 시작해, 휠이나 축소 동작으로 책상(Desk)을 발견하고, 대화 한 줄로 작업을 이어 가는 흐름이다(`EGDESK_PRODUCT_VISION_AND_DEV_TODO.md`, V1 경험 리뷰 흐름 9). 여기에 흔한 온보딩 패턴을 덧붙이면 핵심 철학과 정면으로 부딪힌다.

1. **초보자 모드 토글 배제 (P1 위반 방지)**
   - P1은 사용자가 모드·추론 강도·설정을 칸이나 토글로 미리 고르게 하지 않는다.
   - "초보자 / 전문가" 스위치는 제품을 둘로 가르고, 새 사용자에게 "언제 고급 모드로 넘어가야 하는지"를 스스로 판단해야 하는 인지 부담을 떠넘긴다.
2. **튜토리얼 투어 · 툴팁 벽 배제 (P17 위반 방지)**
   - P17은 "설명하지 말고 결과를 보여 준다"이다. 첫 사용 안내 단락, 스포트라이트 투어, 단계별 말풍선("여기를 눌러 ~하세요")은 글 벽(onboarding wall)을 만들어 사용자가 실제 일을 시작하기 전에 흐름을 끊는다.
   - 사용자는 설명서를 읽어서가 아니라, **행동과 그 자리의 결과**로 EG-Desk를 익힌다.
3. **점진적 공개(Progressive Disclosure)의 원칙**
   - 처음 열었을 때는 브라우저 · 대화 · 메모 중심의 핵심 도구만 간결하게 보인다.
   - 실제 사용 행동(책상 진입, 카드 생성, 대화 턴 누적, 기억 기록, 복수 엔진 연결 등)이 쌓이면 해당 시점에 의미가 생긴 고급 도구가 자연스럽게 열린다.
   - **사실은 절대 숨기지 않는다 (P7)**: 연결 실패, 로그인 필요, 저장되지 않은 상태, 실행 중인 에이전트 작업, P3 승인·질문은 단계와 무관하게 항상 그대로 보인다.
   - **배치와 카메라를 건드리지 않는다 (Desk 경험)**: 도구가 드러나거나 물러날 때 책상 위 카드 좌표·크기·카메라는 1px도 바꾸지 않는다.

## 2. 기본 노출 도구 vs 점진적 공개 고급 기능

### 2-1. 처음부터 기본 노출되는 핵심 도구 (Stage 0)
- **핵심 작업 카드**: Browser(초기 포커스 포함), 대화(Chat / Agent DM), 메모(Memo)
- **하단 도크**: 처음에는 대화, 새 메모, 브라우저, 선택, 책상 이동, 다른 카드와 도구(`create`) 여섯 버튼이 보인다. 앞의 세 버튼은 핵심 작업 카드를 열고 이름을 그림 옆에 적는다. 마지막 버튼은 기존 탈출구를 연다. 선택은 처음부터 켜져 있다.
- **기본 조작 버튼**: 선택과 책상 이동은 책상을 열 때부터 아래 도구 모음의 같은 자리에 있다. 여러 카드를 닫거나 옆에 놓인 카드에 닫기 단추가 필요하면 도구 모음 오른쪽에 표시한다. 터미널은 도크에 두지 않는다. 작업 확장 도구가 열리면 `[다른 카드와 도구]` 메뉴에 이름과 함께 나온다. 도크에 자리를 비워 두면 빈칸이 남고, 나중에 끼우면 옆 단추가 밀리기 때문이다.
- **기본 내비게이션과 사실 표시**: 창 제어, Board 전환기(`.egd-rail-switcher`), 상단 검색·AI 요청 입력(`.egd-rail-search`), 저장·미저장 사실 배지(`.egd-rail-save-btn`, `.egd-rail-dirty-badge`), `[다른 카드와 도구]` 메뉴 안의 파일(`shelf`) · 설정(`settings`), 모든 P3/P7 알림과 오류 상태

### 2-2. 사용하면서 단계적으로 드러나는 고급 기능 (4개 그룹)

| 그룹 키 | 대상 UI 요소 | 왜 처음에 숨기는가 | 자연스러운 공개 조건(마일스톤) |
|---|---|---|---|
| `workspaceTools` (작업 확장 도구) | `[다른 카드와 도구]` 메뉴의 터미널(`[data-id="terminal"]`)과 개발(IDE)(`[data-id="ide"]`) 및 그리기 도구/표식 토글(`.egd-dock-menu-tools`, `.egd-pd-draw-section`), 상단 미니맵(`[aria-label="미니맵"]`) | 첫 책상 진입 순간부터 터미널·IDE·그리기 7종·미니맵이 한꺼번에 뜨면 작업 기억 한계(그룹당 4개 내외)를 넘기고 ERP 인상을 준다. | 책상에 1회 이상 진입(`deskEntered >= 1`)하고, 카드 2회 이상 생성(`cardCreatedCount >= 2`) 또는 대화 1턴 이상(`chatTurnCount >= 1`)을 수행했을 때. 또는 단축키·검색 등으로 터미널/IDE/미니맵/그리기를 직접 열었을 때. |
| `engineControl` (AI 엔진 · 모델 · 추론 강도 선택) | 대화 카드 머리글의 엔진·추론 강도 선택 칩(`.egd-codex-engine-chip`) | P1에 따라 첫 사용자는 엔진·모델·추론 강도를 고르지 않고 바로 대화로 시작한다. 단, 칩이 이미 열려 있거나(`.egd-codex-engine-chip-open`, `[aria-expanded="true"]`) 엔진 오류가 있는 사실 상태는 가리지 않는다. | 대화 3턴 이상(`chatTurnCount >= 3`)을 진행했거나, 선택 가능한 AI 엔진이 2개 이상 준비되었을 때(`multiEngineReady === true`), 또는 사용자가 엔진 설정을 직접 열었을 때. |
| `ontologyMap` (온톨로지 기억 맵) | `[다른 카드와 도구]` 메뉴의 온톨로지 항목(`#egd-dock-menu [data-id="ontology"]`) | 기억이 아직 쌓이지 않은 첫 화면에서 "온톨로지"라는 용어는 전문용어 장벽(Jargon Barrier)이 된다. | 대화에서 기억/온톨로지 이벤트가 1회 이상 생겼거나(`memoryEventCount >= 1`), 대화 5턴 이상(`chatTurnCount >= 5`) 진행했거나, 답 아래 영수증 링크·대화 요청으로 온톨로지 카드를 열었을 때. |
| `diagnosticsDebug` (디버그 뷰 · 자원 계기판 · 고급 메뉴) | 상단 자원 사용량 가젯(`.egd-resource-gadget`), 상단 Desk 메뉴(`#egd-desk-menu-open`) · 복구 기록(`#egd-recovery-open`, 주의 필요 시 예외), 온톨로지 사람 뷰 안의 디버그 전환 버튼(`.egd-ontology-human-debug-btn`) | CPU/메모리 링과 세계 디버그 표는 진단·파워유저 도구로, 일상 첫 화면의 시각 소음(Visual Noise Floor)을 높인다. | 지속 사용(`deskEntered >= 2` && `chatTurnCount >= 8` && `cardCreatedCount >= 4`)에 도달하거나, 설정을 2회 이상 열었거나(`settingsOpenedCount >= 2`), 사용자가 디버그 층을 직접 열었을 때. |

### 2-3. 막히지 않는 최소한의 탈출구 (Escape Hatch)
숙련 사용자나 특정 고급 도구를 바로 쓰고 싶은 사용자를 막아서는 안 된다. 동시에 별도 토글 바나 상단 아이콘을 추가해 크롬을 늘리지 않는다(P5).

- **위치**: 이미 존재하는 하단 독 `[다른 카드와 도구]` 메뉴(`#egd-dock-menu`) 맨 아래에 조용한 `menuitemcheckbox` 한 줄(`data-testid="progressive-disclosure-toggle"`)만 둔다.
- **동작**:
  - 접힌 상태(점진적 공개 진행 중): `"고급 도구 모두 보기"` (보조 표기: 예 `1/4 열림`). 한 번 누르면 4개 그룹 전체가 즉시 열리고 로컬 상태(`expandedAll: true`)로 유지된다.
  - 모두 열린 상태: `"기본 도구만 간결히 보기"` (보조 표기: `모두 열림`). 다시 누르면 마일스톤 기반 표시로 되돌아간다.
- **행동 기반 즉시 해금**: 검색(`⌘K`), 단축키, 대화 영수증 링크 등으로 숨겨진 고급 기능에 직접 접근하면 해당 그룹이 그 즉시 해금되어 이후에도 계속 보인다.
- **기존 사용자 보호(Passive Derivation)**: 이미 대화·카드·복수 엔진이 쌓여 있는 기존 작업공간에서 플래그를 켜면, 현재 상태의 신호를 읽어 그에 맞는 단계부터 시작한다(이미 쓰던 도구를 Stage 0으로 되돌리지 않는다).

## 3. 상태 모델과 영속화

- **순수 모듈**: `apps/firefox-ui-demo/overlay/resources/EGDeskProgressiveDisclosure.sys.mjs`
- **로컬 프리프 키**: `egdesk.progressiveDisclosure.v1` (JSON 문자열, 모든 값이 기본값일 때는 저장하지 않고 프리프를 비워 깨끗하게 유지)
- **문구 상수**: 모든 새 사용자 문구는 단일 상수 `PROGRESSIVE_DISCLOSURE_COPY`에 모은다.
- **루트 상태 속성** (플래그와 가상 디자인 룩이 모두 켜졌을 때만 부여, 꺼짐 시 전혀 쓰지 않음):
  - 루트 클래스: `.egd-progressive-disclosure`
  - 속성: `data-egd-pd="on"`, `data-egd-pd-workspace="0|1"`, `data-egd-pd-engine="0|1"`, `data-egd-pd-ontology="0|1"`, `data-egd-pd-debug="0|1"`, `data-egd-pd-expanded="0|1"`

## 4. 기존 플래그와의 공존 원칙

1. **`EGDESK_DESK_REVEAL_TRANSITION` (W1: 포커스 -> 축소 연속 전환)**
   - W1이 브라우저 포커스에서 책상으로 나오는 연속 전환을 담당하고, S11은 그 전환 완료(`exitCardFullscreen`)를 첫 `desk_entered` 마일스톤으로 받는다. 카메라·모서리 반경·전환 타이밍에는 개입하지 않는다.
2. **`EGDESK_ONTOLOGY_HUMAN_MAP` (W2: 온톨로지 사람 기억 카드 + 숨김 디버그 층)**
   - W2는 온톨로지 카드 내부를 사람 뷰와 디버그 층(`.egd-ontology-human-debug-btn`)으로 나눈다. S11은 `[다른 카드와 도구]` 메뉴의 온톨로지 진입을 `ontologyMap` 마일스톤에 묶고, 디버그 전환 버튼 노출을 `diagnosticsDebug` 마일스톤에 묶어 두 단계 보호를 자연스럽게 잇는다. W2가 꺼져 있어도 기존 온톨로지 DOM은 건드리지 않는다.
3. **`EGDESK_DESK_OBJECT_PHYSICS` (W3: 자유 배치 · 드래그 물리감 · 직접 관계선)**
   - S11은 카드 좌표, 격자 스냅, 드래그 `inert`, 관계 실선을 전혀 수정하지 않는다. 도구가 열리거나 닫혀도 책상 위 물체 배치는 불변이다.
4. **`EGDESK_AGENT_ONSITE_PRESENCE` (W4: 에이전트 현장 신호 통합)**
   - S11은 에이전트 작업 표시, 화면 밖 가장자리 방향 큐, P3 승인·질문·실패 알림을 절대 가리지 않는다(P7). 대화 완료와 기억 생성 흐름은 자연스럽게 `chatTurnCount` / `memoryEventCount` 마일스톤을 전진시킨다.
5. **`EGDESK_AMBIENT_DESK_CHROME` (W5: 숨 쉬는 4면 크롬 정숙화)**
   - W5는 **보이는 크롬의 시각 볼륨(쉼 0.62~0.72 / 깨어남 1.0)**과 상태 위계(M1~M9)를 다룬다. S11은 **고급 도구 그룹의 점진적 노출 여부**만 다룬다. 두 플래그는 독립된 루트 클래스(`.egd-ambient-desk-chrome` vs `.egd-progressive-disclosure`)와 독립된 `data-egd-*` 속성을 써서 선택자 충돌 없이 함께 켜거나 따로 켤 수 있다.

## 5. 플래그 해제(opt-out) 불변식 및 검증 기준

- 플래그 이름: `EGDESK_PROGRESSIVE_DISCLOSURE` (D2 기본 켜짐, `=off`/`0`/`false`로 해제, 브리지 capability 키 `progressiveDisclosure`).
- `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에 등록한다.
- 플래그를 해제(`=off`/`0`/`false`)하면 `capabilities`에 `progressiveDisclosure` 키가 생기지 않고, 루트 클래스·`data-egd-pd*` 속성·`[다른 카드와 도구]` 메뉴 탈출구 행·프리프 쓰기가 전혀 실행되지 않아 기준 커밋과 동일하게 동작한다.
- CSS 규칙은 `eg-desk-surface.uc.css`의 `EGD-DESIGN-VIRTUAL-BEGIN` 이전의 독립 마커(`EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE`) 안에 두며, `egd-design-virtual`·`--egdv-`·리터럴 색상/투명도·`backdrop-filter`·바운스를 쓰지 않는다. `@media (prefers-reduced-motion: reduce)`는 `[data-egd-motion="reduce"]` 쌍과 함께 둔다.
