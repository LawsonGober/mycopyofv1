// Every /api request must come from this machine: the Host header must name localhost (which blocks DNS rebinding,
// where a hostile page points its own domain at 127.0.0.1), and a cross-origin request must come from a localhost
// page. Applied to every endpoint, the library included.

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLocal(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!LOCAL_HOSTS.has(host)) return false;
  const origin = req.headers.origin;
  if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)) return false;
  return true;
}

export function json(res, body, status = 200) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** Shown instead of a personal path: /home/<user>, /Users/<user> and C:/Users/<user> become ~. */
export function redactHomePath(p) {
  if (!p) return p;
  return String(p).replace(/^\/(home|Users)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+(?=[\\/]|$)/i, '~');
}
