import type { EngineKind, GameMode, StoredModelMeta } from '../engines/types.ts';
import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';
import { MAX_MODEL_UPLOAD_BYTES } from '../parsers/sanitize.ts';
import { importAnyModelFiles, sha256Hex } from './modelVault.ts';

export interface CatalogModelEntry {
  id: string;
  engine: EngineKind;
  mode: GameMode;
  name: string;
  version: string;
  fileName: string;
  sizeLabel: string;
  sizeBytes: number;
  sha256: string;
  /** Prism persists the inner weights, while its download is a ZIP. */
  weightsSha256?: string;
  description: string;
  repo: string;
  downloadUrl: string;
  releaseUrl: string;
  bots?: string[];
  /** Compact style pill shown alongside engine/mode pills (e.g. BAL, DEF, ATK). */
  styleTag?: string;
  /** Previous-generation model kept for compatibility and excluded from default batch install. */
  legacy?: boolean;
}

export const OFFICIAL_MODEL_CATALOG: readonly CatalogModelEntry[] = [
  {
    id: 'prism-4p-v4-balance',
    engine: 'prism',
    mode: '4p',
    name: 'Prism 4.0 · Balance',
    version: 'epsilon-prism-v4-balance',
    fileName: 'epsilon-prism-v4.0-balance.zip',
    sizeLabel: '16.5 MB',
    sizeBytes: 17_333_081,
    sha256: 'daaa68b32baf8c421fbaa2eb75a05a1087972d9b6c6f934e4979fd0bca789fab',
    weightsSha256: '5e562c3a0f7cfc73c3f5022e3920e6b6c22702e9e8b914d1a4106078253e3f33',
    description: '4인마작 밸런스 · 평균 순위 최적화 기본 추천 AI',
    repo: 'KoutaChan/Epsilon',
    downloadUrl:
      'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-4p-v4.0/epsilon-prism-v4.0-balance.zip',
    releaseUrl: 'https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-4p-v4.0',
    styleTag: 'BAL',
  },
  {
    id: 'prism-4p-v4-defence',
    engine: 'prism',
    mode: '4p',
    name: 'Prism 4.0 · Defense',
    version: 'epsilon-prism-v4-defence',
    fileName: 'epsilon-prism-v4.0-defence.zip',
    sizeLabel: '16.5 MB',
    sizeBytes: 17_333_850,
    sha256: '7e6b3d094a7e1b9f91988c50d1d185b81328b56cb4929c7d8035e048f1bdf817',
    weightsSha256: '813fb9c2658f61a2ca518649c10368f4b86d301c43453d7b257d02db3c2780af',
    description: '4인마작 수비형 · 라스 회피 천봉 단 포인트 AI',
    repo: 'KoutaChan/Epsilon',
    downloadUrl:
      'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-4p-v4.0/epsilon-prism-v4.0-defence.zip',
    releaseUrl: 'https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-4p-v4.0',
    styleTag: 'DEF',
  },
  {
    id: 'prism-4p-v4-attack',
    engine: 'prism',
    mode: '4p',
    name: 'Prism 4.0 · Attack',
    version: 'epsilon-prism-v4-attack',
    fileName: 'epsilon-prism-v4.0-attack.zip',
    sizeLabel: '16.5 MB',
    sizeBytes: 17_332_777,
    sha256: '8cc0ea87cc29abf066ef5ed64f79d4543fb7f10e25cbba998acb8e588c04cf3e',
    weightsSha256: '57918371067c9ca8f62be5682966a641b2de77c30344d4317bac2d27ec8be017',
    description: '4인마작 공격형 · 1위 지향 판단 AI',
    repo: 'KoutaChan/Epsilon',
    downloadUrl:
      'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-4p-v4.0/epsilon-prism-v4.0-attack.zip',
    releaseUrl: 'https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-4p-v4.0',
    styleTag: 'ATK',
  },
  {
    id: 'prism-3p-u3-v413',
    engine: 'prism',
    mode: '3p',
    name: 'Prism 3P · u3-v413',
    version: 'epsilon-prism-3p-u3-v413',
    fileName: 'epsilon-prism-3p-u3-v413.zip',
    sizeLabel: '17.2 MB',
    sizeBytes: 17_997_543,
    sha256: '63094459e10727f0d214e89a298462bc5bc4eda01610d59d6bdf915f09a95952',
    weightsSha256: '2429cd9eea9a6808728877a3afda7ef03da3767d6dc440feab23c7bfdcdb9b18',
    description: '순수 자가학습 · 3인마작 경량 고성능 기대점수 AI',
    repo: 'KoutaChan/Epsilon',
    downloadUrl:
      'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-3p-u3-v413/epsilon-prism-3p-u3-v413.zip',
    releaseUrl: 'https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-3p-u3-v413',
  },
  {
    id: 'miai-4p-2613',
    engine: 'miai',
    mode: '4p',
    name: 'Miai 4P · A·B·C',
    version: 'riichi-4p-2613',
    fileName: 'riichi-4p-2613.safetensors',
    sizeLabel: '49.1 MB',
    sizeBytes: 51_487_700,
    sha256: '18fcb4e40aab77cb4d652614c27719f87ad446c97b5a6a218fa3cb1c30ef6a69',
    description: '순수 자가학습 최상위 AI · A 1위 지향 · B 밸런스 · C 라스 회피',
    repo: 'nanomena/mikiri',
    downloadUrl:
      'https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-2613.safetensors',
    releaseUrl: 'https://github.com/nanomena/mikiri/releases/tag/v2613',
    bots: ['B', 'A', 'C'],
  },
  {
    id: 'miai-4p-h-2613',
    engine: 'miai',
    mode: '4p',
    name: 'Miai 4P · H',
    version: 'riichi-4p-H-2613',
    fileName: 'riichi-4p-H-2613.safetensors',
    sizeLabel: '49.1 MB',
    sizeBytes: 51_487_700,
    sha256: 'cc3edb79e24d804e14a33300029aba920b00d701b7e6d000c56cbc04f65d90d1',
    description: '자가학습 + 인간 기보 추가 학습 · 대인전 최적 대응 실험 모델',
    repo: 'nanomena/mikiri',
    downloadUrl:
      'https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-H-2613.safetensors',
    releaseUrl: 'https://github.com/nanomena/mikiri/releases/tag/v2613',
    bots: ['H'],
  },
  {
    id: 'miai-3p-2613',
    engine: 'miai',
    mode: '3p',
    name: 'Miai 3P · A·B·C',
    version: 'riichi-3p-2613',
    fileName: 'riichi-3p-2613.safetensors',
    sizeLabel: '48.4 MB',
    sizeBytes: 50_796_808,
    sha256: '9498ad58195c9462e030deff8ad5e37585a6f86a04d7cbb14a5610918aeef4fa',
    description: '순수 자가학습 3인마작 스타일별 AI · A 1위 지향 · B 밸런스 · C 라스 회피',
    repo: 'nanomena/mikiri',
    downloadUrl:
      'https://github.com/nanomena/mikiri/releases/download/v2613/riichi-3p-2613.safetensors',
    releaseUrl: 'https://github.com/nanomena/mikiri/releases/tag/v2613',
    bots: ['B', 'A', 'C'],
  },
  {
    id: 'pxr-4p-7m-v1.2',
    engine: 'pxr',
    mode: '4p',
    name: 'PxR 7M v1.2',
    version: 'pxr-7m-v1.2',
    fileName: 'pxr_7M_v1.2.pt',
    sizeLabel: '27.9 MB',
    sizeBytes: 29_290_865,
    sha256: '4a1245db306cc0b650e9608cbb4c304ef03dde72ecaa6dfb708b65a0fb747924',
    description: 'RiichiLab 기보 기반 학습 + 자가학습 4마 AI',
    repo: 'ShintaroMinami/pxr-mahjong',
    downloadUrl:
      'https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.2.pt',
    releaseUrl: 'https://github.com/ShintaroMinami/pxr-mahjong/releases/tag/models',
  },
  {
    id: 'prism-4p-v760',
    engine: 'prism',
    mode: '4p',
    name: 'Prism 3.0',
    version: 'epsilon-prism-v760',
    fileName: 'epsilon-prism-v760.zip',
    sizeLabel: '6.8 MB',
    sizeBytes: 7_132_725,
    sha256: 'd1c269fbbd4153ec4840fe3950cbd62fd14874bbdd263ebd377c7ae38cc48239',
    weightsSha256: '0b8a5af40a0b0bc3e546f6303293023d82f8258df0b4cf11670e2edfd54f2310',
    description: '이전 버전 · 가볍고 빠른 4인마작 기대점수 AI',
    repo: 'KoutaChan/Epsilon',
    downloadUrl:
      'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-v760/epsilon-prism-v760.zip',
    releaseUrl: 'https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-v760',
    legacy: true,
  },
];

export const PRISM_V4_CATALOG_ENTRIES: readonly CatalogModelEntry[] = OFFICIAL_MODEL_CATALOG.filter(
  (m) => m.id.startsWith('prism-4p-v4-'),
);

export function hasAnyPrismV4Installed(installed: StoredModelMeta[]): boolean {
  return installed.some(
    (m) => m.engine === 'prism' && m.mode === '4p' && m.version.toLowerCase().includes('v4'),
  );
}

export function hasLegacyPrismV3Installed(installed: StoredModelMeta[]): boolean {
  return installed.some(
    (m) => m.engine === 'prism' && m.mode === '4p' && !m.version.toLowerCase().includes('v4'),
  );
}

export function isCatalogModelInstalled(
  entry: CatalogModelEntry,
  installed: StoredModelMeta[],
): boolean {
  const expected = entry.weightsSha256 ?? entry.sha256;
  return installed.some((m) => m.engine === entry.engine && m.mode === entry.mode && m.sha256 === expected);
}

export interface DownloadProgress {
  loaded: number;
  total: number;
  phase?: 'connecting' | 'downloading' | 'saving';
}

export async function downloadCatalogModelToVault(
  entry: CatalogModelEntry,
  onProgress?: (p: DownloadProgress) => void,
): Promise<StoredModelMeta[]> {
  onProgress?.({ loaded: 0, total: entry.sizeBytes, phase: 'connecting' });
  const qs = `id=${encodeURIComponent(entry.id)}`;
  const candidates = [`/api/model-proxy?${qs}`];
  const apiBase = getSavedConvertApiUrl();
  if (apiBase) {
    candidates.push(`${apiBase}/api/model-proxy?${qs}`);
  }

  let resp: Response | null = null;
  for (const url of candidates) {
    try {
      const r = await fetch(url, { redirect: 'error' });
      const ctype = r.headers.get('content-type') || '';
      if (r.status === 200 && r.body && !ctype.toLowerCase().includes('text/html')) {
        resp = r;
        break;
      }
      await r.body?.cancel();
    } catch {
      // try next proxy candidate
    }
  }

  if (!resp) {
    throw new Error(
      `자동 다운로드 프록시를 사용할 수 없습니다. 우측 링크 버튼으로 ${entry.fileName} 파일을 직접 받아 올려주세요.`,
    );
  }

  const total = entry.sizeBytes;
  if (!resp.body || !Number.isSafeInteger(total) || total < 1 || total > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('잘못된 모델 크기입니다.');
  }
  onProgress?.({ loaded: 0, total, phase: 'downloading' });
  const bytes = new Uint8Array(total);
  const reader = resp.body.getReader();
  let loaded = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > total - loaded) throw new Error('모델 파일이 예상 크기를 초과했습니다.');
      bytes.set(value, loaded);
      loaded += value.byteLength;
      onProgress?.({ loaded, total, phase: 'downloading' });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (loaded !== total || await sha256Hex(bytes) !== entry.sha256) {
    throw new Error('공식 모델의 크기 또는 SHA-256이 일치하지 않습니다. 모델을 저장하지 않았습니다.');
  }

  onProgress?.({ loaded: bytes.byteLength, total: bytes.byteLength, phase: 'saving' });
  const ab = bytes.buffer;
  const file = new File([ab], entry.fileName, { type: 'application/octet-stream' });
  return importAnyModelFiles([file]);
}
