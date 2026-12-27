import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('checkWidgetBodyScrollOverflow: false suppresses widget_body_scroll_overflow in elements[]', () => {
  const res = auditVisualRegionGeometry(
    {
      cardId: 'C1',
      elements: [
        { id: 'wb1', role: 'widget-body', rect: { left: 0, top: 0, width: 100, height: 50 }, scrollHeight: 120, clientHeight: 50, contentItemCount: 1 },
      ],
    },
    { checkWidgetBodyScrollOverflow: false },
  );
  assert.equal(
    res.defects.some((d) => d.code === 'widget_body_scroll_overflow'),
    false,
    '2f-inline must honor checkWidgetBodyScrollOverflow: false just like 2f',
  );
});
