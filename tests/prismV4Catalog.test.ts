import { describe, expect, it } from 'vitest';
import { OFFICIAL_MODEL_CATALOG, isCatalogModelInstalled } from '../src/storage/modelCatalog.ts';
import { detectPrismMode } from '../src/storage/modelVault.ts';
import { recommendedPrismV4StyleForPaipu, type ParsedPaipu } from '../src/parsers/mjai.ts';
import type { StoredModelMeta } from '../src/engines/types.ts';

function makePaipu(overrides: Partial<ParsedPaipu> = {}): ParsedPaipu {
  return {
    paipu_id: 'test-id',
    source_name: 'test.json',
    mode: '4p',
    round_type: 3,
    seats: [
      { seat_id: 0, nickname: 'A' },
      { seat_id: 1, nickname: 'B' },
      { seat_id: 2, nickname: 'C' },
      { seat_id: 3, nickname: 'D' },
    ],
    events: [],
    rounds: [],
    ...overrides,
  };
}

describe('Epsilon-Prism 4P v4.0 catalog and style routing', () => {
  it('registers all three v4.0 models ahead of legacy v760', () => {
    const ids = OFFICIAL_MODEL_CATALOG.map((m) => m.id);
    expect(ids).toContain('prism-4p-v4-balance');
    expect(ids).toContain('prism-4p-v4-attack');
    expect(ids).toContain('prism-4p-v4-defence');
    expect(ids.indexOf('prism-4p-v4-balance')).toBeLessThan(ids.indexOf('prism-4p-v760'));
  });

  it('detects epsilon-prism-v4 model.json as 4p', () => {
    const sample = {
      architecture: 'epsilon-prism-v4',
      inputSchema: 'b65c2bd1c1cd7181',
      reward: { unit: 'RANK', scale: 1.8, ranks: [1.5, 0.5, -0.5, -1.5] },
      shape: { networks: 3, depth: 2, ffn: 512, candidate: 1536, product: 256, river: 48 },
    };
    expect(detectPrismMode(sample)).toBe('4p');
  });

  it('matches installed v4 catalog entries by pinned weights sha256', () => {
    const bal = OFFICIAL_MODEL_CATALOG.find((m) => m.id === 'prism-4p-v4-balance')!;
    const installed: StoredModelMeta[] = [
      {
        id: 'prism-4p-test',
        engine: 'prism',
        mode: '4p',
        label: 'Prism v4 B',
        version: 'epsilon-prism-v4-balance',
        fileName: 'epsilon-prism-v4.0-balance.zip',
        sizeBytes: bal.sizeBytes,
        sha256: bal.weightsSha256!,
        uploadedAt: Date.now(),
      },
    ];
    expect(isCatalogModelInstalled(bal, installed)).toBe(true);
    const atk = OFFICIAL_MODEL_CATALOG.find((m) => m.id === 'prism-4p-v4-attack')!;
    expect(isCatalogModelInstalled(atk, installed)).toBe(false);
  });

  it('routes Prism v4 default style from platform/room Miai mapping', () => {
    expect(
      recommendedPrismV4StyleForPaipu(
        makePaipu({
          paipu_url: 'https://tenhou.net/0/?log=2026102720gm-00a9-0000-6b0c0ca2',
          rule_disp: '四鳳南喰赤',
        }),
        0,
      ),
    ).toBe('defence');
    expect(
      recommendedPrismV4StyleForPaipu(
        makePaipu({
          paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-c97c1710-251e-4a99-804d-cf7b14f82014',
          rule_disp: '玉の間南喰赤',
        }),
        0,
      ),
    ).toBe('defence');
    expect(
      recommendedPrismV4StyleForPaipu(
        makePaipu({
          paipu_url: 'dbuach902h9dub5gkd6g',
          title_disp: '銀河',
        }),
        0,
      ),
    ).toBe('balance');
    expect(
      recommendedPrismV4StyleForPaipu(
        makePaipu({
          paipu_url: '11111111-2222-3333-4444-555555555555',
          title_disp: '홀로마작 래디언스',
        }),
        0,
      ),
    ).toBe('balance');
  });
});
