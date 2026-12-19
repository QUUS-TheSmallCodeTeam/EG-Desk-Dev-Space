# EG-Desk 설계 Gap 및 사용자 확인 원장

**문서 목차**: [읽는 목적별 안내](../README.md#docs-start) · **대안 비교**: [정책 추천안](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-policy-options)

**문서 역할**: 제품 소유자만 결정할 수 있는 미확정 제품 의미·기본 동작·권한 경계를 질문 단위로 제시한다.
**사용자 매뉴얼**: [EG-Desk 가상 사용설명서와 제품 상호작용 Atlas](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-manual-start)
**기술 계약**: [EG-Desk 기술 구현·상호작용·오케스트레이션 계약](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-contract-top)
**관련 운영 문서**: [EG-Desk 제품 문서 화자·운영 정본](./egdesk-product-documentation-governance.md#doc-governance-top)

<a id="gap-owner-queue"></a>

## 0. 제품 소유자 확인 목록

현재 선택이 남은 정책 주제는 `OPEN`인 14개다. 하나의 주제 안에서도 각 선택은 독립적이다.
HUM-DESK-001, HUM-AGENT-001, HUM-BRIEF-001(원리·책상 편집), HUM-BRIEF-002는 결정됐고 HUM-READ-001은 별도 사용자 선택 없이 설계로 해소했다.
다섯 항목의 앵커·이력은 기존 문서 연결을 위해 남긴다. 기본 Codex를 먼저 제공한다는 결정은
가입·계정 통합, 도구 권한, 기억·공유 정책까지 일괄 승인한 뜻이 아니다.
결정되지 않은 항목은 연결된 범위만 `OPEN`으로 남으며, 각 항목의 `계속 가능한 작업`에서
이미 작성한 조건별 흐름과 구현·검사 경로를 확인할 수 있다.

`HUM-*`는 제품 의미·기본 수명주기·권한처럼 제품 소유자만 결정할 항목이다.
세부 레이블·위치·키보드·재시도·복귀와 처리 방법은 작성된 상세 설계에 연결되어 있다.
기존 175개 질문의 설계·검토 근거는 [설계 점검표](./egdesk-product-documentation-governance.md#design-closure-status)에서 확인한다.

질문·결정·현재 상태는 이 원장에 있다. 추천·대안·영향은
[UI 추천안의 정책 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-policy-options),
질문이 나온 상황은 [니즈 점검 기록](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-review)에서 확인한다.
정책 비교의 7묶음은 읽기 위한 분류이며, 이 원장의 질문을 대체하거나 일괄 승인하지 않는다.

아래 `질문`은 남은 제품 선택을 뜻한다. 확정된 방향, 그 방향을 구현할 데이터 구조,
버튼 배치·입력·일반 복구 방법까지 다시 결정받지는 않는다. 7묶음을 한꺼번에 답할
필요는 없다. 접근성은 아래 지원 조합을 비교해 선택하고, 실제 원격 인프라 집행은
선택한 구성의 공급자·데이터·비용이 명시된 별도 승인에서 확인한다.

| 상태 | 의미 |
|---|---|
| `OPEN` | 선택지가 남았으며 어느 쪽도 확정 동작처럼 쓰지 않는다 |
| `PROPOSED` | 근거와 trade-off가 있는 기본안이 있으나 제품 소유자 결정 전이다 |
| `DECIDED` | 제품 소유자의 결정 출처와 반영된 Atlas·Contract 위치가 있다 |
| `RESOLVED-BY-DESIGN` | 별도 제품 선택 없이 위임된 설계로 해소하며 새 제품 승인을 뜻하지 않는다 |
| `SUPERSEDED` | 더 최신 결정이 있으며 이전 결정 이력을 삭제하지 않는다 |

### 0.1 결정된 경계와 남은 제품 선택

<a id="hum-desk-001"></a>
#### HUM-DESK-001 — Desk 수와 Board 열기 결과

- **질문**: 추가로 남은 제품 선택은 없다. 하나의 Desk·Canvas와 여러 Board·PC의 관계는 아래 결정을 유지한다.
- **결정**: 기본 제품 모델은 **하나의 Desk와 그 Desk에 속한 하나의 Canvas**다. 여러 Saved Board는 Sidebar에서 선택해 같은 Canvas에 서로 독립된 projection으로 동시에 열 수 있다. Board를 연다고 기존 Canvas 내용을 교체하거나 별도 Desk를 만들지 않는다. 다중 Desk는 메모리 최적화 수단으로 도입하지 않는다. 이 화면 관계는 물리 PC 한 대의 제한이 아니다. Canvas 기반 Board는 여러 PC의 자료·실행 자원을 연결하며 폴더 하나로 한정되지 않는다.
- **결정 출처**: 제품 소유자 대화 결정, 2026-08-25–2026-08-30; 다중 PC·Canvas 기반 Board 방향 재확인, 2026-09-08.
- **첫 사용 결정 — 2026-09-12–13**: 최초 사용자는 Canvas가 숨겨진 Browser 집중 화면의 시작 페이지에서 출발한다. 주소를 입력해 인터넷을 이용하거나 프로필 연결을 통해 Desk로 들어간다. 초기 연결·Codex 사용은 온라인을 전제로 한다. 재방문자의 기존 작업 복원과 첫 온보딩은 별도 흐름이며, 로그인 절차를 거쳤다는 이유로 이미 열어 둔 Browser를 복제하거나 새 Desk를 만들지 않는다. [첫 실행](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-first-use), [기술 경계](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-first-use).
- **왜 사용자 결정인가**: navigation·저장·복원 객체 수명주기가 달라진다.
- **영향**: [Atlas AG-02](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ag-02), [Contract §1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-desk-lifecycle)
- **계속 가능한 작업**: [Board 배치·중복 열기·겹침 회피](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-agenda)의 설계를 바탕으로 Board 열기·기존 화면 복귀를 구현하고 검사할 수 있다.
- **상태**: `DECIDED`

<a id="hum-agenda-001"></a>
<a id="hum-board-001"></a>
#### HUM-AGENDA-001 — Board 저장 내용과 revision 수명주기

- **확정된 의미 — 2026-09-13**: 단순한 참고자료 목록이 아니라 특정 일을 바로 할 수 있게 자료·도구·대화·메모와 카드 배치·참조 연결을 갖춘 업무 구성이다. 이름을 바꾸더라도 명시적 구성 저장, 자동 Desk 복구, 실제 실행의 수명은 구별한다. [제품 의미](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-obj-005).
- **표시 명칭 결정 — 2026-09-26**: 이 업무 구성의 현재 표시명은 영문 `Board`/`Boards`, 한글 `보드`다. 제품 소유자가 임시로 채택한 명칭이며, 당시 Agenda라는 이름 아래 정한 업무 구성 의미는 그대로 적용한다. 명칭 선택은 완료됐지만 기본 저장 내용·복구·공유·실행 수명 정책은 아래 질문으로 남는다. 기존 `HUM-AGENDA-001` ID와 연결은 호환을 위해 유지한다. [이전 후보 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#agenda-name-candidates)는 결정 전 검토 기록이다.
- **추천·대안**: [Board 저장·공유 실행·닫기 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-agenda), [저장된 Board 삭제·복구 흐름](../references/design-synthesis/egdesk-ux-realization-proposals.md#agenda-delete-recover)
- **질문**: 기본 저장 내용, 닫은 뒤 미저장 편집의 복구 범위, 이전 저장 구성으로 되돌리기, 삭제된 Saved Board의 복구 가능 범위·기한을 각각 무엇으로 할 것인가? 저장본·편집 초안·휴지통은 독립된 선택이다.
- **삭제에서 남은 선택**: Saved Board 자체를 휴지통에 보존할지, 보관 기한과 복구 범위를 어디까지 둘지다. 닫을 때의 예약 pause/삭제와는 독립된 선택이며, 저장본 복구가 과거 권한·실행·예약의 자동 복원을 뜻하지 않는다.
- **관련 후보**: [저장 시점·현재 원본·동일 resource 재사용](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-agenda-save). 미저장 편집이 있는 Board를 닫을 때 무엇을 복구 기록에 남길지도 함께 정한다.
- **왜 사용자 결정인가**: 자동 Desk 세션과 명시적 저장의 경계를 바꾼다.
- **영향**: [Atlas AG-01–04](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ag-01), [Contract §1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-desk-lifecycle)
- **계속 가능한 작업**: [저장 범위·리비전·삭제·복구의 조건별 경로](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-agenda-lifecycle)의 설계를 바탕으로 선택할 보존 정책별 구현과 복구 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-surface-001"></a>
#### HUM-SURFACE-001 — Desk·Canvas·View·Library·Terminal의 사람용 화면 모델

- **추천·대안**: [조작면 관찰·집중 보기](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-surface), [Board와 실행 소유권](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-agenda), [Library·그룹·live 재사용](../references/design-synthesis/egdesk-ux-realization-proposals.md#library-groups)
- **질문**: 같은 live 자원을 기본 재사용할지 독립 사본·세션으로 열지, 여러 Board가 같은 실행의 유지를 명시적으로 함께 맡을 수 있게 할지, 선별 재사용 등록을 제공할지와 제공한다면 어떤 대상을 포함할지, 그룹 배치를 재시작·Board 저장에 어디까지 남길지 각각 선택한다.
- **설계와 구분**: Library의 패널 형태·명칭, 중첩 그룹 표현, 검색·여닫기 컨트롤은 위임된 설계다. 선별 재사용 대상과 그룹 지속 범위만 위 질문에서 선택한다.
- **관련 후보**: [shared runtime 닫기](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-shared-lifecycle), [Canvas 밀도·보존](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-canvas-density), [집중 보기·zoom·resize](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-view-transform), [업로드·OS 승인 설명](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-native-ui).
- **확정된 부분**: Desk당 Canvas는 하나다. 사용자나 Agent가 실제로 사용하는 작업 대상과 유지 중인 runtime은 Canvas에서 찾을 수 있는 표현을 가진다. Canvas viewport 밖이라는 이유만으로 자동 종료하지 않으며, lifecycle은 Board 단위가 아니라 각 view와 그 runtime 단위로 판단한다. 무거운 renderer는 분리할 수 있지만 Canvas에는 가벼운 node·상태·대체 화면 중 알맞은 표현이 남는다. Board를 닫으면 그 projection과 해당 Board만 소유한 runtime은 종료하고 Saved Board는 보존한다. File view 재진입에서는 scroll·보이는 위치를 복원할 수 있지만 active caret, keyboard focus, transient text selection은 복원하지 않는다.
- **작업·생각 공간 결정 — 2026-09-12–13**: Canvas는 실제 작업 대상과 산출물의 공간이다. 사용자 생성 Agent의 읽기·도구 활동은 해당 작업 대상의 프로필 배지·윤곽으로 표시하며, 사람의 콘텐츠 활성 표시나 입력권과 혼동하지 않는다. 과거 읽기 Snapshot·작업 기록·공개 가능한 계획과 판단 요약의 기본 열람 위치는 Agent 생각 버블에서 여는 기록 패널이다. 도구 호출마다 과거 카드를 Canvas에 자동 누적하지 않는다. 보고에 선별한 근거·산출물·Answer Briefing은 Canvas에서 볼 수 있으며, 생각 버블을 연 사실이 Canvas 카메라 이동이나 새 추론을 뜻하지 않는다. 이 결정은 이전의 모든 historical snapshot에 독립 Canvas node를 요구하던 범위를 정정한다. [화면 상세](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-reader-observation).
- **추가 확정 — 2026-09-10, Chat/Canvas 입력**: Chat을 클릭해 콘텐츠를 활성화하고 활성 상태를 시각적으로 구별한다. 활성 Chat 위의 두 손가락 입력은 콘텐츠 scroll이다. 빈 Canvas를 클릭하면 콘텐츠 활성이 풀리고, 이후 비활성 Chat 위에서도 두 손가락으로 Canvas를 이동할 수 있다. hover는 재활성화가 아니며 별도 Pan 버튼은 이 기본 흐름의 필수 절차가 아니다. 출처와 대체 범위는 [사용자 결정 기록](./egdesk-product-documentation-governance.md#owner-chat-canvas-input-20260910)에 남긴다. 활성 표시의 구체 색·두께, 다른 입력 방식의 전면 개편·Agent 입력권 변경을 이 결정에 포함하지 않는다.
- <a id="hum-surface-001-visual-baseline-20260928"></a>**시각 기준 확정 — 2026-09-28**: 사용자의 “오케이 이렇게결정하자”는 [Atlas V-02–03](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-v-02)과 [의미 확대 상세](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-semantic-zoom-visual-baseline)에 기록한 선택 시각 기준의 승인이다. Browser의 View 부착형 얇은 2행 bar, 원래 자리·비율을 유지하는 중간 축소 윤곽 카드(위쪽 제목·정중앙 유형 아이콘), 먼 축소의 작은 표식과 화면에서 겹치거나 간격이 좁아진 표식만 영역별로 묶는 임시 개수 표식, Canvas 배경의 옅은 나뭇결, Canvas zoom 하한 1%를 선택했다. 아이콘 chip·mini-view 후보는 기본안이 아니며 다른 유형의 전체 View는 자체 UI를 유지한다.
- **결정 출처·검증 경계**: 대화에 저장된 로컬 시안 `browser-semantic-zoom-options.html` (SHA-256 `57323e8d19f28b101db68bec419a6e674dbceada4086d2006ca74b581e67268a`)은 Git 추적·공유 구현이 아니다. 2026-09-28 승인 당시에는 대화형 프로토타입의 렌더·시험만 확인했다. 이후 선택한 시각 기준은 [Firefox 앱 구현](../../apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js)·[CSS](../../apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css)에 반영됐다. Main은 후속 437개 테스트와 실제 Firefox 11단계 QA 완료를 보고했다. 배포·운영 화면·타 기기·물리 pinch 검증까지 뜻하지 않는다. 세부 px·색·반경·그림자를 일괄 확정하거나 새 제품 소유자 승인 장애물로 만들지 않는다.
- **남은 범위**: 이 시각 부분만 `Decided`다. live 재사용·공동 실행 유지·Library 제공 범위·그룹 보존 등 이 항목의 나머지 선택은 그대로 `OPEN`이다.
- **왜 사용자 결정인가**: 단순한 레이블을 넘어 사용자가 리소스를 찾고 화면을 조직하고 닫을 때 무엇이 남는지 이해하는 전체 mental model을 바꾼다.
- **영향**: [Atlas V-01–03](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-v-01), [DISC-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-disc-01), [CODE-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-code-01), [TERM-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-term-01), [Contract §4.1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-observation-fidelity), [§6–7](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-coding-surface)
- **입력 교정 연결**: [Atlas V-03](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-v-03) · [Chat 활성·Canvas 탐색 UI](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-chat-canvas-input) · [입력 기술 계약](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#impl-view). 새 규칙의 독립 재검토·구현 시험은 아직 수행하지 않았다.
- **계속 가능한 작업**: [View·그룹·Library·검색·종료·메모리 관리](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-view)의 설계를 바탕으로 선택할 재사용·지속 정책별 구현과 화면 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-conv-001"></a>
#### HUM-CONV-001 — Agent 담당자 방, 공유 대화와 Board 관계

- **추천·대안**: [담당자 방·업무 귀속·Memo 응답 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-chat)
- **질문**: Board 참여자에게 기본 공개할 업무 메시지·기여 범위는 어디까지인가? Memo는 명시 질문에만 응답하는가, 담당 범위에 연결된 메모에도 응답하는가? 필요한 후속 연락과 미응답 재촉의 기본값은 무엇인가? 대화의 화면상 펼침 깊이는 공개 권한과 별개다.
- **관련 후보**: [추가 지시의 업무 대상](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-conversation-target), [실제 참여자·위임 대화](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-participants), [Memo의 먼저 말 걸기·중복·종료](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-memo-initiation).
- **확정된 부분**: Agent를 생성하기 전에는 기본 Codex 대화를 사용한다. 사용자 생성 Agent와의 Chat 관계는 **Agent/persona별 담당자 방**이며, Agent Profile은 상대 정체성이지만 실제 Run이나 모델 context와 동일하지 않다. Agent 생성만으로 기본 Codex의 기존 대화를 이동하거나 새 Agent의 기억으로 상속하지 않는다. Canvas Memo는 위치에 고정된 짧은 메모와 작성자별 짧은 답글을 제공하며, Agent가 사용자의 메모 본문을 고쳐 쓰거나 자동으로 긴 대화로 승격하지 않는다. 짧은 답만으로 오해할 위험이 있거나 정보가 부족하면 Agent는 메모 참조를 포함한 메시지·mention을 관련 Agent 방에 먼저 만들 수 있지만 사용자의 Canvas focus를 빼앗지 않는다.
- **연결된 선택**: 기본 Codex 대화를 새 Agent와 이어갈 때 전달할 대화·자료 범위, 공동 업무에서 생각 공간 기록을 공개할 대상과 범위는 이 항목의 공개·귀속 정책에서 결정한다. 작업 기록의 보존 기간·삭제는 HUM-SNAPSHOT-001을 따른다.
- **왜 사용자 결정인가**: 개인정보, 공유 범위, 재진입 위치와 협업 mental model을 바꾼다.
- **영향**: [Atlas CHAT-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-chat-01), [AI-03](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ai-03), [CANVAS-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-canvas-01), [Contract §4](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-answer-projection), [§5](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-multi-agent-chat)
- **계속 가능한 작업**: [담당자 방·여러 업무·공유 대화·Memo 응답](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-chat-entry)의 설계를 바탕으로 선택할 공개·응답 정책별 구현과 대화 귀속 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-answer-001"></a>
#### HUM-ANSWER-001 — 요청·Result·논리적 Answer·Chat/Canvas 표현의 관계

- **출력 문맥 결정 — 2026-09-12–13**: 사용자 지시와 내부 작업 메모는 산출물의 화자·독자·목적에 맞게 제약과 본문으로 구분한다. 고객용 문서에 작업 지시를 그대로 옮기지 않는다. 생각 공간의 기록 보존과 사용자용 보고 구성은 별개이며, 분리만으로 자동 정확성·자기개선을 보장하지 않는다. [문맥 경계](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-output-situation).
- **추천·대안**: [근거·결과 편집·설명 갱신 흐름](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-answer)
- **질문**: 사용자가 답변의 내용·구성을 원 Agent 답변과 구별되는 지속 수정본으로 남길 수 있게 할 것인가, 주석과 새 설명 요청만 허용할 것인가? 수정 후 설명 갱신은 명시 요청형인가 자동형인가? Briefing 편집과 파일 원본 편집은 해당 항목에서 별도로 선택한다.
- **확정된 부분**: 요청·Run·Task·기여·Result·artifact·Answer는 같은 객체가 아니다. 하나의 논리적 Answer를 Chat과 Canvas에서 매체에 맞게 표현하며, 화면 탐색만으로 새 분석을 실행하지 않는다. 이 동일성과 귀속을 보장하는 구조는 기술 계약에 따라 구체화한다.
- **관련 후보**: [활동 관찰과 과거 근거](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-activity-navigation), [결과 편집·주석·Briefing revision](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-briefing-edit).
- **왜 사용자 결정인가**: 무엇이 최종 답변이고 무엇이 기여·산출물·표현인지, 수정·삭제·공유·재진입 시 어떤 결과를 정본으로 보는지가 달라진다.
- **영향**: [Atlas AI-04](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ai-04), [Contract §4](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-answer-projection), [§11](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-parallel-agents)
- **계속 가능한 작업**: [답변 수정본·대표본·화면 표현·삭제](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-answer-revisions)의 설계를 바탕으로 읽기 전용/편집 허용 정책별 구현과 버전 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-brief-001"></a>
#### HUM-BRIEF-001 — 답변 브리핑의 편집·지속·공유 권한

- **추천·대안**: [Briefing 편집·보존 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-retention)
- **질문**: 답변 브리핑을 읽기 전용 설명으로 제공할 것인가, 사용자가 단계 순서·대상·설명을 지속 편집해 재사용할 수 있게 할 것인가? 저장·공유는 Snapshot·반출·협업의 같은 선택을 따른다.
- **왜 사용자 결정인가**: 단순 presentation과 재사용 가능한 산출물 사이의 수명주기를 결정한다.
- **영향**: [Atlas AI-05](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ai-05), [Contract §8](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-answer-briefing)
- **계속 가능한 작업**: [단계 이동·편집·댓글·원본 복귀](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-briefing-comment)의 설계를 바탕으로 선택할 편집 정책별 구현과 주석·재진입 검사를 진행할 수 있다.
- **2026-12-13 브리핑 원리 확정 반영**: 브리핑은 별도의 전용 슬라이드 시스템이 아니라 책상 본체의 1급 디자인 도구(실물 카드·개념 프레임·자석 커넥터·공용 시각 위젯 4종·옵트인 `Storyline`)를 조합하는 **표현 원리**로 확정했다. 생성된 책상 객체는 일반 카드처럼 사용자가 직접 편집·이동·삭제할 수 있으며, `Storyline` 삭제가 실물 카드나 답변 본문을 지우지 않는다. 공유·반출 정책만 Snapshot·협업의 같은 선택을 따른다. [Atlas BRIEF-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-briefing-principle), [Contract §8.1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-briefing-principle).
- **상태**: `DECIDED (원리·책상 편집)` · 공유·반출 세부만 `HUM-SNAPSHOT-001` / `HUM-COLLAB-001` 연동

<a id="hum-brief-002"></a>
#### HUM-BRIEF-002 — 작은 화면에서 여러 근거를 보여주는 기본 방식

- **당시 질문**: 한 단계의 여러 근거를 동시에 읽을 크기로 담을 수 없을 때, 모든 근거의 위치를 작게 보여주는 개요를 우선할 것인가, 한 근거를 읽을 크기로 보여주고 목록에서 다른 근거를 고르는 방식을 우선할 것인가?
- **사용자 답변 — 2026-10-29**: “전체 근거의 위치를 축소해서 한눈에 보여주기”.
- **결정**: 한 단계의 여러 근거를 동시에 읽을 크기로 담기 어려우면 기존 카드의 원래 위치와 크기를 유지한 채 전체 근거 위치의 축소 개요를 우선한다. 한 근거를 읽을 크기로 보여주고 목록에서 다른 근거로 바꾸는 방식은 기본으로 삼지 않는다. 축소 개요에서 모든 본문을 동시에 읽을 수 있다는 뜻은 아니다.
- **발견된 상황 — 2026-10-29**: 720×600 격리 화면의 다중 근거 단계에서 본문 대신 축소된 묶음 표식이 보였다. 단계 버튼·댓글에 키보드로 도달하는 것과 근거를 읽고 이해하는 것은 별개의 수용 기준이다. 현재 배율 계산의 불필요한 과축소 여부는 추가 계측이 필요하지만, 넓게 떨어진 여러 자료를 원래 위치 그대로 동시에 읽을 크기로 담는 데에는 화면 크기의 한계도 있다.
- **확정된 경계**: 이 선택만으로 기존 카드의 위치를 바꾸거나 프레젠테이션용 사본을 새로 만들지 않는다. 사용자가 이동·선택·입력을 시작한 뒤 늦게 준비된 근거가 그 작업을 덮지 않는다.
- **왜 사용자 결정인가**: 같은 단계에서 전체 맥락과 개별 근거의 가독성 중 무엇을 먼저 보여줄지, 다음 근거를 확인하는 사용 흐름이 달라진다. 편집·지속·공유 권한인 HUM-BRIEF-001과는 다른 선택이다.
- **영향**: [Atlas AI-05](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ai-05), [Contract §8](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-answer-briefing), [다중 근거 가독성 점검](../../ideas/confirmed/EGDESK_VISION_GAP_LEDGER.md#briefing-small-screen-reading).
- **계속 가능한 작업**: 동일 대상을 유지한 카메라 맞춤의 좌표·가림 계산을 계측하고, 계산 오류가 확인된 부분만 보정한다. 근거의 정확한 범위·부분 재시도·키보드 진입·댓글 보존 검사는 선택과 독립적으로 진행한다.
- **2026-12-13 에이전트 자율 배치 결정 보완**: 작은 화면 개요 표시 자체는 기존 카드를 무단 복제하지 않되, 에이전트가 브리핑 연출을 구성할 때는 내용과 흐름에 따라 기존 카드 재배치까지 자율 판단해 수행하는 것을 허용한다(단, 모든 변경을 `undoGroupId`로 묶어 `⌘Z` 1회 일괄 원복을 보장). [Contract §8.1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-briefing-principle).
- **상태**: `DECIDED` (2026-10-29 기본 방향 확정, 2026-12-13 자율 배치 + 1회 Undo 경계 보완)

<a id="hum-read-001"></a>
#### HUM-READ-001 — Smart Read 가시성과 사용자 개입 시점

- **추천·대안**: [자료 읽기·상세 확인·범위 조정](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-reading)
- **질문**: 별도 사용자 결정은 남기지 않는다. 기본/상세 표시, Reader 배분·동시성·추정과 개입 컨트롤은 위임된 설계다. 새 계정·추가 비용·권한 밖 사용을 사전 위임할 범위만 HUM-ENGINE-001의 같은 선택을 따른다.
- **확정된 부분**: 읽기 범위 조정, 원문 coverage 검사, 자동 admission·Reader 전환과 허용된 복구의 경로가 상세 설계에 있다. 실제로 필요한 비밀번호·권한·대체 원본만 해당 작업과 연결해 요청하며 일반 읽기를 매번 승인받지 않는다.
- **왜 사용자 결정인가**: 이 항목 자체는 사용자 결정이 아니라 설계 책임으로 해소한다. 계정·비용·권한 정책만 연결된 항목의 결정을 따른다.
- **영향**: [Atlas READ-01–03](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-read-01), [Contract §2.1–2.4](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-smart-read)
- **계속 가능한 작업**: [자동 읽기 배분·Reader 재호출·실제 입력·오류 복구](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-reader-observation)의 설계를 바탕으로 허용된 범위의 읽기 구현과 입력·누락·복구 검사를 진행할 수 있다.
- **상태**: `RESOLVED-BY-DESIGN` — 제품 기본값을 새로 승인한 뜻이 아니며 표시·읽기 제어의 상세 설계를 연결한다.

<a id="hum-snapshot-001"></a>
#### HUM-SNAPSHOT-001 — Snapshot 보존·가림·삭제 연동

- **추천·대안**: [근거 보존·삭제·철회 정책 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-retention)
- **질문**: 보존을 참조·사용자 고정 중심으로 할지 기간 중심으로 할지, 권한 철회 뒤 허용된 개인 과거 사본을 어디까지 열람할지, 원문 삭제를 packet·파생물에 어디까지 연동할지, 원문·packet·파생물 중 어디까지 가림을 적용할지와 가림 처리 전 사본을 보존할지 각각 선택한다. 출처·조직의 강제 조건을 이 선택으로 완화할 수는 없다.
- **관련 후보**: [진행 중 활동의 Live/Snapshot 기본값](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-activity-navigation), [원본·Reader packet·파생 요약의 삭제·공유 철회](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-retention).
- **왜 사용자 결정인가**: 투명성, 개인정보, 로컬 저장량과 과거 답변 재현성의 trade-off다.
- **영향**: [Atlas M5-F](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-m5-f), [Contract §4.1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-observation-fidelity), [§15](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-storage-export)
- **계속 가능한 작업**: [과거 원문·실제 전달 자료·Live·가림·삭제](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-reader-observation)의 설계를 바탕으로 선택할 보존·가림 정책별 구현과 파생 사본 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-engine-001"></a>
#### HUM-ENGINE-001 — AI Engine 계정 기본 선택 범위

- **추천·대안**: [첫 사용·실행 계정 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-first-use), [실행 설정·사전 위임·적용 시점](../references/design-synthesis/egdesk-ux-realization-proposals.md#execution-settings), [협업 계정 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-collaboration)
- **질문**: 기본 AI 계정을 앱·Desk·방·이번 요청 중 어디에 기억할 것인가? 후속 실행의 계정 선택을 명시한 대상·기간·한도 안에서 미리 위임할 수 있는가, 전환마다 직접 선택하는가? 이용 조건상 허용되는 개인·공용 Engine 계정 각각의 사용 위임 범위와 협업 비용 귀속은 HUM-COLLAB-001과 한 번만 선택한다. 공용 Engine 계정은 실제 직원이나 업무 사이트 계정의 신원을 대신하지 않는다.
- **온보딩에서 남은 선택**: 최초 Codex 로그인 성공을 이용해 기기 내 EG-Desk 브라우저 프로필을 자동 준비하는 방식을 채택할 것인가? 첫 로그인 전 이용하던 Browser의 자료·쿠키를 어떤 프로필에서 계속 사용할 것인가? 별도 EG-Desk 온라인 회원·협업 identity까지 연결할지는 HUM-REMOTE-001의 인프라·인증 범위와 함께 결정한다. [단일 로그인 후보와 한계](../references/design-synthesis/egdesk-ux-realization-proposals.md#onboarding-account-options). 이는 로그인 가능성 질문을 확정된 가입 정책으로 승격하지 않기 위한 구분이다.
- **확정된 부분**: 실제 계정과 Run의 binding은 보존한다. 로그아웃·quota 소진을 이유로 진행 중 Run을 다른 계정으로 조용히 옮기지 않으며, 인증·권한·사용 한도 부족은 서로 다른 상태로 복구한다.
- **관련 후보**: [Reader·Worker 전체 예산과 quota 소진](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-reader-budget), [협업자가 사용할 실행 계정·quota](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-collaboration-authority).
- **왜 사용자 결정인가**: 사용 편의와 잘못된 계정 quota 사용 위험의 균형을 정한다.
- **영향**: [Atlas ENGINE-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-engine-01), [Contract §14.1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-engine-profile)
- **계속 가능한 작업**: [계정별 연결·선택·갱신·교체·실제 적용](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-identity)의 설계를 바탕으로 선택할 기본 범위·위임 정책별 구현과 계정 격리 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-agent-001"></a>
#### HUM-AGENT-001 — 기본 Codex 먼저 사용하고 Agent는 선택적으로 생성

- **화면 연결**: [첫 사용·기본 Codex](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-first-use)
- **질문**: Agent 생성 전에 요청할 수 있는지에 대한 선택은 끝났다. 계정·권한·기억·공유의 미결 정책은 HUM-ENGINE-001, HUM-RUN-001, HUM-CONV-001에서 각각 다룬다.
- **결정**: 인터넷 연결과 Codex 인증을 갖추면 사용자 정의 Agent Profile 없이 기본 Codex로 Desk에서 대화·작업할 수 있다. 기본 모드는 별도 인격체·personality 설정·Agent 생각 버블을 먼저 만들거나 설정하도록 요구하지 않는다. 사용자가 Agent를 생성하면 담당자 정체성·역할·personality와 생각 공간이 추가된다. 기본 Codex에도 현재 실행 계정·모델·허용 도구·위임·승인·입력 기록의 공통 보장은 적용한다.
- **결정 출처**: 제품 소유자 대화, 2026-09-12–13. ‘기본 Agent 제공 또는 설정 강제’라는 이전 양자 선택을 대체한다. 제품 의미의 결정이며 구현·시뮬레이션 완료 판정이 아니다.
- **관련 후보**: [Engine·Agent·조직 지식 없는 최초 사용](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-first-use). 조직 지식 미설정과 실제 읽기 실패는 다른 상태로 다룬다.
- **왜 사용자 결정인가**: 최초 사용 난이도와 제품이 기본으로 부여하는 Agent 행동 범위·책임 기대가 달라진다.
- **영향**: [Atlas 최초 설정](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-first-use), [AGENT-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-agent-01), [기본 실행 기술 계약](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-first-use)
- **계속 가능한 작업**: 기본 Codex 첫 요청과 [선택적 Agent 생성·활성화](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-agent-profile)를 독립적으로 구체화할 수 있다. 현재는 문서 반영 단계이며 새 흐름의 시뮬레이션·구현 검증은 남아 있다.
- **상태**: `DECIDED`

<a id="hum-run-001"></a>
#### HUM-RUN-001 — Agent·Profile·Run·Task·Memory와 실행 수명주기

- **추천·대안**: [지속 기억·조직 규칙 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-memory), [강제 제한·기본값·이번 지시](../references/design-synthesis/egdesk-ux-realization-proposals.md#policy-conflicts), [실행 설정·전환 시점](../references/design-synthesis/egdesk-ux-realization-proposals.md#execution-settings), [업무 귀속·조정 전달 흐름](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-chat)
- **질문**: 기억을 명시 저장할지 사전 동의 범위에서 자동 축적할지, 개인/선택 Agent의 재사용 범위와 Profile 공유 기본값은 무엇인지, 지속 Profile·Desk·조직 설정의 편집을 설정 소유자만 할지 변경 유형별 수임자에게 허용할지 선택한다. 허용된 기본 정책 간 우선순위와 범위 내 Profile·모델 자동 조정의 위임도 별도 선택이다.
- **권한 수명 후보 — `BROWSER-CARD-GRANT-01` (`PROPOSED`, 제품 소유자 미확정)**: 일반 Browser 카드의 Agent 접근은 기본 관찰(`observe`)로 두고, 카드별 상호작용 권한은 한 Run에만 부여하는 방식을 추천한다. 이 권한은 Run 종료, 대상 Card 또는 계정 변경, 명시적 철회 시 만료한다. 대안은 철회 전까지 유지하는 지속 권한이다. 일반 상호작용의 최종 활성화는 제품 소유자 선택을 기다리며, 제한된 fixture QA와 UI 준비는 계속할 수 있다. 위임 기간과 관찰·제어권의 관계는 [HUM-COLLAB-001](#hum-collab-001)과 함께 판단한다.
- **설계와 구분**: 이미 정한 같은 Run 조정, 실제 적용 시점 표시, 구성 병합·검사·미지원 전환의 복구는 위임된 설계다. 기술 인터페이스가 허용하는 시점과 실제 적용 증거를 제공하며, 반영 시점 자체를 재승인받지 않는다.
- **확정된 부분**: 첫 모델 호출 전에 System이 적용되는 조직·Desk·Agent 정책에서 현재 Ontology와 필요한 자료를 조회·결합한다. 사용자에게 revision 번호 입력을 요구하지 않는다. 새 도구 관찰·사용자 조정·관련 Ontology 변화는 같은 Run의 가능한 가장 이른 다음 모델 호출에 반영한다. 이전 호출의 실제 입력은 보존하며, 일반적인 조정에는 일시 중지·새 attempt·fork를 요구하지 않는다. 실행 권한·승인 대상·동시 쓰기 조건이 깨진 행동만 재검증한다.
- **왜 사용자 결정인가**: 사용자가 누구에게 무엇을 위임했고 어떤 설정·기억·권한으로 실행됐는지 이해하고 통제하는 제품 책임 모델을 정한다.
- **영향**: [Atlas AGENT-01–03](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-agent-01), [AI-01–02](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ai-01), [Contract §14](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-agent-run-binding)
- **계속 가능한 작업**: [지시·기억·모델·실행 조정·재시도·계속](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-run-control)의 설계를 바탕으로 선택할 기억·위임 정책별 구현과 상태 전이 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-orch-001"></a>
#### HUM-ORCH-001 — Task graph·dependency·approval·integration의 사용자 통제

- **추천·대안**: [예약·닫기 정책 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-agenda), [업무별 중지·기여 통합 흐름](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-chat)
- **질문**: Board를 닫은 뒤 미래 예약을 일시정지 상태로 보존할 것인가, 함께 삭제할 것인가? 다른 열린 Board에서 계속 유지할 실행의 소유 범위는 HUM-SURFACE-001의 같은 선택이다. Task·교환의 화면상 표시 깊이는 별도 사용자 결정으로 남기지 않는다.
- **관련 후보**: [Board 닫기와 미래 예약·의존 작업](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-recurring-close), [현재 조정의 업무 대상](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-conversation-target). 기존 위임 안의 일반 분할·검토·복구마다 사람 승인을 요구하지 않는다.
- **왜 사용자 결정인가**: 자동 실행의 자율성, 사용자 통제 시점, 승인으로 멈추는 범위와 여러 기여를 최종 결과로 묶는 책임이 달라진다.
- **영향**: [Atlas AI-06–07](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ai-06), [Contract §9](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-dependency-orchestration), [§11](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-parallel-agents)
- **계속 가능한 작업**: [의존 작업·기여·실패·중지·승인과 복귀](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-approval)의 설계를 바탕으로 선택할 예약 정책별 구현과 독립 작업·중복 실행 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-code-001"></a>
#### HUM-CODE-001 — 사람 대상 코딩 UX와 검증 완료 기준

- **원본 저장의 임시 지원 방식 — 확인 필요(2026-10-29)**: [10월 24일 D-X1·D-X2](../references/reference-adoption-map.md)는 사용자가 누르는 원본 저장·변경 되돌리기를 허용한다. 기존 [파일 저장 안전 계약](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#impl-files)은 외부 쓰기와의 경합까지 보호할 수 없는 경우 작업사본·새 파일 저장으로 제한한다. 현재 일반 로컬 파일 경로는 저장 직전에 내용을 비교하지만 비교와 파일 교체 사이에 다른 앱이 쓰는 경우까지 배제하지 못한다. 실제 사용자 파일 손실이 발생했다는 뜻은 아니다.
- **추가 질문**: 강한 경합 보호가 검증되기 전에도 일반 편집기처럼 저장 직전 비교를 거친 원본 저장·되돌리기를 제공할 것인가, 아니면 그동안은 작업사본과 새 파일 저장만 제공할 것인가? 앞의 선택은 아주 짧은 동시 쓰기 경합의 잔여 위험을 수용하고, 뒤의 선택은 기존에 승인한 원본 편집 사용성을 제한한다. 이번 점검에서는 둘 중 하나로 자동 결정하거나 기존 원본 저장을 제거하지 않았다. 구현의 추가 보호와 합성 파일 경합 시험은 별도로 계속할 수 있다.
- **추천·대안**: [파일 형식별 출시 지원 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-files)
- **질문**: 각 파일 형식의 보기·AI 판독·직접 편집·Snapshot에서 첫 지원으로 약속할 결과는 무엇인가? 최종 편집 경험에서 외부 앱 연결로 충족 가능한 형식과 Desk 안에서 편집이 완결되어야 하는 형식은 무엇인가? 첫 지원 순서와 최종 기능 범위는 별개다.
- **관련 후보**: [파일 형식별 보기·판독·편집·Snapshot 지원](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-file-support). 일반 문서·표·이미지의 지원 범위도 함께 정하며 모든 형식 편집을 전제하지 않는다.
- **왜 사용자 결정인가**: AI의 내부 실행 수단과 사람이 이해·검토·수정하는 주 coding experience의 우선순위를 정한다.
- **영향**: [Atlas CODE-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-code-01), [TERM-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-term-01), [Contract §6–7](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-coding-surface)
- **계속 가능한 작업**: [다중 PC 파일·형식별 편집·변경 검토·Terminal](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-files)의 설계를 바탕으로 선택할 지원 형식별 구현과 보존·편집·검증 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-export-001"></a>
#### HUM-EXPORT-001 — 로컬 데이터·`.egdesk` 기본 포함 범위와 보호

- **추천·대안**: [반출입·보호 정책 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-retention), [새 기기의 자원 연결 흐름](../references/design-synthesis/egdesk-ux-realization-proposals.md#flow-portable), [설정·연결·기록 초기화 흐름](../references/design-synthesis/egdesk-ux-realization-proposals.md#data-reset)
- **질문**: 기존 복원·근거 기록 외에 추가 오프라인 원문과 종료 후 일반 form 값을 어디까지 보관할지, bundle에 어떤 항목을 기본 포함할지, 부분 묶음·암호화·가져오기 기본값을 각각 선택한다. 기록 초기화의 영구 삭제/기한부 복구와 초기화 전 선택 백업/자동 보호 사본도 독립적으로 선택한다. 로컬 저장·보존·삭제·초기화·반출을 한 정책으로 묶지 않는다.
- **초기화에서 남은 선택**: 앱 환경설정·계정 연결·Profile 정의·업무 기록을 각각 독립적으로 초기화할 수 있게 할지와 삭제되는 범위, 기록 복구·백업 기본값을 선택한다. 범주명·선택 UI는 위임된 설계다. 이 PC 정리와 공유 원본 삭제를 구별하며 provider 연결 철회·외부 파일 삭제를 같은 효과로 묶지 않는다.
- **관련 후보**: [새 기기의 파일·계정·실행 재연결](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-portability), [참조는 있지만 전송 권한이 없는 원본·파생물](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-retention). 참조된 비공개 원본이 자동 포함되지는 않으며, 제외 참조를 설명할지 해당 내보내기를 막을지는 남은 선택이다.
- **왜 사용자 결정인가**: 이동 편의, 파일 크기, 개인정보와 복원 충실도를 바꾼다.
- **영향**: [Atlas DATA-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-data-01), [Contract §15.1](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-portable-bundle)
- **계속 가능한 작업**: [로컬 저장·독립 초기화·반출입·키·재연결](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-portable)의 설계를 바탕으로 선택할 보관·초기화·묶음 정책별 구현과 복원 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-gov-001"></a>
#### HUM-GOV-001 — Ontology 사용자 편집 권한

- **추천·대안**: [기억·조직 규칙·검토 권한 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-memory)
- **질문**: 권한 있는 사용자의 직접 편집·활성화, 일반 사용자의 허용된 후보 제안, 읽기 전용 검사를 각각 어디까지 제공할 것인가? 사람이 실제 판단해야 할 변경 유형과 사전 위임할 범위는 무엇인가?
- **관련 후보**: [현재 업무 조정·개인 기억·조직 규칙의 경계](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-knowledge-memory). 의미 수락·승격·활성화의 책임 구분 자체는 별개 인원을 요구하지 않는다. 조직별 사람 검토 범위와 단계별 확인·위임 정책은 남은 선택이다.
- **왜 사용자 결정인가**: Agent cycle을 제약하는 운영 model을 누가 바꿀 수 있는지와 검증·승격 책임을 정한다.
- **영향**: [Atlas ONT-01–02](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ont-01), [Contract §10](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-ontology-runtime)
- **계속 가능한 작업**: [Ontology 조회·후보·직접 편집·활성화·권한](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-e24-ontology-governance)의 설계를 바탕으로 선택할 편집·위임 정책별 구현과 적용 근거 검사를 진행할 수 있다.
- **상태**: `OPEN`

<a id="hum-a11y-001"></a>
#### HUM-A11Y-001 — 최종 접근성 기준선

- **지원 비교**: [OS·보조기술·언어·확대 조합](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-input), [편집 가능한 대체 화면과 인수 절차](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#impl-input)

- **질문**: EG-Desk 자체 화면의 목표 접근성 수준과 출시 OS·보조기술·언어·확대 조합 중 어디까지 지원을 약속할 것인가? 기본 키보드·포커스 복귀·이름/상태·모션 감소·비공간 대안은 선택 대상이 아니다.
- **왜 사용자 결정인가**: 출시 시장·지원 약속·acceptance 범위와 검증 비용을 함께 바꾸는 제품 기준선이다.
- **영향**: [Atlas UX-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-ux-01), [Contract §16](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-accessibility)
- **확정된 부분**: 키보드·focus 복귀, 이름·상태 안내, 움직임 감소와 비공간 대안은 모든 핵심 흐름에 필요하다. 이 동등 조작 경로를 제공할지 다시 결정하지 않는다.
- **계속 가능한 작업**: [동등 조작·지원 조합](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-input)의 설계를 바탕으로 키보드·입력기·초점 복귀·비공간 대안을 구현하고 검사할 수 있다. 지원 약속은 위 비교표의 조합을 선택해 정한다.
- **상태**: `OPEN`

<a id="hum-collab-001"></a>
#### HUM-COLLAB-001 — 공유 범위·역할·동시 작업·computer-use 제어권

- **추천·대안**: [협업자의 접근·실행·비용 비교](../references/design-synthesis/egdesk-ux-realization-proposals.md#decision-collaboration), [동시 변경·되돌리기](../references/design-synthesis/egdesk-ux-realization-proposals.md#collaboration-changes), [Desk 소유·관리 이전·복구](../references/design-synthesis/egdesk-ux-realization-proposals.md#desk-ownership)
- **질문**: 초대의 기본 권한을 관찰만으로 할지 대화 참여까지로 할지, 위임을 해당 업무까지로 할지 회수 전까지로 할지, 타인 변경의 수락·역변경을 누가 할지 각각 선택한다. 관찰·대화·Agent 실행·업무 계정 사용·PC 제어의 위임 가능 주체와 범위도 각각 선택한다. 단일/공동 소유, 소유권 이전 주체, 복구 위임 유무와 이전 후 기존 복구 위임의 존속도 독립된 선택이다. Engine 비용 기본값은 HUM-ENGINE-001과 공유한다.
- **공용 Board 공동 개설(미결정)**: 기존 보드에 초대하지 않고 두 사람이 새 보드를 만들 때 개설 수락, 가입·제외·폐쇄, 의견 충돌과 마지막 관리자 이탈은 누가 처리하는가? 단기 업무나 상시 팀에서 원본 제공자가 떠난 뒤 공동 산출물은 어떤 조건에서 남는가? Desk 공동 소유 정책을 자동 적용하지 않는다. [목표 시나리오](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-joint-board-start) · [발췌·파생물 보존](#hum-snapshot-001) · [원격 인프라](#hum-remote-001)
- **외부 행동 위임**: 외부 서비스·원본 파일 등에 실제 영향을 주는 행동은 어디까지 매번 사전 승인하고, 어디까지 명시한 대상·행동·기간·한도 안에서 상시 위임할 것인가?
- **직원 대화 공유·보관**: 직원 대화 원문·요약·첨부의 업무 참여자와 타 부서 공유 범위, 개인·업무 대화의 보관 범위는 무엇인가? 대화 공개 기본값과 보관·삭제 정책은 각각 HUM-CONV-001, HUM-SNAPSHOT-001·HUM-EXPORT-001과 중복 없이 함께 정한다.
- **같은 범위에서 남은 선택**: 동시 변경이 충돌하면 누구의 변경을 어떻게 보존·수락·되돌릴 수 있게 할 것인가? Desk 소유·관리 권한의 이전·복구는 누가 할 수 있는가? 충돌 알고리즘과 컨트롤 배치는 이 선택을 만족하도록 설계한다.
- **확정된 부분**: 다중 PC·다중 사용자 방향과 관찰·제어 권한의 분리는 유지한다. 참가자 추가나 PC 연결은 모든 파일·계정에 대한 접근권 부여가 아니다. 실제 실행 위치·행위자·계정·결과 귀속을 보존하고, 연결 끊김을 종료 확인으로 처리하지 않는다.
- **관련 후보**: [협업자별 보기·실행·계정·quota·이어받기](../references/design-synthesis/egdesk-capability-scenario-connected-agent-work.md#needs-collaboration-authority). 개인 자료를 참고한 파생 요약의 공유 범위도 포함한다.
- **왜 사용자 결정인가**: 최종 비즈니스 목표인 다중 사용자 협업의 소유권·개인정보·동시 행동 충돌·통제 책임을 정한다.
- **영향**: [Atlas COL-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-col-01), [CU-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-cu-01), [조직 사용](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-org-use), [Contract §12](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-collaboration-computer-use), [조직 실행 계약](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-org-execution)
- **계속 가능한 작업**: [초대·역할·동시 변경·소유권 이전·PC 제어](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-e24-collaboration-manage)의 설계를 바탕으로 선택할 권한 정책별 로컬 모의 구현과 경합·철회 검사를 진행할 수 있다.
- **상태**: `OPEN`; 실제 원격 전송·identity·server provision은 `HUM-REMOTE-001`과 별도 승인 대상.

<a id="hum-remote-001"></a>
#### HUM-REMOTE-001 — 원격 협업·관찰·동기화 인프라

- **구성 비교**: [전송·녹화·동기화·백업의 독립 선택](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-e24-computer-use-observe), [전송 구조·공급 방식·승인 범위](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#impl-e24-remote-transport)

- **질문**: 원격 협업의 전송 대상, Desk 밖 관찰의 화면 범위·실시간/기록 보관, 기기 간 동기화 대상과 원격 백업 제공 범위를 각각 선택한다. 호스트·업무 데이터와 백업을 회사 내부·외부·혼합 중 어디까지 둘 수 있는지도 선택한다. 실제 공급자·호스팅·비용·데이터 이전의 집행 승인은 구성과 비용이 명시된 기존 승인 절차에서 별도로 받으며, 이 정책 선택을 포괄 비용 승인으로 취급하지 않는다.
- **왜 사용자 결정인가**: 외부 인프라·데이터 전송·비용·새 권한 경계다.
- **영향**: [Atlas COL-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-col-01), [CU-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-cu-01), [DATA-01](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-data-01), [조직 실행 계약](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-org-execution), [조직 전달 순서](../../ideas/confirmed/EGDESK_VISION_GAP_LEDGER.md#org-delivery-priority)
- **계속 가능한 작업**: [관찰·녹화·동기화·백업의 독립 구성](../references/design-synthesis/egdesk-ux-realization-proposals.md#ux-detail-e24-computer-use-observe)의 설계를 바탕으로 로컬 모의 구현·연결 계약 검사와 선택한 구성의 집행 승인 준비를 진행할 수 있다. 같은 Wi-Fi 접속 자체는 권한이 아니며, 등록·승인된 지원 PC의 역할과 최초 호스트의 백업·복구 및 미확인 결과의 재실행 방지는 설계·검사할 수 있다. 회사별 PC 목록과 직원·역할 조합은 배포 설정이지 제품 개발을 막는 공통 필수 질문이 아니다.
- **상태**: `OPEN / OWNER-APPROVAL-REQUIRED`

### 0.2 2026-12 확정 제품 철학 및 브리핑 원리 결정 (`DECIDED`)

2026-12-10~13 소유자 대화 진행을 통해 확정되어 [Atlas](../../ideas/confirmed/EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md#atlas-physical-space)와 [Contract §8.1·§10.1·§13](../../ideas/confirmed/EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md#tech-2026-12-philosophies)에 반영된 핵심 결정 요약이다.

1. **물리 공간 조작 (`1동작=1액션`) 및 비주얼 온톨로지 기본화 (`2026-12-10~11`)**: ERP 텍스트 버튼 제거, 단일 드래그 스냅(드래그 중 보조키 금지), Obsidian 스타일 시각 그래프 온톨로지 기본 화면, `캔버스에 묶기` 개념 프레임, 3단계 Semantic Zoom(`Macro/Meso/Micro`)과 인과 흐름 시각화(상표 중립 명칭).
2. **기억·권한·포커스·자원 철학 (`2026-12-12`)**:
   - 기억 쓰기: 객관 사건 자동 축적 vs 의도·선호·결정 해석 확인.
   - 동적 권한: 세계 원물 자동 공유 vs 사적 경험 비공개 + 권한 승격·축소 시 매 조회 `Read-Time ACL` 재검사.
   - 포커스 비탈취: 에이전트 백그라운드 작업 시 사용자 시선 비탈취, 작업중 표시/생각 버블 클릭으로 옵트인 따라보기, 사용자 입력 즉시 양보.
   - 1인칭 승인 영수증: 불가역 외부 작업 전 일상 한국어 1인칭 확인 및 구체적 취소 문구.
   - 연속 자원 활용: 물리 부하·소멸성 구독 할당량 연속 자가 조절, 유료 크레딧 영구 보호, No Busywork Rule.
   - 보드 이동 일관성: 기억 주인은 Agent(인격체), 동일 담당 에이전트 연속성 vs 타 에이전트 스레드 분리.
   - 시크릿 분리 & 소유별 망각: 기술 시크릿 OS Vault 전용(0바이트 노출), 개인 0바이트 완전 증발 vs 조직 본문 파기 + 최소 감사 흔적.
   - 키 입력 표시: 기본 꺼짐(옵트인), 비밀번호·민감 입력 0-echo.
3. **브리핑 = 원리(Principle) + 책상 공용 디자인 툴 통합 (`2026-12-13`)**:
   - 별도 Visual Brief 시스템을 폐기·흡수하고 책상 본체 1급 디자인 도구(개념 프레임, 자석 커넥터, 공용 위젯 4종[비교·차트·도식·승인], 단일 `Storyline`)로 통합.
   - 에이전트 `desk_arrange`의 내용 기반 자율 재배치 허용(`⌘Z` 1회 일괄 원복 보장).
   - 문서·설계 정리는 구형 코드/문서 관성이 아닌 **소유자와의 실제 대화 진행 기반 기억 재구성**을 거쳐 충돌 문서를 삭제하되, 일시적 세션 운영 지시와 영구 제품 표준을 구별한다.

<a id="gap-maintenance-appendix"></a>

내부 문서 운영 기록은
[EG-Desk 제품 문서 화자·운영 정본](./egdesk-product-documentation-governance.md#doc-governance-top)에서 관리한다.
