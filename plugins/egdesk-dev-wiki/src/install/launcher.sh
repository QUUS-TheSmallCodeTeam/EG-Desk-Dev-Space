#!/bin/sh
case ${1:-} in hook|hook-agy) hook=1 ;; *) hook= ;; esac
[ -n "$hook" ] && [ "${EGDESK_DEV_WIKI_HOOKS:-}" = off ] && exit 0
base=$(CDPATH='' cd "$(dirname "$0")/.." 2>/dev/null && pwd -P)
bin="$base/current/release/plugins/egdesk-dev-wiki/bin"
# Resolve current once. A new activation cannot change imports in this invocation.
resolved=$(CDPATH='' cd "$bin" 2>/dev/null && pwd -P)
# 거두다 남은 코드에는 current가 없다. 안내한 같은 명령으로 마저 지울 수 있게 남은 판을 부른다.
if [ -z "$resolved" ] && [ "${1:-}" = release ]; then
  for bin in "$base"/releases/*/plugins/egdesk-dev-wiki/bin; do
    [ -n "$resolved" ] || resolved=$(CDPATH='' cd "$bin" 2>/dev/null && pwd -P)
  done
fi
if [ -n "$base" ] && [ -n "$resolved" ] && [ -x "$base/node" ]; then
  if [ -n "$hook" ]; then
    "$base/node" --no-warnings "$resolved/managed-hook.mjs" "$@" 2>/dev/null
    exit 0
  fi
  if [ "${1:-}" = hook-team-wake ] && [ ! -r "$resolved/../src/team-rewake.mjs" ]; then exit 0; fi
  exec "$base/node" --no-warnings "$resolved/egdesk-dev-wiki.mjs" "$@"
fi
[ -n "$hook" ] && exit 0
[ "${1:-}" = hook-team-wake ] && exit 0
echo '개발 위키 실행 파일을 찾을 수 없어요. EG-Desk 저장소에서 plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki release doctor를 실행해 주세요.' >&2
exit 1
