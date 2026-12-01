const ROOT = '/v1/inject'
const ID = '([a-z0-9]+)'
const ROUTES = [
  ['GET', new RegExp(`^${ROOT}/items$`), 'list'],
  ['PUT', new RegExp(`^${ROOT}/items/${ID}$`), 'save'],
]
export function createInjectHttp({ store }) {
  return async function handle(req, res, url) {
    if (url.pathname === ROOT) return true
    if (url.pathname === '/v1/ping') return true
    return false
  }
}
