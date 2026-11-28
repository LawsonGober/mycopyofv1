// Scaffold a new view: npm run new-view -- <id> "<Title>"
//
// Writes web/src/views/<id>/ with a manifest (view.ts), a placeholder component and an empty stylesheet. The
// registry finds the folder by itself, so the view is listed, routed and checked for accessibility with no other
// edits. Fill in `pain` and `tasks` in view.ts (the console complains until you do), then build the component.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const viewsDir = path.resolve(here, '../web/src/views');

const [id, title] = process.argv.slice(2);
if (!id || !title) {
  console.error('Usage: npm run new-view -- <id> "<Title>"\n  e.g. npm run new-view -- refactor "Refactors"  (name what it shows within its SWE task, not a question)');
  process.exit(1);
}
if (!/^[a-z][a-z0-9-]*$/.test(id)) {
  console.error(`The id becomes the folder and the URL segment: use lowercase letters, digits and dashes (got "${id}").`);
  process.exit(1);
}
const dir = path.join(viewsDir, id);
if (fs.existsSync(dir)) {
  console.error(`web/src/views/${id}/ already exists.`);
  process.exit(1);
}

// after every existing view in the sidebar
const orders = fs
  .readdirSync(viewsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(viewsDir, d.name, 'view.ts')))
  .map((d) => Number(fs.readFileSync(path.join(viewsDir, d.name, 'view.ts'), 'utf8').match(/^\s*order:\s*(\d+)/m)?.[1] ?? 0));
const order = (Math.max(0, ...orders) / 10 + 1) * 10;

const Name = id.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
const q = JSON.stringify(title).slice(1, -1).replace(/'/g, "\\'");

const files: Record<string, string> = {
  'view.ts': `// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts.
import { SquareDashed } from 'lucide-react';
import { defineView } from '../define.ts';
import { ${Name}View } from './${Name}View.tsx';

export default defineView({
  id: '${id}',
  order: ${order},
  icon: SquareDashed, // any icon from lucide-react
  title: '${q}',
  pain: 'TODO: the developer pain point this view addresses.',
  tasks: [], // the SWE tasks it is listed under (keys of SWE_TASKS in @atv/model, e.g. ['debug']), or 'cross'
  builtFrom: [],
  component: ${Name}View,
  // relevance: (s, task) => ({ state: 'available', why: '…' }), // LLM-HOOK 2 in ../define.ts; omitted = always shown
});
`,
  [`${Name}View.tsx`]: `// ${title}
//
// Sketch the layout here, as the other views do, before building it.
// Read everything from useSession(); never parse the log in a view. Reference steps with <StepChip>, label
// certainty with <CertaintyLabel>. Shared panels and their classes are in ../shared/.
import { useSession } from '../../lib/load.ts';
import { ViewFrame } from '../ViewFrame.tsx';
import '../shared/panels.css';
import './${id}.css';

export function ${Name}View() {
  const { session: s } = useSession();
  return (
    <ViewFrame id="${id}">
      <section className="card" aria-labelledby="${id}-h">
        <h2 id="${id}-h">This session</h2>
        <p className="muted">{s.events.length.toLocaleString()} steps.</p>
      </section>
    </ViewFrame>
  );
}
`,
  [`${id}.css`]: `/* The ${title} view. Colours come from tokens.css; status is always a word, colour only reinforces it. */\n`,
};

fs.mkdirSync(dir);
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
console.log(`Created web/src/views/${id}/ (${Object.keys(files).join(', ')}).`);
console.log(`Next: fill in pain and tasks in view.ts, then npm run dev and open the "${title}" tab.`);
