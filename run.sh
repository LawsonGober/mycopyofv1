#!/usr/bin/env sh
# Start Agent Trace Viz: installs runtime dependencies on first run, then serves http://127.0.0.1:4325
set -e
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 23.6 or newer is required: https://nodejs.org" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>23||(a===23&&b>=6)?0:1)' \
  || { echo "Node.js 23.6 or newer is required (found $(node --version))." >&2; exit 1; }
[ -d node_modules ] || npm ci --omit=dev --no-audit --no-fund
exec node server/start.mjs
