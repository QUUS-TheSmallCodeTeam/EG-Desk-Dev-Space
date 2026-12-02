# q-ENGINE: 0.171.0-alpha.13.2를 허용 목록에 넣지 않음 (2026-12-02)

기준 `a7e73f6f`. 이전 검증: `b7b38bc9`, `478ae13f`, `../round-a/l4-a1.md`. 이전 버전은 생성 스키마 외에도 실제 동적 도구, additionalContext, QA 격리를 확인했다. 이번에는 실행 코드와 버전 목록을 변경하지 않았다.

## 재현과 증거

설치된 `CodexCLI.app/Contents/MacOS/codex --version`은 `codex-cli 0.171.0-alpha.13.2`. 빈 임시 CODEX_HOME에서 `codex app-server generate-json-schema --experimental --out <새 디렉터리>`를 실행했다. 프로브가 읽는 13개 원본을 `scripts/real-engine/fixtures/native-schema-0.171.0-alpha.13.2/`에 보존했다. 전체 API가 아니라 이 13개만 비교했다.

- 실제 `probeGeneratedNativeSchema`와 저장본의 `verifyNativeSchemaDirectory` 모두 contextContract 및 qaContract가 true, 스키마 지문 `6da2f7ef40be443784217675a8f705e359e1a0094978995e21daf34213b8949e`. 이전 지문 `6ba03933635e66338310b1795765593766a127d8e1d458c49f42fc688f9a0bf7`과 다르다.
- 제품의 `fingerprintNativeExecutable`: 네이티브 바이너리 `f24d75bbfaaa1bce1243fc06ed79cc178ad83e0b0c83cc27aabcb6b5f19b6063`, ChatGPT.app의 `Resources/codex-cli/bin/codex` 실행기와 대상 바이너리의 결합 지문 `6fb4945aab11afe657d01b83699342031c05aacd039ea1daf86a1fef65c1271b`.
- 10개는 바이트 단위 동일. 3개는 선택 필드 `daybreakProgramPropagationEnrolled`(boolean 또는 null)만 추가됐다. `ThreadStartParams`의 `/properties`, `ThreadStartResponse` 및 `ThreadResumeResponse`의 `/definitions/Thread/properties`가 해당한다. 필수 필드 변경은 없다.
- 요청 스키마 설명: false는 새 루트의 전파 등록을 거부하지만 관리 정책이 요구하면 예외다. 생략, null, true는 구성된 등록 규칙을 따른다. 응답 필드는 시작 시 실제 등록 여부이며, 저장된 메타데이터만 남은 경우 null일 수 있다. `daybreakEnabled`와는 별개다.
- 빈 임시 CODEX_HOME에서 `codex features list`: `daybreak_program_propagation`은 `under development false`, `cli_daybreak`는 `stable true`. 도움말상 기능 키는 `features.daybreak_program_propagation`. 바이너리 문자열에 `Daybreak helper propagation`이 있지만, 이 문구나 기능 스위치는 실제 루트 또는 자식의 등록 판정 증거가 아니다. 당사자의 관리 정책과 실행 중인 EG-Desk의 최종 등록 상태는 미확인.

## 다음 라운드

격리된 임시 루트에서 `thread/start` 요청의 필드 생략과 `false`를 비교한다. 기능 스위치 on/off 및 관리 정책 예외를 구분하고 실제 응답의 `thread.daybreakProgramPropagationEnrolled`와 자식으로의 전파를 측정한다. 전파를 금지하는 정책이라면 새 루트에 `false`를 명시하고, 활성 스레드에서 opt-out이 확인되지 않을 때 계속 진행하지 않는 방안을 검증한다. 기존 계약과 동일한 실제 dynamic tools, additionalContext 및 `codex-qa-isolation-check.mjs` 증거가 확보된 뒤에만 해당 허용 목록을 재검토한다. 이번 라운드의 테스트본 채팅 전송은 미실행, 결과 미확인. 개인 EG-Desk에는 접근하지 않았다.

관련 12개 테스트 파일: 332건 중 330 통과, 1 실패, 1 건너뜀. `egdesk-native-capabilities.test.mjs:266`의 기존 `qaReady` 소스 문자열 검사 실패이며 검사와 대상 파일 모두 기준 커밋과 동일하다. 별도 Git 기반 `egdesk-round-m-off-path.test.mjs`는 14건 모두 통과했다.

## r-ENGINE: 0.171.0-alpha.13.2 호환 결정

공식 `openai/codex`의 `rust-v0.171.0-alpha.13` 및 `rust-v0.171.0-alpha.13.2` 태그를 비교했다.

| 태그 | 기본 기능 값 | 루트 등록 조건 |
| --- | --- | --- |
| `rust-v0.171.0-alpha.13` | [features/src/lib.rs](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13/codex-rs/features/src/lib.rs) | [core/src/session/session.rs](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13/codex-rs/core/src/session/session.rs) |
| `rust-v0.171.0-alpha.13.2` | [features/src/lib.rs](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13.2/codex-rs/features/src/lib.rs) | [core/src/session/session.rs](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13.2/codex-rs/core/src/session/session.rs) |

두 태그에서 `daybreak_program_propagation`은 `UnderDevelopment`, `default_enabled: false`다. 기존 등록 조건은 새 루트이고 기능이 켜져 있을 때다. 새 태그는 여기에 `!prevent_root_enrollment || required_value == Some(true)`를 추가한다. 요청에서 필드를 생략하면 루트 등록을 거부하지 않으므로 기존 판정이 유지된다. `false`는 생략과 같지 않다. 요청을 변경하지 않고 정확한 버전만 context 및 QA 목록에 추가한다. 실행 파일 지문과 스키마 검사는 그대로 적용된다. 이 판단은 새 바이너리에서 QA 격리 실험 전체를 다시 실행했다는 뜻은 아니다.
