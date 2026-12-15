# EG-Desk 세 번째 대화 엔진: Google Antigravity (`EGDESK_ENGINE_ANTIGRAVITY`)

## 1. 목표 및 역할 분담

EG-Desk의 기존 대화 엔진(Codex, Claude)에 이어 세 번째 대화 엔진으로 **Google Antigravity**를 추가한다.
연결 방식은 공식 Agent Client Protocol(ACP) stdio 서버(`agy acp`)이다.

- **에이전트 루프**: `agy acp` 프로세스가 전담한다(도구 계획·호출·스트리밍·세션 상태).
- **EG-Desk**: 채팅 화면(엔진·모델 선택, 실시간 스트리밍 출력, 취소, 승인 카드, 오류 표시)과 대화방-세션 매핑만 맡는다.
- **기능 플래그**: 1단계 기본 엔진(`EGDESK_ENGINE_ANTIGRAVITY`)은 D2 기본 켜짐(`=off`/`0`/`false`로 해제)이며, 2단계 하위 플래그(`_RESUME`, `_MCP`, `_MCP_LIVE`)는 기본 꺼짐(`=== 'on'`일 때만 활성)을 유지한다. `EGDESK_ENGINE_ANTIGRAVITY`를 해제하면 브리지 등록·라우트·`/v1/state` 응답·화면 DOM·CSS 동작이 기준 커밋(`7ad0339b`)과 바이트/동작 단위로 동일하다.

---

## 2. 약관 경계 (Antigravity 추가 약관 6조)

출처: <https://antigravity.google/terms> (Antigravity Additional Terms §6)

### 허용 범위
1. **수정하지 않은 공식 하네스를 지원 인터페이스로 감싸기**: 공식 `agy` 바이너리(1.5.24 이상, 기본 탐색 경로 `~/.local/bin/agy`)를 그대로 실행하고 공식 `agy acp` stdio JSON-RPC 2.0 프로토콜로 제3자 UI(EG-Desk)에 연결한다.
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
codex-bridge-server.mjs  ──(EGDESK_ENGINE_ANTIGRAVITY 기본 켜짐, =off/0/false 해제)──► antigravity-engine-bridge.mjs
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
| `antigravity-engine-auth.mjs` | 플래그 판정(`EGDESK_ENGINE_ANTIGRAVITY`, `EGDESK_ENGINE_ANTIGRAVITY_RESUME`, `EGDESK_ENGINE_ANTIGRAVITY_MCP`, `EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE`), 바이너리 탐색(`EGDESK_AGY_BIN` → `PATH` → `~/.local/bin/agy`), 버전 검사(`>= 1.5.24`), `agy models` 파싱(모델 목록 및 로그인 여부 추정), 터미널 로그인 명령(`agy acp --login`), 캐시형 상태 프로브 |
| `antigravity-acp-client.mjs` | 무수정 `agy acp` 자식 프로세스 실행, 허용 목록 환경변수 구성, NDJSON JSON-RPC 2.0 프레이밍, `initialize`(포함: `loadSession` 및 `mcpCapabilities` 판독) / `session/new` / `session/load` / `session/set_model` / `session/set_config_option` / `session/prompt` / `session/cancel` 송신 및 서버→클라이언트 요청 응답 |
| `antigravity-acp-translate.mjs` | `session/update`(`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`) → 내부 알림 번역, `session/request_permission` 브로커(MCP 플래그 활성 시 읽기 전용 `egdesk_list_cards`/`egdesk_read_card`에 한해 1회 허용), 오류 분류(로그인 필요·한도 초과·프로세스 종료·모델 불가) |
| `antigravity-engine-resume.mjs` | `EGDESK_ENGINE_ANTIGRAVITY_RESUME=on` 시 폴백용 순수 대화 요약 모듈. `egdesk-chat-store.mjs`의 공개 `user`/`assistant` 메시지만 읽어(현재 진행 중 메시지·비공개 필드·중간 해설 제외) 상한(24메시지·1,200자/메시지·12,000자 총합) 내의 신뢰 불가 이력 요약 블록을 생성 |
| `antigravity-card-mcp-server.mjs` | `EGDESK_ENGINE_ANTIGRAVITY_MCP=on` 시 구동되는 루프백 전용(`127.0.0.1:0`) 읽기 전용 MCP 서버 및 Desk/실시간 카드 리더. `egdesk_list_cards`·`egdesk_read_card` 2개 읽기 전용 도구만 허용하고 세션별 무작위 논스(`X-EGDesk-Mcp-Nonce`)·`Host` 검사·URL 자격정보 제거·인증 불투명 페이지(`isAuthOpaqueUrl`, `accounts.google.com`, 비-`http(s)`) 사전 차단·선택적 미지원 JSON-RPC 메서드(`unsupportedMethods`)와 실제 도구 거부(`rejected`) 분리를 강제 |
| `antigravity-live-browser-observer.mjs` | `EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE=on` 시 기존 `BrowserToolTransport`·`browserToolService`(`egdesk_browser_observe` 전용)를 Antigravity 읽기 전용 카드 MCP 서버의 `listLiveCards`·`observeLiveCard`에 연결. 사용자가 읽기(`observe`) 권한으로 선택한 브라우저 카드만 허용하고, 바인딩·관찰 전후 불투명/비-`http(s)` 차단(`BROWSER_CARD_OPAQUE`), 타임아웃·미연결 시 정직한 `metadata_only`/오류 코드 반환, 턴 종료·중단 시 즉시 바인딩 해제를 강제 |
| `antigravity-card-mcp-stdio.mjs` | ACP `McpServerStdio`용 경량 NDJSON stdio 브리지. `agy acp`가 `mcpCapabilities.http`를 지원하지 않을 때 실행되어 루프백 `127.0.0.1:<port>/mcp`로만 JSON-RPC 2.0 메시지를 중계 |
| `antigravity-engine-adapter.mjs` | `EngineAdapter` 구현. 대화방별 ACP 세션 유지(최대 상주 2개, 유휴 5분 종료), 기본 세션용 전용 빈 중립 폴더 준비(`prepareAntigravityNeutralFolder`: `<dataDir>/engine-folders/antigravity-empty`), `startThread` → `session/new`(`mcpServers` 전달), `resumeThread` → `session/load` 또는 요약 폴백(`threadId → acpSessionId` 매핑 유지), `startTurn` → 모델 반영 + 첫 턴 요약 주입 + `session/prompt`, `interruptTurn` → `session/cancel`, `respond` → `session/request_permission` 응답 |
| `antigravity-engine-bridge.mjs` | 브리지 서버 연결 전용 래퍼(`EGDESK_ENGINE_ANTIGRAVITY` 활성 시, D2 기본 켜짐 / `=off`/`0`/`false` 해제 시 미등록·레지스트리 등록·구독·HTTP 라우트·`dataDir` 기반 기본 빈 중립 폴더 격리·선택적 재시작 요약 리더 및 읽기 전용 카드 MCP 서버 수명 주기 관리) |

---

## 4. ACP 프로토콜 매핑 상세

참고 사양: <https://agentclientprotocol.com> 및 `agy acp` 1.5.24 실측 핸드셰이크.

1. **초기화 (`initialize`)**
   - 요청: `{ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'egdesk-firefox-bridge', version: '0.2.0' } }`
   - 클라이언트 `fs` / `terminal` 기능은 이번 단계에서 `false`로 선언한다. 만약 에이전트가 미지원 `fs/*` 또는 `terminal/*` 요청을 보내면 JSON-RPC `-32601`(Method not found)로 안전하게 거절한다.
   - 응답에서 `agentCapabilities.loadSession` / `sessionCapabilities.load`, `agentInfo.version`, `authMethods`를 기록한다.

2. **세션 생성, 기본 빈 작업 폴더 격리, 재시작 이어 가기 (`session/new`, `session/load`, `EGDESK_ENGINE_ANTIGRAVITY_RESUME`)**
   - **기본 빈 작업 폴더 격리**: 사용자가 프로젝트 폴더를 명시적으로 지정하지 않은 기본 Antigravity 대화(`startThread`, `resumeThread`)는 앱 소스 폴더(`process.cwd()`)나 홈 디렉터리(`os.homedir()`)를 절대 쓰지 않고, 브리지 데이터 디렉터리 아래 전용 빈 중립 폴더(`<dataDir>/engine-folders/antigravity-empty`, 모드 `0700`, 심볼릭 링크 거부 및 비어 있음 검증)를 `agy acp` 자식 프로세스 `cwd`와 `session/new`/`session/load`의 `cwd`로 전달한다(`prepareAntigravityNeutralFolder`). 기본 폴더가 이전 승인 쓰기 등으로 비어 있지 않으면 같은 `engine-folders/` 아래 새 빈 폴더(`antigravity-empty-*`)를 생성하고, `dataDir`가 없는 단독 호출은 `TMPDIR` 아래 새 빈 폴더를 만든 뒤 비어 있으면 `dispose()` 시 정리한다. 중립 폴더를 준비할 수 없으면 `ANTIGRAVITY_CWD_UNAVAILABLE`(503)로 fail-closed 종료한다. `CodexChatRuntime`은 명시적 프로젝트 폴더가 없는 기본 Antigravity 턴에서 어댑터의 `neutralFolder()`(또는 `ownNeutralFolder()`)를 `cwd`로 바인딩하고, 사용자가 명시적으로 프로젝트 폴더를 지정한 경우에는 그 `cwd`를 그대로 존중하여 후속 턴과 재시작 복원(`threadResumeCwds`)까지 유지한다.
   - `startThread({ cwd, model })`: `session/new({ cwd, mcpServers })`를 호출하여 공식 ACP `sessionId`를 발급받고 EG-Desk 대화방의 `conversationId`로 영속 저장한다(`EGDESK_ENGINE_ANTIGRAVITY_MCP` 꺼짐이면 `mcpServers: []`). 응답의 `models.availableModels`가 있으면 캐시 목록을 보강한다.
   - 같은 대화방의 후속 턴: 상주 중인 ACP 프로세스의 동일 `acpSessionId`를 그대로 재사용한다.
   - 유휴 종료 또는 EG-Desk 브리지 재시작 후 재개(`resumeThread`):
     - `initialize` 응답에서 `agentCapabilities.loadSession === true` 또는 `sessionCapabilities.load`가 선언되어 있으면 공식 `session/load({ sessionId, cwd, mcpServers })`를 먼저 호출한다. 재개 중 리플레이되는 과거 `session/update`는 활성 턴에 섞이지 않도록 억제한다.
     - `EGDESK_ENGINE_ANTIGRAVITY_RESUME`가 꺼져 있으면(기본값): `loadSession` 미지원 또는 `session/load` 실패 시 기준 커밋(`d71a03d1`)과 동일하게 `THREAD_RESUME_UNAVAILABLE`을 반환한다.
     - `EGDESK_ENGINE_ANTIGRAVITY_RESUME=on`일 때:
       - `CodexChatRuntime.restoreThread`가 저장된 `cwd`, `clientThreadId`, 그리고 `egdesk-chat-store.mjs`의 이전 공개 메시지 리더(현재 진행 중인 `localMessageId` 제외)를 어댑터에 전달한다.
       - `loadSession`이 지원되고 `session/load`가 성공하면 이전 세션을 그대로 이어 쓴다(`resumeMode: 'session_load'`, 요약 주입 없음).
       - `initialize`에 `loadSession`이 없거나 `session/load`가 비인증 오류로 실패하면(예: 이전 세션 소실), `session/new`로 새 ACP 세션을 열고 논리 `threadId`(`conversationId`) → 새 `acpSessionId` 매핑을 어댑터 내부에 유지한 채, 이전 대화 요약 블록을 **새 세션의 첫 번째 `session/prompt`에만** 앞에 붙인다(`resumeMode: 'summary_fallback'`). 인증 오류(`401`)는 폴백으로 숨기지 않고 `ENGINE_LOGIN_REQUIRED`로 보고한다.
     - **요약 폴백의 한계**:
       - 요약은 최근 최대 24개 공개 메시지(메시지당 최대 1,200자, 전체 최대 12,000자)로 제한되며 그보다 오래된 발화는 생략 수만 표시된다.
       - 이전 `agy` 프로세스 내부의 사고(thought)·도구 호출 중간 출력·임시 작업 기억은 복원되지 않는다.
       - 새 세션의 컨텍스트 창에 신뢰 불가 이력 텍스트로 들어가므로, 네이티브 `session/load`와 완전히 동일한 내부 상태를 보장하지는 않는다.

7. **읽기 전용 카드 도구 MCP 서버 (`EGDESK_ENGINE_ANTIGRAVITY_MCP`)**
   - `EGDESK_ENGINE_ANTIGRAVITY_MCP=on`일 때만 로컬 루프백(`127.0.0.1`, 임시 포트 `0`) MCP 서버(`antigravity-card-mcp-server.mjs`)를 지연 기동하고, `session/new` 및 `session/load`의 `mcpServers`에 전달한다.
   - 전송 방식 자동 선택: `initialize` 응답의 `agentCapabilities.mcpCapabilities.http === true`이면 ACP `McpServerHttp`(`type: 'http'`, `headers: [{ name: 'X-EGDesk-Mcp-Nonce', value }]`)를 전달하고, 아니면 모든 ACP 에이전트가 필수로 지원하는 ACP `McpServerStdio`(`command: node`, `args: [antigravity-card-mcp-stdio.mjs]`, `env: [EGDESK_CARD_MCP_URL, EGDESK_CARD_MCP_NONCE]`)를 전달한다.
   - 세션 격리: ACP 프로세스마다 24바이트 무작위 논스를 발급하고 프로세스 종료·`releaseThread`·`dispose` 시 즉시 폐기한다. 비루프백 바인딩 및 `Host` 불일치 요청은 거절한다.
   - **읽기 전용 도구만 노출**:
     - `egdesk_list_cards`: 열린 EG-Desk 카드 목록(`cardId`, `type`, `title`, 정제된 `http(s)` URL, `liveReadable`, 선택적 화면 포커스/보드 정보).
     - `egdesk_read_card`: 지정 `cardId`의 제목·정제된 URL·보이는 글(최대 120줄, 줄당 240자, 총 12,000자 상한).
     - 클릭·입력·이동·열기·닫기·쓰기 등 상태를 바꾸는 도구는 일절 등록하지 않으며, 미등록 도구 호출은 JSON-RPC `-32602`로 거절한다.
     - URL의 `username`/`password`는 제거하고, 비-`http(s)` 스킴 및 AI 서비스·Google 로그인 페이지(`isAuthOpaqueUrl` 및 `accounts.google.com`)는 실시간 관찰 호출 전(`bind`/`observe` 이전)에 차단하여 `BROWSER_CARD_OPAQUE`로 거부한다.
   - **실시간 브라우저 카드 본문 관찰 (`EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE`, 기본 꺼짐)**:
     - `EGDESK_ENGINE_ANTIGRAVITY`가 해제(`=off`/`0`/`false`)되지 않은 상태에서 `EGDESK_ENGINE_ANTIGRAVITY_MCP=on`, `EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE=on`이 모두 켜진 경우에만 `antigravity-live-browser-observer.mjs`가 활성화되어 `codex-bridge-server.mjs`의 `browserTransport`/`browserToolService`를 `antigravity-engine-bridge.mjs` ↔ `antigravity-card-mcp-server.mjs`의 `listLiveCards`/`observeLiveCard`에 연결한다.
     - 사용자가 읽기(`observe`) 권한으로 선택한 브라우저 카드만 바인딩한다(`interact` 권한이나 변경 도구는 거부). 오직 읽기 전용 `egdesk_browser_observe`만 호출하며, 클릭·입력·스크롤·네비게이션·실행 도구는 절대 추가하지 않는다.
     - 바인딩 전, 관찰 호출 전, 관찰 응답 수신 후 세 단계에서 `isAuthOpaqueUrl`·`accounts.google.com`·비-`http(s)` URL을 차단하고 `BROWSER_CARD_OPAQUE`로 거부한다(불투명 페이지로 리디렉션된 경우에도 본문을 폐기).
     - 관찰 실패·타임아웃·UI 스트림 미연결 시 가짜 본문을 생성하지 않고 Desk 메타데이터가 있으면 `status: 'metadata_only'`(`visibleText: []`, `liveErrorCode`), 없으면 오류 코드(`BROWSER_UI_TIMEOUT`/`BROWSER_UI_DISCONNECTED`/`BROWSER_OBSERVATION_UNAVAILABLE`)를 정직하게 반환한다.
     - 플래그가 꺼져 있으면 기존과 동일하게 Desk 메타데이터(`metadata_only`)만 응답하고 `selectedSources` 및 `executionPolicy`를 차단한다.
   - **관측성 구분**: `resources/list`·`prompts/list` 등 미지원 선택적 JSON-RPC 메서드(`-32601`)는 `unsupportedMethods`로 집계하고, 실제 도구 거부(`tools/call` 미등록/변경 도구·잘못된 인자)만 `runtime.mcp.rejected`에 집계한다. `EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE=on` 시 `/v1/state` `engines.antigravity.runtime.mcp.live`에 비민감 카운터(`enabled`, `observed`, `opaqueBlocked`, `failed`)만 노출한다.
   - 권한 브로커: `EGDESK_ENGINE_ANTIGRAVITY_MCP=on`일 때 `agy acp`가 `egdesk_list_cards`·`egdesk_read_card`에 대해 읽기 전용 `session/request_permission`을 보내면 정확히 일치하는 도구명과 읽기 전용 `kind`에 한해 1회 허용(`allow_once`)으로 응답한다(`execute`/`edit`/`delete`/`move` 및 타 도구는 기존 승인·거부 규칙 유지).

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

- `EGDESK_ENGINE_ANTIGRAVITY`, `EGDESK_ENGINE_ANTIGRAVITY_RESUME`, `EGDESK_ENGINE_ANTIGRAVITY_MCP`, `EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE`는 모두 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에 등록한다.
- 상위 플래그(`EGDESK_ENGINE_ANTIGRAVITY`)는 D2 기본 켜짐(`=off`/`0`/`false`로 해제)이며, 하위 플래그(`_RESUME`, `_MCP`, `_MCP_LIVE`)는 기본 꺼짐을 유지하고 상위 플래그가 해제되지 않은 상태에서(`_MCP_LIVE`는 `_MCP=on` 포함) 정확히 `'on'`일 때만 활성화된다.
- `helper/engine-adapter.mjs`의 `ENGINE_IDS`는 `['codex', 'claude']`를 유지하고, `antigravity`는 플래그가 켜진 경우에만 `isKnownEngineId`로 허용한다.
- `overlay/CSS/eg-desk-surface.uc.css`와 `overlay/JS/eg-desk-surface.uc.js`는 이번 단계에서 수정하지 않는다(기준 커밋 `d71a03d1`과 바이트 동일).
- 화면 문구는 `EGDeskAccountSettingsView.sys.mjs`의 단일 상수 `ANTIGRAVITY_UI_TEXT`에 모은다.
- 꺼짐 동일성 시험은 `git show`로 기준 커밋(`7ad0339b` 및 `d71a03d1`)과 본 작업의 고정 커밋 SHA를 직접 비교한다(`HEAD`나 브랜치 이름 미사용).

---

## 6. 실측 확인 결과 및 다음 단계 (남은 한계)

### 실제 `agy acp` 1.5.24 확인 결과 (빈 임시 폴더, 단회 실행)
1. **초기화 및 기능 선언**: `Antigravity ACP Server 1.5.24`가 `supportsLoadSession: true`, `mcpCapabilities: { http: false, sse: false }`를 응답함을 확인했다. 따라서 `agy acp` 1.5.24에는 `McpServerStdio`(`antigravity-card-mcp-stdio.mjs`) 경로가 선택된다.
2. **재시작 후 `session/load` 실측 성공**: `startThread`로 세션을 열고 1턴을 수행한 뒤 `releaseThread`로 `agy acp` 프로세스를 완전히 종료하고 새 `agy acp` 프로세스에서 `resumeThread`를 호출한 결과, `session/load`가 동일 `sessionId`로 성공(`resumeMode: 'session_load'`, `fallbackReason: null`)함을 확인했다.
3. **로컬 MCP 서버 연결 확인 및 한계**:
   - 실제 `agy acp` 1.5.24가 `session/new.mcpServers`의 `McpServerStdio` 항목으로 `antigravity-card-mcp-stdio.mjs`를 직접 띄워 루프백 MCP 서버에 연결했고, 논스 인증 통과(`authFailed: 0`), `initialize`(1회), `tools/list`(1회)까지 정상 완료됨을 확인했다.
   - 다만 이 1회 실측 시점에는 `agy acp`가 MCP 도구 호출 전 `session/request_permission`을 보냈고 기존 권한 브로커가 읽기 전용 MCP 종류를 자동 거부하여 `tools/call`이 실행되지 않았다(`toolsCall: 0`). 이후 `createAntigravityPermissionBroker`에 읽기 전용 `egdesk_list_cards`/`egdesk_read_card` 1회 허용 규칙을 추가하고 스텁 시험으로 검증했으나, 실제 `agy` 1회 실행 제한 규칙에 따라 실 `agy` 재호출은 수행하지 않았다(실 `agy`에서의 `tools/call` 왕복은 다음 라운드 확인 항목).

### 남은 한계 및 다음 단계
1. **실시간 브라우저 카드 DOM 관찰 연결 (`EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE`, 구현 완료 / 실 Firefox 실창 검증 대기)**: `EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE=on` 뒤에 `codex-bridge-server.mjs` ↔ `antigravity-engine-bridge.mjs` ↔ `antigravity-live-browser-observer.mjs` ↔ `antigravity-card-mcp-server.mjs`의 `listLiveCards`/`observeLiveCard` 경로를 연결하고 단위·스텁 통합·보안·꺼짐 동일성 시험을 완료했다. 현재는 사용자가 채팅에 읽기(`observe`) 권한으로 명시 선택한 브라우저 카드만 실시간 DOM 관찰 대상이 되며(미선택 열린 브라우저 카드는 `metadata_only` 유지), 실제 시험 사본 Firefox 창(포트 39228/39229) 및 실 `agy`를 이용한 종단 확인은 별도 라운드에서 수행한다.
2. **실 `agy` MCP `tools/call` 1회 확인 및 시험 사본 실창 확인 (포트 39228/39229)**: 읽기 전용 MCP 1회 허용 및 실시간 브라우저 DOM 관찰(`EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE=on`) 적용 후 실 `agy`에서의 `egdesk_list_cards`/`egdesk_read_card` 호출 왕복과, 시험 사본 Firefox 창에서의 재시작 대화 이어 가기·MCP 카드 읽기를 검증한다.
3. **상태 변경 카드 도구(향후)**: 클릭·입력·이동 등 변경 도구는 이번 범위에서 의도적으로 제외했다. 도입 시 기존 EG-Desk 승인 카드·행동 게이트·사이트 범위 규칙을 MCP 경계에서 동일하게 강제해야 한다.
4. **사용량 표시**: `agy usage` 공개 요약 표시를 후속 라운드에서 검토한다.

---

## 7. 단일 도구 MCP 자동 주입 연동 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `b9c52dbc`, `7c6dfcbd`, 레인 `p5t-guidance-budget-scope`, `legacyredact`, `legacyredact2`, `redactfail`, `mcpport`):
  - EG-Desk 브리지(`helper/codex-bridge-server.mjs`)가 채팅 카드에서 실행하는 3개 엔진(Antigravity, Claude, Codex)에 `helper/egdesk-engine-single-mcp.mjs`(`임시 이름(승인 전)`)를 통해 단일 MCP 도구 `egdesk`(첫 호출 지침 + `GUIDANCE_REQUIRED` 순서 강제 + 세션별 `sessionToken` 필수 검증 `SESSION_TOKEN_REQUIRED` + `argsSchema` 검증)를 자동 주입한다. 지침 응답은 `egdesk-mcp-core.mjs`의 규칙 원문 상한(`8000B`), 방 범위 거르기(`createGuidanceRoomScope`), 도구 출력 한도별 카드 몫(`1000B`) 및 action 목록 축약(`full -> trim -> skeleton -> names`)을 따른다(레인 `p5t-guidance-budget-scope`).
  - **Antigravity (`antigravity-engine-bridge.mjs`, `antigravity-card-mcp-server.mjs`, `antigravity-acp-translate.mjs`)**: `EGDESK_ENGINE_ANTIGRAVITY_MCP=on` 또는 턴 온톨로지 읽기가 켜진 상태에서 `createAntigravitySingleToolRpcWrapper`(`임시 이름(승인 전)`)가 세션 논스별 `innerHandleRpc`를 Promise 캐시(`sessions`)로 감싸 `serverName: 'egdesk'` 단일 도구만 노출하고 `sessionId`를 전달한다. 지침 컨텍스트도 `innerHandleRpc('tools/call', egdesk_list_cards)`로만 읽어 방/보드 범위·불투명 URL·사생활 보호 경계를 유지하며 `opaque` 카드는 제목을 비우고 나머지는 `sanitizeGuidanceText`로 살균한다(레인 `p5t-guidance-budget-scope`). 권한 브로커(`createAntigravityPermissionBroker`)는 `allowSingleToolReadOnlyMcp`(`임시 이름(승인 전)`)가 켜진 때 `action` 없는 지침 호출과 허용된 읽기 전용 action(`egdesk_list_cards`, `egdesk_read_card`, 턴 온톨로지 읽기)만 1회 자동 허용하고 변경 action은 거부한다.
  - **Claude (`claude-engine-adapter.mjs`)**: `createClaudeSingleToolMcp`(`임시 이름(승인 전)`)가 `createEgdeskClaudeMcp`를 감싸 `egdesk` 단일 도구만 노출하고(`alwaysLoad` 시 `_meta: { 'anthropic/alwaysLoad': true }` 유지), `guidanceOutputLimitTokens: outputLimitTokens`와 호출별 `sessionId`/`callContext`를 전달해 동시 호출 경합 없이 유효 호출을 `inner.handle`로 위임한다(레인 `p5t-guidance-budget-scope`). `fx3-int-regressions`(`7c6dfcbd`)에서 `mcp_message` 핸들러를 기존 동기 MCP는 동기 반환, 단일 도구 MCP(Promise)는 `.then(...)`으로 처리하도록 보정해 플래그 꺼짐 경로의 동기 동작을 보존했다.
  - **Codex (`codex-engine-adapter.mjs`)**: `createCodexSingleToolController`(`임시 이름(승인 전)`)가 `thread/start`·`thread/resume`의 비어 있지 않은 `params.dynamicTools`를 단일 `egdesk` 스펙으로 치환하고 `item/tool/call` 서버 요청을 가로채 호출별 `sessionId`/`callContext`로 지침·스키마 검증 후 원래 `{ tool, namespace, arguments }`로 풀어 `CodexChatRuntime`에 넘긴다(`releaseThread`/`deleteThread`/`dispose` 시 스레드 바인딩 해제). 컨트롤러가 직접 돌려주는 결과(지침·거절)에는 Claude 경로와 동일한 `outputLimitTokens = CLAUDE_MCP_OUTPUT_LIMIT_TOKENS`(`10000`) 및 `boundedCallToolResult` 출력 상한 검사를 적용해 초과 시 잘라 붙이지 않고 도구 오류로 변환한다(레인 `p5t-guidance-budget-scope`).
  - **기존 도구 응답 가림 (`legacyredact`, `legacyredact2`)**: 선택 플래그 `EGDESK_LEGACY_TOOL_REDACT`(`임시 이름(승인 전)`, 기본 꺼짐)가 켜지면 `createEgdeskMcpServer`가 엔진 `customActions` 경로의 기존 읽기 도구 응답(`desk_inspect`, `egdesk_canvas_context`, `egdesk_list_cards`, `egdesk_read_card`)에 추가 브리지 조회 없이 응답 내 표시 기준으로 동일한 가림 규칙(`legacyRedactor.redactResult`)을 적용한다. 또한 `EGDESK_SINGLE_TOOL_MCP=off`로 Antigravity가 단일 도구 래퍼 없이 직접 카드 MCP 서버(`createAntigravityCardMcpServer`)를 쓰는 경우에도 `mcpEnabled && isLegacyToolRedactEnabled(env)`이면 `createAntigravityBridgeWiring`이 `createLegacyToolRedactor()`를 `redactToolResult`(`임시 이름(승인 전)`) 훅으로 주입해 `egdesk_list_cards`·`egdesk_read_card` 응답에 `deskStore.current().state`·`getScreenSnapshot()` 기준 동일한 가림 규칙을 적용하며, 출처 읽기가 실패하면 닫힌 쪽(`sourceReadFailed: true`)으로 `host`·`url`·제목을 비운다(레인 `legacyredact2` 및 R5-L4 후속). 꺼짐이면 훅을 전달하지 않아 기존 응답과 바이트 단위로 같다.
- **켜고 끄는 플래그와 기본값**:

| 이름 | 기본값 | 켜는 법 | 임시 이름 |
|---|---|---|---|
| `EGDESK_SINGLE_TOOL_MCP` | 브리지 켜짐(`true`) / 어댑터 단독 꺼짐(`false`) | 기본 켜짐 (`off`/`0`/`false`/`no`/`disabled`로 끔) | `임시 이름(승인 전)` |
| `EGDESK_LEGACY_TOOL_REDACT` | 꺼짐(`false`) | `'on'`/`'1'`/`'true'`/`'yes'`/`'enabled'` | `임시 이름(승인 전)` |
| `EGDESK_ENGINE_ANTIGRAVITY` | 켜짐(`on`) | 기본 켜짐 (`off`/`0`/`false`로 끔) | 기존 식별자 |
| `EGDESK_ENGINE_ANTIGRAVITY_MCP` | 꺼짐(`off`) | `'on'` (또는 턴 온톨로지 읽기 플래그와 함께) | 기존 식별자 |

  - Claude·Codex 출력 상한 기본값: `CLAUDE_MCP_OUTPUT_LIMIT_TOKENS = 10000`.
- **관련 모듈·시험 파일**:
  - 모듈: `helper/egdesk-engine-single-mcp.mjs`, `helper/egdesk-mcp-core.mjs`, `helper/egdesk-claude-limits.mjs`, `helper/antigravity-engine-bridge.mjs`, `helper/antigravity-engine-adapter.mjs`, `helper/antigravity-card-mcp-server.mjs`, `helper/antigravity-acp-translate.mjs`, `helper/claude-engine-adapter.mjs`, `helper/codex-engine-adapter.mjs`, `helper/codex-bridge-server.mjs`.
  - 시험: `helper/egdesk-engine-single-mcp.test.mjs`, `helper/egdesk-mcp-stdio.test.mjs`, `helper/egdesk-mcp-guidance-budget.test.mjs`, `helper/egdesk-mcp-guidance-scope.test.mjs`, `helper/egdesk-mcp-legacy-redact.test.mjs`, `helper/antigravity-card-mcp-legacy-redact.test.mjs`.
- **알려진 한계**:
  - Antigravity 단일 도구 지침 응답은 보드/세션 경계 유지를 위해 `ongoingWork`를 비노출(`ongoingWorkRead: false`)한다.
  - `EGDESK_SINGLE_TOOL_MCP`와 `EGDESK_LEGACY_TOOL_REDACT`는 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에 등록되어 있으며 실제 엔진 점검 컴포지션에서는 재현하지 않는다.
  - 실제 `agy` 바이너리에서의 단일 `egdesk` 도구 `tools/call` 왕복은 단위·스텁 시험으로만 검증되었다.
- **대표님 결정 대기 항목**:
  - `EGDESK_SINGLE_TOOL_MCP`, `EGDESK_LEGACY_TOOL_REDACT`(기본 켜짐 전환 여부 포함), `createAntigravitySingleToolRpcWrapper`, `createClaudeSingleToolMcp`, `createCodexSingleToolController`, `allowSingleToolReadOnlyMcp`, 지침 예산 상수(`임시 이름(승인 전)`) 확정.
