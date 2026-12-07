import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
const parser = src.match(/^const isDefaultOnFlag = .+$/m)[0];
const flags = {
  EGDESK_IDLE_QUIET_POLLING: 'idleQuietPolling',
  EGDESK_PERF_ZOOM_COMPOSITE: 'perfZoomComposite',
  EGDESK_PERF_CAMERA_BATCH: 'perfCameraBatch',
  EGDESK_PERF_DRAWER_REUSE: 'perfDrawerReuse',
};
for (const [flag, cap] of Object.entries(flags)) {
  test(`${flag}: production capability and monitor gates default on and opt out`, () => {
    const lines = src.split('\n').map(s => s.trim().split(' //')[0]).filter(s => s.includes(`process.env.${flag}`));
    const capability = lines.find(l => l.includes(`{ ${cap}: true }`));
    assert.ok(capability);
    const evalLine = (expr, env) => Function('process', 'clients', 'url', `${parser}; return ${expr}`)({env}, new Set([1]), new URL('https://example.invalid/?detail=1&occluded=1'));
    for (const v of [undefined, '', 'on', '1', 'true', 'off', '0', 'false', 'no', 'disabled', ' OFF ', ' False ', ' NO ', 'Disabled']) {
      const env = v === undefined ? {} : { [flag]: v };
      const on = !['off', '0', 'false', 'no', 'disabled'].includes(v?.trim().toLowerCase());
      assert.deepEqual(evalLine(`({${capability}})`, env), on ? { [cap]: true } : {});
      if (cap === 'idleQuietPolling') {
        const options = evalLine(`({${lines.find(l => l.includes('hasActiveClients:'))}})`, env);
        if (on) { assert.equal(options.idleQuietPolling, true); assert.equal(options.hasActiveClients(), true); }
        else assert.deepEqual(options, {});
        const sample = lines.find(l => l.startsWith('const idleQuietSampleOpts = ')).split(' = ')[1];
        assert.deepEqual(evalLine(sample, env), on ? { detailOpen: true, occluded: true } : undefined);
      }
    }
  });
}
