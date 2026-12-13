/**
 * UUID v4 generator that works everywhere the app runs.
 * `crypto.randomUUID()` only exists in secure contexts (https / localhost), but hosts and
 * players often open Rally over plain http on a LAN address; `getRandomValues` works on both.
 */
export function newClientId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function' && globalThis.isSecureContext !== false) {
    try {
      return c.randomUUID();
    } catch {
      /* fall through to getRandomValues */
    }
  }
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
