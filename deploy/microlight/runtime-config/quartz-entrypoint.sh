#!/bin/sh
set -eu

# Both modes update the same release pointer, policy and snapshot.
exec 9>"$QUARTZ_JOURNAL_DIR/quartz-build.lock"
if ! flock --nonblock 9; then
    echo "Quartz already holds the build lock." >&2
    exit 1
fi

# The upstream snapshot and control socket writers copy the directory owner.
chown 1000:1000 "$QUARTZ_JOURNAL_DIR"
chmod 700 "$QUARTZ_JOURNAL_DIR"
policy="$QUARTZ_JOURNAL_DIR/content-policy.json"
if [ ! -f "$policy" ] || [ ! -s "$policy" ] || [ -L "$policy" ]; then
    echo "Missing or invalid Quartz content policy: $policy" >&2
    exit 1
fi
chown 1000:1000 "$policy"
chmod 600 "$policy"

# The static emitter preserves source modes, including those from private
# archive extraction. Nginx serves these distributable assets as another UID.
umask 022
find ./quartz/static -type d -exec chmod a+rx {} +
find ./quartz/static -type f -exec chmod a+r {} +

exec node ./quartz/bootstrap-cli.mjs build "$@"
