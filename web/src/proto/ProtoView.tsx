// One prototype task page (#119): its title, the page's picture, and the layered panel the picture opens. The panel's
// stack lives here, so every mark on the page that is in the stack is drawn selected.
import { useEffect, useState } from 'react';
import { useSession } from '../lib/load.ts';
import { useReview } from '../views/shared/review.ts';
import { CostPage, costNode, useSpend } from './CostPage.tsx';
import { DebugPage, debugNode, useBugModel } from './DebugPage.tsx';
import { FeaturePage, featureNode, useGrid } from './FeaturePage.tsx';
import { Panel, type PanelNode } from './Panel.tsx';
import { PROTO_PAGES, type ProtoId } from './proto.ts';
import { ReviewPage, reviewNode } from './ReviewPage.tsx';
import './proto.css';

export function ProtoView({ id }: { id: ProtoId }) {
  const page = PROTO_PAGES.find((p) => p.id === id)!;
  const { sessionKey } = useSession();
  const [stack, setStack] = useState<string[]>([]);
  const review = useReview();
  const grid = useGrid();
  const bugs = useBugModel();
  const spend = useSpend();
  useEffect(() => setStack([]), [id, sessionKey]);
  // on wide screens the page makes room for the panel, so the picture stays in view
  useEffect(() => {
    document.body.classList.toggle('pp-open', stack.length > 0);
    return () => document.body.classList.remove('pp-open');
  }, [stack.length]);

  const resolve = (nid: string, push: (x: string) => void): PanelNode =>
    id === 'proto-feature' ? featureNode(nid, push, grid) : id === 'proto-debug' ? debugNode(nid, push, bugs) : id === 'proto-review' ? reviewNode(nid, push, review) : costNode(nid, push, spend);
  const Page = id === 'proto-feature' ? FeaturePage : id === 'proto-debug' ? DebugPage : id === 'proto-review' ? ReviewPage : CostPage;
  const I = page.icon;

  return (
    <div className="pp">
      <header className="view-head compact pp-title">
        <h1 id="view-title">
          <I size={22} style={{ color: page.color }} aria-hidden /> {page.title}
        </h1>
        <span className="pp-proto">Prototype</span>
      </header>
      <Page selected={stack} open={setStack} />
      {stack.length > 0 && <Panel stack={stack} setStack={setStack} resolve={resolve} />}
    </div>
  );
}
