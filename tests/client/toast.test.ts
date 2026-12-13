import { describe, expect, it } from 'vitest';
import { capToasts } from '../../client/src/ui/Toast.tsx';

const t = (id: string, durationMs: number | null) => ({ id, durationMs });

describe('capToasts', () => {
  it('keeps everything under the cap', () => {
    const list = [t('a', 5000), t('b', null)];
    expect(capToasts(list)).toEqual(list);
  });

  it('evicts the oldest auto-dismissing toast first and never a sticky one while others remain', () => {
    const list = [t('sticky1', null), t('a', 5000), t('b', 5000), t('sticky2', null), t('c', 5000)];
    expect(capToasts(list).map((x) => x.id)).toEqual(['sticky1', 'b', 'sticky2', 'c']);
  });

  it('keeps sticky toasts when a burst of routine toasts arrives', () => {
    let list = [t('restore', null)];
    for (let i = 0; i < 10; i++) list = capToasts([...list, t(`n${i}`, 5000)]);
    expect(list.map((x) => x.id)).toEqual(['restore', 'n7', 'n8', 'n9']);
  });

  it('drops the oldest sticky toast only when every toast is sticky', () => {
    const list = [t('s1', null), t('s2', null), t('s3', null), t('s4', null), t('s5', null)];
    expect(capToasts(list).map((x) => x.id)).toEqual(['s2', 's3', 's4', 's5']);
  });
});
