# Agent Trace Viz v0.1.0-build.20261123.1

Needs Node.js 23.6 or newer (https://nodejs.org). Nothing else.

- macOS / Linux: `./run.sh`
- Windows: double-click `run.cmd`

The first start installs dependencies (about a minute); later starts are instant. The app opens at
http://127.0.0.1:4325 and lists sessions from `~/.claude/projects`, `~/.codex/sessions` and the bundled example
logs. Logs are read in place; only a short digest of each session you open is sent to the Claude API to label its
SWE tasks. Add log folders with `ATV_LOGS=/path/a:/path/b ./run.sh`.

An API key is already set up in `.env`. Please don't share this archive.
