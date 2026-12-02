// Lane TOKENS180 (round p batch 3): older off-identity tests compare the stylesheet with an old base commit. This lane moved
// five private 180ms tokens and two ontology durations to the shared tokens, so those tests first put the old literals
// back (exact reverse of the lane's edits) and then compare as before. Text without the new strings passes through unchanged.
export function undo180(text) {
  return String(text)
    .replace(/^(  --egdv-(?:t|a1|v5|v6|v7)-dur): var\(--egdv-dur\);/gm, '$1: 180ms;')
    .replace('wakes in the shared duration', 'wakes in 180ms')
    .replace('egdv-onto-open; animation-duration: var(--egdv-dur-fast);', 'egdv-onto-open; animation-duration: 160ms;')
    .replace('egdv-onto-log; animation-duration: var(--egdv-dur-fast);', 'egdv-onto-log; animation-duration: 140ms;');
}
