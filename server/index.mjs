// @atv/server: localhost-only API for the web app. Mounted as Vite middleware in dev and preview, and by start.mjs
// in front of the built app.
//   GET /api/projects · /api/project?root= · /api/tree?root= · /api/file?root=&rel= · /api/dependents?root=&files=
//   GET /api/knowledge?root=[&config=] (the project's CLAUDE.md, AGENTS.md and memory files, and what each session did with them)
//   GET /api/library · /api/log?source=&id= · /api/prices · POST /api/prices/refresh (opt-in)
//   GET /api/profile/status · POST /api/profile (asks Claude what kind of work a session was; off unless ATV_CLAUDE=1)
//   POST /api/judge-tests (asks Claude whether changed expected values follow the spec; same switch)
import { loadDotEnv } from './env.mjs';
import { libraryMiddleware } from './library.mjs';
import { projectsMiddleware } from './projects.mjs';
import { profileMiddleware } from './profile.mjs';
import { judgeMiddleware } from './judge.mjs';
import { knowledgeMiddleware } from './knowledge.mjs';

export { sourceRoots, listSessions, resolveLog, claudeProjectLabel } from './library.mjs';
export { canon, listProjects, priceRefreshAllowed } from './projects.mjs';
export { isLocal, redactHomePath } from './guard.mjs';
export { classifyDigest, profileMiddleware, profileSettings, DEFAULT_MODEL } from './profile.mjs';
export { projectKnowledge, knowledgeFiles } from './knowledge.mjs';
export { judgeItems, judgeMiddleware, judgeMessage } from './judge.mjs';
export { loadDotEnv, ENV_FILE } from './env.mjs';

// app/.env (git-ignored) holds local settings and secrets, e.g. ANTHROPIC_API_KEY and ATV_CLAUDE=1. Loaded once,
// before any route reads process.env; variables set in the shell win.
const fromFile = loadDotEnv();
if (fromFile.length) console.log(`[atv] read ${fromFile.join(', ')} from app/.env`);

/** One Connect-style middleware for every /api route. */
export function apiMiddleware(req, res, next) {
  profileMiddleware(req, res, () => judgeMiddleware(req, res, () => libraryMiddleware(req, res, () => knowledgeMiddleware(req, res, () => projectsMiddleware(req, res, next)))));
}
