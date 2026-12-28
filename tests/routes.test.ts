import { describe, expect, it } from 'vitest';
import { pathForView, titleForView, viewFromLocation } from '../src/ui/routes.ts';

describe('tab URL routing', () => {
  it('maps each tab to a distinct clean URL path and resolves it back', () => {
    const tabs = ['review', 'editor', 'library', 'analytics', 'blunders', 'quiz', 'play', 'models', 'account'] as const;
    const seen = new Set<string>();
    for (const tab of tabs) {
      const p = pathForView(tab);
      expect(seen.has(p)).toBe(false);
      seen.add(p);
      expect(viewFromLocation(p)).toBe(tab);
      expect(viewFromLocation(`${p}/`)).toBe(tab);
      expect(titleForView(tab)).toContain('paipu-review');
    }
  });

  it('supports index.html, legacy hash links, and /viewer fallback', () => {
    expect(viewFromLocation('/index.html')).toBe('review');
    expect(viewFromLocation('/', '#/analytics')).toBe('analytics');
    expect(viewFromLocation('/', '#/quiz')).toBe('quiz');
    expect(viewFromLocation('/viewer')).toBe('library');
    expect(viewFromLocation('/settings')).toBe('account');
    expect(viewFromLocation('/setting')).toBe('account');
    expect(viewFromLocation('/account')).toBe('account');
    expect(viewFromLocation('/unknown-path')).toBe('review');
  });
});
