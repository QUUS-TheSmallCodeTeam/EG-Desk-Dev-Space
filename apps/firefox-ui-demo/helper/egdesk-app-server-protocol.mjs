// c22: the Codex app-server 0.171 wire protocol as a schema check, for the fake app-server and the real-engine check.
// protocol-0171.json is a subset of the JSON schema Main generated from the official binary (scripts/real-engine/extract-protocol-subset.mjs).
// validateMessage(kind, method, value) → [] or ['<json path>: <reason>']. A small draft-07 reader: $ref, type, enum, const, properties,
// required, additionalProperties, items, oneOf / anyOf / allOf (a value matches a union when ANY branch accepts it), minimum, maximum.
// Unknown keywords are ignored, so a message passes when nothing in the subset forbids it; the check cannot say the real binary accepts it.
import fs from 'node:fs'

export const PROTOCOL_FIXTURE = new URL('../scripts/real-engine/protocol-0171.json', import.meta.url)
let loaded = null
export const loadProtocol = () => loaded ??= JSON.parse(fs.readFileSync(PROTOCOL_FIXTURE, 'utf8'))

const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (!Number.isFinite(v) ? 'non-finite-number' : Number.isInteger(v) ? 'integer' : 'number') : typeof v)
const typeOk = (want, v) => {
  const actual = typeOf(v)
  return (Array.isArray(want) ? want : [want]).some(t => t === actual || (t === 'number' && actual === 'integer'))
}

function jsonEqual(a, b, seen = new WeakSet(), depth = 0) {
  if (a === b) return typeof a === 'number' ? Number.isFinite(a) : true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth > 60) return false
  if (seen.has(b)) return false
  seen.add(b)
  try {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
      for (let i = 0; i < a.length; i++) {
        if (!Object.hasOwn(a, i) || !Object.hasOwn(b, i)) return false
        if (!jsonEqual(a[i], b[i], seen, depth + 1)) return false
      }
      return true
    }
    const keysA = Object.keys(a), keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    for (const k of keysA) if (!Object.hasOwn(b, k) || !jsonEqual(a[k], b[k], seen, depth + 1)) return false
    return true
  } finally { seen.delete(b) }
}

const safeJson = v => { try { return JSON.stringify(v) } catch { return String(v) } }

function check(schema, value, at, defs, errors, depth = 0, ancestors = new WeakSet()) {
  if (schema === true || schema === undefined) return
  if (schema === false || schema === null || typeof schema !== 'object') return void errors.push(`${at}: not allowed`)
  if (depth > 60) return void errors.push(`${at}: schema too deep`)
  if (value && typeof value === 'object' && ancestors.has(value)) return void errors.push(`${at}: circular reference`)
  if (schema.$ref) {
    const name = String(schema.$ref).replace(/^#\/definitions\//, '')
    if (!Object.hasOwn(defs, name)) return void errors.push(`${at}: unknown schema ${name}`)
    return check(defs[name], value, at, defs, errors, depth + 1, ancestors)
  }
  for (const key of ['oneOf', 'anyOf']) if (Array.isArray(schema[key])) {
    if (schema[key].length === 0) { errors.push(`${at}: matches none of 0 alternatives (closest: n/a)`); continue }
    const attempts = schema[key].map(branch => { const e = []; check(branch, value, at, defs, e, depth + 1, ancestors); return e })
    if (!attempts.some(e => e.length === 0)) {
      const best = attempts.reduce((a, b) => (b.length < a.length ? b : a))
      errors.push(`${at}: matches none of ${schema[key].length} alternatives (closest: ${best[0] ?? 'n/a'})`)
    }
  }
  if (Array.isArray(schema.allOf)) for (const part of schema.allOf) check(part, value, at, defs, errors, depth + 1, ancestors)
  if (schema.const !== undefined && !jsonEqual(schema.const, value)) errors.push(`${at}: must be ${safeJson(schema.const)}`)
  if (Array.isArray(schema.enum) && !schema.enum.some(e => jsonEqual(e, value))) errors.push(`${at}: must be one of ${safeJson(schema.enum).slice(0, 120)}`)
  if (schema.type !== undefined && !typeOk(schema.type, value)) return void errors.push(`${at}: expected ${safeJson(schema.type)}, got ${typeOf(value)}`)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) { errors.push(`${at}: expected finite number, got ${value}`); return }
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`)
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    ancestors.add(value)
    try {
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) { errors.push(`${at}[${i}]: sparse array hole`); continue }
        check(schema.items, value[i], `${at}[${i}]`, defs, errors, depth + 1, ancestors)
      }
    }
    finally { ancestors.delete(value) }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties ?? {}
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) errors.push(`${at}.${name}: required`)
    ancestors.add(value)
    try {
      for (const [name, part] of Object.entries(props)) if (Object.hasOwn(value, name)) check(part, value[name], `${at}.${name}`, defs, errors, depth + 1, ancestors)
      if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
        for (const name of Object.keys(value)) if (!Object.hasOwn(props, name)) check(schema.additionalProperties, value[name], `${at}.${name}`, defs, errors, depth + 1, ancestors)
      }
    } finally { ancestors.delete(value) }
  }
}

export const MESSAGE_KINDS = Object.freeze(['notification', 'serverRequest', 'clientRequest', 'result', 'response'])

/** kind: notification | serverRequest (params) | clientRequest (params) | result (a method's result) | response (to a server request) */
export function validateMessage(kind, method, value) {
  if (typeof kind !== 'string' || typeof method !== 'string') return ['$: invalid message kind or method']
  const protocol = loadProtocol(), key = `${kind}:${method}`
  const schema = Object.hasOwn(protocol.messages, key) ? protocol.messages[key] : null
  if (!schema) return [`$: no ${kind} ${method} in the 0.171 subset`]
  const errors = []
  check(schema, value, '$', protocol.definitions, errors)
  return errors
}

export const knownMessage = (kind, method) => typeof kind === 'string' && typeof method === 'string' && Object.hasOwn(loadProtocol().messages, `${kind}:${method}`)
