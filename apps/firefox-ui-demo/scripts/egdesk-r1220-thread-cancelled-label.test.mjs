import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ucJsPath = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const ucJs = fs.readFileSync(ucJsPath, 'utf8');

test('codexRunLabel returns 취소됨 for terminal cancelled runs instead of falling back to 응답 중', () => {
  const match = ucJs.match(/  function codexRunLabel\(run\) \{([^]*?)\n  \}/);
  assert.ok(match, 'codexRunLabel must exist');
  const codexRunLabel = new Function('run', 'ChatState', 'state', match[1]);
  const uiState = { codex: { connected: true } };

  assert.equal(codexRunLabel({ status: 'cancelled' }, ChatState, uiState), '취소됨');
  assert.equal(codexRunLabel({ status: 'cancelled', localHistory: true }, ChatState, uiState), '취소됨');
  assert.equal(codexRunLabel({ status: 'interrupted' }, ChatState, uiState), '중지됨');
  assert.equal(codexRunLabel({ status: 'failed' }, ChatState, uiState), '실행 실패');
  assert.equal(codexRunLabel({ status: 'running' }, ChatState, uiState), '응답 중');
  assert.equal(codexRunLabel({ status: 'unknown' }, ChatState, uiState), '응답 중', 'unknown must not be mislabeled as cancelled');
});
