# code-map (가칭)

> 2026-11-29 결정: 백엔드는 러스트로 옮깁니다(owner). 여기 있는 Python 구현은 v0, 즉 기준 구현이자 바이너리가 없을 때의 폴백입니다. 온톨로지 연계와 러스트 이식 계획은 `apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md` §14에 있습니다.
> R4 전환: `hooks/hooks.json`, `.mcp.json`, `.codex-mcp.json`은 POSIX 래퍼 `bin/code-map`을 부릅니다. 래퍼는 `CODE_MAP_BIN` -> 저장소/본 저장소의 `apps/firefox-ui-demo/helper-rust/code-map/target/{release,debug}/code-map` -> PATH의 `egdesk-code-map` 순서로 러스트 바이너리를 먼저 찾고, 없을 때만 `python3 bin/code_map.py`로 폴백합니다. 이미 러스트가 훑은 지도(`symbol_extractor = tree-sitter-1`)는 Python v0가 구조를 덮어쓰지 않도록 보호합니다. `CODE_MAP_BIN=<바이너리>`를 주면 아래 시험이 지정한 바이너리로 돕니다.

git 저장소 하나의 지도를 SQLite에 담습니다. 지도에는 폴더, 파일, 심볼, import, 시험 관계가 있고, 사람과 에이전트가 경로에 남긴 메모가 있습니다. Claude Code와 Codex에는 두 길로 붙습니다.

- **MCP 도구:** 에이전트가 필요할 때 꺼내 씁니다.
- **hook:** 정해진 순간에 맞는 메모를 넣고, 편집 뒤에는 그 파일의 메모를 오래된 것으로 표시합니다. 모델이 도구를 부를지와 상관없이 동작합니다.

저장소에서 러스트 실행 파일을 빌드한 뒤 루트에서 `node --test plugins/code-map/tests/installed-engines-r4.test.mjs`를 실행하면 설치된 Codex와 Claude Code를 점검합니다. 임시 홈과 로컬 시험 모델에서 질문에 붙은 메모를 확인하고, 파일 조회 도구를 쓴 뒤에만 함수 이름이 보이는지 확인합니다. 실행 파일이나 해당 CLI가 없으면 그 시험은 건너뜁니다.

설계 배경은 `apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md` §12와 §13에 있습니다. 이 플러그인은 그 문서의 '세계 쪽 코드 지도' v0입니다.

## 저장

| 무엇 | 어디 | 원본인가 |
|---|---|---|
| 지도 파일 | `$(git rev-parse --git-common-dir)/code-map/map.sqlite` | 예. `CODE_MAP_DB`로 위치를 바꿀 수 있음 |
| 구조(폴더·파일·심볼·import·시험) | 지도 안 | 아니오. git에서 언제든 다시 만듦. 심볼은 최상위 함수·클래스와 클래스 메서드(`file#Class.method`) |
| 메모 | 지도 안 | 예. 다시 만들 수 없는 유일한 데이터 |
| 메모 내보내기 | `code_map.py export --out <파일>` | 아니오. git 이력·검토·백업·기기 이동용 JSONL |

지도는 `.git` 안에 있습니다. 그래서 커밋되지 않고 `git status`에도 나오지 않습니다. 같은 저장소의 작업 폴더(worktree)끼리는 메모를 같이 봅니다.

메모에는 종류와 시간 상태가 있습니다.

- **종류:** `rule`(편집할 때 지킬 것), `decision`(왜 이렇게 됐나), `warning`(함정), `todo`, `note`
- **시간 상태:** `present`, `future`, `alt`, `past`, `vision`. WM 파일 지도의 `t`와 같습니다.

메모가 걸린 곳의 내용이 바뀌면 그 메모는 `stale`이 됩니다. 다시 훑을 때와 편집 직후 hook이 판정합니다.

## 메서드 단위 메모

- **걸 수 있는 곳:** Python·JS/TS 클래스의 메서드에 메모를 갸 수 있습니다. 예: `store.py#Store.add_note`.
- **stale 기준:** 심볼마다 자기 줄 범위의 지문(해시)을 기준으로 합니다.
  - 클래스의 지문은 메서드 본문을 뺀 줄입니다.
  - 그래서 메서드 하나를 고치면 그 메서드의 메모와 파일 전체에 건 메모만 stale이 되고, 같은 파일의 다른 메서드·클래스 메모는 그대로입니다.
- **편집 직전 hook:** 편집이 건드리는 메서드를 찾아 그 메모를 맨 앞에 둡니다.
  - Claude: Edit·MultiEdit의 `old_string`으로 찾습니다.
  - Codex: 패치의 지운 줄로 찾고, 줄을 추가만 하면 문맥 줄로 찾습니다.

## Claude Code

한 세션에만 올려 보기(설정 파일을 건드리지 않음):

```bash
claude --plugin-dir /path/to/EG-Desk-Dev-Space/plugins/code-map
```

계속 쓰려면 이 저장소 루트의 마켓플레이스(`.claude-plugin/marketplace.json`, 이름 `egdesk-dev`)에서 설치합니다.

```text
/plugin marketplace add /path/to/EG-Desk-Dev-Space
/plugin install code-map@egdesk-dev
```

저장소가 공개여서 GitHub 주소만으로도 설치됩니다. 아래 수치는 2026-11-29에 임시 설정 폴더에서 쟰 것입니다.

```bash
# 한 줄 (저장소 전체를 받음: 약 6초, 87MB)
claude plugin install code-map --marketplace QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space

# 필요한 폴더만 받기 (약 3초, 1.1MB)
claude plugin marketplace add QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space --sparse .claude-plugin plugins
claude plugin install code-map@egdesk-dev
```

세션 안에서는 `/plugin install code-map --marketplace QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space`입니다.

플러그인을 켜면 구성 요소가 다음처럼 들어옵니다.

- MCP 서버 `plugin:code-map:code-map`. 도구 이름은 `mcp__plugin_code-map_code-map__map_*`입니다.
- `hooks/hooks.json`의 hook 5개: SessionStart, UserPromptSubmit, PreToolUse·PostToolUse(Write|Edit|MultiEdit|NotebookEdit), Stop(기본 꺼짐)
- 스킬 `code-map`

## Stop 점검(기본 꺼짐)

이번 세션에서 고친 파일의 메모가 stale인 채 대화를 끝내려 하면, 한 번 붙잡아 메모를 정리하게 합니다. 정리는 확인(`confirm=true`)이나 대체(`replaces`)입니다.

- **켜기:** `code_map.py config stop-check on`(저장소별) 또는 환경 변수 `CODE_MAP_STOP_CHECK=1`.
- **한 번만:** 같은 메모는 한 세션에 한 번만 들고, Stop으로 이어진 차례에서는 다시 붙잡지 않습니다.
- **형식:** Claude Code와 Codex 모두 `{"decision": "block", "reason": ...}`로 차례를 이어 갑니다.

## Codex

플러그인으로 설치합니다. Codex는 같은 `.claude-plugin/marketplace.json`을 읽습니다.

```bash
# GitHub에서 필요한 폴더만 (약 2초)
codex plugin marketplace add QUUS-TheSmallCodeTeam/EG-Desk-Dev-Space --sparse .claude-plugin --sparse plugins
# 또는 로컬 checkout
codex plugin marketplace add /path/to/EG-Desk-Dev-Space

codex plugin add code-map@egdesk-dev
```

Codex는 `.codex-plugin/plugin.json`을 보고 `.codex-mcp.json`, `hooks/hooks.json`, `skills/`를 읽습니다.

- **새 hook 신뢰:** Codex는 새 hook을 `/hooks`에서 한 번 검토·신뢰해야 실행합니다.
- **MCP 도구 승인:** MCP 도구를 묻지 않고 쓰려면 `~/.codex/config.toml`에 다음을 더합니다.

```toml
[plugins."code-map@egdesk-dev".mcp_servers.code-map]
default_tools_approval_mode = "approve"
```

Codex에서만 다른 점이 하나 있습니다. 플러그인 MCP 서버가 플러그인 폴더에서 덕니다.

- **원인:** Codex는 MCP 인자의 `${CLAUDE_PLUGIN_ROOT}`를 풀지 않고, MCP 클라이언트가 roots도 주지 않습니다.
- **처리:** 그래서 이 경우 도구의 `cwd`가 필수가 되고, 모델이 세션 작업 폴더를 넘깁니다(2026-11-29 실제 실행으로 확인).

플러그인 없이 설정만 넣어 쓸 수도 있습니다. 아래 명령이 이 checkout의 절대 경로로 된 설정 조각을 출력합니다.

```bash
plugins/code-map/bin/code-map codex-config
```

출력은 두 덩어리입니다.

- `[mcp_servers.code_map]` 항목: `~/.codex/config.toml`이나 신뢰한 저장소의 `.codex/config.toml`에 넣습니다.
- hook: `~/.codex/hooks.json`이나 `<repo>/.codex/hooks.json`에 넣습니다. 편집 hook의 matcher는 `apply_patch|Edit|Write`입니다.

이 명령으로 만든 설정은 MCP와 hook 모두 같은 실행 파일을 가리킵니다. Codex는 새 hook을 `/hooks`에서 한 번 검토하고 신뢰해야 실행합니다.

개발 위키가 파일 메모를 저장할 때도 같은 실행 파일의 `wiki-note`를 씁니다. 메모를 읽은 뒤 다른 사람이 먼저 고쳤으면 저장을 거절합니다. 러스트 실행 파일이 없거나 해당 명령을 지원하지 않는 구버전이면 쓰기 전에 Python을 고릅니다. 한번 쓰기를 시도한 뒤에는 다른 구현으로 재시도하지 않습니다.

## 명령줄

```bash
python3 bin/code_map.py scan                 # 다시 훑기(바뀐 파일만 다시 읽음)
python3 bin/code_map.py status               # 개요
python3 bin/code_map.py search "민감 칸"      # 메모와 경로 찾기
python3 bin/code_map.py node src/a.mjs       # 한 경로의 모든 것
python3 bin/code_map.py note src/a.mjs "규칙" --kind rule --time present
python3 bin/code_map.py export --out notes.jsonl
python3 bin/code_map.py import notes.jsonl   # 같은 id는 updated_at이 더 새 것만 받음
python3 bin/code_map.py import-wm            # .claude/wm/file-map.json 메모 가져오기(예전 평면형·새 트리형 모두)
```

## 지키는 것

- **표준 라이브러리만 씁니다.** Python 3.9 이상이 필요하고 설치할 패키지가 없습니다. macOS 기본 `python3`로 돕니다.
- **hook은 에이전트를 막지 않습니다.** 오류가 나면 아무것도 출력하지 않고 종료 코드 0으로 끝냅니다. 오류는 지도 옆 `hook-errors.log`에 남습니다.
- **편집 hook은 지도를 만들지 않습니다.** 지도가 아직 없으면 SessionStart나 MCP 도구가 처음 훑을 때까지 조용히 지나갑니다.
- **비밀값처럼 보이는 메모는 거부합니다.** API 키, 토큰, 개인 키 형식이 대상입니다. 메모는 4,000자까지입니다.
- **프롬프트 hook은 잡음을 거릅니다.** 낱말 희소도(IDF)로 순위를 매기고, 드문 낱말이 맞거나 낱말이 둘 이상 맞은 메모만 넣습니다. '고쳐줘', '확인해줘' 같은 요청 동사는 검색어에서 빠집니다.
- **hook 맥락은 사실 문장으로 씁니다.** Claude Code 문서는 지시처럼 쓴 hook 문장이 프롬프트 주입 방어에 걸릴 수 있다고 경고합니다.

## 측정(2026-11-29)

| 저장소 | 파일 | 심볼(그중 메서드) | 첫 훑기 | 다시 훑기 | 지도 크기 |
|---|---|---|---|---|---|
| EG-Desk-Dev-Space | 2,686 | 9,832 (1,306) | 2.93초 | 0.33초 | 16.0MB |
| Grammar-ON | 4,972 | 15,648 (1,009) | 4.66초 | 0.64초 | 30.1MB |

다시 훑을 때는 달라진 행만 씁니다. 그래서 여러 번 훑아도 지도 크기가 그대로입니다(h2에서 고침). 전에는 검색 색인에 삭제 표시가 쌓여 훑을 때마다 4~6MB씩 커졌습니다.

hook 한 번은 0.07~0.10초이고, SessionStart는 다시 훑기를 포함해 약 0.85초입니다(EG-Desk 기준).

## 한계(v0)

- 심볼과 import는 정규식으로 찾습니다. 대상은 최상위 선언(JS/TS, Python, Go, Rust, shell), 최상위 클래스의 메서드(Python, JS/TS), 상대 경로 import입니다.
- 줄 범위는 들여쓰기로 추정합니다. 여러 줄 문자열이나 템플릿의 줄이 맨 앞에서 시작하면 범위가 일찍 끊길 수 있습니다.
- 셸 명령으로 바꾼 파일(`sed -i` 등)은 편집 hook에 잡히지 않습니다. 다음 훑기 때 blob이 바뀐 것으로 stale이 됩니다.
- 작업 폴더가 여럿이면 stale 판정은 마지막으로 훑은 작업 폴더의 파일을 기준으로 합니다.
- 파일이 수만 개인 저장소는 첫 훑기가 SessionStart 제한(30초)을 넘길 수 있습니다. 이때는 `scan`을 먼저 한 번 돌려 두면 됩니다.
