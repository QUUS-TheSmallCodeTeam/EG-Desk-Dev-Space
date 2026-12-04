# EG-Desk 세 번째 대화 엔진: Google Antigravity (`EGDESK_ENGINE_ANTIGRAVITY`)

## 1. 목표 및 역할 분담

EG-Desk의 기존 대화 엔진(Codex, Claude)에 이어 세 번째 대화 엔진으로 **Google Antigravity**를 추가한다.
연결 방식은 공식 Agent Client Protocol(ACP) stdio 서버(`agy acp`)이다.

- **에이전트 루프**: `agy acp` 프로세스가 전담한다(도구 계획·호출·스트리밍·세션 상태).
- **EG-Desk**: 채팅 화면(엔진·모델 선택, 실시간 스트리밍 출력, 취소, 승인 카드, 오류 표시)과 대화방-세션 매핑만 맡는다.
- **기능 플래그**: 기본 꺼짐(`EGDESK_ENGINE_ANTIGRAVITY=on`일 때만 활성). 플래그가 꺼져 있으면 브리지 등록·라우트·`/v1/state` 응답·화면 DOM·CSS 동작이 기준 커밋(`7ad0339b`)과 바이트/동작 단위로 동일하다.

---

## 2. 약관 경계 (Antigravity 추가 약관 6조)

출처: <https://antigravity.google/terms> (Antigravity Additional Terms §6)

### 허용 범위
1. **수정하지 않은 공식 하네스를 지원 인터페이스로 감싸기**: 공식 `agy` 바이너리(1.5.24 이상, 기본 탐색 경로 `/Users/minsoocha/.local/bin/agy`)를 그대로 실행하고 공식 `agy acp` stdio JSON-RPC 2.0 프로토콜로 제3자 UI(EG-Desk)에 연결한다.
2. **공식 CLI/확장 인터페이스 사용**: `agy --version`, `agy models`, `agy acp`, `agy acp --login`(터미널 로그인) 및 향후 공식 MCP 서버 확장(`session/new.mcpServers`)만 사용한다.

### 금지 범위 및 코드상 강제 경계
1. **OAuth 토큰·자격 증명 직접 접근 금지**: EG-Desk는 `~/.gemini`, 키체인, 쿠키, OAuth 토큰 파일 등 어떤 인증 저장소도 읽거나 복사·수정·전달하지 않는다. 인증은 오직 사용자의 터미널에서 공식 `agy acp --login`으로 수행하며, 상태 점검은 `agy --version`과 `agy models`의 공개 출력만 파싱한다(`helper/antigravity-engine-auth.mjs`).
2. **실행 환경 수정·우회 금지**: 공식 `agy` 바이너리를 변조하거나 내부 엔드포인트·프록시를 우회하지 않는다.
3. **외부 에이전트 루프·추론 백엔드용 raw model proxy 금지**: EG-Desk 내부의 구조화 출력 및 백그라운드 파이프라인은 Antigravity 엔진으로 절대 실행하지 않는다.
   - `DREAM` 세계 쌓기(`CodexChatRuntime.dreamEligible`, `dreamText`): `antigravity` 명시적 제외(`codex` 전용 유지).
   - 결정 모델(Decision Model, `egdesk-decision-*`): 별도 API 경로이며 Antigravity 어댑터와 분리.
   - 내부 비공개 턴·MemBrain 텍스트 작성·초안 재작성(`CodexChatRuntime.canInternalTurn`, `internalText`, `membrainText`): `engineId === 'antigravity'`일 때 즉시 `false`/`null` 반환으로 차단.
   - `threadFork` / `ephemeralThreads` / `boundedQa` capability를 선언하지 않음.
4. **구독 공유 금지**: 로컬 사용자의 공식 `agy` 설치와 개인 로그인 세션을 그대로 사용하며, 원격 프록시나 다중 사용자 공유를 제공하지 않는다.

---

## 3. 아키텍처 및 모듈 구성

기존 `EngineAdapter` 계약(`helper/engine-adapter.mjs`)과 `EngineRegistry`(`helper/engine-registry.mjs`)에 맞추어, ACP 이벤트를 EG-Desk 내부 참조 어휘(Codex app-server 알림·요청 형식)로 번역한다. 덕분에 `CodexChatRuntime`의 스트리밍·영속 기록·승인 흐름·새니타이저를 그대로 재사용한다.

```text
EG-Desk Surface (eg-desk-surface.uc.js / EGDeskChatState / EGDeskAccountSettingsView)
       │ HTTP (/v1/state, /chat/*, /engines/antigravity/*) + SSE (/events)
       ▼
codex-bridge-server.mjs  ──(EGDESK_ENGINE_ANTIGRAVITY=on 일 때만)──► antigravity-engine-bridge.mjs
       │                                                                    │
       ▼                                                                    ▼
CodexChatRuntime ◄─────────────── EngineAdapter ────────────────── antigravity-engine-adapter.mjs
  (DREAM/내부턴 차단,                                                   │            │
   동적도구 비활성)                                                     ▼            ▼
                                                     antigravity-acp-translate.mjs  antigravity-acp-client.mjs
                                                     (알림/권한/오류 번역)          (JSON-RPC 2.0 stdio)
                                                                                          │
                                                                                          ▼
                                                                                     `agy acp`
```

### 신규 모듈 (`apps/firefox-ui-demo/helper/`)
| 모듈 | 역할 |
|---|---|
| `antigravity-engine-auth.mjs` | 플래그 판정(`EGDESK_ENGINE_ANTIGRAVITY`), 바이너리 탐색(`EGDESK_AGY_BIN` → `PATH` → `~/.local/bin/agy`), 버전 검사(`>= 1.5.24`), `agy models` 파싱(모델 목록 및 로그인 여부 추정), 터미널 로그인 명령(`agy acp --login`), 캐시형 상태 프로브 |
| `antigravity-acp-client.mjs` | 무수정 `agy acp` 자식 프로세스 실행, 허용 목록 환경변수 구성, NDJSON JSON-RPC 2.0 프레이밍, `initialize` / `session/new` / `session/load` / `session/set_model` / `session/set_config_option` / `session/prompt` / `session/cancel` 송신 및 서버→클라이언트 요청 응답 |
| `antigravity-acp-translate.mjs` | `session/update`(`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`) → 내부 알림 번역, `session/request_permission` 브로커, 오류 분류(로그인 필요·한도 초과·프로세스 종료·모델 불가) |
| `antigravity-engine-adapter.mjs` | `EngineAdapter` 구현. 대화방별 ACP 세션 유지(최대 상주 2개, 유휴 5분 종료), `startThread` → `session/new`, `resumeThread` → `session/load`(지원 시), `startTurn` → 모델 반영 + `session/prompt`, `interruptTurn` → `session/cancel` + 종료 백스톱, `respond` → `session/request_permission` 응답 |
| `antigravity-engine-bridge.mjs` | 브리지 서버 연결 전용 래퍼(`EGDESK_ENGINE_ANTIGRAVITY=on`일 때만 레지스트리 등록·구독·`/engines/antigravity/refresh`, `/engines/antigravity/login-command` 라우트·종료 정리 제공) |

---

## 4. ACP 프로토콜 매핑 상세

참고 사양: <https://agentclientprotocol.com> 및 `agy acp` 1.5.24 실측 핸드셰이크.

1. **초기화 (`initialize`)**
   - 요청: `{ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'egdesk-firefox-bridge', version: '0.2.0' } }`
   - 클라이언트 `fs` / `terminal` 기능은 이번 단계에서 `false`로 선언한다. 만약 에이전트가 미지원 `fs/*` 또는 `terminal/*` 요청을 보내면 JSON-RPC `-32601`(Method not found)로 안전하게 거절한다.
   - 응답에서 `agentCapabilities.loadSession` / `sessionCapabilities.load`, `agentInfo.version`, `authMethods`를 기록한다.

2. **세션 생성 및 재개 (`session/new`, `session/load`)**
   - `startThread({ cwd, model })`: `session/new({ cwd, mcpServers: [] })`를 호출하여 공식 ACP `sessionId`를 발급받고 EG-Desk 대화방의 `conversationId`로 영속 저장한다. 응답의 `models.availableModels`가 있으면 캐시 목록을 보강한다.
   - 같은 대화방의 후속 턴: 상주 중인 ACP 프로세스의 동일 `sessionId`를 그대로 재사용한다.
   - 유휴 종료 또는 브리지 재시작 후 재개(`resumeThread`): `agentCapabilities.loadSession === true` 또는 `sessionCapabilities.load`가 있을 때 `session/load({ sessionId, cwd, mcpServers: [] })`를 호출한다. 재개 중 리플레이되는 과거 `session/update`는 활성 턴에 섞이지 않도록 억제한다. `session/load`가 실패하거나 서버가 지원하지 않으면 가짜 세션을 만들지 않고 명시적 오류(`THREAD_RESUME_UNAVAILABLE`)를 반환한다. (실제 `agy acp` 재시작 후 `session/load` 영속 동작 여부는 실행 검증 기록에 별도 기재한다.)

3. **모델 선택 (`agy models` + `session/set_model` / `session/set_config_option`)**
   - 정적 프로브가 `agy models` 출력에서 모델 ID(`gemini-4-neon-high` 등)와 표시 이름을 읽어 `/v1/state` `engines[].models`에 노출한다.
   - 대화방에서 선택한 모델이 세션의 `currentModelId`와 다르면 턴 시작 전에 `session/set_model({ sessionId, modelId })`를 시도한다. 서버가 `-32601`(미지원)을 돌려주면 `session/set_config_option`으로 폴백(모델/사고 수준 분리)하거나 명시적 오류를 반환한다.

4. **스트리밍 및 취소 (`session/prompt`, `session/update`, `session/cancel`)**
   - `startTurn`: `turn/started` 알림을 즉시 발행하고 비동기로 `session/prompt({ sessionId, prompt: [{ type: 'text', text }] })`를 보낸다(인라인 이미지가 있으면 ACP `image` 블록으로 변환).
   - `session/update` 수신:
     - `agent_message_chunk` → `item/started`(`agentMessage`) + `item/agentMessage/delta` 실시간 전송.
     - `agent_thought_chunk` → 채팅 본문으로 노출하지 않고 억제(카운터 기록).
     - `tool_call` / `tool_call_update` → `commandExecution` / `fileChange` / `dynamicToolCall` 메타데이터 활동 항목으로 안전 번역(원문 파일 내용·출력·diff는 전달하지 않음).
     - `plan` → `turn/plan/updated`.
   - `session/prompt` 완료: 열린 `agentMessage`를 `item/completed`로 닫고, `stopReason === 'cancelled'` 또는 취소 요청 상태면 `turn/completed(status: 'interrupted')`, 정상 완료면 `turn/completed(status: 'completed')`를 발행한다.
   - `interruptTurn`: `session/cancel({ sessionId })` 알림을 보내고 `interruptSettleMs`(기본 15초) 백스톱 타이머를 걸어, 무응답 시 프로세스를 종료하고 `interrupted`로 마무리한다.

5. **권한 요청 (`session/request_permission`)**
   - ACP 에이전트가 `session/request_permission({ sessionId, toolCall, options })`을 보내면:
     - `toolCall.kind`가 명령 실행(`execute`)이면 `item/commandExecution/requestApproval`로, 파일 편집(`edit`, `delete`, `move`)이면 `item/fileChange/requestApproval`로 변환하여 EG-Desk의 기존 승인 카드(`approval.required` → `replyApproval`)로 전달한다.
     - 안전을 위해 일회성 선택지(`accept`, `decline`, `cancel`)만 제공한다(`allow_always` 영구 허용은 자동 위임하지 않음).
       - `accept` → `kind === 'allow_once'` 옵션의 `optionId`로 `{ outcome: { outcome: 'selected', optionId } }` 응답.
       - `decline` → `kind === 'reject_once'` 옵션이 있으면 선택, 없으면 `{ outcome: { outcome: 'cancelled' } }`.
       - `cancel` → `{ outcome: { outcome: 'cancelled' } }`.
     - 지원하지 않는 `kind`, `allow_once` 옵션 부재, 형식 오류, 대기 한도 초과 등 기존 승인 흐름으로 안전히 표현할 수 없는 요청은 **즉시 거부**(`reject_once` 또는 `cancelled`)하고 브로커 거부 기록(`deniedLog`, `stats.denied`)과 비민감 활동 기록으로 남긴다.

6. **오류 표시**
   - 로그인 필요(`401`, 인증 오류 코드/메시지) → `kind: 'auth'`, `code: 'ENGINE_LOGIN_REQUIRED'`, 상태 `loginRequired` 갱신 및 채팅 오류 표시.
   - 한도 초과(`429`, `RESOURCE_EXHAUSTED`, quota/rate limit) → `kind: 'quota'`, `code: 'ANTIGRAVITY_QUOTA_EXCEEDED'`로 채팅 오류 표시.
   - 프로세스 예기치 않은 종료 → 진행 중인 턴만 `status: 'failed'`, `code: 'RUNTIME_LOST'`로 종료하고 대기 승인 정리(전체 브리지나 다른 엔진에 영향 없음).

---

## 5. 플래그 꺼짐 동일성 및 회귀 보호

- `EGDESK_ENGINE_ANTIGRAVITY`는 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에 등록한다.
- `helper/engine-adapter.mjs`의 `ENGINE_IDS`는 `['codex', 'claude']`를 유지하고, `antigravity`는 플래그가 켜진 경우에만 `isKnownEngineId`로 허용한다.
- `overlay/CSS/eg-desk-surface.uc.css`는 수정하지 않는다(기존 설정 카드 및 엔진 선택기 스타일 재사용).
- 화면 문구는 `EGDeskAccountSettingsView.sys.mjs`의 단일 상수 `ANTIGRAVITY_UI_TEXT`에 모은다.
- 꺼짐 동일성 시험은 `git show`로 기준 커밋 `7ad0339b`와 본 작업 커밋 SHA를 직접 비교한다(`HEAD`나 브랜치 이름 미사용).

---

## 6. 다음 단계 (이번 범위 밖)

1. **EG-Desk 카드·캔버스·컨텍스트 도구의 공식 MCP 서버 노출**
   - 이번 단계에서는 EG-Desk 동적 도구(`providerSupportsEngine` 차단, `mcpServers: []`)를 Antigravity에 넘기지 않는다.
   - 다음 단계에서는 약관 6조가 명시적으로 허용하는 공식 확장 경로인 **로컬 MCP 서버**(stdio 또는 loopback)를 통해 EG-Desk의 카드 조회·컨텍스트 읽기·브리핑 게시 도구를 노출하고, `session/new`의 `mcpServers` 인자로 전달한다. 권한·경계 검증은 MCP 서버 쪽에서 대화방·실행 단위로 강제한다.
2. **시험 사본 실창 확인 (포트 39228/39229)**
   - 사용자의 본 EG-Desk(포트 39218)와 분리된 시험 사본에서 `EGDESK_ENGINE_ANTIGRAVITY=on`으로 실제 Firefox 창을 띄워, 계정 설정 카드·엔진 선택기·모델 드롭다운·스트리밍·취소·승인 카드·오류 배너를 수동 및 자동 UI 검증으로 확인한다.
3. **재시작 후 `session/load` 장기 호환성 및 사용량 표시**
   - `agy acp` 1.5.24 실측 확인 결과: `initialize` 응답에 `loadSession: true` 및 `sessionCapabilities.load: {}`가 선언되어 있으며, 스텁 ACP 서버로 `session/load` 재개 및 과거 리플레이 억제·미지원 서버 거절(`THREAD_RESUME_UNAVAILABLE`)을 검증했다. 다만 실제 `agy acp` 프로세스 재시작 뒤 `session/load`로 이전 대화를 이어 쓰는 동작은 이번 단계에서 실호출 미확인 상태로 남기며, `agy usage` 공개 요약 표시와 함께 후속 라운드에서 검증한다.
   - 이번 단계의 최소 실호출 확인(빈 임시 폴더, 단문 1턴): `agy --version`(1.5.24), `agy models`(20개 모델, 파이프 탭 구분 및 TTY 공백 구분 모두 파싱), `agy acp`(`initialize` → `session/new` → `session/prompt` → 실시간 `agent_message_chunk` 스트리밍 → `end_turn` 완료) 정상 동작을 확인했다.
