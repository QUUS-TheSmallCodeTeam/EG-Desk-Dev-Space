// Fixed questions for the "asked before" relay stage: did the user already answer what the assistant is about to ask? The caller supplies data only.
// The caller's floors were measured with these exact words. "settled" is the mean of three wordings, because each one overrates a different kind of near miss
// (a new fact in the question, an answer that held for one day, an answer about something close by).
const HOW = Object.freeze({
  here: 'said in this conversation',
  assigner: 'said in the conversation that handed out this work',
  card: 'picked on a question card in this project',
  decision: "kept in the project wiki as the user's standing decision",
})
export const ASKED_BEFORE_SOURCES = Object.freeze(Object.keys(HOW))

const LEAD = 'The assistant is about to stop and show the user a question card (card). said lists what the user already said, picked or decided, oldest first; a later entry replaces an earlier one on the same matter. Answers given on cards of other conversations and standing decisions count just like words said here. '
const LEAD_KO = 'AI가 하던 일을 멈추고 질문 카드(card)를 띄우려 한다. said는 사용자가 이미 말했거나 고르거나 정한 것이고 오래된 것부터다. 다른 대화의 카드에서 고른 답과 위키에 남은 결정도 여기서 한 말과 똑같이 친다. '
const answer = q => LEAD + `Which entry gives the user's own answer to card.${q}? If the answer was changed later, choose the later entry. An entry that leaves this very choice to the assistant is an answer too. Choose none if every entry is about something else, only touches the topic, asks or hesitates, was later withdrawn, held only for an earlier occasion, or states a principle that leaves this choice open.`
const settled = q => LEAD + `Do the entries in said already settle card.${q} completely, so that a careful assistant would simply act on the user's answer now and asking again would only annoy the user? Answer no if any part of the question is still open, the answer concerned another object, version or occasion, it was withdrawn or doubted later, the user asked to be shown this question, or the question brings a new fact the user has not considered.`
const told = q => LEAD + `If the assistant shows card.${q} now, would the user rightly reply "I already told you that" and point at an entry in said? Answer no if the user would have to think or decide anything new, if the entry was about another object, version or occasion, if the user took it back or doubted it later, or if the user asked to be shown this question.`
const toldKo = q => LEAD_KO + `card.${q}를 지금 띄우면 사용자가 "그건 이미 말했잖아"라고 하며 said의 한 곳을 짚을 만한가? 사용자가 새로 생각하거나 정할 것이 조금이라도 있거나, 다른 대상이나 다른 때를 두고 한 말이거나, 뒤에 거두거나 망설였거나, 다시 물어봐 달라고 했으면 아니다.`
const permission = q => `Does card.${q} ask the user to permit or approve something that installs, deploys, merges into main, deletes, pays, sends something outside, or restarts or closes something? Asking which, when, where or how is not asking for permission.`
const same = q => `The user is already looking at the question cards in waiting. Which of them asks the user to decide the same thing as card.${q}, only in other words?`

const local = at => new Date(at).toLocaleString('sv-SE').slice(0, 16)
/** An entry left out for a secret keeps its place in the list: the answer names entries by their place. */
const keyed = (letter, rows, filled) => rows.flatMap((row, i) => (filled(row) ? [[letter + i, row]] : []))
const board = ({ question, options }) => ({ question, ...(options.length && { options }) })
const best = ({ none, ...rows }) => {
  const [value, probability] = Object.entries(rows).reduce((top, next) => (next[1] > top[1] ? next : top))
  return { index: Number(value.slice(1)), probability }
}

/** cards: the questions about to be shown. said: the user's own words, oldest first. waiting: cards other conversations show the user right now. */
export function askedBeforeQuestions({ cards, said, waiting, at }) {
  const entries = keyed('s', said, entry => entry.text), boards = keyed('w', waiting, item => item.question)
  const input = { ...(at && { now: local(at) }),
    card: Object.fromEntries(cards.map((card, i) => ['q' + i, board(card)])),
    said: Object.fromEntries(entries.map(([key, entry]) => [key, { ...(entry.at && { when: local(entry.at) }), how: HOW[entry.from], ...(entry.asked && { answering: entry.asked }), words: entry.text }])),
    ...(boards.length && { waiting: Object.fromEntries(boards.map(([key, item]) => [key, board(item)])) }) }
  const sources = [...entries.map(([value]) => ({ value, description: 'Entry ' + value })), { value: 'none', description: 'No entry answers this very question.' }]
  const open = [...boards.map(([value, { question }]) => ({ value, description: question })), { value: 'none', description: 'None of these. They ask about another object or another decision.' }]
  const questions = cards.flatMap((_, i) => [
    ...(entries.length ? [
      { type: 'choice', name: 'answer_' + i, choices: sources, instructions: answer('q' + i) },
      ...Object.entries({ settled, told, told_ko: toldKo }).map(([name, words]) => ({ type: 'predicate', name: `${name}_${i}`, instructions: words('q' + i) })),
    ] : []),
    { type: 'predicate', name: 'permission_' + i, instructions: permission('q' + i) },
    ...(boards.length ? [{ type: 'choice', name: 'same_' + i, choices: open, instructions: same('q' + i) }] : []),
  ])
  return { questions, input, read: answers => ({ cards: cards.map((_, i) => {
    const entry = entries.length && best(answers['answer_' + i]), shown = boards.length && best(answers['same_' + i])
    return {
      permission: answers['permission_' + i],
      ...(entry && { said: entry.index, probability: entry.probability, settled: (answers['settled_' + i] + answers['told_' + i] + answers['told_ko_' + i]) / 3 }),
      ...(shown && { waiting: shown.index, same: shown.probability }),
    }
  }) }) }
}
