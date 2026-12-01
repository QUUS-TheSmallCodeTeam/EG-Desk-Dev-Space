# EG-Desk UI/UX 철학 (정본 후보)

작성 2026-12-01. 상태: 정본 후보, 사람 확정 전. 저장소에 "UI/UX 철학"을 한 곳에 못 박은 절이 없어서, 흩어진 문장과 사용자 말(12-01), 최신 외부 자료(2025~2026)를 모아 한 문서로 세웠다.
이 문서가 범용 디자인 스킬보다 위다. 스킬은 이 문서의 원칙에 맞는 부분만 입력으로 쓴다(5절).

## (a) 한 줄 정의

EG-Desk는 Agent가 먼저 일하고 흔적을 조용히 남기며, 사람은 결과를 보고 말로 고치는 작업 공간이다. 화면은 내용이 주인공이고, 카드는 공간에 놓인 물체로 읽히며, 사실(연결, 권한, 오류)은 절대 숨기지 않는다.

## (b) 원칙 9개

근거 표기: 내부 문서는 아래 약어와 줄 번호, 사용자 말은 "사용자 12-01", 외부 출처는 날짜와 URL. 외부 출처 중 벤더 주장과 2차 자료는 "(2차)" 또는 "(벤더)"로 표시했다.

내부 약어: V=`ideas/confirmed/EGDESK_PRODUCT_VISION_AND_DEV_TODO.md`, W=`docs/production/` 아래 백서 v8 한글판, G=`apps/firefox-ui-demo/docs/CHAT_DESIGN_GRAMMAR_V1.md`, VD=`apps/firefox-ui-demo/docs/design/VIRTUAL_DESIGN.md`, C=`ideas/confirmed/CONTEXT_AWARE_BROWSER_AUTOMATION.md`, VP=`apps/firefox-ui-demo/docs/VIEWPORT_LAYOUT_INTERACTION_MODEL.md`, MB=`apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md`.

### P1. 대화로 품질을 말하고, 직접 설정하지 않는다
- 화면에서 뜻하는 것: 사용자가 모델, 추론 강도, 소속, 프로젝트, 자료 취향을 칸과 드롭다운으로 고르지 않는다. "더 꼼꼼하게", "이건 저쪽 건이야", "그 자료는 빼" 같은 말 한마디가 설정이다. 빈 값 칸(예: 소속 없음)은 "사용자가 채우라"는 신호라 두지 않는다. 파워유저용 고급 층은 숨겨서 남길 수 있다.
- 근거: 사용자 12-01 ("대화로 퀄리티 피드백, 직접 configure는 안 하는 방향"). V L73 "Desk를 열기 위해 그 조합을 먼저 완성할 필요는 없다". LangChain Agent Builder 메모리(2026-02-22) https://www.langchain.com/blog/how-we-built-agent-builders-memory-system : 대화 한마디가 영속 선호가 된다. Windows 11 Agent in Settings(2025-06-24, 문서 2026-03-17) https://learn.microsoft.com/en-us/windows/configuration/settings/agent : 말하면 찾고, 허락하면 바꾸고, 되돌릴 수 있다. 반례: Raycast는 구성 패널을 유지(파워유저 층), 그래서 숨김 층은 허용.

### P2. Agent가 먼저 하고, 사람은 결과를 보고 말로 고친다
- 화면에서 뜻하는 것: 흐름은 세 단계다. (1) 묻지 않고 기록한다. 되돌릴 수 있고 자주 일어나는 일(배정, 요약, 기억 쓰기, 카드 이동)은 승인창 없이 바로 한다. (2) 찾을 수 있는 조용한 영수증을 남긴다. 팝업이 아니라 카드 아래 접힌 한 줄("방금 기록된 것", "이 답에 쓰인 것")과 한 곳의 활동 기록이다. (3) 틀리면 대화로 고친다. "그 기억은 틀렸어"를 받아 정정 링크를 만든다(원본은 바꾸지 않고 연결). 되돌리기는 항상 가능해야 한다. 확인 칩("넣을까요? 넣기/아니요")과 닫기 칩은 이 흐름의 반대라 줄인다.
- 근거: 사용자 12-01. MB(2026-11-29 제안): 기억 주인은 Agent, 정정은 원본 불변+연결. C L85-86 "보이지 않지만 항상 인식하고, 필요할 때만 나타나는 AI". ontology-bridge L15 "'이 파일을 어디에 넣지?'라는 질문에서 해방". 외부: ChatGPT 기억 요약과 정정 입력(2025-10-15 릴리스노트) https://help.openai.com/en/articles/6825453-chatgpt-release-notes , Claude 기억 https://support.claude.com/en/articles/11817273 , Gemini Memory summary(2026-11-18 Engadget) https://www.engadget.com/2315475/google-gemini-memory-summary-see-what-remembers-about-you/ : 셋 다 저장 때마다 승인을 묻지 않고, 열람 가능한 요약과 대화 정정을 둔다. AIUX "Undo over confirm" https://www.product.inc/aiux/undo-over-confirm : 확인창은 읽지 않고 닫는 습관을 만든다(패턴 문서). Anthropic(2026-05-25) https://www.anthropic.com/engineering/how-we-contain-claude : 권한 프롬프트 약 93% 승인, 승인 피로로 감독이 약해짐(벤더 수치). 주의: "저장 승인 UX가 없다"는 업계 사실이지 안전의 증명이 아니다.

### P3. 이때만 묻는다
- 화면에서 뜻하는 것: 사람을 부르는 형태는 알림(Notify), 질문(Question), 검토(Review) 셋뿐이다. 묻는 경우는 아래 표로 고정하고, 그 밖의 확인은 소음으로 보고 없앤다.

| 상황 | 행동 |
|---|---|
| 읽기, 탐색, 초안, 되돌릴 수 있는 변경 | 묻지 않고 실행, 결과 한 줄과 되돌리기 |
| 정보가 없어 추측하면 틀릴 것 | 질문 1개, 기본안 함께 제시 |
| 외부로 나가는 것(메일, 메시지, 게시, 공유) | 검토: 승인, 직접 수정, 말로 수정 |
| 돈, 주문, 결제 | 항상 승인, "항상 허용" 없음 |
| 되돌릴 수 없는 삭제, 덮어쓰기, 외부 데이터 쓰기 | 대상과 범위를 한 문장으로 적고 승인 |
| 민감 사이트, 로그인 상태 행동 | 사용자가 지켜볼 때만 진행 또는 인계 |
| 비용이 큼(장시간, 고비용 실행) | 사전 1회 고지 후 승인, 한도 안에서는 묻지 않음. 이 행은 1차 출처 없는 추론이며 정책으로 정할 것 |
| 알려야 하지만 권한 없음 | 알림만 |
| 오류, 실패 | 묻지 않고 조용히 재시도. 결과에 영향 줄 때만 알림이나 질문 |

- 근거: LangChain Ambient agents(2025-01-14) https://www.langchain.com/blog/introducing-ambient-agents : Notify, Question, Review 3종. ChatGPT agent(2025-07-17) https://openai.com/index/introducing-chatgpt-agent : 구매와 발송 전 명시 확인. Claude in Chrome(2025-08-25) https://www.anthropic.com/news/claude-for-chrome : 게시, 구매, 개인정보 공유 같은 고위험만 확인. OpenAI GPT Actions `isConsequential` https://developers.openai.com/api/docs/actions/production : 결과적 행동은 항상 확인. 내부: V L291 "쓸 수 없는 계정을 다른 사람의 계정으로 조용히 대체하지 않는다". 같은 승인을 사용자가 반복하면 "앞으로 묻지 말까요?"를 대화 한 줄로 제안한다.

### P4. 사람의 금지는 되돌릴 수 있어도 우선한다
- 화면에서 뜻하는 것: 대화로 "이건 기록하지 마"라고 한 명시 금지는 되돌리기가 가능하든 아니든 모든 자동 흐름보다 먼저 검사한다. 되돌릴 수 있다는 것은 허락이 아니다. 금지는 대화로 말하고 대화로 푼다. 기록 쓰기 전 단계에 금지 규칙이 최우선으로 있어야 하고, 민감 칸은 값 자체를 쓰지 않는다.
- 근거: Apollo(2026-10-14, 2차) "되돌릴 수 있음이 허락을 뜻하진 않는다". Apple HIG Generative AI https://developer.apple.com/design/human-interface-guidelines/generative-ai : 사람이 결정권을 유지하고 원치 않는 변환은 되돌린다. 내부: 절차 저널은 민감 칸 값을 제외(BROWSER_TASK_PROCEDURE_MEMORY). 출처 삭제와 기억 삭제가 따로 놀아 혼란한 사례가 있어(ChatGPT, aiformortals 2026-11-14, 2차), 출처와 기억의 연결을 보여줘야 "그 근거도 지워"가 말로 통한다.

### P5. 내용이 주인공이고 크롬은 물러난다 (단 hover-only 남용 금지)
- 화면에서 뜻하는 것: 제목, 본문, 웹페이지가 가장 크고 선명하다. 모든 컨트롤을 같은 중요도로 늘어놓지 않는다. 쉬는 카드의 크롬은 옅어지고, 중복 컨트롤은 한쪽만 남긴다. 구조는 보이는 게 아니라 느껴져야 한다(테두리와 구분선 수를 줄이고 대비를 낮춘다). 단 크롬을 전부 hover에서만 보이게 하지 않는다. 컨트롤 자리는 고정해 두고 불투명도만 바꾼다. 레이아웃이 움직이면 불안정하다.
- 근거: G L36-37 "quiet 32px secondary strip", G L143 "Do not make every control look equally important.". VP L54 "four quiet rings". Linear(2026-03-12) https://linear.app/now/behind-the-latest-design-refresh : "얻지 않은 주목을 다투지 마라", 구조는 느껴지게. Figma UI3(2024-06-26) https://www.figma.com/blog/behind-our-redesign-ui3 : hover 전용 극단 미니멀은 불안정해 폐기. Dia(2025-06-17) https://browsercompany.substack.com/p/the-strategy-behind-dias-design : 의도가 보일 때만 아이콘, 한 작업에 한 길. IDEO(2025-10-21) https://edges.ideo.com/posts/the-ambient-revolution-why-calm-technology-matters-more-in-the-age-of-ai : calm은 invisible이 아니다.

### P6. 카드는 공간의 물체다 (내용 층 유리 금지, 깊이는 위계에만)
- 화면에서 뜻하는 것: 카드가 표의 칸이 아니라 책상 위 물체로 읽히게 높이, 빛, 재질을 쓴다. 카드 본문(채팅, 메모, 웹페이지, 파일)은 불투명이고 유리와 블러를 쓰지 않는다. 유리 느낌은 작은 컨트롤 층에만 허용한다. 깊이는 장식이 아니라 위계 전달에만 쓴다(포커스, 드래그, 시트가 열릴 때 한 단계 뜸, 평소엔 평면에 가깝게). 글자에는 깊이 효과를 주지 않는다. 카드 뒤에 무엇이 올지 통제할 수 없으므로 반투명 내용 면은 가독성 위험이 크다.
- 근거: VD L11-12 "표의 칸처럼 보인다", VD L23-30 "'공간에 떠 있는 물체'로 읽히게". 사용자 12-01 ("ERP스러운 느낌"이 아닌 virtual 느낌). Apple HIG Materials https://developer.apple.com/design/human-interface-guidelines/materials : 콘텐츠 레이어에 Liquid Glass 금지. HIG Spatial layout https://developer.apple.com/design/human-interface-guidelines/spatial-layout : depth는 위계에, 텍스트엔 depth 금지. NN/g(2025-10-10) https://www.nngroup.com/articles/liquid-glass : 투명은 가독성을 깎는다. Fluent 2 https://fluent2.microsoft.design/material : 반투명은 일시적 면에만.

### P7. 사실은 숨기지 않는다 (연결, 권한, 오류)
- 화면에서 뜻하는 것: 조용하게 만들되 거짓이 되지 않는다. 연결이 안 됐는데 성공처럼 보이거나, 읽지 못한 자료를 완료로 표시하거나, 측정 안 된 값을 0으로 쓰지 않는다. 권한과 대체(다른 계정 등)는 명시한다. 오류는 조용히 재시도하되, 결과에 영향을 주면 말로 알린다. "숨기는 것"과 "물러나는 것"의 구분: 물러나는 것은 시각 볼륨을 낮추는 것이고, 숨기는 것은 정보를 없애는 것이다. 후자는 안 한다.
- 근거: G L43-45 "Visual restraint must not hide facts or imply a successful provider connection.". VP: 미측정은 0이 아니라 "미측정". W L132-133 읽지 못한 자료를 완료로 표시하지 않음. Microsoft Design(2025-04-11) https://microsoft.design/articles/ux-design-for-agents : 투명성, 통제, 일관성이 기반. Figr(2025-10-16, 2차): 무엇이 왜 바뀌었는지 보여야 조용함이 수상하지 않다.

### P8. 같은 화면에서 일하고, 과정은 파고들 때만 연다
- 화면에서 뜻하는 것: Agent는 사용자가 보는 같은 브라우저와 캔버스 상태 위에서 일한다. 대화는 메신저처럼 읽히고, 단계, 활동 기록, 근거 목록은 접힌 한 줄로 두었다가 눌러야 열린다. 실행 중에는 즉시 중단과 인계가 가능하고(대화로 "멈춰"도 통한다), 사전 확인보다 이쪽에 무게를 둔다. 결론은 대화에서 완결되고 비교표와 근거 같은 시각물은 캔버스에 둔다.
- 근거: V L71 "Let AI act on the same visible browser/canvas state the user can inspect". G L62 "The default chat should read like a messenger. Technical process is available, but it is reached by drilling into a run, profile, or diagnostic surface.". V L69-70 대화는 완결, 캔버스는 각 매체 문법. LangChain UX for Agents(2024-08-03) https://blog.langchain.com/ux-for-agents-part-2-ambient/ : 단계는 눌러서 보게. Comet(2025-11-06) https://www.perplexity.ai/hub/blog/comet-assistant-puts-you-in-control : 클릭 위치 표시와 정지 버튼. Miro AI Canvas(2025-10-29) https://miro.com/blog/whats-new-october-2025 : 에이전트 단계가 캔버스에 보임.

### P9. 공간 배치는 이해의 단서이되 사실의 증거가 아니다
- 화면에서 뜻하는 것: 카드 위치, 줌아웃 때의 덩어리는 이해를 돕는 단서다. 줌아웃 타일은 종류 라벨만 반복하지 말고 내용의 윤곽을 보여준다. 단 가까움이 관계라는 뜻은 아니므로 관계는 명시적 연결로 보인다. 카드 자체에 위계가 있어야 한다(터미널 하나만 색 블록으로 튀는 식이 아니라 내용의 중요도로).
- 근거: W L84-86 "이 배치는 장식이 아니라 ... 이해하는 단서", W L93-95 "자료 사이의 거리가 곧 사실 관계가 되는 것은 아니다". V L73 줌아웃하면 쓰던 페이지가 같은 Desk의 카드였음을 발견. 사용자 12-01 화면 관찰(줌아웃 타일이 표의 칸처럼 보임).

## (c) 화면 점검표 (12문항)

1. 사용자가 값을 골라야 하는 드롭다운, 칩, 토글이 새로 생겼나, 빈 값 칸이 보이나? (P1)
2. 품질 불만을 대화 한 줄로 고칠 수 있나? (P1)
3. 되돌릴 수 있는 일에 확인 칩이나 닫기 칩이 있나? 있으면 영수증과 되돌리기로 바꿀 수 있나? (P2)
4. Agent가 기록하거나 바꾼 것을 사람이 나중에 찾을 수 있는 자리가 있나? 팝업만 있진 않나? (P2)
5. 묻는 곳이 P3 표(되돌릴 수 없음, 외부 발송, 결제, 비용, 민감)에 속하나? 그 밖의 질문은 없나? (P3)
6. 사람이 말한 금지가 모든 자동 기록과 자동 실행보다 먼저 검사되나? (P4)
7. 카드 머리와 칩이 내용보다 크거나 같은 중요도로 늘어서 있나? 같은 기능의 중복 컨트롤이 있나? (P5)
8. 크롬을 hover로 숨겼다면 자리는 고정돼 있어 레이아웃이 움직이지 않나? (P5)
9. 내용 층(채팅, 메모, 웹페이지)에 유리, 블러, 반투명이 있나? 글자에 깊이 효과가 있나? (P6)
10. 깊이(그림자, 뜸)가 포커스, 드래그, 시트 같은 위계에만 쓰이나? (P6)
11. 연결 실패, 권한 부족, 측정 안 된 값이 성공이나 0처럼 보이진 않나? (P7)
12. 단계, 근거, 활동 기록이 접힌 한 줄이고, 실행 중 중단과 인계가 즉시 되나? (P8, P9)

## (d) 지금 화면의 위반과 다음 할 일

구분: [A] 색, 굵기, 투명도, 그림자만(상자 크기, 배치 불변) / [B] 구조나 기능 변경(사람이 허용한 라운드에서만). 컨트롤 전수 조사(코드 기준 32개)의 권장은 유지 13, 대화로 옮김 8, 쉴 때 숨김 6, 없앰 5다. 코드 줄 번호는 조사 시점 기준이라 바뀔 수 있다. 일부 컨트롤은 플래그로 꺼져 있을 수 있어 사용 여부는 확인이 필요하다.

| 순 | 위반(원칙) | 다음 할 일 | 구분 |
|---|---|---|---|
| 1 | "이것도 붙일까요?" 체크 목록과 "다음부터 추천하지 않기", 접기, 닫기 노브(P1, P2, P3) | 동의가 필요한 후보만 Agent가 대화로 질문하고 나머지는 자동 첨부+기록. 추천 모드 설정과 노브 3개 제거. Agent 쪽 resolver와 기록이 이미 있어 가장 쉽다 | B |
| 2 | 모든 카드 머리의 "소속 없음" 드롭다운(P1, P5) | 소속이 있을 때만 이름을 흐리게 표시, 변경은 우클릭이나 대화("이 Board로 옮겨줘"). Board 제안 칩은 Agent 질문 한 줄로 합침(자동 편입 금지 결정은 그대로) | B |
| 3 | 채팅 머리 "AI 설정" 칩과 패널, 방 목록 엔진 배지(P1, P5) | 기본값 자동, 바꿀 때만 메뉴. "더 꼼꼼하게"를 말로 받아 올리고 한 줄 기록. 배지는 중복이라 제거 | B |
| 4 | "실행 프로젝트" 줄(P1, P3) | Board 상속으로 정해지면 숨김, 모호할 때만 Agent 질문(실행 권한 범위라 질문 자체는 남김) | B |
| 5 | MemBrain "확인/닫기/되돌리기/공통으로 올리기" 칩(P2) | 닫기 칩 제거, 기록은 영수증+대화 정정으로. 기억 승인이 필요한 경우만 답변 끝 질문. 되돌리기는 유지 | B |
| 6 | 카드 머리 2단과 상시 칩(신호등, 핸들, 소속, 절차, 분할, 더보기, 칩 3개)(P5) | 칩 색 배경 제거와 크기 한 단계 축소는 [A]. 쉬는 카드의 크롬 옅게는 [A]. 자리 고정+hover 때 불투명도는 [B]. 에이전트 정체성 칩 3개는 흐린 텍스트 1개로 통합 | A와 B |
| 7 | 브라우저 카드 주소줄 전체 상시, 웹페이지와 경계 약함(P5, P6) | 포커스 카드만 대비와 그림자를 올리고 나머지는 가라앉힘(A). URL 한 줄만 상시, 나머지는 URL 영역 hover(B) | A와 B |
| 8 | 상단 바 단추 줄과 새로고침 아이콘 중복, 하단 도구, 왼쪽 레일 상시 라벨(P5) | 중복 제거(B). 레일과 도구 막대는 작업 중 불투명도만 낮춤(A, 자리 고정). 알림과 복구 기록은 이벤트 있을 때만 표시 | A와 B |
| 9 | "자료 추천을 불러오지 못했어요 ... 닫기" 안내줄(P3, P7) | 조용히 재시도. 결과에 영향이 있을 때만 Agent가 한 번 질문. 사실 표시 자체는 유지 | B |
| 10 | 계획 승인이 두 번 묻는 구조(P3) | "승인하고 시작" 한 번으로 합치고 문구를 한 줄로 | B |
| 11 | 줌아웃 타일이 종류 라벨과 도메인만 반복, 터미널만 색 블록(P9, P6) | 라벨 반복 줄이기와 터미널 재질을 같은 가족으로 맞추기는 [A]. 내용 미리보기 도입은 [B] | A와 B |
| 12 | 켠 6차의 한계: 그림자와 모서리만 바뀌고 구조가 같아 ERP 인상이 남음(P6) | 칠하기만으로는 한계(VD L25 불변 제약의 결과). 위 [B] 항목 중 사람이 허용하는 것부터 진행 | B |

### 반영 상태 (2026-12-01 기준, 코드 확인)

| 위 표 항목 | 반영 내용 | 상태 | 남은 일 |
|---|---|---|---|
| 5. MemBrain 확인 칩 | 묻지 않고 기록 + 버튼 없는 영수증 한 줄 + 대화로 되돌림(`EGDESK_MEMBRAIN_AUTO`, 커밋 f58a4049). 사람 앱 개인 설정에서 켠다 | 플래그 뒤(기본 꺼짐) | 기본 켬 결정(사람 결정 필요), "공통으로 올리기" 질문 처리 |
| 영수증 남기기(P2 공통 규격) | 답변별 영수증 보관과 조회(커밋 5b63b324, `GET /ontology/transitions/receipts`) | 완료 | 다른 기능의 영수증을 이 규격으로 모으기 |
| 3. AI 설정을 말로 바꾸기 | 대화로 강도(reasoning effort)만 한 단계 조정, 모델은 바꾸지 않음(`EGDESK_CHAT_SETTINGS_BY_TALK`, 커밋 331a558f) | 플래그 뒤(기본 꺼짐) | AI 설정 칩과 패널, 엔진 배지 제거와 기본 켬은 사람 결정 필요 |
| 12. 정본 디자인 | 정본(virtual) 디자인을 기본 켬(커밋 57dd486e). 끄기: 사람 앱 pref를 false로 하거나 `EGDESK_DESIGN_VIRTUAL=off` | 완료(기본 켬, 끌 수 있음) | 칠하기 한계는 그대로, [B] 구조 항목은 사람이 허용한 것부터 |
| 6, 7, 3 일부 7차 디자인 | 쉴 때 설정 컨트롤 숨김, 꼬리표 글자화, 브라우저 카드는 쉴 때 주소만, 쉬는 카드 그림자 한 단계 낮춤(커밋 c22d23d8, 칠하기만) | 완료([A]만) | 자리 고정+hover 불투명도, 칩 통합 등 [B]는 미착수 |

미반영: 1, 2, 4, 8, 9, 10, 11번은 아직 손대지 않았다(4번은 이번 라운드 레인에서 진행 중).

유지할 것(설정이 아니라 위험 방어나 입력): 실행과 작업 승인, 계획 시작 승인, 첨부 버튼과 첨부 내용 확인, 외부 노출 Agent 지정, Board 저장과 닫기, 하단 도구(새 카드, 그리기), 계정과 권한과 키와 초기화 설정.

## (e) 범용 디자인 스킬을 쓰는 법

범용 스킬(anthropic-skills, impeccable, vercel 계열, google-design-md, design-engineering 등)은 랜딩과 SaaS 화면 기준이고 설정, 토큰 선택지를 사용자에게 준다는 전제가 많다. 우리는 무한 캔버스 위 살아 있는 카드이고 사용자가 설정하지 않는다. 그래서 원칙에 맞는 부분만 입력으로 쓴다.

| 쓴다 | 어디에 |
|---|---|
| 토큰 계획과 자기검토("SaaS 카드 키트 기본값처럼 보이나") | P6의 소극성 교정. 같은 라운드, 같은 그림자 금지 |
| 어휘(quieter, polish, critique, audit)로 좁은 대상에 방향 지정 | P5. 카드 하나, 레일 하나 단위 |
| 포커스 표시, transform과 opacity만 애니메이션, `transition: all` 금지, 대비 4.5:1 | 모든 원칙의 바닥선(접근성) |
| 단일 파일에 토큰과 근거를 쓰는 DESIGN.md 형식 | `--egdv-*` 토큰 기록 |

| 버린다 또는 바꾼다 | 이유 |
|---|---|
| 테마, variant, 토큰을 사용자가 고르게 하는 구조 | P1. 설정은 Agent 기본값과 대화 |
| "모션 절제"를 캔버스에도 일괄 적용 | P6. 높이와 빛의 물리감은 우리 요구. 모션은 자주 쓰는 소수 요소에만 |
| 점수표와 slop 탐지를 최종 판정으로 사용 | 판정은 사용자 눈과 대화 피드백이 최종. 점수는 참고(합격선은 사람이 확정) |
| 랜딩식 장식(그라디언트 오브, 글로우, 큰 일러스트 빈 상태, 이모지) | P5. 이번 조사에서도 "visual theatrics" 종료 흐름 |
| 확인 모달, 확인 칩, 온보딩 투어 | P2, P3. 영수증과 되돌리기로 대체 |
| 모든 크롬 hover-only | P5. Figma UI3가 폐기한 방식 |
| 헤드셋 수치(32dp 모서리 등) 이식 | 데스크톱 거리와 다름 |
| 화면 모양으로 Ambient AI를 해결하려는 시도 | Ambient는 Agent 행동 방식이라 시각 스킬 범위 밖 |

사용 순서: 이 문서를 먼저 읽고 점검표(c)로 대상 화면의 위반을 찾은 뒤, 칠하기로 되는 것은 `docs/references/egdesk-virtual-design/SKILL.md` 절차로, 구조 변경은 사람이 허용한 라운드에서만 한다.

## 한계

- 내부 철학 문장 중 일부(Ambient 선언)는 구판 비전 인용이고 v8 백서 본문에는 같은 단어가 없다. P1은 사용자 12-01 말이 주 근거이고 내부 문서 보강은 부분적이다.
- 외부 자료 중 PAIR 가이드북 원문, Atlas 종료 여부, "메모리 업데이트됨" 알림의 효과는 1차 확인을 못 해 근거로 쓰지 않았다. 업계 블로그형 자료는 근거이지 표준이 아니다.
- Material 3 Expressive, Heptabase, Kosmik, tldraw computer 등 일부 공간 도구는 이번에 확인하지 못했다.
