// Independent authority, not a route on the local Codex/Desk bridge.
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createJointStore, JointError } from './egdesk-joint-board-store.mjs';
import { createJointPresence, PRESENCE_LIMITS } from './egdesk-joint-presence.mjs';
const routeBase = '/v1/joint';
function isLoopbackHost(host, localPort = null) {
  const m = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::([1-9][0-9]{0,4}))?$/i.exec(host);
  if (!m) return false;
  const port = m[1] === undefined ? 80 : Number(m[1]);
  if (port < 1 || port > 65535) return false;
  if (Number.isInteger(localPort) && localPort >= 1 && localPort <= 65535) return port === localPort;
  return true;
}
// presence: an optional in-memory hub (egdesk-joint-presence.mjs). Without one the route does not exist.
export function jointHttp(store, options = {}) {
  const { tlsAuthority = null, presence = null } = options && typeof options === 'object' ? options : {};
  const expectedAuthority = typeof tlsAuthority === 'string' && tlsAuthority ? tlsAuthority.toLowerCase() : null;
  return async (req, res) => {
    const send = (status, value) => {
      if (res && !res.destroyed && !res.writableEnded && !res.headersSent) {
        const code = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 500;
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        });
        res.end(JSON.stringify(value));
      }
    };
    try {
      const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
      const host = typeof headers.host === 'string' ? headers.host : '';
      const localPort = req?.socket?.localPort;
      const remoteAddress = req?.socket?.remoteAddress;
      if (!expectedAuthority && typeof remoteAddress === 'string' && remoteAddress && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress))
        throw new JointError(403, 'origin');
      if (expectedAuthority ? host.toLowerCase() !== expectedAuthority : !isLoopbackHost(host, localPort))
        throw new JointError(403, 'origin');
      if (Object.hasOwn(headers, 'sec-fetch-site') && !['none', 'same-origin'].includes(headers['sec-fetch-site']))
        throw new JointError(403, 'origin');
      if (Object.hasOwn(headers, 'origin') && headers.origin !== undefined && !['chrome://browser', 'chrome://userchrome'].includes(headers.origin))
        throw new JointError(403, 'origin');
      const auth = typeof headers.authorization === 'string' ? headers.authorization.match(/^Bearer (jb1\.[A-Za-z0-9_-]{43})$/)?.[1] : undefined;
      const actor = store.authentic(auth);
      if (!actor) throw new JointError(401, 'authentication');
      if (req.url === routeBase + '/view' && req.method === 'GET') return send(200, store.view(actor));
      // Ephemeral presence is its own route: it can never be mistaken for, or replayed as, a ledger action.
      const signal = !!presence && req.url === routeBase + '/presence';
      if ((req.url !== routeBase + '/action' && !signal) || req.method !== 'POST') throw new JointError(404, 'unavailable');
      const contentType = typeof headers['content-type'] === 'string' ? headers['content-type'] : '';
      if (!/^application\/json(?:;|$)/i.test(contentType))
        throw new JointError(415, 'json-required');
      const chunks = [];
      let n = 0;
      for await (const b of req) {
        const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
        n += buf.length;
        if (n > (signal ? PRESENCE_LIMITS.bodyBytes : 30000)) throw new JointError(413, 'too-large');
        chunks.push(buf);
      }
      let data;
      try {
        data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, n)));
      } catch {
        throw new JointError(400, 'invalid-json');
      }
      if (store.authentic(auth) !== actor) throw new JointError(401, 'authentication');
      if (signal) return send(200, presence.exchange(actor, data));
      if (data !== null && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data, 'action') && data.action === 'appStep') {
        const controller = new AbortController();
        const lost = () => { if (!res.writableEnded) controller.abort(); };
        if (res.destroyed) controller.abort();
        else res.once?.('close', lost);
        try {
          return send(200, await store.stepApp(actor, data, { current: () => !res.destroyed && store.authentic(auth) === actor, signal: controller.signal }));
        } finally {
          res.off?.('close', lost);
        }
      }
      return send(200, store.mutate(actor, data));
    } catch (e) {
      const status = e instanceof JointError && Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 500;
      return send(status, {
        error: e instanceof JointError && typeof e.code === 'string' && e.code ? e.code : 'operation-failed',
      });
    }
  };
}
const presenceFor = (store) => (typeof store.presenceAccess === 'function' ? createJointPresence({ access: store.presenceAccess }) : null);
// The loopback service carries the presence route (members still publish nothing until they opt in).
export function startJointServer(store, port = 47631, options = {}) {
  const { presence = true } = options && typeof options === 'object' ? options : {};
  const h = http.createServer({ requestTimeout: 10000, headersTimeout: 8000 }, jointHttp(store, { presence: presence ? presenceFor(store) : null }));
  h.maxHeadersCount = 32;
  h.keepAliveTimeout = 1800;
  return new Promise((resolve, reject) => {
    h.once('error', reject);
    h.listen(port, '127.0.0.1', () => { h.off('error', reject); resolve(h); });
  });
}
// Opt-in self-hosting: a public origin never serves plain HTTP. No HTTP service account issuance.
// presence stays off on a network-reachable origin unless the operator passes presence: true (not offered by the CLI).
export function startJointTlsServer(store, { origin, bind, cert, key, presence = false }) {
  const u = new URL(origin);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.pathname !== '/' ||
    u.hash ||
    u.search ||
    !isIP(bind)
  )
    throw Error('expected a bare HTTPS origin and an explicit bind IP');
  const h = https.createServer(
    { cert, key, minVersion: 'TLSv1.2', requestTimeout: 10000, headersTimeout: 8000 },
    jointHttp(store, { tlsAuthority: u.host.toLowerCase(), presence: presence === true ? presenceFor(store) : null }),
  );
  h.maxHeadersCount = 32;
  h.keepAliveTimeout = 1800;
  return new Promise((resolve, reject) => {
    h.once('error', reject);
    h.listen(Number(u.port || 443), bind, () => { h.off('error', reject); resolve(h); });
  });
}
async function main(argv) {
  process.umask(0o077);
  const [cmd, dir, ...args] = argv;
  if (!['serve', 'serve-tls', 'issue', 'rotate'].includes(cmd) || typeof dir !== 'string' || dir.includes('\0') || !path.isAbsolute(dir))
    throw Error(
      'usage: serve ABS_DATA_DIR [PORT] | serve-tls ABS_DATA_DIR HTTPS_ORIGIN BIND_IP CERT_CHAIN_PEM KEY_PEM | issue/rotate ABS_DATA_DIR ACCOUNT DISPLAY_NAME ABS_NEW_KEY_FILE',
    );
  const resolvedDir = path.resolve(dir);
  let existingDir = null;
  try { existingDir = fs.lstatSync(resolvedDir); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  if (existingDir && (existingDir.isSymbolicLink() || !existingDir.isDirectory())) {
    throw Error('use a private data directory (mode 0700)');
  }
  if (!existingDir) fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  const dirStat = fs.lstatSync(resolvedDir);
  if (
    dirStat.isSymbolicLink() ||
    !dirStat.isDirectory() ||
    (process.platform !== 'win32' && dirStat.mode & 0o077)
  )
    throw Error('use a private data directory (mode 0700)');
  const canonicalDir = fs.realpathSync.native(resolvedDir);
  const file = path.join(canonicalDir, 'joint.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const candidate = `${file}${suffix}`;
    let candidateStat = null;
    try { candidateStat = fs.lstatSync(candidate); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (candidateStat && (candidateStat.isSymbolicLink() || !candidateStat.isFile())) {
      throw Error('database must be a regular file');
    }
  }
  let teamApps=null;const descriptor=process.env.EGDESK_TEAM_APPS_DESCRIPTOR;if(descriptor&&['serve','serve-tls'].includes(cmd)){const {loadTeamApps}=await import('./egdesk-joint-miniapp-runner.mjs');teamApps=await loadTeamApps(descriptor);await teamApps.verify();}
  const store = createJointStore(file,{teamApps});
  if (cmd === 'serve' || cmd === 'serve-tls') {
    let h, label;
    if (cmd === 'serve') {
      const port = Number(args[0] ?? 47631);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('invalid port');
      h = await startJointServer(store, port);
      label = 'http://127.0.0.1:' + port;
    } else {
      const [origin, bind, chain, secret] = args;
      if (!path.isAbsolute(chain || '') || !path.isAbsolute(secret || ''))
        throw Error('absolute TLS certificate and key paths required');
      h = await startJointTlsServer(store, {
        origin,
        bind,
        cert: fs.readFileSync(chain),
        key: fs.readFileSync(secret),
      });
      label = new URL(origin).origin;
    }
    console.log('협업 서비스 준비: ' + label);
    for (const sig of ['SIGINT', 'SIGTERM'])
      process.once(sig, () => {
        h.close(() => {
          store.close();
          process.exit(0);
        });
        h.closeIdleConnections?.();
      });
  } else {
    const [account, name, out] = args;
    if (!path.isAbsolute(out || '')) throw Error('a NEW absolute key file path is required');
    const fd = fs.openSync(out, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, store.issueAccount(account, name, { rotate: cmd === 'rotate' }) + '\n');
      fs.fsyncSync(fd);
    } catch (e) {
      fs.unlinkSync(out);
      throw e;
    } finally {
      fs.closeSync(fd);
      store.close();
    }
    console.log('계정 키를 지정한 새 파일에 저장했습니다. 키는 출력하지 않습니다.');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof JointError ? e.code : e.message);
    process.exitCode = 1;
  });
