> **Status: Historical archive.** See [docs/README.md](./README.md) for current architecture.

# 라운드 m 새 문구(승인 대기)

라운드 m(2026-12-01)에서 사람에게 보이게 더한 문구를 코드의 상수에서 그대로 옮겼다. 함수형 문구는 예시 값으로 채운 결과이며 코드를 실제로 불러 확인했다. 모두 해당 플래그 뒤에서만 보이고(플래그는 [라운드 m 플래그 표](./ROUND_M_FLAGS.md)), 모두 승인 대기다.

- 앱 화면 문구 상수 4개, 문구 15개(`helper/egdesk-membrain-facts.mjs`: `MEMBRAIN_NEW_THING_TEXT`, `MEMBRAIN_PREV_TEXT`, `MULTI_THING_TEXT`, `MEMBRAIN_GUIDE_TEXT`). 모두 코드에 '승인 전' 주석이 있다. 배치 도구 출력 문구는 아래에 따로 적었다(앱 화면 아님).
- 플래그 없이 바뀌어 화면에 보이는 문구는 없다. `EGDESK_BOARD_TOPIC_CLAUDE`(L168)는 허락 항목이 Codex와 같아 새 문구가 없다. `EGDESK_SCREEN_MAP`(L162)과 `EGDESK_SCREEN_CONTEXT`(L171, L173)는 사람이 볼 화면이 없다(요약은 화면에 보이지 않고 꾸러미는 엔진에게만 간다). 개발 도구 출력과 포트 설정도 앱 화면 문구가 아니다.

## 사람에게 보이는 문구(승인 대상)

| 상수 | 키 | 문구 원문 | 파일 | 레인 |
|---|---|---|---|---|
| MEMBRAIN_NEW_THING_TEXT | `confirm (함수형, 예시 값)` | 이 대화에서 말한 새 대상을 온톨로지에 만들고 이 사실을 붙여 기록할까요? "납품처 계약은 3월에 끝났어" | `helper/egdesk-membrain-facts.mjs` | L169 |
| MEMBRAIN_NEW_THING_TEXT | `confirmPrev (함수형, 예시 값)` | 앞 답에서 말한 새 대상을 온톨로지에 만들고 이 내용을 붙여 기록할까요? "납품 기준은 3일" | `helper/egdesk-membrain-facts.mjs` | L169 |
| MEMBRAIN_NEW_THING_TEXT | `label (함수형, 예시 값)` | 공급사 · 사실 | `helper/egdesk-membrain-facts.mjs` | L169 |
| MEMBRAIN_NEW_THING_TEXT | `thingBody (함수형, 예시 값)` | "공급사"는 대화에서 말한 사실로 처음 기록한 대상입니다. | `helper/egdesk-membrain-facts.mjs` | L169 |
| MEMBRAIN_PREV_TEXT | `confirm (함수형, 예시 값)` | "회사 서버"에 앞 답의 이 내용을 붙여 기록할까요? "그렇게 알아둬" | `helper/egdesk-membrain-facts.mjs` | L169 |
| MULTI_THING_TEXT | `confirm (함수형, 예시 값)` | 이 대화에서 말한 새 대상 3개를 온톨로지에 만들고 각각에 사실을 붙여 기록할까요? 이미 있는 이름은 그 대상에 붙입니다. "A사, B사, C사는 모두 방문한 적이 있어." | `helper/egdesk-membrain-facts.mjs` | L182 |
| MULTI_THING_TEXT | `confirmPrev (함수형, 예시 값)` | 앞 답에서 말한 새 대상 4개 이상을 온톨로지에 만들고 각각에 내용을 붙여 기록할까요? 이미 있는 이름은 그 대상에 붙입니다. "그렇게 알아둬" | `helper/egdesk-membrain-facts.mjs` | L182 |
| MULTI_THING_TEXT | `done (함수형, 예시 값)` | 반영했습니다 (새로 만든 대상 3개, 이미 있는 대상에 붙인 것 0개) | `helper/egdesk-membrain-facts.mjs` | L204 |
| MEMBRAIN_GUIDE_TEXT | `confirm (함수형, 예시 값)` | 이 대화에서 남긴 지침을 온톨로지에 새 대상으로 만들어 기록할까요? "네 정리를 응대 매뉴얼로 기억해둬" | `helper/egdesk-membrain-facts.mjs` | L200 |
| MEMBRAIN_GUIDE_TEXT | `confirmPrev (함수형, 예시 값)` | 앞 답의 이 내용을 지침으로 온톨로지에 새 대상으로 만들어 기록할까요? "그렇게 알아둬" | `helper/egdesk-membrain-facts.mjs` | L200 |
| MEMBRAIN_GUIDE_TEXT | `confirmAbout (함수형, 예시 값)` | "응대 매뉴얼"에 이 지침을 붙여 기록할까요? "이것도 지침으로 기억해둬" | `helper/egdesk-membrain-facts.mjs` | L200 |
| MEMBRAIN_GUIDE_TEXT | `confirmAboutPrev (함수형, 예시 값)` | "응대 매뉴얼"에 앞 답의 이 내용을 지침으로 붙여 기록할까요? "그렇게 알아둬" | `helper/egdesk-membrain-facts.mjs` | L200 |
| MEMBRAIN_GUIDE_TEXT | `label (함수형, 예시 값)` | 응대 매뉴얼 · 지침 | `helper/egdesk-membrain-facts.mjs` | L200 |
| MEMBRAIN_GUIDE_TEXT | `thingBody (함수형, 예시 값)` | "응대 매뉴얼"은 대화에서 남긴 지침으로 처음 기록한 대상입니다. | `helper/egdesk-membrain-facts.mjs` | L200 |
| MULTI_THING_TEXT | `count (함수형)` | 3개 / 4개 이상(조사는 받침에 맞춰 을/를) | `helper/egdesk-membrain-facts.mjs` | L182 |

`MULTI_THING_TEXT.done`(L204)은 확인 뒤 결과 줄이다. 확인 전에는 대상 이름을 모르므로(확인하면 엔진이 짓는다) 실제 만든 수와 붙인 수를 결과 줄에 보인다. 실창 확인(Main): 숫자가 일치했다. 조사는 쓰지 않아 받침 점검 대상 없음.

승인 기록: 위 문구는 모두 승인 대기이며 사람 앱 적용 여부는 Main이 라운드 끝에 기록한다. 사람 앱에 켤 예정인 플래그(NEW_THING, MULTI_THING)에 딸린 문구는 `MEMBRAIN_NEW_THING_TEXT`의 `confirm`, `label`, `thingBody`와 `MULTI_THING_TEXT`의 `count`, `confirm`, `done`이다. 앞 답을 가리키는 `confirmPrev` 줄과 `MEMBRAIN_PREV_TEXT`는 `REMEMBER_PREV`를 끈 채라, `MEMBRAIN_GUIDE_TEXT`는 `GUIDE`를 끈 채라 보이지 않는다.

## 개발 도구 출력 문구(앱 화면 아님, 승인 대상 아님)

배치 도구가 만드는 summary.md 문구다. 코드에서 그대로 옮겼다. `--stub-names message`일 때만 나온다.

| 상수 또는 줄 | 문구 원문 | 파일 | 레인 |
|---|---|---|---|
| `ONTOLOGY_TEXT.stubNames`(쌓인 온톨로지 절) | 대용 이름은 메시지에서 딴 것입니다(@도메인, 따옴표 안 글, 라틴 대문자 낱말 묶음 순. 못 찾으면 새 대상 N). | `scripts/egdesk-membrain-batch.mjs` | L196 |
| summary.md 위쪽 한 줄(재생 모드) | 대용 이름은 메시지에서 딴 것입니다(--stub-names message). | `scripts/egdesk-membrain-batch.mjs` | L196 |

`--user-words`를 쓸 때 summary.md에 두 줄이 더 붙는다(L192, `renderSummary`; N은 숫자).

- --user-words 사용: 도구가 사람 말에 붙인 포장(Files mentioned, IDE 맥락, Diff comments, Response annotations, Selected text, 요청 절 머리)을 지우고 사람이 친 글만 남김. 글이 바뀐 턴 N개
- --user-words로 포장만 있어 판정하지 않은 턴 N개 (status wrapper_only, 판정 못함과 다름, 종류별 집계에서 뺌)

(이 76턴 값은 바뀐 턴 3, 건너뛴 턴 1.) 재생 모드의 '본문 글쓰기는 오프라인 대용 글' 주의 줄은 기존 문구이며 Main 1c1240d3에서 나오게 고쳤다.

따옴표 안의 말(`said`)은 사람이 한 메시지를 60자로 줄인 것이다(`SAID_CHARS`). 직전 답을 쓰는 줄(`confirmPrev`, `MEMBRAIN_PREV_TEXT.confirm`)에서도 따옴표 안은 사람의 메시지다.

## 조사 받침 점검

- `MEMBRAIN_GUIDE_TEXT.thingBody`: 같은 `topicParticle`을 쓴다(코드로 점검한 결과: 받침으로 끝나는 "응대 매뉴얼", "응대 규칙"은 '은', 라틴 글자와 숫자로 끝나는 "NAS2"는 '은(는)'을 그대로 둔다). `confirmAbout`, `confirmAboutPrev`의 `"${title}"에`는 받침과 무관한 '에'다. `label`, `confirm`, `confirmPrev`는 조사가 없다.
- `thingBody`: 이름 끝소리에 따라 은/는을 고른다(`topicParticle`, 라운드 l의 `subjectBody`와 같은 함수). 코드로 점검한 결과: 모음으로 끝나는 "공급사"는 '는', 받침으로 끝나는 "공급사 목록"은 '은', 숫자나 라틴 글자로 끝나는 "NAS2", "Acme"는 '은(는)'을 그대로 둔다.
- `confirm`, `confirmPrev`: 이름 변수가 없다(새 대상은 이름이 아직 없다). 따옴표 안 사람의 말 뒤에는 조사가 오지 않는다. 문제 없음.
- `MEMBRAIN_PREV_TEXT.confirm`: `"${title}"에`의 '에'는 받침과 무관한 조사다. 문제 없음.
- `label`: 조사 없음.
- 고칠 곳 없음.

## 모델에게만 가는 문구(승인 대상 아님, 사람에게 보이지 않음)

영어 지시문과 선택지 설명이며 결정 모델 또는 엔진에게만 간다. 원문은 코드 상수에 있다.

| 상수 | 파일 | 쓰임 | 레인 |
|---|---|---|---|
| `NEW_THING_QUESTION`, `NEW_THING_KINDS`(real, other) | `helper/egdesk-membrain-facts.mjs` | 새 대상 판정 질문과 선택지 | L169 |
| `NEW_THING_FACT_KINDS`(fact, other) | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_NEW_THING`이 켜졌을 때 사실 kind 설명을 넓힘 | L169b |
| `RESEARCH_SCOPE`, `NEW_THING_KINDS_RESEARCH`(real, other) | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_RESEARCH`가 켜졌을 때 사실 kind의 fact와 새 대상 질문 real에 '일 때문에 조사하거나 들은 업체·시장 정보' 범위를 더하고 other를 일반 상식으로 좁힘(모델용, 화면 아님) | L215 |
| `REMEMBER_PREV_QUESTION`, `REMEMBER_PREV_KINDS`(prev, other) | `helper/egdesk-membrain-facts.mjs` | 앞 답 기억 요청 판정(`membrain_remember_prev`). L193에서 가리킴 질문을 넓힘 | L169, L193 |
| `REMEMBER_PREV_HEADING` | `helper/egdesk-membrain-facts.mjs` | 가리킴이 맞을 때 사실·진술 판정 입력에서 사람 말 뒤에 직전 답을 붙이는 머리말 | L193 |
| `GUIDE_QUESTION`, `GUIDE_KINDS`, `GUIDE_TARGET_NOTE` | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_GUIDE`가 켜졌을 때 사실 kind가 other인 턴에만 뒤따르는 질문(지침인가/아님, 대상 이름) | L200, L208 |
| `MULTI_RECENT_RULE`, `MULTI_RECENT_HEADING`, `MULTI_KNOWN_HEADING` | `helper/egdesk-membrain-facts.mjs` | `MULTI_THING`과 `FACT_RECENT`가 함께 켜졌을 때 여러 대상 글쓰기 지시에 앞 메시지와 기록 대상 이름을 보임 | L185 |
| `MULTI_THING_QUESTION`, `MULTI_THING_KINDS`(one, two, three, many), `multiThingPrompt`(엔진 지시) | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_MULTI_THING` 대상 수 판정(`membrain_fact_things`)과 대상 이름·사실 뽑기 | L182 |
| `FACT_TARGET_MOST_SPECIFIC` | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_FACT_TARGETS`가 켜졌을 때 대상 질문에 붙는 한 문장 | L157(기존 상수 L151) |
| `SCREEN_NONE`(area, element, code, data) 및 단계별 질문과 선택지 | `helper/egdesk-screen-context.mjs` | 화면 걷기의 '해당 없음' 선택지와 3단계 질문 | L171 |
| `egdesk_screen_context` 꾸러미(코드·데이터 줄과 원본 발췌) | `helper/egdesk-screen-context.mjs` | 엔진 맥락. 모든 줄은 '관련 있을 수 있음'. 발췌는 결정 모델 요청에 들어가지 않음 | L171, L173 |
| `SCREEN_QUESTIONS.codeNeeded`, `dataNeeded` | `helper/egdesk-screen-context.mjs` | 3단 예/아니오 질문(결정 모델용 영어, 사람에게 안 보임) | L179 |
