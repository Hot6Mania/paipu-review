/**
 * Smooth 60fps Pinch-Zoom & Pan Photo Reference Viewer (`src/ui/photoRefViewer.ts`).
 *
 * Mounted inside Scenario Studio after offline photo recognition so users can
 * compare the original photo side-by-side (PC) or in a top split-strip / pill /
 * fullscreen loupe (Mobile) while editing tiles.
 *
 * Gestures:
 *  - PC: cursor-centered wheel zoom (1x..6x), drag pan, double-click zoom toggle
 *  - Touch: 2-finger pinch-zoom around pinch midpoint + 1-finger pan + double-tap
 *  - Quick-zoom region chips (`전체`, `손패`, `도라`, `중앙·강`), 90° rotation,
 *    and YOLO bounding-box overlay toggle.
 */

import { formatTileCodeZ } from '../editor/scenarioShorthand.ts';
import type { NormalizedRect, PhotoRefContext } from '../vision/mahjongYoloTypes.ts';
import { LOW_CONF_THRESHOLD } from '../vision/photoToScenario.ts';
import { getSavedLang, translateDomTree } from './i18n.ts';
import { esc } from './uiUtils.ts';

export type PhotoRefMobileMode = 'popup' | 'pill' | 'loupe' | 'strip';

export interface PhotoRefViewerHandle {
  updateContext: (ctx: PhotoRefContext | null) => void;
  setMobileMode: (mode: PhotoRefMobileMode) => void;
  toggleMobilePopup: () => void;
  focusRegion: (region: 'all' | 'hand' | 'dora' | 'center') => void;
  destroy: () => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 6;

const CAMERA_SVG = `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>`;

export function mountPhotoRefViewer(
  host: HTMLElement,
  initialCtx: PhotoRefContext,
  opts: {
    onReopenModal?: () => void;
    onClose?: () => void;
  } = {},
): PhotoRefViewerHandle {
  let ctx: PhotoRefContext | null = initialCtx;
  // On mobile, start minimized as a zero-space floating pill (`사진 보기`) so the board
  // has full room, and open as a draggable/resizable Android Pop-up window whenever desired.
  let mobileMode: PhotoRefMobileMode = 'pill';
  let pcCollapsed = false;
  let pcWidth = 280;
  let showBoxes = false;
  let rotateDeg = 0;
  let ghostMode = false;

  // Floating Android Pop-up window geometry (mobile)
  let popupW = 0;
  let popupH = 0;
  let popupX = 0;
  let popupY = 0;
  let popupPosInit = false;

  // Draggable floating pill position (mobile)
  let pillX: number | null = null;
  let pillY: number | null = null;

  const ensurePopupGeometry = () => {
    const vw = window.innerWidth || 390;
    const vh = window.innerHeight || 720;
    if (!popupPosInit) {
      popupW = Math.min(340, Math.max(220, Math.round(vw * 0.88)));
      popupH = Math.min(240, Math.max(150, Math.round(vh * 0.30)));
      popupX = Math.max(8, Math.round((vw - popupW) / 2));
      popupY = Math.max(46, Math.round(vh * 0.08));
      popupPosInit = true;
    }
    popupW = Math.max(200, Math.min(Math.round(vw - 12), popupW));
    popupH = Math.max(132, Math.min(Math.round(vh * 0.72), popupH));
    popupX = Math.max(6, Math.min(Math.max(6, vw - popupW - 6), popupX));
    popupY = Math.max(8, Math.min(Math.max(8, vh - popupH - 8), popupY));
  };

  const applyPopupGeometry = () => {
    ensurePopupGeometry();
    host.style.left = `${popupX}px`;
    host.style.top = `${popupY}px`;
    host.style.width = `${popupW}px`;
    host.style.height = `${popupH}px`;
  };

  // Viewport transform state (GPU-accelerated translate3d + scale)
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let activePointers = new Map<number, { x: number; y: number }>();
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartTx = 0;
  let pinchStartTy = 0;
  let pinchMidX = 0;
  let pinchMidY = 0;
  let panStartX = 0;
  let panStartY = 0;
  let panStartTx = 0;
  let panStartTy = 0;
  let lastTapAt = 0;

  const isMobileLayout = () => window.innerWidth <= 899;

  function clampTransform(stageEl: HTMLElement): void {
    const r = stageEl.getBoundingClientRect();
    if (scale <= 1.01) {
      scale = 1;
      tx = 0;
      ty = 0;
      return;
    }
    const maxX = (r.width * (scale - 1)) / 2 + 40;
    const maxY = (r.height * (scale - 1)) / 2 + 40;
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
  }

  function applyTransform(animate = false): void {
    const media = host.querySelector<HTMLElement>('.pr-pref-media');
    const stage = host.querySelector<HTMLElement>('.pr-pref-stage');
    if (!media || !stage) return;
    clampTransform(stage);
    media.style.transition = animate ? 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
    media.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)}) rotate(${rotateDeg}deg)`;
    const zoomLbl = host.querySelector<HTMLElement>('.pr-pref-zoom-lbl');
    if (zoomLbl) zoomLbl.textContent = `${Math.round(scale * 100)}%`;
  }

  function focusRegion(region: 'all' | 'hand' | 'dora' | 'center'): void {
    const stage = host.querySelector<HTMLElement>('.pr-pref-stage');
    if (!stage || !ctx) return;
    if (region === 'all') {
      scale = 1;
      tx = 0;
      ty = 0;
      applyTransform(true);
      return;
    }
    let rect: NormalizedRect | null = null;
    if (region === 'hand') {
      rect = ctx.handRect ?? { x: 0.04, y: 0.60, w: 0.92, h: 0.34 };
    } else if (region === 'dora') {
      rect = ctx.doraRect ?? { x: 0.25, y: 0.20, w: 0.50, h: 0.24 };
    } else if (region === 'center') {
      rect = { x: 0.14, y: 0.14, w: 0.72, h: 0.52 };
    }
    if (!rect) return;
    const sr = stage.getBoundingClientRect();
    const cxNorm = rect.x + rect.w / 2;
    const cyNorm = rect.y + rect.h / 2;
    const targetScale = Math.max(1.4, Math.min(4.2, 0.88 / Math.max(rect.w, rect.h)));
    scale = targetScale;
    tx = (0.5 - cxNorm) * sr.width * scale;
    ty = (0.5 - cyNorm) * sr.height * scale;
    applyTransform(true);
  }

  function drawOverlayBoxes(): void {
    const canvas = host.querySelector<HTMLCanvasElement>('.pr-pref-overlay');
    const img = host.querySelector<HTMLImageElement>('.pr-pref-img');
    if (!canvas || !img || !ctx) return;
    const w = img.clientWidth;
    const h = img.clientHeight;
    if (w < 4 || h < 4) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (!showBoxes) return;

    for (const det of ctx.detections) {
      if (!det.tile) continue;
      const x = det.x * canvas.width;
      const y = det.y * canvas.height;
      const bw = det.w * canvas.width;
      const bh = det.h * canvas.height;
      const isLow = det.score < LOW_CONF_THRESHOLD;
      const color = isLow
        ? '#f59e0b'
        : det.role === 'dora'
          ? '#a855f7'
          : det.role === 'meld'
            ? '#06b6d4'
            : '#22c55e';
      g.strokeStyle = color;
      g.lineWidth = Math.max(1.2, 1.6 * dpr);
      g.strokeRect(x, y, bw, bh);

      const fs = Math.max(8, Math.round(9 * dpr));
      g.font = `700 ${fs}px system-ui, sans-serif`;
      const txt = formatTileCodeZ(det.tile);
      const tw = g.measureText(txt).width + 4 * dpr;
      const th = fs + 3 * dpr;
      g.fillStyle = color;
      g.fillRect(x, Math.max(0, y - th), tw, th);
      g.fillStyle = '#0b1120';
      g.fillText(txt, x + 2 * dpr, Math.max(fs, y - 2 * dpr));
    }
  }

  function bindStageGestures(stage: HTMLElement): void {
    stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = stage.getBoundingClientRect();
        const px = e.clientX - r.left - r.width / 2;
        const py = e.clientY - r.top - r.height / 2;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
        const ratio = nextScale / scale;
        tx = px - (px - tx) * ratio;
        ty = py - (py - ty) * ratio;
        scale = nextScale;
        applyTransform(false);
      },
      { passive: false },
    );

    stage.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (scale > 1.25) {
        scale = 1;
        tx = 0;
        ty = 0;
      } else {
        const r = stage.getBoundingClientRect();
        const px = e.clientX - r.left - r.width / 2;
        const py = e.clientY - r.top - r.height / 2;
        scale = 2.6;
        tx = -px * (scale - 1);
        ty = -py * (scale - 1);
      }
      applyTransform(true);
    });

    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      stage.setPointerCapture(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 1) {
        // Double-tap detection for touch
        if (e.pointerType !== 'mouse') {
          const now = Date.now();
          if (now - lastTapAt < 280) {
            lastTapAt = 0;
            if (scale > 1.25) {
              scale = 1;
              tx = 0;
              ty = 0;
            } else {
              const r = stage.getBoundingClientRect();
              const px = e.clientX - r.left - r.width / 2;
              const py = e.clientY - r.top - r.height / 2;
              scale = 2.5;
              tx = -px * (scale - 1);
              ty = -py * (scale - 1);
            }
            applyTransform(true);
            return;
          }
          lastTapAt = now;
        }
        panStartX = e.clientX;
        panStartY = e.clientY;
        panStartTx = tx;
        panStartTy = ty;
      } else if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        pinchStartScale = scale;
        pinchStartTx = tx;
        pinchStartTy = ty;
        const r = stage.getBoundingClientRect();
        pinchMidX = (pts[0].x + pts[1].x) / 2 - r.left - r.width / 2;
        pinchMidY = (pts[0].y + pts[1].y) / 2 - r.top - r.height / 2;
      }
    });

    stage.addEventListener('pointermove', (e) => {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const nextScale = Math.max(
          MIN_SCALE,
          Math.min(MAX_SCALE, pinchStartScale * (dist / pinchStartDist)),
        );
        const r = stage.getBoundingClientRect();
        const curMidX = (pts[0].x + pts[1].x) / 2 - r.left - r.width / 2;
        const curMidY = (pts[0].y + pts[1].y) / 2 - r.top - r.height / 2;
        const ratio = nextScale / pinchStartScale;
        scale = nextScale;
        tx = curMidX - (pinchMidX - pinchStartTx) * ratio;
        ty = curMidY - (pinchMidY - pinchStartTy) * ratio;
        applyTransform(false);
      } else if (activePointers.size === 1 && scale > 1.01) {
        tx = panStartTx + (e.clientX - panStartX);
        ty = panStartTy + (e.clientY - panStartY);
        applyTransform(false);
      }
    });

    const releasePointer = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 1) {
        const [rem] = Array.from(activePointers.values());
        panStartX = rem.x;
        panStartY = rem.y;
        panStartTx = tx;
        panStartTy = ty;
      }
    };
    stage.addEventListener('pointerup', releasePointer);
    stage.addEventListener('pointercancel', releasePointer);
  }

  function render(): void {
    if (!ctx) {
      host.innerHTML = '';
      host.hidden = true;
      host.closest<HTMLElement>('.pr-ed-room')?.style.removeProperty('--pref-pc-w');
      return;
    }
    host.hidden = false;
    const mob = isMobileLayout();

    // Mobile collapsed floating pill (zero layout space; drag anywhere, tap to open Android Pop-up window)
    if (mob && mobileMode === 'pill') {
      host.className = 'pr-pref-host is-mob-pill';
      host.style.width = '';
      host.style.height = '';
      if (pillX !== null && pillY !== null) {
        const vw = window.innerWidth || 390;
        const vh = window.innerHeight || 720;
        pillX = Math.max(6, Math.min(vw - 110, pillX));
        pillY = Math.max(8, Math.min(vh - 44, pillY));
        host.style.left = `${pillX}px`;
        host.style.top = `${pillY}px`;
        host.style.right = 'auto';
      } else {
        host.style.left = '';
        host.style.top = '';
        host.style.right = '';
      }
      host.innerHTML = `
        <button type="button" class="pr-pref-pill-btn" data-pref-act="to-popup" title="탭해서 사진 팝업 띄우기 · 드래그해 위치 이동">
          ${CAMERA_SVG}
          <span>사진 보기</span>
          ${ctx.lowConfSlots.length ? `<span class="pr-pref-pill-q">? ${ctx.lowConfSlots.length}</span>` : ''}
        </button>
        <button type="button" class="pr-pref-pill-x" data-pref-act="close" aria-label="사진 닫기">✕</button>
      `;
      translateDomTree(host, getSavedLang());
      const pillBtn = host.querySelector<HTMLButtonElement>('[data-pref-act="to-popup"]');
      if (pillBtn) {
        let dragActive = false;
        let moved = false;
        let sx = 0;
        let sy = 0;
        let origX = 0;
        let origY = 0;
        pillBtn.addEventListener('pointerdown', (e) => {
          dragActive = true;
          moved = false;
          sx = e.clientX;
          sy = e.clientY;
          const r = host.getBoundingClientRect();
          origX = r.left;
          origY = r.top;
          pillBtn.setPointerCapture(e.pointerId);
        });
        pillBtn.addEventListener('pointermove', (e) => {
          if (!dragActive) return;
          const dx = e.clientX - sx;
          const dy = e.clientY - sy;
          if (!moved && Math.hypot(dx, dy) > 6) moved = true;
          if (!moved) return;
          const vw = window.innerWidth || 390;
          const vh = window.innerHeight || 720;
          const r = host.getBoundingClientRect();
          pillX = Math.max(6, Math.min(vw - r.width - 6, Math.round(origX + dx)));
          pillY = Math.max(8, Math.min(vh - r.height - 8, Math.round(origY + dy)));
          host.style.left = `${pillX}px`;
          host.style.top = `${pillY}px`;
          host.style.right = 'auto';
        });
        const finishDrag = () => {
          if (!dragActive) return;
          dragActive = false;
          if (!moved) {
            mobileMode = 'popup';
            render();
          }
        };
        pillBtn.addEventListener('pointerup', finishDrag);
        pillBtn.addEventListener('pointercancel', () => {
          dragActive = false;
        });
      }
      host.querySelector('[data-pref-act="close"]')?.addEventListener('click', () => {
        ctx = null;
        render();
        opts.onClose?.();
      });
      return;
    }

    // PC collapsed slim vertical rail
    if (!mob && pcCollapsed) {
      host.className = 'pr-pref-host is-pc-collapsed';
      host.style.left = '';
      host.style.top = '';
      host.style.right = '';
      host.style.width = '';
      host.style.height = '';
      host.innerHTML = `
        <button type="button" class="pr-pref-rail-btn" data-pref-act="expand-pc" title="원본 사진 비교 패널 열기">
          ${CAMERA_SVG}
          <span>사진</span>
        </button>
      `;
      translateDomTree(host, getSavedLang());
      host.querySelector('[data-pref-act="expand-pc"]')?.addEventListener('click', () => {
        pcCollapsed = false;
        render();
      });
      return;
    }

    const isLoupe = mob && mobileMode === 'loupe';
    const isPopup = mob && !isLoupe;
    host.className = `pr-pref-host${mob ? (isLoupe ? ' is-mob-loupe' : ` is-mob-popup${ghostMode ? ' is-ghost' : ''}`) : ' is-pc-dock'}`;
    host.style.right = '';
    if (isPopup) {
      applyPopupGeometry();
    } else {
      host.style.left = '';
      host.style.top = '';
      host.style.width = '';
      host.style.height = '';
    }
    const roomEl = host.closest<HTMLElement>('.pr-ed-room');
    if (roomEl) {
      if (!mob && !pcCollapsed) {
        roomEl.style.setProperty('--pref-pc-w', `${pcWidth}px`);
      } else {
        roomEl.style.removeProperty('--pref-pc-w');
      }
    }

    host.innerHTML = `
      ${isPopup ? `<div class="pr-pref-pop-grip" id="pr-pref-pop-drag" title="드래그해 팝업 창 이동"><span></span></div>` : ''}
      <div class="pr-pref-head${isPopup ? ' is-popup-head' : ''}"${isPopup ? ' id="pr-pref-pop-head"' : ''}>
        <span class="pr-pref-title">${CAMERA_SVG}<span>${isPopup ? '사진' : '원본 사진'}</span><small class="pr-pref-zoom-lbl">${Math.round(scale * 100)}%</small></span>
        <div class="pr-pref-chips">
          <button type="button" class="pr-pref-chip" data-pref-focus="all">전체</button>
          <button type="button" class="pr-pref-chip" data-pref-focus="hand">손패</button>
          ${ctx.doraRect ? `<button type="button" class="pr-pref-chip" data-pref-focus="dora">도라</button>` : ''}
          ${ctx.mode === 'table' ? `<button type="button" class="pr-pref-chip" data-pref-focus="center">중앙</button>` : ''}
        </div>
        <div class="pr-pref-acts">
          ${isPopup ? `<button type="button" class="pr-pref-ibtn${ghostMode ? ' is-on' : ''}" data-pref-act="toggle-ghost" title="반투명 모드로 아래 보드와 겹쳐 보기">투명</button>` : ''}
          <button type="button" class="pr-pref-ibtn${showBoxes ? ' is-on' : ''}" data-pref-act="toggle-boxes" title="인식 박스 표시">박스</button>
          <button type="button" class="pr-pref-ibtn" data-pref-act="rotate" title="90° 회전">↻</button>
          ${
            opts.onReopenModal
              ? `<button type="button" class="pr-pref-ibtn" data-pref-act="reopen" title="다시 인식 / 사진 변경">재인식</button>`
              : ''
          }
          ${
            mob
              ? isLoupe
                ? `<button type="button" class="pr-pref-ibtn is-on" data-pref-act="to-popup" title="팝업 창으로 전환">팝업</button>`
                : `<button type="button" class="pr-pref-ibtn" data-pref-act="to-loupe" title="전체화면 확대">확대</button>
                   <button type="button" class="pr-pref-ibtn" data-pref-act="to-pill" title="작은 버튼으로 접기">접기</button>`
              : `<button type="button" class="pr-pref-ibtn" data-pref-act="collapse-pc" title="접기">‹</button>`
          }
          <button type="button" class="pr-pref-ibtn" data-pref-act="close" title="사진 참조 닫기" aria-label="사진 참조 닫기">✕</button>
        </div>
      </div>
      <div class="pr-pref-stage" title="휠 / 두 손가락 핀치로 확대 · 드래그로 이동 · 더블탭 초기화">
        <div class="pr-pref-media">
          <img src="${esc(ctx.imageUrl)}" alt="원본 마작 사진" class="pr-pref-img" draggable="false" />
          <canvas class="pr-pref-overlay"></canvas>
        </div>
      </div>
      ${
        isPopup
          ? `<div class="pr-pref-pop-resize" id="pr-pref-pop-resize" title="드래그해 팝업 크기 조절" aria-label="팝업 크기 조절"></div>`
          : ''
      }
      ${
        !mob
          ? `<div class="pr-pref-vsplit" id="pr-pref-vsplit" role="separator" aria-orientation="vertical" aria-label="사진 패널 너비 조절" title="좌우로 드래그해 사진 영역 너비 조절"><span></span></div>`
          : ''
      }
    `;
    translateDomTree(host, getSavedLang());

    const stage = host.querySelector<HTMLElement>('.pr-pref-stage');
    if (stage) bindStageGestures(stage);

    const img = host.querySelector<HTMLImageElement>('.pr-pref-img');
    if (img) {
      const onReady = () => {
        drawOverlayBoxes();
        applyTransform(false);
      };
      if (img.complete && img.naturalWidth > 0) requestAnimationFrame(onReady);
      else img.onload = onReady;
    }

    host.querySelectorAll<HTMLButtonElement>('[data-pref-focus]').forEach((b) => {
      b.addEventListener('click', () => {
        focusRegion(b.dataset.prefFocus as 'all' | 'hand' | 'dora' | 'center');
      });
    });

    host.querySelector('[data-pref-act="toggle-boxes"]')?.addEventListener('click', () => {
      showBoxes = !showBoxes;
      host.querySelector('[data-pref-act="toggle-boxes"]')?.classList.toggle('is-on', showBoxes);
      drawOverlayBoxes();
    });

    host.querySelector('[data-pref-act="rotate"]')?.addEventListener('click', () => {
      rotateDeg = (rotateDeg + 90) % 360;
      applyTransform(true);
    });

    host.querySelector('[data-pref-act="reopen"]')?.addEventListener('click', () => {
      opts.onReopenModal?.();
    });

    host.querySelector('[data-pref-act="toggle-ghost"]')?.addEventListener('click', () => {
      ghostMode = !ghostMode;
      host.classList.toggle('is-ghost', ghostMode);
      host.querySelector('[data-pref-act="toggle-ghost"]')?.classList.toggle('is-on', ghostMode);
    });

    host.querySelector('[data-pref-act="to-loupe"]')?.addEventListener('click', () => {
      mobileMode = 'loupe';
      render();
    });
    host.querySelector('[data-pref-act="to-popup"]')?.addEventListener('click', () => {
      mobileMode = 'popup';
      render();
    });
    host.querySelector('[data-pref-act="to-pill"]')?.addEventListener('click', () => {
      mobileMode = 'pill';
      render();
    });
    host.querySelector('[data-pref-act="collapse-pc"]')?.addEventListener('click', () => {
      pcCollapsed = true;
      render();
    });
    host.querySelector('[data-pref-act="close"]')?.addEventListener('click', () => {
      ctx = null;
      render();
      opts.onClose?.();
    });

    // Mobile Android Pop-up window drag (top grip bar or title bar empty area)
    const bindPopupDrag = (el: HTMLElement | null) => {
      if (!el) return;
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let origX = popupX;
      let origY = popupY;
      el.addEventListener('pointerdown', (e) => {
        if ((e.target as HTMLElement | null)?.closest('button')) return;
        e.preventDefault();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origX = popupX;
        origY = popupY;
        host.classList.add('is-dragging');
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        popupX = Math.round(origX + (e.clientX - startX));
        popupY = Math.round(origY + (e.clientY - startY));
        applyPopupGeometry();
      });
      const stop = () => {
        if (!dragging) return;
        dragging = false;
        host.classList.remove('is-dragging');
      };
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
    };
    bindPopupDrag(host.querySelector<HTMLElement>('#pr-pref-pop-drag'));
    bindPopupDrag(host.querySelector<HTMLElement>('#pr-pref-pop-head'));

    // Mobile Android Pop-up corner resize handle (bottom-right)
    const popResize = host.querySelector<HTMLElement>('#pr-pref-pop-resize');
    if (popResize) {
      let resizing = false;
      let startX = 0;
      let startY = 0;
      let startW = popupW;
      let startH = popupH;
      popResize.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        resizing = true;
        startX = e.clientX;
        startY = e.clientY;
        startW = popupW;
        startH = popupH;
        host.classList.add('is-dragging');
        popResize.setPointerCapture(e.pointerId);
      });
      popResize.addEventListener('pointermove', (e) => {
        if (!resizing) return;
        popupW = Math.round(startW + (e.clientX - startX));
        popupH = Math.round(startH + (e.clientY - startY));
        applyPopupGeometry();
        drawOverlayBoxes();
      });
      const stop = () => {
        if (!resizing) return;
        resizing = false;
        host.classList.remove('is-dragging');
        drawOverlayBoxes();
      };
      popResize.addEventListener('pointerup', stop);
      popResize.addEventListener('pointercancel', stop);
    }

    // PC horizontal divider bar drag handle (resizes left photo panel smoothly)
    const vsplit = host.querySelector<HTMLElement>('#pr-pref-vsplit');
    if (vsplit && roomEl) {
      let dragging = false;
      let startX = 0;
      let startW = pcWidth;
      vsplit.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        dragging = true;
        startX = e.clientX;
        startW = host.getBoundingClientRect().width || pcWidth;
        vsplit.classList.add('is-dragging');
        vsplit.setPointerCapture(e.pointerId);
      });
      vsplit.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const maxW = Math.min(580, Math.round(window.innerWidth * 0.45));
        pcWidth = Math.max(180, Math.min(maxW, Math.round(startW + (e.clientX - startX))));
        roomEl.style.setProperty('--pref-pc-w', `${pcWidth}px`);
        drawOverlayBoxes();
      });
      const stop = () => {
        if (!dragging) return;
        dragging = false;
        vsplit.classList.remove('is-dragging');
        drawOverlayBoxes();
      };
      vsplit.addEventListener('pointerup', stop);
      vsplit.addEventListener('pointercancel', stop);
    }
  }

  let prevMob = isMobileLayout();
  const onResize = () => {
    const nowMob = isMobileLayout();
    if (nowMob !== prevMob) {
      prevMob = nowMob;
      render();
    } else {
      if (nowMob && mobileMode === 'popup') applyPopupGeometry();
      drawOverlayBoxes();
    }
  };
  window.addEventListener('resize', onResize);

  render();

  return {
    updateContext(nextCtx) {
      ctx = nextCtx;
      scale = 1;
      tx = 0;
      ty = 0;
      rotateDeg = 0;
      pcCollapsed = false;
      if (isMobileLayout()) mobileMode = 'pill';
      render();
    },
    setMobileMode(m) {
      mobileMode = m === 'strip' ? 'popup' : m;
      render();
    },
    toggleMobilePopup() {
      if (!ctx) return;
      mobileMode = mobileMode === 'pill' ? 'popup' : 'pill';
      render();
    },
    focusRegion,
    destroy() {
      window.removeEventListener('resize', onResize);
      host.closest<HTMLElement>('.pr-ed-room')?.style.removeProperty('--pref-pc-w');
      host.style.left = '';
      host.style.top = '';
      host.style.right = '';
      host.style.width = '';
      host.style.height = '';
      host.innerHTML = '';
      host.hidden = true;
    },
  };
}
