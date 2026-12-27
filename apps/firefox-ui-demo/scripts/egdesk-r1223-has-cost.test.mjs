import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// Gecko keeps every compound inside :has() that names no class, id or tag in one list,
// and holds each inserted or removed element against that whole list. 297 of ours read
// `:has(:is(.a, .b))`: one chat list of 131 rooms (1,860 elements) took 0.5s to put in
// and 0.5s to take out. `:has(.a, .b)` matches the same elements with the same weight.
const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const close = (text, at) => { for (let i = at, depth = 0, quote = ''; i < text.length; i++) { const ch = text[i]; if (quote) { if (ch === quote) quote = ''; continue } if (ch === '"' || ch === "'") quote = ch; else if (ch === '(' || ch === '[') depth++; else if ((ch === ')' || ch === ']') && --depth === 0) return i } throw new Error(`unbalanced at ${at}`) }
/** The compounds of a selector list: `> .a .b:is(.c, .d), .e` gives `.a`, `.b:is(.c, .d)`, `.e`. */
const compounds = text => { const out = []; let now = ''; for (let i = 0; i < text.length; i++) { const ch = text[i]; if (ch === '(' || ch === '[') { const end = close(text, i); now += text.slice(i, end + 1); i = end } else if (/[\s>+~,]/.test(ch)) { if (now) out.push(now); now = '' } else now += ch } if (now) out.push(now); return out }
const names = compound => { let bare = ''; for (let i = 0; i < compound.length; i++) { if (compound[i] === '(' || compound[i] === '[') { i = close(compound, i); bare += ' ' } else bare += compound[i] } return /[.#]/.test(bare) || /^[a-z]/i.test(bare) }
const inside = text => { const out = []; for (let at = text.indexOf(':has('); at >= 0; at = text.indexOf(':has(', at + 5)) out.push(...compounds(text.slice(at + 5, close(text, at + 4)))); return out }

test('a :has() rule names what it looks for, so putting a card or a list on the Desk stays quick', () => {
  assert.deepEqual(inside('.a:has(:is(.b, .c)) .d:has(> .e:not([hidden]), + button)'), [':is(.b, .c)', '.e:not([hidden])', 'button'])
  assert.deepEqual([':is(.b, .c)', '.e:not([hidden])', 'button', '[aria-expanded="true"]'].map(names), [false, true, true, false])
  const all = inside(css)
  assert.ok(all.length > 900, `the stylesheet's :has() rules were read (${all.length})`)
  // The window-dot rule stands twice in the part of the file other tests keep byte for byte.
  assert.deepEqual([...new Set(all.filter(compound => !names(compound) && /^:is\(\s*[.#]/.test(compound)))], [':is(.egd-card-dot, button):focus-visible'], 'write :has(:is(.a, .b)) as :has(.a, .b)')
  // An attribute is looked up by its own name. What names nothing at all stays as few as it is.
  const nameless = all.filter(compound => !names(compound) && !compound.startsWith('['))
  assert.ok(nameless.length <= 14, `${nameless.length} compounds name nothing: ${[...new Set(nameless)].join(' | ')}`)
})
