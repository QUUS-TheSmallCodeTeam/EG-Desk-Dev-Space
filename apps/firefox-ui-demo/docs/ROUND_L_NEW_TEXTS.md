> **Status: Historical archive.** See [docs/README.md](./README.md) for current architecture.

# 라운드 l 새 문구(승인됨)

라운드 l(2026-12-01)에서 사람에게 보이게 더한 문구를 코드의 상수에서 그대로 옮겼다. 함수형 문구는 예시 값으로 채운 결과다. 2026-12-01 사용자 승인("일단 다 승인"). 문구는 모두 해당 플래그 뒤에서만 보인다(플래그는 [라운드 l 플래그 표](./ROUND_L_FLAGS.md)). 이 표의 모든 문구는 승인 대기다. 코드의 상수에서 직접 읽어 옮겼고, 이번에 더한 것은 기존 표에서 해당 상수 줄 근처에 넣었다.

- 화면 문구 상수 10개, 문구 124개(L125 때 8개·106개에서 L126, L129, L132, L133 레인이 상수 1개와 문구 15개를 더했다). 이 밖에 개발 도구(CLI) 출력 문구 상수 1개(SEED_IMPORT_TEXT, 14개)가 있다. 화면에 나오지 않으므로 승인 대상에서 따로 둔다. 그 뒤 L141(`EGDESK_MEMBRAIN_REPLACE`)이 상수 1개와 문구 3개를 더했다(예: "\"회사 서버\"의 지금 상태를 온톨로지에 새로 기록할까요? (MacBook → 새 개념) 그 아래 구성도 함께 뺍니다. 지금 기록은 과거로 보관합니다.").
- 이미 승인된 문구를 바꾸지 않았다. 라운드 k 문구는 [결정 모델 문서](./DECISION_MODEL_CONTEXT_SETUP.md#라운드-k-새-문구승인됨)에서 승인됨으로 표기했다.
- 'Agent 전용 기록 올리기' 버튼의 '공통으로 올리기'는 AGENT_SCOPE_TEXT.promote와 overlay/resources/EGDeskMembrainOntology.sys.mjs의 MEMBRAIN_TEXT.promote에 같은 말로 두 번 있다(한 문구로 센다).
- 사람에게 보이지 않는 문구: Claude Board 차례 청취(L111)가 다음 멤버에게 붙이는 앞선 답의 머리 줄은 모델에게만 가며(helper/codex-chat-runtime.mjs), 목록에 넣지 않았다. L124의 Board 접수·보류 안내는 라운드 k에서 있던 말('접수', '보류', '차례 대기')만 쓴다.
- 조사 처리(해결됨): MEMBRAIN_CREATE_TEXT.subjectBody는 대상 이름 끝소리에 따라 은/는을 고른다(Main 문구 점검 85bf0602). 이름이 숫자나 라틴 글자로 끝나면 '은(는)'을 그대로 둔다. 계획 완료 확인 줄의 을/를도 `objectParticle`로 끝소리에 맞춘다.
- 조사 점검: 표의 문구는 Gemini·OpenAI(모음으로 끝나는 소리) 뒤에 '를', '에'를 붙이고, 이름 변수 뒤 조사는 코드에서 끝소리로 고르거나 조사가 필요 없는 말만 쓴다. 이 문서의 예시 값도 코드 결과와 같게 맞췄다.

| 상수 | 키 | 문구 원문 | 파일 | 레인 |
|---|---|---|---|---|
| MEMBRAIN_CREATE_TEXT | `presentNew` | 이 대화에서 말한 대상의 지금 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `planNew` | 이 대화에서 말한 대상의 계획을 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `present (함수형, 예시 값)` | "회사 서버"의 지금 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `plan (함수형, 예시 값)` | "회사 서버"의 계획을 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `keepsOld` |  지금 기록은 과거로 보관합니다. | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `subjectBody (함수형, 예시 값)` | "회사 서버"는 대화에서 처음 기록한 대상입니다. | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `componentBody (함수형, 예시 값)` | "회사 서버" 기록에서 쓰인 구성 요소 "맥북"입니다. | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_PAST_TEXT | `pastNew` | 이 대화에서 말한 대상의 지난 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `past (함수형, 예시 값)` | "회사 서버"의 지난 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `linksCurrent` |  지금 기록이 이 지난 상태에서 이어지도록 연결합니다. | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `planTimeChanged (함수형, 예시 값)` |  계획 시점: 2027년 2분기 | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `standsAlone` |  지금 기록은 이미 다른 지난 기록에서 이어지고 있어, 이 기록은 이어짐 없이 따로 둡니다. | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_COMPLETE_TEXT | `changed (함수형, 예시 값)` |  (서버 랙 → NAS) 계획과 다른 대상으로 바뀐 채 완료한 것으로 기록합니다. | `helper/egdesk-membrain-ontology.mjs` | L129 |
| PLAN_TIME_TEXT | `year (함수형, 예시 값)` | (2027년) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `quarter (함수형, 예시 값)` | (2027년 2분기) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `month (함수형, 예시 값)` | (2027년 3월) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `day (함수형, 예시 값)` | (2027-03-05) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `range (함수형, 예시 값)` | (2027-01-01 ~ 2027-03-31) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `undated` | (시점은 말한 그대로만 기록, 날짜는 비워 둠) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| MEMBRAIN_FACT_TEXT | `confirm (함수형, 예시 값)` | "회사 서버"에 이 사실을 붙여 기록할까요? "메모리를 늘렸어" | `helper/egdesk-membrain-facts.mjs` | L114 |
| MEMBRAIN_FACT_TEXT | `label (함수형, 예시 값)` | 회사 서버 · 사실 | `helper/egdesk-membrain-facts.mjs` | L114 |
| MEMBRAIN_REPLACE_TEXT | `dropped (함수형, 예시 값)` |  (MacBook → 새 개념) | `helper/egdesk-membrain-create.mjs` | L141, L146 |
| MEMBRAIN_REPLACE_TEXT | `newConcept` | 새 개념 | `helper/egdesk-membrain-create.mjs` | L141 |
| MEMBRAIN_REPLACE_TEXT | `withParts` |  그 아래 구성도 함께 뺍니다. | `helper/egdesk-membrain-create.mjs` | L141 |
| AGENT_SCOPE_TEXT | `privateNote` | 이 Agent에만 기록합니다. | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| AGENT_SCOPE_TEXT | `promote` | 공통으로 올리기 | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| AGENT_SCOPE_TEXT | `windowTitle` | Agent 전용 기록 | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| AGENT_SCOPE_TEXT | `agentTag (함수형, 예시 값)` | 서버담당 전용 | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| AGENT_SCOPE_TEXT | `unknownAgent` | 이름 없는 Agent | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| AGENT_SCOPE_TEXT | `noteLabel (함수형, 예시 값)` | NAS 견적 · 비용담당 전용 | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| AGENT_SCOPE_TEXT | `cancelBody (함수형, 예시 값)` | "NAS 이전" 계획은 이 Agent의 대화에서 취소되었다고 기록합니다. | `helper/egdesk-ontology-agent-scope.mjs` | L104 |
| ONTOLOGY_WINDOW_LOG_TEXT | `title` | MemBrain 기록 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `toggle (함수형, 예시 값)` | 기록 3 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `empty` | 아직 기록이 없습니다. | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.complete` | 완료 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.cancel` | 취소 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.change` | 변경 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.create_present` | 새로 만듦 · 현재 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.create_plan` | 새로 만듦 · 계획 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.create_past` | 새로 만듦 · 과거 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L117, L132 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.agent_note` | Agent 기록 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.fact_note` | 사실 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.place_topics` | 논의 관측 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.place_sync` | 장소 정리 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `unknownKind` | 기록 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `arrow (함수형, 예시 값)` | 서버랙 → NAS | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `created (함수형, 예시 값)` | 새로: NAS | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `unconfirmed` | 확인 없는 관측 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `observedCount (함수형, 예시 값)` | 3건 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L132 |
| ONTOLOGY_WINDOW_LOG_TEXT | `noSource` | 출처 기록 없음 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `agentOnly (함수형, 예시 값)` | 서버담당 전용 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `unknownAgent` | 이름 없는 Agent | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `reverted` | 되돌림 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `revert` | 되돌리기 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `reverting` | 되돌리는 중… | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `newMark` | 새로 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `discussedTitle` | 논의된 장소 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `discussedRow (함수형, 예시 값)` | A사 · 3회 · 5분 전 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `justNow` | 방금 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `minutesAgo (함수형, 예시 값)` | 5분 전 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `hoursAgo (함수형, 예시 값)` | 2시간 전 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `daysAgo (함수형, 예시 값)` | 3일 전 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `refused.changed_since` | 이후에 바뀐 내용이 있어 되돌릴 수 없습니다. | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `refused.not_latest` | 가장 최근 기록부터 되돌릴 수 있습니다. | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `refused.already_reverted` | 이미 되돌렸습니다. | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `failed` | 되돌리지 못했습니다. 다시 시도하세요. | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `planTime (함수형, 예시 값)` | 계획 시점: 2027년 2분기 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `planTimeDated (함수형, 예시 값)` | 2027년 2분기 (내년 초) | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `planTimeUndated (함수형, 예시 값)` | 나중에 (날짜 미정) | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `dateYear (함수형, 예시 값)` | 2027년 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `dateQuarter (함수형, 예시 값)` | 2027년 2분기 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `dateMonth (함수형, 예시 값)` | 2027년 3월 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `dateRange (함수형, 예시 값)` | 2027-01 ~ 2027-03 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `factsTitle` | 붙은 사실 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `factRow (함수형, 예시 값)` | 메모리 증설 · 2027년 · 공통 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `factCommon` | 공통 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `scopeTitle` | 범위 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `scopeAll` | 모두 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `scopeCommon` | 공통만 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| DECISION_PROVIDER_UI_TEXT | `names.gemini` | Gemini | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `names.openai` | OpenAI | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `main (함수형, 예시 값)` | 주력 Gemini | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `fallbackLabel` | 대체 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `fallbackOff` | 꺼짐 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `fallbackReady` | 준비됨 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `fallbackActive (함수형, 예시 값)` | 지금 대체 중 (OpenAI) | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.rate_limited` | 요청 한도 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.spend_limit_reached` | 사용 한도 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.no_credit` | 크레딧 없음 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.server_error` | 서버 오류 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.timeout` | 응답 지연 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.unreachable` | 연결 안 됨 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.not_configured` | 키 없음 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.invalid_key` | 키 오류 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.model_unavailable` | 모델 사용 불가 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `reasons.other` | 오류 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `untilToday (함수형, 예시 값)` | 오늘 15:00까지 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `untilTomorrow (함수형, 예시 값)` | 내일 09:00까지 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `untilSoon` | 잠시 동안 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `keyRow (함수형, 예시 값)` | Gemini 키 없음 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `deleteKey (함수형, 예시 값)` | Gemini 키 지우기 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `targetLabel` | 저장할 키 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `placeholder.gemini` | AIza… | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `placeholder.openai` | sk-proj-… | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `inputLabel (함수형, 예시 값)` | Gemini API 키 | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `fileInUse` | 키 파일의 키를 쓰고 있어 덮어쓰지 않았습니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `keyInvalid` | API 키 형식이 아닙니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `verifyNote (함수형, 예시 값)` | 확인 후 저장을 누르면 키 확인을 위해 OpenAI에 요청을 보냅니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `deleted (함수형, 예시 값)` | Gemini 키를 지웠습니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L121 |
| DECISION_PROVIDER_UI_TEXT | `destinations.gemini` | Gemini | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `destinations.openai` | OpenAI Decisions | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `sectionTitle (함수형, 예시 값)` | 결정 모델 · Gemini | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `modeOffNote (함수형, 예시 값)` | 자동 선별에 Gemini를 사용하지 않습니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `modeSendNote (함수형, 예시 값)` | 지원되는 요청에서 메시지와 후보 설명을 Gemini에 보낼 수 있습니다. API 비용이 들 수 있으며,  | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `settingsOpenFailed (함수형, 예시 값)` | 설정의 계정 화면에서 Gemini를 열 수 없습니다. 설정에서 직접 확인해 주세요. 채팅에는 API 키를 입력하지 마세요. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `unreachable (함수형, 예시 값; reasons.unreachable과 다른 키)` | Gemini에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도할 수 있습니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| DECISION_PROVIDER_UI_TEXT | `destinationLine (함수형, 예시 값)` | 수신처: Gemini · 저장한 API 키 사용. 사용량에 따라 API 비용이 청구됩니다. 위 질문과 보기만 보내며, 채팅 기록이나 자료는 보내지 않습니다. | `overlay/resources/EGDeskAccountSettingsView.sys.mjs` | L133 |
| BOARD_CONSENT_TEXT | `labels.pastSpeech` | Agent별 지난 발언 재사용 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L106 |
| BOARD_CONSENT_TEXT | `titles.pastSpeech` | 이 Board의 Board Thread에서 각 Agent가 자기 지난 발언과 내가 그 Agent에게 한 말만 다시 쓰게 합니다 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L106 |
| BOARD_CONSENT_TEXT | `speechCandidateTitle` | 이 Board에서 허용한 이 Agent의 최근 발언 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L106 |
| BOARD_CONSENT_TEXT | `topicLabels.topicSave` | 주제 기억 저장 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L126 |
| BOARD_CONSENT_TEXT | `topicLabels.topicReuse` | 저장한 주제 기억 재사용 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L126 |
| BOARD_CONSENT_TEXT | `topicTitles.topicSave` | 이 Board의 Board Thread에서 한 Agent에게만 한 말과 그 답을 그 Agent의 주제 기억으로 저장합니다. 끄면 저장본을 지웁니다 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L126 |
| BOARD_CONSENT_TEXT | `topicTitles.topicReuse` | 저장한 주제 기억을 같은 Agent의 다음 답에 다시 씁니다. 저장을 켜야 쓸 것이 생깁니다 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L126 |

## 개발 도구 출력(화면 아님)

| 상수 | 키 | 문구 원문 | 파일 | 레인 |
|---|---|---|---|---|
| SEED_IMPORT_TEXT | `usage` | 사용법: egdesk-ontology-seed-import.mjs --db <ontology.sqlite> --from <md 씨앗 폴더> [--apply] [--allow-remove] [--expect-hash <해시>] [--json] | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `dbMissing` | 데이터베이스가 없습니다(이 도구는 새로 만들지 않음) | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `fromMissing` | md 씨앗 폴더가 없습니다 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `notInitialized` | 데이터베이스에 아직 그래프가 없습니다 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `noDifference` | 차이 없음: 데이터베이스가 md 씨앗과 같습니다 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `previewHeader` | 미리보기(쓰지 않음): 다음이 달라집니다 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `applied` | 적용함 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `refusedChanged` | 거절: 미리보기 이후 데이터베이스가 바뀌었습니다. 다시 미리보기를 보세요 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `refusedDanger` | 거절: 위험한 삭제가 있어 적용하지 않았습니다. 확인 후 --allow-remove로 다시 실행하세요 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `refusedOther` | 거절 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `dangerLabel` | 위험한 삭제 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `warningLabel` | 주의 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `skippedLabel` | 씨앗이 담을 수 없어 건너뛴 DB 전용 노드 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |
| SEED_IMPORT_TEXT | `hint` | 적용하려면 같은 명령에 --apply를 붙이세요 | `scripts/egdesk-ontology-seed-import.mjs` | L122 |

## 결정 모델에게만 가는 지시문(화면에 나오지 않음, 승인 대상 아님)

사람에게 보이지 않고 결정 모델 질문에만 들어가는 문구다. 영어 지시문은 모델에게만 가므로 화면 문구 승인과 따로 둔다. 코드의 상수에서 그대로 옮겼다. 내용 검토만 받는다. 모두 해당 플래그 뒤에서만 쓰인다.

| 상수 | 문구 원문 | 파일 | 플래그 | 레인 |
|---|---|---|---|---|
| RECENT_HEADING | Earlier messages of the person in this conversation (context only to tell which thing the Message is about; never the thing to record, never the ground for what the Message states; oldest first): | `helper/egdesk-decision-questions.mjs` | 플래그 없음(L128), `EGDESK_MEMBRAIN_RECENT_CONTEXT`(L129) | L128, L129 |
| RECENT_ONLY_THIS | " Judge only the Message itself; the earlier messages are no ground for this answer." | `helper/egdesk-decision-questions.mjs` | `EGDESK_MEMBRAIN_RECENT_CONTEXT` | L129 |
| PLAN_QUESTION_ABOUT | Which planned item is the message about? A message is about a plan when it says that the plan happened, that it was cancelled, or that it is changed (a part of it is replaced by something else, or its date is moved). A message that names something the plan does not hold is still about that plan when it changes that plan. | `helper/egdesk-context-setup.mjs` | `EGDESK_MEMBRAIN_PLAN_QUESTION` | L134 |
| NO_PLAN_DESCRIPTION_ABOUT | The message does not say that any listed plan happened, was cancelled or is changed. | `helper/egdesk-context-setup.mjs` | `EGDESK_MEMBRAIN_PLAN_QUESTION` | L134 |
| plan_target 질문 | The message reports that a plan is done. Does it speak of the same things the plan lists, or of something different from them? | `helper/egdesk-membrain-ontology.mjs` | `EGDESK_MEMBRAIN_COMPLETE_CHECK` | L129 |
| TARGET_SAME(선택지 이름) | Same as the plan | `helper/egdesk-membrain-ontology.mjs` | `EGDESK_MEMBRAIN_COMPLETE_CHECK` | L129 |
| TARGET_SAME 설명 | The message speaks of the plan's own listed parts as they are. | `helper/egdesk-membrain-ontology.mjs` | `EGDESK_MEMBRAIN_COMPLETE_CHECK` | L129 |
| TARGET_DIFFERENT(선택지 이름) | Different from the plan | `helper/egdesk-membrain-ontology.mjs` | `EGDESK_MEMBRAIN_COMPLETE_CHECK` | L129 |
| TARGET_DIFFERENT 설명 | The message speaks of something other than the plan's listed parts (another thing instead of one of them). | `helper/egdesk-membrain-ontology.mjs` | `EGDESK_MEMBRAIN_COMPLETE_CHECK` | L129 |
| PAST_STATEMENT | The message states how a real thing of the person (their company, team, equipment or system) used to be earlier, and that it is not so any more (for example "until last year", "at first"). | `helper/egdesk-membrain-create.mjs` | `EGDESK_MEMBRAIN_PAST` | L117 |
| FACT_TARGET_TEXT.usedIn (함수형, 예시 값) | Used in: 회사 서버 · 미래, 회사 서버. | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_FACT_TARGETS` | L138 |
| FACT_TARGET_TEXT.placeOf (함수형, 예시 값; 한국어, 모델에게만 감) | 회사 서버의 구성 | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_FACT_TARGETS` | L138 |
| FACT_NONE_FOCUSED | The message is about a thing that is not the person's own or is not in the list: another company's or another person's thing, general talk, or a thing none of the listed ones is. | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_FACT_TARGETS` | L139 |
| FACT_KIND_FACT_EXTRA | " This includes an already settled figure such as a quote, a price or a cost." | `helper/egdesk-membrain-facts.mjs` | `EGDESK_MEMBRAIN_FACT_TARGETS` | L139 |

모델 전용 지시문 14개. 이 밖에 `EGDESK_MEMBRAIN_PLAN_SUMMARY`(L130)는 새 문구 없이 열린 계획 요약을 '계획 노드 문장 | 구성 설명' 모양으로 이어 붙이기만 한다(노드 문장은 최대 200자).
