// The one list of files that are never read for an Agent or attached to a
// chat: keys, saved logins, cookies and environment files. Names and places
// only, except a ".key" file, whose first bytes tell a Keynote document apart.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import path from 'node:path'

// A path that has one of these anywhere in it, as a file or as a folder.
const NAMES = new Set([
  '.ssh', '.aws', '.gnupg', '.kube', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass',
  // Firefox and Chrome saved logins, keys and cookies
  'key4.db', 'cookies.sqlite', 'logins.json', 'logins-backup.json', 'cert9.db', 'pkcs11.txt', 'logins.json.bak', 'signedinuser.json', 'sessionstore-backups', 'sessionstore.jsonlz4',
  'gemini-decision-key.txt',
])
const PATTERNS = [
  // .env.example and the like show the names without the values.
  /^\.env(?:rc|[._-](?!(?:.*\.)?(?:example|sample|template)$).*)?$/,
  // Whatever stands after the name (production, local, a kept old one), except a document or a picture about them.
  /^(?:.*[_-]|\.)?credentials(?!(?:\..*)?\.(?:md|markdown|rst|rtf|pdf|docx?|odt|pages|hwpx?|pptx?|html?|png|jpe?g|gif|webp|heic|svg|bmp|tiff?|mp4|mov)(?:\.(?:bak|backup|old|orig|save|tmp|\d+)|~)*$)(?:\..*)?~*$/,
  // Downloaded or copied twice, or named for a place: "credentials (1).json", "credentials-production.json". Data only, so code beside it stays readable.
  /^(?:.*[_-]|\.)?credentials(?:\d+|[ _(-].*)\.(?:json|jsonc|json5|ya?ml|ini|toml|csv|tsv|env|xlsx?|plist|enc)(?:\.(?:bak|backup|old|orig|save|tmp|\d+)|~)*$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:[._-](?!pub$).*)?$/,
  /\.(?:pem|p8|p12|pfx|ppk|kdbx|key|jks|keystore|keychain|keychain-db|binarycookies)$/,
]
const KEY_NAME = /\.key$/
// Ordinary names that hold keys only in this folder.
const PLACES = [['library', 'keychains'], ['.docker', 'config.json'], ['gh', 'hosts.yml'], ['github cli', 'hosts.yml']]
// Names a project may well give a folder: these are protected as files only.
const FILE_PATTERNS = [/^cookies$/, /^id_[^.]+$/, /^(?:login data(?: for account)?|web data|local state)$/]
// SQLite keeps the same rows in the files next to the database.
const SIDE_FILE = /-(?:wal|shm|journal)$/

const cleanName = value => String(value || '').toLowerCase()
const either = (name, match) => match(name) || (SIDE_FILE.test(name) && match(name.replace(SIDE_FILE, '')))

// auth.json is a sign-in only where programs keep their settings: one or two
// folders below a dot folder (.codex, .config/name), one or two folders below
// .local/share or .local/state, in Application Support or its Windows
// counterpart AppData/Roaming, or in this app's own engine folders.
// Elsewhere it is an ordinary name, such as a translation file.
const SIGN_IN_NAME = /^(?:mcp-)?auth\.json$/
const isSignInPlace = folders => folders.slice(-2).some(name => /^\.[^.]/.test(name)) ||
  [-3, -4].some(at => folders.at(at) === '.local' && ['share', 'state'].includes(folders.at(at + 1))) ||
  folders.some((name, index) => ['application support', 'engine-homes'].includes(name) || (name === 'roaming' && folders[index - 1] === 'appdata'))

// Composer keeps its sign-in next to the project's composer.json.
const isComposerSignIn = (filePath, isLast) => isLast && path.isAbsolute(filePath) && existsSync(path.join(path.dirname(filePath), 'composer.json'))

export const isProtectedSegment = value => {
  const name = cleanName(value)
  return !!name && either(name, item => NAMES.has(item) || PATTERNS.some(pattern => pattern.test(item)))
}
export const isProtectedFileName = value => isProtectedSegment(value) || either(cleanName(value), item => FILE_PATTERNS.some(pattern => pattern.test(item)))

export function hasProtectedPathSegment(filePath) {
  const parts = String(filePath || '').split(/[\\/]+/).filter(Boolean)
  return parts.some((part, index) => isProtectedSegment(part) || PLACES.some(([folder, name]) => cleanName(part) === name && cleanName(parts[index - 1]) === folder) ||
    (SIGN_IN_NAME.test(cleanName(part)) && (isSignInPlace(parts.slice(0, index).map(cleanName)) || isComposerSignIn(filePath, index === parts.length - 1))))
}

export const isProtectedFilePath = filePath => hasProtectedPathSegment(filePath) || isProtectedFileName(String(filePath || '').split(/[\\/]+/).pop())

// "talk.key" is a Keynote document when it is a ZIP file, and a private key
// otherwise. Only its own name is open to question: a protected folder above
// it, or a name that is protected without ".key", stays protected.
export const isKeyFileName = filePath => KEY_NAME.test(cleanName(filePath))
export const isKeynoteBytes = bytes => !!bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4
export function isProtectedUnlessKeynote(filePath) {
  if (!isKeyFileName(filePath)) return isProtectedFilePath(filePath)
  const name = String(filePath).split(/[\\/]+/).pop()
  return hasProtectedPathSegment(String(filePath).slice(0, -name.length)) || isProtectedFileName(name.slice(0, -4)) || PATTERNS.slice(0, -1).some(pattern => pattern.test(cleanName(name)))
}
export function isKeynoteFile(filePath) {
  let fd = null
  try {
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    const head = Buffer.alloc(4)
    return fstatSync(fd).isFile() && readSync(fd, head, 0, 4, 0) === 4 && isKeynoteBytes(head)
  } catch { return false }
  finally { if (fd !== null) closeSync(fd) }
}

// A hard link has no link to follow: it is the protected file under another
// name. Looked for only when the file has more than one name, among the
// protected names in its own folder and in every folder above it (the home
// folder too). One that is kept anywhere else is not found.
export function isHardLinkToProtected(filePath) {
  const look = file => { try { return lstatSync(file, { bigint: true }) } catch { return null } }
  const list = folder => { try { return readdirSync(folder, { withFileTypes: true }) } catch { return [] } }
  const file = look(filePath)
  if (!file?.isFile() || file.nlink < 2n) return false
  const same = other => { const found = look(other); return !!found && found.dev === file.dev && found.ino === file.ino }
  for (let folder = path.dirname(filePath); ; folder = path.dirname(folder)) {
    for (const entry of list(folder)) {
      const place = path.join(folder, entry.name)
      if (!(entry.isDirectory() ? isProtectedSegment(entry.name) : isProtectedFilePath(place))) continue
      if (entry.isDirectory() ? list(place).some(inner => same(path.join(place, inner.name))) : same(place)) return true
    }
    if (folder === path.dirname(folder)) return false
  }
}
