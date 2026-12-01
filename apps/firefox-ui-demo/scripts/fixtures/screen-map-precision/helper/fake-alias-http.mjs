const LIST_RE = /^\/v1\/alias\/list$/
const ROUTES = [
  ['GET', LIST_RE, 'list'],
]
export function createAliasHttp({ service }) {
  return async function handle(req, res, url) { return false }
}
