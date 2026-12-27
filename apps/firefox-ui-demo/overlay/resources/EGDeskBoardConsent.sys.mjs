// Round k (L78, flag EGDESK_BOARD_CONSENT, default off): a Board-level consent for decision-model features in that Board's conversations.
// Choosing an Agent is not a public consent. The Board owner says, per Board, which of the features that are off in Board conversations may run there.
// Stored in the Board body: body.agenda.consent = { features: [...], grantedAt }. Pure rules only (no DOM, no storage): the screen saves the body through its
// normal Board save path; the helper reads the saved Board and asks boardConsentAllows. Nothing here reads or writes memory, grants or other Boards' data.

export const BOARD_CONSENT_FLAG = 'EGDESK_BOARD_CONSENT';
export function boardConsentEnabled(bridgeState) { try { return bridgeState?.capabilities?.boardConsent === true; } catch { return false; } }
// Round l (L126, flag EGDESK_BOARD_TOPIC, default off, needs EGDESK_BOARD_CONSENT): the two topic features can be turned on only while this is listed.
export const BOARD_TOPIC_FLAG = 'EGDESK_BOARD_TOPIC';
export function boardTopicEnabled(bridgeState) { try { return bridgeState?.capabilities?.boardConsent === true && bridgeState?.capabilities?.boardTopic === true; } catch { return false; } }
export const BOARD_TOPIC_FEATURES = Object.freeze(['topicSave', 'topicReuse']);
// Flag EGDESK_BOARD_MULTI_COLLAB (default off): evidenceRead gets a meaning on a Board, the open cards and the material shared in a Board Thread bound to it.
// It can be turned on only where the caller passes { multiCollab: true }; the DM row grants described below stay what they are.
export const BOARD_MULTI_COLLAB_CONSENT_FEATURES = Object.freeze(['evidenceRead']);
export function boardEvidenceConsentEnabled(bridgeState) { try { return bridgeState?.capabilities?.boardConsent === true && bridgeState?.capabilities?.boardMultiCollab === true; } catch { return false; } }

// The six features that are off in a Board conversation, and what each one needs to mean the same thing on a Board.
// scope = what the consent is keyed to; on = whether this round can turn it on; reason = why not (reported, never shown as a switch).
export const BOARD_CONSENT_FEATURES = Object.freeze({
  nunchiBrowser: Object.freeze({ on: true, scope: 'turn', reason: null }), // the browser-bounded turn's judgment of the person's message: reads that turn only, stores nothing
  decisionFirst: Object.freeze({ on: true, scope: 'turn', reason: null }), // the decision model's pick of a read-only command: that Agent's own folder, that turn only, stores nothing
  topicReuse: Object.freeze({ on: false, scope: 'dm-room', reason: 'topic memory is pinned to one native DM room and one person-to-Agent answer pair; a Board message is answered by several Agents' }),
  topicSave: Object.freeze({ on: false, scope: 'dm-room', reason: 'the topic graph needs one assistant answer per person message in order; Board answers of other Agents would enter one Agent\'s topics' }),
  pastSpeech: Object.freeze({ on: true, scope: 'board-agent', reason: null }), // L87: each Agent's own earlier lines (and the person's lines to it) in one Board Thread of this Board, keyed (Board, room, Agent); every line is re-checked against the run that wrote it
  evidenceRead: Object.freeze({ on: false, scope: 'dm-row', reason: 'row grants are created only in a DM; a Board has no way for the person to grant a row, so enabling it would read nothing' }),
});
export const BOARD_CONSENT_ORDER = Object.freeze(Object.keys(BOARD_CONSENT_FEATURES));
export const BOARD_CONSENT_ENABLEABLE = Object.freeze(BOARD_CONSENT_ORDER.filter(id => BOARD_CONSENT_FEATURES[id].on));
// With the topic flag on, topicReuse and topicSave join the list, and with multiCollab evidenceRead does (same fixed order); without them the list is exactly as before.
export function enableableFeatures(topic = false, options = {}) {
  const added = [...(topic === true ? BOARD_TOPIC_FEATURES : []), ...(options?.multiCollab === true ? BOARD_MULTI_COLLAB_CONSENT_FEATURES : [])];
  return added.length ? BOARD_CONSENT_ORDER.filter(id => BOARD_CONSENT_FEATURES[id].on || added.includes(id)) : BOARD_CONSENT_ENABLEABLE;
}

// New words people see (not approved yet): all of them live here, so the final report can list them.
export const BOARD_CONSENT_TEXT = Object.freeze({
  menu: '허락…',
  menuTitle: '이 보드 대화에서 켤 수 있는 기능 고르기',
  heading: '이 보드 대화에서 허락',
  labels: Object.freeze({ nunchiBrowser: '브라우저 눈치 판정', decisionFirst: '결정 모델 빠른 경로', pastSpeech: 'Agent별 지난 발언 재사용' }),
  // Round l (L126, flag EGDESK_BOARD_TOPIC): the two topic choices' words, kept apart so the three-feature text above is as before.
  topicLabels: Object.freeze({ topicSave: '주제 기억 저장', topicReuse: '저장한 주제 기억 재사용' }),
  topicTitles: Object.freeze({
    topicSave: '이 보드의 보드 스레드에서 한 Agent에게만 한 말과 그 답을 그 Agent의 주제 기억으로 저장합니다. 끄면 저장본을 삭제합니다',
    topicReuse: '저장한 주제 기억을 같은 Agent의 다음 답에 다시 씁니다. 저장을 켜야 쓸 것이 생깁니다',
  }),
  // Flag EGDESK_BOARD_MULTI_COLLAB: the words of its one choice, kept apart in the same way.
  multiCollabLabels: Object.freeze({ evidenceRead: '보드 열린 카드와 공유 자료 참고' }),
  multiCollabTitles: Object.freeze({
    evidenceRead: '이 보드에 묶인 보드 대화에서 열린 카드 요약과 이 방에 첨부한 자료를 멤버들이 이어서 참고하게 합니다. 1:1 개인 대화 기억이나 가림 카드는 포함하지 않습니다',
  }),
  titles: Object.freeze({
    nunchiBrowser: '브라우저 작업 대화에서 결정 모델이 내 말을 판정하게 합니다',
    decisionFirst: '결정 모델이 읽기 전용 명령을 먼저 골라 돌리게 합니다',
    pastSpeech: '이 보드의 보드 스레드에서 각 Agent가 자기 지난 발언과 내가 그 Agent에게 한 말만 다시 쓰게 합니다',
  }),
  speechCandidateTitle: '이 보드에서 허용한 이 Agent의 최근 발언',
  saved: '허락을 저장했습니다.',
  saveFailed: '허락을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
});

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const hasAgenda = body => isObject(body) && Object.hasOwn(body, 'agenda') && isObject(body.agenda);
const MAX_CONSENT_FEATURES_LIST = 256;

/** The enabled features of a saved Board body, in a fixed order; unknown or not-enableable names are dropped. Nothing saved reads as []. */
export function consentFeaturesOf(body, topic = false, options = {}) {
  try {
    if (!hasAgenda(body) || !Object.hasOwn(body.agenda, 'consent')) return [];
    const consent = body.agenda.consent;
    if (!isObject(consent) || !Object.hasOwn(consent, 'features')) return [];
    const list = consent.features;
    if (!Array.isArray(list) || list.length > MAX_CONSENT_FEATURES_LIST) return [];
    const picked = new Set();
    for (const item of list) if (typeof item === 'string') picked.add(item);
    return enableableFeatures(topic, options).filter(id => picked.has(id));
  } catch {
    return [];
  }
}

/** The helper's question: may this feature run in a conversation of this Board? Only a saved, exact feature name counts. */
export function boardConsentAllows(body, feature, topic = false, options = {}) {
  try {
    return enableableFeatures(topic, options).includes(feature) && consentFeaturesOf(body, topic, options).includes(feature);
  } catch {
    return false;
  }
}

/** Turn one feature on or off. { changed, body, reason }; the input body is never modified. Empty consent is removed, so the body is as before. */
export function setConsentFeature(body, feature, on, now = Date.now(), topic = false, options = {}) {
  try {
    if (!hasAgenda(body) || !enableableFeatures(topic, options).includes(feature) || typeof on !== 'boolean') return { changed: false, body, reason: 'invalid' };
    const current = consentFeaturesOf(body, topic, options);
    if (current.includes(feature) === on) return { changed: false, body, reason: 'same' };
    const next = enableableFeatures(topic, options).filter(id => (id === feature ? on : current.includes(id)));
    const { consent: _old, ...agenda } = body.agenda;
    const grantedAt = Number.isSafeInteger(now) && now > 0 ? now : Date.now();
    return { changed: true, reason: null, body: { ...body, agenda: next.length ? { ...agenda, consent: { features: next, grantedAt } } : agenda } };
  } catch {
    return { changed: false, body, reason: 'invalid' };
  }
}
