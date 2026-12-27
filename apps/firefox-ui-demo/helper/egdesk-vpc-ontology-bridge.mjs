import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { types as utilTypes } from 'node:util';
import {
  OWNER_HOST_ID,
  VPC_ID_PATTERN,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  validateVpcId,
} from './egdesk-vpc-session.mjs';
import {
  hasSymlinkAncestorSync,
  isOwnedAndPrivate,
  isPrivateSqliteFile,
  withPrivateFileLockSync,
} from './egdesk-private-files.mjs';
import {
  assertPatchedSqliteRuntime,
  enableSqliteWalMode,
} from './egdesk-sqlite-runtime.mjs';
import {
  redactLocalPathsInSnippet,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

const ONTOLOGY_WRITE_TOOLS = new Set(['ontology_propose', 'ontology_write']);
const SAFE_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_EXPECTED_GRAPH_HASH_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const SAFE_CONCEPT_ID_RE = /^[^\s/\\\u0000-\u001f\u007f\u2028\u2029]{1,128}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f\u2028\u2029]/g;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_FACT_LABEL = 120;
const MAX_CONCEPT_LABEL = 40;
const MAX_DISPLAY_FACT = 300;
const MAX_FACT_TEXT = 20000;
const MAX_CONFLICT_DEPTH = 6;
const MAX_CONFLICT_ARRAY_ITEMS = 32;
const MAX_CONFLICT_KEYS = 32;
const PROPOSAL_SCHEMA_VERSION = 1;
export const MAX_VPC_ONTOLOGY_PROPOSALS = 500;
const MAX_DECISION_REASON = 240;
const PROPOSAL_STATUS_SET = new Set(['pending', 'approved', 'rejected']);
const EXTRA_FILE_URI_RE = /file:\/\/(?:localhost)?\/[^\s"'<>]+/gi;
const EXTRA_LOCAL_PATH_RE = /(?<![A-Za-z0-9._/])(?:\/Users\/|\/home\/|\/private\/(?:var|tmp)\/|\/tmp\/|\/var\/folders\/|[A-Za-z]:[\\/]Users[\\/])[^\s"'<>|]+/gi;

function fail(code, message, httpStatus = 400, cause) {
  throw Object.assign(
    new Error(message, cause ? { cause } : undefined),
    { code, httpStatus },
  );
}

function isPlainObject(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function defaultSanitizeOntologyString(raw) {
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  if (!text) return { text: '', redacted: false };
  let out = redactSensitiveText(text, {
    placeholder: '[REDACTED]',
    includePrivateKeys: true,
    includeKeyValues: true,
    includePii: true,
    preserveBearerPrefix: true,
  });
  out = out.replace(EXTRA_FILE_URI_RE, '[local-file]');
  out = redactLocalPathsInSnippet(out, '[local-path]');
  out = out.replace(EXTRA_LOCAL_PATH_RE, '[local-path]');
  return { text: out, redacted: out !== text };
}

function makeSanitizer(customSanitizer) {
  if (typeof customSanitizer === 'function') {
    return (raw) => {
      const text = typeof raw === 'string' ? raw : String(raw ?? '');
      const res = customSanitizer(text);
      if (typeof res === 'string') return { text: res, redacted: res !== text };
      if (res && typeof res === 'object' && typeof res.text === 'string') {
        return { text: res.text, redacted: Boolean(res.redacted) || res.text !== text };
      }
      return defaultSanitizeOntologyString(text);
    };
  }
  return defaultSanitizeOntologyString;
}

function clipSafe(text, maxLen) {
  if (text.length <= maxLen) return text;
  let cut = maxLen;
  if (cut > 0 && cut < text.length) {
    const prev = text.charCodeAt(cut - 1);
    const next = text.charCodeAt(cut);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      cut -= 1;
    }
  }
  return text.slice(0, cut).trimEnd();
}

function sanitizeLine(raw, sanitizeStr, maxLen) {
  if (typeof raw !== 'string') return { text: '', redacted: false };
  const s = sanitizeStr(raw);
  const single = s.text.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').normalize('NFC').trim();
  const clipped = clipSafe(single, maxLen);
  return { text: clipped, redacted: s.redacted };
}

function sanitizeBlock(raw, sanitizeStr, maxLen = MAX_FACT_TEXT) {
  if (typeof raw !== 'string') return { text: '', redacted: false };
  const s = sanitizeStr(raw);
  const cleaned = s.text.replace(/\0/g, '').trim();
  const clipped = clipSafe(cleaned, maxLen);
  return { text: clipped, redacted: s.redacted };
}

function sanitizeTranscriptRef(raw, sanitizeStr, depth = 0) {
  if (raw === null || raw === undefined) return { value: null, redacted: false };
  if (depth > 8) return { value: null, redacted: true };
  if (typeof raw === 'string') {
    const s = sanitizeLine(raw, sanitizeStr, 256);
    return { value: s.text || null, redacted: s.redacted };
  }
  if (typeof raw === 'number') {
    return { value: Number.isFinite(raw) ? raw : null, redacted: false };
  }
  if (typeof raw === 'boolean') {
    return { value: raw, redacted: false };
  }
  if (Array.isArray(raw)) {
    let redacted = false;
    const out = [];
    for (const item of raw.slice(0, 32)) {
      const child = sanitizeTranscriptRef(item, sanitizeStr, depth + 1);
      if (child.redacted) redacted = true;
      out.push(child.value);
    }
    return { value: out, redacted };
  }
  if (isPlainObject(raw)) {
    let redacted = false;
    const out = {};
    for (const [key, val] of Object.entries(raw)) {
      const cleanKey = key.replace(CONTROL_CHAR_RE, '').trim();
      if (!cleanKey || UNSAFE_KEYS.has(key) || UNSAFE_KEYS.has(cleanKey) || UNSAFE_KEYS.has(cleanKey.toLowerCase())) {
        redacted = true;
        continue;
      }
      const child = sanitizeTranscriptRef(val, sanitizeStr, depth + 1);
      if (child.redacted) redacted = true;
      Object.defineProperty(out, cleanKey, {
        value: child.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return { value: out, redacted };
  }
  return { value: null, redacted: false };
}

function sanitizeConflictValue(raw, sanitizeStr, depth = 0) {
  if (raw === null || raw === undefined) return { value: null, redacted: false };
  if (typeof raw === 'string') {
    const s = sanitizeLine(raw, sanitizeStr, 512);
    return { value: s.text, redacted: s.redacted };
  }
  if (typeof raw === 'number') {
    return { value: Number.isFinite(raw) ? raw : null, redacted: false };
  }
  if (typeof raw === 'boolean') {
    return { value: raw, redacted: false };
  }
  if (depth >= MAX_CONFLICT_DEPTH) {
    return { value: null, redacted: true };
  }
  if (Array.isArray(raw)) {
    let redacted = false;
    const out = [];
    for (const item of raw.slice(0, MAX_CONFLICT_ARRAY_ITEMS)) {
      const child = sanitizeConflictValue(item, sanitizeStr, depth + 1);
      if (child.redacted) redacted = true;
      out.push(child.value);
    }
    return { value: out, redacted };
  }
  if (isPlainObject(raw)) {
    let redacted = false;
    const out = {};
    let kept = 0;
    for (const [key, val] of Object.entries(raw)) {
      if (kept >= MAX_CONFLICT_KEYS) break;
      const cleanKey = key.replace(CONTROL_CHAR_RE, '').trim();
      if (!cleanKey || UNSAFE_KEYS.has(key) || UNSAFE_KEYS.has(cleanKey) || UNSAFE_KEYS.has(cleanKey.toLowerCase())) {
        redacted = true;
        continue;
      }
      if (val === undefined) continue;
      const child = sanitizeConflictValue(val, sanitizeStr, depth + 1);
      if (child.redacted) redacted = true;
      Object.defineProperty(out, cleanKey, {
        value: child.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      kept += 1;
    }
    return { value: out, redacted };
  }
  return { value: null, redacted: false };
}

function isHumanAuthoredFactNode(node, graph) {
  if (!node || typeof node !== 'object' || node.type !== 'fact') return false;
  if (
    node.humanDecision === true
    || node.protectedByHuman === true
    || node.decisionOwner === 'person'
    || (typeof node.decisionOwner === 'string' && ['person', 'human', 'user'].includes(node.decisionOwner.trim().toLowerCase()))
    || node.confirmedByPerson === true
    || node.authoredBy === 'person'
  ) {
    return true;
  }
  const log = Array.isArray(graph?.membrainLog) ? graph.membrainLog : [];
  for (const entry of log) {
    if (!entry || typeof entry !== 'object' || entry.revertedAt) continue;
    const prov = entry.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
    const isVpcEntry = Boolean(
      (typeof prov?.originHost === 'string' && VPC_ID_PATTERN.test(prov.originHost))
      || (typeof prov?.recordKind === 'string' && prov.recordKind.startsWith('vpc_'))
    );
    const isPersonConfirmedFactNote = entry.kind === 'fact_note'
      && !isVpcEntry
      && prov !== null
      && prov.auto === false;
    const isHumanEntry = entry.kind === 'person_record'
      || entry.kind === 'person_edit'
      || prov?.humanDecision === true
      || prov?.decisionOwner === 'person'
      || (typeof prov?.decisionOwner === 'string' && ['person', 'human', 'user'].includes(prov.decisionOwner.trim().toLowerCase()))
      || prov?.confirmedByPerson === true
      || isPersonConfirmedFactNote;
    if (!isHumanEntry) continue;
    if (Array.isArray(entry.added) && entry.added.some((item) => item?.key === node.id)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates and sanitizes a VPC ontology fact proposal (without mutating ontologyStore).
 * Shared by direct commits and the pending Owner Review Queue.
 */
export function prepareOntologyProposalFromVpc({
  registry,
  vpcId,
  leaseRevision,
  ontologyStore,
  fact,
  transcriptRef = null,
  clock = () => Date.now(),
  sanitizer = null,
  bypassActiveLeaseCheck = false,
} = {}) {
  if (!registry || typeof registry.isLeaseActive !== 'function') {
    return { ok: false, code: 'INVALID_REGISTRY', httpStatus: 503, error: 'registry with isLeaseActive() is required' };
  }
  if (!ontologyStore || typeof ontologyStore !== 'object') {
    return { ok: false, code: 'INVALID_ONTOLOGY_STORE', httpStatus: 503, error: 'ontologyStore is required' };
  }
  if (!isPlainObject(fact)) {
    return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'fact must be a plain object' };
  }
  if (typeof vpcId !== 'string' || !VPC_ID_PATTERN.test(vpcId)) {
    return { ok: false, code: 'INVALID_VPC_ID', httpStatus: 400, error: 'Invalid Virtual PC identifier' };
  }

  let session;
  let effectiveLeaseRevision;
  if (bypassActiveLeaseCheck) {
    session = typeof registry.getSession === 'function' ? registry.getSession(vpcId) : null;
    if (!session) {
      return { ok: false, code: 'VPC_NOT_FOUND', httpStatus: 404, error: `Virtual PC session not found: ${vpcId}` };
    }
    const purgedAt = session.transcriptsPurgedAt ?? session.purgedAt ?? null;
    if (session.status === 'purged' || purgedAt !== null) {
      return {
        ok: false,
        code: 'VPC_PURGED',
        httpStatus: 409,
        error: 'Cannot commit ontology proposal from a purged Virtual PC session',
      };
    }
    effectiveLeaseRevision = Number.isSafeInteger(leaseRevision) ? leaseRevision : session.leaseRevision;
  } else {
    const expectedRevision = Number.isSafeInteger(leaseRevision) ? leaseRevision : -1;
    const leaseCheck = registry.isLeaseActive(vpcId, { now: clock(), expectedRevision });
    if (!leaseCheck.active) {
      return {
        ok: false,
        code: leaseCheck.code,
        httpStatus: leaseCheck.code === 'VPC_NOT_FOUND' ? 404 : 403,
        error: leaseCheck.reason || 'Virtual PC lease is not active',
      };
    }
    session = leaseCheck.session;
    effectiveLeaseRevision = session.leaseRevision;
    const allowTools = Array.isArray(session.lease?.allowTools) ? session.lease.allowTools : [];
    if (!allowTools.some((tool) => ONTOLOGY_WRITE_TOOLS.has(tool))) {
      return {
        ok: false,
        code: 'TOOL_NOT_PERMITTED',
        httpStatus: 403,
        error: 'Active lease does not grant ontology_propose or ontology_write',
      };
    }
  }

  if (fact.allowOverwriteHuman === true) {
    return {
      ok: false,
      code: 'HUMAN_FACT_OVERWRITE_BLOCKED',
      httpStatus: 403,
      error: 'Virtual PC sessions are never permitted to overwrite human-authored facts.',
    };
  }

  const sanitizeStr = makeSanitizer(sanitizer);
  let redacted = false;

  const hasNewConcept = fact.newConcept !== undefined;
  if (fact.aboutConceptId !== undefined && fact.aboutConceptId !== null && typeof fact.aboutConceptId !== 'string') {
    return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'aboutConceptId must be a string' };
  }
  const cleanAboutConceptId = typeof fact.aboutConceptId === 'string' ? fact.aboutConceptId.trim().toWellFormed() : '';
  const hasAboutConceptId = cleanAboutConceptId.length > 0;
  if (hasNewConcept && hasAboutConceptId) {
    return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'Provide either aboutConceptId or newConcept, not both' };
  }
  if (!hasNewConcept && !hasAboutConceptId) {
    return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'aboutConceptId or newConcept is required' };
  }
  if (hasAboutConceptId) {
    if (
      cleanAboutConceptId.length > 128
      || !SAFE_CONCEPT_ID_RE.test(cleanAboutConceptId)
      || cleanAboutConceptId.includes('..')
      || UNSAFE_KEYS.has(cleanAboutConceptId.toLowerCase())
      || defaultSanitizeOntologyString(cleanAboutConceptId).redacted
      || sanitizeStr(cleanAboutConceptId).redacted
    ) {
      return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'aboutConceptId contains invalid or unsafe characters' };
    }
  }

  let cleanExpectedGraphHash;
  if (fact.expectedGraphHash !== undefined && fact.expectedGraphHash !== null) {
    if (
      typeof fact.expectedGraphHash !== 'string'
      || !SAFE_EXPECTED_GRAPH_HASH_RE.test(fact.expectedGraphHash)
      || UNSAFE_KEYS.has(fact.expectedGraphHash.toLowerCase())
      || defaultSanitizeOntologyString(fact.expectedGraphHash).redacted
      || sanitizeStr(fact.expectedGraphHash).redacted
    ) {
      return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'expectedGraphHash must be a valid hash token (1..128 safe characters)' };
    }
    cleanExpectedGraphHash = fact.expectedGraphHash;
  }

  let cleanNewConcept;
  if (hasNewConcept) {
    if (!isPlainObject(fact.newConcept)) {
      return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'fact.newConcept must be a plain object' };
    }
    const cLabel = sanitizeLine(fact.newConcept.label, sanitizeStr, MAX_CONCEPT_LABEL);
    const cBody = sanitizeBlock(fact.newConcept.body, sanitizeStr, MAX_FACT_TEXT);
    if (cLabel.redacted || cBody.redacted) redacted = true;
    if (!cLabel.text || !cBody.text) {
      return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'newConcept requires non-empty label and body' };
    }
    cleanNewConcept = { label: cLabel.text, body: cBody.text };
  }

  const cleanLabelRes = sanitizeLine(fact.label, sanitizeStr, MAX_FACT_LABEL);
  const cleanTextRes = sanitizeBlock(fact.text, sanitizeStr, MAX_FACT_TEXT);
  if (cleanLabelRes.redacted || cleanTextRes.redacted) redacted = true;
  if (!cleanLabelRes.text || !cleanTextRes.text) {
    return { ok: false, code: 'INVALID_FACT', httpStatus: 400, error: 'fact requires non-empty label and text' };
  }

  let cleanDisplayFact;
  if (fact.displayFact !== undefined && fact.displayFact !== null) {
    const dfRes = sanitizeLine(fact.displayFact, sanitizeStr, MAX_DISPLAY_FACT);
    if (dfRes.redacted) redacted = true;
    if (dfRes.text) cleanDisplayFact = dfRes.text;
  }

  const refRes = sanitizeTranscriptRef(transcriptRef, sanitizeStr);
  if (refRes.redacted) redacted = true;
  const cleanTranscriptRef = refRes.value;

  const graph = typeof ontologyStore.readGraph === 'function' ? ontologyStore.readGraph() : null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const nodeById = new Map(nodes.filter((n) => n && typeof n.id === 'string').map((n) => [n.id, n]));

  const explicitTargetFactIds = new Set();
  for (const idCandidate of [fact.replaceFactId, fact.targetFactId, fact.overwriteFactId, fact.supersedesFactId]) {
    if (typeof idCandidate === 'string' && idCandidate.trim()) {
      explicitTargetFactIds.add(idCandidate.trim());
    }
  }
  if (isPlainObject(fact.conflict) && Array.isArray(fact.conflict.priors)) {
    for (const prior of fact.conflict.priors) {
      if (typeof prior?.id === 'string' && prior.id.trim()) {
        explicitTargetFactIds.add(prior.id.trim());
      }
    }
  }

  const existingHumanFactsOnConcept = hasAboutConceptId
    ? nodes.filter((node) => (
      node
      && node.type === 'fact'
      && !node.supersededBy
      && (node.about === cleanAboutConceptId || node.subjectId === cleanAboutConceptId)
      && isHumanAuthoredFactNode(node, graph)
    ))
    : [];

  const asksToOverwrite = fact.overwrite === true
    || fact.allowOverwriteHuman === true
    || fact.mode === 'overwrite'
    || fact.mode === 'replace'
    || Boolean(fact.replaceFactId || fact.overwriteFactId || fact.supersedesFactId)
    || (isPlainObject(fact.conflict) && fact.conflict.mode === 'replace');

  const protectedHumanHits = [];
  for (const targetId of explicitTargetFactIds) {
    const existingNode = nodeById.get(targetId);
    if (existingNode && isHumanAuthoredFactNode(existingNode, graph)) {
      protectedHumanHits.push(existingNode.id);
    }
  }
  if (asksToOverwrite && existingHumanFactsOnConcept.length > 0 && protectedHumanHits.length === 0) {
    for (const hf of existingHumanFactsOnConcept) {
      protectedHumanHits.push(hf.id);
    }
  }

  if (asksToOverwrite && protectedHumanHits.length > 0) {
    return {
      ok: false,
      code: 'HUMAN_FACT_OVERWRITE_BLOCKED',
      httpStatus: 409,
      error: 'Virtual PC agent cannot overwrite or supersede human-authored facts without person confirmation',
      protectedFactIds: [...new Set(protectedHumanHits)],
    };
  }

  let safeConflict = null;
  if (isPlainObject(fact.conflict) && fact.conflict.mode === 'conflict') {
    const conflictRes = sanitizeConflictValue(fact.conflict, sanitizeStr, 0);
    if (conflictRes.redacted) redacted = true;
    if (isPlainObject(conflictRes.value) && conflictRes.value.mode === 'conflict') {
      safeConflict = conflictRes.value;
    }
  }

  const linkedHumanFactIds = existingHumanFactsOnConcept.map((node) => node.id);
  const candidateOnly = linkedHumanFactIds.length > 0 || fact.candidateOnly === true;
  const recordKind = candidateOnly ? 'vpc_candidate_observation' : 'vpc_verified_observation';

  const sanitizedFact = {
    ...(hasNewConcept ? { newConcept: cleanNewConcept } : { aboutConceptId: cleanAboutConceptId }),
    label: cleanLabelRes.text,
    text: cleanTextRes.text,
    ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
    ...(candidateOnly ? { candidateOnly: true } : {}),
    ...(safeConflict ? { conflict: safeConflict } : {}),
    ...(cleanExpectedGraphHash !== undefined ? { expectedGraphHash: cleanExpectedGraphHash } : {}),
  };

  return {
    ok: true,
    session,
    leaseRevision: effectiveLeaseRevision,
    hasNewConcept,
    hasAboutConceptId,
    cleanAboutConceptId: hasAboutConceptId ? cleanAboutConceptId : null,
    cleanNewConcept,
    cleanLabel: cleanLabelRes.text,
    cleanText: cleanTextRes.text,
    cleanDisplayFact,
    safeConflict,
    cleanTranscriptRef,
    linkedHumanFactIds,
    candidateOnly,
    recordKind,
    redacted,
    sanitizedFact,
  };
}

/**
 * A. Unidirectional Ontology Convergence with Provenance
 *
 * Allows an active, lease-authorized Virtual PC session to propose a sanitized fact
 * into the owner's ontology store (`pc:owner`), attaching full VPC provenance while
 * blocking any unverified overwrite of human-authored facts.
 */
export function proposeOntologyFactFromVpc({
  registry,
  vpcId,
  leaseRevision,
  ontologyStore,
  fact,
  transcriptRef = null,
  clock = () => Date.now(),
  sanitizer = null,
  bypassActiveLeaseCheck = false,
} = {}) {
  const prepared = prepareOntologyProposalFromVpc({
    registry,
    vpcId,
    leaseRevision,
    ontologyStore,
    fact,
    transcriptRef,
    clock,
    sanitizer,
    bypassActiveLeaseCheck,
  });
  if (!prepared.ok) {
    return prepared;
  }

  const {
    session,
    hasNewConcept,
    cleanAboutConceptId,
    cleanNewConcept,
    cleanLabel,
    cleanText,
    cleanDisplayFact,
    safeConflict,
    cleanTranscriptRef,
    linkedHumanFactIds,
    candidateOnly,
    recordKind,
    redacted,
  } = prepared;

  // 4. Construct explicit VPC provenance metadata.
  const nowMs = clock();
  const verifiedAt = new Date(nowMs).toISOString();
  const provRevision = prepared.leaseRevision;
  const confirmationId = `vpc-onto-${session.slug}-r${provRevision}-${randomUUID()}`;
  const provenance = {
    confirmationId,
    originHost: vpcId,
    resourceHost: session.resourceHost,
    agentProfileId: session.agentProfileId,
    leaseId: session.lease?.id ?? null,
    leaseRevision: provRevision,
    transcriptRef: cleanTranscriptRef,
    verifiedAt,
    isolationNotice: VPC_ISOLATION_NOTICE,
    ontologySink: session.ontologySink,
    recordKind,
    candidateOnly,
    ...(linkedHumanFactIds.length ? { linkedHumanFactIds } : {}),
    ...(bypassActiveLeaseCheck ? { ownerReviewed: true } : {}),
  };

  // 5. Re-verify active lease immediately prior to ontology write (unless owner-approved from review queue).
  if (!bypassActiveLeaseCheck) {
    const expectedRevision = Number.isSafeInteger(leaseRevision) ? leaseRevision : -1;
    const preCommitLease = registry.isLeaseActive(vpcId, { now: clock(), expectedRevision });
    if (!preCommitLease.active) {
      return {
        ok: false,
        code: preCommitLease.code === 'LEASE_REVOKED' ? 'LEASE_REVOKED_MID_FLIGHT' : preCommitLease.code,
        httpStatus: preCommitLease.code === 'VPC_NOT_FOUND' ? 404 : 403,
        error: 'Virtual PC lease invalidated before ontology commit',
      };
    }
  } else {
    const currentSession = typeof registry.getSession === 'function' ? registry.getSession(vpcId) : null;
    const purgedAt = currentSession?.transcriptsPurgedAt ?? currentSession?.purgedAt ?? null;
    if (!currentSession || currentSession.status === 'purged' || purgedAt !== null) {
      return {
        ok: false,
        code: !currentSession ? 'VPC_NOT_FOUND' : 'VPC_PURGED',
        httpStatus: !currentSession ? 404 : 409,
        error: 'Virtual PC session was purged before ontology commit',
      };
    }
  }

  const agentScope = {
    agentProfileId: session.agentProfileId,
    agentLabel: clipSafe(session.label, 80),
  };

  // 6. Commit via EG-Desk OntologyStore contract (or compatible store adapter).
  try {
    let writeResult;
    if (typeof ontologyStore.applyFactNote === 'function') {
      writeResult = ontologyStore.applyFactNote({
        ...(hasNewConcept ? { newConcept: cleanNewConcept } : { aboutConceptId: cleanAboutConceptId }),
        label: cleanLabel,
        text: cleanText,
        ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
        scope: agentScope,
        provenance,
        ...(safeConflict ? { conflict: safeConflict } : {}),
        ...(prepared.sanitizedFact.expectedGraphHash !== undefined ? { expectedGraphHash: prepared.sanitizedFact.expectedGraphHash } : {}),
      });
    } else if (typeof ontologyStore.proposeFact === 'function') {
      writeResult = ontologyStore.proposeFact({
        fact: {
          ...(hasNewConcept ? { newConcept: cleanNewConcept } : { aboutConceptId: cleanAboutConceptId }),
          label: cleanLabel,
          text: cleanText,
          ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
        },
        scope: agentScope,
        recordKind,
        candidateOnly,
        linkedHumanFactIds,
        provenance,
      });
    } else if (typeof ontologyStore.recordFact === 'function') {
      writeResult = ontologyStore.recordFact({
        fact: {
          ...(hasNewConcept ? { newConcept: cleanNewConcept } : { aboutConceptId: cleanAboutConceptId }),
          label: cleanLabel,
          text: cleanText,
          ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
        },
        scope: agentScope,
        recordKind,
        candidateOnly,
        linkedHumanFactIds,
        provenance,
      });
    } else {
      return {
        ok: false,
        code: 'INVALID_ONTOLOGY_STORE',
        httpStatus: 503,
        error: 'ontologyStore must implement applyFactNote(), proposeFact(), or recordFact()',
      };
    }

    return {
      ok: true,
      code: 'OK',
      changeId: writeResult?.changeId ?? null,
      nodeId: writeResult?.nodeId ?? writeResult?.factId ?? null,
      aboutConceptId: writeResult?.aboutConceptId ?? cleanAboutConceptId ?? null,
      ...(writeResult?.thingId ? { thingId: writeResult.thingId } : {}),
      recordKind,
      candidateOnly,
      linkedHumanFactIds,
      redacted,
      provenance,
    };
  } catch (err) {
    const httpStatus = Number.isInteger(err?.httpStatus) && err.httpStatus >= 400 && err.httpStatus <= 599
      ? err.httpStatus
      : undefined;
    return {
      ok: false,
      code: err?.code || 'ONTOLOGY_WRITE_FAILED',
      error: err?.message || 'Ontology write failed',
      ...(httpStatus !== undefined ? { httpStatus } : {}),
    };
  }
}

// ── A2. Persistent Symlink-Safe VPC Ontology Proposal Review Queue ──

function assertPrivateProposalFileSync(filePath, label) {
  let info;
  try {
    info = fs.lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    fail('INVALID_STORE_SCOPE', `${label} could not be inspected`, 403, err);
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(filePath, info, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} must be a private, unlinked regular file (0600)`, 403);
  }
  return info;
}

function ensurePrivateProposalDirSync(dirPath, { create = false } = {}) {
  if (typeof dirPath !== 'string' || !dirPath || !path.isAbsolute(dirPath) || dirPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', 'Proposal store directory must be an absolute path', 403);
  }
  const resolved = path.resolve(dirPath);
  if (hasSymlinkAncestorSync(resolved)) {
    fail('INVALID_STORE_SCOPE', 'Proposal store directory must not traverse a symlink', 403);
  }
  let st = null;
  try {
    st = fs.lstatSync(resolved);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      fail('INVALID_STORE_SCOPE', 'Proposal store directory could not be inspected', 403, err);
    }
  }
  if (!st) {
    if (!create) return null;
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    if (hasSymlinkAncestorSync(resolved)) {
      fail('INVALID_STORE_SCOPE', 'Proposal store directory must not traverse a symlink', 403);
    }
    st = fs.lstatSync(resolved);
  }
  if (!st.isDirectory() || st.isSymbolicLink()) {
    fail('INVALID_STORE_SCOPE', 'Proposal store directory must be a private directory', 403);
  }
  const canonical = fs.realpathSync.native(resolved);
  if (!isOwnedAndPrivate(canonical, st, 0o077)) {
    fail('INVALID_STORE_SCOPE', 'Proposal store directory must be owned and private (0700)', 403);
  }
  return canonical;
}

function atomicWritePrivateProposalJsonSync(targetPath, state) {
  const dir = ensurePrivateProposalDirSync(path.dirname(targetPath), { create: true });
  const canonicalTarget = path.join(dir, path.basename(targetPath));
  assertPrivateProposalFileSync(canonicalTarget, 'VPC ontology proposal store');
  const tmpPath = path.join(dir, `.${path.basename(canonicalTarget)}.${process.pid}.${randomUUID()}.tmp`);
  const payload = Buffer.from(`${JSON.stringify(state, null, 2)}\n`, 'utf8');
  let fd = null;
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
      0o600,
    );
    if (process.platform !== 'win32') {
      const st = fs.fstatSync(fd);
      if ((st.mode & 0o077) !== 0) fs.fchmodSync(fd, 0o600);
    }
    let offset = 0;
    while (offset < payload.length) {
      const written = fs.writeSync(fd, payload, offset, payload.length - offset);
      if (written <= 0) fail('PROPOSAL_WRITE_FAILED', 'Short write while persisting proposals', 500);
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    assertPrivateProposalFileSync(tmpPath, 'VPC ontology proposal temp file');
    assertPrivateProposalFileSync(canonicalTarget, 'VPC ontology proposal store');
    fs.renameSync(tmpPath, canonicalTarget);
    assertPrivateProposalFileSync(canonicalTarget, 'VPC ontology proposal store');
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

function pruneProposalsFifoInPlace(proposals, maxItems = MAX_VPC_ONTOLOGY_PROPOSALS) {
  while (proposals.length > maxItems) {
    let oldestResolvedIdx = -1;
    let oldestResolvedTs = Infinity;
    for (let i = 0; i < proposals.length; i += 1) {
      const item = proposals[i];
      if (item?.status === 'pending') continue;
      const ts = Number.isSafeInteger(item?.decidedAt)
        ? item.decidedAt
        : (Number.isSafeInteger(item?.createdAt) ? item.createdAt : 0);
      if (ts < oldestResolvedTs) {
        oldestResolvedTs = ts;
        oldestResolvedIdx = i;
      }
    }
    if (oldestResolvedIdx >= 0) {
      proposals.splice(oldestResolvedIdx, 1);
    } else {
      proposals.shift();
    }
  }
}

function stripUnsafeJsonKeysDeep(val, depth = 0) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (depth > 32) return null;
  if (Array.isArray(val)) {
    return val.map((item) => stripUnsafeJsonKeysDeep(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (UNSAFE_KEYS.has(k) || UNSAFE_KEYS.has(k.toLowerCase())) continue;
    Object.defineProperty(out, k, {
      value: stripUnsafeJsonKeysDeep(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function cloneProposalJson(val) {
  return val === undefined
    ? undefined
    : stripUnsafeJsonKeysDeep(JSON.parse(JSON.stringify(val), (key, value) => (UNSAFE_KEYS.has(key) ? undefined : value)));
}

export function openVpcOntologyProposalStore({
  dataDir,
  storePath = null,
  clock = () => Date.now(),
  maxProposals = MAX_VPC_ONTOLOGY_PROPOSALS,
} = {}) {
  if (typeof clock !== 'function') {
    fail('INVALID_STORE_SCOPE', 'clock must be a function', 400);
  }
  const effectiveCap = Number.isSafeInteger(maxProposals) && maxProposals >= 1
    ? Math.min(maxProposals, MAX_VPC_ONTOLOGY_PROPOSALS)
    : MAX_VPC_ONTOLOGY_PROPOSALS;

  let resolvedStorePath;
  if (storePath !== null && storePath !== undefined) {
    if (typeof storePath !== 'string' || !storePath.trim() || !path.isAbsolute(storePath) || storePath.includes('\0')) {
      fail('INVALID_STORE_SCOPE', 'storePath must be an absolute path', 403);
    }
    resolvedStorePath = path.resolve(storePath);
  } else {
    if (typeof dataDir !== 'string' || !dataDir.trim() || !path.isAbsolute(dataDir) || dataDir.includes('\0')) {
      fail('INVALID_STORE_SCOPE', 'dataDir must be an absolute path', 403);
    }
    resolvedStorePath = path.join(path.resolve(dataDir), 'vpc-audit', 'ontology-proposals.json');
  }

  const auditDir = path.dirname(resolvedStorePath);
  const lockPath = path.join(auditDir, `${path.basename(resolvedStorePath, '.json')}.lock`);

  function readStateUnlocked() {
    const canonicalDir = ensurePrivateProposalDirSync(auditDir, { create: false });
    if (!canonicalDir) {
      return { schemaVersion: PROPOSAL_SCHEMA_VERSION, proposals: [] };
    }
    const canonicalPath = path.join(canonicalDir, path.basename(resolvedStorePath));
    const info = assertPrivateProposalFileSync(canonicalPath, 'VPC ontology proposal store');
    if (!info) {
      return { schemaVersion: PROPOSAL_SCHEMA_VERSION, proposals: [] };
    }
    let raw;
    let fd = null;
    try {
      fd = fs.openSync(canonicalPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const fstat = fs.fstatSync(fd);
      if (!fstat.isFile() || fstat.nlink !== 1 || !isOwnedAndPrivate(canonicalPath, fstat, 0o077)) {
        fail('INVALID_STORE_SCOPE', 'VPC ontology proposal store must be a private, unlinked regular file (0600)', 403);
      }
      raw = fs.readFileSync(fd, 'utf8');
    } catch (err) {
      if (err?.code === 'INVALID_STORE_SCOPE') throw err;
      if (err?.code === 'ELOOP') {
        fail('INVALID_STORE_SCOPE', 'VPC ontology proposal store must not be a symlink', 403, err);
      }
      fail('VPC_PROPOSAL_STORE_CORRUPT', 'Could not read VPC ontology proposal store', 500, err);
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
    let parsed;
    try {
      parsed = JSON.parse(raw, (key, value) => (UNSAFE_KEYS.has(key) ? undefined : value));
    } catch (err) {
      fail('VPC_PROPOSAL_STORE_CORRUPT', 'VPC ontology proposal store JSON is corrupt', 500, err);
    }
    if (!isPlainObject(parsed) || parsed.schemaVersion !== PROPOSAL_SCHEMA_VERSION || !Array.isArray(parsed.proposals)) {
      fail('VPC_PROPOSAL_STORE_CORRUPT', 'VPC ontology proposal store schema is invalid', 500);
    }
    return stripUnsafeJsonKeysDeep(parsed);
  }

  function withWriteLock(fn) {
    const canonicalDir = ensurePrivateProposalDirSync(auditDir, { create: true });
    const canonicalPath = path.join(canonicalDir, path.basename(resolvedStorePath));
    const canonicalLockPath = path.join(canonicalDir, path.basename(lockPath));
    return withPrivateFileLockSync(canonicalLockPath, () => {
      const state = readStateUnlocked();
      const outcome = fn(state);
      if (outcome && outcome.dirty) {
        pruneProposalsFifoInPlace(state.proposals, effectiveCap);
        atomicWritePrivateProposalJsonSync(canonicalPath, state);
      }
      return outcome ? outcome.result : undefined;
    });
  }

  return {
    storePath: resolvedStorePath,

    enqueueProposal({
      vpcId,
      vpcLabel = '',
      leaseRevision = 1,
      candidateOnly = false,
      linkedHumanFactIds = [],
      redacted = false,
      fact,
      transcriptRef = null,
    } = {}) {
      validateVpcId(vpcId);
      if (!isPlainObject(fact)) {
        fail('INVALID_FACT', 'fact must be a plain object', 400);
      }
      const nowMs = clock();
      const safeLabel = sanitizeLine(String(vpcLabel || ''), defaultSanitizeOntologyString, 120).text.toWellFormed();
      const proposal = {
        proposalId: `prop-${randomUUID()}`,
        vpcId,
        vpcLabel: safeLabel,
        createdAt: Number.isSafeInteger(nowMs) && nowMs >= 0 ? nowMs : Date.now(),
        status: 'pending',
        candidateOnly: Boolean(candidateOnly),
        linkedHumanFactIds: Array.isArray(linkedHumanFactIds)
          ? linkedHumanFactIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())
          : [],
        leaseRevision: Number.isSafeInteger(leaseRevision) ? leaseRevision : 1,
        redacted: Boolean(redacted),
        fact: cloneProposalJson(fact),
        transcriptRef: transcriptRef === undefined ? null : cloneProposalJson(transcriptRef),
        decidedAt: null,
        decisionReason: '',
        appliedFactId: null,
        appliedChangeId: null,
      };
      return withWriteLock((state) => {
        state.proposals.push(proposal);
        return { dirty: true, result: cloneProposalJson(proposal) };
      });
    },

    getProposal(proposalId) {
      if (typeof proposalId !== 'string' || !proposalId.trim()) return null;
      const state = readStateUnlocked();
      const found = state.proposals.find((item) => item && item.proposalId === proposalId.trim());
      return found ? cloneProposalJson(found) : null;
    },

    listProposals({ status = 'all', vpcId = null, limit = 100 } = {}) {
      const normStatus = typeof status === 'string' && status.trim() ? status.trim().toLowerCase() : 'all';
      if (normStatus !== 'all' && !PROPOSAL_STATUS_SET.has(normStatus)) {
        fail('INVALID_PROPOSAL_FILTER', 'status must be pending, approved, rejected, or all', 400);
      }
      let filterVpcId = null;
      if (vpcId !== null && vpcId !== undefined && vpcId !== '') {
        filterVpcId = validateVpcId(String(vpcId).trim());
      }
      const cap = Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, MAX_VPC_ONTOLOGY_PROPOSALS) : 100;

      const state = readStateUnlocked();
      const indexed = [];
      for (let i = 0; i < state.proposals.length; i += 1) {
        const item = state.proposals[i];
        if (!item || typeof item !== 'object') continue;
        if (filterVpcId && item.vpcId !== filterVpcId) continue;
        indexed.push({ item, idx: i });
      }

      const counts = { pending: 0, approved: 0, rejected: 0 };
      for (const { item } of indexed) {
        if (item.status === 'pending') counts.pending += 1;
        else if (item.status === 'approved') counts.approved += 1;
        else if (item.status === 'rejected') counts.rejected += 1;
      }

      const matched = (normStatus === 'all'
        ? indexed
        : indexed.filter(({ item }) => item.status === normStatus))
        .sort((a, b) => ((b.item.createdAt || 0) - (a.item.createdAt || 0)) || (b.idx - a.idx));

      return {
        proposals: matched.slice(0, cap).map(({ item }) => cloneProposalJson(item)),
        pendingCount: counts.pending,
        counts,
        total: matched.length,
      };
    },

    approveProposal(proposalId, { reason = '', applyFn } = {}) {
      if (typeof proposalId !== 'string' || !proposalId.trim()) {
        fail('INVALID_PROPOSAL_ID', 'proposalId is required', 400);
      }
      if (typeof applyFn !== 'function') {
        fail('INVALID_PROPOSAL_ACTION', 'applyFn is required to approve proposal', 500);
      }
      const cleanReason = typeof reason === 'string' && reason.trim()
        ? sanitizeLine(reason.toWellFormed(), defaultSanitizeOntologyString, MAX_DECISION_REASON).text
        : '';

      return withWriteLock((state) => {
        const target = state.proposals.find((item) => item && item.proposalId === proposalId.trim());
        if (!target) {
          fail('PROPOSAL_NOT_FOUND', `Proposal not found: ${proposalId}`, 404);
        }
        if (target.status !== 'pending') {
          const err = Object.assign(
            new Error(`Proposal is already ${target.status}: ${proposalId}`),
            {
              code: 'PROPOSAL_ALREADY_DECIDED',
              httpStatus: 409,
              vpcId: target.vpcId,
              targetLabel: target.fact?.label || target.proposalId,
            },
          );
          throw err;
        }
        const applied = applyFn(cloneProposalJson(target));
        if (!applied || !applied.ok) {
          return {
            dirty: false,
            result: {
              ok: false,
              proposal: cloneProposalJson(target),
              applied: applied || { ok: false, code: 'ONTOLOGY_WRITE_FAILED', error: 'Ontology write failed' },
            },
          };
        }
        const nowMs = clock();
        target.status = 'approved';
        target.decidedAt = Number.isSafeInteger(nowMs) && nowMs >= 0 ? nowMs : Date.now();
        target.decisionReason = cleanReason;
        target.appliedFactId = applied.nodeId ?? null;
        target.appliedChangeId = applied.changeId ?? null;
        if (typeof applied.candidateOnly === 'boolean') {
          target.candidateOnly = applied.candidateOnly;
        }
        if (Array.isArray(applied.linkedHumanFactIds)) {
          target.linkedHumanFactIds = applied.linkedHumanFactIds
            .filter((id) => typeof id === 'string' && id.trim())
            .map((id) => id.trim());
        }
        return {
          dirty: true,
          result: {
            ok: true,
            proposal: cloneProposalJson(target),
            applied,
          },
        };
      });
    },

    rejectProposal(proposalId, { reason = '' } = {}) {
      if (typeof proposalId !== 'string' || !proposalId.trim()) {
        fail('INVALID_PROPOSAL_ID', 'proposalId is required', 400);
      }
      const cleanReason = typeof reason === 'string' && reason.trim()
        ? sanitizeLine(reason.toWellFormed(), defaultSanitizeOntologyString, MAX_DECISION_REASON).text
        : '';

      return withWriteLock((state) => {
        const target = state.proposals.find((item) => item && item.proposalId === proposalId.trim());
        if (!target) {
          fail('PROPOSAL_NOT_FOUND', `Proposal not found: ${proposalId}`, 404);
        }
        if (target.status !== 'pending') {
          const err = Object.assign(
            new Error(`Proposal is already ${target.status}: ${proposalId}`),
            {
              code: 'PROPOSAL_ALREADY_DECIDED',
              httpStatus: 409,
              vpcId: target.vpcId,
              targetLabel: target.fact?.label || target.proposalId,
            },
          );
          throw err;
        }
        const nowMs = clock();
        target.status = 'rejected';
        target.decidedAt = Number.isSafeInteger(nowMs) && nowMs >= 0 ? nowMs : Date.now();
        target.decisionReason = cleanReason;
        return {
          dirty: true,
          result: {
            ok: true,
            proposal: cloneProposalJson(target),
          },
        };
      });
    },
  };
}

/**
 * B. P15 Honest Provenance Source Resolution
 *
 * Resolves an ontology provenance `originHost` + `transcriptRef` honestly without
 * crashing or faking live links when a Virtual PC's transcripts were purged.
 */
export function resolveVpcOntologySource({
  registry = null,
  originHost,
  transcriptRef = null,
} = {}) {
  if (originHost === OWNER_HOST_ID) {
    return {
      available: true,
      hostKind: 'owner',
      originHost: OWNER_HOST_ID,
      transcriptRef,
    };
  }

  if (typeof originHost === 'string' && VPC_ID_PATTERN.test(originHost)) {
    const session = registry && typeof registry.getSession === 'function'
      ? registry.getSession(originHost)
      : null;

    const purgedAt = session?.transcriptsPurgedAt ?? session?.purgedAt ?? null;
    if (!session || session.status === 'purged' || purgedAt !== null) {
      return {
        available: false,
        hostKind: 'vpc',
        vpcId: originHost,
        status: 'purged',
        hasTranscriptDb: false,
        notice: VPC_PURGED_SOURCE_NOTICE,
        transcriptRef,
        isolationNotice: VPC_ISOLATION_NOTICE,
        ...(purgedAt !== null ? { purgedAt } : {}),
      };
    }

    const transcriptStorePath = session.transcriptStorePath || session.transcriptSink?.path || null;
    let fileExists = false;
    if (typeof transcriptStorePath === 'string' && transcriptStorePath) {
      try {
        const info = fs.lstatSync(transcriptStorePath);
        fileExists = info.isFile() && !info.isSymbolicLink();
      } catch {
        fileExists = false;
      }
    }

    const liveStatus = typeof session.status === 'string' && session.status.trim()
      ? session.status.trim()
      : 'active';

    return {
      available: true,
      hostKind: 'vpc',
      vpcId: session.vpcId,
      archived: liveStatus === 'archived',
      status: liveStatus,
      hasTranscriptDb: Boolean(fileExists),
      notice: null,
      transcriptStorePath: fileExists ? transcriptStorePath : null,
      transcriptRef,
      isolationNotice: VPC_ISOLATION_NOTICE,
    };
  }

  return {
    available: false,
    hostKind: 'unknown',
    originHost: typeof originHost === 'string' ? originHost : null,
    status: 'unavailable',
    notice: '출처 호스트 정보를 확인할 수 없음',
    transcriptRef,
  };
}

// ── C. Non-Destructive Legacy QA Thread Migrator & Lossless Rollback ──

function assertSafeIdent(name, label) {
  if (typeof name !== 'string' || !SAFE_SQL_IDENT_RE.test(name)) {
    fail('INVALID_CHAT_SCHEMA', `Unsafe SQLite ${label}: ${String(name)}`, 500);
  }
  return `"${name}"`;
}

function ensurePrivateDirSync(dirPath, label) {
  if (typeof dirPath !== 'string' || !dirPath || !path.isAbsolute(dirPath) || dirPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', `${label} must be an absolute path`);
  }
  const resolved = path.resolve(dirPath);
  if (hasSymlinkAncestorSync(resolved)) {
    fail('INVALID_STORE_SCOPE', `${label} must not traverse a symlink`);
  }
  let st = null;
  try {
    st = fs.lstatSync(resolved);
  } catch (err) {
    if (err?.code !== 'ENOENT') fail('INVALID_STORE_SCOPE', `${label} could not be inspected`, 400, err);
  }
  if (st && (!st.isDirectory() || st.isSymbolicLink())) {
    fail('INVALID_STORE_SCOPE', `${label} must be a private directory`);
  }
  if (!st) {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    if (hasSymlinkAncestorSync(resolved)) {
      fail('INVALID_STORE_SCOPE', `${label} must not traverse a symlink`);
    }
  }
  const finalStat = fs.lstatSync(resolved);
  const canonical = fs.realpathSync.native(resolved);
  if (!finalStat.isDirectory() || finalStat.isSymbolicLink() || !isOwnedAndPrivate(canonical, finalStat, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} must be owned and private (0700)`);
  }
  return canonical;
}

function assertExistingPrivateSqlitePath(dbPath, label) {
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', `${label} must be an absolute path`);
  }
  const resolved = path.resolve(dbPath);
  const parent = path.dirname(resolved);
  if (hasSymlinkAncestorSync(parent)) {
    fail('INVALID_STORE_SCOPE', `${label} parent must not traverse a symlink`);
  }
  const parentStat = fs.lstatSync(parent);
  const canonicalParent = fs.realpathSync.native(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || !isOwnedAndPrivate(canonicalParent, parentStat, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} parent directory must be private`);
  }
  const canonicalPath = path.join(canonicalParent, path.basename(resolved));
  let fileStat;
  try {
    fileStat = fs.lstatSync(canonicalPath);
  } catch (err) {
    if (err?.code === 'ENOENT') fail('CHAT_DB_NOT_FOUND', `${label} does not exist: ${canonicalPath}`, 404);
    throw err;
  }
  if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.nlink !== 1 || !isOwnedAndPrivate(canonicalPath, fileStat, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} must be a private, unlinked regular file`);
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: true })) {
      fail('INVALID_STORE_SCOPE', `${label} sidecar ${suffix} is not private`);
    }
  }
  return canonicalPath;
}

function assertValidTargetVpcPath(dbPath, label) {
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', `${label} must be an absolute path`);
  }
  const resolved = path.resolve(dbPath);
  const baseName = path.basename(resolved);
  if (!baseName || baseName === '.' || baseName === '..') {
    fail('INVALID_STORE_SCOPE', `${label} requires a valid filename`);
  }
  const parent = path.dirname(resolved);
  if (hasSymlinkAncestorSync(parent)) {
    fail('INVALID_STORE_SCOPE', `${label} directory must not traverse a symlink`);
  }
  let canonicalParent = parent;
  let parentStat = null;
  try {
    parentStat = fs.lstatSync(parent);
  } catch (err) {
    if (err?.code !== 'ENOENT') fail('INVALID_STORE_SCOPE', `${label} directory could not be inspected`, 400, err);
  }
  if (parentStat) {
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
      fail('INVALID_STORE_SCOPE', `${label} directory must be a private directory`);
    }
    canonicalParent = fs.realpathSync.native(parent);
    if (!isOwnedAndPrivate(canonicalParent, parentStat, 0o077)) {
      fail('INVALID_STORE_SCOPE', `${label} directory must be owned and private (0700)`);
    }
  }
  const canonicalPath = path.join(canonicalParent, baseName);
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: true })) {
      fail('INVALID_STORE_SCOPE', `${label} must be a private, unlinked regular file`);
    }
  }
  return canonicalPath;
}

function prepareWritablePrivateSqlitePath(dbPath, label) {
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', `${label} must be an absolute path`);
  }
  const resolved = path.resolve(dbPath);
  const baseName = path.basename(resolved);
  if (!baseName || baseName === '.' || baseName === '..') {
    fail('INVALID_STORE_SCOPE', `${label} requires a valid filename`);
  }
  const canonicalParent = ensurePrivateDirSync(path.dirname(resolved), `${label} directory`);
  const canonicalPath = path.join(canonicalParent, baseName);
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: suffix !== '' })) {
      fail('INVALID_STORE_SCOPE', `${label} must be a private, unlinked regular file`);
    }
  }
  const fd = fs.openSync(
    canonicalPath,
    fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0),
    0o600,
  );
  fs.closeSync(fd);
  const info = fs.lstatSync(canonicalPath);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(canonicalPath, info, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} must be a private, unlinked regular file (0600)`);
  }
  return canonicalPath;
}

function createVerifiedSqliteBackup(ownerDbPath, backupDir) {
  if (typeof backupDir !== 'string' || !backupDir || !path.isAbsolute(backupDir) || backupDir.includes('\0')) {
    fail('BACKUP_DIR_REQUIRED', 'A private absolute backupDir is required when dryRun is false');
  }
  const canonicalBackupRoot = ensurePrivateDirSync(backupDir, 'backupDir');
  const subdirName = `owner-chat-backup-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const backupSubdir = ensurePrivateDirSync(path.join(canonicalBackupRoot, subdirName), 'backupSubdir');
  const files = [];

  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${ownerDbPath}${suffix}`;
    let srcStat;
    try {
      srcStat = fs.lstatSync(src);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        if (suffix === '') fail('CHAT_DB_NOT_FOUND', `Owner DB missing during backup: ${src}`, 404);
        continue;
      }
      throw err;
    }
    if (!srcStat.isFile() || srcStat.isSymbolicLink()) {
      fail('BACKUP_VERIFICATION_FAILED', `Refusing to back up non-regular or symlinked file: ${src}`, 500);
    }
    const srcFd = fs.openSync(src, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let srcBytes;
    try {
      srcBytes = fs.readFileSync(srcFd);
    } finally {
      fs.closeSync(srcFd);
    }
    const expectedHash = sha256Buffer(srcBytes);
    const destName = path.basename(src);
    const dest = path.join(backupSubdir, destName);
    const dstFd = fs.openSync(
      dest,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
      0o600,
    );
    try {
      fs.writeSync(dstFd, srcBytes, 0, srcBytes.length);
      fs.fsyncSync(dstFd);
    } finally {
      fs.closeSync(dstFd);
    }
    // Read back from disk and verify byte-for-byte SHA-256 parity.
    const verifyFd = fs.openSync(dest, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let verifyBytes;
    try {
      verifyBytes = fs.readFileSync(verifyFd);
    } finally {
      fs.closeSync(verifyFd);
    }
    const actualHash = sha256Buffer(verifyBytes);
    if (actualHash !== expectedHash || verifyBytes.length !== srcBytes.length) {
      fail('BACKUP_VERIFICATION_FAILED', `SHA-256 verification failed for backup file: ${destName}`, 500);
    }
    files.push({
      name: destName,
      sourcePath: src,
      backupPath: dest,
      bytes: verifyBytes.length,
      sha256: actualHash,
    });
  }

  return { dir: backupSubdir, files };
}

function inspectChatSchema(db) {
  const userVersion = db.prepare('PRAGMA user_version').get()?.user_version ?? 0;
  const tableRows = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  const indexRows = db
    .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name")
    .all();

  const tables = new Map();
  for (const row of tableRows) {
    assertSafeIdent(row.name, 'table');
    const colRows = db.prepare(`PRAGMA table_info(${assertSafeIdent(row.name, 'table')})`).all();
    const columns = colRows.map((c) => {
      assertSafeIdent(c.name, 'column');
      return c.name;
    });
    const fkRows = db.prepare(`PRAGMA foreign_key_list(${assertSafeIdent(row.name, 'table')})`).all();
    const parents = [...new Set(fkRows.map((fk) => fk.table).filter((t) => t && t !== row.name))];
    tables.set(row.name, {
      name: row.name,
      sql: row.sql,
      columns,
      hasLocalConversationId: columns.includes('local_conversation_id'),
      parents,
    });
  }

  if (!tables.has('threads')) {
    fail('INVALID_CHAT_DATABASE', 'Database does not contain a threads table', 500);
  }

  const scopedTables = [...tables.values()].filter((t) => t.hasLocalConversationId);
  const scopedNameSet = new Set(scopedTables.map((t) => t.name));

  // Topological sort (parents before children) for FK-safe insertion.
  const inDegree = new Map();
  const childrenMap = new Map();
  for (const t of scopedTables) {
    inDegree.set(t.name, 0);
    childrenMap.set(t.name, []);
  }
  for (const t of scopedTables) {
    for (const parent of t.parents) {
      if (!scopedNameSet.has(parent)) continue;
      inDegree.set(t.name, inDegree.get(t.name) + 1);
      childrenMap.get(parent).push(t.name);
    }
  }

  const ready = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([name]) => name)
    .sort((a, b) => (a === 'threads' ? -1 : b === 'threads' ? 1 : a.localeCompare(b)));

  const insertOrder = [];
  while (ready.length > 0) {
    const current = ready.shift();
    insertOrder.push(current);
    const nextReady = [];
    for (const child of childrenMap.get(current) || []) {
      const nextDeg = inDegree.get(child) - 1;
      inDegree.set(child, nextDeg);
      if (nextDeg === 0) nextReady.push(child);
    }
    if (nextReady.length) {
      ready.push(...nextReady);
      ready.sort((a, b) => (a === 'threads' ? -1 : b === 'threads' ? 1 : a.localeCompare(b)));
    }
  }
  // Append any cyclic tables deterministically (none exist in EG-Desk schema).
  for (const t of scopedTables) {
    if (!insertOrder.includes(t.name)) insertOrder.push(t.name);
  }

  const deleteOrder = [...insertOrder].reverse();

  return {
    userVersion,
    tables,
    indexes: indexRows,
    insertOrder,
    deleteOrder,
  };
}

function normalizeSqlValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return { __bigint: value.toString() };
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return { __bytes: Buffer.from(value).toString('hex') };
  }
  return value;
}

function canonicalRowSignatures(rows, columns) {
  return rows
    .map((row) => JSON.stringify(columns.map((col) => normalizeSqlValue(row[col]))))
    .sort();
}

function readRowsForConversations(db, schema, localIds) {
  const rowsByTable = {};
  const counts = {};
  if (!localIds.length) {
    for (const tableName of schema.insertOrder) {
      rowsByTable[tableName] = [];
      counts[tableName] = 0;
    }
    return { rowsByTable, counts };
  }
  const placeholders = localIds.map(() => '?').join(',');
  for (const tableName of schema.insertOrder) {
    const qTable = assertSafeIdent(tableName, 'table');
    const rows = db
      .prepare(`SELECT * FROM ${qTable} WHERE local_conversation_id IN (${placeholders})`)
      .all(...localIds);
    rowsByTable[tableName] = rows;
    counts[tableName] = rows.length;
  }
  return { rowsByTable, counts };
}

function ensureTargetSchema(targetDb, sourceSchema) {
  const existingTables = new Set(
    targetDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name),
  );
  const existingIndexes = new Set(
    targetDb
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")
      .all()
      .map((r) => r.name),
  );

  const isBrandNew = existingTables.size === 0;
  targetDb.exec('BEGIN IMMEDIATE');
  try {
    // Create tables in insertOrder first, then any remaining tables.
    const orderedNames = [
      ...sourceSchema.insertOrder,
      ...[...sourceSchema.tables.keys()].filter((name) => !sourceSchema.insertOrder.includes(name)),
    ];
    for (const name of orderedNames) {
      if (existingTables.has(name)) continue;
      const meta = sourceSchema.tables.get(name);
      if (meta?.sql) targetDb.exec(meta.sql);
    }
    for (const idx of sourceSchema.indexes) {
      if (existingIndexes.has(idx.name)) continue;
      if (idx.sql) targetDb.exec(idx.sql);
    }
    if (isBrandNew && Number.isSafeInteger(sourceSchema.userVersion) && sourceSchema.userVersion > 0) {
      targetDb.exec(`PRAGMA user_version=${sourceSchema.userVersion};`);
    }
    targetDb.exec('COMMIT');
  } catch (err) {
    try { targetDb.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function insertRowsIntoDb(targetDb, schema, rowsByTable) {
  targetDb.exec('BEGIN IMMEDIATE');
  try {
    for (const tableName of schema.insertOrder) {
      const rows = rowsByTable[tableName] || [];
      if (!rows.length) continue;
      const meta = schema.tables.get(tableName);
      const qTable = assertSafeIdent(tableName, 'table');
      const cols = meta.columns;
      const qCols = cols.map((c) => assertSafeIdent(c, 'column')).join(',');
      const placeholders = cols.map(() => '?').join(',');
      const stmt = targetDb.prepare(`INSERT INTO ${qTable} (${qCols}) VALUES (${placeholders})`);
      for (const row of rows) {
        stmt.run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
      }
    }
    targetDb.exec('COMMIT');
  } catch (err) {
    try { targetDb.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function verifyDbParity(targetDb, schema, localIds, expectedRowsByTable, errorCode) {
  const quick = targetDb.prepare('PRAGMA quick_check').get()?.quick_check;
  if (quick !== 'ok') {
    fail(errorCode, `Target SQLite quick_check failed: ${String(quick)}`, 500);
  }
  const fkViolations = targetDb.prepare('PRAGMA foreign_key_check').all();
  if (fkViolations.length > 0) {
    fail(errorCode, `Target SQLite foreign_key_check found ${fkViolations.length} violations`, 500);
  }
  const actual = readRowsForConversations(targetDb, schema, localIds);
  for (const tableName of schema.insertOrder) {
    const expectedRows = expectedRowsByTable[tableName] || [];
    const actualRows = actual.rowsByTable[tableName] || [];
    if (actualRows.length !== expectedRows.length) {
      fail(
        errorCode,
        `Row count mismatch in table ${tableName}: expected ${expectedRows.length}, got ${actualRows.length}`,
        500,
      );
    }
    const cols = schema.tables.get(tableName).columns;
    const expectedSig = canonicalRowSignatures(expectedRows, cols);
    const actualSig = canonicalRowSignatures(actualRows, cols);
    for (let i = 0; i < expectedSig.length; i += 1) {
      if (expectedSig[i] !== actualSig[i]) {
        fail(errorCode, `Row content parity mismatch in table ${tableName}`, 500);
      }
    }
  }
  return actual.counts;
}

function deleteRowsFromDb(sourceDb, schema, localIds, expectedCounts, errorCode, options = {}) {
  const { expectedRowsByTable = null, onCommitted = null } = options;
  const prevSecureDelete = sourceDb.prepare('PRAGMA secure_delete').get()?.secure_delete;
  sourceDb.exec('PRAGMA secure_delete=ON;');
  const deletedCounts = {};
  try {
    sourceDb.exec('BEGIN IMMEDIATE');
    try {
      if (expectedRowsByTable) {
        const current = readRowsForConversations(sourceDb, schema, localIds);
        for (const tableName of schema.insertOrder) {
          const expectedRows = expectedRowsByTable[tableName] || [];
          const currentRows = current.rowsByTable[tableName] || [];
          if (currentRows.length !== expectedRows.length) {
            fail(
              errorCode,
              `Source DB row count changed concurrently before delete in table ${tableName}: expected ${expectedRows.length}, found ${currentRows.length}`,
              409,
            );
          }
          const cols = schema.tables.get(tableName).columns;
          const expectedSig = canonicalRowSignatures(expectedRows, cols);
          const currentSig = canonicalRowSignatures(currentRows, cols);
          for (let i = 0; i < expectedSig.length; i += 1) {
            if (expectedSig[i] !== currentSig[i]) {
              fail(
                errorCode,
                `Source DB row content changed concurrently before delete in table ${tableName}`,
                409,
              );
            }
          }
        }
      }
      const placeholders = localIds.map(() => '?').join(',');
      for (const tableName of schema.deleteOrder) {
        const qTable = assertSafeIdent(tableName, 'table');
        const result = sourceDb
          .prepare(`DELETE FROM ${qTable} WHERE local_conversation_id IN (${placeholders})`)
          .run(...localIds);
        const deleted = Number(result.changes);
        deletedCounts[tableName] = deleted;
        if (deleted !== (expectedCounts[tableName] ?? 0)) {
          fail(
            errorCode,
            `Delete count mismatch in table ${tableName}: expected ${expectedCounts[tableName]}, deleted ${deleted}`,
            500,
          );
        }
      }
      sourceDb.exec('COMMIT');
      if (typeof onCommitted === 'function') onCommitted();
    } catch (err) {
      try { sourceDb.exec('ROLLBACK'); } catch {}
      throw err;
    }
    const fkViolations = sourceDb.prepare('PRAGMA foreign_key_check').all();
    if (fkViolations.length > 0) {
      fail(errorCode, `Source DB foreign_key_check failed after delete (${fkViolations.length} violations)`, 500);
    }
    const quick = sourceDb.prepare('PRAGMA quick_check').get()?.quick_check;
    if (quick !== 'ok') {
      fail(errorCode, `Source DB quick_check failed after delete: ${String(quick)}`, 500);
    }
    try { sourceDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); } catch {}
    return deletedCounts;
  } finally {
    try { sourceDb.exec(`PRAGMA secure_delete=${prevSecureDelete ? 'ON' : 'OFF'};`); } catch {}
  }
}

function compensateInsertedRows(targetDb, sourceDb, schema, localIds) {
  if (!targetDb || !sourceDb || !schema || !localIds.length) return;
  const placeholders = localIds.map(() => '?').join(',');
  // Only remove copied rows from targetDb when sourceDb still owns every thread in localIds.
  const sourceCount = Number(
    sourceDb
      .prepare(`SELECT COUNT(*) AS n FROM "threads" WHERE local_conversation_id IN (${placeholders})`)
      .get(...localIds)?.n ?? 0,
  );
  if (sourceCount !== localIds.length) return;
  targetDb.exec('BEGIN IMMEDIATE');
  try {
    for (const tableName of schema.deleteOrder) {
      const qTable = assertSafeIdent(tableName, 'table');
      targetDb
        .prepare(`DELETE FROM ${qTable} WHERE local_conversation_id IN (${placeholders})`)
        .run(...localIds);
    }
    targetDb.exec('COMMIT');
  } catch (err) {
    try { targetDb.exec('ROLLBACK'); } catch {}
    throw err;
  }
  try { targetDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); } catch {}
}

function formatThreadForPredicate(row) {
  return {
    ...row,
    localConversationId: row.local_conversation_id,
    clientThreadId: row.client_thread_id,
    conversationId: row.conversation_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeq: row.last_seq,
    engineId: row.engine_id ?? null,
    engineProfileId: row.engine_profile_id ?? null,
    agentProfileId: row.agent_profile_id ?? null,
  };
}

function assertSyncPredicateFunction(predicate) {
  if (typeof predicate !== 'function') {
    fail('INVALID_MIGRATION_OPTIONS', 'predicate function is required');
  }
  if (
    utilTypes.isAsyncFunction(predicate)
    || utilTypes.isGeneratorFunction(predicate)
    || predicate.constructor?.name === 'AsyncGeneratorFunction'
  ) {
    fail('INVALID_MIGRATION_OPTIONS', 'predicate must be a synchronous function returning a boolean');
  }
}

function evaluateMigrationPredicate(predicate, row) {
  const verdict = predicate(formatThreadForPredicate(row));
  if (typeof verdict !== 'boolean') {
    if (utilTypes.isPromise(verdict)) {
      verdict.catch(() => {});
      fail('INVALID_MIGRATION_OPTIONS', 'predicate must be synchronous and return a boolean (got Promise)');
    }
    fail(
      'INVALID_MIGRATION_OPTIONS',
      `predicate must return an explicit boolean (got ${verdict === null ? 'null' : typeof verdict})`,
    );
  }
  return verdict;
}

/**
 * Migrates matched legacy QA threads (and ALL child rows dynamically discovered via
 * `sqlite_master`) from `ownerDbPath` into an isolated `vpcDbPath`.
 *
 * - `dryRun: true`: opens owner DB strictly read-only, counts matched rows, ZERO writes!
 * - `dryRun: false`: requires `backupDir`, backs up owner DB (+ WAL/SHM) with SHA-256
 *   verification, copies matched rows atomically into `vpcDbPath`, verifies 100% row count
 *   & content parity in `vpcDbPath`, registers archived VPC in `registry`, and ONLY THEN
 *   deletes migrated rows from `ownerDbPath` in one transaction (children first).
 */
export function migrateLegacyQaThreadsToVpc({
  ownerDbPath,
  vpcDbPath = null,
  registry = null,
  vpcId = 'vpc:legacy-qa-202611',
  predicate,
  dryRun = true,
  backupDir = null,
} = {}) {
  assertPatchedSqliteRuntime();
  validateVpcId(vpcId);
  assertSyncPredicateFunction(predicate);

  const canonicalOwnerPath = assertExistingPrivateSqlitePath(ownerDbPath, 'ownerDbPath');
  const resolvedVpcDbPath = vpcDbPath
    ? path.resolve(vpcDbPath)
    : (registry && typeof registry.resolveTranscriptPath === 'function'
      ? registry.resolveTranscriptPath(vpcId)
      : null);

  if (!resolvedVpcDbPath || !path.isAbsolute(resolvedVpcDbPath) || resolvedVpcDbPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', 'vpcDbPath (or registry capable of resolving it) is required');
  }
  if (resolvedVpcDbPath === canonicalOwnerPath) {
    fail('INVALID_STORE_SCOPE', 'vpcDbPath must be isolated from ownerDbPath');
  }

  // DRY RUN: strictly read-only, ZERO writes to disk!
  if (dryRun) {
    const roDb = new DatabaseSync(canonicalOwnerPath, { readOnly: true });
    try {
      const schema = inspectChatSchema(roDb);
      roDb.exec('BEGIN');
      let matchedThreads;
      let matchedLocalIds;
      let matchedClientThreadIds;
      let tableCounts;
      try {
        const allThreads = roDb
          .prepare('SELECT * FROM "threads" ORDER BY created_at ASC, client_thread_id ASC')
          .all();
        matchedThreads = allThreads.filter((row) => evaluateMigrationPredicate(predicate, row));
        matchedLocalIds = matchedThreads.map((row) => row.local_conversation_id);
        matchedClientThreadIds = matchedThreads.map((row) => row.client_thread_id);
        ({ counts: tableCounts } = readRowsForConversations(roDb, schema, matchedLocalIds));
      } finally {
        try { roDb.exec('ROLLBACK'); } catch {}
      }
      const totalRowsMatched = Object.values(tableCounts).reduce((sum, n) => sum + n, 0);
      return {
        dryRun: true,
        migrated: false,
        vpcId,
        ownerDbPath: canonicalOwnerPath,
        vpcDbPath: resolvedVpcDbPath,
        matchedThreadCount: matchedThreads.length,
        matchedThreadIds: matchedClientThreadIds,
        matchedLocalConversationIds: matchedLocalIds,
        tableCounts,
        totalRowsMatched,
        backup: null,
      };
    } finally {
      roDb.close();
    }
  }

  // LIVE MIGRATION: fail closed BEFORE backup creation or opening ownerDb for writes
  // if target VPC session is already purged (prevents orphaning migrated data) or active.
  const preExistingSession = registry && typeof registry.getSession === 'function'
    ? registry.getSession(vpcId)
    : null;
  if (preExistingSession) {
    if (preExistingSession.transcriptsPurgedAt != null || preExistingSession.status === 'purged') {
      fail(
        'MIGRATION_TARGET_PURGED',
        `Cannot migrate legacy QA threads into purged Virtual PC session: ${vpcId}`,
        409,
      );
    }
    if (preExistingSession.status === 'active') {
      fail(
        'MIGRATION_TARGET_ACTIVE',
        `Cannot migrate legacy QA threads into active Virtual PC session: ${vpcId}`,
        409,
      );
    }
  }

  // LIVE MIGRATION: require & verify SHA-256 backup BEFORE opening ownerDb for write!
  if (!backupDir) {
    fail('BACKUP_DIR_REQUIRED', 'backupDir is required when dryRun is false');
  }
  const validatedVpcDbPath = assertValidTargetVpcPath(resolvedVpcDbPath, 'vpcDbPath');
  if (validatedVpcDbPath === canonicalOwnerPath) {
    fail('INVALID_STORE_SCOPE', 'vpcDbPath must be isolated from ownerDbPath');
  }
  const backup = createVerifiedSqliteBackup(canonicalOwnerPath, backupDir);

  const ownerDb = new DatabaseSync(canonicalOwnerPath);
  let vpcDb = null;
  let schema = null;
  let matchedLocalIds = [];
  let vpcRowsInserted = false;
  let ownerDeleteCommitted = false;
  try {
    ownerDb.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if (ownerDb.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      fail('STORE_CORRUPT', 'Owner chat database failed quick_check before migration', 500);
    }
    schema = inspectChatSchema(ownerDb);
    ownerDb.exec('BEGIN');
    let matchedThreads;
    let matchedClientThreadIds;
    let rowsByTable;
    let tableCounts;
    try {
      const allThreads = ownerDb
        .prepare('SELECT * FROM "threads" ORDER BY created_at ASC, client_thread_id ASC')
        .all();
      matchedThreads = allThreads.filter((row) => evaluateMigrationPredicate(predicate, row));
      matchedLocalIds = matchedThreads.map((row) => row.local_conversation_id);
      matchedClientThreadIds = matchedThreads.map((row) => row.client_thread_id);
      ({ rowsByTable, counts: tableCounts } = readRowsForConversations(ownerDb, schema, matchedLocalIds));
      ownerDb.exec('COMMIT');
    } catch (err) {
      try { ownerDb.exec('ROLLBACK'); } catch {}
      throw err;
    }
    const totalRowsMigrated = Object.values(tableCounts).reduce((sum, n) => sum + n, 0);

    if (matchedThreads.length === 0) {
      return {
        dryRun: false,
        migrated: false,
        vpcId,
        ownerDbPath: canonicalOwnerPath,
        vpcDbPath: validatedVpcDbPath,
        matchedThreadCount: 0,
        matchedThreadIds: [],
        matchedLocalConversationIds: [],
        tableCounts,
        deletedCounts: tableCounts,
        totalRowsMigrated: 0,
        backup,
        vpcSession: registry?.getSession?.(vpcId) ?? null,
      };
    }

    const canonicalVpcDbPath = prepareWritablePrivateSqlitePath(validatedVpcDbPath, 'vpcDbPath');
    if (canonicalVpcDbPath === canonicalOwnerPath) {
      fail('INVALID_STORE_SCOPE', 'vpcDbPath must be isolated from ownerDbPath');
    }

    // Open & initialize isolated VPC SQLite database.
    vpcDb = new DatabaseSync(canonicalVpcDbPath);
    vpcDb.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if (enableSqliteWalMode(vpcDb) !== 'wal') {
      fail('STORE_OPEN_FAILED', 'Could not enable WAL mode on VPC transcript DB', 500);
    }
    vpcDb.exec('PRAGMA synchronous=FULL;');
    ensureTargetSchema(vpcDb, schema);

    // Check for conflicting thread IDs (both local_conversation_id and client_thread_id) already present in vpcDb.
    const localPlaceholders = matchedLocalIds.map(() => '?').join(',');
    const clientPlaceholders = matchedClientThreadIds.map(() => '?').join(',');
    const conflict = vpcDb
      .prepare(`SELECT local_conversation_id, client_thread_id FROM "threads" WHERE local_conversation_id IN (${localPlaceholders}) OR client_thread_id IN (${clientPlaceholders}) LIMIT 1`)
      .get(...matchedLocalIds, ...matchedClientThreadIds);
    if (conflict) {
      fail(
        'MIGRATION_CONFLICT',
        `VPC DB already contains conversation: ${conflict.client_thread_id || conflict.local_conversation_id}`,
        409,
      );
    }

    // 1. Copy all matched rows atomically into vpcDb.
    insertRowsIntoDb(vpcDb, schema, rowsByTable);
    vpcRowsInserted = true;

    // 2. Verify 100% row count, content, FK, and integrity parity in vpcDb BEFORE deleting from ownerDb!
    verifyDbParity(vpcDb, schema, matchedLocalIds, rowsByTable, 'MIGRATION_PARITY_FAILED');
    try { vpcDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); } catch {}

    // 3. Register vpcId as an archived Virtual PC in registry (if provided).
    let vpcSession = null;
    if (registry && typeof registry.getSession === 'function') {
      const existing = registry.getSession(vpcId);
      if (existing) {
        if (existing.transcriptsPurgedAt != null || existing.status === 'purged') {
          fail(
            'MIGRATION_TARGET_PURGED',
            `Cannot migrate legacy QA threads into purged Virtual PC session: ${vpcId}`,
            409,
          );
        }
        if (existing.status === 'active') {
          fail(
            'MIGRATION_TARGET_ACTIVE',
            `Cannot migrate legacy QA threads into active Virtual PC session: ${vpcId}`,
            409,
          );
        }
      } else {
        registry.createSession({
          vpcId,
          label: `Legacy QA Archive (${vpcId})`,
          agentProfileId: 'legacy-qa-archive',
          computeAccount: 'legacy:archived',
          resourceHost: OWNER_HOST_ID,
          ontologySink: OWNER_HOST_ID,
          lease: {
            allowTools: [],
            allowPaths: [],
            allowBoardIds: [],
          },
        });
      }
      vpcSession = registry.archiveSession(vpcId, { reason: 'legacy_qa_migrated' });
      if (vpcSession?.transcriptsPurgedAt != null || vpcSession?.status === 'purged') {
        fail('MIGRATION_TARGET_PURGED', `Target VPC session ${vpcId} was purged concurrently during migration`, 409);
      }
    }

    // 4. ONLY AFTER backup + copy + parity + registry succeed, delete migrated rows from ownerDb.
    const deletedCounts = deleteRowsFromDb(
      ownerDb,
      schema,
      matchedLocalIds,
      tableCounts,
      'MIGRATION_DELETE_FAILED',
      {
        expectedRowsByTable: rowsByTable,
        onCommitted: () => { ownerDeleteCommitted = true; },
      },
    );

    return {
      dryRun: false,
      migrated: true,
      vpcId,
      ownerDbPath: canonicalOwnerPath,
      vpcDbPath: canonicalVpcDbPath,
      matchedThreadCount: matchedThreads.length,
      matchedThreadIds: matchedClientThreadIds,
      matchedLocalConversationIds: matchedLocalIds,
      tableCounts,
      deletedCounts,
      totalRowsMigrated,
      backup,
      vpcSession,
    };
  } catch (err) {
    if (vpcRowsInserted && !ownerDeleteCommitted && vpcDb && schema) {
      try { compensateInsertedRows(vpcDb, ownerDb, schema, matchedLocalIds); } catch {}
    }
    throw err;
  } finally {
    try { vpcDb?.close(); } catch {}
    try { ownerDb.close(); } catch {}
  }
}

/**
 * Losslessly restores previously migrated threads (and all child rows) from `vpcDbPath`
 * back into `ownerDbPath`, verifying 100% row count & content parity before removing
 * the restored rows from `vpcDbPath`.
 */
export function rollbackVpcMigration({
  ownerDbPath,
  vpcDbPath,
  threadIds,
} = {}) {
  assertPatchedSqliteRuntime();
  if (!Array.isArray(threadIds) || threadIds.length === 0) {
    fail('INVALID_ROLLBACK_SCOPE', 'threadIds must be a non-empty array of thread identifiers');
  }
  const requestedIds = [...new Set(threadIds.map((id) => {
    if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
      fail('INVALID_ROLLBACK_SCOPE', 'Each threadId must be a non-empty string');
    }
    return id;
  }))];

  const canonicalOwnerPath = assertExistingPrivateSqlitePath(ownerDbPath, 'ownerDbPath');
  const canonicalVpcDbPath = assertExistingPrivateSqlitePath(vpcDbPath, 'vpcDbPath');
  if (canonicalOwnerPath === canonicalVpcDbPath) {
    fail('INVALID_STORE_SCOPE', 'ownerDbPath and vpcDbPath must be distinct files');
  }

  let ownerDb = null;
  let vpcDb = null;
  let vpcSchema = null;
  let localIds = [];
  let ownerRowsInserted = false;
  let vpcDeleteCommitted = false;
  try {
    ownerDb = new DatabaseSync(canonicalOwnerPath);
    vpcDb = new DatabaseSync(canonicalVpcDbPath);
    ownerDb.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    vpcDb.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if (ownerDb.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      fail('STORE_CORRUPT', 'Owner chat database failed quick_check before rollback', 500);
    }
    if (vpcDb.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      fail('STORE_CORRUPT', 'VPC chat database failed quick_check before rollback', 500);
    }

    vpcSchema = inspectChatSchema(vpcDb);
    vpcDb.exec('BEGIN');
    let foundThreads;
    let clientThreadIds;
    let rowsByTable;
    let tableCounts;
    try {
      const idPlaceholders = requestedIds.map(() => '?').join(',');
      foundThreads = vpcDb
        .prepare(`SELECT * FROM "threads" WHERE client_thread_id IN (${idPlaceholders}) OR local_conversation_id IN (${idPlaceholders}) ORDER BY created_at ASC, client_thread_id ASC`)
        .all(...requestedIds, ...requestedIds);

      // Ensure every requested threadId matched a thread in vpcDb.
      const matchedKeys = new Set();
      for (const row of foundThreads) {
        matchedKeys.add(row.client_thread_id);
        matchedKeys.add(row.local_conversation_id);
      }
      const missing = requestedIds.filter((id) => !matchedKeys.has(id));
      if (missing.length > 0) {
        fail('THREAD_NOT_FOUND_IN_VPC', `Thread(s) not found in VPC DB: ${missing.join(', ')}`, 404);
      }

      // Guard against cross-column ambiguity (e.g. row P.client_thread_id === row Q.local_conversation_id):
      // reject any requested ID that matches >1 distinct thread unless all matched threads are explicitly
      // named by client_thread_id (preserving full matchedThreadIds rollback).
      const requestedIdSet = new Set(requestedIds);
      for (const reqId of requestedIds) {
        const matchedRows = foundThreads.filter(
          (row) => row.client_thread_id === reqId || row.local_conversation_id === reqId,
        );
        if (matchedRows.length > 1 && !matchedRows.every((row) => requestedIdSet.has(row.client_thread_id))) {
          fail(
            'INVALID_ROLLBACK_SCOPE',
            `Ambiguous rollback threadId matches multiple threads across client_thread_id and local_conversation_id: ${reqId}`,
            400,
          );
        }
      }

      localIds = foundThreads.map((row) => row.local_conversation_id);
      clientThreadIds = foundThreads.map((row) => row.client_thread_id);
      ({ rowsByTable, counts: tableCounts } = readRowsForConversations(vpcDb, vpcSchema, localIds));
      vpcDb.exec('COMMIT');
    } catch (err) {
      try { vpcDb.exec('ROLLBACK'); } catch {}
      throw err;
    }

    // Refuse if ownerDb already contains any of these conversations.
    const localPlaceholders = localIds.map(() => '?').join(',');
    const clientPlaceholders = clientThreadIds.map(() => '?').join(',');
    const ownerConflict = ownerDb
      .prepare(`SELECT client_thread_id FROM "threads" WHERE local_conversation_id IN (${localPlaceholders}) OR client_thread_id IN (${clientPlaceholders}) LIMIT 1`)
      .get(...localIds, ...clientThreadIds);
    if (ownerConflict) {
      fail('ROLLBACK_CONFLICT', `Owner DB already contains thread: ${ownerConflict.client_thread_id}`, 409);
    }

    const totalRowsRestored = Object.values(tableCounts).reduce((sum, n) => sum + n, 0);

    // Ensure ownerDb has any optional table (e.g. room_account_segments) that has rows to restore.
    ensureTargetSchema(ownerDb, vpcSchema);

    // 1. Insert all rows back into ownerDb in parent-first order.
    insertRowsIntoDb(ownerDb, vpcSchema, rowsByTable);
    ownerRowsInserted = true;

    // 2. Verify 100% row count, content, FK, and integrity parity in ownerDb!
    verifyDbParity(ownerDb, vpcSchema, localIds, rowsByTable, 'ROLLBACK_PARITY_FAILED');
    try { ownerDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); } catch {}

    // 3. ONLY AFTER parity verification in ownerDb succeeds, remove restored rows from vpcDb.
    const deletedFromVpc = deleteRowsFromDb(
      vpcDb,
      vpcSchema,
      localIds,
      tableCounts,
      'ROLLBACK_CLEANUP_FAILED',
      {
        expectedRowsByTable: rowsByTable,
        onCommitted: () => { vpcDeleteCommitted = true; },
      },
    );

    return {
      rolledBack: true,
      ownerDbPath: canonicalOwnerPath,
      vpcDbPath: canonicalVpcDbPath,
      restoredThreadCount: foundThreads.length,
      restoredThreadIds: clientThreadIds,
      restoredLocalConversationIds: localIds,
      tableCounts,
      deletedFromVpc,
      totalRowsRestored,
    };
  } catch (err) {
    if (ownerRowsInserted && !vpcDeleteCommitted && ownerDb && vpcDb && vpcSchema) {
      try { compensateInsertedRows(ownerDb, vpcDb, vpcSchema, localIds); } catch {}
    }
    throw err;
  } finally {
    try { vpcDb?.close(); } catch {}
    try { ownerDb?.close(); } catch {}
  }
}
