# EG-Desk Interleaved Chaos & Multi-State Video QA Protocol (복합 인터리브 시뮬 · 영상 리뷰 규약)

- **Status**: Active QA & Design Review Protocol (2026-12-11)
- **Owner**: EG-Desk Surface Engineering & Visual QA
- **Related Docs**:
  - [`../DESK_SPATIAL_AUDIT.md`](../DESK_SPATIAL_AUDIT.md)
  - [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md)
  - [`EGDESK_INPUT_KEYCAST_HUD.md`](./EGDESK_INPUT_KEYCAST_HUD.md)
  - [`../VIEWPORT_LAYOUT_INTERACTION_MODEL.md`](../VIEWPORT_LAYOUT_INTERACTION_MODEL.md)

---

## 1. 왜 단독 체크리스트 리뷰가 부족한가

기존의 선형 시뮬레이션(`시뮬 A 실행 -> 리셋 -> 시뮬 B 실행 -> 리셋 -> 시뮬 C`)은 각 기능이 깨끗한 빈 화면에서 단독으로 동작하는지만 확인한다. 그러나 실제 사용자는 앱을 단위 테스트처럼 쓰지 않는다:

- **작업 A**를 하다가 팝오버나 투어를 닫지 않은 채 **작업 B**로 넘어가고,
- **작업 B**가 진행되는 도중에 갑자기 단축키로 **작업 C**를 호출하며,
- 바로 그 순간 **백그라운드 D**(자원 폴링, 브리지 일시 끊김, 알림, 열린 사이드독, 다크모드 전환)가 겹친다.

실제로 2026-12-11 검수에서 16편의 단독 흐름 영상이 모두 통과한 직후에도, 단 1편의 복합 인터리브 카오스 영상(`Flow 17`)만으로 **z-index 역전(`⌘K`·보드 스위처 파묻힘), Focus Split 오버레이 누수, `Esc` 스택 납치 등 6건의 실사용 결함**이 즉시 노출되었다.

따라서 앞으로 EG-Desk의 모든 시뮬레이션 및 `.mp4` 영상 디자인 리뷰는 **단독 체크리스트 대신 복합 인터리브 · 끼어들기 · 다중 상태 겹침 시나리오**를 기본 규약으로 삼는다.

---

## 2. 필수 실행 원칙 (Interleaved Chaos Rules)

1. **중간 리셋 금지 (No Clean-Room Reset Between Steps)**:
   - 한 흐름 안에서 A -> B -> C -> D로 넘어갈 때 앞 단계의 팝오버·메뉴·사이드독·투어·드래그 상태를 의도적으로 정리하지 않은 채 다음 액션을 끼워 넣는다.
2. **전 쌍(Pairwise) 겹침 & 최상위 레이어 실측**:
   - 각 전이 프레임마다 화면에 동시에 떠 있는 모든 오버레이(`#egd-desk-rail`, `#egd-side-dock`, `#egd-desk-minimap`, `#egd-rail-search-results`, `#egd-agenda-switcher`, `#egd-resource-detail`, `.egd-brief-spatial-tour-hud`, `#egd-dock`, `#egd-zoom-indicator`, `#egd-preset-bag`, `#egd-focus-split-divider`, `#egd-focus-capsule`)의 bounding rect, computed `z-index`, 쌍별 겹침 면적(`px^2`), 그리고 겹침 지점의 `elementFromPoint` 최상위 요소를 자동 기록한다.
3. **반드시 멀티모달 육안 시청 (`.mp4` + 키프레임 PNG)**:
   - `1280x800` (및 좁은 `1024x768`) 헤드리스 Gecko에서 `8 fps` H.264 `.mp4`를 녹화하고, 에이전트가 영상 프레임과 핵심 충돌 PNG를 직접 눈으로 판독한다.
   - `EGDESK_INPUT_KEYCAST_HUD.md` 구현 이후에는 녹화 시 Keycast HUD를 활성화하여 매 프레임에 눌린 키(`⌘K`, `Esc`, `⇧+드래그` 등)가 화면에 직접 찍히도록 한다.
4. **서사형 리뷰 보고 (Narrative Format Only)**:
   - `"A check PASS, B check PASS"` 식의 나열을 금지한다.
   - 대신 **"A를 하다가 안 닫고 B로 넘어가는 도중에 갑자기 C를 눌렀더니, 화면 구성이 이렇게 꼬였고 백그라운드 D와 이렇게 겹쳤다"** 형태로 시간순 상태 전이와 실제 사용자 체감(클릭 불가, 입력 가림, `Esc` 여러 번 눌러야 탈출 등)을 서술한다.

---

## 3. 표준 복합 카오스 시나리오 묶음

매 릴리즈·대규모 UI 수정 시 아래 4종 복합 시나리오를 기본으로 돌린다.

| 시나리오 | 인터리브 순서 (`A -> mid-B -> sudden C + bg D`) | 핵심 검증 포인트 |
|---|---|---|
| **Chaos-1 · 팝오버 전쟁** | `Prezi 투어 + 자원 팝오버` 열린 채 -> `520px 사이드독 + 미니맵` 오픈 -> 닫지 않고 즉시 `⌘K` 검색 -> 다크모드 실시간 전환 -> `보드 스위처` 오픈 | 일시 팝오버(`⌘K`/스위처/자원)가 미니맵·사이드독 위에 뜨는지, 상호 자동 닫힘이 동작하는지, 투어 HUD가 사이드독을 침범하지 않는지 |
| **Chaos-2 · Focus Split 누수 & `Esc` 스택** | 팝오버·컨텍스트 메뉴·Prezi 투어·미니맵이 떠 있는 채 -> 곧장 `50/50 Focus Split` 진입 -> 분할선 드래그/좌우 전환 -> `Esc` 키로 탈출 | Focus Split 위로 고아 오버레이가 누수되지 않는지, `Esc` 1회로 의도한 대로 탈출하는지, 종료 후 원래 책상 상태가 정상 복구되는지 |
| **Chaos-3 · 작업 도중 백그라운드 장애** | `50/50 Focus Split` + 터미널 + 온톨로지 + 자원 팝오버 열린 상태에서 -> 브리지 프로세스 `SIGTERM` 중단(3초) -> 조작 시도 -> 브리지 재기동 | 크래시/콘솔 에러 0건, 중단 중 거짓 잔류 수치 제거, 재기동 후 채팅·터미널·자원 링·온톨로지 자동 복구 여부 |
| **Chaos-4 · 드래그 중 인터럽트 & 리사이즈** | 카드 드래그/연결점(`○`) 고무줄 드래그 도중 -> `Esc` 취소 / 창 포커스 이탈(`blur`) / 뷰포트 `1280 -> 1024` 축소 / 테마 전환 | 고착된 드래그 고스트·고무줄 선 잔류 0건, 좁은 화면 크롬 충돌 0px |

---

## 4. 목표 z-index 계층 및 오버레이 수명 계약 (Target Architecture)

복합 충돌을 구조적으로 방지하기 위한 표준 레이어 계층과 수명 규칙이다.

| 계층 | z-index 대역 | 대상 요소 | 수명 및 배타 규칙 |
|---|---|---|---|
| **Layer 1 · Canvas & Cards** | `< 100000` | 일반 카드, Entity Frame, Spatial Brief | 캔버스 월드 내부 |
| **Layer 2 · Focus Split Chrome** | `100070 ~ 100079` | `#egd-focus-split-divider`, `#egd-focus-capsule` | Focus/Split 진입 시 Layer 5 일시 팝오버 및 Prezi 투어 HUD를 일괄 정리 |
| **Layer 3 · Docked Persistent Chrome** | `100080 ~ 100089` | `#egd-side-dock`, `.egd-brief-spatial-tour-hud` | 투어 HUD는 사이드독 폭만큼 중앙 보정(하단 `#egd-dock`과 동일) |
| **Layer 4 · Persistent Floating Helper** | `100090 ~ 100099` | `#egd-desk-minimap` | 우측 사이드독 열림 시 좌측 `16px` 이격 |
| **Layer 5 · Top Bar Shell** | `100110` | `#egd-desk-rail` | 최상단 고정 바 |
| **Layer 6 · Transient Rail Popovers** | `100120 ~ 100130` | `#egd-rail-search-results` (`⌘K`), `#egd-agenda-switcher`, `#egd-resource-detail` | 항상 `sideDock`·`minimap`·`presetBag` 위에 렌더링. **상호 배타**: 하나가 열리면 다른 Layer 6 팝오버는 자동 닫힘 |

---

## 5. 기준 실사 카오스 검수 백로그 (`f8b7e6d0` · Flow 17, 2026-12-11)

`f8b7e6d0` 기준 `Flow 17` 인터리브 카오스 영상에서 확인된 6건의 복합 결함을 다음 패치 백로그로 공식 기록한다.

1. **[P0 · z-index 역전] `⌘K` 검색창(`z=99998`) 파묻힘**: 미니맵(`z=100090`)이 상단 절반(`63,333 px^2`)을 덮고, 520px 사이드독(`z=100080`)이 우측 `90px`(`39,330 px^2`)을 가림.
2. **[P1 · z-index 역전] 보드 스위처(`z=99997`) 파묻힘**: 미니맵이 우측 `41px`(`9,225 px^2`, `...` 버튼 포함)을 가리고 좌측 프리셋 가방(`z=99999`)이 좌측 `8px`을 겹침.
3. **[P1 · 상호 배타 누락] 자원 팝오버(`#egd-resource-detail`) 잔류**: 사이드독·미니맵·`⌘K`·보드 스위처가 열려도 자동 닫히지 않고 사이드독 위(`139,380 px^2`)를 계속 덮음.
4. **[P0 · Focus Split 누수] 고아 오버레이 2종 침범**: `50/50 Focus Split` 진입 시 `#egd-agenda-switcher`(분할선이 몸통을 세로 관통)와 `.egd-brief-spatial-tour-hud`(채팅 입력창 위를 정통으로 덮어 입력 방해)가 그대로 잔류.
5. **[P1 · 입력 스택 납치] `Esc` 3회 필요**: 누수된 투어 HUD(1회)와 보드 스위처(2회)가 `Esc`를 가로채어 Focus Split 종료까지 `Esc`를 3번 눌러야 함.
6. **[P2 · 오프셋 & 부분 복구]**: `.egd-brief-spatial-tour-hud`가 520px 사이드독 안으로 `3px` 침범; 브리지 재시작 후 터미널 카드 자동 재연결 미수행(수동 클릭 필요) 및 일부 자원 링 복구 지연.

### 다음 세션 1차 패치 수용 기준
- [ ] 위 6건 수정 후 `Flow 17` 복합 카오스 영상 재촬영에서 Layer 6 팝오버 가림 `0 px^2`, Focus Split 누수 `0`건, `Esc` 1회 정상 탈출, 콘솔 에러 `0`건 육안 확인
- [ ] 기존 1,055개 전수 테스트 `0 FAIL`, CSS `L1..L17856` 0B 동결, `hygiene-scan.sh` CLEAN 유지
