import {teamAppTypes,isAppState,isAppRef} from './EGDeskJointMiniappSchema.sys.mjs';
import { extractErrorText } from './EGDeskErrorText.sys.mjs';
// Remote authority is never consulted for ordinary local Boards. No cookies, Agent token or automatic retries.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const acct = /^[a-z][a-z0-9._-]{0,39}$/;
const bad = () => {
  throw Error('invalid-response');
};
const ident = (v) => (typeof v === 'string' && uuid.test(v) ? v : bad());
const user = (v) => (typeof v === 'string' && acct.test(v) ? v : bad());
const str = (v, max) => (typeof v === 'string' && v.length && v.length <= max ? v : bad());
const list = (v, max = 500) => (Array.isArray(v) && v.length <= max ? v : bad());
const BLOCKED_ORIGIN_HOSTS = new Set(['0.0.0.0', '[::]', 'metadata.google.internal', 'metadata.goog']);
function isBlockedOriginHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host || BLOCKED_ORIGIN_HOSTS.has(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^\[fe[89ab][0-9a-f]:/.test(host)) return true;
  if (/^\[::ffff:(?:0:|a9fe:|0\.|169\.254\.)/.test(host)) return true;
  return false;
}
function safeErrorCode(raw) {
  if (typeof raw !== 'string') return 'unconfirmed';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\bjb1\.[A-Za-z0-9_-]{20,}/g, '[token]');
  const redacted = extractErrorText(cleaned);
  if (!redacted) return 'unconfirmed';
  let cut = Math.min(redacted.length, 120);
  if (cut > 0 && cut < redacted.length) {
    const last = redacted.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  }
  return redacted.slice(0, cut).trim() || 'unconfirmed';
}
export function serviceOrigin(value) {
  if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw Error('invalid-address');
  }
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error('invalid-address');
  }
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== '/' ||
    isBlockedOriginHost(u.hostname) ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('invalid-address');
  return u.origin;
}
const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : bad());
const num = (v, min = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : bad());
function checkedCard(raw, scope) {
  raw = obj(raw);
  const c = {
    id: ident(raw.id),
    access: ident(raw.access),
    author: user(raw.author),
    title: str(raw.title, 120),
    body: str(raw.body, 4000),
    kind: ['note', 'task', 'excerpt'].includes(raw.kind) ? raw.kind : bad(),
    version: Number.isSafeInteger(raw.version) && raw.version > 0 ? raw.version : bad(),
    scope,
    own: raw.own === true,
    claimed: raw.claimed === true,
    replied: raw.replied === true,
  };
  if (scope === 'board')
    c.layoutVersion = Number.isSafeInteger(raw.layoutVersion) && raw.layoutVersion >= 0 ? raw.layoutVersion : bad();
  if (scope === 'board' && raw.position && typeof raw.position === 'object') {
    const px = raw.position.x, py = raw.position.y;
    if ([px, py].every((v) => Number.isSafeInteger(v) && Math.abs(v) <= 20000)) {
      c.position = { x: px, y: py };
    }
  }
  if(scope==='board'&&raw.layoutPhotoGrant)c.layoutPhotoGrant=ident(raw.layoutPhotoGrant);
  // The companies whose layout photo this card may be in, one permission each; layoutPhotoGrant is the OpenAI one (all a service from before this knows).
  if(scope==='board'&&!c.own)c.layoutPhotoGrants={...(c.layoutPhotoGrant?{openai:c.layoutPhotoGrant}:{}),...(raw.layoutPhotoGrants?.gemini?{gemini:ident(raw.layoutPhotoGrants.gemini)}:{})};
  if(raw.app){const a=obj(raw.app);const aType=a.type,aState=a.state,aRef=a.ref,aRev=a.rev,aAvail=a.available===true,aMayEdit=a.mayEdit===true&&scope==='board',aStamp=a.editStamp;if(!teamAppTypes.includes(aType)||!isAppState(aType,aState)||!isAppRef(aRef)||!Number.isSafeInteger(aRev)||aRev<1)bad();c.app={type:aType,state:aState,ref:aRef,rev:aRev,available:aAvail,mayEdit:aMayEdit,...(aStamp&&scope==='board'?{editStamp:ident(aStamp)}:{})};}
  if (c.own) {
    c.grants = list(raw.grants).map((g) => {
      g = obj(g);
      return {
        id: ident(g.id),
        person: user(g.person),
        scope: g.scope === 'single' ? 'single' : 'board',photo:g.photo===true,photos:[...(g.photo===true?['openai']:[]),...(Array.isArray(g.photos)&&g.photos.includes('gemini')?['gemini']:[])],...(c.app?{appEdit:g.appEdit===true}:{}),
      };
    });
    c.replies = list(raw.replies, 5000).map((r) => {
      r = obj(r);
      return {
        id: ident(r.id),
        src: user(r.src),
        body: str(r.body, 2000),
        at: num(r.at, 0),
        rev: Number.isSafeInteger(r.rev) && r.rev > 0 ? r.rev : bad(),
      };
    });
  }
  return c;
}
export function checkedView(v) {
  if (v?.version !== 1) bad();
  const self = obj(v.self);
  const inv = (i, sent) => {
    i = obj(i);
    return {
      id: ident(i.id),
      kind: ['form', 'join', 'single'].includes(i.kind) ? i.kind : bad(),
      title: str(i.title, 120),
      [sent ? 'to' : 'from']: user(i[sent ? 'to' : 'from']),
      ...(sent ? {} : { expires: num(i.expires, 0) }),
    };
  };
  return {
    version: 1,
    instance: ident(v.instance),
    self: { id: user(self.id), name: str(self.name, 60) },appCatalog:list(v.appCatalog??[],2).filter(t=>teamAppTypes.includes(t)),
    boards: list(v.boards).map((b) => {b=obj(b);const cards=list(b.cards,120).map(c=>checkedCard(c,'board'));const members=new Set(cards.map(c=>c.id));const links=list(b.links??[],120).map(r=>{r=obj(r);if(!members.has(r.child)||!members.has(r.parent)||r.child===r.parent||!['waits','refers'].includes(r.kind))bad();return {child:ident(r.child),parent:ident(r.parent),kind:r.kind,stamp:ident(r.stamp)};});return ({
      id: ident(b.id),
      title: str(b.title, 100),
      epoch: ident(b.epoch),
      role: b.role === 'founder' ? 'founder' : 'member',
      cards,links,
      people: list(b.people).map((p) => {
        p = obj(p);
        return {
          person: user(p.person),
          role: p.role === 'founder' ? 'founder' : 'member',
        };
      }),
    });}),
    singles: list(v.singles).map((c) => checkedCard(c, 'single')),
    invites: list(v.invites).map((i) => inv(i, false)),
    sent: list(v.sent).map((i) => inv(i, true)),
  };
}
export const localBoardId = (instance, board) => 'joint-' + ident(instance) + '-' + ident(board);
export function jointSnapshot(instance, b, poses = {}) {
  let i = 0;
  const poseMap = poses && typeof poses === 'object' ? poses : {};
  const cards = b.cards.map((c) => {
    const n = i++,
      poseKey = c.access + ':' + c.id,
      rawSaved = Object.hasOwn(poseMap, poseKey) ? poseMap[poseKey] : null,
      saved = rawSaved && typeof rawSaved === 'object' && Number.isFinite(rawSaved.x) && Number.isFinite(rawSaved.y) ? rawSaved : null,
      p = saved || c.position || { x: 36 + (n % 2) * 365, y: 49 + Math.floor(n / 2) * 249 };
    return {
      id: c.id,
      type: 'joint-item',
      geometry: {
        x: p.x,
        y: p.y,
        width: Number.isFinite(saved?.width) && saved.width > 0 ? saved.width : 342,
        height: Number.isFinite(saved?.height) && saved.height > 0 ? saved.height : 228,
        zIndex: Number.isFinite(saved?.zIndex) && saved.zIndex > 0 ? saved.zIndex : n + 1,
      },
      runtimeState: {
        item: c.id,
        access: c.access,
        published: c.position ? c.position.x + '/' + c.position.y : null,
        localPose: !!saved,
      },
    };
  });
  return {
    version: 1,
    agenda: {
      id: localBoardId(instance, b.id),
      title: b.title,
      memberCardIds: cards.map((c) => c.id),
      contextBindings: [],
    },
    cards,
    shapes: [],
  };
}
export function scrubJointSession(s, managedIds) {
  if (!s || typeof s !== 'object') return s;
  const projectionState = s.boardProjections || {};
  const projections = projectionState.projections && typeof projectionState.projections === 'object' ? projectionState.projections : {};
  const ids = new Set(managedIds || []);
  const jointIds = new Set();
  const isJoint = (k) =>
    jointIds.has(k) || (typeof k === 'string' && /^joint-[0-9a-f-]{36}-[0-9a-f-]{36}$/.test(k));
  for (const [k, p] of Object.entries(projections)) {
    if (!p || typeof p !== 'object' || (!p.jointAccess && !isJoint(p.boardId))) continue;
    jointIds.add(p.boardId);
    ids.add(k);
    for (const m of Array.isArray(p.members) ? p.members : []) if (m && typeof m === 'object' && m.viewId) ids.add(m.viewId);
    delete projections[k];
    if (projectionState.activeProjectionId === k) projectionState.activeProjectionId = null;
  }
  const activeKey = projectionState.activeProjectionId;
  const previous = typeof activeKey === 'string' && Object.hasOwn(projections, activeKey) ? projections[activeKey] : null;
  const neutral = previous?.boardId || 'agenda-default';
  if (isJoint(s.agenda?.id)) {
    s.agenda.id = neutral;
    s.agenda.title = previous?.title || 'Desk';
  }
  if (isJoint(s.desk?.activeAgendaId)) s.desk.activeAgendaId = neutral;
  if (ids.has(s.desk?.activeCardId)) s.desk.activeCardId = null;
  if (s.agenda) s.agenda.memberCardIds = (Array.isArray(s.agenda.memberCardIds) ? s.agenda.memberCardIds : []).filter((k) => !ids.has(k));
  if (s.desk) s.desk.collapsedViewIds = (Array.isArray(s.desk.collapsedViewIds) ? s.desk.collapsedViewIds : []).filter((k) => !ids.has(k));
  s.cards = (Array.isArray(s.cards) ? s.cards : []).filter((c) => !c || (!ids.has(c.id) && c.type !== 'joint-item'));
  return s;
}
export function createJointClient({ request, apply, unavailable, uuid: random, timeoutSignal }) {
  let gen = 0,
    session = null,
    chain = Promise.resolve(),
    known = '',
    verified = null;
  const reset = () => {
    gen++;
    session = null;
    known = '';
    verified = null;
    apply(null);
  };
  const getSignal = () => (typeof timeoutSignal === 'function' ? timeoutSignal() : AbortSignal.timeout(15000));
  function run(method, body) {
    if (!session) return Promise.reject(Error('disconnected'));
    const g = gen,
      scope = session;
    const work = async () => {
      if (g !== gen) throw Error('disconnected');
      let res, ok, status;
      try {
        res = await request(scope.origin + '/v1/joint/' + (method === 'GET' ? 'view' : 'action'), {
          method,
          headers: {
            Authorization: 'Bearer ' + scope.key,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: getSignal(),
        });
        if (!res || typeof res !== 'object') throw Error('unconfirmed');
        ok = res.ok === true;
        status = res.status;
      } catch {
        if (g === gen) {
          verified = null;
          known = '';
          apply(null);
          unavailable('unconfirmed');
        }
        throw Error('unconfirmed');
      }
      if (g !== gen) throw Error('disconnected');
      if (!ok) {
        const code = await Promise.resolve()
          .then(() => res.json())
          .then((r) => safeErrorCode(r?.error))
          .catch(() => 'unconfirmed');
        if (g !== gen) throw Error('disconnected');
        if (status === 401) {
          reset();
          unavailable('authentication');
        } else if (status >= 500 || status === 404 || status === 403 || status === 409) {
          verified = null;
          known = '';
          apply(null);
          unavailable(code);
        }
        throw Error(code);
      }
      let v;
      try {
        v = checkedView(await res.json());
        if (scope.binding && scope.binding !== v.instance + '/' + v.self.id) bad();
      } catch {
        if (g === gen) {
          reset();
          unavailable('invalid-response');
        }
        throw Error('invalid-response');
      }
      if (g !== gen) throw Error('disconnected');
      scope.binding = v.instance + '/' + v.self.id;
      verified = v;
      const sig = JSON.stringify(v);
      if (sig !== known) {
        try {
          apply(v);
          known = sig;
        } catch {
          known = '';
          verified = null;
          apply(null);
          unavailable('unconfirmed');
          throw Error('unconfirmed');
        }
      }
      return v;
    };
    const p = chain.then(work, work);
    chain = p.catch(() => {});
    return p;
  }
  return {
    get view() {
      return verified;
    },
    get connected() {
      return !!session;
    },
    connect(origin, key) {
      origin = serviceOrigin(origin);
      if (typeof key !== 'string' || !/^jb1\.[A-Za-z0-9_-]{43}$/.test(key.trim())) throw Error('invalid-key');
      reset();
      session = { origin, key: key.trim() };
      return run('GET');
    },
    refresh: () => run('GET'),
    // Optional ephemeral signal (EGDeskJointPresence). It is not a Board action: no request id, no view is applied, no
    // retry, and a failure never closes or resets the shared Board. Only sent while a verified view of this session exists.
    async presence(body) {
      if (!session || !verified) throw Error('disconnected');
      const g = gen,
        scope = session;
      let res;
      try {
        res = await request(scope.origin + '/v1/joint/presence', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + scope.key, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: getSignal(),
        });
        if (!res || typeof res !== 'object' || !res.ok) throw Error('presence-unavailable');
      } catch {
        throw Error('presence-unavailable');
      }
      if (g !== gen) throw Error('disconnected');
      const value = await Promise.resolve().then(() => res.json()).catch(() => null);
      if (g !== gen) throw Error('disconnected');
      return value;
    },
    act(input) {
      if (!verified) return Promise.reject(Error('disconnected'));
      const payload = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      return run('POST', { ...payload, request: random() });
    },
    disconnect: reset,
  };
}
