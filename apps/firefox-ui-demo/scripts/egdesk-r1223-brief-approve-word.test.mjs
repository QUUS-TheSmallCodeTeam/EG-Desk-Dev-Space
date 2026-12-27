// The button of a brief's approval card records a decision. Nothing starts from it, so its own word does not promise that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validateVisualBrief } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
const dir = new URL('../overlay/resources/', import.meta.url);

test("'승인하고 실행' is no longer the app's own word for a decision that runs nothing", () => {
  const with_ = readdirSync(dir).filter(name => name.endsWith('.mjs') && readFileSync(new URL(name, dir), 'utf8').includes('승인하고 실행'));
  assert.deepEqual(with_, []);
});

test('a brief that names no word for the button gets 승인, and one that does keeps its own', () => {
  const block = { id: 'ap', type: 'approval-receipt', title: '회신', headline: '바다산업에 회신', targetLabel: '바다산업', previewLines: ['금액 1,150만 원'] };
  const label = extra => validateVisualBrief({ id: 'b-1', title: '견적 회신', summary: '회신을 정합니다.', blocks: [{ ...block, ...extra }] }).brief.blocks[0].approveLabel;
  assert.equal(label({}), '승인');
  assert.equal(label({ approveLabel: '회신 보내기' }), '회신 보내기');
});
