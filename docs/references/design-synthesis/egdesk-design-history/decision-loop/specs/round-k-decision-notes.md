# 라운드 j 이후 결정 메모 (Main, 2026-11-30 18:30 KST)

라운드 j 결과 main = 990eed92(코드 2e0b8279 + 문서). 새 플래그는 모두 기본 꺼짐, 사용자 EG-Desk는 꺼진 채 실행 중.
아래는 owner 결정이 필요한 것과, 정해지면 바로 할 수 있는 변경 범위다. 근거는 LEDGER 라운드 j 절.

## 1. 새 문구 승인
- 목록: 'Board <이름>(으)로 이동'(EGDeskPlaceNav PLACE_NAV_TEXT), '이 장소의 주제'·'온톨로지에서 열기'·시점 표기(EGDeskPlaceTopics/egdesk-place-topics PLACE_TOPIC_TEXT), '반영 중…'·'반영했습니다'(EGDeskMembrainOntology MEMBRAIN_TEXT), 계획 변경 확인 문장(egdesk-membrain-ontology MEMBRAIN_CHANGE_TEXT), 라운드 i 'Agent 두기' 문구(L65 목록).
- 기존 문구 수정 1건: 레일 aria-label 조사('전산로'→'전산으로'), 플래그와 무관하게 적용됨(계약서 요청).
- 변경 범위: 상수 한 곳씩. 시험은 상수 값을 비교하므로 함께 고친다.

## 2. 개인 설정에서 플래그 켜기
- 대상: EGDESK_BOARD_DRAW, EGDESK_BOARD_AGENTS, EGDESK_PLACE_CONTEXT, EGDESK_PLACE_TOPICS, EGDESK_MEMBRAIN_ONTOLOGY.
- 켜면 생기는 외부 전송: 3번(결정 모델 제공자). MemBrain 본문은 구독 엔진(유료 API 아님).
- 권장: 3번을 정한 뒤 켠다.
- 함께 정할 것: 플래그를 다시 끄면 이미 그린 Board는 어떻게 보일지. 지금은 저장된 agenda.region·parentBoardId로 그린 영역·중첩·저장 위치를 계속 쓰고, 그리기·제목 끌기만 꺼진다(라운드 i 검토 #3). 선택지: (a) 그대로(데이터가 있으면 보임) (b) 꺼지면 예전처럼 구성원 경계 영역으로.

## 3. 결정 모델 제공자로 가는 장소 글
- 지금: place 후보 요약에 경로 제목, 카드 이름(로그인된 페이지 제목·주소 단어 포함), 메모, '이 장소의 주제' 줄이 들어간다(egdesk-decision-candidates placeCandidates, boardSearchText).
- 선택지: (a) 그대로 (b) Board 이름·경로·주제 줄만 보내고 카드 이름·메모는 뺌 (c) 장소 층 끔.
- (b) 변경 범위: placeCandidates의 summary를 경로+주제 줄로 줄이고, loadText(엔진에 가는 글)는 그대로 둘지 따로 정함. 시험: place-context, place-candidate-text 기대값.

## 4. 계획 변경 확신 기준
- 지금 transition 0.85(egdesk-decision-questions). 실측(Gemini): 자연 문장 0.843·0.826·0.810 → 제안 없음, 짧고 분명한 문장 0.90·0.947 → 제안.
- 선택지: 유지 / 전이만 0.80 / 0.75. 사람이 확인하므로 잘못된 제안의 비용은 '닫기' 한 번.
- 변경 범위: 기준값 한 줄 + 보정 기록(calibration) 확인.

## 5. 온톨로지 자기 설명 문서가 자료·주제 칸을 차지
- 실측: Time Facet, Time Axis, Time-Sliced Flat Deck, Structured Output 같은 문서가 붙어 주제 칩 4칸 중 2칸을 씀. 한 턴은 place 항목이 8개 한도(over_item_limit)에 밀려 빠짐(밀리는 순서는 결정 모델 확률).
- 선택지: (a) 그대로 (b) 온톨로지의 설명층(layer가 schema/facet/axis/view 같은 것) 문서를 턴 전 후보에서 뺌 (c) 주제 기록에서만 뺌.
- (b)는 후보 범위(권한 범위와 같은 성격)의 결정이지 결정 모델 판단 대체가 아니다. 변경 범위: candidatesFromOntologyGraph의 층 필터 + 시험.

## 6. 계획 '변경'이 글만 고침
- 지금 kind 'change'는 계획 스냅샷 본문만 고친다. NAS로 바꿔도 계획 스냅샷의 occurrence(서버랙 instance_of)는 그대로라 글과 구조가 어긋난다.
- 선택지: (a) 글만 (b) MemBrain이 구조도 고침: 결정 모델이 '바뀐 개념'(서버랙→NAS)을 고르고, store가 occurrence 행을 바꾸는 쓰기 경로(같은 트랜잭션·기록·되돌리기)를 더함. 새 개념(NAS)이 그래프에 없으면 개념 노드 추가까지 필요 → 범위 큼 (c) 옛 계획은 과거(cancelled/superseded)로, 새 계획 스냅샷 생성(새 id, continuesFrom).
- 권장 (b), 단 첫 단계는 '그래프에 이미 있는 개념으로의 교체'만.

## 7. 대화 흐름 이동 방식
- 지금: 결정 모델이 붙인 Board가 지금 Board가 아니면 답 아래 칩. 누르면 이동(레일과 같은 switchAgenda, 카메라가 그 영역을 보이게 옮김; 실창 확인).
- 선택지: 칩(지금) / 자동 이동 + '돌아가기' 칩. 자동 이동은 입력 중 화면이 움직이는 위험.

## 8. Board Thread를 Board에 묶기
- 지금: Board Thread는 그룹 대화이고 Board와 무관. 장소는 채팅 카드가 든 Board(placeBoardId, dockMode canvas일 때만). 오른쪽 패널로 옮기면 장소가 없어짐.
- 선택지: (a) 지금처럼 카드 위치 (b) Board Thread 기록에 boardId 저장(만들 때·옮길 때), 장소는 그 값 우선.
- (b) 변경 범위: chat store의 thread 메타(버전 그대로, 기존 JSON 칸), sendBoard가 placeBoardId를 thread 값으로, 화면 표시('A사 Board 대화'). 만드는 길(지금은 DM 메시지 옮기기뿐)도 함께 정해야 함.

## 9. Board 대화에서 꺼지는 결정 모델 기능 6개
- 주제 답 재사용·주제 저장·지난 발언·장부 근거·빠른 경로·눈치 브라우저. DM 상대·행별 허락에 묶여 있어 Board에서는 꺼짐(body.boardId 조건).
- 선택지: 계속 끔 / Board 단위 허락(누가, 어떤 범위로)을 만들어 켬. 허락 화면이 새로 필요.

## 10. MemBrain 쓰기 가정
- 스냅샷 id 유지(company-server@future가 현재가 되어도), 변경 기록은 그래프 envelope의 membrainLog(최근 200), 작업 기록은 메모리(최근 50), 제안 30분, 닫기는 메모리라 다시 열면 되살아남, 반영된 턴은 다시 묻지 않음(applied).

## 결정과 무관하게 남은 것(관찰)
- 부모 Board를 닫아도 자식 Board는 열린 채 남는다(열 때는 함께 열림).
- 가까운 배율에서는 Board 머리줄(이름·칩)이 영역 맨 위 구성원 카드에 가릴 수 있다(기존 배치).
- purge된 Board에 남은 채팅 카드가 턴을 마치면 주제 기록이 다시 생길 수 있음(검토 #1, 낮은 가능성).
- EGDeskFocusNavigation 툴팁·EGDeskWorkPlacement.placeSurface는 앱에 연결되면 같은 setTimeout 결함이 생김(지금은 미사용).
