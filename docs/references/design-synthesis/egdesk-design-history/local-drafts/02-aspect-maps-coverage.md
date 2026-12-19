# EG-Desk Atlas 재작성: aspect 관계도와 전수 커버리지

## 5. Aspect 지도

### 5.1 읽는 규칙

- 각 지도는 시작 상태와 끝 상태가 분명한 하나의 aspect만 다룬다.
- 실선 화살표(→)는 현재 확정된 관계 또는 전환이다.
- 점선 화살표(⇢)는 아직 결정이 필요한 관계이며, 반드시 Q-ID를 붙인다.
- 굵은 화살표(⇒)는 외부 인프라·자격 증명·비용·배포·데이터 이동·확장 권한의 승인 게이트이며, 반드시 A-ID를 붙인다.
- 기능 선언, 현재 가용성, 위임된 권한, 승인 기록, 실행 상태, 성공 증거는 서로 다른 노드나 상태로 유지한다.
- Chat은 입력 및 답변 투영 화면이다. System이 요청·컨텍스트·권한을 Run에 결합한 뒤 Agent runtime을 시작하며, Chat이 Agent runtime을 담지 않는다.
- 저장된 Agenda, 자동 Desk 세션 기록, 보이는 view, 리소스 runtime/process는 서로 독립적인 상태 평면이다.
- 활성 화면의 최종 명칭은 미결정이므로 지도에서는 중립어 view를 쓴다. Card와 Desk Window는 커버리지 표에서만 명칭 후보로 추적한다.
- 금지된 제품 객체는 지도 노드로 만들지 않는다.

### 5.2 시작점과 끝점이 분명한 관계도

### M1. EG-Desk 실행 → Desk / Canvas / Sidebar

시작은 운영체제의 실행 행동이고, 끝은 사용할 수 있는 실제 Desk와 그 두 기본 표면이다.

~~~mermaid
flowchart LR
  m1_start["시작: 운영체제 실행 진입점"]
  m1_shell["EG-Desk Firefox 셸"]
  m1_desk["Desk"]
  m1_canvas["Canvas"]
  m1_canvas_rule["Canvas 소속·개수 규칙"]
  m1_sidebar["Sidebar"]
  m1_end["끝: 저장된 Agenda 목록 또는 빈 상태"]

  m1_start -. "Q-LIFE-01 · Q-LIFE-02 · Q-LIFE-03" .-> m1_shell
  m1_shell --> m1_desk
  m1_desk --> m1_canvas
  m1_canvas -. "Q-OBJ-02" .-> m1_canvas_rule
  m1_desk --> m1_sidebar
  m1_sidebar -. "Q-LIFE-04" .-> m1_end
~~~

### M2. 종료 → 자동 Desk 세션 → 재실행 복원

자동 Desk 세션과 저장된 Agenda는 나란히 읽히는 독립 평면이다. 둘 사이에는 생성·갱신 edge가 없다.

~~~mermaid
flowchart LR
  m2_start["시작: 실행 중인 Desk"]
  m2_change["view·배치·포커스 변경"]
  m2_session["자동 Desk 세션 기록"]
  m2_exit["종료·충돌·강제 종료 경계"]
  m2_restart["재실행"]
  m2_validate["마지막 유효 기록 검증"]
  m2_desk["끝 A: Desk와 view 인스턴스 복원"]
  m2_agenda["저장된 Agenda 지속성"]
  m2_sidebar["끝 B: Sidebar의 저장된 Agenda 행"]

  m2_start --> m2_change
  m2_change -. "Q-RESTORE-07" .-> m2_session
  m2_start -. "Q-LIFE-05 · Q-RESTORE-05 · Q-RESTORE-08" .-> m2_exit
  m2_exit --> m2_restart
  m2_session --> m2_validate
  m2_restart --> m2_validate
  m2_validate -. "Q-RESTORE-02 · Q-RESTORE-03 · Q-RESTORE-04 · Q-RESTORE-05" .-> m2_desk
  m2_agenda --> m2_sidebar
  m2_restart -. "Q-RESTORE-01 · Q-RESTORE-06" .-> m2_sidebar
~~~

### M3. Resource entry / file picker → view → resource runtime

리소스가 존재하는지, 현재 접근 가능한지, 사용자가 그 리소스에 행동할 권한이 있는지는 별도 검사다.

~~~mermaid
flowchart LR
  m3_start["시작: 리소스 진입 표면"]
  m3_picker["파일·폴더 선택기 / drop"]
  m3_locator["리소스 locator"]
  m3_available["현재 가용성"]
  m3_authority["접근·행동 권한"]
  m3_view["중립 view 인스턴스"]
  m3_runtime["리소스 runtime"]
  m3_end["끝: 리소스별 결과·실패 증거"]

  m3_start -. "Q-CODE-07" .-> m3_picker
  m3_start -. "Q-VIEW-01 · Q-VIEW-11" .-> m3_locator
  m3_picker --> m3_locator
  m3_locator --> m3_available
  m3_locator --> m3_authority
  m3_available -. "Q-VIEW-03" .-> m3_view
  m3_authority -. "Q-VIEW-03 · Q-VIEW-09" .-> m3_view
  m3_view --> m3_runtime
  m3_runtime -. "Q-VIEW-09 · Q-CODE-02" .-> m3_end
~~~

### M4. Browser content / locator / account authority / evidence → Agenda

콘텐츠 동일성, 위치, 계정 권한, 가능한 행동, 외부 효과 상태, 검증 증거를 하나의 식별자로 합치지 않는다.

~~~mermaid
flowchart LR
  m4_start["시작: Browser view"]
  m4_content["콘텐츠 동일성"]
  m4_locator["URL·리소스 locator"]
  m4_authority["계정·프로필 권한"]
  m4_actions["현재 가능한 행동"]
  m4_lineage["SourceRef·증거 계보"]
  m4_effect["위임 범위 안 외부 효과 실행 상태"]
  m4_verify["독립 외부 검증"]
  m4_end["끝: Agenda 구성 후보"]

  m4_start --> m4_content
  m4_start --> m4_locator
  m4_start --> m4_authority
  m4_authority --> m4_actions
  m4_content --> m4_lineage
  m4_locator --> m4_lineage
  m4_actions -. "Q-BROWSER-03" .-> m4_effect
  m4_effect --> m4_verify
  m4_verify --> m4_lineage
  m4_lineage -. "Q-AG-02 · Q-AG-08 · Q-AG-14" .-> m4_end
~~~

### M5. Chat request → System binding → Agent runtime → Desk surfaces

Chat과 Agent runtime 사이에는 반드시 System의 컨텍스트·권한·Run 결합이 있다.

~~~mermaid
flowchart LR
  m5_start["시작: Chat 입력 표면"]
  m5_request["사용자 요청"]
  m5_context["System 컨텍스트 결합"]
  m5_permission["System 권한 결합"]
  m5_binding["Run binding"]
  m5_agent["Agent runtime"]
  m5_state["System task·result 상태"]
  m5_chat["끝 A: Chat 투영"]
  m5_canvas["끝 B: Canvas·기타 Desk 투영"]

  m5_start -. "Q-AI-01 · Q-AI-02 · Q-AI-10" .-> m5_request
  m5_request --> m5_context
  m5_request --> m5_permission
  m5_context -. "Q-AI-03 · Q-AI-11" .-> m5_binding
  m5_permission --> m5_binding
  m5_binding --> m5_agent
  m5_agent --> m5_state
  m5_state --> m5_chat
  m5_state -. "Q-MEDIA-01" .-> m5_canvas
~~~

### M5-F. Tool observation → Snapshot/Live Canvas

같은 path·URL·session binding은 같은 시점의 내용을 뜻하지 않는다. 정상 경로에서는
도구가 성공적으로 반환한 전체 결과가 곧 불변 `Agent Observation Snapshot`이고
Agent도 그 전체를 받는다. Canvas는 이 과거 snapshot과 현재 resource를 서로 다른
view로 보여 주며, 현재 상태는 과거 관찰을 덮어쓰지 않는다.

~~~mermaid
flowchart LR
  m5f_source_then["관찰 시점 source/runtime"]
  m5f_tool["도구 호출"]
  m5f_snapshot["전체 반환 결과 = 불변 Agent Observation Snapshot"]
  m5f_agent["Agent runtime"]
  m5f_historical["Canvas: 읽기 전용 Snapshot View"]
  m5f_source_now["현재 source/runtime"]
  m5f_current["Canvas: 상호작용 가능한 Live View"]
  m5f_diff["명시적 차이 비교"]

  m5f_source_then --> m5f_tool
  m5f_tool --> m5f_snapshot
  m5f_snapshot --> m5f_agent
  m5f_snapshot --> m5f_historical
  m5f_source_now --> m5f_current
  m5f_historical --> m5f_diff
  m5f_current --> m5f_diff
~~~

File read가 40–80행을 반환했다면 같은 40–80행이 snapshot과 Agent 관찰에 모두
존재한다. 더 작은 범위 읽기나 요약은 별도의 명시적 도구 호출이어야 하고, 출력 한계로
잘렸다면 그 사실과 다음 읽기 행동이 도구 결과 자체에 나타난다. Snapshot View와 Live
View는 같은 renderer를 재사용할 수 있지만 별도 view identity로 Canvas에 공존한다.
Live View의 편집·새로고침이나 report set 재배치는 과거 snapshot을 바꾸지 않는다.
현재 상태를 다음 Agent에 전달하려면 새 context revision 또는 도구 호출로 새 관찰을 만든다.

### M6. Agent Profile revision 등 → Run binding

Agent의 기능 선언과 지금 실행 가능한지는 다르며, 위임 권한과 추가 승인도 다르다.

~~~mermaid
flowchart LR
  m6_profile["Agent Profile revision<br/>기능 선언·구성"]
  m6_request["request"]
  m6_context["context revision"]
  m6_available["현재 availability"]
  m6_authority["위임된 authority"]
  m6_approval["해당 시 승인 기록"]
  m6_ontology["활성 Ontology version"]
  m6_binding["Run binding"]
  m6_end["끝: Agent runtime 시작"]

  m6_profile -. "Q-AI-07 · Q-AI-08 · Q-AGENT-01~03 · Q-AGENT-13" .-> m6_binding
  m6_request -. "Q-AI-01 · Q-AGENT-13" .-> m6_binding
  m6_context -. "Q-AI-03 · Q-AGENT-06 · Q-AGENT-07" .-> m6_binding
  m6_available -. "Q-AGENT-04" .-> m6_binding
  m6_authority -. "Q-AI-09 · Q-AGENT-05" .-> m6_binding
  m6_approval ==>|"A-AUTH-01 · A-AUTH-02 · A-AUTH-03<br/>A-INFRA-01 · A-INFRA-02 · A-INFRA-03"| m6_binding
  m6_ontology -. "Q-ONT-02 · Q-AGENT-09" .-> m6_binding
  m6_binding --> m6_end
~~~

### M7. 하나의 Answer → Chat / Canvas → Answer Briefing / Briefing Comment → 다음 Chat

Answer는 하나이고 표현은 복수일 수 있다. 결과 칩은 도메인 객체가 아니라 탐색 어포던스 후보일 뿐이다.

~~~mermaid
flowchart LR
  m7_start["시작: 하나의 논리적 Answer"]
  m7_chat["Chat projection"]
  m7_nav["탐색 어포던스<br/>결과 칩은 비객체 후보"]
  m7_canvas["Canvas projection"]
  m7_playback["Answer Briefing"]
  m7_stage["Briefing Step<br/>target set · Focus Scope · explanation"]
  m7_comment["Briefing Comment"]
  m7_draft["다음 Chat 초안"]
  m7_end["끝: 다음 Chat 요청"]

  m7_start --> m7_chat
  m7_start -. "Q-MEDIA-01" .-> m7_canvas
  m7_chat -. "Q-MEDIA-02" .-> m7_nav
  m7_nav --> m7_canvas
  m7_canvas -. "Q-MEDIA-02" .-> m7_nav
  m7_nav --> m7_chat
  m7_canvas -. "Q-MEDIA-04 · Q-MEDIA-09" .-> m7_playback
  m7_playback -. "Q-MEDIA-04 · Q-MEDIA-09" .-> m7_stage
  m7_stage -. "Q-MEDIA-05 · Q-MEDIA-11" .-> m7_comment
  m7_comment -. "Q-MEDIA-07 · Q-MEDIA-08" .-> m7_draft
  m7_draft -. "Q-AI-02" .-> m7_end
~~~

### M8. Task graph → parallel Agents → evidence dependency → dependent start

파일 이벤트는 종속 조건의 한 종류일 수 있지만, 그것 자체가 오케스트레이션 모델은 아니다.

~~~mermaid
flowchart LR
  m8_start["시작: 범위가 한정된 request"]
  m8_graph["task·dependency graph"]
  m8_ready["ready 독립 task"]
  m8_agents["parallel Agents"]
  m8_evidence["수락된 result·evidence"]
  m8_gate["evidence dependency gate"]
  m8_dependent["종속 task 시작"]
  m8_end["끝: Result 종합 / Answer 후보"]

  m8_start -. "Q-ORCH-01" .-> m8_graph
  m8_graph --> m8_ready
  m8_ready --> m8_agents
  m8_agents --> m8_evidence
  m8_evidence -. "Q-ORCH-02" .-> m8_gate
  m8_gate --> m8_dependent
  m8_dependent --> m8_end
  m8_evidence --> m8_end
~~~

### M9. Approval boundary → batched review, independent branches continue

승인은 실행 허가이고 성공 증거가 아니다. 거부·보류·철회도 승인과 다른 결정 상태다.

~~~mermaid
flowchart LR
  m9_start["시작: 실행 중인 task graph"]
  m9_boundary["새 외부 경계 감지"]
  m9_packet["중복 제거된 검토 패킷"]
  m9_independent["끝 A: 독립 분기 계속"]
  m9_review["일괄 검토 표면"]
  m9_decision["감사 가능한 승인·거부·보류 기록"]
  m9_branch["영향 분기 재개·종료·대기"]
  m9_execute["승인 시 provider 실행 상태"]
  m9_end["끝 B: 별도 외부 성공 증거"]

  m9_start --> m9_boundary
  m9_boundary --> m9_packet
  m9_boundary --> m9_independent
  m9_packet -. "Q-ORCH-03 · Q-ORCH-06" .-> m9_review
  m9_review ==>|"A-INFRA-01 · A-INFRA-02 · A-INFRA-03<br/>A-AUTH-01 · A-AUTH-02 · A-AUTH-03"| m9_decision
  m9_decision --> m9_branch
  m9_branch -. "Q-AUTH-06 · 승인된 경우만" .-> m9_execute
  m9_execute --> m9_end
~~~

### M10. Human-first coding

프로젝트·파일·편집기·변경 비교·결과가 주 경로다. Terminal은 선택적인 보조 경로다.

~~~mermaid
flowchart LR
  m10_start["시작: 프로젝트·폴더"]
  m10_tree["파일 트리·검색"]
  m10_editor["편집기·뷰어"]
  m10_changes["working changes"]
  m10_diff["변경사항 비교"]
  m10_review["사람의 수락·거부·부분 수락"]
  m10_saved["저장된 파일 revision"]
  m10_end["끝: build·test·검사 결과"]
  m10_terminal["선택적 Terminal"]

  m10_start -. "Q-CODE-01 · Q-CODE-07" .-> m10_tree
  m10_tree --> m10_editor
  m10_editor -. "Q-CODE-06" .-> m10_changes
  m10_changes -. "Q-CODE-09" .-> m10_diff
  m10_diff -. "Q-CODE-04 · Q-CODE-09" .-> m10_review
  m10_review -. "Q-CODE-05" .-> m10_saved
  m10_saved -. "Q-CODE-03 · Q-CODE-08" .-> m10_end
  m10_start -. "Q-TERM-01 · Q-TERM-04" .-> m10_terminal
  m10_terminal --> m10_end
~~~

### M11. Managed Ontology → Agent cycle → evidence

Ontology view는 관리 모델과 기록된 실행의 projection일 뿐, 그 UI 자체가 Ontology는 아니다.

~~~mermaid
flowchart LR
  m11_start["시작: managed Ontology version"]
  m11_binding["System Run binding"]
  m11_cycle["Agent cycle"]
  m11_transition["검증된 상태 전환"]
  m11_evidence["수락된 evidence"]
  m11_projection["검사 projection"]
  m11_view["끝 A: Ontology view<br/>검사 전용"]
  m11_govern["끝 B: 제안·검토·승격·롤백"]

  m11_start --> m11_binding
  m11_binding --> m11_cycle
  m11_cycle --> m11_transition
  m11_transition --> m11_evidence
  m11_start --> m11_projection
  m11_evidence --> m11_projection
  m11_projection --> m11_view
  m11_view -. "Q-ONT-03 · Q-ONT-05" .-> m11_govern
  m11_govern -. "Q-ONT-03 · Q-ONT-05" .-> m11_start
~~~

### M12-L. Local computer-use → Desk-visible observation → independent verification

로컬 제품 사용자는 서버·협업 인프라 없이도 Desk 안에서 Desk 밖 행동의 대상,
현재 제어자, 포커스, 행동 진행과 결과 검증을 볼 수 있어야 한다.

~~~mermaid
flowchart LR
  m12l_start["시작: local computer-use 요청"]
  m12l_scope["대상·앱/창·범위 검토"]
  m12l_owner["사람·Agent 입력 소유자"]
  m12l_action["Desk 밖 행동"]
  m12l_observe["Desk-visible local observation"]
  m12l_control["pause·stop·긴급 중지"]
  m12l_verify["독립 결과 검증"]
  m12l_end["끝: 제어권 해제·검증 상태"]

  m12l_start -. "Q-CU-01 · Q-CU-05" .-> m12l_scope
  m12l_scope -. "Q-CU-02 · Q-CU-03 · Q-CU-06" .-> m12l_owner
  m12l_owner --> m12l_action
  m12l_action -. "Q-CU-09" .-> m12l_observe
  m12l_observe --> m12l_control
  m12l_control --> m12l_verify
  m12l_verify -. "Q-CU-08" .-> m12l_end
~~~

### M12-R. Shared Desk → collaborator permission → optional remote observation

원격 협업은 신원·권한·현재 가능한 행동과 원격 관찰·제어 승인을 분리한다.

~~~mermaid
flowchart LR
  m12r_start["시작: 공유할 Desk 범위"]
  m12r_invite["초대 초안·전달"]
  m12r_collab["collaborator 신원·수락"]
  m12r_permission["permission grant"]
  m12r_available["현재 가능한 행동"]
  m12r_shared["공유 리소스 행동"]
  m12r_remote["선택적 원격 관찰·제어"]
  m12r_end["끝: 귀속·전달·결과 증거"]

  m12r_start -. "Q-COL-01 · Q-COL-08" .-> m12r_invite
  m12r_invite ==>|"A-INFRA-01"| m12r_collab
  m12r_collab -. "Q-COL-02 · Q-COL-07" .-> m12r_permission
  m12r_permission --> m12r_available
  m12r_available --> m12r_shared
  m12r_shared ==>|"Q-CU-04 · Q-CU-07 · A-INFRA-02"| m12r_remote
  m12r_remote --> m12r_end
~~~

### M13. Local settings / export / restore vs remote sync / backup

로컬 산출물 생성, 복원 결과, 원격 승인, provider 실행, 원격 성공 증거를 각각 구분한다.

~~~mermaid
flowchart LR
  m13_start["시작: local settings"]
  m13_state["local EG-Desk data·state"]
  m13_export["local export·backup artifact"]
  m13_export_check["artifact 검증"]
  m13_restore["restore·import 실행"]
  m13_restore_evidence["끝 A: 복원 결과 증거"]
  m13_remote_request["remote sync·backup 요청"]
  m13_remote_execute["provider 실행 상태"]
  m13_remote_evidence["끝 B: 원격 결과 증거"]

  m13_start --> m13_state
  m13_state -. "Q-DATA-02 · Q-DATA-07" .-> m13_export
  m13_export --> m13_export_check
  m13_export_check -. "Q-DATA-03 · Q-DATA-08" .-> m13_restore
  m13_restore --> m13_restore_evidence
  m13_state -. "Q-DATA-05 · Q-DATA-09" .-> m13_remote_request
  m13_remote_request ==>|"A-INFRA-03"| m13_remote_execute
  m13_remote_execute --> m13_remote_evidence
~~~

### M14. Agenda 생성·열기·갱신·수명주기

Agenda의 의도적 영속화만 저장된 Agenda를 만든다. 단순 view 열기나 자동 세션 기록은 이 map에 쓰기 edge를 갖지 않는다.

~~~mermaid
flowchart LR
  m14_start["시작: Desk의 작업 의도·명시적 선택"]
  m14_draft["Agenda draft"]
  m14_saved["saved Agenda revision"]
  m14_row["Sidebar Agenda row"]
  m14_open["열린 Agenda projection"]
  m14_update["save-as / update 후보"]
  m14_archive["archive·close 상태"]
  m14_delete["delete 확인·제거"]
  m14_end["끝: 복구됨 또는 영구 부재"]

  m14_start -. "Q-AG-01 · Q-AG-13" .-> m14_draft
  m14_draft -. "Q-AG-02 · Q-AG-10" .-> m14_saved
  m14_saved --> m14_row
  m14_row -. "Q-AG-03 · Q-AG-04 · Q-AG-05 · Q-AG-06" .-> m14_open
  m14_open -. "Q-AG-07 · Q-AG-08 · Q-AG-14 · Q-AG-15 · Q-AG-16 · Q-AG-17" .-> m14_update
  m14_update --> m14_saved
  m14_row -. "Q-AG-09 · Q-AG-11 · Q-AG-19" .-> m14_archive
  m14_archive -. "Q-AG-19" .-> m14_row
  m14_row -. "Q-AG-12 · Q-AG-20" .-> m14_delete
  m14_delete -. "Q-AG-12 · Q-AG-20" .-> m14_end
~~~

### M15. Canvas view 배치·탐색·Library 후보

공간 조작, 검색, Library 후보, 대상 열기/포커스는 서로 다른 상호작용이다.

~~~mermaid
flowchart LR
  m15_start["시작: Canvas viewport"]
  m15_view["active view"]
  m15_geometry["이동·크기·포커스"]
  m15_lifecycle["그룹·최대화·닫기"]
  m15_session["자동 세션 geometry"]
  m15_search["검색 표면"]
  m15_results["검색 결과"]
  m15_library["Library 후보"]
  m15_end["끝: 대상 focus·open"]

  m15_start --> m15_view
  m15_view -. "Q-VIEW-04" .-> m15_geometry
  m15_geometry -. "Q-VIEW-05 · Q-VIEW-06 · Q-VIEW-07 · Q-VIEW-10 · Q-VIEW-12 · Q-VIEW-13" .-> m15_lifecycle
  m15_lifecycle --> m15_session
  m15_start -. "Q-VIEW-08 · Q-DISC-01 · Q-DISC-03" .-> m15_search
  m15_search -. "Q-DISC-02" .-> m15_results
  m15_library -. "Q-OBJ-05 · Q-LIB-01" .-> m15_results
  m15_results -. "Q-DISC-02" .-> m15_end
  m15_end --> m15_view
~~~

### M16. 일반 Chat / 대화 재진입 / DM·Thread 후보

대화 projection을 여는 것과 Agent task를 시작하는 것은 다르며, DM·Thread로 컨텍스트를 옮길 때는 명시적 공유 관계가 필요하다.

~~~mermaid
flowchart LR
  m16_start["시작: Chat entry"]
  m16_conversation["conversation projection"]
  m16_draft["composer draft"]
  m16_request["submitted request"]
  m16_binding["System Run binding"]
  m16_agent["Agent work"]
  m16_answer["Answer projection"]
  m16_reentry["끝 A: persisted·re-entered conversation"]
  m16_thread["끝 B: Thread / Agent DM / Agenda Thread 후보"]

  m16_start -. "Q-CHAT-01 · Q-CHAT-02" .-> m16_conversation
  m16_conversation --> m16_draft
  m16_draft -. "Q-AI-02 · Q-AI-10" .-> m16_request
  m16_request --> m16_binding
  m16_binding --> m16_agent
  m16_agent --> m16_answer
  m16_answer -. "Q-CHAT-03" .-> m16_reentry
  m16_conversation -. "Q-OBJ-06 · Q-AI-06 · Q-AI-13" .-> m16_thread
  m16_thread -. "Q-AI-12" .-> m16_request
~~~

### M17. Optional Terminal lifecycle

Terminal view, transport 연결, process 동일성·생존, 재진입 분류를 합치지 않는다.

~~~mermaid
flowchart LR
  m17_start["시작: optional Terminal entry"]
  m17_view["Terminal view"]
  m17_transport["transport connection"]
  m17_process["process identity·liveness"]
  m17_action["close·detach·terminate·background·snapshot"]
  m17_end["끝: verified reconnect / new process / snapshot / unavailable"]

  m17_start -. "Q-TERM-01 · Q-TERM-04" .-> m17_view
  m17_view --> m17_transport
  m17_transport --> m17_process
  m17_process -. "Q-TERM-02 · Q-TERM-05" .-> m17_action
  m17_action -. "Q-TERM-03 · Q-RESTORE-04" .-> m17_end
~~~

### M18. Canvas visual annotation

사람의 도형과 Agent가 제안한 표시는 원본 콘텐츠도, 수락된 사실도, Playback comment도 아니다.

~~~mermaid
flowchart LR
  m18_start["시작: Canvas target"]
  m18_input["사람 draw / Agent 표시 request"]
  m18_draft["annotation draft geometry"]
  m18_provenance["작성자·Agent provenance"]
  m18_accept["accept·reject 상태"]
  m18_persist["persistence scope"]
  m18_end["끝: 재진입 또는 target-missing 상태"]

  m18_start -. "Q-MEDIA-13" .-> m18_input
  m18_input --> m18_draft
  m18_draft --> m18_provenance
  m18_draft -. "Q-MEDIA-13" .-> m18_accept
  m18_provenance --> m18_accept
  m18_accept -. "Q-MEDIA-06 · Q-MEDIA-13" .-> m18_persist
  m18_persist -. "Q-MEDIA-06 · Q-MEDIA-13" .-> m18_end
~~~

### M19. Keyboard / focus / nonvisual and reduced-motion path

접근성은 별도 성공 경로가 아니라 모든 핵심 행동과 같은 상태 전환을 실행하는 동등 경로다.

~~~mermaid
flowchart LR
  m19_start["시작: keyboard navigation map"]
  m19_focus["현재 focus target"]
  m19_owner["input owner"]
  m19_control["control activation"]
  m19_system["동일 System action"]
  m19_alt["비시각·reduced-motion projection"]
  m19_end["끝: 상태 피드백과 다음 행동"]

  m19_start -. "Q-UX-04" .-> m19_focus
  m19_focus -. "Q-UX-02" .-> m19_owner
  m19_owner -. "Q-UX-01 · Q-UX-04" .-> m19_control
  m19_control --> m19_system
  m19_system --> m19_end
  m19_system -. "Q-UX-03" .-> m19_alt
  m19_alt --> m19_end
~~~

## 6. 제품 요소·흐름 커버리지

### 6.1 Map → object → trace → question / approval

아래 Q 배정은 제품 동작을 빠짐없이 찾기 위한 1차 색인이다. 한 Q가 여러 지도 edge에 반복될 수 있지만, 이 열에서는 175개 Q를 정확히 한 번씩 배정한다.

| Map | 시작 → 끝 | 포함 object / 개념 | 연결 trace | 1차 배정 question | approval |
|---|---|---|---|---|---|
| M1 | OS 실행 → Desk 기본 표면 | EG-Desk, Firefox shell, Desk, Canvas, Sidebar, saved Agenda; 별도 Workspace 노드는 없음 | L-01 | Q-LIFE-01, Q-LIFE-02, Q-LIFE-03, Q-LIFE-04, Q-OBJ-02 | — |
| M2 | 실행 중 Desk → 재실행 복원 | 자동 Desk 세션 기록, saved Agenda 지속성, 보이는 표현 상태, view instance, resource/runtime/process; 정상 시작에는 유지·폐기 선택 항목이 없음 | L-02, L-03, SYS-01 | Q-LIFE-05, Q-RESTORE-01, Q-RESTORE-02, Q-RESTORE-03, Q-RESTORE-04, Q-RESTORE-05, Q-RESTORE-06, Q-RESTORE-07, Q-RESTORE-08 | — |
| M3 | resource entry → runtime evidence | resource entry, file/folder picker, locator, availability, authority, neutral view, view instance, resource runtime; Card·Desk Window는 명칭 미결정 | V-01, TOOL-02, BROWSER-03 | Q-VIEW-01, Q-VIEW-02, Q-VIEW-03, Q-VIEW-09, Q-VIEW-11 | — |
| M4 | Browser → Agenda 후보 | Browser, Firefox profile/container/account, content identity, locator, available action, SourceRef, evidence lineage, external-effect status, Agenda | TOOL-01, BROWSER-01, BROWSER-02, BROWSER-03, BROWSER-04 | Q-AUTH-01, Q-AUTH-02, Q-AUTH-03, Q-AUTH-04, Q-AUTH-05, Q-AUTH-07, Q-AUTH-08, Q-BROWSER-01, Q-BROWSER-02, Q-BROWSER-03 | — |
| M5 | Chat request → Desk projections | Chat, request, System context binding, System permission binding, Run binding, Agent runtime, Task/Result, Chat projection, Canvas projection | CHAT-01, AI-01, AI-02 | Q-AI-01, Q-AI-02, Q-AI-03, Q-AI-04, Q-AI-05, Q-AI-10, Q-AI-11, Q-OBJ-07, Q-AGENT-18 | — |
| M5-F | tool observation → Snapshot/Live Canvas | tool-call-time source, Agent Observation Snapshot, Snapshot View, current source, Live View, diff | AI-01, AI-04 | — | — |
| M6 | Profile/request/context 등 → Run | Agent 표시 정체성, Profile revision, personality/instruction/policy, requested/resolved model, tool capability·availability, credential binding, authority, approval, context·memory, Ontology version, budget/sandbox, immutable Run configuration, audit lineage | AGENT-01, AGENT-02, AGENT-03, AI-01, AI-02, AI-06, AUTH-01, ONT-02 | Q-AI-07, Q-AI-08, Q-AI-09, Q-AGENT-01, Q-AGENT-02, Q-AGENT-03, Q-AGENT-04, Q-AGENT-05, Q-AGENT-06, Q-AGENT-07, Q-AGENT-08, Q-AGENT-09, Q-AGENT-10, Q-AGENT-11, Q-AGENT-12, Q-AGENT-13, Q-AGENT-14, Q-AGENT-15, Q-AGENT-16, Q-AGENT-17 | A-AUTH-01, A-AUTH-02, A-AUTH-03, A-INFRA-01, A-INFRA-02, A-INFRA-03 |
| M7 | Answer → 다음 Chat | Answer, Chat projection, Canvas projection, Answer Briefing, Briefing Step, Focus Scope, Briefing Comment; 결과 칩은 비객체 어포던스 후보 | AI-04, AI-05, CHAT-01 | Q-MEDIA-01, Q-MEDIA-02, Q-MEDIA-03, Q-MEDIA-04, Q-MEDIA-05, Q-MEDIA-07, Q-MEDIA-08, Q-MEDIA-09, Q-MEDIA-10, Q-MEDIA-11, Q-MEDIA-12 | — |
| M8 | request → 종속 task 시작·종합 | Run/Task/Result/Answer, task graph, parallel Agent, dependency state, evidence; 별도 일반 Token 객체는 없음 | AI-06 | Q-ORCH-01, Q-ORCH-02, Q-ORCH-04, Q-ORCH-08 | — |
| M9 | 외부 경계 → 결정·실행·검증 | approval decision record, affected/independent branch, provider execution status, independent success evidence | AI-07, AUTH-01, BROWSER-02, BROWSER-04 | Q-ORCH-03, Q-ORCH-05, Q-ORCH-06, Q-ORCH-07, Q-AUTH-06 | A-AUTH-01, A-AUTH-02, A-AUTH-03, A-INFRA-01, A-INFRA-02, A-INFRA-03 |
| M10 | project → 검증 결과 | project, folder, file, tree/search, editor/viewer, working change, diff, review decision, saved revision, Result, optional Terminal | TOOL-02, CODE-01, TERM-01 | Q-CODE-01, Q-CODE-02, Q-CODE-03, Q-CODE-04, Q-CODE-05, Q-CODE-06, Q-CODE-07, Q-CODE-08, Q-CODE-09 | — |
| M11 | managed Ontology → evidence·inspection | Ontology, managed version, Agent cycle, transition, evidence, Ontology view projection, governance action | ONT-01, ONT-02 | Q-ONT-01, Q-ONT-02, Q-ONT-03, Q-ONT-04, Q-ONT-05 | — |
| M12-L | local computer-use → 관찰·검증 | local request, target app/window, input ownership, Desk-visible observation, pause/stop, independent result verification | CU-01 | Q-CU-01, Q-CU-02, Q-CU-03, Q-CU-05, Q-CU-06, Q-CU-08, Q-CU-09 | — |
| M12-R | shared Desk → 선택적 원격 관찰 | shared Desk, collaborator, identity, permission, action availability, shared resource, optional remote observation/control | COL-01, CU-01 | Q-COL-01, Q-COL-02, Q-COL-03, Q-COL-04, Q-COL-05, Q-COL-06, Q-COL-07, Q-COL-08, Q-COL-09, Q-COL-10, Q-CU-04, Q-CU-07 | A-INFRA-01, A-INFRA-02 |
| M13 | local settings → local/remote evidence | settings, local data/state, export artifact, restore, remote sync, remote backup, provider status, result evidence | DATA-01 | Q-DATA-01, Q-DATA-02, Q-DATA-03, Q-DATA-04, Q-DATA-05, Q-DATA-06, Q-DATA-07, Q-DATA-08, Q-DATA-09 | A-INFRA-03 |
| M14 | Desk intent → Agenda lifecycle end | Agenda, saved Agenda, Sidebar row, revision, opened projection, save-as/update, archive/close, delete/recovery | AG-01, AG-02, AG-03, AG-04 | Q-AG-01, Q-AG-02, Q-AG-03, Q-AG-04, Q-AG-05, Q-AG-06, Q-AG-07, Q-AG-08, Q-AG-09, Q-AG-10, Q-AG-11, Q-AG-12, Q-AG-13, Q-AG-14, Q-AG-15, Q-AG-16, Q-AG-17, Q-AG-19, Q-AG-20, Q-OBJ-01, Q-OBJ-04 | — |
| M15 | Canvas viewport → target focus/open | Canvas viewport, view, Card/Desk Window 명칭 후보, geometry/group, search, Library 후보, result focus | V-01, V-02, V-03, DISC-01 | Q-VIEW-04, Q-VIEW-05, Q-VIEW-06, Q-VIEW-07, Q-VIEW-08, Q-VIEW-10, Q-VIEW-12, Q-VIEW-13, Q-DISC-01, Q-DISC-02, Q-DISC-03, Q-LIB-01, Q-OBJ-03, Q-OBJ-05 | — |
| M16 | Chat entry → reentry / 공유 대화 형식 후보 | Chat, conversation, composer, request, Answer projection, Thread·Agent DM·Agenda-linked conversation 등 미결정 형식 | CHAT-01, AI-01, AI-03 | Q-CHAT-01, Q-CHAT-02, Q-CHAT-03, Q-AI-06, Q-AI-12, Q-AI-13, Q-OBJ-06 | — |
| M17 | Terminal entry → 재진입 분류 | Terminal view, bridge/helper/transport/provider conversation 경계, process identity/liveness, snapshot, reconnect/new process/unavailable | L-02, TERM-01, SYS-01 | Q-TERM-01, Q-TERM-02, Q-TERM-03, Q-TERM-04, Q-TERM-05, Q-AGENT-20 | — |
| M18 | Canvas target → annotation 재진입 | Canvas primitive, human/Agent visual annotation, provenance, acceptance state, persistence scope | CANVAS-01 | Q-MEDIA-06, Q-MEDIA-13 | — |
| M19 | keyboard entry → 상태·다음 행동 | focus, input owner, keyboard/accessibility path, nonvisual Canvas/Playback, reduced motion, 반복 가능한 성공·복구 acceptance | UX-01 및 39개 trace 횡단 | Q-UX-01, Q-UX-02, Q-UX-03, Q-UX-04, Q-AGENT-19 | — |

### 6.2 39개 trace 전수 색인

| # | Trace | 시작 → 완료 경계 | 주 map |
|---:|---|---|---|
| 1 | L-01 최초 로컬 실행 | 새 로컬 설치/프로필 → 사용할 수 있는 실제 Desk | M1 |
| 2 | L-02 일반 실행과 자동 Desk 복원 | 이전 세션·독립 saved Agenda → 복원된 view와 Sidebar 행 | M2, M17 |
| 3 | L-03 런타임 및 종료 경계에서 Desk 연속성 기록 | 실행 중 Desk → 마지막 유효 기록 기반 재진입 | M2 |
| 4 | AG-01 Agenda 생성 및 최초 저장 | 사용할 수 있는 Desk → 독립 saved Agenda | M14 |
| 5 | AG-02 저장된 Agenda 열기 | Sidebar의 유효 Agenda 행 → 결정된 Desk 관계 안의 Agenda projection | M14, M2 |
| 6 | AG-03 현재 작업에서 Agenda 저장 또는 업데이트 | 커밋 전 작업 범위 → 구분 가능한 saved revision | M14, M2 |
| 7 | AG-04 Agenda 이름 변경, 보관/닫기, 삭제 및 복구 | saved Agenda 행 → 선택한 수명주기 상태 | M14 |
| 8 | V-01 Desk 뷰로 리소스 열기 | 승인된 resource entry → 올바른 locator·권한의 view/runtime | M3, M15 |
| 9 | V-02 뷰 이동, 크기 조절, 그룹화, 포커스, 최대화 및 닫기 | Canvas의 active view → 일치하는 표현·세션 상태 | M15, M2 |
| 10 | V-03 Canvas 탐색 및 열려 있는 항목 찾기 | Canvas viewport → 이름 붙은 target focus/open | M15, M19 |
| 11 | DISC-01 Library 및 재사용 가능 리소스 탐색 | 승인된 경우의 Library 진입 → 출처가 보이는 target focus/open | M15 |
| 12 | TOOL-01 Browser, 프로필/계정 권한·가능 행동 및 출처 식별성 | Desk의 Browser entry → 분리된 콘텐츠·권한·행동·증거 상태 | M4 |
| 13 | BROWSER-01 페이지 탐색, 새로고침, 복구 및 재진입 | Browser view와 명시적 권한 컨텍스트 → 일치하는 URL·loading/error 상태 | M4 |
| 14 | BROWSER-02 Browser 인증 또는 권한 복구 | 인증·권한 복구 필요 상태 → 실제 권한과 가능한 행동 | M4, M9 |
| 15 | BROWSER-03 파일을 다운로드하여 EG-Desk로 전달 | Browser download target → 검증된 local file과 열린 target | M4, M3 |
| 16 | BROWSER-04 Browser 외부 효과 수행 및 검증 | 외부 효과 가능 상태 → provider 또는 독립 외부 증거 | M4, M9 |
| 17 | TOOL-02 파일 또는 폴더 열기 및 작업 | 파일/폴더 target → 같은 revision의 저장·diff·검증 결과 | M3, M10 |
| 18 | CHAT-01 일반 Chat 대화 열기, 계속하기, 복구하기 및 재진입하기 | Chat 접근 상태 → 지속성 경계가 드러난 재진입 | M16, M5, M7 |
| 19 | AI-01 인공지능 요청 제출하기 | request input surface → 연결된 request·context·task 상태 | M5, M5-F, M6, M16 |
| 20 | AI-02 요청의 컨텍스트 검사 또는 수정하기 | context 후보 → 검사 가능한 bound context revision | M5, M6 |
| 21 | AI-03 Agent DM 및 다중 Agent Thread | 승인된 DM/Thread 개념 범위 → 귀속 가능한 공유 컨텍스트·기여 | M16 |
| 22 | AI-04 Chat과 Canvas를 통해 표현되는 하나의 답변 | 논리적 Answer → 연결된 Chat/Canvas projection | M7, M5-F |
| 23 | AI-05 다음 Chat에서 사용되는 Answer Briefing 및 Briefing Comment | Answer Briefing 적합 대상 → 검증된 Briefing Step·Comment를 참조하는 다음 request | M7 |
| 24 | CANVAS-01 Canvas에서 사람 또는 Agent가 만든 시각 주석 | Canvas target → provenance·acceptance·persistence가 보이는 annotation | M18 |
| 25 | AI-06 병렬 Agent 및 의존성에 의해 구동되는 후속 작업 시작 | bounded request → evidence 조건 뒤의 dependent start | M8, M6 |
| 26 | AI-07 독립 작업을 중단하지 않고 승인이 필요한 결정 일괄 처리하기 | 실행 중 graph의 외부 경계 → 영향 분기만 결정에 따라 전환 | M9 |
| 27 | AUTH-01 새로운 외부 권한 또는 중대한 외부 효과 승인하기 | 위임 밖 외부 경계 → 별도 권한 기록과 별도 실행 증거 | M9, M6 |
| 28 | CODE-01 사람 중심 코딩 흐름 | project/folder → 검토된 diff·saved revision·검증 결과 | M10 |
| 29 | TERM-01 Terminal 뷰, 프로세스, 연결, 재실행 | optional Terminal entry → 검증된 reconnect/new/snapshot/unavailable | M17, M10 |
| 30 | ONT-01 Ontology가 관리하는 Agent 사이클 검사 | managed version·recorded cycle → projection-only inspection | M11 |
| 31 | ONT-02 관리되는 Ontology 아래에서 Agent 사이클 실행 | 권한상 허용된 request → bound version·transition·evidence | M11, M6 |
| 32 | COL-01 다른 사람이 Desk에 참여해 작업 | 공유 가능 Desk → 분리된 초대·수락·권한·행동 상태 | M12-R |
| 33 | CU-01 물리적 입력 충돌 없는 Desk 외부 computer-use | external action 필요 상태 → 해제된 input ownership과 독립 결과 증거 | M12-L, M12-R |
| 34 | DATA-01 설정, 로컬 영구 저장, 내보내기, 백업, 동기화 | local state → 검증된 local 결과 또는 승인 뒤의 remote 결과 | M13 |
| 35 | UX-01 포인터 없이도, 움직임에만 의존하는 단서 없이도 EG-Desk 핵심 흐름 사용 | keyboard/nonvisual entry → 동일 상태 전환과 조치 가능한 피드백 | M19, 전체 map |
| 36 | AGENT-01 Agent Profile을 검사하고 다음 실행에 사용할 revision 선택 | Profile 검사·편집 시작 → 다음 Run에 적용할 revision과 권한 경계 확인 | M6 |
| 37 | AGENT-02 요청마다 유효한 Run configuration 결합 및 도구 행동 검증 | 요청·Profile 후보 → 고정된 effective configuration과 검증된 행동·증거 | M5, M6, M9 |
| 38 | AGENT-03 model·tool·Profile 변경 뒤 Run 재시도·재개·분기 | 구성 불일치·비가용 상태 → lineage가 분명한 retry/resume/fork/stop | M6, M8 |
| 39 | SYS-01 runtime 경계 장애를 관찰된 범위까지만 진단하고 복구 | 경계 하나의 관찰된 장애 → 마지막 확인 상태와 반복 가능한 경계별 복구 | M2, M17 |

### 6.3 커버리지 결론

- Aspect map: 21개.
- trace: 39/39개가 map과 전수 색인에 포함됨.
- 미결정 question: 175/175개가 coverage matrix의 1차 배정에 포함됨.
- approval gate: 6/6개가 승인 edge와 matrix에 포함됨.
- 확정·일부 결정 필요·runtime-only·비객체 개념은 모두 적어도 하나의 map 또는 object coverage 행에 포함됨.
- 지도 어디에도 별도 Workspace, 일반 대기 Token 또는 고정된 외부 관찰 화면 이름을 제품 객체로 두지 않았고, Chat과 Agent runtime 사이에는 System binding이 유지됨.
