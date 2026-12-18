/**
 * Live head preview for the character editor: renders the head (paintHead = renderHeadRGBA's transform
 * × head mask, on a canvas) whenever the crop changes and hands back an image URL the character art can
 * wear. At most one render runs at a time; changes that arrive meanwhile are coalesced into one more
 * render, so dragging never queues up work. Each new image is decoded before it is swapped in (no
 * flicker), and object URLs are revoked once they are two renders old.
 */
import { useEffect, useRef, useState } from 'react';
import type { CastCrop } from '../../../../shared/cast.ts';
import type { HeadMaskShape } from '../../cast/headMask.ts';
import { canvasToBlob, createCanvas, maskCanvas, paintHead } from './photo.ts';

/** Preview head size (px): sharp at the editor's preview sizes, cheap enough to encode per frame. */
export const PREVIEW_HEAD_PX = 320;

async function preload(url: string): Promise<void> {
  if (typeof Image === 'undefined') return;
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    /* show it anyway */
  }
}

export function useHeadPreview(
  source: HTMLCanvasElement | null,
  srcWidth: number,
  srcHeight: number,
  crop: CastCrop,
  shape: HeadMaskShape,
  size: number = PREVIEW_HEAD_PX,
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const latest = useRef({ source, srcWidth, srcHeight, crop, shape });
  latest.current = { source, srcWidth, srcHeight, crop, shape };
  const busy = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  const urls = useRef<string[]>([]);
  const canvas = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    alive.current = true;
    const owned = urls.current;
    return () => {
      alive.current = false;
      for (const u of owned.splice(0)) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    };
  }, []);

  useEffect(() => {
    async function render() {
      if (busy.current) {
        again.current = true;
        return;
      }
      busy.current = true;
      try {
        do {
          again.current = false;
          const cur = latest.current;
          if (!cur.source || cur.srcWidth < 1 || cur.srcHeight < 1) {
            setUrl(null);
            break;
          }
          const c = (canvas.current ??= createCanvas(size, size));
          const ctx = c.getContext('2d');
          if (!ctx) break;
          paintHead(ctx, cur.source, cur.srcWidth, cur.srcHeight, cur.crop, size, maskCanvas(size, cur.shape));
          let next: string;
          try {
            next = URL.createObjectURL(await canvasToBlob(c, 'image/png'));
          } catch {
            next = c.toDataURL('image/png');
          }
          await preload(next);
          if (!alive.current) {
            if (next.startsWith('blob:')) URL.revokeObjectURL(next);
            break;
          }
          urls.current.push(next);
          setUrl(next);
          // Keep what is shown and the one before it (the art may still be swapping images).
          while (urls.current.length > 2) {
            const old = urls.current.shift()!;
            if (old.startsWith('blob:')) URL.revokeObjectURL(old);
          }
        } while (again.current && alive.current);
      } catch {
        /* keep the last good preview */
      } finally {
        busy.current = false;
      }
    }
    const raf = requestAnimationFrame(() => void render());
    return () => cancelAnimationFrame(raf);
  }, [source, srcWidth, srcHeight, crop, shape, size]);

  return source ? url : null;
}
