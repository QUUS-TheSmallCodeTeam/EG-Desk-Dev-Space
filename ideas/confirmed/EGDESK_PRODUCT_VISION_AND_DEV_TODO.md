# EG-Desk Product Vision and Development Todo

**Status**: Living source-of-truth index
**Implementation path**: `apps/firefox-ui-demo/`
**Last updated**: 2026-12-26 (Source Documents 및 오른쪽 Agent 대화 정본 참조 동기화; 아래 2026-09/11 날짜별 구현 현황 절은 역사 기록으로 보존)

This document tracks product decisions and development backlog items that came from active design/development discussion. It is not a marketing whitepaper. The public-facing whitepaper is [Production v8](../../docs/production/EG-DESK%20백서%20-%20Production_v8_한글.md), while this file keeps the current product/runtime direction and todo surface aligned.

Board is the product term used here. Some current runtime identifiers (for
example `state.agenda`, `data-agenda-id`, search result type `agenda`) still say
`Agenda`; since 2026-10-24 the visible overlay copy says Board (`Board Thread`,
`Board 검색...`, `Board를 전환할까요?`) and the former English status words are
Korean. Checked backlog items describe the underlying behavior.

## 구현 현황 - 2026-09-27

검증은 2026-09-26(KST)에 시작해 9월 27일까지 이어졌다. 로컬 브랜치
`codex/local-product-foundation`의 체크포인트는 `217482b`이다.
최종 런타임 코드 기준은 `f88eeb5`이며 Markdown 표시 보정과 문자열
`Origin: null` 거부를 포함한다. 선정한 로컬 기반의 구현·검증은 완료됐고
원격 push는 없었다. 완료 범위는 Firefox Shell 프로토타입의 선정한 로컬
기반이며 제품 전체와 Gecko 독립 배포·패키징은 포함하지 않는다.

- 구현 범위: 브라우저 우선 진입, 독립적으로 투영·저장되는 Board, 일반 Codex
  app-server 기반 Chat 스트림·활동 표시·중지·수동 승인·`artifactRefs`.
  일반 런타임의 작업 디렉터리 전달과 잘못된 작업 디렉터리의 네이티브 RPC
  이전 `400 INVALID_CWD` 거부도 코드에 반영됐다. Terminal 초기화는 CSP가
  허용하는 외부 리소스로 옮겼으며 CSP와 보안 정책은 완화하지 않았다.
  후속 Origin 검사는 문자열 `null`을 거부하고 헤더가 없는 정상 요청은 유지한다.
  Markdown 표시 보정도 반영됐으며 CSP·principal 보안 경계를 완화하지 않았다.
- 검증 범위: `f88eeb5` 기준 Node 통합 검사 184/184(UI 73, helper 79,
  profile guard 9, QA 인프라 23)가 통과했다. 알려진 P1/P2 항목과 최종
  Markdown·Origin 변경의 정적 검토도 통과했다. 실제 Firefox 첫 사용 8/8,
  전체 Chat fixture 43/43, 기존 ChatGPT 인증의 실제 Chat UI artifact
  16/16, 실제 네이티브 Terminal 11/11, 최종 완료 응답의 제어된 이어검사 16/16이
  통과했다. 손상된 Desk는 제어된 이어가기 5/5와 같은 프로필 재시작 4/4,
  부분 Desk는 최초 복구 5/5와 재시작 4/4에서 원본과 새 작업을 보존했다.
  이전 `UI301`의 Board 4개 흐름도 통과했다. QA 인프라 23건은 앱 수용
  건수와 구분한다. 검증 유형과 적용 범위는
  [`PATH_1_5_STABILIZATION.md`](../../apps/firefox-ui-demo/docs/PATH_1_5_STABILIZATION.md)에 구분했다.
- 최종 재표시: MCP 응답 확인 timeout 당시 이미 반영된 동작을 반복하지
  않고 이어서 검사했다. 코드의 언더스코어 원문, 읽을 수 있는 로컬 파일 링크,
  같은 응답의 artifact 열기를 확인했다. 신뢰된 HTTP/SSE는 200,
  문자열 `Origin: null`은 403이었다. `POST /chat/send`는 0회였고
  기존 네이티브 run 1개와 파일 해시는 유지됐다. 전용 검증 런타임 정리도
  완료했다. 실제 사용자 계정 로그아웃과 새 OAuth는 시험하지 않았다.
- Owner의 15개 질문은 아직 열려 있다. Jev 초안은 채택되지 않았다.
  이번 라운드에 OpenAI Decisions API 키 저장소와 외부 API 클라이언트(결정
  모델)가 추가됐다. 기본값은 꺼짐이며 키를 저장하고 모드를 설정했을 때만
  동작한다. EG-Desk가 소유한 로그인 폴더를 쓰는 Engine Profile도 추가됐다.
- 2026-11-18 상태(2026-11-17 22:40 ~ 2026-11-18 01:00 KST 라운드,
  `claude/vision-gap-20261024`에 병합): Chat/Agent, 구독, 브라우저, computer
  use, Canvas, 디자인, 코딩/컨텍스트, portable 영역의 패키지가 병합됐다.
  `0b66e1b`에서 전체 회귀 225개 파일이 5,807건 통과, 실패 0건이었다.
  headless 검증에서 RT-01, CHAT-01, BRW-03은 통과했고 BRW-08/CNV-04의
  포커스 문제는 남아 있다. 실제 계정이나 실제 화면에서 검증한 항목은 없다.

### 2026-11-19 로컬 구현 기준

앞의 날짜별 기록은 당시의 상태다. 이후 Browser가 아니라 **Canvas가 보이는 상태**에서 라벨 편집·Board 저장·재열기를 확인했다. 이 결과를 실제 한글 IME나 모든 Browser 입력 포커스의 검증으로 확대하지 않는다. 일반 Agent DM의 원본 줄과 동의 이후 발언 재사용, Board의 공개 발언 전달은 [현재 조작 안내](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-local-guide)에 정리했다. 이 안내의 기준은 로컬 기능 브랜치 `feat/agent-memory-grounding-20261119`이며 정식 배포 상태를 뜻하지 않는다.

## Current Product Frame

EG-Desk is a live work surface that organizes durable work through a Board
rather than reducing work to a folder. A Desk is the active computer-like
surface and can contain transient unsaved work before it is retained in a
Board. A Board pairs the work objective with browser cards, files, chat,
agents, execution state, outputs, and context. Cards are views/runtime surfaces,
not the Board itself.

Core principles:

- 익숙한 브라우저로 바로 시작한다. 웹을 쓰다가 축소하면 방금 쓰던 페이지가 같은 Desk의 카드였음을 발견한다. 사람·기기·계정·Agent는 각각 설정하고 조합할 수 있지만, Desk를 열기 위해 그 조합을 먼저 완성할 필요는 없다.
- Treat Board as the work boundary and Card as the view/runtime form.
- Compose one answer across Chat and Canvas using each medium's own interaction grammar.
- Put spatial, visual, interactive, artifact, and playback expressions on Canvas while keeping conversational explanation complete in Chat.
- Let AI act on the same visible browser/canvas state the user can inspect.
- Prefer repeatable Firefox MCP verification scripts for UI/runtime changes.

## Source Documents

| Area | Current source |
|---|---|
| Firefox Shell documentation hub (active specs & archive map) | [`apps/firefox-ui-demo/docs/README.md`](../../apps/firefox-ui-demo/docs/README.md) |
| Public-facing whitepaper | [Production v8](../../docs/production/EG-DESK%20백서%20-%20Production_v8_한글.md) |
| Vision gap ledger (2026-10-24 code audit, current state per item) | [`EGDESK_VISION_GAP_LEDGER.md`](./EGDESK_VISION_GAP_LEDGER.md) |
| Interaction and orchestration contract | `ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md` |
| Interaction trace and acceptance coverage (non-normative; not runtime evidence) | `ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md` |
| Firefox shell strategy | `ideas/confirmed/FIREFOX_SHELL_STRATEGY.md` |
| Firefox shell roadmap | `ideas/confirmed/FIREFOX_SHELL_ROADMAP.md` |
| Desk/Board/Card runtime | `apps/firefox-ui-demo/docs/DESK_AGENDA_CARD_RUNTIME_MODEL.md` |
| Chat/canvas/agent layer | [대화와 캔버스의 현행 흐름](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-manual-start) · [이전안](https://github.com/QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space/blob/479f96d34da1695eaae86056415c1e08e4d77c7d/apps/firefox-ui-demo/docs/CHAT_CANVAS_AGENT_LAYER_MODEL.md) |
| Chat visual grammar | [채팅 카드 기준 §4.1](../../apps/firefox-ui-demo/docs/design/EGDESK_ANTI_SLOP_IA_CONTRACT.md) · [이전안](https://github.com/QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space/blob/479f96d34da1695eaae86056415c1e08e4d77c7d/apps/firefox-ui-demo/docs/CHAT_DESIGN_GRAMMAR_V1.md) |
| Viewport/HUD interaction | `apps/firefox-ui-demo/docs/VIEWPORT_LAYOUT_INTERACTION_MODEL.md` |
| Answer Briefing | `ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md` §8 and `ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md` `OBJ-038` / `AI-05`; legacy `apps/firefox-ui-demo/docs/CANVAS_RUN_PLAYBACK_MODEL.md` is superseded |
| AI canvas annotation | [책상 위 설명과 디자인 도구](../../apps/firefox-ui-demo/docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) · [이전안](https://github.com/QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space/blob/479f96d34da1695eaae86056415c1e08e4d77c7d/apps/firefox-ui-demo/docs/AI_CANVAS_ANNOTATION_LAYER.md) |
| Chat agent profiles | `ideas/confirmed/CHAT_AGENT_PROFILE_RUNTIME.md` |
| Browser agent observation runtime | `apps/firefox-ui-demo/docs/BROWSER_AGENT_OBSERVATION_RUNTIME.md` |
| Human-in-the-loop workflow await | `apps/firefox-ui-demo/docs/HUMAN_IN_LOOP_WORKFLOW_AWAIT_MODEL.md` |
| Historical browser-agent protocol (Electron-era) | Phase 0 아카이브/통합 완료(Git 이력 보존) -> 현행 정본 [`apps/firefox-ui-demo/docs/README.md`](../../apps/firefox-ui-demo/docs/README.md) 및 `apps/firefox-ui-demo/docs/BROWSER_AGENT_OBSERVATION_RUNTIME.md` 참조 |

## Decided Product Concepts

### Desk

Desk is closer to "computer / live work surface" than a browser profile or folder. One Desk can contain multiple browser profiles/accounts, files, chats, terminals, and cards. Switching Desk is closer to switching the working computer/work surface than changing a single project folder.

Desk has an automatic local recovery lifecycle distinct from Board
persistence. An unsaved arrangement may be restored after restart without
becoming a saved Board revision.

<a id="agenda"></a>
### Board

Board is the reusable work pairing. It can contain browser cards, file cards, chat cards, terminal cards, agent context, outputs, and workflow state. Nested Board is allowed as a work decomposition graph, but the UI should show the active slice instead of an infinite tree.

**Board는 장소다 (owner 2026-11-29).**
- Board는 대화가 일어나는 장소이자 그 장소를 보여 주는 화면이다.
- Board 안에 Board를 둘 수 있어서 장소도 층을 이룬다. 맨 위는 'OO회사'처럼 가상 개념의 최상위다.
- 장소는 물리적인 곳이 아니어도 된다. 회사 서버 스냅샷 같은 것은 장소가 아니라, 그 장소(회사)에서 이야기하는 대상이다.
- 라운드 i(2026-11-30)에서 Board 안 Board를 넣었다. 부모는 Board 본문의 `agenda.parentBoardId`에 두고, 저장 파일 버전은 그대로다. 깊이는 8까지이고 순환과 없는 부모는 저장소가 거절한다. [데이터 계약](../../apps/firefox-ui-demo/docs/DESK_AGENDA_CARD_RUNTIME_MODEL.md#board-tree)
- 카드 묶음(캔버스 그룹)은 그룹 안에 그룹이 되지만 Board가 아니다.

**Board 만들기는 시각적 흐름이다 (owner 2026-11-30).**
- 캔버스에서 카드를 둘러 영역을 그리면 그 자리가 Board가 된다. 이름은 영역 위에서 바로 쓴다.
- Board 영역 안에 영역을 그리면 Board 안 Board가 된다. 위쪽에는 지금 있는 장소가 'A사 › 전산'처럼 보인다.
- 지금의 '새 Board' 창(이름 입력, 화면 체크 목록, 저장)은 폼이라 이 흐름으로 바꾼다. 그 창은 Board를 '저장할 화면 목록'으로 다루고 Chat 대화·방을 저장하지 않는다. [지금 흐름 AG-01](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ag-01)
- 화면에 들어갈 이름과 문구는 이름 규칙대로 구현 때 정한다.
- 라운드 i 구현(플래그 `EGDESK_BOARD_DRAW`, 기본 꺼짐):
  - 선택 도구에서 Option+드래그로 영역을 그리고 제목 자리에서 이름을 쓴다. Enter는 확정, Esc는 취소다.
  - 기존 Board 영역 안에서 그리면 자식 Board가 되고, 위쪽에 'A사 › 전산'처럼 경로가 보인다.
  - Board를 열면 바로 아래 자식 Board도 함께 열린다. 왼쪽 레일 '+'와 'Board로 저장'도 그리기로 들어간다.
  - 꺼져 있으면 지금의 '새 Board' 창 그대로다.
  - Board 제목을 끌면 그 Board와 열려 있는 자손 Board의 영역·카드가 함께 움직인다. 정렬 안내선은 없고, 되돌리기 한 단계로 기록되지 않는다.
  - 라운드 j(2026-11-30, 같은 플래그): 왼쪽 레일이 계층을 보인다. 자식 Board는 부모 바로 아래에 들여 놓고(3단계까지), 버튼 이름과 설명에 'A사 › 전산' 경로가 들어간다. 펼치기·접기는 없다. 격리 실창에서 다시 띄운 직후에도 계층으로 보였다(플래그가 복원보다 늦게 와도 레일을 한 번 더 그린다).

### Card

Card is a view/runtime form. "Show it as a card" should be a first-class output mode, similar to "show it as a sheet" or "show it as slides." Browser, terminal, chat, file, report, and annotation cards are all card forms.

### Chat

There are two chat entry modes:

- Agent DM: 한 Agent에게 말하는 개인 채널이다. 공동 작업을 Board에서 이어도 DM 이력은 따라가지 않는다. 공유가 필요하면 대상·범위가 허용된 자료나 발췌만 별도로 연결한다.
- Board Thread: project/work-room chat attached to a Board. Multiple agents can participate like a group chat.

Chat should remain conversationally complete and avoid pasting artifact bodies
or raw execution traces. When Canvas carries the spatial/visual result, Chat
uses an appropriate explanation plus links/chips into that result.

Chat and Canvas are medium-specific projections of one answer. Chat keeps the
conversational explanation; Canvas carries spatial, visual, interactive, and
artifact-oriented expression. A result chip is a navigation affordance, not a
durable product object.

<a id="vision-agent-channels"></a>
### 한 Agent, 여러 대화 장소

Agent를 식별하는 질문은 ‘어느 창인가?’가 아니라 **‘누구의 경험으로 이어지는가?’**다. 성격·설정과 그 Agent에게 귀속된 이력이 연속성을 만든다. 프로필은 설정의 한 버전이고 활동 기록은 한 실행에서 일어난 일이다. 둘 중 어느 것도 그 자체로 인격체가 아니다. 같은 설정을 복사한 새 Agent가 원래 Agent의 약속이나 비공개 기억을 이어받지는 않는다.

1. **인격과 기억:** Agent는 이번 일에서 재사용할 수 있는 자신의 경험을 찾는다. 같은 Agent라는 이유로 다른 방의 원문이 열리지는 않는다(스위치 ON 기준 오른쪽 Agent 대화·프로젝트 맡기기 설계 정본은 [오른쪽에서 Agent에게 말 걸기](../../apps/firefox-ui-demo/docs/design/EGDESK_SIDE_AGENT_CHAT.md)를 따르며, 오른쪽 통합 대화와 보드 대화 원문 경계를 구분한다).
2. **몸과 환경:** 현재 Desk에서 허용된 화면·도구, 대화 장소와 듣는 사람을 먼저 정한다. 사이드바나 카드의 위치는 수신자도 권한도 아니다.
3. **판단:** 그 환경에서 무엇을 알고 무엇이 필요한지 판단한다. 내부 판단이나 작업 메모는 대화 발언이 아니다.
4. **행동:** 화면을 읽거나 변경할 때에는 그 대상에 실제로 위임된 권한을 쓴다. 결과는 해당 실행의 기록에 연결한다.
5. **대화:** 답은 받는 사람이 있는 채널에 그 Agent의 이름으로 보낸다. 사용자에게는 질문에 필요한 결론을, 요청하면 확인할 수 있는 근거를 준다. 시험 표식이나 엔진 진단을 Agent의 말처럼 붙이지 않는다.

**장소·DM·소유 (owner 2026-11-29).**
- Board 대화는 그 Board(장소)에서 일어나고, 그 Board에 있는 Agent가 참여한다. 장소가 그곳에 어떤 Agent가 있는지를 정한다.
- 한 Agent는 여러 Board에 동시에 있을 수 있다.
- DM은 장소에 속하지 않고, Agent를 대상으로 하는 대화다.
- Agent의 소유(누구의 Agent인가: 조직·개인)와 장소(어느 Board에 있는가)는 다른 관계다. 그래서 조합이 된다. 예: A사 소유 Agent 하나가 A사 Board와 B사 Board에 동시에 있고, 따로 그 Agent와 DM도 한다.
- 지금 코드와 다른 점(2026-11-29 확인):
  - 대화방 구성원은 사람이 화면에서 정한다(`threads`·`room_members`). 장소에서 나오지 않는다.
  - DM 기억 범위는 DM 하나(`dm:<대화 id>`)라, 같은 Agent와 나눈 다른 DM과 이어지지 않는다.

**Agent 두기와 DM·Board 연계 (owner 2026-11-30).**
- Agent를 장소에 두는 방법: 오른쪽 사이드바 친구 목록에서 Agent를 Board 영역에 끌어다 놓는다.
- 그 Agent가 어디까지 볼 수 있는지는 Agent 권한 설정이 정한다. 하위 Board에서 상위 Board가 보이는지도 고정 규칙이 아니라 이 설정을 따른다.
- Board 대화와 DM은 구분하되 연계한다. DM은 친구 목록에서 Agent를 골라 시작한다.
- DM에서도 Board를 일부러 막지 않는다. 결정 모델이 Agent 설정에 맞게 Board 맥락을 가져온다. 장소 이동은 대화 흐름으로 한다.
- 장소의 주제(예: 회사 서버 스냅샷)는 그 Board 영역에 이어져 보인다.
- 지금 코드와 다른 점(2026-11-30 확인):
  - Board Thread는 Board(장소)에 묶이지 않은 그룹 대화다. 만드는 길도 DM 메시지를 'Board Thread로 옮기기'로 옮기는 것뿐이다(채팅 목록에 만들기 버튼 없음).
  - Board 대화(Board Thread)에 붙는 Board 블록은 멤버와 최근 메시지 12개까지다. Board의 카드·자료는 들어가지 않는다.
  - Board 대화에서는 주제 기억 등 결정 모델 기능 6개가 꺼진다. [목록](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#context-layers)
  - 채팅 입력 단어와 맞는 저장 Board는 추천만 한다(최대 3개).
- 라운드 i 구현(2026-11-30, 플래그 기본 꺼짐):
  - Agent 두기(`EGDESK_BOARD_AGENTS`): 오른쪽 Chat 패널 맨 위 'Agent 두기' 칸에서 Agent를 Board 영역에 끌어다 놓는다. Board 본문 `agenda.agents`에 `{profileId, scope}`로 저장한다.
  - 영역 제목줄의 Agent 원을 눌러 볼 수 있는 범위(이 Board만·상위까지·하위까지·위아래 모두)를 고르거나 뺀다.
  - Agent 소유는 프로필에 한 줄로 저장한다. Agent 지침에는 넣지 않는다.
  - 장소 맥락(`EGDESK_PLACE_CONTEXT`): 턴 전 맥락 고르기가 그 Agent가 볼 수 있는 Board를 후보로 내고 결정 모델이 고른다. DM에서도 같다. [결정 모델 문서](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#context-layers)
  - Board 대화와 DM의 구분(같은 플래그): 채팅 카드가 어느 Board에 속하면 그 Board가 그 대화의 '이번 장소'가 된다. 오른쪽 패널의 DM은 장소가 없고, 그 Agent가 볼 수 있는 Board가 후보로 들어간다.
  - 실제 마우스로 끌어 놓는 동작은 라운드 j에 확인했다(Codebase Explorer를 A사에 놓음 → `agenda.agents`에 저장).
- 라운드 i·j에서 사람에게 보이게 더한 새 문구는 승인됨(2026-11-30, 사용자 결정 1).
- 라운드 l 구현(2026-12-01, 플래그 12개 모두 기본 꺼짐; 과거 `ROUND_L_FLAGS.md` 및 `ROUND_L_NEW_TEXTS.md`는 Git 이력에 보존). 실창 확인은 모두 미확인이다:
  - 온톨로지를 대화로 만들어 가기: 시스템 설명층만 씨앗으로 들이는 범위(L100, `EGDESK_ONTOLOGY_SEED_SCOPE=system`), MemBrain이 대화에서 대상과 지금 상태·계획 스냅숏을 만든다(L101, `EGDESK_MEMBRAIN_CREATE`). 같은 대상이면 새로 만들지 않고 기존에 잇고, 가정·질문·남의 일은 제안하지 않는다. 구성 요소 사이 참조 연결, 열린 계획의 `continues_from` 이동, 사실 메모(L114, `EGDESK_MEMBRAIN_FACTS`), 지난 상태 만들기(L117, `EGDESK_MEMBRAIN_PAST`).
  - 계획 시점(L112·L117, `EGDESK_MEMBRAIN_PLAN_TIME`): 결정 모델이 시점 표현과 기준을 고르고, 보낸 시각 기준일 때만 코드가 Asia/Seoul 달력을 계산한다. 계획 변경의 새 시점도 반영한다.
  - Board 주제 그래프(L103, `EGDESK_PLACE_TOPICS_GRAPH`): Board 주제를 장소 노드와 `discussed_at` 관측 연결로 온톨로지에도 쓴다.
  - Agent별 범위(L104, `EGDESK_ONTOLOGY_AGENT_SCOPE`): 공통 개념층과 Agent 전용 기록을 나눈다. 읽기는 공통층과 그 턴의 Agent 기록만이고, '공통으로 올리기'로 올린다.
  - 씨앗 왕복 도구(개발 도구): 내보내기·구조/의미 비교(L105), md → 살아 있는 DB 가져오기는 미리보기가 기본이고 적용은 되돌릴 수 있는 변경 하나다(L122).
  - 온톨로지 창(L109·L118, `EGDESK_ONTOLOGY_WINDOW_LOG`): MemBrain 기록과 되돌리기, 출처, 새로 만든 노드 표시, 논의된 장소, 계획 시점·사실·범위 보기.
  - 결정 모델: 제공자별 기준값과 대체 호출(L102, `EGDESK_DECISION_FALLBACK`), 비교 틀(L107)과 기준값·기본 제공자 자동(L110, `EGDESK_DECISION_PROVIDER_AUTO`), 설정 화면 제공자 상태와 키(L121, `EGDESK_DECISION_PROVIDER_UI`). 자세한 내용은 [결정 모델 문서](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#라운드-l-제공자별-기준값-대체-호출-비교-틀-설정-화면-플래그-모두-기본-꺼짐-2026-12-01).
  - Board와 Claude: 멤버 대화 상대를 (방, Agent) 단위로 묶고 지난 발언 재사용을 Board 허락으로 켠다(L106, `EGDESK_BOARD_CONSENT`). Claude Board 멤버가 지목 순서로 답하며 앞 답을 읽는다(L111, `EGDESK_CLAUDE_BOARD_PEERS`). 늦게 시작하는 멤버가 방 화면에 나온다(L124). 일회성 Claude 대화가 턴 사이에 유지된다(L108, 라운드 k 플래그 `EGDESK_CLAUDE_FORK_EPHEMERAL`의 고침).
  - 라운드 k에서 남았던 결정은 권장값으로 닫았다(2026-12-01): 새 문구 승인, 자료 없는 일반 Claude 대화 답 숨김은 Codex와 같게(`EGDESK_CLAUDE_PLAIN_DRAFT_CHECK=codex`), Board 멤버 대화 상대는 (방, Agent) 단위 허용, 바깥 MCP는 이번 범위 밖.
- 라운드 k 구현(2026-11-30, 플래그 모두 기본 꺼짐. 새 문구는 승인됨(2026-12-01, 사용자 기본값 승인)이고 [한곳에 모았다](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#라운드-k-새-문구승인됨)):
  - 결정 3: 결정 모델 제공자에게 가는 장소 글은 Board 이름(경로)과 '이 장소의 주제' 줄뿐이다. 카드 이름·메모는 뺐고, 엔진에 붙는 글은 그대로다.
  - 결정 4: 계획 변경(시간선 전이) 확신 기준만 0.80으로 올렸다(다른 기준값은 그대로).
  - 결정 5(`EGDESK_ONTOLOGY_SELF_SKIP`): 온톨로지 자기 설명 문서(ontology·projection 층, 각 층의 뿌리 문서 type = layer)는 턴 전 후보에서 뺀다.
  - 결정 6: 계획 '변경'이면 MemBrain이 글뿐 아니라 구조 연결(occurrence)도 고친다. 되돌릴 수 있다.
  - 결정 8(`EGDESK_BOARD_THREAD_BIND`): Board Thread에 Board id를 저장해 한 Board에 묶는다. 묶이면 그 Board가 이번 장소다.
  - 결정 9(`EGDESK_BOARD_CONSENT`): Board 대화에서 꺼진 결정 모델 기능 6개 중 2개(브라우저 눈치 판정, 결정 모델 빠른 경로)를 Board 단위로 허락할 수 있다(`agenda.consent`).
  - Claude 엔진 동등성(EG-Desk 안의 채팅 엔진을 Claude로 시험하고 틀리거나 빠진 것을 고쳤다): 분기와 기록 없이 시작(`EGDESK_CLAUDE_FORK_EPHEMERAL`), MemBrain 일회성 턴과 본문 쓰기(`EGDESK_REMEMBER_ENGINE`), Board Thread의 @Agent·Lead 라우팅(`EGDESK_CLAUDE_BOARD`), 결과 게시·브리핑(`EGDESK_CLAUDE_PUBLISH`), Browser 섞어 보내기(`EGDESK_CLAUDE_BROWSER_MIXED`), 턴 기억(pruneHeld·previousReply 엔진 무관화), Agent DM 도구 한도(`EGDESK_CLAUDE_AGENT_DM`, 걸 수 없으면 보내지 않고 안내), 초안 수정 턴(`EGDESK_CLAUDE_DRAFT_REVISE`).
  - 새 플래그(모두 기본 꺼짐): `EGDESK_ONTOLOGY_SELF_SKIP`, `EGDESK_BOARD_THREAD_BIND`, `EGDESK_BOARD_CONSENT`, `EGDESK_CLAUDE_BOARD`, `EGDESK_CLAUDE_FORK_EPHEMERAL`, `EGDESK_CLAUDE_DRAFT_REVISE`, `EGDESK_CLAUDE_AGENT_DM`, `EGDESK_REMEMBER_ENGINE`, `EGDESK_CLAUDE_PUBLISH`, `EGDESK_CLAUDE_BROWSER_MIXED`.
  - 남은 결정: Board 멤버 audience 규칙, P1 빈 답 규칙(검사에서 걸려 게시되지 않은 답이 화면에 아무 글도 남기지 않는 문제, 정책 유지 중), Board 허락 나머지 4기능(topicReuse·topicSave·pastSpeech·evidenceRead).
- 라운드 j 구현(2026-11-30, 플래그 기본 꺼짐):
  - 대화 흐름으로 이동(`EGDESK_PLACE_CONTEXT`): 결정 모델이 그 턴에 Board(`place:<id>`)를 붙였고 그 Board가 지금 작업 중인 Board가 아니면, 답 아래에 'Board A사로 이동' 칩이 뜬다. 누르면 왼쪽 레일과 같은 동작으로 그 Board로 간다(닫혀 있으면 열고 간다). 화면을 저절로 옮기지는 않는다.
  - 격리 실창: A사 채팅 카드에서 "이 Board에 지금 어떤 카드와 Agent가 있는지" 물으니 place 항목이 0.961로 붙고 칩이 떴다. 누르니 A사로 이동하고 칩이 숨었다. "회사 서버 지금 뭐로 돌아가?"에서는 place 항목이 0.299로 붙지 않아 칩도 없었다.
  - 장소의 주제(`EGDESK_PLACE_TOPICS`): 그 Board에서 끝난 턴에 결정 모델이 붙인 온톨로지 항목(개념, 스냅샷)을 그 Board의 주제로 기록한다. 영역 머리줄(Board 이름·Agent 원 옆)에 칩을 4개까지 보인다('회사 서버 · 현재', 시점을 모르는 개념은 이름만). 처음에는 영역 안 40px 아래에 그렸는데, 바로 아래 놓인 카드에 가려 머리줄로 옮겼다. 누르면 온톨로지 창이 그 개념이나 스냅샷으로 열린다. 다음 턴에는 그 장소 후보 요약 앞에 '이 장소의 주제: …' 줄이 붙어 결정 모델이 참고한다. 기록 자리는 Desk 저장소 `store_meta`의 `place_topics:<boardId>`라 턴마다 Board revision이 늘지 않는다. [데이터 계약](../../apps/firefox-ui-demo/docs/DESK_AGENDA_CARD_RUNTIME_MODEL.md#board-tree)
  - 격리 실창에서 찾아 고친 것: 플래그를 켜면 채팅 카드 본문이 통째로 비던 오류(이동 칩 줄이 아래에서 선언되는 값을 먼저 읽음), 다시 띄운 뒤 레일 계층과 주제 칩이 안 보이던 문제, 스냅샷 주제가 빠져 칩이 모두 '시점 불명'이던 문제, '회사 서버 · 현재현재' 중복 표기.
  - 남은 점: 결정 모델이 온톨로지의 자기 설명 문서(Time Facet, Time Axis 등)도 붙여 주제 칩에 섞인다. Board Thread는 여전히 Board에 묶이지 않는다(채팅 카드가 속한 Board가 장소다).

`@A @B`로 같은 방에서 물으면 두 DM에 복사하는 것이 아니다. 두 Agent는 먼저 지목된 쪽이 답을 마칠 때까지 기다리지 않고 각자 생각을 진행한다. 이미 공개된 상대 발언이 자기 턴에 도착하면 하던 일을 이어가며 답할 수 있어야 한다. 접수는 읽음·동의가 아니며 자동 토론 횟수나 합의를 약속하지 않는다. [공개 발언과 진행 중인 턴의 계약](./EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-room-speech)

### Agent Runtime

Agent profile config is runtime context, not visible chat content. Current seeded profiles:

- `conversational-coding`
- `tool-operator`
- `coding-project-manager`
- `codebase-explorer`
- `implementation-worker`
- `review-verifier`

The current Codex SDK path has no dedicated system-prompt field, so EG-Desk sends profile/system prompt data as an application runtime-context envelope before the user message.

### Browser Agent

Browser cards should expose AI-observable state and action history. After an AI action, DOM/title/focus changes should be summarized back to the agent instead of forcing the model to rediscover the page from scratch every time.

**판정과 실행:** 채팅에서 추론하기 전에 호스트가 허용된 자료·시점·응답 유형을 보기로 내고 Decision Model이 관련 항목을 고른다. 브라우저에서도 현재 화면에서 가능한 정형 동작을 먼저 고른다. 새 문장·계획·시뮬레이션 설명이 필요할 때에는 추론 모델이 맡는다. 모델의 선택을 실행하기 전에 호스트가 대상·권한·변경 여부를 검사한다. 이 분업은 목표다. 현재 일반 Chat은 문맥 선별을 켜도 최종 답변을 만드는 모델을 건너뛰지 않는다.

<a id="vision-subscription-routing"></a>
**구독을 연결한 사용자의 비용 원칙:** 판정은 별도로 허용한 Decisions API 키로, 생성·서술형 추론은 **항상 그 실행에 선택한 구독 계정의 사용량**으로 처리한다. 답변뿐 아니라 요약·초안·백그라운드 교훈 제안에도 같은 기준이 적용된다. 적용 가능한 API 크레딧은 API 측 혜택이지 추론의 비용 경로를 바꾸는 권한이 아니다. 구독 인증·한도가 막히면 이유를 알리고 해당 생성을 보류한다. 유료 생성 API나 다른 계정으로 우회하지 않는다. [현재 경로와 남은 차이](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#billing-boundary)

### Human-in-the-Loop Await

AI workflows should support dependency-aware Await states. When an upstream
agent task completes with the required evidence and approvals, dependent tasks
should become ready and start automatically. OAuth/login handoffs,
terminal/browser events, file arrival, and user action are possible dependency
conditions, not the definition of Await. Manual "continue" remains a fallback,
not the default path.

### Ontology Runtime and View

Ontology is the system model that organizes agent context, relations, state,
constraints, actions, and evidence. The current Ontology Desk Window visualizes
and helps inspect/co-design that model; it is not a primary workflow in which an
agent or end user manually manages the ontology.

**저장과 지금 쓰임 (2026-11-29 확인).**
- 운영 원본은 프로필별 SQLite(`ontology.sqlite`)다. `ontology/**/*.md`와 `graph.json`은 처음 넣을 때 쓴 씨앗이고, 그 뒤로 서로 맞추지 않는다. [저장 경계](../../apps/firefox-ui-demo/docs/ONTOLOGY_SQLITE_STORAGE.md)
- Desk의 온톨로지 창은 이 원본을 브리지로 읽어 그리는 보기다. 창과 온톨로지 자체는 다르다.
- 지금 구현된 쓰임은 보관·검사와 읽기(창, 결정 모델의 맥락 후보)다. 라운드 j에 MemBrain 쓰기를 플래그 뒤에 넣었다(아래). Agent별 적용은 없다.
- 갱신은 MemBrain의 백그라운드 추론 모델이 맡는다(owner 2026-11-30). 예: Board에서 "서버 랙으로 옮겼어"라고 하면 회사 서버 스냅샷의 '현재'가 바뀐다.
- 라운드 j 구현(플래그 `EGDESK_MEMBRAIN_ONTOLOGY`, 기본 꺼짐): 결정 모델이 그 턴을 계획 변경 보고(`answer_type: timeline_update`)로 보면 답 아래에 확인 줄이 뜬다('"회사 서버 · 미래"를 현재 상태로 올릴까요? …', 확인·닫기). 어느 계획이 어떻게 됐는지(완료·취소·변경)도 결정 모델이 고른다. 확인하면 MemBrain 백그라운드 작업이 그 대화의 구독 엔진으로 새 글을 쓰고, 검사한 뒤 한 트랜잭션으로 적는다. 끝나면 '반영했습니다'와 '되돌리기'가 보이고 열린 온톨로지 창을 다시 읽는다. [저장 경계](../../apps/firefox-ui-demo/docs/ONTOLOGY_SQLITE_STORAGE.md#membrain-write-path)
  - 완료는 미래 스냅샷을 현재로 올리고 이전 현재를 과거로 남긴다. 취소는 계획을 취소된 과거로 옮긴다. 변경은 계획 스냅샷의 글만 고친다.
  - 격리 실창(2026-11-30 17:32~17:35): "회사 서버를 서버 랙으로 옮겼어." → 확인 → 약 17초 뒤 '반영했습니다' → 되돌리기 → 기록을 뺀 그래프가 원본과 같았다. "회사 서버 계획 변경: 서버 랙 대신 NAS로 가기로 했어. 아직 옮기진 않았어." → 계획 글만 고침 → 되돌리기도 같았다. 18:46 새 DM에서 "회사 서버 이전 계획은 취소했어." → 확인 1초 만에 계획이 취소된 과거로 → 되돌리기도 같았다.
  - 남은 점: 변경은 글만 고쳐서 구조(계획 스냅샷의 '서버랙' 연결)와 글이 어긋난다. 자연스러운 문장의 확신이 기준 0.85에 자주 못 미쳤다(0.843, 0.826, 0.810). 그때는 확인 줄이 뜨지 않는다.
- Board와 온톨로지의 연결은 라운드 j의 '장소의 주제' 기록뿐이다(플래그 `EGDESK_PLACE_TOPICS`). 그 Board에서 결정 모델이 붙인 온톨로지 항목을 Desk 저장소에 적고, 온톨로지 그래프에는 쓰지 않는다. 온톨로지의 'Board' 개념(`egdesk.agenda`)은 제품 기능 설명이지 실제 Board 하나하나가 아니다.

<a id="vision-membrain"></a>
### MemBrain: Agent 기억을 구성하는 기술

MemBrain은 Agent 기억을 구성하는 기술의 이름이다(owner 2026-11-29). 기억을 넣고, 고르고, 지금 질문에 맞게 다시 읽는 일을 포함한다. 온톨로지 전체의 새 이름은 아니다. 온톨로지의 시점·출처 축을 써서 Agent가 **언제의 일이고, 무엇에 관한 말이며, 어떻게 아는지** 구분해 답하게 한다. 화면 이름은 따로 둔다(지금은 '주제 기억'). 공개 명칭으로 쓸 때는 같은 이름의 영업 CRM `Membrain`과의 혼동을 다시 본다. 온톨로지 갱신도 MemBrain의 백그라운드 추론 모델이 맡는다(owner 2026-11-30). 파일 전체를 ‘과거/현재/미래’ 한 칸에 넣지 않는다. 질문의 ‘지금’이 한 시간인지 한 해인지는 호출하는 쪽에서 정한다. 같은 기록에서도 물리적 대상, 그 대상을 나타내는 디지털 장부, 미래 계획과 가정은 다를 수 있다. 과거임은 알지만 날짜를 모르는 사건, 별도 공지까지 유효한 조건, 시기 미정인 미래 계획, 시점 자체가 미상인 정보도 구별한다.

- **같은 대화에서 큰 주제로 돌아오기(로컬 Codex Agent DM):** 한 DM에서 다른 일을 잠시 다룬 뒤 돌아오면, 이번 요청을 원래 주제에 연결하고 답에 필요한 상위 목적과 하위 결정만 골라 붙일 수 있다. ‘어느 주제에 속하는가’와 ‘어느 앞선 대화가 지금 답에 필요한가’는 별개다. 무관한 곁가지를 이번 추가 입력에서 빼도 채팅 원문이나 기존 엔진 이력은 바뀌지 않는다. Decisions를 켜는 것과 이전 대화를 그 서비스로 보낼 수 있게 하는 것은 별도 동의다. [Decisions에 전달되는 내용](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#membrain-turn-wire) · [같은 세션 토픽 트리와 권한 계약](./EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-session-topic-tree)
- **시간 범위(설계):** 먼저 원문과 연결된 대화에서 *무슨 일의 언제*를 묻는지 해석한다. 인용 속 ‘다다음 주’의 기준은 오늘이 아닐 수 있다. 기준 사건·표현·시간대가 정해진 뒤에만 코드가 달력을 계산한다. 월·일·시 재귀 문항은 기본 경로가 아니다. 시간 해석은 어느 기록을 찾아야 하는지도 정한다. 예전 사용량 보고를 인용해 ‘그때 빠른 모드를 썼어?’라고 물으면 인용의 원래 세션과 당시 실제 실행 기록을 찾는다. 현재 작업자 목록으로 과거를 추정하지 않으며, 원본을 볼 수 없거나 실제 모드 기록이 없으면 확인할 수 없다고 답한다. [과거 실행을 묻는 사용자 예](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-quoted-usage-time) · [시간 선별 예시](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#temporal-refinement)
- **근거:** 파일·발언의 정확한 버전과 구간은 원본이고, 기억 조각은 거기서 다시 쓸 한 주장·결정·교훈이다. 누가 언제 그렇게 말했다는 확인과 그 말이 현실과 맞는다는 확인을 나눈다. 실사 보고와 전언, 전표와 실제 인수, 계산과 추측은 같지 않다. 절차서는 그때 실행됐다는 증거가 아니고 복사본은 두 번째 관측이 아니다. 질문이 장부 기재를 묻는지 현재 현물을 묻는지에 따라 필요한 만큼 근거를 거슬러 올라간다.
- **선택과 생성:** 검색뿐 아니라 입력도 보기가 있으면 객관식이다. 호스트가 원본을 고정하면 Decision Model이 허용된 구간·분류 또는 ‘해당 없음’을 고른다. 사람이 완성한 조각에도 생성 작업자는 필요 없다. 여러 기록에서 원문에 없는 조건·교훈을 작성할 때만 생성형 작업자가 근거를 붙인 초안을 낸다. 비동기 실행이 저장·공유 권한을 뜻하지 않는다.
- **저장과 정정:** 호스트만 동의, 대상 Agent·소유자·방, 원본 버전·범위, 중복을 확인해 등록하거나 보류한다. 후속 확인은 이전 판단을 덮지 않고 연결한다. 회의록의 ‘금요일 출고 예정’과 나중 전표의 ‘출고 처리’는 둘 다 남으며 수취 완료를 뜻하지 않는다. 장기 보존·다른 채널·외부 서비스에 넘기는 일에는 각각 맞는 권한이 필요하다.
- **답의 길이:** 9시 실사 30개에서 2개가 출고됐고 10시까지 다른 변동이 없다는 근거가 있다면, 10시에 ‘지금 몇 개야?’의 답은 ‘지금 28개예요.’다. ‘왜?’에 실사와 출고를 설명한다. 기간이 비거나 출고가 예정뿐이면 그 차이를 숨기지 않는다.

**현재와 목표:** 로컬 기능판의 일반 Agent DM에는 파일 버전·줄 등록과 별도 동의 이후 최근 발언 12개를 연결하는 기능이 있다. 같은 세션의 토픽 연결은 기존에 연결한 Codex의 일반 Agent DM에서만, Decisions `[사용]` 및 API 키에 더해 그 DM에서 별도로 허용한 경우에 적용한다. 허용 이후에 완료·확정된 사용자 메시지와 최종 답변 쌍을 최대 96개까지 참조하고, 새 턴의 주제 소속과 필요한 선행 대화의 관계를 그때그때 추가한다. 트리 전체를 다시 판정하거나 이전 채팅을 소급 등록하지 않으며, 본문 사본도 만들지 않는다. 외부 Decisions는 허용 범위에서 앞선 발언쌍 원문과 새 사용자 메시지를 받아 맥락을 선별할 수 있지만, 실제 답변은 선택한 구독이 작성한다. 범용 기억 조각 등록 API, 새 교훈을 만드는 백그라운드 작업자, 정정 관계의 자동 관리·장기 승격은 설계다. [기억 계약](./EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-membrain) · [같은 DM에서 주제 이어가기](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-local-topic-tree)

<a id="vision-board-cross-agent"></a>

### 사람·기기·계정·Agent를 따로 조합한다

누가 요청하는지, 어느 PC에서 실행하는지, 어느 AI 계정이 비용을 부담하는지, 어느 업무 계정이 자료를 읽는지는 독립적이다. 로그인과 Agent 기본 설정을 관리하고, 실제 실행 조합을 확인할 수 있어야 한다. 쓸 수 없는 계정을 다른 사람의 계정으로 조용히 대체하지 않는다. 브라우저 쿠키나 CLI 로그인은 Agent의 성격·기억이 아니다.

**두 가지 협업 출발점(설계).** 내 기존 Board의 일부를 상대에게 열어 주는 방식과, 어느 쪽의 개인 Board에도 들어가지 않고 **둘이 공용 Board를 새로 구성하는 방식**을 구별한다. 후자는 각자 고른 카드·자료·상대에게 허용한 Agent 역할을 업무별로 모으는 것이다. 각자의 Desk·로그인은 남고 새로 붙인 배치와 공동 산출물에는 별도의 공개·보존 조건이 적용된다. 한 사람이 먼저 제안하거나 실행 PC를 제공했다는 이유만으로 다른 사람의 원본이나 공용 Board 관리권을 얻지는 않는다. [주문 317을 둘이 시작하는 예](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-joint-board-start) Agent 설정 사본 가져오기, 소유자가 공개한 발췌로 한 번 질문하기, 사람의 실시간 초대는 서로 다르다. 같은 Board에서 일해도 원본 파일·메일·자격 증명·발송 권한을 나눠 갖지 않는다. [현재 가능한 파일 교환과 한계](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-local-share)

**현재와 다음 단계:** [서로 다른 사람의 Firefox에서 같은 공용 Board 열기](../../apps/firefox-ui-demo/docs/JOINT_BOARD_RUNTIME.md)는 텍스트 자료·수신자·회신까지 연결했다. [표시 구성을 Decision Model이 선택하는 안](../../apps/firefox-ui-demo/docs/DECISION_MODEL_CONTEXT_SETUP.md#board-presentation-choice)과 [팀 호스트 미니앱 한 인스턴스를 카드로 쓰는 안](../brainstorming/MINI_APP_ECOSYSTEM.md#npx-sharing)은 설계/격리 검증이며 제품에서 자동 실행하지 않는다.

**협업 목표: 같은 보드 안에서도 누구의 브라우저와 누구의 Agent를 쓰는지 보인다.** 배치를 함께 편집하거나 발표자의 시점을 따라가는 데에는 업무 사이트 화면 전송이 필요하지 않다. 반대로 상대가 로그인해 둔 카드에서 허용한 조회만 맡기거나, 그 카드에 입력 중인 내용까지 함께 보거나, 잠시 조작을 넘기는 일도 선택할 수 있어야 한다. 초대 자체가 이 중 하나로 정의되거나 전부를 허용하는 것은 아니다. 로그인은 실제 실행 기기에 남는다.

민재가 서윤의 정산 Agent로 **민재의 주문**을 검토하고, 동시에 서윤은 민재의 검수 Agent에 **서윤의 주문**을 맡길 수 있는 것이 목표다. 같은 Agent에게 **상대의 로그인된 주문**을 맡기는 것은 별도 범위다. 사용자에게는 ‘누가 부탁했나, 누구의 Agent가 어느 계정에서 무엇을 하나, 답은 누가 받나’가 드러나야 한다. 상대의 개인 대화·기억·구독을 통째로 빌리는 방식은 아니다. 원격 사람 초대, 카드 화면 동시 시청과 사람 간 Agent 직접 호출은 현재 로컬 기능이 아니다. [같은 사이트를 다르게 보는 사용 예](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-shared-card-agents) · [상태와 실행 권한의 기술 경계](./EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-board-cross-agent)

**협업의 입구는 각자의 Desk에 둔다(목표).** 초대받아 참여하든 둘이 새 보드를 만들든, 허용된 카드는 각자의 기존 Canvas에 이름 있는 한 영역으로 보인다. 상대의 개인 Desk나 채팅방으로 옮겨 가는 것이 아니다. 보드 전체에 참여한 사람이 다음 날 왼쪽 목록에서 다시 열 수 있게 하는 것은 UI 제안이며, 카드만 전달받은 사람에게는 그 카드 밖의 자료나 비공개 보드 이름이 보이지 않아야 한다. 승인된 Desk 안에서 자료를 공개받은 사람이 곧바로 일할 수 있게 한다. 시연자의 역할 선택이나 다음 단계 안내가 업무보다 먼저 보이지 않게 한다. 전표를 앞으로 당기고 개인 메모를 밀어 둔 자리 자체가 일의 맥락이다. 창 크기나 포커스에 맞춰 책상을 자동 정렬하지 않는다. [입장·재진입 매뉴얼과 현재/제안 구분](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-board-entry-doors)

**새 사람이 들어와도 필요한 일만 넘긴다(목표).** 물류 담당 지우가 두 사람의 공용 Board에 합류해도 주문 원본이나 두 수량의 차이는 따라오지 않는다. 별도로 받은 배송 건을 자기 Agent나 사용이 허용된 동료 Agent와 처리하고, 허용된 수신자에게 집하 상태만 회신할 수 있어야 한다. [누가 무엇을 보는지 직접 비교하는 가상 예](../../sketches/board-collaboration-rehearsal/README.md)

### Coding Surface

Terminal is an agent execution substrate and optional expert/debug view. The
primary user-facing coding experience should support project/folder, file tree,
editor/viewer, diff, and run/test/review results. Non-trivial implementation
design starts with current official documentation, active reference
implementations, the local `references/` library, and verified license evidence.

### Viewport/HUD/Minimap

Viewport HUD should reflect the Board or maximized card currently in view. When a card is maximized, HUD should hide and return only on specific user actions. The minimap is desk-level navigation: its viewport box must be draggable like RTS minimaps, and its world bounds should adapt to the sparsity of cards and Boards.

## Development Todo

Organization use extends the existing one Desk/Canvas with multiple Boards;
departments or locations do not by themselves introduce new Desks, workspaces,
or Canvases. The [organization delivery sequence](./EGDESK_VISION_GAP_LEDGER.md#org-delivery-priority)
is the single proposed ordering for these increments; P0-P2 below group backlog work and
do not replace that sequence. The [organization use](./EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-org-use)
and [execution contract](./EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-org-execution)
describe the corresponding behavior and safeguards. These items describe
planned product capability, not proof of implementation or operational
validation. Continue unfinished individual-client Chat, Browser, File, and
other work as well: sharing or adding a host alone does not complete the product.

### P0 - Active Stabilization

- [x] Seed chat agent profiles and attach them to Agent DM / Board Thread runtime.
- [x] Send chat profile/system prompt through the Codex bridge runtime-context envelope.
- [x] Add profile chips/tool-mode chips to chat thread UI.
- [x] Add Firefox MCP verification for chat profile payload, visible chips, HUD fit, and bubble overflow.
- [x] Add browser agent observation and action history for browser cards.
- [x] Add dynamic minimap viewport box and drag navigation.
- [ ] Persist chat profile selection across browser restart and Board restore.
- [ ] Add UI for viewing/editing full agent profile/system prompt config in a canvas settings panel.
- [ ] Add Board Thread routing affordance from Agent DM: move to thread, tag user in thread, or return to DM.
- [ ] Add result-card creation from chat summary/result chips.
- [ ] Add Prezi-like canvas run playback with step comments that can be inserted into the next chat message.
- [ ] Add dependency graph/task state registry and automatic downstream start; model user-action awaits as one dependency-gate type.
- [ ] Make the local request-to-result flow dependable, including safe local
  writing and saving: bind the intended resource, account and action,
  distinguish a draft or request from an observed result, and retain enough
  state for a user to inspect or correct it. This local client work continues
  alongside organization-sharing increments.
- [ ] Bind authorization and attribution to distinct employee, requesting PC,
  executing PC, Agent, AI Engine account, site/service account, resource and
  action identities. A shared account may be used only within its permitted
  terms and does not establish an employee's identity. Each organization
  configures its own registered PCs and allowed role combinations; collecting
  every company's list is not a prerequisite for general product development.
- [ ] Enforce effective access before search, read, context assembly, summaries,
  titles, tool results and subagent delegation, and at the actual file, shell,
  browser and service boundaries. A visible permission tag or Agent prompt is
  not an enforcement mechanism; unauthorized data must not enter results or
  Agent context through another path.
- [ ] Preserve authorized work evidence and conversation history with original
  and derived records, attribution, attachments and correction history
  distinguishable. Search, sharing, retention and recovery must respect the
  applicable access and privacy policies; a portable export alone is not a
  complete organizational backup.
- [ ] Design and implement the first authorized two-PC, read-only sharing slice
  around a designated, registered PC with a supported OS and the required host,
  coordinator and store capability. Keep host/coordinator/store roles distinct
  from executor roles, even when co-located; another PC connects only within
  granted scope. Common Wi-Fi neither grants access nor automatically makes a
  PC a host. From this first slice, require a basic backup and tested restore,
  an explicit unconfirmed state after connection loss, and safeguards against
  blindly repeating an execution whose outcome is unknown. Actual remote
  infrastructure remains subject to the existing approval gate.

### P1 - Browser Control

- [x] Basic browser controls: navigate, back, forward, reload, stop, home, duplicate, copy URL.
- [x] Browser agent snapshot/action APIs.
- [x] Action history API and event emission.
- [x] DOM-change notification summaries after AI/browser actions.
- [ ] Browser control toolbar polish: predictable icons, disabled states, tooltips, focus behavior.
- [ ] Separate content/canonical-resource deduplication from profile/account execution context in SourceRef and Browser Card focus behavior.
- [ ] OAuth/window.open popup flow regression suite.
- [ ] Detect OAuth/browser completion events for Await Token satisfaction.
- [ ] For external actions, distinguish prepared, awaiting approval, requested,
  executed, verified and unconfirmed states. Apply the selected per-action
  approval or bounded standing delegation before acting; bind the target and
  account, then read back the actual destination before reporting completion.
  Do not retry an action with an unknown outcome as if it had failed.
- [ ] 브라우저 작업 절차 기억(임시 이름): 완료·검증된 목표의 단계를 값 없이 남기고, 다음 같은 요청에서 결정 모델의 첫 후보로 쓰고, 결과로 고친다. 권한은 매번 그 대화의 사람 말에서만. 설계 제안: `apps/firefox-ui-demo/docs/BROWSER_TASK_PROCEDURE_MEMORY.md`(2026-11-27 소유자 요청, 미구현).

### P1 - Canvas and Viewport

- [x] Shape tools: square, ellipse, line, arrow, pen (freehand), label, highlight; select is its own Dock tool. Arrow, pen, label and highlight share selection, move, delete and Board save/restore with the original shapes; covered by unit tests, while the Firefox run of `apps/firefox-ui-demo/scripts/verify-firefox-mcp-shapes.mjs` is still pending.
- [x] Card maximized/fullscreen behavior with HUD hiding.
- [x] HUD viewport fit checks.
- [x] Board region visual distinction on infinite canvas: faint solid edge, 14px corners, icon + name, actions in [⋯], 24px padding and 36px title row, 2px edge and `현재 Board` on the active Board, unsaved mark, and a far-zoom name chip; the top bar follows the Board on screen (`이름 · +N`, `Board 없음`). Unit-tested; the Firefox run of `verify-firefox-mcp-first-use-board.mjs` is still pending.
- [ ] Card placement policy: empty-space search, active Board placement, unsaved changes guard.
- [ ] Canvas output follow-up mode: temporal/spatial steps, camera movement, annotations, and comment anchors.
- [ ] AI canvas annotation mode: draw boxes/arrows/labels over cards or screenshots.
- [ ] Add quiet, always-available CPU/RAM/disk/network monitoring with small circular indicators in EG-Desk; distinguish host/app scope, meaningful units, and stale/unavailable samples. [UX proposal](../../docs/references/design-synthesis/egdesk-ux-realization-proposals.md#ux-resource-monitor) · [Technical contract](./EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#impl-resource-monitor). Placement, default scope, sampling cadence, thresholds, and history retention remain unselected; not implemented.

### P1 - Chat UX

- [x] KakaoTalk-like message metadata outside bubbles.
- [x] Agent DM / Board Thread split.
- [x] Profile and tool-mode badges.
- [ ] Profile detail peek: plan/run/action/context layers from avatar/profile interaction.
- [ ] Canvas-linked result chips for long outputs.
- [ ] Thread/session badges: `Resumed`, `Fresh`, `Forked`, `Stateless`.
- [ ] Multi-agent participant state in Board Thread.
- [ ] Support a cross-department request and the minimum approved result in the
  existing Board/Chat flow. Share only the information the receiving role is
  allowed and needs to see, rather than exposing the source department's full
  files, conversations or working context by default.

### P1 - Context, Recovery, and Coding UX

- [ ] Separate saved Board revisions from the automatically journaled Desk recovery surface.
- [ ] Resolve run context from explicit selection, best-matching Board, transient Desk grouping/layout, visible resources, and account/permission scope.
- [ ] Make the selected run context inspectable and correctable without exposing the whole Desk by default.
- [ ] Research current project/file/editor/diff/test-result frameworks and active implementations before selecting the coding-surface integration path.
- [ ] Add user-facing project/folder, file tree/search, editor/viewer, diff, and run/test/review result surfaces; keep terminal as an optional expert/debug view and agent substrate.
- [ ] Support saving permitted changes to the intended existing file on the
  intended PC, preserving required format and history and reading the result
  back from that same target. Apply the file safety contract and the owner's
  outstanding choice on concurrent-write protection; never silently substitute
  another PC's same-named file or treat a draft as a saved original.

### P2 - Runtime/Packaging

- [ ] Clean-profile boot verification gate.
- [ ] Portable EGDesk packaging path.
- [ ] Rust helper consolidation for terminal/PTY/native functions.
- [ ] Bridge restart/reconnect UX without noisy user-facing diagnostics. Screen side done 2026-10-24 (unit-tested, not yet run in Firefox): Chat says `다시 연결 중…` during the first quiet retries, then `연결이 끊겼습니다` with one `다시 시도` button; the raw transport error and timing sit under a folded `자세히`; `/v1/state` `bridge.sourceMismatch` shows `브리지 버전이 맞지 않습니다 · 다시 시작 필요`. The bridge side landed in `1143240` (app-server reconnect backoff, `/v1/state` `bridge` build fields, launcher restart of a crashed bridge). Still open: the overlay does not send its expected build (`X-EGDesk-Overlay-Build`) yet, so the mismatch line cannot fire, and none of this has run in Firefox.
- [ ] Terminal/browser/auth/file watcher bus for cross-app workflow sync.
- [ ] Local persistence schema decision: SQLite-first with possible PocketBase/Convex sync bridge later.
- [ ] Add a Desk-visible host-activity view and control-lease model for computer-use that occurs outside native Desk Windows.
- [ ] Prefer isolated app/desktop execution for global pointer/keyboard computer-use; require explicit handoff before controlling the user's active desktop.
- [ ] Keep remote host-activity streaming, identity, and authorization behind the external-infrastructure approval gate.
- [ ] Extend the initial shared slice to multiple authorized executors and
  explicit handoff, reconnect and recovery across PCs. Preserve the actual
  actor, target, account and last confirmed result; distinguish transferred
  context from resumed execution. Automatic host succession is a later
  extension, not a substitute for the first slice's basic backup, restore and
  unknown-outcome protections.

## Documentation Rule

When a product decision becomes implementation-relevant, update one of these:

1. This file, if it changes product direction or backlog.
2. A focused `apps/firefox-ui-demo/docs/*` doc, if it specifies runtime/UI behavior.
3. A focused `ideas/confirmed/*` doc, if it confirms a technical strategy.

Do not rely on chat history alone for product decisions that affect implementation.
