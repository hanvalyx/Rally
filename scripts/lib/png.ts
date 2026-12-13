/**
 * Minimal, dependency-free PNG encoder plus a few raster drawing helpers.
 *
 * Output is 8-bit RGBA (colour type 6), one IDAT chunk compressed with node:zlib.
 * Shapes are anti-aliased by supersampling (4x4 samples per pixel) and alpha-blended
 * onto the canvas. Used by the seed / demo / load-test scripts to generate quiz images
 * at runtime, so the repository never has to ship binary fixtures.
 */
import { deflateSync } from 'node:zlib';

/** Straight (non-premultiplied) RGBA, 0..255 per channel. */
export type RGBA = readonly [number, number, number, number];
export type Point = readonly [number, number];

export interface Raster {
  readonly width: number;
  readonly height: number;
  /** width * height * 4 bytes, row-major RGBA. */
  readonly data: Uint8Array;
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (ISO 3309 / PNG), as required for every chunk. */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encode a raster as a PNG file. */
export function encodePng(raster: Raster): Buffer {
  const { width, height, data } = raster;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Invalid PNG size ${width}x${height}`);
  }
  if (data.length !== width * height * 4) throw new RangeError('Raster data length does not match width * height * 4');

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method 0
  ihdr[12] = 0; // no interlace

  // Each scanline is prefixed with its filter type; 0 (None) keeps the encoder trivial.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Raster helpers
// ---------------------------------------------------------------------------

/** '#rgb', '#rrggbb' or '#rrggbbaa' -> RGBA. */
export function hex(color: string): RGBA {
  let h = color.replace(/^#/, '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) throw new Error(`Invalid colour "${color}"`);
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), h.length === 8 ? n(6) : 255];
}

export function createRaster(width: number, height: number, background: RGBA = [255, 255, 255, 255]): Raster {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(background, i);
  return { width, height, data };
}

/** Source-over blend of `color` into one pixel with the given coverage (0..1). */
function blend(r: Raster, x: number, y: number, color: RGBA, coverage: number): void {
  if (x < 0 || y < 0 || x >= r.width || y >= r.height || coverage <= 0) return;
  const a = (color[3] / 255) * Math.min(1, coverage);
  const i = (y * r.width + x) * 4;
  const d = r.data;
  const da = d[i + 3] / 255;
  const outA = a + da * (1 - a);
  for (let c = 0; c < 3; c++) {
    d[i + c] = outA === 0 ? 0 : Math.round((color[c] * a + d[i + c] * da * (1 - a)) / outA);
  }
  d[i + 3] = Math.round(outA * 255);
}

/** Axis-aligned rectangle (pixel-snapped, no anti-aliasing needed). */
export function fillRect(r: Raster, x: number, y: number, w: number, h: number, color: RGBA): void {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(r.width, Math.round(x + w));
  const y1 = Math.min(r.height, Math.round(y + h));
  for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) blend(r, px, py, color, 1);
}

const SUB = 4; // 4x4 supersampling

/** Fill every pixel whose area is (partly) inside `inside`, within a bounding box. */
export function fillShape(
  r: Raster,
  bbox: { x0: number; y0: number; x1: number; y1: number },
  inside: (x: number, y: number) => boolean,
  color: RGBA,
): void {
  const x0 = Math.max(0, Math.floor(bbox.x0));
  const y0 = Math.max(0, Math.floor(bbox.y0));
  const x1 = Math.min(r.width - 1, Math.ceil(bbox.x1));
  const y1 = Math.min(r.height - 1, Math.ceil(bbox.y1));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      let hits = 0;
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          if (inside(px + (sx + 0.5) / SUB, py + (sy + 0.5) / SUB)) hits++;
        }
      }
      if (hits) blend(r, px, py, color, hits / (SUB * SUB));
    }
  }
}

export function fillEllipse(r: Raster, cx: number, cy: number, rx: number, ry: number, color: RGBA): void {
  fillShape(
    r,
    { x0: cx - rx, y0: cy - ry, x1: cx + rx, y1: cy + ry },
    (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1,
    color,
  );
}

export function fillCircle(r: Raster, cx: number, cy: number, radius: number, color: RGBA): void {
  fillEllipse(r, cx, cy, radius, radius, color);
}

/** Even-odd point-in-polygon test. */
function pointInPolygon(pts: readonly Point[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function fillPolygon(r: Raster, pts: readonly Point[], color: RGBA): void {
  if (pts.length < 3) return;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  fillShape(
    r,
    { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    (x, y) => pointInPolygon(pts, x, y),
    color,
  );
}

/** Vertices of a regular polygon (first vertex at the top by default). */
export function regularPolygon(cx: number, cy: number, radius: number, sides: number, rotation = -Math.PI / 2): Point[] {
  return Array.from({ length: sides }, (_, i) => {
    const a = rotation + (i * 2 * Math.PI) / sides;
    return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)] as const;
  });
}

/** Five-pointed star vertices. */
export function starPolygon(cx: number, cy: number, outer: number, inner: number, points = 5): Point[] {
  return Array.from({ length: points * 2 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const rad = i % 2 === 0 ? outer : inner;
    return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)] as const;
  });
}

// ---------------------------------------------------------------------------
// Tiny 5x7 bitmap font (digits + a few capitals) for chart labels
// ---------------------------------------------------------------------------

const GLYPHS: Record<string, string[]> = {
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};

/** Width in pixels of `text` drawn at `scale` (1 px gap between glyphs). */
export function textWidth(text: string, scale: number): number {
  return text.length === 0 ? 0 : (text.length * 6 - 1) * scale;
}

/** Draw `text` with its top-left corner at (x, y). Throws on unsupported characters. */
export function drawText(r: Raster, text: string, x: number, y: number, scale: number, color: RGBA): void {
  [...text].forEach((ch, i) => {
    const glyph = GLYPHS[ch];
    if (!glyph) throw new Error(`drawText: unsupported character "${ch}"`);
    const gx = x + i * 6 * scale;
    glyph.forEach((row, gy) => {
      for (let col = 0; col < row.length; col++) {
        if (row[col] === '#') fillRect(r, gx + col * scale, y + gy * scale, scale, scale, color);
      }
    });
  });
}
