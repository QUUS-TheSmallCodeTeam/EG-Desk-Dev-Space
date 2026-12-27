// u3 (D10): EG-Desk's own file and command tools answer { status: 'no_folder', code } when the conversation has no project folder. The engine (Claude) read that word aloud ("EG-Desk가 no_folder를
// 반환했는데…"). The refusal now also carries the person's own sentence, the first sentence of the screen's existing text for this case (overlay CHAT_REQUEST_PROJECT_CONNECT), and a closed hint like
// the page tools' grantHint, so the engine words the reason instead of the code. The status and code stay as they were (the shadow checks and the tests read them).
export const NO_FOLDER_MESSAGE = '연결된 프로젝트 폴더가 없습니다.'
export const NO_FOLDER_HINT = Object.freeze({ needs: 'project_folder' })
// r1224: a project chosen with a message is not remembered once EG-Desk is closed, and EG-Desk does not go back to that folder by itself (the screen says that no project is set). When the
// conversation worked in one before, the refusal says in which, and that it can be chosen again. lastProject: { name, branch } or null; branch: it was the conversation this one branched from.
const lastProjectText = ({ name, branch }) => (branch ? `이 대화가 갈라져 나온 대화는 '${name}' 프로젝트 폴더에서 일했지만 이 대화는 그 폴더에 연결되어 있지 않습니다.`
  : `이 대화는 전에 '${name}' 프로젝트 폴더에서 일했지만 지금은 그 폴더에 연결되어 있지 않습니다.`) + ' 대화의 ··· 메뉴 ‘실행 프로젝트’에서 그 프로젝트를 다시 고르고 보내면 그 폴더에서 이어집니다.'
export const noFolderBody = (code, lastProject = null) => ({ status: 'no_folder', code, message: lastProject ? `${NO_FOLDER_MESSAGE} ${lastProjectText(lastProject)}` : NO_FOLDER_MESSAGE, hint: NO_FOLDER_HINT })
