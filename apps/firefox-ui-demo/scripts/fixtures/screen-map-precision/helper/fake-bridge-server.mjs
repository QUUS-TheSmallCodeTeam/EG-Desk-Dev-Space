import { openItemStore } from './fake-store.mjs'
import { createInjectHttp } from './fake-inject-http.mjs'
import { createAliasHttp } from './fake-alias-http.mjs'
import { createFarHttp } from './fake-far-http.mjs'
let itemStore = null
function boot(db) {
  itemStore = openItemStore(db)
}
const handleInject = createInjectHttp({
  store: () => itemStore,
  port: 1,
})
const service = makeService({ store: itemStore })
const handleAlias = createAliasHttp({ service })
const wrapper = makeWrapper({ service })
const handleFar = createFarHttp({ other: wrapper })
