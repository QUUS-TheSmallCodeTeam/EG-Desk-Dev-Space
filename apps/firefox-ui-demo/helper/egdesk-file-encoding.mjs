// The text of a file and the bytes it is saved as. A file is read as text only when writing that text back gives exactly the bytes it had, so an edit
// changes the edited place and nothing else. Two encodings: UTF-8 (a byte order mark stays in the text), and CP949, in which older Korean programs and Excel's "CSV"
// save. Node's own 'euc-kr' decoder knows only the 2,350 common syllables and reads the other 8,822 ('똠', '펲') as broken letters, so those are put in here:
// CP949 gives them, in Unicode order, the byte pairs KS X 1001 leaves free.
//
// Bytes of another country's encoding can happen to be CP949 too: a Chinese file (GB2312) nearly always is, and reads as '와빵츰냔'. So text counts as Korean only
// when most of its letters are syllables Korean is really written with (EVERYDAY). Measured on 370,000 Korean words, names and invoice words against word lists in 14
// other encodings: two Korean words are missed 0.2% of the time, eight Chinese words are taken for Korean 0.1% of the time (nearly always without this).
//
// Pure: no I/O, no clock.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const HANGUL_FIRST = 0xac00, HANGUL_LAST = 0xd7a3
const EVERYDAY = new Set('가각간갈감값갔강같개객갱거건검것게겠겨격견결겹경계고곳공과곽관광괜교구국권귀규그근글금급기긴길김까꺼께꼭꽃꽤꾸꿀뀌뀐끊끌끔끝나난날남낮낱내낸냈너넋널넘넣네념녕노녹놀농높놓누눈눌뉴느는늘늙능늦니닉닌님다닦단닫달닭닮담답당대댁더던덜덮데델도독돈돌돕동됐되된될됨두둔둘둥뒤듈드든들등디딩따딱딸때떠떡떤떻또뚜뛰뜨뜻띄라락람래랜량러런럼레렌려력련렬령례로록론롤롬롯료루룹류르른를름리릭린림립링마막만많말맛맞매맥맵맹머먼멈멋멍메며면명몇모목몰몸못몽무묵묶문묻물뭐뭘므미민믿밀밋및바박밖반받발밝밤밥방배백버번벌범법벗벤벨벽변별병보복볶본볼봄봉봤뵈뵙부북분불붓붕붙뷔뷰브블비빈빌빗빙빚빛빠빨빵빼뽑뿌뿐사삭산살삶삼샀상새색생샷서석섞선설섬성세셈셔션소속손송수숙순술숨숲쉬쉴쉽스습승시식신실심싶쌀쏘쏟쓰쓴쓸씨씩씻아안않알앎암았앙앞애액앤앱야약얇양어억언얼엄업없엇었에엔엘여역연열염영옆예오옥온올옮와완왔왕왠외왼요용우운울움웃웅워원월웨웹위윗유육윤율으은을음응의이인일읽잃임입잇있잉잊잎자작잔잘잠잡장재쟁저적전절젊점접정젖제젝젤져졌조족존졸좁종좌죄주죽준줄줌중쥐즉즐증지직진질짐집짜짧쪼쪽쫓찌찜차착찮찰참창찾채책챙처천철첨첫청체쳐초촉촌총최추축춘출춤충취츠측층치칙친침칩칭카칸칼캐캔캡커컨컬컴컵케켓켜켬코콘쾌쿠쿨퀴크큰클키타탁탈탐탕태택탭터턴털테텍텐템토톤톨통퇴투툴튀트특튼틀틈티팀팅파판팜팝팡패퍼펌페펜펴편펼평포폭폴표푸풀품퓨프플피핀필핑하학한할함합항해핵햄햇했행향허헌험헤헬혀현협형호혼홀홍화확환활황회획횟효후훈훌훨휘휴흐흔흘흙흡흥희히힌')
const EVERYDAY_SHARE = 0.6
const LETTER = /\p{L}/u
let table = null // { toChar: Uint16Array(byte pair), toPair: Uint16Array(char) }, 0 = none; made at the first file that is not UTF-8

function cp949Table() {
  if (table) return table
  const toChar = new Uint16Array(0x10000), toPair = new Uint16Array(0x10000)
  const put = (pair, code) => { toChar[pair] = code; if (!toPair[code]) toPair[code] = pair }
  let common
  try { common = new TextDecoder('euc-kr', { fatal: true }) } catch { return (table = { toChar, toPair }) } // a Node without this decoder: no file is read as CP949
  for (let lead = 0xa1; lead <= 0xfe; lead++) {
    if (lead === 0xc9 || lead === 0xfe) continue // kept for characters of one's own: they mean nothing on another machine
    for (let trail = 0xa1; trail <= 0xfe; trail++) {
      let char
      try { char = common.decode(Uint8Array.of(lead, trail)) } catch { continue }
      if (char.length === 1) put(lead << 8 | trail, char.charCodeAt(0))
    }
  }
  put(0xa2e6, 0x20ac); put(0xa2e7, 0xae) // € and ®, which Windows added
  let code = HANGUL_FIRST
  for (let lead = 0x81; lead <= 0xc6; lead++) for (let trail = 0x41; trail <= (lead <= 0xa0 ? 0xfe : 0xa0); trail++) {
    if ((trail > 0x5a && trail < 0x61) || (trail > 0x7a && trail < 0x81)) continue
    while (code <= HANGUL_LAST && toPair[code]) code++
    if (code > HANGUL_LAST) return (table = { toChar, toPair })
    put(lead << 8 | trail, code++)
  }
  return (table = { toChar, toPair })
}

function decodeCp949(bytes) {
  const { toChar } = cp949Table()
  const out = new Uint16Array(bytes.length)
  let n = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 0x80) { out[n++] = bytes[i]; continue }
    const code = i + 1 < bytes.length ? toChar[bytes[i] << 8 | bytes[++i]] : 0
    if (!code) return null
    out[n++] = code
  }
  return Buffer.from(out.buffer, 0, n * 2).toString('utf16le')
}

function encodeCp949(text) {
  const { toPair } = cp949Table()
  const out = Buffer.allocUnsafe(text.length * 2)
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) { out[n++] = code; continue }
    const pair = toPair[code]
    if (!pair) return { missing: String.fromCodePoint(text.codePointAt(i)) }
    out[n++] = pair >> 8; out[n++] = pair & 0xff
  }
  return { bytes: out.subarray(0, n) }
}

function readsAsKorean(text) {
  let letters = 0, everyday = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 0x80) continue
    if (EVERYDAY.has(text[i])) { letters++; everyday++ } else if (LETTER.test(text[i])) letters++
  }
  return letters > 0 && everyday >= letters * EVERYDAY_SHARE
}

/** { text, encoding: 'utf-8' | 'cp949' } of a file's bytes, or null when they are not exactly one of them, or are but do not read as Korean.
 * Whether the file is text at all (a NUL byte) is for the caller to look at first. */
export function readText(bytes) {
  try { return { text: UTF8.decode(bytes), encoding: 'utf-8' } } catch { /* not UTF-8 */ }
  const text = decodeCp949(bytes)
  return text !== null && readsAsKorean(text) && encodeCp949(text).bytes?.equals(bytes) ? { text, encoding: 'cp949' } : null
}

/** The bytes of a text in a file's encoding: { bytes }, or { missing } = the first character that encoding does not have. */
export const writeText = (text, encoding) => (encoding === 'cp949' ? encodeCp949(text) : { bytes: Buffer.from(text, 'utf8') })
