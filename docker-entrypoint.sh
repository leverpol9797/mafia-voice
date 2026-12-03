#!/bin/sh
set -e

DATA="${DATA_DIR:-/data}"
mkdir -p "$DATA" 2>/dev/null || true
# Railway volumeها به‌صورت root mount می‌شوند؛ مالکیت را به کاربر node می‌دهیم.
chown -R node:node "$DATA" 2>/dev/null || true

exec su-exec node "$@"
