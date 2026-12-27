// Where a web card opened behind stands: an empty spot in view beside the page that opened it, else the closest one, and then the Desk says where.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => { const i = source.indexOf(`  function ${name}(`); return i < 0 ? '' : source.slice(i, source.indexOf('\n  }\n', i) + 5); };
const SAFE = { left: 24, top: 64, right: 1416, bottom: 830, width: 1392, height: 766 };

function desk({ opener, others = [], frames = [], behind = true, large = null, closeUp = null, pan = { x: 0, y: 0 } }) {
  const did = [], notices = [];
  const node = (id, rect) => ({ id, rect, dataset: {}, isConnected: true, contains: () => false });
  const page = Object.assign(node('page', opener), { _xulBrowser: { browsingContext: { originAttributes: { userContextId: 0, privateBrowsingId: 0 } } } });
  const nodes = [page, ...others.map((rect, i) => node(`other-${i}`, rect))];
  const env = {
    SurfaceState, CanvasLayout, ViewportExtras, EntityFrames,
    state: { entityFrames: { listFrames: () => frames }, cardFullscreen: large ? { cardId: large, previousCamera: closeUp?.before } : null, pan, zoom: 1 }, window: { setTimeout() {} }, reopenOpened: () => null,
    document: { activeElement: null, querySelectorAll: () => nodes },
    el: (tag, attrs, ...children) => ({ tag, ...attrs, text: children.join('') }),
    persistentEntityGeometry: it => ({ ...it.rect }), safeViewportRect: () => SAFE, arrangeGapWorldNow: () => 24,
    safeViewportWorldRect: () => { const z = closeUp?.zoom || 1; return { left: (SAFE.left - pan.x) / z, top: (SAFE.top - pan.y) / z, right: (SAFE.right - pan.x) / z, bottom: (SAFE.bottom - pan.y) / z }; },
    browserPopupSource: () => page, browserPopupExternalAllowed: () => false, exitCardFullscreen: () => did.push('large view ends'),
    moveCameraToMinimapNode: it => did.push(`camera to ${it.id}`),
    boardDoneNotice: text => { const notice = { parts: [text, 'close'], remove: () => did.push('notice leaves'), insertBefore: button => notice.parts.splice(1, 0, button) }; notices.push(notice); return notice; },
    boardNotice: text => did.push(text),
    spawnBrowserCard: (url, options) => Object.assign(node('new', options.placement || { x: -9999, y: -9999, width: 960, height: 640 }), { options }),
  };
  const open = new Function(...Object.keys(env), `${['isWritingPlace', 'placeCardBehind', 'sayWhereCardIs', 'spawnBrowserPopup'].map(fn).join('\n')}\nreturn spawnBrowserPopup`)(...Object.values(env));
  const card = open({ spec: 'https://example.test/new' }, null, null, { deferInitialLoad: true, pressed: true, behind });
  return { card, did, notices, nodes, rect: card.rect };
}
const apart = (a, b) => a.x + a.width + 24 <= b.x || b.x + b.width + 24 <= a.x || a.y + a.height + 24 <= b.y || b.y + b.height + 24 <= a.y;
const inView = r => r.x >= SAFE.left && r.y >= SAFE.top && r.x + r.width <= SAFE.right && r.y + r.height <= SAFE.bottom;
const alone = it => assert.ok(it.nodes.every(node => apart(it.rect, node.rect)), JSON.stringify(it.rect));

test('with room in view it stands there, beside the page, and nothing is said', () => {
  const it = desk({ opener: { x: 40, y: 80, width: 340, height: 400 } });
  assert.deepEqual([it.rect.width, it.rect.height], [960, 640]);
  assert.ok(inView(it.rect), JSON.stringify(it.rect));
  alone(it);
  assert.deepEqual([it.notices.length, it.did], [0, []]);
});

test('with less room it takes the size of the page that opened it, still in view', () => {
  const it = desk({ opener: { x: 130, y: 112, width: 602, height: 402 } });
  assert.deepEqual([it.rect.width, it.rect.height], [602, 402]);
  assert.ok(inView(it.rect), JSON.stringify(it.rect));
  alone(it);
  assert.equal(it.rect.x, 756, 'right beside it');
  assert.equal(it.notices.length, 0);
});

test('with no room in view it stands closest to the page, over no card; the camera stays, and the notice leads there', () => {
  const it = desk({ opener: { x: 130, y: 112, width: 602, height: 402 }, others: [{ x: 760, y: 80, width: 640, height: 740 }, { x: 130, y: 540, width: 602, height: 280 }] });
  assert.equal(inView(it.rect), false);
  alone(it);
  assert.deepEqual(it.did, []);
  assert.equal(it.notices.length, 1);
  const [text, button, close] = it.notices[0].parts;
  assert.match(text, /^(?:위쪽|오른쪽|아래쪽|왼쪽) 화면 밖$/);
  assert.deepEqual([button.text, close], ['새 카드로 이동', 'close']);
  button.onclick();
  assert.deepEqual(it.did, ['notice leaves', 'camera to new']);
});

test('behind a card shown large it is always said, and the large view stays', () => {
  const it = desk({ opener: { x: 40, y: 80, width: 340, height: 400 }, large: 'page' });
  assert.deepEqual(it.did, []);
  assert.equal(it.notices.length, 1);
  assert.deepEqual([it.notices[0].parts[0], it.notices[0].parts[1].text], ['화면 밖', '새 카드로 이동']);
});

test('a card opened in front keeps its own way: the usual place, the camera follows, nothing is said', () => {
  const it = desk({ opener: { x: 130, y: 112, width: 602, height: 402 }, behind: false });
  assert.equal(it.card.options.placement, undefined);
  assert.equal(it.notices.length, 0);
});

test('it stands beside a group, not on it: open or folded, and also when the page that opened it is in the group', () => {
  const opener = { x: 60, y: 120, width: 300, height: 300 };
  const group = { frameId: 'g', cardIds: [], bounds: { x: 400, y: 80, width: 360, height: 700 } };
  const open = desk({ opener, frames: [group] });
  assert.ok(apart(open.rect, group.bounds), JSON.stringify(open.rect));
  assert.ok(inView(open.rect), JSON.stringify(open.rect));
  const folded = { ...group, collapsed: true };
  const it = desk({ opener, frames: [folded] });
  const drawn = EntityFrames.resolveEntityFrameDisplayRect(folded);
  assert.ok(apart(it.rect, drawn), JSON.stringify([it.rect, drawn]));
  const around = { frameId: 'h', cardIds: ['page'], bounds: { x: 30, y: 70, width: 620, height: 740 } };
  const inside = desk({ opener, frames: [around] });
  assert.ok(apart(inside.rect, around.bounds), JSON.stringify(inside.rect));
});

test('behind a card shown large the new card has its usual size: the close view of the large card does not count', () => {
  const it = desk({ opener: { x: 40, y: 80, width: 340, height: 400 }, large: 'page', closeUp: { zoom: 2, before: { pan: { x: 0, y: 0 }, zoom: 1 } } });
  assert.deepEqual([it.rect.width, it.rect.height], [960, 640]);
  alone(it);
});
