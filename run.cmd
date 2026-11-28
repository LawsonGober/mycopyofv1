@echo off
rem Start Agent Trace Viz: installs runtime dependencies on first run, then serves http://127.0.0.1:4325
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 23.6 or newer is required: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (call npm ci --omit=dev --no-audit --no-fund || (pause & exit /b 1))
node server\start.mjs
pause
