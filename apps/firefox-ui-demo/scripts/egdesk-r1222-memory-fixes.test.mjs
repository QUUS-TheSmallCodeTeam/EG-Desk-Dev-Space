import assert from 'node:assert/strict';
import test from 'node:test';

// The isolated Gecko scenario supplies the rendered chrome window.
export async function checkBriefTour(call) {
  const rows = await call(() => {
    const nav = document.querySelector('.egd-vbrief-tour[data-compact="true"] .egd-vbrief-tour-nav');
    const title = nav.querySelector('.egd-vbrief-tour-current-title');
    return {
      rects: [...nav.children].map(child => {
        const r = child.getBoundingClientRect();
        return { left: r.left, right: r.right, mid: r.top + r.height / 2 };
      }),
      clipped: title.clientWidth > 0 && title.scrollWidth > title.clientWidth,
      overflow: window.getComputedStyle(title).textOverflow,
    };
  });
  await test('compact brief keeps both arrows and the clipped long title on one row', () => {
    const [prev, label, next] = rows.rects;
    assert.ok(prev.right <= label.left && label.right <= next.left, JSON.stringify(rows));
    assert.ok(Math.abs(prev.mid - label.mid) <= 1 && Math.abs(next.mid - label.mid) <= 1);
    assert.ok(rows.clipped);
    assert.equal(rows.overflow, 'ellipsis');
  });
}

import { buildOntologyVisualGraphModel, ONTOLOGY_AGENCY_TEXT } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

test('graph distinguishes the visible hubs from all subjects, including cached layouts', () => {
  for (const count of [1, 28, 29, 64]) {
    const graph = { nodes: Array.from({ length: count }, (_, i) => ({
      type: 'world_subject', id: `district-${i}`, label: `물류센터 ${i}구역`, layer: 'virtual',
    })), edges: [] };
    for (let pass = 0; pass < 2; pass++) {
      const model = buildOntologyVisualGraphModel(graph, { width: 900, height: 520 });
      assert.equal(model.subjectCount, Math.min(28, count));
      const summary = ONTOLOGY_AGENCY_TEXT.graphFocusSummary(model.subjectCount, model.edgeCount, model.totalSubjectCount);
      assert.equal(summary, count > 28 ? `주제 ${count}개 중 28개 · 연결 0` : `주제 ${count} · 연결 0`);
    }
  }
});

export async function checkBriefPresentation(call) {
  const visible = await call(() => {
    const body = document.querySelector('.egd-visual-brief-card .egd-vbrief-body');
    return Boolean(body?.isConnected && body.getBoundingClientRect().height > 0 && body.textContent.trim());
  });
  await test('presenting a pinned brief preserves its body in the canvas card', () => {
    assert.ok(visible);
  });
}

import { readFileSync } from 'node:fs';

// Exercise the nested event binder without exposing a test hook in the shell.
const ontologySource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8');
const autoReloadStart = ontologySource.indexOf('function bindMapV2AutoReload(');
const autoReloadEnd = ontologySource.indexOf('\n  }', autoReloadStart) + 4;
const bindReload = new Function(`return ${ontologySource.slice(autoReloadStart, autoReloadEnd)}`)();

for (const action of ['forbid', 'correct']) {
  test(`inactive map keeps the first ${action} click through composer handoff, then refreshes`, async () => {
    const card = new EventTarget();
    const button = new EventTarget();
    const sequence = [];
    let current = button;
    let active = false;
    card.classList = { contains: name => active && name === 'egd-entity-active' };
    card._ontologyGraph = { mapV2: true };
    card._ontologyReload = async () => {
      await Promise.resolve();
      current = new EventTarget();
      sequence.push('refresh');
    };
    button.closest = selector => selector.includes(`[data-testid="ontology-loop-${action}-talk"]`) ? button : null;
    button.addEventListener('click', () => sequence.push('draft'));
    bindReload(card, { lastAutoReloadAt: 0 });
    const send = (type, target, relatedTarget = null) => {
      const event = new Event(type);
      Object.defineProperty(event, 'target', { value: target });
      Object.defineProperty(event, 'relatedTarget', { value: relatedTarget });
      card.dispatchEvent(event);
    };
    send('pointerdown', button);
    active = true;
    // The map stage takes focus from the desk composer during mousedown.
    const stage = new EventTarget();
    send('focusin', stage, new EventTarget());
    send('pointerup', button);
    await Promise.resolve();
    if (current === button) button.dispatchEvent(new Event('click'));
    await Promise.resolve();
    assert.deepEqual(sequence, ['draft', 'refresh']);
    card._mapV2Cleanup();
  });
}
