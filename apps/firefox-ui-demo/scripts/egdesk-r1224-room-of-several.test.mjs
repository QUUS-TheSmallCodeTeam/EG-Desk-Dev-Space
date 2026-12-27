// A conversation of several Agents: who answered is said once, and the time stands beside the name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js'), css = read('CSS/eg-desk-surface.uc.css');
const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };

test('an Agent that goes on with nobody between is named once a day; another Agent, my words or a copied block name it again', () => {
  const body = cut('              const goesOn = ', '              const parts = extractCodexResultLinks(message);');
  const grouped = (type, messages, index, copied = []) => new Function('thread', 'showProjectTag', 'message', 'previous', 'next', 'previousDelta', 'nextDelta', 'author', 'groupRole', 'codexMessageAuthorLabel', 'sharedPlacement', `${body}\nreturn [groupedWithPrevious, groupedWithNext];`)(
    { type }, false, messages[index], messages[index - 1] || null, messages[index + 1] || null, messages[index - 1] ? messages[index].createdAt - messages[index - 1].createdAt : Infinity, messages[index + 1] ? messages[index + 1].createdAt - messages[index].createdAt : Infinity,
    messages[index].authorName, message => message?.role, message => message?.authorName, { beforeMessageId: new Map(copied.map(id => [id, []])) });
  const at = (day, hour) => new Date(2026, 11, day, hour).getTime();
  const say = (id, authorName, createdAt, role = 'assistant') => ({ id, authorName, createdAt, role, boardMemberProfileId: role === 'assistant' ? authorName : undefined });
  const room = [say('a', '조율', at(24, 9)), say('b', '조율', at(24, 11)), say('c', '검토', at(24, 11)), say('d', '나', at(24, 12), 'user'), say('e', '나', at(24, 14), 'user'), say('f', '검토', at(24, 15)), say('g', '검토', at(25, 9))];
  assert.deepEqual(room.map((_, index) => grouped('group', room, index)), [[false, true], [true, false], [false, false], [false, false], [false, false], [false, false], [false, false]]);
  assert.deepEqual(grouped('group', room, 1, ['b']), [false, false]);
  assert.deepEqual(grouped('dm', room, 1), [false, false], 'a conversation of two is as it was');
});

test('the time and the record of an answer stand beside the name, not on an empty line under every answer', () => {
  assert.match(source, /if \(thread\.type === 'group' && message\.role === 'assistant' && roleLabel && meta\?\.parentNode === messageStack\) roleLabel\.appendChild\(meta\);\n\s*targetEl\.appendChild\(/);
  assert.match(css, /\.egd-codex-message-role:has\(> \.egd-codex-message-meta\) \{ display: flex;/);
});
