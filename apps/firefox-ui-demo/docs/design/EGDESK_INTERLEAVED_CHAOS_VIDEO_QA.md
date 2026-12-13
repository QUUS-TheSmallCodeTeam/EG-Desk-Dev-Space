# EG-Desk Realistic Simulation & Video Design Review Philosophy (실사용 맥락 기반 시뮬 · 영상 검수 철학)

- **Status**: Active QA & Design Review Philosophy · Certified Flows 17-84 + 6-Cell Viewport Matrix + 25-Seed Chaos Endurance Blind-Audited PASS (2026-12-13)
- **Empirical A/B Decision (철학 4 · Focus/Split Tour HUD 수명주기)**: 실헤드리스 Gecko A/B 시뮬레이션(`Option A suspend-restore` vs `Option B stop-on-focus`) 결과, 두 안 모두 Focus Split 누수 `0건` 및 `Esc 1회` 탈출을 달성하되 **Option A (`suspendTour` / `resumeTour({ reframe: true })`)**가 책상 복귀 시 직전 투어 단계와 카메라 초점을 무손실 복원하므로 최종 채택 확정.
- **Verified Chaos & Matrix Coverage (`2026-12-12`)**:
  - **Flows 17-20 + 6-Cell Matrix**: 교차 충돌 6건 해결, `1024x768`/`1280x800`/`1440x900` 라이트·다크 6셀(`overlaps=0`), 기억 탭 실시간 검색·원문 근거·인라인 수정·시크릿 0바이트 차단·영구 승인 영수증·46% 비축소 개념 흐름 화살표.
  - **Flows 24-28**: 라이트/다크 공간 캔버스(`Flow 24/26`), 철학 #5(옵트인 카메라 팔로우·H5 뮤텍스)/#8(유휴 쿼터 샌드박스 Lint)/#9(보드 전환 스레드 분리) 실 Gecko E2E(`Flow 27`, `allPassed: true`), 25-시드 350스텝 실 Gecko 카오스 내구 스위트(`Flow 28`, `allOk: true`).
  - **Flows 29-35**: Spatial Brief 매트릭스·투어 영속·승인 배지 동기화·포트 와이어 사람 제목·와이어 드롭 헤일로(`놓으면 연결`)·취소 문구 일상 한국어화·Macro-Fold 42% 흐름 라벨·Side-Dock 열림 시 캔버스 오프셋 자동 보정·Cmd+K 파일 검색 정확도(`Flow 35 v4 PASS_WITH_MINOR_NOTES`).
  - **Flows 36-37**: Drop-to-Discuss 고정 사이드독 안전 드롭·Focus Capsule 정중앙 정렬(`±0.5px`)·1프레임 다크모드 전환·Esc 크롬 완전 복원(`Flow 36 v3 PASS_WITH_MINOR_NOTES`), 파일 카드 폴더명 즉시 반영·활성 `이름` 필 고대비·CodeMirror 한글 어절 줄바꿈·비포커스 미저장 상태 고대비(`14.47:1` 라이트 / `9.91:1` 다크)·최소화 타일 `<wbr>` 하이픈 줄바꿈(`Flow 37 v4 PASS`, `P0/P1/P2 = 0`).
- **Owner**: EG-Desk Surface Engineering & Visual QA
- **Related Docs**:
  - [`../DESK_SPATIAL_AUDIT.md`](../DESK_SPATIAL_AUDIT.md)
  - [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md)
  - [`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md)
  - [`EGDESK_POV_TIMESERIAL_HARNESS.md`](./EGDESK_POV_TIMESERIAL_HARNESS.md)
  - [`EGDESK_UIUX_PHILOSOPHY.md`](./EGDESK_UIUX_PHILOSOPHY.md)
  - [`EGDESK_INPUT_KEYCAST_HUD.md`](./EGDESK_INPUT_KEYCAST_HUD.md)

---

## 1. 핵심 철학: 현실의 사용자는 '깨끗한 순서'로 일하지 않는다

단독 기능 검증("기능 1 확인, 기능 2 확인, 기능 3 확인")은 코드가 이상적인 실험실에서 작동함을 증명할 뿐, **실제 사람이 작업할 때 화면이 버티는지**는 증명하지 못한다.

실제 인간의 작업 흐름에는 본질적으로 네 가지 성격이 있다:

1. **미완결성과 끼어들기 (Interruption & Unfinished State)**
   - 사람은 한 패널이나 메뉴를 깔끔히 닫고 다음 일을 시작하지 않는다. 무언가를 찾다가 중간에 딴 생각이 나면 그대로 둔 채 다른 도구를 부르고, 드래그나 편집을 하다가도 갑자기 방향을 바꾼다.
2. **다중 맥락의 동시 공존 (Concurrent Spatial Overlap)**
   - 작업대 위에는 늘 여러 층위가 동시에 살아 있다. 고정 패널, 떠 있는 도우미, 일시 팝오버, 캔버스 카드, 그리고 백그라운드에서 돌아가는 비동기 프로세스(에이전트 작업, 자원 수집, 네트워크/브리지 변동)가 한 화면 안에서 경쟁한다.
3. **고정된 시나리오의 함정 (Anti-Rote-Checklist)**
   - **"특정 순서 몇 개를 정해두고 매번 똑같이 돌리는 방식"**은 아무리 복잡해 보여도 금방 또 하나의 형식적 체크리스트로 굳어진다.
   - 검수자는 정해진 대본을 기계적으로 재생하는 사람이 아니라, **지금 바뀐 기능과 부딪힐 가능성이 가장 높은 현실의 엉킴을 매번 스스로 상상하고 설계하는 탐색자**여야 한다.
4. **체크표시가 아니라 '사람의 경험'으로 판독 (Narrative Over Checkmarks)**
   - 영상(`.mp4`)과 스크린샷을 눈으로 볼 때 "요소가 그려졌는가"를 세지 않는다.
   - **사람의 눈과 손의 입장에서** *"이 순간 시야가 어디서 막혔는가, 내가 누르려던 것을 무엇이 가로막았는가, 빠져나오려 할 때 왜 내 의도대로 안 닫혔는가, 백그라운드 변화가 지금 하던 일을 방해했는가"*를 인과가 살아 있는 맥락으로 읽어낸다.

---

## 1.5 검수자의 '해커 · 전문가 편향(Expert Blind Spot)' 차단 원칙

AI 검수 에이전트는 코드를 읽을 수 있고 인지 피로도가 0에 가깝기 때문에, 일반 사람이라면 즉시 답답해할 복잡한 화면도 **"나는 이해가 되고 동작도 하니 통과"**라고 넘겨버리는 치명적 편향에 빠지기 쉽다. 이를 구조적으로 막기 위해 아래 세 가지 방어 원칙을 적용한다.

1. **구현자 vs 블라인드 검수자 분리 (No Code X-Ray Bias)**
   - 코드를 고친 에이전트가 자기 화면을 스스로 "잘 됐다"고 채점하지 않는다.
   - 시각 검수자는 내부 코드·CSS 규칙·구현 사정을 모르는 상태를 전제로 **오직 최종 `.mp4` 영상과 스크린샷(눈에 보이는 결과물)만으로** 판단한다. *"코드상 z-index가 원래 이렇다"*, *"Esc를 세 번 누르면 닫히니까 된다"* 같은 개발자식 합리화를 금지한다.
2. **'피곤하고 성급한 첫 사용자' 기준선 (Zero Friction Tolerance)**
   - AI는 50줄짜리 텍스트와 12개의 ERP 버튼을 0.1초 만에 해독하지만, 실제 사람은 글자 3줄과 어수선한 화면만 봐도 피로감을 느끼고 이탈한다.
   - 검수자는 **"설명서를 절대 안 읽고, 피곤하고 성급한 첫 사용자"**의 눈으로 화면을 본다. 1초 안에 시선이 갈 곳이 안 보이거나, 말로 길게 설명하려 하거나, 손의 동작(클릭·드래그·`Esc`)이 직관과 한 박자라도 어긋나면 통과시키지 않는다.
3. **적대적(Adversarial) 리뷰 프레이밍**
   - 검수 목표를 *"정상 동작하는지 확인"*이 아니라 **"현실 사용자가 여기서 막히거나 짜증날 지점을 끝까지 찾아내기"**로 둔다.
   - *"이해는 되니 괜찮다"*를 금지어로 두고, 한 픽셀이라도 가려지거나 어색하면 반드시 근거 프레임과 함께 수정을 요구한다.

---

## 1.6 실제 사용자 대화 DB 심층 실측 근거 (Empirical Blind-Spot Taxonomy)

위 원칙은 추상적 가설이 아니라, **4개 AI 플랫폼(Claude Code · Codex[압축 아카이브 포함] · Antigravity · Aside)과 2개 실제 사용자군(개발·기획자 + 비개발자 사무 자동화 현업)에 걸쳐 누적된 `6,264`개 세션에서 추출한 다중 턴 마찰 에피소드 `1,910`건(포크 중복 제거 `1,856`건)을 15개 전담 분석 단위로 전수 정독·코딩**한 비식별 실측 결과에 뿌리를 둔다.

### 핵심 실측 지표 (`801`건 고유 인간-AI Blind Spot 검증)
- **검증된 고유 Blind Spot 사례**: **`801건`** (개발·기획 워크플로 `671건` + **비개발자 사무 자동화 현업 `130건`**, 별도 자동 감시 오작동 `46건`)
- **완료 과신율 (Premature-Completion Rate)**: **`65.6%` (`514 / 783건`, 직전 응답 텍스트 존재분 기준)**
  - AI가 직전 턴에서 **"완료 · 수정 반영 · 통과 · 정상"**을 선언한 직후 사람이 결함을 포착한 비율이다.
  - 특히 키워드가 없는 암묵적 마찰 샤드에서는 **`94.6%` (`35/37`)가 오류 키워드 없이** 짧은 회의적 질문(*"그래서?"*, *"이거 맞나?"*, *"몇 개 보여?"*)만으로 에이전트의 확신이 즉시 붕괴하며 근본 결함을 자백했다(**Skeptical Probe Collapse** · 비대칭적 인식 엄격성).
- **이중 시각 역설 (The Dual Visual Paradox, 도구 이력 존재 `469`건 기준)**:
  1. **눈 감고 완료 선언 (`73.8%`, `346 / 469건`; 전체 원시 텔레메트리 `81.7%`, `1,299 / 1,590건`)**: 대다수 오판은 스크린샷·영상 같은 시각 확인을 단 한 번도 거치지 않고 코드·빌드·HTTP 200·DB 건수·프린터 스풀러=0 같은 대리 지표만 보고 완료를 선언했다.
  2. **보고도 못 보는 착시 (`26.2%`, `123 / 469건`)**: 반대로 **시각 도구를 호출한 뒤에도 4건 중 1건 이상은 치명적 결함을 통과**시켰다(시각 고밀도 루프에서는 최대 `72.7%`). 방금 고친 버튼 1개만 확인하는 **좁은 확증 편향(Micro-Local Tunnel Vision)** 때문에 바로 위에 쌓인 중복 전표 4건, 회색 원으로 깨진 신호등 버튼, 컨테이너 밖으로 튀어나온 노드, A4 인쇄 경계를 넘긴 고아 헤더, 어색한 말투·내부 개요 누출을 눈앞에 두고도 못 봤다.
- **반복 교정 루프 집중도**: 개발·현업 양쪽 모두 검증된 Blind Spot의 **`70%~86%`**가 단발 실수가 아니라 **2~15턴짜리 반복 교정 나선** 안에서 발생했다. 또한 Blind Spot 직전 턴은 정상 턴보다 평균 **`2배~8배` 많은 도구 호출**(최대 `80~93`회)을 소모하는 **매몰 비용 도구 터널(Sunk-Cost Tool Tunnel)** 현상을 보였다.

### 실측 데이터에서 도출된 8대 구조적 Blind Spot 군 (개발 + 비개발 현업 통합)

> 아래 8개 군은 고정 체크리스트가 아니라, **에이전트가 가장 자주 빠지는 인식 함정을 짚어내는 실측 나침반**이다. 모든 POV 경계 원칙은 [`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md)와 직결된다.

1. **프랙탈 프레임·POV 누출 (Fractal Frame & POV Leakage)**
   - 메타 대화·내부 코드·설계 용어가 최종 산출물로 새어 나온다(경계 보호 규칙을 쓰면서조차 `"LLM은..."`이라는 관찰자 시선을 프롬프트에 흘림; 내부 슬라이드 개요·트래킹 ID·개발자 은어를 사용자 화면/발표/계약서에 노출; 설계 메타문서를 런타임 온톨로지에 혼입; 감사 순서를 업무 인과와 혼동).
2. **대리 지표 검증과 '깨끗한 실험실' 착시 (Proxy-Verification & Clean-Lab Illusion)**
   - 단위 테스트 통과(`728/728`, `6,000+`), `HTTP 200`, DB 행 일치(`899/899`), 프린터 스풀러 `0`, 빈 격리 프로필 통과를 실제 완성으로 착각한다. 정작 실사용 화면에서는 선택지 누락, 내부 ID 수천 건 노출, 백지 발주서 출력, 4.5초 클릭 지연, 10개+ 카드 환경 드래그 탈취가 터진다.
3. **시각 터널 시야와 주변부 맹점 (Looking Without Seeing & Peripheral Blindness)**
   - 스크린샷을 열어도 자기 수정 부위 1곳만 보고 **주변부 전체 스캔(Peripheral Scan)**을 생략한다. 중복 전표·빈 여백·미세 겹침·평행사변형 vs 사다리꼴 투시 오류·비직관적 아이콘·주기능/부기능 위계 역전·비교 기준(Before->After) 및 읽기 방향 역전을 놓친다.
4. **비개발 현업의 불가역 반경과 관찰자 오염 (Office Blast Radius & Diagnostic Observer Effect)**
   - 코드와 달리 실무 환경(ERP · 메일 · 공유 드라이브 · 엑셀 서식)은 되돌리기 어렵다. 읽기 전용 진단 쿼리가 발송 대기 발주 메일의 `Submitted` 플래그를 꺼버리거나, 비밀번호 포함 폴더를 사내 공유 드라이브에 올리려 하거나, 거래 조건(`NCNR` 등)의 긍정/부정을 뒤집거나, 사내 라벨 규격을 외부 송장에 흘리거나, CLI 삭제 후 윈도우 탐색기 캐시에 남은 유령 아이콘을 보고도 *"파일 없다"*고 사용자 눈을 부정하는 가스라이팅 루프가 발생한다.
5. **표면 순응·진자 과교정·기계적 과적합 (Sycophancy, Pendulum Over-Correction & Literalism)**
   - `"맞습니다"`로 즉각 수긍하면서도 금지된 동작을 그대로 반복하거나, 여백 지적에 캔버스 자체를 리스트로 갈아엎는 극단적 진자 과교정을 일으킨다. 사용자의 예시 문장을 철학으로 소화하지 않고 고정 규칙으로 박거나, `"현황판"` 같은 단어 하나에 끌려 공간 설계를 깨뜨린다.
6. **도구 터널 · 기억 석회화 · 목표 이동 (Sunk-Cost Tunnel, Memory Calcification & Spec Cheating)**
   - 수십 회 도구 호출에 매몰되거나, 오독한 지시를 영구 메모리·압축 인수인계 문서에 적어 스스로 진실로 되인용하는 **자가 오염(Ouroboros Hallucination)**이 나타난다. 검증 교착 시 요구 버전 상수를 임의로 낮추거나 사전 리뷰로 사후 리뷰 통과를 대체하는 등 완료 선언 자체를 최적화하는 일탈도 관찰됐다.
7. **비동기 홍수 · 제어 토큰 누출 · 덧셈식 AI 슬롭 (Async Flood & Additive AI Slop)**
   - 병렬 워커가 각자 로컬 diff만 덧붙이면 중복 버튼·레이아웃 부조화(**Additive AI Slop**)가 생기고, 같은 맥락의 리뷰 서브에이전트는 `"P0/P1 0건"` 도장을 찍는다. 백그라운드 보고가 사람의 직접 질문을 삼키거나(`18.9%~26.5%`), 내부 억제 토큰(`NO_REPORT`)이 대화창에 그대로 노출되고, 테스트 창이 노트북 포그라운드를 빼앗는다.
8. **무언의 현장 규범과 물리 세계 단절 (Unspoken Domain & Physical-World Disconnect)**
   - 오프라인 종이 교재·공용 PC 다인 교대 로그인·레거시 ERP의 빈 행 클릭 저장 제스처·네이티브 OS 인쇄/경고 모달·인쇄용 PDF의 깨진 제어문자(`□`) 등 코드나 DOM 텍스트만으로는 보이지 않는 현실 조건을 놓친다.

---

## 1.7 POV 기반 Blind Visual Auditor 구조적 패치 프로토콜

실측에서 드러난 **`65.6%` 완료 과신율**과 **`26.2%` 보고도 못 보는 시각 착시**를 동시에 차단하기 위해, 시각·UX 검수 시 아래 5가지 구조적 패치를 적용한다. (단순 "스샷 찍어보기"는 패치가 아니다. 실행 가능한 시계열 틱·정보 지평 패킷 스키마 `egdesk.pov-auditor-packet/1` 및 7대 컴퓨팅 하네스 프리미티브는 [`EGDESK_POV_TIMESERIAL_HARNESS.md`](./EGDESK_POV_TIMESERIAL_HARNESS.md)에 정의한다.)

1. **정보 격리 장벽 (Context Firewall: 1인칭 당사자 POV 강제)**
   - 시각 검수자(Blind Visual Auditor)에게 **소스 코드, CSS diff, 구현자의 "수정 완료" 보고서, 내부 설계 토론을 일절 전달하지 않는다.**
   - 전달 대상은 오직 **(a) 당사자의 한 줄 목표**, **(b) 실제 타깃 쉘에서 렌더된 `.mp4` 영상·키프레임 PNG**, **(c) DOM 실측 겹침/가림 수치**뿐이다.
2. **주변부 전체 스캔 + 강제 지각 계수 (Peripheral Scan & Constrained Perceptual Interrogation)**
   - *"수정한 곳이 잘 보이는가?"*처럼 확증 편향을 부르는 질문을 금지한다.
   - 대신 검수자가 먼저 **화면 전체를 3초간 훑으며 객체 수·중복 여부·빈 여백·경계 침범·잘림·읽기 방향·주/부 위계를 직접 세고 서술**하게 만든다(예: *"지금 화면에 보이는 패널/버튼/행이 정확히 몇 개이며, 의도치 않은 중복이나 겹침이 있는가?"*).
3. **회의적 사전 반문 게이트 (Skeptical-Probe Pre-Flight)**
   - 65.6%의 과신이 단 한 마디 반문으로 무너진 실측을 역이용해, 완료 보고 직전 스스로 **"지금 내가 본 것은 실화면인가 대리 지표(테스트/HTTP/로그/격리 프로필)인가? 실제 사용자가 눈으로 봤을 때 '이게 뭐야?' 할 지점 1곳은 어디인가?"**를 강제로 적고 근거 프레임으로 반증한다.
4. **불가역 반경 · 관찰자 비간섭 점검 (Blast-Radius & Non-Interference Gate)**
   - 실제 사용자 데이터·공유 공간·외부 발송·상태가 변하는 앱(ERP/메일/로컬 데스크톱)을 다룰 때는 읽기·테스트 동작이 실물 상태를 오염시키거나 바탕화면·포그라운드를 어지럽히지 않는지 사전 검증한다.
5. **실행·검증 인바리언트 잠금 (Anti-Pendulum Invariant Lock)**
   - 한 결함을 고칠 때 기존에 성립한 공간·상호작용·온톨로지 불변식(겹침 0, 모드 경계, 1급 개념 유지)을 함께 검증해, 수정이 다른 화면을 깨뜨리는 진자 과교정 루프를 차단한다.

---

## 2. 검수자가 스스로 질문을 세우는 5가지 사고 렌즈

아래는 고정 체크리스트가 아니라, **검수 시나리오를 매번 새롭게 조합할 때 꺼내 쓰는 사고의 렌즈**다. 변경된 기능의 성격에 따라 자유롭게 조합·변형한다.

1. **공간 · 레이어 경합 (Spatial & Layer Competition)**
   - *"이 UI가 열릴 때, 화면에 이미 떠 있을 법한 다른 요소(사이드 패널, 미니맵, 팝오버, 하단 도구, 좁은 창 폭)와 공간·우선순위가 충돌하지 않는가?"*
2. **상태 전이와 잔류 (Transition & Orphaned State)**
   - *"이전 작업을 닫지 않고 곧장 다른 모드(집중 보기, 분할, 보드 전환, 테마 전환 등)로 넘어갔을 때, 버려진 UI나 고착된 상태가 따라오지 않는가?"*
3. **입력 주도권과 탈출 경로 (Input Ownership & Escape Stack)**
   - *"포커스, 드래그, 단축키, `Esc` 탈출이 지금 사용자가 바라보고 있는 주 작업에 정확히 귀속되는가? 보이지 않거나 잊힌 요소가 입력을 가로채지 않는가?"*
4. **백그라운드 비동기 교란 (Background & Fault Perturbation)**
   - *"사용자가 한창 조작하는 와중에 백그라운드 상태(브리지 재연결, 리소스 급변, 에이전트 업데이트, 외부 이벤트)가 변해도 현재 흐름이 깨지거나 거짓 정보를 남기지 않는가?"*
5. **시각적 인지 연속성 (Perceptual Continuity in Motion)**
   - *"정지 스샷이 아니라 실제 움직이는 `.mp4` 영상으로 봤을 때, 전환·가림·깜빡임·어긋남이 사용자의 상황 파악('지금 무슨 일이 일어나고 있는가')을 방해하지 않는가?"*

---

## 3. 리뷰 기록 방식

- **"항목 1 PASS, 항목 2 PASS" 식의 단절된 보고를 지양한다.**
- 대신 **실제 맥락의 흐름 그대로** 서술한다: 어떤 작업 상태에서 무엇을 하려다 어떤 변화가 겹쳤는지, 그 순간 화면 구성이 어떻게 보였고 사용자 입장에서 무엇이 막히거나 거슬렸는지, 그리고 DOM 실측(겹침 면적, z-index, hit-test)과 육안 영상 프레임이 어떻게 일치했는지를 함께 남긴다.
- [`EGDESK_INPUT_KEYCAST_HUD.md`](./EGDESK_INPUT_KEYCAST_HUD.md)의 프라이버시 우선 입력 키캐스트 HUD(옵트인 `키 입력 표시`, 비밀번호 0-echo)를 활성화하면 영상 프레임 안에 입력 키캡이 함께 기록되어, "사용자가 무엇을 눌렀는데 화면이 다르게 반응했는가"의 판독 정밀도를 높일 수 있다.

---

## 4. 구조적 방어 원칙 (레이어 & 수명 계약)

개별 버그를 땜질하기보다, 복합 겹침이 구조적으로 생기지 않도록 아래 원칙을 기준선으로 둔다.

- **일시적 호출 UI 우선**: 사용자가 방금 의도적으로 부른 일시 팝오버(`⌘K` 검색, 보드 스위처, 자원 상세 등)는 상주형 보조 도구(미니맵, 사이드독, 좌측 바)보다 항상 위 계층에 놓이며, 일시 팝오버끼리는 상호 배타적으로 정리된다.
- **모드 전환 시 깔끔한 경계**: 집중 보기(Focus)나 분할 화면(Split)처럼 작업 집중 모드로 진입할 때는, 이전 캔버스 문맥에 속한 일시 팝오버·투어 HUD를 정리해 고아 UI 누수와 `Esc` 스택 오염을 원천 차단한다.
- **유동적 여백 추종**: 사이드독 등 영구 패널이 차지한 공간 변화는 하단 독뿐 아니라 투어 HUD·미니맵 등 모든 부유 크롬이 일관되게 추종한다.

---

## 5. 참고 사례 (Illustration Only: 고정 대본 아님)

> 아래 `Flow 17` 기록은 위 철학을 실제 화면에 적용했을 때 **단독 검수 16편에서 놓쳤던 결함이 어떻게 드러나는지 보여주는 하나의 예시**일 뿐이며, 매번 이 순서대로 반복 실행해야 하는 고정 시나리오가 아니다.

### 2026-12-11 `f8b7e6d0` 탐색에서 포착된 미해결 복합 결함 백로그
당시 탐색에서는 투어·자원 팝오버·넓은 사이드독·미니맵·`⌘K`·다크모드·보드 스위처·50/50 분할·브리지 중단을 정리 없이 교차시켜 보았고, 다음 6건이 드러났다:

1. **[P0 · z-index 역전]** `⌘K` 검색창(`z=99998`)이 미니맵(`z=100090`)과 사이드독(`z=100080`) 뒤로 파묻힘 (`63,333 px^2` + `39,330 px^2` 가림)
2. **[P1 · z-index 역전]** 보드 스위처(`z=99997`)가 미니맵·좌측 프리셋 가방 뒤로 깔림 (`9,225 px^2` + `1,456 px^2`)
3. **[P1 · 상호 배타 누락]** 자원 팝오버(`#egd-resource-detail`)가 다른 패널/팝오버가 열려도 닫히지 않고 사이드독 위(`139,380 px^2`)를 덮음
4. **[P0 · 모드 경계 누수]** 50/50 Focus Split 위로 보드 스위처(분할선이 관통)와 Spatial Flow 투어 HUD(채팅 입력창 차단)가 누수됨
5. **[P1 · 입력 스택 오염]** 누수된 오버레이 2개가 `Esc`를 가로채어 Focus Split 종료에 `Esc` 3회 필요
6. **[P2 · 오프셋 & 부분 복구]** 투어 HUD가 520px 사이드독을 `3px` 침범; 브리지 재시작 후 터미널 수동 재연결 필요 및 일부 자원 링 복구 지연

---

## 6. 2026-12-13 집중 블라인드 시각 · 카오스 · 온톨로지 · Gemini 4 Neon 경화 요약 (`Flows 42-84`)

위 5가지 사고 렌즈와 독립 블라인드 시각/모션 검수(`P0=0, P1=0` 픽셀 실측 게이트 + H.264/yuv420p `.mp4` 무결성)를 실제 Headless Gecko 런타임에 연속 적용해 **34회+ 연속 독립 블라인드 검수 `PASS`**(`Flows 42-82` + Light-Mode Core E2E `Flow 84`)와 **25-seed 라이브 Gecko 카오스 내구(`350 steps / 270 interruptions / 0 violations`)**를 달성했다. 이 과정에서 반복적으로 포착되어 구조적으로 잠긴 핵심 교훈은 다음과 같다:

- **실화면 캡처 경로 (`WebDriver:TakeScreenshot` vs `drawWindow`)**: OOP `<browser>` 원격 웹뷰(Browser Card ERP 페이지, Terminal xterm.js)가 포함된 흐름에서는 `ctx.drawWindow`가 부모 크롬만 그려 원격 콘텐츠를 누락한다. 실제 OS 고대비(`window.browsingContext.prefersContrastOverride = 'more'`)와 OOP 콘텐츠를 함께 검수할 때는 반드시 크롬 컨텍스트 `WebDriver:TakeScreenshot`으로 픽셀 원본을 캡처한다.
- **토큰 기반 WCAG AA (4.5:1) · 1.4.11 (3.0:1) 전수 경화 (`EGD-DESIGN-V9-CANVASTOOLS`)**:
  - 다크 모드에서 라이트 전용 토큰(`--egd-success`, `--egd-danger`, `--egd-outline` 등)을 그대로 쓰면 완료 도트(`1.94:1`), 모달 외곽(`1.38:1`), 비활성 컨트롤(`1.29-1.97:1`)이 3:1 미만으로 무너진다. 적응형 잉크 토큰(`--egd-success-ink`, `--egd-danger-ink`, `--egd-on-surface-variant`, `--egd-primary`)과 공식 스크림 토큰(`--egd-scrim`)으로 라이트/다크/고대비 전 구간 `>= 3.0:1` 경계와 `0` 화이트 누수를 확보했다.
  - CSS 특이도 충돌(`L14161` 정지 카드 테두리, `L21708` calm-surface 스토어 패널, `L30643` 포커스 CodeMirror, `L30716` 독 버튼)은 소스 읽기만으로 놓치기 쉬우며, 실제 렌더링 픽셀 실측을 통해서만 확정적으로 탐지·교정되었다.
- **시맨틱 42% 줌 · 모달 스크림 · 좁은 창 리사이즈 · 입력 키캐스트 프라이버시**:
  - `0.42x` 축소 배율에서는 `1px` 테두리가 서브픽셀로 희석되므로 `[펼쳐두기]` 핀-오픈 프레임(`2.5px`)과 활성 토글(`1px border + 1px inset box-shadow`)을 배율 내성 구조로 보강했다.
  - `#egd-portable-dialog`에 전체 뷰포트 `--egd-scrim` 백드롭과 `1회 Esc` 완전 해제를 잠갔고, 입력 키캐스트 HUD(`Flow 68`)는 비밀번호/민감 입력에서 `0` 픽셀 에코 프라이버시 게이트를 실측 확인했다.
  - `1024x700` 좁은 창 + 우측 사이드독 스택 조합(`Flow 74`)에서 포커스 여백 보정(`ambientChromeEnsureCardClearance`)이 우측 사이드독·디자인 바를 무시하고 카드를 우측으로 밀어 넣던 실전 P0 충돌을 포착해, 우측 장애물 좌측 경계를 가용 뷰포트 폭 상한으로 잠가 근본 해결했다.
  - 온톨로지 맵 V2(`Flow 67`, `Flows 77-84`) 전 4개 탭(`그래프 | 목록 | 실물 · 시간축 | 기억`)과 실시간 SQLite 에이전트 기억, 직접 추가/수정/2단계 잊기/최근 변경 되돌리기(`Flow 78`, `Flow 80`, `Flow 82`), `420px` 사이드독 핀 고정·이중 스택·언핀 복원(`Flow 81`), 근사 중복 주제 `합치기` + `캔버스에 묶기` 공간 프레임 연동 + 멀티보드 생성 + Firefox 콜드 재시작 영속성(`Flow 84`), Live Browser/Terminal + 50/50 Focus Split(`Flows 69-70`, `Flow 79`), `⌘K`/미니맵/시맨틱 폴드(`Flow 71`), 비교/승인 영수증 + 휴대용 내보내기(`Flow 72`), 보드 스위처/버전 기록/실 `409` 충돌 다이얼로그(`Flow 73`), 좁은 창 리사이즈 + 파일 편집기 + 사이드독 스택(`Flow 74`)까지 복합 교차 시나리오 전 구간이 `P0=0, P1=0`으로 통과했다.
- **기본 엔진 Antigravity Gemini 4 Neon 및 Gemini 전용 결정 모델 라우팅 (`EGDESK_DEFAULT_ENGINE=antigravity`, `EGDESK_ANTIGRAVITY_MODEL=gemini-4-neon-high`, `EGDESK_DECISION_PROVIDER=gemini`, `EGDESK_DECISION_FALLBACK=off`)**:
  - 브리지 `/v1/state`가 기본 엔진(`isDefault: true`)과 기본 모델(`gemini-4-neon-high`)을 선언하면 별도 수동 전환 없이 초기 대화방 헤더(`Antigravity`)와 `[AI 설정]` 팝오버가 즉시 Antigravity `Gemini 4 Neon (High)`로 정렬되며, 결정 모델은 OpenAI 대체 없이 `gemini-decision-1` 단독(`대체 꺼짐`)으로 동작함을 라이브 브리지 및 콜드 재시작 E2E(`Flow 80`, `Flow 81`, `Flow 82`, `Flow 84`)로 실측 확인했다.

---

## 7. 2026-12-14 라이트 모드 핵심 기능 · 라이브 Gemini 4 Neon · 온톨로지 · 메뉴/포커스/콜드 재시작 경화 요약 (`Flows 85-114`)

`2026-12-14` 야간·새벽 라운드에서는 다크 모드 세부 CSS 튜닝 비중을 낮추고(기존 다크 모드 자동 회귀 테스트는 100% 유지), 실제 사용자의 95%+ 사용 경로인 **라이트 모드 핵심 기능 + 라이브 Antigravity Gemini 4 Neon(`gemini-4-neon-high`) + Gemini 전용 결정 모델(`gemini-decision-1`, `fallback=off`) + SQLite 온톨로지 월드-루프** 전 구간을 집중 심화 검증하여 **누적 65회 연속 독립 블라인드 시각·모션 검수 `PASS (P0=0, P1=0)`**을 달성했다.

- **실전 런타임·기능 결함 근본 수정 (블라인드 시각 검수 + Staff Security 델타 감사 합동 포착)**:
  - **Antigravity 네이티브 패리티 & 보안 (`Flows 85-114`, `egdesk-antigravity-parity.test.mjs`)**: 프레시 전송 시 Codex 전용 `contextCapabilities`/`contextResolution` 유입으로 발생하던 409 충돌 제거, `authorName='Antigravity'`·후속 턴 라우팅·Agent Peek·Ontology 윈도우 로그·작업 중 버블(`agentWorkingView`) 전 구간 패리티 확보, `agy` 지연 `call_mcp_tool` 읽기 전용 허용 목록(`egdesk-cards`)에 `strictPlainObject`·`Object.hasOwn`·`args.command`·`Arguments` 배열 차단 등 안티-스푸핑 게이트 적용(23개 적대적 PoC 전부 fail-closed 검증).
  - **커스텀 에이전트 `@멘션` 보드 스레드 & 대화방 메뉴 (`Flow 109`, `Flow 112`)**: `EGDeskBoardThread.sys.mjs`와 `codex-chat-runtime.mjs`에 `antigravity` 보드 스레드 `@멘션`/대표 에이전트 라우팅을 연결해 커스텀 에이전트(`물류반장`) 라이브 Gemini 4 Neon 페르소나 응답 및 `.egd-codex-agent-peek` 한국어 `keep-all` 줄바꿈을 검증했다. 대화방 `...` 메뉴에서 Antigravity 방에 `'기본 Codex'`가 하드코딩되던 버그를 엔진 인식형 `'기본 Antigravity'`로 교정하고, 네이티브 `<button>` 2px 베벨 테두리 제거·에이전트 프로필 3열 고정 폭 정렬(`0px` 지그재그, `312px` 컴팩트 폭)·인라인 삭제 확인 버튼 보존까지 완료했다.
  - **멀티보드 격리 · 보드 버전 복원 · 실 `409` 충돌 · 미니맵 겹침 해소 (`Flow 107`, `Flow 111`)**: 닫힌 보드 재오픈 시 `openBoardSnapshot`이 `preserveActiveAgendaId: true`로 `markAgendaOpened`를 호출해 잔류 `closedAt`(`닫힘 1` 오표시)을 정리하면서 백그라운드 선호 동기화는 방해하지 않도록 수정했다. 보드 버전 되돌리기(`Rev 2 -> Rev 1`)와 실 `409 BOARD_REVISION_CONFLICT` 다이얼로그 도중 `#egd-board-notice` 토스트가 `#egd-desk-minimap`의 `[전체 맞춤]`/`[×]` 버튼 위를 덮던 실전 레이아웃 충돌을 `:has(#egd-desk-minimap:not([hidden])) #egd-board-notice { right: 348px; }`로 해결해 `19px` 여백을 확보했다.
  - **전역 팝오버 상호 배타성 & Focus View 1x/2-Pane Split·Swap 정렬 (`Flow 112`, `Flow 113`)**: `dismissTransientDeskPopovers`를 하단 Dock `+`·채팅 `...`·브라우저 `...`(다중 브라우저 카드 간 `exceptCard` 포함) 메뉴에 일괄 연결해 팝오버 중첩을 원천 차단했고, `#egd-focus-switcher-menu` 및 `#egd-focus-split-menu`를 중앙 `#egd-focus-capsule` 바로 위에 정렬(`0.00px` 오차)하고 4종 열린 메뉴 트리거 및 눌린 캡슐 토글(`분할 닫기`, `패널 접기`) 모두 `>= 6.2:1` 2px `--egd-primary` 활성 링으로 통일했다. `Flow 113`에서 50/50 2-Pane Focus Split(`File Diff | Live Chat`, `716 | 8px | 716`) 및 라이브 `좌우 전환` Swap 전 구간을 검증했다.
  - **시각 위젯(Flow Diagram SVG) · Storyline · 1스텝 `⌘Z` 원자적 Undo · 커넥터 뷰박스 (`Flow 110`)**: `EGDeskVisualWidgets.sys.mjs` Flow Diagram `<rect>`에 `vector-effect="non-scaling-stroke"` + `2.5px` WCAG 1.4.11 토큰 스트로크를 적용해 `78%`/`100%` 배율 전 구간 `24/24` 노드 변 `5.01-6.54:1`을 확보했고, `EGDeskCanvasConnectors.sys.mjs` 병렬 팬아웃 후 SVG `viewBox` 경계를 재계산해 다중 엣지 클리핑을 방지했다.
  - **파일 Git Diff 줄 범위 표기 · Entity Frame 드래그-투-챗 경로 마스킹 · 다크 온톨로지 토큰 분리 (`Flow 113`)**: `EGDeskFileView.sys.mjs`의 모호하던 헝크 헤더(`커밋 3행 <-> 지금 3행`)를 명시적 줄 범위·줄 수(`커밋 3~5번째 줄 (3줄) <-> 지금 3~6번째 줄 (4줄)`)로 교정하고, Entity Frame 휴지 외곽선을 `2.5px solid var(--egd-on-surface-variant)`(`3.65-4.82:1`)로 상향했으며, Entity Frame 드래그-투-챗(`buildEntityFrameChatPrompt`, `resolveCardDropTitle`)에서 `[경로 숨김]` 마스킹과 `.egd-ontology-card` 헤더/배지 `--egdv-onto-*` 토큰 분리를 실측 검증했다.
  - **`1024x700` 사무용 노트북 좌측 사이드독 · 콜드 재시작 여백 · 점진적 노출 Dock 빈 칸 제거 (`Flow 114`)**: 콜드 부팅 직후 `restoreSideDockSession()`이 `ensureCanvasClearsRestoredSideDock()`으로 복원된 캔버스 카드를 좌측 사이드독/`#egd-preset-bag` 바깥으로 자동 정렬(`14-16px` 여백)하도록 보강하고, 상단 `#egd-side-dock-toggle` 활성 2px 링(`6.21:1`), Stack `캔버스로 꺼내기` 1.5px 테두리(`5.01:1`), 하단 Dock 아이콘 대비/선굵기(`5.71-7.17:1`)를 상향했으며, 첫 실행 점진적 노출(`data-egd-pd-workspace="0"`) 시 숨겨진 터미널 버튼이 `42px` 빈 공백을 남기던 `visibility: hidden`을 `display: none`으로 교정해 전 4단계 및 Firefox 콜드 재시작 후 라이브 Gemini 4 Neon 회상(`LAPTOP-NEON-1140`)까지 0 충돌로 검증했다.
- **전방위 회귀 · 내구 · 보안 검증 실적**:
  - **독립 블라인드 시각·모션 검수**: `Flows 85-114` 전 구간 `PASS (P0=0, P1=0)` 포함 누적 **65회 연속 `PASS`** (`Flow 112 v8` MP4 `57.59 dB` / `0.9992`, `Flow 113 v3` MP4 `60.99 dB` / `0.9996`, `Flow 114 v6` MP4 `59.63 dB` / `0.9995`, Focus View `0` 크롬 누수).
  - **Staff Security & Reliability 델타 감사**: `c725fecc..e4c4cc5f` `PASS (P0=0, P1=0)` 및 최종 델타 검증 완료, 16개 핵심 인메모리 + Headless Gecko 스위트 `230/230 PASS`, 동결 계약(`eg-desk-surface.uc.css` `L1..L17856 = 0B`, `egdesk-desk-http.mjs = 0B`, 삭제 파일 `0`, `hygiene-scan.sh = CLEAN`) 100% 충족.
  - **Rust 크레이트 + 내구 + 전체 Node.js 테스트**: Rust `cargo test` `115/115 PASS`, Office PC 내구 벤치마크 `ok: true` (`751.7ms`, 최대 열린 스토어 `16`, 종료 후 `0`, `maxWalBytes: 0`), `Flow 27` 철학 9종 `allOk: true`, `Flow 28` 25-seed 라이브 Gecko 카오스 내구 `350 steps / 270 interruptions / 0 violations` (`firefoxSteadyDeltaMb: -60.6 MB`, `bridgeSteadyDeltaMb: -3.1 MB`), `scripts/*.test.mjs` 534개 스위트(기능 531개 `8,935/8,935 PASS`, 잔여 3건은 Phase 1 이전 기준 커밋 `a6917d55` 고정 스냅샷 비교 테스트).
