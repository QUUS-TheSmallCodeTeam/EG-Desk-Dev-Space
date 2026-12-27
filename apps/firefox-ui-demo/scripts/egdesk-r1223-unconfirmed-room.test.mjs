import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

test('the button that asks again stands on the same edge as the notice under it, on the side of the words just sent', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-unconfirmed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><html class="egd-design-virtual"><style>${css}</style>
    <div class="egd-codex-messages" style="width:418px"><button class="egd-codex-chip" data-testid="chat-reconcile" data-chat-notice="message" data-under="user">A</button>
    <div class="egd-codex-error egd-codex-send-notice" data-testid="chat-send-notice" data-chat-notice="message" data-under="user"><span>B</span></div></div></html>`);
  const [button, notice] = await withHeadlessGecko(async session => {
    await session.navigate(`file://${file}`);
    return session.call(() => ['chat-reconcile', 'chat-send-notice'].map(id => document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect().right));
  });
  assert.ok(button > 0 && Math.abs(button - notice) < 0.1, `${button} ${notice}`);
});
