/**
 * Pure TypeScript YOLO26n letterbox geometry, `[1, 42, 8400]` tensor decoding,
 * class-agnostic IoU NMS, and multi-pass crop merging.
 */

import {
  MAHJONG_YOLO_CLASSES,
  yoloClassToMjai,
  type DetectionSource,
  type LetterboxMeta,
  type NormalizedRect,
  type TileDetection,
} from './mahjongYoloTypes.ts';

export const YOLO_INPUT_SIZE = 640;
export const YOLO_NUM_CLASSES = MAHJONG_YOLO_CLASSES.length; // 38
export const YOLO_PAD_RGB = 114;

export function computeLetterbox(
  srcW: number,
  srcH: number,
  targetSize = YOLO_INPUT_SIZE,
): LetterboxMeta {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);
  const scale = Math.min(targetSize / safeW, targetSize / safeH);
  const newW = Math.round(safeW * scale);
  const newH = Math.round(safeH * scale);
  const padX = Math.floor((targetSize - newW) / 2);
  const padY = Math.floor((targetSize - newH) / 2);
  return { srcW: safeW, srcH: safeH, targetSize, scale, padX, padY };
}

export function boxIoU(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const inter = interW * interH;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Decode YOLO26n output tensor `[1, 4 + 38, numAnchors]` into full-image
 * normalized `[0..1]` detections.
 */
export function decodeYolo26Output(
  data: Float32Array | number[],
  numAnchors: number,
  letterbox: LetterboxMeta,
  cropRect: NormalizedRect,
  opts: {
    source: DetectionSource;
    confThreshold?: number;
    akaEnabled?: boolean;
  },
): TileDetection[] {
  const confThresh = opts.confThreshold ?? 0.28;
  const akaEnabled = opts.akaEnabled ?? true;
  const out: TileDetection[] = [];

  for (let i = 0; i < numAnchors; i++) {
    let bestC = -1;
    let bestS = 0;
    let secondC = -1;
    let secondS = 0;

    for (let c = 0; c < YOLO_NUM_CLASSES; c++) {
      const s = data[(4 + c) * numAnchors + i];
      if (s > bestS) {
        secondS = bestS;
        secondC = bestC;
        bestS = s;
        bestC = c;
      } else if (s > secondS) {
        secondS = s;
        secondC = c;
      }
    }

    if (bestC < 0 || bestS < confThresh) continue;

    const rawCx = data[i];
    const rawCy = data[numAnchors + i];
    const rawW = data[2 * numAnchors + i];
    const rawH = data[3 * numAnchors + i];
    if (rawW <= 2 || rawH <= 2) continue;

    // Un-letterbox back to crop pixel coords, then normalize to [0..1] within crop
    const cropCxNorm = (rawCx - letterbox.padX) / (letterbox.scale * letterbox.srcW);
    const cropCyNorm = (rawCy - letterbox.padY) / (letterbox.scale * letterbox.srcH);
    const cropWNorm = rawW / (letterbox.scale * letterbox.srcW);
    const cropHNorm = rawH / (letterbox.scale * letterbox.srcH);

    // Reject boxes centered outside the crop area
    if (cropCxNorm < -0.02 || cropCxNorm > 1.02 || cropCyNorm < -0.02 || cropCyNorm > 1.02) {
      continue;
    }

    const fullCx = cropRect.x + cropCxNorm * cropRect.w;
    const fullCy = cropRect.y + cropCyNorm * cropRect.h;
    const fullW = Math.min(1, cropWNorm * cropRect.w);
    const fullH = Math.min(1, cropHNorm * cropRect.h);
    const fullX = Math.max(0, fullCx - fullW / 2);
    const fullY = Math.max(0, fullCy - fullH / 2);

    const rawClass = MAHJONG_YOLO_CLASSES[bestC] ?? 'UNKNOWN';
    let tile = yoloClassToMjai(rawClass, akaEnabled);
    let score = bestS;
    let altTile = secondC >= 0 ? yoloClassToMjai(MAHJONG_YOLO_CLASSES[secondC] ?? '', akaEnabled) : null;
    let altScore = secondC >= 0 ? secondS : 0;

    // If top class is UNKNOWN but second-best is a real tile with reasonable score, promote it
    if (!tile && altTile && altScore >= confThresh * 0.85) {
      tile = altTile;
      score = altScore;
      altTile = null;
      altScore = 0;
    }

    // Blank White Dragon (5z / 'P') frequently false-triggers on white tile top rims & gaps
    // at 0.28..0.55 on oblique phone photos; require higher confidence for pure blank 'P'
    // unless a real tile was promoted from UNKNOWN.
    if (tile === 'P' && score < Math.max(confThresh, 0.58)) {
      if (altTile && altScore >= confThresh) {
        tile = altTile;
        score = altScore;
        altTile = null;
        altScore = 0;
      } else {
        continue;
      }
    }

    out.push({
      x: fullX,
      y: fullY,
      w: Math.min(1 - fullX, fullW),
      h: Math.min(1 - fullY, fullH),
      cx: Math.max(0, Math.min(1, fullCx)),
      cy: Math.max(0, Math.min(1, fullCy)),
      rawClass,
      tile,
      score,
      altTile: altTile && altTile !== tile ? altTile : null,
      altScore: altTile && altTile !== tile ? altScore : undefined,
      source: opts.source,
    });
  }

  return out;
}

/**
 * Class-agnostic IoU NMS: a single physical tile on the table can only have one
 * bounding box. High-res crop detections get a small priority bonus over blurry
 * full-frame predictions when overlapping.
 */
export function nmsDetections(
  detections: TileDetection[],
  iouThreshold = 0.44,
): TileDetection[] {
  const priorityScore = (d: TileDetection): number => {
    let p = d.score;
    if (!d.tile) p -= 0.25;
    if (d.source === 'hand_crop' || d.source === 'dora_crop') p += 0.07;
    else if (d.source === 'center_crop') p += 0.04;
    return p;
  };

  const sorted = [...detections].sort((a, b) => priorityScore(b) - priorityScore(a));
  const kept: TileDetection[] = [];

  for (const det of sorted) {
    let suppressed = false;
    for (const k of kept) {
      const iou = boxIoU(det, k);
      if (iou >= iouThreshold) {
        suppressed = true;
        break;
      }
      // Also suppress tightly concentric duplicate boxes from overlapping horizontal crops
      const dx = Math.abs(det.cx - k.cx);
      const dy = Math.abs(det.cy - k.cy);
      const minW = Math.min(det.w, k.w);
      const minH = Math.min(det.h, k.h);
      if (dx < minW * 0.42 && dy < minH * 0.42) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(det);
  }

  return kept;
}

/**
 * Filter out boxes truncated at the seam of an internal split crop (e.g. left/right
 * half-strip tiling) when another crop cleanly covers that region.
 */
export function filterCropEdgeTruncated(
  dets: TileDetection[],
  cropRect: NormalizedRect,
  opts: { filterLeft?: boolean; filterRight?: boolean; marginRatio?: number },
): TileDetection[] {
  const m = (opts.marginRatio ?? 0.015) * cropRect.w;
  const leftEdge = cropRect.x + m;
  const rightEdge = cropRect.x + cropRect.w - m;
  return dets.filter((d) => {
    if (opts.filterLeft && d.x <= leftEdge) return false;
    if (opts.filterRight && d.x + d.w >= rightEdge) return false;
    return true;
  });
}
