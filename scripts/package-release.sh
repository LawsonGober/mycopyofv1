#!/usr/bin/env bash
# Assemble a runnable release of the app from an already-built tree (run `npm run build` first).
#
#   scripts/package-release.sh <version> [out-dir]
#
# Writes <out-dir>/agent-trace-viz-<version>.tar.gz and .zip. Each holds the app without node_modules, the built web
# app, the redacted example logs, and run.sh / run.cmd launchers that install runtime dependencies on first start.
#
# If ANTHROPIC_API_KEY is set in the environment, it is written to app/.env inside the archive along with ATV_CLAUDE=1,
# so the release classifies sessions with no setup. Anyone holding the archive holds that key.
set -euo pipefail

version="${1:?usage: package-release.sh <version> [out-dir]}"
here="$(cd "$(dirname "$0")/.." && pwd)"           # app/
out="$(mkdir -p "${2:-$here/../release}" && cd "${2:-$here/../release}" && pwd)"
name="agent-trace-viz-$version"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
dest="$stage/$name"

[[ -f "$here/web/dist/index.html" ]] || { echo "No build in web/dist. Run npm run build first." >&2; exit 1; }

mkdir -p "$dest"
# Source plus build, minus dev-only and local state. Fixtures: only the redacted example logs the start screen lists.
tar -C "$here" \
  --exclude=node_modules --exclude=.env --exclude='.env.*' --exclude=.cache --exclude='*.tsbuildinfo' \
  --exclude=./fixtures --exclude=./web/test --exclude=./packages/*/test --exclude=./server/test \
  -cf - . | tar -C "$dest" -xf -
mkdir -p "$dest/fixtures"
cp -R "$here/fixtures/example-logs" "$dest/fixtures/"
cp "$here/.env.example" "$dest/.env.example"

if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
  {
    echo "# Written by the release workflow. This key belongs to the Agent Trace Viz team: don't share this archive."
    echo "ATV_CLAUDE=1"
    echo "ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY"
  } > "$dest/.env"
  chmod 600 "$dest/.env"
  echo "Included an API key in .env"
else
  echo "No ANTHROPIC_API_KEY set: the release ships without one (recipients copy .env.example to .env)." >&2
fi

cat > "$dest/run.sh" <<'EOF'
#!/usr/bin/env sh
# Start Agent Trace Viz: installs runtime dependencies on first run, then serves http://127.0.0.1:4325
set -e
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 23.6 or newer is required: https://nodejs.org" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>23||(a===23&&b>=6)?0:1)' \
  || { echo "Node.js 23.6 or newer is required (found $(node --version))." >&2; exit 1; }
[ -d node_modules ] || npm ci --omit=dev --no-audit --no-fund
exec node server/start.mjs
EOF
chmod +x "$dest/run.sh"

cat > "$dest/run.cmd" <<'EOF'
@echo off
rem Start Agent Trace Viz: installs runtime dependencies on first run, then serves http://127.0.0.1:4325
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 23.6 or newer is required: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (call npm ci --omit=dev --no-audit --no-fund || (pause & exit /b 1))
node server\start.mjs
pause
EOF
sed -i 's/$/\r/' "$dest/run.cmd"

cat > "$dest/RUN.md" <<EOF
# Agent Trace Viz $version

Needs Node.js 23.6 or newer (https://nodejs.org). Nothing else.

- macOS / Linux: \`./run.sh\`
- Windows: double-click \`run.cmd\`

The first start installs dependencies (about a minute); later starts are instant. The app opens at
http://127.0.0.1:4325 and lists sessions from \`~/.claude/projects\`, \`~/.codex/sessions\` and the bundled example
logs. Logs are read in place; only a short digest of each session you open is sent to the Claude API to label its
SWE tasks. Add log folders with \`ATV_LOGS=/path/a:/path/b ./run.sh\`.

$( [[ -n "${ANTHROPIC_API_KEY:-}" ]] && echo "An API key is already set up in \`.env\`. Please don't share this archive." \
   || echo "To turn on task labelling, copy \`.env.example\` to \`.env\` and add your Anthropic API key." )
EOF

rm -f "$out/$name.tar.gz" "$out/$name.zip"
tar -C "$stage" -czf "$out/$name.tar.gz" "$name"
(cd "$stage" && zip -qr "$out/$name.zip" "$name")
echo "Wrote $out/$name.tar.gz and $out/$name.zip"
