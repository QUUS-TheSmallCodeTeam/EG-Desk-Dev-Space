// Conflict-safe Korean & bilingual Ontology recall query matcher (Phase O3-O5).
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
  '어때', '어떻게', '돼', '됐어', '되어', '있어', '없어', '인가요', '인가', '인지',
  '거', '것', '건', '좀',
])
const KO_EXTENDED_ANAPHORA_RE = /(?:^|[\s,([{'"`])(?:그\s*서버|그\s*파일|그\s*프로젝트|그\s*환경|그\s*주제|그거|그것|저거|저것|이거|이것|거기|여기|그쪽|그분|아까|방금|해당)(?=$|[\s,.?!)\]}'"`은는이가을를의에로도만와과랑])/
const SHORT_ASCII_STOPWORDS = new Set(['is', 'in', 'on', 'to', 'of', 'or', 'by', 'at', 'an', 'as', 'it', 'no', 'if', 'do', 'go', 'so', 'up', 'we', 'he', 'me', 'my', 'us', 'be', 'am'])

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
  const dotMatch = token.match(/^(.+?)(\.+)$/)
  const core = dotMatch ? dotMatch[1] : token
  const trailingDots = dotMatch ? dotMatch[2] : ''
  const match = core.match(KO_RECALL_PARTICLE_RE)
  if (!match) return token
  const stem = core.slice(0, core.length - match[0].length)
  if (!hasSafeKoreanParticleStem(stem)) return token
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

function buildRecallContentQuery(queryText, { expandMixed = true } = {}) {
  const rawParts = String(queryText ?? '').normalize('NFKC').trim().split(/[\s,/?!()[\]{}:;"']+/).filter(Boolean)
  const kept = []
  const extras = []
  const seenKey = new Set()
  for (const part of rawParts) {
    const key = compactRecallKey(part)
    if (!key) continue
    if (KO_STANDALONE_PARTICLES.has(key) || KO_DISCOURSE_FILLERS.has(key)) continue
    kept.push(part)
    seenKey.add(key)
    if (expandMixed) {
      for (const seg of splitMixedScriptSegments(part)) {
        const sk = compactRecallKey(seg)
        if (sk.length >= 2 && !KO_STANDALONE_PARTICLES.has(sk) && !KO_DISCOURSE_FILLERS.has(sk) && !seenKey.has(sk)) {
          seenKey.add(sk)
          extras.push(seg)
        }
      }
    }
  }
  if (!kept.length) return ''
  return extras.length ? `${kept.join(' ')} ${extras.join(' ')}` : kept.join(' ')
}

function buildQueryTokenProfile(contentQuery) {
  const parts = String(contentQuery ?? '').normalize('NFKC').trim().split(/[\s,/?!()[\]{}:;"']+/).filter(Boolean)
  const tokenSet = new Set()
  const orderedTokens = []
  const baseKeys = []
  const push = k => {
    if (!k || k.length < 2 || KO_STANDALONE_PARTICLES.has(k) || KO_DISCOURSE_FILLERS.has(k) || SHORT_ASCII_STOPWORDS.has(k)) return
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
  if (/^[a-z0-9]{2}$/.test(attrTok)) {
    return new RegExp(`(?:^|[^a-z0-9])${attrTok}(?:$|[^a-z0-9])`, 'i').test(rawText)
  }
  if (/^[a-z0-9]+$/.test(attrTok)) {
    return new RegExp(`(?:^|[^a-z0-9])${attrTok}(?:$|[^a-z0-9])`, 'i').test(rawText) || normCompactText.includes(attrTok)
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
  const rawQuery = String(query ?? '').normalize('NFKC').trim()
  if (!rawQuery) return []
  const limit = Number.isFinite(options?.limit) ? Math.max(0, Math.floor(options.limit)) : 12
  if (limit === 0) return []

  const normQuery = normalizeKoreanParticleQuery(rawQuery)
  const contentQuery = buildRecallContentQuery(normQuery, { expandMixed: true })
  const rawNoFillers = buildRecallContentQuery(rawQuery, { expandMixed: false })
  const rawRecent = Array.isArray(options?.recentQueries) ? options.recentQueries : []
  const normRecent = rawRecent.map(q => buildRecallContentQuery(normalizeKoreanParticleQuery(q), { expandMixed: true }) || normalizeKoreanParticleQuery(q))
  const hasExtendedAnaphora = KO_EXTENDED_ANAPHORA_RE.test(rawQuery)
  if (!contentQuery && !(hasExtendedAnaphora && normRecent.length > 0)) return []

  const fetchLimit = Math.max(limit, 24)
  const primarySearchQuery = contentQuery || normQuery
  const normHits = conflictReadView.findRecall(candidates, primarySearchQuery, { ...options, limit: fetchLimit, recentQueries: normRecent })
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

  const queryProfile = buildQueryTokenProfile(contentQuery || normQuery)
  const primarySubjectIds = new Set()
  const primarySubjectCandidates = []
  for (const entry of merged) {
    if (candidateMatchesPrimaryQuery(entry.candidate, queryProfile)) {
      primarySubjectIds.add(entry.candidate.id)
      primarySubjectCandidates.push(entry.candidate)
    }
  }

  // Extended multi-turn referential pronoun resolution (이거/저거/방금/아까/그 파일 etc.) when no explicit subject matched.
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
  const anaphoraTokens = new Set(['그거', '그것', '저거', '저것', '이거', '이것', '거기', '여기', '그쪽', '그분', '해당'])
  const attributeTokens = queryProfile.orderedTokens.filter(tok => !subjectTerms.has(tok) && !anaphoraTokens.has(tok))

  const boostStep = Math.max(60, merged.length * 2 + 10)
  const filtered = []
  for (const entry of merged) {
    const c = entry.candidate
    const isPrimary = primarySubjectIds.has(c.id)
    const isLinked = linkedToPrimaryIds.has(c.id)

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

    filtered.push(entry)
  }

    return filtered
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, limit)
      .map(entry => entry.candidate)
  }
}
