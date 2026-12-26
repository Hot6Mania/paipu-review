import type { EngineKind, GameMode, StoredModelMeta } from '../engines/types.ts';
import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';
import { importAnyModelFiles } from './modelVault.ts';

export interface CatalogModelEntry {
  id: string;
  engine: EngineKind;
  mode: GameMode;
  name: string;
  version: string;
  fileName: string;
  sizeLabel: string;
  sizeBytes: number;
  description: string;
  repo: string;
  downloadUrl: string;
  releaseUrl: string;
  bots?: string[];
}

export const OFFICIAL_MODEL_CATALOG: readonly CatalogModelEntry[] = [
  {
    id: 'prism-4p-v760',
    engine: 'prism',
    mode: '4p',
    name: 'Epsilon-Prism v760',
    version: 'epsilon-prism-v760',
    fileName: 'epsilon-prism-v760.zip',
    sizeLabel: '6.8 MB',
    sizeBytes: 7_132_725,
    description: '순수 자가학습 · 가볍고 빠른 4인마작 기대점수(EV) 복기 AI',
    repo: 'KoutaChan/Epsilon',
    downloadUrl:
      'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-v760/epsilon-prism-v760.zip',
    releaseUrl: 'https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-v760',
  },
  {
    id: 'prism-3p-u3-v413',
    engine: 'prism',
    mode: '3p',
    name: 'Epsilon-Prism 3P u3-v413',
    version: 'epsilon-prism-3p-u3-v413',
    fileName: 'epsilon-prism-3p-u3-v413.zip',
    sizeLabel: '17.2 MB',
    sizeBytes: 18_035_507,
    description: '순수 자가학습 · 3인마작 전용 기대점수(EV) 복기 AI',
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
    sizeBytes: 51_485_081,
    description: '순수 자가학습 최상위 AI(천봉 10단급) · A(1위 지향) · B(밸런스·왕좌탁) · C(라스 회피·봉황탁)',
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
    sizeBytes: 51_485_081,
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
    sizeBytes: 50_751_078,
    description: '순수 자가학습 3인마작 스타일별 AI · A(1위 지향) · B(밸런스) · C(라스 회피)',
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
    description: '각 플레이어와 버림패(강) 흐름을 집중 분석하는 4마 AI · RiichiLab 기보 기반 학습 + 자가학습',
    repo: 'ShintaroMinami/pxr-mahjong',
    downloadUrl:
      'https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.2.pt',
    releaseUrl: 'https://github.com/ShintaroMinami/pxr-mahjong/releases/tag/models',
  },
];

export function isCatalogModelInstalled(
  entry: CatalogModelEntry,
  installed: StoredModelMeta[],
): boolean {
  return installed.some((m) => {
    if (m.engine !== entry.engine || m.mode !== entry.mode) return false;
    if (m.fileName.toLowerCase() === entry.fileName.toLowerCase()) return true;
    if (m.version.toLowerCase() === entry.version.toLowerCase()) return true;
    if (entry.engine === 'miai' && entry.bots?.includes('H')) {
      return Boolean(m.bots?.includes('H'));
    }
    return false;
  });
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
      const r = await fetch(url);
      const ctype = r.headers.get('content-type') || '';
      if (r.ok && !ctype.includes('text/html')) {
        resp = r;
        break;
      }
    } catch {
      // try next proxy candidate
    }
  }

  if (!resp) {
    throw new Error(
      `자동 다운로드 프록시를 사용할 수 없습니다. 우측 링크 버튼으로 ${entry.fileName} 파일을 직접 받아 올려주세요.`,
    );
  }

  const headerLen = Number(resp.headers.get('content-length') || 0);
  const total = headerLen > 0 ? headerLen : entry.sizeBytes || 0;
  onProgress?.({ loaded: 0, total, phase: 'downloading' });
  let bytes: Uint8Array;

  if (resp.body) {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.({ loaded, total: Math.max(total, loaded), phase: 'downloading' });
      }
    }
    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    const ab = await resp.arrayBuffer();
    bytes = new Uint8Array(ab);
    onProgress?.({ loaded: bytes.byteLength, total: bytes.byteLength, phase: 'downloading' });
  }

  onProgress?.({ loaded: bytes.byteLength, total: bytes.byteLength, phase: 'saving' });
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const file = new File([ab], entry.fileName, { type: 'application/octet-stream' });
  return importAnyModelFiles([file]);
}
