// Lane TOKENS180 (round p batch 3) and Z-C3 (round z): older off-identity tests compare the stylesheet with an old base commit.
// This helper puts the old literals back (exact reverse of those unflagged edits) and then compares as before.
// Text without the new strings passes through unchanged.
export function undoDrawerBlurOnly(text) {
  return String(text)
    .replace(
      '.egd-frosted {\n' +
      '  background: var(--egd-frosted-bg);\n' +
      '  backdrop-filter: none;\n' +
      '  -webkit-backdrop-filter: none;\n' +
      '  border: var(--egd-frosted-border);\n' +
      '  box-shadow: var(--egd-frosted-shadow);\n' +
      '}\n\n' +
      '/* Apply drawer/frosted backdrop blur only while open (no blur when hidden or closing). */\n' +
      '.egd-frosted:where(:not(.egd-hud-hidden, .egd-closing, [hidden], [aria-hidden="true"], [data-closing="true"])) {\n' +
      '  backdrop-filter: blur(16px) saturate(160%);\n' +
      '  -webkit-backdrop-filter: blur(16px) saturate(160%);\n' +
      '}',
      '.egd-frosted {\n' +
      '  background: var(--egd-frosted-bg);\n' +
      '  backdrop-filter: blur(16px) saturate(160%);\n' +
      '  -webkit-backdrop-filter: blur(16px) saturate(160%);\n' +
      '  border: var(--egd-frosted-border);\n' +
      '  box-shadow: var(--egd-frosted-shadow);\n' +
      '}',
    )
    .replace(
      '.egd-hud-hidden {\n' +
      '  transform: translateX(calc(100% + 20px));\n' +
      '  opacity: 0;\n' +
      '  pointer-events: none;\n' +
      '  backdrop-filter: none;\n' +
      '  -webkit-backdrop-filter: none;\n' +
      '}',
      '.egd-hud-hidden {\n' +
      '  transform: translateX(calc(100% + 20px));\n' +
      '  opacity: 0;\n' +
      '  pointer-events: none;\n' +
      '}',
    );
}

export function undo180(text) {
  return undoDrawerBlurOnly(text)
    .replace(/^(  --egdv-(?:t|a1|v5|v6|v7)-dur): var\(--egdv-dur\);/gm, '$1: 180ms;')
    .replace('wakes in the shared duration', 'wakes in 180ms')
    .replace('egdv-onto-open; animation-duration: var(--egdv-dur-fast);', 'egdv-onto-open; animation-duration: 160ms;')
    .replace('egdv-onto-log; animation-duration: var(--egdv-dur-fast);', 'egdv-onto-log; animation-duration: 140ms;');
}
