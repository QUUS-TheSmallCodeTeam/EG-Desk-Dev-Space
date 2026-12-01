# 라운드 m 플래그 표

라운드 m(2026-12-01)에서 새로 생겼거나 바뀐 환경 플래그와 설정값이다. 기준은 코드의 'Round m' 주석과 `helper/egdesk-real-engine-check.mjs`의 '재현 안 함' 목록이다. 모두 기본값이 꺼짐이고, 꺼짐이면 동작, 화면, 저장 파일, 모델 요청 바이트가 이전과 같다. 저장 파일 버전은 그대로다.

'실창 확인' 칸과 '권장' 칸은 비워 둔다. Main이 격리 실창에서 확인한 뒤 채운다. 값 기준은 [라운드 l 플래그 표](./ROUND_L_FLAGS.md)와 같다(OK, 실측만, 끄고 둠). 화면 문구는 [라운드 m 새 문구](./ROUND_M_NEW_TEXTS.md)이며 승인 전이다.

## 플래그와 설정값

| 플래그 | 기본값 | 하는 일 | 의존 | 레인 | 실창 확인 | 권장 |
|---|---|---|---|---|---|---|
| `EGDESK_DECISION_OPENAI_TABLE` | 꺼짐(값 `gemini`일 때만 켜짐, 그 밖의 값은 꺼짐) | OpenAI 결정 모델의 기준값 표(확신도·margin)를 Gemini 표로 쓴다. 제공자는 그대로 OpenAI다. | 없음(OpenAI를 쓸 때만 의미) | L156 | | |
| `EGDESK_MEMBRAIN_FACT_TARGETS`(변경) | 꺼짐 | 라운드 l 동작에 더해, 켜면 사실 대상 질문에 "값이 속한 가장 구체적인 부품을 고른다" 문장(`FACT_TARGET_MOST_SPECIFIC`)이 `EGDESK_MEMBRAIN_CHANGE_FACT` 없이도 한 번 붙는다. 둘을 같이 켜도 문장은 한 번이다. kind 질문은 'changed'를 더하지 않고 그대로다. 꺼짐이면 요청 바이트 동일. | `EGDESK_MEMBRAIN_FACTS` | L157 | | |
| `EGDESK_SCREEN_MAP` | 꺼짐(값 `on`일 때만 켜짐) | 화면과 데이터의 현재 사실을 브리지가 알게 한다. (1) `GET /v1/introspect/db`: 브리지 자신의 SQLite 저장소를 읽기 전용으로 설명(종류, 사용자 버전, 표·열, 색인, 행 수, 최근 몇 줄의 짧은 칸, 비밀값은 가림, 200KB 상한; L161). (2) `GET /v1/screen/snapshot`: 오버레이가 보내는 보이는 화면 요약(창과 카드 60, 열린 패널 16, testid 120, 글자 120자, 본문 96KB 상한)을 메모리에만 둔다(L162). 켜면 브리지가 capabilities.screenMap을 알리고 오버레이가 요약을 보낸다(턴을 기다리지 않고, 화면에 보이지 않고, 실패는 조용함). 꺼짐이면 두 경로 모두 404이고 아무것도 보관하지 않는다. 화면 변화 없음. | 없음 | L161, L162 | | |
| `EGDESK_SCREEN_CONTEXT` | 꺼짐(값 `on`이고 `EGDESK_SCREEN_MAP=on`일 때만 켜짐) | 사람이 화면을 가리키는 말("이 버튼이 안 돼")을 하면 결정 모델이 중첩 호출로 화면 영역, 요소, 코드·데이터 위치를 단계별로 골라(각 단계에 '해당 없음' 출구, 불확실하면 위 두 갈래, 최대 2) 그 턴 맥락에 `egdesk_screen_context` 꾸러미로 싣는다. 모든 코드·데이터 줄은 '관련 있을 수 있음'이지 원인 확정이 아니다. 꾸러미 6000자 상한. L173: 고른 함수(첫 줄부터 최대 60줄, 줄 번호 포함)와 요소의 자체 핸들러 함수(최대 2개)의 원본 발췌가 비밀값 가림 후 꾸러미에 붙는다. 파일이 없거나 지문이 달라졌으면 위치만 보인다. L179: 3단은 요소마다 코드 후보(상한 6, 그리는 함수는 그중 3까지)와 데이터 후보(상한 4)를 '이 말에 필요한가' 예/아니오 묶음(기존 relevant 기준값)으로 물어 여러 개를 고른다(요청 수 3 그대로, 한 요청 안 질문 수만 늘어남). 발췌는 엔진용이며 결정 모델 요청에는 들어가지 않는다. 결정 모델로 나가는 것은 사람의 메시지(앞선 사람 메시지 최대 3개는 맥락)와 지도의 화면·코드 이름표뿐이고, DB 행 값은 가지 않는다. | `EGDESK_SCREEN_MAP`, 지도 파일(`EGDESK_SCREEN_MAP_FILE`) | L171, L173, L179 | | |
| `EGDESK_SCREEN_MAP_FILE` | 없음(경로 설정값) | `scripts/egdesk-screen-map.mjs`가 만든 화면 → 코드 → 데이터 지도 JSON의 경로. 브리지가 쓸 때마다 읽는다. 없거나 못 읽으면 화면 문맥은 쉰다. | `EGDESK_SCREEN_CONTEXT` | L171 | | |
| `EGDESK_SCREEN_MAP_ROOT` | 없음(경로 설정값) | 지도가 가리키는 저장소 루트. 지도에 적힌 상대 루트와 합쳐 발췌 원본을 찾는다. 없으면 지도 파일이 든 폴더를 루트로 본다. 쓸 수 있는 루트가 없으면 위치만 보인다. | `EGDESK_SCREEN_CONTEXT`(발췌만) | L173 | | |
| `EGDESK_BOARD_TOPIC_CLAUDE` | 꺼짐(값 `on`일 때만 켜짐) | Claude Board 멤버도 Codex 멤버와 같은 규칙으로 주제 기억을 저장·재사용한다(허락 항목 같음, 새 문구 없음). Claude 답은 phase 없는 한 건짜리 최종 답으로 쌍 검증한다. 결정 모델 recipient는 Claude 계정이 있으면 같은 Decisions 키 지문이다. | `EGDESK_BOARD_TOPIC`, `EGDESK_BOARD_CONSENT` | L168 | | |
| `EGDESK_MEMBRAIN_NEW_THING` | 꺼짐 | 사실 판정에서 종류는 확실한데 대상이 목록에 없으면 '사람의 일에 실제로 있는 대상인가, 일반 지식·남의 일·가정인가'를 한 번 더 묻는다. 실제 대상이면 '새 대상 + 사실' 제안(확인하면 대상 이름을 엔진이 짓고, 같은 이름이 이미 있으면 그 대상에 붙이고, 없으면 대상 노드·사실 노드·about 연결을 한 변경으로 만든다. 되돌리면 셋 다 빠진다). L169b: 켜면 kind 질문 설명도 넓어진다('fact'는 목록에 있든 없든 사람의 일에 실제로 있는 대상의 오래 남을 사실, 'other'는 일반 지식·남의 일·가정·질문·작업 지시·구성/계획). 꺼짐이면 요청 바이트 동일. | `EGDESK_MEMBRAIN_FACTS` | L169, L169b | | |
| `EGDESK_MEMBRAIN_FACT_RECENT` | 꺼짐 | 사실 판정(planFact)만 같은 대화의 앞선 사람 메시지 최대 2개(각 300자, 비밀값 가림)를 함께 본다. '이 업체', '이것', '이들'처럼 가리키는 말이 무엇인지 알 때만 쓰고 앞 메시지의 사실을 이번 사실로 기록하지 않게 지시한다. 계획·만들기 판단은 이 플래그와 무관하다(계획은 `EGDESK_MEMBRAIN_RECENT_CONTEXT`). 배치 도구(`--flags FACT_RECENT=on`)는 같은 source.file의 앞 사용자 문장을 넘긴다. | `EGDESK_MEMBRAIN_ONTOLOGY`, `EGDESK_MEMBRAIN_FACTS` | L183 | 새 문구 없음(모델용 지시문만). |
| `EGDESK_MEMBRAIN_REMEMBER_PREV` | 꺼짐 | 메시지가 앞 답을 기억하라는 요청인지 결정 모델이 판정한다(질문 `membrain_remember_prev`). 맞으면 직전 assistant 메시지(비밀값 가림, 1500자 상한, 앞 600자를 판정 입력에 보임)를 사실·만들기 판정과 기록의 출처로 삼는다. 직전 assistant 메시지가 결정 모델 제공자로 나가는 새 경로다. 직전 답이 없으면 묻지 않고 건너뛴다. | `EGDESK_MEMBRAIN_FACTS` 또는 `EGDESK_MEMBRAIN_CREATE` | L169 | | |
| `EGDESK_MEMBRAIN_MULTI_THING` | 꺼짐 | 사실 판정 요청에 질문 하나(`membrain_fact_things`: 이 메시지가 사실을 말하는 실제 대상이 1, 2, 3, 4개 이상 중 몇 개인가)를 더한다. 종류가 fact로 확실하고 2개 이상이 확실하면 '새 대상 여럿 + 사실' 제안 하나(확인 줄에 대상 수를 숫자로, 4개 이상은 '4개 이상'). 확인하면 엔진이 메시지에서 대상 이름(최대 6)과 대상별 사실 한 줄을 JSON으로 뽑고, 대상마다 같은 이름이 이미 있으면 거기에 붙이고 없으면 새로 만든다. 모두 한 변경이라 되돌리기 한 번에 전부 빠진다(`applyFactNotes`). 개수가 불확실하거나 1개면 기존 L169 경로. 배치 도구는 대용 이름 '대상 1..N'. 꺼짐이면 요청 바이트 동일. | `EGDESK_MEMBRAIN_NEW_THING` | L182 | | |

## 개발용 설정값(플래그 아님, 기본 동작 그대로)

| 설정 | 기본값 | 하는 일 | 레인 | 실창 확인 | 권장 |
|---|---|---|---|---|---|
| `EGDESK_BRIDGE_PORT` | 39218(1024~65535 정수만, 그 밖은 경고 후 기본값) | 브리지 포트를 옮긴다. 격리 복사본을 사용자 앱 옆에서 돌리려는 용도. `scripts/write-userjs.sh`가 이 값을 pref `egdesk.bridge.port`로 쓰고, 오버레이·온톨로지 창·터미널 카드가 그 포트로 간다. | L159 | | |
| `EGDESK_APP_SERVER_PORT` | 39219(브리지 포트와 같으면 경고 후 다른 값) | 앱 서버 포트를 옮긴다. | L159 | | |
| pref `egdesk.bridge.port` | 없음(없으면 줄을 쓰지 않아 39218) | 오버레이가 어느 브리지와 말할지. 값이 없거나 올바르지 않으면 아무것도 바뀌지 않는다. | L159 | | |

## 개발 도구(플래그 없음, 앱이 쓰지 않음)

- `scripts/egdesk-membrain-batch.mjs`(L158, L158b): 실제 문장(jsonl)을 브리지 없이 앱과 같은 제안·확인 흐름(전이 → 사실 → 만들기)에 넣고 '문장 → 앱이 한 일'을 남긴다. 시작 그래프는 `--seed system|full`, `--graph`, `--ontology-db`(복사본만 열고 원본은 열지 않음). `--mode single`(기본) 또는 `replay`(`--apply all|none|labels:`). 플래그는 `--flags`/`--flags-file`. 429 등 한도 오류는 5초, 15초, 45초 뒤 다시 보내며 `--rpm`(기본 20) 상한을 둔다. 끝내 못 가린 턴은 `not_judged`로 맞고 틀림 집계에서 뺀다. `--rerun`은 실패한 턴만 다시 묻는다. 출력은 git 저장소 안에는 거부한다. 키는 출력·저장하지 않는다. 결정 모델 호출 위치로 egress 목록에도 올라 있다.
- `scripts/egdesk-screen-map.mjs`(L160, 이후 정밀도 개선): 화면 요소(오버레이) → 엔드포인트(브리지 경로) → 모듈 → 저장소 → 표 지도를 정적으로, 실행 없이 만든다. `--root <dir>` `--out <file>`. 연결선 신뢰도(direct, arg, callee), 핸들러 인자와 상수 추적, 저장소 주입, 경로 상수를 반영한다.
- `scripts/egdesk-decision-compare.mjs` 비교 틀 추가 옵션:
  - `--threshold <제공자>=<값>[,<값>...]`(L150, L155): 값마다 열 하나(예: `openai@0.80`)로 모든 확률 막대를 그 값으로 두고 margin은 그대로 둔다. 값이 제공자 이름이면 그 제공자 표 전체(margin 포함)를 쓴다(`openai=gemini,openai,0.8`). 열은 같은 모델 답을 공유해 호출이 거의 늘지 않는다. 표 뒤에 열마다 '답한 비율, 답한 것 중 맞은 수, 틀린 제안' 줄이 붙는다.
  - `--live-screen --screen-eval <jsonl> --screen-map <json> [--snapshot <json>] [--db <json>]`(L171): 평가 세트에서 화면 → 코드 → 데이터 걷기(`planScreenContext`)를 실측한다. 한 줄에 `{id, text, area, elements[], code[], data[]...}`.
  - `--live-change-conv`: 대화 그래프에서 값 변경 사실 판정을 실측한다(`--live-change`의 대화 판).
