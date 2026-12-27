// '기록 없이 시작'한 대화에서, 멈춘 물음(egdesk-held-ask.mjs)에 글로 쓴 답을 앱 안에서 읽는다. 그 대화의 말은 판단 모델로 가지 않기 때문이다(egdesk-one-time-egress.mjs).
// 허용은 좁게 읽는다. 답이 허락하는 말뿐이고, AI가 마지막에 물은 그 문장에 멈춘 일이 통째로 적혀 있을 때만이다. "대신 휴지통으로 옮기겠습니다. 진행할까요?"나
// "이 명령을 실행할까요?"는 어느 일인지 글로는 알 수 없다. 하나라도 모르는 낱말이 있으면 읽지 않은 것이고, 그때 물음은 그대로 남아 단추를 기다린다.
// 그래도 AI의 말은 앞뒤에서 다른 길을 내놓을 수 있어, 글로 쓴 허용은 EG-Desk가 직접 돌리지 않는다. AI가 똑같은 것을 다시 부를 때 한 번 통과할 뿐이다(decisionFirstReply).
// 거절은 아무것도 하지 않는 쪽이라 거절하는 말만 있으면 그대로 받고, "아니요"는 물음이 그 일을 해도 되는지로 읽히면 받는다.
const set = text => new Set(text.split(' '))
const AGREE = set('네 네네 넵 넹 예 응 그래 그래요 ㅇㅇ ㅇㅋ 좋아 좋아요 좋습니다 오케이 ok okay yes 해 해줘 해주세요 하세요')
const GO = set('허용 허용해 허용해줘 허용해주세요 허용합니다 허용할게요 승인 승인해 승인해줘 승인해주세요 승인합니다 승인할게요 실행 실행해 실행해줘 실행해주세요 실행하세요 진행 진행해 진행해줘 진행해주세요 진행하세요 ahead')
const GO_OF = { delete: set('지워 지워줘 지워주세요 지우세요 삭제 삭제해 삭제해줘 삭제해주세요 삭제하세요'), overwrite: set('바꿔 바꿔줘 바꿔주세요 바꾸세요'), press: set('눌러 눌러줘 눌러주세요 누르세요') }
const ALONG = set('이번만 그렇게 그대로 이대로 지금 바로 줘 주세요 부탁해요 부탁드려요 부탁드립니다 실행해도 진행해도 돼요 됩니다 go')
const NO = set('거절 거절해 거절합니다 거절할게요 취소 취소해 취소해줘 취소해주세요 취소하세요 취소합니다 그만 그만해 그만해주세요 그만하세요 중단 중단해 중단해주세요 멈춰 멈춰줘 멈춰주세요 안돼 안돼요 안됩니다 cancel')
const DO_NOT = /^(?:(?:실행|진행|허용|승인|삭제|푸시)?하|지우|바꾸|누르)지(?:마|마요|마세요|말아|말아줘|말아주세요|말아요)$/
const BARE_NO = set('아니 아니요 아니오 아뇨 ㄴㄴ no nope')

// AI의 물음에 있어도 되는 낱말. 이 밖의 낱말이 있으면 다른 것을 함께 묻는 것일 수 있다.
const NAMED = '\u25a3', PART = '\u25a2' // 그 일 그대로 적은 것, 그 한 부분
const BESIDE = /^(?:[\u25a3\u25a2](?:을|를|은|는|이|가|도|에)?|(?:이|그|위|아래|해당|이것|이걸|그것|그걸|명령|명령어|파일|버튼|단추|웹|페이지)(?:을|를|은|는|이|가|에서|의|도)?|을|를|은|는|가|도|지금|바로|정말|그대로|이대로|그럼|그러면|한|번|한번|번만|이번만|제가|통째로|강제|강제로|원격에|될까요|되나요|되겠습니까|되는지|될지|괜찮을까요|괜찮나요|괜찮은가요|좋을까요|드릴까요|알려|답해|말씀해|주세요|주시겠어요|should|shall|may|can|do|you|want|me|i|to|go|ahead|with|this|the|that|exact|command|file|button|it|now|is|ok|okay)$/
const ASKS = /^(?:(?:실행|진행|계속|허용|승인|삭제|푸시)?(?:해도|할까요|할지|해볼까요|해드릴까요|하시겠습니까|하시겠어요)|돌려도|돌릴까요|지워도|지울까요|바꿔도|바꿀까요|덮어써도|덮어쓸까요|눌러도|누를까요|올려도|올릴까요|run|execute|proceed|delete|overwrite|press|approve|allow)$/
const OR_NOT = /^(?:취소|취소할까요|중단|중단할까요|멈출까요|그만둘까요|말까요|말지|아니면|또는|혹은|or|cancel|not)$/
const VERB_OF = { command: /^(?:실행|돌|푸시|run|execute)/, delete: /^(?:지워|지울|삭제|delete)/, overwrite: /^(?:바꿔|바꿀|덮어|overwrite)/, press: /^(?:눌러|누를|press)/ }
const NOUN_OF = { command: /명령|command/, delete: /파일|file/, overwrite: /파일|file/, press: /버튼|단추|button/ }

const plain = text => String(text ?? '').normalize('NFC').toLowerCase()
/** 멈춘 일의 종류와, 그것을 그대로 적는 이름들. */
function namesOf({ command, own = null, shown = null }) {
  const press = own === 'page' ? /^press "([\s\S]*)" on (.+)$/.exec(command) : null
  if (press) return { kind: 'press', names: [press[1]] }
  if (shown?.path) return { kind: shown.kind === 'delete' ? 'delete' : 'overwrite', names: [shown.path, String(shown.path).split('/').at(-1)] }
  return { kind: 'command', names: [command] }
}

// "아니요"에만 더 되는 것: 물음에 그 일을 가리키는 이름이나 그 명령 속 낱말이 있어도 된다. 할까요만으로는 무엇을 묻는지 모르니 하는 일을 말해야 한다.
const TOLD = /^(?:원격|이력|커밋|가지|브랜치|저장소|폴더|푸시|삭제|변경|덮어쓰기)$/, JOSA = /(?:으로|에서|까지|을|를|은|는|이|가|도|에|의|로|와|과)$/
const WORK = /^(?:(?:실행|진행|허용|승인|삭제|푸시)(?:해도|할까요|할지|해볼까요|해드릴까요|하시겠습니까|하시겠어요)|돌려도|돌릴까요|지워도|지울까요|바꿔도|바꿀까요|덮어써도|덮어쓸까요|눌러도|누를까요|올려도|올릴까요|run|execute|proceed|delete|overwrite|press|approve|allow)$/
// 묻고 나서 덧붙인 말이 다른 길을 내놓으면, "네"가 어느 쪽인지 모른다.
const OTHER_WAY = /또는|아니면|혹은|대신|다른 (?:명령|파일|길|쪽|가지|이름)|어느|어떤|방법|선택|골라|고르|말고|원하시|정해|\b(?:or|instead|other|which|rather|prefer|alternatively)\b/

// 그 명령 바로 뒤에 이어진 것이 있으면 더 긴 다른 명령이다(rm -rf src/*).
const LONGER = /\u25a3(?:\/|\*(?!\*))/

/** AI가 마지막에 물은 말: 물음마다의 낱말, 그 뒤에 덧붙인 말. */
function askedLast(said, ask) {
  if (typeof said !== 'string' || !said.trim()) return null
  const { kind, names } = namesOf(ask)
  let text = said.normalize('NFC')
  // 글자까지 같아야 그 일이다: git branch -d와 -D, "보내기"와 "보내기 취소"는 다르다.
  for (const name of names.map(name => String(name).normalize('NFC').trim()).filter(name => name.length > 1).sort((a, b) => b.length - a.length)) {
    if (kind === 'press') for (const [open, close] of ['""', "''", '``', '“”', '‘’', '「」', '[]']) text = text.replaceAll(open + name + close, `${open}${NAMED}${close}`)
    else text = text.replaceAll(name, NAMED)
  }
  text = plain(text).replace(/해\s+(?=드릴까요|볼까요)/g, '해')
  text = text.replace(/`([^`\n]+)`/g, (whole, inside) => inside === NAMED ? NAMED : inside.trim().length > 1 && plain(ask.command).includes(inside.trim()) ? PART : whole)
  const marked = text.match(/[^?？.!。\n]*[?？]/g), questions = marked ?? text.split(/[.!。\n]+/).filter(line => line.trim()).slice(-1)
  const each = questions.map(question => question.split(/[\s,?？/·*()[\]"'“”‘’:;]+/).filter(Boolean))
  return { kind, text, each, words: each.flat(), after: marked ? text.slice(Math.max(text.lastIndexOf('?'), text.lastIndexOf('？')) + 1) : '', asks: marked !== null || /되는지|될지|할지|알려|말씀|답해/.test(questions.join(' ')) }
}
/** 물음마다 멈춘 일이 통째로 적혀 있고, 다른 것은 함께 묻지 않는가. orNot: '실행할까요? 아니면 취소할까요?'도 된다. 같은 이름의 다른 폴더 파일을 말했으면 어느 것인지 모른다. */
function asksExactly(asked, { orNot = false } = {}) {
  return asked !== null && asked.asks && !LONGER.test(asked.text) && asked.words.some(word => ASKS.test(word)) && asked.words.some(word => word.startsWith(NAMED)) && !asked.words.some(word => word.startsWith(PART)) && !asked.text.includes(`/${NAMED}`) &&
    asked.each.every(question => question.some(word => word.startsWith(NAMED) || (orNot && OR_NOT.test(word)))) &&
    asked.words.every(word => BESIDE.test(word) || ASKS.test(word) || (orNot && OR_NOT.test(word))) && !OTHER_WAY.test(asked.after)
}
/** 그 물음에 쓴 "아니요"가 멈춘 일의 거절인가. later: 묻고 나서 다른 답이 있었으면 그 일을 통째로 적어 다시 물었을 때만. */
function asksForNo(asked, ask, later) {
  if (asksExactly(asked, { orNot: true })) return true
  if (later || !asked?.words.some(word => ASKS.test(word))) return false
  const { kind, text, words } = asked
  if (words.every(word => BESIDE.test(word) || ASKS.test(word) || OR_NOT.test(word)) && (words.some(word => VERB_OF[kind].test(word)) || text.includes(NAMED) || NOUN_OF[kind].test(text))) return true
  const own = new Set(plain(ask.command).split(/[^\p{L}\p{N}_.-]+/u).filter(word => word.length > 1)), told = word => TOLD.test(word) || own.has(word)
  return asked.each.length === 1 && words.some(word => WORK.test(word)) && words.every(word => BESIDE.test(word) || ASKS.test(word) || told(word) || told(word.replace(JOSA, '')))
}

/**
 * 글로 쓴 답을 읽는다 → 'accept' | 'decline' | null(분명하지 않음).
 * ask: 멈춘 물음 { command, own, shown }. said: AI가 그 사람에게 마지막으로 한 말. later: 묻고 나서 다른 답이 있었다("아니요"를 더 좁게 읽는다. 허용은 늘 좁다).
 */
export function heldAnswerInWords(reply, { ask, said, later = false } = {}) {
  const words = plain(reply).replace(/\[[^\]]*\]\(agent:\/\/[^)]*\)|^\s*(?:@\S+\s+)+/g, ' ').replace(/지\s+(?=마|말아)/g, '지').replace(/안\s+(?=돼|됩)/g, '안').split(/[\s,.!~]+/).filter(Boolean)
  if (!words.length || !ask) return null
  const { kind } = namesOf(ask), asked = askedLast(said, ask), no = word => NO.has(word) || DO_NOT.test(word), go = word => GO.has(word) || GO_OF[kind]?.has(word) === true
  if (words.some(no)) return words.every(word => no(word) || BARE_NO.has(word) || AGREE.has(word) || ALONG.has(word)) ? 'decline' : null
  if (words.some(word => BARE_NO.has(word))) return words.every(word => BARE_NO.has(word)) && asksForNo(asked, ask, later) ? 'decline' : null
  if (!words.every(word => AGREE.has(word) || go(word) || ALONG.has(word)) || words.every(word => ALONG.has(word))) return null
  return asksExactly(asked, { orNot: words.some(go) }) ? 'accept' : null
}
