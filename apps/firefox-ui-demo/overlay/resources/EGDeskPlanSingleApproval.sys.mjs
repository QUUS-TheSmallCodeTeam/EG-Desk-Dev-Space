// Round z+ Z-S10 (Z-S1 G2-03, P3): single explicit plan approval policy module.
// Default-off behind EGDESK_PLAN_SINGLE_APPROVAL === 'on' (capability planSingleApproval).
// Pure ES module (no Node-only or browser-only imports) usable in both Firefox ChromeUtils
// and Node tests. Uses only structured fields/enums/gates; never keyword-matches user text.

export const PLAN_SINGLE_APPROVAL_FLAG = 'EGDESK_PLAN_SINGLE_APPROVAL';
export const PLAN_SINGLE_APPROVAL_CAPABILITY = 'planSingleApproval';

export const PLAN_SINGLE_APPROVAL_COPY = Object.freeze({
  prohibited: '금지 설정이 걸려 있어 자동으로 승인할 수 없습니다.',
  permissionDenied: '권한이 없어 계획을 승인할 수 없습니다.',
  contentChanged: '계획 내용이 바뀌어 다시 확인이 필요합니다.',
  revoked: '취소되었거나 거절된 계획입니다. 다시 확인한 뒤 승인해 주세요.',
  requireConfirm: '중요한 작업이 포함되어 있어 한 번 더 확인이 필요합니다.',
});

const PLAN_ID_RE = /^plan-[A-Za-z0-9-]{1,80}$/;

const PROHIBITED_VALUES = new Set([
  'prohibited',
  'forbidden',
  'forbid',
  'prohibit',
  'never',
  'do_not_remember',
  'p4',
]);

const PERMISSION_DENIED_VALUES = new Set([
  'denied',
  'forbidden',
  'revoked',
  'blocked',
  'permission_denied',
  'permission',
  'auth',
  'unauthorized',
]);

const DESTRUCTIVE_VALUES = new Set([
  'destructive',
  'irreversible',
  'irreversible_delete',
  'delete',
  'overwrite',
]);

const EXTERNAL_SEND_VALUES = new Set([
  'external_send',
  'externalsend',
  'publish',
  'send_external',
]);

const PAYMENT_VALUES = new Set([
  'payment',
  'purchase',
  'billing',
  'order',
]);

const HIGH_RISK_VALUES = new Set([
  'high',
  'critical',
]);

const SAFETY_GATE_KINDS = new Set([
  'approval',
  'safety',
  'confirm',
]);

const PLAN_ENUM_STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
const normEnum = value => (typeof value === 'string' ? value.replace(PLAN_ENUM_STRIP_RE, '').trim().toLowerCase() : '');
const safeShaInput = input => {
  if (input === null || input === undefined || typeof input === 'symbol') return '';
  if (typeof input === 'string') return input;
  try { return String(input); } catch { return ''; }
};

// Standard FIPS 180-4 SHA-256 over UTF-8 bytes, pure JS and synchronous.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(str) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(str);
  }
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        code = 0x10000 + (((code & 0x3ff) << 10) | (next & 0x3ff));
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

export function sha256Hex(input) {
  const bytes = utf8Bytes(safeShaInput(input));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(word => word.toString(16).padStart(8, '0'))
    .join('');
}

export function planSingleApprovalEnabled(source = null) {
  if (!source || typeof source !== 'object') return false;
  if (source.capabilities && typeof source.capabilities === 'object') {
    return Object.hasOwn(source.capabilities, PLAN_SINGLE_APPROVAL_CAPABILITY)
      && source.capabilities[PLAN_SINGLE_APPROVAL_CAPABILITY] === true;
  }
  if (source.env && typeof source.env === 'object') {
    return Object.hasOwn(source.env, PLAN_SINGLE_APPROVAL_FLAG)
      && source.env[PLAN_SINGLE_APPROVAL_FLAG] === 'on';
  }
  return Object.hasOwn(source, PLAN_SINGLE_APPROVAL_CAPABILITY)
    && source[PLAN_SINGLE_APPROVAL_CAPABILITY] === true;
}

export function planVersionOf(plan) {
  if (!plan || typeof plan !== 'object') return null;
  if (typeof plan.version === 'string' && plan.version.length > 0) return plan.version;
  if (Number.isSafeInteger(plan.version)) return String(plan.version);
  if (typeof plan.rev === 'string' && plan.rev.length > 0) return plan.rev;
  if (Number.isSafeInteger(plan.rev)) return String(plan.rev);
  return null;
}

function canonicalGateResponse(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return null;
  return {
    kind: typeof response.kind === 'string' ? response.kind : null,
    maxLength: Number.isSafeInteger(response.maxLength) ? response.maxLength : null,
    options: Array.isArray(response.options)
      ? response.options.map(option => (option && typeof option === 'object' ? {
          id: typeof option.id === 'string' ? option.id : null,
          label: typeof option.label === 'string' ? option.label : null,
        } : null)).filter(Boolean)
      : [],
  };
}

function readSafetyFieldsOnce(obj, depth = 0) {
  if (!obj || typeof obj !== 'object') return null;
  const nested = depth < 2 && obj.safety && typeof obj.safety === 'object' && !Array.isArray(obj.safety)
    ? readSafetyFieldsOnce(obj.safety, depth + 1)
    : null;
  const base = {
    prohibited: obj.prohibited === true || nested?.prohibited === true,
    forbidden: obj.forbidden === true || nested?.forbidden === true,
    p4Blocked: obj.p4Blocked === true || nested?.p4Blocked === true,
    permissionDenied: obj.permissionDenied === true || nested?.permissionDenied === true,
    authRequired: obj.authRequired === true || nested?.authRequired === true,
    signedOut: obj.signedOut === true || nested?.signedOut === true,
    authorityDenied: obj.authorityDenied === true || nested?.authorityDenied === true,
    destructive: obj.destructive === true || nested?.destructive === true,
    irreversible: obj.irreversible === true || nested?.irreversible === true,
    externalSend: obj.externalSend === true || nested?.externalSend === true,
    payment: obj.payment === true || nested?.payment === true,
    highRisk: obj.highRisk === true || nested?.highRisk === true,
    requiresExplicitConfirm: obj.requiresExplicitConfirm === true || nested?.requiresExplicitConfirm === true,
    requireConfirm: obj.requireConfirm === true || nested?.requireConfirm === true,
    approvalRequired: obj.approvalRequired === true || nested?.approvalRequired === true,
    risk: typeof obj.risk === 'string' ? obj.risk : (nested?.risk ?? null),
    riskLevel: typeof obj.riskLevel === 'string' ? obj.riskLevel : (nested?.riskLevel ?? null),
    effect: typeof obj.effect === 'string' ? obj.effect : (nested?.effect ?? null),
    actionClass: typeof obj.actionClass === 'string' ? obj.actionClass : (nested?.actionClass ?? null),
    consequence: typeof obj.consequence === 'string' ? obj.consequence : (nested?.consequence ?? null),
    policy: typeof obj.policy === 'string' ? obj.policy : (nested?.policy ?? null),
    prohibitionPolicy: typeof obj.prohibitionPolicy === 'string' ? obj.prohibitionPolicy : (nested?.prohibitionPolicy ?? null),
    permission: typeof obj.permission === 'string' ? obj.permission : (nested?.permission ?? null),
    blockedBy: typeof obj.blockedBy === 'string' ? obj.blockedBy : (nested?.blockedBy ?? null),
  };
  return base;
}

function canonicalGate(gate) {
  if (!gate || typeof gate !== 'object') return null;
  const safety = readSafetyFieldsOnce(gate);
  return {
    gateId: typeof gate.gateId === 'string' ? gate.gateId : null,
    kind: typeof gate.kind === 'string' ? gate.kind : null,
    origin: typeof gate.origin === 'string' ? gate.origin : null,
    pathPrefix: typeof gate.pathPrefix === 'string' ? gate.pathPrefix : null,
    cardId: typeof gate.cardId === 'string' ? gate.cardId : null,
    root: typeof gate.root === 'string' ? gate.root : null,
    relativeGlob: typeof gate.relativeGlob === 'string' ? gate.relativeGlob : null,
    sessionId: typeof gate.sessionId === 'string' ? gate.sessionId : null,
    exitCode: Number.isSafeInteger(gate.exitCode) ? gate.exitCode : null,
    label: typeof gate.label === 'string' ? gate.label : null,
    response: canonicalGateResponse(gate.response),
    timeoutMs: Number.isSafeInteger(gate.timeoutMs) ? gate.timeoutMs : null,
    expiresAt: typeof gate.expiresAt === 'string' ? gate.expiresAt : null,
    prohibited: safety.prohibited,
    forbidden: safety.forbidden,
    permissionDenied: safety.permissionDenied,
    destructive: safety.destructive,
    externalSend: safety.externalSend,
    payment: safety.payment,
    highRisk: safety.highRisk,
    safety,
  };
}

function canonicalStep(step, instructionsMap) {
  if (!step || typeof step !== 'object') {
    return {
      taskId: null,
      title: '',
      resumeIn: 'sameThread',
      dependsOn: [],
      instructions: null,
      gates: [],
      safetyGates: [],
      safety: null,
    };
  }
  const taskId = typeof step.taskId === 'string' ? step.taskId : null;
  const rawInstructions = step.instructions;
  const stepInstructions = typeof rawInstructions === 'string'
    ? rawInstructions
    : (taskId && instructionsMap && Object.hasOwn(instructionsMap, taskId) && typeof instructionsMap[taskId] === 'string'
      ? instructionsMap[taskId]
      : null);
  const rawDependsOn = step.dependsOn;
  const rawGates = step.gates;
  const rawSafetyGates = step.safetyGates;
  return {
    taskId,
    title: typeof step.title === 'string' ? step.title : '',
    resumeIn: step.resumeIn === 'newThread' ? 'newThread' : 'sameThread',
    dependsOn: Array.isArray(rawDependsOn) ? rawDependsOn.filter(id => typeof id === 'string') : [],
    instructions: stepInstructions,
    gates: Array.isArray(rawGates) ? rawGates.map(canonicalGate).filter(Boolean) : [],
    safetyGates: Array.isArray(rawSafetyGates) ? rawSafetyGates.map(canonicalGate).filter(Boolean) : [],
    safety: readSafetyFieldsOnce(step),
  };
}

// Single-pass immutable snapshot of a plan: reads every property (including getters)
// at most once so guard checks, fingerprinting, and token consumption can never suffer
// TOCTOU getter traps or unhandled getter exceptions.
const PLAN_SNAPSHOT_TAG = Symbol('egdeskPlanSnapshot');
function snapshotPlanOnce(plan) {
  if (plan && typeof plan === 'object' && plan[PLAN_SNAPSHOT_TAG] === true) return plan;
  try {
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
    const planId = plan.planId;
    if (typeof planId !== 'string' || !PLAN_ID_RE.test(planId)) return null;
    const status = plan.status;
    const rawVersion = plan.version;
    const rawRev = plan.rev;
    let version = null;
    if (typeof rawVersion === 'string' && rawVersion.length > 0) version = rawVersion;
    else if (Number.isSafeInteger(rawVersion)) version = String(rawVersion);
    else if (typeof rawRev === 'string' && rawRev.length > 0) version = rawRev;
    else if (Number.isSafeInteger(rawRev)) version = String(rawRev);

    const rawInstructions = plan.instructions;
    let instructionsMap = null;
    if (rawInstructions && typeof rawInstructions === 'object' && !Array.isArray(rawInstructions)) {
      instructionsMap = Object.create(null);
      for (const k of Object.keys(rawInstructions)) {
        const v = rawInstructions[k];
        if (typeof v === 'string') instructionsMap[k] = v;
      }
    }

    const rawOrigin = plan.origin;
    const origin = rawOrigin && typeof rawOrigin === 'object' ? {
      conversationId: typeof rawOrigin.conversationId === 'string' ? rawOrigin.conversationId : null,
      clientThreadId: typeof rawOrigin.clientThreadId === 'string' ? rawOrigin.clientThreadId : null,
      runId: typeof rawOrigin.runId === 'string' ? rawOrigin.runId : null,
      engineId: typeof rawOrigin.engineId === 'string' ? rawOrigin.engineId : null,
    } : null;

    const rawScope = plan.scope;
    const scope = rawScope && typeof rawScope === 'object' ? {
      graphId: typeof rawScope.graphId === 'string' ? rawScope.graphId : null,
      requestId: typeof rawScope.requestId === 'string' ? rawScope.requestId : null,
      runId: typeof rawScope.runId === 'string' ? rawScope.runId : null,
      parentTaskId: typeof rawScope.parentTaskId === 'string' ? rawScope.parentTaskId : null,
      requestedBy: typeof rawScope.requestedBy === 'string' ? rawScope.requestedBy : null,
    } : null;

    const rawGraphId = plan.graphId;
    const rawSteps = plan.steps;
    const rawTasks = plan.tasks;
    const hasSteps = Array.isArray(rawSteps);
    const hasTasks = Array.isArray(rawTasks);
    const steps = (hasSteps ? rawSteps : hasTasks ? rawTasks : []).map(step => canonicalStep(step, instructionsMap));
    const extraTasks = hasSteps && hasTasks ? rawTasks.map(step => canonicalStep(step, instructionsMap)) : null;
    const rawSafetyGates = plan.safetyGates;
    const safetyGates = Array.isArray(rawSafetyGates) ? rawSafetyGates.map(canonicalGate).filter(Boolean) : [];
    const safety = readSafetyFieldsOnce(plan);

    const canonical = {
      planId,
      title: typeof plan.title === 'string' ? plan.title : '',
      owner: typeof plan.owner === 'string' ? plan.owner : null,
      cwd: typeof plan.cwd === 'string' ? plan.cwd : null,
      graphId: typeof rawGraphId === 'string' ? rawGraphId : (scope?.graphId ?? null),
      boardId: typeof plan.boardId === 'string' ? plan.boardId : null,
      version,
      origin,
      scope,
      steps,
      ...(extraTasks ? { extraTasks } : {}),
      safetyGates,
      safety,
    };

    return {
      [PLAN_SNAPSHOT_TAG]: true,
      planId,
      status,
      version,
      canonical,
    };
  } catch {
    return null;
  }
}

function snapshotContextOnce(context) {
  if (context == null) return { ok: true, nodes: [] };
  try {
    if (typeof context !== 'object' || Array.isArray(context)) return { ok: true, nodes: [] };
    const nodes = [];
    const ctxSafety = readSafetyFieldsOnce(context);
    const ctxKind = typeof context.kind === 'string' ? context.kind : null;
    if (ctxSafety) nodes.push(ctxKind ? { ...ctxSafety, kind: ctxKind } : ctxSafety);
    const rawGates = context.gates;
    if (Array.isArray(rawGates)) {
      for (const gate of rawGates) {
        const g = canonicalGate(gate);
        if (g) nodes.push({ ...g.safety, kind: g.kind });
      }
    }
    const rawSafetyGates = context.safetyGates;
    if (Array.isArray(rawSafetyGates)) {
      for (const gate of rawSafetyGates) {
        const g = canonicalGate(gate);
        if (g) nodes.push({ ...g.safety, kind: g.kind });
      }
    }
    return { ok: true, nodes };
  } catch {
    return { ok: false, nodes: [] };
  }
}

export function computePlanFingerprint(plan) {
  const snap = snapshotPlanOnce(plan);
  if (!snap) return null;
  return `sha256:${sha256Hex(JSON.stringify(snap.canonical))}`;
}

function collectNodesToInspect(snap, ctxSnap) {
  const nodes = [];
  if (ctxSnap?.nodes?.length) nodes.push(...ctxSnap.nodes);
  if (snap?.canonical) {
    const c = snap.canonical;
    if (c.safety) nodes.push(c.safety);
    for (const gate of c.safetyGates) nodes.push({ ...gate.safety, kind: gate.kind });
    const lists = c.extraTasks ? [c.steps, c.extraTasks] : [c.steps];
    for (const list of lists) {
      for (const step of list) {
        if (step.safety) nodes.push(step.safety);
        for (const gate of step.gates) nodes.push({ ...gate.safety, kind: gate.kind });
        for (const gate of step.safetyGates) nodes.push({ ...gate.safety, kind: gate.kind });
      }
    }
  }
  return nodes;
}

function isProhibitedNode(node) {
  if (node.prohibited === true || node.forbidden === true || node.p4Blocked === true) return true;
  if (PROHIBITED_VALUES.has(normEnum(node.policy))) return true;
  if (PROHIBITED_VALUES.has(normEnum(node.prohibitionPolicy))) return true;
  if (PROHIBITED_VALUES.has(normEnum(node.blockedBy))) return true;
  const kind = normEnum(node.kind);
  if (kind === 'prohibition' || kind === 'p4') return true;
  return false;
}

function isPermissionDeniedNode(node) {
  if (node.permissionDenied === true || node.authRequired === true || node.signedOut === true || node.authorityDenied === true) return true;
  if (PERMISSION_DENIED_VALUES.has(normEnum(node.permission))) return true;
  if (PERMISSION_DENIED_VALUES.has(normEnum(node.blockedBy))) return true;
  const kind = normEnum(node.kind);
  if (kind === 'permission_denied' || kind === 'permissiondenied') return true;
  return false;
}

function confirmReasonForNode(node) {
  const risk = normEnum(node.risk);
  const riskLevel = normEnum(node.riskLevel);
  const effect = normEnum(node.effect);
  const actionClass = normEnum(node.actionClass);
  const consequence = normEnum(node.consequence);
  const kind = normEnum(node.kind);
  if (
    node.destructive === true
    || node.irreversible === true
    || DESTRUCTIVE_VALUES.has(risk)
    || DESTRUCTIVE_VALUES.has(riskLevel)
    || DESTRUCTIVE_VALUES.has(effect)
    || DESTRUCTIVE_VALUES.has(actionClass)
    || DESTRUCTIVE_VALUES.has(consequence)
    || DESTRUCTIVE_VALUES.has(kind)
  ) {
    return 'destructive';
  }
  if (
    node.externalSend === true
    || EXTERNAL_SEND_VALUES.has(risk)
    || EXTERNAL_SEND_VALUES.has(riskLevel)
    || EXTERNAL_SEND_VALUES.has(effect)
    || EXTERNAL_SEND_VALUES.has(actionClass)
    || EXTERNAL_SEND_VALUES.has(consequence)
    || EXTERNAL_SEND_VALUES.has(kind)
  ) {
    return 'external_send';
  }
  if (
    node.payment === true
    || PAYMENT_VALUES.has(risk)
    || PAYMENT_VALUES.has(riskLevel)
    || PAYMENT_VALUES.has(effect)
    || PAYMENT_VALUES.has(actionClass)
    || PAYMENT_VALUES.has(consequence)
    || PAYMENT_VALUES.has(kind)
  ) {
    return 'payment';
  }
  if (
    node.highRisk === true
    || HIGH_RISK_VALUES.has(risk)
    || HIGH_RISK_VALUES.has(riskLevel)
  ) {
    return 'high_risk';
  }
  if (
    node.requiresExplicitConfirm === true
    || node.requireConfirm === true
    || node.approvalRequired === true
    || SAFETY_GATE_KINDS.has(kind)
  ) {
    return 'safety_gate';
  }
  return null;
}

function evaluateSnapshotSafetyGuards(snap, ctxSnap) {
  if (!snap || !ctxSnap?.ok) {
    return {
      safeForSingleApproval: false,
      blocked: true,
      requireConfirm: false,
      reason: 'invalid_plan',
      message: PLAN_SINGLE_APPROVAL_COPY.revoked,
    };
  }
  if (snap.status !== undefined && snap.status !== 'proposed') {
    return {
      safeForSingleApproval: false,
      blocked: true,
      requireConfirm: false,
      reason: 'invalid_status',
      message: PLAN_SINGLE_APPROVAL_COPY.revoked,
    };
  }
  const nodes = collectNodesToInspect(snap, ctxSnap);
  for (const node of nodes) {
    if (isProhibitedNode(node)) {
      return {
        safeForSingleApproval: false,
        blocked: true,
        requireConfirm: false,
        reason: 'prohibited',
        message: PLAN_SINGLE_APPROVAL_COPY.prohibited,
      };
    }
  }
  for (const node of nodes) {
    if (isPermissionDeniedNode(node)) {
      return {
        safeForSingleApproval: false,
        blocked: true,
        requireConfirm: false,
        reason: 'permission_denied',
        message: PLAN_SINGLE_APPROVAL_COPY.permissionDenied,
      };
    }
  }
  for (const node of nodes) {
    const confirmReason = confirmReasonForNode(node);
    if (confirmReason) {
      return {
        safeForSingleApproval: false,
        blocked: false,
        requireConfirm: true,
        reason: confirmReason,
        message: PLAN_SINGLE_APPROVAL_COPY.requireConfirm,
      };
    }
  }
  return {
    safeForSingleApproval: true,
    blocked: false,
    requireConfirm: false,
    reason: 'safe',
    message: null,
  };
}

export function evaluatePlanSafetyGuards(plan, context = {}) {
  const snap = snapshotPlanOnce(plan);
  const ctxSnap = snapshotContextOnce(context);
  return evaluateSnapshotSafetyGuards(snap, ctxSnap);
}

export function createPlanApprovalRegistry(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const timestamp = () => {
    const ts = Number(nowFn());
    return Number.isFinite(ts) ? ts : Date.now();
  };
  const MAX_TOKENS = 512;
  const MAX_REVOKED = 2048;
  const tokens = new Map();
  const revoked = new Map();
  const setBounded = (map, key, value, max) => {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value);
  };

  function revoke(planId, reason = 'cancelled') {
    if (typeof planId !== 'string' || !planId) return false;
    tokens.delete(planId);
    setBounded(revoked, planId, { reason: typeof reason === 'string' ? reason : 'cancelled', revokedAt: timestamp() }, MAX_REVOKED);
    return true;
  }

  function recordExplicitApproval(plan, optionsArg = {}) {
    let context = {};
    try { context = optionsArg && typeof optionsArg === 'object' ? (optionsArg.context ?? {}) : {}; } catch { context = null; }
    const snap = snapshotPlanOnce(plan);
    const ctxSnap = snapshotContextOnce(context);
    const guard = evaluateSnapshotSafetyGuards(snap, ctxSnap);
    if (guard.blocked) {
      if (snap?.planId) tokens.delete(snap.planId);
      return {
        ok: false,
        approved: false,
        blocked: true,
        requireConfirm: false,
        reason: guard.reason,
        message: guard.message,
        token: null,
      };
    }
    if (guard.requireConfirm) {
      if (snap?.planId) tokens.delete(snap.planId);
      return {
        ok: false,
        approved: false,
        blocked: false,
        requireConfirm: true,
        reason: guard.reason,
        message: guard.message,
        token: null,
      };
    }
    const fingerprint = computePlanFingerprint(snap);
    if (!fingerprint) {
      return {
        ok: false,
        approved: false,
        blocked: true,
        requireConfirm: false,
        reason: 'invalid_plan',
        message: PLAN_SINGLE_APPROVAL_COPY.revoked,
        token: null,
      };
    }
    const token = {
      planId: snap.planId,
      fingerprint,
      version: snap.version,
      approvedAt: timestamp(),
    };
    revoked.delete(snap.planId);
    setBounded(tokens, snap.planId, token, MAX_TOKENS);
    return {
      ok: true,
      approved: true,
      blocked: false,
      requireConfirm: false,
      reason: 'approved',
      message: null,
      token: { ...token },
    };
  }

  function evaluateCanProceedSnapshot(snap, enabled, context) {
    if (enabled !== true) {
      return { allow: false, mode: 'two_step', reason: 'flag_off', message: null };
    }
    const ctxSnap = snapshotContextOnce(context);
    const guard = evaluateSnapshotSafetyGuards(snap, ctxSnap);
    if (guard.blocked) {
      if (snap?.planId) tokens.delete(snap.planId);
      return { allow: false, mode: 'blocked', reason: guard.reason, message: guard.message };
    }
    if (guard.requireConfirm) {
      if (snap?.planId) tokens.delete(snap.planId);
      return { allow: false, mode: 'two_step', reason: guard.reason, message: guard.message };
    }
    const planId = snap.planId;
    if (revoked.has(planId)) {
      return { allow: false, mode: 'two_step', reason: 'revoked', message: PLAN_SINGLE_APPROVAL_COPY.revoked };
    }
    const token = tokens.get(planId);
    if (!token) {
      return { allow: false, mode: 'two_step', reason: 'not_approved', message: null };
    }
    if (token.planId !== planId) {
      tokens.delete(planId);
      return { allow: false, mode: 'two_step', reason: 'plan_id_mismatch', message: null };
    }
    const currentFingerprint = computePlanFingerprint(snap);
    const currentVersion = snap.version;
    if (!currentFingerprint || token.fingerprint !== currentFingerprint || token.version !== currentVersion) {
      tokens.delete(planId);
      return {
        allow: false,
        mode: 'two_step',
        reason: 'content_changed',
        message: PLAN_SINGLE_APPROVAL_COPY.contentChanged,
      };
    }
    return {
      allow: true,
      mode: 'single_approval',
      reason: 'approved_match',
      fingerprint: currentFingerprint,
      message: null,
    };
  }

  function canProceedWithoutSecondConfirm(plan, optionsArg = {}) {
    let enabled = false;
    let context = {};
    try {
      if (optionsArg && typeof optionsArg === 'object') {
        enabled = optionsArg.enabled === true;
        context = optionsArg.context ?? {};
      }
    } catch {
      return { allow: false, mode: 'blocked', reason: 'invalid_plan', message: PLAN_SINGLE_APPROVAL_COPY.revoked };
    }
    if (enabled !== true) {
      return { allow: false, mode: 'two_step', reason: 'flag_off', message: null };
    }
    const snap = snapshotPlanOnce(plan);
    return evaluateCanProceedSnapshot(snap, enabled, context);
  }

  function consumeApproval(plan, optionsArg = {}) {
    let enabled = false;
    let context = {};
    try {
      if (optionsArg && typeof optionsArg === 'object') {
        enabled = optionsArg.enabled === true;
        context = optionsArg.context ?? {};
      }
    } catch {
      return { allow: false, mode: 'blocked', reason: 'invalid_plan', message: PLAN_SINGLE_APPROVAL_COPY.revoked };
    }
    if (enabled !== true) {
      return { allow: false, mode: 'two_step', reason: 'flag_off', message: null };
    }
    const snap = snapshotPlanOnce(plan);
    const verdict = evaluateCanProceedSnapshot(snap, enabled, context);
    if (verdict.allow && snap?.planId) {
      tokens.delete(snap.planId);
    }
    return verdict;
  }

  return {
    recordExplicitApproval,
    canProceedWithoutSecondConfirm,
    consumeApproval,
    revoke,
    hasToken: planId => typeof planId === 'string' && tokens.has(planId),
    getToken: planId => (typeof planId === 'string' && tokens.has(planId) ? { ...tokens.get(planId) } : null),
    clear() {
      tokens.clear();
      revoked.clear();
    },
  };
}
