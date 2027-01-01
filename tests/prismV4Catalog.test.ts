import { describe, expect, it } from 'vitest';
import { OFFICIAL_MODEL_CATALOG, isCatalogModelInstalled } from '../src/storage/modelCatalog.ts';
import { detectPrismMode } from '../src/storage/modelVault.ts';
import { recommendedPrismV4StyleForPaipu, type ParsedPaipu } from '../src/parsers/mjai.ts';
import { formatPrismLabel, formatPrismPickerMeta, prismVersionSortRank } from '../src/ui/uiUtils.ts';
import { buildLiveAiOptions } from '../src/ui/playView.ts';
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

  it('distinguishes Prism 3.0 legacy and Prism 4.0 style labels and orders Balance -> Defense -> Attack -> v3', () => {
    expect(formatPrismLabel('epsilon-prism-v4-balance', 'full')).toBe('Prism 4.0 · Balance');
    expect(formatPrismLabel('epsilon-prism-v4-defence', 'full')).toBe('Prism 4.0 · Defense');
    expect(formatPrismLabel('epsilon-prism-v4-attack', 'full')).toBe('Prism 4.0 · Attack');
    expect(formatPrismLabel('epsilon-prism-v760', 'full')).toBe('Prism 3.0');

    expect(formatPrismLabel('epsilon-prism-v4-balance', 'play')).toBe('Prism v4 Balance');
    expect(formatPrismLabel('epsilon-prism-v4-defence', 'play')).toBe('Prism v4 Defense');
    expect(formatPrismLabel('epsilon-prism-v4-attack', 'play')).toBe('Prism v4 Attack');
    expect(formatPrismLabel('epsilon-prism-v760', 'play')).toBe('Prism v3');

    expect(formatPrismLabel('epsilon-prism-v4-balance', 'short')).toBe('Prism v4 BAL');
    expect(formatPrismLabel('epsilon-prism-v4-defence', 'short')).toBe('Prism v4 DEF');
    expect(formatPrismLabel('epsilon-prism-v4-attack', 'short')).toBe('Prism v4 ATK');
    expect(formatPrismLabel('epsilon-prism-v760', 'short')).toBe('Prism v3');

    expect(formatPrismLabel('epsilon-prism-v4-balance', 'mini')).toBe('Pr v4 B');
    expect(formatPrismLabel('epsilon-prism-v4-defence', 'mini')).toBe('Pr v4 D');
    expect(formatPrismLabel('epsilon-prism-v4-attack', 'mini')).toBe('Pr v4 A');
    expect(formatPrismLabel('epsilon-prism-v760', 'mini')).toBe('Pr v3');

    expect(formatPrismLabel('epsilon-prism-v4-balance', 'compact')).toBe('P4B');
    expect(formatPrismLabel('epsilon-prism-v4-defence', 'compact')).toBe('P4D');
    expect(formatPrismLabel('epsilon-prism-v4-attack', 'compact')).toBe('P4A');
    expect(formatPrismLabel('epsilon-prism-v760', 'compact')).toBe('P3');

    expect(formatPrismPickerMeta('epsilon-prism-v760', '4p').legacy).toBe(true);
    expect(formatPrismPickerMeta('epsilon-prism-v4-balance', '4p').legacy).toBe(false);

    expect(prismVersionSortRank('epsilon-prism-v4-balance')).toBeLessThan(
      prismVersionSortRank('epsilon-prism-v4-defence'),
    );
    expect(prismVersionSortRank('epsilon-prism-v4-defence')).toBeLessThan(
      prismVersionSortRank('epsilon-prism-v4-attack'),
    );
    expect(prismVersionSortRank('epsilon-prism-v4-attack')).toBeLessThan(
      prismVersionSortRank('epsilon-prism-v760'),
    );

    const mockModels: StoredModelMeta[] = [
      { id: 'v3', engine: 'prism', mode: '4p', label: 'Prism v760', version: 'epsilon-prism-v760', fileName: 'v760.zip', sizeBytes: 1, sha256: 'a', uploadedAt: 5 },
      { id: 'atk', engine: 'prism', mode: '4p', label: 'Prism v4 A', version: 'epsilon-prism-v4-attack', fileName: 'a.zip', sizeBytes: 1, sha256: 'b', uploadedAt: 4 },
      { id: 'def', engine: 'prism', mode: '4p', label: 'Prism v4 D', version: 'epsilon-prism-v4-defence', fileName: 'd.zip', sizeBytes: 1, sha256: 'c', uploadedAt: 3 },
      { id: 'bal', engine: 'prism', mode: '4p', label: 'Prism v4 B', version: 'epsilon-prism-v4-balance', fileName: 'b.zip', sizeBytes: 1, sha256: 'd', uploadedAt: 2 },
      { id: 'miai', engine: 'miai', mode: '4p', label: 'Miai 4P', version: 'riichi-4p-2613', fileName: 'm.safetensors', sizeBytes: 1, sha256: 'e', uploadedAt: 1, bots: ['B', 'A', 'C'] },
    ];
    const playOpts = buildLiveAiOptions(mockModels, '4p');
    expect(playOpts[0].modelVersion).toBe('epsilon-prism-v4-balance');
    expect(playOpts[0].shortLabel).toBe('Prism v4 Balance');
    expect(playOpts[1].modelVersion).toBe('epsilon-prism-v4-defence');
    expect(playOpts[1].shortLabel).toBe('Prism v4 Defense');
    expect(playOpts[2].modelVersion).toBe('epsilon-prism-v4-attack');
    expect(playOpts[2].shortLabel).toBe('Prism v4 Attack');
    expect(playOpts[playOpts.length - 1].modelVersion).toBe('epsilon-prism-v760');
    expect(playOpts[playOpts.length - 1].shortLabel).toBe('Prism v3');
  });
});
