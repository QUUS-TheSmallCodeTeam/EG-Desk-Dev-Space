export function createFarHttp({ other }) {
  return async function handle(req, res, url) {
    if (url.pathname === '/v1/far') return true
    return false
  }
}
