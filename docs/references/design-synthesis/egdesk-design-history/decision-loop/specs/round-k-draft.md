# 라운드 k 초안 (결정 전 준비, Main 2026-11-30 18:50 KST)

전제: owner가 round-k-decision-notes.md의 결정을 내린 뒤에만 시작한다. 아래 레인은 권장안을 따랐을 때의 범위다. 기준은 main cf76395d(코드 cc4e9569).
공통 규칙은 라운드 j 계약서와 같다(플래그 기본 꺼짐, user_version 그대로, 새 문구 상수, 사용자 실제 데이터 읽기 전용, 실제 엔진 호출 금지 시험, push 금지, 커밋 1~3개).
라운드 j 교훈(레인 시험만으로는 못 잡음): 화면 코드는 격리 실창에서 반드시 확인한다. 특히 render 블록의 선언 순서, .sys.mjs의 맨 전역(범위 시험이 있음), 복원보다 늦게 오는 capability, 구성원 카드에 가려지는 배치.

## 결정에 따라 생길 레인

- K1 장소 글 줄이기(결정 3=b): placeCandidates의 summary를 경로 제목 + '이 장소의 주제' 줄로 줄이고 카드 이름·메모를 뺀다. loadText(엔진에 가는 글)는 따로 결정. 시험: place-context, place-candidate-text, place-topics 기대값. 실창: 결정 모델 판정값이 크게 떨어지지 않는지(place 항목 확신) 비교.
- K2 전이 기준(결정 4): transition만 0.80. 실창 문장 3개(0.843, 0.826, 0.810이던 것)로 제안이 뜨는지, '점심 뭐 먹지' 같은 무관 문장에 안 뜨는지.
- K3 설명층 문서 제외(결정 5=b): candidatesFromOntologyGraph에서 온톨로지 자기 설명 층(schema·facet·axis·view 계열 layer 값은 graph.json에서 확인)을 턴 전 후보에서 뺀다. 창·온톨로지 자체는 그대로. 시험: 후보 목록, 주제 기록.
- K4 MemBrain 구조 쓰기 1단계(결정 6=b): 결정 모델이 '바뀐 대상'(그래프에 이미 있는 개념끼리, 예: 서버랙→NAS가 있으면)을 고르고, store가 계획 스냅샷의 occurrence 대상 개념을 바꾸는 쓰기(applySnapshotTransition kind 'retarget' 또는 change에 occurrence 패치)를 한 트랜잭션·기록·되돌리기로. 새 개념 만들기는 범위 밖.
- K5 Board Thread 묶기(결정 8=b): thread 메타에 boardId(기존 JSON 칸), 만들 때·옮길 때 기록, sendBoard의 placeBoardId는 thread 값 우선, 화면 표시. 만드는 길(채팅 목록에 Board 대화 만들기) 문구 승인 필요.
- K6 Board 단위 허락(결정 9): 허락 저장 자리(Board 본문 agenda.consent? 또는 별도), 화면, 6개 기능의 조건을 body.boardId → 허락 확인으로.

## Main 확인 순서(공통)
1. 레인 커밋 → int/k 통합 → gate-d.sh(기준 fail 1: fixture 서버; real-engine-flow firstNoteMs는 부하 때 불안정).
2. 격리 실창(iso-start.sh, ISO_* 플래그): 기능 확인 + 재시작 직후 확인 + 플래그 끔 화면 요약 비교(dom-summary.js).
3. 문서, main 반영·푸시(검사 3종 0), 사용자 앱 일반 모드 복원.
