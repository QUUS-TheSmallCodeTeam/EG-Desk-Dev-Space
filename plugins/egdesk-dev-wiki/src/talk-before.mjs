// 기록의 끝부분보다 앞에 있는 사람의 말과 화면에 보인 답.
// 도구를 오래 쓴 차례는 한 번에 수십 MB라, 끝부분만 읽으면 앞선 말이 없을 때가 많다. 덩이로 거슬러 읽으며 도구 줄은 풀지 않고 지나친다.
import fs from 'node:fs'

const STEP = 2 * 1024 * 1024
const PERSON = ['"role":"user"', '"type":"USER_INPUT"']
const ANSWER = ['"type":"text"', '"type":"output_text"', '"type":"PLANNER_RESPONSE"']
/** 사람이 친 말이 아닌 줄. 어디까지 읽을지 셀 때만 쓰고, 누구의 말인지는 부른 쪽이 가른다. */
const AUTOMATED = ['[T3 Code: ', 'Delegated task', '<task-notification', '<system-reminder', '<environment_context', '[Request interrupted by user', '"isMeta":true']
/** 말이 아닌 줄. 도구의 결과와, 엔진이 앞 대화를 줄여 넣은 요약이다. */
const isTool = line => line.includes('"type":"tool_result"') || line.includes('"isCompactSummary":true') || line.subarray(0, 200).includes('"type":"compacted"')

/** before 앞의 줄을 적힌 차례대로 준다. 사람의 말 most개를 찾거나 시간이 다 되면 거기까지만 준다. */
export function talkBefore(file, before, { most = 20, answers = 20, ms = 300 } = {}) {
  const until = Date.now() + ms, lines = []
  let handle, people = 0, replies = 0
  try {
    handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0))
    let cut = Buffer.alloc(0) // 덩이의 첫 줄은 앞 덩이에서 시작했으므로 그 덩이와 이어 본다.
    for (let end = before; end > 0 && people < most && Date.now() < until;) {
      const start = Math.max(0, end - STEP), read = Buffer.alloc(end - start)
      fs.readSync(handle, read, 0, read.length, start)
      const block = Buffer.concat([read, cut])
      const first = start ? block.indexOf(10) : -1
      cut = start ? block.subarray(0, first < 0 ? block.length : first) : cut
      end = start
      if (start && first < 0) continue
      const whole = block.subarray(first + 1)
      const marks = [...PERSON, ...(replies < answers ? ANSWER : [])]
      const found = marks.map(mark => whole.lastIndexOf(mark))
      for (let at = Math.max(...found); at >= 0 && people < most; at = Math.max(...found)) {
        const from = whole.lastIndexOf(10, at) + 1, to = whole.indexOf(10, at)
        const line = whole.subarray(from, to < 0 ? whole.length : to)
        const spoken = PERSON.some(mark => line.includes(mark))
        if (!isTool(line)) {
          if (spoken && !AUTOMATED.some(mark => line.includes(mark))) people++
          if (!spoken) replies++
          lines.push(line.toString('utf8'))
        }
        for (const [i, mark] of marks.entries()) if (found[i] >= from) found[i] = from ? whole.lastIndexOf(mark, from - 1) : -1
      }
    }
  } catch { /* 읽지 못하면 찾은 데까지만 쓴다. */ } finally { if (handle !== undefined) fs.closeSync(handle) }
  return lines.reverse()
}
