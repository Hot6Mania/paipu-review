/**
 * Verified class schema & types for `nikmomo/Mahjong-YOLO` (`mahjong-yolo26n.onnx`).
 *
 * Exact 38-class order extracted from ONNX binary metadata (note `34: 'UNKNOWN'`):
 *   0..33: 1m..9s interleaved with 1z..7z
 *   34: UNKNOWN
 *   35..37: 0m, 0p, 0s (red fives)
 */

import type { GameMode } from '../engines/types.ts';
import type { ScenarioSnapshot, WindCode } from '../editor/scenarioTypes.ts';

export const MAHJONG_YOLO_CLASSES: readonly string[] = [
  '1m', '1p', '1s', '1z',
  '2m', '2p', '2s', '2z',
  '3m', '3p', '3s', '3z',
  '4m', '4p', '4s', '4z',
  '5m', '5p', '5s', '5z',
  '6m', '6p', '6s', '6z',
  '7m', '7p', '7s', '7z',
  '8m', '8p', '8s',
  '9m', '9p', '9s',
  'UNKNOWN',
  '0m', '0p', '0s',
] as const;

const HONOR_TO_MJAI: Record<string, string> = {
  '1z': 'E',
  '2z': 'S',
  '3z': 'W',
  '4z': 'N',
  '5z': 'P',
  '6z': 'F',
  '7z': 'C',
};

const AKA_TO_MJAI: Record<string, string> = {
  '0m': '5mr',
  '0p': '5pr',
  '0s': '5sr',
};

export function yoloClassToMjai(rawClass: string, akaEnabled = true): string | null {
  if (!rawClass || rawClass === 'UNKNOWN') return null;
  if (rawClass in HONOR_TO_MJAI) return HONOR_TO_MJAI[rawClass];
  if (rawClass in AKA_TO_MJAI) {
    return akaEnabled ? AKA_TO_MJAI[rawClass] : `${rawClass[0] === '0' ? '5' : rawClass[0]}${rawClass[1]}`;
  }
  if (/^[1-9][mps]$/.test(rawClass)) return rawClass;
  return null;
}

export interface NormalizedRect {
  /** Left edge in [0, 1] */
  x: number;
  /** Top edge in [0, 1] */
  y: number;
  /** Width in (0, 1] */
  w: number;
  /** Height in (0, 1] */
  h: number;
}

export interface LetterboxMeta {
  srcW: number;
  srcH: number;
  targetSize: number;
  scale: number;
  padX: number;
  padY: number;
}

export type DetectionSource = 'full' | 'hand_crop' | 'dora_crop' | 'center_crop';

export interface TileDetection {
  /** Normalized full-image bounding box [0..1] */
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  rawClass: string;
  /** Internal MJAI tile code (`1m`..`9s`, `5mr`/`5pr`/`5sr`, `E`/`S`/`W`/`N`/`P`/`F`/`C`), or null for UNKNOWN */
  tile: string | null;
  score: number;
  /** Second-best valid MJAI class candidate (useful when 4-copy physical limit forces demotion) */
  altTile?: string | null;
  altScore?: number;
  source: DetectionSource;
  /** Assigned semantic role after spatial clustering */
  role?: 'hand' | 'drawn' | 'dora' | 'meld' | 'river_hero' | 'river_shimo' | 'river_toimen' | 'river_kami' | 'ignored';
}

export type PhotoRecognitionMode = 'flat' | 'table';

export interface FlatPhotoBuildOptions {
  mode: GameMode;
  roundType: 1 | 2 | 3;
  bakaze: WindCode;
  kyoku: number;
  honba?: number;
  heroWindIdx: number; // 0=동, 1=남, 2=서, 3=북
  turnCount: number; // 1, 4, 6, 9, 12
  akaEnabled?: boolean;
  sourceLabel?: string;
}

export interface TablePhotoBuildOptions {
  mode: GameMode;
  roundType: 1 | 2 | 3;
  bakaze: WindCode;
  kyoku: number;
  honba?: number;
  heroWindIdx: number;
  akaEnabled?: boolean;
  sourceLabel?: string;
}

export interface LowConfidenceSlot {
  area: 'hand' | 'drawn' | 'dora' | 'river';
  seat?: number;
  index: number;
  tile: string;
  score: number;
  altTile?: string | null;
}

export interface PhotoScenarioBuildResult {
  snapshot: ScenarioSnapshot;
  detections: TileDetection[];
  lowConfSlots: LowConfidenceSlot[];
  handCount: number;
  hasDrawn: boolean;
  doraCount: number;
  meldCount: number;
  riverTileCount: number;
  /** True when the photo has too few confident mahjong tiles (e.g. non-game / dummy photo) */
  isLikelyNonMahjong?: boolean;
  warnings: string[];
}

export interface PhotoRefContext {
  /** Data URL or Blob URL of the uploaded photo */
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  mode: PhotoRecognitionMode;
  detections: TileDetection[];
  handRect?: NormalizedRect;
  doraRect?: NormalizedRect;
  lowConfSlots: LowConfidenceSlot[];
}
