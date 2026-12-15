#!/usr/bin/env node
// Preparation only. Main owns the Firefox/bridge process lifecycle.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapQaProfile } from './egdesk-chat-qa-profile.mjs';

const USAGE = 'Usage: node bootstrap-egdesk-chat-test-profile.mjs --loader-source absolute-directory [--desk-recovery corrupt|partial]';
const scriptPath = fileURLToPath(import.meta.url);

export function parseBootstrapArgs(args, env = process.env) {
  if (!Array.isArray(args)) throw new Error(USAGE);
  if (args.length % 2 !== 0) throw new Error(USAGE);
  let deskRecovery = null;
  let loaderSource = typeof env?.EGDESK_QA_LOADER_SOURCE === 'string' ? env.EGDESK_QA_LOADER_SOURCE : '';
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1];
    if (!['--loader-source', '--desk-recovery'].includes(name)
        || typeof value !== 'string' || !value || value.startsWith('--')
        || /[\r\n\0]/.test(value) || seen.has(name)) {
      throw new Error(USAGE);
    }
    seen.add(name);
    if (name === '--loader-source') loaderSource = value;
    else {
      if (!['corrupt', 'partial'].includes(value)) throw new Error('Unknown recovery fixture');
      if (env?.EGDESK_QA_STATE_FIXTURES !== '1') throw new Error('Recovery fixtures require EGDESK_QA_STATE_FIXTURES=1');
      deskRecovery = value;
    }
  }
  if (!loaderSource || !loaderSource.trim() || /[\r\n\0]/.test(loaderSource)) {
    throw new Error('QA requires --loader-source or EGDESK_QA_LOADER_SOURCE; personal profiles are not searched');
  }
  return { deskRecovery, loaderSource };
}

export function runBootstrapCli(args = process.argv.slice(2), env = process.env, {
  stdout = line => process.stdout.write(line),
  stderr = line => console.error(line),
  bootstrap = bootstrapQaProfile,
} = {}) {
  try {
    const options = parseBootstrapArgs(args, env);
    const result = bootstrap(options);
    stdout(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    stderr(error.message);
    return 1;
  }
}

function isDirectCliEntry(argv1) {
  if (!argv1) return false;
  const resolved = path.resolve(argv1);
  if (resolved === scriptPath) return true;
  try { return fs.realpathSync.native(resolved) === fs.realpathSync.native(scriptPath); }
  catch { return false; }
}

if (isDirectCliEntry(process.argv[1])) {
  const code = runBootstrapCli(process.argv.slice(2), process.env);
  if (code !== 0) process.exitCode = code;
}
