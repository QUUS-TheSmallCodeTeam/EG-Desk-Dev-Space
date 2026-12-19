# 대표님 의사결정 브리프: 기본 꺼짐(Default-Off) 7대 성능·입력 플래그 승격 준비 현황

- **작성 기준 커밋**: `e645ff89` (`int/20261217`, Round 2026-12-17 Part I + Part II + Part III 최종 잠금 HEAD)
- **문서 성격**: **읽기 전용 의사결정 브리프** (코드 무변경)
- **거버넌스 확인 (필수 고지)**: **전체 라운드(Part I + Part II + Part III, `507b8830..e645ff89`)에서 기본 꺼짐 플래그를 기본 켜짐으로 전환한 건수는 `0`건입니다.** 아래 7개 플래그 모두 현재 `helper/codex-bridge-server.mjs`에서 `=== 'on'` 조건으로 엄격히 잠겨 있으며, 대표님 승인 전까지 기본값은 변경되지 않습니다.

---

## 1. 한눈에 보는 결론

이미 구현·단위/통합 검증·네이티브 컴파일까지 끝난 **7개의 기본 꺼짐 플래그**가 2개 번들로 묶여 승격 대기 중입니다. 승격 시 `isDefaultOnFlag(...)` 방식으로 전환되므로, 문제가 생기더라도 개별 환경변수에 `=off`만 주면 즉시 기존 경로로 되돌릴 수 있습니다.

| 번들 | 포함 플래그 수 | 핵심 체감 효과 | OS 설정 사전 조건 | 권장 승인 문구 |
|---|---:|---|---|---|
| **Bundle A (팬/줌 성능 5종)** | 5 | 팬/줌 중 타이틀바 찢어짐·`O(N²)` 가림 재계산·스크롤 레일 동기 리플로우·`hidden` 프레임 재생성·제스처 도중 정지 스냅 제거 | **없음 (즉시 안전 적용)** | `"번들 A 승격해"` |
| **Bundle B (입력·트랙패드 2종)** | 2 | 이미 빌드된 119 KB Swift 헬퍼로 트랙패드 3손가락 카드 스크롤 활성화 + 커스텀 스크롤 레일 UI 자동 숨김(`isRailSuperseded()`) | **macOS 3손가락 제스처 충돌 해제 권장** (아래 §3 참조) | `"번들 A/B 승격해"` |

---

## 2. Bundle A: 팬/줌 성능 5종 플래그

Wave 43/50에서 적용한 무조건 패닝/줌 리플로우 제거와 함께 작동해, 카드가 많은 보드에서도 60fps에 가까운 부드러운 카메라 이동을 완성합니다.

| 환경변수 플래그 | 브리지 capability 키 | `codex-bridge-server.mjs` 위치 | 해결하는 체감 문제 |
|---|---|---|---|
| `EGDESK_CARD_CHROME_TRANSLATE` | `cardChromeTranslate` | `L2533` | Layer 2 카드 타이틀바·선택 링·퀵바·스크롤 레일을 `left/top` 대신 GPU 합성 `transform: translate3d`로 이동해 **팬/줌 중 타이틀바 찢어짐(tearing)과 레이아웃 재계산 제거** |
| `EGDESK_CARD_CHROME_OCCLUSION_CACHE` | `cardChromeOcclusionCache` | `L2535` | 순수 패닝 프레임에서 카드 가림(occlusion) 및 오버레이 오클루더 계산을 재사용해 **카드 증가 시 `O(N²)` 가림 재계산 제거** |
| `EGDESK_SCROLL_RAIL_CAMERA_DEFER` | `scrollRailCameraDefer` | `L2541` | 카메라 이동 중 스크롤 레일 메트릭 재측정을 일시 중지하고 캐시 좌표를 투영, 정지(settle) 시 1회만 재측정해 **팬 도중 스크롤 레일 동기 리플로우 제거** (스크롤·리사이즈·내용 변경 시 즉시 무효화) |
| `EGDESK_CARD_CHROME_PARTIAL_SYNC` | `cardChromePartialSync` | `L2543` | 화면 밖 크롬바를 `hidden` 속성 대신 임시 마커 + `visibility`로 숨기고 드래그 시 변경 카드만 부분 측정해 **Gecko `nsIFrame` 파괴/재생성 churn 제거** |
| `EGDESK_PERF_SETTLE_DEFER` | `perfSettleDefer` | `L2476` | 카메라 활공(glide) 중 지연 프레임이 들어와도 제스처 도중 강제 정지 스냅을 실행하지 않고 입력 종료 후 정착(최대 `140ms x 3` 대기)해 **제스처 도중 뚝 끊기는 스냅 현상 제거** |

- **검증 상태**: 각 플래그 전용 단위 테스트 + `scripts/egdesk-m6-onpath-risks.test.mjs`(켬 경로 경계 조건 4건 실측·회귀 시험) 통과. OS 설정 의존성 `0`.

---

## 3. Bundle B: 입력·트랙패드 2종 플래그 (Swift 3손가락 스크롤 + 레일 자동 숨김)

| 환경변수 플래그 | 브리지 capability 키 | 코드 위치 | 동작 요약 |
|---|---|---|---|
| `EGDESK_WHEEL_BY_INPUT` | `wheelByInput` | `codex-bridge-server.mjs:L2547` | 데스크에서 정밀 픽셀 휠(트랙패드 2손가락)은 어디서나 캔버스 패닝, 일반 마우스 휠(줄/페이지)은 포인터 아래 또는 활성 카드 내부 스크롤로 분리 (`Cmd/Ctrl` 줌, Focus, 2분할, Side-Dock 규칙은 유지) |
| `EGDESK_TRACKPAD_THREE_FINGER_SCROLL` | `trackpadThreeFingerScroll` | `codex-bridge-server.mjs:L2509`, `helper/egdesk-trackpad-three-finger.mjs:L36` | 네이티브 Swift 헬퍼를 브리지가 실행해 **트랙패드 3손가락 드래그로 포인터 아래(또는 활성) 카드 내부를 스크롤**하도록 기존 `/events` SSE 스트림(`trackpad.three-finger`)으로 중계 |

### 핵심 연동 사항 및 주의점
1. **이미 컴파일된 Swift 네이티브 헬퍼**:
   - 소스: `apps/firefox-ui-demo/helper-native/trackpad-three-finger/main.swift` (`scripts/build-trackpad-three-finger.sh`)
   - 빌드 완료 바이너리: `apps/firefox-ui-demo/.tmp/bin/egdesk-trackpad-three-finger` (**`119,256 B` / 약 `119 KB`**, `0700`, AppKit 링크 + 런타임 `dlopen` 방식; 추가 빌드 없이 즉시 실행 가능)
   - 보안: Firefox 창이 자기 PID를 `POST /v1/trackpad-three-finger/window`로 보내면 브리지가 `lsof` 피어 검증으로 실제 요청 프로세스 일치 여부를 확인한 뒤 헬퍼를 기동합니다.
2. **커스텀 스크롤 레일 UI 자동 숨김 (`isRailSuperseded()`)**:
   - `overlay/JS/eg-desk-surface.uc.js:L67567` (`isRailSuperseded: () => typeof wheelByInputOn === 'function' && wheelByInputOn() && Boolean(state.trackpadThreeFinger)`) 및 `overlay/resources/EGDeskCardScrollRail.sys.mjs:L1143`에 의해 **Bundle B의 두 플래그가 모두 활성화되면 카드 옆 커스텀 스크롤 레일 UI가 자동으로 숨겨집니다.**
   - 어느 한쪽만 켜면 기존 레일이 안전하게 유지됩니다.
3. **macOS 3손가락 제스처 충돌 주의사항 (`helper/egdesk-trackpad-three-finger.mjs:L25-66`)**:
   - 브리지와 헬퍼는 macOS 시스템 설정을 절대 수정하지 않으며 `defaults read`로 읽기 전용 점검(`GET /v1/trackpad-three-finger`)만 수행합니다.
   - 점검 도메인: `com.apple.AppleMultitouchTrackpad`, `com.apple.driver.AppleBluetoothMultitouch.trackpad`.
   - 아래 3개 설정 중 하나라도 3손가락에 할당돼 있으면(또는 키가 미설정되어 macOS 기본 3손가락 제스처가 살아 있으면) **macOS가 3손가락 이벤트를 먼저 가로챌 수 있습니다**:
     - `TrackpadThreeFingerVertSwipeGesture != 0`: 시스템 설정 -> 트랙패드 -> 추가 제스처 -> **Mission Control / App Expose**가 3손가락으로 설정됨 (권장: **4손가락**으로 변경 또는 끄기)
     - `TrackpadThreeFingerHorizSwipeGesture != 0`: **전체 화면 앱 간 쓸어넘기기 / 페이지 간 쓸어넘기기**가 3손가락으로 설정됨 (권장: **4손가락**으로 변경 또는 끄기)
     - `TrackpadThreeFingerDrag == 1`: 손쉬운 사용 -> 포인터 제어기 -> 트랙패드 옵션 -> **세 손가락으로 드래그하기**가 켜져 있음 (켜져 있으면 3손가락이 좌클릭 드래그로 선점됨)
   - 충돌이 있더라도 앱이 오류로 중단되지 않으며 브리지 로그와 `GET /v1/trackpad-three-finger`의 `settings.ready: false` / `settings.conflicts`로만 정직하게 안내합니다.

---

## 4. 승인 시 수정할 정확한 코드 및 고정(Pinning) 테스트 목록

대표님 승인 시 수정 범위는 아래 파일로 한정되며, 6대 동결 계약(`eg-desk-surface.uc.css` `L1..17856`, `egdesk-desk-http.mjs`, `egdesk-mcp-stdio.mjs`, `EGDeskBrowserChrome.sys.mjs`, `EGDeskProcedureView.sys.mjs` `L65..313`, `egdesk-wiki-adapter.mjs` `L1..331`)은 `0B` 무변경입니다.

### 프로덕션 코드 변경
- **Bundle A**:
  - `apps/firefox-ui-demo/helper/codex-bridge-server.mjs` (`L2476, L2533, L2535, L2541, L2543`): `=== 'on'` -> `isDefaultOnFlag(...)`
  - `apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs` (`L139, L177, L178, L182, L183`): `BRIDGE_COMPOSITION` 주석의 기본값 표기 갱신
- **Bundle B**:
  - `apps/firefox-ui-demo/helper/codex-bridge-server.mjs` (`L2509, L2547`): `=== 'on'` -> `isDefaultOnFlag(...)`
  - `apps/firefox-ui-demo/helper/egdesk-trackpad-three-finger.mjs` (`L36`): `isTrackpadThreeFingerOn`을 default-on + 명시적 opt-out(`off`/`0`/`false`/`no`/`disabled`) 지원으로 전환
  - `apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs` (`L166, L185`): `BRIDGE_COMPOSITION` 주석의 기본값 표기 갱신

### 함께 갱신할 고정(Pinning) 테스트 파일
- **공통 (Bundle A/B 모두)**:
  - `apps/firefox-ui-demo/scripts/egdesk-round-m-off-path.test.mjs` (`L384` `defaultOnKeys` 목록 추가 및 `L388+` opt-out `=off/0/false/no/disabled` 검증 테이블 추가)
- **Bundle A 승격 시**:
  - `apps/firefox-ui-demo/scripts/egdesk-card-chrome-translate.test.mjs` (`L385+` default-off 단언 -> default-on + opt-out 단언)
  - `apps/firefox-ui-demo/scripts/egdesk-card-chrome-occlusion-cache.test.mjs` (`L498-508`)
  - `apps/firefox-ui-demo/scripts/egdesk-card-scroll-rail-camera-defer.test.mjs` (`L470-482`)
  - `apps/firefox-ui-demo/scripts/egdesk-card-chrome-partial-sync.test.mjs` (`L566-578`)
  - `apps/firefox-ui-demo/scripts/egdesk-perf-settle-defer.test.mjs` (`L133-135`)
  - *(영향 확인 전용)* `apps/firefox-ui-demo/scripts/egdesk-card-edge-screen.test.mjs` (`L90`은 `egdesk-round-m-off-path.test.mjs` 전체 키 목록의 `'cardChromeTranslate'` 존재를 확인하므로 전체 목록 유지 시 무수정 통과)
- **Bundle B 승격 시**:
  - `apps/firefox-ui-demo/scripts/egdesk-wheel-by-input.test.mjs` (`L629` 등 default-off 브리지 단언 -> default-on + opt-out 단언)
  - `apps/firefox-ui-demo/scripts/egdesk-trackpad-three-finger.test.mjs` (`L55-76` 기본 꺼짐 `404` / `=== 'on'` 단언 -> default-on + `=off` 시 `404` 검증으로 전환)
  - `apps/firefox-ui-demo/scripts/egdesk-wheel-three-finger-int.test.mjs` (두 플래그 동시 활성화 및 `isRailSuperseded()` 기본 동작 확인)
  - `apps/firefox-ui-demo/helper/egdesk-graceful-exit.test.mjs` (`L211` 주석 및 종료 시 헬퍼 정리 경로 재검증)

---

## 5. 대표님 승인 방법 (1줄 지시)

- 팬/줌 성능 5종만 먼저 기본 활성화: **`"번들 A 승격해"`**
- 팬/줌 성능 5종 + 트랙패드·휠 입력 2종 모두 기본 활성화: **`"번들 A/B 승격해"`**
- 즉시 롤백: 승격 이후에도 문제가 발견되면 해당 환경변수에 `=off`만 지정해 코드 배포 없이 즉시 이전 동작으로 되돌릴 수 있습니다.
