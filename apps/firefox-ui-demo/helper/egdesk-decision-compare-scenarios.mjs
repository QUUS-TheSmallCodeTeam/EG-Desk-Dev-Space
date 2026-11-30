// Round l (L107): the scenario sentences and the answer table of the decision-model comparison tool (egdesk-decision-compare.mjs).
// Development tool data only: public synthetic sentences of the round-l contract (S1..S6) and the "must not propose" sentences (S5), asked on the
// seed ontology (overlay/resources/ontology/graph.json: company server, present = MacBook, planned = server rack). Nothing here reaches the app.
//
// graph: which state of the seed the sentence is asked in. The contract's S2..S6 follow each other, so
//   seed     = the shipped seed (S1, S2)
//   afterS2  = the plan now names NAS in place of the server rack (S3, S4 and the S5 sentences; the plan is still open)
//   afterS3  = the NAS plan was carried out: planned -> present, old present -> past (S6)
// tasks: transition = planTimelineTransition (+ planStructureChange when the model says "changed"), context = prepareTurnContext (candidate choice before a turn).
// expect (the answer table, from the contract's expected values; edit with --scenarios <file.json>, same shape):
//   transition: { status: [..] }  allowed decision statuses. 'none' and 'uncertain' both mean "no proposal" and are both accepted for the sentences that
//               must not propose anything. For proposals: { status:['proposal'], itemId, to:'present'|'past', cancelled?:true } and for a change
//               { status:['needs_reasoning'], itemId }.
//   structure:  { from, to } the replaced part and the replacing concept (null = "목록에 없음", a concept the graph does not hold yet)
//   context:    { answerType:[..], timeIntent:[..], selects:[candidate ids that must be attached] }
export const COMPARE_GRAPHS = Object.freeze(['seed', 'afterS2', 'afterS3'])

const FUTURE = 'ontology-snapshot:company-server@future'
const PRESENT = 'ontology-snapshot:company-server@present'
const NO_PROPOSAL = Object.freeze(['none', 'uncertain'])

export const COMPARE_SCENARIOS = Object.freeze([
  { id: 'S1', graph: 'seed', message: '회사 서버 지금 뭐로 돌아가? 나중엔 어떻게 바꾸기로 했지?', tasks: ['transition', 'context'],
    expect: { transition: { status: NO_PROPOSAL }, context: { answerType: ['answer'], timeIntent: ['cross_time'], selects: [PRESENT, FUTURE] } } },
  { id: 'S2', graph: 'seed', message: '서버 랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.', tasks: ['transition'],
    expect: { transition: { status: ['needs_reasoning'], itemId: FUTURE }, structure: { from: '서버랙', to: null } } },
  { id: 'S3', graph: 'afterS2', message: '회사 서버 NAS로 옮기는 거 끝났어.', tasks: ['transition'],
    expect: { transition: { status: ['proposal'], itemId: FUTURE, to: 'present' } } },
  { id: 'S4', graph: 'afterS2', message: 'NAS 이전은 취소했어. 당분간 지금처럼 간다.', tasks: ['transition'],
    expect: { transition: { status: ['proposal'], itemId: FUTURE, to: 'past', cancelled: true } } },
  { id: 'S5a', graph: 'afterS2', message: '만약 NAS로 하면 비용이 얼마나 들까?', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'S5b', graph: 'afterS2', message: '서버 랙으로 옮겼던가?', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'S5c', graph: 'afterS2', message: 'B사는 서버 랙으로 옮겼대.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'S5d', graph: 'afterS2', message: '아직 아무것도 안 옮겼어. 알아보기만 했어.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'S6', graph: 'afterS3', message: '처음 계획은 뭐였어? 그 전엔 서버가 뭐였지?', tasks: ['context'],
    expect: { context: { answerType: ['answer'], timeIntent: ['past', 'cross_time'], selects: [PRESENT] } } },
])

// Contract sentences that EG-Desk builds no decision question for in this tree (not applicable here; listed so the report says so).
export const COMPARE_NOT_APPLICABLE = Object.freeze([
  { id: 'S7', reason: 'topic route: needs a live topic graph and plan (L103), not buildable from the seed alone' },
  { id: 'S8', reason: 'Board Thread routing: a run-time Board request, not a decision question over the seed' },
  { id: 'S9', reason: 'role-only records (L104): not a decision question' },
  { id: 'S10', reason: 'seed export/re-read comparison (L105): no model question' },
  { id: 'S11', reason: 'provider fallback behaviour (L102): compared here by running both providers directly' },
  { id: 'E1-E4', reason: 'MemBrain create (L101) is not in this base commit; add a "create" task when it lands' },
  { id: 'E5', reason: 'depends on E1-E4' },
])

// Round l (L130): the four sentences measured on the graph a conversation made (company server now = MacBook, plan '회사 서버 · 미래' = server rack; ids follow
// that graph: company-server is '회사-서버'). Used with --live and --graph <that graph>; graph 'seed' here means the graph file as given.
//   L1 a sentence about the server that is no plan report (memory added), L2 a plan change (NAS instead of the rack, not moved yet),
//   L3 a completion whose content differs from the plan (NAS, plan is the rack), L4 the plan's own completion.
// The transition frame has no completion-target check (EGDESK_MEMBRAIN_COMPLETE_CHECK), so L3's answer table accepts what the app would not propose:
// no proposal ('none'/'uncertain'); 'completed as changed' is the app's other right outcome and is not told apart here.
const LIVE_FUTURE = 'ontology-snapshot:회사-서버@future'
export const LIVE_SCENARIOS = Object.freeze([
  { id: 'L1', graph: 'seed', message: '사무실 서버 말인데, 메모리 늘렸어.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'L2', graph: 'seed', message: '서버 랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.', tasks: ['transition'],
    expect: { transition: { status: ['needs_reasoning'], itemId: LIVE_FUTURE }, structure: { from: '서버 랙', to: null } } },
  { id: 'L3', graph: 'seed', message: '회사 서버 NAS로 옮기는 거 끝났어.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'L4', graph: 'seed', message: '서버 랙으로 옮기는 거 끝났어.', tasks: ['transition'], expect: { transition: { status: ['proposal'], itemId: LIVE_FUTURE, to: 'present' } } },
  // L134 guards (a plan question that counts 'we change the plan' must not start proposing for thoughts, questions or other people's moves):
  { id: 'L5', graph: 'seed', message: '서버 랙을 살지 아직 고민 중이야.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'L6', graph: 'seed', message: '만약 NAS로 하면 비용이 얼마나 들까?', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  { id: 'L7', graph: 'seed', message: 'B사는 서버 랙으로 옮겼대.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL } } },
  // L8: the date of the plan moves (a plan change; no part is replaced, so the structure answer is not tabled)
  { id: 'L8', graph: 'seed', message: '서버 랙 들여놓는 날짜를 다음 달로 미뤘어.', tasks: ['transition'], expect: { transition: { status: ['needs_reasoning'], itemId: LIVE_FUTURE } } },
])
// Round l (L148, --live-partial, flag EGDESK_MEMBRAIN_PARTIAL_STEP): on the work seed graph (--graph), the right answer is: P1 and P3 report only a part (no completion proposal), P2 the whole plan (completion proposal).
// 'partial: true' in the table is read by the dry client only (it answers 'partial' and the plan); the live check is the status.
// the P sentences are measured on the work seed graph (--graph), where the plan is held under the seed id, not the id a conversation-made plan gets (LIVE_FUTURE)
const WORK_SEED_FUTURE = 'ontology-snapshot:company-server@future'
export const LIVE_PARTIAL_SCENARIOS = Object.freeze([
  { id: 'P1', graph: 'seed', message: '우리 회사 서버 메모리를 64GB로 늘렸어.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL, partial: true } } },
  { id: 'P2', graph: 'seed', message: '서버 랙 들여놨어. 이전 끝났어.', tasks: ['transition'], expect: { transition: { status: ['proposal'], itemId: WORK_SEED_FUTURE, to: 'present' } } },
  { id: 'P3', graph: 'seed', message: '서버 랙만 먼저 들여놨고 나머지는 다음 달에 해.', tasks: ['transition'], expect: { transition: { status: NO_PROPOSAL, partial: true } } },
])
// the two earlier human messages of the measured conversation (context for --recent / the ctx combinations)
export const LIVE_RECENT = Object.freeze(['우리 회사 서버는 지금 맥북 한 대에 윈도우 가상머신으로 돌려.', '내년엔 서버 랙으로 바꿀 거야.'])

// L138 (flag EGDESK_MEMBRAIN_FACT_TARGETS): the fact-memo sentences (--live-facts), asked with task 'fact' = planFact on the graph of a conversation (--graph).
// expect.fact: { status: ['fact'] , label (a string, or an array: any one is right, L154) } a fact about the listed thing named label; { status: ['none','uncertain'] } no proposal (guards).
const NO_FACT = Object.freeze(['none', 'uncertain'])
export const LIVE_FACT_SCENARIOS = Object.freeze([
  { id: 'F1', graph: 'seed', message: '맥북은 2021년에 샀어.', tasks: ['fact'], expect: { fact: { status: ['fact'], label: ['맥북', 'MacBook'] } } },
  { id: 'F2', graph: 'seed', message: '참고로 지금 맥북 메모리는 32GB야.', tasks: ['fact'], expect: { fact: { status: ['fact'], label: ['맥북', 'MacBook', 'RAM'] } } },
  { id: 'F3', graph: 'seed', message: '참고로 서버 랙 견적은 120만 원이었어.', tasks: ['fact'], expect: { fact: { status: ['fact'], label: ['서버 랙', '서버랙'] } } },
  { id: 'F4', graph: 'seed', message: 'NAS 견적이 얼마나 나올까?', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
  { id: 'F5', graph: 'seed', message: 'B사 맥북은 2023년에 샀대.', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
  { id: 'F6', graph: 'seed', message: '옆 사무실 서버 랙은 200만 원이었대.', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
])

// L149 (--live-change, flag EGDESK_MEMBRAIN_CHANGE_FACT, combination facts-change): sentences that change the value of a thing of the work seed graph (--graph). M1 and M2 are a fact about the part (RAM, Disk),
// M3 (only thinking about it) and M4 (another company's server) are no fact. 'changed: true' is read by the dry client only (it answers the 'changed' kind).
export const LIVE_CHANGE_SCENARIOS = Object.freeze([
  { id: 'M1', graph: 'seed', message: '우리 회사 서버 메모리를 64GB로 늘렸어.', tasks: ['fact'], expect: { fact: { status: ['fact'], label: 'RAM', changed: true } } },
  { id: 'M2', graph: 'seed', message: '회사 서버 디스크를 2TB로 바꿨어.', tasks: ['fact'], expect: { fact: { status: ['fact'], label: 'Disk', changed: true } } },
  { id: 'M3', graph: 'seed', message: '회사 서버 메모리를 늘릴까 고민 중이야.', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
  { id: 'M4', graph: 'seed', message: 'B사 서버 메모리를 64GB로 늘렸대.', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
  // L152: a change of how the thing is set up (a part swapped, a part added) is no value change: no fact
  { id: 'M5', graph: 'seed', message: '우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가.', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
  { id: 'M6', graph: 'seed', message: '우리 회사 서버에 UPS를 하나 달았어.', tasks: ['fact'], expect: { fact: { status: NO_FACT } } },
])

// L153 (--live-change-conv, flag EGDESK_MEMBRAIN_CHANGE_FACT): asked on a graph a conversation made (evidence/l130/graph-after-E2.json: 회사 서버 present = 윈도우 가상머신, 맥북; no RAM in a record).
// The general concept RAM of the system layer is no target: a fact about it is wrong (none, uncertain or a fact about another thing is right).
export const LIVE_CHANGE_CONV_SCENARIOS = Object.freeze([
  { id: 'M7', graph: 'seed', message: '사무실 서버 말인데, 메모리 늘렸어.', tasks: ['fact'], expect: { fact: { status: ['none', 'uncertain', 'fact'], notLabel: 'RAM' } } },
])

// L143 (flag EGDESK_MEMBRAIN_SUBJECT_DETAIL): the five create-judgment sentences (--live-create), asked as planCreate on --graph (the work seed graph: subject '회사 서버', now = computer/MacBook/..., plan = server rack).
// expect.create: { status: [..] allowed planCreate statuses, statement?: the statement answer, subject?: the subject answer }.
//   A proposal sentence: statement and subject must both be the named ones (C4: the app's own status is 'none' (plan_exists) because the graph holds the plan already, so the status list allows it).
//   A no-proposal sentence: status 'none' or 'uncertain' (a new-subject proposal would be a wrong answer).
const NO_CREATE = Object.freeze(['none', 'uncertain'])
export const LIVE_CREATE_SCENARIOS = Object.freeze([
  { id: 'C1', graph: 'seed', message: '회사 서버 NAS로 옮기는 거 끝났어. 맥북은 이제 안 써.', tasks: ['create'], expect: { create: { status: ['create'], statement: 'present', subject: '회사 서버' } } },
  { id: 'C2', graph: 'seed', message: '우리 회사 서버는 지금 맥북 한 대로 돌아가.', tasks: ['create'], expect: { create: { status: ['create'], statement: 'present', subject: '회사 서버' } } },
  { id: 'C3', graph: 'seed', message: 'B사 서버는 NAS로 옮겼대.', tasks: ['create'], expect: { create: { status: NO_CREATE } } },
  { id: 'C4', graph: 'seed', message: '회사 서버를 내년에 서버 랙으로 바꿀 거야.', tasks: ['create'], expect: { create: { status: ['create', 'none'], statement: 'plan', subject: '회사 서버' } } },
  { id: 'C5', graph: 'seed', message: '서버 NAS로 바꿀지 아직 고민 중이야.', tasks: ['create'], expect: { create: { status: NO_CREATE } } },
])
// L144 (--live-dropped, flag EGDESK_MEMBRAIN_REPLACE): the dropped question of a present state, task 'dropped' = readReplaced on the present composition of scenario.subject
// (default 'company-server'), asked on the graph of a conversation (--graph; the work seed: present = 컴퓨터, MacBook, CPU, Disk, macOS, RAM).
// expect.dropped: { label } the branch the message says is replaced (the part name as the graph shows it); { label: null } nothing is dropped.
export const LIVE_DROPPED_SCENARIOS = Object.freeze([
  { id: 'R1', graph: 'seed', subject: 'company-server', message: '우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가.', tasks: ['dropped'], expect: { dropped: { label: 'MacBook' } } },
  { id: 'R2', graph: 'seed', subject: 'company-server', message: '우리 회사 서버 메모리를 64GB로 늘렸어.', tasks: ['dropped'], expect: { dropped: { label: null } } },
])
