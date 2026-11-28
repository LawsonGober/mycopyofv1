// Images in prompts and tool results. Their text form is just "[image]" (asText), but they cost tokens by pixel size,
// so the Costs view needs each one's size. Claude Code logs the size it sent the model; otherwise the size is read from
// the image's own header (PNG, JPEG, GIF, WebP). Platform-neutral: atob only, no Buffer.
import type { ImageRef } from '@atv/model';

/** Pixel size from the start of an encoded image, or null when the format isn't one we read. */
export function headerSize(b: Uint8Array): { width: number; height: number } | null {
  const u16be = (i: number) => (b[i] << 8) | b[i + 1];
  const u16le = (i: number) => b[i] | (b[i + 1] << 8);
  const u24le = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const u32be = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const tag = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  // PNG: signature, then the IHDR chunk holds width and height
  if (b.length >= 24 && b[0] === 0x89 && tag(1, 'PNG') && tag(12, 'IHDR')) return { width: u32be(16), height: u32be(20) };
  // GIF: logical screen size, little-endian
  if (b.length >= 10 && tag(0, 'GIF8')) return { width: u16le(6), height: u16le(8) };
  // WebP: three chunk kinds
  if (b.length >= 30 && tag(0, 'RIFF') && tag(8, 'WEBP')) {
    if (tag(12, 'VP8X')) return { width: 1 + u24le(24), height: 1 + u24le(27) };
    if (tag(12, 'VP8 ')) return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    if (tag(12, 'VP8L')) return { width: 1 + (b[21] | ((b[22] & 0x3f) << 8)), height: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)) };
    return null;
  }
  // JPEG: walk the segments to the first start-of-frame marker
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const m = b[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) return { width: u16be(i + 7), height: u16be(i + 5) };
      i += 2 + u16be(i + 2);
    }
  }
  return null;
}

// enough of the file to reach a JPEG's frame header past its EXIF block
const HEAD_CHARS = 128 * 1024;

function decodeHead(data: string): Uint8Array {
  const clean = data.slice(0, HEAD_CHARS).replace(/[^A-Za-z0-9+/]/g, '');
  const bin = atob(clean.slice(0, clean.length - (clean.length % 4)));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** One image from its base64 data. `logged` is the size the harness says it sent, when it says. */
export function imageRef(data: string, mediaType?: string, logged?: { width?: number; height?: number }): ImageRef {
  const b64 = data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data;
  const mt = mediaType ?? (data.startsWith('data:') ? data.slice(5, data.indexOf(';')) || undefined : undefined);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
  if (logged?.width && logged?.height) return { mediaType: mt, bytes, width: logged.width, height: logged.height, sizeFrom: 'log' };
  let size: { width: number; height: number } | null = null;
  try {
    size = headerSize(decodeHead(b64));
  } catch {
    size = null; // not valid base64: keep the byte count, say the size is unknown
  }
  return size && size.width > 0 && size.height > 0 ? { mediaType: mt, bytes, ...size, sizeFrom: 'header' } : { mediaType: mt, bytes, sizeFrom: 'unknown' };
}

// Bigger images keep their size but not their data, rather than being held in memory (~9 MB of image).
const MAX_IMAGE_CHARS = 12_000_000;

/** Keep the image itself (as a data URL) for display, unless it is too big to hold. */
function withData(ref: ImageRef, data: string, mediaType?: string): ImageRef {
  const mt = ref.mediaType ?? mediaType;
  if (data.length > MAX_IMAGE_CHARS || !mt || !/^image\//.test(mt)) return ref;
  return { ...ref, dataUrl: data.startsWith('data:') ? data : `data:${mt};base64,${data}` };
}

/**
 * Every image in a message or tool result: Anthropic blocks ({ type: 'image', source: { data } }, also nested inside
 * tool_result blocks), OpenAI Responses blocks ({ type: 'input_image', image_url: 'data:…' }) and bare data-URL strings
 * (Codex user_message.images). `logged` sizes, when given, apply in order. Linked images are counted with an unknown
 * size and no data: nothing is fetched.
 */
export function imagesIn(content: unknown, logged: { width?: number; height?: number }[] = []): ImageRef[] {
  const out: ImageRef[] = [];
  const walk = (content: unknown) => {
    const blocks = Array.isArray(content) ? content : content && typeof content === 'object' && Array.isArray((content as any).content) ? (content as any).content : [];
    for (const x of blocks) {
      if (typeof x === 'string') {
        if (/^data:image\/[\w.+-]+;base64,/.test(x)) out.push(withData(imageRef(x, undefined, logged[out.length]), x));
        continue;
      }
      if (!x || typeof x !== 'object') continue;
      const o = x as any;
      const url = typeof o.image_url === 'string' ? o.image_url : o.image_url?.url;
      if (o.type === 'image' && o.source && typeof o.source.data === 'string') out.push(withData(imageRef(o.source.data, o.source.media_type, logged[out.length]), o.source.data, o.source.media_type));
      else if (o.type === 'input_image' && typeof url === 'string' && url.startsWith('data:')) out.push(withData(imageRef(url, undefined, logged[out.length]), url));
      else if (o.type === 'image' || o.type === 'input_image') out.push({ bytes: 0, sizeFrom: 'unknown' }); // linked, not inlined
      else if (o.type === 'tool_result') walk(o.content);
    }
  };
  walk(content);
  return out;
}
