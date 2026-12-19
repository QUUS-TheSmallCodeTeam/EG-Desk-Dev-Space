# Agent Profile·Run 추가 설계 조각

이 조각은 최종 Atlas에 합칠 네 개의 상세 흐름과 스무 개의 미결정 질문을 담는다. `Agent Profile`은 재사용 가능한 구성이고, `Agent 실행체`는 특정 Run의 유효 결합 안에서 행동하는 실행 행위자다. Profile 자체는 리소스 접근권한이나 외부 행동 권한을 부여하지 않는다.

<a id="atlas-agent-01"></a>
#### AGENT-01. Agent Profile을 검사하고 다음 실행에 사용할 revision 선택

**제품 전제**: Chat에 보이는 Agent 이름·상태와 실제 실행 구성은 연결되지만 같은 것은 아니다. Profile을 열어 보거나 편집하는 것만으로 Run이 시작되거나 권한이 넓어지지 않는다.  
**명세 상태**: 미결정 항목 있음  
**시작 상태**: EG-Desk에 0개 이상의 Agent Profile revision이 존재할 수 있다. 기본 제공 또는 예시 Profile을 최종 제품 카탈로그로 취급할지는 `Q-AGENT-02`가 정한다. Profile이 0개여도 Dock의 Chat은 열리지만, 같은 Chat view 안에 `[Agent 설정]`과 작성기·전송을 사용할 수 없는 이유가 보인다.

| # | 제품 사용자 UI 행동 | 즉시 보이는 반응 | System 처리 | Agent 처리 | 상태 변화 | 경계 및 다음 UI 행동 |
|---:|---|---|---|---|---|---|
| 1 | Chat header의 `[Agent: … ▾]` 또는 `[Agent 설정]`, 또는 Dock `[설정]` → `[Agent]`를 활성화한다. 정확한 레이블·위치·키보드 경로는 `Q-AGENT-01`, `Q-DATA-06`에서 정한다 | 선택한 Agent의 표시 정체성, Profile revision, 적용 범위, model/provider, tool capability, memory/context 정책, 권한 상한, 현재 가용성 상태가 서로 구분되어 나타난다. Profile이 없으면 `[새 Agent Profile]`이 첫 행동으로 보인다 | System은 저장된 Profile과 현재 가용성·권한 정보를 읽어 투영한다 | 없음 | 검사 화면과 포커스만 변경된다 | 원문 system instruction이나 비밀 credential 값을 반드시 노출한다고 가정하지 않는다. 표시 범위는 `Q-AGENT-08`, `Q-AGENT-12`, `Q-AGENT-13` |
| 2 | `[새 Agent Profile]`, 선택·복제·편집 중 하나로 Profile 초안을 열고 표시 이름, 허용된 personality/instruction, provider/model policy, tool 후보와 실행 제한을 수정하거나 `[취소]`한다. 외부 계정 또는 credential이 필요하면 별도의 `[계정 또는 API credential 연결]`을 제품 사용자가 실행한다 | 변경 전 revision과 초안, 각 필드의 출처·적용 범위, provider/model/tool 가용성, credential 연결 상태, 유효성 검사, `[저장] [취소]` 가능 여부가 보인다 | System은 `Q-AGENT-02`, `Q-AGENT-03`, `Q-AGENT-05`, `Q-AGENT-07`, `Q-AGENT-09`, `Q-AGENT-10`, `Q-AGENT-13`의 범위와 우선순위 규칙으로 초안을 검증한다 | 없음 | 아직 저장된 Profile이나 Run은 변경되지 않는다 | Personality, instruction, model, tool capability는 권한을 확대하지 않는다. 외부 계정·credential 연결은 `A-AUTH-01` |
| 3 | `Q-AGENT-02`에서 정할 저장/새 revision 생성 컨트롤을 활성화한다 | 저장된 새 revision, 이전 revision과의 차이, 다음 Run에 적용되는 범위, 진행 중 Run에 미치는 영향이 표시된다 | System은 검증된 새 revision을 원자적으로 저장하고 이전 revision을 보존한다 | 없음 | Profile revision이 하나 추가되거나 명시된 메타데이터만 변경된다 | 진행 중 Run을 조용히 변경하지 않는다. 활성 Run 영향과 rollback은 `Q-AGENT-14`, `Q-AGENT-16` |
| 4 | 요청 작성 화면에서 `Q-AI-07`, `Q-AI-08`, `Q-AGENT-01`에 따라 Agent/Profile revision을 선택하거나 자동 경로 지정 결과를 검사·재정의한다 | 다음 요청에 선택된 표시 정체성, Profile revision, 경로 지정 범위와 fallback 정책이 보인다 | System은 선택을 정해진 앱/제품 사용자/Desk/Agenda/대화/요청 범위에만 기록한다 | 없음 | 다음 Run의 입력 설정만 바뀐다 | 정확한 소유·지속 범위는 `Q-AGENT-01`, `Q-AGENT-02`; provider/model fallback은 `Q-AGENT-03`, `Q-AGENT-04` |
| 5 | `Q-AGENT-02`에서 정할 비활성화·사용 중단·보관·복원·삭제·내보내기/가져오기 컨트롤을 실행하거나 취소한다 | 영향받는 기본값, 과거 Run 참조, 공유 범위, 복구 가능성, migration 결과가 실행 전에 보인다 | System은 `Q-AGENT-02`의 수명주기 규칙과 데이터 경계를 검증한 뒤 확정된 행동만 적용한다 | 없음 | 성공한 경우에만 Profile lifecycle 상태가 바뀐다 | 과거 Run의 configuration snapshot과 감사 연결은 보존한다. 원격 공유/동기화는 `A-INFRA-01` 또는 `A-INFRA-03` |

**완료 증거**: 제품 사용자는 어떤 Agent 표시가 어떤 Profile revision과 연결되는지, 다음 Run에 무엇이 적용되는지, 무엇이 단지 가용 capability이고 무엇이 실제 권한인지 구분할 수 있다. 저장/선택 실패 시 이전 revision과 요청 초안은 그대로 남고 재시도 또는 취소할 수 있다.

<a id="atlas-agent-02"></a>
#### AGENT-02. 요청마다 유효한 Run configuration을 결합하고 도구 행동을 검증

**제품 전제**: 한 Run의 유효 구성은 Profile 한 개로 결정되지 않는다. System은 실제 제품 사용자 요청·위임, 대화 context, Profile revision의 instructions·personality, System·provider policy, 실제 사용 Memory revision, 현재 tool/model 가용성, 계정·리소스 권한, credential binding, 승인, Ontology version, budget·sandbox를 결합한다.  
**명세 상태**: 미결정 항목 있음  
**시작 상태**: 전송 가능한 요청 초안과 선택되거나 자동 지정된 Agent Profile revision이 있지만, 아직 유효한 Run configuration snapshot은 없다.

| # | 제품 사용자 UI 행동 | 즉시 보이는 반응 | System 처리 | Agent 처리 | 상태 변화 | 경계 및 다음 UI 행동 |
|---:|---|---|---|---|---|---|
| 1 | `Q-AI-02`의 전송/실행 컨트롤을 활성화한다 | 수락된 요청과 결합 중인 Agent/Profile, context, effective instruction, Memory, model/tool 가용성, 권한 또는 승인 대기 상태가 `Q-AGENT-12`, `Q-AGENT-18`에서 정한 수준으로 보인다 | System은 요청 시점의 제품 사용자 요청, 대화 context, Profile revision, 실제 적용할 instruction·personality·policy, Memory revision과 나머지 결합 입력을 고정해 검증한다 | 유효 결합이 완료되기 전에는 없음 | Run 후보와 configuration snapshot 후보가 생긴다 | 필수 model/tool/Profile이 유효하지 않으면 `Q-AGENT-04`, `Q-AGENT-20`의 수정·대체·대기·중지 UI로 이동한다 |
| 2 | 필요한 경우 `Q-AI-11`, `Q-AGENT-06`, `Q-AGENT-07`, `Q-AGENT-13`의 context/구성 검사 컨트롤로 포함 범위를 줄이거나 허용된 override를 선택하고 확정한다 | 제품 사용자 요청, 대화 context, Profile instructions·personality, System policy의 적용 순서, 실제 포함 Memory revision과 포함 이유, 활성 tool, 실제 권한, approval gate, Ontology version, budget가 서로 다른 항목으로 표시된다 | System은 결정된 우선순위와 교집합을 다시 계산해 불변 configuration snapshot을 생성한다 | 없음 | 유효한 Run configuration revision이 생성된다 | `capability ∩ 현재 가용성 ∩ 작업 위임 ∩ 계정·리소스 권한 ∩ 유효 승인 ∩ 실행 제약` 밖의 행동은 활성화되지 않는다 |
| 3 | 없음 — 유효한 결합이 준비되면 실행된다. 사용자는 `Q-AI-02`로 중지할 수 있다 | Run 상태, 사용 중인 request/Profile/config/Memory revision과 제한 사유가 결정된 노출 수준으로 보인다 | System은 Run을 예약하고 상태 전환을 기록한다 | Agent 실행체가 snapshot에 고정된 요청·context·effective instruction·Memory·model·tool·제약 안에서 추론한다 | Run이 queued/running/waiting 중 하나로 전환된다 | Agent는 Profile, prompt, personality를 근거로 권한을 스스로 넓힐 수 없다 |
| 4 | Agent가 제안한 행동이 별도 검토 대상이면 `Q-AGENT-05`에서 정할 행동 검토 진입 컨트롤을 열고, 대상·계정·예상 효과를 확인한 뒤 `허용`, `거부` 또는 `취소` 컨트롤을 활성화한다. 위임 범위 안의 일반 행동에는 추가 클릭을 요구하지 않는다 | 대상 리소스, 정확한 행동, 입력 소유자, credential/account context, 예상 외부 효과, 승인 필요 사유와 선택 결과가 보인다 | System은 각 tool 요청 시점에 snapshot과 현재 권한·가용성·철회 상태를 다시 검증하고 credential은 비밀값이 아닌 관리되는 binding으로 전달한다 | Agent는 허용된 tool 요청만 제출하고 거부·취소 결과를 다음 계획에 반영한다 | 허용된 행동만 실행 상태가 되고, 거부·취소는 감사 가능한 상태로 남는다 | 검토 화면 열기 실패, 실행 실패, 재시도, 원 대상 포커스 복귀와 재진입은 `Q-AGENT-05`; 새 credential·외부 범위·비용·배포·민감 데이터 전송은 `A-AUTH-01`–`A-AUTH-03` |
| 5 | 완료·부분 완료·실패 후 `Q-AGENT-11`, `Q-AGENT-12`, `Q-AGENT-18`의 실행 세부정보/증거 진입 컨트롤을 활성화한다 | 사용한 Profile/config revision, provider/model, tool, context·Ontology revision, 권한 결정, handoff, 출력과 독립 증거가 서로 구분되어 보인다 | System은 정해진 감사·보존 규칙으로 기록을 투영한다 | Agent는 결과와 evidence candidate를 제출할 수 있으나 자신의 성공을 인증하지 않는다 | Run은 completed/partial/failed/stopped 중 하나가 된다 | 클릭, spinner, API 응답 또는 Agent 보고만으로 외부 효과 성공을 주장하지 않는다 |

**완료 증거**: Run 결과에서 실제 사용된 configuration snapshot을 식별할 수 있고, 각 tool 행동이 capability·가용성·권한·승인 검사를 통과했는지 추적할 수 있다. Profile의 선언값과 유효 권한, 승인과 실행 성공은 합쳐지지 않는다.

<a id="atlas-agent-03"></a>
#### AGENT-03. model·tool·Profile 변경 뒤 Run 재시도·재개·분기

**제품 전제**: 실행 중 또는 실패한 Run을 조용히 다른 구성으로 계속하면 동일성과 재현성이 무너진다. retry, resume, fork, checkpoint 및 새 요청은 서로 다른 상태 전환이다.  
**명세 상태**: 미결정 항목 있음  
**시작 상태**: Run이 진행 중이거나 waiting/failed/stopped 상태이고, model/provider/tool/Profile/context/Ontology/권한 중 하나가 변경되었거나 더 이상 가용하지 않다.

| # | 제품 사용자 UI 행동 | 즉시 보이는 반응 | System 처리 | Agent 처리 | 상태 변화 | 경계 및 다음 UI 행동 |
|---:|---|---|---|---|---|---|
| 1 | 실패 또는 변경 알림에서 `Q-AGENT-16`, `Q-AGENT-20`의 세부정보 컨트롤을 활성화한다 | 어떤 구성 요소가 언제 바뀌었는지, 기존 snapshot으로 재개 가능한지, fallback·retry·fork·stop 선택지가 기존 결과에 어떤 영향을 주는지 보인다 | System은 기존 Run snapshot과 현재 가용 상태를 비교한다 | 없음 | 검사 상태만 변경된다 | fallback을 선택하지 않았는데 model/provider를 조용히 바꾸지 않는다 |
| 2 | `Q-AGENT-14`, `Q-AGENT-16`에 따라 재시도·재개·checkpoint에서 계속·새 구성으로 fork·새 요청·중지 중 하나를 활성화하거나 취소한다 | 선택한 전환, 보존할 메시지/출력/evidence, 새 configuration revision, 외부 효과 중복 위험과 `확정`·`취소` 가능 여부가 실행 전에 보인다 | System은 선택한 전환이 안전한지 검증하고, 새 구성이면 새로운 Run/config revision 관계를 만든다 | 아직 없음 | 기존 Run을 보존한 채 같은 Run 재시도 또는 새 Run 분기 후보가 생긴다 | 전환 검사 실패·컨트롤 실패·재시도·원 Run 포커스 복귀·재진입은 `Q-AGENT-14`, `Q-AGENT-16`; 외부 효과가 불명확하면 자동 재시도하지 않는다 |
| 3 | `Q-AGENT-14`, `Q-AGENT-16`의 전환 확인 화면에서 차이와 영향을 검토한 뒤 `확정` 또는 `취소` 컨트롤을 활성화한다 | 기존 Run과 새/재개 Run의 연결, 적용된 Profile/model/tool/context/Ontology/권한 차이, 실행·취소 결과와 포커스 목적지가 보인다 | System은 확정된 전환만 기록하고 유효한 Run을 예약하며, 취소되면 기존 Run과 선택 상태를 바꾸지 않는다 | Agent는 새 snapshot에 결합된 뒤에만 재개하거나 새로 시작한다 | 성공한 경우에만 Run 상태와 lineage가 변경된다 | 진행 중 Profile 편집은 기존 Run에 소급 적용되지 않는다. 실패 후 같은 확인 화면 또는 원 Run으로 돌아가는 규칙은 `Q-AGENT-14`, `Q-AGENT-16` |
| 4 | 결과 화면에서 이전 시도와 현재 시도를 전환하거나 비교하고, 필요한 경우 `Q-AI-04`의 재시도/중지 행동을 실행한다 | 시도별 출력·비용·증거·실패·configuration 차이와 현재 정본 결과가 구분되어 보인다 | System은 lineage와 독립 성공을 보존하고 결정된 정본/부분 결과 규칙만 적용한다 | Agent는 자신에게 바인딩된 시도의 결과만 생성한다 | 결과 선택·작업 상태가 변경될 수 있다 | 다른 구성으로 성공했다는 사실이 이전 시도의 기록을 덮어쓰지 않는다 |

**완료 증거**: 모든 resume/retry/fork는 어느 configuration snapshot에서 실행되었는지와 이전 Run과의 관계가 분명하다. 가용성 변화, 취소 또는 실패 후에도 이미 생성된 메시지·산출물·증거는 정해진 보존 규칙에 따라 남으며 외부 효과가 중복됐다고 숨기지 않는다.

<a id="atlas-sys-01"></a>
#### SYS-01. runtime 경계 장애를 관찰된 범위까지만 진단하고 복구

**제품 전제**: bridge, helper, transport, provider conversation, process, view는 서로 다른 실패 경계다. 하나가 실패했다는 관찰만으로 다른 경계의 원인을 단정하지 않는다.  
**명세 상태**: 미결정 항목 있음  
**시작 상태**: 제품 사용자가 사용 중인 view 또는 Agent Run에서 연결 끊김, 응답 없음, process 종료, provider 오류, 투영 실패 중 하나가 관찰되었지만 전체 원인은 아직 확인되지 않았다.

| # | 제품 사용자 UI 행동 | 즉시 보이는 반응 | System 처리 | Agent 처리 | 상태 변화 | 경계 및 다음 UI 행동 |
|---:|---|---|---|---|---|---|
| 1 | 해당 view·Run·오류 표시에서 `Q-AGENT-20`과 `Q-RESTORE-03`, `Q-VIEW-03`, `Q-AI-04`, `Q-TERM-03` 중 대상에 맞는 `세부정보` 또는 `복구` 컨트롤을 활성화한다 | 각 경계의 마지막 확인 상태와 시간, 실제로 관찰된 실패, 영향받는 기능, 계속 사용 가능한 기능이 구분되어 보인다. 원인이 확인되지 않았으면 `원인 미확정`으로 표시된다 | System은 bridge/helper/transport/provider conversation/process/view의 상태를 서로 독립적으로 조회하고 관찰 증거만 기록한다 | 진단 요청이 별도로 위임되지 않았다면 없음 | 검사 상태만 바뀌며 영향받지 않은 Run·view·결과는 유지된다 | 세부정보를 열 수 없음, 재검사, 원 표시 포커스 복귀와 재진입은 `Q-AGENT-20`; spinner 정지만으로 인접 경계 원인을 단정하지 않는다 |
| 2 | `Q-AGENT-20`에서 경계별로 정할 `다시 검사`, `재연결`, `새 process 실행`, `snapshot 열기`, `provider/tool 대체`, `중지` 중 표시된 컨트롤 하나를 활성화하거나 취소한다 | 선택한 행동이 어느 경계만 변경하는지와 기존 출력·세션 동일성·외부 효과 중복 위험, 확정·취소 결과가 실행 전에 보인다 | System은 현재 동일성과 권한을 다시 검증한 뒤 선택한 경계만 재구성·재연결·재실행한다 | 진단/복구가 위임된 경우에도 Agent는 허용된 도구 행동만 요청하며 System 상태를 추측으로 덮어쓰지 않는다 | 성공한 경우에만 선택한 경계의 상태가 변경된다 | 실패·재시도·원 오류 포커스 복귀·복구 화면 재진입은 `Q-AGENT-20`; 동일 process 증거가 없으면 새 실행 또는 snapshot으로 표시한다 |
| 3 | 복구 뒤 `Q-AGENT-20`의 `결과 확인` 컨트롤로 같은 view/Run의 상태·결과·증거 검증 화면을 다시 연다 | 반복 가능한 성공 또는 여전히 실패/부분 복구/원인 미확정인 상태와 다음 행동, 원 대상 복귀 컨트롤이 표시된다 | System은 마지막 검증 상태와 복구 시도를 기록하고 독립적인 성공 증거가 있는 경계만 복구됨으로 전환한다 | Agent는 재개된 configuration/context에 결합된 경우에만 계속한다 | 검증된 경계만 recovered가 되고 나머지는 기존 상태를 유지한다 | 검증 화면 실패·새로고침·재시도·원 view/Run 포커스 복귀·재진입은 `Q-AGENT-20`; 한 번의 렌더링만으로 전체 복구를 주장하지 않는다 |

**완료 증거**: 어떤 경계가 실패했고 어떤 경계가 정상인지, 마지막 확인 시점과 복구 행동, 동일 process/새 process/snapshot 여부를 확인할 수 있다. 원인이 확인되지 않으면 그대로 남으며, 영향을 받지 않은 작업과 산출물은 보존된다.

## Agent 구성 관련 추가 미결정 질문

### 제품 독자용 질문 본문

| ID | 아직 정해야 할 제품 동작 | 영향받는 흐름 |
|---|---|---|
| <a id="atlas-q-agent-01"></a>`Q-AGENT-01` | 제품 사용자가 볼 수 있는 Agent, 표시 정체성, Agent Profile, Agent 실행체, Run, Task의 관계와 각각의 안정된 동일성은 무엇이며, Agent 선택·검사·자동 경로 지정 결과를 여는 정확한 UI와 필수 요약 정보는 무엇인가? | AGENT-01–AGENT-03, AI-01, AI-03, AI-06 |
| <a id="atlas-q-agent-02"></a>`Q-AGENT-02` | Profile은 앱·제품 사용자·Desk·Agenda·대화·조직 중 어느 범위가 소유·공유·상속하며, 생성·복제·편집·검토·활성·새 Chat 기본값 지정·대체·사용 중단·보관·롤백·삭제·이동·내보내기가 어떤 UI·권한·버전 전이로 동작하는가? 제품이 즉시 사용할 수 있는 기본 제공 Agent/Profile을 포함하는가, 설정 예시만 제공하는가, 전혀 제공하지 않는가? | AGENT-01, AGENT-03, DATA-01, COL-01 |
| <a id="atlas-q-agent-03"></a>`Q-AGENT-03` | provider·model·정확한 version의 선택·pinning·자동 routing·fallback·교체를 누가 결정하며, 비용·privacy·출력 특성·기능 차이와 변경 확인·승인 경계를 어느 UI에 표시하는가? | AGENT-01–AGENT-03, AI-01 |
| <a id="atlas-q-agent-04"></a>`Q-AGENT-04` | Profile에 선언된 capability, 현재 연결된 tool·provider의 availability, 한 Run에서 활성화된 기능을 어떤 표시와 상태로 구분하며, 기능 저하·비가용 때 대체·대기·재검사·실패·자동 복구 UI가 어떻게 동작하는가? | AGENT-01–AGENT-03, AI-06, CODE-01, CU-01 |
| <a id="atlas-q-agent-05"></a>`Q-AGENT-05` | Profile 권한 상한, Task 위임, account/resource authority, System policy, 승인, sandbox·network 제약이 한 Run에서 어떤 우선순위와 교집합으로 유효 권한을 만드는가? 행동별 검토 대상과 진입점, 대상·계정·예상 효과 미리보기, `허용`·`거부`·`취소`, 실행·검토 실패, 재시도, 원 대상 포커스 복귀와 재진입은 정확히 어떻게 동작하는가? | AGENT-01, AGENT-02, AUTH-01, TOOL-01, COL-01 |
| <a id="atlas-q-agent-06"></a>`Q-AGENT-06` | thread/task, 명시적 선택, Agenda, 임시 그룹·레이아웃, visible/focused resource, 최근 관련 상태, 계정·권한·실행 범위로 만든 context revision을 어디서 검사·수정·제외하고, 민감 범위·포함 이유와 변경 뒤 continue·restart·fork 의미를 어떻게 표시하는가? | AGENT-01–AGENT-03, AI-02, CHAT-01 |
| <a id="atlas-q-agent-07"></a>`Q-AGENT-07` | 대화·Agenda·Profile·제품 사용자·조직 Memory의 읽기/쓰기 범위, 자동 기록 조건, 검사·편집·삭제·내보내기·만료·이전·공유·동기화 경계는 무엇인가? 각 Run snapshot에는 실제 사용한 Memory ID·revision·scope와 포함 이유를 어떻게 남기고, 최신 아님·삭제됨·권한 거부 상태를 어떻게 표시하는가? | AGENT-01, AGENT-02, AI-02, CHAT-01, DATA-01 |
| <a id="atlas-q-agent-08"></a>`Q-AGENT-08` | credential handle을 생성·선택·검사·교체·만료·철회하는 정확한 UI와 secret 비노출 방식은 무엇이며, provider/account/resource 불일치와 새 외부 권한 승인 경계를 어떻게 복구하는가? | AGENT-01, AGENT-02, AUTH-01, TOOL-01 |
| <a id="atlas-q-agent-09"></a>`Q-AGENT-09` | Ontology binding의 scope·version을 선택·검사·교체하는 규칙과 누락·구버전·충돌 때 대기·거부·fallback·제품 사용자 개입 동작은 무엇인가? | AGENT-01–AGENT-03, ONT-01, ONT-02 |
| <a id="atlas-q-agent-10"></a>`Q-AGENT-10` | 시간·토큰·비용·네트워크·파일시스템·sandbox·동시성 제한을 누가 어느 범위에서 설정·조정하며, Run 중 상한 상태·초과 행동·확대 승인 경계를 어디에 표시하는가? | AGENT-01–AGENT-03, AI-06, CODE-01 |
| <a id="atlas-q-agent-11"></a>`Q-AGENT-11` | Runtime health, Run configuration snapshot, model/tool/context/Ontology/권한 결정, handoff, 비용, 출력·증거와 version을 사용자가 어느 수준으로 검사하고 무엇을 얼마나 보존·내보내기·삭제할 수 있는가? | AGENT-01–AGENT-03, AI-03, ONT-01, DATA-01 |
| <a id="atlas-q-agent-12"></a>`Q-AGENT-12` | Chat·Canvas에서 Agent/Profile/Run/Task/context/Result의 관계와 상태를 각각 어떤 표현으로 보여 주고, 중복된 긴 본문 없이 어떤 컨트롤로 상세 정보·증거·원 실행을 여는가? | AGENT-01–AGENT-03, AI-03–AI-05, CANVAS-01 |
| <a id="atlas-q-agent-13"></a>`Q-AGENT-13` | 제품 사용자 요청, 선택한 conversation context, Profile instructions·personality, 제품 System policy와 provider policy·guardrail은 어떤 우선순위로 effective instruction을 만들며, 각 항목 중 무엇을 원문·요약·version·hash로 누구에게 보여 주고 누가 편집할 수 있는가? 충돌·무효화·노출 제한은 어느 UI에서 어떻게 설명하는가? | AGENT-01, AGENT-02, AUTH-01 |
| <a id="atlas-q-agent-14"></a>`Q-AGENT-14` | Run, execution attempt, resume, retry, fork, checkpoint, 새 요청, cancel, timeout, expiry의 최종 객체 관계와 상태 전이는 무엇인가? 전환 진입점, 차이·보존·외부 효과 미리보기, `확정`·`취소`, 실패·재시도, 원 Run 포커스 복귀·재진입과 기존 메시지·출력·증거 보존을 정확히 어떻게 보장하는가? | AGENT-01–AGENT-03, AI-02, AI-06 |
| <a id="atlas-q-agent-15"></a>`Q-AGENT-15` | 상위 Run·Task가 하위 Agent·Task에 위임할 수 있는 scope, child configuration/context snapshot, dependency 상태, 결과 귀속과 권한 비확대 규칙은 무엇인가? | AGENT-02, AI-06, AI-07 |
| <a id="atlas-q-agent-16"></a>`Q-AGENT-16` | Profile·provider·model·tool·Ontology·credential·권한 상태가 실행 중 바뀌었을 때 현재 Run을 계속·중지·재검증·같은 Run의 새 attempt·새 Run fork 중 어디로 전환하는가? 변경 알림과 전환 확인·취소 UI, 차이 미리보기, 실패·재시도, 원 Run 포커스 복귀와 재진입은 어떻게 동작하는가? | AGENT-01–AGENT-03, SYS-01 |
| <a id="atlas-q-agent-17"></a>`Q-AGENT-17` | relation map의 제품 의미·version·검사·편집·거버넌스는 무엇이며, 이를 특정 module/framework/runtime topology를 강제하는 설계도로 오해하지 않게 어떤 관점별 UI와 문서 표현을 사용하는가? | AI-02, AI-06, ONT-01, ONT-02 |
| <a id="atlas-q-agent-18"></a>`Q-AGENT-18` | 모든 Agent 제어 활동을 Desk에서 어디까지 보이게 투영하며, contributor·status·scope·evidence·integration result의 위치·밀도·보존과 raw agent chatter 제외를 어떻게 처리하는가? | AGENT-02, AI-03, AI-06, AI-07, CODE-01, TERM-01, CU-01 |
| <a id="atlas-q-agent-19"></a>`Q-AGENT-19` | 핵심 성공·복구 흐름의 반복 가능한 acceptance 시나리오, 반복 횟수, 허용 편차, 장애 주입, evidence 묶음, last checked, version 변화 뒤 회귀·재검증 규칙은 무엇인가? | 모든 trace, 특히 L-01–L-03, AI-01, AI-06, TERM-01, CU-01, SYS-01 |
| <a id="atlas-q-agent-20"></a>`Q-AGENT-20` | bridge/helper/transport/provider conversation/process/view별 health를 어느 UI에서 구분하며, 원인 미확정·last checked·영향 범위를 어떻게 표시하는가? 경계별 `다시 검사`·`재연결`·`새 실행`·`snapshot 열기`·`대체`·`중지` 컨트롤, 확정·취소, 실패·재시도·포커스 복귀와 복구 후 검증 화면 재진입은 정확히 어떻게 동작하는가? | SYS-01, L-02, V-01, TERM-01, CU-01 |

### 유지보수 원장용 route

| ID 범위 | route | 결정 배치 |
|---|---|---|
| `Q-AGENT-01`–`Q-AGENT-03`, `Q-AGENT-05`–`Q-AGENT-18` | OWNER-PRODUCT | D10. Agent Profile·Run 모델 |
| `Q-AGENT-04`, `Q-AGENT-19`, `Q-AGENT-20` | PM-RESEARCH | P10. Agent Profile·Run 세부 조사 |
