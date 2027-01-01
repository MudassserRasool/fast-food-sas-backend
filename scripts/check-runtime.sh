#!/bin/sh
# Run inside a started API container with its default non-root user.
set -eu
test "$(id -u)" != 0
test -s /app/logs/backend.jsonl
test -w /app/logs/backend.jsonl
test -w "${STORAGE_PATH:-/data/storage}"
node -e '
  (async () => {
    for (const route of ["health/live", "health"]) {
      const response = await fetch("http://127.0.0.1:" + (process.env.PORT || 3001) + "/api/v1/" + route, { signal: AbortSignal.timeout(5000) })
      console.log(route, response.status)
      if (!response.ok) process.exitCode = 1
    }
  })().catch(error => { console.error(error.message); process.exitCode = 1 })
'
