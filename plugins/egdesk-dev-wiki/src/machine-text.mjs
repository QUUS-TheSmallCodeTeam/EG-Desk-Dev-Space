// 기계가 사람 자리에 넣은 글을 알아보는 한 자리. 말로 글 고르기(selector)와 사람이 새로 쓴 글 가르기(speech-pieces)가 함께 쓴다.
// 틀은 Claude Code, Codex, OpenCode, T3 Code가 2026-12에 적은 그대로다. 사람이 틀을 인용하거나 설명한 말과 가르려고 표나 첫 줄이 통째로 맞을 때만 기계의 글로 본다.

const NAMED = '(?:\\s+[\\w-]+="[^"]*")+\\s*>'
// 덩어리를 싸는 표, 여는 표의 나머지, 닫히지 않은 채로 시작해도 끝까지 기계의 글인지. 이름만 적은 표는 사람이 물을 때도 쓰므로 닫혔을 때만 본다.
const TAGS = [
  ['system-reminder', '>', true], ['task-notification', '>', true], ['conversation-checkpoint', '>\\s*\\n', true],
  // Claude가 팀원, 작업자, 다른 세션의 글을 싸는 표. 보낸 이를 늘 속성에 적는다.
  ['teammate-message', NAMED, true], ['agent-message', NAMED, true], ['cross-session-message', NAMED, true],
  ['background-result', '\\s+kind="', true], // 명령에 든 따옴표와 줄바꿈을 그대로 적어, 여는 표가 끝나는 곳은 알 수 없다.
  ['hook_prompt', NAMED, true], ['artifact-view-context', NAMED],
  ...['system-update', 'ci-monitor-event', 'heartbeat', 'local-command-caveat', 'local-command-stdout', 'local-command-stderr', 'command-name', 'command-message', 'skill-format'].map(tag => [tag, '>']),
].map(([tag, rest, whole = false]) => ({ tag, open: new RegExp(`<${tag}${rest}`), close: `</${tag}>`, whole }))

/** 일하는 도중에 온 글이면 무엇이든 앞에 붙는 줄. 아래의 글이 누구의 것인지는 말해 주지 않는다. */
const ANY = 'The user sent a new message while you were working:'
const SENT = '(?:Another Claude session|A peer session|The coordinator) sent a message(?: while you were working)?:'
// 덩어리 바로 앞에 붙는 머리말과 바로 뒤에 붙는 안내 문단. 떨어져 있으면 사람이 옮겨 적은 것일 수 있어 떼지 않는다.
const LEAD = new RegExp(`(?:^|\\n)[^\\S\\n]*(?:(?:${SENT}|${ANY}|\\[SYSTEM NOTIFICATION - NOT USER INPUT\\]\\n(?:(?!\\[SYSTEM ).+\\n)+)\\s*){1,3}$`)
const GUIDE = /^\s*(?:That "[^"\n]+" is an agent working inside this same session\b|This (?:came|is) from another Claude session\b|This records activity in the conversation\b|This message was delivered by your host application\b|This was written by another person or one of their threads\b|After completing your current task, decide whether\/how to respond\b)[^\n]*/
const MID_TURN = new RegExp(`^\\s*${ANY}[^\\S\\n]*\\n`)

// 첫 줄이 이러면 뒤따르는 글까지 모두 기계가 쓴 것이다.
const HEADS = [
  new RegExp(`^${SENT}$`),
  /^Activity (?:was observed )?in the bound conversation\b.*:$/,
  /^\[(?:SYSTEM NOTIFICATION - NOT USER INPUT|SCHEDULED TASK - AUTOMATED FIRING OF A CONFIGURED PROMPT)\]$/,
  /^\[Workflow harness \u2014 computed task\]/,
  /^<artifact-content-authored-by-others\/>$/,
  /^This session is being continued from a previous conversation that ran out of context\. ./,
  /^Background \(from the session that started this one\):$/,
  /^Base directory for this skill: (?:\/|[A-Za-z]:\\).*$/,
  /^\(Re-invocation of \/\S+ \u2014 .+\)$/,
]
// 글 전체가 이것뿐일 때만 기계의 글이다. 명령에는 줄바꿈과 따옴표가 든다.
const WHOLE = [
  /^Background task completed\.$/,
  /^(?:Background command|Dynamic workflow) "[\s\S]+" (?:completed(?: \(exit code \d+\))?|failed(?: with exit code \d+)?|was stopped(?: after reaching its background time limit)?)\.?$/,
  /^Your response above was (?:cut off mid-stream|stopped by a safety classifier)\b.{40,}$/,
  /^\[Your previous response had no visible output\b.*\]$/,
  /^(?:\[Image: (?:source: \/|original \d).*\](?:\s*\n|$))+$/,
]

/** 기계가 넣은 덩어리가 놓인 자리들: [{ tag, from, to }]. 앞의 머리말과 뒤의 안내까지 함께이고, 차례대로이며 서로 겹치지 않는다. */
export function machineBlocks(text) {
  const found = []
  const asked = MID_TURN.exec(text)
  if (asked) found.push({ tag: '', from: 0, to: asked[0].length })
  for (const { tag, open, close } of TAGS) {
    let last
    for (let at = 0, end; (end = text.indexOf(close, at)) >= 0; at = end + close.length) {
      const start = text.slice(at, end).search(open)
      // 보낸 글이 같은 표를 이야기하면 그 안의 닫는 표가 먼저 나온다. 짝 없이 줄 첫머리에 온 닫는 표가 바깥 것이다.
      if (start < 0 && !(last && text[end - 1] === '\n')) continue
      let to = end + close.length
      for (let guide; (guide = GUIDE.exec(text.slice(to, to + 4000)));) to += guide[0].length
      if (start < 0) { last.to = to; continue }
      const from = at + start, near = Math.max(0, from - 2000), lead = LEAD.exec(text.slice(near, from))
      found.push(last = { tag, from: lead ? near + lead.index : from, to })
    }
  }
  // 바로 돌린 명령에 사람이 이어 적은 말은 남기고 표만 뗀다.
  if (found.some(({ tag }) => tag === 'command-name')) {
    for (const mark of ['<command-args>', '</command-args>']) {
      const from = text.indexOf(mark)
      if (from >= 0) found.push({ tag: 'command-args', from, to: from + mark.length })
    }
  }
  const blocks = []
  for (const block of found.sort((a, b) => a.from - b.from || b.to - a.to)) {
    const last = blocks.at(-1)
    if (last && block.from < last.to) last.to = Math.max(last.to, block.to)
    else blocks.push(block)
  }
  return blocks
}

/** 기계가 끼워 넣은 덩어리를 뗀 나머지. 닫히지 않은 덩어리로 시작하면 전부 기계의 글이라 빈 글이다. */
export function withoutMachineBlocks(text) {
  let rest = '', at = 0
  for (const { from, to } of machineBlocks(text)) { rest += text.slice(at, from) + ' '; at = to }
  rest = (rest + text.slice(at)).trim()
  return TAGS.some(({ open, whole }) => whole && rest.search(open) === 0) ? '' : rest
}

/** 덩어리를 뗀 나머지가 통째로 기계의 글인지. */
export function isMachineText(rest) {
  const text = rest.trim(), first = text.split('\n', 1)[0].trimEnd()
  return HEADS.some(pattern => pattern.test(first)) || WHOLE.some(pattern => pattern.test(text))
}
