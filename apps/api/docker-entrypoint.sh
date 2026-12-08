#!/bin/sh
# Apply committed migrations before serving, retrying while Postgres comes up.
# The API itself starts even if the database is down (/health is liveness), but a
# container that cannot migrate has no business serving traffic.
set -eu

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  attempt=1
  until npx prisma migrate deploy; do
    if [ "$attempt" -ge 10 ]; then
      echo "migrations failed after ${attempt} attempts" >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
fi

exec node dist/main.js
