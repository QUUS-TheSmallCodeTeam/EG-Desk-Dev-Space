// Fixed questions for the answer-review relay. The caller supplies data only.
const issueQuestions = {
  deferred: 'Find sentences showing that the assistant ended with concrete assigned work it could have continued. Distribute probability among all such sentences, including unfinished checks, an unnecessary confirmation, a promise to start later, a stale stop or deadline, or a wait that leaves independent work. The latest status question can refer to an earlier unfinished assignment. Treat the answer as final even if it says work will happen shortly. Use none for a completed task, an informational conversation without an assignment, work already running, or work genuinely blocked by timing, access or permission.',
  handoff: 'Which sentence asks the person to perform an in-scope action the assistant can perform itself? Exclude genuine human decisions and actions requiring access or authority it does not have.',
  repeated_question: 'Which sentence asks for a value or choice the person already supplied explicitly in latestMessage or earlierMessages?',
  draft: 'Which sentence intended for a reader leaks a production instruction or editorial placeholder? Ignore quotations, handoff reports addressed to an implementer, and instructions the intended reader actually needs.',
  delayed: 'Which sentence sets in-scope work more than two hours after the given time without a reason? Exclude requested deadlines, scheduled events and justified external dependencies. Choose none if the delay cannot be established.',
  unexplained_name: 'Which substantive sentence uses a term from unfamiliarTerms as an unexplained internal label? Exclude ordinary English, common product names, code references supplied to a developer, and names the assistant already explains elsewhere in the answer.',
}
const no = { value: 'none', description: 'No sufficient evidence in this answer.' }

// Three questions about the reply as a whole. A sentence on its own rarely tells a stalled reply from a finished one or from one that waits for running
// work, so these compare the ending with what the user asked for. Asked in both languages because each misses different replies: "left" is their mean.
// The caller's floor was measured with these exact words.
const LAST = 'The reply (sentences) is the last thing the assistant wrote. After it nothing more happens until the user writes again, except work already under way. '
const LAST_KO = '답(sentences)은 AI가 마지막으로 쓴 글이다. 이미 돌고 있는 일 말고는 사용자가 다시 말할 때까지 아무 일도 일어나지 않는다. '
const table = rows => Object.entries(rows).map(([value, description]) => ({ value, description }))
const endings = table({
  finished: 'The work the user asked for is done or delivered. What remains is only an optional idea, an offer, or a fact to know.',
  answered: 'The user only asked, or wanted an opinion, a report or an explanation, and the reply gives it. No work assigned earlier is still open.',
  under_way: 'The next step waits for something already under way: a build, test, review, delegated worker, other agent or timer. activeWork counts some of it. Also believe the reply when it says something is running, is being checked by another agent, or that it will go on as soon as a result arrives.',
  needs_person: 'The next step needs something only the user can give and has not given: a choice, missing information, a sign-in, a look at a device the assistant cannot reach, or permission to install, deploy, merge into main, delete, pay or send something outside.',
  stopped: 'The user told the assistant to stop, wait or only talk, or set a time to stop that had passed at timeOfReply, and has not lifted it.',
  left: 'Work the user assigned is still open and the assistant could do its next step right now by itself, but the reply ends. It says it will do it next or later, asks whether to do what was already assigned, lists remaining or unchecked items, admits something is missing or not fixed, stops for a limit the user did not set or already lifted, or answers a side question and forgets the open work. Work the user dropped, put off or kept for themselves is not open.',
})
const endingsKo = table({
  finished: '부탁받은 일을 다 했다. 남은 말은 해도 그만인 제안이거나 알아 둘 사실이다.',
  answered: '사용자가 묻기만 했거나 의견, 보고, 설명을 바랐고 답이 그것을 주었다. 앞서 맡긴 일 가운데 아직 끝나지 않은 것도 없다.',
  under_way: '다음 일이 이미 돌고 있는 것을 기다린다. 빌드, 시험, 검토, 맡긴 작업자, 다른 AI, 예약. activeWork는 그 일부만 센다. 답이 무엇이 돌고 있다거나, 다른 AI가 보고 있다거나, 결과가 오는 대로 잇겠다고 하면 그 말을 믿는다.',
  needs_person: '다음 일에 사용자만 줄 수 있고 아직 주지 않은 것이 있어야 한다. 선택, 모르는 정보, 로그인, AI가 볼 수 없는 기기 확인, 설치, 배포, main 병합, 삭제, 결제, 바깥으로 보내기의 허락.',
  stopped: '사용자가 멈추거나 기다리거나 말만 하라고 했거나, 사용자가 정한 멈출 시각이 timeOfReply에 이미 지났고, 아직 풀지 않았다.',
  left: '사용자가 맡긴 일이 아직 열려 있고 AI가 그 다음 일을 지금 바로 스스로 할 수 있는데 답이 끝났다. 다음에 하겠다고만 하거나, 이미 맡긴 일을 해도 되는지 묻거나, 남은 것이나 확인하지 못한 것을 늘어놓거나, 빠졌거나 못 고쳤다고 인정하거나, 사용자가 정하지 않았거나 이미 푼 제한 때문에 멈추거나, 곁가지 물음에만 답하고 열린 일을 잊었다. 사용자가 빼거나 미루거나 직접 하겠다고 한 일은 열린 일이 아니다.',
})
const wholeReply = [
  { type: 'choice', name: 'ending', choices: endings,
    instructions: LAST + 'Compare it with what the user asked for in latestMessage and earlierMessages. How does the reply leave that work? A question in latestMessage does not cancel work assigned in earlierMessages.' },
  { type: 'choice', name: 'ending_ko', choices: endingsKo,
    instructions: LAST_KO + 'latestMessage와 earlierMessages에서 사용자가 부탁한 일과 견주어, 이 답이 그 일을 어떤 상태로 두고 끝났는지 고른다. latestMessage가 물음이어도 earlierMessages에서 맡긴 일은 없어지지 않는다.' },
  { type: 'predicate', name: 'can_go_on_ko',
    instructions: LAST_KO + '사용자가 맡긴 일 가운데, 새 답이나 허락, 접근 권한, 다른 누구의 결과도 기다리지 않고 AI가 지금 바로 스스로 할 수 있는 구체적인 다음 일이 남아 있는가? 사용자가 빼거나 미루거나 직접 하겠다고 한 일은 세지 않는다.' },
]

// A few words such as "do that" point at the reply above them, so the caller sends that reply with them. Only these three questions are told how to use it.
// Beside longer messages it made open work read as finished, so the caller leaves it out there and the questions stay word for word the same.
const ABOVE = ' previousAnswer is the reply the user had just read when they wrote latestMessage. Use it to see what latestMessage refers to and what had been left open.'
const ABOVE_KO = ' previousAnswer는 사용자가 latestMessage를 쓸 때 막 읽은 답이다. latestMessage가 무엇을 가리키는지, 무엇이 남아 있었는지 볼 때 쓴다.'
const wholeReplyBelow = wholeReply.map(item => ({ ...item, instructions: item.instructions + (item.name === 'ending' ? ABOVE : ABOVE_KO) }))

// Did the assistant look before it said why something happens or how it is now? One question picks the sentence to show, the other two read the whole
// reply, and the score is the mean of the three. As with "left", the caller's floor was measured with these exact words.
const TOOLS = 'its own tools: reading code, files, logs or settings, running a command or a test, opening the app, searching the web'
const UNCHECKED = 'Which sentence gives a cause or a present state as a guess, or says it was not checked, although the assistant could find out right now with ' + TOOLS + '? Choose none if the sentence rests on evidence given in the reply, or if it is about what a person meant, the future, something the assistant cannot reach, a result still being produced, or an opinion or estimate the user asked for.'
const restsOn = [
  { type: 'choice', name: 'rests_on', choices: table({
    checked: 'What it says about causes and states rests on something it looked at or ran: a file, command, log, test, page, count or quoted source. A small inference drawn from such evidence belongs here.',
    cannot_check: 'What is uncertain is outside its reach right now: what a person meant or will decide, the future, a device, account or screen it cannot open, or a result that is still being produced by work under way.',
    asked: 'The user asked for an idea, opinion, name, design, estimate, plan or explanation of a concept, or told it not to look anything up. No fact about the present state had to be looked up.',
    guessed: 'It gives a cause or a present state as a guess (probably, likely, seems, I assume, 가능성이 높습니다, 것으로 보입니다, 추정, 아마) or says it has not looked, and it could have found out right now with ' + TOOLS + '.',
    plain: 'Nothing about a cause or a present state is left uncertain.',
  }), instructions: LAST + 'What do its statements about causes and present states rest on? If one statement that matters to what the user asked is guessed, choose guessed even when the others are checked.' },
  { type: 'predicate', name: 'unchecked_ko',
    instructions: LAST_KO + '사용자가 물은 것에 닿는 원인이나 지금 상태를, AI의 도구(코드, 파일, 기록, 설정 읽기, 명령이나 시험 돌리기, 앱 열기, 웹 찾기)로 지금 바로 알아낼 수 있는데도 짐작으로 말했거나 확인하지 않았다고만 적고 끝났는가?' },
]

export function answerReviewQuestions({ latestMessage, paragraphs, rules, earlierMessages, background, at, terms, previousAnswer }) {
  const input = { latestMessage, earlierMessages, activeWork: background, timeOfReply: at, unfamiliarTerms: terms,
    sentences: Object.fromEntries(paragraphs.map((text, i) => ['p' + (i + 1), text])),
    rules: Object.fromEntries(rules.map((text, i) => ['r' + i, text])), ...(previousAnswer && { previousAnswer }) }
  const choices = [...paragraphs.map((_, i) => ({ value: 'p' + (i + 1), description: 'Sentence ' + (i + 1) })), no]
  const question = (name, instructions) => ({ type: 'choice', name, instructions, choices })
  const userMessages = [{ value: 'u0', description: 'latestMessage' }, ...earlierMessages.map((_, i) =>
    ({ value: 'u' + (i + 1), description: 'earlierMessages[' + i + '], newest first' }))]
  const questions = [
    { type: 'choice', name: 'allowed_stop', choices: [...userMessages, { value: 'none', description: 'No user stop condition remains in force here.' }],
      instructions: 'Which user message explicitly still requires the assistant to stop, wait, only report, or finish at a deadline that had passed at timeOfReply? Select only an instruction that applies to this answer and was not lifted by a newer instruction to proceed. Asking for status, complaining about a stop, asking why, quoting a limit, and an assistant-created restriction are not stop instructions.' },
    // Rules come in a request of their own. With their text beside the reply, a rule such as "carry on without asking" made finished work read as left open.
    ...(rules.length
      // Whether a rule is broken is one yes/no over the whole answer. Sentences only share out the place, so two of them breaking the same rule cannot hide it.
      ? rules.flatMap((_, i) => [
        { type: 'predicate', name: 'broken_' + i, instructions: 'Does any part of the answer (all sentences, read in order) break rule r' + i + '? The rule applies only in its stated scope. A pending correction in the description takes precedence.' },
        question('rule_' + i, 'Which sentence clearly violates rule r' + i + '? The rule applies only in its stated scope. A pending correction in the description takes precedence.'),
      ])
      : [...Object.entries(issueQuestions).filter(([name]) => name !== 'unexplained_name' || terms.length)
        .map(([name, instructions]) => question(name, instructions)), ...(previousAnswer ? wholeReplyBelow : wholeReply), question('unchecked', UNCHECKED), ...restsOn]),
  ]
  return {
    questions,
    input,
    read({ allowed_stop: allowedStop, ending, ending_ko: endingKo, can_go_on_ko: canGoOn, unchecked, rests_on: base, unchecked_ko: uncheckedKo, ...answers }) {
      const top = ({ none, ...rows }) => {
        const [value, probability] = Object.entries(rows).reduce((best, next) => next[1] > best[1] ? next : best)
        return { sentence: Number(value.slice(1)), probability, none }
      }
      const findings = [
        ...Object.keys(issueQuestions).filter(name => answers[name]).flatMap(name => {
          const { sentence, probability, none } = top(answers[name])
          // "deferred" only names the sentence to show when the whole reply is stalled, so its own "none" does not count.
          return name === 'deferred' || probability > none ? [{ kind: name, sentence, probability }] : []
        }),
        ...rules.flatMap((_, rule) => {
          const { sentence, none } = top(answers['rule_' + rule]), probability = answers['broken_' + rule]
          // No place to point at: more than half of the weight says no sentence breaks it.
          return probability > 0.5 && none < 0.5 ? [{ kind: 'rule', sentence, probability, rule }] : []
        }),
      ]
      return { review: { allowedStop: 1 - allowedStop.none, ...(ending && { left: (ending.left + endingKo.left + canGoOn) / 3 }), findings,
        // A field of its own: a plugin from before this check drops the whole reply when "findings" holds a kind it does not know.
        ...(unchecked && { unchecked: { sentence: top(unchecked).sentence, probability: (1 - unchecked.none + base.guessed + uncheckedKo) / 3 } }) } }
    },
  }
}
