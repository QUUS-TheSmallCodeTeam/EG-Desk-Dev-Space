import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeConceptFlowEdges,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  resolveBoardSwitchAgentContinuity,
  planBoardSwitchThreadTransition,
} from '../overlay/resources/EGDeskBoardAgents.sys.mjs';
import {
  createVisualBriefHost,
} from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

function makeMiniEl(tag) {
  const listeners = new Map();
  return {
    tagName: String(tag).toUpperCase(),
    className: '',
    hidden: false,
    isConnected: true,
    style: {},
    dataset: {},
    children: [],
    setAttribute: () => {},
    getAttribute: () => null,
    appendChild: (c) => c,
    remove: () => {},
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => { listeners.get(ev)?.delete(fn); },
    dispatchEvent: (ev) => {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
  };
}

test('Wave 6 Upgrade 1: computeConceptFlowEdges routes cleanly for horizontal, vertical, and overlapping frames (never stabs backwards)', () => {
  // Case 1: clear horizontal gap -> right edge to left edge
  const horiz = computeConceptFlowEdges(
    [
      { frameId: 'f1', bounds: { x: 100, y: 100, width: 300, height: 200 } },
      { frameId: 'f2', bounds: { x: 560, y: 120, width: 300, height: 200 } },
    ],
    [{ fromFrameId: 'f1', toFrameId: 'f2', label: 'horizontal' }],
  );
  assert.equal(horiz.length, 1);
  assert.equal(horiz[0].from.x, 400);
  assert.equal(horiz[0].to.x, 560);
  assert.ok(horiz[0].to.x > horiz[0].from.x);

  // Case 2: horizontally overlapping, vertically separated -> bottom edge to top edge
  const vert = computeConceptFlowEdges(
    [
      { frameId: 'f1', bounds: { x: 100, y: 100, width: 400, height: 200 } },
      { frameId: 'f2', bounds: { x: 160, y: 420, width: 400, height: 200 } },
    ],
    [{ fromFrameId: 'f1', toFrameId: 'f2', label: 'vertical' }],
  );
  assert.equal(vert.length, 1);
  assert.equal(vert[0].from.y, 300);
  assert.equal(vert[0].to.y, 420);
  assert.ok(vert[0].midpoint.y > 300 && vert[0].midpoint.y < 420);

  // Case 3: overlapping on BOTH X and Y -> overhead arc above both frames
  const overlap = computeConceptFlowEdges(
    [
      { frameId: 'f1', bounds: { x: 100, y: 120, width: 600, height: 300 } },
      { frameId: 'f2', bounds: { x: 400, y: 180, width: 400, height: 260 } },
    ],
    [{ fromFrameId: 'f1', toFrameId: 'f2', label: 'overhead' }],
  );
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].from.y, 120);
  assert.equal(overlap[0].to.y, 180);
  assert.ok(overlap[0].midpoint.y < 120, 'overlapping frames must arc overhead above both rectangles');
});

test('Wave 6 Upgrade 2: Cmd+K rail search ignores hidden 0x0 anchor (Focus/First-Run) and password/sensitive inputs', () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(surfaceSrc, /anchorRect && \(anchorRect\.width === 0 \|\| anchorRect\.height === 0\)/);
  assert.match(surfaceSrc, /(?:activeEl|cur)\.type === 'password'/);
  assert.match(surfaceSrc, /data-egd-sensitive-input/);
  assert.match(surfaceSrc, /data-codex-role/);
});

test('Wave 6 Upgrade 3: VisualBriefHost invokes onTourEnd cleanly on tour completion/abort, and surface auto-unfolds & restores Entity Frames', () => {
  let tourEndCalls = 0;
  let viewEl = null;
  const fakeDoc = {
    body: makeMiniEl('body'),
    documentElement: makeMiniEl('html'),
    createElement: (tag) => makeMiniEl(tag),
  };
  const fakeSideDock = {
    mountCustomTab: () => true,
    unmountCustomTab: () => true,
    openTab: () => true,
    activateTab: () => true,
    closeTab: () => true,
    hasTab: () => true,
    isOpen: () => true,
  };
  const host = createVisualBriefHost({
    document: fakeDoc,
    getSideDock: () => fakeSideDock,
    onTourEnd: () => { tourEndCalls += 1; },
    renderer: {
      createVisualBriefView: () => {
        viewEl = makeMiniEl('div');
        return {
          ok: true,
          brief: { id: 'brief-tour-w6', title: 'Tour Test', blocks: [] },
          element: viewEl,
          updateBrief: (b) => ({ ok: true, brief: b }),
          setHostMode: () => {},
          setSpatialExpanded: () => {},
          dispose: () => {},
        };
      },
      resolveBriefTargetCard: () => null,
    },
  });

  host.present({ id: 'brief-tour-w6', title: 'Tour Test', blocks: [] });
  assert.ok(viewEl);

  // Firing tour-end when no tour was active must NOT spuriously invoke onTourEnd
  viewEl.dispatchEvent({ type: 'egdesk-brief-tour-end' });
  assert.equal(tourEndCalls, 0);

  // Starting a tour step then ending it invokes onTourEnd exactly once
  viewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: { cardRef: { cardId: 'card-1' }, title: 'Step 1', stepIndex: 0, totalSteps: 2 },
  });
  viewEl.dispatchEvent({ type: 'egdesk-brief-tour-end' });
  assert.equal(tourEndCalls, 1);

  // Starting a tour step then aborting via clearCallout({ endTour: true }) also invokes onTourEnd
  viewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: { cardRef: { cardId: 'card-1' }, title: 'Step 1', stepIndex: 0, totalSteps: 2 },
  });
  host.clearCallout({ endTour: true });
  assert.equal(tourEndCalls, 2);
  host.dispose();

  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(surfaceSrc, /_tourAutoUnfoldedFrames/);
  assert.match(surfaceSrc, /_tourAutoPinnedFrames/);
  assert.match(surfaceSrc, /onTourEnd:\s*\(\)\s*=>/);
});

test('Wave 6 Upgrade 4: Philosophy #9 planBoardSwitchThreadTransition keeps same-Agent chat unified and switches/isolates across different Board Agents', () => {
  const threads = [
    { id: 'th-dm', type: 'dm', agentProfileId: 'agent-personal' },
    { id: 'th-board-a', type: 'group', boardId: 'board-a', agentProfileId: 'agent-a' },
    { id: 'th-board-b', type: 'group', boardId: 'board-b', agentProfileId: 'agent-b' },
    { id: 'th-agent-c', type: 'dm', agentProfileId: 'agent-c' },
  ];

  // 1. Same lead agent across Board A -> Board B keeps Side-Space chat unified
  const sameCont = resolveBoardSwitchAgentContinuity({
    fromBoard: { boardId: 'board-a', agenda: { agents: [{ profileId: 'agent-a', scope: 'board' }] } },
    toBoard: { boardId: 'board-b', agenda: { agents: [{ profileId: 'agent-a', scope: 'board' }] } },
    currentAgentId: 'agent-a',
    currentThreadScope: 'dm',
  });
  const pSame = planBoardSwitchThreadTransition({
    continuity: sameCont,
    threads,
    activeThreadId: 'th-dm',
    fromBoardId: 'board-a',
    toBoardId: 'board-b',
    boardThreadBindUi: true,
  });
  assert.equal(pSame.action, 'keep-unified');
  assert.equal(pSame.shouldSwitch, false);

  // 2. Different lead agent with bound Board B thread switches Side-Space to Board B thread
  const diffCont = resolveBoardSwitchAgentContinuity({
    fromBoard: { boardId: 'board-a', agenda: { agents: [{ profileId: 'agent-a', scope: 'board' }] } },
    toBoard: { boardId: 'board-b', agenda: { agents: [{ profileId: 'agent-b', scope: 'board' }] } },
    currentAgentId: 'agent-a',
    currentThreadScope: 'board',
  });
  const pBoardB = planBoardSwitchThreadTransition({
    continuity: diffCont,
    threads,
    activeThreadId: 'th-board-a',
    fromBoardId: 'board-a',
    toBoardId: 'board-b',
    boardThreadBindUi: true,
  });
  assert.equal(pBoardB.action, 'switched-to-board-thread');
  assert.equal(pBoardB.targetThreadId, 'th-board-b');
  assert.equal(pBoardB.shouldSwitch, true);

  // 3. Different lead agent without bound board thread switches to that Agent's thread
  const diffAgentC = resolveBoardSwitchAgentContinuity({
    fromBoard: { boardId: 'board-a', agenda: { agents: [{ profileId: 'agent-a', scope: 'board' }] } },
    toBoard: { boardId: 'board-c', agenda: { agents: [{ profileId: 'agent-c', scope: 'board' }] } },
    currentAgentId: 'agent-a',
    currentThreadScope: 'board',
  });
  const pAgentC = planBoardSwitchThreadTransition({
    continuity: diffAgentC,
    threads,
    activeThreadId: 'th-board-a',
    fromBoardId: 'board-a',
    toBoardId: 'board-c',
    boardThreadBindUi: true,
  });
  assert.equal(pAgentC.action, 'switched-to-board-agent');
  assert.equal(pAgentC.targetThreadId, 'th-agent-c');
  assert.equal(pAgentC.shouldSwitch, true);

  // 4. Leaving Board A's board-bound thread to an unbound personal board isolates Board A thread -> switches to personal DM
  const detachCont = resolveBoardSwitchAgentContinuity({
    fromBoard: { boardId: 'board-a' },
    toBoard: { boardId: 'board-personal' },
    currentAgentId: 'agent-a',
    currentThreadScope: 'board',
  });
  const pDetach = planBoardSwitchThreadTransition({
    continuity: detachCont,
    threads,
    activeThreadId: 'th-board-a',
    fromBoardId: 'board-a',
    toBoardId: 'board-personal',
    boardThreadBindUi: true,
  });
  assert.equal(pDetach.action, 'isolated-to-dm');
  assert.equal(pDetach.targetThreadId, 'th-dm');
  assert.equal(pDetach.shouldSwitch, true);
});
