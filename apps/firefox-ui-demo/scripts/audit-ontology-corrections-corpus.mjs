#!/usr/bin/env node
/**
 * Read-only aggregate Korean correction, cancellation/deferral, memory-recall,
 * and colloquial contraction analyzer for external conversation corpora.
 *
 * Privacy contract:
 *   - Refuses any --input directory located inside the git repository.
 *   - Streams JSONL records strictly read-only.
 *   - Outputs ONLY aggregate numeric counts, percentages, and fixed linguistic bucket keys.
 *   - Never prints verbatim user text, quotes, filenames, paths, emails, or personal identifiers.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

export const CORRECTION_CUES = Object.freeze([
  { key: '아니', re: /(?:^|[\s,(\[{"'])아니(?:$|[\s,.?!)\]}"'야라는데고면지])/ },
  { key: '말고', re: /말고(?=$|[\s,.?!)\]}"'는도요])/ },
  { key: '대신', re: /(?:^|[\s,(\[{"'])대신(?:에)?(?=$|[\s,.?!)\]}"'에로])/ },
  { key: '바꿔', re: /바꿔|바꾸|바뀌|바뀐/ },
  { key: '고쳐', re: /고쳐|고치|고쳤/ },
  { key: '틀렸', re: /틀렸|틀린|틀려|잘못/ },
  { key: '그게 아니라', re: /그(?:게|건|것은)\s*아니(?:라|고|야|ㄴ데|는데|잖아)/ },
  { key: '수정', re: /(?:^|[\s,(\[{"'])수정(?:해|하|했|할|되|됐|된|이|을|를|은|는)?(?=$|[\s,.?!)\]}"'가-힣])/ },
  { key: '변경', re: /(?:^|[\s,(\[{"'])변경(?:해|하|했|할|되|됐|된|이|을|를|은|는)?(?=$|[\s,.?!)\]}"'가-힣])/ },
]);

export const CANCELLATION_DEFERRAL_CUES = Object.freeze([
  { key: '취소', kind: 'cancellation', re: /취소/ },
  { key: '보류', kind: 'deferral', re: /보류/ },
  { key: '나중에', kind: 'deferral', re: /나중(?:에|엔|으로)?(?=$|[\s,.?!)\]}"'])/ },
  { key: '일단 넘어가', kind: 'deferral', re: /(?:일단\s*)?넘어가(?:자|줘|고|요|죠|면|도)?|스킵|패스해/ },
  { key: '하지 마', kind: 'cancellation', re: /하지\s*마|하지\s*말|안\s*할(?:게|래|거)|안할(?:게|래|거)/ },
  { key: '중단', kind: 'cancellation', re: /중단|그만(?:해|하|두|둬|할)|멈춰(?:줘|요)?|철회/ },
  { key: '다음에', kind: 'deferral', re: /다음(?:에|번에|으로)\s*(?:하|보|진행|처리|미뤄|넘기)|미뤄/ },
]);

export const MEMORY_RECALL_CUES = Object.freeze([
  { key: '기억', kind: 'recall', re: /기억/ },
  { key: '아까', kind: 'recall', re: /(?:^|[\s,(\[{"'])아까(?=$|[\s,.?!)\]}"'가-힣])/ },
  { key: '방금', kind: 'recall', re: /(?:^|[\s,(\[{"'])방금(?=$|[\s,.?!)\]}"'가-힣])/ },
  { key: '전에', kind: 'past', re: /(?:^|[\s,(\[{"'])(?:예전|이전|저번|직전|그전|바뀌기\s*전|변경\s*전|원래|전)에?(?=$|[\s,.?!)\]}"'는도부터까지])/ },
  { key: '지난번', kind: 'past', re: /지난\s*번|저번\s*에|예전\s*에|이전\s*에/ },
  { key: '뭐였지', kind: 'recall', re: /(?:뭐였|뭔지|뭐지|어디였|언제였|누구였)(?:지|어|더라|나요|나|죠)?/ },
  { key: '원래', kind: 'past', re: /(?:^|[\s,(\[{"'])원래(?=$|[\s,.?!)\]}"'는도])/ },
]);

export const COLLOQUIAL_CONTRACTION_PATTERNS = Object.freeze([
  {
    key: 'neg_an_no_space',
    label: '안+동사 붙여쓰기 (e.g. 안보이는데, 안걸린거야)',
    re: /(?:^|[\s,(\[{"'])안(?:보이|보여|걸린|걸려|되|돼|됐|뜨|떠|나와|나오|열려|열리|먹혀|먹히|잡혀|잡히|들어가|맞아|맞는|돌아|올라|내려|꺼져|켜져|바뀌|지워|써져|눌려|붙어|읽혀|받아|가져|남아|생겨|풀려|닫혀|꺼지|켜지|넘어가)[가-힣]*/,
  },
  {
    key: 'geo_contraction_no_space',
    label: '관형형+거 붙여쓰기 (e.g. 안걸린거야, 붙여넣는거만)',
    re: /[가-힣](?:는|은|ㄴ|던|을|ㄹ)거(?:야|만|지|든|면|도|는|가|를|라|네|죠|요|였|같|처럼|까지|부터)?(?=$|[\s,.?!)\]}"'])/,
  },
  {
    key: 'why_symptom_interrogative',
    label: '왜+증상/중단 구어체 질문 (e.g. 왜 멈췄어, 왜 안돼)',
    re: /왜\s*(?:멈췄|멈춰|안\s*돼|안돼|안\s*되|안되|안\s*보|안보|안\s*열|안열|안\s*뜨|안뜨|안\s*나|안나|안\s*걸|안걸|끊겼|끊겨|죽었|느려|터졌|안\s*먹|안먹|이래|이러|그래|그러)/,
  },
  {
    key: 'colloquial_anboineunde_family',
    label: '안보이는데/안걸린거야/붙여넣는거만 유형 축약',
    re: /(?:안보이[가-힣]*|안걸린[가-힣]*|안되[가-힣]*|안돼[가-힣]*|안뜨[가-힣]*|안나와|안열려|붙여넣는거[가-힣]*)/,
  },
  {
    key: 'spaced_particle_or_aux_contraction',
    label: '해줘/됐어/인거/하는거 축약 어미',
    re: /[가-힣]{2}(?:해줘|해봐|됐어|됐나|됐지|인거|인건|하는거|되는거|있는거|없는거|같은데|하는데|되는데|보이는데|걸리는데)/,
  },
]);

const REFERENTIAL_RE = /(?:^|[\s,(\[{"'])(?:그\s*서버|그\s*파일|그\s*프로젝트|그\s*환경|그\s*주제|그거|그것|저거|저것|이거|이것|거기|여기|그쪽|그분|아까|방금|해당)(?=$|[\s,.?!)\]}"'은는이가을를의에로도만와과랑])/;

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
  let current = path.resolve(targetPath);
  const tail = [];
  let hops = 0;
  while (true) {
    let stat = null;
    try {
      stat = fs.lstatSync(current);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isSymbolicLink()) {
        if (++hops > 40) {
          const err = new Error('Too many symbolic links while resolving input path.');
          err.code = 'IN_REPO_INPUT_FORBIDDEN';
          throw err;
        }
        current = path.resolve(path.dirname(current), fs.readlinkSync(current));
        continue;
      }
      return path.join(fs.realpathSync(current), ...tail);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      try {
        return path.join(fs.realpathSync(current), ...tail);
      } catch {
        return path.join(current, ...tail);
      }
    }
    tail.unshift(path.basename(current));
    current = parent;
  }
}

export function isInsideRepoPath(inputPath, repoRoot = findRepoRoot()) {
  if (!inputPath || typeof inputPath !== 'string') return true;
  let realInput;
  let realRoot;
  try {
    realInput = safeRealpath(inputPath).normalize('NFC');
    realRoot = safeRealpath(repoRoot).normalize('NFC');
  } catch {
    return true;
  }
  if (realInput === realRoot) return true;
  const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  return realInput.startsWith(prefix);
}

export function createCorrectionsStatsAccumulator() {
  return {
    filesAnalyzed: 0,
    totalTurns: 0,
    hangulTurns: 0,
    correctionTurns: 0,
    correctionByCue: Object.fromEntries(CORRECTION_CUES.map((c) => [c.key, 0])),
    cancellationDeferralTurns: 0,
    cancellationTurns: 0,
    deferralTurns: 0,
    cancellationDeferralByCue: Object.fromEntries(CANCELLATION_DEFERRAL_CUES.map((c) => [c.key, 0])),
    memoryRecallCheckTurns: 0,
    pastHistoryCheckTurns: 0,
    memoryRecallByCue: Object.fromEntries(MEMORY_RECALL_CUES.map((c) => [c.key, 0])),
    colloquialContractionTurns: 0,
    colloquialByPattern: Object.fromEntries(COLLOQUIAL_CONTRACTION_PATTERNS.map((p) => [p.key, 0])),
    overlaps: {
      correctionWithReferential: 0,
      cancellationDeferralWithReferential: 0,
      correctionAndCancellation: 0,
      memoryCheckWithCorrection: 0,
    },
  };
}

export function ingestCorrectionTurnText(acc, rawText) {
  const text = String(rawText ?? '').normalize('NFKC').trim();
  if (!text) return;
  acc.totalTurns += 1;
  if (/[가-힣]/.test(text)) acc.hangulTurns += 1;

  let hasCorrection = false;
  for (const cue of CORRECTION_CUES) {
    if (cue.re.test(text)) {
      acc.correctionByCue[cue.key] += 1;
      hasCorrection = true;
    }
  }
  if (hasCorrection) acc.correctionTurns += 1;

  let hasCancelOrDefer = false;
  let hasCancel = false;
  let hasDefer = false;
  for (const cue of CANCELLATION_DEFERRAL_CUES) {
    if (cue.re.test(text)) {
      acc.cancellationDeferralByCue[cue.key] += 1;
      hasCancelOrDefer = true;
      if (cue.kind === 'cancellation') hasCancel = true;
      if (cue.kind === 'deferral') hasDefer = true;
    }
  }
  if (hasCancelOrDefer) acc.cancellationDeferralTurns += 1;
  if (hasCancel) acc.cancellationTurns += 1;
  if (hasDefer) acc.deferralTurns += 1;

  let hasMemoryCheck = false;
  let hasPastCheck = false;
  for (const cue of MEMORY_RECALL_CUES) {
    if (cue.re.test(text)) {
      acc.memoryRecallByCue[cue.key] += 1;
      hasMemoryCheck = true;
      if (cue.kind === 'past') hasPastCheck = true;
    }
  }
  if (hasMemoryCheck) acc.memoryRecallCheckTurns += 1;
  if (hasPastCheck) acc.pastHistoryCheckTurns += 1;

  let hasColloquial = false;
  for (const pat of COLLOQUIAL_CONTRACTION_PATTERNS) {
    if (pat.re.test(text)) {
      acc.colloquialByPattern[pat.key] += 1;
      hasColloquial = true;
    }
  }
  if (hasColloquial) acc.colloquialContractionTurns += 1;

  const hasRef = REFERENTIAL_RE.test(text);
  if (hasCorrection && hasRef) acc.overlaps.correctionWithReferential += 1;
  if (hasCancelOrDefer && hasRef) acc.overlaps.cancellationDeferralWithReferential += 1;
  if (hasCorrection && hasCancelOrDefer) acc.overlaps.correctionAndCancellation += 1;
  if (hasMemoryCheck && hasCorrection) acc.overlaps.memoryCheckWithCorrection += 1;
}

export function finalizeCorrectionsStats(acc) {
  const total = acc.totalTurns;
  const pct = (n) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);
  const sortObj = (obj) =>
    Object.fromEntries(
      Object.entries(obj).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    );

  return {
    filesAnalyzed: acc.filesAnalyzed,
    totalTurns: total,
    hangulTurns: acc.hangulTurns,
    hangulTurnPct: pct(acc.hangulTurns),
    corrections: {
      turnsWithAnyCue: acc.correctionTurns,
      turnPct: pct(acc.correctionTurns),
      byCue: sortObj(acc.correctionByCue),
    },
    cancellationDeferral: {
      turnsWithAnyCue: acc.cancellationDeferralTurns,
      turnPct: pct(acc.cancellationDeferralTurns),
      cancellationTurns: acc.cancellationTurns,
      cancellationTurnPct: pct(acc.cancellationTurns),
      deferralTurns: acc.deferralTurns,
      deferralTurnPct: pct(acc.deferralTurns),
      byCue: sortObj(acc.cancellationDeferralByCue),
    },
    memoryRecallCheck: {
      turnsWithAnyCue: acc.memoryRecallCheckTurns,
      turnPct: pct(acc.memoryRecallCheckTurns),
      pastHistoryTurns: acc.pastHistoryCheckTurns,
      pastHistoryTurnPct: pct(acc.pastHistoryCheckTurns),
      byCue: sortObj(acc.memoryRecallByCue),
    },
    colloquialContractions: {
      turnsWithAnyPattern: acc.colloquialContractionTurns,
      turnPct: pct(acc.colloquialContractionTurns),
      byPattern: sortObj(acc.colloquialByPattern),
    },
    overlaps: { ...acc.overlaps },
  };
}

function collectJsonlFiles(inputDir, repoRoot) {
  const examplesSubdir = path.join(inputDir, 'examples');
  let targetDir = inputDir;
  if (fs.existsSync(examplesSubdir)) {
    let exStat = null;
    try {
      exStat = fs.statSync(examplesSubdir);
    } catch {
      exStat = null;
    }
    if (exStat && exStat.isDirectory()) {
      if (isInsideRepoPath(examplesSubdir, repoRoot)) {
        const err = new Error('Refusing in-repo examples directory; corpus analysis requires an external directory.');
        err.code = 'IN_REPO_INPUT_FORBIDDEN';
        throw err;
      }
      targetDir = examplesSubdir;
    }
  }
  let entries;
  try {
    entries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (cause) {
    const err = new Error(`Unable to read external corpus directory (${cause?.code || 'IO_ERROR'}).`);
    err.code = 'INPUT_UNREADABLE';
    throw err;
  }
  const files = entries
    .filter((ent) => ent.isFile() && ent.name.endsWith('.jsonl'))
    .map((ent) => path.join(targetDir, ent.name))
    .sort();
  for (const filePath of files) {
    if (isInsideRepoPath(filePath, repoRoot)) {
      const err = new Error('Refusing in-repo corpus file; corpus analysis requires an external directory.');
      err.code = 'IN_REPO_INPUT_FORBIDDEN';
      throw err;
    }
  }
  return files;
}

function extractUserTextFromRecord(record) {
  if (!record || typeof record !== 'object') return '';
  if (typeof record.user?.text === 'string') return record.user.text;
  if (typeof record.text === 'string') return record.text;
  if (typeof record.query === 'string') return record.query;
  return '';
}

export async function analyzeCorrectionsCorpusDirectory(inputDir, options = {}) {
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

  const files = collectJsonlFiles(resolved, repoRoot);
  const acc = createCorrectionsStatsAccumulator();
  for (const filePath of files) {
    acc.filesAnalyzed += 1;
    let stream;
    try {
      stream = fs.createReadStream(filePath, { encoding: 'utf8' });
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
        if (userText) ingestCorrectionTurnText(acc, userText);
      }
    } catch (cause) {
      stream?.destroy();
      const err = new Error(`Unable to read corpus file (${cause?.code || 'IO_ERROR'}).`);
      err.code = 'INPUT_UNREADABLE';
      throw err;
    }
  }
  return finalizeCorrectionsStats(acc);
}

function parseArgs(argv) {
  let inputDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      inputDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--input=')) {
      inputDir = arg.slice('--input='.length);
    }
  }
  return { inputDir };
}

export async function runCli(argv = process.argv.slice(2)) {
  const { inputDir } = parseArgs(argv);
  if (!inputDir) {
    process.stderr.write('Usage: node audit-ontology-corrections-corpus.mjs --input <external-dir>\n');
    return 2;
  }
  try {
    const summary = await analyzeCorrectionsCorpusDirectory(inputDir);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  } catch (err) {
    const safeCodes = new Set(['IN_REPO_INPUT_FORBIDDEN', 'INPUT_NOT_FOUND', 'INPUT_UNREADABLE']);
    const msg = safeCodes.has(err?.code) ? err.message : `Corpus analysis failed (${err?.code || 'ERROR'}).`;
    process.stderr.write(`${msg}\n`);
    return err?.code === 'IN_REPO_INPUT_FORBIDDEN' ? 2 : 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
