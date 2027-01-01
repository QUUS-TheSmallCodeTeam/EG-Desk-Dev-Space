# EG-Desk Firefox Shell (`apps/firefox-ui-demo`)

> **Platform Architecture**: EG-Desk runs natively on **Firefox Shell** via `autoconfig` + `userChrome.js` runtime injection, preserving full Gecko browser capabilities (popup, IME, DevTools, WebRTC, file dialogs, extensions, profiles) inside a unified 2D Spatial Canvas, Dual Chat Side Space, Obsidian-style Visual Ontology Graph + Live Agent Wiki, Semantic Metaphor Zoom, Privacy-First Keycast HUD, and single-tool `egdesk` external agent MCP bridge (17 actions: 7 `desk_*` + 2 `card` + 8 legacy `brief`).
>
> **Full Documentation Index**: See [`docs/README.md`](./docs/README.md) for the structured map of active specs, agent guides, runtime contracts, and historical archives.

---

## 1. Shipped Architecture Pillars

### Ontology Reader Across Time (`2026-12-28`)
- **Two planes, one viewpoint**: Each observation time has a virtual plane above a physical plane. Both turn from one shared viewpoint. Other times stand beside it as tilted sheets.
- **One level at a time**: Entering an object opens only its immediate children. `↖ 전체 보기` in the path row returns to the whole scene. When a level is too crowded for the card width, a control such as `+3 1/2` turns to the next group.
- **Several devices side by side**: A workspace record with two or more physical devices (`role: 'host'`) gives each device its own column across both planes. Connectors run down beside a column when its parts take several lines, and evidence and pins carry the device name. Matching, comparison handles and stacking `활성` on `승인` stay off there, and dragging the time slider shows only the name of that time. See the [development wiki reader](./docs/ONTOLOGY_SQLITE_STORAGE.md#development-wiki-reader) for the conditions.
- **Evidence kept apart**: A measured absence (`no`), an unresolved result (`unknown`) and a missing record stay distinct. When sources disagree about the same subject, the evidence data names both sides.
- **Try it offline**: See the [development wiki reader](./docs/ONTOLOGY_SQLITE_STORAGE.md#development-wiki-reader) for export commands and the [capability evidence](./docs/ONTOLOGY_SQLITE_STORAGE.md#capability-evidence) contract.

### Physical-World Spatial Canvas UX
- **1-Gesture Drag-to-Snap (`1동작=1액션`)**: Single physical drag gestures with zero mid-drag modifier combos (`Option`/`ESC`). Dragging a card to the top edge previews and snaps to 1.0x Focus Mode; dragging to the Side-Dock edge pins to Side Space; dragging into the outer 44px margin smoothly edge-pans the viewport.
- **Minimal Icon Spatial Brief Frame**: Group Frame header uses four quiet icon controls (`▶` Spatial Flow Tour, `+` warm Post-it memo card, `↺` grid layout reset, `⤡` collapse to Mode A Shell), with zero ERP text button strips (`[메모]`/`[연결]`/`[이어서 대화]`).
- **Warm Post-it Memos & Bidirectional `○` Edge Ports**: Click `+` to add inline-editable Post-it cards (`내 메모`, `⌘/Ctrl+Enter` save, `Esc` cancel); drag from left or right `○` connector port dots on any spatial node card directly onto live Desk cards to attach `card-ref` arrows.
- **Universal Drag-to-Chat & Centralized Sanitization (`EGDeskTextSanitizer.sys.mjs`)**: Drag any Spatial Brief, Browser, File (with active filename prefill), Memo, or Terminal card directly onto Canvas Chat or Side-Dock Chat for automatic PII/secret/URL/file-path redaction powered by the shared single-source-of-truth `EGDeskTextSanitizer.sys.mjs` module (also shared by `EGDeskBriefSchema.sys.mjs` canvas-context sanitization, `EGDeskBriefSpatialCanvas.sys.mjs` chat prompts, and Side-Dock file label resolution).
- **50/50 Focus Split, File Workspace & KakaoTalk-Style Side Space Stack**: Seamless 1.0x Focus Mode (green traffic light), 50/50 Focus Split with centered Focus Capsule, square desktop iconification (yellow traffic light) with delimiter-safe `<wbr>` Korean title wrapping, File Card live CodeMirror editing with WCAG AAA dirty-state contrast (`작업사본 · 미저장`), and always-1.0x Side Space supporting both tabbed (`tabs`) and vertical multi-pane (`stack`) modes with deduplicated stack headers.

### Flagship Obsidian-Style Visual Ontology Graph
- **Visual-First Default Surface**: Opens directly into an interactive full-height SVG constellation (`EGDeskOntologyMapV2.sys.mjs` + `overlay/resources/surface/EGDeskSurfaceOntology.mjs`) with a single segmented switcher: **`그래프 | 목록 | 기기·사용량 | 기억`** (integrating live Agent Wiki memory under One Job, One Home with Read-Time Live ACL Re-Verification and Ownership-Based Forget).
- **Live Physical & Quota Constellation**: Enriches the graph via `GET /ontology/graph?includeResources=1` with live macOS `vm_stat` machine telemetry nodes and expiring subscription quota nodes, instant side-by-side sync when quotas change in Settings, and `[현황 브리프]` inspection.
- **Entity Frames & Bidirectional Sync**: Promote any subject onto the 2D Canvas via **`캔버스에 묶기`** (`EGDeskEntityFrames.sys.mjs`), bind live Browser/File/Terminal/Memo/Chat cards by drop, zoom smoothly across Macro/Meso/Micro Semantic Zoom with `[펼쳐두기]` Pin-Open and obstacle-aware inter-row gutter SVG Flow Edges, jump from an Entity Frame's `기억` button back to the highlighted active node in Visual Graph, or double-click any Visual Graph subject node to glide directly to its Canvas Concept Frame.
- **1-Click Merge + Undo & WCAG AA Contrast**: Floating node detail cards offer `[캔버스에 묶기]`, 1-click duplicate `[합치기]` with `되돌리기` undo, and `[목록에서 자세히]`, styled to WCAG AA contrast across Light and Dark themes.

### Continuous Resource Utilization (`helper/resource-utilization.mjs`)
- **Real-Corpus Calibrated Self-Regulation**: Continuous calculation across `physicalLoad`, `expiryPressure`, `depletionRisk`, and `backlogValue` without arbitrary mode toggles; verified at **73/73 (100%)** on the real-corpus replay suite (`scripts/replay-resource-utilization.mjs`).
- **macOS `vm_stat` Active Memory & Local `0600` Quotas**: Reads active memory pressure via macOS `vm_stat` (`memBasis: "macos-vm-stat-active"`) and manages user-entered expiring subscription reset schedules (`GET/POST/DELETE /v1/resource-utilization/quotas[/:id]`, persisted with `0600` file permissions and editable in Settings `계정` -> `할당량 초기화 일정`).
- **Zero Paid-Credit Harvest & No Busywork Rule**: Pay-as-you-go API credits (`isPaidCredit: true`, `perishable: false`) are permanently protected from expiry harvesting, and proactive initiative stays `0` whenever real ontology/conversation backlog is empty.

### Live Agent Wiki (`W0-W5`), Semantic Zoom & Privacy-First Keycast HUD
- **Agent llm-wiki & Bounded Office-PC Runtime** ([`docs/AGENT_LLM_WIKI_DESIGN.md`](./docs/AGENT_LLM_WIKI_DESIGN.md)): Per-agent SQLite WAL (`4MB` cap, bounded 16-store LRU pool) wired to `/v1/agent-wiki/*` and `egdesk-event-bus.mjs`, enforcing Read-Time Live ACL re-verification (5-mode URI proxy-decode lattice), Ownership-Based Forget (`personal` 0-byte wipe vs `org` body wipe + minimal audit), 0-byte technical secret blocking, and dry-run surplus sandbox lint. Paired with the Rust `code-map` crate (`helper-rust/code-map/`).
- **Semantic Metaphor Zoom & Flow Edges** ([`docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md)): Macro/Meso/Micro zoom (`macroEnter: 0.55`, `macroExit: 0.58`, `microEnter: 1.15`, `[펼쳐두기]` Pin-Open), persistent `conceptLinks` with inter-row gutter SVG Flow Edges, and bidirectional Visual Graph double-click jump.
- **Privacy-First Input Keycast HUD & POV Chaos Video QA** ([`docs/design/EGDESK_INPUT_KEYCAST_HUD.md`](./docs/design/EGDESK_INPUT_KEYCAST_HUD.md) · [`docs/design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./docs/design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md)): Opt-in edge keycast HUD (`키 입력 표시`, default OFF, 0-echo on passwords/Shadow DOM) and zero-code-context Blind Visual Audits across real Headless Gecko Flows 17-37.

### Single-Tool Unified External Agent MCP Stdio (`helper/egdesk-mcp-stdio.mjs` - Preferred)
- Exposes **one tool** (`egdesk`, input `{ action?, args?, sessionToken? }`) over NDJSON JSON-RPC 2.0 stdio to external agents (**Antigravity**, **Claude Code**, **Codex CLI**).
- First call with `{}` (no `action`) acts as a guidance hook: reads sanitized live bridge context (board, visible cards, selected cards, ongoing work; explicitly stating anything unreadable), loads EG-Desk working rules from existing `SKILL.md` / design docs, returns the 17-action catalog (7 `desk_*` + 2 `card` + 8 legacy `brief`) with `argsSchema`, and issues a `sessionToken`.
- Server-side order enforcement rejects any `action` before the initial guidance call (`GUIDANCE_REQUIRED`) and rejects unknown actions or schema-invalid `args` with the expected schema, delegating valid actions directly to existing Desk (`egdesk-desk-mcp-core.mjs`), read-only Card (`antigravity-card-mcp-server.mjs`), and Brief (`egdesk-brief-mcp-core.mjs`) handlers.
- EG-Desk 채팅 카드의 에이전트(Antigravity·Claude·Codex)는 브리지 기본 설정으로 단일 도구(`egdesk`)를 자동으로 받습니다(`EGDESK_SINGLE_TOOL_MCP=off`로 기존 다중 도구 방식으로 끌 수 있습니다).

### 8-Tool External Agent MCP Stdio (`helper/egdesk-brief-mcp-stdio.mjs`)
- Connects **Antigravity**, **Claude Code**, and other local MCP/CLI agents over loopback HTTP + SSE (`http://127.0.0.1:39218`) using 8 tools:
  - `egdesk_present_brief`, `egdesk_update_brief`, `egdesk_canvas_context`, `egdesk_brief_templates`, `egdesk_brief_list`, `egdesk_brief_get`, `egdesk_brief_dismiss`, `egdesk_resource_utilization`.
- Renders 16 XSS-safe composable visual blocks (strict DOM/SVG APIs, zero `innerHTML`, including Philosophy #6 1st-person `approval-receipt` with `POST /v1/brief/:id/approval` persistence) and 9 built-in templates including `spatial-flow-walkthrough`, synchronized across **Mode B (`spatial-canvas`) <-> Mode A (Side-Dock / single card shell)** with `setTabHidden` Side-Dock auto-dedup (hiding the duplicate brief tab in both `tabs` and `stack` modes while expanded on Canvas, restoring cleanly on `⤡` collapse) and built-in Spatial Flow Tour choreography.
- Architecture direction & sunset roadmap: [`docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) (owner-approved transition from the separate Visual Brief subsystem to unified Desk Canvas Design Tools) and transitional skill [`docs/skills/egdesk-visual-brief/SKILL.md`](./docs/skills/egdesk-visual-brief/SKILL.md).

---

## 2. Directory Structure

```text
apps/firefox-ui-demo/
├── README.md                  # This entry overview
├── docs/                      # Authoritative documentation index (docs/README.md)
│   ├── README.md              # Active docs, design philosophy, and test-pinned guardrails
│   ├── design/                # Canonical IA, Ontology, Briefing Principle, Resource & QA specs
│   └── skills/                # Transitional agent skills (egdesk-visual-brief/SKILL.md)
├── helper/                    # Localhost bridge, MCP stdio server, ontology SQLite/DREAM,
│                              # resource-utilization engine, Visual Brief HTTP/schema/store
├── helper-rust/               # 3 Rust crates (helper-rust, code-map, terminal-worker; 115/115 PASS)
├── overlay/
│   ├── JS/                    # userChrome entrypoints (eg-desk-surface.uc.js, etc.)
│   ├── CSS/                   # Surface styling (eg-desk-surface.uc.css)
│   └── resources/             # Pure ES modules (.sys.mjs / surface/*.mjs):
│                              # EGDeskBriefSpatialCanvas, EGDeskOntologyMapV2,
│                              # surface/EGDeskSurfaceOntology, EGDeskEntityFrames,
│                              # EGDeskSideDock, EGDeskTextSanitizer, EGDeskAgentCameraFollow
└── scripts/                   # Installers, launchers, CLI tools, and node:test suites
```

---

## 3. Operations & Engineering Contracts

> The full-suite counts and the `3fad9fb4` baseline quoted under "Hygiene & Deterministic Testing Gates" record the `2026-12-12` run. They do not certify later commits. Run the suites named there on the commit you are checking.

### Pinned Project Node Runtime (`v24.22.1`)
EG-Desk bridge and test runs use **Node `v24.22.1`** pinned in `.node-version`. Run the bootstrap script once to fetch the official archive, verify SHA-256, and unpack into `apps/firefox-ui-demo/.tmp/node-runtime/` without modifying your global Node installation (requires existing Node 24+ and `tar`):

```bash
cd apps/firefox-ui-demo
node scripts/install-egdesk-node.mjs
```

Supported platforms: macOS/Linux (`x64`, `arm64`) and Windows (`x64`, `arm64`). `scripts/run-codex-bridge.sh` (macOS/Linux) and `scripts/run-egdesk-windows.mjs` (Windows) strictly enforce this pinned runtime and verify `sqlite_version()` WAL-reset safety before starting new processes.

### macOS Enterprise Policy (`DisableAppUpdate=1`)
To prevent disruptive Firefox update popups during Browser-First launch and live QA sessions, `scripts/run-firefox-mcp-target.sh` configures macOS enterprise policy:

```bash
defaults write org.mozilla.firefox DisableAppUpdate -bool TRUE
```

### CSS Freeze Zone & `EVEMESSYCRAFT` Rules
In `apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css`:
- **`L1..L17856` is a strict freeze zone** (0 bytes modified).
- All canonical surface overrides live strictly inside `/* ==== EGD-DESIGN-VIRTUAL-BEGIN ==== */` (`L17857+`) through `/* ==== EGD-DESIGN-VIRTUAL-END ==== */`.
- Rules inside `/* EGD-DESIGN-V9-EVEMESSYCRAFT-BEGIN .. END */` enforce **zero `!important`**, **zero raw hex/rgb/hsl color literals**, and **zero scheme selectors** (`[data-egd-theme]` / `@media (prefers-color-scheme)`); theme adaptation flows exclusively through semantic design tokens.

### Hygiene & Deterministic Testing Gates
- **Hygiene scan**: Every branch/commit must pass the external CI/harness verification script (`hygiene-scan.sh <base-commit>`, maintained outside this repository) as `CLEAN` (zero API keys/tokens, zero private names, zero emails, zero local home directory paths, and zero em-dash characters).
- **Deterministic tests & Rust gates**: Always run `node --test` using the pinned Node `v24.22.1` binary from the repository root with `--test-concurrency=2` and an isolated short `TMPDIR=/private/tmp` (run `git show` subprocess tests at `--test-concurrency=1` to avoid macOS fork contention). Verify all 3 Rust crates (`cargo test`; `terminal-worker` under `RUSTFLAGS="-D warnings"` -> 0 warnings). Certified `2026-12-12` baseline (`3fad9fb4`): `1,077` JS test files (`15,127 PASS / 0 FAIL`), `115/115` Rust PASS, and 3 Headless Gecko endurance/philosophy suites (`bench-office-pc-endurance`, `Flow 27`, `Flow 28` 25-seed 350-step chaos).

---

## 4. Installation & Quick Start

### macOS / Linux
```bash
cd apps/firefox-ui-demo/scripts
sudo ./install.sh       # macOS: /Applications/Firefox.app/Contents/Resources
                        # Linux: /usr/lib/firefox or /opt/firefox
```

### Windows (Administrator cmd)
Prerequisite: Firefox Desktop (Stable 110+ or ESR) installed.
```bash
cd apps/firefox-ui-demo/scripts
install.bat
```

After installation:
1. Launch Firefox.
2. Open `about:support` and click **Clear startup cache...**, then restart Firefox.
3. Verify full browser capabilities remain intact (context menus, file upload dialogs, Korean/English IME, password manager, extensions, DevTools, WebRTC, `about:config`).

### 책상에서 자료 찾고 카드 비교하기

- **대화에 첨부한 자료 찾기**: 대화 상단에 **찾기**가 보이면 **찾기 → 첨부**를 선택하세요. 이 대화 상대와 주고받은 메시지 중 이미 불러온 것만 검색합니다. 검색칸을 비우면 첨부가 있는 메시지가 최신순으로 나옵니다. 자료 이름이나 함께 보낸 말로 찾은 뒤 결과를 누르면 원문으로 이동합니다. 파일 내용과 경로는 검색하지 않습니다.
- **말한 사람과 날짜로 대화 찾기**: **찾기**에서 **내가 쓴 말**이나 **AI 답변**을 고르세요. 둘 다 찾으려면 **전체**를 누르세요. **날짜**에서 하루를 고르거나 **첨부**를 켜서 결과를 더 좁힐 수 있습니다. 검색어가 없거나 **첨부**가 켜져 있으면 이미 불러온 메시지에서만 찾습니다. **첨부**를 끄고 검색어를 입력하면 저장된 대화에서도 같은 조건으로 찾습니다. **날짜 해제**를 눌러도 다른 조건은 그대로 유지됩니다.
- **다운로드 전체 목록 보기**: 브라우저 카드에서 **더보기 → 다운로드… (모든 카드)**를 선택하면 모든 카드가 공유하는 Firefox 다운로드 목록이 열립니다.
- **파일 끌어 놓기**: 책상 빈 곳에는 파일 카드에 연결한 폴더나 보드의 프로젝트 폴더에 있는 일반 파일을 하나씩 놓아 열 수 있습니다. 열린 대화 카드나 오른쪽 대화창에 놓으면 전송 없이 첨부만 됩니다. 웹페이지나 메모 위에 놓은 파일은 뒤에 있는 대화에 첨부되지 않습니다.
- **파일에서 관련 개념 열기**: 기억 지도를 사용할 수 있는 보드에서 연결된 프로젝트 파일을 열고 **파일 정보 → 기억 지도에서 찾기**를 누르세요. 연결된 개념을 고르면 기억 지도에서 해당 개념을 엽니다. **제안**과 **확정됨**은 연결의 확인 상태를, **오래됨**은 코드가 바뀌어 다시 확인할 필요가 있음을 뜻합니다.
- **파일 위치 복사하기**: 파일 카드에서 **파일 정보 → 상대 경로 복사**를 누르면 연결한 폴더를 기준으로 경로가 복사됩니다. 편집기에서 텍스트를 먼저 선택하면 `자료/견적.txt:12`처럼 선택한 첫 줄의 번호도 붙습니다. 검색 결과에서는 파일 옆 **복사**를 누르세요. 파일을 열지 않고 **이름 검색**에서는 상대 경로를, **내용 검색**에서는 상대 경로와 검색어가 나온 줄 번호를 복사할 수 있습니다. 폴더와 **열 수 없음** 항목에는 **복사**가 없습니다.
- **최근 닫은 카드 다시 열기**: 화면 하단의 **다시 열기**에서 카드 이름을 고르세요. 네 장 이상이거나 이름이 겹치면 이름, 카드 종류, 메모·답변 내용으로 검색할 수 있습니다. `↑` `↓`로 고르거나 검색칸에서 `Enter`를 눌러 첫 결과를 여세요.
- **여러 장 다시 열기**: 따로 닫은 카드를 함께 열려면 **다시 열기 → 여러 장 선택**을 누르세요. 원하는 카드를 고른 뒤 **2장 다시 열기**처럼 선택한 장수가 표시된 버튼을 누르세요. 검색어를 바꿔 결과에서 빠진 카드는 선택이 풀립니다. 마지막에 두 장을 함께 닫았다면 **함께 닫은 카드 2개 다시 열기**로 바로 열 수 있습니다. 이 버튼은 검색 중이거나 여러 장을 고르는 동안에는 보이지 않습니다.
- **카드와 메모 오가기**: 견적서 카드에 ‘납기’ 메모를 붙이거나 연결했다면 카드 제목 표시줄을 오른쪽 클릭하고 **메모로 이동 · 납기**를 고르세요. 돌아갈 때는 메모에 표시된 카드 이름을 누르세요. 연결된 카드가 여러 장이면 메모 제목 표시줄을 오른쪽 클릭해 **카드로 이동 · 견적서**를 고르세요.
- **두 장 나란히 보기**: 책상에 펼친 카드 한 장을 선택하고 `Shift`를 누른 채 다른 카드의 제목 표시줄을 클릭하세요. 두 장만 선택한 상태에서 왼쪽에 둘 카드의 제목 표시줄을 오른쪽 클릭해 **두 장 나란히 보기**를 고르세요. 가운데 분할선을 끌거나 분할선에 초점을 두고 `←` `→`를 눌러 왼쪽 카드의 너비를 25~75% 범위에서 조절하세요. 분할선에서 `Enter`를 누르거나 분할선을 더블클릭하면 두 카드의 너비가 같아집니다. `Esc`를 한 번 누르면 분할이 풀리고, 한 번 더 누르면 책상으로 돌아갑니다.
- **키보드로 파일 찾기**: 폴더를 연결한 파일 카드에서 **이 폴더에서 찾기**를 열고 **이름 검색** 또는 **내용 검색**을 고르세요. 검색어를 입력하고 `Enter`를 누르세요. `↑` `↓`로 결과를 골라 `Enter`로 엽니다. 파일을 열지 않고 경로를 복사하려면 결과에서 `Tab`을 눌러 **복사**로 이동한 뒤 `Enter`를 누르세요. 목록에서 `Home`과 `End`는 각각 처음과 끝으로 이동합니다. 이름 검색 결과에서 폴더를 열었다면 `←` 또는 `Esc`로 한 단계씩 돌아갑니다. 원래 결과 목록에서 `Esc`를 누르면 검색칸으로 돌아가고, 다시 누르면 검색창이 닫힙니다.

### Uninstall
```bash
# macOS / Linux
cd apps/firefox-ui-demo/scripts && sudo ./uninstall.sh

# Windows (Administrator cmd)
cd apps\firefox-ui-demo\scripts && uninstall.bat
```

### External Agent Visual Brief Setup (1 Minute)
```bash
# Claude Code MCP stdio config
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent claude-code

# Antigravity MCP config + SKILL.md
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent antigravity --skill
```

---

## 5. Key References

- [`docs/README.md`](./docs/README.md) - Complete Firefox Shell documentation index
- [`../../ideas/confirmed/FIREFOX_SHELL_STRATEGY.md`](../../ideas/confirmed/FIREFOX_SHELL_STRATEGY.md) - Platform strategy
- [`../../ideas/confirmed/FIREFOX_SHELL_ROADMAP.md`](../../ideas/confirmed/FIREFOX_SHELL_ROADMAP.md) - Delivery roadmap
- [MrOtherGuy/fx-autoconfig](https://github.com/MrOtherGuy/fx-autoconfig) - Runtime chrome JS/CSS loader
- [Mozilla Support - AutoConfig](https://support.mozilla.org/en-US/kb/customizing-firefox-using-autoconfig) - Official Firefox AutoConfig documentation
