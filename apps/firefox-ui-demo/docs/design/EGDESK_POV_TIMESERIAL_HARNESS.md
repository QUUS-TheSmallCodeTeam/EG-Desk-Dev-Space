# EG-Desk POV & Time-Serial World-Simulation Harness (시점 · 시계열 컴퓨팅 하네스 설계)

- **Status**: Canonical Architecture Spec (Primitives H1, H2 Cold-Restart, H3 Keycast/Box-Delta, H4 Monotonic Epoch, H5 Mutex/Event-Bus, H6 Seeded Chaos Interleaver & Invariant Ledger, H7 Approval Receipt Shipped, 2026-12-12)
- **Shipped Implementation Anchors (§3 프리미티브 기준)**:
  - **Primitive H1 (Context Firewall & Blind Visual Auditor · §5 Phase H1)**: `apps/firefox-ui-demo/scripts/pov-harness-packet.mjs` (`egdesk.pov-auditor-packet/1`, `computeOverlapPairsFromRects`, `computeBoxVariancePx`, `validateBlindAuditorVerdict`, `formatBlindAuditorPrompt`) + `scripts/pov-harness-packet.test.mjs` (`12/12 PASS`).
  - **Primitive H2 (Action-Transition & Cold-Restart Round-Trip)**: 헤드리스 Gecko Flow 21 콜드 재시작 왕복(Firefox + Bridge 완전 종료 후 재기동 시 EntityFrames, SVG 인과 화살표, 영구 승인 영수증 `409`, `org` 소유 망각 감사 흔적, Keycast pref 무손실 복원 실측).
  - **Primitive H3 (Keycast HUD & Live Tick Box-Delta Probe · §5 Phase H2)**: `overlay/resources/EGDeskInputKeycast.sys.mjs` (기본 OFF, Opt-In 단축키 콤보, Shadow DOM 포함 비밀번호·시크릿 0-에코) + 실헤드리스 Gecko 10틱 자원 캡슐 박스 분산 `0px` 실측 검증.
  - **Primitive H4 (Monotonic State Epoch Clock & Live-Overrides-Memory · §5 Phase H3)**: `helper/agent-wiki-runtime.mjs` 영속 단조 `stateEpoch` (`state-epoch.json`, `GET /v1/agent-wiki/epoch`, 모든 쓰기·ACL 변동 시 자동 증가, `inspectEntry` `entryEpoch`/`freshness: 'live-current' | 'epoch-behind'` 대조).
  - **Primitive H5 (Same-Card Write Mutex & World-Tick Bus · §5 Phase H4 일부)**: `overlay/resources/EGDeskAgentCameraFollow.sys.mjs` (`beginAgentCardWork`, `canAgentWriteCard`, `onHumanCardInteraction`, `sameCardYield`, 다른 카드 클릭 시 백그라운드 유지 · 동일 카드 직접 개입 시 즉시 일시정지) + `helper/agent-wiki-runtime.mjs` `attachWorkflowEventBus`.
  - **Primitive H6 (Seeded Probabilistic Chaos Interleaver & Append-Only Invariant Ledger · §5 Phase H3)**: `scripts/chaos-action-interleaver.mjs` (`createSeededRng`, `generateSeededChaosSchedule`, `ACCEPTED_DESK_INVARIANTS` 8대 불변식 장부, `evaluateChaosInvariantLedger`) + `scripts/wave7-chaos-epoch-focus-audit.test.mjs` + 실헤드리스 Gecko 다중 시드 카오스 검증(Flow 22).
  - **Primitive H7 (1st-Person Visual Approval Receipt & 2-Way Persistence · §5 Phase H4 일부)**: `overlay/resources/EGDeskBriefSchema.sys.mjs` (`summarizeBriefApprovals`, `shouldAutoPresentVisualBrief`, `formatVisualBriefChatPointer`) + `EGDeskBriefRenderer.sys.mjs` + `EGDeskBriefSpatialCanvas.sys.mjs` + `EGDeskVisualBriefHost.sys.mjs` + `helper/egdesk-brief-store.mjs` + `helper/egdesk-brief-http.mjs` (`POST /v1/brief/:id/approval` 원자적 디스크 영속화 + `409 ALREADY_DECIDED` 반전 차단 + 실패 시 낙관적 캐시 롤백 + SSE `brief.approval.updated`) + `helper/egdesk-brief-mcp-core.mjs` (`chatPointerLine`, `routingPolicy`, `approvalSummary`).
- **Owner**: EG-Desk Surface, Ontology & QA Architecture
- **Related Docs**:
  - [`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md)
  - [`EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md)
  - [`EGDESK_INPUT_KEYCAST_HUD.md`](./EGDESK_INPUT_KEYCAST_HUD.md)
  - [`EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./EGDESK_SEMANTIC_METAPHOR_ZOOM.md)
  - [`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./EGDESK_SPATIAL_ONTOLOGY_FRAMES.md)
  - [`../AGENT_LLM_WIKI_DESIGN.md`](../AGENT_LLM_WIKI_DESIGN.md)
  - [`../DESK_SPATIAL_AUDIT.md`](../DESK_SPATIAL_AUDIT.md)

---

## 1. 이론적 근간: 왜 LLM은 POV와 시계열 인과를 '생각'하지 못하는가

### 1.1 인간 인지 vs LLM 연산 구조의 비대칭
- **인간 (내장된 1인칭 시공간 시뮬레이터)**: 사람은 시각적 동물로서 머릿속에 **시공간 작업기억(Visuospatial Sketchpad)**과 신체 기반 세계 모델을 갖고 있다. *"버튼을 누른다 -> 창이 뜬다 -> 옆 패널과 겹친다 -> Esc를 누른다"*를 **한 지점의 1인칭 카메라 시점과 되돌릴 수 없는 시간축(`t0 -> t1 -> t2`)**으로 자동 시뮬레이션한다. 한 몸이 한 순간에 한 곳에만 있을 수 있고 벽 뒤를 볼 수 없다는 물리 제약 덕분에 **POV 경계(내가 아는 것 vs 남이 보는 것)**와 **시계열 인과**가 기본값으로 강제된다.
- **LLM (평면 · 무상태 · 전지적 토큰 공간)**: LLM은 공간 버퍼, 물리 카메라, 비가역 시계(`t -> t+1`) 없이 평면 토큰 창 안에서 다음 토큰을 예측한다. 과거·현재·미래, 백엔드 DB·프론트 화면, 설계 대화·최종 산출물이 **전부 같은 평면에 동시에 노출**되므로, 자연 상태의 LLM은 늘 **"시간이 정지한 전지적 개발자 시점"**으로 사고한다.
- **귀결 (Prompting이 아니라 Harnessing)**: 프롬프트에 *"사용자 입장에서 시간 순서대로 생각해"*라고 적는 것은 시각 피질이 없는 시스템에 *"머릿속으로 그려보라"*고 요구하는 것과 같다. LLM이 POV와 시계열 지능을 실제로 발휘하게 하려면 **그 연산을 외부 컴퓨팅 구조(Harness)로 기계적으로 강제**해야 한다.

### 1.2 실측 증명: '정지 시각 != 시계열 시뮬레이션' 역설
4개 플랫폼(Claude Code · Codex · Antigravity · Aside) `6,264`개 세션에서 추출한 전체 `801`건 Blind Spot 중 **순수 사람 발화 시계열·상태 전이 에피소드 `140`건(`111`건 순수 인간 + `29`건 런타임 텔레메트리)**을 별도 전수 정독한 결과는 다음을 입증한다:

- 순수 인간 시계열 턴의 **`62.2%` (`69 / 111건`)**에서 진성 시계열·POV Blind Spot이 발생했다.
- 특히 AI가 완료 선언 전에 **시각 확인 도구(`view_image`/스샷)를 명시적으로 호출한 턴에서조차 `72.7%` (`16 / 22건`)가 시계열 Blind Spot을 겪었다**(미호출 `59.6%`, `53 / 89건`).
- **기계적 원인**: 정지 스샷 1장은 얼어붙은 단일 프레임 `t0`만 검증할 뿐, **프레임 간 서사·인과 연결, 클릭 후 상태 전이(`t0 -> t1`), 찰나의 깜빡임·호버·드래그 연동, 턴 간 시계 노후화, 교차 회귀**에는 완전히 눈이 멀어 오히려 과신만 키운다.

---

## 2. 실측된 7대 시계열 · POV 결함 메커니즘과 직교 실패 평면

| 코드 | 시계열 Blind Spot 유형 | 실측 비중 (`n=69`) | 핵심 실패 메커니즘 |
| :--- | :--- | :---: | :--- |
| **BS4** | **1인칭 서사 · 인과 · 순서 역전** | 30.4% (`21`) | `t_k`의 관찰자는 `[t0..t_{k-1}]`만 안다는 정보 지평을 무시; 정의 전 용어 사용, 내부 메타 헤더 노출, 감사 순서를 업무 인과로 오인 |
| **BS1** | **동작 후 상태 · 탈출 불가 · 빈 마운트** | 18.9% (`13`) | `t0` 핸들 존재를 `t1` 렌더·배선 완료로 착각; 뒤로가기 없는 막다른 화면, 로그인 후 무한 대기, 핸들은 있으나 백지 DOM, 저장 후 무피드백 |
| **BS3** | **정지 시계 · 스냅샷 고착 · 출처 망각** | 15.9% (`11`) | `t_model != t_world`; 턴 시작 시점 프롬프트 고착으로 하위 에이전트가 연 탭 중복 열기, 리셋 후에도 `+23h` 시계 잔류, 과거 메모리가 방금 돌린 실측을 덮어씀 |
| **BS5** | **비동기 동시성 · 공용 화면 충돌 · 턴 한정 트리거** | 11.6% (`8`) | 단일 스레드 채팅 턴 모델에 갇혀 파일 도착·창 닫힘 같은 비동기 세계 이벤트에 무감각; 현업 사용자 화면 탈취, 중복 창 방치, 내부 추론 루프가 대화 이력을 오염 |
| **BS2** | **찰나의 모션 · 호버 · 라이브 깜빡임** | 8.7% (`6`) | 정지 DOM 스냅샷에서 사라지는 `t0 -> dt -> t1` 동역학 누락(로그아웃 순간 붉은 에러 플래시, 자릿수 변동 시 레이아웃 흔들림, 드래그 연동 탈락, 전역 DOM 감시 오탐) |
| **BS6** | **반복 간 회귀 · 재발 · 예시의 화석화** | 8.7% (`6`) | 외부 불변식 장부 부재로 `t_n` 수정이 `t_{n-k}` 합의를 조용히 파기; 직전 정상 배포와 diff 대신 추측 패치; 동적 철학 예시를 고정 체크리스트로 화석화 |
| **BS7** | **비가역 틱 · 휘발 메모리 · 무검증 변이** | 5.8% (`4`) | 외부 상태 변경을 비용 0인 텍스트 생성처럼 취급; `SENT` 메일 40건에 `INBOX` 오부착, 미승인 SOP 수정, RAM 전용 절차 기록이 재시작 시 소실, `413` 자동저장 조용한 유실 |

### 개발·구축 vs 비개발 사무 현업의 직교 실패 평면
- **개발 · 구축 워크플로 (`63.0%` BS)**: 주로 **스스로 만든 인터랙티브 세계의 동역학(`BS4`, `BS1`, `BS2`, `BS6`)**에서 실패한다. `t0` 코드·스샷 검증을 통과한 뒤 사람이 클릭·드래그·순차 열람하며 `t1`으로 넘어가는 순간 깨진다.
- **비개발 사무 자동화 현업 (`54.5%` BS)**: 주로 **이미 살아 있는 운영 세계의 경계(`BS3`, `BS7`, `BS5`)**에서 실패한다. 외부 메일·ERP·세무 포털·공유 PC의 시계·동기화·화면 소유권·비가역 반경을 무시해 즉각적인 업무 데이터 오염으로 이어진다.

---

## 3. 7대 컴퓨팅 하네스 프리미티브 (Prompt가 아닌 결정론적 구조)

EG-Desk는 LLM에게 부족한 시공간 작업기억과 1인칭 POV 연산을 아래 **7가지 결정론적 하네스 프리미티브**로 외부화한다.

| # | 하네스 프리미티브 | 차단 대상 | 기계적 연산 방식 (코드 · 런타임 강제) | EG-Desk 연결 지점 |
| :--- | :--- | :---: | :--- | :--- |
| **H1** | **인과 정보 지평 시뮬레이터 (`Horizon_k`) & Context Firewall** | BS4, Frame Leak | 단계 `k`의 검수자·페르소나 입력 컨텍스트를 물리적으로 `[step_0..step_{k-1}] + step_k`와 렌더된 화면만 남기고 코드·diff·작성자 메모·미래 단계를 차단. 업무 흐름은 감사 순서와 분리된 타입드 인과 그래프(`원천 -> 가공 -> 원장`)로 강제. | [`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md), [`EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md) §1.7 |
| **H2** | **동작-전이 프로브 & 도달성 그래프 (`t0 -> action -> t1`)** | BS1 | 실제 입력 디스패치 후 안정화 대기 -> `dom_mounted && non_blank_pixels && state_delta_visible && escape_path_reachable` 단언. 필수 콜드 재시작 왕복(`생성 -> 직렬화 -> 종료 -> 기동 -> 복원 일치`) 포함. | [`../DESK_SPATIAL_AUDIT.md`](../DESK_SPATIAL_AUDIT.md), 헤드리스 Gecko 시뮬 러너 |
| **H3** | **고빈도 프레임 · 박스 델타 레코더 & 외부 지각 스케치패드** | BS2, Looking-Without-Seeing | 상태 전이·호버·드래그·숫자 틱 구간을 다중 프레임(`.mp4` + 키캡 HUD)으로 녹화하고, 결정론적 박스 분산(`Δx_label == 0`), 히트존 커서, 연동 노드 델타(`|Δpos_a - Δpos_b| < ε`), 주변부 전체 객체 계수·겹침 면적을 판단 전에 먼저 산출. | [`EGDESK_INPUT_KEYCAST_HUD.md`](./EGDESK_INPUT_KEYCAST_HUD.md), [`EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./EGDESK_SEMANTIC_METAPHOR_ZOOM.md) |
| **H4** | **단조 상태 에포크 시계 & 틱별 컨텍스트 재수화** | BS3 | 턴 시작 시점 스냅샷 고착을 금지하고 매 모델/도구 틱 직전 런타임 요약(`active_tabs`, `git_sha`, `deploy_sha`, `cookie_age`, `file_hashes`)을 재구성. 모든 기억·관측에 `(epoch_id, observed_at, source_sha)`를 붙이고 **실측 우선 게이트(Live-Overrides-Memory)**와 명시적 `Reset Contract`를 적용. | `EGDeskOntologyMapV2.sys.mjs`, DREAM 호스트 검증기 |
| **H5** | **이벤트 기반 월드-틱 버스 · 화면 소유권 뮤텍스 · 추론 격리** | BS5 | 채팅 턴 전용 실행을 넘어 세계 이벤트(`onFileArrive`, `onPageOpen`, `onCmdExit`, `onCardClose`) 기반 경량 라우팅 도입. 에이전트는 기본적으로 사용자 포커스·카메라를 절대 가져가지 않으며, 사용자가 작업 중 버블(`...`) 클릭으로 Opt-In 추종할 때만 카메라가 따라간다([`EGDESK_AGENT_CAMERA_FOLLOW.md`](./EGDESK_AGENT_CAMERA_FOLLOW.md)). 단, 사용자가 에이전트가 조작 중인 **바로 그 카드**에 직접 클릭·타이핑으로 개입한 경우에만 해당 카드의 에이전트 쓰기를 즉시 일시정지하는 **Same-Card Write Mutex**를 적용하고, 내부 `_thought`/제어 토큰(`NO_REPORT`)의 대화 이력 유입을 차단한다. | [`EGDESK_AGENT_CAMERA_FOLLOW.md`](./EGDESK_AGENT_CAMERA_FOLLOW.md), [`../BROWSER_AGENT_OBSERVATION_RUNTIME.md`](../BROWSER_AGENT_OBSERVATION_RUNTIME.md), [`../host-activity-control.md`](../host-activity-control.md) |
| **H6** | **추가 전용 불변식 회귀 장부 & 시드 기반 확률적 인터리버** | BS6 | 합의된 공간·상호작용·온톨로지 불변식(`accepted_constraints[]`)을 매 빌드마다 자동 검증해 `t_n`의 조용한 회귀 차단. 반복 결함 패치 전 직전 정상 배포와 diff 강제. 복합 끼어들기 QA는 고정 대본 대신 시드 기반 확률적 액션 인터리버로 코드 생성. | [`EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md) §2, §4 |
| **H7** | **드라이런 영향 반경 샌드박스 · WAL 영속성 · 턴 ID 바인딩** | BS7 | 읽기·로컬 초안·드라이런은 완전 자율, 반복 검증된 정형 루틴은 신뢰 승격 시 자동 허용하되 새 외부 발송·공유·삭제·실전표 확정은 2단계 승인을 강제한다. **승인 UI는 절대 AI 내부 용어·토큰·지 혼자 아는 요약으로 만들지 않고, 사용자가 3초 안에 현실 영향(누구에게·어디에·무엇이 바뀌는지)을 눈으로 납득하는 1인칭 실물 미리보기(대상 카드·전후 비교·위험 표시)로만 제시한다.** 절차 기록은 휘발 RAM이 아닌 SQLite WAL에 불변 `(conversation_id, turn_id)`로 영속화하며, 자동저장 페이로드 상한 초과(`413`)를 명시 경보. 비신뢰 도구·문서 변환은 격리 실행 경계(예: 탭/컨테이너 샌드박스) 안에서 처리. | [`../ONTOLOGY_SQLITE_STORAGE.md`](../ONTOLOGY_SQLITE_STORAGE.md), [`../BROWSER_TASK_PROCEDURE_MEMORY.md`](../BROWSER_TASK_PROCEDURE_MEMORY.md) |

### 확정된 에이전트 인식 · 보고 철학 (owner 2026-12-12)
- **불확실성 정직 분리 (철학 7)**: 스스로 확인 가능한 수단(도구·실화면·로그·문서)은 끝까지 다 파보고, 끝내 미확인·애매한 지점이 남으면 추측으로 완료 선언하지 않고 **`확인된 사실`과 `미확인·막힌 지점`을 분리**해 정직하게 보고한다.
- **1인칭 실물 승인 영수증 (철학 6)**: 비가역·외부 영향 작업의 승인 요청은 채팅방에 내부 기술 요약과 버튼만 던지는 ERP/개발자식 방식을 금지하고, **당사자 시선에서 실제로 바뀔 실물(보낼 메일·바뀔 행·공유될 파일)과 영향 범위를 일상 언어 + 시각 미리보기**로 제시한다.

---

## 4. Blind Visual Auditor 표준 입력 패킷 계약 (Context Firewall Schema)

Blind Visual Auditor(또는 페르소나 시뮬레이터)를 호출할 때 하네스가 조립해 넘기는 **유일한 허용 패킷**은 아래 구조로 제한한다. 소스 코드, CSS diff, 구현자의 "수정 완료" 주장, 미래 단계 계획은 패킷 조립 단계에서 물리적으로 제외된다.

```json
{
  "schema": "egdesk.pov-auditor-packet/1",
  "horizon": {
    "actorRole": "first_time_user | office_operator | domain_reviewer",
    "stepIndex": 2,
    "visibleHistorySummary": ["t0: 보드 열기", "t1: 자원 팝오버 열기"],
    "forbiddenContextStripped": ["source_code", "git_diff", "implementer_claim", "future_steps"]
  },
  "temporalArtifact": {
    "videoPath": "flow.mp4",
    "keyframes": ["t0_before.png", "t1_mid_action.png", "t2_after_settle.png"],
    "keycastOverlayEnabled": true
  },
  "externalizedSketchpad": {
    "viewport": { "width": 1280, "height": 800 },
    "visibleSurfaces": [],
    "overlapPairsPx2": [],
    "escapeStepsRequired": 1,
    "boxVarianceUnderTickPx": 0
  },
  "requiredReadoutBeforeVerdict": [
    "peripheral_object_count_and_duplicates",
    "first_3s_visual_hierarchy_and_occlusion",
    "t0_to_t2_causal_delta_and_escape_check",
    "single_strongest_human_friction_point"
  ]
}
```

- 검수자는 `requiredReadoutBeforeVerdict` 4개 항목을 **관측 사실로 먼저 기록한 뒤에만** 판정(Pass / Fail)을 낼 수 있다.
- `"1줄 PASS"`나 관측 항목이 비어 있는 응답은 하네스가 자동으로 **무효 판정(Non-Evidence)**으로 기각한다.

---

## 5. 단계적 도입 로드맵 (구현 완료 현황)

1. **[완료] Phase H1 (Context Firewall + Externalized Sketchpad)**: `scripts/pov-harness-packet.mjs`로 `egdesk.pov-auditor-packet/1` 표준 패킷 및 `DESK_SPATIAL_AUDIT` 겹침 계측을 구현해 Blind Visual Auditor에 소스/diff 차단 상태로 공급 (`Flow 17~24` 실사 검증 적용).
2. **[완료] Phase H2 (Keycast + High-Frequency Box-Delta)**: [`EGDESK_INPUT_KEYCAST_HUD.md`](./EGDESK_INPUT_KEYCAST_HUD.md)와 결합해 `EGDeskInputKeycast.sys.mjs` 키 입력 HUD(비밀번호 0-에코·120Hz 메모이제이션·Shadow DOM Text 노드 언랩)와 자릿수 변동 흔들림(`Δx == 0`)을 자동 계측.
3. **[완료] Phase H3 (Epoch Clock + Invariant Ledger)**: `helper/agent-wiki-runtime.mjs` 단조 증가 `stateEpoch` 영속 시계(`GET /v1/agent-wiki/epoch`, SQLite `observedEpoch`, 디스크 동기화) 및 `scripts/chaos-action-interleaver.mjs` 8대 불변식 장부 기반 10-시드 헤드리스 Gecko 카오스 인터리버 구축 완료.
4. **[완료] Phase H4 (Event-Driven World-Tick + Blast-Radius Sandbox)**: `WorkflowEventBus` -> `AgentWikiRuntime` 자동 이벤트 수집, `EGDeskAgentCameraFollow.sys.mjs` Same-Card Write Mutex(`H5`), `approval-receipt` 1인칭 시각 승인 영수증(`H7`), 및 격리 샌드박스 린트(`sandbox-only-no-prod-merge`, 유료 API 지출 `0 KRW`) 구현 완료.
