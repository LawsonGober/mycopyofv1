// Images a step carries (pasted into a prompt, or returned by a tool), as thumbnails; one opens full size in a dialog.
// The images come from the log itself (data URLs); nothing is fetched.
import { useEffect, useRef, useState } from 'react';
import type { ImageRef } from '@atv/model';
import { CertaintyLabel } from './Certainty.tsx';
import './image-strip.css';

export function ImageStrip({ images: all, title, id }: { images: ImageRef[]; title: string; id: string }) {
  // only images the log embeds can be shown; linked ones (and ones too big to hold) have no data
  const images = all.filter((im): im is ImageRef & { dataUrl: string } => !!im.dataUrl);
  const [open, setOpen] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open !== null && !d.open) d.showModal();
    if (open === null && d.open) d.close();
  }, [open]);
  if (!images.length) return null;
  const current = open !== null ? images[open] : null;
  return (
    <section aria-labelledby={id}>
      <h3 id={id}>
        {title} ({images.length}) <CertaintyLabel always c="Recorded" />
      </h3>
      <ul className="img-strip">
        {images.map((im, i) => (
          <li key={i}>
            <button className="img-thumb" onClick={() => setOpen(i)} aria-label={`Open image ${i + 1} of ${images.length} full size`}>
              <img src={im.dataUrl} alt={`Image ${i + 1} of ${images.length}`} loading="lazy" />
            </button>
          </li>
        ))}
      </ul>
      <dialog
        ref={dialog}
        className="img-dialog"
        aria-label={current ? `Image ${open! + 1} of ${images.length}` : 'Image'}
        onClose={() => setOpen(null)}
        onClick={(e) => e.target === dialog.current && setOpen(null)}
        onKeyDown={(e) => {
          // The step drawer listens for Escape and arrows too; inside the dialog they belong to the dialog.
          e.stopPropagation();
          if (open === null) return;
          if (e.key === 'ArrowRight' && open < images.length - 1) setOpen(open + 1);
          if (e.key === 'ArrowLeft' && open > 0) setOpen(open - 1);
        }}
      >
        {current && (
          <figure>
            <img src={current.dataUrl} alt={`Image ${open! + 1} of ${images.length}, full size`} />
            <figcaption>
              <span>
                Image {open! + 1} of {images.length} · {current.mediaType ?? 'image'}
                {current.width && current.height ? ` · ${current.width} × ${current.height}` : ''}
                {images.length > 1 && ' · ← → to move'}
              </span>
              <button className="img-close" onClick={() => setOpen(null)}>
                Close
              </button>
            </figcaption>
          </figure>
        )}
      </dialog>
    </section>
  );
}
