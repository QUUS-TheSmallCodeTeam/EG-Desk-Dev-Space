import { isProhibitedRecord } from './egdesk-ontology-agent-scope.mjs'

// Conflict-safe Korean & bilingual Ontology recall query matcher (Phase O3-O6).
const KO_RECALL_PARTICLE_RE = /(?:에서는|으로는|에서도|으로도|에서|으로|이랑|부터|까지|한테|에게|처럼|보다|의|은|는|이|가|을|를|로|와|과|랑|도|만)$/
const KO_STANDALONE_PARTICLES = new Set([
  '에서는', '으로는', '에서도', '으로도',
  '에서', '으로', '이랑', '부터', '까지', '한테', '에게', '처럼', '보다',
  '의', '은', '는', '이', '가', '을', '를', '에', '로', '와', '과', '랑', '도', '만',
])
const KO_DISCOURSE_FILLERS = new Set([
  '아까', '방금', '얘기한', '얘기', '이야기한', '이야기', '말한', '말씀한',
  '중에서', '중에', '뭐였지', '뭐였어', '뭐였더라', '뭐였나요', '뭐지', '뭔지', '뭔가',
  '어디였지', '언제였지', '누구였지', '있었지', '있었어', '있나요', '있나',
  '맞지', '맞아', '맞나', '혹시', '그냥', '일단', '진짜', '정말', '다시',
  '알려줘', '알려주세요', '찾아줘', '보여줘', '확인해줘',
  '뭐야', '뭔가요', '무엇', '언제', '언제야', '어디', '어디야', '누구', '누구야',
  '어때', '어떻게', '왜', '돼', '됐어', '되어', '있어', '없어', '인가요', '인가', '인지',
  '거', '것', '건', '좀',
  '전에', '예전에', '이전에', '지난번', '저번에', '원래', '기억', '기억나', '기억해',
])
const KO_CORRECTION_NEGATION_FILLERS = new Set([
  '아니', '아니야', '아니라', '아닌데', '아니고', '아니잖아', '아님',
  '말고', '대신', '대신에',
  '그게', '그건', '그걸', '그것은', '이게', '이건', '이걸', '저게', '저건', '저걸',
  '바꿔', '바꿔줘', '바꿔요', '바꾸자', '바꿀게', '바꿔야', '바꾸어',
  '고쳐', '고쳐줘', '고쳐요', '고치자', '고칠게',
  '틀렸', '틀렸어', '틀렸네', '틀려', '틀린', '잘못', '잘못됐어', '잘못됐네',
  '하지', '하지마', '말아', '말아줘', '안할게', '안할래',
  '넘어가', '넘어가자', '넘어가줘', '나중에', '나중엔', '나중으로',
])
const KO_ACTIVE_COMMAND_FILLERS = new Set([
  '취소', '취소해', '취소해줘', '취소할게', '취소하자', '취소요', '취소야',
  '철회', '철회해', '철회해줘',
  '보류', '보류해', '보류해줘', '보류하자', '보류할게',
  '중단', '중단해', '중단해줘', '중단하자', '중단할게',
  '그만', '그만해', '그만하자', '그만둬', '멈춰', '멈춰줘',
  '수정', '수정해', '수정해줘', '수정하자', '수정할게',
  '변경', '변경해', '변경해줘', '변경하자', '변경할게',
  '스킵', '패스해', '미뤄', '미루자', '미룰게',
])
const KO_EXTENDED_ANAPHORA_RE = /(?:^|[\s,([{'"`])(?:그\s*서버|그\s*파일|그\s*프로젝트|그\s*환경|그\s*주제|그거|그것|그게|그건|그걸|저거|저것|저게|저건|저걸|이거|이것|이게|이건|이걸|거기|여기|그쪽|그분|아까|방금|전에|지난번|저번에|예전에|이전에|원래|해당)(?=$|[\s,.?!)\]}'"`은는이가을를의에로도만와과랑])/
const SHORT_ASCII_STOPWORDS = new Set(['is', 'in', 'on', 'to', 'of', 'or', 'by', 'at', 'an', 'as', 'it', 'no', 'if', 'do', 'go', 'so', 'up', 'we', 'he', 'me', 'my', 'us', 'be', 'am'])

// Phase O6 deterministic turn memory intent regexes (zero LLM calls, empirically calibrated on 977 real turns).
const INTENT_CORRECTION_RE = /(?:(?:^|[\s,([{'"`])아니(?:야|라|고|ㄴ데|는데|잖아|지)?(?=$|[\s,.?!)\]}'"`])|그(?:게|건|것은)\s*아니(?:라|고|야|ㄴ데|는데|잖아)|말고(?=$|[\s,.?!)\]}'"`는도요])|(?:^|[\s,([{'"`])대신(?:에)?(?=$|[\s,.?!)\]}'"`에로])|바꿔(?:줘|요|야|놓|서)?|바꾸(?:자|ㄹ게|ㄹ래|어)|바꿀(?:게|래)|고쳐(?:줘|요|야|서)?|고치(?:자|ㄹ게|ㄹ래)|고칠(?:게|래)|수정(?:해|하자|할게|할래|요청|좀)|변경(?:해|하자|할게|할래|요청|좀)|틀렸|틀려|잘못(?:됐|적|입력|기억|알|넣))/
const INTENT_PAST_CANCEL_QUERY_RE = /(?:취소|철회|중단|보류)(?:된|한|됐|되었던|했던|였)/
const INTENT_CANCELLATION_RE = /(?:취소(?!된|한|됐|되었던|했던|였)|철회(?!된|한|됐|였)|중단(?!된|한|됐|였)|하지\s*마|하지\s*말|안\s*할(?:게|래|거)|안할(?:게|래|거)|그만(?:해|하|두|둬|할)|멈춰(?:줘|요)?|없(?:던|었던)\s*일로)/
const INTENT_DEFERRAL_RE = /(?:보류(?!된|한|됐|였)|나중(?:에|엔|으로)?(?=$|[\s,.?!)\]}'"`])|(?:일단\s*)?넘어가(?:자|줘|고|요|죠)?|다음(?:에|번에|으로)\s*(?:하|보|진행|처리|미뤄|넘기)|미뤄|미루(?:자|ㄹ게)|미룰(?:게|래)|스킵|패스해)/
const INTENT_PAST_HISTORY_RE = /(?:(?:^|[\s,([{'"`])(?:예전|이전|저번|직전|그전|바뀌기\s*전|변경\s*전|전)에(?=$|[\s,.?!)\]}'"`는도부터까지])|지난\s*번|(?:^|[\s,([{'"`])(?:예전|이전|기존|과거|원래)(?=$|[\s,.?!)\]}'"`의은는이가을를에로도만])|히스토리|이력|(?:취소|철회|중단|보류|완료)(?:된|한|됐|되었던|했던))/
const INTENT_RECALL_CHECK_RE = /(?:기억|(?:^|[\s,([{'"`])(?:아까|방금)(?=$|[\s,.?!)\]}'"`가-힣])|(?:뭐였|뭔지|어디였|언제였|누구였|몇\s*번이었|몇이었)(?:지|어|더라|나요|나|죠)?|바뀐\s*거|변경된\s*거)/
const INTENT_FUTURE_RE = /(?:예정|계획|일정|내일|모레|다음\s*주|다음\s*달|앞으로|할\s*일|해야\s*할)/

const PAST_OR_INACTIVE_STATUSES = new Set([
  'cancelled', 'canceled', 'retracted', 'superseded', 'completed', 'done', 'archived', 'closed', 'dropped',
])
const CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'retracted', 'dropped'])
const ACTIVE_STATUSES = new Set(['active', 'planned', 'in_progress', 'open', 'current', 'pending', 'scheduled'])

/**
 * Pure, deterministic turn memory-intent detector (zero LLM calls).
 * Returns `{ isCorrection, isCancellation, isDeferral, isRecallCheck, preferredSlices }`,
 * where `preferredSlices` is an ordered array of `'present' | 'past' | 'future'`.
 */
export function detectTurnMemoryIntent(rawQuery) {
  const text = String(rawQuery ?? '').normalize('NFKC').trim()
  if (!text) {
    return {
      isCorrection: false,
      isCancellation: false,
      isDeferral: false,
      isRecallCheck: false,
      preferredSlices: ['present'],
    }
  }

  const isCorrection = INTENT_CORRECTION_RE.test(text)
  const isCancellation = INTENT_CANCELLATION_RE.test(text)
  const isDeferral = INTENT_DEFERRAL_RE.test(text)
  const isPastHistory = INTENT_PAST_HISTORY_RE.test(text)
  const isRecallCheck = isPastHistory || INTENT_RECALL_CHECK_RE.test(text)
  const hasFutureCue = INTENT_FUTURE_RE.test(text)

  const preferredSlices = []
  const pushSlice = slice => {
    if (!preferredSlices.includes(slice)) preferredSlices.push(slice)
  }

  if (isCorrection || isCancellation || isDeferral) {
    pushSlice('present')
    pushSlice('future')
    if (isPastHistory) pushSlice('past')
  } else if (isPastHistory) {
    pushSlice('past')
  } else if (isRecallCheck) {
    pushSlice('present')
    pushSlice('past')
  } else if (hasFutureCue) {
    pushSlice('future')
    pushSlice('present')
  } else {
    pushSlice('present')
  }

  return {
    isCorrection,
    isCancellation,
    isDeferral,
    isRecallCheck,
    preferredSlices,
  }
}

function classifyCandidateTemporalState(c) {
  const rawSlice = typeof c?.timeSlice === 'string' ? c.timeSlice.trim().toLowerCase() : ''
  const slice = rawSlice === 'future' ? 'planned' : rawSlice
  const status = typeof c?.status === 'string' ? c.status.trim().toLowerCase() : ''
  const isCancelled = CANCELLED_STATUSES.has(status)
  const isPastOrInactive = slice === 'past' || PAST_OR_INACTIVE_STATUSES.has(status)
  const isPlanned = !isPastOrInactive && (slice === 'planned' || status === 'planned' || status === 'scheduled')
  const isPresent = !isPastOrInactive && (slice === 'present' || ACTIVE_STATUSES.has(status))
  return { slice, status, isCancelled, isPastOrInactive, isPlanned, isPresent }
}

function compactRecallKey(raw) {
  return String(raw ?? '').normalize('NFKC').toLowerCase().replace(/[\s\-_·.,/?!()[\]{}:;"']+/g, '')
}

function hasSafeKoreanParticleStem(stem) {
  if (!stem) return false
  const hangulCount = (stem.match(/[가-힣]/g) || []).length
  if (hangulCount >= 2) return true
  const latinDigitCount = (stem.match(/[A-Za-z0-9]/g) || []).length
  if (latinDigitCount >= 2 && /^[A-Za-z0-9가-힣._-]+$/.test(stem)) return true
  return false
}

export function stripSafeKoreanParticle(token) {
  if (typeof token !== 'string' || !token) return ''
  const clean = token.normalize('NFKC')
  const dotMatch = clean.match(/^(.+?)(\.+)$/)
  const core = dotMatch ? dotMatch[1] : clean
  const trailingDots = dotMatch ? dotMatch[2] : ''
  const match = core.match(KO_RECALL_PARTICLE_RE)
  if (!match) return clean
  const stem = core.slice(0, core.length - match[0].length)
  if (!hasSafeKoreanParticleStem(stem)) return clean
  return `${stem}${trailingDots}`
}

function normalizeKoreanParticleQuery(raw) {
  const clean = String(raw ?? '').normalize('NFKC').trim()
  if (!clean) return ''
  return clean.replace(/[^\s,/?!()[\]{}:;"']+/g, token => stripSafeKoreanParticle(token))
}

function splitMixedScriptSegments(token) {
  const clean = String(token ?? '').normalize('NFKC').trim()
  if (!clean || !/[가-힣]/.test(clean) || !/[A-Za-z0-9]/.test(clean)) return []
  const segs = clean.match(/[A-Za-z0-9][A-Za-z0-9._-]*|[가-힣]+/g) || []
  if (segs.length < 2) return []
  const out = []
  for (const seg of segs) {
    const stripped = stripSafeKoreanParticle(seg)
    if (compactRecallKey(stripped).length >= 2) out.push(stripped)
  }
  return out
}

function isFillerKey(key, extraFillers) {
  if (!key) return true
  if (KO_STANDALONE_PARTICLES.has(key) || KO_DISCOURSE_FILLERS.has(key) || KO_CORRECTION_NEGATION_FILLERS.has(key)) return true
  if (extraFillers && extraFillers.has(key)) return true
  return false
}

function buildRecallContentQuery(queryText, { expandMixed = true, extraFillers = null } = {}) {
  const rawParts = String(queryText ?? '').normalize('NFKC').trim().split(/[\s,/?!()[\]{}:;"']+/).filter(Boolean)
  const kept = []
  const extras = []
  const seenKey = new Set()
  for (const part of rawParts) {
    const key = compactRecallKey(part)
    if (!key) continue
    if (isFillerKey(key, extraFillers)) continue
    kept.push(part)
    seenKey.add(key)
    if (expandMixed) {
      for (const seg of splitMixedScriptSegments(part)) {
        const sk = compactRecallKey(seg)
        if (sk.length >= 2 && !isFillerKey(sk, extraFillers) && !seenKey.has(sk)) {
          seenKey.add(sk)
          extras.push(seg)
        }
      }
    }
  }
  if (!kept.length) return ''
  return extras.length ? `${kept.join(' ')} ${extras.join(' ')}` : kept.join(' ')
}

function buildQueryTokenProfile(contentQuery, extraFillers = null) {
  const parts = String(contentQuery ?? '').normalize('NFKC').trim().split(/[\s,/?!()[\]{}:;"']+/).filter(Boolean)
  const tokenSet = new Set()
  const orderedTokens = []
  const baseKeys = []
  const push = k => {
    if (!k || k.length < 2 || isFillerKey(k, extraFillers) || SHORT_ASCII_STOPWORDS.has(k)) return
    if (!tokenSet.has(k)) {
      tokenSet.add(k)
      orderedTokens.push(k)
    }
  }
  for (const part of parts) {
    const key = compactRecallKey(part)
    if (key) baseKeys.push(key)
    push(key)
    if (/[-_·]/.test(part)) {
      for (const sub of part.split(/[-_·]+/)) push(compactRecallKey(sub))
    }
    for (const seg of splitMixedScriptSegments(part)) {
      push(compactRecallKey(seg))
    }
  }
  for (let i = 0; i + 1 < baseKeys.length; i++) {
    const bi = `${baseKeys[i]}${baseKeys[i + 1]}`
    if (bi.length >= 3) tokenSet.add(bi)
  }
  return { compact: compactRecallKey(contentQuery), tokenSet, orderedTokens }
}

function matchesCompactTermInQuery(termCompact, queryProfile) {
  if (!termCompact || termCompact.length < 2) return false
  if (queryProfile.tokenSet.has(termCompact)) return true
  if (/^[a-z0-9]+$/.test(termCompact)) {
    return false
  }
  return queryProfile.compact.includes(termCompact)
}

function candidateMatchesPrimaryQuery(c, queryProfile) {
  if (!c || typeof c !== 'object') return false
  const isFactCandidate = c.kind === 'timeline' && Array.isArray(c.links) && c.links.length > 0
  if (isFactCandidate) return false
  const titleCompact = compactRecallKey(c.title)
  if (matchesCompactTermInQuery(titleCompact, queryProfile)) return true
  if (Array.isArray(c.aliases)) {
    for (const a of c.aliases) {
      if (matchesCompactTermInQuery(compactRecallKey(a), queryProfile)) return true
    }
  }
  return false
}

function collectSubjectTermCompacts(primaryCandidates) {
  const terms = new Set()
  const ingest = raw => {
    const clean = String(raw ?? '').normalize('NFKC').trim()
    if (!clean) return
    const whole = compactRecallKey(clean)
    if (whole.length >= 2) terms.add(whole)
    for (const part of clean.split(/[\s\-_·,/?!()[\]{}:;"']+/).filter(Boolean)) {
      const pk = compactRecallKey(part)
      if (pk.length >= 2) terms.add(pk)
      for (const seg of splitMixedScriptSegments(part)) {
        const sk = compactRecallKey(seg)
        if (sk.length >= 2) terms.add(sk)
      }
    }
  }
  for (const c of primaryCandidates) {
    ingest(c.title)
    if (Array.isArray(c.aliases)) {
      for (const a of c.aliases) ingest(a)
    }
  }
  return terms
}

function candidateTextMatchesAttribute(rawText, normCompactText, attrTok) {
  if (!attrTok || attrTok.length < 2) return false
  const cleanRaw = String(rawText ?? '').normalize('NFKC')
  if (/^[a-z0-9]{2}$/.test(attrTok)) {
    return new RegExp(`(?:^|[^a-z0-9])${attrTok}(?:$|[^a-z0-9])`, 'i').test(cleanRaw)
  }
  if (/^[a-z0-9]+$/.test(attrTok)) {
    return new RegExp(`(?:^|[^a-z0-9])${attrTok}(?:$|[^a-z0-9])`, 'i').test(cleanRaw) || normCompactText.includes(attrTok)
  }
  return normCompactText.includes(attrTok)
}

function readCandidateFullText(c) {
  let text = `${c.title || ''} ${c.summary || ''}`
  if (typeof c.loadText === 'function') {
    try {
      const loaded = c.loadText()
      if (typeof loaded === 'string') text += ` ${loaded}`
    } catch {}
  }
  return text
}

export function createFindRecallCandidatesForQuery(conflictReadView) {
  return function findRecallCandidatesForQuery(candidates, query, options = {}) {
    if (!Array.isArray(candidates) || !candidates.length) return []
    const allowedCandidates = candidates.filter(c => c && typeof c === 'object' && !isProhibitedRecord(c))
    if (!allowedCandidates.length) return []
    candidates = allowedCandidates
    const rawQuery = String(query ?? '').normalize('NFKC').trim()
    if (!rawQuery) return []
    const limit = Number.isFinite(options?.limit) ? Math.max(0, Math.floor(options.limit)) : 12
    if (limit === 0) return []

    const intent = detectTurnMemoryIntent(rawQuery)
    const isActiveMutationIntent = intent.isCorrection || intent.isCancellation || intent.isDeferral
    const isPastHistoryPriority = !isActiveMutationIntent && intent.preferredSlices[0] === 'past'
    const isPastCancelQuery = INTENT_PAST_CANCEL_QUERY_RE.test(rawQuery)
    const extraFillers = isActiveMutationIntent ? KO_ACTIVE_COMMAND_FILLERS : null

    const normQuery = normalizeKoreanParticleQuery(rawQuery)
    const contentQuery = buildRecallContentQuery(normQuery, { expandMixed: true, extraFillers })
    const rawNoFillers = buildRecallContentQuery(rawQuery, { expandMixed: false, extraFillers })
    const rawRecent = Array.isArray(options?.recentQueries) ? options.recentQueries : []
    const normRecent = rawRecent.map(q => buildRecallContentQuery(normalizeKoreanParticleQuery(q), { expandMixed: true }) || normalizeKoreanParticleQuery(q))
    const hasExtendedAnaphora = KO_EXTENDED_ANAPHORA_RE.test(rawQuery)
    if (!contentQuery && !(hasExtendedAnaphora && normRecent.length > 0)) return []

    const fetchLimit = Math.max(limit, 24)
    const primarySearchQuery = contentQuery || (hasExtendedAnaphora ? '' : normQuery)
    const normHits = primarySearchQuery
      ? conflictReadView.findRecall(candidates, primarySearchQuery, { ...options, limit: fetchLimit, recentQueries: normRecent })
      : []
    const rawHits = rawNoFillers && rawNoFillers !== primarySearchQuery
      ? conflictReadView.findRecall(candidates, rawNoFillers, { ...options, limit: fetchLimit })
      : []

    const merged = []
    const rankMap = new Map()
    const addRanked = (list, bonus) => {
      for (let i = 0; i < list.length; i++) {
        const c = list[i]
        if (!c || typeof c.id !== 'string') continue
        const score = (list.length - i) * 2 + bonus
        const existing = rankMap.get(c.id)
        if (!existing) {
          const entry = { candidate: c, score, order: merged.length }
          rankMap.set(c.id, entry)
          merged.push(entry)
        } else if (score > existing.score) {
          existing.score = score
        }
      }
    }
    addRanked(normHits, 3)
    addRanked(rawHits, 0)

    const queryProfile = buildQueryTokenProfile(contentQuery || primarySearchQuery, extraFillers)
    const primarySubjectIds = new Set()
    const primarySubjectCandidates = []
    for (const entry of merged) {
      if (candidateMatchesPrimaryQuery(entry.candidate, queryProfile)) {
        primarySubjectIds.add(entry.candidate.id)
        primarySubjectCandidates.push(entry.candidate)
      }
    }

    // Extended multi-turn referential pronoun resolution (이거/저거/그게/그건/방금/아까/전에/그 파일 etc.) when no explicit subject matched.
    if (primarySubjectIds.size === 0 && hasExtendedAnaphora && normRecent.length > 0) {
      for (let r = normRecent.length - 1; r >= 0 && primarySubjectIds.size === 0; r--) {
        const prevQ = normRecent[r]
        if (!prevQ) continue
        const prevProfile = buildQueryTokenProfile(prevQ)
        const prevHits = conflictReadView.findRecall(candidates, prevQ, { ...options, limit: fetchLimit, recentQueries: [] })
        const resolvedPrimaries = prevHits.filter(c => candidateMatchesPrimaryQuery(c, prevProfile))
        if (resolvedPrimaries.length > 0) {
          addRanked(prevHits, 1)
          for (const pc of resolvedPrimaries) {
            primarySubjectIds.add(pc.id)
            primarySubjectCandidates.push(pc)
          }
        }
      }
    }

    if (!merged.length) return []

    const linkedToPrimaryIds = new Set()
    if (primarySubjectIds.size > 0) {
      const matchedBranches = new Set()
      const linkedTargets = new Set()
      for (const c of primarySubjectCandidates) {
        if (typeof c.branchId === 'string' && c.branchId) matchedBranches.add(c.branchId)
        for (const l of Array.isArray(c.links) ? c.links : []) {
          if (typeof l?.to === 'string') linkedTargets.add(l.to)
        }
      }
      for (const entry of merged) {
        const c = entry.candidate
        if (primarySubjectIds.has(c.id)) continue
        const pointsToPrimary = Array.isArray(c.links) && c.links.some(l => primarySubjectIds.has(l?.to))
        const pointedFromPrimary = linkedTargets.has(c.id)
        const sameBranch = typeof c.branchId === 'string' && matchedBranches.has(c.branchId)
        if (pointsToPrimary || pointedFromPrimary || sameBranch) linkedToPrimaryIds.add(c.id)
      }
    }

    const subjectTerms = collectSubjectTermCompacts(primarySubjectCandidates)
    const anaphoraTokens = new Set([
      '그거', '그것', '그게', '그건', '그걸',
      '저거', '저것', '저게', '저건', '저걸',
      '이거', '이것', '이게', '이건', '이걸',
      '거기', '여기', '그쪽', '그분', '해당',
    ])
    const attributeTokens = queryProfile.orderedTokens.filter(tok => !subjectTerms.has(tok) && !anaphoraTokens.has(tok))

    const boostStep = Math.max(60, merged.length * 2 + 10)
    const filtered = []
    for (const entry of merged) {
      const c = entry.candidate
      const isPrimary = primarySubjectIds.has(c.id)
      const isLinked = linkedToPrimaryIds.has(c.id)
      const isFactOrTimeline = c.kind === 'timeline' || (typeof c.timeSlice === 'string' && c.timeSlice !== 'unknown') || Boolean(c.status)

      // When explicit subject(s) matched, drop cross-subject noise facts belonging solely to unmatched subjects.
      if (primarySubjectIds.size > 0 && !isPrimary && !isLinked) {
        const isForeignFact = c.kind === 'timeline' && Array.isArray(c.links) && c.links.length > 0
        if (isForeignFact) continue
      }

      if (attributeTokens.length > 0 && (isPrimary || isLinked || primarySubjectIds.size === 0)) {
        const fullText = readCandidateFullText(c)
        const normCompactText = compactRecallKey(normalizeKoreanParticleQuery(fullText))
        let attrHits = 0
        for (const tok of attributeTokens) {
          if (candidateTextMatchesAttribute(fullText, normCompactText, tok)) attrHits++
        }
        if (isPrimary) {
          entry.score += boostStep + attrHits * 4
        } else if (isLinked) {
          entry.score += attrHits > 0
            ? boostStep + attrHits * boostStep
            : Math.floor(boostStep * 0.35)
        } else if (attrHits > 0) {
          entry.score += attrHits * 20
        }
      } else if (primarySubjectIds.size > 0) {
        if (isPrimary) entry.score += boostStep
        else if (isLinked) entry.score += Math.floor(boostStep * 0.35)
      }

      // Phase O6: intent-aware temporal slice boost for corrections/cancellations vs past/history checks.
      if (isFactOrTimeline && !isPrimary) {
        const temporal = classifyCandidateTemporalState(c)
        if (isActiveMutationIntent) {
          if (temporal.isPresent || temporal.isPlanned) {
            entry.score += Math.floor(boostStep * 0.7)
          } else if (temporal.isPastOrInactive) {
            entry.score -= Math.floor(boostStep * 0.45)
          }
        } else if (isPastHistoryPriority) {
          if (temporal.isPastOrInactive) {
            entry.score += Math.floor(boostStep * 0.85)
            if (isPastCancelQuery && temporal.isCancelled) {
              entry.score += Math.floor(boostStep * 0.5)
            }
          } else if (temporal.isPresent || temporal.isPlanned) {
            entry.score -= Math.floor(boostStep * 0.25)
          }
        }
      }

      filtered.push(entry)
    }

    return filtered
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, limit)
      .map(entry => entry.candidate)
  }
}
