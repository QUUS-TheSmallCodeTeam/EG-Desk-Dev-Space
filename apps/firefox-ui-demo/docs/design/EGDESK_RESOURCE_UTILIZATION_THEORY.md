# EG-Desk Resource-Utilization Theory (자원 활용 이론)

> **목적**: 물리 세계의 인간이 생존 본능으로 체화한 **"낭비 회피(과소비 억제 + 소멸성 재고 활용)"** 원리를 디지털 에이전트의 운영 모델로 정식화한다.
> **핵심 원칙**: 책상 위에서 상상한 이론식이나 임의의 고정 모드로 만들지 않고, **실제 사용자의 대화 데이터베이스와 로컬 기기·사용량 실측 기록에서 해당 사례를 먼저 추출**해, 그 실물 데이터 위에서 매 시점 연속적으로 계산·자가조절하는 실전 시스템을 구축한다.
> **구현 현황 (`2026-12-11`, `b1105d88` · Visual Graph 동기화 `b8c3bec7`)**: **Phase R1-R5 구현 및 검증 완료**. `helper/resource-utilization.mjs`, macOS `vm_stat` 활성 메모리 텔레메트리(`memBasis: "macos-vm-stat-active"`), 로컬 `0600` 소멸성 쿼터 일정 CRUD(`GET/POST/DELETE /v1/resource-utilization/quotas[/:id]`), Settings `계정` -> `할당량 초기화 일정` UI([`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) 온톨로지 그래프 실시간 동기화), 8번째 MCP 도구 `egdesk_resource_utilization`, 73/73 실측 코퍼스 리플레이 통과.
> **자율 활용 허용선 확정 및 구현 완료 (`2026-12-12`, owner · Pass C / Wave 4A Shipped)**: 소멸성 유휴 자원을 자율 활용할 때, **격리 샌드박스 · 별도 브랜치 안이라면 기억/온톨로지 Lint · 시뮬레이션 QA · 문서/코드 개선 초안 생성까지 자율 수행**하되, 실제 반영(본 브랜치 머지 · 실무 데이터 적용 · 외부 발송)은 반드시 검토 대기 상태로 멈춘다. (`helper/resource-utilization.mjs` `buildSurplusSandboxLintPlan` -> `GET /v1/resource-utilization` `surplusSandboxPlan` + MCP `egdesk_resource_utilization` 노출 + `POST /v1/agent-wiki/lint` 드라이런 샌드박스 점검 `writeGuard: "sandbox-only-no-prod-merge"`, 유료 크레딧 `0원`).

---

## 1. 문제의식: 왜 디지털 에이전트는 두 방향 모두에서 낭비하는가

인간은 유한한 생물학적 에너지(칼로리, 시간, 체력)와 물리적 자원을 다루며 진화했기 때문에, 본능적으로 두 가지 낭비를 싫어하고 일상 계획에 자연스럽게 반영한다.

1. **과소비(Overspending / Scarcity Blindness)**: 당장 부족하거나 비싼 자원을 무분별하게 써버리는 낭비.
2. **소멸성 재고 방치(Expiring Surplus Waste)**: 유통기한(Expiration)이나 초기화 시점(Reset)이 정해진 자원이 많이 남았는데도 쓰지 않고 그대로 증발시켜 버리는 낭비.

반면 디지털 에이전트는 물리적 피로감이나 비용 감각이 없어, 양극단의 비효율을 동시에 일으킨다.

| 낭비 유형 | 현실에서 자주 생기는 에이전트 실패 | 근본 원인 |
|---|---|---|
| **과소비 (Overspending)** | 로컬 CPU, RAM, Disk 여유가 빠듯한 상태에서 무거운 병렬 워커와 테스트를 한꺼번에 실행해 랩탑을 버벅이게 하거나, 비소멸 유료 API 크레딧을 불필요한 재시도로 태움 | 현재 기기/계정 **실물 자원 상태**에 대한 인식 부재 |
| **소멸 재고 방치 (Expiring Surplus)** | 주간 구독/토큰 쿼터가 많이 남아 있고 곧 초기화(Reset)되는데도, 에이전트가 아무런 자각 없이 대기 상태로만 앉아 있어 유용한 작업을 전혀 선제 처리하지 않음 | 자원의 **만료 타임라인(Expiration/Reset)** 과 사용자 백로그 연결 부재 |

---

## 2. 왜 EG-Desk 온톨로지에서 구조적으로 가능한가

일반 챗봇은 "지금 한 턴의 프롬프트"만 보지만, EG-Desk의 온톨로지 세계 모델([`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md))은 아래 두 축을 단순 메모 문장이 아니라 **시스템이 직접 읽고 계산할 수 있는 기본 데이터 구조**로 다룬다.

1. **실물(Physical & Real Resource Objects)**
   - **로컬 컴퓨팅 실물**: CPU 부하, 가용 RAM, Disk 여유 공간, 배터리 잔량/전원 연결 여부, 사용자 포그라운드 활성 상태 (이미 EG-Desk 상단 리소스 가젯과 호스트 텔레메트리가 수집).
   - **에이전트 연산/쿼터 실물**: 각 엔진(Codex, Claude, Gemini/Antigravity 등)의 일간/주간/세션 사용량 잔여율, 유료 종량제 크레딧 여부 (이미 Chat 헤더 사용량 미터로 연동).
   - **작업 맥락 실물**: 열려 있는 프로젝트 보드, 파일, 온톨로지에 쌓인 사용자의 실제 목표(`goal`), 탐구 중인 질문(`open_question`), 보류 항목(`hold`), 미해결 충돌 항목.
2. **타임라인(Past · Present · Future / Expiration)**
   - 모든 자원은 **"현재 잔여량"** 뿐 아니라 **"만료·소멸 여부(`perishable`)"** 와 **"다음 초기화 시점(`resetsAt`)"** 을 타임라인 위에 가진다.
   - 따라서 에이전트는 단순 숫자가 아니라 **`잔여량 × 초기화까지 남은 시간 × 현재 로컬 머신 여유 × 실제 미해결 백로그`** 의 조합을 실시간으로 판단할 수 있다.

---

## 3. 자원의 성격 분류 (Ontology Resource Taxonomy)

자원 계산이 오작동하지 않으려면 모든 자원을 아래 성격으로 명확히 구분한다.

| 자원 분류 | 예시 | 과소비 억제 대상? | 소멸 재고 활용 대상? | 핵심 규칙 |
|---|---|---|---|---|
| **실시간 물리 자원 (Transient Local)** | CPU, RAM, Disk, 배터리, 사용자 포그라운드 집중 | **최우선 보호 (즉시 감속)** | 아니오 | 부하가 오를수록 모든 백그라운드·병렬 작업을 부드럽게 줄이고, 한계치에서는 즉시 정지 |
| **비소멸 유료 자원 (Non-Perishable Paid)** | 종량제 API 크레딧, 유료 과금 토큰 | **강력 보호** | **영구 제외** | 만료되지 않는 돈은 아껴야 함. 재고 활용 대상에서 영구 제외 |
| **소멸성 정액 쿼터 (Perishable Resetting)** | 주간/일간 구독 할당량, 5시간 롤링 윈도우, 무료 일일 쿼터 | 마감 전 조기 고갈 방지 | **핵심 활용 대상** | 리셋 임박 + 높은 잔여율 + 로컬 여유 시 가치 있는 백로그로 전환 |
| **사용자 주의력 (Human Attention)** | 포그라운드 창, 알림, 확인 질문 | **항상 보호** | 아니오 | 선제 작업 결과는 반드시 백그라운드 초안으로만 적재 (창 탈취 0) |

---

## 4. 실물 데이터 기반 연속 자가조절 원칙 (Data-First Continuous Control)

임의의 고정 모드(`절약 / 균형 / 재고활용` 스위치)나 가상의 상수 가중치로 시스템을 꾸미지 않는다. 대신 **실제 대화 DB와 로컬 실측 기록에서 추출한 실전 케이스**를 바탕으로, 아래 4개 입력 축의 관계를 실증적으로 보정해 매 시점 연속적으로 조절한다.

### 4.1 4개 입력 축 (실측 데이터에서 직접 추출)
1. **물리 부하 (`physicalLoad`)**: 실제 CPU·RAM·Disk 여유·배터리·사용자 포그라운드 활동 기록.
2. **소멸성 재고 압력 (`expiryPressure`)**: 소멸성 정액 쿼터의 경과 시간 대비 미사용 잔여량과 초기화 임박도 (비소멸 유료 크레딧은 항상 `0`).
3. **고갈 위험 (`depletionRisk`)**: 남은 기간 대비 현재 소진 속도가 과도하게 빠른 정도.
4. **실제 백로그 가치 (`backlogValue`)**: 사용자의 실제 대화 DB·온톨로지에 남아 있는 미완료 목표(`goal`), 열린 질문(`open_question`), 보류(`hold`), 정리 필요한 기억·프로젝트 작업의 실제 존재 여부.

### 4.2 연속 조절 대상 (고정 모드 없이 부드럽게 가속·감속)
- **동시 실행 예산**: 랩탑 부하와 고갈 위험이 올라갈수록 병렬 워커·테스트 동시성·백그라운드 작업을 경계선 튐 없이 감속.
- **연산 깊이 / 모델 무게**: 단순 작업·압박 구간에서는 가볍게, 여유롭고 가치 높은 구간에서는 깊게 조절.
- **선제 활용 강도**: 소멸 임박 잔여량이 크고, 로컬 머신이 실제로 유휴이며, **실제 대화/온톨로지에 해둘 가치가 있는 백로그가 있을 때만** 조용히 제안하거나(기본값) 유휴 시간 초안 준비. 사용자가 랩탑을 쓰기 시작하면 즉시 감속.

> **UI 표시 원칙**: 복잡한 점수판이나 숫자 대시보드를 강요하지 않고, 원할 때 리소스 가젯 팝오버나 브리프에서 현재 상태를 자연스러운 한 줄 한국어 문장으로만 설명한다.

---

## 5. 핵심 안전 원칙 (Anti-Slop & Governance Guardrails)

1. **물리 자원 우선 (Physical-First Veto)**: 주간 쿼터가 아무리 많이 남아 곧 초기화되더라도 로컬 CPU·RAM·Disk가 빠듯하거나 사용자가 포그라운드에서 작업 중이면 무조건 감속이 우선한다.
2. **비소멸 유료 크레딧 영구 제외**: `perishable: true` 및 `resetsAt`이 확인된 소멸성 정액/무료 리셋 쿼터만 재고 활용 대상이 된다.
3. **가짜 작업 금지 (No Busywork Rule)**: 쿼터를 태우기 위해 의미 없는 작업을 지어내는 행위 금지. 오직 실제 대화 DB·온톨로지에 존재하는 사용자 목표·질문·정비 백로그에만 연결한다.
4. **무방해 초안 적재 & 100% 되돌리기**: 포그라운드 창 탈취 0. 결과는 사이드 브리프 초안 또는 온톨로지 제안으로만 적재하며, 모든 변경은 즉시 되돌릴 수 있어야 한다.
5. **프라이버시 & 로컬 전용 추출**: 실제 대화 DB에서 추출한 원문/개인정보는 절대 저장소(git)나 외부 문서에 넣지 않으며, 로컬 DB 분석 결과와 비식별 구조화 패턴만 검증에 사용한다.
6. **사용자 위임 범위 (3단계 정책)**: `끄기` / `제안만 (기본값)` / `유휴 시 초안 자동 준비`.

---

## 6. 실물 데이터 기반 단계별 구현 로드맵 (Phase R1-R5 완료 현황)

1. **Phase R1 [완료]: 기존 실제 대화 데이터베이스(`conversation-example/1` 파이프라인)에서 실전 사례 추출**
   - 가상의 시나리오를 새로 지어내지 않고, 이미 구축된 실제 대화 수집·리플레이 파이프라인(`helper/` · `scripts/` 의 `conversation-examples` 및 `conversation-scenarios` 모듈)에 바로 연결한다.
   - 실제 원천 로그(Codex `rollout-*.jsonl`, Claude Code 프로젝트 로그, 고정 Codex 트랜스크립트 `transcript.raw.jsonl`, Aside 세션 내보내기)에서 기존 `maskSecrets` 마스킹과 `owner-approved` 기준을 그대로 따른다.
   - 기존 행동 분류(정정·반발·중단·지시 변경 등)에 **자원 활용 관련 실전 사례** 분류를 추가해 추출한다:
     - **과소비/제약 사례**: 디스크 부족, 메모리·CPU 부하, 노트북 덮기/이동/배터리, 포그라운드 방해, 과도한 병렬 실행·크래시 등 실제 발생 턴과 맥락.
     - **소멸 재고/유휴 위임 사례**: 장시간 위임("자러 간다 N시까지"), 리셋 임박 잔여 쿼터 언급, 미처리 상태로 남겨둔 실제 목표·후속 작업 백로그.
   - 이 실물 턴들에서 **실전 리플레이 시나리오(로컬 전용, git 원문 비포함)** 와 실제 분포 기준선을 먼저 만든다.
2. **Phase R2 [완료]: 실측 기반 연속 자가조절 엔진 (`helper/resource-utilization.mjs`)**
   - Phase R1에서 뽑은 73건의 실측 사례를 100% 통과하도록 연속 계산 로직을 보정·검증했다 (`scripts/replay-resource-utilization.mjs`, Zero Paid-Credit Harvest 및 No Busywork Rule 대조군 포함).
   - 온톨로지 그래프(`GET /ontology/graph?includeResources=1`)와 `실물 · 시간축` 뷰에 실물 자원 객체와 리셋 타임라인을 연결했다.
3. **Phase R3 [완료]: 호스트·스웜 자동 속도 조절 & 백로그 연결**
   - `GET /v1/resource-utilization` 으로 실시간 `physicalLoad`, `expiryPressure`, `depletionRisk`, `suggestedConcurrency`, `recommendedTestConcurrency`, `shouldPauseBackground` 를 제공한다.
   - 소멸 임박 잔여량 + 로컬 유휴 + 실제 온톨로지 백로그가 맞물릴 때만 리소스 가젯/사이드 브리프에 조용한 1줄 한국어 통찰(`koreanInsight`)과 비파괴 초안 제안을 띄운다.
4. **Phase R4 [완료]: 공간 브리프 시각화 & `⌘K` 빠른 실행**
   - `GET /v1/resource-utilization/brief`, `⌘K` 리소스 브리프/타임라인 빠른 실행, 온톨로지 Visual Graph 노드 `[현황 브리프]` 버튼으로 현재 기기 실물 상태와 소멸 임박 쿼터 타임라인을 EG-Desk 브리프로 즉시 펼칠 수 있다.
5. **Phase R5 [완료]: macOS `vm_stat` 활성 메모리, 로컬 `0600` 쿼터 일정 UI & 8번째 MCP 도구**
   - **macOS `vm_stat` 활성 메모리**: macOS 호스트에서 단순 `os.freemem()` 대신 실제 활성 메모리 압박(`memBasis: "macos-vm-stat-active"`)을 측정한다.
   - **로컬 소멸성 쿼터 일정 (`0600`)**: `GET/POST/DELETE /v1/resource-utilization/quotas[/:id]` 엔드포인트와 Settings `계정` -> `할당량 초기화 일정` UI에서 구독 리셋 일정을 직접 관리하며, 저장 파일은 `0600` 권한으로 보호되고 변경 즉시 온톨로지 Visual Graph 노드와 동기화된다 (유료 크레딧은 `isPaidCredit: true` 로 영구 보호).
   - **외부 에이전트 8번째 MCP 도구 (`egdesk_resource_utilization`)**: `helper/egdesk-brief-mcp-stdio.mjs` 를 통해 Antigravity·Claude Code 등 외부 에이전트가 읽기 전용·비식별 자원 태세를 조회해 병렬 실행 강도를 스스로 조절한다.

---

## 7. Phase R2 실측 리플레이 보정 요약 (비식별 집계 기준)

로컬 전용 추출 파이프라인(`egdesk.resource-utilization-cases/1`, 스캔 977턴 중 73건 추출: Codex 40건, Antigravity 17건, Claude 16건)을 대상으로 연속 자가조절 엔진(`helper/resource-utilization.mjs`)을 읽기 전용 리플레이(`scripts/replay-resource-utilization.mjs`)로 검증한 비식별 집계 결과는 다음과 같다.

| 검증 축 | 대상 건수 | 통과 건수 | 통과율 | 핵심 검증 내용 |
|---|---:|---:|---:|---|
| **과소비 / 물리 제약 (`overconsumption_or_constraint`)** | 58 | 58 | 100% | 순수 제약 57건 + 물리 우선 거부 충돌 1건 모두 여유도 감속, 동시성 축소, 선제 강도 `0.1` 이하 억제 |
| **소멸 재고 / 유휴 위임 (`expiring_surplus_or_delegation`)** | 15 | 15 | 100% | 유휴 머신 + 실제 백로그 결합 시 선제 강도 상승(평균 `0.8904`) 및 비파괴 초안 제안 생성 |
| **유료 크레딧 대조군 (Zero Paid-Credit Harvest)** | 73 | 73 | 100% | 비소멸 유료 크레딧 전환 시 `expiryPressure === 0`, `initiative === 0` 보장 |
| **빈 백로그 대조군 (No Busywork Rule)** | 73 | 73 | 100% | 실제 미해결 백로그 `0`일 때 `backlogValue === 0`, `initiative === 0` 보장 |

- **실측 과소비 주요 신호 빈도**: 병렬 워커 부하(`worker_parallel`, 16건), 메모리 압박(`ram_memory`, 15건), 유료 비용/토큰 절약(`cost_credit_token`, 10건), 디스크 여유 부족(`disk_capacity`, 9건), 포그라운드/백그라운드 간섭(`background_foreground`, 8건), CPU 부하(`cpu`, 5건), 배터리/덮개(`battery_lid`, 1건), 크래시(`crash`, 1건).
- **실측 소멸 재고/위임 주요 신호 빈도**: 시간 지정 위임(`until_hour`, 7건), 적극 활용 의사(`spend_more`, 4건), 초기화/만료 임박(`reset_expire`, 3건), 연속 진행(`keep_going`, 2건), 잔여량 언급(`remaining`, 2건), 주간 사용량(`weekly_usage`, 1건).

