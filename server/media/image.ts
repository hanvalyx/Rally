/**
 * Image sniffing + header parsing with zero dependencies.
 *
 * The client's MIME type and filename are never trusted: the format is detected from
 * magic bytes and the pixel dimensions are read from the format's own header.
 * Supported: PNG, JPEG, GIF, WebP (lossy VP8, lossless VP8L, extended VP8X).
 * Anything else (SVG, HTML, PDFs, ...) is rejected by the caller.
 */
import type { AllowedImageMime } from '../../shared/constants.ts';
import { randomToken } from '../lib/crypto.ts';

export type ImageExt = 'png' | 'jpg' | 'gif' | 'webp';

export interface ImageFormat {
  ext: ImageExt;
  mime: AllowedImageMime;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageInfo extends ImageFormat, ImageDimensions {}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Map a stored key's extension back to its MIME type. */
export const MIME_BY_EXT: Record<ImageExt, AllowedImageMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

function hasBytes(buf: Uint8Array, bytes: readonly number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

function hasAscii(buf: Buffer, offset: number, text: string): boolean {
  return buf.length >= offset + text.length && buf.toString('latin1', offset, offset + text.length) === text;
}

/** Identify the image format from its leading magic bytes, or null if unsupported. */
export function detectImageFormat(buf: Buffer): ImageFormat | null {
  if (hasBytes(buf, PNG_SIGNATURE)) return { ext: 'png', mime: 'image/png' };
  if (hasBytes(buf, [0xff, 0xd8, 0xff])) return { ext: 'jpg', mime: 'image/jpeg' };
  if (hasAscii(buf, 0, 'GIF87a') || hasAscii(buf, 0, 'GIF89a')) return { ext: 'gif', mime: 'image/gif' };
  if (hasAscii(buf, 0, 'RIFF') && hasAscii(buf, 8, 'WEBP')) return { ext: 'webp', mime: 'image/webp' };
  return null;
}

/** PNG: the first chunk must be IHDR; width/height are big-endian u32 at offsets 16/20. */
function pngDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 24 || !hasAscii(buf, 12, 'IHDR')) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** GIF: logical screen descriptor, little-endian u16 width/height at offsets 6/8. */
function gifDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

/** SOFn markers carry the frame size. Excludes DHT (C4), JPG (C8) and DAC (CC). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/**
 * JPEG: walk the marker segments after SOI until a SOFn segment.
 * Segment layout: FF <marker> <len u16 BE incl. itself> <payload>; SOFn payload starts
 * with precision (1 byte), height (u16 BE), width (u16 BE).
 */
function jpegDimensions(buf: Buffer): ImageDimensions | null {
  let i = 2; // skip SOI (FF D8)
  while (i + 1 < buf.length) {
    if (buf[i] !== 0xff) return null; // every segment must start with 0xFF
    let marker = buf[i + 1];
    // Any number of 0xFF fill bytes may precede a marker.
    while (marker === 0xff) {
      i += 1;
      if (i + 1 >= buf.length) return null;
      marker = buf[i + 1];
    }
    // Standalone markers without a length field: SOI, TEM, RST0-7.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    // End of image / start of scan before any frame header -> no dimensions.
    if (marker === 0xd9 || marker === 0xda) return null;
    if (i + 4 > buf.length) return null;
    const length = buf.readUInt16BE(i + 2);
    if (length < 2) return null;
    if (isStartOfFrame(marker)) {
      if (length < 7 || i + 9 > buf.length) return null;
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + length;
  }
  return null;
}

/**
 * WebP: RIFF container, first chunk FourCC at offset 12, chunk payload at offset 20.
 *  - 'VP8 ' (lossy): 3-byte frame tag, start code 9D 01 2A, then 14-bit LE width/height.
 *  - 'VP8L' (lossless): signature 0x2F, then 14-bit (width-1) and 14-bit (height-1).
 *  - 'VP8X' (extended): flags + reserved (4 bytes), then 24-bit LE (width-1), (height-1).
 */
function webpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 16) return null;
  const fourcc = buf.toString('latin1', 12, 16);
  if (fourcc === 'VP8 ') {
    if (buf.length < 30 || !hasBytes(buf, [0x9d, 0x01, 0x2a], 23)) return null;
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (fourcc === 'VP8L') {
    if (buf.length < 25 || buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (fourcc === 'VP8X') {
    if (buf.length < 30) return null;
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** Read pixel dimensions from the header of an already-detected format; null if malformed. */
export function readImageDimensions(buf: Buffer, ext: ImageExt): ImageDimensions | null {
  switch (ext) {
    case 'png':
      return pngDimensions(buf);
    case 'gif':
      return gifDimensions(buf);
    case 'jpg':
      return jpegDimensions(buf);
    case 'webp':
      return webpDimensions(buf);
  }
}

/** Detect format + dimensions in one call. null = unsupported type or unreadable header. */
export function inspectImage(buf: Buffer): ImageInfo | null {
  const format = detectImageFormat(buf);
  if (!format) return null;
  const dims = readImageDimensions(buf, format.ext);
  return dims ? { ...format, ...dims } : null;
}

/** Fresh random storage key: 24 base64url chars (18 random bytes) + extension. Matches MEDIA_KEY_RE. */
export function newMediaKey(ext: ImageExt): string {
  return `${randomToken(18)}.${ext}`;
}

/** Extension of a stored media key ("abc...xyz.png" -> "png"), or null. */
export function extOfKey(key: string): ImageExt | null {
  const ext = key.slice(key.lastIndexOf('.') + 1);
  return ext === 'png' || ext === 'jpg' || ext === 'gif' || ext === 'webp' ? ext : null;
}
