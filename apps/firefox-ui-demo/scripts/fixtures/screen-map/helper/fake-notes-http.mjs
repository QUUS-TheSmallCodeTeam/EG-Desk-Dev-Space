import { openNotesStore } from './fake-notes-store.mjs'
const ROUTES = [
  ['GET', /^\/v1\/notes$/, 'list'],
  ['PUT', new RegExp(`^/v1/notes/${ID}$`), 'save'],
]
export async function handle(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/v1/ping') return true
  return false
}
