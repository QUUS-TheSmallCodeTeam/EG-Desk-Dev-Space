> **Status: Historical archive.** See [docs/README.md](./README.md) for current architecture.

# 라운드 l 플래그 표

라운드 l(2026-12-01)에서 새로 생긴 환경 플래그다. 기준은 코드의 'round l' 주석과 `helper/egdesk-real-engine-check.mjs`의 '재현 안 함' 목록이다. 모두 기본값이 꺼짐이고, 꺼짐이면 동작·화면·저장 파일이 이전과 같다. 저장 파일 버전(Desk 4, ontology 1, chat 5)은 그대로다.

'실창 확인' 칸은 Main이 격리 실창(사용자 프로필·데이터 복사본, 결정 모델 Gemini, Claude 엔진, 최종 빌드 622c722e 기준, 2026-12-01 04:05 KST 정리)에서 확인한 결과다. 값은 세 가지다.

- OK: 실창에서 해당 흐름이 동작하는 것을 확인했다.
- 실측만: 문장 시험(실측)은 했으나 실창에서는 확인하지 못했다.
- 끄고 둠: 실창에서 이득이 없거나 오히려 나빠졌거나 확인할 수 없어 꺼 두기를 권한다.

'사용자 기본 설정 권장' 칸은 실창 확인이 OK인 플래그는 켬, 나머지는 끔이다. 켬 권장이어도 의존 플래그가 먼저 켜져 있어야 한다. 이 권장은 사용자 승인 전이며, 화면 문구도 승인 전이다([새 문구](./ROUND_L_NEW_TEXTS.md)).

| 플래그 | 기본값 | 하는 일 | 의존 플래그 | 레인 | 실창 확인 | 사용자 기본 설정 권장 |
|---|---|---|---|---|---|---|
| `EGDESK_ONTOLOGY_SEED_SCOPE` | 꺼짐(값 `system`일 때만 켜짐, 그 밖의 값은 전체 씨앗) | 프로필이 온톨로지를 처음 가져올 때 시스템 설명층만 들이고 업무 대상(회사 서버 같은 스냅숏)은 뺀다. 브리지 시작 때만 읽는다. | 없음 | L100 | 끄고 둠: 새 DB에만 의미가 있다 | 끔 |
| `EGDESK_MEMBRAIN_CREATE` | 꺼짐 | 대화에서 말한 대상의 지금 상태나 계획을 온톨로지에 새로 만들자고 확인 줄로 묻는다. 대상과 스냅숏을 한 번에 쓴다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L101, L114 | OK: E1~E4 4/4, 빈 온톨로지(시스템 씨앗)에서 '회사 서버' 현재·계획 만들기, 가드 문장 4개에서 제안 0 | 켬 |
| `EGDESK_MEMBRAIN_PLAN_TIME` | 꺼짐 | 결정 모델이 계획의 시점 표현과 기준을 고르고, 보낸 시각 기준일 때만 코드가 Asia/Seoul 기간을 계산해 계획과 함께 기록한다. 계획 변경의 새 시점도 반영한다. | `EGDESK_MEMBRAIN_CREATE` | L112, L117 | OK: 확인 줄 '(2027년)', 계획 시점 2027-01-01 ~ 2027-12-31 | 켬 |
| `EGDESK_MEMBRAIN_PAST` | 꺼짐 | 실제 대상의 지난 상태를 만들고 지금 기록이 거기서 이어지게 연결한다. | `EGDESK_MEMBRAIN_CREATE` | L117 | OK: "작년까지는 회사 서버를 NAS 하나로 버텼어." → '(2025년)' 과거 스냅숏, 현재 기록이 이어짐 | 켬 |
| `EGDESK_MEMBRAIN_FACTS` | 꺼짐 | 목록에 있는 대상에 대한 구체적 사실 한 줄을 사실 메모(`type: fact` 개념)로 붙이자고 묻는다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L114 | OK: "맥북은 2021년에 샀어." → '맥북 · 사실' 노드 | 켬 |
| `EGDESK_MEMBRAIN_FACT_TARGETS` | 꺼짐 | 사실의 대상 후보를 사람의 기록(스냅숏)에 쓰인 개념으로 좁히고, 후보마다 어느 구성에 있는지 한 줄을 붙인다. 씨앗의 일반 개념은 후보에서 뺀다. '우리 것이 아님' 선택지는 항상 두고 그렇게 설명하며, 이미 정해진 견적·가격 같은 값도 사실로 본다(L139). kind 질문은 그대로. | `EGDESK_MEMBRAIN_FACTS` | L138, L139, L157 | 실측만: 사실 6문장 83%(기본 67%), F1(맥북 2021년)을 놓침. L157: 켜면 대상 질문에 "값이 속한 가장 구체적인 부품을 고른다" 문장도 붙는다(CHANGE_FACT 없이도, 'changed' kind는 없음). 실측은 Main이 채움. 실창 미확인 | 끔 |
| `EGDESK_MEMBRAIN_RECENT_CONTEXT` | 꺼짐 | 계획 변경 판단(어느 계획, 무슨 일, 어느 부분)이 같은 대화의 앞선 사람 메시지(최대 3개, 각 500자)를 맥락으로만 본다. 근거로는 쓰지 않게 지시한다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L129 | 끄고 둠: 라이브 8문장에서는 좋아졌으나 실창에서 '고민 중' 앞 메시지가 S2 변경을 불확실(0.56)하게 만들었다 | 끔 |
| `EGDESK_MEMBRAIN_COMPLETE_CHECK` | 꺼짐 | 완료 보고가 계획 자신의 부분을 말하는지 먼저 묻고, 다른 대상이면 어느 부분이 무엇으로 바뀌었는지 함께 '계획과 다른 대상으로 바뀐 채 완료'로 기록하자고 묻는다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L129 | 끄고 둠: 실창에서 이 확인에 도달하지 않았다 | 끔 |
| `EGDESK_MEMBRAIN_PLAN_SUMMARY` | 꺼짐 | 열린 계획의 요약에 계획 노드 자신의 문장(최대 200자)도 붙여 결정 모델에 보인다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L130 | 끄고 둠: rich-q에서 같은 대상의 완료를 놓쳤다(0.73) | 끔 |
| `EGDESK_MEMBRAIN_PLAN_QUESTION` | 꺼짐 | 계획 질문을 '메시지가 어느 계획에 관한 것인가'로 묻고(계획 변경도 해당), '해당 없음' 선택지도 같은 뜻으로 맞춘다. 영어 지시문은 결정 모델에만 간다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L134 | OK: S2 변경 제안(서버 랙 → NAS), 되돌리기 해시 동일, S3 완료, 잘못된 완료 제안이 사라짐 | 켬 |
| `EGDESK_ONTOLOGY_AGENT_SCOPE` | 꺼짐 | 공통 개념층과 Agent 전용 기록을 나눈다. 읽기는 공통층과 그 턴의 Agent 기록만, MemBrain 쓰기는 그 Agent 전용으로, '공통으로 올리기'로 올린다. | `EGDESK_MEMBRAIN_ONTOLOGY`(쓰기 쪽) | L104 | OK: Board에서 @Agent 단독 지목한 취소·변경이 'Codebase Explorer 전용'으로 기록, 공통 계획은 그대로 | 켬 |
| `EGDESK_PLACE_TOPICS_GRAPH` | 꺼짐 | Board 주제를 `board:<id>` 장소 노드와 `discussed_at` 관측 연결로 온톨로지 그래프에도 쓴다. Board 이름 바꿈·휴지통·복원에 맞춰 정리한다. Board 멤버의 기록은 멤버 방 제목이 없으면 묶인 Board 이름(예: A사)을 쓴다. | `EGDESK_PLACE_TOPICS` | L103 | OK: Board 대화마다 논의 관측이 생기고 창에 '논의된 장소 A사 · 18회' | 켬 |
| `EGDESK_ONTOLOGY_WINDOW_LOG` | 꺼짐 | 온톨로지 창에 MemBrain 기록 목록, 가장 최근 변경 되돌리기, 새로 만든 노드 표시, 논의된 장소, 계획 시점·사실·범위 보기를 그린다. 연속 관측은 한 줄('N건')로 접고, 출처는 방 이름, 메시지 조각, '출처 기록 없음' 순으로 보이며, 과거를 만든 기록은 '새로 만듦 · 과거'로 적는다. 기록 패널은 미니맵 위에 배경을 두고, Agent 전용 목록은 Agent 이름을 한 번만 적는다(L132, 창 다듬기). | 온톨로지 창, 기록이 생기려면 MemBrain 쓰기 플래그 | L109, L118, L132 | OK: 기록 패널·묶음·되돌리기 버튼·새로 표식·계획 시점·범위 버튼 | 켬 |
| `EGDESK_CLAUDE_BOARD_PEERS` | 꺼짐 | Claude Board 멤버가 지목한 순서로 답하고 앞 멤버의 공개 답을 한 덩이 인용으로 받는다. 늦게 시작하는 멤버는 방 화면에 접수 안내가 갱신되어 나온다. | `EGDESK_CLAUDE_BOARD` | L111, L124 | OK: 차례 순서, 앞선 답 인용, 둘째 답 화면 표시(L124) | 켬 |
| `EGDESK_DECISION_FALLBACK` | 꺼짐 | 결정 모델 주 제공자(Gemini)가 한도·연결·시간 초과·키 오류로 실패하면 같은 질문을 다른 제공자(OpenAI, 키가 저장된 때만)에 한 번 더 묻는다. 대체 답은 그 제공자 자신의 기준값으로 판단한다. 대체 중에는 MemBrain 제안을 쉬고, 주 제공자가 다시 답할 때까지 '지금 대체 중'을 유지한다(L135). | 두 제공자 키 | L102, L135 | OK: Gemini 키를 일부러 틀리게 해 턴 결정 4개가 OpenAI 응답, MemBrain 쉼 | 켬 |
| `EGDESK_DECISION_PROVIDER_AUTO` | 꺼짐 | `EGDESK_DECISION_PROVIDER`가 없을 때 Gemini 키가 있으면 Gemini, 없으면 OpenAI로 정한다. 명시한 `EGDESK_DECISION_PROVIDER`가 늘 이긴다. | 없음 | L110 | 끄고 둠: 필요 없다(제공자를 명시함) | 끔 |
| `EGDESK_DECISION_PROVIDER_UI` | 꺼짐 | 설정 화면에 결정 모델 제공자 상태 줄과 제공자별 키 저장·지우기를 보인다. 키 파일의 키가 있으면 그 키가 이기고 덮어쓰지 않는다. 주 제공자 이름을 패널 제목과 선택 패널에 쓴다(L133). | 없음 | L121, L133 | OK: '결정 모델 · Gemini', 상태 줄 | 켬 |
| `EGDESK_BOARD_TOPIC` | 꺼짐 | Board 동의 메뉴에 '주제 기억 저장'과 '저장한 주제 기억 재사용' 두 선택지를 더한다. (Board, 방, 스레드, Agent)별로 저장·재사용하며 Codex 멤버만 해당한다. Agent를 명단에서 빼거나 방을 다른 Board로 옮기면 저장본이 함께 간다. | `EGDESK_BOARD_CONSENT` | L126 | 끄고 둠: 시험만 했다 | 끔 |
| `EGDESK_BOARD_TOPIC_CLAUDE` | 꺼짐 | Claude Board 멤버도 Codex 멤버와 같은 규칙으로 주제 기억을 저장·재사용한다(허락 항목은 같음, 새 문구 없음). Claude 답은 phase 없는 한 건짜리 최종 답으로 쌍 검증한다. 결정 모델 recipient는 Claude 계정이 있으면 같은 Decisions 키 지문. | `EGDESK_BOARD_TOPIC`, `EGDESK_BOARD_CONSENT` | L168 | 끄고 둠: 시험만 했다 | 끔 |
| `EGDESK_BOARD_CHAT_RESTORE` | 꺼짐 | 다시 시작한 뒤 Board 안의 채팅 카드가 저장된 같은 대화로 다시 열린다. 저장된 대화가 없거나 다른 채팅 카드가 열려 있으면 이전 확인 카드가 그대로 남는다. 화면만 바뀐다. | 없음 | L127 | OK: 재시작 뒤 Board 안 채팅 카드가 같은 대화로 복원 | 켬 |
| `EGDESK_CLAUDE_STABLE_RESUME` | 꺼짐(개발자 플래그) | 살아 있는 일반 Claude 프로세스가, 같은 내용인데 새로 만든 도구 배열 때문에 끝나지 않게 한다. 도구 등을 참조가 아닌 내용으로 비교한다. 일회성 대화의 프로세스 종료는 종류와 이유를 남긴다(L131). | 없음 | L131, L137 | OK(약한 근거): 켠 뒤 resume_flags 재시작 0회 | 켬 |

플래그 수: 20개(L125 문서의 13개 + 그 뒤 레인이 더한 7개: `EGDESK_MEMBRAIN_RECENT_CONTEXT`, `EGDESK_MEMBRAIN_COMPLETE_CHECK`, `EGDESK_MEMBRAIN_PLAN_SUMMARY`, `EGDESK_MEMBRAIN_PLAN_QUESTION`, `EGDESK_BOARD_TOPIC`, `EGDESK_BOARD_CHAT_RESTORE`, `EGDESK_CLAUDE_STABLE_RESUME`). 이전 판은 표에 13개가 있는데 '12개'로 적었다. 이번에 바로잡았다.

- 켬 권장 18개: `EGDESK_MEMBRAIN_CREATE`, `EGDESK_MEMBRAIN_PLAN_TIME`, `EGDESK_MEMBRAIN_PAST`, `EGDESK_MEMBRAIN_FACTS`, `EGDESK_MEMBRAIN_PLAN_QUESTION`, `EGDESK_MEMBRAIN_STRUCTURE_QUESTION`, `EGDESK_MEMBRAIN_REPLACE`, `EGDESK_MEMBRAIN_SUBJECT_DETAIL`, `EGDESK_MEMBRAIN_PARTIAL_STEP`, `EGDESK_ONTOLOGY_SNAPSHOT_PARTS`, `EGDESK_ONTOLOGY_AGENT_SCOPE`, `EGDESK_PLACE_TOPICS_GRAPH`, `EGDESK_ONTOLOGY_WINDOW_LOG`, `EGDESK_CLAUDE_BOARD_PEERS`, `EGDESK_DECISION_FALLBACK`, `EGDESK_DECISION_PROVIDER_UI`, `EGDESK_BOARD_CHAT_RESTORE`, `EGDESK_CLAUDE_STABLE_RESUME`.
- 끔 권장 9개: `EGDESK_ONTOLOGY_SEED_SCOPE`(새 DB에만 의미), `EGDESK_MEMBRAIN_FACT_TARGETS`, `EGDESK_MEMBRAIN_RECENT_CONTEXT`, `EGDESK_MEMBRAIN_COMPLETE_CHECK`, `EGDESK_MEMBRAIN_PLAN_SUMMARY`, `EGDESK_MEMBRAIN_CHANGE_FACT`, `EGDESK_DECISION_PROVIDER_AUTO`, `EGDESK_BOARD_TOPIC`, `EGDESK_CLAUDE_READER`(개발자).

### 뒤에 더한 플래그(Main, 12-01 05:10, 격리 창·Gemini)
| 플래그 | 하는 일 | 레인 | 확인 | 권장 |
|---|---|---|---|---|
| `EGDESK_MEMBRAIN_STRUCTURE_QUESTION` | 계획 변경의 '어느 부분이 무엇으로' 질문에 "X 말고 Y"의 뜻과 자리 설명, 가지 단위 선택지와 가지 안 두 번째 질문 | L142, L144 | OK: 업무 씨앗 S2 구조 '(서버랙 → 새 개념)', S4 취소, S3 완료 통과. 실측 part 0.58 → 0.77 | 켬 |
| `EGDESK_ONTOLOGY_SNAPSHOT_PARTS` | 스냅숏 문서가 답 맥락에 붙을 때 그 스냅숏의 구성 줄을 덧붙임 | L145 | OK: 업무 씨앗 S6 답에 과거 구성 'MacBook (macOS)'이 나옴(끄면 '구성이 적혀 있지 않다') | 켬 |
| `EGDESK_MEMBRAIN_REPLACE` | 지금 상태를 새로 기록할 때 '대신 바꾼' 옛 구성을 이어받지 않음 | L141, L146 | OK(05:00 실창): "우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가." → 확인 줄 '(MacBook → 새 개념) 그 아래 구성도 함께 뺍니다', 새 현재 [컴퓨터, NAS]. "UPS를 하나 달았어"는 빠짐 없이 [컴퓨터, NAS, UPS]. 실측 R1·R2 100% | 켬 |
| `EGDESK_MEMBRAIN_SUBJECT_DETAIL` | 만들기 대상 질문을 '메시지가 대상 이름을 그대로 말하면 그 대상, 구성이 바뀌어도 같은 대상'으로 정의하고 대상 설명에 열린 계획을 붙임 | L143, L147 | OK: 실측 C1~C5 80% → 100%, 실창 문장 RW1 0/2 → 2/2(대상 '회사 서버' 0.71 → 기준 넘음). 위 REPLACE 실창 확인이 이 플래그와 함께 한 것 | 켬 |
| `EGDESK_MEMBRAIN_PARTIAL_STEP` | 계획 전이 종류에 '계획의 일부만 이뤘다'를 더하고 완료는 '계획 전체가 이루어졌다'로 짝을 맞춤. 일부만이면 완료 제안 없이 사실·만들기 판정으로 넘어감 | L148 | OK(05:08 실창): "우리 회사 서버 메모리를 64GB로 늘렸어." → 완료 칩 없음(전에는 '"회사 서버 · 미래"를 현재 상태로 올릴까요?'), 대신 지금 상태 새 기록 제안(확인하면 새 현재 기록 본문에 '메모리(RAM): 64GB로 증설됨', 옛 현재는 과거로, 계획은 그대로). 업무 씨앗 S2·S4·S3·S6 통과(완료 문장 S3 그대로 완료). 실측 P1~P3 33% → 100%, 라이브 8문장 100% 그대로, 씨앗 91% 그대로 | 켬 |
| `EGDESK_MEMBRAIN_CHANGE_FACT` | 사실 판정 kind에 '목록의 것(또는 부품)의 수치·설정값이 새 값으로 바뀜'을 더하고(갈아 끼우기·더하기·빼기는 제외), 켜면 사실 대상 후보를 사람 기록에 쓰인 것으로 좁힘. 만들기는 구성이 같으면(빠짐 없음, 더해짐 없음) 제안하지 않음 | L149, L151, L152, L153 | 실측(Gemini): 업무 씨앗 M1~M6 67% → 100%, 대화 그래프 M7·F1~F6 71% → 100%. 실창(05:30~05:49): 업무 씨앗에서 "메모리 64GB로 늘렸어" → '"RAM"에 이 사실을 붙여 기록할까요?', NAS·UPS 구성 교체 정상, S2·S4·S3·S6 통과. 그러나 빈 온톨로지 E3 "사무실 서버 말인데, 메모리 늘렸어."는 아무 제안 없음('더해지는 것 없음' 0.88). 끄면 만들기 경로가 새 현재 기록 본문에 값을 남긴다(예: '메모리(RAM): 64GB로 증설됨', 옛 현재는 과거로). 시점 기록이 더 맞아 끔 | 끔 |

## 플래그 없이 바뀐 것과 기존 플래그를 넓힌 것

- 대화 맥락(L128, 플래그 없음): MemBrain의 대상·대상 후보 판단이 같은 대화에서 사람이 앞서 한 메시지를 맥락으로만 본다. 근거로 쓰지 않는다.
- 전이 맥락·완료 확인(L129)은 `EGDESK_MEMBRAIN_RECENT_CONTEXT`와 `EGDESK_MEMBRAIN_COMPLETE_CHECK`로 갈라 표에 올렸다. 계획 요약(L130)은 `EGDESK_MEMBRAIN_PLAN_SUMMARY`다.
- 일회성 2차(L131): 불러온 일회성 Claude 대화가 도구 배열을 다시 만드는 이어하기에도 끝나지 않고, 프로세스 종료를 종류와 이유와 함께 남긴다. 기존 `EGDESK_CLAUDE_FORK_EPHEMERAL` 뒤에 있다.
- 대체 상태·출처(L135): 대체 상태가 주 제공자 응답 전까지 유지되고, Board 멤버 방 이름이 방 제목에서 온다. `EGDESK_DECISION_FALLBACK` 뒤에 있다.
- 실창에서 고친 것(Main, 플래그 뒤): Board 멤버의 MemBrain 기록은 멤버 방·방 제목이 없으면 묶인 Board 이름('A사')을 쓴다. 온톨로지 창의 Agent 전용 기록 목록은 미니맵 위에 배경을 두고 Agent 이름을 줄마다 한 번만 쓴다. 창 기록은 MemBrain이 만든 과거 상태를 '새로 만듦 · 과거'로 쓴다. 한국어 조사: 대상 이름 끝소리에 따라 은/는을 고른다(숫자·라틴 끝은 '은(는)').
- 개발 도구(플래그 없음, 앱이 쓰지 않음): L105 씨앗 내보내기·구조/의미 비교(`scripts/egdesk-ontology-seed-export.mjs`, `scripts/egdesk-ontology-compare-cli.mjs`), L107·L130·L134·L138 결정 모델 비교 틀(`scripts/egdesk-decision-compare.mjs`, 합성 문장 시나리오와 `--live`, `--recent`, `--combos`, `--live-facts`), L122 md → 살아 있는 DB 가져오기(`scripts/egdesk-ontology-seed-import.mjs`).

### 라운드 k 플래그와 기존 플래그의 실창 확인

라운드 k 이전 플래그의 이번 실창 확인 결과와 사용자 기본 설정 권장이다(권장은 사용자 승인 전).

| 플래그 | 실창 확인 | 사용자 기본 설정 권장 |
|---|---|---|
| `EGDESK_CLAUDE_PLAIN_DRAFT_CHECK=codex` | OK | 켬 |
| `EGDESK_REMEMBER_ENGINE` | OK | 켬 |
| `EGDESK_BOARD_THREAD_BIND` | OK | 켬 |
| `EGDESK_BOARD_CONSENT` (L106: 멤버 턴의 엔진 대화를 (방, Agent) 단위로 묶고 허락 기능 `pastSpeech`를 켤 수 있음) | OK | 켬 |
| `EGDESK_CLAUDE_FORK_EPHEMERAL` (L108, L131 뒤 3턴) | OK | 켬 |
| `EGDESK_CLAUDE_BOARD` (멤버 둘 지목) | OK | 켬 |
| `EGDESK_CLAUDE_AGENT_DM` | OK | 켬 |
| `EGDESK_CLAUDE_PUBLISH` (5f4ff08f) | 도구 열림과 브리핑 요청 흐름만 OK, 게시 자체는 자료가 없어 미발생 | 켬 |
| `EGDESK_CLAUDE_BROWSER_MIXED` | 끄고 둠: Claude Reader 용량 근거가 없어(`ENGINE_CAPACITY_UNKNOWN`) 확인할 수 없었다 | 끔 |
| `EGDESK_CLAUDE_PRIVATE_FORK` | 끄고 둠: 내부 턴을 직접 확인하지 못했다 | 끔 |
| `EGDESK_DECISION_OPENAI_TABLE` (L156, 값 `gemini`일 때만 켜짐) | OpenAI 기준값 표를 Gemini 표(margin 포함)로 쓴다. 실측(Main): OpenAI 표 답한 비율 29%(15/52), Gemini 표 42%(22/53), 틀린 답 둘 다 0. 실창 미확인 | 끔(사용자 결정) |

## 의존 관계 요약

- 온톨로지 쓰기 줄: `EGDESK_MEMBRAIN_ONTOLOGY` → `EGDESK_MEMBRAIN_CREATE` → (`EGDESK_MEMBRAIN_PLAN_TIME`, `EGDESK_MEMBRAIN_PAST`). `EGDESK_MEMBRAIN_FACTS`와 `EGDESK_ONTOLOGY_AGENT_SCOPE`는 `EGDESK_MEMBRAIN_ONTOLOGY` 위에 얹히고, `EGDESK_MEMBRAIN_FACT_TARGETS`는 `EGDESK_MEMBRAIN_FACTS` 위에 얹힌다.
- 계획 변경 판단 줄: `EGDESK_MEMBRAIN_ONTOLOGY` 위에 `EGDESK_MEMBRAIN_PLAN_QUESTION`, `EGDESK_MEMBRAIN_RECENT_CONTEXT`, `EGDESK_MEMBRAIN_COMPLETE_CHECK`, `EGDESK_MEMBRAIN_PLAN_SUMMARY`가 각각 독립으로 얹힌다.
- Board 줄: `EGDESK_PLACE_TOPICS` → `EGDESK_PLACE_TOPICS_GRAPH`. `EGDESK_CLAUDE_BOARD` → `EGDESK_CLAUDE_BOARD_PEERS`. `EGDESK_BOARD_CONSENT` → `EGDESK_BOARD_TOPIC`. `EGDESK_BOARD_CHAT_RESTORE`는 독립이다.
- 결정 모델 줄: `EGDESK_DECISION_PROVIDER`(명시)가 `EGDESK_DECISION_PROVIDER_AUTO`보다 앞선다. `EGDESK_DECISION_FALLBACK`과 `EGDESK_DECISION_PROVIDER_UI`는 서로 독립이다.

## 재현 안 함 목록

위 20개는 모두 `helper/egdesk-real-engine-check.mjs`의 '재현 안 함' 목록(`BRIDGE_COMPOSITION`의 flags)에 올라 있다(해당 검사 스크립트는 이 기능을 쓰지 않거나 브리지 작업 안에서만 돈다). 코드에서 한 개씩 세어 확인했고, 빠진 것은 없다.

## 켜는 순서 제안(실창 확인용)

1. `EGDESK_DECISION_PROVIDER_UI`(결정 모델 설정, 다른 기능에 영향 없음).
2. `EGDESK_MEMBRAIN_ONTOLOGY` 위에 `EGDESK_MEMBRAIN_CREATE`, 이어서 `EGDESK_MEMBRAIN_PLAN_TIME`, `EGDESK_MEMBRAIN_PAST`, `EGDESK_MEMBRAIN_FACTS`, `EGDESK_MEMBRAIN_PLAN_QUESTION`.
3. `EGDESK_ONTOLOGY_WINDOW_LOG`, `EGDESK_ONTOLOGY_AGENT_SCOPE`, `EGDESK_PLACE_TOPICS_GRAPH`.
4. `EGDESK_DECISION_FALLBACK`(실제 두 키가 있어야 의미 있음), `EGDESK_CLAUDE_BOARD_PEERS`, `EGDESK_BOARD_CHAT_RESTORE`, `EGDESK_CLAUDE_STABLE_RESUME`.

## 사용자 결정(2026-12-01, "일단 다 승인")
- `EGDESK_MEMBRAIN_RECENT_CONTEXT`, `EGDESK_MEMBRAIN_PLAN_SUMMARY`: 끔 유지(실창에서 각각 S2 판정을 망치고 계획 L4 완료를 놓침).
- `EGDESK_DECISION_OPENAI_TABLE`: 표본을 더 모은 뒤 결정(라운드 m에서 실사례로 표본을 늘림). 그때까지 끔.
- `EGDESK_BOARD_TOPIC`: L115 설계안대로 허락 항목을 둘로 둔다(주제 기억 저장, 저장한 주제 기억 재사용; 재사용은 저장이 켜져야 쓸 것이 생김). L115가 하나·둘 중 하나를 고르지 않아 이미 만든 둘로 나눔을 기본값으로 정했다. 실창 확인 전이라 끔.
- 장부 근거 읽기(evidenceRead)를 Board로 넓힐 때의 노출 경고 문구("이 행의 내용이 이 Board 대화에 답으로 나올 수 있습니다")와 함께 쓰는 Board에서 항목 숨김: 승인. 구현은 규모가 커서 다음으로 미룸(L115 크기: 큼).
- 라운드 l 새 문구 124개 승인, 라운드 k 문구 78개 전체 승인.

### 라운드 m에 더한 플래그(L169, 기본 꺼짐, 승인 대기)
| 플래그 | 하는 일 | 필요 | 권장 |
|---|---|---|---|
| `EGDESK_MEMBRAIN_NEW_THING` | 사실 판정에서 종류는 확실한데 대상이 목록에 없으면 결정 모델에게 '사람의 일에 실제로 있는 대상인가, 일반 지식·남의 일·가정인가'를 한 번 더 묻는다. 실제 대상이면 '새 대상 + 사실' 제안(확인하면 엔진이 대상 이름을 짓고, 같은 이름이 이미 있으면 그 대상에 붙이고, 없으면 대상 노드·사실 노드·about 연결을 한 변경으로 만든다. 되돌리면 셋 다 빠진다) | `EGDESK_MEMBRAIN_FACTS` | 실측 뒤 결정 |
| `EGDESK_MEMBRAIN_REMEMBER_PREV` | 메시지가 앞 답을 기억하라는 요청인지 결정 모델이 판정(질문 `membrain_remember_prev`). 맞으면 직전 assistant 메시지(비밀값 가림, 1500자 상한)를 사실·만들기 판정과 기록의 출처로 삼는다. 직전 assistant 메시지가 결정 모델 제공자로 나가는 새 경로 | FACTS 또는 CREATE | 실측 뒤 결정 |
- `EGDESK_MEMBRAIN_NEW_THING`(L169b): 켜면 사실 판정의 kind 질문 설명도 넓어진다("fact" = 목록에 있든 없든 사람의 일에 실제로 있는 대상의 오래 남을 사실, "other" = 일반 지식·남의 일·가정·질문·작업 지시·구성/계획). 꺼짐이면 요청 바이트 동일.
