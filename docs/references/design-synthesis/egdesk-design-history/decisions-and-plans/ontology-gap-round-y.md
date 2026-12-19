# 라운드 y: 온톨로지 독립 레인 작업 목록

**기준은 로컬 `origin/main=e2f516c7`의 Git 객체다.** 작업 트리·프로필·앱·시험 서버·외부 모델에는 접근하지 않았다. 아래 “있음”은 코드 배선, “문서 보고”는 과거 결과, “시험”은 다음 작업의 합격 조건이지 이번에 실행한 결과가 아니다. 순위는 ① 실제 답의 근거/정정 가치 ② 권한·오판·회귀 위험 ③ 독립적으로 1인 1~2시간 안에 마칠 수 있는 최소 단면 순이다. S≈1시간, M≈1.5시간, L≈2시간 추정. 사용자가 승인하지 않은 새 이름·화면 문구는 만들지 않는다.

**줄 표기:** `H/` = `apps/firefox-ui-demo/helper/`, `D/` = `apps/firefox-ui-demo/docs/`, `R/` = `apps/firefox-ui-demo/helper-rust/code-map/`, `O/` = `apps/firefox-ui-demo/overlay/`, `I/` = `ideas/confirmed/`. `B` = `H/codex-bridge-server.mjs`, `RT` = `H/codex-chat-runtime.mjs`, `M` = `H/egdesk-membrain-ontology.mjs`, `T` = `H/egdesk-turn-memory-wiring.mjs`, `A` = `H/egdesk-wiki-adapter.mjs`, `C` = `H/egdesk-context-setup.mjs`, `S` = `H/egdesk-ontology-store.mjs`. `V` = `I/EGDESK_PRODUCT_VISION_AND_DEV_TODO.md`, `K` = `I/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md`, `X` = `I/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md`, `W` = `D/AGENT_LLM_WIKI_DESIGN.md`, `DB` = `D/ONTOLOGY_SQLITE_STORAGE.md`, `DM` = `D/DECISION_MODEL_CONTEXT_SETUP.md`, `P` = `D/DESK_AGENDA_CARD_RUNTIME_MODEL.md`. `xEa` = 이 문서와 같은 폴더의 `xEa-turn-memory-400-options.md`.

## 먼저 돌릴 일: 화면 팀과 별도인 10개 작업

기본값 변경은 아래 어느 작업에도 포함하지 않는다. 권한은 호스트가 제한하고, 허용 후보 중 무얼 읽고 어떤 관계로 해석할지는 결정 모델이 고른다. 사전 선택 키워드·고정 주제표로 모델을 대체하지 않는다(V:176-192,241,278-282; K:1348-1353). 직접 사용 범위나 공개 도구명이 필요한 작업도 승인 전에는 내부 인터페이스와 합성 시험까지만 한다.

|순위·사용자 가치 / 위험|바꿀 파일(제안)|스위치 / 결정(추천)|인수 시험: 기존 실패 → 변경 후 통과 또는 off 동일|크기|
|---|---|---|---|---|
|1. **같은 사실에는 같은 읽기 정책 적용.** 일반 맥락은 대체된 값을 빼지만 턴 위키는 기본 옵션으로 그래프를 다시 후보화한다. 오래된 수치가 다시 답 근거가 되는 불일치를 없앤다. `위` 기억에 `아래` 기록을 섞지 않는다(C:738-743,763-791; B:766-774; T:63-73; A:29-56; W:24,111-115).|T, A, `H/egdesk-turn-memory-wiring.test.mjs`, `H/egdesk-wiki-adapter.test.mjs`|새 플래그 불필요. 기존 `MEMBRAIN_CONFLICT`, `ONTOLOGY_SELF_SKIP`, `ONTOLOGY_SNAPSHOT_PARTS` 전달. **Agent 전용 기록 자동 편입 안 함**. 아래 모드가 확인되기 전에는 공통만.|동일 공통 그래프의 대체값·양립 못 하는 값·스냅샷 구성에 두 경로가 같은 근거를 내고, 서로 다른 Agent의 비공개 기록과 DM 발언은 섞이지 않는다. 기존 옵션 모두 off면 본문·목록 직렬화 바이트 동일.|M|
|2. **일부 이행을 계획 전체 완료로 적지 않는다.** 사실값 갱신과 계획 전이를 함께 묻는 경우의 판정 경로를 연결한다. 작은 표본에서 q 단독 33%, partial 추가 100%라는 *과거* 결과이지 기본 전환 근거가 아니다(DM:335-351; M:416-430; `H/egdesk-membrain-partial-step.test.mjs:36-67`).|M, `H/egdesk-membrain-facts.mjs`, `H/egdesk-membrain-partial-step.test.mjs`, `H/egdesk-membrain-change-fact.test.mjs`|기존 `PARTIAL_STEP`, `CHANGE_FACT`; 새 플래그 없음. 사용자 결정 불필요, 자동 저장 확대 안 함.|복합 발언에서 모델이 값 갱신+일부 이행을 고르면 값만 바뀌고 계획은 열림. 동일 문장이라도 모델이 불확실이면 완료 쓰기 0; 전체 완료 땐 기존 확인·undo 유지. 빈 씨앗·기존 씨앗 각각 시험.|M|
|3. **Board 주제 기록이 그래프에 한 번 빠져도 복구.** Desk는 원본인데 현재 동기화는 장소 노드가 이미 있으면 건너뛴다. 그래프 쓰기에 실패한 뒤 같은 Board의 새 관측이 영구히 빠지는 경우를 고친다(`H/egdesk-place-topics-graph.mjs:13-28,36-47,63-81`; DB:201-207).|`H/egdesk-place-topics-graph.mjs`, S, `H/egdesk-place-topics-graph.test.mjs`|기존 `PLACE_TOPICS_GRAPH`+`PLACE_TOPICS`; 새 스위치·결정 없음. Desk 원본, 자동 관측을 사용자 확인 사실로 승격하지 않음.|기존 장소 A의 두 번째 주제만 그래프 기록 실패 → 재동기화 후 간선·횟수·최종 턴 복원, 2회 반복 무변화, trash/복원 유지. 일반/배치 동일. 사용자가 되돌린 행을 무조건 재생하지 않음(명시적 revert와 실패 구분).|L|
|4. **질문의 근거가 왜 빠졌는지 구분한다.** 400을 올리는 대신 출처 창, 전역 절단, 무효·중복, 이후 스캔 예산을 구분한다(A:17,229-262; `H/egdesk-wiki-reconstruction.mjs:75-98`; xEa:15-31).|A, `H/egdesk-wiki-reconstruction.mjs`, 양쪽 기존 `.test.mjs`|로컬 내부 집계만, 새 제품 플래그·UI 없음. 결정 불필요. 원문·ID·다른 DM의 건수는 기록하지 않음.|401 유효 입력 → 반환 400, 전역 누락 1, 무효 0. 121번째 허용 온톨로지 항목 → 출처 창 누락, 전역 0. 권한 밖 행을 늘려도 집계 변화 없음. 진단을 빼면 패킷/저장 바이트 동일.|S|
|5. **Dream이 동의어·간접 지칭을 단어 일치만으로 놓치지 않게 한다.** 현재 권한 필터 뒤 이름/단어 포함 여부로 추론 모델의 후보 자체를 제한한다(`H/egdesk-membrain-dream-schema.mjs:46-79`; `H/egdesk-membrain-dream.mjs:63-75,94-105,116-135`).|`H/egdesk-membrain-dream-schema.mjs`, `H/egdesk-membrain-dream.mjs`, `H/egdesk-membrain-dream-gate.mjs`, `H/egdesk-membrain-dream.test.mjs`|기존 `DREAM` 안 별도 비교 스위치 필요(가칭·이름 사용자 승인 전에는 내부 주입 옵션). 추천: 권한 내 짧은 제목·구조만, 사용 허용한 결정 모델만. 불확실이면 추측 저장 안 함.|동일 권한, 동의어뿐인 대상: 모델이 골랐을 때만 후보 포함. 다른 Agent·무허가·공급자 끔일 때 외부 호출 0. 잘못 고른 ID·만료 원본은 커밋 0; off 프롬프트·원장 불변.|L|
|6. **Codex와 Claude가 선택된 근거 하나를 도구로 다시 읽게 한다.** 전체 그래프를 공개하지 않고 그 호출에 제공된 참조로 제한. 코드맵 노트 도구나 브리지 HTTP를 엔진 API로 착각하지 않는다(B:677,766-774,777-789; RT:3098; `H/egdesk-claude-mcp.mjs:17-22`; W:503-514).|B, `H/codex-chat-runtime.mjs`, `H/egdesk-claude-mcp.mjs`, `H/egdesk-ontology-agent-scope.mjs`, 공급자 계약 시험|기본 off 필요(가칭·도구명/플래그명 승인 필요). 추천: `아래` Agent에서 읽기 전용, 권한 철회 즉시 거부. Antigravity·외부 MCP·쓰기 제외.|같은 허용 참조는 Codex dynamicTools와 Claude MCP 어댑터에서 같은 revision·근거, 미제공 참조/타 Agent/철회는 데이터 0. off 시 도구 목록·엔진 입력 바이트 동일. 첫 단면은 내부 공급자와 어댑터 시험까지만.|L|
|7. **당시 답에 쓰인 근거와 지금 원본을 분리.** 선택한 한 온톨로지 항목의 버전 지문·출처·허용 범위를 기존 호출 기록에 남겨 원본 변경 뒤 당시 상태라고 오인하지 않게 한다(K:1254-1274; X:1397-1403,1419-1425; C:756-761,780-791; RT:9487-9513).|`H/egdesk-decision-candidates.mjs`, `H/codex-chat-runtime.mjs`, `H/egdesk-memory-evidence-wiring.test.mjs`|새 영속 필드는 기본 off(가칭·명칭 승인 필요). 추천: 식별자·해시·범위만, 원문 무복제, 해당 대화 삭제 수명 준수(W:658-666).|선택 뒤 원본 수정 시 당시·현재 지문 다름; 미선택/권한 철회 시 내용 반환 0, 삭제 뒤 인용 복원 불가. off 기존 호출 기록 직렬화 동일.|M|
|8. **일반 DM의 인용 시점을 원래 사건에 묶는다.** ‘그때’의 기록을 현재 상태로 대체하지 않는 첫 단면. 일반 자연어 시점 미구현과 계획의 달력 구현은 다르다(DM:140-156; V:279; DB:259-262; X:397-403).|`H/egdesk-context-setup.mjs`, `H/egdesk-decision-candidates.mjs`, `H/egdesk-context-setup.test.mjs`|새 동작 기본 off(가칭·승인 필요). 추천: 같은 허용 DM의 원래 사건 후보만; 기준 없으면 미상, 다른 방 자동 검색 없음.|과거 실행 기록만 뒤집으면 선택 근거가 바뀌고 현재 목록만 뒤집으면 불변. 계획/전언/실행 분리, 당시 실행 기록 없으면 확인 불가. off 질문·엔진 입력 동일.|M|
|9. **C0의 첫 빈칸: 이동한 코드 앵커를 따라간다.** 코드 지도 지문은 있으나 Agent 위키의 `moved_to` 수용 기준과 다르다(W:225-239,423-428; `R/core/src/notes.rs:226-232,291-304`).|`R/core/src/scan.rs`, `R/core/src/notes.rs`, `R/core/tests/scan_store.rs`|제품 DB·화면·도구 스키마 변경 없이 조회용 내부 연산, 새 플래그 불필요. 자동 확정 금지. 동일 지문 복수면 후보만.|임시 저장소에서 파일 이동 후 고유 지문은 새 위치와 이전 위치가 연결, 내용이 다른 동명 심볼과 지문이 겹치는 복제본은 확정 0. 기존 export는 바이트 동일.|M|
|10. **Agent 위키 W0를 최소 저장 계약부터 분리.** 두 Agent가 같은 제목을 독립 보존하고, `위`에서 만든 기존 페이지는 가져오지 않는다(W:24,107-131,146-151,275-285; K:1348-1353; A:103,226-244).|첫 단면: `H/egdesk-wiki-adapter.mjs` + `H/egdesk-wiki-adapter.test.mjs`에 명시 주입하는 별도 저장 팩터리와 임시 SQLite 회귀 시험만 추가. 운영 호출·기존 DM 저장 형식 변경 금지. 영속 모듈을 별도 파일로 뺄 때만 WM 위치 확인.|앱 연결 안 하는 격리 모듈에는 스위치 불필요. 추후 연결은 기본 off·이름 승인. 추천: 개인 로컬 SQLite, 대상 명시, 자동 조직 공유/과거 승격 없음.|새 임시 DB에 Agent A/B의 같은 제목과 A 1000쪽을 넣고 재개해도 보존; A 쿼리에 B 건수·본문 0. 기존 DM 자산·쓰기 파일 바이트 불변. 카드·사건버스·전체 W0 완성이라고 보고하지 않음.|L|

**병렬 배정:** 즉시 1(읽기), 2(전이), 3(장소), 4(진단), 5(Dream)를 분리할 수 있다. 단 1·4는 `A`를 함께 건드리므로 4는 빌더 계수부터, 1은 wiring부터 진행하고 adapter 변경만 한 사람이 통합한다. 6·7은 같은 런타임 파일이므로 병합 순서 합의, 8·9·10은 서로 독립. 의사결정 대기 항목도 이름을 제품에 넣지 않는 계약·실패 fixture까지만 선행한다. 위 경로들은 제안이지 편집·실행 기록이 아니다.

## 계획과 구현의 차이

**1. 계획은 있으나 통합 구현을 확인하지 못한 것.**

- `위`는 대화·엔진 이력과 도구 하네스, `아래`는 온톨로지가 적용된 Agent가 기억의 소유자다. profileId를 노드에 붙이는 것이 Agent별 위키나 조직/Agent/장소를 넘나드는 장기 기억 완성은 아니다. W0 Agent별 SQLite·보관, W1 내용 있는 사건·등록, W2 다른 Board에서도 목록 먼저 회수·인용, W3 지속 점검·정정·만료, W4 열람·교정·잊기, W5 조직 공유/격리가 제안이다. 현재 adapter는 DM 키/선택 Board, JSON 쓰기 한도, 참조 재해석을 쓴다(K:1348-1353; W:107-131,144-151; A:103-124,221-263). 이름, 사람 단독 행동 귀속, 조직 외부 전송과 조직 공유는 결정 사항; SQLite 원본 방향은 §12.0이 앞선 양자택일을 갱신한다(W:135-151,275-285,324-335).
- 일반 기억 조각의 범용 쓰기 API, 유효 원본·동의·멱등 영수증과 정정 그래프, 장기 교훈 자동 승격은 설계다. 같은 DM의 동의 이후 확정 쌍 96개, 최근 발언 12개와 다르며 주제별 재검색·중복 억제도 독립 조건이다. 일반 DM의 시간 해석, 보고 당시의 **실제** 실행 근거, 가정 분기 승격도 계획이다. 계획 변경 전용 기능과 혼동하지 말 것(V:278-285; DM:108-114,133-156,175-183,269-279; X:335-346,397-403; K:2109-2129).
- ONT-01 읽기와 비활성 초안→검사→별도 승격→범위 활성화→rollback, ONT-02 호출별 적용 revision·허용 근거·거절 이력은 **제품 수용 목표**. 현재 부분 구현인 변경 로그/undo나 지도 클릭으로 전체 통과를 주장할 수 없다. 열기 자체는 편집 권한이 아님. 당시 원본/현재본/알 수 없음, Q-ONT-02/03/04/05가 남는다(K:907-924,1254-1274; X:1383-1403,1410-1425; DB:165-195).
- 코드 지도 C0(심볼·줄·blob, 커밋 캐시, 이동 추적), C1(커밋·병합 → `implemented_in/verified_by`), C2(기억+기술 두 꾸러미), C3(층간 낡음·모순·누락)는 각각 별도 수용 시험이다. Python MCP와 Rust R0의 스캔·메모 지문/재고정·stale는 부분 재사용 가능하나 C0 이동 수용, C1~3의 통합 완료 증거는 확인하지 못함(W:169-214,225-239,423-428,550-568; `R/core/src/notes.rs:196,226-232,291-304`; `plugins/code-map/code_map/mcp_server.py:31-56`). R1 연결 테이블/근거·삭제·내보내기, R2 내장, R3 표면, R4 외부 바이너리 배포가 분리돼 있다. 현재 온톨로지 관계 양끝은 개념 FK다(S:192-199); R4를 R2와 같이/먼저, 배포 후 Python 제거, 얕은 복제 확정 금지, 외부 발언 마스킹·내부 메시지 ID 보관은 결정됨. 미결은 명칭·R1 적용 대상(운영 개념 vs 아래 Agent), Windows/Linux 배포 검증, 외부 발언 삭제 경로(W:503-514,550-560,616-628,652-670,694-702). 별도 코드맵 설치나 배포는 이번에 하지 않았다.

**2. main에서 구현됐으나 기본으로 사용되지 않거나 제한된 것.**

- 운영 원본은 Firefox 프로필별 `ontology.sqlite`, md·graph.json은 씨앗. 시작 때 초기화된 DB를 덮어쓰지 않는다. 별도 개발 도구에는 내보내기·의미 비교·미리보기/명시 적용이 있지만 자동 양방향 동기화는 없다(DB:3-13,208-225,233-255). `Agent scope`는 공통 개념+해당 Agent 개인 기록을 분리하며 run binding에서 신원을 가져온다. Agent 없음/깨진 범위 값은 private을 보지 못한다. 전용 메모를 공통으로 올리는 별도 확인이 있고, profile별 파일 물리 분리와는 다르다(B:766-774,905-910,925-934; `H/egdesk-ontology-agent-scope.mjs:1-10,25-45`; DB:259-263). 턴 위키가 개인 기록을 못 읽는 것은 기본 후보 함수가 *공통만* 거르기 때문이지 다른 Agent 기록을 무조건 읽는 결함이 아니다(T:63-73; A:29-56; C:738-743).
- Board 배치와 상하위 보임 범위 → 장소 후보 → 결정 모델 선택 → 완료 턴의 주제 → Desk 기록 → 선택적으로 그래프 `discussed_at`. 실제 Board와 제품 개념 `egdesk.agenda`를 구분한다. 관측은 사람이 확인한 사실이 아니며 삭제·재생성은 Desk 기준. 선택된 장소 이동은 제안 칩이며 자동 이동 아님(V:176-193,215-220,271; P:90-105; DB:201-207,259-262; B:753-761,1009-1019). Board 동의는 과거 문서의 ‘4개 남음’ 그대로가 아님: `pastSpeech`, `topicSave`, `topicReuse`는 후속 실행 경로와 opt-in이 있고, `evidenceRead`는 DM 행 동의뿐이라 Board 미지원(P:93-97; B:384-385,1738-1740; `H/egdesk-board-topic.test.mjs:103-133,160-178,195-247`; `O/resources/EGDeskBoardConsent.sys.mjs:21`). Board 자료 읽기 권한을 DM 행 동의에서 상속하면 안 된다.
- 확인형 MemBrain 경로: 결정 모델의 후보 선택 → propose(무쓰기) → confirm → 같은 대화 구독 엔진의 private text → 호스트 검사·원자 적용/기록 → 조건부 undo. 완료/취소/변경·구조/새 대상·사실·기간·과거·Agent 기록이 부분 구현. `AUTO`는 별도 자동 적용/대화 정정, `DREAM`은 별도 background 경로: 완료된 허용 Codex run→gate→읽기 전용 제안→호스트 원문·범위 재검증/적용. **DREAM은 일반 확인 클릭의 다른 이름이 아니다.** DB:165-195,223-232,259-263; B:884-909,925-936; RT:7974-7989,10257-10261; `H/egdesk-membrain-auto.mjs:3-8`; `H/egdesk-membrain-dream.mjs:63-86,94-138`.

**3. 결함 기록, 후속 수정, 남은 위험을 구분.**

|문서의 관측|main 판정과 다음에 재볼 것|
|---|---|
|자기 설명이 주제에 섞임, Thread 장소 없음, 구조는 옛 부품인데 글만 변경, ‘0.85 미달’(V:220,267-271)|각각 자기 설명 제거, Board 바인딩, 구조 갱신 및 전이 기준 0.80의 **후속 코드/기록 있음**. 구조 선택 실패 시 글만 바꾸는 경로는 여전. `0.80으로 올렸다`/`0.85`의 과거 서술로 현재 판정 범위를 일괄 추정하지 않는다(V:205-214; C:698-705,763-767; M:166-172; DB:179-190).|
|11/28 21턴 온톨로지 후보 0, 당시 스냅샷 본문·관계 없음(DM:79-84)|이전 21턴의 원인은 미상. 현재 `snapshotParts`와 위키 typed link가 있다. 하지만 후보 맵에는 옵션이 따로 전달되며 결정 목록과 링크를 쓰는 위키는 다른 소비자다(C:704-715,738-761,793-798; T:63-73; A:56).|
|값 변경 실험, 일부 이행 오판·빈 온톨로지 미제안(DM:335-352)|표본·시드·제공자마다 달랐다. 수정 옵션은 존재하며 default-off. ‘값을 아예 저장 못 함’은 문서에서도 정정했다. 잘못 저장/안 저장을 나눠 씨앗 있음·없음 회귀가 우선(위 2번).|
|코드맵 반복 스캔마다 DB가 커짐(W:429-435)|FTS 삭제 표시 누적은 고침; 별개로 Rust 지도의 크기 기준 미달과 Python 혼용 위험·Windows 빌드 미확인이 남음(W:596-598,616-628).|
|저장 문서의 ‘창은 place 노드를 그리지 않음’(DB:203-207)|이는 당시 기본 렌더러 기록. 같은 문서 후반에 선택 개념의 Board 목록이 있고, 현재 지도 V2 기본 on, 별도 장소-객체 보기 스위치도 있다. 모두 같은 UI라고 하거나 현재 실창에서 간선이 보인다고 단정하지 않는다(DB:259-261; B:993-997,1751-1752,1763-1766).|
|시드 의미 비교는 구조 PASS와 다른 판단(DB:218-222)|시간·상태·연속·개념 ID/alias 확인 가능하지만 본문 요지는 비교하지 않음. 온톨로지 사용 목적 보존을 단순 해시로 확정할 수 없음(DB:208-222).|

## 엔진별: 도구 읽기/쓰기와 맥락 주입은 다르다

|대상|엔진에 실제로 닿는 길|운영 온톨로지 직접 도구/쓰기 판정|
|---|---|---|
|EG-Desk Codex|런타임의 공통 카탈로그를 `dynamicTools`로 전달, 별도 호스트가 그래프 후보를 선별. MemBrain 확인형의 비공개 본문, Dream 허용(B:677,753-774,777-789,884-904; RT:3098,7974-7989).|조사한 제공자 등록·카탈로그에서 범용 ontology 읽기/쓰기 엔진 도구는 확인 못 함. 그래프에서 선택된 내용 **수신**과 직접 조회는 다름. 쓰기는 엔진의 DB 접근이 아니라 브리지 트랜잭션(B:925-935,985-999; S:460-461,661-666,1066).|
|EG-Desk Claude|같은 도구 명세를 프로세스 안 MCP로 투영. 확인형 private Claude는 도구 없는 새 스레드·격리 작업 폴더 뒤 정리. Dream은 대상 아님(`H/egdesk-claude-mcp.mjs:17-22,155`; RT:7966-7989,7992-8008).|앱의 온톨로지 범용 MCP 도구는 확인 못 함. `REMEMBER_ENGINE`은 선택 엔진을 다음 대화에서 기억하는 화면 capability로, MemBrain 본문 작성을 여는 스위치가 아님(B:1653,932-935; `H/egdesk-real-engine-check.mjs:179`; V:212의 병기는 주의).|
|EG-Desk Antigravity|텍스트 `additionalContext`는 프롬프트 블록으로 변환. ACP MCP 연결은 실제 있지만 목록은 `egdesk_list_cards`, `egdesk_read_card` 두 읽기 도구(`H/antigravity-engine-adapter.mjs:220-225,774-782`; `H/antigravity-card-mcp-server.mjs:1-15,43-46`).|엔진 전용 온톨로지 조회/갱신 도구 없음(이 MCP 목록 기준). 내부 MemBrain 본문은 명시적 `return null`, Dream은 Codex 전용. 간접 저장 작업자로 쓰자고 제안하지 않음(RT:7974-7989). 모든 실제 턴에서 같은 맥락/기억을 받는지는 확인하지 않음.|
|바깥 Claude Code/Codex|저장소별 code-map MCP/hook: 검색·노드·메모 작성/갱신·refresh 6개, Rust도 별도 구현. 외부 플러그인과 EG-Desk 내부는 별개(`plugins/code-map/code_map/mcp_server.py:31-56,129-149`; `R/core/src/mcp.rs:32-48`; W:343-373,412-418,596-606).|코드 메모 쓰기는 운영 ontology.sqlite 쓰기가 아니다. 설계도 외부는 읽기·제안까지만, EG-Desk 브리지가 단일 작성자이며 확정은 대화 근거 필요(W:503-514).|

## 400쪽: 총량을 올릴 일이 아니다

xEa 대상은 `d3b03d85`(xEa:3). 이번 기준판에서도 `T:63-74`, `A:17,56,229-263`, `H/egdesk-wiki-reconstruction.mjs:75-82,98-102`로 대조: 단일 읽기 스냅샷의 보수적 상한은 **120 온톨로지 + 40 선택자료/Board 합산 + 12 발언 + 24 대화쌍 + 100 저장 = 296**. 일수나 누적 실제 사용자 데이터 크기가 아니다. 빌더는 무효·중복을 거르기 *전에* 앞 400을 자르므로 401번째 정상 행은 `droppedPages`가 늘지 않는다. 디스크 쓰기 200쪽/판독 200건/256KiB(A:103)와 세션 주제 동의 세대 96쌍(DM:133)도 별개. xEa:35-37의 399/400/401 합성 결과는 과거 작업자의 실행이지 이번 재실행이 아니다. 추천은 400 유지+누락 원인 분리, 그다음에만 현 권한으로 오래된 참조를 다시 읽는 방안 검토(xEa:23-31).

## Git 가지: 이름 말고 실제 도달성

- `git merge-base --is-ancestor e88181b0 origin/main` 반환 **0**, `git branch -a --contains e88181b0`에 `remotes/origin/main` 출력. `e88181b0` 자체는 Dream off 비교 고정 커밋이고, main에도 B:887-904 및 `H/egdesk-membrain-dream.mjs:50-75,116-135`가 있다. 이 커밋을 미병합 기능이라고 집계하지 않는다. 현재 `lane/r-dream` 이름이 살아 있어야 조상인 것은 아니다.
- `git log --all --not origin/main --oneline | grep -iE 'dream|membrain|ontolog|turn.memory|agent.wiki'`에 잡힌 두 커밋: **`a24ddcfb`**(`lane/n-memsource`), **`7718d634`**(`origin/archive/decision-loop/lane/c31-memory-fast-answer`). 각각 `git cherry origin/main <sha> <sha>^`가 `+`, 즉 같은 patch-id로 들어온 것도 아님. 첫 가지는 기록 ID와 유일한 답이 맞을 때만 출처 연결(`a24ddcfb:O/resources/EGDeskMemoryEvidence.sys.mjs:28-29,83`), 커밋 설명은 당시 그 ID를 갖는 행이 없다고 명시. main에 별도로 ‘정확히 한 답에 전달’된 행 링크 `MEMORY_SOURCE_LINK`가 있으므로 통째로 병합하지 않는다(B:1000-1003,1708-1709). 둘째는 고른 기록의 한 문장만으로 답할 수 있는지를 모델이 판정하는 실험(`7718d634:H/egdesk-memory-fast-answer.mjs:5-14`); main의 턴 플래그 열거(T:9-23)에 FAST_ANSWER 없음. 다른 이름·다른 패치로 구현된 모든 비슷한 기능의 부재를 이 검색이 증명하지는 않는다.

## 플래그별 기본값과 역할

아래 기본값은 **환경을 지정하지 않은 소스 기본**, 사용자의 실행 상태가 아니다. 표에서 `끔`은 대체로 정확히 `on`일 때만 켜지며 비활성시 기존 동작을 보존한다. 각 행에 한 플래그를 적었다. B:703-710에서 외부 결정 모델의 모드/키가 별도로 제약한다. 다만 Dream의 gate 불가 시 private writer 시도는 별도 경로(B:887-894; `H/egdesk-membrain-dream.mjs:71-85`). `EGDESK_UPPER=on`은 명시값을 덮지 않고 WRITE_FIRST·KEEP_LATE·PREFETCH를 묶어 설정할 수 있지만 사용자 Decisions 모드를 켜지는 않는다(`H/egdesk-upper-bundle.mjs:1-7,21-23,44-50`).

|플래그|미설정 기본|하는 일 / 조건|파일:줄|
|---|---|---|---|
|`EGDESK_ONTOLOGY_AGENT_SCOPE`|끔|run 바인딩의 Agent 기록과 공통만을 후보로, 개인 기록·명시 공통 승격을 구분.|B:773-774,905-908; `H/egdesk-ontology-agent-scope.mjs:1-10,33-45`|
|`EGDESK_ONTOLOGY_HUMAN_MAP`|**켬**|읽기 쉬운 기억 카드/출처 이동; off/0/false로 해제.|B:1751-1752|
|`EGDESK_ONTOLOGY_MAP_V2`|**켬**(HUMAN_MAP 미설정 시)|그래프 응답 V2 표시. 명시 on은 HUMAN_MAP off도 이기며 자체 off/0/false는 상속을 끔.|B:993-997|
|`EGDESK_ONTOLOGY_SELF_SKIP`|끔|자기 설명 문서/층의 뿌리를 후보에서 제외.|B:762-768; C:698-705,763-766|
|`EGDESK_ONTOLOGY_SNAPSHOT_PARTS`|끔|스냅샷의 구성·관계·부모를 선별 요약·본문에 제공.|B:769-771; C:711-735|
|`EGDESK_ONTOLOGY_WINDOW_LOG`|끔|창의 변경 이력·되돌리기, 방 이름/근거 기록.|B:907-910,987-988; DB:261|
|`EGDESK_ONTOLOGY_LINT`|끔|읽기 전용 구조 점검 및 현재 창의 결과.|B:989-990,1696-1697|
|`EGDESK_ONTOLOGY_LOG_LINK`|끔|WINDOW_LOG와 함께 이력 행 → 실제 사실 링크.|B:991-992,1698-1699|
|`EGDESK_ONTOLOGY_SINCE`|끔|마지막으로 본 뒤 바뀐 개념을 화면에서 한 번 강조; 저장 없음.|B:1700-1701|
|`EGDESK_ONTOLOGY_WORLD_LOOP`|끔|대화·기억·출처 왕복 표시, 대화 정정/금지 요청 조합. 이것만으론 엔진 쓰기 도구 아님.|B:1763-1764; `O/JS/eg-desk-surface.uc.js:8822-8824,16768-16783`|
|`EGDESK_ONTOLOGY_SEED_SCOPE`|`full`|브리지 위임: 첫 import에 한해 `system`은 업무 대상 없이 시스템 설명층만.|`H/egdesk-ontology-seed-scope.mjs:1-14`; DB:259|
|`EGDESK_PLACE_CONTEXT`|끔|DM/Board의 허용 장소 후보를 결정 모델에 제공.|B:753-757; P:103-105|
|`EGDESK_PLACE_TOPICS`|끔|완료 턴에서 선택된 주제를 Desk에 기록, Board 칩·다음 턴 요약.|B:758-759,1724-1725; P:104|
|`EGDESK_PLACE_TOPICS_GRAPH`|끔|위 TOPICS도 켰을 때 장소 노드·관측 간선 작성/삭제/복구.|B:760-761,1009-1019; DB:201-207|
|`EGDESK_PLACE_OBJECT_ONTOLOGY`|끔|Board-Card 소속과 1:N 참조의 시각화·장소 이동 표면.|B:1765-1766|
|`EGDESK_AMBIGUITY_HINT`|끔|복수 후보의 구조를 해당 턴에 전달해 근거 없는 단정을 피함.|B:764-765,772; C:740-743,758-761|
|`EGDESK_MEMBRAIN_ONTOLOGY`|끔|계획 전이 확인형 제안·검증·private write 및 undo의 상위 스위치.|B:755-756,884-886,903-904; DB:165-178|
|`EGDESK_MEMBRAIN_CREATE`|끔|ONTOLOGY 하에서 대화의 대상·스냅샷을 신규 생성.|B:904,1673-1674; M:289-293|
|`EGDESK_MEMBRAIN_PLAN_TIME`|끔|CREATE의 계획 시점을 판정; 보낸 때가 기준일 때만 달력 계산.|B:904; M:291-293,430; DB:262|
|`EGDESK_MEMBRAIN_PLAN_NO_PARTS`|끔|CREATE가 빈 구성의 **새 계획**을 허용; 빈 현재 상태는 제외.|B:904; M:293; `H/egdesk-membrain-plan-no-parts.test.mjs:39-68`|
|`EGDESK_MEMBRAIN_FACTS`|끔|ONTOLOGY 하에서 대상의 구체적 사실 노드 생성. CREATE와는 별도.|B:904,1674-1676; M:302-305|
|`EGDESK_MEMBRAIN_FACT_SPLIT`|끔|정리한 표시 문장과 원문 인용을 분리; facts, 별도로 Dream/그래프 표시에도 전달.|B:887,894-895,998-999; M:302-305|
|`EGDESK_MEMBRAIN_PAST`|끔|CREATE에서 과거 상태 스냅샷도 생성.|B:904; M:294-295; DB:262|
|`EGDESK_MEMBRAIN_REPLACE`|끔|CREATE의 새 현재에서 교체된 옛 부품을 빼도록 판정.|B:904; M:296-298|
|`EGDESK_MEMBRAIN_RECENT_CONTEXT`|끔|계획 전이/부품 선택에 같은 대화의 앞선 사용자 말 추가(최대 3 × 500자).|B:904,918-924; M:306-307|
|`EGDESK_MEMBRAIN_COMPLETE_CHECK`|끔|완료 보고의 대상이 계획과 같은지 확인, 다르면 교체/보류.|B:904; M:239-249,308-309|
|`EGDESK_MEMBRAIN_PLAN_SUMMARY`|끔|계획 자체의 문장을 열린 계획 후보 요약에 제공.|B:904; M:148-151,310-311,416-421|
|`EGDESK_MEMBRAIN_PLAN_QUESTION`|끔|계획 질문을 ‘무엇에 관한 말인가’로 바꿔 변경도 판정.|B:904; M:310-311,328,421|
|`EGDESK_MEMBRAIN_PARTIAL_STEP`|끔|진행 일부와 전체 완료를 별도 선택지로 구별.|B:904; M:327,421; `H/egdesk-membrain-partial-step.test.mjs:36-67`|
|`EGDESK_MEMBRAIN_STRUCTURE_QUESTION`|끔|바뀌는 원래 부품·새 부품 및 가지 내 위치를 구별하는 구조 질문.|B:904; M:58-62,172-179,329-330|
|`EGDESK_MEMBRAIN_SUBJECT_DETAIL`|끔|CREATE가 대상 위치·상세 설명으로 같은 대상을 선택.|B:904; M:297; `H/egdesk-membrain-create.mjs:224-234`|
|`EGDESK_MEMBRAIN_FACT_TARGETS`|끔|FACTS 대상 보기에 이미 기록에 쓰인 대상·위치를 제공.|B:904; M:312-313|
|`EGDESK_MEMBRAIN_CHANGE_FACT`|끔|바뀐 값을 사실로 저장, 동일 구성의 새 현재 제안을 억제(후자는 REPLACE도 필요).|B:904; M:314-315,458|
|`EGDESK_MEMBRAIN_NEW_THING`|끔|FACTS에서 미등록 실재 대상과 그 사실을 같이 제안.|B:904; M:316-317|
|`EGDESK_MEMBRAIN_FACT_RECENT`|끔|FACTS의 지시어 판단에 같은 대화 앞선 최대 2개(마스킹·300자) 추가.|B:904; M:323-325,344-345|
|`EGDESK_MEMBRAIN_MULTI_THING`|끔|NEW_THING 아래 한 발언의 여러 대상+사실을 하나로 제안.|B:904; M:318-322|
|`EGDESK_MEMBRAIN_REMEMBER_PREV`|끔|‘그렇게 알아둬’의 근거로 직전 완료 답 사용(FACTS 또는 CREATE).|B:904,911-917; M:323-324|
|`EGDESK_MEMBRAIN_GUIDE`|끔|FACTS에서 사람이 남긴 지침을 해당 이름의 대상에 보존.|B:904; M:319-320|
|`EGDESK_MEMBRAIN_SPLIT`|끔|복합 발언을 문장 조각으로 나눠 각각 모델 판정.|B:904; M:25-26,332-335|
|`EGDESK_MEMBRAIN_SPLIT_BATCH`|끔|SPLIT의 첫 단계 질문을 한 요청에 모음.|B:904; M:334-335,358-359|
|`EGDESK_MEMBRAIN_RESEARCH`|끔|NEW_THING+FACTS에서 업무 조사·전해 들은 정보도 사실 판정 후보로.|B:904; M:321; `H/egdesk-membrain-facts.mjs:92-97`|
|`EGDESK_MEMBRAIN_AUTO`|끔|제안을 같은 검사·커밋 경로로 자동 반영하고 다음 발언 정정/취소 허용.|B:904; `H/egdesk-membrain-auto.mjs:3-8,40-48`|
|`EGDESK_MEMBRAIN_UNSURE`|끔|AUTO의 불확실 제안을 저장하지 않고 임시 보관/명시적 유지 허용.|B:904,1711; `H/egdesk-membrain-unsure.test.mjs:32-56`|
|`EGDESK_MEMBRAIN_FAIL_LINE`|끔|AUTO의 초안 실패에 짧은 실패 상세를 허용.|B:904,1712; `H/egdesk-membrain-fail-line.test.mjs:14-39`|
|`EGDESK_MEMBRAIN_CONFLICT`|끔|AUTO 경로에서 사실 관계 기록; 읽기 쪽에서는 대체된 사실 제외·상충 사실 동시 제시(읽기 게이트는 AUTO와 독립).|B:771,904,1677-1678; C:740-741,763-779; S:661-666|
|`EGDESK_MEMBRAIN_DREAM`|끔|완료된 허용 Codex 턴을 비공개로 추론; gate·근거 span·revision 검증 후 기록. ONTOLOGY와 별도로 서비스 개설 가능.|B:887-904; RT:7974-7981,10257-10261|
|`EGDESK_MEMBRAIN_DREAM_ASK_NEXT`|끔|DREAM에 더해 다음 적격 턴에서 미해결 확인 질문을 연결. B의 직접 리터럴이 아닌 런타임 위임.|RT:885,3338-3340,6499; B:896-901|

**턴 기억 설정과 위임 옵션.** `turnMemory.mode` 자체는 환경 토글이 아니라 저장 설정 `off / advisory / on`; advisory는 기록만, on에서 쓰기 판정 허용. 이 writer는 DM 위키 쓰기이며 MemBrain 운영 DB 직접 편집이 아니다(B:632-636; T:26-37; A:229-265). 아래 15개는 B의 주석 일부가 아니라 `turnMemoryFlagsFromEnv` 실코드 전수다.

|플래그|미설정 기본|역할|파일:줄|
|---|---|---|---|
|`EGDESK_TURN_MEMORY_ONE_PACKET`|끔|맥락 선별 패킷 안에 기억 페이지를 함께 전달.|T:9-16,39-41|
|`EGDESK_TURN_MEMORY_WRITE_TARGET`|`about`|`choice`는 비교용 다지선다 쓰기 대상 경로.|T:9-16,28,39-41|
|`EGDESK_TURN_MEMORY_CONFIRM`|끔|보류된 판독을 이후 대화로 확정/거절.|T:12-17; RT:8832-8834,9066-9095|
|`EGDESK_TURN_MEMORY_PRUNE_HELD`|끔|이미 보유한 기록을 선별에서 다시 묻지 않음.|T:17,42-43|
|`EGDESK_TURN_MEMORY_KEEP_LATE`|끔|맥락 예산 초과 뒤 끝난 같은 턴의 판정을 후단에서 사용; 최초 엔진 입력에는 미포함.|T:18,55-56|
|`EGDESK_TURN_MEMORY_SPEECH_DESIGN`|axes|발화 판정 문항 설계 `split`, `hybrid`, `hybrid-ask` 비교.|T:18,57-58|
|`EGDESK_TURN_MEMORY_SPLIT_WORDING`|추가 버전 없음|분리 발화 문항 표현을 v2 또는 v4로 변경.|T:19,57-59|
|`EGDESK_TURN_MEMORY_PREVIOUS_REPLY`|끔|전송 허용된 직전 assistant 답을 triage/선별에 사용.|T:19,60-61|
|`EGDESK_TURN_MEMORY_SELECTION_HELD`|끔|선별 단계가 전문 전달한 항목을 기억 루프의 보유 자료로 처리.|T:19,44-45|
|`EGDESK_TURN_MEMORY_ENGINE_CONTEXT`|끔|`split`은 한도 초과 입력 분할, `mark`는 부분 열람으로 표시.|T:20,52-54|
|`EGDESK_TURN_MEMORY_ENGINE_CHARS`|추가 글자 상한 없음|위 모드에 보조 문자 수 상한.|T:20; `H/egdesk-engine-context.mjs:18-31`|
|`EGDESK_TURN_MEMORY_ENGINE_BYTES`|위 모드일 때 4000B|개별 엔진 입력 묶음에 UTF-8 바이트 상한.|T:20; `H/egdesk-engine-context.mjs:12-21,27-31`|
|`EGDESK_TURN_MEMORY_CONFIRM_WORDING`|v1|대화 확정 문항 v2/v3 비교.|T:21,46-47|
|`EGDESK_TURN_MEMORY_PREFETCH`|끔|`files`면 작업 폴더 파일을 보기로 제공하고 모델 선택 뒤 읽음.|T:22,48-49|
|`EGDESK_TURN_MEMORY_WRITE_FIRST`|끔|답 전에 쓰기 판정을 끝내고 확정 상태를 엔진에 전달.|T:23,50-51|

**직접 연동되는 인접 기능.** 아래는 다른 이름을 쓰지만 기억의 출처·표시·Board 동의·판정·코드 지도에 영향을 주는 스위치다. 단순 카메라·도크·색상·앱 포트·키 파일 경로는 온톨로지 기능 스위치로 세지 않았다.

|플래그|미설정 기본|역할|파일:줄|
|---|---|---|---|
|`EGDESK_MEMORY_SHOW_BY_TALK`|끔|DM에서 기억을 보여 달라는 판정 후 해당 개념에 포커스. 새 기록 없음.|B:971-975; `H/egdesk-memory-show-talk.mjs:3-9`|
|`EGDESK_MEMORY_FLOW_BY_TALK`|끔|결정 모델이 고른 개념의 시간대별 스냅샷·사실·출처로 흐름을 구성.|B:976-978; `H/egdesk-memory-flow-talk.mjs:7-29,39-49`|
|`EGDESK_MEMORY_QUIET`|끔|기억 표면을 조용히 표시하며 해당 분기에서 Dream 질문 목록 숨김. 기록 삭제 아님.|B:903-904,1718|
|`EGDESK_MEMORY_USED_MARK`|끔|기억을 받은 최신 Agent DM 답 표시.|B:1702-1703|
|`EGDESK_MEMORY_USED_FACTS`|끔|결정 모델 사용 가능할 때 사용 사실 수/지도 연결; 화면 표시에는 MARK도 필요.|B:1704-1705|
|`EGDESK_MEMORY_SOURCE_LINK`|끔|출처 행이 정확히 한 답에 전달됐으면 그 답으로 연결.|B:1000-1003,1708-1709|
|`EGDESK_RECEIPT_VALUE`|끔|MemBrain 기록 영수증에 닫힌 값/짧은 제목을 표시.|B:904,1706-1707|
|`EGDESK_TALK_RESULTS_TO_ENGINE`|끔|이 대화에서 사람에게 보인 완료 결과·MemBrain 기록 시각을 엔진 입력에 추가.|B:669-670,952-957,1694-1695|
|`EGDESK_WORKING_MEMORY`|끔|`advisory/on`에서 도구 결과의 작업 기억 처리. 영속 온톨로지 아님.|B:745-746; `H/egdesk-upper-bundle.mjs:40`|
|`EGDESK_CONTEXT_RELEVANCE`|끔|`action` 또는 `action+status`용 선별 문항 집합 사용.|B:722-723|
|`EGDESK_BOARD_DRAW`|끔|캔버스의 Board 영역과 그 안의 하위 Board를 그린다.|B:1665-1666; P:90-91|
|`EGDESK_BOARD_AGENTS`|끔|장소에 Agent 배치·범위 설정.|B:1667-1668; P:90-91|
|`EGDESK_BOARD_THREAD_BIND`|끔|그룹 대화의 Board ID 저장·이번 장소 사용, DM은 예외.|B:1726-1727; P:93|
|`EGDESK_BOARD_BIND_BY_TALK`|끔|위 바인딩도 켜져 있고 결정 사용 가능할 때 대화로 장소 변경.|B:942,1681-1682|
|`EGDESK_BOARD_MEMBERSHIP_BY_TALK`|끔|DM의 말로 카드의 Board 소속 변경.|B:1683-1684|
|`EGDESK_BOARD_OPEN_BY_TALK`|끔|결정 모델 사용 시 대화에서 저장한 Board 열기/전환.|B:968-970,1687-1688|
|`EGDESK_BOARD_CONSENT`|끔|Board별 판정·멤버 발언 이용 동의. 장소 권한이나 타 DM 자료 위임 아님.|B:1738-1740; P:94-96|
|`EGDESK_BOARD_TOPIC`|끔|BOARD_CONSENT 아래 Board 주제 저장과 재사용을 별개 선택으로 허용.|B:1739-1740; `H/egdesk-board-topic.test.mjs:160-178`|
|`EGDESK_BOARD_TOPIC_CLAUDE`|끔|Claude Board 주제 기록의 수신자/결정 키 지문 바인딩.|B:384-385|
|`EGDESK_PERF_BOARD_SCALE`|끔|장소 관측 복구/동기화를 색인·배치화, 토픽 판정 규칙은 아님.|B:1010-1019,1796-1797; `H/egdesk-place-topics-graph.mjs:11-29,63-78`|
|`EGDESK_REMEMBER_ENGINE`|끔|다음 새 대화의 엔진 선택 기억 capability이지 MemBrain 엔진 쓰기 허용이 아님.|B:1653,932-935; `H/egdesk-real-engine-check.mjs:179`|
|`EGDESK_DECISION_PROVIDER`|openai(자동/명시 설정 없을 때)|판정 제공자 선택. 구독 답변/생성 엔진과 별개.|B:318-323; DM:321-325|
|`EGDESK_DECISION_PROVIDER_AUTO`|끔|명시 제공자 없으면 저장된 Gemini 키 유무로 선택.|B:318-323; DM:323|
|`EGDESK_DECISION_FALLBACK`|끔|해당 키·정책이 있으면 실패한 판정은 다른 제공자에 한 번. Dream gate는 이 우회를 쓰지 않음.|B:342-351,889-893; DM:321-322|
|`EGDESK_DECISION_PROVIDER_UI`|끔|제공자 상태·키 처리 화면. 전송 권한 발급과 다름.|B:323; DM:325|
|`EGDESK_DECISION_WARMUP`|끔|판정 클라이언트 유휴 예열, 후보/권한 선택 아님.|B:335-342,720-721|
|`EGDESK_DECISION_CALL_LOG`|끔|판정 호출 종류/시간/토큰/결과의 닫힌 진단 행.|B:356-357|
|`EGDESK_SCREEN_MAP`|끔|화면 요약 및 저장소 메타데이터 읽기, 온톨로지 DB 설명 포함 가능.|B:714-719,1524,1621-1622|
|`EGDESK_SCREEN_CONTEXT`|끔|SCREEN_MAP과 함께 질문에 필요한 화면→코드→데이터 부분을 모델이 선별; C0~C3 완성과 다름.|B:714-719|
|`EGDESK_SCREEN_TWO_STEP`|끔|화면 맥락을 두 단계로 고르는 하위 옵션.|B:716|
|`EGDESK_SCREEN_CODE_AREA`|끔|화면 맥락에서 코드 영역 선택 하위 옵션.|B:716-717|
|`EGDESK_UPPER`|끔|앞서 설명한 `위` 묶음 기본값 보충. 기억 소유/외부 동의를 새로 부여하지 않음.|`H/egdesk-upper-bundle.mjs:1-7,14-23`|
|`EGDESK_BROWSER_PROCEDURES`|끔|브라우저 행동 저널과 절차 서비스 연결.|B:479-493; V:390|
|`EGDESK_PROCEDURE_BY_TALK`|끔|BROWSER_PROCEDURES 아래 대화로 절차 정정.|B:493-495|
|`EGDESK_PROGRESSIVE_DISCLOSURE`|**켬**|온톨로지 지도 등 고급 화면의 진입 노출 시점을 제어; 백엔드 읽기/쓰기 권한 아님.|B:1761-1762|

`EGDESK_ONTOLOGY_ACL_FILE`은 사용자가 켜는 기능이 아니라 Windows에서 브리지가 임시 파일 ACL 설정 프로세스에 넘기는 경로다(`H/egdesk-ontology-http.mjs:151-153`). `EGDESK_SCREEN_MAP_FILE`, `EGDESK_CONTEXT_ROOTS`도 경로 설정이다(B:414,714-716). `EGDESK_TURN_MEMORY_FAST_ANSWER`는 위 미병합 가지에만 확인한 옵션으로 main 표에서 제외했다(T:9-23; `7718d634:H/egdesk-memory-fast-answer.mjs:5-13`).

## 롤아웃 전에 확인할 경계와 제외 사항

- DM의 ‘기억 보기/흐름’은 일반 후보 경로(B:773-774)와 달리 그래프 전체 판독을 넘기고, 창의 모든 Agent 기록을 보는 개념 목록을 참조한다(B:971-978; `H/egdesk-memory-show-talk.mjs:20-45`; `H/egdesk-memory-flow-talk.mjs:7-29,34-48`). **창을 열 권한과 DM 판정 제공자에게 이름을 전송할 권한은 별개**다. 두 플래그의 기본 전환 전에 run binding 기준 투영·철회 시험을 요구한다. 운영 데이터 유출을 관측했다는 뜻은 아니다. 그래프의 사실 원문까지 결정 모델에 보내는 것으로도 오독하지 말 것(이 경로의 모델 입력은 메시지와 개념 이름).
- 확인 없는 기본 확대 금지: 결정 모델이 보내는 범위, 외부 제공자·조직별 정책, 토큰 비용·텍스트 한도, 일반 DM 시간 검색, 온톨로지/Agent 명칭과 R1 적용 대상은 독립 결정(DM:185-197; W:144-151,697-702; K:2112-2116,2120-2134). 문서상 미체크인 브라우저 절차 기억(V:390)은 저널/정정 배선(B:479-495)이 있어 완전 미구현으로 분류하지 않았다. 전체 제품 수용은 이번 정적 조사 범위 밖이다.
- 이번 결과는 **소스와 Git 계보의 읽기 전용 조사**다. 사용자 프로필/DB·운영 환경 변수·포트·엔진 대화·화면은 보지 않았고 앱·시뮬레이션·라이브/단위 시험을 실행하지 않았다. 사용자의 실제 누락률·제공자 정확도·권한별 실제 실창 동작, W0/C0~C3 전체 수용 충족, 과거 21턴 후보 0 원인, 제목 키워드가 다른 모든 미병합 작업까지는 확인하지 못했다(DM:79-84,137,200-205; W:126-133,225-239; xEa:33-37). 서술된 실패 사례는 정적 경로로 도출한 인수 fixture 제안/과거 기록으로, 오늘 재현했다고 보고하지 않는다.

검산: 브리지+턴 기억 wiring의 핵심 접두사 고유 리터럴 66개가 각각 표에 있고, 시드 범위·Dream 후속 질문 및 인접 기능을 합친 표는 중복 없는 97행이다. 우선순위 작업은 10개다. 환경 설정값·경로 변수는 기능 수에 넣지 않았다.
