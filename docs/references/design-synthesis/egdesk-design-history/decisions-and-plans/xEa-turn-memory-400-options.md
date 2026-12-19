# Turn-Memory의 400장 제한: 무엇을 바꿀지

대상: `d3b03d85`의 제품 브리지. 아래 `파일:줄`의 공통 경로는 `apps/firefox-ui-demo/helper/`다. 선택지의 작업량은 1인 구현·회귀시험 기준 추정이지 측정값이 아니다.

**결정 제안: 400은 유지하고 누락을 구분해 기록한다.** 지금 제품에서 오래 사용한다고 400장에 닿지는 않는다. 그보다 작은 출처별 한도가 턴마다 먼저 작동한다. 오래된 기억을 실제 답에 다시 쓰게 하는 것은 한도 표시와 별도의 결정이다. (`egdesk-turn-memory-wiring.mjs:63-74`, `egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:229-263`)

## 현재 무엇이 잘리는가

- **공통 빌더:** 기본값과 제품 호출값 모두 400. 원시 입력 **앞 400개만** 가져온 다음 유효성과 중복 ID를 검사한다. 앞쪽에 잘못된 항목이 있어도 뒤에서 보충하지 않는다. 400번째는 들어가고 401번째부터 제외된다. 전역 시간 정렬이 없으므로 ‘오래된 것부터’도 ‘새것부터’도 아니다. 출처 병합 순서는 온톨로지 → 선택 자료·보드 → 발화 → 대화쌍 → 저장 페이지다. (`egdesk-wiki-reconstruction.mjs:75-82`, `egdesk-wiki-adapter.mjs:229-261`, `egdesk-decision-candidates.mjs:96-105`)
- **신호:** `droppedPages`는 앞 400개 안의 무효·중복만 센다. 남은 페이지에서 누락 대상을 가리킨 링크는 `droppedLinks`로 잡힐 수 있지만 원인은 구별할 수 없다. `wiki.adapter.dropped`는 같은 경고 객체이고, 출처별 `counts`도 대개 출처 제한 적용 후의 수다(저장 페이지 수는 마지막 100개 절단 전). 사용자나 응답 에이전트에 400 초과를 알리는 전용 신호가 없다. 재구성 영수증의 `unscanned`는 **이미 빌드된 위키** 안의 스캔 예산 누락이라 대용할 수 없다. (`egdesk-wiki-reconstruction.mjs:75-98`, `egdesk-wiki-adapter.mjs:229-236`, `egdesk-wiki-adapter.mjs:259-263`, `egdesk-wiki-reconstruction.mjs:262-273`, `egdesk-wiki-reconstruction.mjs:301-311`, `codex-chat-runtime.mjs:8735-8748`)
- **저장과 분리:** 초기 빌드의 400 절단은 읽기용 인메모리 뷰만 제한하며 원본을 삭제하지 않는다. 단, 별도 쓰기 저장소에는 페이지 200건·판독 200건·256 KiB 상한이 있고, 정규화는 뒤쪽을 유지하며 저장 재시도 때 앞 항목을 제거할 수 있다. 이 별도 보존 한도를 400으로 오인하면 안 된다. 빌드 후 `add`는 가득 차면 `null`; 쓰기 경로는 영속화 후 `add`하므로 향후 경계를 올리거나 채울 때 디스크 반영 후 실패 응답도 시험해야 한다. (`egdesk-wiki-adapter.mjs:7-15`, `egdesk-wiki-adapter.mjs:102-103`, `egdesk-wiki-adapter.mjs:135-159`, `egdesk-wiki-reconstruction.mjs:75-82`, `egdesk-wiki-reconstruction.mjs:98-106`, `egdesk-turn-memory.mjs:440-447`)

## 언제 걸리는가

**제품 스냅샷에서 400 도달까지: 해당 없음.** 전체 대화 누적량도, 디스크에 있는 페이지 총량도 아니다. 한 번의 `wiki()`가 아래 다섯 입력을 다시 조립하며 합계의 보수적 상한은 **120 + 40 + 12 + 24 + 100 = 296장**이다. 296이 관측된다는 뜻은 아니다. 권한·자료 유무·참조 해석·대체·중복 검사로 실제 수는 더 작을 수 있다. 따라서 일평균 사용량이나 백업 개수를 대입할 이유가 없다. (`codex-bridge-server.mjs:632-636`, `egdesk-turn-memory-wiring.mjs:63-74`, `egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:229-263`, `egdesk-wiki-reconstruction.mjs:75-82`)

- 온톨로지 **120**: 그래프 스냅샷이나 노드가 후보 한 건이다. 그래프 순으로 만든 후보 중 페이지로 변환되는 앞쪽부터 유지한다. 날짜순 120개가 아니다. (`egdesk-context-setup.mjs:748-768`, `egdesk-context-setup.mjs:768-798`, `egdesk-wiki-adapter.mjs:34-56`)
- 선택 자료·보드 **합쳐서 40**: 선택·첨부 자료 한 후보가 한 장이며, 현재 보드는 보드 본문 전체로 후보 한 건을 만든다. 카드 한 장마다 한 페이지가 아니다. 선택 자료가 먼저이므로 유효한 선택 후보 40개가 차면 뒤 보드도 빠질 수 있다. (`egdesk-decision-candidates.mjs:25-50`, `egdesk-decision-candidates.mjs:63-76`, `egdesk-decision-candidates.mjs:96-105`, `egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:34-51`)
- 발화 **12**: 유효 발화 레코드(사용자나 에이전트 메시지) 한 건이 한 장. 입력의 마지막 12건을 유지한다. 같은 대화에서 양쪽 발화가 빠짐없이 순서대로 공급되면 6왕복분이고, 7번째 왕복부터 앞쪽 발화가 밀린다. 일수 추정이 아닌 조건부 환산이다. (`egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:58-80`)
- 대화쌍 **24**: 사용자 말과 답이 모두 있는 주제 저장소의 한 쌍이 한 장. 유효한 최근 24쌍만 유지하므로 25번째 쌍이면 처음 쌍이 이 경로에서 제외된다. 같은 턴이 발화와 대화쌍으로 서로 다르게 표현될 수 있다. (`egdesk-wiki-adapter.mjs:63-76`, `egdesk-wiki-adapter.mjs:83-97`)
- 저장 페이지 **100**: 쓰기가 수락한 기록 한 건. 현재 범위에 해당하고 본문 또는 해석 가능한 참조가 있는 후보의 마지막 100개를 유지한다. 원 발화를 대체하는 참조는 그 발화를 두 번 세지 않도록 처리한다. 판독·상태 갱신은 기존 페이지에 얹으며 별도 페이지가 아니다. (`egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:197-213`, `egdesk-wiki-adapter.mjs:239-261`)

## 선택지

1. **한도 유지 + 어느 단계에서 빠졌는지 기록 (추천).** 정상 답변·저장·선택 순서는 그대로. 전역 초과, 출처 창 초과, 잘못된 입력·중복, 재구성 예산 부족을 별도로 센다. 사용자가 확인할 때와 에이전트가 자료의 완전성을 판단할 때에는 권한 안에서 확인된 누락 여부만 제공한다. 다른 DM/보드의 존재·수량, 원문·ID는 보내지 않는다. 읽지 않은 입력을 세려고 본문 전체를 추가 로드하지 말고, 상류가 개수를 주지 않으면 미확인으로 둔다. 문구와 이름은 사용자 승인 필요. **저장·성능:** 내용 저장·추가 모델 호출 없이 카운터만. **위험:** 전체 입력 수를 권한 확인 전 그대로 노출하거나 중복을 초과로 잘못 알림. **시험:** 399/400/401, 앞쪽 무효·중복, 출처 100/101, 취소된 동의·다른 DM에서 누락 여부 비노출, 스캔 영수증과 중복 집계 없음. **플래그:** 내부 진단은 불필요, 사용자 표시·모델 입력은 승인·검증 전 기본 꺼짐. **작업량:** 내부 0.5~1인일, 전달 경로 포함 2~3인일 추정. 설계 근거: `egdesk-wiki-adapter.mjs:229-263`, `egdesk-wiki-reconstruction.mjs:75-94`, `egdesk-wiki-reconstruction.mjs:120-128`, `egdesk-wiki-reconstruction.mjs:262-273`, `egdesk-wiki-reconstruction.mjs:301-311`, `codex-chat-runtime.mjs:8701-8708`.

2. **한도 상향.** 400만 올리면 현재 사용자가 보는 차이가 없다. 실제로 더 읽게 하려면 부족하다고 확인된 출처의 창을 먼저 늘려야 한다. 저장 정책까지 바꾸지 않는 한 이미 보존 한도로 사라진 기록은 복구되지 않는다. **저장·성능:** 읽기 창만 바꾸면 원본 저장은 같고, 후보 본문 로드·권한 검사·배치 구성 부담이 늘 수 있다. 스캔·호출·패킷 예산이 같으면 뒤 후보를 실제로 읽는다는 보장이 없다. **위험:** 새 후보가 기존 후보의 스캔 기회를 차지하거나 마감에 걸림. **시험:** 변경 전후 같은 질문에서 새로 회수한 근거, 기존 근거 누락, 권한, 지연 p95·호출 수·입력량·마감 초과율, 가득 찬 스냅샷의 쓰기 일관성 비교. **플래그:** 400 상수만 바꾸는 것은 비추천. 출처 상향 실험은 기본 꺼짐. **작업량:** 특정 출처 1개 조정 및 비교시험 1~3인일 추정. 근거: `egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:34-51`, `egdesk-wiki-adapter.mjs:135-159`, `egdesk-wiki-adapter.mjs:259-262`, `egdesk-wiki-reconstruction.mjs:39-40`, `egdesk-wiki-reconstruction.mjs:301-326`, `codex-chat-runtime.mjs:8755-8761`, `egdesk-turn-memory.mjs:440-447`.

3. **최근 창은 유지하고 필요한 질문에서만 오래된 원본을 검색.** 사용자는 오래된 근거가 필요한 질문에서 현재 권한으로 다시 읽을 수 있는 기록을 답에 활용할 수 있다. 모든 대화가 늘 전송되지는 않는다. 문구와 이름은 사용자 승인 필요. **저장·성능:** 초기안은 검색 가능한 원본만 대상으로 하고 별도 본문 사본 없이 제한된 수의 참조를 재검증한다. 검색한 턴에만 원본 조회 비용이 든다. **위험:** 권한 철회·대화 삭제 후 오래된 참조를 다시 노출하거나, 비슷한 옛 기록을 현행 상태로 오인하거나, 검색 지연으로 현재 답변을 방해할 수 있다. **시험:** 오래된 근거 적중/오답, 타 DM·보드 차단, 삭제·권한 철회·개정 뒤 결과 무효화, 검색 실패·마감 시 기존 경로와 동일, 발화 원본 중복 저장 없음. **플래그:** 기본 꺼짐. **작업량:** 원본 한 종류로 제한해 4~8인일 추정, 범용 색인·삭제 동기화는 별도 산정. 근거: `egdesk-wiki-adapter.mjs:13-15`, `egdesk-wiki-adapter.mjs:162-181`, `egdesk-wiki-adapter.mjs:224-251`, `egdesk-wiki-reconstruction.mjs:120-128`, `egdesk-wiki-reconstruction.mjs:262-273`, `codex-chat-runtime.mjs:8751-8761`.

**추천 이유:** 1번이면 지금 실제로 작동하는 출처 창과 미래의 400 초과를 구별하고 기존 회수 순서와 저장 정책을 보존한다. 진단에서 오래된 원본 누락이 답을 반복적으로 방해한다고 확인된 출처에 한해 3번을 검토한다. 400 상향만으로는 현 제품의 누락 한 건도 구제하지 못한다. (`egdesk-wiki-adapter.mjs:17`, `egdesk-wiki-adapter.mjs:229-263`, `egdesk-wiki-reconstruction.mjs:75-82`)

## 검증 범위

- 기존 시험 근거: 무효 페이지·링크 경고 `egdesk-wiki-reconstruction.test.mjs:15-24`; **빌드 이후** 스캔·패킷 예산 `egdesk-wiki-reconstruction.test.mjs:109-120`; 실제 쓰기 저장 한도 `egdesk-wiki-adapter.test.mjs:91-101`; 참조와 범위 분리 `egdesk-wiki-adapter.test.mjs:121-140`; 브리지 구성 `egdesk-turn-memory-bridge.test.mjs:19-29`; off/advisory 전달 차이 `egdesk-turn-memory-wiring.test.mjs:50-75`. 이들은 서로 다른 한도를 시험한다.
- 이번에 실행한 것은 앱이 아닌 순수 빌더에 대한 메모리 내 합성 입력이다. 중복·링크 없는 399/400/401개에서 반환은 각각 399/400/400개, 마지막 ID는 399/400/400, `droppedPages`는 모두 0, 원래 입력 배열 길이는 각각 399/400/401이었다. 대상 코드 `egdesk-wiki-reconstruction.mjs:75-98`.
- 미확인: 사용자의 실제 출처별 누락 빈도, 답 품질·지연 영향, 제안별 실측 작업량. 400 도달 여부는 정적 상한으로 판별되므로 백업 내용·DB는 열지 않았다. 운영·시험 앱 접속 및 전체 시험군 실행은 하지 않았다.
