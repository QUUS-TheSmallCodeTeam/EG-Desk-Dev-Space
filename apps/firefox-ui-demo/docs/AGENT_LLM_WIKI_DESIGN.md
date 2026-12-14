# Agent llm-wiki 설계 (2026-11-29 초안 · 2026-12-12 현행 대조 및 통합 방향 확정)

상태: **코어 구현 완료 · 라이브 배선 및 온톨로지 `기억` 탭 통합 완료 (2026-12-12 Maintainer Shipped)**.
- **구현·검증·라이브 배선 완료 항목**:
  - `helper/egdesk-wiki-adapter.mjs` (`W0~W5`: Agent별 SQLite WAL + `synchronous=FULL` + `quick_check` + `wal_autocheckpoint=200` / 4MB `journal_size_limit`, 무삭제 보관 상태, 멱등 사건 등록 `agent_wiki_events`, 목록 우선 2단계 검색, `supersedes` 체인 및 `auditWikiHealth` Lint, `inspect/correct/forget`, `agent_wiki_org_shares` 소유자 승인 공유) 및 `helper/egdesk-wiki-reconstruction.mjs` (`59/59` 테스트 통과).
  - `helper/agent-wiki-runtime.mjs` + `helper/codex-bridge-server.mjs` (사무용 PC 유계 LRU SQLite 풀 `MAX_OPEN_WIKI_STORES=16`, `/v1/agent-wiki/*` HTTP 라우트: `index` ACL 후처리 실시간 검색, `inspect`(`entryEpoch`/`freshness` 포함), `epoch`(Primitive H4 단조 상태 에포크 `GET /v1/agent-wiki/epoch`), `pages`, `correct`, `forget`, `acl/revoke`, `acl/grant`, `org-share`, `org-revoke`, `health`, 그리고 철학 8 유휴 자원 무손상 점검용 `POST /v1/agent-wiki/lint` 드라이런 샌드박스 엔드포인트. `egdesk-event-bus.mjs` 객관 사건 자동 축적, 철학 1 의도·해석 확인 가드, 철학 2 `source_ref` 실시간 Read-Time ACL 재검사(5모드 RFC 3986/WHATWG 프록시 디코드 격자 + O(N) 다중 인코딩 가속 + 엄격 경로/opaque 경계 매칭, `inspect`/`listIndex`/`correct`/`org-share`/`health` 전 경로 적용)·권한 세대 에포크·회수 즉시 격리, 철학 10 기술 시크릿 0바이트 차단(`SECRET_POLICY_VIOLATION`, `Bearer`/`AKIA`/`github_pat_` 포함), 철학 11 영속 소유별 망각(`agent-ownership.json` 영속화, `org -> personal` 하향 차단, `personal` 0바이트 완전 증발 vs `org` 본문 0바이트 파기 + 최소 감사 흔적), `/v1/resource-utilization` 소멸성 유휴 자원 `surplusSandboxPlan` 연계).
  - `overlay/resources/surface/EGDeskSurfaceOntology.mjs` + `EGDeskOntologyMapV2.sys.mjs` (One Job, One Home 원칙에 따라 기존 기억 지도 카드 내부 4번째 **`기억`** 탭으로 통합: 쉬운 출처 표시(`문서 · ...` / `공유 드라이브 · ...` / `웹 · ...`), 상단 검색창 디바운스 실시간 필터링, `[상세 보기]` 인라인 원문·근거·수정 이력 패널 및 새로고침/에포크 변동 시 캐시 즉시 무효화, `[수정]` 인라인 편집(`POST /v1/agent-wiki/correct` + 시크릿 차단 안내), `[조직 공유]`·`[완전 망각]` 연동, 헤드리스 Gecko 실화면 + Blind Visual Auditor 검증 완료).
  - `overlay/resources/EGDeskBoardAgents.sys.mjs` (`resolveBoardSwitchAgentContinuity` + `planBoardSwitchThreadTransition`: 철학 9 보드 이동 시 동일 담당 에이전트 대화 연속성 유지 vs 타 에이전트 시점·보드 스레드 자동 전환/개인 DM 격리 및 `data-egd-active-board-agent`/`data-egd-board-agent-continuity` 동기화 구현 완료).
  - `helper-rust/code-map/` (`R0`: Rust + tree-sitter + bundled SQLite FTS5 코드 지도 코어 · CLI · hook · MCP, `cargo test` 전수 통과).
- **2026-12-12 철학 대조 및 조정 원칙**:
  1. **One Job, One Home (Anti-AI-Slop 준수)**: 별도의 'Agent 위키 카드'를 신설하지 않고, 현행 시각 온톨로지 카드([`design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md)) 내부의 기억·근거·리비전 보기/정정 층으로 통합한다.
  2. **Situated POV · 시계열 하네스 합류**: §11의 'Agent 쪽(경험) vs 세계 쪽(원물)' 분리는 [`design/EGDESK_ONTOLOGY_WORLD.md`](./design/EGDESK_ONTOLOGY_WORLD.md)의 3중 경계 원칙과 일치하며, `W1`(사건 버스 축적)과 `W3`(`auditWikiHealth` 주기 점검)는 [`design/EGDESK_POV_TIMESERIAL_HARNESS.md`](./design/EGDESK_POV_TIMESERIAL_HARNESS.md)의 `H4/H5`(에포크 시계 · 이벤트 월드-틱 버스) 및 [`design/EGDESK_RESOURCE_UTILIZATION_THEORY.md`](./design/EGDESK_RESOURCE_UTILIZATION_THEORY.md)의 소멸성 유휴 자원 활용 경로로 직결한다.
  3. **Karpathy 원형 대비 구조적 우위 유지**: 평면 `.md` 파일에 생성 모델이 직접 덮어쓰는 방식은 환각 석회화 위험이 크므로, 현행 **SQLite WAL 원본 + 결정 모델(객관식) 선택 + 코드 무결성 검사 + 비파괴 `supersedes` 체인**을 그대로 유지하고 `.md`/JSONL은 읽기·백업용 내보내기로만 둔다.
  4. **기억 쓰기 · 귀속 철학 확정 (owner 2026-12-12)**: 객관적 사건 사실은 자동 축적하고, 사람의 의도·결정·선호 해석만 확인을 거치며, 사람이 직접 수행한 보드 작업도 해당 보드 담당 에이전트가 조용히 참고 원천으로 귀속한다.
  5. **조직 vs 개인 공유 경계 및 동적 권한 승격·축소 확정 (owner 2026-12-12)**: 세계 원물 사실(ERP 사용법 · 코드 지도 · 공용 문서 · 공식 정보)은 원물 접근 권한이 있는 에이전트끼리 자동 공유하고, 에이전트 개인 경험·대화 기억은 기본 비공개(`private-by-default`)로 유지하며 명시 승인된 항목만 조직 공유로 승격한다. 또한 에이전트의 권한은 시간축에 따라 **승격되거나 축소될 수 있음을 전제**한다:
     - **권한 승격 시**: 새로 허가된 원물의 세계 사실 접근만 열리며, 타 에이전트의 사적 경험 기억은 여전히 격리된다.
     - **권한 축소·회수 시 (Read-Time Re-Verification)**: 세계 사실은 복사본이 아닌 원물 권한 참조로 유지해 축소 즉시 차단하고, 과거 상위 권한 시점에 파생된 에이전트 개인 기억도 매 꺼내 쓰기(Query) 시 근거 원물(`source_ref`)의 **현재 권한을 실시간 재검사**해 회수된 근거에 의존하는 항목은 자동 격리·비노출 처리한다. 권한 변동 자체를 에포크 이벤트로 기록한다.
  6. **보드 이동 · 에이전트 인격체 일관성 확정 (owner 2026-12-12)**: 기억의 주인은 Board가 아니라 Agent(인격체)다. 같은 에이전트(1:1 DM 또는 동일 담당 에이전트)라면 A 보드에서 B 보드로 이동해도 대화·기억이 하나로 자연스럽게 이어진다(사이드 고정). 반대로 B 보드가 **다른 에이전트(다른 권한·인격체)** 담당이라면 A 보드 소속 스레드는 A 보드에 남고 B 보드에서는 B 에이전트의 시야·권한으로 전환(또는 명시적 핸드오프)하며, 사이드에 떠 있는 A 에이전트가 권한 없는 B 보드 원물을 무단 열람하지 않는다.
  7. **비즈니스 기밀 vs 기술 시크릿(OS Vault) 분리 확정 (owner 2026-12-12)**: 견적·계약·업무 문서 같은 비즈니스 기밀은 고성능 모델 활용을 막지 않고 **조직 권한 경계(철학 2 · 동적 ACL) + 기업용 무학습 API/선택적 마스킹**으로 다룬다. 반면 공인인증서·비밀번호·API 키·개인키 같은 **기술적 시크릿은 OS/실물 레벨 Vault(Keychain/Credential Manager 등)에서만 제어**하며, 클라우드·로컬 불문 어떤 LLM 컨텍스트나 기억 저장소에도 0바이트 노출을 유지한다.
  8. **소유별 망각(Forget) 철학 확정 (owner 2026-12-12)**: 개인 소유 에이전트의 잊기는 메타 흔적까지 남기지 않는 **0바이트 완전 증발**로 처리하고, 조직 소유 에이전트의 잊기는 **원문 본문 0바이트 파기 + 최소 감사 흔적('언제 요청으로 삭제됨')**만 유지한다.

---

근거:
- owner 결정 2026-11-25~26 (계약 문서 `ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md`):
  - 사용 모드 분리(:1348)
  - Memory 소유는 Agent 중심 (#tech-memory-agent-owner)
  - MemBrain (#tech-membrain)
  - Decision Model 책임 경계 (#tech-decision-boundary)
- 11/25 점검 `docs/decision-loop/reports/misc/memory-substrate-audit-20261125.md`
- 11/29 현행 재조사 (main 6275ea32)
- 외부 참고: Karpathy "llm-wiki" (gist 442a6bf5…, 2026-04)

## 0. 한 줄

llm-wiki는 '아래' 모드에서 Agent의 기억이다. EG-Desk에서 일어난 일(원천)을 결정 모델과 생성 모델이 읽고, Agent가 소유하는 서로 연결된 페이지로 미리 정리해 둔다. Agent가 일할 때는 이 페이지를 먼저 확정해서 엔진에 준다.

## 1. 지켜야 할 결정 (owner)

| 결정 | 설계에 주는 제약 |
|---|---|
| 기억의 주인은 Agent(인격체). Board·대화는 일한 장소일 뿐 | 저장 단위는 Agent. Board·대화·카드·파일은 출처 필드이지 경계가 아님 |
| 조직/개인 소유는 Agent마다 설정 | 소유는 Agent 프로필의 속성. 범위 축으로 만들지 않음 |
| '위'(대화까지: 채팅 하네스, 도구, 브라우저, 컴퓨터 조작)와 '아래'(Agent+온톨로지가 하네스) 분리, 기억 섞지 않음 | '위'의 대화 기록, 엔진 자체 기억, 현행 턴 기억(DM 범위)은 llm-wiki로 가져오거나 승격하지 않음 |
| 결정 모델이 대화 아래 층(기억·행동)을 먼저 확정하고, 엔진은 말만 함 | 턴 시작 전에 기억 꾸러미 확정. 엔진이 기억 상태를 뒤집지 않음 |
| 채팅 없이 사건으로도 판단 (파일 추가, 페이지 로드, 명령 종료, 카드 닫힘) | 쓰기는 채팅 턴이 아니라 사건 수신에서 시작 |
| 빠른 기계적 판단("끼릭끼릭 탁탁") | 짧은 예/아니오 판정은 결정 모델이 함. 긴 글쓰기는 뒤에서 몰아서 함 |
| 정정·충돌은 원본을 바꾸지 않고 연결 (MemBrain) | 원천은 바꾸지 않음. 페이지 개정은 새 리비전과 관계로만 함 |

## 2. 세 층 (Karpathy 패턴을 EG-Desk에 맞춤)

| 층 | Karpathy | EG-Desk llm-wiki |
|---|---|---|
| 원천 | raw/ 원자료, 바꾸지 않음 | Agent가 일한 사건의 원문 조각. 파일 리비전·줄 범위, 페이지 주소·시각·텍스트, 명령·종료코드·출력 꼬리, '아래' 대화 발언, 저장된 절차, 작업 결과, 온톨로지 시드. 바꾸지 않음, 내용 해시 ID |
| 위키 | LLM이 쓰는 md 페이지 | Agent별 페이지: 대상(사람·회사·파일·사이트), 주제, 사건·결정, 할 일(마감·만료), 답변 저장본 |
| 규약 | CLAUDE.md/AGENTS.md | Agent별 운영 규약: 이 Agent가 무엇을 기억하고 무엇을 안 하는지, 페이지 종류, 민감 처리. Agent 설정 화면에서 사람과 같이 고침 |

보조 기록:
- **목록(index):** 페이지마다 한 줄 요약과 종류. 꺼내 쓰기의 첫 단계가 이걸 읽음.
- **기록(log):** 받아들이기·꺼내 쓰기·점검·잊기를 시간순으로 덧붙이기만 함.

## 3. 데이터 모델 (초안)

저장 위치: `eg-desk/agents/<agentId>/wiki.sqlite`. Agent 하나에 파일 하나이고 원자 쓰기를 한다. 사람이 읽는 md 거울은 `wiki/` 아래에 만들어진다(읽기 전용, §8).

- **source(원천):**
  - id(내용 해시), kind(file|page|command|utterance|procedure|task|seed)
  - 위치: 파일 rootId+relativePath+revision, URL, 터미널 세션
  - 범위: 줄·문자 범위
  - captured_at, 출처(boardId, threadId, cardId)
  - 민감 표시, 본문(가림 처리 후)
- **page(페이지):**
  - id, kind(entity|topic|event|decision|todo|answer|note), title, body(md)
  - 요약 한 줄(목록용), status
  - time: observed_at(관찰), said_at(발언), effective_from/until(효력), due_at(마감), expires_at(만료). slice(past|present|planned|hypothetical)
  - confidence, 고정 여부
  - revision: 리비전 체인. 리비전마다 쓴 주체(decision|writer|person)와 근거 source id 목록
- **relation(관계)**, 닫힌 집합:
  - 지금 것: supersedes, same_task, follows_from, decided_in, refers_to
  - 더하는 것: copy_of(사본·백업), same_as(합치기), part_of, located_at(파일 위치), moved_to(이동 흔적), contradicts(충돌, 해결 전)
- **log:** at, op(ingest|query|lint|forget|edit), 건드린 page/source, 모델 호출 수·토큰.
- **크기 관리:** 쪽수 한도로 조용히 지우지 않는다(지금 200쪽 FIFO 폐지).
  - 오래되고 안 쓰인 페이지는 '보관' 상태로 내려 목록에서 뺄 뿐 남긴다.
  - 잊기는 사람 지시나 규약에 따른 것만 하고, 흔적(누가, 언제, 왜)을 남긴다.

## 4. 작업

### 4.1 받아들이기 (사건 → 원천 → 페이지)

1. 사건 버스(`egdesk-event-bus.mjs`의 terminal.exit, file.changed, browser.loaded 등)에 내용을 붙인다.
   - 출력 꼬리, 파일 리비전, 페이지 텍스트 조각.
   - Board에 파일 추가, 카드 닫힘, 절차 저장, 작업 결과를 사건으로 더한다.
   - 사건은 그 일을 한 Agent의 것이다. 사람이 직접 한 일은 그 Board를 맡은 Agent에 출처로만 붙는다(§9 결정 필요).
2. 결정 모델 판정(짧은 질문, 한 번에 몇 개). "기억할 가치?", "기존 어느 페이지와 관련?(목록 후보 중)", "대체/사본/같은 건?", "마감·만료 있음?"
   - 아니오면 원천만 남기고 끝낸다.
3. 쓰기(생성 모델, 뒤에서 몰아서): 새 페이지나 개정 리비전 초안을 쓴다. 근거 source 범위 인용은 필수이고, 인용 없는 주장은 거부한다.
4. 코드 검사: 리비전 기준, 멱등, 민감 규칙, 관계 닫힌 집합(지금 `createWikiWriter`의 검사를 이어받음). 그다음 목록과 기록을 갱신한다.

### 4.2 꺼내 쓰기 ('아래' 턴과 사건 판단)

1. 결정 모델이 목록을 먼저 읽고 후보 페이지를 고른다(지금 `reconstructMemory`의 예/아니오 방식에서 시작). 한 단계 관계 이웃까지 연다.
2. 시간 규칙: 계획은 현재 사실이 아니다. 대체된 페이지는 최신 것을 쓰고, 마감이 지난 할 일은 놓친 것으로 표시한다.
3. 확정된 꾸러미(페이지 + 근거 인용)를 엔진에 준다. 엔진은 그 위에서 말만 한다.
4. 답변 저장: 남길 가치가 있는 답(비교, 정리)은 answer 페이지로 다시 넣는다. 규약에 따라 자동 또는 확인 뒤.

### 4.3 점검 (뒤에서 주기적으로)

모순(contradicts 후보), 낡은 주장(새 원천이 뒤집음), 마감 임박·초과, 만료, 고아 페이지, 중복(합치기 후보), 끊긴 파일 위치(moved 추적)를 찾는다.
- 결과는 열린 항목으로 올린다. 지금 열린 항목은 메모리에만 있어 재시작하면 사라지니, 이것도 저장으로 바꾼다.
- 고칠 수 있는 것만 고치고(관계 추가, 보관), 사실 판단이 필요한 것은 사람에게 묻는다.

### 4.4 사람

- 보기: Agent 위키 카드(목록, 페이지, 근거, 리비전, 기록).
- 고치기: 사람 리비전이 모델 리비전보다 우선한다.
- 고정, 잊기.
- 규약 고치기.

## 5. 결정 모델과 생성 모델의 분담

| 일 | 맡는 쪽 | 이유 |
|---|---|---|
| 사건 분류, 관련 페이지 고르기, 대체·사본·같은 건 판정, 마감·만료 추출, 꺼내 쓰기 선택 | 결정 모델(짧은 판정, 예/아니오·확률) | 빠르고 쌈. 고정된 원문 보기에서 고르기만 함 (MemBrain) |
| 페이지 본문 쓰기·개정, 여러 기록에 걸친 정리·교훈 | 생성 모델(그 Agent의 엔진, 뒤에서 일괄) | 자유 서술은 생성 모델이 '제안'. 코드 검사 뒤 반영 |
| 리비전·멱등·관계·민감·근거 인용 검사 | 코드 | 모델 판단을 사실로 확정하지 않음 |

## 6. 지금 코드에서 쓰는 것, 바꾸는 것

| 현행 | 처리 |
|---|---|
| `egdesk-wiki-adapter.mjs` 쓰기 JSON(200쪽 FIFO, DM 범위 필터 :243) | Agent별 SQLite로 교체. FIFO 삭제 폐지 |
| `createWikiWriter`(멱등·리비전·권한 검사) | 검사 규칙을 그대로 옮김. 범위 키를 dm:에서 agent:로 |
| `egdesk-wiki-reconstruction.mjs`(예/아니오 선택, 관계 5종, supersededBy) | 꺼내 쓰기 기반으로 씀. 목록 우선 단계와 관계 6종을 더함 |
| 턴 기억(`egdesk-turn-memory*`, DM 범위, 대표님 설정 꺼짐) | '위' 채팅 하네스 기능으로 남김. llm-wiki와 섞지 않음 |
| 브라우저 작업 결과 84쪽(전부 browser-task/, 각자 다른 DM) | '위' 기록이므로 llm-wiki로 옮기지 않음. '아래' Agent가 한 작업부터 새로 원천이 됨 |
| 온톨로지 SQLite(10/27 1회 가져오기, 개념 102·관계 383, 쓰기 API 없음) | 시드 원천으로 지정 Agent에 받아들임. '1회만' 제한을 원천 리비전 방식으로 대체 |
| 사건 버스(내용 없음) | 내용 붙이기 + 새 사건 종류 |
| 열린 항목(메모리만) | 저장으로 바꿈. 점검 결과의 출구 |
| Agent 프로필 저장소(6개, 리비전 체인) | 소유(조직/개인), 위키 위치, 규약 문서를 프로필에 더함 |
| 망각(`egdesk-conversation-forgetters.mjs`) | 같은 흔적 남기기 원칙을 Agent 위키에도 적용 |

## 7. 단계 (라운드 단위 제안)

| 단계 | 내용 | 수용 시험 |
|---|---|---|
| W0 기반 | Agent별 wiki.sqlite(원천·페이지·리비전·관계·목록·기록), 프로필 소유 설정, 쪽수 한도 폐지(보관 상태), md 거울 | 1000쪽 넣어도 안 지워짐. 범위 밖 Agent 페이지 안 보임 |
| W1 받아들이기 | 파일 추가·변경, 페이지 로드, 명령 종료, 절차·작업 결과 사건에 내용 붙이기. 결정 모델 판정, 생성 모델 쓰기 | 11/25 장면 1(수정본이 원본 대체)을 사건만으로 재현 |
| W2 꺼내 쓰기 | '아래' 턴 꾸러미(목록 우선, 근거 인용), 답변 저장 | 다른 Board·대화에서 같은 Agent가 앞 일을 근거와 함께 씀 |
| W3 점검 | 모순, 낡음, 마감·만료, 중복, 파일 이동. 열린 항목 저장 | 마감 지난 할 일이 재시작 뒤에도 '놓침'으로 뜸 |
| W4 보기·고치기 | Agent 위키 카드(목록, 페이지, 근거, 리비전, 기록, 고치기, 잊기) | 사람이 고친 내용이 다음 꾸러미에 반영 |
| W5 조직 | 조직 소유 Agent 규칙, Agent 사이 참조 | 개인 Agent 페이지가 조직 Agent에 안 보임 |

11/25의 8개 장면(쿠스 1~6, 태화 7~8)을 단계별 수용 시험으로 옮긴다. 장면 원문은 이 문서 작성 때 다시 확인하지 못했다(미확인).

## 8. 저장 원본: SQLite인가 md 파일인가

| | SQLite가 원본, md는 거울 (추천) | md 파일이 원본 (Karpathy 원형) |
|---|---|---|
| 장점 | 원자 쓰기, 리비전·관계 질의, 기존 저장소들과 같은 방식 | 사람이 아무 편집기로 읽고 고침, git 이력 |
| 단점 | 사람 편집은 화면(W4)이나 가져오기로만 | 동시 쓰기·검사·관계 무결성을 따로 만들어야 함 |

추천 이유: EG-Desk의 다른 저장소가 모두 SQLite이고, 멱등·리비전 검사를 그대로 옮길 수 있다. md 거울은 W0부터 만들어 읽기와 git 백업에 쓴다.

## 9. 정해 주셔야 할 것

1. **이름:** 'llm-wiki', '위/아래', 페이지 종류 이름, 'Agent 위키 카드'. 전부 가칭이다.
2. **쓰기 정책:** 사건에서 나온 사실은 자동으로 쓰고 기록에 남긴다. 사람의 의도·결정 같은 해석은 확인 뒤 확정하고, 민감 정보는 저장하지 않는다(추천). 지금 코드는 상태 변경을 전부 사람 확인으로 한다.
3. **사람이 직접 한 일의 귀속:** Agent 없이 사람이 한 일(파일 추가 등)을 그 Board 담당 Agent의 원천으로 붙일지, 붙이지 않을지.
4. **쓰는 모델:** 페이지 본문을 그 Agent의 엔진이 쓸지(추천), 별도 고정 모델이 쓸지.
5. **외부 전송 범위:** 결정 모델(OpenAI Decisions) 판정에 원문 조각이 나간다. 조직 Agent(예: 태화 고객 자료)는 가림 강도나 전송 금지를 따로 둘지.
6. **조직 Agent 사이 공유:** v1은 Agent마다 단독(추천).
7. **원본 형식:** §8.

## 10. 코드베이스와 잇기 (2026-11-29 추가, 제안)

### 10.1 먼저 구분할 세 가지

| 구분 | 담는 것 | 진실의 원본 | 주인 | 바뀌는 속도 |
|---|---|---|---|---|
| 기억 (llm-wiki) | 왜·누가·언제: 결정, owner 정정, 계획, 마감, 장면, 사람, 진행 상태 | 사건과 대화(원천) | Agent | 느림, 사건 단위 |
| 문서 (저장소) | 확정된 공용 사실: 계약(ideas/confirmed), ADR, AGENTS.md, 결과 문서 | git 커밋 | 팀(저장소) | 확정할 때만 |
| 코드 지도 (가칭) | 어떻게: 모듈·기능별 하는 일, 진입점, 플래그, 지켜야 할 규칙, 관련 시험 | 커밋의 코드에서 다시 만듦 | 저장소(누구나 다시 생성) | 커밋마다 |

원칙은 셋이다.
- **복사하지 않는다.** 코드를 기억에 베끼면 바로 낡는다. 기억을 저장소에 넣으면 Agent 소유와 '위/아래' 분리를 깬다.
- **연결한다.** 기억 페이지는 코드를 안정된 앵커로 가리킨다.
- **확정된 것만 문서로 올린다.** 대화에서 정해진 것은 먼저 기억에 들어가고, 확정되면 저장소 문서에 쓰고, 기억은 그 문서 리비전을 가리킨다(지금 Main이 하는 '결정 기록' 흐름과 같음).

### 10.2 연결 방식

```text
[사건·대화] --받아들이기--> [기억 페이지: 결정·계획·정정] --documented_in--> [저장소 문서 @커밋]
                                   |  implemented_in / affects / verified_by
                                   v
                     [코드 앵커: repo@commit:path#symbol]  <--다시 생성--  [코드 지도: 모듈 페이지 @커밋]
```

- **코드 앵커:** `repo@commit:path#symbol`이고, 심볼이 없으면 줄 범위를 쓴다. 바뀜 감지는 git blob 해시로 한다. 커밋이 바뀌면 앵커를 다시 찾는다.
  - 이름이 바뀌었거나 옮겨졌으면 `moved_to`를 단다.
  - 사라졌으면 '끊김'으로 표시한다.
- **새 관계(§3 닫힌 집합에 더함):**
  - `implemented_in`: 결정이 구현된 커밋·앵커
  - `affects`: 결정·계획이 걸리는 모듈 페이지
  - `verified_by`: 확인한 시험·게이트 결과
  - `documented_in`: 확정된 저장소 문서 절과 그 리비전
- **코드 지도:**
  - 커밋을 키로 하는 로컬 캐시다(`eg-desk/code-maps/<repo>/<commit>.sqlite`, 저장소에 커밋하지 않음).
  - 모듈 페이지마다 만든 기준 커밋이 박혀 있고, 대상 파일의 blob이 바뀌면 낡음으로 표시돼 뒤에서 다시 생성된다.
  - 큰 파일(예: eg-desk-surface.uc.js 3만 줄)은 함수 단위로 나눈다.
- **코드의 '지켜야 할 규칙':** 오늘 실제로 걸린 것들이 예다. 하니스가 함수를 잘라 쓰므로 다른 범위의 함수는 `state.X`로 부르기, 시작 꼬리에는 존 설치만 두기, CSS 색은 토큰만 쓰기 같은 것이다. 이런 규칙은 코드 지도의 해당 모듈 페이지에 두고, 근거 시험 파일을 앵커로 단다. 팀 전체 규칙이면 저장소 AGENTS.md나 문서로 확정해 올린다.

### 10.3 흐름

1. **대화 결정 → 기억 → 문서.** 예: "잠금 중에도 보드는 움직여야 한다".
   - 결정 페이지가 바로 생기고, 근거 발언과 시각이 붙는다.
   - 확정되면 계약 문서에 쓰고 `documented_in`을 단다.
   - 문서는 팀의 진실이고, 기억은 맥락(누가, 왜, 어떤 정정을 거쳤는지)을 갖는다.
2. **커밋 → 기억.**
   - git 커밋이나 병합이 사건으로 들어온다.
   - 결정 모델이 커밋 메시지·바뀐 파일·코드 지도로 "어느 결정·계획을 구현했나"를 예/아니오로 판정하고 `implemented_in`을 단다.
   - 게이트·실창 결과가 있으면 `verified_by`를 달고, 계획을 planned에서 done으로 바꾼다(근거가 있을 때만).
   - 바뀐 모듈의 지도 페이지는 낡음으로 표시된다.
3. **코딩 작업 → 두 꾸러미.** 어떤 파일·모듈을 만지는 작업이면 둘을 같이 준다.
   - 기억 꾸러미: 그 모듈에 걸린 결정, 정정, 금지, 마감
   - 기술 꾸러미: 코드 지도 페이지와 앵커
   - 예: 휠 라우팅을 고칠 때 "잠금 중 휠은 보드로(11/28 owner)"와 "routeCanvasWheel은 하니스가 잘라 씀, 다른 범위 호출은 state 경유"가 같이 온다.
4. **점검(층을 넘는 것).**
   - 코드 지도가 HEAD보다 낡음
   - 결정과 코드가 어긋남. 예: 문서는 '기본 꺼짐'인데 코드 기본값이 켜짐. 앵커된 코드 조각에 결정 모델이 예/아니오로 확인한다.
   - 문서 머리말과 실제가 어긋남. 예: 오늘 발견한 egdesk-wiki-reconstruction.mjs:3의 "not wired"가 실제로는 연결돼 있었음.
   - 'done'인데 구현 커밋이 없음
   - 사람에게 보이는 동작이 바뀌었는데 걸린 결정이 없음

### 10.4 모드와 공유

- **코드 지도:** 기억이 아니라 다시 만들 수 있는 공용 색인이다. 그래서 '위'(Codex·Claude로 코딩)와 '아래'(Agent) 둘 다 쓸 수 있다(추천). '위' 엔진은 지금처럼 저장소 파일을 직접 읽고, 지도는 고르기·요약을 돕는다.
- **기억:** '아래' Agent만 쓴다. '위' 코딩 세션의 대화는 기억으로 올리지 않는다(§1).
- **저장소 문서:** 둘 다 읽는다. 쓰기는 확정 흐름(사람 승인 → 커밋)으로만 한다.

### 10.5 EG-Desk 개발에 바로 쓰면

- 지금 저장소 안의 프로젝트 메타(decision-loop/ledger.md, 계약 문서, 결과 문서, 세션 PHILOSOPHY.md의 U1~U15)는 개발 Agent 기억의 첫 원천이 된다.
- WM(파일 지도 담당)의 역할이 코드 지도 층에 해당한다. WM 노트를 코드 지도로 옮기면 Main이 작업마다 WM에게 묻던 것을 지도에서 찾는다.

### 10.6 단계

| 단계 | 내용 | 수용 시험 |
|---|---|---|
| C0 | 코드 앵커(symbol/줄, blob 해시), 저장소를 원천 종류로, 코드 지도 캐시(커밋 키) 생성 | 파일을 옮긴 커밋 뒤 앵커가 moved_to로 따라감 |
| C1 | 커밋·병합 사건 받아들이기, implemented_in·verified_by 자동 연결, 지도 낡음 표시 | 라운드 g 커밋 23개가 해당 결정 페이지에 붙음 |
| C2 | 코딩 작업 두 꾸러미(기억+기술) | 휠 라우팅 수정 작업에 잠금·하니스 규칙이 함께 옴 |
| C3 | 층을 넘는 점검(낡음·어긋남·누락) | 'not wired' 머리말 같은 어긋남을 찾아냄 |

### 10.7 정해 주셔야 할 것 (추가)

1. 코드 지도 보관: 로컬 캐시(커밋 키, 추천) vs 저장소에 생성 문서로 커밋.
2. '위' 코딩 세션에 코드 지도를 줄지(추천: 줌, 기억이 아니므로).
3. 결정을 문서로 확정하는 주체: Agent 제안 → 사람 승인 → Main 커밋(지금 방식 유지, 추천).
4. 앵커 단위: JS/TS는 함수·심볼 단위, 나머지는 줄 범위(추천).

## 11. 두 갈래: Agent 쪽과 세계 쪽 (owner 정리, 2026-11-29)

owner: "llm-wiki에는 에이전트 entity를 위한 것과 physical world가 구분 지어져야 함. 코드지도도 사실 physical world → 문서 중 하나."
그래서 §10.1의 세 구분(기억·문서·코드 지도)을 두 갈래로 다시 정리한다. 저장소 문서와 코드 지도는 둘 다 세계 쪽이다. 문서와 코드베이스는 세계에 있는 원물이고, 코드 지도는 그 원물에서 만든 문서다.

| 갈래 | 다루는 것 | 예 | 근거 | 주인·공유 | 바뀌는 방식 |
|---|---|---|---|---|---|
| Agent 쪽 | Agent 자신과 그 관계: 겪은 일, 약속·결정, 받은 정정, 사람의 선호, 할 일, 자기 규약(역할·소유·경계) | "11/28 대표님이 잠금 중에도 보드 이동을 요구했다", "나는 휠 라우팅을 고쳤다" | 그 Agent가 겪은 사건·발언 | 그 Agent(조직/개인 설정). 다른 Agent와 공유하지 않음 | 정정·대체로만 |
| 세계 쪽 | Agent 밖에 따로 있고 관찰할 수 있는 것. 원물(코드베이스, 파일·폴더, 문서, 웹사이트·서비스, 장비, 조직·사람에 관한 바깥 사실)과 그 원물을 설명하는 파생 문서 | 코드 지도(코드베이스 → 문서), 폴더 지도, 문서 요약, 사이트 사용법(브라우저 절차), 장비 사양 | 원물(리비전·관찰 시각으로 고정)과 관찰 사건 | 그 원물에 접근 권한이 있는 Agent끼리 공유 가능 | 원물이 바뀌면 낡음 표시 → 다시 생성 |

규칙:
1. **경험과 사실을 나눠 쓴다.** 예: 브라우저에서 "이 사이트는 로그인 뒤 2단계 인증을 요구한다"를 겪었다.
   - 사이트에 관한 사실은 세계 쪽에 쓰고, 근거는 그 관찰 사건이다.
   - 겪은 일(언제, 무엇을 하다가, 누구 요청으로)은 Agent 쪽에 쓴다.
2. **방향.** Agent 쪽에서 세계 쪽을 가리키는 것은 자유다. 세계 쪽 페이지는 Agent 쪽 페이지를 근거로 삼지 않고 원물과 관찰 사건만 근거로 한다. 그래야 세계 모델이 한 Agent의 해석에 물들지 않는다.
3. **저장소 문서(계약·ADR)는 세계 쪽 원물이다.** 거기 적힌 결정은 세계 쪽에서 '확정된 사실'로 읽힌다. 그 결정에 Agent가 관여한 맥락(누가, 언제, 왜, 어떤 정정)은 Agent 쪽에 남는다.
4. **브라우저 절차(라운드 g)는 세계 쪽 파생 문서다**(사이트 → 사용법). 지금은 작업 저장소(workflow.sqlite)에 따로 있고, llm-wiki가 생기면 세계 쪽 페이지로 연결한다.
5. **모드.** 세계 쪽 파생 문서는 기억이 아니므로 '위' 세션도 쓸 수 있다(§10.4와 같은 이유). Agent 쪽은 '아래'만 쓴다.

저장:
- Agent 쪽은 `agents/<agentId>/wiki.sqlite`(§3).
- 세계 쪽은 원물별 저장(`world/<종류>/<원물 id>/`, 리비전 키)이고, 접근 권한은 원물의 권한을 따른다.

이름 충돌 주의:
- 지금 온톨로지 스키마(`ontology/schema.md`)는 `virtual`/`physical`을 '실행 층'으로 쓴다. 예를 들면 "서버(virtual)가 컴퓨터(physical) 위에서 돈다"이고, 정보·의미는 virtual 개념의 속성이다.
- 이 절의 두 갈래는 다른 축이다. 세계 쪽에는 virtual과 physical이 모두 들어간다(코드베이스와 웹사이트는 virtual, 장비는 physical).
- 그래서 갈래 이름에 'physical'을 쓰면 스키마와 부딪힌다. '세계 쪽'(가칭)처럼 다른 말을 쓰자고 제안한다. 이름은 owner가 정한다.

영향:
- §2의 세 층(원천·위키·규약)은 그대로이고, 위키 층이 두 갈래로 나뉜다. 원천(사건·원물)은 두 갈래가 같이 쓴다.
- §9 질문 6(조직 Agent 사이 공유)은 "세계 쪽은 원물 권한에 따라 공유, Agent 쪽은 단독"으로 좁혀진다.

## 12. git 호환 (owner 방향 2026-11-29, 세부는 제안)

### 12.0 방향 바뀜: 원본은 SQLite (owner 2026-11-29 04:1x)

owner: "md 보다는 역시 sqlite 안에 있어서 보다 더 프로그래밍적으로 동작되어야 할 것 같아."

- **바뀌는 것:** 원본은 SQLite다. 아래 12.1의 '원본: md 파일'과 'SQLite: 다시 만드는 색인', 12.5의 'Agent별 git 위키 + SQLite 색인'은 이 방향으로 대체된다. §8의 원래 추천(SQLite가 원본)으로 돌아간 것이다.
- **그대로인 것:** 두 갈래 구분(§11), 쓰는 쪽은 하나(12.2 첫 줄), 원천·민감 정보 원칙(12.3), 갈래별 공유 원칙(12.4의 표).
- **git 호환은 내보내기로 잇는다(제안):**
  - 다시 만들 수 있는 것(코드 구조 등)은 내보내지 않는다.
  - 다시 만들 수 없는 의미(메모·결정·관계)만 결정적 JSONL로 내보낸다. 같은 내용이면 같은 바이트다.
  - 내보내기는 이력·검토·백업·기기 이동용이고, 사람이 직접 고치지 않는다.
- **같이 와야 하는 것:** 쓰기 API 하나(검증·출처 기록), 내보내기·가져오기, 스키마 버전. 지금 온톨로지(`ontology.sqlite`)는 이 셋이 없어서 굳었다.
- **대가:**
  - Codex·Claude가 파일로 바로 읽지 못한다. MCP나 명령줄이 필요하다.
  - 12.4 마지막 줄 "파일이라 그대로 읽을 수 있다"는 더 이상 성립하지 않는다.
- 세계 쪽 코드 지도는 이 방향으로 §13에서 v0을 만들었다.

먼저 구분한다.
- **git 호환 형식:** 파일로 읽고 고칠 수 있고, 이력·diff·되돌리기가 git으로 된다.
- **git 원격 공유:** push해서 다른 사람·기기와 나눈다.

둘은 다른 결정이다. 형식은 두 갈래 모두 git 호환으로 한다. 원격 공유는 갈래마다 다르다.

### 12.1 형식

- **원본:** 위키 하나는 디렉터리 하나다.
  - 페이지 하나가 md 파일 하나다. 경로는 제목이 아니라 안정 id로 정한다: `pages/<kind>/<id>.md`. 이름이 바뀌어도 diff가 생기지 않게 하려는 것이다.
  - 머리말(YAML)에 id, 갈래(agent|world), kind, title, status, 시간 필드, sources[], relations[], 쓴 주체를 넣는다.
  - 본문은 md이고, 사람이 보기 쉽게 `[[id]]` 링크를 같이 쓴다.
- **출력 고정:** 키 순서, 줄바꿈, 따옴표를 고정해서 같은 내용이면 같은 바이트가 되게 한다.
- **보조 파일:** `index.md`(한 줄 요약 목록)와 `log.md`(덧붙이기만 함)는 Karpathy 형식 그대로 파일로 둔다.
- **커밋:** 작업(받아들이기, 점검, 사람 고침, 잊기) 하나가 커밋 하나다. 메시지는 `[ingest] <사건>` 같은 정형이고, author는 Agent id나 사람이다. git log 자체가 기록이 된다.
- **SQLite:** 파일에서 다시 만드는 색인이다. 관계 질의, 무결성 검사, 빠른 꺼내 쓰기에 쓴다. 지워도 파일에서 다시 만든다.

### 12.2 쓰기와 바깥 편집

- **쓰는 쪽:** 위키마다 EG-Desk 브리지 하나만 쓴다(잠금). §4의 검사(리비전, 멱등, 근거 인용)를 통과한 것만 파일과 커밋이 된다.
- **바깥 편집:** 사람이 편집기로 고치거나 git pull로 바뀐 내용은 파일 감시로 받아 검사한 뒤 '사람 리비전'으로 받아들인다(모델 리비전보다 우선).
  - 검사를 못 넘으면 고치지 않고 점검 항목으로 올린다.
  - 충돌은 git 도구로 풀고, 그 뒤 색인을 다시 만든다.

### 12.3 원천과 민감 정보

- **원천 본문:** 내용 해시로 가리킨다. 작고 민감하지 않은 텍스트만 위키 저장소에 넣는다.
- **큰 것·이진·민감한 원천:** 위키 밖 로컬 객체 저장소(`sources/<hash>`, gitignore)에 두고 해시로만 가리킨다.
- **비밀값:** 받아들일 때 가리고, 커밋 전에 비밀값 검사를 한다(지금 푸시 전 검사와 같은 방식).
- **잊기는 git에서 어렵다:** HEAD에서 지워도 이력에 남는다.
  - 그래서 Agent 쪽의 개인·민감 내용은 처음부터 위 객체 저장소에만 두고, 페이지에는 요지와 해시만 남긴다.
  - 정말 지워야 하면 객체를 삭제하고 페이지에 흔적을 남긴다. 이력 재작성은 마지막 수단이다.

### 12.4 갈래별 원격

| 갈래 | 위치 | 원격 push |
|---|---|---|
| Agent 쪽 | `agents/<agentId>/wiki/` (로컬 git) | 기본 없음. 개인 Agent는 로컬만, 조직 Agent는 조직이 정한 원격만(명시적 설정) |
| 세계 쪽 | `world/<원물>/wiki/` (원물별 git), 또는 원물 묶음별 위키 저장소 | 원물 권한을 따라 공유 가능 |

- 코드베이스에 관한 세계 쪽 문서(코드 지도 등)는 코드 저장소가 아니라 별도 위키 저장소에 둔다. 커밋마다 바뀌는 생성 문서가 코드 저장소 이력을 어지럽히지 않게 하려는 것이다.
- 팀이 같이 볼 정리 문서는 확정 흐름(§10.3)으로 코드 저장소 docs에 올린다.
- 파일이라 Codex·Claude('위')도 세계 쪽 위키를 그대로 읽을 수 있다. Obsidian으로도 열린다.

### 12.5 단계 영향

- W0는 "Agent별 wiki.sqlite"가 아니라 "Agent별 git 위키 + SQLite 색인"으로 바뀐다.
- 수용 시험을 더한다:
  - 색인을 지우고 다시 만들어도 꺼내 쓰기 결과가 같음
  - 편집기로 고친 페이지가 사람 리비전으로 들어옴
  - 커밋 전 검사가 비밀값을 막음

## 13. 코드 지도 플러그인 v0: Claude Code·Codex에 MCP + hook (라운드 h, 2026-11-29)

owner 질문: "온톨로지는 따로 플러그인 같은 걸로 만들어서 클로드코드나 코덱스 연결 가능?", "단순히 mcp만이 아니라 hook 연계까지 생각중". 그리고 §12.0(원본은 SQLite).

### 13.1 무엇을 만들었나

- **위치:** `plugins/code-map/`(가칭). EG-Desk와 따로 설치하는 플러그인이다.
  - Python 3.9 표준 라이브러리만 쓴다. 이 맥에는 시스템 node가 없고, 사용자의 기존 `~/.claude/hooks`도 python3 표준 라이브러리만 쓴다.
- **저장:** 저장소마다 SQLite 하나를 `<git 공용 폴더>/code-map/map.sqlite`에 둔다. 커밋되지 않고 `git status`에도 안 나오며, 같은 저장소의 worktree끼리 공유한다.
  - **구조:** 폴더·파일(blob)·최상위 심볼·상대 import·시험 관계. git에서 다시 만들고, 바뀌지 않은 파일은 지난 결과를 다시 쓴다.
  - **의미:** 경로(파일, 폴더, `file#symbol`, 저장소)에 붙는 메모. 종류는 rule·decision·warning·todo·note이고, 시간 상태는 present·future·alt·past·vision이며, 작성자·근거가 붙는다.
  - 파일이 바뀌면 그 파일과 심볼의 메모가 stale이 된다.
  - 시간 상태는 사용자의 WM 파일 지도 `t`와 같고, 현황판의 '앞으로·후보 공간'과 같은 생각이다.
- **MCP 도구 6개:** map_overview, map_search(trigram이라 한국어·경로 일부도 찾음), map_node, map_note, map_note_update(confirm으로 stale 해제), map_refresh.
- **hook 4개:**

| 시점 | 하는 일 |
|---|---|
| SessionStart | 다시 훑기(증분) 뒤 개요: 메모 수, 최근 메모, stale 메모 |
| UserPromptSubmit | 프롬프트 낱말과 맞는 메모를 넣음. 낱말 희소도(IDF)로 순위를 매기고, 드문 낱말이 맞거나 낱말이 둘 이상 맞은 메모만 넣음(흔한 낱말 하나로는 안 넣음) |
| PreToolUse | 고칠 파일과 그 심볼·폴더의 메모를 넣음(Claude Write/Edit/MultiEdit/NotebookEdit, Codex apply_patch) |
| PostToolUse | 그 파일의 메모를 stale로 표시하고 어떤 메모인지 알림 |
| Stop(기본 꺼짐) | 이번 세션에서 고친 파일의 메모가 stale인 채 끝내려 하면 한 번 붙잡음(메모당 세션에 한 번). `config stop-check on` 또는 `CODE_MAP_STOP_CHECK=1` |

- **에이전트를 막지 않음:** hook은 막는 출력을 내지 않는다. 오류가 나면 조용히 지나가고 기록만 남긴다.
- **그 밖의 명령:**
  - 메모 내보내기·가져오기(JSONL)
  - WM 파일 지도 가져오기(`import-wm`, 예전 평면형·새 트리형)
  - Codex 설정 조각 출력(`codex-config`)

### 13.2 검증

- **단위 시험 16개(Stop 점검과 동시 쓰기 포함, 3회 반복 모두 통과):** 임시 git 저장소에서 저장, 훑기, 내보내기 멱등, WM 두 형식, MCP(직접 호출, stdio 하위 프로세스, 플러그인 폴더에서 돌 때 `cwd` 필수), hook(두 형식과 출력 없는 경우)을 확인한다.
- **Claude Code 2.1.332 실행 3회(Haiku):** `--restricted --plugin-dir`로 사용자·프로젝트 설정을 무시하고, EG-Desk 로컬 복제본에서 돌렸다.
  - A: SessionStart·UserPromptSubmit hook이 success였다. 모델이 도구 없이 주입된 메모 id를 정확히 답했다.
  - B: 모델이 `mcp__plugin_code-map_code-map__map_search`를 호출했고, 결정 메모 id로 답했다.
  - C: Edit로 실제 편집했다. PreToolUse가 메모 3개를 넣었고 PostToolUse가 2개를 stale로 바꿨다. 모델은 id 3개를 모두 답했다.
- **Codex 0.171.0-alpha.13 실행 2회:**
  - 조건: `--ephemeral --ignore-user-config --dangerously-bypass-hook-trust`이고, MCP와 hook은 `-c`로만 붙였다. 사용자 `~/.codex` 설정은 그대로다.
  - D: hook 2개가 켜졌다. MCP `map_search`가 완료됐고 답이 정확했다.
  - E: `apply_patch`로 실제 편집했다. 편집 전후 hook이 기록됐다. 모델은 스스로 `map_node`도 불렀다.
- **플러그인 설치 경로:** 저장소 루트 `.claude-plugin/marketplace.json`(이름 egdesk-dev) 하나를 Claude Code와 Codex가 둘 다 읽는다. 사용자 설정을 건드리지 않으려고 임시 설정 폴더에서 설치해 확인했다.
  - **Claude Code:** 임시 `CLAUDE_CONFIG_DIR`에 설치했다. `plugin details` 결과는 스킬 1, hook 4, MCP 서버 1이고, 항상 붙는 비용은 약 106토큰이다.
  - **Codex:** 임시 `CODEX_HOME`에 `codex plugin add`로 설치했다. 실제 실행에서 hook 2개가 돌고, 모델이 `cwd`를 넘겨 `map_search`가 성공했다.
  - **로그인:** 임시 홈에는 로그인 파일을 복사하지 않고 링크만 걸었다가 실행 뒤 지웠다.
- **GitHub 원격 설치(라운드 h2, 15:0x):** 저장소는 공개(PUBLIC, 65.5MB)이다. 임시 설정 폴더에서 쟰다.
  - Claude Code: 전체 받기는 마켓플레이스 추가 7초·86MB, `--sparse .claude-plugin plugins`는 3초·1.1MB, 한 줄 설치(`plugin install code-map --marketplace owner/repo`)는 6초·87MB다.
  - Codex: `--sparse`로 2초·160KB다.
  - 두 쪽 모두 원격 설치본으로 실제 실행해 hook과 MCP가 동작했다. Codex는 모델이 `cwd`를 넘겼다.
- **Codex에서 확인한 사실(0.171.0-alpha.13):**
  - 플러그인 MCP 인자의 `${CLAUDE_PLUGIN_ROOT}`를 풀지 않고, MCP 프로세스에 `CLAUDE_PLUGIN_ROOT`·`PLUGIN_ROOT`를 넣지 않는다. hook에는 넣는다.
  - 상대 명령은 `cwd` 기준으로 푼다. 그래서 기성 플러그인처럼 `cwd: "."`(플러그인 폴더)를 쓴다.
  - MCP 클라이언트가 roots 기능을 주지 않는다(initialize의 capabilities에 없음).
  - 그래서 서버가 플러그인 폴더에서 돌 때는 tools/list에서 `cwd`를 필수로 바꾼다. Claude Code와 `-c` 방식은 지금처럼 생략할 수 있다.
- **Codex 설치 플러그인 실제 실행 3회(stop-check on, apply_patch 편집):**
  - M: 편집 뒤 Stop이 메모 2개를 들어 붙잡았고, Codex가 이어서 `cwd`를 넣어 confirm을 불렀다. 다만 시험 설정의 도구 승인이 빠져 있어 실패했다. 플러그인을 다시 설치하면 그 항목이 지워진다.
  - M2: Stop이 붙잡고 Codex가 이어서 응답했다. 질문의 '다른 건 바꾸지 마'를 보고 메모는 갱신하지 않기로 판단했다. Stop은 강제가 아니라 한 번의 요청이다.
  - M3: 편집 직후 PostToolUse 안내만으로 Codex가 `cwd`를 넣어 두 메모를 확인했다(stale=0). 그래서 Stop은 붙잡을 것이 없었다.
- **Stop 점검 실제 실행(Claude Code, Haiku, stop-check on):** 메모 이야기 없이 주석 한 줄만 넣게 했다.
  1. PostToolUse가 메모 2개를 stale로 바꿨다.
  2. 끝내려 할 때 Stop이 그 2개를 들어 붙잡았다.
  3. 모델이 둘 다 `map_note_update confirm=true`로 확인했다(메모 stale=0).
  4. 두 번째 Stop은 출력이 없었고 끝났다.
- **크기:** EG-Desk는 파일 2,666개, 심볼 8,461개에서 첫 훑기 2.26초, 다시 훑기 0.30초, 지도 19.6MB다. Grammar-ON은 4,972개, 14,639개에서 3.96초, 0.98초, 28.3MB다.
- **프롬프트 hook 정밀도(EG-Desk WM 메모 280개를 가져온 지도):**
  - "테스트 돌려줘"와 "오늘 점심 뭐 먹지"는 아무것도 넣지 않는다. 개선 전에는 처음 것에 메모 6개가 들어갔다.
  - "디스크 저널에서 민감 칸 처리 좀 고쳐줘"는 민감 칸 규칙을 포함한 메모 3개를 넣는다.
  - 한계: '디스크 저널'과 경로의 'disk-journal'처럼 한국어와 영어를 잇는 동의어는 없다.

### 13.3 정해 주셔야 할 것

1. **이름:** 'code-map', 도구 이름 map_*, 메모 종류 이름. 전부 가칭이다.
2. **EG-Desk 안 엔진에도 붙일지:** EG-Desk가 띄우는 Claude는 사용자 hook을 일부러 끈다(D-S2). 이 플러그인은 지금 '따로 띄운' Claude Code·Codex용이다. EG-Desk 안 Codex(app-server)에서 사용자 hook이 도는지는 미확인이다.
3. **메모를 git에 올릴지:** 내보낸 JSONL을 코드 저장소에 둘지, 별도 저장소에 둘지(§12.4), 아예 올리지 않을지.
4. **Stop hook 점검:** 만들었고 기본은 꺼져 있다(사용자의 `stop-evidence-check.py` 같은 방식). 기본으로 켤지, 저장소별로만 켤지 정해 주셔야 한다.
5. **온톨로지와의 관계:** 지금 `ontology.sqlite`(개념 지도)는 따로다. 같은 저장 규약으로 합칠지, 코드 지도에서 개념으로 잇는 관계만 둘지.

### 13.4 라운드 h2 (2026-11-29 14:3x~18:00, owner 승인)

1. **GitHub 원격 설치 확인:** §13.2의 'GitHub 원격 설치'에 적었다.
2. **메서드 단위 메모:**
   - **인식:** Python·JS/TS의 최상위 클래스 메서드를 `file#Class.method` 심볼로 만든다. 부모는 클래스 심볼이다. 메서드 상위 목록은 클래스 → 파일 → 폴더 순이다.
   - **지문:** 심볼마다 줄 범위(들여쓰기로 추정)와 그 줄의 지문(sha1)을 둔다. 클래스 지문은 메서드 본문을 뺀 줄이다.
   - **stale 판정:** 심볼 메모는 그 심볼의 지문을, 파일 메모는 파일 blob을 기준으로 삼는다. 메서드 하나를 고치면 그 메서드 메모와 파일 메모만 stale이 된다.
   - **편집 직후:** PostToolUse는 그 파일 하나만 다시 읽어 바뀐 심볼을 가린다(`refresh_file`).
   - **편집 직전:** PreToolUse는 편집이 건드리는 메서드를 찾아 그 메모를 맨 앞에 둔다. Claude는 Edit·MultiEdit의 `old_string`, Codex는 패치의 지운 줄을 쓰고, 추가만 하는 패치는 문맥 줄을 쓴다.
3. **결함 수정(v0부터 있던 것):**
   - **증상:** 다시 훑을 때마다 모든 행을 지웠다 다시 넣었다. 그래서 FTS5 색인에 삭제 표시가 쌓여 지도 파일이 훑을 때마다 4~6MB씩 커졌다(EG-Desk 16MB가 6번 뒤 41MB).
   - **수정:** 이제 달라진 행만 쓴다. 6번 훑어도 16.0MB 그대로이고, 다시 훑기도 0.49초에서 0.33초로 빨라졌다.
4. **검증:**
   - 단위 시험 17개를 경고까지 오류로 취급해 돌려 모두 통과했다.
   - Claude Code(Haiku)로 `Store.add_note` 안을 편집했다. 편집 직전 hook이 "this edit touches Store.add_note"를 내고 그 메모를 맨 앞에 두었다. 편집 뒤에는 add_note 메모만 stale이 됐고, 같은 파일의 update_note 메모는 그대로였다.
   - Codex(`-c` 방식)는 `Store.update_note` 안에 줄을 추가하는 패치를 썼다. 편집 직전에 `touched=Store.update_note`로 판정했고, 편집 뒤에는 update_note 메모만 stale이 됐다.

## 14. 온톨로지 연계와 러스트 백엔드 (owner 방향 2026-11-29 15:2x, 세부는 제안)

owner: "온톨로지 기능이랑 연계되어야 하는거잖아", "그리고 백엔드는 러스트로". §13의 code-map은 지금 온톨로지와 연결이 전혀 없다. 이 절은 그 둘을 잇는 방식과 러스트 이식을 정한다.

### 14.1 기준 (먼저 정함)

1. **원본 규약은 하나:** SQLite가 원본이고(§12.0), 다시 만들 수 없는 것(메모, 연결)만 내보낸다.
2. **손으로 쓴 개념과 자동 생성물을 섞지 않는다:** 개념(지금 102개)은 온톨로지에, 코드 구조(EG-Desk만 심볼 9,832개)는 code-map에 둔다.
3. **개념과 코드는 안정된 id로 잇는다:** 개념 id(`egdesk.desk`)와 코드 위치(저장소 id + `경로#심볼` + 지문)를 쓴다.
4. **사용자 컴퓨터에 깔 것을 최소로:** 실행 파일 하나로 돌고 python·node가 필요 없어야 한다. 외부 규격(Claude Code·Codex)에 묶이는 부분은 얇은 어댑터로만 둔다.
5. **EG-Desk 안에서는 hook 없이 EG-Desk가 직접 넣는다:** EG-Desk 자신이 하니스이기 때문이다. 바깥 Claude Code·Codex에는 같은 코어를 hook·MCP로 붙인다.
6. **'위'·'아래' 규칙:** 바깥 도구에는 세계 쪽(코드 지도, 개념 연결)만 나가고, Agent 기억은 나가지 않는다.

### 14.2 지금 사실 (2026-11-29 코드 확인)

- **온톨로지:** `ontology.sqlite`(프로필별)이다.
  - 개념 102개(`ontology_concepts`: id, type, layer, source_path, body, payload_json)
  - 개념 관계 383개(`ontology_edges`). 관계는 wiki_link 68, uses 59, contains 46, defines 45, represented_by 29 등이다.
  - 스냅샷 2개, 발생 14개, 참조 관계 8개, 원본 문서 58개
  - **관계의 양 끝은 반드시 개념(외래 키)이다.** 그래서 코드 위치를 관계의 끝점으로 그대로 쓸 수 없다.
  - HTTP는 `GET /ontology/graph`와 `/ontology/health`뿐이고 쓰기는 없다.
  - 이 SQLite가 온톨로지의 운영 원본이다. `ontology/**/*.md` 58개와 `graph.json`은 처음 넣을 때 쓴 씨앗이고, 그 뒤로 서로 맞추지 않는다([저장 경계](./ONTOLOGY_SQLITE_STORAGE.md)).
  - Desk의 온톨로지 창(카드)은 이 원본을 `/ontology/graph`로 읽어 그리는 보기다(`overlay/resources/surface/EGDeskSurfaceOntology.mjs`). 창과 온톨로지 자체는 다르다.
- **code-map:** §13을 보라. 저장소별 SQLite, 구조와 메모, 메서드 단위 지문(h2)이 있다. 지금 구현은 Python v0다.
- **EG-Desk 러스트:** `helper-rust/egdesk-helper`(3,745줄; tokio·serde·clap)가 있다.
  - 하는 일은 터미널 PTY와 macOS 화면 관찰이다.
  - Node가 stdio로 JSON 한 줄씩 주고받는다(`egdesk-host-agent.mjs`).
  - SQLite는 아직 쓰지 않는다. Windows 빌드 여부는 미확인이다.
- **EG-Desk에 붙일 자리:**
  - 도구 목록: `codex-chat-runtime.mjs`의 목록을 Codex에는 dynamicTools로, Claude에는 프로세스 안 MCP(`egdesk-claude-mcp.mjs`)로 똑같이 준다.
  - 턴 맥락: `egdesk-turn-memory-wiring.mjs`가 턴마다 `ontologyStore.readGraph()`를 읽는다. 사용자 설정에서는 꺼져 있다.
  - 파일 감시: `egdesk-file-watch.mjs`가 `file.changed` 이벤트로 `{rootId, relativePath, change}`를 보낸다.

### 14.3 잇는 방식 (추천)

**연결 표는 온톨로지 쪽에 새로 둔다: `ontology_code_links`(가칭).**

| 열 | 뜻 |
|---|---|
| id | 연결 id |
| concept_id | `ontology_concepts.id`(외래 키) |
| relation | implemented_in, documented_in, tested_by, configured_in (§10의 관계) |
| repo_id | 저장소 id: 최초 커밋 해시. 복제하거나 폴더 이름을 바꿔도 같다 |
| anchor | `경로` 또는 `경로#Class.method` |
| anchor_fingerprint | 연결할 때의 지문(파일 blob 또는 심볼 지문) |
| status | proposed(제안) 또는 confirmed(확정) |
| basis | 확정의 근거. 사람 발언의 출처(대화 id, 메시지 id)와 짧은 인용 |
| commit, declared_by, created_at, stale | 근거와 상태 |

- **온톨로지 쪽에 두는 이유:** 개념의 주인은 EG-Desk 온톨로지이고, 한 개념이 여러 저장소에 구현될 수 있다(예: Grammar-ON은 서버 폴더 3개). 저장소 쪽(.git 안)에 두면 개념을 저장소마다 복사해야 한다.
- **code-map 메모에는 개념 태그만 둔다:** 개념 id 목록을 달고, 개념 내용은 복사하지 않는다.
- **연결의 낡음 판정:** EG-Desk가 연결을 읽을 때 code-map의 현재 지문과 비교한다. 메모와 같은 규칙이다.
- **시간 축:** 개념 스냅샷의 past·present·future와 code-map 메모의 시간 상태를 같은 이름으로 쓴다. 그래서 '앞으로' 스냅샷의 개념이 future 메모나 구현 예정 위치와 이어진다(현황판의 '앞으로·후보 공간'과 같은 구조).
- **합치는 안은 버린다:** 코드 심볼을 개념으로 넣는 방식이다. 손으로 쓴 개념 102개가 자동 생성물 1만 개에 묻히고, 지도 카드(중첩 사각형)가 감당하지 못한다.

**실제 개념과 코드 위치로 본 예** (code-map 검색 결과이고, 확정은 사람이 한다):

| 개념 | 관계 | 코드 위치 |
|---|---|---|
| `egdesk.desk` (Desk) | implemented_in | `apps/firefox-ui-demo/helper/egdesk-desk-store.mjs#openDeskStore` |
| `entity.llm_chat_session` | implemented_in | `apps/firefox-ui-demo/helper/codex-chat-runtime.mjs#CodexChatRuntime` (메서드 closeSession 등까지 잡힘) |
| `egdesk.agenda` (Board) | tested_by / documented_in | `apps/firefox-ui-demo/scripts/verify-firefox-mcp-agenda-lifecycle.mjs`, `ontology/concepts/egdesk-agenda.md` |
| `egdesk.run_bubble` (Run Bubble) | (없음) | 짝을 못 찾았다. 이름이 비슷한 `ChatBubble` 아이콘이 잘못 걸렸다 |

마지막 줄이 이름만 맞춰 자동으로 확정하면 안 되는 근거다. 동시에 '구현 위치가 없는 개념' 점검(§10의 층을 넘는 점검)의 예이기도 하다.

### 14.4 누가 쓰나

- **연결 만들기 (owner 결정 2026-11-29 15:3x):** "에이전트가 확정 액션을 하는 거고 그 근거는 사람과의 대화를 통해서."
  - 에이전트가 확정한다. 다만 사람이 대화에서 말했거나 에이전트의 제안에 동의한 것만 확정한다.
  - 확정한 연결에는 그 발언의 출처와 짧은 인용(`basis`)을 남긴다.
  - 대화 근거가 없는 것, 즉 이름 일치 후보나 에이전트 자신의 추론은 `proposed`로만 둔다. 예시의 Run Bubble→ChatBubble 같은 오연결은 여기서 멈춘다.
  - 백엔드는 근거 없는 `confirmed` 요청을 거절한다.
  - 출처 확인(제안): EG-Desk 대화는 채팅 기록으로, 바깥 Claude Code·Codex는 UserPromptSubmit hook이 남긴 기록으로 확인한다. 발언을 얼마나 저장할지는 개인정보 결정이 필요하다(14.7).
- **쓰는 주체는 하나:** 온톨로지 쓰기는 EG-Desk 브리지만 한다(§12.2). 바깥 Claude Code·Codex는 연결을 읽고 제안만 한다. code-map 메모 쓰기는 지금처럼 code-map 코어가 한다.
- **온톨로지 쓰기 API(새로):**
  - 연결 추가·조회 경로를 만들고, 지금 `GET /ontology/graph`와 같은 가드(loopback, Firefox 프로필 확인)를 건다.
  - 연결 내보내기를 JSONL로 만든다(§12.0). 이로써 지금 온톨로지가 '한 번 가져온 뒤 굳은' 문제도 같이 풀린다.

### 14.5 러스트 백엔드 (owner 결정 15:2x)

**구성(제안):** `helper-rust`를 cargo workspace로 바꾼다.

| 크레이트 | 하는 일 |
|---|---|
| `code-map-core`(lib) | 저장, 훑기, 심볼 추출, 메모, 지문, 내보내기, WM 가져오기, 개념 연결 읽기 |
| `code-map`(bin) | CLI, `hook <Event>`, `serve --stdio`(JSON-RPC: MCP의 tools/list·tools/call과 EG-Desk 내부용 `codemap/context`·`codemap/refresh`·`codemap/links`) |
| `egdesk-helper`(지금 것) | 그대로(터미널, 화면 관찰). 같은 workspace에서 빌드한다 |

- **SQLite:** `rusqlite`의 `bundled`를 쓴다. SQLite 3.54를 바이너리 안에 넣고, 빌드 설정에 `SQLITE_ENABLE_FTS5`가 있어 trigram 검색을 그대로 쓴다. 단, bundled 빌드는 외래 키가 기본으로 켜져 있다(`SQLITE_DEFAULT_FOREIGN_KEYS=1`).
- **심볼:** tree-sitter(0.27)와 JS/TS/Python/Rust 문법을 쓴다. 정확한 줄 범위를 얻어 지금의 '들여쓰기 추정'을 대신한다. 다른 언어는 지금처럼 정규식으로 처리한다.
- **EG-Desk 내장:**
  - 브리지가 `code-map serve --stdio`를 하나 띄운다. `egdesk-host-agent.mjs`와 같은 stdio JSON 방식이다.
  - 도구 목록에 code-map 도구를 넣으면 EG-Desk 안의 Codex와 Claude가 모두 쓴다.
  - 턴 맥락에서는 `codemap/context`를, `file.changed`에서는 `codemap/refresh`를 부른다.
  - hook과 PostToolUse가 하던 일을 EG-Desk가 직접 한다.
- **바깥 플러그인:** hooks.json과 MCP 설정이 python3 대신 이 바이너리를 부른다.

**의존성 비교:**

| | Python v0 | 러스트 |
|---|---|---|
| 사용자 컴퓨터에 필요한 것 | python3 3.9 이상, git | git만 |
| Windows | python3가 기본으로 없음 | 바이너리 하나 |
| 빌드 때 받는 크레이트 | 없음 | rusqlite(bundled), tree-sitter와 문법들, serde_json, clap 등. 빌드에 들어가고 사용자는 설치하지 않음 |
| 외부 규격 | Claude Code·Codex 플러그인, hook, MCP (같음) | 같음 |

**옮기는 방법:**
- Python v0를 기준 구현으로 삼는다. hook·MCP·CLI를 하위 프로세스로 부르는 시험을 실행 파일만 바꿔 러스트 바이너리에도 똑같이 돌린다.
- 지도 파일 스키마는 그대로 둔다. 옮기는 동안 두 구현이 같은 파일을 읽고 써도 된다.

**바이너리 크기 (2026-11-29 측정):** tree-sitter 문법 4개와 SQLite를 넣고 9.09MB다(macOS arm64, lto·strip). **미확인:** Windows 빌드. 이 컴퓨터에는 Windows 빌드 대상이 없다.

### 14.6 단계 (라운드 단위 제안)

| 단계 | 내용 | 수용 기준 |
|---|---|---|
| R0 | 러스트 코어 이식(같은 스키마), CLI·hook·MCP | 같은 시험 묶음이 러스트 바이너리로 통과. EG-Desk·Grammar-ON에서 시간과 크기가 Python 이하 |
| R1 | 온톨로지 쓰기 API, `ontology_code_links`, 연결 내보내기 | 연결 추가·조회·stale 판정. 지금 GET 가드 유지 |
| R2 | EG-Desk 내장(플래그, 기본 꺼짐): `serve` 띄우기, 도구 목록·턴 맥락·파일 감시 연결 | EG-Desk 안 Codex·Claude 턴에 메모와 개념 맥락이 들어가고, 편집 뒤 stale |
| R3 | 지도 카드에서 개념을 누르면 코드와 메모 보기, 연결 제안 확인 화면(새 문구 승인 필요) | 실창 확인 |
| R4 | 바깥 플러그인을 러스트 바이너리로 바꾸고 배포 | Claude Code·Codex 실제 실행 |

**R0 상태 (2026-11-29 라운드 h2, 커밋 5e3ae005~afe6dfc0):** 기능은 다 옮겼고, 시험과 실제 실행으로 확인했다. 크기 기준은 맞추지 못했다(아래). 플러그인은 아직 Python v0를 쓴다. 바꾸는 일은 R4다.

- **위치와 규모:** `apps/firefox-ui-demo/helper-rust/code-map/`에 둔다. 독립 cargo workspace(core, cli)이고 egdesk-helper와는 아직 합치지 않았다. 코드 3,689줄, 시험 563줄이다.
- **옮긴 것:**
  - 저장(같은 스키마)과 훑기
  - 심볼 추출: JS/TS/Python/Rust는 tree-sitter, Go·shell은 지금처럼 정규식
  - 메모와 검색, 파일 하나 다시 읽기
  - hook 5개, MCP 도구 6개
  - export/import, import-wm, config, codex-config
- **같은 시험 묶음:**
  - Python 시험 17개가 `CODE_MAP_BIN`으로 러스트 바이너리를 불러 17개 모두 통과했다. 실행 중 러스트를 39번 불렀다(hook 34, mcp 1, note 4).
  - Python으로도 17개 모두 통과한다.
  - 러스트 자체 시험은 33개다(단위 18, 통합 9, 실행 파일 6).
    - 통합 9개 중 8개는 Python의 scan·저장 시험과 export·WM 시험을 옮긴 것이다.
    - 실행 파일 6개 중 5개는 hook, MCP stdio, 병렬 쓰기 시험을 옮긴 것이고, 빌드한 바이너리를 직접 부른다. 나머지 1개는 code-map을 쓰지 않은 저장소에 흔적이 남지 않는지 본다.
    - 그래서 Python v0와 그 시험을 지운 뒤에도 `cargo test`만으로 같은 내용을 검증한다.
- **두 구현에 같은 입력을 준 비교:**
  - 구조: EG-Desk(파일 2,686)와 Grammar-ON(4,972)에서 파일·폴더·import·test 관계가 완전히 같다.
  - Python에만 있는 심볼: EG-Desk 52개, Grammar-ON 8개다. 모두 Python의 오탐이다.
    - 들여쓰기 없이 쓴 함수 본문 안의 내부 함수(fixture 파일 등)
    - 템플릿 문자열 안의 `function`
  - 러스트에만 있는 심볼: `const x = () =>`처럼 쓴 최상위 함수, Rust impl 메서드, 한 줄 클래스의 멤버, 여러 변수 export, `.d.mts` 선언 등이다.
  - 끝 줄: 공통 심볼 중 EG-Desk 237개는 Python의 들여쓰기 추정이 틀렸다. 예: `buildClaudeArgs`는 실제로 454줄에 끝나는데 Python은 351줄로 잡았다.
  - 지문: 범위가 같으면 지문도 같다.
  - tree-sitter 문법 오류: EG-Desk는 코드 파일 1,396개 중 0개, Grammar-ON은 2,857개 중 3개(JS 1, TS 2)다. 이 3개에서도 Python보다 덜 찾은 심볼은 없다.
  - 검색 10개와 MCP 응답 26개는 모두 같다. export는 바이트까지 같다.
  - hook 17개 중 16개가 같다. 다른 1개는 Python 추출기가 편집된 파일을 다시 읽은 결과다.
  - CLI 18개 중 17개가 같다. 다른 1개는 러스트가 `node`에 절대 경로도 받기 때문이다.
- **시간:**

| | EG-Desk 첫 훑기 / 다시 훑기 | Grammar-ON 첫 훑기 / 다시 훑기 | hook 한 번 | MCP 도구 한 번 |
|---|---|---|---|---|
| Python v0 | 2.50~2.82s / 0.22~0.26s | 3.81s / 0.35s | 65~91ms | 27~36ms |
| 러스트(파싱 한 줄씩) | 1.91~1.99s / 0.17~0.21s | 2.96~3.19s / 0.23~0.25s | 38~53ms | 약 20ms |
| 러스트(파싱 병렬, 최대 8스레드) | 0.83~0.90s / 0.19s | 0.89~1.06s / 0.21s | 같음 | 같음 |

- 병렬 파싱은 결과가 한 줄씩 할 때와 완전히 같다(EG-Desk 노드 16,398개, Grammar-ON 29,154개, 관계와 검색 행까지 같음). 처음 돌릴 때는 디스크 캐시가 비어 있어 1.47s였다.

- **크기(기준 미달):** 지도 파일은 EG-Desk 16.0MB에서 19.3MB로, Grammar-ON 30.2MB에서 35.2MB로 커졌다. 심볼이 37~45% 많아서다. 노드 하나당으로는 러스트가 7~12% 작다(1,256B에서 1,173B, 1,365B에서 1,207B).
- **실제 실행:**
  - Python을 뺀 플러그인 사본을 만들었다. hook과 MCP가 러스트 바이너리를 부른다.
  - Claude Code(실행 RS1)와 Codex(실행 RS2)가 이 사본으로 실제로 편집했다.
  - 둘 다 메모를 읽고, 한 줄을 고친 뒤, 그 메서드의 메모만 stale이 됐다. 같은 파일의 다른 메서드 메모는 그대로였다.
  - Codex의 apply_patch가 문맥을 못 찾아 몇 번 다시 시도했고, 그때마다 hook이 문제없이 돌았다.
- **지도 전환:**
  - Python이 쓴 지도를 러스트가 처음 훑으면, 바뀌지 않은 파일의 메모를 새 지문에 다시 고정한다. EG-Desk에서 1,417개 파일, stale 0이었다.
  - Python에만 있던 심볼(오탐)에 단 메모는 stale이 된다.
  - 같은 지도를 두 구현이 번갈아 훑지 않는다. Python은 추출기 표시를 모른다.
- **Python v0와 다르게 동작하는 것:**
  - 파일당 심볼 상한을 400에서 1000으로 올렸다. `codex-chat-runtime.mjs` 한 파일이 495개다.
  - 줄의 200번째 칸 뒤에서 시작하는 선언은 압축 코드로 보고 심볼로 잡지 않는다.
  - `node`가 절대 경로도 받는다.
  - (두 구현 공통으로 고침) hook 오류 기록(`hook-errors.log`)은 지도 폴더가 이미 있을 때만 남긴다. 전에는 폴더를 만들어서 code-map을 쓰지 않은 저장소에도 기록이 생겼다. 이 라운드에 실제 프로젝트의 `.git`에 시험 흔적 22줄이 이렇게 생겼고, 지웠다.
  - `repo-id`와 `db-path`는 지도를 만들지 않는다.
  - MCP 서버가 플러그인 폴더를 바이너리 위치뿐 아니라 code-map 플러그인 매니페스트(`.codex-plugin`·`.claude-plugin`의 plugin.json)로도 알아본다. 바이너리가 플러그인 밖에 있으면(14.7의 5번 (가)·(나)) 위치만으로는 알 수 없다. 그러면 cwd를 요구하지 않고, cwd 없이 부른 도구가 플러그인을 품은 저장소를 조용히 가리키게 된다. 이 경우를 막는다.
  - 저장소를 찾는 데 git을 2번 부른다(Python 4번). 브랜치 이름은 HEAD 파일에서 읽고, 평소와 다른 형태면 git에 묻는다. git 호출은 Python처럼 60초가 지나면 포기한다. 부하가 큰 때(load 4.3) git 호출 한 번이 15~25ms여서, hook 시간의 대부분이 git이다.
- **남은 것:**
  - 플러그인 배포 구현(R4): EG-Desk 빌드가 있으면 그것을, 없으면 GitHub Release를 쓴다(14.7의 5번, 결정됨).
  - **순서 주의(R2와 R4, 결정됨: 아래 (가)):** R2(EG-Desk가 러스트를 씁)를 R4(바깥 플러그인을 러스트로 바꿈)보다 먼저 하면 같은 저장소의 같은 지도를 두 구현이 번갈아 쓴다.
    - 러스트는 추출기 표시를 보고 다시 읽고 다시 고정한다. Python v0는 이 표시를 모른다.
    - 그래서 Python이 러스트 심볼을 그대로 다시 쓰거나, 다시 읽을 때 범위가 다른 심볼의 메모를 이유 없이 stale로 만든다.
    - (가) R4를 R2와 같이 하거나 먼저 한다(추천). 두 구현이 동시에 쓰이는 기간이 없다.
    - (나) Python v0에도 추출기 표시 확인과 다시 고정을 넣는다. 두 구현을 모두 고쳐야 하고 언젠가 지울 코드에 일이 늘어난다.
  - Windows 빌드 확인
  - 저장소 id: 계산은 `code-map repo-id`로 만들었다(첫 커밋, 얕은 복제는 없음). 지도 스키마의 roots 키(절대 경로)는 그대로 둔다. 연결 표가 이 id를 쓴다(R1).
  - **지도 크기 줄이기:** 지금 스키마는 행과 색인마다 저장소의 절대 경로를 넣는다.
    - 이 경로가 지도 크기의 21~32%다. 실제 프로젝트 폴더는 16.2MB 중 3.4MB(경로 43자), 경로가 긴 복제본은 19.3MB 중 6.1MB(78자)다.
    - 경로를 정수 id로 바꾸면 그만큼 줄고, 심볼이 더 많아도 Python v0 지도보다 작아진다(크기 기준).
    - 두 구현이 같은 스키마를 쓰는 동안은 바꾸지 않는다. Python v0를 지울 때 함께 바꾼다.
  - 참고: 실제 프로젝트 폴더(파일 2,701)를 러스트로 훑으면 첫 훑기 0.65~0.83s(병렬 파싱 전 2.50s), 다시 훑기 0.16s다. git 상태와 색인 파일은 바뀌지 않는다. 확인용 지도는 임시 파일에 썼다.

**R1 착수 정보 (2026-11-29 코드 확인):**

- **저장소:** `helper/egdesk-ontology-store.mjs`(392줄)다. `node:sqlite`의 DatabaseSync를 쓰고, 패치한 SQLite 런타임인지 먼저 확인한다.
- **스키마 버전:** `PRAGMA user_version`이 1이고 `application_id`도 함께 확인한다.
  - 다른 버전이면 `UNSUPPORTED_ONTOLOGY_STORE`(409)로 열기를 거절하고 초기화하지 않는다.
  - 마이그레이션 코드는 아직 없다. 그래서 R1이 첫 마이그레이션을 넣어야 한다. 버전 1에서 2로 올리며 `ontology_code_links`(가칭)를 만들고, 열 때의 같은 `BEGIN IMMEDIATE` 안에서 한다. 모르는 버전은 지금처럼 거절한다.
  - (참고) `helper/egdesk-ontology-migration.mjs`는 md 문서에서 그래프를 처음 가져오는 코드다. 스키마 마이그레이션이 아니다.
- **쓰기:** 지금 쓰기는 `importGraph` 하나뿐이다.
  - 처음 한 번만 초기화한다. 이미 가져온 뒤 다른 그래프를 주면 `ONTOLOGY_ALREADY_INITIALIZED`로 거절한다.
  - 그래서 연결이 첫 부분 쓰기가 된다. 개념은 가져온 뒤 바뀌지 않으므로, `concept_id`가 `ontology_concepts(id)`를 가리키는 외래 키가 깨지지 않는다.
- **HTTP:** `helper/egdesk-ontology-http.mjs`의 `handleOntologyHttp`가 다음 순서로 거른다.
  1. loopback(`guardBridgeRequest`)
  2. 프로필 헤더 `x-egdesk-ontology-profile`
  3. 토큰 헤더 `x-egdesk-ontology-token`(비교 시간이 일정)
  4. 질의 문자열이 없는 `GET /ontology/graph`와 `/ontology/health`만 받는다.
  - 연결 경로는 이 가드 뒤에 붙인다.
- **시험:** `egdesk-ontology-store.test.mjs`, `egdesk-ontology-http.test.mjs`, `egdesk-ontology-migration.test.mjs`가 있다. R1은 이 시험들을 늘린다.
- **먼저 정할 것:** 14.7의 7번(이름)과 8번(R1이 붙을 대상)이다. 2번(저장소 id)과 3번(발언 기록 보관)은 2026-11-29에 정해졌다.

### 14.7 정해 주셔야 할 것 (괄호는 추천)

**결정됨 (owner 2026-11-29 15:3x):**
- 연결은 온톨로지 쪽 `ontology_code_links`에 둔다.
- 연결 확정은 에이전트가 하고, 근거는 사람과의 대화다(14.4).
- 심볼 추출은 tree-sitter로 한다.
- 다음 작업은 R0(러스트 이식)다.

**결정됨 (owner 2026-11-29 16:3x):**
- **저장소 id:** 첫 커밋이다.
  - 첫 커밋이 여럿이면(서로 다른 역사를 합친 경우) 가장 작은 해시를 쓴다.
  - 얕은 복제는 id가 없다. 그래서 연결을 확정하지 않는다.
  - 구현: `code-map repo-id`(러스트). EG-Desk는 `7453f0f3`, Grammar-ON은 `05522aff7`이다. 워크트리는 원래 저장소와 같은 id다.
- **발언 보관:**
  - EG-Desk 안 대화: 근거에는 메시지 id만 적고 원문은 복사하지 않는다. 사람이 대화를 지우면 인용도 지운다.
  - 바깥 Claude Code·Codex의 발언: 비밀값을 가린 원문을 기간 없이 보관한다. 가리는 함수는 `notes::mask_secrets`(러스트)다. 메모의 비밀값 규칙과 같은 7가지를 `***`로 바꾸고 나머지 말은 그대로 둔다.
  - 남은 일: 사람이 이 기록을 지우는 방법은 R1에서 만든다.
- **배포:** (가)와 (나)를 함께 쓴다. EG-Desk 빌드가 있으면 그것을 쓰고, 없으면 GitHub Release에서 받는다.
- **순서:** R4를 R2와 같이 하거나 먼저 한다. 그 뒤 Python v0를 지운다. 6번도 이것으로 정해졌다.

**결정 근거와 남은 것:** 2·3·5·6번은 위에서 정해졌고, 아래는 그 근거다. 7번과 8번이 남았다.

2. **저장소 id(결정됨):** 최초 커밋 해시(추천), 원격 주소, 폴더 경로 중 하나였다.
   - 사실(2026-11-29 확인): EG-Desk와 Grammar-ON은 최초 커밋이 하나씩이다(`7453f0f3`, `05522aff7`).
   - 주의: 얕은 복제(`--depth 1`)에서는 ‘최초 커밋’이 복제 경계가 된다. Grammar-ON을 얕게 복제하니 `05522aff7` 대신 `5b7743421`이 나왔다. 같은 저장소가 다른 id를 갖게 된다.
   - 추천 보강: 최초 커밋을 쓰되, 얕은 복제(`git rev-parse --is-shallow-repository`)에서는 연결을 읽기만 하고 확정은 막는다.
   - 최초 커밋이 여럿인 저장소(서로 다른 역사를 합친 경우)는 가장 작은 해시를 쓴다.
3. **발언 기록 보관(결정됨):** 확정 근거를 확인하려면 사람 발언을 얼마나 남길지 정해야 한다.
   - 사실(2026-11-29 코드 확인): EG-Desk 대화는 이미 `helper/egdesk-chat-store.mjs`의 `messages` 표에 `(local_conversation_id, local_message_id)`로 저장된다.
     - 시간 제한은 없다.
     - 사람이 대화를 지우면(`deleteConversation`) `secure_delete`를 켜고 백업까지 지운다.
   - 바깥 Claude Code·Codex의 발언은 지금 어디에도 저장하지 않는다. code-map의 UserPromptSubmit 기록은 맞은 메모 수뿐이다.
   - 그래서 두 경우를 나눠 정해야 한다.
     - (가) EG-Desk 안 대화: 근거는 메시지 id만 남기고 원문은 복사하지 않는다(추천). 사람이 대화를 지우면 근거는 ‘지워짐’이 되고, 인용문도 함께 지운다. 삭제의 뜻을 지킨다.
     - (나) 바깥 도구: hook이 발언을 새로 남겨야 한다. 비밀값을 가린 원문을 14일 보관(추천) 또는 해시만 보관 중에서 고른다. 해시만 남기면 나중에 사람이 근거를 읽을 수 없다.
5. **바깥 플러그인 바이너리 배포(결정됨):**
   - **사실(2026-11-29 코드 확인):** EG-Desk는 지금 `egdesk-helper`를 두 곳에서만 찾는다(`egdesk-host-agent.mjs`의 `resolveHostAgentExecutable`).
     - 명시한 절대 경로
     - 소스 폴더의 cargo 빌드 결과(`helper-rust/target/<profile>/egdesk-helper`)
     - PATH는 찾지 않고, 설치본이나 패키지는 없다. macOS가 아니면 거절한다.
     - 그래서 예전 추천이던 (가)는 EG-Desk를 소스에서 빌드한 사람에게만 해당된다.
   - (가) EG-Desk 빌드의 바이너리를 쓴다. EG-Desk를 소스에서 빌드한 사람에게 해당된다.
   - (나) 플랫폼별 바이너리를 GitHub Release에 두고 설치 때 받는다. GitHub에서 플러그인만 설치한 사람에게는 이 방법이 필요하다.
   - (다) 저장소에 바이너리를 커밋한다(비추천). 바이너리를 바꿀 때마다 약 9MB가 저장소에 쌓인다.
   - (라) 사용자가 cargo로 직접 빌드한다. Rust 도구가 필요하다.
   - **추천:** (가)와 (나)를 함께 쓴다. EG-Desk 빌드가 있으면 그것을 쓰고, 없으면 Release에서 받는다. Release 빌드를 만들 플랫폼(macOS arm64·x64, Windows, Linux)을 정해야 한다. Windows와 Linux 빌드는 아직 미확인이다.
6. **Python v0(결정됨: R4 뒤 지움):** R0는 통과했지만 플러그인이 아직 Python v0를 쓴다. 그래서 R4에서 플러그인이 바이너리로 바뀐 뒤 지운다(추천). 또는 계속 남긴다.
7. **이름:** code-map, map_*, ontology_code_links. 전부 가칭이다.
8. **R1이 붙을 대상 (2026-11-29 밤 추가):**
   - 선택지
     - (가) 운영 중인 온톨로지(`ontology.sqlite`)의 개념에 붙인다. Desk의 온톨로지 창은 그 연결을 보여 줄 수 있을 뿐이다.
     - (나) Agent에 적용된 온톨로지('아래')에 붙인다. 그 적용은 아직 없다.
   - 장소 모델을 먼저 정한 뒤 고른다. 장소 모델은 [비전 문서 Board 절](../../../ideas/confirmed/EGDESK_PRODUCT_VISION_AND_DEV_TODO.md#agenda)에 있다. 요지는 Board = 장소 = 화면, Board 안 Board, DM은 Agent 대상, 소유와 장소는 별개다.

---

## 15. 대화방 삭제 기억 지우기 대기열 동작 및 보강 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `90339c84`, 기반 모듈 `EGDeskForgetQueue.sys.mjs` L49):
  - 대화방 삭제 시 화면에서는 방을 즉시 치우고, 브리지의 느린 `POST /chat/conversation/forget`(이력 행·백업·엔진 스레드·실행 정리) 요청은 `overlay/resources/EGDeskForgetQueue.sys.mjs`의 단일 직렬 대기열로 처리한다.
  - 대기열은 미완료 `clientThreadId` 목록을 Firefox 문자열 pref `egdesk.pendingForgets.v1`(`FORGET_QUEUE_MAX = 2000`, ID 길이 `1..300`)에 영속 저장해 재시작 후에도 재개하며, 네트워크 오류·`5xx`·`408`·`429`에서는 백오프(`[1000, 2000, 4000, 8000, 15000, 30000]ms`)로 재시도하고 그 외 `4xx`는 드롭한다. 브리지 재연결 시 `resume()`으로 대기 타이머를 앞당겨 재실행한다.
  - **다중 창 대기 중 유실 보강 (`v3f-forget-followup`, `90339c84`)**: 창 A가 이미 같은 `id`를 공유 pref에 올려 둔 상태에서 창 B가 `enqueue(id)`를 호출하면 창 B 항목은 `stored: false`로 남고, 창 B가 `boardForgetWaits`(그룹 방의 마지막 `binding`/`members` 쓰기 완료 대기)를 기다리는 사이에 창 A의 ACK가 pref에서 해당 `id`를 지워 버릴 수 있는 경합이 있었다. 이를 막기 위해 `createForgetQueue`가 `beforeRequest`(`임시 이름(승인 전)`) 콜백을 `send(head.id, beforeRequest)`로 전달하고, `eg-desk-surface.uc.js`가 `await waiting` 직후·`fetchJson('/chat/conversation/forget', ...)` 직전에 `beforeRequest?.()`를 호출해 `stored === false`인 헤드 항목을 pref에 다시 저장하도록 보강했다.
- **켜고 끄는 플래그와 기본값**:
  - 별도 기능 플래그 없음(**항상 활성**).
  - Firefox pref `egdesk.pendingForgets.v1`: 기본값 `'[]'`(모두 비워지면 `clearUserPref`로 정리).
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskForgetQueue.sys.mjs`, `overlay/resources/EGDeskSystemTimer.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`.
  - 시험: `scripts/egdesk-forget-queue-followup.test.mjs`(`임시 이름(승인 전)`), `scripts/egdesk-forget-queue.test.mjs`, `scripts/egdesk-conversation-forget.test.mjs`, `scripts/egdesk-board-agents.test.mjs`.
- **알려진 한계**:
  - 대기열 상한은 `2000`건(`FORGET_QUEUE_MAX`)이며, 가득 차면 진행 중·미전송 항목을 밀어내지 않고 `enqueue`가 `false`를 반환한다(화면에서 기존 안내 `'대화방을 삭제하지 못했습니다.'` 표시).
  - pref가 손상되어 읽을 수 없을 때(`!readable`)는 기존 영속 목록을 덮어쓰지 않고 `'Pending forget list unavailable'` 오류로 백오프 재시도한다.
  - `408`·`429`를 제외한 `4xx` 응답은 영구 불가로 간주해 재시도 없이 제거한다.
- **대표님 결정 대기 항목**:
  - `beforeRequest` 콜백 및 `egdesk-forget-queue-followup.test.mjs` 파일 이름(`임시 이름(승인 전)`) 유지 여부.
