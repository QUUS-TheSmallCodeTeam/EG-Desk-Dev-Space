import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const source = name => {
  const definition = surface.match(new RegExp(`^  function ${name}\\([^)]*\\) \\{(?:[^\\n]*\\}$|[\\s\\S]*?^  \\}$)`, 'm'));
  assert.ok(definition, name);
  return definition[0];
};
const prefGates = {
  'egdesk.perf.sleepHiddenCards': 'perfSleepHiddenCardsEnabled',
  'egdesk.perf.slowResourcePoll': 'perfSlowResourcePollEnabled',
  'egdesk.perf.staggerBrowserLoad': 'perfStaggerBrowserLoadEnabled',
};
for (const [key, gate] of Object.entries(prefGates)) {
  test(`${key}: missing defaults on; JSON/plain strings and native Firefox overrides work`, () => {
    const profile = new Map();
    const read = k => { assert.equal(k, key); return profile.get(k); };
    const prefs = {
      PREF_INVALID: 0, PREF_STRING: 32, PREF_INT: 64, PREF_BOOL: 128,
      getPrefType(k) { return ({undefined: 0, string: 32, number: 64, boolean: 128})[typeof read(k)]; },
      getStringPref(k) { assert.equal(typeof read(k), 'string'); return read(k); },
      getBoolPref(k) { assert.equal(typeof read(k), 'boolean'); return read(k); },
      getIntPref(k) { assert.equal(typeof read(k), 'number'); return read(k); },
    };
    const enabled = runInNewContext(`${source('readDefaultOnPerfPref')}\n${source(gate)}\n${gate}`, { servicesRef: () => ({ prefs }) });
    assert.equal(enabled(), true);
    for (const value of ['on', '"on"', true, 1, '', 'true']) { profile.set(key, value); assert.equal(enabled(), true, String(value)); }
    for (const value of ['off', '0', 'false', 'no', 'disabled', ' OFF ', ' False ', ' NO ', 'Disabled', '"off"', '"0"', '"false"', '"no"', '"disabled"', '" NO "', '"Disabled"', false, 0]) { profile.set(key, value); assert.equal(enabled(), false, String(value)); }
    profile.delete(key); assert.equal(enabled(), true);
  });
}
