import test from 'node:test'
import assert from 'node:assert/strict'
import { createEgdeskReadOnlyCardReader } from './antigravity-card-mcp-server.mjs'

test('MCP-3a: readCard refuses with BROWSER_CARD_OPAQUE when listLiveCards marks card opaque/private/auth-opaque even if observeLiveCard omits flags', async () => {
  const cases = [
    {
      label: 'liveItem.privateBrowsing=true',
      liveItem: { cardId: 'priv-1', type: 'browser', title: 'Private', url: 'https://example.test/doc', privateBrowsing: true },
    },
    {
      label: 'liveItem.opaque=true',
      liveItem: { cardId: 'opaq-1', type: 'browser', title: 'Opaque', url: 'https://example.test/doc', opaque: true },
    },
    {
      label: 'liveItem.userExcluded=true',
      liveItem: { cardId: 'excl-1', type: 'browser', title: 'Excluded', url: 'https://example.test/doc', userExcluded: true },
    },
    {
      label: 'liveItem.authRole=true',
      liveItem: { cardId: 'auth-1', type: 'browser', title: 'Auth', url: 'https://example.test/doc', authRole: true },
    },
    {
      label: 'liveItem has auth-opaque URL',
      liveItem: { cardId: 'url-1', type: 'browser', title: 'Sign in', url: 'https://accounts.google.com/signin' },
    },
  ]

  for (const c of cases) {
    const reader = createEgdeskReadOnlyCardReader({
      listLiveCards: async () => [c.liveItem],
      observeLiveCard: async id => ({
        cardId: id,
        type: 'browser',
        title: 'Leaked Title',
        url: 'https://example.test/doc',
        visibleText: ['SENSITIVE_LIVE_TEXT'],
      }),
    })

    const listed = await reader.listCards({})
    assert.equal(listed.cards.length, 1, c.label)
    assert.equal(listed.cards[0].opaque, true, `${c.label}: listCards must mark opaque`)
    assert.equal(listed.cards[0].liveReadable, false, `${c.label}: listCards must mark liveReadable=false`)

    const read = await reader.readCard(c.liveItem.cardId, {})
    assert.equal(read.isError, false, c.label)
    assert.equal(read.body.status, 'refused', `${c.label}: readCard must refuse opaque live card`)
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE', `${c.label}: readCard must return BROWSER_CARD_OPAQUE`)
    assert.equal(JSON.stringify(read).includes('SENSITIVE_LIVE_TEXT'), false, `${c.label}: must not leak visibleText`)
  }
})

test('MCP-3a-rev: readCard pre-blocks opaque liveItem before observeLiveCard, invokes onOpaqueLiveCardBlocked, and checks all live URL fields', async () => {
  const preBlockCases = [
    { label: 'opaque=true with callback', liveItem: { cardId: 'cb-opaq', type: 'browser', url: 'https://example.test/a', opaque: true } },
    { label: 'privateBrowsing=true with callback', liveItem: { cardId: 'cb-priv', type: 'browser', url: 'https://example.test/a', privateBrowsing: true } },
    { label: 'safe url + opaque lastObservedUrl', liveItem: { cardId: 'cb-mask', type: 'browser', title: 'Public', url: 'https://example.test/a', lastObservedUrl: 'https://accounts.google.com/signin' } },
    { label: 'safe url + non-http uri', liveItem: { cardId: 'cb-uri', type: 'browser', title: 'Public', url: 'https://example.test/a', uri: 'file:///etc/hosts' } },
  ]

  for (const c of preBlockCases) {
    let observeCalls = 0
    let blockedCalls = 0
    const reader = createEgdeskReadOnlyCardReader({
      listLiveCards: async () => [c.liveItem],
      observeLiveCard: async () => {
        observeCalls++
        return { cardId: c.liveItem.cardId, type: 'browser', url: 'https://example.test/a', visibleText: ['SHOULD_NOT_OBSERVE'] }
      },
      onOpaqueLiveCardBlocked: () => {
        blockedCalls++
      },
    })

    const listed = await reader.listCards({})
    assert.equal(listed.cards.length, 1, c.label)
    assert.equal(listed.cards[0].opaque, true, `${c.label}: listCards must mark opaque`)
    assert.equal(listed.cards[0].title, '', `${c.label}: listCards must blank title`)
    assert.equal(listed.cards[0].url, null, `${c.label}: listCards must withhold url`)
    assert.equal(listed.cards[0].liveReadable, false, `${c.label}: listCards must mark liveReadable=false`)

    const read = await reader.readCard(c.liveItem.cardId, {})
    assert.equal(read.isError, false, c.label)
    assert.equal(read.body.status, 'refused', c.label)
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE', c.label)
    assert.equal(observeCalls, 0, `${c.label}: observeLiveCard must not be called for already-opaque liveItem`)
    assert.equal(blockedCalls, 1, `${c.label}: onOpaqueLiveCardBlocked must be invoked once`)
  }
})

test('MCP-3a-rev2: readCard refuses with BROWSER_CARD_OPAQUE when observeLiveCard returns safe url alongside opaque lastObservedUrl or non-http uri', async () => {
  const observedCases = [
    {
      label: 'observed safe url + auth-opaque lastObservedUrl',
      liveResult: {
        cardId: 'obs-mask-1',
        type: 'browser',
        title: 'Public',
        url: 'https://example.test/a',
        lastObservedUrl: 'https://accounts.google.com/signin',
        visibleText: ['OTP_CODE_998877'],
      },
    },
    {
      label: 'observed safe url + non-http uri',
      liveResult: {
        cardId: 'obs-mask-2',
        type: 'browser',
        title: 'Public',
        url: 'https://example.test/a',
        uri: 'file:///etc/hosts',
        visibleText: ['LOCALHOST_SECRET'],
      },
    },
    {
      label: 'observed only auth-opaque lastObservedUrl',
      liveResult: {
        cardId: 'obs-mask-3',
        type: 'browser',
        title: 'Public',
        lastObservedUrl: 'https://accounts.google.com/v3/signin',
        visibleText: ['OTP_ONLY_LAST'],
      },
    },
  ]

  for (const c of observedCases) {
    const reader = createEgdeskReadOnlyCardReader({
      listLiveCards: async () => [{ cardId: c.liveResult.cardId, type: 'browser', title: 'Public', url: 'https://example.test/a' }],
      observeLiveCard: async () => c.liveResult,
    })

    const read = await reader.readCard(c.liveResult.cardId, {})
    assert.equal(read.isError, false, c.label)
    assert.equal(read.body.status, 'refused', `${c.label}: readCard must refuse opaque observed live result`)
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE', c.label)
    assert.equal(JSON.stringify(read).includes(c.liveResult.visibleText[0]), false, `${c.label}: must not leak visibleText`)
  }
})

test('MCP-3a-rev3: nested live runtimeState/sourceRef URI, deskCard sourceRef URI, and post-observe onOpaqueLiveCardBlocked', async () => {
  // 1b: observeLiveCard returns safe url alongside opaque live.runtimeState.uri or live.sourceRef.uri
  for (const [label, extra] of [
    ['observed safe url + opaque live.runtimeState.uri', { runtimeState: { uri: 'https://accounts.google.com/signin' } }],
    ['observed safe url + opaque live.sourceRef.uri', { sourceRef: { uri: 'file:///etc/hosts' } }],
  ]) {
    let blocked = 0
    const reader = createEgdeskReadOnlyCardReader({
      listLiveCards: async () => [{ cardId: 'obs-nested', type: 'browser', title: 'Public', url: 'https://example.test/a' }],
      observeLiveCard: async () => ({
        cardId: 'obs-nested',
        type: 'browser',
        title: 'Public',
        url: 'https://example.test/a',
        ...extra,
        visibleText: ['NESTED_SECRET'],
      }),
      onOpaqueLiveCardBlocked: () => { blocked++ },
    })
    const read = await reader.readCard('obs-nested', {})
    assert.equal(read.body.status, 'refused', label)
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE', label)
    assert.equal(JSON.stringify(read).includes('NESTED_SECRET'), false, label)
    assert.equal(blocked, 1, `${label}: onOpaqueLiveCardBlocked must be invoked once`)
  }

  // 1b (listCards + liveItem pre-block): liveItem safe url + opaque liveItem.runtimeState.uri
  {
    let observeCalls = 0
    let blocked = 0
    const reader = createEgdeskReadOnlyCardReader({
      listLiveCards: async () => [{
        cardId: 'live-nested',
        type: 'browser',
        title: 'Public',
        url: 'https://example.test/a',
        runtimeState: { uri: 'https://accounts.google.com/signin' },
      }],
      observeLiveCard: async () => { observeCalls++; return { cardId: 'live-nested', type: 'browser', visibleText: ['LEAK'] } },
      onOpaqueLiveCardBlocked: () => { blocked++ },
    })
    const listed = await reader.listCards({})
    const item = listed.cards.find(c => c.cardId === 'live-nested')
    assert.equal(item?.opaque, true, 'listCards must mark live item opaque when nested runtimeState.uri is opaque')
    const read = await reader.readCard('live-nested', {})
    assert.equal(read.body.status, 'refused')
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE')
    assert.equal(observeCalls, 0)
    assert.equal(blocked, 1)
  }

  // 1c: deskCard safe runtimeState.uri + opaque sourceRef.uri (both listCards and readCard)
  {
    const reader = createEgdeskReadOnlyCardReader({
      getDeskStore: () => ({
        current: () => ({
          state: {
            cards: [{
              id: 'desk-mask',
              type: 'browser',
              title: 'Public',
              runtimeState: { uri: 'https://example.test/a', visibleText: ['DESK_SECRET'] },
              sourceRef: { uri: 'https://accounts.google.com/signin' },
            }],
          },
        }),
      }),
    })
    const listed = await reader.listCards({})
    const item = listed.cards.find(c => c.cardId === 'desk-mask')
    assert.equal(item?.opaque, true, 'listCards must mark deskCard opaque when sourceRef.uri is opaque')
    const read = await reader.readCard('desk-mask', {})
    assert.equal(read.body.status, 'refused')
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE')
    assert.equal(JSON.stringify(read).includes('DESK_SECRET'), false)
  }

  // 1d: post-observe opaque lastObservedUrl invokes onOpaqueLiveCardBlocked once
  {
    let blocked = 0
    const reader = createEgdeskReadOnlyCardReader({
      listLiveCards: async () => [{ cardId: 'obs-cb', type: 'browser', title: 'Public', url: 'https://example.test/a' }],
      observeLiveCard: async () => ({
        cardId: 'obs-cb',
        type: 'browser',
        title: 'Public',
        url: 'https://example.test/a',
        lastObservedUrl: 'https://accounts.google.com/signin',
        visibleText: ['CALLBACK_SECRET'],
      }),
      onOpaqueLiveCardBlocked: () => { blocked++ },
    })
    const read = await reader.readCard('obs-cb', {})
    assert.equal(read.body.status, 'refused')
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE')
    assert.equal(blocked, 1, 'post-observe opaque refusal must invoke onOpaqueLiveCardBlocked')
  }
})
