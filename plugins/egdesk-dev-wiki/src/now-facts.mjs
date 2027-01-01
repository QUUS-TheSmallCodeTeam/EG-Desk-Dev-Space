// `이지데스크 지금 상태`의 맨 앞에 얹을, 위키가 스스로 아는 사실. 온톨로지에는 적지 않으며 말할 것이 없으면 비어 있다.
import { decisionTrouble } from './decision-trouble.mjs'
import { editorTrouble } from './editor-trouble.mjs'
import { manyWritesLine } from './many-writes.mjs'
import { installTrouble } from './install/failures.mjs'

export const nowFacts = (store, env = process.env) => [...installTrouble(env), ...decisionTrouble(store, env), ...editorTrouble(store, env), ...manyWritesLine(store)]
