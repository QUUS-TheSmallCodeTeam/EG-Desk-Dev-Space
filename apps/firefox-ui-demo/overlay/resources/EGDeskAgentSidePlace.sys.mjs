// One place for a conversation (flag EGDESK_AGENT_SIDE_PLACE, default off, only with EGDESK_AGENT_CHAT_LIST and EGDESK_AGENT_PROJECTS; docs/design/EGDESK_SIDE_AGENT_CHAT.md, 5).
// The place is the Chat card that stands in the Side Panel. Here is only what can be told without a screen; the screen side is in eg-desk-surface.uc.js (talkPlaceOn).

export const AGENT_SIDE_PLACE_FLAG = 'EGDESK_AGENT_SIDE_PLACE';
// The bridge lists capabilities.agentSidePlace = true while the three switches are on; an older bridge, or any of them off, never does.
export function agentSidePlaceEnabled(bridgeState) { return bridgeState?.capabilities?.agentSidePlace === true; }

// The conversation the place showed last is kept by itself: what the Side Panel saves of itself keeps only the fields it knows (normalizeSideDockPrefs).
export const AGENT_SIDE_PLACE_PREF_KEY = 'egdesk.agentSidePlace.v1';
export function savedTalkId(saved) { return typeof saved?.threadId === 'string' && saved.threadId ? saved.threadId : null; }

export const AGENT_SIDE_PLACE_TEXT = Object.freeze({
  back: '← 대화로', // as '← Agent 상세로' and '← Agent 목록으로' in the settings
  backTitle: name => (name ? `${name} 대화로 돌아가기` : '대화로 돌아가기'),
});

// Which conversation the place opens with when it is asked for by itself: the one it showed last, else the one talked in last. One that is gone, lies on a card on the Desk
// (`lies`) or has nothing in it (`empty`) is none of them. null: the list, there is somebody to choose first. `toWrite`: there are words to put in, so an empty one will do.
export function talkToOpen({ saved = null, active = null, exists, lies, empty, toWrite = false }) {
  return [savedTalkId(saved), active].find(id => id && exists(id) && !lies(id) && (toWrite || !empty(id))) || null;
}
