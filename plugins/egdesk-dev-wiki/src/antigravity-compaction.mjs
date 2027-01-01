// Antigravity의 대화와 Codex가 스스로 띄운 작업자는 요약돼도 훅으로 알리지 않고, 알리는 엔진에서도 그 훅이 끊길 수 있다. 대화 기록에 남은 요약 줄의 때로, 앞서 붙인 글이 문맥에서 사라졌는지 안다.
import { linesFromEnd } from './conversation.mjs'

// 되붙이는 글과 같은 호출에 붙을 다른 글이 있으면 둘을 합쳐 한 번에 보내는 한도 안에 둔다.
const TOGETHER = 9400
export const SHARED_START = 5400
export const roomAfter = text => TOGETHER - text.length - 2
/** 도구에 걸린 글은 많아야 6,000자라서 되붙인 글이 이보다 길면 넘친 만큼 줄인다. */
export const NOTICE_ROOM = TOGETHER - 6000 - 2

const COMPACTED = {
  antigravity: ['"type":"CHECKPOINT"', row => row.type === 'CHECKPOINT' && row.source === 'SYSTEM' && row.created_at],
  codex: ['"type":"compacted"', row => row.type === 'compacted' && row.timestamp],
  claude: ['"subtype":"compact_boundary"', row => row.type === 'system' && row.subtype === 'compact_boundary' && row.timestamp],
}

/** 대화 기록에 남은 마지막 요약의 때(밀리초), 없으면 0. 글에 인용된 요약 줄은 따옴표가 바뀌어 있어 걸리지 않는다. */
export function lastCompaction(file, engine) {
  const [mark, when] = COMPACTED[engine]
  try {
    // Codex의 요약 줄은 남긴 대화를 통째로 담아 2MB를 넘기도 한다.
    for (const line of linesFromEnd(file, [mark], { most: 8 * 1024 * 1024 })) {
      const at = when(JSON.parse(line))
      if (at) return Date.parse(at) || 0
    }
  } catch { /* 기록을 읽지 못하면 요약되지 않은 것으로 본다. */ }
  return 0
}
