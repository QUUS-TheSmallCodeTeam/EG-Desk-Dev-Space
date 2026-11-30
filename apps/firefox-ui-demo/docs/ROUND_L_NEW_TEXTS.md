# 라운드 l 새 문구(승인 대기)

라운드 l(2026-12-01)에서 사람에게 보이게 더한 문구를 코드의 상수에서 그대로 옮겼다. 함수형 문구는 예시 값으로 채운 결과다. 사용자 승인 전이다. 문구는 모두 해당 플래그 뒤에서만 보인다(플래그는 [라운드 l 플래그 표](./ROUND_L_FLAGS.md)).

- 화면 문구 상수 8개, 문구 106개. 이 밖에 개발 도구(CLI) 출력 문구 상수 1개(SEED_IMPORT_TEXT, 14개)가 있다. 화면에 나오지 않으므로 승인 대상에서 따로 둔다.
- 이미 승인된 문구를 바꾸지 않았다. 라운드 k 문구는 [결정 모델 문서](./DECISION_MODEL_CONTEXT_SETUP.md#라운드-k-새-문구승인됨)에서 승인됨으로 표기했다.
- 'Agent 전용 기록 올리기' 버튼의 '공통으로 올리기'는 AGENT_SCOPE_TEXT.promote와 overlay/resources/EGDeskMembrainOntology.sys.mjs의 MEMBRAIN_TEXT.promote에 같은 말로 두 번 있다(한 문구로 센다).
- 사람에게 보이지 않는 문구: Claude Board 차례 청취(L111)가 다음 멤버에게 붙이는 앞선 답의 머리 줄은 모델에게만 가며(helper/codex-chat-runtime.mjs), 목록에 넣지 않았다. L124의 Board 접수·보류 안내는 라운드 k에서 있던 말('접수', '보류', '차례 대기')만 쓴다.
- 새 문구는 아니지만 조사 확인 필요: MEMBRAIN_CREATE_TEXT.subjectBody는 '은(는)'을 고정으로 쓴다. 대상 이름 끝소리에 맞춘 처리가 코드에 없다. 승인 전에 고칠지 정해야 한다.

| 상수 | 키 | 문구 원문 | 파일 | 레인 |
|---|---|---|---|---|
| MEMBRAIN_CREATE_TEXT | `presentNew` | 이 대화에서 말한 대상의 지금 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `planNew` | 이 대화에서 말한 대상의 계획을 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `present (함수형, 예시 값)` | "회사 서버"의 지금 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `plan (함수형, 예시 값)` | "회사 서버"의 계획을 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `keepsOld` |  지금 기록은 과거로 보관합니다. | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `subjectBody (함수형, 예시 값)` | "회사 서버"은(는) 대화에서 처음 기록한 대상입니다. | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_CREATE_TEXT | `componentBody (함수형, 예시 값)` | "회사 서버" 기록에서 쓰인 구성 요소 "맥북"입니다. | `helper/egdesk-membrain-create.mjs` | L101, L114 |
| MEMBRAIN_PAST_TEXT | `pastNew` | 이 대화에서 말한 대상의 지난 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `past (함수형, 예시 값)` | "회사 서버"의 지난 상태를 온톨로지에 새로 기록할까요? | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `linksCurrent` |  지금 기록이 이 지난 상태에서 이어지도록 연결합니다. | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `planTimeChanged (함수형, 예시 값)` |  계획 시점: 2027년 2분기 | `helper/egdesk-membrain-create.mjs` | L117 |
| MEMBRAIN_PAST_TEXT | `standsAlone` |  지금 기록은 이미 다른 지난 기록에서 이어지고 있어, 이 기록은 이어짐 없이 따로 둡니다. | `helper/egdesk-membrain-create.mjs` | L117 |
| PLAN_TIME_TEXT | `year (함수형, 예시 값)` | (2027년) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `quarter (함수형, 예시 값)` | (2027년 2분기) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `month (함수형, 예시 값)` | (2027년 3월) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `day (함수형, 예시 값)` | (2027-03-05) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `range (함수형, 예시 값)` | (2027-01-01 ~ 2027-03-31) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| PLAN_TIME_TEXT | `undated` | (시점은 말한 그대로만 기록, 날짜는 비워 둠) | `helper/egdesk-membrain-plan-time.mjs` | L112 |
| MEMBRAIN_FACT_TEXT | `confirm (함수형, 예시 값)` | "회사 서버"에 이 사실을 붙여 기록할까요? "메모리를 늘렸어" | `helper/egdesk-membrain-facts.mjs` | L114 |
| MEMBRAIN_FACT_TEXT | `label (함수형, 예시 값)` | 회사 서버 · 사실 | `helper/egdesk-membrain-facts.mjs` | L114 |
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
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.agent_note` | Agent 기록 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.fact_note` | 사실 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.place_topics` | 논의 관측 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `kinds.place_sync` | 장소 정리 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `unknownKind` | 기록 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `arrow (함수형, 예시 값)` | 서버랙 → NAS | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `created (함수형, 예시 값)` | 새로: NAS | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
| ONTOLOGY_WINDOW_LOG_TEXT | `unconfirmed` | 확인 없는 관측 | `overlay/resources/surface/EGDeskSurfaceOntology.mjs` | L109, L118 |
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
| BOARD_CONSENT_TEXT | `labels.pastSpeech` | Agent별 지난 발언 재사용 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L106 |
| BOARD_CONSENT_TEXT | `titles.pastSpeech` | 이 Board의 Board Thread에서 각 Agent가 자기 지난 발언과 내가 그 Agent에게 한 말만 다시 쓰게 합니다 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L106 |
| BOARD_CONSENT_TEXT | `speechCandidateTitle` | 이 Board에서 허용한 이 Agent의 최근 발언 | `overlay/resources/EGDeskBoardConsent.sys.mjs` | L106 |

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
