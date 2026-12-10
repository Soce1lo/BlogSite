#!/bin/sh
set -eu

# Upstream adapters require readable SQLite databases during initialization.
# Keep an empty, read-only schema so the core works before an integration exists.
empty=/opt/microlight/empty.sqlite
if [ ! -e "$OPENLIST_DB" ]; then export OPENLIST_DB="$empty"; fi
if [ ! -e "$BESZEL_DB" ]; then export BESZEL_DB="$empty"; fi
if [ ! -e "$JELLYFIN_DB" ]; then export JELLYFIN_DB="$empty"; fi

exec quartz-server "$@"
