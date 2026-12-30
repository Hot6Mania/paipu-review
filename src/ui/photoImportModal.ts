/**
 * Offline Mahjong Photo Import & Recognition Modal (`사진으로 국면 만들기`).
 *
 * Features:
 *  - Camera capture / gallery upload / drag-and-drop / Ctrl+V paste
 *  - On-device Mahjong-YOLO26n (9.4 MB) auto-download & custom .onnx upload
 *  - Flat Nanikiru (`평면 나니키루`): interactive draggable/resizable 2-box ROI
 *    editor (`손패 영역` + `도라표시패 영역`) + turn selector (1/4/6/9/12순)
 *  - 3D Table (`입체 나니키루`): full-table 2-Pass automatic recognition
 *  - Instant visual preview with color-coded confidence overlays & SVG tile strip
 */

import type { GameMode } from '../engines/types.ts';
import type { WindCode } from '../editor/scenarioTypes.ts';
import { getSavedLang, translateDomTree } from './i18n.ts';
import {
  downloadVisionModel,
  getVisionModelMeta,
  importVisionModelFile,
  VISION_YOLO_MODEL,
  type StoredVisionModelMeta,
  type VisionDownloadProgress,
} from '../storage/visionVault.ts';
import {
  bitmapToPreviewDataUrl,
  decodeImageFile,
  detectFlatNanikiruPhoto,
  detectTablePhoto,
  type VisionProgress,
} from '../vision/mahjongYoloClient.ts';
import type {
  NormalizedRect,
  PhotoRecognitionMode,
  PhotoRefContext,
  PhotoScenarioBuildResult,
  TileDetection,
} from '../vision/mahjongYoloTypes.ts';
import {
  buildFlatScenarioFromDetections,
  buildTableScenarioFromDetections,
  LOW_CONF_THRESHOLD,
} from '../vision/photoToScenario.ts';
import { formatTileCodeZ } from '../editor/scenarioShorthand.ts';
import { TILE_ORDER, TILE_ORDER_3P } from '../engines/boardEdit.ts';
import { relativeSeatLabel, pnumForMode } from '../editor/scenarioTypes.ts';
import { esc, fmtBytes } from './uiUtils.ts';

export interface PhotoImportApplyPayload {
  result: PhotoScenarioBuildResult;
  refContext: PhotoRefContext;
}

export interface PhotoImportModalOptions {
  initialMode?: GameMode;
  initialRoundType?: 1 | 2 | 3;
  initialPhotoFile?: File;
  onApply: (payload: PhotoImportApplyPayload) => void;
  onClose?: () => void;
}

function tileSvgPath(tc: string): string {
  const m: Record<string, string> = {
    '5mr': '0m', '5pr': '0p', '5sr': '0s',
    '1z': 'E', '2z': 'S', '3z': 'W', '4z': 'N', '5z': 'P', '6z': 'F', '7z': 'C',
  };
  return `/portal/tiles/${m[tc] ?? tc}.svg`;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

let activeModalCleanup: (() => void) | null = null;

export function openPhotoImportModal(opts: PhotoImportModalOptions): { close: () => void } {
  // Clean up any existing modal instance (removes window paste/keydown listeners too!)
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
  document.getElementById('pr-photo-import-backdrop')?.remove();

  const backdrop = document.createElement('div');
  backdrop.id = 'pr-photo-import-backdrop';
  backdrop.className = 'pr-photo-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '오프라인 사진으로 국면 인식');
  document.body.appendChild(backdrop);

  let recogMode: PhotoRecognitionMode = 'table';
  let gameMode: GameMode = opts.initialMode ?? '4p';
  let roundType: 1 | 2 | 3 = opts.initialRoundType ?? 3;
  let bakaze: WindCode = 'E';
  let kyoku = 1;
  let honba = 0;
  let heroWindIdx = 0; // 0=동, 1=남, 2=서, 3=북
  let flatTurn = 6;

  let visionMeta: StoredVisionModelMeta | null = null;
  let modelLoading = true;
  let modelDownloading = false;
  let dlProgress: VisionDownloadProgress | null = null;
  let modelError = '';
  let justReadyNotice = false;
  let readyTimer: number | null = null;

  const flashReadyNotice = () => {
    justReadyNotice = true;
    if (readyTimer !== null) window.clearTimeout(readyTimer);
    readyTimer = window.setTimeout(() => {
      justReadyNotice = false;
      readyTimer = null;
      render();
    }, 2200);
  };

  let imageUrl = '';
  let imageBitmap: ImageBitmap | null = null;
  let imageW = 0;
  let imageH = 0;
  let imageFileName = '';

  // Interactive ROI boxes for Flat Nanikiru mode (normalized [0..1])
  let handRect: NormalizedRect = { x: 0.04, y: 0.56, w: 0.92, h: 0.36 };
  let doraRect: NormalizedRect = { x: 0.25, y: 0.20, w: 0.50, h: 0.24 };
  let doraBoxEnabled = true;
  let activeRoiTarget: 'hand' | 'dora' = 'hand';

  let running = false;
  let runProgress: VisionProgress | null = null;
  let runError = '';
  let lastElapsedMs = 0;
  let lastBuild: PhotoScenarioBuildResult | null = null;
  let lastDetections: TileDetection[] = [];
  let activeFixIdx: number | null = null;

  function cropTilePreviewDataUrl(bbox: NormalizedRect | undefined): string {
    if (!imageBitmap || !bbox) return '';
    const bw = imageBitmap.width;
    const bh = imageBitmap.height;
    const cx = (bbox.x + bbox.w / 2) * bw;
    const cy = (bbox.y + bbox.h / 2) * bh;
    const side = Math.max(bbox.w * bw, bbox.h * bh) * 2.5;
    const clampedSide = Math.max(48, Math.min(Math.min(bw, bh), side));
    const sx = Math.max(0, Math.min(bw - clampedSide, cx - clampedSide / 2));
    const sy = Math.max(0, Math.min(bh - clampedSide, cy - clampedSide / 2));
    const out = 168;
    const canvas = document.createElement('canvas');
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imageBitmap, sx, sy, clampedSide, clampedSide, 0, 0, out, out);
    // Draw subtle highlight frame around the exact target tile inside the zoomed crop
    const scale = out / clampedSide;
    const rx = (bbox.x * bw - sx) * scale;
    const ry = (bbox.y * bh - sy) * scale;
    const rw = bbox.w * bw * scale;
    const rh = bbox.h * bh * scale;
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(rx, ry, rw, rh);
    return canvas.toDataURL('image/jpeg', 0.92);
  }

  function applyQuickFixTile(slotIdx: number, newTile: string): void {
    if (!lastBuild) return;
    const slot = lastBuild.lowConfSlots[slotIdx];
    if (!slot) return;
    const snap = lastBuild.snapshot;
    if (slot.area === 'hand') {
      const seat = snap.seats[slot.seat ?? snap.heroSeat];
      if (seat && slot.index >= 0 && slot.index < seat.hand.length) {
        seat.hand[slot.index] = newTile;
      }
    } else if (slot.area === 'drawn') {
      snap.turn.drawnTile = newTile;
    } else if (slot.area === 'dora') {
      if (slot.index >= 0 && slot.index < snap.doraIndicators.length) {
        snap.doraIndicators[slot.index] = newTile;
      }
    } else if (slot.area === 'river' && slot.seat != null) {
      const rv = snap.seats[slot.seat]?.river[slot.index];
      if (rv) {
        rv.tile = newTile;
        rv.unknown = false;
      }
    }
    lastBuild.lowConfSlots.splice(slotIdx, 1);
    if (lastBuild.lowConfSlots.length === 0) {
      activeFixIdx = null;
    } else {
      activeFixIdx = Math.min(slotIdx, lastBuild.lowConfSlots.length - 1);
    }
    render();
  }

  function describeSlot(slot: PhotoScenarioBuildResult['lowConfSlots'][number]): string {
    const pnum = pnumForMode(gameMode);
    if (slot.area === 'hand') return `내 손패 ${slot.index + 1}번째`;
    if (slot.area === 'drawn') return '쯔모패';
    if (slot.area === 'dora') return `도라표시패 ${slot.index + 1}번째`;
    const seatLbl = relativeSeatLabel(slot.seat ?? 0, 0, pnum);
    return `${seatLbl} 버림패 ${slot.index + 1}번째`;
  }

  // In-modal smooth zoom & pan state (1x..5x)
  let stageZoom = 1;
  let stageTx = 0;
  let stageTy = 0;
  let panMode = false;

  const resetStageZoom = () => {
    stageZoom = 1;
    stageTx = 0;
    stageTy = 0;
    panMode = false;
  };

  const applyStageZoomTransform = (animate = false) => {
    const box = backdrop.querySelector<HTMLElement>('.pr-pim-canvas-box');
    const inner = backdrop.querySelector<HTMLElement>('#pr-pim-zoom-stage');
    if (!box || !inner) return;
    if (stageZoom <= 1.01) {
      stageZoom = 1;
      stageTx = 0;
      stageTy = 0;
    } else {
      const r = box.getBoundingClientRect();
      const maxX = (r.width * (stageZoom - 1)) / 2 + 48;
      const maxY = (r.height * (stageZoom - 1)) / 2 + 48;
      stageTx = Math.max(-maxX, Math.min(maxX, stageTx));
      stageTy = Math.max(-maxY, Math.min(maxY, stageTy));
    }
    inner.style.transition = animate ? 'transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
    inner.style.transform = `translate3d(${stageTx.toFixed(1)}px, ${stageTy.toFixed(1)}px, 0) scale(${stageZoom.toFixed(3)})`;
    const lbl = backdrop.querySelector<HTMLElement>('#pr-pim-zoom-reset');
    if (lbl) lbl.textContent = `${Math.round(stageZoom * 100)}%`;
    const panBtn = backdrop.querySelector<HTMLButtonElement>('#pr-pim-pan-tog');
    if (panBtn) {
      panBtn.classList.toggle('is-on', panMode);
      panBtn.disabled = stageZoom <= 1.01;
    }
    const cvs = backdrop.querySelector<HTMLElement>('#pr-pim-canvas');
    if (cvs) {
      cvs.classList.toggle('is-panning', panMode || (recogMode === 'table' && stageZoom > 1.01));
    }
  };

  let closed = false;
  let appliedToEditor = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (activeModalCleanup === cleanup) activeModalCleanup = null;
    if (readyTimer !== null) {
      window.clearTimeout(readyTimer);
      readyTimer = null;
    }
    window.removeEventListener('paste', onPaste);
    window.removeEventListener('keydown', onKeyDown);
    if (imageBitmap) {
      try {
        imageBitmap.close();
      } catch {
        // ignore
      }
      imageBitmap = null;
    }
    if (imageUrl && !appliedToEditor && imageUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(imageUrl);
      } catch {
        // ignore
      }
    }
    backdrop.remove();
    opts.onClose?.();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !running) {
      cleanup();
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    if (closed) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (file) {
      e.preventDefault();
      e.stopPropagation();
      void handleImageFile(file);
    }
  };

  activeModalCleanup = cleanup;
  window.addEventListener('paste', onPaste);
  window.addEventListener('keydown', onKeyDown);

  async function handleImageFile(file: File): Promise<void> {
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|heic|bmp)$/i.test(file.name)) {
      runError = '이미지 파일(JPG · PNG · WebP)만 불러올 수 있습니다.';
      render();
      return;
    }
    runError = '';
    lastBuild = null;
    lastDetections = [];
    try {
      const decoded = await decodeImageFile(file);
      if (imageBitmap) {
        try {
          imageBitmap.close();
        } catch {
          // ignore
        }
      }
      if (imageUrl && imageUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(imageUrl);
        } catch {
          // ignore
        }
      }
      imageBitmap = decoded.bitmap;
      imageW = decoded.width;
      imageH = decoded.height;
      // Use self-contained JPEG Data URL rendered from the decoded ImageBitmap so
      // Android WebView (where File-backed blob: URLs can fail to load in <img>)
      // always displays the photo reliably and EXIF-upright.
      imageUrl = bitmapToPreviewDataUrl(decoded.bitmap, 1920);
      imageFileName = file.name || 'offline-photo.jpg';
      resetStageZoom();
      // Reset default ROI boxes sensibly for portrait vs landscape
      if (imageH > imageW) {
        handRect = { x: 0.03, y: 0.62, w: 0.94, h: 0.24 };
        doraRect = { x: 0.22, y: 0.30, w: 0.56, h: 0.20 };
      } else {
        handRect = { x: 0.04, y: 0.56, w: 0.92, h: 0.34 };
        doraRect = { x: 0.24, y: 0.18, w: 0.52, h: 0.26 };
      }
      render();
      // In 3D table mode, auto-run immediately if the model is already installed
      if (recogMode === 'table' && visionMeta && !running) {
        void runRecognition();
      }
    } catch (err) {
      runError = err instanceof Error ? err.message : '이미지를 열지 못했습니다.';
      render();
    }
  }

  async function runRecognition(): Promise<void> {
    if (!imageBitmap || running) return;
    if (!visionMeta) {
      runError = '먼저 사진 인식 모델(Mahjong-YOLO26n · 9.4 MB)을 내려받아 주세요.';
      render();
      return;
    }
    running = true;
    runError = '';
    runProgress = { stage: 'loading_model', detail: '인식 준비 중…' };
    render();

    try {
      const label =
        recogMode === 'flat'
          ? `평면 나니키루 (${flatTurn}순)`
          : '오프라인 사진 국면';

      if (recogMode === 'flat') {
        const res = await detectFlatNanikiruPhoto(imageBitmap, {
          handRect,
          doraRect: doraBoxEnabled ? doraRect : null,
          akaEnabled: true,
          onProgress: (p) => {
            runProgress = p;
            updateProgressText();
          },
        });
        lastElapsedMs = res.elapsedMs;
        runProgress = { stage: 'building', detail: '국면 구성 및 정합성 정리 중…' };
        updateProgressText();
        const built = buildFlatScenarioFromDetections(res.handDetections, res.doraDetections, {
          mode: gameMode,
          roundType,
          bakaze,
          kyoku,
          honba,
          heroWindIdx,
          turnCount: flatTurn,
          akaEnabled: true,
          sourceLabel: label,
        });
        lastBuild = built;
        lastDetections = built.detections;
      } else {
        const res = await detectTablePhoto(imageBitmap, {
          akaEnabled: true,
          onProgress: (p) => {
            runProgress = p;
            updateProgressText();
          },
        });
        lastElapsedMs = res.elapsedMs;
        handRect = res.handRect;
        runProgress = { stage: 'building', detail: '손패 · 버림패 배치 및 정합성 정리 중…' };
        updateProgressText();
        const built = buildTableScenarioFromDetections(res.detections, {
          mode: gameMode,
          roundType,
          bakaze,
          kyoku,
          honba,
          heroWindIdx,
          akaEnabled: true,
          sourceLabel: label,
        });
        lastBuild = built;
        lastDetections = built.detections;
      }
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err);
    } finally {
      running = false;
      runProgress = null;
      render();
    }
  }

  function updateProgressText(): void {
    const el = backdrop.querySelector<HTMLElement>('#pr-pim-progress-txt');
    if (el && runProgress) el.textContent = runProgress.detail;
  }

  function rebuildWithCurrentMeta(): void {
    if (!lastBuild || !lastDetections.length) return;
    const label =
      recogMode === 'flat'
        ? `평면 나니키루 (${flatTurn}순)`
        : '오프라인 사진 국면';
    if (recogMode === 'flat') {
      const handDets = lastDetections.filter((d) => d.source === 'hand_crop');
      const doraDets = lastDetections.filter((d) => d.source === 'dora_crop');
      lastBuild = buildFlatScenarioFromDetections(handDets, doraDets, {
        mode: gameMode,
        roundType,
        bakaze,
        kyoku,
        honba,
        heroWindIdx,
        turnCount: flatTurn,
        akaEnabled: true,
        sourceLabel: label,
      });
    } else {
      lastBuild = buildTableScenarioFromDetections(lastDetections, {
        mode: gameMode,
        roundType,
        bakaze,
        kyoku,
        honba,
        heroWindIdx,
        akaEnabled: true,
        sourceLabel: label,
      });
    }
  }

  function drawOverlayCanvas(): void {
    const canvas = backdrop.querySelector<HTMLCanvasElement>('#pr-pim-canvas');
    const img = backdrop.querySelector<HTMLImageElement>('#pr-pim-img');
    if (!canvas || !img || !imageBitmap) return;
    const baseW = img.clientWidth;
    const baseH = img.clientHeight;
    if (baseW < 4 || baseH < 4) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(10, Math.round(baseW * dpr));
    const ch = Math.max(10, Math.round(baseH * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    // Draw detection boxes
    for (const det of lastDetections) {
      if (!det.tile) continue;
      const x = det.x * cw;
      const y = det.y * ch;
      const w = det.w * cw;
      const h = det.h * ch;
      const isLow = det.score < LOW_CONF_THRESHOLD;
      const isDora = det.role === 'dora';
      const isMeld = det.role === 'meld';
      const color = isLow
        ? '#f59e0b'
        : isDora
          ? '#a855f7'
          : isMeld
            ? '#06b6d4'
            : det.role === 'drawn'
              ? '#ec4899'
              : '#22c55e';
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, 2 * dpr);
      ctx.strokeRect(x, y, w, h);

      const label = `${formatTileCodeZ(det.tile)} ${Math.round(det.score * 100)}%`;
      const fontSize = Math.max(9, Math.round(10 * dpr));
      ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width + 6 * dpr;
      const th = fontSize + 4 * dpr;
      const ly = y - th >= 0 ? y - th : y;
      ctx.fillStyle = color;
      ctx.fillRect(x, ly, tw, th);
      ctx.fillStyle = '#0b1120';
      ctx.fillText(label, x + 3 * dpr, ly + fontSize + 1 * dpr);
    }

    // Draw interactive ROI boxes in Flat mode
    if (recogMode === 'flat') {
      const drawRoi = (
        r: NormalizedRect,
        color: string,
        fill: string,
        tag: string,
        isActive: boolean,
      ) => {
        const x = r.x * cw;
        const y = r.y * ch;
        const w = r.w * cw;
        const h = r.h * ch;
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = color;
        ctx.lineWidth = (isActive ? 2.6 : 1.8) * dpr;
        ctx.setLineDash(isActive ? [] : [6 * dpr, 4 * dpr]);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);

        // Label badge
        const fs = Math.max(10, Math.round(11 * dpr));
        ctx.font = `700 ${fs}px system-ui, sans-serif`;
        const pad = 6 * dpr;
        const tw = ctx.measureText(tag).width + pad * 2;
        const th = fs + 6 * dpr;
        ctx.fillStyle = color;
        ctx.fillRect(x, Math.max(0, y - th), tw, th);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tag, x + pad, Math.max(fs, y - 4 * dpr));

        // 4 corner resize handles
        const hs = 6.5 * dpr;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * dpr;
        for (const [cx, cy] of [
          [x, y],
          [x + w, y],
          [x, y + h],
          [x + w, y + h],
        ]) {
          ctx.beginPath();
          ctx.arc(cx, cy, hs, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      };

      drawRoi(handRect, '#0284c7', 'rgba(2, 132, 199, 0.12)', '손패 영역', activeRoiTarget === 'hand');
      if (doraBoxEnabled) {
        drawRoi(doraRect, '#d97706', 'rgba(217, 119, 6, 0.14)', '도라표시패', activeRoiTarget === 'dora');
      }
    }
  }

  function bindStageZoomAndRoi(): void {
    const box = backdrop.querySelector<HTMLElement>('.pr-pim-canvas-box');
    const canvas = backdrop.querySelector<HTMLCanvasElement>('#pr-pim-canvas');
    if (!box || !canvas || !imageBitmap) return;

    // Wheel zoom centered at pointer inside the photo stage
    box.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = box.getBoundingClientRect();
        const px = e.clientX - r.left - r.width / 2;
        const py = e.clientY - r.top - r.height / 2;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const next = Math.max(1, Math.min(5, stageZoom * factor));
        const ratio = next / stageZoom;
        stageTx = px - (px - stageTx) * ratio;
        stageTy = py - (py - stageTy) * ratio;
        stageZoom = next;
        if (stageZoom <= 1.01) panMode = false;
        applyStageZoomTransform(false);
      },
      { passive: false },
    );

    if (recogMode === 'table') {
      box.addEventListener('dblclick', (e) => {
        e.preventDefault();
        if (stageZoom > 1.2) {
          resetStageZoom();
        } else {
          const r = box.getBoundingClientRect();
          const px = e.clientX - r.left - r.width / 2;
          const py = e.clientY - r.top - r.height / 2;
          stageZoom = 2.4;
          stageTx = -px * (stageZoom - 1);
          stageTy = -py * (stageZoom - 1);
        }
        applyStageZoomTransform(true);
      });
    }

    type DragKind =
      | { kind: 'pan'; startX: number; startY: number; origTx: number; origTy: number }
      | { kind: 'move'; target: 'hand' | 'dora'; startX: number; startY: number; orig: NormalizedRect }
      | {
          kind: 'resize';
          target: 'hand' | 'dora';
          corner: 'tl' | 'tr' | 'bl' | 'br';
          orig: NormalizedRect;
        }
      | { kind: 'draw'; target: 'hand' | 'dora'; anchorX: number; anchorY: number };

    let drag: DragKind | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchDist0 = 0;
    let pinchScale0 = 1;
    let pinchTx0 = 0;
    let pinchTy0 = 0;
    let pinchMidX0 = 0;
    let pinchMidY0 = 0;

    const getNorm = (e: PointerEvent): { nx: number; ny: number } => {
      const r = canvas.getBoundingClientRect();
      return {
        nx: clamp01((e.clientX - r.left) / Math.max(1, r.width)),
        ny: clamp01((e.clientY - r.top) / Math.max(1, r.height)),
      };
    };

    const hitTestBox = (
      boxR: NormalizedRect,
      nx: number,
      ny: number,
      cornerTolX: number,
      cornerTolY: number,
    ): 'tl' | 'tr' | 'bl' | 'br' | 'inside' | null => {
      if (Math.abs(nx - boxR.x) <= cornerTolX && Math.abs(ny - boxR.y) <= cornerTolY) return 'tl';
      if (Math.abs(nx - (boxR.x + boxR.w)) <= cornerTolX && Math.abs(ny - boxR.y) <= cornerTolY) return 'tr';
      if (Math.abs(nx - boxR.x) <= cornerTolX && Math.abs(ny - (boxR.y + boxR.h)) <= cornerTolY) return 'bl';
      if (Math.abs(nx - (boxR.x + boxR.w)) <= cornerTolX && Math.abs(ny - (boxR.y + boxR.h)) <= cornerTolY) return 'br';
      if (nx >= boxR.x && nx <= boxR.x + boxR.w && ny >= boxR.y && ny <= boxR.y + boxR.h) return 'inside';
      return null;
    };

    const setRect = (target: 'hand' | 'dora', next: NormalizedRect) => {
      if (target === 'hand') handRect = next;
      else doraRect = next;
    };

    box.addEventListener('pointerdown', (e) => {
      if (e.button === 2 && e.pointerType === 'mouse') return;
      e.preventDefault();
      box.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        // Two-finger pinch-zoom overrides any single-finger drag
        drag = null;
        const pts = Array.from(pointers.values());
        pinchDist0 = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        pinchScale0 = stageZoom;
        pinchTx0 = stageTx;
        pinchTy0 = stageTy;
        const r = box.getBoundingClientRect();
        pinchMidX0 = (pts[0].x + pts[1].x) / 2 - r.left - r.width / 2;
        pinchMidY0 = (pts[0].y + pts[1].y) / 2 - r.top - r.height / 2;
        return;
      }

      const wantPan =
        e.button === 1 ||
        panMode ||
        recogMode === 'table';

      if (wantPan) {
        if (stageZoom > 1.01) {
          drag = { kind: 'pan', startX: e.clientX, startY: e.clientY, origTx: stageTx, origTy: stageTy };
        }
        return;
      }

      // Flat mode ROI box move / resize / draw
      const { nx, ny } = getNorm(e);
      const r = canvas.getBoundingClientRect();
      const tolX = 18 / Math.max(1, r.width);
      const tolY = 18 / Math.max(1, r.height);
      const order: Array<'hand' | 'dora'> =
        doraBoxEnabled
          ? activeRoiTarget === 'dora'
            ? ['dora', 'hand']
            : ['hand', 'dora']
          : ['hand'];

      for (const target of order) {
        const bRect = target === 'hand' ? handRect : doraRect;
        const hit = hitTestBox(bRect, nx, ny, tolX, tolY);
        if (hit && hit !== 'inside') {
          activeRoiTarget = target;
          drag = { kind: 'resize', target, corner: hit, orig: { ...bRect } };
          drawOverlayCanvas();
          return;
        }
        if (hit === 'inside') {
          activeRoiTarget = target;
          drag = { kind: 'move', target, startX: nx, startY: ny, orig: { ...bRect } };
          drawOverlayCanvas();
          return;
        }
      }

      const target = doraBoxEnabled ? activeRoiTarget : 'hand';
      drag = { kind: 'draw', target, anchorX: nx, anchorY: ny };
    });

    box.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        e.preventDefault();
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const next = Math.max(1, Math.min(5, pinchScale0 * (dist / pinchDist0)));
        const r = box.getBoundingClientRect();
        const curMidX = (pts[0].x + pts[1].x) / 2 - r.left - r.width / 2;
        const curMidY = (pts[0].y + pts[1].y) / 2 - r.top - r.height / 2;
        const ratio = next / pinchScale0;
        stageZoom = next;
        stageTx = curMidX - (pinchMidX0 - pinchTx0) * ratio;
        stageTy = curMidY - (pinchMidY0 - pinchTy0) * ratio;
        applyStageZoomTransform(false);
        return;
      }

      if (!drag) return;
      e.preventDefault();

      if (drag.kind === 'pan') {
        stageTx = drag.origTx + (e.clientX - drag.startX);
        stageTy = drag.origTy + (e.clientY - drag.startY);
        applyStageZoomTransform(false);
        return;
      }

      const { nx, ny } = getNorm(e);
      const minSize = 0.06;

      if (drag.kind === 'move') {
        const dx = nx - drag.startX;
        const dy = ny - drag.startY;
        const x = Math.max(0, Math.min(1 - drag.orig.w, drag.orig.x + dx));
        const y = Math.max(0, Math.min(1 - drag.orig.h, drag.orig.y + dy));
        setRect(drag.target, { x, y, w: drag.orig.w, h: drag.orig.h });
      } else if (drag.kind === 'resize') {
        const o = drag.orig;
        let x1 = o.x;
        let y1 = o.y;
        let x2 = o.x + o.w;
        let y2 = o.y + o.h;
        if (drag.corner === 'tl' || drag.corner === 'bl') x1 = Math.min(x2 - minSize, nx);
        if (drag.corner === 'tr' || drag.corner === 'br') x2 = Math.max(x1 + minSize, nx);
        if (drag.corner === 'tl' || drag.corner === 'tr') y1 = Math.min(y2 - minSize, ny);
        if (drag.corner === 'bl' || drag.corner === 'br') y2 = Math.max(y1 + minSize, ny);
        setRect(drag.target, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
      } else if (drag.kind === 'draw') {
        const x1 = Math.min(drag.anchorX, nx);
        const y1 = Math.min(drag.anchorY, ny);
        const w = Math.max(minSize, Math.abs(nx - drag.anchorX));
        const h = Math.max(minSize, Math.abs(ny - drag.anchorY));
        setRect(drag.target, {
          x: Math.min(1 - minSize, x1),
          y: Math.min(1 - minSize, y1),
          w: Math.min(1 - Math.min(1 - minSize, x1), w),
          h: Math.min(1 - Math.min(1 - minSize, y1), h),
        });
      }
      drawOverlayCanvas();
    });

    const endDrag = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (!drag) return;
      drag = null;
      backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-roi-target]').forEach((b) => {
        b.classList.toggle('is-on', b.dataset.pimRoiTarget === activeRoiTarget);
      });
    };
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);
  }

  function render(): void {
    if (closed) return;
    const pnum = gameMode === '3p' ? 3 : 4;
    if (kyoku > pnum) kyoku = pnum;
    if (heroWindIdx >= pnum) heroWindIdx = pnum - 1;
    const winds = pnum === 3 ? ['동', '남', '서'] : ['동', '남', '서', '북'];

    const modelBannerHtml = (() => {
      if (modelLoading) return '';
      if (visionMeta) {
        if (!justReadyNotice) return '';
        return `<div class="pr-pim-model-bar is-ready">
          <span>✓ <strong>${esc(visionMeta.name)}</strong> 준비 완료</span>
        </div>`;
      }
      const pct =
        dlProgress && dlProgress.total > 0
          ? Math.min(100, Math.round((dlProgress.loaded / dlProgress.total) * 100))
          : 0;
      return `<div class="pr-pim-model-bar is-missing">
        <div class="pr-pim-model-miss-row">
          <div>
            <strong>사진 인식 모델 필요 (Mahjong-YOLO26n · ${VISION_YOLO_MODEL.sizeLabel})</strong>
            <div class="pr-pim-sub">최초 1회만 내려받으면 브라우저 로컬에서 오프라인으로 동작합니다.</div>
          </div>
          <div class="pr-pim-model-acts">
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pim-dl-model" ${modelDownloading ? 'disabled' : ''}>
              ${modelDownloading ? `받는 중 ${pct}%` : '모델 바로 받기'}
            </button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-pim-upload-onnx" ${modelDownloading ? 'disabled' : ''} title="직접 .onnx 파일 불러오기">
              .onnx 올리기
            </button>
            <input type="file" id="pr-pim-onnx-file" accept=".onnx" hidden />
          </div>
        </div>
        ${
          modelDownloading && dlProgress
            ? `<div class="pr-dl-progress" style="margin-top:6px">
                <div class="pr-dl-progress-bar"><div class="pr-dl-progress-fill" style="width:${pct}%"></div></div>
                <div class="pr-dl-progress-meta">
                  <span>${dlProgress.phase === 'saving' ? '저장 중…' : `${fmtBytes(dlProgress.loaded)} / ${fmtBytes(dlProgress.total)}`}</span>
                  <span>${pct}%</span>
                </div>
              </div>`
            : ''
        }
        ${modelError ? `<div class="pr-error" style="margin-top:6px">${esc(modelError)}</div>` : ''}
      </div>`;
    })();

    const previewTilesHtml = (() => {
      if (!lastBuild) return '';
      const snap = lastBuild.snapshot;
      const hero = snap.seats[snap.heroSeat];
      const lowHandMap = new Map<number, number>();
      const lowDoraMap = new Map<number, number>();
      let lowDrawnIdx = -1;
      lastBuild.lowConfSlots.forEach((s, i) => {
        if (s.area === 'hand') lowHandMap.set(s.index, i);
        else if (s.area === 'dora') lowDoraMap.set(s.index, i);
        else if (s.area === 'drawn') lowDrawnIdx = i;
      });
      const tileHtml = (tc: string, fixIdx: number, cls = '') => {
        const isLow = fixIdx >= 0;
        const isUnk = tc === '?';
        const inner = isUnk
          ? `<span class="pr-pim-unk-box">?</span>`
          : `<img src="${tileSvgPath(tc)}" alt="${esc(formatTileCodeZ(tc))}" draggable="false" />`;
        return `<button type="button" class="pr-pim-tile${isLow ? ' is-low is-clickable' : ''}${isUnk ? ' is-unknown' : ''}${cls ? ' ' + cls : ''}" ${isLow ? `data-pim-open-fix="${fixIdx}"` : 'disabled'} title="${esc(isUnk ? '미확인 패 · 눌러서 바로 고치기' : `${formatTileCodeZ(tc)}${isLow ? ' · 눌러서 원본 사진과 비교해 고치기' : ''}`)}">
          ${inner}
          ${isLow && !isUnk ? `<i class="pr-pim-q">?</i>` : ''}
        </button>`;
      };

      const criticalLowCount = lastBuild.lowConfSlots.filter(
        (s) => s.area === 'hand' || s.area === 'drawn' || s.area === 'dora',
      ).length;
      const oppUnknownRiverCount = lastBuild.lowConfSlots.filter(
        (s) => s.area === 'river' && s.isUnknown,
      ).length;

      const quickFixPanelHtml = (() => {
        if (activeFixIdx === null || !lastBuild.lowConfSlots[activeFixIdx]) return '';
        const slot = lastBuild.lowConfSlots[activeFixIdx];
        const cropUrl = cropTilePreviewDataUrl(slot.bbox);
        const topCands = (slot.topCandidates ?? []).filter(
          (c) => gameMode === '4p' || TILE_ORDER_3P.includes(c.tile),
        );
        const allTiles = gameMode === '3p' ? TILE_ORDER_3P : TILE_ORDER;
        return `
          <div class="pr-pim-qfix" id="pr-pim-qfix">
            <div class="pr-pim-qfix-head">
              <div class="pr-pim-qfix-title">
                <strong>${esc(describeSlot(slot))}</strong>
                <span class="pr-muted">${activeFixIdx + 1} / ${lastBuild.lowConfSlots.length} · 신뢰도 ${Math.round(slot.score * 100)}%</span>
              </div>
              <div class="pr-pim-qfix-nav">
                <button type="button" class="pr-btn pr-btn-xs" id="pr-pim-qfix-prev" ${lastBuild.lowConfSlots.length <= 1 ? 'disabled' : ''}>이전</button>
                <button type="button" class="pr-btn pr-btn-xs" id="pr-pim-qfix-next" ${lastBuild.lowConfSlots.length <= 1 ? 'disabled' : ''}>다음</button>
                <button type="button" class="pr-btn pr-btn-xs" id="pr-pim-qfix-close">닫기</button>
              </div>
            </div>
            <div class="pr-pim-qfix-body">
              ${
                cropUrl
                  ? `<div class="pr-pim-qfix-crop"><img src="${cropUrl}" alt="원본 확대 사진" /></div>`
                  : ''
              }
              <div class="pr-pim-qfix-right">
                <div class="pr-pim-qfix-sub">AI 추천 후보를 탭하거나 아래에서 직접 고르세요</div>
                <div class="pr-pim-qfix-cands">
                  ${
                    topCands.length > 0
                      ? topCands
                          .map(
                            (c) => `
                              <button type="button" class="pr-btn pr-btn-sm pr-pim-qfix-cand" data-pim-qfix-pick="${esc(c.tile)}">
                                <img src="${tileSvgPath(c.tile)}" alt="${esc(formatTileCodeZ(c.tile))}" />
                                <span>${esc(formatTileCodeZ(c.tile))}</span>
                                <small>${Math.round(c.score * 100)}%</small>
                              </button>
                            `,
                          )
                          .join('')
                      : `<span class="pr-muted">아래 전체 패 목록에서 선택해 주세요</span>`
                  }
                  ${
                    slot.area === 'river' && slot.isUnknown
                      ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-pim-qfix-keep-q">? 유지하고 넘어가기</button>`
                      : ''
                  }
                </div>
                <div class="pr-pim-qfix-pal">
                  ${allTiles
                    .map(
                      (tc) =>
                        `<button type="button" class="pr-pim-pal-btn" data-pim-qfix-pick="${esc(tc)}" title="${esc(formatTileCodeZ(tc))}"><img src="${tileSvgPath(tc)}" alt="${esc(formatTileCodeZ(tc))}" /></button>`,
                    )
                    .join('')}
                </div>
              </div>
            </div>
          </div>
        `;
      })();

      const meldLabel: Record<string, string> = {
        chi: '치',
        pon: '퐁',
        daiminkan: '깡',
        kakan: '가깡',
        ankan: '암깡',
      };
      const heroMeldsHtml = hero.melds.length
        ? `<div class="pr-pim-res-group">
            <span class="pr-pim-res-lbl">내 후로</span>
            <div class="pr-pim-tile-strip">
              ${hero.melds
                .map(
                  (m) =>
                    `<span class="pr-pim-meld-grp" title="${esc(meldLabel[m.type] || m.type)}">
                      <em class="pr-pim-meld-tag">${esc(meldLabel[m.type] || m.type)}</em>
                      ${m.tiles.map((t) => tileHtml(t, -1)).join('')}
                    </span>`,
                )
                .join('')}
            </div>
          </div>`
        : '';

      return `
        <div class="pr-pim-result">
          <div class="pr-pim-res-head">
            <strong>인식 결과</strong>
            <span class="pr-pim-res-meta">
              손패 ${lastBuild.handCount}장${lastBuild.hasDrawn ? ' + 쯔모 1장' : ''}${lastBuild.meldCount ? ` · 후로 ${lastBuild.meldCount}개` : ''} · 도라 ${lastBuild.doraCount}장${
                recogMode === 'table' ? ` · 버림패 ${lastBuild.riverTileCount}장` : ` · ${flatTurn}순`
              }${lastElapsedMs ? ` · ${(lastElapsedMs / 1000).toFixed(2)}초` : ''}
            </span>
          </div>
          <div class="pr-pim-res-rows">
            ${
              snap.doraIndicators.length
                ? `<div class="pr-pim-res-group">
                    <span class="pr-pim-res-lbl">도라표시</span>
                    <div class="pr-pim-tile-strip">${snap.doraIndicators.map((d, i) => tileHtml(d, lowDoraMap.get(i) ?? -1)).join('')}</div>
                  </div>`
                : ''
            }
            <div class="pr-pim-res-group">
              <span class="pr-pim-res-lbl">내 손패</span>
              <div class="pr-pim-tile-strip">
                ${hero.hand.map((t, i) => tileHtml(t, lowHandMap.get(i) ?? -1)).join('')}
                ${snap.turn.drawnTile ? tileHtml(snap.turn.drawnTile, lowDrawnIdx, 'is-drawn') : ''}
              </div>
            </div>
            ${heroMeldsHtml}
          </div>
          ${
            lastBuild.lowConfSlots.length > 0
              ? `<div class="pr-pim-hint pr-pim-hint-row">
                  <span>${
                    criticalLowCount > 0
                      ? `확인 필요한 패가 ${lastBuild.lowConfSlots.length}장 있어요. 확대 사진과 AI 후보를 보며 1탭으로 고쳐 보세요.`
                      : `타가 버림패에 ?가 ${oppUnknownRiverCount}장 있어요. 그대로 두고 AI 복기를 돌려도 남은 패에서 자동으로 보완해요.`
                  }</span>
                  <button type="button" class="pr-btn pr-btn-xs pr-btn-primary" id="pr-pim-open-qfix-btn">? 바로 고치기 · ${lastBuild.lowConfSlots.length}</button>
                </div>`
              : ''
          }
          ${quickFixPanelHtml}
          ${
            lastBuild.warnings.length > 0
              ? `<div class="pr-pim-warns">${lastBuild.warnings.map((w) => `<span>⚠ ${esc(w)}</span>`).join('')}</div>`
              : ''
          }
        </div>
      `;
    })();

    backdrop.innerHTML = `
      <div class="pr-photo-modal">
        <div class="pr-pim-head">
          <div class="pr-pim-title-wrap">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
              <circle cx="12" cy="13" r="4"></circle>
            </svg>
            <strong>사진으로 국면 만들기</strong>
            ${visionMeta ? `<span class="pr-pim-ready-dot" title="${esc(visionMeta.name)} 로컬 준비 완료"></span>` : ''}
          </div>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-pim-close" aria-label="닫기" ${running ? 'disabled' : ''}>✕</button>
        </div>

        <div class="pr-pim-body">
          ${modelBannerHtml}

          <div class="pr-pim-mode-seg" role="tablist" aria-label="인식 방식 선택">
            <button type="button" class="pr-pim-mode-btn${recogMode === 'table' ? ' is-on' : ''}" data-pim-mode="table" role="tab" aria-selected="${recogMode === 'table'}">
              <strong>입체 나니키루</strong>
              <small>오프라인 대국 사진 전체에서 손패·도라·4가 버림패를 자동으로 찾아요</small>
            </button>
            <button type="button" class="pr-pim-mode-btn${recogMode === 'flat' ? ' is-on' : ''}" data-pim-mode="flat" role="tab" aria-selected="${recogMode === 'flat'}">
              <strong>평면 나니키루</strong>
              <small>손패와 도라표시패 영역만 직접 지정하고 바닥은 자동으로 채워요</small>
            </button>
          </div>

          ${
            !imageUrl
              ? `
                <div class="pr-pim-dropzone" id="pr-pim-drop" tabindex="0">
                  <div class="pr-pim-drop-ico">
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3" y="3" width="18" height="18" rx="3"></rect>
                      <circle cx="8.5" cy="8.5" r="1.5"></circle>
                      <polyline points="21 15 16 10 5 21"></polyline>
                    </svg>
                  </div>
                  <div class="pr-pim-drop-title">오프라인 마작 사진을 올리거나 붙여넣기 (Ctrl+V)</div>
                  <div class="pr-pim-drop-sub">촬영한 사진은 외부 서버로 전송되지 않고 기기 내에서만 인식됩니다.</div>
                  <div class="pr-pim-pick-row">
                    <button type="button" class="pr-btn pr-btn-sm pr-btn-primary pr-ed-ico-btn" id="pr-pim-pick-camera">
                      <svg class="pr-ed-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>
                      <span>카메라 촬영</span>
                    </button>
                    <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-pim-pick-gallery">
                      <svg class="pr-ed-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
                      <span>갤러리 / 파일</span>
                    </button>
                  </div>
                  <input type="file" id="pr-pim-in-camera" accept="image/*" capture="environment" hidden />
                  <input type="file" id="pr-pim-in-gallery" accept="image/*" hidden />
                </div>
              `
              : `
                <div class="pr-pim-stage-wrap">
                  <div class="pr-pim-stage-bar">
                    ${
                      recogMode === 'flat'
                        ? `<div class="pr-pim-roi-tools">
                            <button type="button" class="pr-btn pr-btn-xs${activeRoiTarget === 'hand' ? ' is-on' : ''}" data-pim-roi-target="hand">
                              <span class="pr-pim-dot is-hand"></span>손패 영역
                            </button>
                            <button type="button" class="pr-btn pr-btn-xs${activeRoiTarget === 'dora' && doraBoxEnabled ? ' is-on' : ''}" data-pim-roi-target="dora">
                              <span class="pr-pim-dot is-dora"></span>도라 영역
                            </button>
                            <label class="pr-pim-chk">
                              <input type="checkbox" id="pr-pim-dora-enable" ${doraBoxEnabled ? 'checked' : ''} />
                              <span>도라 포함</span>
                            </label>
                          </div>`
                        : `<span class="pr-pim-stage-note">오프라인 대국 사진 전체에서 손패와 버림패를 자동 인식합니다 (${esc(imageFileName)})</span>`
                    }
                    <div class="pr-pim-stage-acts">
                      <div class="pr-pim-zoom-bar" role="group" aria-label="사진 확대 축소">
                        <button type="button" class="pr-pim-zbtn" id="pr-pim-zoom-out" title="축소" aria-label="축소">−</button>
                        <button type="button" class="pr-pim-zbtn is-pct" id="pr-pim-zoom-reset" title="100% 초기화">${Math.round(stageZoom * 100)}%</button>
                        <button type="button" class="pr-pim-zbtn" id="pr-pim-zoom-in" title="확대" aria-label="확대">+</button>
                      </div>
                      ${
                        recogMode === 'flat'
                          ? `<button type="button" class="pr-btn pr-btn-xs${panMode ? ' is-on' : ''}" id="pr-pim-pan-tog" ${stageZoom <= 1.01 ? 'disabled' : ''} title="확대된 사진 화면 이동 모드 전환">이동</button>`
                          : ''
                      }
                      <button type="button" class="pr-btn pr-btn-xs" id="pr-pim-change-img">사진 변경</button>
                      <input type="file" id="pr-pim-in-gallery" accept="image/*" hidden />
                    </div>
                  </div>
                  <div class="pr-pim-canvas-box">
                    <div class="pr-pim-zoom-stage" id="pr-pim-zoom-stage">
                      <img src="${imageUrl}" alt="업로드된 마작 사진" class="pr-pim-img" id="pr-pim-img" draggable="false" />
                      <canvas class="pr-pim-canvas${recogMode === 'flat' ? ' is-interactive' : ''}${panMode || (recogMode === 'table' && stageZoom > 1.01) ? ' is-panning' : ''}" id="pr-pim-canvas"></canvas>
                    </div>
                    ${
                      running
                        ? `<div class="pr-pim-loading-veil">
                            <span class="pr-spinner"></span>
                            <span id="pr-pim-progress-txt">${esc(runProgress?.detail || '인식 중…')}</span>
                          </div>`
                        : ''
                    }
                  </div>
                  ${
                    recogMode === 'flat'
                      ? `<div class="pr-pim-roi-tip">휠·두 손가락 핀치로 확대하고, 파란 박스(손패)·주황 박스(도라)를 맞춘 뒤 <strong>패 인식 실행</strong>을 누르세요.</div>`
                      : `<div class="pr-pim-roi-tip">휠·두 손가락 핀치·더블클릭으로 사진을 확대해 확인할 수 있습니다.</div>`
                  }
                </div>
              `
          }

          <div class="pr-pim-opts">
            <div class="pr-pim-opt-row">
              <span class="pr-pim-opt-lbl">규칙</span>
              <div class="pr-pim-opt-body">
                <div class="pr-pim-seg is-mode">
                  <button type="button" class="is-4p${gameMode === '4p' ? ' is-on' : ''}" data-pim-gmode="4p">4인</button>
                  <button type="button" class="is-3p${gameMode === '3p' ? ' is-on' : ''}" data-pim-gmode="3p">3인</button>
                </div>
                <div class="pr-pim-seg">
                  <button type="button" class="${roundType === 3 ? 'is-on' : ''}" data-pim-rtype="3">반장전</button>
                  <button type="button" class="${roundType === 2 ? 'is-on' : ''}" data-pim-rtype="2">동풍전</button>
                </div>
                <span class="pr-pim-opt-divider" aria-hidden="true"></span>
                <span class="pr-pim-opt-sublbl">자풍</span>
                <div class="pr-pim-seg">
                  ${winds
                    .map(
                      (w, i) =>
                        `<button type="button" class="${heroWindIdx === i ? 'is-on' : ''}" data-pim-wind="${i}">${w}가</button>`,
                    )
                    .join('')}
                </div>
              </div>
            </div>
            <div class="pr-pim-opt-row">
              <span class="pr-pim-opt-lbl">국</span>
              <div class="pr-pim-opt-body is-round-flow">
                <div class="pr-pim-round-chain" role="group" aria-label="장풍 · 국 · 본장">
                  <div class="pr-pim-seg is-wind-seg is-chain-left">
                    <button type="button" class="${bakaze === 'E' ? 'is-on' : ''}" data-pim-bakaze="E">동</button>
                    <button type="button" class="${bakaze === 'S' ? 'is-on' : ''}" data-pim-bakaze="S">남</button>
                    <button type="button" class="${bakaze === 'W' ? 'is-on' : ''}" data-pim-bakaze="W">서</button>
                  </div>
                  <div class="pr-pim-seg is-kyoku-seg is-chain-mid">
                    ${Array.from(
                      { length: pnum },
                      (_, i) =>
                        `<button type="button" class="${kyoku === i + 1 ? 'is-on' : ''}" data-pim-kyoku="${i + 1}">${i + 1}</button>`,
                    ).join('')}
                    <span class="pr-pim-chain-unit">국</span>
                  </div>
                  <div class="pr-pim-honba is-chain-right" role="group" aria-label="본장 조절">
                    <button type="button" class="pr-pim-hstep" id="pr-pim-honba-dec" ${honba <= 0 ? 'disabled' : ''} aria-label="본장 감소">−</button>
                    <label class="pr-pim-hinp-wrap">
                      <input type="number" id="pr-pim-honba-inp" class="pr-pim-hinp" min="0" max="99" step="1" value="${honba}" aria-label="본장 수" />
                      <span>본장</span>
                    </label>
                    <button type="button" class="pr-pim-hstep" id="pr-pim-honba-inc" aria-label="본장 증가">+</button>
                  </div>
                </div>
              </div>
            </div>
            ${
              recogMode === 'flat'
                ? `<div class="pr-pim-opt-row">
                    <span class="pr-pim-opt-lbl">순</span>
                    <div class="pr-pim-opt-body is-turn-flow">
                      <div class="pr-pim-turn-chain">
                        <div class="pr-pim-seg is-turn-seg">
                          ${[1, 3, 6, 9, 12]
                            .map(
                              (t) =>
                                `<button type="button" class="${flatTurn === t ? 'is-on' : ''}" data-pim-turn="${t}">${t}</button>`,
                            )
                            .join('')}
                        </div>
                        <div class="pr-pim-honba is-chain-right" role="group" aria-label="순 직접 조절">
                          <button type="button" class="pr-pim-hstep" id="pr-pim-turn-dec" ${flatTurn <= 1 ? 'disabled' : ''} aria-label="순 감소">−</button>
                          <label class="pr-pim-hinp-wrap">
                            <input type="number" id="pr-pim-turn-inp" class="pr-pim-hinp" min="1" max="18" step="1" value="${flatTurn}" aria-label="순 수" />
                            <span>순</span>
                          </label>
                          <button type="button" class="pr-pim-hstep" id="pr-pim-turn-inc" ${flatTurn >= 18 ? 'disabled' : ''} aria-label="순 증가">+</button>
                        </div>
                      </div>
                    </div>
                  </div>`
                : ''
            }
          </div>

          ${runError ? `<div class="pr-error">${esc(runError)}</div>` : ''}
          ${previewTilesHtml}
        </div>

        <div class="pr-pim-foot">
          <button type="button" class="pr-btn pr-btn-sm" id="pr-pim-cancel" ${running ? 'disabled' : ''}>취소</button>
          <div class="pr-pim-foot-right">
            ${
              imageUrl
                ? `<button type="button" class="pr-btn pr-btn-sm${lastBuild ? '' : ' pr-btn-primary'}" id="pr-pim-run" ${running || !visionMeta ? 'disabled' : ''}>
                    ${running ? '인식 중…' : lastBuild ? '다시 인식' : '패 인식 실행'}
                  </button>`
                : ''
            }
            ${
              lastBuild
                ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pim-apply" ${running ? 'disabled' : ''}>
                    국면 제작기에 채워넣기 →
                  </button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;

    // Bind listeners
    backdrop.onclick = (e) => {
      if (e.target === backdrop && !running) cleanup();
    };
    backdrop.querySelector('#pr-pim-close')?.addEventListener('click', () => !running && cleanup());
    backdrop.querySelector('#pr-pim-cancel')?.addEventListener('click', () => !running && cleanup());

    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = b.dataset.pimMode as PhotoRecognitionMode;
        if (next === recogMode || running) return;
        recogMode = next;
        resetStageZoom();
        lastBuild = null;
        lastDetections = [];
        render();
      });
    });

    backdrop.querySelector('#pr-pim-dl-model')?.addEventListener('click', () => {
      if (modelDownloading) return;
      modelDownloading = true;
      modelError = '';
      dlProgress = { loaded: 0, total: VISION_YOLO_MODEL.sizeBytes, phase: 'connecting' };
      render();
      void downloadVisionModel((p) => {
        dlProgress = p;
        render();
      })
        .then((meta) => {
          visionMeta = meta;
          flashReadyNotice();
          if (imageBitmap && recogMode === 'table' && !running) {
            setTimeout(() => void runRecognition(), 0);
          }
        })
        .catch((e) => {
          modelError = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          modelDownloading = false;
          dlProgress = null;
          render();
        });
    });

    const onnxIn = backdrop.querySelector<HTMLInputElement>('#pr-pim-onnx-file');
    backdrop.querySelector('#pr-pim-upload-onnx')?.addEventListener('click', () => onnxIn?.click());
    onnxIn?.addEventListener('change', () => {
      const f = onnxIn.files?.[0];
      onnxIn.value = '';
      if (!f || modelDownloading) return;
      modelDownloading = true;
      modelError = '';
      render();
      void importVisionModelFile(f)
        .then((meta) => {
          visionMeta = meta;
          flashReadyNotice();
          if (imageBitmap && recogMode === 'table' && !running) {
            setTimeout(() => void runRecognition(), 0);
          }
        })
        .catch((e) => {
          modelError = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          modelDownloading = false;
          render();
        });
    });

    const camIn = backdrop.querySelector<HTMLInputElement>('#pr-pim-in-camera');
    const galIn = backdrop.querySelector<HTMLInputElement>('#pr-pim-in-gallery');
    backdrop.querySelector('#pr-pim-pick-camera')?.addEventListener('click', (e) => {
      e.stopPropagation();
      camIn?.click();
    });
    backdrop.querySelector('#pr-pim-pick-gallery')?.addEventListener('click', (e) => {
      e.stopPropagation();
      galIn?.click();
    });
    backdrop.querySelector('#pr-pim-change-img')?.addEventListener('click', () => galIn?.click());
    backdrop.querySelector('#pr-pim-zoom-in')?.addEventListener('click', () => {
      stageZoom = Math.min(5, Number((stageZoom * 1.35).toFixed(2)));
      applyStageZoomTransform(true);
    });
    backdrop.querySelector('#pr-pim-zoom-out')?.addEventListener('click', () => {
      stageZoom = Math.max(1, Number((stageZoom / 1.35).toFixed(2)));
      if (stageZoom <= 1.05) resetStageZoom();
      applyStageZoomTransform(true);
    });
    backdrop.querySelector('#pr-pim-zoom-reset')?.addEventListener('click', () => {
      resetStageZoom();
      applyStageZoomTransform(true);
    });
    backdrop.querySelector('#pr-pim-pan-tog')?.addEventListener('click', () => {
      if (stageZoom <= 1.01) return;
      panMode = !panMode;
      applyStageZoomTransform(false);
    });
    camIn?.addEventListener('change', () => {
      const f = camIn.files?.[0];
      camIn.value = '';
      if (f) void handleImageFile(f);
    });
    galIn?.addEventListener('change', () => {
      const f = galIn.files?.[0];
      galIn.value = '';
      if (f) void handleImageFile(f);
    });

    const drop = backdrop.querySelector<HTMLElement>('#pr-pim-drop');
    drop?.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('is-dragover');
    });
    drop?.addEventListener('dragleave', () => drop.classList.remove('is-dragover'));
    drop?.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) void handleImageFile(f);
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-roi-target]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = b.dataset.pimRoiTarget as 'hand' | 'dora';
        activeRoiTarget = t;
        if (t === 'dora' && !doraBoxEnabled) doraBoxEnabled = true;
        render();
      });
    });
    backdrop.querySelector<HTMLInputElement>('#pr-pim-dora-enable')?.addEventListener('change', (e) => {
      doraBoxEnabled = (e.target as HTMLInputElement).checked;
      if (!doraBoxEnabled && activeRoiTarget === 'dora') activeRoiTarget = 'hand';
      render();
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-gmode]').forEach((b) => {
      b.addEventListener('click', () => {
        gameMode = b.dataset.pimGmode === '3p' ? '3p' : '4p';
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-rtype]').forEach((b) => {
      b.addEventListener('click', () => {
        roundType = b.dataset.pimRtype === '2' ? 2 : 3;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-bakaze]').forEach((b) => {
      b.addEventListener('click', () => {
        const v = b.dataset.pimBakaze;
        bakaze = v === 'S' ? 'S' : v === 'W' ? 'W' : 'E';
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-kyoku]').forEach((b) => {
      b.addEventListener('click', () => {
        kyoku = Number(b.dataset.pimKyoku) || 1;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-wind]').forEach((b) => {
      b.addEventListener('click', () => {
        heroWindIdx = Number(b.dataset.pimWind) || 0;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelector('#pr-pim-honba-dec')?.addEventListener('click', () => {
      honba = Math.max(0, honba - 1);
      rebuildWithCurrentMeta();
      render();
    });
    backdrop.querySelector('#pr-pim-honba-inc')?.addEventListener('click', () => {
      honba = Math.min(99, honba + 1);
      rebuildWithCurrentMeta();
      render();
    });
    const honbaInp = backdrop.querySelector<HTMLInputElement>('#pr-pim-honba-inp');
    honbaInp?.addEventListener('change', () => {
      const parsed = Math.trunc(Number(honbaInp.value));
      honba = Number.isFinite(parsed) ? Math.max(0, Math.min(99, parsed)) : 0;
      rebuildWithCurrentMeta();
      render();
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-turn]').forEach((b) => {
      b.addEventListener('click', () => {
        flatTurn = Number(b.dataset.pimTurn) || 6;
        rebuildWithCurrentMeta();
        render();
      });
    });
    backdrop.querySelector('#pr-pim-turn-dec')?.addEventListener('click', () => {
      flatTurn = Math.max(1, flatTurn - 1);
      rebuildWithCurrentMeta();
      render();
    });
    backdrop.querySelector('#pr-pim-turn-inc')?.addEventListener('click', () => {
      flatTurn = Math.min(18, flatTurn + 1);
      rebuildWithCurrentMeta();
      render();
    });
    const turnInp = backdrop.querySelector<HTMLInputElement>('#pr-pim-turn-inp');
    turnInp?.addEventListener('change', () => {
      const parsed = Math.trunc(Number(turnInp.value));
      flatTurn = Number.isFinite(parsed) ? Math.max(1, Math.min(18, parsed)) : 6;
      rebuildWithCurrentMeta();
      render();
    });

    backdrop.querySelector('#pr-pim-run')?.addEventListener('click', () => {
      activeFixIdx = null;
      void runRecognition();
    });

    backdrop.querySelector('#pr-pim-open-qfix-btn')?.addEventListener('click', () => {
      if (!lastBuild || lastBuild.lowConfSlots.length === 0) return;
      activeFixIdx = activeFixIdx === null ? 0 : null;
      render();
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-open-fix]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.pimOpenFix);
        if (Number.isFinite(idx) && lastBuild?.lowConfSlots[idx]) {
          activeFixIdx = idx;
          render();
        }
      });
    });
    backdrop.querySelector('#pr-pim-qfix-close')?.addEventListener('click', () => {
      activeFixIdx = null;
      render();
    });
    backdrop.querySelector('#pr-pim-qfix-prev')?.addEventListener('click', () => {
      if (!lastBuild || activeFixIdx === null) return;
      const n = lastBuild.lowConfSlots.length;
      activeFixIdx = (activeFixIdx - 1 + n) % n;
      render();
    });
    backdrop.querySelector('#pr-pim-qfix-next')?.addEventListener('click', () => {
      if (!lastBuild || activeFixIdx === null) return;
      const n = lastBuild.lowConfSlots.length;
      activeFixIdx = (activeFixIdx + 1) % n;
      render();
    });
    backdrop.querySelector('#pr-pim-qfix-keep-q')?.addEventListener('click', () => {
      if (!lastBuild || activeFixIdx === null) return;
      const n = lastBuild.lowConfSlots.length;
      if (n <= 1) activeFixIdx = null;
      else activeFixIdx = (activeFixIdx + 1) % n;
      render();
    });
    backdrop.querySelectorAll<HTMLButtonElement>('[data-pim-qfix-pick]').forEach((b) => {
      b.addEventListener('click', () => {
        const tc = b.dataset.pimQfixPick;
        if (tc && activeFixIdx !== null) {
          applyQuickFixTile(activeFixIdx, tc);
        }
      });
    });

    backdrop.querySelector('#pr-pim-apply')?.addEventListener('click', () => {
      if (!lastBuild || !imageUrl) return;
      appliedToEditor = true;
      const refContext: PhotoRefContext = {
        imageUrl,
        imageWidth: imageW,
        imageHeight: imageH,
        mode: recogMode,
        detections: lastDetections,
        handRect: { ...handRect },
        doraRect: recogMode === 'flat' && doraBoxEnabled ? { ...doraRect } : undefined,
        lowConfSlots: lastBuild.lowConfSlots,
      };
      const payload: PhotoImportApplyPayload = {
        result: lastBuild,
        refContext,
      };
      cleanup();
      opts.onApply(payload);
    });

    // Draw overlay canvas & bind zoom/pan/ROI once image layout settles
    const imgEl = backdrop.querySelector<HTMLImageElement>('#pr-pim-img');
    if (imgEl) {
      const initStage = () => {
        drawOverlayCanvas();
        applyStageZoomTransform(false);
        bindStageZoomAndRoi();
      };
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        requestAnimationFrame(initStage);
      } else {
        imgEl.onload = initStage;
      }
    }
    translateDomTree(backdrop, getSavedLang());
  }

  // Initial load: check vision model status + optional initial photo
  render();
  void getVisionModelMeta().then((meta) => {
    visionMeta = meta;
    modelLoading = false;
    render();
    if (opts.initialPhotoFile) {
      void handleImageFile(opts.initialPhotoFile);
    }
  });

  return { close: cleanup };
}
