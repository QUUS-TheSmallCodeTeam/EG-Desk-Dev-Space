# 디자인 스킬 색인과 디자인 레인 운영법

**먼저 `apps/firefox-ui-demo/docs/design/EGDESK_UIUX_PHILOSOPHY.md`(EG-Desk UI/UX 철학)를 읽는다.** 아래 스킬들은 랜딩과 SaaS 화면 기준이고 설정을 사용자에게 주는 전제가 많아, 우리 철학(사용자는 대화로 품질을 말하고 직접 설정하지 않는다, Agent가 먼저 하고 영수증과 대화 정정, 내용 층 유리 금지)과 다르다. 그러므로 스킬은 철학에 맞는 부분만 입력으로 쓰고, 어떤 부분을 쓰고 버리는지는 철학 문서 5절에 있다. 아래 표는 2026-12-01 웹조사의 핵심 출처다.

| 출처 | 날짜 | URL | 우리에게 주는 것 |
|---|---|---|---|
| Apple HIG Materials | 날짜 미표기 | https://developer.apple.com/design/human-interface-guidelines/materials | 콘텐츠 레이어에 Liquid Glass 금지, 컨트롤 층에만 |
| NN/g, Liquid Glass | 2025-10-10 | https://www.nngroup.com/articles/liquid-glass | 투명은 가독성을 깎음. 카드 본문은 불투명 |
| Linear, A calmer interface | 2026-03-12 | https://linear.app/now/behind-the-latest-design-refresh | 구조는 느껴지게, 크롬이 주목을 다투지 않게 |
| Figma, UI3 재설계 | 2024-06-26 | https://www.figma.com/blog/behind-our-redesign-ui3 | hover 전용 UI는 불안정해 폐기. 자리 고정 |
| The Browser Company, Dia 디자인 전략 | 2025-06-17 | https://browsercompany.substack.com/p/the-strategy-behind-dias-design | 의도가 보일 때만 노출, 한 작업에 한 길 |
| LangChain, Ambient agents | 2025-01-14 | https://www.langchain.com/blog/introducing-ambient-agents | 알림, 질문, 검토 3종만 사람을 부름 |
| LangChain, Agent Builder 메모리 | 2026-02-22 | https://www.langchain.com/blog/how-we-built-agent-builders-memory-system | 대화 한마디가 설정이 됨 |
| Microsoft, Agent in Settings | 2025-06-24 (문서 2026-03-17) | https://learn.microsoft.com/en-us/windows/configuration/settings/agent | 말하면 제안, 허락 후 변경, 되돌리기 |
| Anthropic, How we contain Claude | 2026-05-25 | https://www.anthropic.com/engineering/how-we-contain-claude | 승인 피로(권한 프롬프트 약 93% 승인, 벤더 수치) |
| ChatGPT agent, Claude in Chrome | 2025-07-17, 2025-08-25 | https://openai.com/index/introducing-chatgpt-agent , https://www.anthropic.com/news/claude-for-chrome | 구매, 발송, 게시 같은 결과적 행동에만 확인 |

한계: 업계 블로그형 2차 자료는 근거이지 표준이 아니고, 벤더 수치는 자체 연구다. 전체 정리와 한계는 철학 문서 본문에 있다.

조사 시점: 2026-12-01. 별, 갱신일, 라이선스는 GitHub API와 README 기준이며 "미확인"은 직접 열어보지 못한 부분이다.
복제본은 `references/design-skills/<이름>`에 있다(Main이 얕게 복제). 이 문서는 요약과 링크만 담고 원문은 옮기지 않는다.

## 1. 왜 필요한가 (이번 라운드 디자인이 소극적이었던 원인)
1. 칠하기만 허용: 상자 크기, 배치, 누르는 영역이 불변이라 색과 그림자만 바꿀 수 있었다. 그 안에서 쓸 수 있는 수단(그림자 2겹, 높이 단계, 모서리 체계, 안쪽 하이라이트)을 정리해 준 문서가 없었다.
2. 사진 중개 피드백: 화면을 직접 보지 않고 사진을 말로 옮긴 평가가 돌아와, 수정이 "더 과감하게" 같은 막연한 방향에 머물렀다.
3. 기준 없음: 합격선과 점검표가 없어서 레인이 어디까지 해야 끝인지 알 수 없었고, 안전한 쪽(옅은 변화)으로 수렴했다.

대응: 외부 스킬에서 어휘와 점검 방식을 가져오고, 공간 UI 기준을 EG-Desk 제약에 맞춰 규칙화하고(`docs/references/egdesk-virtual-design/SKILL.md`), 끔/켬 촬영 판정 루프와 수치 합격선을 둔다.

## 2. 스킬 목록
라이선스 칸의 "스킬별"은 폴더 안 LICENSE 확인이 필요하다는 뜻이다. 복사 재배포 전에는 반드시 해당 폴더의 LICENSE를 연다.

### 추천 상
| 이름 | 출처 | 라이선스 | 무엇 | EG-Desk에 쓸 점, 주의 | 로컬 경로 |
|---|---|---|---|---|---|
| anthropic-skills | https://github.com/anthropics/skills | 스킬 폴더 LICENSE.txt에 Apache-2.0 확인(루트는 표기 없음) | frontend-design 현행판(토큰 계획, 자기검토, "SaaS 카드 키트" 기본값 경계) 외 theme-factory 등 | 쓸 점: 소극성 교정, 같은 라운드와 같은 그림자 금지. 주의: 랜딩 중심 서술, "모션 절제"가 캔버스 물리감과 충돌 가능, 발췌 번안 권장 | references/design-skills/anthropic-skills |
| impeccable | https://github.com/pbakaus/impeccable | Apache-2.0 | bolder/quieter/polish 같은 24개 명령, critique와 audit 분리, 62개 slop 탐지 규칙 | 쓸 점: 카드 하나, 레일 하나처럼 좁은 대상에 어휘로 방향 지정. 주의: 기존 UI 개선에 강하고 dev server 전제 live 모드는 Firefox 캔버스에 맞지 않을 수 있음, 일부 규칙이 카드 중심 UI와 충돌, 권한 우회 실행 옵션은 켜지 말 것 | references/design-skills/impeccable |
| vercel-agent-skills | https://github.com/vercel-labs/agent-skills | 루트 표기 미확인, react-view-transitions는 MIT | web-design-guidelines(검수 규칙표), react-view-transitions(연속성 모션) | 쓸 점: CSS 덮어쓴 뒤 검수 게이트, 모션 안전선. 주의: 규칙 라이선스 미확인이라 재서술만, React 전제 | references/design-skills/vercel-agent-skills |
| vercel-web-interface-guidelines | https://github.com/vercel-labs/web-interface-guidelines | 미확인 | 위 규칙의 원본(포커스, 애니메이션, 타이포, 접근성) | 쓸 점: transform/opacity만, transition: all 금지, focus-visible. 주의: 미적 방향은 안 가르침, 생성 스킬과 짝으로 | references/design-skills/vercel-web-interface-guidelines |
| google-design-md | https://github.com/google-labs-code/design.md | Apache-2.0 | 토큰(YAML)과 근거 산문을 한 파일로 쓰는 DESIGN.md 명세와 검증 도구 | 쓸 점: `--egdv-*` 토큰과 근거를 한 형식으로 고정. 주의: 기준 내용은 우리가 써야 함, 스펙은 draft | references/design-skills/google-design-md |

### 추천 중
| 이름 | 출처 | 라이선스 | 무엇 | 쓸 점, 주의 | 로컬 경로 |
|---|---|---|---|---|---|
| ui-skills | https://github.com/ibelick/ui-skills | MIT | baseline-ui, 모션 성능, 접근성, DESIGN.md 생성 스킬 레지스트리, CLI/MCP | 쓸 점: 모션과 baseline을 CSS 점검표로. 주의: 본문 대부분 미검증, Tailwind/React 전제 가능 | references/design-skills/ui-skills |
| design-engineering | https://github.com/AgentsORG/design-engineering | MIT | 이징, 모션, "왜 평평하고 미완성처럼 보이나" 진단 단일 스킬 | 쓸 점: 소극성 진단. 주의: 별 48, 본문 미검증, 범위 넓어 컨텍스트 무거움 | references/design-skills/design-engineering |
| awesome-design-md | https://github.com/VoltAgent/awesome-design-md | MIT | 유명 서비스 84종의 DESIGN.md 분석 모음 | 쓸 점: 깊이와 재질이 산 사례를 "이런 느낌" 레퍼런스로. 주의: 브랜드 모방 위험, 개발자 사이트 위주, 서드파티 추정 | references/design-skills/awesome-design-md |
| ui-ux-pro-max-skill | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | MIT | 스타일 80종과 추론 규칙 194개 검색, 디자인 시스템 추천 | 쓸 점: 재질 어휘 사전(글라스, 클레이, 소프트). 주의: 카탈로그식이라 템플릿화 위험, 랜딩과 SaaS 전제, Python 도구, 큼 | references/design-skills/ui-ux-pro-max-skill |

### 추천 하 (복제 대상 아님, 필요 시 참고)
- taste-skill(랜딩 사이트용), ux-ui-agent-skills(범위 과대), AntiSlopUI, no-slop-design, ui-ux-kit(소규모), design-system-skills(Tailwind 전제), superdesign(도구, 라이선스 불명확).
- 같은 계열의 공식 다른 스킬: canvas-design, algorithmic-art, brand-guidelines, web-artifacts-builder(전부 출력이 정적 포스터나 번들이라 부적합), figma 계열(Figma 시안이 없음), openai/skills(전용 CSS 디자인 스킬 없음), google stitch-skills(Stitch MCP 전제).
- 이 중 등록부에 올릴 줄은 `docs/references/design-skills-registry.tsv`에 모두 있다.

### 로컬에 이미 있는 구판
- `references/claude-code/plugins/frontend-design`: 구판. 라이선스가 "All rights reserved" 계열이라 재배포 부적합, 참조만. 현행판(anthropic-skills)이 대체한다. 구판의 노이즈, 그레인, 겹친 투명 같은 재질 어휘는 쓸 만하지만 장식 과장 위험이 있다.

## 3. 이미 가진 것과 쓰는 법
| 경로 | 쓸 부분 | 주의 |
|---|---|---|
| references/gstack/design-review/SKILL.md (MIT) | 점검표 약 618~740줄(10범주 약 80항목), 점수 793줄~, 비평 형식 833줄~, Hard Rules 859줄~ | 앞부분의 업그레이드 확인, 텔레메트리, 질문 도구, 커밋은 읽지도 실행하지도 말 것. `/design-review`로 직접 호출 금지. 줄 번호는 조사 시점 기준 |
| references/gstack/plan-design-review | 구현 전 차원별 0~10점과 "10점이 되려면" | 같은 주의 |
| references/gstack/design-consultation | 토큰 체계 설계 틀 | 이미 `--egdv-*` 토큰이 있어 참고용 |
| references/omc-scan/skills/visual-verdict/SKILL.md (77줄) | 기준과 결과 이미지를 JSON {score 0-100, verdict pass/revise/fail, differences, suggestions}로 판정, 90점 미만이면 재수정 | 가장 가벼움. 끔/켬 쌍에 그대로 적용 |
| references/ecc-scan/skills/design-system | 흩어진 CSS 값 감사(모서리 5~12px 혼재 같은 진단) | |
| references/ecc-scan/skills/liquid-glass-design | 재질 개념 참고만 | SwiftUI 코드라 CSS에 못 씀 |
| apps/firefox-ui-demo/docs/design/VIRTUAL_DESIGN.md | 방향, 토큰, 불변 조건. 가장 먼저 읽는 기준 | 새 미감 창작 억제 |

## 4. 공간, 가상 UI 기준과 EG-Desk 규칙
### 출처별 핵심 (요약, 링크로 원문 확인)
- visionOS 창 https://developer.apple.com/design/human-interface-guidelines/windows : 창은 유리 배경에 틀을 두르고, 불투명으로 바꾸면 무겁고 답답해진다. 비활성 창은 vibrancy를 꺼 멀어 보이게 한다.
- visionOS Ornament https://developer.apple.com/design/human-interface-guidelines/ornaments : 컨트롤 묶음이 창 가장자리 밖에서 약간 앞에 떠 있고 창과 함께 움직인다. 같은 가장자리 툴바와 겹치지 않고 추가는 하나.
- Materials https://developer.apple.com/design/human-interface-guidelines/materials : Liquid Glass는 컨트롤과 내비게이션의 기능 층에만, 내용 층에는 쓰지 말고 절제한다.
- Material 3 높이 https://m3.material.io/styles/elevation/applying-elevation : 0~+5 단계, 안정 0~+3, +4와 +5는 hover나 drag 같은 상호작용 전용. 소수 단계가 의도.
- Fluent 2 높이 https://fluent2.microsoft.design/elevation : 날카로운 key와 부드러운 ambient 두 겹, 광원 방향 일관. 재질은 용도별 소수 https://fluent2.microsoft.design/material
- 무한 캔버스: Muse는 카드를 보드 위 물리 오브젝트로 다룬다 https://www.inkandswitch.com/muse . 이 외 Heptabase, tldraw, FigJam은 공식 카드 크롬 수치가 없어 규칙 근거에서 제외했다. Miro, Kinopio는 기준 문서를 찾지 못했다(미확인).
- M3 shape 페이지는 본문을 읽지 못해 근거로 쓰지 않았다.

### EG-Desk 규칙 14개
[A] = 상자 크기 불변 CSS로 가능, [B] = 레이아웃 변경 필요(사람 허용 필요). 수치는 출처의 값이 아니라 우리가 정한 시작값이다.
| # | 구분 | 규칙 |
|---|---|---|
| 1 | A | 재질 3단: 바닥 불투명 따뜻한 톤 / 카드 몸체 불투명 / 떠 있는 크롬 반투명 흰색 80~90% + 안쪽 1px 하이라이트. blur에 의존하지 않음 |
| 2 | A | 그림자 2겹(key + ambient), 광원은 위 한 곳, 다크는 불투명도 약 2배 |
| 3 | A | 높이 4단(휴지 8/4, 선택 16/8, 드래그 28~32/14 + scale 1.01~1.02, 팝오버 16), 전환 120~180ms, 휴지에서도 1단계 보임 |
| 4 | A | 모서리 3종: 카드 16~20, 알약 999, 내부 칩 10~12. 웹뷰도 같은 모서리로 클립 |
| 5 | A | 테두리 대신 윗변 흰 하이라이트와 아랫변 어두운 헤어라인, 회색 단색 border 제거 |
| 6 | B | 창 컨트롤을 카드 밖 가운데 떠 있는 알약으로. 크기 불변 대안은 얹힌 반투명 띠 |
| 7 | B | 머리줄을 내용 위 오버레이 띠로(쉴 때 opacity 0~.35) |
| 8 | A | 비활성 카드는 그림자 1단계 낮추고 채도, 대비 5~10% 낮춤 |
| 9 | A | 톤 알약: 한 단계 짙은 톤 채움, 테두리 없음, 높이 22~24 |
| 10 | B | 레일과 도구 막대를 캔버스에서 8~12px 띄운 섬으로, 같은 가장자리 중복 금지 |
| 11 | A | 크롬은 쉴 때 옅게(.55~.7), 포인터가 80~120px 안이면 밝아짐 |
| 12 | A | 내용 층(채팅 버블, 메모 본문)에는 유리 금지 |
| 13 | A | 바닥 옅은 질감과 카드 아래 접촉 그림자 |
| 14 | A | 종류 색은 머리 띠 틴트와 알약에만, 아이콘 한 가족 |
추가 제약: 근접과 포인터 반응은 reduced-motion에서 끈다. 4.5:1 대비는 반투명 크롬 위 글자에도 적용한다. Firefox에서는 원격 웹 위 `backdrop-filter`가 먹지 않아 유리는 불투명도, 하이라이트, 그림자로 낸다.

전체 지침은 `docs/references/egdesk-virtual-design/SKILL.md`.

## 5. 디자인 레인 운영법
### 먼저 읽기 순서
1. `apps/firefox-ui-demo/docs/design/VIRTUAL_DESIGN.md` (기준)
2. `docs/references/egdesk-virtual-design/SKILL.md` (규칙과 절차)
3. `references/omc-scan/skills/visual-verdict/SKILL.md` (판정 형식)
4. gstack design-review의 점검표, 점수, 비평 형식, Hard Rules 구간만
5. 필요 시 `references/design-skills/` 아래 스킬과 승인 스타일 기준(`apps/firefox-ui-demo/docs/egdesk-approved-desktop-style.jpg`)

### 판정 루프
1. 촬영: Main의 촬영 스크립트가 같은 장면을 끔/켬 쌍으로 만든다(캔버스 45/87/137% 3배율, 밝게와 어둡게, 강제 색 모드 한 장씩).
2. 판정: 쌍마다 visual-verdict 형식으로 JSON {score, verdict, differences, suggestions}. 끔 대비 켬에서 배치, 크기, 줄 높이, 누르는 영역이 달라지면 즉시 fail.
3. 수정: 90점 미만이면 differences에 따라 CSS를 고쳐 재촬영. 최대 3회, 마감 우선.
4. 고치는 레인과 점수 레인을 분리한다(작성자가 자기 점수를 매기지 않음). 수정자는 CSS 범위만 건드린다.

### 평가 기준표 (제안, 항목당 0~10점, 항목마다 근거 1줄과 "10점이 되려면" 1줄)
1. 높이와 그림자 위계(쉬는 < 호버 < 초점)
2. 빛과 하이라이트 일관성
3. 재질 구분(카드 = 종이, 크롬 = 유리, 입력 = 파인 홈)
4. 텍스트 가독성과 대비(카드 겹침, 45% 배율 포함)
5. 초점 표시 명확성
6. 모서리와 간격 토큰 일관성(`--egdv-*` 밖 리터럴 0개)
7. 움직임(150~190ms, 감속 곡선 하나)
8. 접근성(키보드 포커스, 강제 색, 누르는 영역 불변)
9. AI slop 점검(무난한 그라디언트, 과한 blur, 동일 라운드와 동일 그림자 일색 등)
10. 끔 대비 회귀 없음

합격선(제안, 사람이 확정): 평균 8 이상, 그리고 4, 8, 10번은 각각 8 이상. 이 숫자는 임의 제안이다. visual-verdict의 90점 재수정 기준과는 별개로 병행한다.

## 6. 다음 라운드 제안
- 칠하기 전용 제약에서는 규칙 [A]까지만 가능하고, 이번 라운드 소극성의 큰 원인이 레이아웃 고정이다.
- [B] 규칙(6 창 컨트롤을 떠 있는 알약으로, 7 머리줄을 얹힌 띠로, 10 레일과 도구 막대를 띄운 섬으로)을 허용할지는 사람이 정할 일이다. 허용하면 불변 조건 검사를 "누르는 영역 불변"에서 "의도한 이동만 허용"으로 바꿔야 하고, 판정 항목 10도 함께 고쳐야 한다.
- 허용하지 않는다면 [A]만으로 크기 불변 대안(얹힌 반투명 띠)까지 시도하고, 합격선 미달 항목을 보고한다.
- 선택 사항: DESIGN.md(google-design-md 형식)로 토큰과 근거를 고정하고 impeccable의 어휘를 레인 프롬프트에 붙인다.

## 등록부
`docs/references/design-skills-registry.tsv`는 사람이 `~/.claude/eg-library.tsv`에 붙여 넣을 줄이다. 에이전트는 `~/.claude`를 바꾸지 않는다.
