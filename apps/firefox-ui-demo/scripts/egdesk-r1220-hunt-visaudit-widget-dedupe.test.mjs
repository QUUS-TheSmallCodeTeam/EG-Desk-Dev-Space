import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('same widget-body in elements[] and widgetContainers[] does not emit duplicate overflow or collapsed defects', () => {
  const res = auditVisualRegionGeometry({
    cardId: 'C1',
    elements: [
      { id: 'wb1', role: 'widget-body', rect: { left: 0, top: 0, width: 100, height: 0 }, scrollHeight: 120, clientHeight: 50, contentItemCount: 0 },
    ],
    widgetContainers: [
      { id: 'wb1', kind: 'widget-body', isWidgetCardBody: true, rect: { left: 0, top: 0, width: 100, height: 0 }, scrollHeight: 120, clientHeight: 50, contentItemCount: 0, fromSnapshot: true },
    ],
  });
  const overflowDefects = res.defects.filter((d) => d.code === 'widget_body_scroll_overflow' && d.elementId === 'wb1');
  const collapsedDefects = res.defects.filter((d) => d.code === 'empty_or_collapsed_widget' && d.elementId === 'wb1');
  assert.equal(overflowDefects.length, 1, 'widget_body_scroll_overflow must be deduplicated across elements[] and widgetContainers[]');
  assert.equal(collapsedDefects.length, 1, 'empty_or_collapsed_widget must be deduplicated across elements[] and widgetContainers[]');
});
