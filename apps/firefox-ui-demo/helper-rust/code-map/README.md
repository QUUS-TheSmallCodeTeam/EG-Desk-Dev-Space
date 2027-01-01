# code-map (러스트, 가칭)

`plugins/code-map`(Python v0)의 백엔드를 러스트로 옮긴 것입니다(설계 문서 `apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md` §14.5, 단계 R0).

- 지도 파일은 Python v0와 스키마가 같습니다. 위치도 같은 `<git 공용 폴더>/code-map/map.sqlite`입니다.
- 명령, hook, MCP 도구도 Python v0와 같습니다.
- 사용자 컴퓨터에는 git만 있으면 됩니다. python이나 node는 필요 없습니다.
- 지금 플러그인(`plugins/code-map`)은 R4 POSIX 래퍼(`plugins/code-map/bin/code-map`)를 통해 이 러스트 바이너리를 우선 실행하고, 바이너리가 없을 때만 Python v0로 폴백합니다.

## 빌드

```sh
cd apps/firefox-ui-demo/helper-rust/code-map
cargo build --release      # target/release/code-map (macOS arm64에서 9.09MB)
cargo test --release       # 시험 33개(단위 18, 통합 9, 실행 파일 6: 대부분 Python v0 시험을 옮김)
```

- egdesk-helper와 따로 빌드하는 독립 workspace입니다(core: 라이브러리, cli: 실행 파일).
- 쓰는 크레이트:
  - rusqlite(bundled): SQLite 3.54와 FTS5를 바이너리 안에 넣습니다.
  - tree-sitter: JavaScript·TypeScript·Python·Rust 문법
  - regex, sha1_smol, serde_json, chrono

## 명령

```
code-map [--cwd DIR] [--json] scan | status | db-path | node [PATH] | search QUERY | note PATH TEXT
                              notes PATH | confirm ID | refresh PATH | export | import FILE | import-wm [FILE]
                              repo-id | config stop-check [on|off] | codex-config | mcp | serve --stdio | hook EVENT
```

- `--json`을 붙이지 않으면 Python v0와 같은 글을 출력합니다.
- `serve --stdio`는 표준 MCP 도구(`tools/list`, `tools/call`)와 EG-Desk 내부용 JSON-RPC(`codemap/context`, `codemap/refresh`, `codemap/links`)를 함께 처리합니다(R2).
- `notes`, `confirm`, `refresh`는 새로 생긴 명령이고 JSON을 출력합니다.
- `repo-id`는 개념·코드 연결에 쓸 저장소 id(첫 커밋)를 출력합니다. 얕은 복제에서는 id가 없습니다(설계 §14.7).

## Python v0와 같은지 확인하는 방법

```sh
# Python 시험 17개 중 실행 파일을 부르는 시험(hook, MCP stdio, 병렬 쓰기)이 이 바이너리를 부른다
CODE_MAP_BIN=$PWD/target/release/code-map python3 -m unittest discover -s ../../../../plugins/code-map/tests
```

2026-11-29 결과 요약(자세한 수치는 설계 §14.6 R0 상태):

- **시험:** 17개 모두 통과했습니다. 러스트 바이너리를 39번 불렀습니다.
- **구조:** EG-Desk와 Grammar-ON에서 파일·폴더·import·test 관계가 Python과 같습니다.
- **심볼:** Python보다 많이 찾습니다. Python에만 있는 것은 전부 Python의 오탐이었습니다.
- **출력:**
  - 검색 10개, MCP 응답 26개, export는 Python과 같습니다.
  - hook은 17개 중 16개, CLI는 18개 중 17개가 같습니다.
- **실제 실행:** Claude Code와 Codex에서, hook과 MCP가 이 바이너리를 부르는 플러그인 사본으로 확인했습니다.

## 주의

- **한 지도는 한 구현만 훑는다:** 한 지도를 Python과 러스트가 번갈아 훑지 않게 합니다.
  - 러스트는 지도에 추출기 표시(`symbol_extractor = tree-sitter-1`)를 남깁니다.
  - Python이 쓴 지도를 러스트가 처음 훑으면, 바뀌지 않은 파일의 메모를 새 지문에 다시 고정합니다. 그래서 이 메모는 stale이 되지 않습니다.
  - Python은 이 표시를 모릅니다.
- **미확인:** Windows 빌드는 확인하지 못했습니다.
