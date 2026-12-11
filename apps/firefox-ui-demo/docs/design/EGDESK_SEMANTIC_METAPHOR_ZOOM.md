# EG-Desk Semantic Metaphor Zoom & Foldable Visual Containers (작업 레벨별 물리 비유 컨테이너)

- **Status**: Proposed Core Architecture Spec (2026-12-11)
- **Owner Surface**: EG-Desk Firefox Shell (`apps/firefox-ui-demo/overlay/`)
- **Builds On**:
  - [`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) (Entity Frames · `캔버스에 묶기`)
  - [`EGDESK_AGENT_CAMERA_FOLLOW.md`](./EGDESK_AGENT_CAMERA_FOLLOW.md) (Prezi 5단계 카메라 추종 · `desk -> board -> entity -> card -> detail`)
  - [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md) (Physical-World UX · `1동작=1액션` · Anti-ERP)
  - [`EGDESK_UIUX_PHILOSOPHY.md`](./EGDESK_UIUX_PHILOSOPHY.md)

---

## 1. 문제 정의: "흩어진 카드(Scatter)"의 한계

작업 공간에 브라우저 카드, 파일 카드, 터미널, 메모, 온톨로지가 함께 놓여 있을 때:
- 에이전트가 카드를 이동하고 편집하는 모습만으로도 어느 정도 "무슨 일이 벌어지고 있는지(what's going on)"를 감으로 파악할 수는 있다.
- 그러나 작업 규모가 커져 카드가 10~30개로 늘어나고 사용자가 줌아웃해 전체를 조망하면, **단순히 작아진 사각형 창 여러 개가 흩어져 보일 뿐** 작업의 층위(Level)나 맥락 덩어리가 직관적으로 읽히지 않는다.
- 기존 `Entity Frame`은 카드를 사각형 테두리로 묶어주지만, 줌아웃했을 때도 내부 창을 그대로 축소해 보여주기 때문에 시각적 잡음(visual scatter)이 남는다.

---

## 2. 핵심 개념: Prezi 줌 연동 "열고 닫는 물리 비유 컨테이너"

여러 작업 요소(브라우저·파일·터미널·메모·브리프)를 **하나의 현실 세계 비유 시각 요소(Physical-World Visual Metaphor Element)**로 추상화해 감싸고, **Prezi식 줌 인/아웃 또는 클릭 한 번으로 그 안을 열었다 닫는(Fold / Unfold)** 계층형 공간 표현 모델이다.

### 2.1 3단계 줌/열림 층위 (Level of Detail)

| 층위 | 상태 | 화면에 보이는 표현 | 사용자가 얻는 인지 |
|---|---|---|---|
| **Level 0 · Macro (멀리서 보기 / 닫힘)** | `folded` (접힘) 또는 `zoom < 0.55` | 흩어진 카드 대신 **물리적 비유 오브젝트 1개**로 렌더링 (예: 작업 서류철, 프로젝트 트레이, 도면 폴더, 실행 파이프라인 박스). 겉면에는 **제목 + 상태 펄스 + 진행률 링 + 포함된 요소 아이콘(🌐 📄 >_) + 현재 작업 중인 에이전트 배지**만 최소 표시. | 글자 벽 없이 "지금 어떤 작업 덩어리들이 돌아가고 있고, 어디가 막혔는지" 1초 만에 파악. |
| **Level 1 · Meso (열림 / 줌인)** | `unfolded` (열림) 또는 `0.55 <= zoom < 1.0` | 비유 오브젝트가 **스르르 열리며(Unfold)** 내부 작업 공간(Entity Frame)이 드러남. 그 안에 실제 브라우저·파일·터미널·메모 카드와 연결 화살표(`○`)가 정리된 상태로 노출. 필요 시 하위 비유 컨테이너를 중첩 가능. | "이 작업이 어떤 재료(웹·코드·터미널)로 구성되어 있고 에이전트가 어디를 건드리는지" 구조 파악. |
| **Level 2 · Micro (카드 집중)** | `zoom >= 1.0` 또는 카드 클릭/Focus | 개별 브라우저 페이지, 코드 라인, 터미널 출력, 브리프 블록을 원배율(1.0x)로 직접 조작. 다시 줌아웃하거나 닫기(접기)를 누르면 깔끔하게 Level 0 비유 오브젝트로 복귀. | 즉시 실무 실행 및 디테일 편집. |

---

## 3. 물리 세계 비유 표현 카탈로그 (추상 그래픽 지양)

비유 표현은 추상적 기하 도형이나 ERP 대시보드 위젯이 아니라, **사람이 현실 책상·작업실에서 이미 익숙한 물건**을 기준으로 매핑한다.

| 작업 성격 | 현실 비유 Visual Element | 닫힌 상태(Macro) 시각 단서 |
|---|---|---|
| **리서치 · 자료 수집** (브라우저 + 메모 + 브리프) | **서류철 / 클립보드 폴더** (Warm paper folder + 탭 라벨) | 끼워진 페이지 두께감 + 핵심 출처 아이콘 수 |
| **코드 구현 · 디버깅** (파일 + 터미널 + Diff) | **작업대 / 도구 트레이** (Workbench tray) | 터미널 실행 펄스(초록/주황) + 수정 파일 수 배지 |
| **릴리즈 · 검증 파이프라인** (시뮬 + 체크리스트 + 브리프) | **공정 보드 / 단계 트랙** (Compact stage strip) | 완료/진행/차단 단계 점(dot) 표시 |
| **온톨로지 · 장기 주제** (기억 지도 + 관련 카드 묶음) | **주제 보관함 / 인덱스 박스** (Archive box linked to Ontology Subject) | 연결된 기억 수 + 만료 임박 할당량 시그널 |

- 사용자는 컨테이너의 비유 타입을 자동 추론 결과 그대로 쓰거나, 원할 때 아이콘 클릭 1번으로 바꿀 수 있다.

---

## 4. 인터랙션 규칙 (Physical-World UX 계약 정합)

1. **자연스러운 줌 연동 (Prezi Semantic Zoom)**:
   - 캔버스를 줌인해 특정 비유 컨테이너가 뷰포트의 일정 비율 이상을 차지하면 자동으로 **열림(Unfold)** 상태로 전환되고, 줌아웃하면 다시 **닫힘(Fold)** 상태로 부드럽게 접힌다.
   - 자동 줌 전환 중 사용자가 **"열어 두기(Pin Open)"** 또는 **"접어 두기(Fold)"**를 명시적으로 클릭하면 해당 컨테이너는 사용자 의도를 우선 존중한다.
2. **1동작 = 1액션**:
   - **열기/닫기**: 비유 오브젝트 클릭(또는 더블클릭) 1회로 즉시 전개/접기. 드래그 중 보조 버튼 누르기 같은 부자연스러운 조합을 요구하지 않는다.
   - **카드 넣고 빼기**: 캔버스 위의 브라우저·파일·터미널 카드를 닫힌 비유 오브젝트 위로 그냥 끌어다 놓으면(Drag-to-Adopt) 폴더 안으로 쏙 들어가며, 열린 상태에서 밖으로 끌어내면 자연스럽게 분리된다.
3. **에이전트 실시간 작업 시각화**:
   - 에이전트가 닫힌 비유 컨테이너 내부의 터미널이나 파일을 조작할 때, 컨테이너 겉면에 은은한 활동 파동과 현재 조작 중인 대상 칩(예: `>_ 테스트 실행 중`)이 살아 움직인다.
   - 에이전트가 Prezi 투어(`EGDeskAgentCameraFollow.sys.mjs`)로 설명을 진행할 때는 **전체 책상(Macro) -> 해당 비유 컨테이너 열기(Meso) -> 핵심 카드/라인 클로즈업(Micro) -> 다시 닫고 전체 조망** 흐름으로 자연스럽게 안내한다.
4. **모션 및 접근성**:
   - 열기/닫기 전환은 기존 `EGD-DESIGN-VIRTUAL` 모션 커브(`150~220ms`)를 따르며, `prefers-reduced-motion: reduce` 및 `화면·입력 > 항상 줄이기`에서는 즉시 전환한다.
   - 라이트·다크·고대비 전 모드에서 WCAG AA(`>= 4.5:1`) 대비와 키보드 `Enter`/`Space`(열기·닫기)·`Esc`(상위 레벨로 빠져나오기) 탐색을 지원한다.

---

## 5. 기존 EG-Desk 아키텍처와의 연결 지점 (구현 로드맵)

기존에 구축된 모듈을 재작성하지 않고 자연스럽게 확장한다.

1. **데이터 모델 (`EGDeskEntityFrames.sys.mjs` 확장)**:
   - 기존 Entity Frame 스키마에 `metaphorKind` (`folder` | `workbench` | `pipeline` | `archive`), `foldState` (`auto` | `folded` | `unfolded`), `parentFrameId` (다단계 중첩) 필드를 추가한다.
   - 접힘 상태에서도 내부 카드의 원래 상대 좌표(`memberOffsets`)를 보존해 열었을 때 1px 오차 없이 복원한다.
2. **시각 쉘 & LOD 전환 (`EGDeskSurfaceState.sys.mjs` + `eg-desk-surface.uc.js`)**:
   - 기존 `zoomLandmarks` 및 `96×96` 최소화 타일 로직을 프레임 단위로 일반화하여, `folded` 상태의 프레임은 내부 카드 DOM을 슬립/숨김 처리하고 경량 **비유 오브젝트 쉘 1개**만 페인트한다(성능·메모리 절감 동시 달성).
3. **Prezi 카메라 & Spatial Brief 연동 (`EGDeskAgentCameraFollow.sys.mjs`, `EGDeskBriefSpatialCanvas.sys.mjs`)**:
   - 에이전트가 `egdesk_present_brief` 또는 투어 스텝으로 `level: "entity"`를 지목할 때, 닫힌 비유 컨테이너를 자동으로 펼친 뒤 포커스하고 투어 종료 시 원래 접힘 상태로 복구할 수 있는 옵션을 제공한다.
4. **온톨로지 연동 (`EGDeskOntologyMapV2.sys.mjs`)**:
   - 비주얼 온톨로지 그래프의 주제 노드 클릭 시 해당 주제의 비유 컨테이너로 줌인하며 자연스럽게 펼치는 양방향 탐색을 제공한다.

### 수용 기준 (향후 구현 시 검증 게이트)
- [ ] 브라우저·파일·터미널 3종 카드를 1개 비유 컨테이너로 묶은 뒤 줌아웃/접기 시 1개 물리 오브젝트로 깔끔히 수렴
- [ ] 클릭 또는 줌인으로 열기 시 내부 카드 위치·상태·연결선(`○`) 100% 무손실 복원
- [ ] 닫힌 비유 컨테이너 위로 새 카드를 드래그해 넣기(Drag-to-Adopt) 및 열린 상태에서 끌어내기 동작
- [ ] 중첩 레벨(`Macro -> Meso -> Micro -> Macro`) 왕복 시 DOM 누수 0건, 라이트/다크/고대비 AA 통과, `.mp4` 흐름 영상 육안 검증
