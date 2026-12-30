/**
 * Main-thread client for on-device Mahjong-YOLO photo recognition.
 *
 * Handles:
 *  - EXIF-aware bitmap decoding & canvas letterboxing into 640×640 RGB NCHW tensors
 *  - Flat Nanikiru mode: high-res 2-half tiled hand crop + dedicated dora crop
 *  - 3D Table mode: Pass-1 full-frame scan -> dynamic hand-band discovery ->
 *    Pass-2 2-half tiled high-res hand crop + center river/dora crop -> merged NMS
 */

import { getVisionModelMeta, loadVisionModelBytes } from '../storage/visionVault.ts';
import {
  computeLetterbox,
  filterCropEdgeTruncated,
  nmsDetections,
  YOLO_INPUT_SIZE,
  YOLO_PAD_RGB,
} from './mahjongYoloPostprocess.ts';
import type {
  CropRotationDeg,
  DetectionSource,
  NormalizedRect,
  TileDetection,
} from './mahjongYoloTypes.ts';
import type {
  VisionWorkerRequest,
  VisionWorkerResponse,
  WorkerCropTask,
} from './mahjongYoloWorker.ts';

export interface VisionProgress {
  stage: 'loading_model' | 'pass_full' | 'pass_detail' | 'building';
  detail: string;
}

let sharedWorker: Worker | null = null;
let loadedModelSha = '';
let reqSeq = 1;
const pending = new Map<
  number,
  { resolve: (r: VisionWorkerResponse) => void; reject: (e: Error) => void }
>();

function getWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('./mahjongYoloWorker.ts', import.meta.url), {
      type: 'module',
    });
    sharedWorker.onmessage = (ev: MessageEvent<VisionWorkerResponse>) => {
      const msg = ev.data;
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if (msg.type === 'error') {
        waiter.reject(new Error(msg.error));
      } else {
        waiter.resolve(msg);
      }
    };
    sharedWorker.onerror = (err) => {
      const e = new Error(err.message || '사진 인식 워커 오류');
      for (const w of pending.values()) w.reject(e);
      pending.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
      loadedModelSha = '';
    };
  }
  return sharedWorker;
}

function sendWorker(
  req: VisionWorkerRequest,
  transfer: Transferable[] = [],
  timeoutMs = 35_000,
): Promise<VisionWorkerResponse> {
  const w = getWorker();
  return new Promise((resolve, reject) => {
    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => {
            if (!pending.has(req.id)) return;
            pending.delete(req.id);
            resetVisionWorkerCache();
            reject(
              new Error(
                req.type === 'init'
                  ? '사진 인식 모델을 불러오는 데 시간이 너무 오래 걸려 중단했어요. 새로고침 후 다시 시도해 주세요.'
                  : '사진 인식 시간이 초과되었어요. 다시 시도해 주세요.',
              ),
            );
          }, timeoutMs)
        : null;
    pending.set(req.id, {
      resolve: (res) => {
        if (timer !== null) clearTimeout(timer);
        resolve(res);
      },
      reject: (err) => {
        if (timer !== null) clearTimeout(timer);
        reject(err);
      },
    });
    w.postMessage(req, transfer);
  });
}

async function ensureVisionWorkerReady(onProgress?: (p: VisionProgress) => void): Promise<void> {
  const meta = await getVisionModelMeta();
  if (!meta) {
    throw new Error('사진 인식 모델(Mahjong-YOLO26n)이 설치되어 있지 않습니다.');
  }
  if (sharedWorker && loadedModelSha === meta.sha256) return;

  onProgress?.({ stage: 'loading_model', detail: '사진 인식 모델 불러오는 중…' });
  const bytes = await loadVisionModelBytes();
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  await sendWorker(
    {
      type: 'init',
      id: reqSeq++,
      modelBytes: ab,
      modelKey: meta.sha256,
    },
    [ab],
  );
  loadedModelSha = meta.sha256;
}

export function resetVisionWorkerCache(): void {
  loadedModelSha = '';
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  for (const w of pending.values()) {
    w.reject(new Error('사진 인식 세션이 초기화되었습니다.'));
  }
  pending.clear();
}

function clampRect(r: NormalizedRect): NormalizedRect {
  const x = Math.max(0, Math.min(0.98, r.x));
  const y = Math.max(0, Math.min(0.98, r.y));
  const w = Math.max(0.02, Math.min(1 - x, r.w));
  const h = Math.max(0.02, Math.min(1 - y, r.h));
  return { x, y, w, h };
}

function buildCropTask(
  bitmap: ImageBitmap,
  cropRect: NormalizedRect,
  source: DetectionSource,
  confThreshold: number,
  akaEnabled: boolean,
  rotationDeg: CropRotationDeg = 0,
): WorkerCropTask {
  const rect = clampRect(cropRect);
  const sx = Math.floor(rect.x * bitmap.width);
  const sy = Math.floor(rect.y * bitmap.height);
  const sw = Math.max(8, Math.round(rect.w * bitmap.width));
  const sh = Math.max(8, Math.round(rect.h * bitmap.height));

  // Rotate crop clockwise by rotationDeg so rotated rivers/wall-dora appear upright (0°) to YOLO
  const rotW = rotationDeg === 90 || rotationDeg === 270 ? sh : sw;
  const rotH = rotationDeg === 90 || rotationDeg === 270 ? sw : sh;
  const letterbox = computeLetterbox(rotW, rotH, YOLO_INPUT_SIZE);
  const canvas = document.createElement('canvas');
  canvas.width = YOLO_INPUT_SIZE;
  canvas.height = YOLO_INPUT_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D 캔버스 컨텍스트를 열 수 없습니다.');

  ctx.fillStyle = `rgb(${YOLO_PAD_RGB},${YOLO_PAD_RGB},${YOLO_PAD_RGB})`;
  ctx.fillRect(0, 0, YOLO_INPUT_SIZE, YOLO_INPUT_SIZE);
  const drawW = Math.round(rotW * letterbox.scale);
  const drawH = Math.round(rotH * letterbox.scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (rotationDeg === 0) {
    ctx.drawImage(bitmap, sx, sy, sw, sh, letterbox.padX, letterbox.padY, drawW, drawH);
  } else {
    const tmp = document.createElement('canvas');
    tmp.width = rotW;
    tmp.height = rotH;
    const tctx = tmp.getContext('2d');
    if (!tctx) throw new Error('2D 회전 캔버스 컨텍스트를 열 수 없습니다.');
    tctx.save();
    if (rotationDeg === 90) {
      tctx.translate(rotW, 0);
      tctx.rotate(Math.PI / 2);
    } else if (rotationDeg === 180) {
      tctx.translate(rotW, rotH);
      tctx.rotate(Math.PI);
    } else if (rotationDeg === 270) {
      tctx.translate(0, rotH);
      tctx.rotate(-Math.PI / 2);
    }
    tctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    tctx.restore();
    ctx.drawImage(tmp, 0, 0, rotW, rotH, letterbox.padX, letterbox.padY, drawW, drawH);
  }

  const imgData = ctx.getImageData(0, 0, YOLO_INPUT_SIZE, YOLO_INPUT_SIZE).data;
  const plane = YOLO_INPUT_SIZE * YOLO_INPUT_SIZE;
  const pixels = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const o = i * 4;
    pixels[i] = imgData[o] / 255;
    pixels[plane + i] = imgData[o + 1] / 255;
    pixels[2 * plane + i] = imgData[o + 2] / 255;
  }

  return {
    pixels,
    letterbox,
    cropRect: rect,
    source,
    confThreshold,
    akaEnabled,
    rotationDeg,
  };
}

async function runCropBatch(crops: WorkerCropTask[]): Promise<TileDetection[][]> {
  const transfer = crops.map((c) => c.pixels.buffer);
  const res = await sendWorker(
    {
      type: 'infer',
      id: reqSeq++,
      crops,
    },
    transfer,
    45_000,
  );
  return res.type === 'ok' ? (res.passes ?? []) : [];
}

/**
 * Dynamically locate the foreground hand strip from Pass-1 full-frame detections
 * so Pass-2 high-res cropping works even when the hand isn't in the bottom 38%.
 */
function discoverDynamicHandBand(fullDets: TileDetection[]): NormalizedRect {
  const valid = fullDets.filter((d) => d.tile && d.score >= 0.30);
  if (valid.length < 4) {
    return { x: 0, y: 0.56, w: 1, h: 0.44 };
  }

  // Group tiles into horizontal bands by cy proximity
  const heights = valid.map((d) => d.h).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length * 0.65)] || 0.08;
  let bestCluster: TileDetection[] = [];
  let bestScore = -1;

  for (const anchor of valid) {
    const tol = Math.max(anchor.h * 0.72, medH * 0.72, 0.045);
    const cluster = valid.filter((d) => Math.abs(d.cy - anchor.cy) <= tol);
    if (cluster.length < 4) continue;
    const xs = cluster.map((d) => d.cx);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const avgY = cluster.reduce((s, d) => s + d.cy, 0) / cluster.length;
    const avgH = cluster.reduce((s, d) => s + d.h, 0) / cluster.length;
    // Foreground hand row is wide, large-height, and typically in the lower half of the frame
    const score =
      cluster.length * 2.0 +
      spanX * 10.0 +
      avgH * 35.0 +
      (avgY > 0.48 ? avgY * 6.0 : avgY * 1.5);
    if (score > bestScore) {
      bestScore = score;
      bestCluster = cluster;
    }
  }

  if (bestCluster.length < 4) {
    return { x: 0, y: 0.56, w: 1, h: 0.44 };
  }

  const minX = Math.min(...bestCluster.map((d) => d.x));
  const maxX = Math.max(...bestCluster.map((d) => d.x + d.w));
  const minY = Math.min(...bestCluster.map((d) => d.y));
  const maxY = Math.max(...bestCluster.map((d) => d.y + d.h));
  const padX = Math.max(0.05, (maxX - minX) * 0.08);
  const padY = Math.max(0.05, (maxY - minY) * 0.45);
  return clampRect({
    x: Math.max(0, minX - padX),
    y: Math.max(0, minY - padY),
    w: Math.min(1, maxX + padX) - Math.max(0, minX - padX),
    h: Math.min(1, maxY + padY) - Math.max(0, minY - padY),
  });
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('이미지 데이터를 읽지 못했습니다.'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('이미지 파일 읽기 오류'));
    reader.readAsDataURL(blob);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img);
      else reject(new Error('이미지 크기가 올바르지 않습니다.'));
    };
    img.onerror = () => reject(new Error('이미지를 디코딩하지 못했습니다.'));
    img.src = src;
  });
}

/**
 * Decode an uploaded/captured image into an EXIF-oriented ImageBitmap.
 * Copies bytes into an in-memory Blob first so Android WebView `content://`
 * file handles never fail or expire across decode / preview stages.
 */
export async function decodeImageFile(
  file: Blob,
): Promise<{ bitmap: ImageBitmap; width: number; height: number }> {
  let memBlob: Blob = file;
  try {
    const buf = await file.arrayBuffer();
    if (buf.byteLength > 0) {
      memBlob = new Blob([buf], { type: file.type || 'image/jpeg' });
    }
  } catch {
    // Fall back to original Blob if arrayBuffer() fails
  }

  try {
    const bitmap = await createImageBitmap(memBlob, { imageOrientation: 'from-image' });
    return { bitmap, width: bitmap.width, height: bitmap.height };
  } catch {
    // Older WebView builds may reject imageOrientation option
  }

  try {
    const bitmap = await createImageBitmap(memBlob);
    return { bitmap, width: bitmap.width, height: bitmap.height };
  } catch {
    // Final fallback: FileReader data URL -> HTMLImageElement -> createImageBitmap
  }

  const dataUrl = await readBlobAsDataUrl(memBlob);
  const img = await loadHtmlImage(dataUrl);
  const bitmap = await createImageBitmap(img);
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

/**
 * Render an already-decoded ImageBitmap into a self-contained JPEG Data URL
 * (capped at `maxEdge` px, EXIF-upright) so `<img>` renders reliably in
 * Android WebView (`allowContentAccess = false`), Tauri, and all browsers
 * without relying on `blob:` URLs backed by `content://` file handles.
 */
export function bitmapToPreviewDataUrl(bitmap: ImageBitmap, maxEdge = 1920): string {
  const bw = Math.max(1, bitmap.width);
  const bh = Math.max(1, bitmap.height);
  const scale = Math.min(1, maxEdge / Math.max(bw, bh));
  const w = Math.max(1, Math.round(bw * scale));
  const h = Math.max(1, Math.round(bh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('이미지 미리보기 캔버스를 열 수 없습니다.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);

  const jpeg = canvas.toDataURL('image/jpeg', 0.9);
  if (jpeg && jpeg.startsWith('data:image/')) return jpeg;
  return canvas.toDataURL('image/png');
}

/**
 * Run high-res Flat Nanikiru detection on user-selected (or auto-default) hand & dora ROIs.
 */
export async function detectFlatNanikiruPhoto(
  bitmap: ImageBitmap,
  opts: {
    handRect: NormalizedRect;
    doraRect: NormalizedRect | null;
    akaEnabled?: boolean;
    onProgress?: (p: VisionProgress) => void;
  },
): Promise<{
  handDetections: TileDetection[];
  doraDetections: TileDetection[];
  elapsedMs: number;
}> {
  const t0 = performance.now();
  const akaEnabled = opts.akaEnabled ?? true;
  await ensureVisionWorkerReady(opts.onProgress);

  opts.onProgress?.({ stage: 'pass_detail', detail: '손패 · 도라표시패 정밀 인식 중…' });
  const handRect = clampRect(opts.handRect);
  const crops: WorkerCropTask[] = [];
  const handAspect = (handRect.w * bitmap.width) / Math.max(1, handRect.h * bitmap.height);

  // Always include the full hand ROI
  crops.push(buildCropTask(bitmap, handRect, 'hand_crop', 0.28, akaEnabled));

  // If the hand ROI is wide (typical 14-tile horizontal row), also run 2 overlapping
  // left/right sub-crops so every tile gets ~2x pixel detail!
  let hasSplit = false;
  let leftRect: NormalizedRect | null = null;
  let rightRect: NormalizedRect | null = null;
  if (handAspect >= 2.8) {
    hasSplit = true;
    leftRect = clampRect({
      x: handRect.x,
      y: handRect.y,
      w: handRect.w * 0.58,
      h: handRect.h,
    });
    rightRect = clampRect({
      x: handRect.x + handRect.w * 0.42,
      y: handRect.y,
      w: handRect.w * 0.58,
      h: handRect.h,
    });
    crops.push(buildCropTask(bitmap, leftRect, 'hand_crop', 0.28, akaEnabled));
    crops.push(buildCropTask(bitmap, rightRect, 'hand_crop', 0.28, akaEnabled));
  }

  const doraIdx = opts.doraRect ? crops.length : -1;
  if (opts.doraRect) {
    crops.push(buildCropTask(bitmap, clampRect(opts.doraRect), 'dora_crop', 0.26, akaEnabled));
  }

  const passes = await runCropBatch(crops);
  const rawHand: TileDetection[] = [...(passes[0] ?? [])];
  if (hasSplit && leftRect && rightRect) {
    rawHand.push(
      ...filterCropEdgeTruncated(passes[1] ?? [], leftRect, { filterRight: true }),
      ...filterCropEdgeTruncated(passes[2] ?? [], rightRect, { filterLeft: true }),
    );
  }
  const handDetections = nmsDetections(rawHand, 0.44);
  const doraDetections = doraIdx >= 0 ? nmsDetections(passes[doraIdx] ?? [], 0.44) : [];

  return {
    handDetections,
    doraDetections,
    elapsedMs: Math.round(performance.now() - t0),
  };
}

/**
 * Run 2-Pass 3D Offline Table detection:
 *  - Pass 1: Full-frame 640×640 scan
 *  - Pass 2: Dynamic high-res 2-half tiled hand crop + center table crop
 */
export async function detectTablePhoto(
  bitmap: ImageBitmap,
  opts: {
    akaEnabled?: boolean;
    onProgress?: (p: VisionProgress) => void;
  } = {},
): Promise<{
  detections: TileDetection[];
  handRect: NormalizedRect;
  elapsedMs: number;
}> {
  const t0 = performance.now();
  const akaEnabled = opts.akaEnabled ?? true;
  await ensureVisionWorkerReady(opts.onProgress);

  opts.onProgress?.({ stage: 'pass_full', detail: '사진 전체에서 마작패를 찾는 중…' });
  const fullPass = await runCropBatch([
    buildCropTask(bitmap, { x: 0, y: 0, w: 1, h: 1 }, 'full', 0.28, akaEnabled),
  ]);
  const fullDets = nmsDetections(fullPass[0] ?? [], 0.45);
  const handRect = discoverDynamicHandBand(fullDets);

  opts.onProgress?.({ stage: 'pass_detail', detail: '손패 · 4방향 버림패 · 도라표시패 정밀 인식 중…' });
  const leftHand = clampRect({
    x: handRect.x,
    y: handRect.y,
    w: handRect.w * 0.58,
    h: handRect.h,
  });
  const rightHand = clampRect({
    x: handRect.x + handRect.w * 0.42,
    y: handRect.y,
    w: handRect.w * 0.58,
    h: handRect.h,
  });

  const detailCrops: WorkerCropTask[] = [
    buildCropTask(bitmap, handRect, 'hand_crop', 0.28, akaEnabled, 0),
    buildCropTask(bitmap, leftHand, 'hand_crop', 0.28, akaEnabled, 0),
    buildCropTask(bitmap, rightHand, 'hand_crop', 0.28, akaEnabled, 0),
  ];

  // Dynamically locate the central table (rivers + dead-wall dora) above the hand band
  const nonHandDets = fullDets.filter(
    (d) => d.tile && d.score >= 0.28 && d.cy < handRect.y + 0.02,
  );
  const tableTopLimit = 0.04;
  const tableBottomLimit = Math.max(0.34, Math.min(0.78, handRect.y + 0.03));
  let tableRect: NormalizedRect;
  if (nonHandDets.length >= 2) {
    const minX = Math.min(...nonHandDets.map((d) => d.x));
    const maxX = Math.max(...nonHandDets.map((d) => d.x + d.w));
    const minY = Math.min(...nonHandDets.map((d) => d.y));
    const maxY = Math.max(...nonHandDets.map((d) => d.y + d.h));
    const tx0 = Math.max(0.02, minX - 0.12);
    const tx1 = Math.min(0.98, maxX + 0.12);
    const ty0 = Math.max(tableTopLimit, minY - 0.08);
    const ty1 = Math.min(tableBottomLimit, maxY + 0.08);
    tableRect = clampRect({
      x: tx0,
      y: ty0,
      w: Math.max(0.45, tx1 - tx0),
      h: Math.max(0.24, ty1 - ty0),
    });
  } else {
    tableRect = clampRect({
      x: 0.08,
      y: 0.08,
      w: 0.84,
      h: Math.max(0.24, tableBottomLimit - 0.08),
    });
  }

  const includeTableCrops = tableRect.h >= 0.18;
  if (includeTableCrops) {
    // 1) 0° full central table + walls (upright hero river, upright toimen, front/top wall dora)
    detailCrops.push(buildCropTask(bitmap, tableRect, 'river_hero_crop', 0.26, akaEnabled, 0));
    // 2) 180° full central table + walls (upside-down toimen OR face-out hero river + top wall dora)
    detailCrops.push(buildCropTask(bitmap, tableRect, 'river_toimen_crop', 0.26, akaEnabled, 180));
    // 3) +90° CW right 68% of table (shimo river + right dead-wall dora)
    detailCrops.push(
      buildCropTask(
        bitmap,
        clampRect({
          x: tableRect.x + tableRect.w * 0.32,
          y: tableRect.y,
          w: tableRect.w * 0.68,
          h: tableRect.h,
        }),
        'river_shimo_crop',
        0.26,
        akaEnabled,
        90,
      ),
    );
    // 4) 270° CW (90° CCW) left 68% of table (kami river + left dead-wall dora)
    detailCrops.push(
      buildCropTask(
        bitmap,
        clampRect({
          x: tableRect.x,
          y: tableRect.y,
          w: tableRect.w * 0.68,
          h: tableRect.h,
        }),
        'river_kami_crop',
        0.26,
        akaEnabled,
        270,
      ),
    );
  }

  const detailPasses = await runCropBatch(detailCrops);
  const mergedRaw: TileDetection[] = [
    ...fullDets,
    ...(detailPasses[0] ?? []),
    ...filterCropEdgeTruncated(detailPasses[1] ?? [], leftHand, { filterRight: true }),
    ...filterCropEdgeTruncated(detailPasses[2] ?? [], rightHand, { filterLeft: true }),
    ...(includeTableCrops
      ? [
          ...(detailPasses[3] ?? []),
          ...(detailPasses[4] ?? []),
          ...(detailPasses[5] ?? []),
          ...(detailPasses[6] ?? []),
        ]
      : []),
  ];

  const detections = nmsDetections(mergedRaw, 0.43);
  return {
    detections,
    handRect,
    elapsedMs: Math.round(performance.now() - t0),
  };
}
