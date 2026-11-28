// Home-directory redaction, applied to the raw text before anything is parsed, so no view, export or raw-record
// panel can show a personal path. /home/<user>, /Users/<user> and C:\Users\<user> become ~, as do the dashed
// project-folder names Claude Code derives from them (-home-<user>-…).

// A path may follow an escaped newline or tab inside a JSON string ("…\n/home/a/…"), which the lookbehind allows.
const POSIX = /(?:(?<=\\[ntr])|(?<![\w.-]))\/(?:home|Users)\/([^/\s"'\\:]+)(?=[/"'\s\\:),;]|$)/g;
// In JSON text a Windows backslash is escaped, so C:\Users\a appears as C:\\Users\\a.
const WIN = /(?:(?<=\\[ntr])|(?<![\w]))[A-Za-z]:(\\\\|\\|\/)Users\1([^\\/\s"':]+)(?=\1|["'\s:),;]|$)/g;

export function redactHome(text: string): { text: string; count: number; users: string[] } {
  let count = 0;
  const users = new Set<string>();
  let out = text.replace(POSIX, (_m, user: string) => {
    users.add(user);
    count++;
    return '~';
  });
  out = out.replace(WIN, (_m, _sep: string, user: string) => {
    users.add(user);
    count++;
    return '~';
  });
  for (const u of users) {
    const esc = u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`-(?:home|Users)-${esc}(?=-|["/\\s]|$)`, 'g'), () => {
      count++;
      return '-~';
    });
  }
  return { text: out, count, users: [...users] };
}
