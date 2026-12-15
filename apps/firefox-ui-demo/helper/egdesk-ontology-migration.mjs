import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openOntologyStore, validateOntologyGraph } from './egdesk-ontology-store.mjs';

const MAX_SEED_FILE_BYTES = 64 * 1024 * 1024;
const MAX_SEED_DIR_DEPTH = 64;
const fail = (message, code = 'INVALID_ONTOLOGY_SOURCE') => { throw Object.assign(new Error(message), { code, httpStatus: 400 }); };

function stripTrailingSlashes(p) {
  const root = path.parse(p).root;
  let out = p;
  while (out.length > root.length && (out.endsWith('/') || out.endsWith('\\'))) out = out.slice(0, -1);
  return out;
}

function readRegularFileNoFollow(filePath, label) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')
      || (filePath.length > 1 && /[\\/]$/.test(filePath))) fail(`${label} must be a regular, non-symlink file`);
  let fd;
  try {
    const lstat = lstatSync(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_SEED_FILE_BYTES) fail(`${label} must be a regular, non-symlink file`);
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
    fd = openSync(filePath, flags);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_SEED_FILE_BYTES) fail(`${label} must be a regular, non-symlink file`);
    const buf = Buffer.alloc(stat.size);
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, total);
      if (n === 0) break;
      total += n;
    }
    return buf.subarray(0, total);
  } catch (error) {
    if (error?.code === 'INVALID_ONTOLOGY_SOURCE') throw error;
    fail(`${label} must be a regular, non-symlink file`);
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
}

function markdownFiles(directory, depth = 0) {
  if (depth > MAX_SEED_DIR_DEPTH) fail('Ontology source archive nesting is too deep');
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) fail(`Symlinks are not allowed in the source archive: ${filename}`);
    if (entry.isDirectory()) files.push(...markdownFiles(filename, depth + 1));
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(filename);
  }
  // Match generate-ontology-graph.mjs, including its locale ordering.
  return files.sort((a, b) => a.localeCompare(b));
}

/** Read-only source preparation. No database is opened and no source is rewritten. */
export function readOntologySeed(options) {
  const { graphPath, ontologyRoot, sourceLabel = graphPath } = options && typeof options === 'object' ? options : {};
  if (typeof graphPath !== 'string' || !graphPath || graphPath.includes('\0') || !path.isAbsolute(graphPath)
      || typeof ontologyRoot !== 'string' || !ontologyRoot || ontologyRoot.includes('\0') || !path.isAbsolute(ontologyRoot)) {
    fail('Absolute graphPath and ontologyRoot are required');
  }
  const cleanRoot = stripTrailingSlashes(ontologyRoot);
  if (!cleanRoot || cleanRoot === path.parse(cleanRoot).root) fail('Ontology source root must be a non-symlink directory');
  let rootStat, root;
  try {
    rootStat = lstatSync(cleanRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail('Ontology source root must be a non-symlink directory');
    root = realpathSync.native(cleanRoot);
  } catch (error) {
    if (error?.code === 'INVALID_ONTOLOGY_SOURCE') throw error;
    fail('Ontology source root must be a non-symlink directory');
  }
  const rawGraphJson = readRegularFileNoFollow(graphPath, 'Graph source');
  let graph;
  try { graph = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawGraphJson).replace(/^\uFEFF/, '')); }
  catch { fail('Graph source is not UTF-8 JSON'); }
  validateOntologyGraph(graph);
  if (typeof graph.sourceRoot !== 'string' || !graph.sourceRoot || graph.sourceRoot.includes('\0') || path.isAbsolute(graph.sourceRoot)
      || graph.sourceRoot.split(/[\\/]/).some(part => !part || part === '.' || part === '..')) fail('Graph sourceRoot must be a relative source directory');
  const sources = new Map();
  const sourcesByNfc = new Map();
  const sourceParts = [];
  for (const filename of markdownFiles(root)) {
    const content = readRegularFileNoFollow(filename, 'Markdown source');
    const sourcePath = path.posix.join(graph.sourceRoot, path.relative(root, filename).split(path.sep).join('/'));
    const entry = { path: sourcePath, bytes: content, sha256: createHash('sha256').update(content).digest('hex') };
    sources.set(sourcePath, entry);
    const nfcKey = sourcePath.normalize('NFC');
    if (!sourcesByNfc.has(nfcKey)) sourcesByNfc.set(nfcKey, entry);
    sourceParts.push(content.toString('utf8'));
  }
  const sourceHash = createHash('sha1').update(sourceParts.join('\n---SOURCE---\n')).digest('hex');
  if (graph.sourceHash !== sourceHash) fail('Ontology graph and Markdown sources differ. Regenerate the graph (npm run ontology:graph) before importing; no database was opened.', 'ONTOLOGY_STALE_SEED');
  const rootNfcPrefix = root.normalize('NFC').endsWith(path.sep) ? root.normalize('NFC') : `${root.normalize('NFC')}${path.sep}`;
  for (const node of graph.nodes) {
    if (node.path == null) continue;
    if (typeof node.path !== 'string' || typeof node.ontologyPath !== 'string' || !node.ontologyPath
        || node.ontologyPath.includes('\0') || path.isAbsolute(node.ontologyPath)) fail(`Invalid source path for ${node.id}`);
    const filename = path.resolve(root, node.ontologyPath);
    const relative = path.relative(root, filename);
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) fail(`Source escapes ontology root: ${node.id}`);
    let stat, realFile;
    try {
      stat = lstatSync(filename);
      realFile = realpathSync.native(filename);
    } catch { fail(`Source must be a non-symlink file: ${node.id}`); }
    const realNfc = realFile.normalize('NFC');
    const fileNfc = filename.normalize('NFC');
    if (!stat.isFile() || stat.isSymbolicLink() || realNfc !== fileNfc || !realNfc.startsWith(rootNfcPrefix)) fail(`Source must be a non-symlink file: ${node.id}`);
    const expectedPath = path.posix.join(graph.sourceRoot, relative.split(path.sep).join('/'));
    if (node.path.normalize('NFC') !== expectedPath.normalize('NFC') || (!sources.has(node.path) && !sourcesByNfc.has(node.path.normalize('NFC')))) fail(`Graph source path does not match the archived document: ${node.id}`);
  }
  return { graph, rawGraphJson, sourceDocuments: [...sources.values()], sourceLabel };
}

/** Explicit one-time migration only. An initialized store is never reseeded. */
export function migrateOntologyGraph(options) {
  const { dbPath, graphPath, ontologyRoot, sourceLabel } = options && typeof options === 'object' ? options : {};
  const seed = readOntologySeed({ graphPath, ontologyRoot, sourceLabel });
  const store = openOntologyStore({ dbPath });
  try {
    const imported = store.importGraph(seed.graph, seed);
    return { ...imported, integrity: store.integrity() };
  } finally { store.close(); }
}
