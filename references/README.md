# External References & Ideas

참고용 외부 프로젝트 및 아이디어 저장소

## Reference Folders

### `infinite-canvas/`
infinite canvas 구현 시 참고용

### `claude-agent-sdk/`
Claude Agent SDK 및 Claude Code 관련 참고 자료

### `gemini-cli/`
Google Gemini CLI 관련 참고 자료 (Apache 2.0 오픈소스)

### `t3code/`
[T3 Code](https://github.com/pingdotgg/t3code)의 [에이전트 위임과 작업 폴더 분리](https://github.com/pingdotgg/t3code/blob/main/docs/user/subagents.md), [Codex 연결](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-codex.md), [기기 간 원격 접속](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md)을 참고한다.
소스는 [MIT](https://github.com/pingdotgg/t3code/blob/main/LICENSE)이며 이름과 로고에는 [별도 상표 지침](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md)이 적용된다.
[설치 안내](SETUP.md)를 따라 로컬에 얕은 복제본을 두고, EG-Desk에서 검토한 항목은 [채택 지도](../docs/references/reference-adoption-map.md)에서 찾는다.

### `agent-orchestration/anthill/`
[Anthill](https://github.com/project820/anthill)은 음성으로 그린 보드의 연결 순서에 따라 Codex, Claude Code, Grok에 작업을 맡기는 로컬 화이트보드다. [한국어 안내서 1.9.0](https://github.com/project820/anthill/blob/a539b64c30b58f58a72208a0ffd722bbec2feac4/docs/i18n/ko.md)에서 다음 동작을 참고한다.

- [대화와 보드](https://github.com/project820/anthill/blob/a539b64c30b58f58a72208a0ffd722bbec2feac4/docs/i18n/ko.md#L149-L155)에서 질문 당시의 대상과 판본을 고정한다. 선택이 바뀐 뒤에도 원래 질문 대상으로 돌아갈 수 있다.
- [실행과 승인](https://github.com/project820/anthill/blob/a539b64c30b58f58a72208a0ffd722bbec2feac4/docs/i18n/ko.md#L40-L46)에서 실행선이 정한 순서와 사람이 결정할 지점을 구분한다.
- [다른 보드 참조와 작업 지도](https://github.com/project820/anthill/blob/a539b64c30b58f58a72208a0ffd722bbec2feac4/docs/i18n/ko.md#L360-L381)에서 원본 위치와 판본을 보존하고 대화, 하위 작업, 사람이 남긴 결정의 관계를 표시한다.

문서로 확인한 동작이다. 소스는 [PolyForm Strict 1.0.0](https://github.com/project820/anthill/blob/a539b64c30b58f58a72208a0ffd722bbec2feac4/LICENSE.md)이며 비상업적 용도로 제한된다. EG-Desk에는 출처와 관찰 항목만 기록한다.

### `design-skills/`
디자인 스킬 모음(impeccable, anthropic-skills, ui-skills, vercel-agent-skills, vercel-web-interface-guidelines, google-design-md, awesome-design-md, design-engineering, ui-ux-pro-max-skill). 얕은 복제본이며 요약, 라이선스, 추천도는 `docs/references/design-skills.md`.
EG-Desk 디자인 레인은 `docs/references/egdesk-virtual-design/SKILL.md`를 먼저 읽고, 끔/켬 촬영 후 visual-verdict 형식으로 판정한다.
setup.sh는 등록부에 없는 이름을 경고 후 건너뛴다. 등록부 줄은 `docs/references/design-skills-registry.tsv`를 사람이 `~/.claude/eg-library.tsv`에 붙여 넣는다.
