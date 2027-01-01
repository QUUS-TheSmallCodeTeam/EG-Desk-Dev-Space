# EG-Desk 상태 표 (V7)와 강조색 쓰임 표 (V6)

작성 2026-12-02. 상태: 읽기 전용 조사와 제안 (승인 대기). 코드는 한 줄도 바꾸지 않았다. 이 문서는 `EGDESK_UIUX_PHILOSOPHY.md`의 빈 곳 V6(강조색 하나가 여러 뜻)과 V7(상태 다섯 단계의 모양이 한 곳에 없음)을 채운다. 철학 문서는 고치지 않았고, 연결은 Main이 한다.

기준 코드: 커밋 23538942의 `overlay/CSS/eg-desk-surface.uc.css`(이하 C). 줄 번호는 모두 그 커밋 기준이다. "정본 겉모습"은 `:root.egd-design-virtual`(기본으로 켜짐)이고, C에서는 11930줄부터 끝까지가 그 구간이다. 11930줄 앞은 겉모습과 상관없이 늘 있는 바탕 규칙이다. 정본 겉모습이 켜져 있으면 바탕 규칙 위에 겉모습 규칙이 얹히므로, 아래 표의 값은 "겉모습이 켜진 화면에서 실제로 이기는 값"으로 적었다.

> 현행 기준 구분 안내: 이 문서는 커밋 `23538942` 기준선 감사 스냅샷(`L11930` 기준)이며, 현행 CSS 동결 범위(`L1..L17856`, `EGD-DESIGN-VIRTUAL-BEGIN`은 `L17857`)와 nameless `:has()` 상한(14)은 `scripts/egdesk-round-m-off-path.test.mjs`와 `scripts/egdesk-r1223-has-cost.test.mjs`가 강제한다.

## 읽는 법: 코드의 말과 철학의 말

철학 P13은 상태를 쉼, 포인터 올림, 키보드 초점, 선택, 진행 중 다섯으로 정한다. 코드에는 이 다섯과 딱 맞는 이름이 없다.

- `:hover` 는 포인터 올림이다. 그런데 `.egd-entity-suggested` (추천 줄이 이 카드를 가리킴)의 점선도 코드 안에서는 `--egdv-state-hover` 라는 이름이라, 이름만 보면 포인터 올림처럼 읽힌다. 실제 포인터와는 다른 뜻이다.
- `.egd-entity-active` 는 "지금 가장 앞에 있는 한 장"이고, `.egd-entity-selected` 는 "여럿을 골랐을 때 그중 하나"다. 철학의 "선택"은 이 둘을 한 단계로 묶어 말한다. 코드에서는 둘이 다른 모양이다(아래 M1).
- 키보드 초점은 카드 자체보다 카드 안의 컨트롤과 머리줄에 걸린다. 카드 자체에 키보드가 있는지는 `:focus-visible` 로 보이는 곳이 한정돼 있다.
- 코드에는 철학의 다섯 단계에 없는 여섯 번째, "방금 바뀜(changed)"이 있다(TALKFX, FXSTRONG, STATESHAPE의 고리). 이 문서는 다섯 단계 표에 넣지 않고 따로 적는다. P10의 표시이고 상태가 아니라 신호이기 때문이다.

## 1. V7: 상태 다섯 단계 표

### 1.1 카드 여섯 종이 함께 쓰는 규칙

Chat, Browser, File, Terminal, Memo, Ontology 카드는 모두 `.egd-canvas-card` 다. 아래 공통 규칙은 이 여섯 종에 똑같이 걸린다. 종류마다 다른 점은 1.2에 따로 적는다.

| 단계 | 정본 겉모습에서 실제로 이기는 규칙 | 값 |
|---|---|---|
| 쉼 | C 11984-11989 `:where(:root.egd-design-virtual) .egd-canvas-card`, C 11990 (Memo 제외, 가장자리) | `box-shadow: var(--egdv-shadow-rest)`, `border-color: var(--egdv-edge)`, 테두리와 그림자 색에 전환 시간 |
| 포인터 | C 12003-12005 `:root.egd-design-virtual .egd-canvas-card:hover:not(.egd-entity-active, .egd-entity-selected, .egd-card-fullscreen)` | `box-shadow: var(--egdv-shadow-hover)` 한 단계 뜸. 쉴 때 숨긴 컨트롤은 같은 `:hover` 로 투명도만 올라온다(C 12836-12862, 13055-13059, 13227 등). 돌아올 때는 짧은 페이드 한 번, 쉬러 갈 때는 80ms 기다린다(REVEAL, C 15348-15370). 위치와 크기는 안 바뀐다 |
| 초점 (키보드) | C 11434 `:is(.egd-card-header, .egd-chat-card-header):focus-visible`, C 13356 `.egd-canvas-card.egd-entity-active:is(:focus-visible, :has(:focus-visible:not(input, textarea, [contenteditable])))` | 머리줄: `outline: var(--egd-focus-outline)` 2px 실선, 간격 2px. 가장 앞 카드: 투명이던 1.5px 외곽선의 색이 `--egd-focus-outline-color`(= `--egd-primary`)로 바뀐다. 카드 안 컨트롤은 각자 `:focus-visible` 에서 같은 토큰을 쓴다(C 1871, 3799, 4084 등) |
| 선택 (여럿 중 하나) | C 15271-15275 `:root.egd-design-virtual .egd-canvas-card.egd-entity-selected:not(.egd-entity-active, .egd-card-fullscreen)`, C 13527 | `border-color` 와 `outline: calc(2px / zoom) solid` 가 `--egdv-state-selected`(= `--egd-card-selection` = `--egd-primary` 그대로), 간격 0. 그림자는 C 13527이 `--egdv-shadow-hover` 로 정한다 |
| 선택 (가장 앞 한 장, active) | C 12010-12019 에 C 13348-13354 가 덮음 | 가장자리 `--egdv-v6-focus-edge`(primary 42%), 외곽선 색은 투명, 그림자 `--egdv-v6-shadow-focus`(1px 고리 42% + 깊은 그림자 둘 + `--egd-card-shadow-active`). "더 높은 대비" 설정에서는 바탕의 3px 실선 고리와 8px 후광(C 1896-1904)이 남는다 |
| 진행 중 | C 15292-15298 `:root.egd-design-virtual .egd-canvas-card:has(> .egd-codex-message-avatar.egd-agent-on[data-egd-agent-on="working"]):not(...)` | `outline: calc(2px / zoom) dashed var(--egdv-state-working)`, 간격 6px, 2.4초 숨쉬기(토큰 C 15256-15257, 키프레임 C 15266-15269, 규칙 C 15292-15301). 이 표시는 Agent 얼굴이 카드에 붙는 Browser와 File에만 나온다. 선택, 앞 카드, 추천 줄이 가리키는 카드, 바뀜 고리 중에 있으면 그 카드 자기 표시가 먼저다 |

### 1.2 종류마다 다른 점

"공통"은 1.1의 규칙이 그대로 이긴다는 뜻이다. "없음"은 따로 정한 모양이 없다는 뜻이다.

| 대상 | 쉼 | 포인터 | 초점 | 선택 | 진행 중 |
|---|---|---|---|---|---|
| Chat 카드 | 공통. 머리줄은 `--egd-chat-paper` (C 9462-9466, 12047-12050) | 공통. 행동 단추와 엔진 칩이 투명도로 돌아옴(C 12855-12862) | 공통 머리줄 고리. 입력줄은 `.egd-codex-input-row:focus-within` 가 `border-color: var(--egd-primary)` 와 2px primary 고리(C 9625). 앞 카드에서는 그 고리를 뺌(C 13364-13366) | 공통. 앞 카드 머리줄만 `linear-gradient(180deg, var(--egdv-header-tint), var(--egd-chat-paper))` (C 12052-12054) | 카드 가장자리 표시 없음. 안쪽에서 입력 점 셋(`.egd-codex-typing-dots`, C 7576-7584, 색 `--egd-on-surface-variant`)과, 복원 중 줄 아래 2px primary 빛줄기(C 14788-14800, 동작 줄이기에서는 없음) |
| Browser 카드 | 공통. 주소줄과 이동 단추는 쉴 때 옅음(C 12836-12852) | 공통 + 주소줄, 이동 단추 투명도 | 공통. 주소칸은 `.egd-card-omnibox:focus-within` 가 `border-color: var(--egd-primary)` (C 2549) | 공통(바탕 C 2600-2603은 겉모습 규칙에 가려짐). 앞 카드 머리줄 `header-tint` 7% 그라데이션(C 12044-12046) | 셋이 따로 있다. (a) 바탕 `[data-egd-task-working]` 가 `outline: 2px solid var(--egd-primary); outline-offset: 2px` (C 546), (b) Agent 얼굴이 붙으면 점선 숨쉬기(C 15292), (c) 불러오는 중 `.egd-browser-loading .egd-card-progress::before` 가 2px primary 72% 줄기(C 2771-2778). 겉모습이 켜져도 (a)는 그대로라 점선과 실선이 한 카드에서 겹칠 수 있다(M2) |
| File 카드 | 공통 | 공통 + 머리줄 아이콘과 손잡이가 `:hover` 에서 돌아옴(C 12397-12398) | 공통. 머리줄 아이콘 색은 `--egd-on-surface`(C 12350) | 공통. 앞 카드 머리줄 `--egdv-header-tint`(C 12343) | 공통 점선(Agent가 프로젝트 파일을 바꾸는 실행이 진행 중일 때만) |
| Terminal 카드 | 공통, 몸통은 어두운 판 | 공통 + 머리줄 아이콘, 손잡이 | 공통. 머리줄 아이콘 색은 터미널 글자색(C 12328) | 공통. 앞 카드 머리줄은 primary 8%를 터미널 색에 섞음(C 12321, 12375-12378) | 없음 |
| Memo 카드 | 공통이되 가장자리는 메모 종이 색을 따름(C 11990 은 Memo 제외) | 공통 + 줄 단추 투명도(C 13851) | 공통. 글칸과 답글칸은 `:focus-visible` 에서 `border-color: var(--egd-primary)` 와 3px `--egdv-a2-ring`(primary 24%) (C 13121-13124) | 공통. 앞 카드 머리줄은 primary 7%를 종이색에 섞음(C 12354) | 카드 가장자리 표시 없음. 답을 기다리는 줄 `.egd-memo-ask-pending` 이 글자로 말함(C 13826-13830, 14071-14090) |
| Ontology 창 | 공통 | 공통 + 머리줄 아이콘, 작은 도구 투명도(C 13059). 작은 도구는 `:hover` 에서 primary 섞은 면(C 13145) | 공통. 작은 도구 `:focus-visible` 도 같은 primary 섞은 면 | 공통. 앞 창 머리줄은 primary 4%와 7% 빛(C 12332-12334). 머리줄 아이콘은 primary(C 12339) | 없음 |
| Board 줄 (전환기, `.egd-agenda-switch-row`) | 투명 테두리 1px, 모서리 10px(C 3980-3993) | 테두리 `--egd-outline-variant`, 배경 `--egd-surface-elevated` 58%(C 3996-3999) | `outline: var(--egd-focus-outline)`, 간격 2px(C 4084-4093) | 현재 Board(`-current`): 테두리 primary 18%, 배경 primary 8%, 점 primary(C 4001-4015). 겉모습 규칙은 없음 | 없음 |
| 왼쪽 레일 칩 (`.egd-rail-card-badge`, 크게 보는 카드 이름) | 알약, 테두리 primary 22%, 배경 `--egd-primary-container`, 글자 primary, 11px 650(C 3302-3316, 3350-3356) | 테두리가 `--egd-primary` 로 차오름(C 3368) | `outline: var(--egd-focus-outline)`, 간격 2px(C 3371) | 없음(이 칩은 상태 이름표라 선택이 없다). 누르는 순간만 배경 primary 18%(C 3373) | 없음 |
| 보드 목록의 지금 책상 (`.egd-switcher-desk-record`) | 메뉴를 열면 자동 저장 시각이나 현재 상태가 보인다. 실패는 오류색 글자로 표시한다 | 없음 | [다시 저장]에 공통 초점 고리 | 없음 | 저장 중에는 ‘자동 저장 중…’ |
| 상단 바 저장 실패 (`.egd-rail-record-status`) | 저장됐거나 저장 중이면 보이지 않는다. 실패하면 보드 이름 옆에 ‘자동 저장 실패’를 오류색 글자로, [다시 저장]과 함께 저장될 때까지 보인다 | [다시 저장]에 `--egd-hover` | [다시 저장]에 공통 초점 고리 | 없음 | 다음 저장을 해 보는 동안에도 그대로 남는다 |
| 영수증 링크 줄 (`.egd-codex-receipt-link`, `.egd-ontology-record-link`) | 글자색 상속, 밑줄 없음, 모서리 3px(C 14139-14143) | 밑줄(간격 2px)(C 14144-14148) | 밑줄 + `outline: var(--egd-focus-outline)`, 간격 2px(C 14149-14152) | 없음(링크는 선택되지 않는다). 가리켜진 항목 쪽이 따로 표시를 받는다(`.egd-codex-answer-from-record`, C 14173 은 바뀜 표시) | 없음 |
| 상단 바 Board 이름 (`.egd-rail-switcher`) | 배경 없음. 앞의 점은 바탕에서는 `--egd-primary` + 3px 후광(C 3269-3274, 12510)이지만 FAKELIVE가 겉모습 안에서 `--egd-outline` 색, 후광 없음으로 덮는다(C 15147-15150) | 배경 `--egd-hover`(C 3265) | `outline: var(--egd-focus-outline)`(C 3799) | 없음. 목록이 열려 있으면(`-open`) 배경 `--egd-hover`(C 3266) | 없음. 더러움 배지 `.egd-rail-dirty-badge` 는 사실 글자(C 14043-14049) |

### 1.3 어긋난 곳 (M1~M10)

같은 단계가 종류마다 다르게 보이거나, 한 종류에서 두 단계가 같게 보이는 곳이다.

- **M1. 앞 카드가 고른 카드보다 선이 약하다.** 여럿 중 고른 카드는 `--egd-primary` 100%의 2px 실선 테두리와 외곽선(C 15271-15275)이다. 가장 앞 한 장은 primary 42% 가장자리에 외곽선은 투명이고 그림자만 깊다(C 13348-13354). 철학 P13은 "선택은 초점보다 세다"고 하지만, 한 장만 선택했을 때(앞 카드)가 두 장 이상 고를 때보다 선이 약해 보인다. 또 "선택"이 코드에서는 모양이 다른 두 상태(selected, active)다.
- **M2. 진행 중이 세 가지 모양이다.** Browser 카드에서만 (a) 바탕 실선 2px primary, 간격 2px(C 546), (b) 점선 2px, 간격 6px, 숨쉬기(C 15292), (c) 위쪽 2px 줄기(C 2778)가 따로 있다. (a)는 키보드 초점 고리(2px 실선, 간격 2px, primary)와 모양이 같아서 키보드 초점으로 읽힌다. STATESHAPE의 점선 약속("선택은 실선, 일은 점선")을 (a)가 깬다.
- **M3. 진행 중이 일부 종류에만 있다.** 카드 가장자리 진행 표시는 Browser와 File만 있다. Chat은 안쪽 점, Memo는 글자, Terminal과 Ontology는 없다. 사실이 없으면 표시도 없다는 AGENTON의 원칙은 맞지만, 사람이 보기에는 "일하는 카드"와 "일하지 않는 카드"를 같은 눈으로 구분할 수 없다.
- **M4. 포인터가 세 갈래다.** 카드는 그림자만 한 단계 뜬다(C 12003). 줄과 칩은 중립 배경(`--egd-hover`)이다(C 3265, 3996). 칩과 단추 열여섯 곳은 테두리를 `--egd-primary` 로 올린다(1.5의 목록, C 3368, 9569, 9603, 11110 등). 같은 "가리킴"이 강조색 테두리가 되기도 하고 중립 면이 되기도 한다. 그 위에 `--egdv-state-hover` 라는 이름이 실제 포인터가 아니라 추천 줄의 점선(C 15282-15285)을 뜻한다.
- **M5. 포인터와 열림이 같다.** 상단 바 Board 이름은 포인터가 올 때와 목록이 열려 있을 때 둘 다 `background: var(--egd-hover)`(C 3265-3268)다. 두 단계가 구분되지 않는다. (열림은 선택이 아니라 열린 메뉴라는 사실이므로, 구분하려면 `aria-expanded` 쪽 모양을 따로 정해야 한다.)
- **M6. 선택한 카드의 그림자 높이가 주석과 다르다.** C 12000-12001의 주석은 "여럿 고른 카드는 다른 카드와 같은 높이로 쉰다"고 쓰고 `--egdv-shadow-rest` 를 준다. 그런데 같은 선택자를 C 13527이 `--egdv-shadow-hover` 로 다시 덮어 이기므로, 고른 카드는 늘 포인터 올림 높이다. 포인터 규칙(C 12003)은 선택된 카드를 제외하므로 선택된 카드 위로 포인터가 가도 달라지지 않는다. 쉼과 선택이 그림자로는 구분되고, 선택과 포인터는 그림자가 같다.
- **M7. 머리줄 색조와 아이콘 색이 종류마다 다르다.** 앞 카드 머리줄에 섞이는 primary 양이 Browser와 Chat 7%(C 11956 `header-tint`), File 7%, Terminal 8%, Memo 7%, Ontology 4%이고 빛 7%가 더해진다(C 12321, 12332-12334, 12343, 12354). 머리줄 아이콘 색은 Ontology만 primary(C 12339)이고 Terminal은 터미널 글자색, File과 Memo는 `--egd-on-surface`(C 12328, 12350, 12361)다. 같은 "앞 카드"가 종류별로 다른 색 언어를 쓴다.
- **M8. 쉴 때 이미 강조색인 칩이 있다.** 왼쪽 레일 칩(`.egd-rail-card-badge`)은 쉬는 상태에서 테두리, 배경, 글자가 모두 primary 계열이다(C 3302-3316). Board 줄의 현재 표시(C 4001-4015)도 primary 8% 면과 점이다. 둘 다 사실(지금 이 카드, 현재 Board)을 알리는 표시인데 선택된 카드의 색과 같은 색이라, 선택으로 읽히기 쉽다.
- **M9. 영수증 링크와 다른 링크가 다르다.** 영수증 링크는 글자색을 상속하고 포인터에서만 밑줄이다(C 14139-14148). 안내 줄 안의 링크 `.egd-codex-inline-link` 는 `color: var(--egd-primary)` 로 평소에도 강조색이다(C 7193). 같은 링크 종류가 두 모양이다.
- **M10. 초점 고리는 가장 일치하는 부분이다 (어긋남이 아님, 확인용).** 영수증 링크, Board 줄, 레일 칩, 상단 바 Board 이름, 머리줄, 카드 안 컨트롤은 모두 같은 토큰 `--egd-focus-outline`(C 39-40)을 쓴다. 겉모습 구간에서도 같은 토큰을 읽는다. 예외는 앞 카드의 1.5px 외곽선과 입력칸의 테두리 색 방식(C 9625, 13121)이고, 이것들은 초점 고리가 아니라 "테두리가 강조색이 되는" 방식이라 M4와 같은 계열이다.

### 1.4 철학 점검표 18번에 대한 현재 답

철학 (c)의 18번("포인터로 드러나는 것이 키보드 초점으로도 똑같이 드러나나? 쉼, 포인터, 초점, 선택, 진행 중이 서로 구분되나?")에 대해 이 표가 말해 주는 것은 다음과 같다. 포인터로 드러나는 것이 초점으로도 드러나는지는 9차 블록들(FOCUSALL)이 많이 막았다. 다섯 단계가 서로 구분되는지는 위 M1, M2, M4, M5, M6이 가리키는 곳에서 구분이 흐려진다. 실제 창에서 본 결과가 아니라 코드를 읽은 결과다.

## 2. V6: `--egd-primary` 쓰임 표

### 2.1 센 방법

- 직접 쓰임: `var(--egd-primary)` 가 들어 있는 줄. 줄 수 307, 출현 수 327(한 줄에 둘 이상인 줄이 있음). 철학 문서의 "280곳 안팎"과 다른 값이다. 이 문서는 아래 패턴의 줄 수를 그대로 쓴다.
- 별칭: `--egd-primary` 를 받아 다시 이름을 붙인 토큰. 별칭을 통한 쓰임은 직접 쓰임에 더하지 않고 2.3에 따로 센다.
- "겉모습 안"은 C 11930줄부터, "겉모습 밖"은 그 앞(늘 있는 바탕 규칙)이다. 겉모습 밖의 규칙도 겉모습이 켜져 있으면 여전히 그려진다.
- 갈래는 줄마다 한 번만 센다. 갈래를 정한 순서는 4.2에 적었다. 경계에 있는 줄(예: 눌린 단추 배경)은 규칙의 순서대로 한쪽에 넣었다.

### 2.2 뜻별 갈래 (직접 쓰임, 줄 수)

| 갈래 | 겉모습 안 | 겉모습 밖 | 합계 | 대표 선택자 (줄) |
|---|---|---|---|---|
| 선택 (고른 것, 열린 것, 현재 표시) | 1 | 48 | 49 | `:root { --egd-card-selection }` (122), `.egd-minimap-entity-active` (4544-4546), `.egd-agenda-switch-row-current` (4002-4003), `.egd-settings-btn-selected` (10825), `.egd-dock-btn-active` (4926, 겉모습 안 12132) |
| 키보드 초점 | 3 | 9 | 12 | `--egd-focus-outline-color` (39), `--egd-focus-border` (35), `--egd-card-focus-ring` (87, 2590), `.egd-codex-input-row:focus-within` (9625), `.egd-memo-card ... :focus-visible` (13122) |
| 깜박임, 고리, 맥동 (바뀜 신호, 진행, 후광) | 23 | 15 | 38 | `.egd-talkfx-pulse` (14266), `--egdv-fx-halo`, `--egdv-fx-tint` (14307-14309), `button[data-eg-memory="open"].egd-memfx-gain` (14474), `.egd-flyfx-arrive` (14704), `--egdv-state-working` (15256), `.egd-browser-card[data-egd-task-working]` (546) |
| 포인터 테두리와 가리킴 | 4 | 29 | 33 | `.egd-rail-card-badge:hover` (3368), `.egd-codex-result-chip:hover` (9603), `button.egd-result-card-back:hover` (11151), `.egd-agenda-switch-trash-action:hover` (4242), `--egdv-state-hover` (15258) |
| 배경 톤 (면, 장식) | 10 | 38 | 48 | `--egdv-header-tint` (11956), `--egdv-t-disc` (12668), `--egdv-v6-group-face` (13309), `.egd-canvas-group` 배경 4% (2006), `.egd-minimap-map` 격자 4.5% (4463-4464) |
| 글자와 아이콘 색 | 10 | 66 | 76 | `.egd-codex-inline-link` (7193), `.egd-codex-thread-kind-dm` (5871), `.egd-browser-agent-badge` (2888), `:root.egd-design-virtual ... span.egd-codex-thread-kind-dm` (15009), `--egdv-b-icon-live` (12339) |
| 그 밖 (주요 행동 단추 면과 테두리, 알약 테두리, 가이드선, 점) | 1 | 50 | 51 | `.egd-codex-send` (7554), `.egd-settings-btn-primary` (7771-7772), `.egd-task-approve` (10541), `.egd-snap-guide` (1990), `.egd-edge-dot[data-kind="view"]::before` (1696) |
| 합계 | 52 | 255 | 307 | |

겉모습 안의 52줄 중 대부분(23줄)은 "깜박임, 고리, 맥동"이다. 바탕 규칙에서는 "선택"과 "글자 색"이 가장 많다. 즉 겉모습 밖이 한 색을 선택, 링크 글자, 알약 테두리, 행동 단추 면에 함께 쓰고, 겉모습 안은 그 색을 신호와 후광에 더 쓴다.

### 2.3 별칭으로 새는 쓰임 (줄 수, 겉모습 밖 / 안)

| 별칭 (정의 줄) | 뜻 | 쓰임 줄 수 밖 / 안 |
|---|---|---|
| `--egd-card-selection` (122) | 카드 선택선, 앞 카드 가장자리 | 10 / 6 |
| `--egd-card-active-ring` (124) | 앞 카드 후광 (바탕) | 2 / 0 |
| `--egd-card-hum-ring` (125) | 입력이 막힐 때 후광이 깜박임 | 1 / 0 |
| `--egd-card-active-border` (123) | 정의만 있고 `var()` 로 읽는 곳이 없다 | 0 / 0 |
| `--egd-focus-outline*` (39-40) | 키보드 초점 고리 (`-color`, `-width`, `-offset` 포함) | 147 / 13 |
| `--egd-focus-border` (35) | 초점 때 테두리 색 | 25 / 4 |
| `--egd-card-focus-ring` (87, 2590) | 초점 때 옅은 고리 | 5 / 4 |
| `--egd-chat-accent` (1760) | 채팅 HUD 강조 | 5 / 0 |
| `--egd-primary-strong` (19) | 바뀜 고리 색(FXSTRONG), 주석 강조 | 26 / 3 |
| `--egd-mark-*` (50-52) | 기록 표시 고리와 칠 | 7 / 4 |
| `--egd-type-ink` (3655) | 검색 결과 유형 글자색 | 10 / 0 |
| `--egdv-glow`, `--egdv-glow-soft` (11957-11958) | 앞 카드 후광, 단추 후광(레일 점 고리는 FAKELIVE가 겉모습 안에서 지움) | 0 / 26 |
| `--egdv-fx-*` (14307-14309) | 바뀜 신호 (후광, 사라짐, 이름 칠) | 0 / 33 |
| `--egdv-state-*` (15251-15258) | 상태 다섯 단계 토큰 (선택, 초점, 바뀜, 진행, 가리킴) | 0 / 11 |
| `--egdv-header-tint` (11956) | 앞 카드 머리줄 색조 | 0 / 3 |
| `--egdv-focus-line` (11959) | 앞 카드 얇은 빛줄 | 0 / 1 |

가장 큰 새는 곳은 `--egd-focus-outline*` 이다. 이 토큰은 바르게 한 뜻(키보드 초점)으로만 쓰이는데, 값이 `--egd-primary` 라서 강조색 하나가 선택, 초점, 깜박임, 포인터 테두리, 장식에 함께 쓰이는 구조가 그대로 남는다. 한 뜻으로 쓰는 토큰이 한 색을 공유할 뿐이라는 점은 V6의 문제 정의와 같다.

### 2.4 뜻별로 본 V6의 결론

- 한 색이 다섯 가지 일을 한다: 선택 49, 키보드 초점 12(+별칭 160줄), 신호 38, 포인터 33, 장식 면 48. 나머지(글자 76, 행동 단추 51)는 "누를 수 있음"을 알리는 쓰임이라 P13의 "강조색은 선택과 초점" 규칙과 직접 겹치지는 않지만, 같은 색이라 눈은 구분하지 못한다.
- 겉모습 밖의 포인터 테두리 29줄과 장식 면 38줄이 가장 쉽게 옮길 수 있는 곳이다(제안 3.2).

## 3. 제안 (승인 대기, 아무것도 적용하지 않았다)

### 3.1 모든 종류가 같이 쓸 다섯 단계 모양

Desk 규칙: 깊이는 위계에만 쓴다(포인터 올림은 한 단계만, 뜸은 선택과 끌기에서). 내용 면에 유리를 쓰지 않는다. 초점은 늘 보인다. 선택은 초점이 아니다. 모든 변화는 고리, 테두리 색, 그림자, 배경, 투명도 안에서만 한다. 자리와 크기는 절대 바꾸지 않는다. 새 색은 만들지 않고 있는 토큰에서만 가져온다.

| 단계 | 쓸 토큰 | 바뀌는 것 | 하지 않는 것 |
|---|---|---|---|
| 쉼 | `--egdv-edge`, `--egdv-shadow-rest` | 없음 (기준점) | 강조색을 쓰지 않는다. 사실 표시(저장 안 됨, 오류)는 쉴 때도 남는다 |
| 포인터 | 카드: `--egdv-shadow-hover`. 줄, 칩, 단추: `--egd-hover` 면. 쉴 때 숨긴 것: 투명도 | 카드는 그림자 한 단계, 줄과 칩은 중립 면, 숨긴 것은 투명도 | 강조색 테두리를 쓰지 않는다. 키보드 초점에서도 같은 것이 드러나야 한다(이미 FOCUSALL이 맡음) |
| 초점 (키보드) | `--egdv-state-focus` (= `--egd-focus-outline`) | 2px 실선 고리, 간격 2px. 줄 목록처럼 가장자리가 잘리는 곳은 안쪽 간격(`--egd-focus-outline-inset`) | 어떤 종류에서도 가리지 않는다. 포인터 모양과 겹쳐 지우지 않는다 |
| 선택 | `--egdv-state-selected` | 카드: 테두리와 외곽선 2px 실선, 간격 0. 줄: `--egd-primary-container` 면과 점. 앞 카드는 같은 2px 실선에 더해 `--egdv-shadow-lift` 로 한 단계 뜬다 | 선택은 초점이 아니다. 고리 간격(초점은 2px 띄움, 선택은 0)으로 구분한다. 앞 카드가 고른 카드보다 약하면 안 된다(M1) |
| 진행 중 | `--egdv-state-working` | 점선 2px, 간격 6px, 2.4초 숨쉬기(동작 줄이기에서는 멈춘 점선). 선택 위에는 선을 덧그리지 않고 Agent 얼굴 표시로 이어간다 | 실선을 쓰지 않는다(초점과 혼동). 사실이 없는 종류에 표시를 지어내지 않는다 |

바뀜(changed) 신호는 이 표 밖에서 지금처럼 둔다(P10: 3px 고리와 바깥 후광 1.2초 한 번, 선택선과 간격을 둠).

이 표대로 하려면 손볼 곳(제안일 뿐):

1. M2: 바탕 규칙 C 546(`[data-egd-task-working]` 실선)을 겉모습 안에서 점선 규칙으로 맞춘다. 사람이 허용하기 전에는 바탕 규칙 자체는 건드리지 않는다.
2. M1: 앞 카드의 가장자리와 외곽선 값을 고른 카드와 같은 2px 실선 토큰으로 하고, 앞 카드의 우위는 뜸(그림자)으로 만든다. 이 항목은 겉모습의 승인된 "얇은 빛줄" 모양을 바꾸므로 사람 결정이 먼저다.
3. M5: 상단 바 Board 이름의 "열림"은 `aria-expanded` 로 포인터와 다른 모양(예: 면 한 단계 진하게)을 준다.
4. M6: C 12000의 주석을 실제 값에 맞추거나, 선택 카드의 그림자를 `--egdv-shadow-rest` 로 되돌리는 쪽을 고른다(둘 중 하나는 사람 결정).
5. M7: 앞 카드 머리줄 색조를 종류와 상관없이 한 토큰(`--egdv-header-tint`)으로 맞추고, 아이콘 색은 `--egd-on-surface` 로 맞춘다.

### 3.2 `--egd-primary` 를 중립 톤으로 먼저 옮길 곳 (V6의 다음 걸음)

순서는 위험이 작은 것부터다. 모두 색만 바꾸고 모양과 위치는 그대로다.

| 순서 | 대상 | 지금 | 옮길 곳 | 줄 수(겉모습 안 / 밖) |
|---|---|---|---|---|
| 1 | 장식 배경 톤 | primary 4~12%를 섞은 면: `--egdv-header-tint` (11956), `--egdv-a-slip` (12210), `--egdv-t-disc` (12668), `--egdv-t-tile-bar` (12802), `--egdv-v6-group-face` (13309), `.egd-canvas-group` 배경 (2006), `.egd-minimap-map` 격자와 테두리 (4461-4464) | `--egd-on-surface` 를 같은 비율로 섞은 중립 톤. 선택선(`--egdv-state-selected`)만 강조색으로 남긴다 | 배경 톤 갈래 10 / 38 |
| 2 | 포인터 테두리 | `:hover` 에서 `border-color: var(--egd-primary)`: C 3368, 5190, 9569, 9603, 10108, 10181, 10314, 11110, 11151, 11249, 11268, 11334, 11525, 4242, 4339, 4390 (열여섯 곳) | `--egd-line-strong`(C 48줄에 정의)과 `--egd-hover` 면 | 포인터 갈래 4 / 29 중 위 열여섯 줄 |
| 3 | 쉬는 상태의 강조색 칩 | `.egd-rail-card-badge` (3302-3316, 3350-3356), `.egd-agenda-switch-row-current` (4001-4015) | 쉴 때는 중립 글자와 중립 테두리, 사실을 알리는 점 하나만 강조색. 단 사람이 "크게 보는 중" 칩의 눈에 띄는 정도를 바꾸는 데 동의해야 한다 | 갈래 "선택"과 "그 밖" 일부 |
| 4 | 글자 색 | 링크와 배지의 `color: var(--egd-primary)` | P13의 링크 규칙(링크는 글자색 + 밑줄)을 사람이 정한 뒤 옮긴다. 서둘러 바꾸지 않는다 | 갈래 "글자와 아이콘 색" 76 |

순서 1과 2는 선택과 초점의 의미를 건드리지 않는다. 순서 3과 4는 철학의 문장(P13 "그 밖의 사실은 색 없이 글자로")을 어떻게 읽을지 사람이 정한 뒤에 한다. 행동 단추 면(`.egd-codex-send`, `.egd-settings-btn-primary`)은 "누를 수 있음"을 알리는 쓰임이라 이번 제안에서 옮기지 않는다.

## 4. 이 조사를 어떻게 했나

### 4.1 한계

- 커밋 23538942의 코드를 읽기만 했다. 실제 Firefox 창을 띄우지 않았고, 화면을 눈으로 보지 않았다. 표의 "모양"은 CSS 값으로 추론한 것이다. 두 규칙이 겹칠 때 어느 쪽이 이기는지는 선택자 무게와 줄 순서로 읽었다.
- 모델을 부르지 않았고 코드를 바꾸지 않았다.
- 실제 창에서의 확인(포인터를 천천히 올리고, Tab 키로 옮기고, Agent 일을 시켜 보기)은 Main이 한다.

### 4.2 센 방법과 정확한 패턴

파일: `apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css` (15479줄). 겉모습 경계는 11930줄.

- 직접 쓰임 줄 수: `grep -c "var(--egd-primary)" overlay/CSS/eg-desk-surface.uc.css` → 307. 출현 수: `grep -o "var(--egd-primary)" ... | wc -l` → 327.
- 겉모습 안과 밖: 같은 패턴의 줄 번호를 11930 기준으로 나눴다. 안 52줄, 밖 255줄.
- 별칭 쓰임 줄 수: 별칭마다 `grep -nF -- "var(--egd-card-selection" overlay/CSS/eg-desk-surface.uc.css` 처럼 `var(--이름` 으로 센 뒤 줄 번호를 11930 기준으로 나눴다. 쓴 패턴: `var(--egd-card-selection`, `var(--egd-card-active-border`, `var(--egd-card-active-ring`, `var(--egd-card-hum-ring`, `var(--egd-focus-outline`, `var(--egd-focus-border`, `var(--egd-card-focus-ring`, `var(--egd-chat-accent`, `var(--egd-primary-strong`, `var(--egd-mark-`, `var(--egdv-glow`, `var(--egdv-fx-`, `var(--egdv-state-`, `var(--egdv-header-tint`, `var(--egdv-focus-line`, `var(--egd-type-ink`.
- 포인터 테두리 열여섯 곳: 한 줄짜리는 `grep -nE ":hover[^{]*\{[^}]*border-color: *var\(--egd-primary\)"` (13줄), 여러 줄짜리 셋은 줄 번호 4242, 4339, 4390을 눈으로 확인했다.
- 갈래 나누기는 줄마다 한 번, 아래 순서로 정했다. (1) 줄이 `--이름:` 으로 시작하는 토큰 정의이면 이름으로 나눈다(`selection`, `active-border`, `active-ring`은 선택, `focus`는 초점, `fx-`, `ring`, `hum`, `glow`, `halo`, `mark-`, `state-working`, `region-line`은 신호, `state-hover`는 포인터, `accent`, `status`, `icon-live`, `type-ink`, `strong`은 글자색, 나머지는 배경 톤). (2) `@keyframes`, 퍼센트 단계 줄, 또는 선택자에 `talkfx`, `memfx`, `flyfx`, `agent-on`, `record-mark`, `card-hum`, `task-working`, `progress`, `briefing`, `step-box`, `agent-target`이 있으면 신호. (3) 선택자에 `:focus` 가 있으면 초점. (4) `:hover` 나 `:active` 가 있으면 포인터. (5) `aria-selected`, `aria-checked`, `aria-pressed="true"`, `-active`, `-current`, `-selected`, `-on`, `data-active`, `-maximized`가 있으면 선택. (6) 속성이 `color`, `accent-color`, `fill`, `stroke` 이면 글자와 아이콘 색. (7) 속성이 `background` 계열이면 배경 톤(단, 선택자에 `primary`, `send`, `approve`, `go`가 있는 행동 단추는 제외). (8) 나머지는 그 밖. 경계에 있는 줄은 이 순서의 앞 규칙에 따라 한쪽으로 들어갔다. 줄마다 손으로 다시 읽지는 않았으므로 몇 줄은 반대편 갈래일 수 있고, 갈래별 합은 ±몇 줄의 오차가 있을 수 있다. 합계 307, 안 52는 정확하다.
- 상태 표의 규칙과 줄 번호는 위 파일을 직접 열어 읽은 것이다(대표: C 1885-1935, 2549, 2600, 3251-3373, 3980-4093, 11434, 11984-12060, 12310-12400, 13121-13124, 13292-13372, 13527, 14139-14152, 14249-14400, 15236-15305). 카드에 Agent 얼굴 표시가 붙는 종류는 `overlay/resources/EGDeskAgentOn.sys.mjs` 의 머리 주석(Browser와 File)으로 확인했다.
