import { describe, expect, it } from 'vitest';
import { OFFICIAL_MODEL_CATALOG, isCatalogModelInstalled } from '../src/storage/modelCatalog.ts';
import type { StoredModelMeta } from '../src/engines/types.ts';

describe('PxR official model catalog', () => {
  it('includes ShintaroMinami/pxr-mahjong pxr_7M_v1.2.pt', () => {
    const pxr = OFFICIAL_MODEL_CATALOG.find((m) => m.id === 'pxr-4p-7m-v1.2');
    expect(pxr).toBeDefined();
    expect(pxr?.engine).toBe('pxr');
    expect(pxr?.mode).toBe('4p');
    expect(pxr?.fileName).toBe('pxr_7M_v1.2.pt');
    expect(pxr?.downloadUrl).toBe(
      'https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.2.pt',
    );
  });

  it('requires the pinned PxR digest even when the filename and version match', () => {
    const pxr = OFFICIAL_MODEL_CATALOG.find((m) => m.id === 'pxr-4p-7m-v1.2')!;
    const installed: StoredModelMeta[] = [
      {
        id: 'pxr-4p-1234567890',
        engine: 'pxr',
        mode: '4p',
        label: 'PxR 7M v1.2',
        version: 'pxr-7m-v1.2',
        fileName: 'pxr_7M_v1.2.pt',
        sizeBytes: 29_290_865,
        sha256: 'abc',
        uploadedAt: Date.now(),
      },
    ];
    expect(isCatalogModelInstalled(pxr, installed)).toBe(false);
    installed[0].sha256 = pxr.sha256;
    expect(isCatalogModelInstalled(pxr, installed)).toBe(true);
    expect(isCatalogModelInstalled(pxr, [])).toBe(false);
  });
});
