#!/usr/bin/env node
/**
 * Read-only aggregate Korean linguistic analyzer for external conversation corpora.
 *
 * Privacy contract:
 *   - Refuses any --input directory located inside the git repository.
 *   - Streams JSONL records strictly read-only.
 *   - Outputs ONLY aggregate numeric counts, percentiles, and fixed linguistic bucket keys.
 *   - Never prints verbatim user text, quotes, filenames, paths, emails, or personal identifiers.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

export const TRACKED_KOREAN_PARTICLES = Object.freeze([
  '에서는', '으로는', '에서도', '으로도',
  '에서', '으로', '이랑', '부터', '까지', '한테', '에게', '처럼', '보다',
  '의', '은', '는', '이', '가', '을', '를', '로', '와', '과', '랑', '도', '만',
]);

// Longest-first order for suffix detection so multi-char particles match before 1-char suffixes.
const PARTICLE_DETECT_LIST = [...TRACKED_KOREAN_PARTICLES].sort((a, b) => b.length - a.length);
const PARTICLE_DETECT_RE = new RegExp(`(${PARTICLE_DETECT_LIST.join('|')})$`);

export const TRACKED_REFERENTIAL_CUES = Object.freeze([
  '그거', '저거', '거기', '아까', '방금', '그 서버', '그 파일',
  '그것', '저것', '그쪽', '이거', '여기', '해당',
]);

const REFERENTIAL_PATTERNS = TRACKED_REFERENTIAL_CUES.map((cue) => {
  const escaped = cue.replace(/\s+/g, '\\s*');
  return {
    cue,
    re: new RegExp(`(?:^|[\\s,(\\[{"'])${escaped}(?=$|[\\s,.?!?)\\]}"'은는이가을를의에로도만와과랑])`),
  };
});

const COMMON_TECH_PREFIX_RE = /^(?:api|db|ui|ux|mcp|cli|ssh|sql|url|css|html|json|yaml|git|gpu|cpu|qa|ci|cd|pr|http|https|postgres|postgresql|redis|docker|node|npm|firefox|egdesk|eg-desk)$/i;
const MIXED_ASCII_HANGUL_RE = /^(?:[A-Za-z][A-Za-z0-9._-]{1,}[가-힣]+|[가-힣]+[A-Za-z][A-Za-z0-9._-]{1,}[가-힣]*)$/;
const ASCII_WITH_PARTICLE_RE = new RegExp(`^([A-Za-z][A-Za-z0-9._-]{1,})(${PARTICLE_DETECT_LIST.join('|')})$`);
const HYPHEN_SPACE_COMPOUND_RE = /[A-Za-z]{2,}(?:[-_][A-Za-z0-9]{2,})+/;

export function findRepoRoot(startDir = SCRIPT_DIR) {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(SCRIPT_DIR, '..', '..', '..');
    cur = parent;
  }
}

function safeRealpath(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent && parent !== resolved) {
      try {
        return path.join(fs.realpathSync(parent), path.basename(resolved));
      } catch {
        return resolved;
      }
    }
    return resolved;
  }
}

export function isInsideRepoPath(inputPath, repoRoot = findRepoRoot()) {
  if (!inputPath || typeof inputPath !== 'string') return true;
  const realInput = safeRealpath(inputPath);
  const realRoot = safeRealpath(repoRoot);
  if (realInput === realRoot) return true;
  const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  return realInput.startsWith(prefix);
}

function percentile(sortedNumbers, p) {
  if (!sortedNumbers.length) return 0;
  const idx = Math.min(sortedNumbers.length - 1, Math.max(0, Math.ceil((p / 100) * sortedNumbers.length) - 1));
  return sortedNumbers[idx];
}

function hasSafeStem(stem) {
  if (!stem) return false;
  const hangulCount = (stem.match(/[가-힣]/g) || []).length;
  if (hangulCount >= 2) return true;
  const asciiAlnumCount = (stem.match(/[A-Za-z0-9]/g) || []).length;
  if (asciiAlnumCount >= 2 && /^[A-Za-z0-9가-힣._-]+$/.test(stem)) return true;
  return false;
}

export function createCorpusStatsAccumulator() {
  const particleCounts = Object.fromEntries(TRACKED_KOREAN_PARTICLES.map((p) => [p, 0]));
  const particleTurnHits = Object.fromEntries(TRACKED_KOREAN_PARTICLES.map((p) => [p, 0]));
  const referentialCounts = Object.fromEntries(TRACKED_REFERENTIAL_CUES.map((c) => [c, 0]));
  return {
    filesAnalyzed: 0,
    totalTurns: 0,
    hangulTurns: 0,
    mixedHangulAsciiTurns: 0,
    mixedHangulAsciiTokenCount: 0,
    asciiWithParticleTurns: 0,
    asciiWithParticleTokenCount: 0,
    techTermWithParticleTurns: 0,
    hyphenCompoundTurns: 0,
    anyReferentialTurns: 0,
    multiClauseTurns: 0,
    questionTurns: 0,
    lengths: [],
    lengthBuckets: {
      short_1_20: 0,
      medium_21_80: 0,
      long_81_200: 0,
      very_long_201_plus: 0,
    },
    particleCounts,
    particleTurnHits,
    referentialCounts,
  };
}

export function ingestUserTurnText(acc, rawText) {
  const text = String(rawText ?? '').normalize('NFKC').trim();
  if (!text) return;
  acc.totalTurns += 1;
  const len = text.length;
  acc.lengths.push(len);

  if (len <= 20) acc.lengthBuckets.short_1_20 += 1;
  else if (len <= 80) acc.lengthBuckets.medium_21_80 += 1;
  else if (len <= 200) acc.lengthBuckets.long_81_200 += 1;
  else acc.lengthBuckets.very_long_201_plus += 1;

  if (/[가-힣]/.test(text)) acc.hangulTurns += 1;
  if (/[?？]|(?:뭐야|뭔가|어디|언제|어떻게|맞아|있어|인가요|인지)\s*$/.test(text)) {
    acc.questionTurns += 1;
  }
  if (HYPHEN_SPACE_COMPOUND_RE.test(text)) acc.hyphenCompoundTurns += 1;

  const tokens = text.split(/[\s,/?!()[\]{}:;"'`~]+/).filter(Boolean);
  let turnHasMixed = false;
  let turnHasAsciiParticle = false;
  let turnHasTechParticle = false;
  let turnParticleTokens = 0;
  const seenParticlesInTurn = new Set();

  for (const tok of tokens) {
    if (MIXED_ASCII_HANGUL_RE.test(tok)) {
      turnHasMixed = true;
      acc.mixedHangulAsciiTokenCount += 1;
    }

    const asciiParticle = tok.match(ASCII_WITH_PARTICLE_RE);
    if (asciiParticle) {
      turnHasAsciiParticle = true;
      acc.asciiWithParticleTokenCount += 1;
      if (COMMON_TECH_PREFIX_RE.test(asciiParticle[1])) {
        turnHasTechParticle = true;
      }
    }

    const pMatch = tok.match(PARTICLE_DETECT_RE);
    if (pMatch) {
      const particle = pMatch[1];
      const stem = tok.slice(0, tok.length - particle.length);
      if (hasSafeStem(stem)) {
        acc.particleCounts[particle] += 1;
        seenParticlesInTurn.add(particle);
        turnParticleTokens += 1;
      }
    }
  }

  for (const p of seenParticlesInTurn) {
    acc.particleTurnHits[p] += 1;
  }
  if (turnHasMixed) acc.mixedHangulAsciiTurns += 1;
  if (turnHasAsciiParticle) acc.asciiWithParticleTurns += 1;
  if (turnHasTechParticle) acc.techTermWithParticleTurns += 1;

  let turnHasRef = false;
  for (const { cue, re } of REFERENTIAL_PATTERNS) {
    if (re.test(text)) {
      acc.referentialCounts[cue] += 1;
      turnHasRef = true;
    }
  }
  if (turnHasRef) acc.anyReferentialTurns += 1;

  // Multi-clause heuristic: >= 25 chars and (>= 2 particle-attached tokens or comparison/conjunction markers).
  if (len >= 25 && (turnParticleTokens >= 2 || /(?:중에서|비교|그리고|아니면|대신|말고|때문|인데|는데)/.test(text))) {
    acc.multiClauseTurns += 1;
  }
}

export function finalizeCorpusStats(acc) {
  const sorted = [...acc.lengths].sort((a, b) => a - b);
  const total = acc.totalTurns;
  const sum = sorted.reduce((s, n) => s + n, 0);
  const pct = (n) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

  const sortedParticles = Object.entries(acc.particleCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const sortedRefs = Object.entries(acc.referentialCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  return {
    filesAnalyzed: acc.filesAnalyzed,
    totalTurns: total,
    hangulTurns: acc.hangulTurns,
    hangulTurnPct: pct(acc.hangulTurns),
    turnLength: {
      min: sorted[0] || 0,
      median: percentile(sorted, 50),
      mean: total > 0 ? Math.round((sum / total) * 10) / 10 : 0,
      p75: percentile(sorted, 75),
      p90: percentile(sorted, 90),
      p95: percentile(sorted, 95),
      max: sorted[sorted.length - 1] || 0,
      buckets: { ...acc.lengthBuckets },
    },
    mixedHangulAscii: {
      turns: acc.mixedHangulAsciiTurns,
      turnPct: pct(acc.mixedHangulAsciiTurns),
      tokenCount: acc.mixedHangulAsciiTokenCount,
      asciiWithParticleTurns: acc.asciiWithParticleTurns,
      asciiWithParticleTurnPct: pct(acc.asciiWithParticleTurns),
      asciiWithParticleTokenCount: acc.asciiWithParticleTokenCount,
      techTermWithParticleTurns: acc.techTermWithParticleTurns,
      techTermWithParticleTurnPct: pct(acc.techTermWithParticleTurns),
      hyphenCompoundTurns: acc.hyphenCompoundTurns,
    },
    multiClause: {
      turns: acc.multiClauseTurns,
      turnPct: pct(acc.multiClauseTurns),
      questionTurns: acc.questionTurns,
      questionTurnPct: pct(acc.questionTurns),
    },
    referentialPronouns: {
      turnsWithAnyCue: acc.anyReferentialTurns,
      turnPct: pct(acc.anyReferentialTurns),
      byCue: Object.fromEntries(sortedRefs),
    },
    koreanParticles: {
      totalTokenMatches: sortedParticles.reduce((s, [, c]) => s + c, 0),
      byParticleTokenCount: Object.fromEntries(sortedParticles),
      byParticleTurnCount: Object.fromEntries(
        sortedParticles.map(([p]) => [p, acc.particleTurnHits[p]]),
      ),
    },
  };
}

function collectJsonlFiles(inputDir) {
  const examplesSubdir = path.join(inputDir, 'examples');
  const targetDir = fs.existsSync(examplesSubdir) && fs.statSync(examplesSubdir).isDirectory()
    ? examplesSubdir
    : inputDir;
  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  return entries
    .filter((ent) => ent.isFile() && ent.name.endsWith('.jsonl'))
    .map((ent) => path.join(targetDir, ent.name))
    .sort();
}

function extractUserTextFromRecord(record) {
  if (!record || typeof record !== 'object') return '';
  if (typeof record.user?.text === 'string') return record.user.text;
  if (typeof record.text === 'string') return record.text;
  if (typeof record.query === 'string') return record.query;
  return '';
}

export async function analyzeCorpusDirectory(inputDir, options = {}) {
  const repoRoot = options.repoRoot || findRepoRoot();
  if (!inputDir || typeof inputDir !== 'string') {
    throw new Error('Missing required --input <dir> argument.');
  }
  if (isInsideRepoPath(inputDir, repoRoot)) {
    const err = new Error('Refusing in-repo --input path; corpus analysis requires an external directory.');
    err.code = 'IN_REPO_INPUT_FORBIDDEN';
    throw err;
  }
  const resolved = path.resolve(inputDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    const err = new Error('Input directory does not exist or is not a directory.');
    err.code = 'INPUT_NOT_FOUND';
    throw err;
  }

  const files = collectJsonlFiles(resolved);
  const acc = createCorpusStatsAccumulator();
  for (const filePath of files) {
    acc.filesAnalyzed += 1;
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const userText = extractUserTextFromRecord(parsed);
      if (userText) ingestUserTurnText(acc, userText);
    }
  }
  return finalizeCorpusStats(acc);
}

function parseArgs(argv) {
  let inputDir = '';
  let jsonOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      inputDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--input=')) {
      inputDir = arg.slice('--input='.length);
    } else if (arg === '--json') {
      jsonOnly = true;
    }
  }
  return { inputDir, jsonOnly };
}

export async function runCli(argv = process.argv.slice(2)) {
  const { inputDir } = parseArgs(argv);
  if (!inputDir) {
    process.stderr.write('Usage: node audit-ontology-korean-corpus.mjs --input <external-dir>\n');
    return 2;
  }
  try {
    const summary = await analyzeCorpusDirectory(inputDir);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return err.code === 'IN_REPO_INPUT_FORBIDDEN' ? 2 : 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
