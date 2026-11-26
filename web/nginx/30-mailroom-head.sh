#!/bin/sh
# Run by the nginx image's entrypoint before nginx starts. On an instance that is not production
# (MAILROOM_DEPLOY_ENV, the API's own variable, given to this container too), nginx serves the
# staging manifest and icons under production's URLs, so a browser that reads index.html's links
# before the page has run (Firefox on Android) installs it as Mailroom staging. Only the suffix
# chosen here reaches the file, never the variable's value.
set -eu

env=$(printf '%s' "${MAILROOM_DEPLOY_ENV:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
case "$env" in
  '' | production | development) suffix='' ;;
  *) suffix='-staging' ;;
esac
printf 'map "" $mailroom_head { default "%s"; }\n' "$suffix" > "${MAILROOM_HEAD_CONF:-/tmp/mailroom-head.conf}"
