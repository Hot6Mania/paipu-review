import { describe, expect, it } from 'vitest';
import {
  PTR_DEAD_ZONE_PX,
  PTR_MAX_PULL_PX,
  PTR_THRESHOLD_PX,
  computePullDistance,
  isPwaStandaloneMode,
} from '../src/ui/pullToRefresh.ts';
import { translateText } from '../src/ui/i18n.ts';

describe('PWA pull-to-refresh core', () => {
  it('ignores pulls within the dead zone and smoothly damps larger pulls', () => {
    expect(computePullDistance(-20)).toBe(0);
    expect(computePullDistance(0)).toBe(0);
    expect(computePullDistance(PTR_DEAD_ZONE_PX)).toBe(0);

    const mid = computePullDistance(50);
    const trigger = computePullDistance(105);
    const huge = computePullDistance(2000);

    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(PTR_THRESHOLD_PX);
    expect(trigger).toBeGreaterThanOrEqual(PTR_THRESHOLD_PX);
    expect(huge).toBeLessThanOrEqual(PTR_MAX_PULL_PX);
  });

  it('returns false for standalone mode in non-browser node environment', () => {
    expect(isPwaStandaloneMode()).toBe(false);
  });

  it('has complete 4-language i18n strings for all pull-to-refresh states', () => {
    const keys = [
      '당겨서 새로고침',
      '놓으면 새로고침해요',
      '새로고침하고 있어요',
      '작업이 끝난 뒤 새로고침해 주세요',
    ];
    for (const k of keys) {
      expect(translateText(k, 'ko')).toBe(k);
      expect(translateText(k, 'ja')).not.toBe(k);
      expect(translateText(k, 'en')).not.toBe(k);
      expect(translateText(k, 'zh-tw')).not.toBe(k);
    }
  });
});
