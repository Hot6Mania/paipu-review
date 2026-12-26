import { describe, it, expect } from 'vitest';
import {
  safeJsonParse,
  sanitizeHttpUrl,
  sanitizeImportedReview,
} from '../src/parsers/sanitize.ts';
import { buildLibraryCsv, type EnrichedReviewRow } from '../src/engines/analytics.ts';

describe('JSON upload & CSV export security hardening', () => {
  it('strips prototype-polluting keys via safeJsonParse', () => {
    const raw = '{"a":1,"__proto__":{"polluted":true},"constructor":{"bad":1},"nested":{"prototype":{"x":1},"ok":2}}';
    const parsed = safeJsonParse<Record<string, unknown>>(raw);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
    expect((parsed.nested as Record<string, unknown>).ok).toBe(2);
    expect(Object.prototype.hasOwnProperty.call(parsed.nested, 'prototype')).toBe(false);
  });

  it('rejects javascript:, data:, and file: URLs in sanitizeHttpUrl', () => {
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeHttpUrl('  JAVASCRIPT:alert(1)')).toBeUndefined();
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(sanitizeHttpUrl('file:///etc/passwd')).toBeUndefined();
    expect(sanitizeHttpUrl('https://tenhou.net/0/?log=20260101')).toBe(
      'https://tenhou.net/0/?log=20260101',
    );
  });

  it('strips rogue holo_paipu_url and javascript: paipu_url from imported review JSON', () => {
    const malicious = safeJsonParse(
      JSON.stringify({
        schema_version: 1,
        paipu_id: 'test_id',
        paipu_url: 'javascript:alert(1)',
        holo_paipu_url: 'javascript:fetch("https://evil.test")',
        mode: '4p',
        model_version: 'miai-b',
        seats: [{ seat_id: 0, nickname: 'A'.repeat(200) }],
        rounds: [],
      }),
    );
    const cleaned = sanitizeImportedReview(malicious);
    expect(cleaned).not.toBeNull();
    expect(cleaned!.paipu_url).toBeUndefined();
    expect((cleaned as unknown as Record<string, unknown>).holo_paipu_url).toBeUndefined();
    expect(cleaned!.seats[0].nickname.length).toBe(64);
  });

  it('rejects imported review JSON with excessive round counts', () => {
    const huge = {
      schema_version: 1,
      model_version: 'miai-b',
      rounds: new Array(100).fill({ events: [], decisions: [] }),
    };
    expect(() => sanitizeImportedReview(huge)).toThrow(/최대 64국/);
  });

  it('neutralizes CSV formula injection while preserving numeric negative scores', () => {
    const row = {
      dateKey: '2026-04-01',
      platform: 'local',
      mode: '4p',
      roundLength: 'hanchan',
      modelVersion: 'miai-b',
      seatName: '=CMD|"/C calc"!A0',
      seatDan: '+HYPERLINK("http://evil")',
      placement: 4,
      seatScore: -12400,
      grade: 'C',
      rating: 65.2,
      matchRate: 70,
      badRate: 10,
      majorRate: 2,
      decisions: 50,
      sourceName: '@evil.json',
      paipuUrl: '',
    } as unknown as EnrichedReviewRow;

    const csv = buildLibraryCsv([row]);
    expect(csv).toContain("'=CMD");
    expect(csv).toContain("'+HYPERLINK");
    expect(csv).toContain("'@evil.json");
    // Numeric negative score must NOT be prefixed with quote
    expect(csv).toContain(',-12400,');
  });
});
