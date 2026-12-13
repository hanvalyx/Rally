/**
 * Pure authoring helpers: invite expiry choices, invite redeem modes, upload size checks, and the
 * cached GET /api/config upload limit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MAX_IMAGE_BYTES,
  expiryHoursFor,
  formatMegabytes,
  imageFileProblem,
  INVITE_EXPIRY_CHOICES,
  inviteRedeemMode,
} from '../../client/src/pages/editor/editorModel.ts';

const MB = 1024 * 1024;

describe('expiryHoursFor', () => {
  it('"Never" sends null (never expires), not the 72 h default', () => {
    expect(expiryHoursFor('never')).toBeNull();
  });

  it('maps every other choice to its hours, and unknown values to 72', () => {
    for (const c of INVITE_EXPIRY_CHOICES) expect(expiryHoursFor(c.value)).toBe(c.hours);
    expect(expiryHoursFor('24')).toBe(24);
    expect(expiryHoursFor('bogus')).toBe(72);
  });
});

describe('inviteRedeemMode', () => {
  it('offers an upgrade to an editor opening a host invite', () => {
    expect(inviteRedeemMode({ role: 'host', currentRole: 'editor', alreadyMember: false })).toBe('upgrade');
    // Even if an older server still flagged them as a member.
    expect(inviteRedeemMode({ role: 'host', currentRole: 'editor', alreadyMember: true })).toBe('upgrade');
  });

  it('treats owners, equal and stronger roles as members (nothing to accept)', () => {
    expect(inviteRedeemMode({ role: 'editor', currentRole: 'host', alreadyMember: true })).toBe('member');
    expect(inviteRedeemMode({ role: 'host', currentRole: 'host', alreadyMember: true })).toBe('member');
    expect(inviteRedeemMode({ role: 'editor', currentRole: 'editor', alreadyMember: true })).toBe('member');
    expect(inviteRedeemMode({ role: 'host', currentRole: 'owner', alreadyMember: true })).toBe('member');
    expect(inviteRedeemMode({ role: 'editor', alreadyMember: true })).toBe('member'); // older server: no currentRole
  });

  it('asks non-members to join', () => {
    expect(inviteRedeemMode({ role: 'editor', currentRole: null, alreadyMember: false })).toBe('join');
    expect(inviteRedeemMode({ role: 'host' })).toBe('join');
  });
});

describe('upload size', () => {
  it('formats limits in MB', () => {
    expect(formatMegabytes(5 * MB)).toBe('5 MB');
    expect(formatMegabytes(10 * MB)).toBe('10 MB');
    expect(formatMegabytes(2.5 * MB)).toBe('2.5 MB');
  });

  it('checks files against the given limit, not a hard-coded 5 MB', () => {
    const photo = { type: 'image/jpeg', size: 7 * MB };
    expect(imageFileProblem(photo, DEFAULT_MAX_IMAGE_BYTES)).toBe('That image is larger than 5 MB. Try a smaller or compressed version.');
    expect(imageFileProblem(photo, 10 * MB)).toBeNull();
    expect(imageFileProblem({ type: 'image/svg+xml', size: 10 }, 10 * MB)).toBe('Use a PNG, JPEG, GIF or WebP image.');
    expect(imageFileProblem({ type: 'image/png', size: 0 }, 10 * MB)).toBe('That file is empty.');
  });
});

describe('loadMaxUploadBytes (GET /api/config)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.resetModules();
  });

  it('uses the server value, fetched once', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ maxUploadBytes: 10 * MB }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { loadMaxUploadBytes } = await import('../../client/src/pages/editor/uploads.ts');
    expect(await loadMaxUploadBytes()).toBe(10 * MB);
    expect(await loadMaxUploadBytes()).toBe(10 * MB);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('/api/config');
  });

  it('falls back to 5 MB when the request fails, and retries next time', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }), { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ maxUploadBytes: 8 * MB }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { loadMaxUploadBytes } = await import('../../client/src/pages/editor/uploads.ts');
    expect(await loadMaxUploadBytes()).toBe(DEFAULT_MAX_IMAGE_BYTES);
    expect(await loadMaxUploadBytes()).toBe(8 * MB);
  });
});
