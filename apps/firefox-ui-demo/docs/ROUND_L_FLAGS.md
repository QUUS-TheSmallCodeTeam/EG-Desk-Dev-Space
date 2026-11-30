# 라운드 l 플래그 표

라운드 l(2026-12-01)에서 새로 생긴 환경 플래그다. 기준은 코드의 'round l' 주석과 `helper/egdesk-real-engine-check.mjs`의 '재현 안 함' 목록이다. 모두 기본값이 꺼짐이고, 꺼짐이면 동작·화면·저장 파일이 이전과 같다. 저장 파일 버전(Desk 4, ontology 1, chat 5)은 그대로다.

'실창 확인' 칸은 Main이 격리 실창에서 확인한 뒤 채운다. 지금은 모두 미확인이다.

| 플래그 | 기본값 | 하는 일 | 의존 플래그 | 레인 | 실창 확인 |
|---|---|---|---|---|---|
| `EGDESK_ONTOLOGY_SEED_SCOPE` | 꺼짐(값 `system`일 때만 켜짐, 그 밖의 값은 전체 씨앗) | 프로필이 온톨로지를 처음 가져올 때 시스템 설명층만 들이고 업무 대상(회사 서버 같은 스냅숏)은 뺀다. 브리지 시작 때만 읽는다. | 없음 | L100 | 미확인 |
| `EGDESK_MEMBRAIN_CREATE` | 꺼짐 | 대화에서 말한 대상의 지금 상태나 계획을 온톨로지에 새로 만들자고 확인 줄로 묻는다. 대상과 스냅숏을 한 번에 쓴다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L101, L114 | 미확인 |
| `EGDESK_MEMBRAIN_PLAN_TIME` | 꺼짐 | 결정 모델이 계획의 시점 표현과 기준을 고르고, 보낸 시각 기준일 때만 코드가 Asia/Seoul 기간을 계산해 계획과 함께 기록한다. 계획 변경의 새 시점도 반영한다. | `EGDESK_MEMBRAIN_CREATE` | L112, L117 | 미확인 |
| `EGDESK_MEMBRAIN_PAST` | 꺼짐 | 실제 대상의 지난 상태를 만들고 지금 기록이 거기서 이어지게 연결한다. | `EGDESK_MEMBRAIN_CREATE` | L117 | 미확인 |
| `EGDESK_MEMBRAIN_FACTS` | 꺼짐 | 목록에 있는 대상에 대한 구체적 사실 한 줄을 사실 메모(`type: fact` 개념)로 붙이자고 묻는다. | `EGDESK_MEMBRAIN_ONTOLOGY` | L114 | 미확인 |
| `EGDESK_MEMBRAIN_FACT_TARGETS` | 꺼짐 | 사실의 대상 후보를 사람의 기록(스냅숏)에 쓰인 개념으로 좁히고, 후보마다 어느 구성에 있는지 한 줄을 붙인다. 씨앗의 일반 개념은 후보에서 뺀다. kind 질문은 그대로. | `EGDESK_MEMBRAIN_FACTS` | L138 | 미확인 |
| `EGDESK_ONTOLOGY_AGENT_SCOPE` | 꺼짐 | 공통 개념층과 Agent 전용 기록을 나눈다. 읽기는 공통층과 그 턴의 Agent 기록만, MemBrain 쓰기는 그 Agent 전용으로, '공통으로 올리기'로 올린다. | `EGDESK_MEMBRAIN_ONTOLOGY`(쓰기 쪽) | L104 | 미확인 |
| `EGDESK_PLACE_TOPICS_GRAPH` | 꺼짐 | Board 주제를 `board:<id>` 장소 노드와 `discussed_at` 관측 연결로 온톨로지 그래프에도 쓴다. Board 이름 바꿈·휴지통·복원에 맞춰 정리한다. | `EGDESK_PLACE_TOPICS` | L103 | 미확인 |
| `EGDESK_ONTOLOGY_WINDOW_LOG` | 꺼짐 | 온톨로지 창에 MemBrain 기록 목록, 가장 최근 변경 되돌리기, 새로 만든 노드 표시, 논의된 장소, 계획 시점·사실·범위 보기를 그린다. | 온톨로지 창, 기록이 생기려면 MemBrain 쓰기 플래그 | L109, L118 | 미확인 |
| `EGDESK_CLAUDE_BOARD_PEERS` | 꺼짐 | Claude Board 멤버가 지목한 순서로 답하고 앞 멤버의 공개 답을 한 덩이 인용으로 받는다. 늦게 시작하는 멤버는 방 화면에 접수 안내가 갱신되어 나온다. | `EGDESK_CLAUDE_BOARD` | L111, L124 | 미확인 |
| `EGDESK_DECISION_FALLBACK` | 꺼짐 | 결정 모델 주 제공자(Gemini)가 한도·연결·시간 초과·키 오류로 실패하면 같은 질문을 다른 제공자(OpenAI, 키가 저장된 때만)에 한 번 더 묻는다. 대체 답은 그 제공자 자신의 기준값으로 판단한다. 대체 중에는 MemBrain 제안을 쉰다. | 두 제공자 키 | L102 | 미확인 |
| `EGDESK_DECISION_PROVIDER_AUTO` | 꺼짐 | `EGDESK_DECISION_PROVIDER`가 없을 때 Gemini 키가 있으면 Gemini, 없으면 OpenAI로 정한다. 명시한 `EGDESK_DECISION_PROVIDER`가 늘 이긴다. | 없음 | L110 | 미확인 |
| `EGDESK_DECISION_PROVIDER_UI` | 꺼짐 | 설정 화면에 결정 모델 제공자 상태 줄과 제공자별 키 저장·지우기를 보인다. 키 파일의 키가 있으면 그 키가 이기고 덮어쓰지 않는다. | 없음 | L121 | 미확인 |

플래그 수: 12개.

## 플래그 없이 바뀐 것과 기존 플래그를 넓힌 것

- `EGDESK_BOARD_CONSENT`(라운드 k): L106이 Board 멤버 턴의 엔진 대화를 (방, Agent) 단위로 묶고, 허락 기능 `pastSpeech`(Agent별 지난 발언 재사용, 범위 `board-agent`)를 켤 수 있게 했다. 플래그는 새로 만들지 않았다. 실창 확인: 미확인.
- `EGDESK_CLAUDE_FORK_EPHEMERAL`(라운드 k): L108이 불러온 일회성 Claude 대화가 턴마다 프로필을 다시 읽어도 유지되고, 상주 한도에도 밀려나지 않게 고쳤다. 실창 확인: 미확인.
- `EGDESK_CLAUDE_PUBLISH`(라운드 k): 5f4ff08f가 Claude Board 전송에 게시 전용 맥락 범위를 요구하지 않게 고쳤다. 실창 확인: 미확인.
- 개발 도구(플래그 없음, 앱이 쓰지 않음): L105 씨앗 내보내기·구조/의미 비교(`scripts/egdesk-ontology-seed-export.mjs`, `scripts/egdesk-ontology-compare-cli.mjs`), L107 결정 모델 비교 틀(`scripts/egdesk-decision-compare.mjs`), L122 md → 살아 있는 DB 가져오기(`scripts/egdesk-ontology-seed-import.mjs`).

## 의존 관계 요약

- 온톨로지 쓰기 줄: `EGDESK_MEMBRAIN_ONTOLOGY` → `EGDESK_MEMBRAIN_CREATE` → (`EGDESK_MEMBRAIN_PLAN_TIME`, `EGDESK_MEMBRAIN_PAST`). `EGDESK_MEMBRAIN_FACTS`와 `EGDESK_ONTOLOGY_AGENT_SCOPE`는 `EGDESK_MEMBRAIN_ONTOLOGY` 위에 얹힌다.
- Board 줄: `EGDESK_PLACE_TOPICS` → `EGDESK_PLACE_TOPICS_GRAPH`. `EGDESK_CLAUDE_BOARD` → `EGDESK_CLAUDE_BOARD_PEERS`.
- 결정 모델 줄: `EGDESK_DECISION_PROVIDER`(명시)가 `EGDESK_DECISION_PROVIDER_AUTO`보다 앞선다. `EGDESK_DECISION_FALLBACK`과 `EGDESK_DECISION_PROVIDER_UI`는 서로 독립이다.

## 재현 안 함 목록

위 12개는 모두 `helper/egdesk-real-engine-check.mjs`의 '재현 안 함' 목록에 올라 있다(해당 검사 스크립트는 이 기능을 쓰지 않거나 브리지 작업 안에서만 돈다). 목록에 빠진 것은 없다.

## 켜는 순서 제안(실창 확인용)

1. `EGDESK_DECISION_PROVIDER_UI`, `EGDESK_DECISION_PROVIDER_AUTO`(결정 모델 설정, 다른 기능에 영향 없음).
2. `EGDESK_MEMBRAIN_ONTOLOGY` 위에 `EGDESK_MEMBRAIN_CREATE`, 이어서 `EGDESK_MEMBRAIN_PLAN_TIME`, `EGDESK_MEMBRAIN_PAST`, `EGDESK_MEMBRAIN_FACTS`.
3. `EGDESK_ONTOLOGY_WINDOW_LOG`, `EGDESK_ONTOLOGY_AGENT_SCOPE`, `EGDESK_PLACE_TOPICS_GRAPH`.
4. `EGDESK_DECISION_FALLBACK`(실제 두 키가 있어야 의미 있음), `EGDESK_CLAUDE_BOARD_PEERS`.
