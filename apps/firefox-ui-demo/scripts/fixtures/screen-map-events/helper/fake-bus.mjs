const broadcast = event => sink.push(event)
export const FX_SSE_EVENT = 'fx.gamma'
export function announce(sink) {
  broadcast({ type: 'fx.alpha', n: 1 })
  sink.emit({
    type: 'fx.beta',
    label: 'b',
  })
  broadcast({ type: FX_SSE_EVENT })
  broadcast({ type: 'fx.orphan' })
  broadcast({ type: 'fx.guard' })
  broadcast({ type: 'fx.nohandler-here' })
}
const wrapped = { broadcast: frame => broadcast(frame) }
