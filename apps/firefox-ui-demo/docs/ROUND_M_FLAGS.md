# 라운드 m 플래그 표

라운드 m(2026-12-01)에서 새로 생겼거나 바뀐 환경 플래그와 설정값이다. 기준은 코드의 'Round m' 주석과 `helper/egdesk-real-engine-check.mjs`의 '재현 안 함' 목록이다. 모두 기본값이 꺼짐이고, 꺼짐이면 동작, 화면, 저장 파일, 모델 요청 바이트가 이전과 같다. 저장 파일 버전은 그대로다.

'실창 확인' 칸과 '권장' 칸은 Main이 격리 실창에서 확인한 기록(원장 라운드 m, 09:40~11:45)으로 채웠다. 숫자는 Main 기록 그대로이고 없는 것은 '미확인'이다. 값 기준은 [라운드 l 플래그 표](./ROUND_L_FLAGS.md)와 같다(OK, 실측만, 끄고 둠). 화면 문구는 [라운드 m 새 문구](./ROUND_M_NEW_TEXTS.md)이며 승인 전이다.

## 플래그와 설정값

| 플래그 | 기본값 | 하는 일 | 의존 | 레인 | 실창 확인 | 권장 |
|---|---|---|---|---|---|---|
| `EGDESK_DECISION_OPENAI_TABLE` | 꺼짐(값 `gemini`일 때만 켜짐, 그 밖의 값은 꺼짐) | OpenAI 결정 모델의 기준값 표(확신도·margin)를 Gemini 표로 쓴다. 제공자는 그대로 OpenAI다. | 없음(OpenAI를 쓸 때만 의미) | L156 | 앱은 OpenAI 대체 때 MemBrain 판정을 쉬므로(rest 목록) 이 표는 MemBrain에 영향 없음. 실창 효과는 미확인. | 끔(사용자 결정: 표본을 더 모은 뒤). |
| `EGDESK_MEMBRAIN_FACT_TARGETS`(변경) | 꺼짐 | 라운드 l 동작에 더해, 켜면 사실 대상 질문에 "값이 속한 가장 구체적인 부품을 고른다" 문장(`FACT_TARGET_MOST_SPECIFIC`)이 `EGDESK_MEMBRAIN_CHANGE_FACT` 없이도 한 번 붙는다. 둘을 같이 켜도 문장은 한 번이다. kind 질문은 'changed'를 더하지 않고 그대로다. 꺼짐이면 요청 바이트 동일. | `EGDESK_MEMBRAIN_FACTS` | L157 | OK. "맥북 메모리 32GB"가 RAM에 사실로 붙음. 비교 틀 측정: 대화 그래프 71% → 100%, 업무 씨앗 67% → 83%. Main 수정(a639cb86): 좁힌 후보에 사실이 붙은 대상을 포함(실창에서 NEW_THING으로 만든 대상에 다음 사실이 못 붙던 결함). | 켬 후보. |
| `EGDESK_SCREEN_MAP` | 꺼짐(값 `on`일 때만 켜짐) | 화면과 데이터의 현재 사실을 브리지가 알게 한다. (1) `GET /v1/introspect/db`: 브리지 자신의 SQLite 저장소를 읽기 전용으로 설명(종류, 사용자 버전, 표·열, 색인, 행 수, 최근 몇 줄의 짧은 칸, 비밀값은 가림, 200KB 상한; L161). (2) `GET /v1/screen/snapshot`: 오버레이가 보내는 보이는 화면 요약(창과 카드 60, 열린 패널 16, testid 120, 글자 120자, 본문 96KB 상한)을 메모리에만 둔다(L162). 켜면 브리지가 capabilities.screenMap을 알리고 오버레이가 요약을 보낸다(턴을 기다리지 않고, 화면에 보이지 않고, 실패는 조용함). 꺼짐이면 두 경로 모두 404이고 아무것도 보관하지 않는다. 화면 변화 없음. | 없음 | L161, L162 | OK. DB 구조는 8개 저장소, 버전 일치. 꺼진 앱은 두 경로 모두 404. 화면 상태는 창·패널·라벨 요소를 담음(제목·capturedAt 고침). | 화면 맥락과 함께 결정. |
| `EGDESK_SCREEN_CONTEXT` | 꺼짐(값 `on`이고 `EGDESK_SCREEN_MAP=on`일 때만 켜짐) | 사람이 화면을 가리키는 말("이 버튼이 안 돼")을 하면 결정 모델이 중첩 호출로 화면 영역, 요소, 코드·데이터 위치를 단계별로 골라(각 단계에 '해당 없음' 출구, 불확실하면 위 두 갈래, 최대 2) 그 턴 맥락에 `egdesk_screen_context` 꾸러미로 싣는다. 모든 코드·데이터 줄은 '관련 있을 수 있음'이지 원인 확정이 아니다. 꾸러미 6000자 상한. L173: 고른 함수(첫 줄부터 최대 60줄, 줄 번호 포함)와 요소의 자체 핸들러 함수(최대 2개)의 원본 발췌가 비밀값 가림 후 꾸러미에 붙는다. 파일이 없거나 지문이 달라졌으면 위치만 보인다. L179: 3단은 요소마다 코드 후보(상한 6, 그리는 함수는 그중 3까지)와 데이터 후보(상한 4)를 '이 말에 필요한가' 예/아니오 묶음(기존 relevant 기준값)으로 물어 여러 개를 고른다(요청 수 3 그대로, 한 요청 안 질문 수만 늘어남). 발췌는 엔진용이며 결정 모델 요청에는 들어가지 않는다. 결정 모델로 나가는 것은 사람의 메시지(앞선 사람 메시지 최대 3개는 맥락)와 지도의 화면·코드 이름표뿐이고, DB 행 값은 가지 않는다. | `EGDESK_SCREEN_MAP`, 지도 파일(`EGDESK_SCREEN_MAP_FILE`) | L171, L173, L179 | 실창에서 화면 상태와 코드 본문이 엔진에 전달됨(Codex가 코드를 읽고 버튼 불일치를 짚음). 실사례 30케이스(L179판): 판정 30/30, 고른 영역이 정답 파일 포함 16/30, 파일 재현율 0.156, 정밀도 0.65, p50 0.67초, p90 1.6초. | 끔(재현율 낮음, 지도 파일은 수동 생성). |
| `EGDESK_SCREEN_MAP_FILE` | 없음(경로 설정값) | `scripts/egdesk-screen-map.mjs`가 만든 화면 → 코드 → 데이터 지도 JSON의 경로. 브리지가 쓸 때마다 읽는다. 없거나 못 읽으면 화면 문맥은 쉰다. | `EGDESK_SCREEN_CONTEXT` | L171 | `SCREEN_CONTEXT`와 함께 확인(위 줄). 단독 확인은 미확인. | `SCREEN_CONTEXT`를 따름. |
| `EGDESK_SCREEN_MAP_ROOT` | 없음(경로 설정값) | 지도가 가리키는 저장소 루트. 지도에 적힌 상대 루트와 합쳐 발췌 원본을 찾는다. 없으면 지도 파일이 든 폴더를 루트로 본다. 쓸 수 있는 루트가 없으면 위치만 보인다. | `EGDESK_SCREEN_CONTEXT`(발췌만) | L173 | `SCREEN_CONTEXT`와 함께 확인(코드 본문 전달). 단독 확인은 미확인. | `SCREEN_CONTEXT`를 따름. |
| `EGDESK_BOARD_TOPIC_CLAUDE` | 꺼짐(값 `on`일 때만 켜짐) | Claude Board 멤버도 Codex 멤버와 같은 규칙으로 주제 기억을 저장·재사용한다(허락 항목 같음, 새 문구 없음). Claude 답은 phase 없는 한 건짜리 최종 답으로 쌍 검증한다. 결정 모델 recipient는 Claude 계정이 있으면 같은 Decisions 키 지문이다. | `EGDESK_BOARD_TOPIC`, `EGDESK_BOARD_CONSENT` | L168 | 미확인. | 끔. |
| `EGDESK_MEMBRAIN_NEW_THING` | 꺼짐 | 사실 판정에서 종류는 확실한데 대상이 목록에 없으면 '사람의 일에 실제로 있는 대상인가, 일반 지식·남의 일·가정인가'를 한 번 더 묻는다. 실제 대상이면 '새 대상 + 사실' 제안(확인하면 대상 이름을 엔진이 짓고, 같은 이름이 이미 있으면 그 대상에 붙이고, 없으면 대상 노드·사실 노드·about 연결을 한 변경으로 만든다. 되돌리면 셋 다 빠진다). L169b: 켜면 kind 질문 설명도 넓어진다('fact'는 목록에 있든 없든 사람의 일에 실제로 있는 대상의 오래 남을 사실, 'other'는 일반 지식·남의 일·가정·질문·작업 지시·구성/계획). 꺼짐이면 요청 바이트 동일. | `EGDESK_MEMBRAIN_FACTS` | L169, L169b | OK. 새 거래처 사실은 새 대상과 사실로, 일반 지식 문장은 제안 없음. 실사례 76턴: 기록할 만한 25턴 중 제안 4 → 10, 제안하면 안 되는 40턴의 엉뚱한 제안 0 → 0. EG-Desk 개발 대화 92턴 판정에서 제안 0. | 켬 후보. |
| `EGDESK_MEMBRAIN_FACT_RECENT` | 꺼짐 | 사실 판정(planFact)만 같은 대화의 앞선 사람 메시지 최대 2개(각 300자, 비밀값 가림)를 함께 본다. '이 업체', '이것', '이들'처럼 가리키는 말이 무엇인지 알 때만 쓰고 앞 메시지의 사실을 이번 사실로 기록하지 않게 지시한다. 계획·만들기 판단은 이 플래그와 무관하다(계획은 `EGDESK_MEMBRAIN_RECENT_CONTEXT`). 배치 도구(`--flags FACT_RECENT=on`)는 같은 source.file의 앞 사용자 문장을 넘긴다. | `EGDESK_MEMBRAIN_ONTOLOGY`, `EGDESK_MEMBRAIN_FACTS` | L183 | OK. "이 업체는 …"가 앞 턴 대상에 붙음(L185 수정 뒤). | 켬 후보. 새 문구 없음(모델용 지시문만). |
| `EGDESK_MEMBRAIN_REMEMBER_PREV` | 꺼짐 | 메시지가 앞 답을 기억하라는 요청인지 결정 모델이 판정한다(질문 `membrain_remember_prev`). 맞으면 직전 assistant 메시지(비밀값 가림, 1500자 상한, 앞 600자를 판정 입력에 보임)를 사실·만들기 판정과 기록의 출처로 삼는다. 직전 assistant 메시지가 결정 모델 제공자로 나가는 새 경로다. 직전 답이 없으면 묻지 않고 건너뛴다. L193: 가리킴 질문을 넓혀(`REMEMBER_PREV_QUESTION`, `REMEMBER_PREV_KINDS`: 메시지가 자기 말도 곁들여도 prev) 일부만 가리켜도 prev로 읽고, 가리킴이 맞으면 사실·진술 판정이 사람 말과 직전 답 전체(1500자 상한, 비밀값 가림)를 함께 읽는다(`REMEMBER_PREV_HEADING`, 사람 말이 먼저). 새 문구 없음(모델용 영어 상수 3개). | `EGDESK_MEMBRAIN_FACTS` 또는 `EGDESK_MEMBRAIN_CREATE` | L169, L193 | 실사례 76턴: 수정 전과 결과 동일(효과 0)(Main 실측). 가리킴 판정은 prev 0.99로 통과했으나 이어진 사실 종류 판정이 other 0.89로 막혔다(지침은 '대상에 대한 사실'이 아니기 때문). 실창은 미확인. | 끔 유지. `EGDESK_MEMBRAIN_GUIDE`와 함께 다시 재기(Main 채움). |
| `EGDESK_MEMBRAIN_MULTI_THING` | 꺼짐 | 사실 판정 요청에 질문 하나(`membrain_fact_things`: 이 메시지가 사실을 말하는 실제 대상이 1, 2, 3, 4개 이상 중 몇 개인가)를 더한다. 종류가 fact로 확실하고 2개 이상이 확실하면 '새 대상 여럿 + 사실' 제안 하나(확인 줄에 대상 수를 숫자로, 4개 이상은 '4개 이상'). 확인하면 엔진이 메시지에서 대상 이름(최대 6)과 대상별 사실 한 줄을 JSON으로 뽑고, 대상마다 같은 이름이 이미 있으면 거기에 붙이고 없으면 새로 만든다. 모두 한 변경이라 되돌리기 한 번에 전부 빠진다(`applyFactNotes`). 개수가 불확실하거나 1개면 기존 L169 경로. 배치 도구의 대용 이름은 기본 '대상 1..N'이고 `--stub-names message`면 메시지에서 딴다(L196). L185: `EGDESK_MEMBRAIN_FACT_RECENT`도 켜져 있으면 여러 대상 글쓰기 지시에 앞선 사람 메시지 2개와 기록된 대상 이름(최대 20)이 함께 가서 '이 회사들' 같은 가리키는 말을 풀고, 이름은 메시지나 앞 메시지나 목록에 실제로 있는 것만 쓰게 한다(엔진용 상수 `MULTI_RECENT_RULE`, `MULTI_RECENT_HEADING`, `MULTI_KNOWN_HEADING`, 새 화면 문구 없음). 꺼짐이면 요청 바이트 동일. | `EGDESK_MEMBRAIN_NEW_THING` | L182, L185 | OK. 회사 셋 이름 → 대상 3개와 각각 사실, 되돌리기 한 번에 전부 빠짐. 76턴: 제안 10 → 12(여러 대상 사실 1, FACT_RECENT로 1), 제안하면 안 되는 40턴 엉뚱한 제안 0, 지시에 섞인 11턴 1 → 2(붙여 넣은 도구 덩어리). | 켬 후보. L185 가리키는 말 풀이의 실창 확인은 Main 채움. |
| `EGDESK_MEMBRAIN_SPLIT` | 꺼짐 | 메시지 전체 판정이 제안이 아니고 두 문장 이상(마침표·물음표·느낌표·줄바꿈 기준, 8자 미만 조각 제외, 앞에서 최대 3개)이면 문장을 하나씩 같은 흐름으로 다시 판정한다(전체 메시지는 맥락으로만). 첫 제안 하나만 채택, 제안 대상은 그 문장. 결정 호출이 늘며 영수증 `receipt.split`에 조각 수·판정 수를 남긴다. 새 문구 없음. | `EGDESK_MEMBRAIN_ONTOLOGY`, `EGDESK_MEMBRAIN_FACTS` | L194 | 가짜 모델 시험만 했다. 76턴 측정은 Main 채움. | 76턴 측정 뒤 결정(Main 채움). 그때까지 끔. |
| `EGDESK_MEMBRAIN_SPLIT_BATCH` | 꺼짐 | SPLIT이 켜져 있을 때만. 조각(2~3개)의 첫 단계 질문(전이·사실 종류/대상/여러 대상·만들기 판정·가리킴)을 한 요청으로 묶는다(질문 이름에 조각 번호: `membrain_fact_kind#2`, 지시문에 "Input N"을 가리키는 머리말). 조각마다 흐름·질문은 그대로이고, 새 대상 확인·구조·시간 같은 이어지는 질문만 그 조각이 거기까지 갈 때 따로 부른다. 묶음이 실패하면 조각마다 예전처럼 부른다. 영수증 `receipt.split.batched = { calls, questions, failed? }`. 새 문구 없음(모델용 영어 머리말 상수 2개). | `EGDESK_MEMBRAIN_SPLIT` | L206 | 가짜 모델 시험만 했다. 76턴 결과 읽기 추정: 결정 호출 345 → 약 194(SPLIT 없을 때 154). Main 실측 채움. | 76턴 실측으로 SPLIT과 같은 효과인지 확인 뒤 결정. 그때까지 끔. |
| `EGDESK_MEMBRAIN_GUIDE` | 꺼짐 | 사람이 남기는 지침(규칙, 일하는 방식, 가이드, 배경지식: "네 정리를 응대 매뉴얼로 기억해둬")을 구분한다. 지침은 '한 대상에 대한 사실'도 '지금 할 일 지시'도 아니다. L208: 사실 판정(`membrain_fact_kind`, fact/other)은 꺼짐과 글자까지 같고, 그 답이 other(또는 문턱 미달)일 때만 같은 메시지로 뒤따르는 질문 1번(`membrain_guide`: 지침/아님, 목록이 있으면 `membrain_guide_target`도 함께: 지침이 이름 붙인 것과 이름이 같은 목록의 대상만 고르고, 아니면 없음, `GUIDE_QUESTION`, `GUIDE_KINDS`, `GUIDE_TARGET_NOTE`)을 묻는다. 호출 수 증가는 other인 턴에서만 1번. 확인하면 이름이 같은 대상이 목록에 있으면 거기에, 없으면 새 대상으로 지침 내용을 그대로(앞 답을 가리키면 그 답) 기록한다. 지침인지 한 번짜리 지시인지는 결정 모델의 판단뿐이다. 새 화면 문구 `MEMBRAIN_GUIDE_TEXT`는 승인 대기(새 문구 문서). | `EGDESK_MEMBRAIN_FACTS`(앞 답 지침은 `EGDESK_MEMBRAIN_REMEMBER_PREV`도) | L200 | 실사례 76턴 측정 Main 채움. 실창 Main 채움. | Main 채움(`REMEMBER_PREV` 재측정과 함께). 그때까지 끔. |

## 디자인(가상 겉모습)

새 화면 문구는 없다(겉모습만 바뀜). 켜면 창 루트에 클래스 `egd-design-virtual`이 붙고 규칙은 CSS 맨 끝 구간에서 그 클래스 아래로만 적용된다. 꺼짐이 기본이고 꺼짐이면 이전과 같다. 설명은 `docs/design/VIRTUAL_DESIGN.md`.

| 설정 | 기본값 | 하는 일 | 레인 | 실창 확인 | 권장 |
|---|---|---|---|---|---|
| pref `egdesk.design.virtual` | false | 가상 겉모습 1차를 켠다(1차). | L184 | 1차 완료, 실창 화면 비교는 Main 채움. | Main 채움. |
| `EGDESK_DESIGN_VIRTUAL`(개인 플래그 파일 `settings/egdesk-personal-flags.json`에 `"on"`) | 꺼짐 | 브리지가 capability `designVirtual`을 알리면 같은 겉모습이 켜진다. pref 또는 capability 중 하나만 켜져도 켜진다. | L187 | Main 채움. | 개인 플래그로 켠다(Main 채움). |
| 2차 A, B, C | 같은 겉모습 안 | A: 카드 높이(어느 줌에서든), 조용한 브라우저 머리, 대화 안쪽(L189). B: 도구 카드 머리와 글자 위계(L190). C: 앱 크롬을 뜬 캡슐로, 거의 불투명한 유리, 아이콘 순서(L191). | L189, L190, L191 | Main 채움. | Main 채움. |
| 3차 T, A1, A2 | 같은 겉모습 안 | 진행 중. | 미정 | Main 채움. | Main 채움. |

## 개발용 설정값(플래그 아님, 기본 동작 그대로)

| 설정 | 기본값 | 하는 일 | 레인 | 실창 확인 | 권장 |
|---|---|---|---|---|---|
| `EGDESK_BRIDGE_PORT` | 39218(1024~65535 정수만, 그 밖은 경고 후 기본값) | 브리지 포트를 옮긴다. 격리 복사본을 사용자 앱 옆에서 돌리려는 용도. `scripts/write-userjs.sh`가 이 값을 pref `egdesk.bridge.port`로 쓰고, 오버레이·온톨로지 창·터미널 카드가 그 포트로 간다. | L159 | 사람 앱 옆 39228/39229 격리 실행 확인. | 개발 때만 사용. |
| `EGDESK_APP_SERVER_PORT` | 39219(브리지 포트와 같으면 경고 후 다른 값) | 앱 서버 포트를 옮긴다. | L159 | 위와 같이 39229 격리 실행 확인. | 개발 때만 사용. |
| pref `egdesk.bridge.port` | 없음(없으면 줄을 쓰지 않아 39218) | 오버레이가 어느 브리지와 말할지. 값이 없거나 올바르지 않으면 아무것도 바뀌지 않는다. | L159 | 위 격리 실행에서 확인(오버레이가 해당 포트로 감). | 개발 때만 사용. |

## 개발 도구(플래그 없음, 앱이 쓰지 않음)

- `scripts/egdesk-membrain-batch.mjs`(L158, L158b): 실제 문장(jsonl)을 브리지 없이 앱과 같은 제안·확인 흐름(전이 → 사실 → 만들기)에 넣고 '문장 → 앱이 한 일'을 남긴다. 시작 그래프는 `--seed system|full`, `--graph`, `--ontology-db`(복사본만 열고 원본은 열지 않음). `--mode single`(기본) 또는 `replay`(`--apply all|none|labels:`). 플래그는 `--flags`/`--flags-file`. 429 등 한도 오류는 5초, 15초, 45초 뒤 다시 보내며 `--rpm`(기본 20) 상한을 둔다. 끝내 못 가린 턴은 `not_judged`로 맞고 틀림 집계에서 뺀다. `--rerun`은 실패한 턴만 다시 묻는다. L192 `--user-words`(기본 꺼짐, 꺼짐이면 출력 바이트 동일): 도구가 사람 말에 붙인 포장(Files mentioned, IDE 맥락, Diff comments, Response annotations, Selected text, '## My request ...' 머리)을 지우고 사람이 친 글만 남긴다(앞 답 글과 앞선 턴 맥락에도 같은 지우기). 지우고 비면 그 턴은 판정하지 않고(status `wrapper_only`, 판정 못함과 다름) summary.md에 바뀐 턴 수와 건너뛴 턴 수가 나온다. L196 `--stub-names message|numbered`(기본 numbered, 대용 글쓰기일 때만): `message`는 새 대상 이름을 메시지에서 정해진 규칙(@도메인, 따옴표 안 글, 라틴 대문자 낱말 묶음 순, 못 찾으면 '새 대상 N')으로 딴다(앞 대상 후보가 '새 대상 1' 같은 이름으로 오염되는 것을 줄임). 결함 수정(Main 1c1240d3): 재생 모드의 '본문 글쓰기는 오프라인 대용 글' 주의 줄이 글쓰기 이름이 `stub(...)`라서 안 나오던 것. 출력은 git 저장소 안에는 거부한다. 키는 출력·저장하지 않는다. 결정 모델 호출 위치로 egress 목록에도 올라 있다.
- `scripts/egdesk-screen-map.mjs`(L160, 이후 정밀도 개선): 화면 요소(오버레이) → 엔드포인트(브리지 경로) → 모듈 → 저장소 → 표 지도를 정적으로, 실행 없이 만든다. `--root <dir>` `--out <file>`. 연결선 신뢰도(direct, arg, callee), 핸들러 인자와 상수 추적, 저장소 주입, 경로 상수를 반영한다.
- `scripts/egdesk-decision-compare.mjs` 비교 틀 추가 옵션:
  - `--threshold <제공자>=<값>[,<값>...]`(L150, L155): 값마다 열 하나(예: `openai@0.80`)로 모든 확률 막대를 그 값으로 두고 margin은 그대로 둔다. 값이 제공자 이름이면 그 제공자 표 전체(margin 포함)를 쓴다(`openai=gemini,openai,0.8`). 열은 같은 모델 답을 공유해 호출이 거의 늘지 않는다. 표 뒤에 열마다 '답한 비율, 답한 것 중 맞은 수, 틀린 제안' 줄이 붙는다.
  - `--live-screen --screen-eval <jsonl> --screen-map <json> [--snapshot <json>] [--db <json>]`(L171): 평가 세트에서 화면 → 코드 → 데이터 걷기(`planScreenContext`)를 실측한다. 한 줄에 `{id, text, area, elements[], code[], data[]...}`.
  - `--live-change-conv`: 대화 그래프에서 값 변경 사실 판정을 실측한다(`--live-change`의 대화 판).

## 라운드 m 측정 요약

실사례 대화는 원문과 회사 이름을 쓰지 않는다(필요하면 'A사' 같은 가명). 숫자는 원장 기록 그대로다.

| 대상 | 측정 | 결과 |
|---|---|---|
| FACT_TARGETS | 비교 틀, 대화 그래프 / 업무 씨앗 | 71% → 100% / 67% → 83% |
| NEW_THING | 실사례 76턴, 기록할 만한 25턴 중 제안 | 4 → 10 |
| NEW_THING | 제안하면 안 되는 40턴의 엉뚱한 제안 | 0 → 0 |
| NEW_THING | EG-Desk 개발 대화 92턴 판정 | 제안 0 |
| MULTI_THING | 실사례 76턴 제안 | 10 → 12(여러 대상 사실 1, FACT_RECENT로 1) |
| MULTI_THING | 제안하면 안 되는 40턴 엉뚱한 제안 / 지시에 섞인 11턴 | 0 / 1 → 2(붙여 넣은 도구 덩어리) |
| REMEMBER_PREV | 실사례 76턴(L193 수정 뒤) | 수정 전과 결과 동일(효과 0). 가리킴 prev 0.99 통과, 사실 종류 other 0.89로 막힘 |
| REMEMBER_PREV + GUIDE | 실사례 76턴 재측정 | Main 채움 |
| SPLIT | 실사례 76턴 | Main 채움 |
| SPLIT_BATCH | 실사례 76턴 결정 호출 수 / 제안 | Main 채움(추정 345 → 약 194, 제안은 SPLIT과 같아야 함) |
| GUIDE | 실사례 76턴 | Main 채움 |
| 배치 도구 `--user-words` | 실사례 76턴 | 글이 바뀐 턴 3, 건너뛴 턴 1 |
| SCREEN_CONTEXT | 실사례 30케이스(L179판) 판정 | 30/30 |
| SCREEN_CONTEXT | 고른 영역이 정답 파일 포함 | 16/30 |
| SCREEN_CONTEXT | 파일 재현율 / 정밀도 | 0.156 / 0.65 |
| SCREEN_CONTEXT | 지연 p50 / p90 | 0.67초 / 1.6초 |

## REPORT 남은 과제 대응

| 번호 | 과제 | 대응 |
|---|---|---|
| 1 | 포장 | L192(`--user-words`) |
| 2 | 기억해둬 | L193(`REMEMBER_PREV` 수정), L200(`GUIDE`) |
| 3 | 섞인 문장 | L194(`SPLIT`) |
| 4 | 재생 흔들림 | L195 분석: 재생 도구 결함 없음, 흔들림은 대용 이름과 후보 축소에서 옴. L196(`--stub-names`) |
| 8 | 개인 정보 | 정책 결정 필요. 미대응 |

## 아직 채우지 못한 것

- 디자인(`egdesk.design.virtual` 1차, 개인 플래그, 2차 A·B·C, 3차 T·A1·A2): 실창 화면 비교는 Main이 채운다(위 디자인 표).
- L185 실창, L194·L200 76턴 측정, `REMEMBER_PREV` 재측정은 Main이 채운다.
- `BOARD_TOPIC_CLAUDE` 실창, `DECISION_OPENAI_TABLE`과 `REMEMBER_PREV`의 실창 효과는 미확인이다.
- `CHANGE_FACT`(라운드 l)는 끔을 유지한다.
