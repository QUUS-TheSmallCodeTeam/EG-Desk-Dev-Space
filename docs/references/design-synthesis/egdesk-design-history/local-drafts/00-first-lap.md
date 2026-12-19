### 1.1 처음 켠 순간부터 다시 켤 때까지 한 바퀴

이 장면은 EG-Desk의 모든 기능을 한꺼번에 설명하지 않는다. 처음 읽는 사람이
화면·입력·System·Agent·저장 경계를 한 번의 시간 흐름으로 연결하기 위한
가상 사용 예다. 대괄호 레이블과 키 조합은 추천 기본안이며, 연결된 `Q-*`가
확정되기 전에는 최종 UI 계약이 아니다.

**상황**: 새 로컬 설치이고 저장된 Agenda와 자동 Desk 세션 기록이 없다. 사용할 수
있는 기본 Agent Profile도 아직 없다고 가정한다. 사용자는 Agent를 한 번 설정하고,
웹 자료를 열어 요약·비교를 요청하고, 실행 중 도구 활동과 최종 Answer Briefing을
검토한 뒤 현재 작업을 Agenda로 저장하고 EG-Desk를 다시 실행한다. 유효한 기본
Agent Profile이 이미 있으면 3–5번 설정 단계만 건너뛴다.

| # | 제품 사용자 입력과 포커스 | 즉시 보이는 화면 | System 처리 | Agent 처리 | 다음 단계·경계 |
|---:|---|---|---|---|---|
| 1 | Dock/Applications에서 `Click [EG-Desk]`, 또는 `Press [⌘ Space]` → `Type "EG-Desk"` → `Press [Return]`을 사용한다. 최종 OS 진입 계약은 `Q-LIFE-01`이다. | Firefox shell의 실제 Desk가 첫 화면으로 열리고 EG-Desk 창이 입력 포커스를 받는다. | shell·Desk·Canvas를 시작하고 최초 로컬 상태를 확인한다. | 없음 | 랜딩·복구 마법사·Agenda 선택 화면을 먼저 열지 않는다. 시작 실패 시 추천 기본안 `[다시 시도] [진단 정보] [종료]`; `Q-LIFE-03`. |
| 2 | `Observe` — 별도 입력 없이 초기 Desk를 확인한다. | Sidebar에는 빈 Saved Agenda 상태와 추천 기본안 `[새 Agenda] [가져오기]`, Canvas에는 추천 기본안 `[Browser 열기] [파일 열기] [Chat 열기]`, Dock에는 리소스·Chat·설정 진입 아이콘이 보인다. 초기 포커스는 Canvas의 첫 행동 또는 결정된 접근성 시작점이다. | 저장된 Agenda와 복원할 Desk 세션이 없는 최초 화면을 투영한다. | 없음 | 제품 사용자는 Canvas 또는 Dock에서 다음 행동을 직접 선택한다. 상세: `L-01`, `Q-LIFE-02`, `Q-LIFE-04`. |
| 3 | Dock의 추천 기본안 `Click [설정]` → 설정 화면에서 `Click [Agent]` → `Click [새 Agent Profile]` 한다. Chat을 먼저 연 경우에는 같은 Chat header의 `Click [Agent 설정]`으로 이 화면에 들어간다. | 설정 view에 Profile 목록·상세 영역이 열리고 새 Profile의 표시 이름, personality/instruction, provider/model policy, tool 후보, 실행 제한 필드와 `[저장] [취소]`가 보인다. | 저장된 Profile과 현재 provider/model/tool 가용성을 읽어 설정 초안을 만든다. | 없음 | 기본 제공 Profile의 제품 지위와 최종 진입 레이블은 `Q-AGENT-02`, `Q-DATA-06`; 설정을 열었다고 Run이 시작되지는 않는다. |
| 4 | 표시 이름을 `Type`하고 provider/model policy를 선택한다. 외부 계정이나 API credential이 필요하면 `Click [계정 또는 API credential 연결]` 후 제품 사용자가 명시적으로 연결을 완료한다. 사용할 tool 후보와 기본 실행 제한을 선택한다. | 필드별 유효성, 현재 사용할 수 있는 provider/model/tool, credential 연결 상태, 권한과 별개인 capability가 구분되어 보인다. | 비밀값을 Profile 본문에 넣지 않고 관리되는 credential binding을 준비하며, tool 후보와 권한 상한을 검증한다. | 없음 | 새 외부 계정·credential 연결은 `A-AUTH-01`; Profile 설정만으로 리소스 권한이 확대되지는 않는다. 상세: `AGENT-01`. |
| 5 | `Click [저장]` → `Click [새 Chat 기본값으로 사용]` → `Click [Chat으로 돌아가기]` 한다. | 저장된 Profile revision과 기본 적용 범위가 보이고 Chat으로 돌아가면 header의 Agent 선택기에 해당 Profile이 표시된다. | Profile revision과 결정된 기본 선택 범위를 저장한다. | 없음 | 진행 중 Run은 없으며, 이후 각 요청에서 실제 가용성·권한·승인을 다시 결합한다. 상세: `AGENT-01`, `AGENT-02`. |
| 6 | `Click [Browser 열기]` → 주소 필드에 `Type "https://…"` → `Press [Return]`을 사용한다. 포인터 없는 진입과 최종 레이블은 `Q-VIEW-01`, `Q-BROWSER-01`에서 확정한다. | Canvas에 Browser view가 열리고 입력한 URL의 페이지가 view 안에 나타난다. | view 인스턴스, URL locator, Browser 계정·프로필의 권한·가능 행동 컨텍스트와 페이지 콘텐츠를 분리해 유지한다. | 사용자가 Browser 열기·탐색을 위임하지 않은 이 예에서는 없음. | 현재 Browser view가 Chat 요청의 context 후보가 될 수 있다. 상세: `V-01`, `BROWSER-01`, `TOOL-01`. |
| 7 | EG-Desk Dock에서 `Click [Chat]` 한다. | Canvas에 Chat view가 열린다. header에는 `[새 대화]`, `[Agent: 선택된 Profile ▾]`, `[Agent 설정]`; 본문에는 빈 message timeline; 하단에는 요청 컨텍스트 영역과 작성기·`[전송]`이 보이고 작성기에 포커스가 간다. 현재 Browser는 선택 이유와 함께 context item으로 나타난다. | 새 대화 초안과 현재 focus·선택·Agenda·그룹·배치에서 허용된 context 후보를 준비하지만 아직 대화나 Run을 확정하지 않는다. | 없음 | 사용할 수 있는 Agent가 없으면 같은 Chat view에서 `[Agent 설정]`과 비활성 작성기 사유를 보인다. 상세: `CHAT-01`, `AGENT-01`. |
| 8 | context item이 잘못 포함되었으면 제품 사용자가 해당 행의 `Click [× 제거]`를 한다. 포함 범위를 바꾸려면 `Click [현재 Browser · https://…]` → context 검사 화면에서 항목별 `Click [이 요청에서 포함/제외]` → `Click [적용]` 한다. | 제거한 item은 요청 컨텍스트 영역에서 사라지고, 수정한 item은 포함 상태·선택 이유·적용 범위가 갱신된다. 작성기 포커스는 유지되거나 `[Esc]` 후 작성기로 돌아간다. | draft context revision만 다시 계산하고 아직 Agent에게 전달하지 않는다. | 없음 — 전송 전에는 시작하지 않는다. | **제거·수정의 행위자는 제품 사용자**이고 System은 draft만 갱신한다. 상세: `AI-02`, `Q-AI-11`. |
| 9 | 작성기에 `Type "이 자료의 핵심과 근거를 비교해줘"` → 추천 기본안 `Click [전송]` 한다. 키보드 전송은 `Q-AI-02`에서 정한 조합을 사용한다. | 사용자의 메시지가 timeline에 붙고 그 아래에 접근성 레이블 `Agent 작업 중`을 가진 애니메이션 `[ · · · ]` 활동 표시가 나타난다. `[중지]`는 실행 중 표시와 함께 접근 가능하다. | 요청·draft context·Profile·권한·도구 가용성·Ontology·제한을 검증해 Run snapshot을 고정하고 모델/도구 lifecycle event를 수집하기 시작한다. | 고정된 위임 범위에서만 응답 생성과 도구 행동을 시작한다. | 활동 표시는 raw reasoning이나 chain-of-thought가 아니라 공개 가능한 실행 상태의 진입점이다. 상세: `AI-01`, `AGENT-02`, `OBJ-052`. |
| 10 | `Observe` — Chat의 `[ · · · ]` 애니메이션과 짧은 상태 변화를 본다. | Agent가 응답을 준비하거나 도구를 사용하는 동안 같은 활동 표시가 이어지고, 현재 공개 가능한 활동 유형과 대상 유무가 접근성 텍스트로 갱신된다. | 도구가 성공적으로 반환한 **전체 결과**를 그대로 하나의 불변 `Agent Observation Snapshot`으로 고정하고 tool call ID·시각·대상 resource/session과 연결한다. 예를 들어 File read가 40–80행을 반환했으면 그 전체 행이 snapshot이며 Agent에게도 그대로 전달된다. 중간 계층이 말없이 일부 행을 생략·요약·재선택해서는 안 된다. 출력 한계로 결과가 잘렸다면 도구 결과 자체에 잘림 범위와 다음 읽기 행동을 표시한다. | 필요한 File read, Browser control, Terminal command 등 허용된 도구 행동을 요청하고, 성공한 도구 호출의 전체 `Agent Observation Snapshot`을 다음 판단에 사용한다. | 도구 호출의 요청 범위와 실제 반환 결과는 구분한다. 더 작은 범위 읽기나 요약이 필요하면 별도의 명시적 도구 호출로 실행하고, 그 호출이 반환한 전체 결과를 새 snapshot으로 남긴다. |
| 11 | 실행 중 `Click [ · · · ]` 활동 표시를 한다. | Canvas가 현재 활동으로 pan/focus하고, 그 도구 호출 당시의 내용을 읽기 전용 `[스냅샷]` 뷰로 연다. header에는 관찰 시각·snapshot ID·source revision과 도구가 반환한 범위가 보이며 `[현재 열기] [비교]`가 함께 보인다. File은 반환된 전체 text block, Browser·computer-use는 해당 도구가 반환한 screenshot·DOM·접근성 tree·추출 내용, Terminal은 반환된 command와 stdout/stderr를 보여 준다. | 현재 path·URL·session을 다시 읽어 과거 내용을 재구성하지 않고 `Agent Observation Snapshot`에 viewer를 결합한다. `[현재 열기]`를 누르면 같은 resource의 현재 상태를 별도 `[라이브]` 뷰로 열고, `[비교]`는 snapshot과 live를 나란히 놓는다. 같은 renderer 구현을 두 모드에서 재사용할 수 있지만 두 view의 identity·시점·편집 가능 상태는 분리하며 Canvas에 함께 둘 수 있다. renderer는 보이는 viewport에서 지연 mount한다. | 기존 Run을 계속할 뿐, 제품 사용자가 snapshot이나 live view를 열었다는 이유로 같은 tool call을 다시 시작하지 않는다. | snapshot이 보존되지 않았거나 권한상 열 수 없으면 그 상태를 명시하며 현재 내용을 과거 관찰처럼 대신 보여 주지 않는다. 상세: `OBJ-052`. |
| 12 | `Observe` — 최종 메시지와 Canvas 결과를 확인한다. | Chat에는 요청에 대화적으로 답하는 최종 메시지가 나타난다. Canvas에는 비교·근거·표·원자료 등 답변을 설명하는 데 선택된 report set가 배치된다. 원자료는 `[스냅샷]`으로 열리고, 요약·표·차트처럼 가공된 항목에는 `[파생됨]` 표시와 원 snapshot으로 가는 출처 동작이 보인다. 제품 사용자가 직접 다루는 Browser·File 등의 `[라이브]` 뷰도 같은 Canvas에 별도로 남을 수 있다. | Answer에 쓰인 각 report item을 `Agent Observation Snapshot → 도구 호출 당시의 source/runtime revision`에 연결한다. Answer Briefing은 이 snapshot과 고정된 파생 산출물을 target으로 삼고, 현재 resource나 사용자의 live view가 바뀌어도 역사적 내용을 덮어쓰지 않는다. | 최종 Answer와 함께 근거로 사용할 관찰 snapshot 후보, Canvas 구성과 필요하면 Answer Briefing 구성을 제안한다. | report set는 raw tool trace의 복사본이 아니지만 선별·가공 때문에 Agent가 실제 받은 관찰 결과와의 provenance가 끊겨서는 안 된다. 상세: `AI-04`, `OBJ-052`. |
| 13 | 추천 기본안 `Click [브리핑 보기]` → `[다음]` 또는 `Press [→]` → 필요 시 `[전체 보기]`를 사용한다. | `1 / N`, Briefing Step 제목·설명, 집중 target set와 Focus Scope가 보이고 범위 밖 맥락은 정책에 따라 약화·숨김된다. | 각 target·권한·최신 상태를 검증하고 사용자의 입력마다 viewport·zoom·강조·가림·포커스를 전환한다. | briefing set·순서·Focus Scope를 제안했더라도 단계 이동 중에는 다시 실행되지 않는다. | `다음`은 System 화면 전환이지 Run 재생이나 새 Run이 아니다. 상세: `AI-05`, `OBJ-038`. |
| 14 | 추천 기본안 `Click [의견]` → 의견 필드에 `Type "이 근거를 먼저 설명해줘"` → `Click [다음 Chat에 포함]` 한다. | 현재 Briefing Step·target·Briefing Comment 참조가 Chat 초안에 붙고 `[제거] [다시 연결]`이 보인다. | 참조 유효성·권한·최신 상태를 검사해 초안에만 연결한다. | 없음 — 제품 사용자가 후속 메시지를 실제 전송하기 전까지 의견을 읽거나 작업하지 않는다. | 후속 메시지 전송 때만 다음 Agent Run 후보가 생긴다. 상세: `AI-05`, `Q-MEDIA-05`, `Q-MEDIA-07`. |
| 15 | 추천 기본안 `Click [현재 작업을 Agenda로 저장]` → 제목 필드에 `Type "자료 비교"` → `Click [저장]` 한다. | 저장 범위 미리보기, 유효성 검사, 저장 중·성공 상태와 Sidebar의 새 Saved Agenda 행이 보인다. | 제품 사용자가 확정한 범위만 Agenda revision으로 저장한다. 자동 Desk 세션과는 별개다. | 없음 | 이 첫 한 바퀴는 정상 저장 경로만 추적하며 실패·복구 UI는 `AG-01`, `AG-03`에서 별도로 다룬다. |
| 16 | 앱 메뉴에서 `Click [EG-Desk 종료]` 또는 추천 기본안 `Press [⌘ Q]`를 사용한다. 최종 종료 계약은 `Q-LIFE-05`다. | 연속성 기록이 필요한 경우 그 진행 상태가 보인 뒤 창이 닫힌다. | 열어 둔 view·배치의 마지막 검증 상태를 자동 Desk 세션 기록에 반영한다. Saved Agenda를 암묵적으로 수정하지 않는다. | 없음 | 종료 실패·강제 종료·크래시 경로는 `L-03`에서 별도로 다룬다. |
| 17 | 1번과 같은 방식으로 EG-Desk를 다시 실행한다. | 실제 Desk가 먼저 나타나고, 이전 Browser·Chat·Canvas view는 자동 Desk 세션에서 복원된다. `자료 비교` Agenda 행은 Sidebar에 나타나지만 자동으로 열리지 않는다. | 자동 Desk 세션과 Saved Agenda 메타데이터를 독립적으로 하이드레이션한다. | 없음 | Browser URL/view 복원과 Terminal process 생존·재부착은 같은 의미가 아니다. 상세: `L-02`. |

**이 흐름의 관찰·렌더링 계약**: 모든 도구 호출을 보이지 않는 Canvas 영역에서 완전한
Browser·Terminal·File UI로 항상 렌더링하지 않는다. 대신 System은 `도구 호출 당시의
source/runtime → 도구가 반환한 전체 결과인 불변 Agent Observation Snapshot → 읽기 전용
Snapshot View`와 `현재 source/runtime → 상호작용 가능한 Live View`를 구분한다. 같은 viewer
renderer를 두 모드에서 재사용할 수 있지만 두 view는 서로 다른 identity로 Canvas에 함께
존재할 수 있다. 공개 가능한 중요 활동에는 snapshot ID·provenance와 선택적 resource/session
reference를 가진 가벼운 Canvas node를 먼저 만들고, viewport 안으로 들어오거나 제품 사용자가
`[ · · · ]`를 클릭할 때 renderer를 mount한다. renderer를 unmount해도 snapshot은 유지된다.
중복 제거·chunk·압축은 저장 방식일 뿐 snapshot의 논리적 전체 내용과 동일성을 바꾸지 않는다.
최종 report set와 Answer Briefing은 이 기록 중 Answer에 실제로 쓰인 snapshot과 고정된 파생
산출물을 선별하고, 제품 사용자의 현재 Browser·File·Terminal live view와 나란히 존재할 수 있다.

**한 바퀴의 완료 증거**: 사용자는 실제 Desk에서 Agent를 설정하고 리소스를 열며,
Chat 화면에서 요청 컨텍스트를 직접 고친 뒤 요청을 전송한다. 실행 중 활동 표시를
통해 도구 호출 당시의 `[스냅샷]`을 열고, 필요하면 별도 `[라이브]` 뷰와 차이를
구분해 본다. 선별된 report set와 각 항목의 snapshot provenance가 연결된 하나의
Answer를 Chat·Canvas와 Answer Briefing으로 검토하며 현재 작업용 live view도 함께 다룬다. 그 뒤 명시적으로 Agenda를
저장하고, 재실행 시 자동 Desk 복원과 Sidebar의 Saved Agenda가 서로 다른 경로로
돌아오는 것을 구분할 수 있다.
