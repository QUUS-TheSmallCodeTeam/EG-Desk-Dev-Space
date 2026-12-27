import test from 'node:test'
import assert from 'node:assert/strict'
import { validateDeskArrangePayload } from '../helper/egdesk-desk-tools-http.mjs'

test('validateDeskArrangePayload blocks IPv4-embedded, NAT64, 6to4, and discard IPv6 SSRF URLs while allowing public URLs', () => {
  const blockedUrls = [
    'http://[::127.0.0.1]/',
    'http://[::10.0.0.1]/',
    'http://[::169.254.169.254]/latest/meta-data/',
    'http://[::192.168.1.1]/',
    'http://[0:0:0:0:0:0:7f00:1]/',
    'http://[::ffff:0:127.0.0.1]/',
    'http://[::ffff:0:169.254.169.254]/',
    'http://[64:ff9b::127.0.0.1]/',
    'http://[64:ff9b::169.254.169.254]/',
    'http://[64:ff9b:1::127.0.0.1]/',
    'http://[2002:7f00:0001::]/',
    'http://[2002:a9fe:a9fe::]/',
    'http://[100::1]/',
  ]

  for (const url of blockedUrls) {
    const openRes = validateDeskArrangePayload({ openCards: [{ kind: 'browser', url }] })
    assert.equal(openRes.ok, false, `openCards must block SSRF URL: ${url}`)
    assert.equal(openRes.reason, 'unsafe-browser-url', `expected unsafe-browser-url for ${url}`)

    const createRes = validateDeskArrangePayload({
      createCards: [{ kind: 'browser', url }],
      placements: [{ cardId: 'card-1', x: 0, y: 0 }],
    })
    assert.equal(createRes.ok, false, `createCards must block SSRF URL: ${url}`)
    assert.equal(createRes.reason, 'unsafe-browser-url', `expected unsafe-browser-url for createCards ${url}`)
  }

  const allowedUrls = [
    'https://example.com/docs',
    'http://[2606:2800:220:1:248:1893:25c8:1946]/',
    'http://[64:ff9b::93.184.216.34]/',
    'http://[2002:5db8:d822::]/',
  ]

  for (const url of allowedUrls) {
    const res = validateDeskArrangePayload({ openCards: [{ kind: 'browser', url }] })
    assert.equal(res.ok, true, `public URL must remain allowed: ${url} (got ${res.error || res.reason})`)
  }
})
