---
name: egdesk-virtual-design
description: EG-Desk 카드, 레일, 도구 막대, 머리줄, 알약을 ERP스럽지 않게 공간(virtual) 느낌으로 다듬는 CSS 규칙과 작업 절차. 카드 재질, 그림자, 모서리, 크롬 반응 작업과 끔/켬 촬영 판정에 사용.
---

# EG-Desk 가상(virtual) 디자인

목표: 화면이 "표에 줄 긋고 칸 나눈 업무 화면"이 아니라 "책상 위에 놓인 물건"으로 읽히게 한다.
이 스킬은 우리 말로 새로 쓴 것이다. 근거 출처는 맨 아래에 링크로 적었다.

## 언제 쓰나
- 카드 몸체, 머리줄, 왼쪽 레일, 아래 도구 막대, 상태 알약의 겉모습을 바꿀 때
- 그림자, 모서리, 테두리, 호버/선택 상태를 손볼 때
- 끔/켬 촬영 결과를 판정하거나 판정 결과로 고칠 때

## 먼저 읽기 (이 순서)
1. `apps/firefox-ui-demo/docs/design/VIRTUAL_DESIGN.md` : 방향, `--egdv-*` 토큰, 불변 조건. 기준은 이 문서다. 새 미감을 지어내지 않는다.
2. `references/omc-scan/skills/visual-verdict/SKILL.md` : 판정 JSON 형식.
3. `references/gstack/design-review/SKILL.md` 중 점검표, 점수, 비평 형식, Hard Rules 구간만(구간 번호는 `docs/references/design-skills.md` 참고). 앞부분의 업그레이드 확인, 텔레메트리, 질문, 커밋 절차는 읽지도 실행하지도 않는다.
4. 필요할 때만: `references/design-skills/anthropic-skills`의 frontend-design(토큰 계획과 자기검토), `references/design-skills/vercel-web-interface-guidelines`(포커스, 모션 바닥선), `references/design-skills/impeccable`(어휘와 slop 목록).
5. 승인 스타일 기준: `apps/firefox-ui-demo/docs/egdesk-approved-desktop-style.jpg`, `apps/firefox-ui-demo/docs/EGDESK_DESIGN_CONTRAST.md`.

## 전제 제약
- 기본 규칙은 상자 크기, 배치, 누르는 영역 불변(칠하기 전용). 그 안에서 할 수 있는 규칙은 [A], 레이아웃을 바꿔야 하는 규칙은 [B]. [B]는 사람이 허용한 라운드에서만 쓴다.
- Firefox에서 원격 웹 내용 위에는 `backdrop-filter` 흐림이 먹지 않는다. 유리는 불투명도, 안쪽 하이라이트, 그림자로 흉내 낸다. 흐림에 기대는 디자인 금지.
- 색 리터럴 금지. 승인 토큰(`--egdv-*`)을 섞어서 만든다.
- `prefers-reduced-motion`에서는 전환과 근접 반응을 끈다. 글자 대비 4.5:1은 반투명 크롬 위에서도 지킨다.

## 원칙 (규칙 14개, 수치는 시작값이며 촬영으로 조정)
재질과 층
1. [A] 재질 3단 고정: 바닥(캔버스, 불투명 따뜻한 톤) / 카드 몸체(불투명 solid) / 떠 있는 크롬(반투명 흰색 80~90% + 1px 안쪽 하이라이트).
12. [A] 내용 층(채팅 버블, 메모 본문)에는 유리 금지. 유리 느낌은 크롬에만.
13. [A] 바닥에 아주 옅은 점이나 결 질감, 카드 아래 접촉 그림자(타원, blur 12~20, 불투명도 약 .12). 순백 단색 면 금지.

빛과 높이
2. [A] 그림자는 2겹. key = `0 1~2px 2~4px rgba(0,0,0,.14~.20)`, ambient = `0 8~24px 24~48px rgba(0,0,0,.10~.18)`. 다크는 불투명도 약 2배. 광원은 위 한 곳(Y만, X=0).
3. [A] 높이 4단: 휴지 blur 8 / Y4, 선택 blur 16 / Y8, 드래그 blur 28~32 / Y14 + scale 1.01~1.02, 팝오버와 도구 막대 blur 16. 단계 전환 120~180ms. 휴지에서도 1단계는 항상 보여야 한다.
8. [A] 비활성 카드는 가라앉힌다: 그림자 1단계 낮춤, 채도와 대비 5~10% 낮춤. 활성 카드만 +1단계.
5. [A] 테두리는 선이 아니라 빛: 윗변 안쪽 `rgba(255,255,255,.5~.7)` 1px, 아랫변 `rgba(0,0,0,.06)`. 회색 단색 border 제거.

모양
4. [A] 모서리 3종: 카드 16~20px, 떠 있는 알약과 막대 999px, 내부 칩과 입력 10~12px. 웹뷰도 같은 모서리로 클립해 각진 안쪽 사각형을 없앤다.
9. [A] 톤 알약(종류, 상태 칩)은 카드 바닥보다 한 단계 짙은 톤 채움, 테두리 없음, 높이 22~24px, 완전 둥글게.
14. [A] 종류 색은 머리 띠 틴트 한 곳과 알약에만. 면 전체 금지(터미널의 어두운 몸체만 예외, 같은 모서리와 그림자). 아이콘은 한 가족(획 굵기 통일).

반응
11. [A] 크롬은 쉴 때 옅게(opacity .55~.7), 포인터가 카드 80~120px 안이면 그 카드 컨트롤이 먼저 밝아진다. 선택이나 포커스면 1.

배치 (레이아웃 변경, 사람 허용 필요)
6. [B] 창 컨트롤은 카드 머리줄에서 빼 카드 밖 가운데에 떠 있는 작은 알약으로. 크기 불변 대안 [A]: 머리줄을 카드 위에 얹힌 반투명 띠로 두고 내용이 뒤까지 확장.
7. [B] 머리줄은 내용 위 오버레이 띠(높이 28~32px, 반투명, key 그림자만). 쉴 때 opacity 0~.35, 호버나 포커스에서 1.
10. [B] 레일과 도구 막대는 가장자리에서 8~12px 띄운 섬. 같은 가장자리에 막대 두 개를 겹치지 않는다. 추가로 떠 있는 묶음은 하나까지.

## 금지
- 카드 SaaS 키트 기본값: 모든 카드 같은 라운드, 같은 회색 그림자, 그라디언트 워시, 모든 카드에 hover 장식.
- 1px 회색 단색 테두리 남발, 구분선으로 칸 나누기(구조 장치는 정보일 때만).
- 모든 요소에 그림자(높이는 4단 안에서만).
- 유리 남발, blur 의존, 내용 층 유리.
- 대담함을 여러 곳에 분산하기. 한 곳(예: 선택 카드의 떠오름)에만 쓰고 나머지는 절제한다.
- `transition: all`, transform과 opacity 밖 속성 애니메이션, 포커스 outline 제거.
- 색 리터럴, 토큰 밖 모서리 값, 브랜드 이미지 모방.

## 작업 절차
1. 토큰 계획: 바꿀 규칙 번호를 고르고, 쓸 `--egdv-*` 값(그림자 2겹 4단, 모서리 3종, 하이라이트)을 표로 먼저 적는다. 일반 SaaS 기본값처럼 보이는지 스스로 검토한 뒤 고친다.
2. 구현: CSS 범위만, 켜짐 클래스(`egd-design-virtual`) 아래에서. [B] 규칙은 허용 표시가 없으면 건드리지 않는다.
3. 촬영: Main의 촬영 스크립트로 같은 장면을 끔/켬 쌍으로(캔버스 45/87/137%, 밝게와 어둡게, 강제 색 모드 한 장씩).
4. 판정: 수정한 레인이 아닌 다른 레인이 visual-verdict 형식(score, verdict, differences, suggestions)으로 점수를 매긴다. 끔 대비 켬에서 배치나 크기가 달라졌으면 즉시 fail.
5. 수정: 90점 미만이면 differences를 따라 고치고 재촬영. 최대 3회. 3회 후에도 미달이면 남은 항목을 보고하고 멈춘다.

## 점검표
- 쉴 때도 카드와 바닥이 그림자와 빛만으로 분리되는가
- 그림자가 2겹이고 단계가 4개 이하인가, 광원이 한 곳인가
- 회색 단색 border가 남아 있지 않은가
- 모서리가 3종 체계인가(토큰 밖 값 0개), 웹뷰가 같은 모서리로 클립되는가
- 크롬이 쉴 때 옅고 가까이 오면 반응하는가, 내용 층에 유리가 없는가
- 선택 카드만 한 단계 위인가, 비활성은 가라앉았는가
- 글자 대비 4.5:1(45% 배율 포함), 키보드 포커스 표시, 강제 색 모드
- 끔 대비 배치, 크기, 누르는 영역 불변
- reduced-motion에서 전환과 근접 반응이 꺼지는가

## 참고 스킬 경로 (모두 로컬, Main이 복제)
- `references/design-skills/anthropic-skills` (frontend-design: 토큰 계획, 자기검토)
- `references/design-skills/vercel-web-interface-guidelines`, `references/design-skills/vercel-agent-skills` (검수 규칙)
- `references/design-skills/impeccable` (bolder, quieter, polish, critique, audit 어휘)
- `references/design-skills/google-design-md` (DESIGN.md 형식)
- `references/design-skills/design-engineering` (평평해 보이는 이유, 이징)
- `references/design-skills/ui-skills`, `awesome-design-md`, `ui-ux-pro-max-skill` (보조)
- 전체 표와 라이선스: `docs/references/design-skills.md`

## 출처
- Apple HIG: https://developer.apple.com/design/human-interface-guidelines/windows , /ornaments , /materials
- Apple, Liquid Glass 도입: https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass
- WWDC23, 공간 UI 디자인: https://developer.apple.com/videos/play/wwdc2023/10076/
- Material 3 높이: https://m3.material.io/styles/elevation/applying-elevation , 색 역할: https://m3.material.io/styles/color/roles
- Fluent 2 높이: https://fluent2.microsoft.design/elevation , 재질: https://fluent2.microsoft.design/material
- Ink & Switch, Muse: https://www.inkandswitch.com/muse
- 위 출처에서 얻은 원리를 EG-Desk 제약(Firefox, 상자 크기 불변)에 맞춰 수치화한 것이 이 문서의 규칙이다. 수치는 출처의 값이 아니라 시작값이다.
