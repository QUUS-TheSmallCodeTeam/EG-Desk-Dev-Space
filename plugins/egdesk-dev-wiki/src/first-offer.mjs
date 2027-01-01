// 개발 위키를 처음 받은 컴퓨터에는 정리 담당과 결정 모델이 꺼져 있다. 적어 주지 않으면 무엇이 빠져 있는지 아무도 모른다.
// 사람이 직접 한 말 하나에 한 번만 알린다. 구독과 돈을 쓰고 대화의 글이 나가는 일이라 켤지는 사용자가 정하며, 여기서 켜지 않는다.
import { monthlyCapUsd } from './decision-ledger.mjs'
import { editorPath } from './editor-trouble.mjs'
import { ownCommand } from './install/paths.mjs'

/** 아직 켜거나 끈 적이 없는 것의 안내. 이미 정했거나 한 번 알렸으면 빈 글이다. 질문 하나의 값은 README의 '시간과 값'에 있는 실측이다. */
export function firstOffer(store, env = process.env) {
  try {
    if (env.EGDESK_DEV_WIKI_FIRST_OFFER === 'off') return ''
    const lines = [
      env.EGDESK_DEV_WIKI_AUTO_RECORD !== 'off' && !editorPath(env, store) && store.offerOnce('editor') &&
        `- 정리 담당: 켜면 T3 대화에서 사용자가 정한 말과 새 커밋을 뒤에서 개발 위키에 옮긴다. 꺼져 있으면 대화의 AI가 직접 남긴 것만 적힌다. 로그인된 Claude Code의 구독 사용량을 쓴다. 켜기: ${ownCommand()} editor on`,
      env.EGDESK_DEV_WIKI_DECISION === undefined && store.decisionRouting() === null && store.offerOnce('decision') &&
        `- 결정 모델: 켜면 말의 뜻에 맞는 위키 글을 고르고, 답을 끝낼 때 빠진 일과 화면 글에 남은 제작 지시를 짚는다. 꺼져 있으면 글은 낱말로만 고르고 제작 지시는 짚지 못한다. 대화에서 주고받은 글과 AI에게 맡기는 글, 위키 글의 앞부분, 새로 쓴 문서와 화면 글이 이지데스크 앱을 거쳐 Google의 Gemini로 가고(비밀값은 뺌), 질문 하나에 약 0.0015달러, 한 달에 많아야 ${monthlyCapUsd(env)}달러가 든다. 앱 설정에 Gemini 열쇠와 사용 동의가 있고 앱의 서버가 EGDESK_DECISION_RELAY=on으로 켜져 있어야 한다(T3가 여는 서버는 그렇게 켜진다). 켜기: ${ownCommand()} decision on`,
    ].filter(Boolean)
    return lines.length ? ['이 컴퓨터의 개발 위키에서 아직 켠 적 없는 것이에요. 켤지는 사용자가 정하니, 하던 일을 마친 답 끝에 짧게 알려 주세요. 그대로 두면 꺼진 채로 있고, 이 안내는 이번 한 번만 나와요.', ...lines].join('\n') : ''
  } catch { return '' }
}
