# EG-Desk Input Keycast HUD Design Spec (키 입력 표시 오버레이)

- **Status**: Implemented (Default OFF, Opt-In `egdesk.display.keycast = "shortcuts"`, 2026-12-12)
- **Owner Surface**: EG-Desk Firefox Shell (`apps/firefox-ui-demo/overlay/`)
- **Related Docs**:
  - [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md)
  - [`EGDESK_UIUX_PHILOSOPHY.md`](./EGDESK_UIUX_PHILOSOPHY.md)
  - [`../VIEWPORT_LAYOUT_INTERACTION_MODEL.md`](../VIEWPORT_LAYOUT_INTERACTION_MODEL.md)
  - [`../DESK_SPATIAL_AUDIT.md`](../DESK_SPATIAL_AUDIT.md)
  - [`EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md)
  - [`EGDESK_POV_TIMESERIAL_HARNESS.md`](./EGDESK_POV_TIMESERIAL_HARNESS.md)

---

## 1. 배경 및 목적

EG-Desk는 마우스 중심의 물리적 공간 캔버스(`1동작=1액션`)와 키보드+마우스 콤보(`Shift+드래그`, `⌘+클릭`, `⌘K`, `Esc`, `⌥1`/`⌥2`)를 함께 사용한다. 화면 가장자리에 현재 누르고 있는 키와 커맨드 조합을 간결한 키캡 형태로 표시하는 **Input Keycast HUD**는 두 가지 핵심 가치를 제공한다.

1. **사용자 자기 피드백**: 단축키나 수식키 조합(`⌘`, `⇧`, `⌥`, `⌃`)이 실제로 눌려 인식되고 있는지 즉시 눈으로 확인할 수 있다. 화면 녹화·데모·협업 공유 시에도 별도 외부 앱(KeyCastr 등) 없이 조작 흐름이 전달된다.
2. **멀티모달 AI 영상 리뷰 및 시뮬 QA 정확도 향상**: 사용자 버그 제보 영상이나 헤드리스 시뮬레이션 `.mp4`를 멀티모달 에이전트가 프레임 단위로 검수할 때, 각 프레임 안에서 **"이 시점에 어떤 버튼/키 조합이 눌려 있었는지"**를 직접 판독할 수 있어 오진을 줄이고 원인 분석 속도를 높인다.

---

## 2. 프라이버시 및 보안 기본 계약 (Privacy-First)

Keycast HUD는 화면 녹화·공유 환경에서 동작하므로 **비밀번호·개인 입력 유출 원천 차단**을 최우선 불변 조건으로 둔다.

1. **기본값 OFF (Opt-In)**:
   - 일반 사용자 기본 상태는 **꺼짐(`off`)**이며, 꺼져 있을 때는 DOM 노드 생성 및 전역 키 리스너 오버헤드가 **0**이어야 한다.
   - `설정 > 화면·입력`에서 사용자가 직접 켤 수 있으며, 시뮬레이션·비디오 QA 하네스에서는 전용 pref/플래그로 명시적 활성화한다.
2. **민감 영역 전면 차단 (Zero Echo)**:
   - 포커스가 `input[type="password"]`, API 키/토큰 입력 필드, 인증 카드(`[data-codex-role="auth"]`), 또는 `[data-egd-sensitive-input="true"]` 내부에 있을 때는 **수식키·단축키를 포함한 모든 표시를 즉시 중단하고 기존 HUD를 비운다**.
3. **일반 텍스트 타이핑 비표시 (Command-Only Default)**:
   - 포커스가 일반 편집 영역(`input`, `textarea`, `[contenteditable]`, 채팅 입력창, 메모 본문, 주소창, 검색창)에 있을 때는 일반 문자/한글 조합(IME) 입력을 **절대 에코하지 않는다**.
   - 편집 영역 안에서도 **명령 조합키(`⌘`/`⌃`/`⌥` + 키)**와 **제어 키(`Esc`, `Enter` 전송 등)**만 선택적으로 표시한다.
4. **Allowlist 정규화 토큰**:
   - 자유 문자열을 그대로 렌더링하지 않고 허용 목록(allowlist)에 속한 정규화 키캡 토큰만 DOM `textContent`로 출력한다 (`innerHTML` 전면 금지).
   - 허용 토큰 예시: `⌘`, `⇧`, `⌥`, `⌃`, `Esc`, `Tab`, `Enter`, `Space`, `⌫`, `←`, `→`, `↑`, `↓`, `A-Z`, `0-9`, `[`, `]`, `클릭`, `우클릭`, `드래그`, `휠 줌`.

---

## 3. 표시 범위 및 인터랙션 동작

| 입력 유형 | 표시 방식 | 유지 및 소멸 규칙 |
|---|---|---|
| **수식키 홀드 (`⌘`, `⇧`, `⌥`, `⌃`)** | 눌린 상태의 키캡 필 표시 (`data-held="true"`) | 키를 누르고 있는 동안 유지, 떼면 0.6초 후 자연 소멸 |
| **단축키 콤보 (`⌘ K`, `⌥ 1`, `⌥ ]`, `⇧ ⌘ P`)** | 하나의 결합 칩으로 표시 (예: `[⌘] [K]`) | 약 1.2초 유지 후 페이드아웃 |
| **제어 키 (`Esc`, `Tab`, 방향키)** | 단일 키캡 표시 (`[Esc]`, `[Tab]`) | 약 1.0초 유지 후 페이드아웃 |
| **키보드 + 마우스 콤보 (`⇧ + 드래그`, `⌘ + 클릭`, `Space + 드래그`)** | 수식키 + 물리 동작 라벨 결합 표시 (`[⇧] [드래그]`) | 드래그 종료 시점까지 유지 후 0.8초 뒤 소멸 |
| **연속 반복 입력** | 동일 키 연속 입력 시 별도 줄을 쌓지 않고 `×2`, `×3` 배지로 압축 | 최대 동시 표시 칩 **2개** (최신 입력 우선) |
| **창 포커스 이탈 (`blur` / `visibilitychange`)** | 눌린 수식키 상태 즉시 초기화 (고착 방지) | 즉시 숨김 |

---

## 4. 시각 · 레이아웃 · 접근성 계약

1. **화면 배치 및 Zero-Collision**:
   - 기본 위치: 뷰포트 **하단 우측 가장자리** (`bottom: 16px; right: 16px`).
   - 우측 사이드독 열림(`:root.egd-side-dock-open:not(.egd-side-dock-collapsed, .egd-side-dock-left)`) 시 `right: calc(var(--egd-side-dock-right-offset, clamp(320px, var(--egd-side-dock-width, 420px), 50vw)) + 16px)`로 자동 이동하여 사이드독과 **0px 겹침**.
   - 좁은 뷰포트(`1024×768`)에서는 하단 독(`#egd-dock`) 및 좌측 줌 컨트롤(`#egd-zoom-indicator`) 위로 안전하게 분리 (`bottom: 68px` 또는 우측 상단 자원 필 하단 클램프)하여 크롬 충돌 0px 보장.
2. **입력 완전 투과**:
   - `pointer-events: none; user-select: none;` 고정. HUD 아래 카드 클릭, 엣지 포트(`○`) 드래그, 스냅 미리보기 동작을 단 1px도 방해하지 않는다.
3. **디자인 토큰 및 WCAG AA 준수**:
   - 모든 스타일은 `apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css`의 `EGD-DESIGN-VIRTUAL` 블록 내부에 작성한다 (`L1..L17856` 동결 구간 무수정, `!important`·원시 색상 리터럴·`backdrop-filter` 금지).
   - 라이트·다크·고대비(`prefers-contrast: more`, `forced-colors: active`) 전 환경에서 텍스트 대비 **>= 4.5:1** 충족 (`--egd-surface-elevated`, `--egd-on-surface`, `--egdv-edge-soft` 사용).
   - `prefers-reduced-motion: reduce` 및 `화면·입력 > 항상 줄이기` 설정 시 페이드/슬라이드 전환을 즉시 스냅 처리한다.
   - 스크린 리더 방해를 막기 위해 `aria-hidden="true"`를 부여한다 (시각 보조 및 영상 리뷰 전용 레이어).

---

## 5. 향후 구현 아키텍처 및 검증 계획

### 5.1 권장 모듈 분리
1. **순수 상태·포맷 모델**: `apps/firefox-ui-demo/overlay/resources/EGDeskInputKeycast.sys.mjs`
   - allowlist 키 정규화, 민감/편집 대상 필터(`classifyKeycastTarget`, Shadow DOM `composedPath` 지원), 반복 입력 압축, 콤보 상태 머신(hold/release/fade).
   - 브라우저 DOM 없이 Node `node:test`로 100% 결정적 단위 테스트 가능.
2. **Surface 마운트**: `apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`
   - `#egd-keycast-hud` 단일 컨테이너 지연 마운트 (설정이 켜질 때만 리스너 등록, 끌 때 완전 해제).
   - 캡처 단계(`capture: true`) 리스너로 `stopPropagation()`된 카드 단축키(`Esc`, `⌘K`, `⌥1` 등)도 누락 없이 포착.
3. **설정 UI 연동**: `apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js` (`readKeycastMode`/`saveKeycastMode`, `displayResetRow`) + `EGDeskDisplaySettings.sys.mjs`
   - `설정 > 화면·입력`에 `키 입력 표시` 토글 (`끔(기본)` / `단축키·콤보 표시`)을 제공하고 `egdesk.display.keycast` pref로 영속화.
   - `데이터와 초기화 > 화면 설정 초기화` 클릭 시 `saveKeycastMode('off')`로 기본 꺼짐 상태까지 함께 복원.
4. **QA 비디오 하네스 연동**:
   - 격리 헤드리스 녹화 스크립트에서 `egdesk.display.keycast = "shortcuts"` 옵션을 켜서 모든 시뮬 `.mp4` 프레임에 입력 키캡이 자연스럽게 기록되도록 연동.

### 5.2 구현 완료 수용 기준 (Acceptance Gates)
- [x] 비밀번호/API 키/Shadow DOM 민감 입력/일반 채팅·메모 타이핑 시 HUD가 **0회** 노출됨을 단위 테스트(`scripts/input-keycast-hud.test.mjs`, `scripts/wave5-security-concurrency-audit.test.mjs`) + 실사 Gecko로 검증
- [x] `⌘K`, `Esc`, `Space`, `Tab`, 방향키, `⌥1`, `Shift+드래그`, `창 blur 후 고착 해제` 동작 단위 테스트 통과
- [x] `1024×768`~`1440×900` 라이트/다크/고대비 + 우측 사이드독 환경에서 `0px` 크롬 충돌 및 WCAG AA(`>= 4.5:1`) 통과 (Blind Visual Auditor 6-Cell Matrix `PASS`)
- [x] 실제 헤드리스 `.mp4` 녹화 영상(Flow 18)에서 키캡이 프레임별로 선명히 판독됨을 Blind Visual Auditor 육안 검증 완료
