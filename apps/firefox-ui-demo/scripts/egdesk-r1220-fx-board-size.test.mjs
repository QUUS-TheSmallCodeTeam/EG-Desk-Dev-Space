import test from 'node:test';
import assert from 'node:assert/strict';
import { syncCollapsedCardRestoreSize, restoreCardGeometry, syncMinimizedCardTileDom } from '../overlay/resources/EGDeskCardMinimize.sys.mjs';

for (const [bound, width, height] of [['min',310,220],['max',630,480]]) {
  test(`expanded dimensions honor a resized ${bound} constraint on both axes`, () => {
    let snapshot;
    const card = { style: {}, setAttribute: (_,v) => { snapshot = JSON.parse(v); },
      _egdMinimizedRestoreGeometry: { width:'460px', height:'320px', [bound+'Width']:'460px', [bound+'Height']:'320px' } };
    assert.ok(syncCollapsedCardRestoreSize(card,{ width,height }));
    assert.ok(restoreCardGeometry(card));
    assert.equal(card.style[bound+'Width'],width+'px');
    assert.equal(snapshot[bound+'Height'],height+'px');
  });
}
test('one-axis resize keeps the other axis and non-pixel limits intact', () => {
  const card = { style: {}, _egdMinimizedRestoreGeometry: { width:'460px',height:'320px',minWidth:'80%',maxWidth:'640px',minHeight:'320px' } };
  assert.ok(syncCollapsedCardRestoreSize(card,{ width:310 }));
  assert.ok(restoreCardGeometry(card));
  assert.deepEqual(card.style,{width:'310px',height:'320px',minWidth:'80%',maxWidth:'640px',minHeight:'320px'});
});
test('collapsed inline resize is preserved, but the 96px tile never becomes the saved geometry', () => {
  const card = { style: { width:'460px',height:'320px' } };
  syncMinimizedCardTileDom(card,null,{collapsed:true});
  card.style.width = '310px'; card.style.height = '220px';
  syncMinimizedCardTileDom(card,null,{collapsed:false});
  assert.equal(card.style.width,'310px'); assert.equal(card.style.height,'220px');
  syncMinimizedCardTileDom(card,null,{collapsed:true});
  card.style.width = card.style.height = '96px';
  syncMinimizedCardTileDom(card,null,{collapsed:true});
  syncMinimizedCardTileDom(card,null,{collapsed:false});
  assert.equal(card.style.width,'310px'); assert.equal(card.style.height,'220px');
});
test('explicit logical restore size beats unchanged inline style', () => {
  const card = { style: { width:'460px',height:'320px' } };
  syncMinimizedCardTileDom(card,null,{collapsed:true});
  syncCollapsedCardRestoreSize(card,{width:630,height:480});
  syncMinimizedCardTileDom(card,null,{collapsed:false});
  assert.equal(card.style.width,'630px'); assert.equal(card.style.height,'480px');
});
